#!/bin/sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
tauri_root="$repo_root/src-tauri"

if [ "${TAKT_UNSIGNED_RELEASE:-}" = 1 ]; then
  [ -z "${TAURI_SIGNING_PRIVATE_KEY:-}${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}" ] || { echo 'Unsigned build must not receive signing secrets.' >&2; exit 1; }
  TAKT_UPDATER_PUBLIC_KEY=$(cat "$repo_root/scripts/takt-updater.pub")
  export TAKT_UPDATER_PUBLIC_KEY
elif [ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ] || [ -z "${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}" ] || [ -z "${TAKT_UPDATER_PUBLIC_KEY:-}" ]; then
  exec node "$repo_root/scripts/with-updater-signing.mjs" sh "$0" "$@"
fi
decoded_updater_key=$(printf '%s' "$TAKT_UPDATER_PUBLIC_KEY" | base64 -D 2>/dev/null) || {
  echo "TAKT_UPDATER_PUBLIC_KEY is not valid base64." >&2
  exit 1
}
case "$decoded_updater_key" in
  'untrusted comment: minisign public key:'*) ;;
  *) echo "TAKT_UPDATER_PUBLIC_KEY does not contain a Minisign public key." >&2; exit 1 ;;
esac
unset decoded_updater_key

build_tmp=$(mktemp -d "${TMPDIR:-/tmp}/takt-build.XXXXXX")
updater_config="$build_tmp/tauri-updater.json"
cleanup_build_tmp() {
  rm -f -- "$updater_config"
  rmdir -- "$build_tmp"
}
trap cleanup_build_tmp EXIT
TAKT_UPDATER_CONFIG_PATH="$updater_config" node -e '
  const fs = require("fs");
  fs.writeFileSync(
    process.env.TAKT_UPDATER_CONFIG_PATH,
    JSON.stringify({ bundle: { createUpdaterArtifacts: process.env.TAKT_UNSIGNED_RELEASE !== "1" }, plugins: { updater: { pubkey: process.env.TAKT_UPDATER_PUBLIC_KEY } } })
  );
'

case "$(uname -m)" in
  arm64) artifact_arch="arm64"; rust_arch="aarch64" ;;
  x86_64) artifact_arch="x64"; rust_arch="x86_64" ;;
  *) echo "Unsupported macOS architecture: $(uname -m)" >&2; exit 1 ;;
esac

if command -v cargo >/dev/null 2>&1; then
  cargo_bin=$(command -v cargo)
elif [ -x "$HOME/.rustup/toolchains/stable-$rust_arch-apple-darwin/bin/cargo" ]; then
  cargo_bin="$HOME/.rustup/toolchains/stable-$rust_arch-apple-darwin/bin/cargo"
else
  echo "Cargo is not installed. Install Rust with rustup before building Takt." >&2
  exit 1
fi

cargo_directory=$(dirname -- "$cargo_bin")
export PATH="$cargo_directory:$HOME/.cargo/bin:$PATH"

if [ -x "$repo_root/node_modules/.bin/tauri" ]; then
  tauri_cli="$repo_root/node_modules/.bin/tauri"
elif command -v cargo-tauri >/dev/null 2>&1; then
  tauri_cli="$cargo_bin tauri"
else
  echo "Tauri CLI is missing. Run npm ci before building." >&2
  exit 1
fi

# Keep the reusable Cargo target outside the repository: repository cleanup
# removes generated intermediates but must not turn the next release into a
# cold compile. Never accept a target inside this checkout.
if [ -z "${CARGO_TARGET_DIR:-}" ]; then
  cargo_cache_root="$HOME/Library/Caches/Takt-build"
  legacy_target="$HOME/Library/Caches/Takt/build-cache/macos-cargo-target-$rust_arch"
  # Keep a previously warmed target when migrating from older build scripts.
  if [ -d "$legacy_target/release" ] && [ ! -d "$cargo_cache_root/macos-cargo-target-$rust_arch" ]; then
    cargo_cache_root=$(dirname -- "$legacy_target")
  fi
  CARGO_TARGET_DIR="$cargo_cache_root/macos-cargo-target-$rust_arch"
