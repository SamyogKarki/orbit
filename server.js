/**
 * Orbit — local-network device hub.
 *
 * One Node process serves the web UI, tracks connected devices over
 * Server-Sent Events, and relays file/text transfers between them.
 * Everything stays on the LAN; nothing touches the internet.
 */
"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const QRCode = require("qrcode");

// Port precedence: --port flag, then ORBIT_PORT, then the default.
const portFlagIndex = process.argv.indexOf("--port");
const portFlag =
  portFlagIndex !== -1 ? Number(process.argv[portFlagIndex + 1]) : NaN;
const BASE_PORT = Number(portFlag || process.env.ORBIT_PORT || 7777);
const MAX_PORT_TRIES = 10;
let PORT = BASE_PORT;
const PUBLIC_DIR = path.join(__dirname, "public");
const OFFER_TTL_MS = 10 * 60 * 1000; // unanswered offers expire after 10 min
const READY_TTL_MS = 2 * 60 * 1000; // accepted but never streamed
const HEARTBEAT_MS = 15 * 1000;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/**
 * deviceId -> { id, name, kind, streams:Set<res>, lastSeen }
 * A device can hold several live streams at once (the same phone or PC
 * with Orbit open in two tabs), so presence is per-device, not per-tab.
 */
const devices = new Map();
/**
 * transferId -> { id, name, size, mime, from, to, state, recvRes, sendReq,
 *                 createdAt, readyAt }
 * States: pending (offered) -> ready (receiver connected, sender told to go)
 *         -> streaming -> gone. Files are piped sender->receiver in one pass
 *         and never touch memory buffers or disk.
 */
const transfers = new Map();

const ADJECTIVES = [
  "Amber", "Crimson", "Cobalt", "Jade", "Violet", "Silver",
  "Golden", "Coral", "Indigo", "Scarlet", "Emerald", "Ivory",
];
const ANIMALS = [
  "Fox", "Lynx", "Otter", "Falcon", "Panda", "Wolf",
  "Heron", "Tiger", "Koala", "Orca", "Raven", "Puma",
];

function pickName() {
  const taken = new Set([...devices.values()].map((d) => d.name));
  for (let i = 0; i < 200; i++) {
    const name =
      ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)] +
      " " +
      ANIMALS[Math.floor(Math.random() * ANIMALS.length)];
    if (!taken.has(name)) return name;
  }
  return "Device " + (devices.size + 1);
}

function lanAddress() {
  const nets = os.networkInterfaces();
  const candidates = [];
  for (const list of Object.values(nets)) {
    for (const net of list || []) {
      if (net.family === "IPv4" && !net.internal) candidates.push(net.address);
    }
  }
  // Prefer typical home-network ranges over virtual adapters.
  const score = (ip) =>
    ip.startsWith("192.168.") ? 0 : ip.startsWith("10.") ? 1 : 2;
  candidates.sort((a, b) => score(a) - score(b));
  return candidates[0] || "localhost";
}

let HUB_URL = `http://${lanAddress()}:${PORT}`;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sse(device, event) {
  if (!device) return;
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const stream of device.streams) {
    try {
      stream.write(payload);
    } catch {
      /* connection already gone; presence cleanup handles it */
    }
  }
}

function broadcastPresence() {
  const list = [...devices.values()]
    .filter((d) => d.streams.size > 0)
    .map((d) => ({ id: d.id, name: d.name, kind: d.kind }));
  for (const d of devices.values()) {
    sse(d, { type: "devices", devices: list });
  }
}

function failTransfer(t, reason) {
  transfers.delete(t.id);
  if (t.sendReq) t.sendReq.destroy();
  if (t.recvRes) t.recvRes.destroy();
  sse(devices.get(t.from), {
    type: "failed",
    transferId: t.id,
    name: t.name,
    reason,
  });
}

setInterval(() => {
  const now = Date.now();
  for (const t of transfers.values()) {
    if (t.state === "pending" && now - t.createdAt > OFFER_TTL_MS) {
      failTransfer(t, "offer expired");
    } else if (t.state === "ready" && now - t.readyAt > READY_TTL_MS) {
      failTransfer(t, "sender never started");
    }
  }
}, 30 * 1000).unref();

setInterval(() => {
  for (const d of devices.values()) {
    for (const stream of d.streams) {
      try {
        stream.write(": ping\n\n");
      } catch {
        /* ignored; close handler cleans up */
      }
    }
  }
}, HEARTBEAT_MS).unref();

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
};

