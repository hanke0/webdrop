# Webdrop — Agent / contributor guide

## Overview

**Webdrop** is a browser-based **peer-to-peer** application for **chat** and **file transfer**, built on **WebRTC** data channels.

- **Server role:** One unified **WebSocket** (`/api/v2/ws`) brokers presence **and** WebRTC signaling. It does **not** relay chat or file payloads after peers are connected over WebRTC.
- **Client role:** The SPA opens **RTCPeerConnection** instances with two **RTCDataChannels** (`webdrop-ctrl` for JSON control; `webdrop-file` for raw file bytes). Chat and file transfers run entirely **between browsers**.
- **LAN-first WebRTC:** `iceServers` is empty, so only host (mDNS-masked) candidates are emitted — peers that can see each other on the LAN will connect; peers behind different NATs will not.

The backend is **Rust** (Axum + Tokio); the frontend is **React + TypeScript** (Vite + Tailwind). A release build embeds the frontend into the single `webdrop` binary.

---

## Repository layout

| Path | Purpose |
|------|---------|
| `backend/` | Rust crate `webdrop` (lib + bin). |
| `backend/src/config.rs` | CLI / env config (`clap`). |
| `backend/src/api/` | Axum router, handlers (`/api/health`, `/api/v2/ws`), security headers, embedded SPA (`embed.rs`, feature `embed-frontend`). |
| `backend/src/signaling/` | Protocol frames (`protocol.rs`), room roster (`registry.rs`), per-socket loop + heartbeat (`session.rs`), default-room derivation from client subnet (`lan_room.rs`). |
| `backend/tests/` | End-to-end WebSocket tests against a real listener. |
| `frontend/` | React SPA; WebRTC stack under [`frontend/src/lib/webrtc/`](frontend/src/lib/webrtc/) (re-exported from [`frontend/src/lib/p2p.ts`](frontend/src/lib/p2p.ts)). |
| `scripts/` | `dev.sh` (backend + Vite), `release.sh` (bundled binary tarball), `gen-names.sh`. |
| Root | Cargo workspace (`backend`) + npm workspace (`frontend`); all commands run from here. |

---

## Protocol (v3)

**Unified WebSocket** — `GET /api/v2/ws?user=<adj-noun>[&room=<ABC123>]`

- If `room` is omitted/invalid, the server derives one from the client's subnet (`X-Real-IP` / `X-Forwarded-For` / TCP peer; stable per LAN segment).
- The server assigns `peerId = "${room}-${user}"`.
- Close codes: `4000` invalid user, `4002` username already in use in the room, `4003` ping timeout (client must send `{ "type": "ping" }` every ~2 s).
- Frames are capped at 64 KiB.

Server frames:

- `{ "type": "welcome", "room", "peerId", "peers": string[] }` — first message after accept.
- `{ "type": "peer.join", "peerId": "<peerId>" }` / `{ "type": "peer.leave", ... }`
- `{ "type": "peers", "peers": string[] }` — response to a client `{ "type": "peers" }` request.
- `{ "type": "signal", "from": "<peerId>", "body": { "type": "offer"|"answer"|"ice", ... } }`
- `{ "type": "pong" }` — response to `ping`.

Client frames:

- `{ "type": "signal", "to": "<peerId>", "body": SignalBody }`
- `{ "type": "peers" }` — ask for a fresh roster.
- `{ "type": "ping" }` — heartbeat.

**Data channels**

- **`webdrop-ctrl`**: UTF-8 JSON (`session.ready`, `chat`, `file.offer` / `file.answer` / `file.done`).
- **`webdrop-file`**: binary chunks only (after consent). No framing beyond browser message boundaries.

---

## Development commands

From the repo root:

- `npm run dev` — Rust backend (`cargo run`) + Vite dev server; Vite proxies `/api` (incl. WebSocket) to `127.0.0.1:$PORT`.
- `npm run dev:backend` / `npm run dev:frontend` — run one side only.
- `npm run build` — build the frontend, then `cargo build --release --features embed-frontend` → `target/release/webdrop`.
- `npm run lint` — ESLint + `cargo fmt --check` + `cargo clippy -D warnings`. `npm run fmt` fixes.
- `npm run typecheck` — `tsc` on the frontend.
- `npm test` — `vitest` + `cargo test`.
- `npm run release` — tarball with the bundled binary.

Backend config: `--host` / `HOST` (default `127.0.0.1`), `--port` / `PORT` (default `10234`), log level via `RUST_LOG`. No `.env` file is read.

---

## Conventions for agents editing this codebase

1. **Respect the split:** presence + signaling on the unified WS; chat and files on WebRTC unless the task changes that boundary.
2. **Match patterns** in `frontend/src/lib/webrtc/` for the `SignalLink`, `RoomSession`, and `PeerLink` layering, and in `backend/src/signaling/` for protocol / registry / session.
3. **Protocol changes touch both sides:** update `backend/src/signaling/protocol.rs`, `frontend/src/lib/webrtc/signaling-ws.ts`, the tests on both sides, and this file.
4. **Keep changes scoped** to the requested behavior.
