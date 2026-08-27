/* Orbit client — device presence, drag-and-drop sending, offers, toasts. */
"use strict";

// ---------------------------------------------------------------- identity

const ICONS = {
  phone:
    '<svg viewBox="0 0 24 24"><path d="M15.5 1h-8A2.5 2.5 0 0 0 5 3.5v17A2.5 2.5 0 0 0 7.5 23h8a2.5 2.5 0 0 0 2.5-2.5v-17A2.5 2.5 0 0 0 15.5 1zm-4 21a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5zm4.5-4H7V4h9v14z"/></svg>',
  tablet:
    '<svg viewBox="0 0 24 24"><path d="M19 0H5a2.5 2.5 0 0 0-2.5 2.5v19A2.5 2.5 0 0 0 5 24h14a2.5 2.5 0 0 0 2.5-2.5v-19A2.5 2.5 0 0 0 19 0zm-7 23a1 1 0 1 1 0-2 1 1 0 0 1 0 2zm7.5-4h-15V3h15v16z"/></svg>',
  desktop:
    '<svg viewBox="0 0 24 24"><path d="M21 2H3a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h7l-1 3H7v2h10v-2h-2l-1-3h7a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2zm0 14H3V4h18v12z"/></svg>',
};

const KIND_META = {
  iphone: { label: "iPhone", icon: "phone" },
  ipad: { label: "iPad", icon: "tablet" },
  android: { label: "Android", icon: "phone" },
  windows: { label: "Windows PC", icon: "desktop" },
  mac: { label: "Mac", icon: "desktop" },
  linux: { label: "Linux", icon: "desktop" },
  desktop: { label: "Device", icon: "desktop" },
};

function detectKind() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iphone";
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "ipad";
  if (/Android/.test(ua)) return "android";
  if (/Windows/.test(ua)) return "windows";
  if (/Macintosh/.test(ua)) return "mac";
  if (/Linux/.test(ua)) return "linux";
  return "desktop";
}

const $ = (id) => document.getElementById(id);

let me = null; // { id, name, kind }
let hubUrl = "";
let peers = []; // other online devices
let evtSource = null;
let sendTarget = null; // peer currently chosen in the send modal
const uploadState = new Map(); // peerId -> { pct }

// ---------------------------------------------------------------- boot

