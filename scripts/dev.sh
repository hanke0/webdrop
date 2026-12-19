#!/usr/bin/env bash
# Run the Rust backend and the Vite dev server together.
#   ./scripts/dev.sh           backend + frontend
#   ./scripts/dev.sh backend   backend only

set -Eeo pipefail

cd "$(dirname "$0")/.."

export HOST="${HOST:-127.0.0.1}"
export PORT="${PORT:-10234}"
export RUST_LOG="${RUST_LOG:-webdrop=debug,tower_http=info}"

if [[ "$1" == "backend" ]]; then
	exec cargo run -p webdrop
fi

cargo build -p webdrop
cargo run -p webdrop &
backend=$!
trap 'kill $backend 2>/dev/null' TERM INT EXIT

npm run dev -w @webdrop/frontend
