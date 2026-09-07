#!/bin/sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
tauri_root="$repo_root/src-tauri"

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

if ! command -v sips >/dev/null 2>&1; then
  echo "macOS icon tools are unavailable. Install the Xcode Command Line Tools." >&2
  exit 1
fi

icon_source="$tauri_root/icons/icon.png"
icon_output="$tauri_root/icons/icon.icns"
sips -s format icns "$icon_source" --out "$icon_output" >/dev/null

cd "$repo_root"
"$cargo_bin" tauri build --bundles app,dmg

version=$(node -p "JSON.parse(require('fs').readFileSync('src-tauri/tauri.conf.json', 'utf8')).version")
app_path="$tauri_root/target/release/bundle/macos/Такт.app"
dmg_path=$(find "$tauri_root/target/release/bundle/dmg" -maxdepth 1 -type f -name '*.dmg' -print -quit)
if [ ! -d "$app_path" ] || [ -z "$dmg_path" ] || [ ! -f "$dmg_path" ]; then
  echo "Tauri did not produce the expected macOS bundles." >&2
  exit 1
fi

artifacts="$repo_root/artifacts/apps"
mkdir -p "$artifacts"
dmg_output="$artifacts/Takt-$version-macos-$artifact_arch.dmg"
zip_output="$artifacts/Takt-$version-macos-$artifact_arch.app.zip"
cp "$dmg_path" "$dmg_output"
ditto -c -k --sequesterRsrc --keepParent "$app_path" "$zip_output"

codesign --verify --deep --strict "$app_path"
hdiutil verify "$dmg_output" >/dev/null
shasum -a 256 "$dmg_output" "$zip_output"
printf 'Application: %s\nDisk image: %s\nArchive: %s\n' "$app_path" "$dmg_output" "$zip_output"