function serveStatic(req, res, urlPath) {
  const rel = urlPath === "/" ? "index.html" : urlPath.slice(1);
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) return json(res, 403, { error: "forbidden" });
  fs.readFile(file, (err, data) => {
    if (err) return json(res, 404, { error: "not found" });
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    res.end(data);
  });
}

async function handleHello(req, res) {
  let body = {};
  try {
    body = JSON.parse((await readBody(req)).toString() || "{}");
  } catch {
    return json(res, 400, { error: "bad json" });
  }
  const kind = typeof body.kind === "string" ? body.kind.slice(0, 20) : "desktop";
  let device = body.deviceId ? devices.get(body.deviceId) : null;
  if (!device) {
    device = {
      id: crypto.randomUUID(),
      name: pickName(),
      kind,
      streams: new Set(),
      lastSeen: Date.now(),
    };
    devices.set(device.id, device);
  }
  device.kind = kind;
  if (typeof body.name === "string" && body.name.trim()) {
    device.name = body.name.trim().slice(0, 40);
  }
  json(res, 200, {
    device: { id: device.id, name: device.name, kind: device.kind },
    hubUrl: HUB_URL,
  });
}

function handleEvents(req, res, url) {
  const device = devices.get(url.searchParams.get("device"));
  if (!device) return json(res, 404, { error: "unknown device — say hello first" });

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write(": connected\n\n");
  // Additive: extra tabs on the same device each get their own stream
  // instead of evicting one another (which caused a reconnect storm).
  device.streams.add(res);
  device.lastSeen = Date.now();
  broadcastPresence();

  req.on("close", () => {
    device.streams.delete(res);
    broadcastPresence();
  });
}

/**
 * Step 1 — sender announces a batch of files. Nothing is uploaded yet;
 * the receiver just gets an offer card.
 */
async function handleOffer(req, res) {
  let body = {};
  try {
    body = JSON.parse((await readBody(req)).toString() || "{}");
  } catch {
    return json(res, 400, { error: "bad json" });
  }
  const from = devices.get(body.from);
  const to = devices.get(body.to);
  if (!from || !to) return json(res, 404, { error: "unknown device" });
  if (!to.streams.size)
    return json(res, 409, { error: `${to.name} just went offline` });
  const files = Array.isArray(body.files) ? body.files.slice(0, 200) : [];
  if (!files.length) return json(res, 400, { error: "no files" });

  const offered = files.map((f) => {
    const t = {
      id: crypto.randomUUID(),
      name: String(f.name || "file").slice(0, 255),
      size: Math.max(0, Number(f.size) || 0),
      mime: String(f.mime || "application/octet-stream").slice(0, 100),
      from: from.id,
      to: to.id,
      state: "pending",
      recvRes: null,
      sendReq: null,
      createdAt: Date.now(),
      readyAt: 0,
    };
    transfers.set(t.id, t);
    return { id: t.id, name: t.name, size: t.size, mime: t.mime };
  });

  sse(to, {
    type: "offer",
    files: offered,
    fromName: from.name,
    fromKind: from.kind,
  });
  json(res, 200, { ids: offered.map((f) => f.id) });
}

/**
 * Step 2 — receiver accepted: their download connects here and waits.
 * We tell the sender to start streaming.
 */
