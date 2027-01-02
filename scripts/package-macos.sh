#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "${LMX_ROOT:-$(dirname "$0")/..}" && pwd)"
OUT="${LMX_OUT:-$ROOT/release}"
ELECTRON_VERSION=45.4.1
CHIP="${LMX_CHIP:-$(uname -m)}"
case "$CHIP" in
  arm64) CHIP=arm64; SLICE=arm64; TARGET=aarch64-apple-darwin; KIND="Apple Silicon"; ELECTRON_SHA256=d080c3b05a01bd16137f2c12ab9ebf083c577757fe846844ba325bafa8e8bdf4 ;;
  x64|x86_64) CHIP=x64; SLICE=x86_64; TARGET=x86_64-apple-darwin; KIND="Intel"; ELECTRON_SHA256=1c80d2ccf71b02c8fd9940fd09cafe88090a48c1bab0193c79b597b08d890e79 ;;
  *) echo "LMX_CHIP must be arm64 or x64" >&2; exit 1 ;;
esac
ELECTRON_ZIP="electron-v$ELECTRON_VERSION-darwin-$CHIP.zip"
MOLTENVK_VERSION=1.4.2
MOLTENVK_TAR=MoltenVK-macos.tar
MOLTENVK_SHA256=f95765a6229cb7b915990a2890ce12ebe36a730b021545d3d52ae69ce4c4024e
APP_ID=org.localmaxxer.app
NAME="LocalMaxxer-macos-$CHIP.dmg"
SIGN="${LMX_SIGN_ID:--}"
keychain=""

[ "$(uname -s)" = Darwin ] || { echo "Run this on a Mac." >&2; exit 1; }
version=$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$ROOT/app/package.json" | head -1)
echo "Packaging LocalMaxxer $version for $KIND"

