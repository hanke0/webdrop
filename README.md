# WebDrop

A peer-to-peer file sharing and chat service for the local network. Browsers in
the same room connect directly over WebRTC; the server only brokers presence and
signaling.

- Backend: Rust (Axum + Tokio), single binary with the frontend embedded
- Frontend: React + TypeScript (Vite + Tailwind)

## Quick start

```bash
npm install
npm run dev            # Rust backend on :10234 + Vite dev server
```

## Build

```bash
npm run build          # → target/release/webdrop (frontend embedded)
./target/release/webdrop --host 0.0.0.0 --port 10234
```

| Option | Env | Default |
|--------|-----|---------|
| `--host` | `HOST` | `127.0.0.1` |
| `--port` | `PORT` | `10234` |
| — | `RUST_LOG` | `webdrop=info,tower_http=info` |

The default room is derived from the client's IP subnet. `X-Real-IP` /
`X-Forwarded-For` are trusted, so when exposing the server publicly put it
behind a reverse proxy that sets them.

## Development

```bash
npm run lint           # eslint + rustfmt + clippy
npm run typecheck
npm test               # vitest + cargo test
```

See [AGENTS.md](AGENTS.md) for the architecture and wire protocol.