fi
mkdir -p "$CARGO_TARGET_DIR"
CARGO_TARGET_DIR=$(CDPATH= cd -- "$CARGO_TARGET_DIR" && pwd -P)
case "$CARGO_TARGET_DIR/" in
  "$repo_root"/*) echo "CARGO_TARGET_DIR must be outside the repository." >&2; exit 1 ;;
esac
export CARGO_TARGET_DIR
export RUST_TEST_THREADS=1
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-6}"
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export CARGO_PROFILE_RELEASE_LTO=thin CARGO_PROFILE_RELEASE_CODEGEN_UNITS=8

command -v ffmpeg >/dev/null || { echo 'Install FFmpeg before release checks.' >&2; exit 1; }
if ! command -v sips >/dev/null 2>&1; then
  echo "macOS icon tools are unavailable. Install the Xcode Command Line Tools." >&2
  exit 1
fi

icon_source="$tauri_root/icons/icon.png"
icon_output="$tauri_root/icons/icon.icns"
# A fresh checkout can write the PNG a moment after the tracked ICNS.
# Keep release inputs byte-for-byte clean for the build receipt.
if [ ! -s "$icon_output" ] || { [ "$icon_source" -nt "$icon_output" ] &&
    ! git -C "$repo_root" diff --quiet HEAD -- src-tauri/icons/icon.png; }; then
  sips -s format icns "$icon_source" --out "$icon_output" >/dev/null
fi

cd "$repo_root"
node scripts/macos-permissions.mjs --repair "$CARGO_TARGET_DIR"
# The shared release gate runs the serialized Cargo tests and prepares the
# native assets. Its receipt lets Tauri reuse those client checks for this commit.
if [ -z "${TAKT_RELEASE_RECEIPT:-}" ] && [ -z "$(git status --porcelain --untracked-files=normal)" ]; then
  export TAKT_RELEASE_RECEIPT="$repo_root/.build-temp/macos-release-receipt.json"
fi
env -u TAURI_SIGNING_PRIVATE_KEY -u TAURI_SIGNING_PRIVATE_KEY_PASSWORD node scripts/check-release.mjs
if [ -n "${TAKT_RELEASE_RECEIPT:-}" ]; then
  export TAKT_VERIFIED_RELEASE_RECEIPT="$TAKT_RELEASE_RECEIPT"
fi
# Browser tests cannot exercise WK popup configuration or panic=abort. Run the
# real native regression in release mode, using only an ephemeral localhost
# fixture and incognito store; never open the installed app or its data.
env -u TAURI_SIGNING_PRIVATE_KEY -u TAURI_SIGNING_PRIVATE_KEY_PASSWORD "$cargo_bin" run --manifest-path "$tauri_root/Cargo.toml" --locked --release --example pinterest_popup_regression
env -u TAURI_SIGNING_PRIVATE_KEY -u TAURI_SIGNING_PRIVATE_KEY_PASSWORD node scripts/audit-macos-picker.mjs
if [ "$tauri_cli" = "$cargo_bin tauri" ]; then
  "$cargo_bin" tauri build --bundles app,dmg --config "$updater_config"
else
  "$tauri_cli" build --bundles app,dmg --config "$updater_config"
fi

version=$(node -p "JSON.parse(require('fs').readFileSync('src-tauri/tauri.conf.json', 'utf8')).version")
app_path="$CARGO_TARGET_DIR/release/bundle/macos/Такт.app"
updater_path="$app_path.tar.gz"
updater_signature_path="$updater_path.sig"
if [ "${TAKT_UNSIGNED_RELEASE:-}" = 1 ]; then
  # Preserve the ad-hoc Apple code signature; only updater signing is deferred.
  codesign --verify --deep --strict "$app_path"
  COPYFILE_DISABLE=1 tar -czf "$updater_path" -C "$(dirname "$app_path")" "$(basename "$app_path")"
fi
dmg_dir="$CARGO_TARGET_DIR/release/bundle/dmg"
dmg_path=''
if [ -d "$dmg_dir" ]; then
  for candidate in "$dmg_dir"/*.dmg; do
    [ -f "$candidate" ] || continue
    case "${candidate##*/}" in
      *"_${version}_${rust_arch}.dmg"|*"_${version}_${artifact_arch}.dmg") ;;
      *) continue ;;
    esac
    [ "$candidate" -nt "$updater_config" ] || continue
    if [ -n "$dmg_path" ]; then
      echo "Multiple fresh macOS DMGs match $version/$rust_arch; refusing to publish an ambiguous bundle." >&2
      exit 1
    fi
    dmg_path="$candidate"
  done
fi
if [ ! -d "$app_path" ] || [ -z "$dmg_path" ] || [ ! -f "$updater_path" ] ||
   [ "$updater_path" -ot "$updater_config" ]; then
  echo "Tauri did not produce the expected macOS bundles." >&2
  exit 1
fi

if [ "${TAKT_UNSIGNED_RELEASE:-}" != 1 ] && { [ ! -f "$updater_signature_path" ] || [ "$updater_signature_path" -ot "$updater_config" ]; }; then
  echo 'Fresh updater signature is missing.' >&2; exit 1
fi
artifacts="$repo_root/artifacts/apps"
if [ "${TAKT_UNSIGNED_RELEASE:-}" = 1 ]; then artifacts="$repo_root/artifacts/unsigned"; fi
mkdir -p "$artifacts"
dmg_output="$artifacts/Takt-$version-macos-$artifact_arch.dmg"
zip_output="$artifacts/Takt-$version-macos-$artifact_arch.app.zip"
updater_output="$artifacts/Takt-$version-macos-$artifact_arch.app.tar.gz"
updater_signature_output="$updater_output.sig"
cp "$dmg_path" "$dmg_output"
cp "$updater_path" "$updater_output"
if [ "${TAKT_UNSIGNED_RELEASE:-}" != 1 ]; then cp "$updater_signature_path" "$updater_signature_output"; fi
if [ "${TAKT_MACOS_APP_ZIP:-${TAKT_UNSIGNED_RELEASE:-0}}" = 1 ]; then
  ditto -c -k --sequesterRsrc --keepParent "$app_path" "$zip_output"
  shasum -a 256 "$zip_output"
  printf 'Archive: %s\n' "$zip_output"
fi

codesign --verify --deep --strict "$app_path"
hdiutil verify "$dmg_output" >/dev/null
shasum -a 256 "$dmg_output" "$updater_output"
if [ "${TAKT_UNSIGNED_RELEASE:-}" != 1 ]; then shasum -a 256 "$updater_signature_output"; fi
printf 'Application: %s\nDisk image: %s\nUpdater: %s\n' "$app_path" "$dmg_output" "$updater_output"
if [ "${TAKT_UNSIGNED_RELEASE:-}" != 1 ]; then printf 'Updater signature: %s\n' "$updater_signature_output"; fi
printf 'Preserved Cargo and native compilation caches for the next macOS build.\n'
