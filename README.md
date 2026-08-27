<p align="center">
  <img src="docs/banner.svg" alt="Orbit — your devices, in sync" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/SamyogKarki/orbit/releases/latest"><img src="https://img.shields.io/github/v/release/SamyogKarki/orbit?color=7c8cff&label=download" alt="Latest release" /></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A518-4ade80" alt="Node 18+" />
  <img src="https://img.shields.io/badge/platforms-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux%20%C2%B7%20Android%20%C2%B7%20iOS-7c8cff" alt="Platforms" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-9aa1c4" alt="MIT license" /></a>
</p>

**Your devices, in sync.** Orbit brings an Apple-ecosystem feel — AirDrop-style sharing, instant handoff of links and notes — to *every* operating system: Windows, macOS, Linux, Android, and iOS.

No accounts. No cloud. No installs on your other devices. Everything stays on your Wi-Fi.

## Download

One file, no installer, nothing else to set up. Pick yours from the **[latest release](https://github.com/SamyogKarki/orbit/releases/latest)** for the machine that will act as your hub:

| Your device | Get Orbit | Then |
|---|---|---|
| 🪟 **Windows** | `orbit-windows-x64.exe` | Double-click it |
| 🍎 **macOS** (M-series) | `orbit-macos-apple-silicon` | `chmod +x` it, right-click → Open |
| 🍎 **macOS** (Intel) | `orbit-macos-intel` | `chmod +x` it, right-click → Open |
| 🐧 **Linux** | `orbit-linux-x64` | `chmod +x orbit-linux-x64 && ./orbit-linux-x64` |
| 📱 **Android · iPhone · iPad** | *nothing* | Scan the QR code shown by any running hub |

> The binaries are unsigned (no corporate certificate), so Windows SmartScreen may ask you to click **More info → Run anyway**, and macOS needs the one-time right-click → Open. After that they start normally.

## How it works

Run one command on any computer — that machine becomes your **hub**. Every other device joins by scanning a QR code in its camera app; the Orbit page opens in the browser and the device appears on a live radar. Because the client is just a web page, it works on an iPhone exactly as well as on a Linux desktop — no app store, no sideloading, no platform lock-in.

- **Drop files onto a device** on the radar — or anywhere on the page — and they land there, with live progress and an accept/decline prompt on the receiving side. Send a whole batch at once; the ring shows combined progress.
- **Send text or links** to any device — open a link from your PC on your phone in one tap.
- **Quick Save** (the ⚡ button) auto-accepts incoming files, so your own devices never ask twice.
- **Add to home screen** on a phone and Orbit opens full-screen like a native app.
- Devices get friendly names ("Crimson Fox", "Cobalt Otter") that you can rename, and they persist across sessions.

## Quick start

Running from a clone instead of a release binary? You'll need [Node.js](https://nodejs.org) 18+, then:

```
npm install
npm start
```

(or double-click `start-orbit.bat` on Windows / run `./start-orbit.sh` on macOS and Linux).

Open `http://localhost:7777` on the hub machine, then scan the QR code with any other device on the same Wi-Fi.

> **Windows note:** the first launch may show a firewall prompt — allow access on *private networks* so other devices can reach the hub.

## Architecture

```mermaid
flowchart LR
    subgraph LAN["Your Wi-Fi network"]
        HUB["Orbit hub<br/>(Node.js, zero framework)"]
        A["iPhone<br/>(Safari)"] <-->|"SSE + HTTP"| HUB
        B["Android<br/>(Chrome)"] <-->|"SSE + HTTP"| HUB
        C["Windows / Mac / Linux<br/>(any browser)"] <-->|"SSE + HTTP"| HUB
    end
```

- **Presence** — each device holds a Server-Sent Events stream; the hub broadcasts the live device list whenever someone joins or leaves. SSE was chosen over WebSockets because it needs zero dependencies, reconnects automatically, and works flawlessly in iOS Safari.
- **File transfer** — a **streaming relay**, not store-and-forward. The sender offers a file list first; the moment the receiver accepts, their download connection is piped directly to the sender's upload, so bytes flow sender → hub → receiver in a single pass. Nothing is ever buffered in memory or written to disk, transfers start instantly regardless of file size, and throughput is bounded only by your Wi-Fi. Measured over loopback: **41 MB across 3 files in 0.66 s**.
- **Trust model** — Orbit trusts your LAN: anyone on the same network can join, which is the same model AirDrop's "Everyone" mode and LocalSend use. Receivers always confirm before a file is saved. PIN-protected pairing is on the roadmap.
- **Multi-tab safe** — one device can hold several live streams at once, so opening Orbit in two tabs doesn't make them fight over presence.

The hub is ~450 lines of dependency-light Node (the only runtime dependency is QR generation) and the client is vanilla JS — no build step anywhere.

## Roadmap

- [x] Device radar, QR pairing, AirDrop-style file sharing, text/link handoff
- [x] Streamed pass-through transfers (no temp storage), batch send, Quick Save, installable web app
- [ ] PIN-gated pairing for untrusted networks
- [ ] Universal clipboard (auto-sync on desktop/Android, one-tap on iOS)
- [ ] WebRTC P2P for direct device-to-device hops
- [ ] Desktop tray app (Tauri) with native drag-out and auto-start
- [ ] Android companion app for notification mirroring

## License

MIT
