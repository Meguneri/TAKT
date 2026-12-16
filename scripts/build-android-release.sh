#!/bin/sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
if [ "${TAKT_UNSIGNED_RELEASE:-}" = 1 ]; then
  [ -z "${TAKT_ANDROID_KEYSTORE_PATH:-}${TAKT_ANDROID_KEY_ALIAS:-}${TAKT_ANDROID_KEY_PASSWORD:-}" ] || {
    echo "An unsigned build must not receive signing credentials." >&2; exit 1;
  }
elif [ -z "${TAKT_ANDROID_KEYSTORE_PATH:-}" ] || [ -z "${TAKT_ANDROID_KEY_ALIAS:-}" ] ||
   [ -z "${TAKT_ANDROID_KEY_PASSWORD:-}" ] || [ -z "${TAKT_ANDROID_CERT_SHA256:-}" ] ||
   [ -z "${TAKT_FIREBASE_CONFIG_PATH:-}" ]; then
  exec node "$repo_root/scripts/with-android-signing.mjs" sh "$0" "$@"
fi

if [ -z "${ANDROID_HOME:-}" ]; then
  for candidate in "$HOME/Library/Android/sdk" /opt/homebrew/share/android-commandlinetools; do
    if [ -d "$candidate/platforms" ] && [ -d "$candidate/build-tools" ]; then
      ANDROID_HOME=$candidate
      break
    fi
  done
fi
if [ -z "${JAVA_HOME:-}" ] && [ -x /usr/libexec/java_home ]; then
  JAVA_HOME=$(/usr/libexec/java_home -v 17 2>/dev/null || true)
fi
for name in ANDROID_HOME JAVA_HOME; do
  eval value=\${$name:-}
  [ -n "$value" ] && [ -d "$value" ] || { echo "$name is not configured." >&2; exit 1; }
done
export ANDROID_HOME JAVA_HOME
if ! command -v cargo >/dev/null 2>&1; then
  cargo_path=$(rustup which cargo 2>/dev/null || true)
  [ -x "$cargo_path" ] || { echo 'Cargo is not installed.' >&2; exit 1; }
  PATH=$(dirname -- "$cargo_path"):$PATH
  export PATH
fi
[ -x "$repo_root/node_modules/.bin/tauri" ] || { echo 'Tauri CLI is missing. Run npm ci before building.' >&2; exit 1; }
[ "${TAKT_UNSIGNED_RELEASE:-}" = 1 ] || [ -f "$TAKT_ANDROID_KEYSTORE_PATH" ] || { echo 'Android release keystore is missing.' >&2; exit 1; }
[ -f "$TAKT_FIREBASE_CONFIG_PATH" ] || { echo 'Firebase Android config is missing.' >&2; exit 1; }

android_root="$repo_root/src-tauri/gen/android"
firebase_target="$android_root/app/google-services.json"
mkdir -p "$(dirname -- "$firebase_target")"
if ! cmp -s "$TAKT_FIREBASE_CONFIG_PATH" "$firebase_target"; then
  cp "$TAKT_FIREBASE_CONFIG_PATH" "$firebase_target"
fi
command -v ffmpeg >/dev/null || { echo 'Install FFmpeg before release checks.' >&2; exit 1; }
build_tools=$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -n 1)
for tool in apksigner zipalign aapt; do
  [ -x "$build_tools/$tool" ] || { echo "Missing Android build tool: $tool" >&2; exit 1; }
done

if [ -z "${CARGO_TARGET_DIR:-}" ]; then
  CARGO_TARGET_DIR="$HOME/Library/Caches/Takt/build-cache/android-cargo-target"
