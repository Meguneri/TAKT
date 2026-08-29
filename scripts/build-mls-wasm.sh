#!/bin/sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
crate="$repo_root/crypto/takt-mls"
output=${1:-"$crate/pkg"}

if ! command -v wasm-pack >/dev/null 2>&1; then
  echo "wasm-pack is required to build the Takt MLS probe" >&2
  exit 1
fi

if command -v rustup >/dev/null 2>&1; then
  cargo_bin=$(rustup which cargo)
  rustc_bin=$(rustup which rustc)
  toolchain_bin=$(dirname -- "$cargo_bin")
  toolchain_root=$(dirname -- "$(dirname -- "$rustc_bin")")
  PATH="$toolchain_bin:$PATH" DYLD_LIBRARY_PATH="$toolchain_root/lib" wasm-pack build \
    --target web --release --out-dir "$output" "$crate" --locked
else
  wasm-pack build --target web --release --out-dir "$output" "$crate" --locked
fi
