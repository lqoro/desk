#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
RUSTC="$(rustup which --toolchain stable rustc)" cargo build --locked --release --target wasm32-unknown-unknown
"${WASM_BINDGEN:-$HOME/.cargo/bin/wasm-bindgen}" --target web --out-dir docs --no-typescript \
  target/wasm32-unknown-unknown/release/ladder_desk.wasm