fi
mkdir -p "$CARGO_TARGET_DIR"
CARGO_TARGET_DIR=$(CDPATH= cd -- "$CARGO_TARGET_DIR" && pwd -P)
case "$CARGO_TARGET_DIR/" in
  "$repo_root"/*) echo 'CARGO_TARGET_DIR must be outside the repository.' >&2; exit 1 ;;
esac
export CARGO_TARGET_DIR TAKT_ANDROID_KEYSTORE_PATH TAKT_ANDROID_KEY_ALIAS TAKT_ANDROID_KEY_PASSWORD
export TAKT_ANDROID_CERT_SHA256 TAKT_FIREBASE_CONFIG_PATH
export RUST_TEST_THREADS=1

cd "$repo_root"
export TAKT_NATIVE_ASSET_PROFILE=android
# Only a clean checkout receives a receipt. A unique path prevents stale reuse.
receipt="$repo_root/.build-temp/android-release-$$-$(date +%s).json"
unset TAKT_VERIFIED_RELEASE_RECEIPT
CARGO_TARGET_DIR="${TAKT_HOST_TEST_TARGET_DIR:-$CARGO_TARGET_DIR}" \
  node scripts/check-release.mjs --receipt-if-clean "$receipt"
if [ -f "$receipt" ]; then export TAKT_VERIFIED_RELEASE_RECEIPT="$receipt"; fi
set -- --apk
if [ "${TAKT_UNSIGNED_RELEASE:-}" != 1 ]; then set -- "$@" --aab; fi
"$repo_root/node_modules/.bin/tauri" android build "$@" --target aarch64 armv7 i686 x86_64 --ci

version=$(node -p "JSON.parse(require('fs').readFileSync('src-tauri/tauri.conf.json', 'utf8')).version")
apk="$android_root/app/build/outputs/apk/universal/release/app-universal-release.apk"
aab="$android_root/app/build/outputs/bundle/universalRelease/app-universal-release.aab"
if [ "${TAKT_UNSIGNED_RELEASE:-}" = 1 ]; then apk="${apk%.apk}-unsigned.apk"; fi
[ -s "$apk" ] || { echo "Universal APK was not produced: $apk" >&2; exit 1; }
[ "$(wc -c < "$apk" | tr -d ' ')" -le 157286400 ] || { echo 'APK exceeds 150 MiB.' >&2; exit 1; }
"$build_tools/zipalign" -c -P 16 4 "$apk"
"$build_tools/aapt" dump badging "$apk" | grep -F "package: name='chat.meguneri.takt'" | grep -F "versionName='$version'"
for abi in arm64-v8a armeabi-v7a x86 x86_64; do
  unzip -Z1 "$apk" | grep -Fx "lib/$abi/libtakt_lib.so" >/dev/null
done
if [ "${TAKT_UNSIGNED_RELEASE:-}" = 1 ]; then
  mkdir -p artifacts/unsigned
  output="artifacts/unsigned/Takt-$version-android-universal-unsigned.apk"
  cp "$apk" "$output"
  if command -v shasum >/dev/null; then shasum -a 256 "$output"; else sha256sum "$output"; fi
  exit 0
fi
[ -s "$aab" ] || { echo "Signed AAB was not produced: $aab" >&2; exit 1; }
verification=$($build_tools/apksigner verify --verbose --print-certs "$apk")
printf '%s\n' "$verification"
actual_certificate=$(printf '%s\n' "$verification" | sed -n 's/.*certificate SHA-256 digest: *//p' | head -n 1 | tr '[:lower:]' '[:upper:]')
expected_certificate=$(printf '%s' "$TAKT_ANDROID_CERT_SHA256" | tr '[:lower:]' '[:upper:]')
[ "$actual_certificate" = "$expected_certificate" ] || { echo 'APK certificate does not match the permanent Takt identity.' >&2; exit 1; }
"$JAVA_HOME/bin/jarsigner" -verify "$aab" >/dev/null

artifacts="$repo_root/artifacts/apps"
mkdir -p "$artifacts"
apk_output="$artifacts/Takt-$version-android-universal-release.apk"
aab_output="$artifacts/Takt-$version-android-universal-release.aab"
cp "$apk" "$apk_output"
cp "$aab" "$aab_output"
shasum -a 256 "$apk_output" "$aab_output"
printf 'Preserved Cargo, Gradle and JNI compilation caches for the next Android build.\n'
