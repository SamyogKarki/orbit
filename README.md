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

Pick the package for the machine that will act as your hub, from the **[latest release](https://github.com/SamyogKarki/orbit/releases/latest)**:

| Your device | Get Orbit |
|---|---|
| 🪟 **Windows** | Download `orbit-windows.zip`, unzip, double-click **`start-orbit.bat`** |
| 🍎 **macOS** / 🐧 **Linux** | Download `orbit-mac-linux.zip`, unzip, run **`./start-orbit.sh`** |
| 📱 **Android · iPhone · iPad** | Nothing to download — scan the QR code shown by any running hub |

The hub machine needs [Node.js](https://nodejs.org) 18+ (free); every other device just needs a browser.

## How it works

Run one command on any computer — that machine becomes your **hub**. Every other device joins by scanning a QR code in its camera app; the Orbit page opens in the browser and the device appears on a live radar. Because the client is just a web page, it works on an iPhone exactly as well as on a Linux desktop — no app store, no sideloading, no platform lock-in.

- **Drop a file onto a device** on the radar and it lands there, with live progress and an accept/decline prompt on the receiving side.
- **Send text or links** to any device — open a link from your PC on your phone in one tap.
- Devices get friendly names ("Crimson Fox", "Cobalt Otter") that you can rename, and they persist across sessions.

## Quick start

Running from a clone instead of a release? Same thing, two commands:

```
npm install
npm start
```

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
- **File transfer** — store-and-forward: the sender streams the raw file body to the hub (progress via XHR), the receiver gets an offer card and downloads on accept. Files live in the OS temp dir and expire after 30 minutes.
- **Trust model** — Orbit trusts your LAN: anyone on the same network can join, which is the same model AirDrop's "Everyone" mode and LocalSend use. Receivers always confirm before a file is saved. PIN-protected pairing is on the roadmap.

The hub is ~400 lines of dependency-light Node (the only dependency is QR generation) and the client is vanilla JS — no build step anywhere.

## Roadmap

- [x] Device radar, QR pairing, AirDrop-style file sharing, text/link handoff
- [ ] PIN-gated pairing for untrusted networks
- [ ] Universal clipboard (auto-sync on desktop/Android, one-tap on iOS)
- [ ] Streamed pass-through transfers (no temp storage) and WebRTC P2P
- [ ] Desktop tray app (Tauri) with native drag-out and auto-start
- [ ] Android companion app for notification mirroring

## License

MIT
