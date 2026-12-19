#!/usr/bin/env bash
# Build a single self-contained binary (frontend embedded) into ./release.

set -Eeo pipefail

cd "$(dirname "$0")/.."

npm ci
npm run build:bundle

target="$(rustc -vV | sed -n 's/^host: //p')"
rm -rf release
mkdir release
cp target/release/webdrop "release/webdrop-${target}"
cp .env.example release/
./release/"webdrop-${target}" --version
tar -czf "webdrop-${target}.tar.gz" -C release .