if [ -z "${LMX_SKIP_BUILD:-}" ]; then
  (cd "$ROOT/app" && npm ci --ignore-scripts && npm run build)
  if [ -z "${LMX_GLSLANG:-}" ]; then LMX_GLSLANG="$(command -v glslang || command -v glslangValidator || true)"; export LMX_GLSLANG; fi
  [ -n "$LMX_GLSLANG" ] || { echo "glslang not found: install it or set LMX_GLSLANG" >&2; exit 1; }
  (cd "$ROOT/engine" && MACOSX_DEPLOYMENT_TARGET=13.0 RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=$HOME=~ --remap-path-prefix=$ROOT=." cargo build --release --target "$TARGET")
fi
engine="$ROOT/engine/target/$TARGET/release/lmx-engine"
[ -x "$engine" ] || engine="$ROOT/engine/target/release/lmx-engine"
[ -x "$engine" ] || { echo "Engine not built at $engine" >&2; exit 1; }
lipo "$engine" -verify_arch "$SLICE" || { echo "The engine at $engine is not built for $KIND" >&2; exit 1; }
[ -f "$ROOT/app/dist/main/main.js" ] || { echo "App not built (app/dist missing)" >&2; exit 1; }

work="$(mktemp -d)"
trap '[ -z "$keychain" ] || security delete-keychain "$keychain" 2>/dev/null; rm -rf "$work"' EXIT
fetch() {
  if [ -n "$1" ]; then cp "$1" "$3"; else curl -fsSL --retry 3 "$2" -o "$3"; fi
  echo "$4  $3" | shasum -a 256 -c - >/dev/null || { echo "$(basename "$3") failed its checksum" >&2; exit 1; }
}
fetch "${LMX_ELECTRON_ZIP:-}" "https://github.com/electron/electron/releases/download/v$ELECTRON_VERSION/$ELECTRON_ZIP" "$work/electron.zip" "$ELECTRON_SHA256"
fetch "${LMX_MOLTENVK_TAR:-}" "https://github.com/KhronosGroup/MoltenVK/releases/download/v$MOLTENVK_VERSION/$MOLTENVK_TAR" "$work/moltenvk.tar" "$MOLTENVK_SHA256"

stage="$work/stage"
mkdir -p "$stage" "$work/electron" "$work/moltenvk"
ditto -x -k "$work/electron.zip" "$work/electron"
tar -xf "$work/moltenvk.tar" -C "$work/moltenvk"
bundle="$stage/LocalMaxxer.app"
mv "$work/electron/Electron.app" "$bundle"
in="$bundle/Contents"
res="$in/Resources"
mv "$in/MacOS/Electron" "$in/MacOS/LocalMaxxer"
rm -rf "$res/default_app.asar" "$res/electron.icns"

plist() { /usr/libexec/PlistBuddy -c "$2" "$1" >/dev/null 2>&1; }
put() { plist "$1" "Set :$2 $3" || plist "$1" "Add :$2 string $3"; }
info="$in/Info.plist"
put "$info" CFBundleName LocalMaxxer
put "$info" CFBundleDisplayName LocalMaxxer
put "$info" CFBundleExecutable LocalMaxxer
put "$info" CFBundleIdentifier "$APP_ID"
put "$info" CFBundleIconFile icon.icns
put "$info" CFBundleIconName LocalMaxxer
put "$info" CFBundleShortVersionString "$version"
put "$info" CFBundleVersion "$version"
put "$info" LSApplicationCategoryType public.app-category.productivity
put "$info" NSHumanReadableCopyright "LocalMaxxer contributors"
put "$info" NSMicrophoneUsageDescription "LocalMaxxer turns your voice into text on this Mac. The recording never leaves it."
put "$info" NSAppleEventsUsageDescription "PC Maxxer opens and controls apps when you ask it to."
put "$info" NSDocumentsFolderUsageDescription "LocalMaxxer keeps the files the AI makes for you in Documents/LocalMaxxer."
put "$info" NSDesktopFolderUsageDescription "The AI can work with files on your Desktop when you ask it to."
put "$info" NSDownloadsFolderUsageDescription "The AI can work with files in your Downloads when you ask it to."
for k in ElectronAsarIntegrity NSCameraUsageDescription NSBluetoothAlwaysUsageDescription NSBluetoothPeripheralUsageDescription NSAudioCaptureUsageDescription; do plist "$info" "Delete :$k" || true; done

for old in "$in/Frameworks/Electron Helper"*.app; do
  kind="$(basename "$old" .app)"
  kind="${kind#Electron Helper}"
  new="$in/Frameworks/LocalMaxxer Helper$kind.app"
  mv "$old" "$new"
  mv "$new/Contents/MacOS/Electron Helper$kind" "$new/Contents/MacOS/LocalMaxxer Helper$kind"
  tail="$(printf '%s' "$kind" | tr -d ' ()' | tr '[:upper:]' '[:lower:]')"
  put "$new/Contents/Info.plist" CFBundleName "LocalMaxxer Helper$kind"
  put "$new/Contents/Info.plist" CFBundleDisplayName "LocalMaxxer Helper$kind"
  put "$new/Contents/Info.plist" CFBundleExecutable "LocalMaxxer Helper$kind"
  put "$new/Contents/Info.plist" CFBundleIdentifier "$APP_ID.helper${tail:+.$tail}"
done

app="$res/app"
mkdir -p "$app/assets" "$res/engine"
node -e '
  const p = require(process.argv[1]);
  const keep = ["name", "productName", "version", "description", "author", "license", "main", "desktopName", "updateRepo"];
  const o = {}; for (const k of keep) if (p[k] !== undefined) o[k] = p[k];
  require("fs").writeFileSync(process.argv[2], JSON.stringify(o, null, 2) + "\n");
' "$ROOT/app/package.json" "$app/package.json"
cp -R "$ROOT/app/dist" "$ROOT/app/ui" "$app/"
cp "$ROOT/app/assets/icon.png" "$app/assets/"
cp "$ROOT/app/assets/icon.icns" "$res/icon.icns"
cp "$ROOT/app/assets/icon.car" "$res/Assets.car"
cp "$engine" "$res/engine/lmx-engine"
strip -x "$res/engine/lmx-engine" 2>/dev/null || true
chmod 755 "$res/engine/lmx-engine"
if [ "$CHIP" = arm64 ]; then
  bash "$ROOT/engine/tinyasr/build.sh" "$res/engine/lmx-tinyasr"
  cp "$ROOT/engine/tinyasr/LICENSE" "$res/engine/LICENSE.TinyASR.txt"
  cp "$ROOT/engine/tinyasr/LICENSE.silero-vad" "$res/engine/LICENSE.silero-vad.txt"
fi
lipo "$work/moltenvk/MoltenVK/MoltenVK/dynamic/dylib/macOS/libMoltenVK.dylib" -thin "$SLICE" -output "$res/engine/libMoltenVK.dylib"
cp "$work/moltenvk/MoltenVK/LICENSE" "$res/engine/LICENSE.MoltenVK.txt"
cp "$work/electron/LICENSE" "$res/LICENSE.electron.txt"
cp "$work/electron/LICENSES.chromium.html" "$res/"
[ -f "$ROOT/LICENSE" ] && cp "$ROOT/LICENSE" "$res/LICENSE.txt"
[ -f "$ROOT/uninstall-macos.sh" ] && install -m 755 "$ROOT/uninstall-macos.sh" "$res/uninstall.sh"
find "$bundle" -name .DS_Store -delete
xattr -cr "$bundle"
touch "$bundle"

if [ -n "${LMX_SIGN_P12:-}" ]; then
  keychain="$work/sign.keychain-db"
  pass="$(uuidgen)"
  security create-keychain -p "$pass" "$keychain"
  security set-keychain-settings "$keychain"
  security unlock-keychain -p "$pass" "$keychain"
  security import "$LMX_SIGN_P12" -k "$keychain" -f pkcs12 -P "${LMX_SIGN_PASSWORD:-}" -T /usr/bin/codesign >/dev/null || { echo "The signing certificate or its password is wrong" >&2; exit 1; }
  security set-key-partition-list -S apple-tool:,apple: -s -k "$pass" "$keychain" >/dev/null
  lists=()
  while IFS= read -r item; do [ -z "$item" ] || lists+=("$item"); done < <(security list-keychains -d user | sed 's/^ *"//; s/"$//')
  security list-keychains -d user -s ${lists[@]+"${lists[@]}"} "$keychain"
  SIGN="$(security find-identity -p codesigning "$keychain" | sed -n 's/^ *[0-9]*) \([0-9A-F]\{40\}\) .*/\1/p' | head -1)"
  [ -n "$SIGN" ] || { echo "No signing certificate found in the file" >&2; exit 1; }
fi
sign() { codesign --force --timestamp=none ${keychain:+--keychain "$keychain"} --sign "$SIGN" "$@" 2>"$work/sign.log" || { cat "$work/sign.log" >&2; echo "Could not sign $*" >&2; exit 1; }; }
sign --identifier "$APP_ID.moltenvk" "$res/engine/libMoltenVK.dylib"
sign --identifier "$APP_ID.engine" "$res/engine/lmx-engine"
[ ! -f "$res/engine/lmx-tinyasr" ] || sign --identifier "$APP_ID.tinyasr" "$res/engine/lmx-tinyasr"
find "$in/Frameworks" -type f \( -name '*.dylib' -o -name '*.so' -o -name chrome_crashpad_handler -o -name ShipIt \) -print0 | while IFS= read -r -d '' f; do sign "$f"; done
for f in "$in/Frameworks/"*.framework; do sign "$f"; done
for f in "$in/Frameworks/"*.app; do sign "$f"; done
sign "$bundle"
codesign --verify --deep --strict "$bundle" || { echo "The signature does not check out" >&2; exit 1; }
if [ "$SIGN" = - ]; then echo "Signed without a certificate"; else echo "Signed with certificate $SIGN"; fi

mkdir -p "$OUT"
if [ -n "${LMX_APP_ONLY:-}" ]; then
  rm -rf "$OUT/LocalMaxxer.app"
  ditto "$bundle" "$OUT/LocalMaxxer.app"
  echo "Done: $OUT/LocalMaxxer.app"
  exit 0
fi
ln -s /Applications "$stage/Applications"
rm -f "$OUT/$NAME"
hdiutil create -quiet -volname LocalMaxxer -srcfolder "$stage" -fs HFS+ -format ULMO -ov "$OUT/$NAME"
(cd "$OUT" && shasum -a 256 "$NAME" > "$NAME.sha256")
echo "Done: $OUT/$NAME ($(du -m "$OUT/$NAME" | cut -f1) MB)"
echo "SHA-256: $(cut -d' ' -f1 "$OUT/$NAME.sha256")"
echo "Upload $NAME and $NAME.sha256 to the GitHub release tagged v$version."