async function hello() {
  const res = await fetch("/api/hello", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      deviceId: localStorage.getItem("orbitDeviceId") || undefined,
      name: localStorage.getItem("orbitName") || undefined,
      kind: detectKind(),
    }),
  });
  const data = await res.json();
  me = data.device;
  hubUrl = data.hubUrl;
  localStorage.setItem("orbitDeviceId", me.id);
  localStorage.setItem("orbitName", me.name);
  renderMe();
  $("join-url").textContent = hubUrl.replace(/^https?:\/\//, "");
  $("empty-url").textContent = hubUrl.replace(/^https?:\/\//, "");
  connectEvents();
}

function connectEvents() {
  if (evtSource) evtSource.close();
  evtSource = new EventSource(`/api/events?device=${encodeURIComponent(me.id)}`);
  evtSource.onmessage = (e) => handleEvent(JSON.parse(e.data));
  evtSource.onerror = () => {
    // Server restarted or network blip: re-register, then reconnect.
    evtSource.close();
    setTimeout(() => hello().catch(() => setTimeout(connectEvents, 3000)), 1500);
  };
}

function handleEvent(ev) {
  if (ev.type === "devices") {
    peers = ev.devices.filter((d) => d.id !== me.id);
    renderPeers();
  } else if (ev.type === "offer") {
    showOffer(ev.transfer);
  } else if (ev.type === "text") {
    showTextMessage(ev);
  } else if (ev.type === "delivered") {
    toastInfo(`✓ ${ev.name} saved on ${ev.toName}`);
  } else if (ev.type === "declined") {
    toastInfo(`${ev.toName} declined ${ev.name}`);
  }
}

// ---------------------------------------------------------------- rendering

function renderMe() {
  const meta = KIND_META[me.kind] || KIND_META.desktop;
  $("me-name").textContent = me.name;
  $("me-icon").innerHTML = ICONS[meta.icon];
  $("me-avatar").innerHTML = ICONS[meta.icon];
}

function renderPeers() {
  const wrap = $("peers");
  wrap.innerHTML = "";
  $("radar-empty").hidden = peers.length > 0;

  const n = peers.length;
  peers.forEach((peer, i) => {
    // Spread devices around the radar; alternate radii when crowded.
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(n, 1);
    const radius = n > 6 && i % 2 ? 44 : 33; // % of radar size
    const x = 50 + radius * Math.cos(angle);
    const y = 50 + radius * Math.sin(angle);

    const meta = KIND_META[peer.kind] || KIND_META.desktop;
    const el = document.createElement("button");
    el.className = "peer";
    el.style.left = x + "%";
    el.style.top = y + "%";
    el.dataset.peerId = peer.id;
    el.innerHTML = `
      <div class="avatar">${ICONS[meta.icon]}<div class="ring-slot"></div></div>
      <div class="peer-name">${escapeHtml(peer.name)}</div>
      <div class="peer-kind">${meta.label}</div>`;

    el.addEventListener("click", () => openSendModal(peer));
    el.addEventListener("dragover", (e) => {
      e.preventDefault();
      el.classList.add("drag-over");
    });
    el.addEventListener("dragleave", () => el.classList.remove("drag-over"));
    el.addEventListener("drop", (e) => {
      e.preventDefault();
      el.classList.remove("drag-over");
      if (e.dataTransfer.files.length) sendFiles(peer, [...e.dataTransfer.files]);
    });
    wrap.appendChild(el);

    const st = uploadState.get(peer.id);
    if (st) drawProgress(peer.id, st.pct);
  });
}

function drawProgress(peerId, pct) {
  const el = document.querySelector(`.peer[data-peer-id="${peerId}"] .avatar`);
  if (!el) return;
  let slot = el.querySelector(".ring-slot");
  if (pct == null) {
    uploadState.delete(peerId);
    if (slot) slot.innerHTML = "";
    return;
  }
  uploadState.set(peerId, { pct });
  const r = 40;
  const c = 2 * Math.PI * r;
  slot.innerHTML = `
    <svg class="progress-ring" viewBox="0 0 90 90">
      <circle cx="45" cy="45" r="${r}" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - pct)}"/>
    </svg>
    <div class="progress-pct">${Math.round(pct * 100)}%</div>`;
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
}

function humanSize(bytes) {
  if (bytes < 1024) return bytes + " B";
  const units = ["KB", "MB", "GB"];
  let v = bytes;
  let u = -1;
  do { v /= 1024; u++; } while (v >= 1024 && u < units.length - 1);
  return v.toFixed(v >= 100 ? 0 : 1) + " " + units[u];
}

// ---------------------------------------------------------------- sending

function openSendModal(peer) {
  sendTarget = peer;
  $("send-target-name").textContent = peer.name;
  $("text-compose").hidden = true;
  $("send-modal").hidden = false;
}

function closeSendModal() {
  $("send-modal").hidden = true;
  $("text-input").value = "";
}

async function sendFiles(peer, files) {
  for (const file of files) {
    try {
      await uploadOne(peer, file);
      toastInfo(`Sent ${file.name} → ${peer.name}. Waiting for them to accept…`);
    } catch (err) {
      toastInfo(`✕ Couldn't send ${file.name}: ${err.message}`, true);
    }
  }
  drawProgress(peer.id, null);
}

function uploadOne(peer, file) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(
      "POST",
      `/api/send?to=${encodeURIComponent(peer.id)}&from=${encodeURIComponent(me.id)}`
    );
    xhr.setRequestHeader("X-File-Name", encodeURIComponent(file.name));
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) drawProgress(peer.id, e.loaded / e.total);
    };
    xhr.onload = () => {
      if (xhr.status === 200) resolve();
      else {
        let msg = "upload failed";
        try { msg = JSON.parse(xhr.responseText).error || msg; } catch {}
        reject(new Error(msg));
      }
    };
    xhr.onerror = () => reject(new Error("network error"));
    xhr.send(file);
  });
}

async function sendText() {
  const text = $("text-input").value.trim();
  if (!text || !sendTarget) return;
  const res = await fetch("/api/text", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ from: me.id, to: sendTarget.id, text }),
  });
  if (res.ok) {
    toastInfo(`Sent to ${sendTarget.name}`);
    closeSendModal();
  } else {
    const data = await res.json().catch(() => ({}));
    toastInfo(`✕ ${data.error || "Couldn't send"}`, true);
  }
}

