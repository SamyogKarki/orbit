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

const BASE_PORT = Number(process.env.ORBIT_PORT || 7777);
const MAX_PORT_TRIES = 10;
let PORT = BASE_PORT;
const PUBLIC_DIR = path.join(__dirname, "public");
const TMP_DIR = path.join(os.tmpdir(), "orbit-transfers");
const TRANSFER_TTL_MS = 30 * 60 * 1000; // undelivered files expire after 30 min
const HEARTBEAT_MS = 15 * 1000;

fs.mkdirSync(TMP_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/** deviceId -> { id, name, kind, res|null, lastSeen } */
const devices = new Map();
/** transferId -> { id, kind:'file', name, size, mime, from, to, filePath, createdAt, downloaded } */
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
  if (!device || !device.res) return;
  try {
    device.res.write(`data: ${JSON.stringify(event)}\n\n`);
  } catch {
    /* connection already gone; presence cleanup handles it */
  }
}

function broadcastPresence() {
  const list = [...devices.values()]
    .filter((d) => d.res)
    .map((d) => ({ id: d.id, name: d.name, kind: d.kind }));
  for (const d of devices.values()) {
    sse(d, { type: "devices", devices: list });
  }
}

function deleteTransfer(id) {
  const t = transfers.get(id);
  if (!t) return;
  transfers.delete(id);
  if (t.filePath) fs.unlink(t.filePath, () => {});
}

setInterval(() => {
  const now = Date.now();
  for (const [id, t] of transfers) {
    if (now - t.createdAt > TRANSFER_TTL_MS) deleteTransfer(id);
  }
}, 60 * 1000).unref();

setInterval(() => {
  for (const d of devices.values()) {
    if (d.res) {
      try {
        d.res.write(": ping\n\n");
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
      res: null,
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

  // A reconnect replaces any stale stream for the same device.
  if (device.res) {
    try {
      device.res.end();
    } catch {
      /* already closed */
    }
  }
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write(": connected\n\n");
  device.res = res;
  device.lastSeen = Date.now();
  broadcastPresence();

  req.on("close", () => {
    if (device.res === res) {
      device.res = null;
      broadcastPresence();
    }
  });
}

function handleUpload(req, res, url) {
  const from = devices.get(url.searchParams.get("from"));
  const to = devices.get(url.searchParams.get("to"));
  if (!from || !to) return json(res, 404, { error: "unknown device" });
  if (!to.res) return json(res, 409, { error: `${to.name} just went offline` });

  let name = "file";
  try {
    name = decodeURIComponent(req.headers["x-file-name"] || "file");
  } catch {
    /* keep fallback name */
  }
  const id = crypto.randomUUID();
  const filePath = path.join(TMP_DIR, id);
  const size = Number(req.headers["content-length"] || 0);
  const mime = req.headers["content-type"] || "application/octet-stream";

  const out = fs.createWriteStream(filePath);
  req.pipe(out);
  out.on("error", () => {
    fs.unlink(filePath, () => {});
    json(res, 500, { error: "failed to store file" });
  });
  req.on("aborted", () => {
    out.destroy();
    fs.unlink(filePath, () => {});
  });
  out.on("finish", () => {
    const transfer = {
      id,
      kind: "file",
      name,
      size: size || out.bytesWritten,
      mime,
      from: from.id,
      to: to.id,
      filePath,
      createdAt: Date.now(),
      downloaded: false,
    };
    transfers.set(id, transfer);
    sse(to, {
      type: "offer",
      transfer: {
        id,
        name,
        size: transfer.size,
        mime,
        fromName: from.name,
        fromKind: from.kind,
      },
    });
    json(res, 200, { transferId: id });
  });
}

function handleDownload(req, res, id) {
  const t = transfers.get(id);
  if (!t) return json(res, 404, { error: "transfer expired or not found" });
  fs.stat(t.filePath, (err, stat) => {
    if (err) return json(res, 404, { error: "file missing" });
    res.writeHead(200, {
      "Content-Type": t.mime,
      "Content-Length": stat.size,
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(t.name)}`,
      "Cache-Control": "no-store",
    });
    const stream = fs.createReadStream(t.filePath);
    stream.pipe(res);
    res.on("finish", () => {
      if (!t.downloaded) {
        t.downloaded = true;
        sse(devices.get(t.from), {
          type: "delivered",
          transferId: t.id,
          name: t.name,
          toName: (devices.get(t.to) || {}).name || "device",
        });
      }
    });
  });
}

async function handleDecline(req, res, id) {
  const t = transfers.get(id);
  if (t) {
    sse(devices.get(t.from), {
      type: "declined",
      transferId: t.id,
      name: t.name,
      toName: (devices.get(t.to) || {}).name || "device",
    });
    deleteTransfer(id);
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
  if (!to.res) return json(res, 409, { error: `${to.name} just went offline` });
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
  if (req.method === "POST" && p === "/api/send") return handleUpload(req, res, url);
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
