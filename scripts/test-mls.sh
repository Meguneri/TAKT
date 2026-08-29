#!/bin/sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
manifest="$repo_root/crypto/takt-mls/Cargo.toml"

if command -v rustup >/dev/null 2>&1; then
  cargo_bin=$(rustup which cargo)
  rustc_bin=$(rustup which rustc)
  rustdoc_bin=$(rustup which rustdoc)
  toolchain_root=$(dirname -- "$(dirname -- "$rustc_bin")")
  env \
    RUSTC="$rustc_bin" \
    RUSTDOC="$rustdoc_bin" \
    DYLD_LIBRARY_PATH="$toolchain_root/lib" \
    "$cargo_bin" test --locked --manifest-path "$manifest"
else
  cargo test --locked --manifest-path "$manifest"
fi