// ---------------------------------------------------------------- receiving

function showOffer(t) {
  const meta = KIND_META[t.fromKind] || KIND_META.desktop;
  const toast = makeToast(`
    <div class="toast-title">Incoming from ${escapeHtml(t.fromName)} · ${meta.label}</div>
    <div class="toast-body">${escapeHtml(t.name)}</div>
    <div class="toast-meta">${humanSize(t.size)}</div>
    <div class="toast-actions">
      <button class="btn btn-primary" data-act="accept">Save</button>
      <button class="btn btn-ghost" data-act="decline">Decline</button>
    </div>`);
  toast.querySelector('[data-act="accept"]').onclick = () => {
    const a = $("dl-anchor");
    a.href = `/api/file/${t.id}`;
    a.download = t.name;
    a.click();
    dismissToast(toast);
  };
  toast.querySelector('[data-act="decline"]').onclick = () => {
    fetch(`/api/decline/${t.id}`, { method: "POST" });
    dismissToast(toast);
  };
}

function showTextMessage(ev) {
  const isUrl = /^https?:\/\/\S+$/i.test(ev.text.trim());
  const toast = makeToast(`
    <div class="toast-title">Message from ${escapeHtml(ev.fromName)}</div>
    <div class="toast-text">${escapeHtml(ev.text)}</div>
    <div class="toast-actions">
      ${isUrl ? '<button class="btn btn-primary" data-act="open">Open</button>' : ""}
      <button class="btn ${isUrl ? "btn-ghost" : "btn-primary"}" data-act="copy">Copy</button>
      <button class="btn btn-ghost" data-act="close">Dismiss</button>
    </div>`);
  if (isUrl) {
    toast.querySelector('[data-act="open"]').onclick = () =>
      window.open(ev.text.trim(), "_blank");
  }
  toast.querySelector('[data-act="copy"]').onclick = (e) => {
    copyText(ev.text);
    e.target.textContent = "Copied ✓";
    setTimeout(() => dismissToast(toast), 900);
  };
  toast.querySelector('[data-act="close"]').onclick = () => dismissToast(toast);
}

function copyText(text) {
  // navigator.clipboard needs a secure context, which plain-HTTP LAN pages
  // are not — fall back to the legacy selection trick.
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  try { document.execCommand("copy"); } catch {}
  ta.remove();
}

// ---------------------------------------------------------------- toasts

function makeToast(html, autoDismissMs) {
  const el = document.createElement("div");
  el.className = "toast";
  el.innerHTML = html;
  $("toasts").appendChild(el);
  if (autoDismissMs) setTimeout(() => dismissToast(el), autoDismissMs);
  return el;
}

function dismissToast(el) {
  el.classList.add("leaving");
  setTimeout(() => el.remove(), 300);
}

function toastInfo(msg, isError) {
  makeToast(
    `<div class="toast-body" ${isError ? 'style="color:var(--bad)"' : ""}>${escapeHtml(msg)}</div>`,
    3800
  );
}

// ---------------------------------------------------------------- wiring

$("me-chip").addEventListener("click", async () => {
  const name = prompt("Name this device:", me.name);
  if (!name || !name.trim()) return;
  me.name = name.trim().slice(0, 40);
  localStorage.setItem("orbitName", me.name);
  renderMe();
  fetch("/api/rename", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ deviceId: me.id, name: me.name }),
  });
});

$("choose-files").addEventListener("click", () => {
  $("file-input").click();
});
$("file-input").addEventListener("change", (e) => {
  if (sendTarget && e.target.files.length) {
    const files = [...e.target.files];
    const target = sendTarget;
    closeSendModal();
    sendFiles(target, files);
  }
  e.target.value = "";
});
$("choose-text").addEventListener("click", () => {
  $("text-compose").hidden = false;
  $("text-input").focus();
});
$("text-send-btn").addEventListener("click", sendText);
$("modal-close").addEventListener("click", closeSendModal);
$("send-modal").addEventListener("click", (e) => {
  if (e.target === $("send-modal")) closeSendModal();
});

// Prevent the browser from navigating away when a file is dropped anywhere
// that isn't a device.
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());

hello().catch(() => {
  toastInfo("✕ Couldn't reach the Orbit hub — is the server running?", true);
});