function handleDownload(req, res, id) {
  const t = transfers.get(id);
  if (!t) return json(res, 404, { error: "transfer expired or not found" });
  if (t.state !== "pending")
    return json(res, 409, { error: "transfer already in progress" });

  res.writeHead(200, {
    "Content-Type": t.mime,
    "Content-Length": t.size,
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(t.name)}`,
    "Cache-Control": "no-store",
  });
  t.recvRes = res;
  t.state = "ready";
  t.readyAt = Date.now();
  sse(devices.get(t.from), { type: "go", transferId: t.id });

  res.on("close", () => {
    // Receiver bailed mid-download (or the pipe finished — then the
    // transfer is already deleted and this is a no-op).
    if (transfers.has(id)) failTransfer(t, "receiver canceled");
  });
}

/**
 * Step 3 — sender streams the bytes; we pipe them straight into the
 * receiver's waiting download. No buffering, no disk.
 */
function handleStream(req, res, id) {
  const t = transfers.get(id);
  if (!t || t.state !== "ready" || !t.recvRes)
    return json(res, 409, { error: "receiver is not waiting for this file" });

  t.state = "streaming";
  t.sendReq = req;
  req.pipe(t.recvRes);

  req.on("end", () => {
    transfers.delete(t.id);
    sse(devices.get(t.from), {
      type: "delivered",
      transferId: t.id,
      name: t.name,
      toName: (devices.get(t.to) || {}).name || "device",
    });
    json(res, 200, { ok: true });
  });
  req.on("error", () => {
    if (transfers.has(id)) {
      transfers.delete(id);
      t.recvRes.destroy();
    }
  });
  t.recvRes.on("error", () => {
    if (transfers.has(id)) {
      transfers.delete(id);
      req.destroy();
    }
  });
}

async function handleDecline(req, res, id) {
  const t = transfers.get(id);
  if (t && t.state === "pending") {
    transfers.delete(id);
    sse(devices.get(t.from), {
      type: "declined",
      transferId: t.id,
      name: t.name,
      toName: (devices.get(t.to) || {}).name || "device",
    });
  }
  json(res, 200, { ok: true });
}

async function handleText(req, res) {
  let body = {};
  try {
    body = JSON.parse((await readBody(req)).toString() || "{}");
  } catch {
    return json(res, 400, { error: "bad json" });
  }
  const from = devices.get(body.from);
  const to = devices.get(body.to);
  const text = typeof body.text === "string" ? body.text.slice(0, 100_000) : "";
  if (!from || !to) return json(res, 404, { error: "unknown device" });
  if (!to.streams.size)
    return json(res, 409, { error: `${to.name} just went offline` });
  if (!text) return json(res, 400, { error: "empty text" });
  sse(to, { type: "text", text, fromName: from.name, fromKind: from.kind });
  json(res, 200, { ok: true });
}

async function handleRename(req, res) {
  let body = {};
  try {
    body = JSON.parse((await readBody(req)).toString() || "{}");
  } catch {
    return json(res, 400, { error: "bad json" });
  }
  const device = devices.get(body.deviceId);
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 40) : "";
  if (!device) return json(res, 404, { error: "unknown device" });
  if (!name) return json(res, 400, { error: "empty name" });
  device.name = name;
  broadcastPresence();
  json(res, 200, { ok: true });
}

function handleQr(req, res) {
  QRCode.toString(HUB_URL, { type: "svg", margin: 1, width: 220 }, (err, svg) => {
    if (err) return json(res, 500, { error: "qr failed" });
    res.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "no-cache" });
    res.end(svg);
  });
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const p = url.pathname;

  if (req.method === "POST" && p === "/api/hello") return handleHello(req, res);
  if (req.method === "GET" && p === "/api/events") return handleEvents(req, res, url);
  if (req.method === "POST" && p === "/api/offer") return handleOffer(req, res);
  if (req.method === "POST" && p.startsWith("/api/stream/"))
    return handleStream(req, res, p.slice("/api/stream/".length));
  if (req.method === "GET" && p.startsWith("/api/file/"))
    return handleDownload(req, res, p.slice("/api/file/".length));
  if (req.method === "POST" && p.startsWith("/api/decline/"))
    return handleDecline(req, res, p.slice("/api/decline/".length));
  if (req.method === "POST" && p === "/api/text") return handleText(req, res);
  if (req.method === "POST" && p === "/api/rename") return handleRename(req, res);
  if (req.method === "GET" && p === "/api/qr.svg") return handleQr(req, res);
  if (req.method === "GET" && p === "/api/info")
    return json(res, 200, { hubUrl: HUB_URL });

  if (req.method === "GET") return serveStatic(req, res, p);
  json(res, 404, { error: "not found" });
});

// If the preferred port is taken (say, another Orbit is already running),
// walk forward to the next free one instead of crashing.
server.on("error", (err) => {
  if (err.code === "EADDRINUSE" && PORT < BASE_PORT + MAX_PORT_TRIES) {
    PORT += 1;
    server.listen(PORT, "0.0.0.0");
    return;
  }
  console.error("");
  console.error(
    err.code === "EADDRINUSE"
      ? `  x Ports ${BASE_PORT}-${PORT} are all in use. Is Orbit already running?`
      : `  x Orbit couldn't start: ${err.message}`
  );
  console.error("");
  process.exit(1);
});

server.listen(PORT, "0.0.0.0", () => {
  HUB_URL = `http://${lanAddress()}:${PORT}`;
  console.log("");
  console.log("  (o) Orbit is running");
  console.log("");
  console.log(`  On this computer:  http://localhost:${PORT}`);
  console.log(`  On other devices:  ${HUB_URL}`);
  console.log("");
  console.log("  Open the page on this PC and scan the QR code with your phone.");
  console.log("  Press Ctrl+C to stop.");
  console.log("");
});
