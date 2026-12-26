#!/bin/bash
set -u
printf '\n  Uninstalling LocalMaxxer...\n'
say() { printf '  %s\n' "$*"; }

data="$HOME/Library/Application Support/LocalMaxxer"
models="$data/models"
app="${LMX_INSTALL_DIR:-/Applications/LocalMaxxer.app}"
[ -e "$app" ] || [ -n "${LMX_INSTALL_DIR:-}" ] || app="$HOME/Applications/LocalMaxxer.app"

is_app() { [ -d "$1" ] && [ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$1/Contents/Info.plist" 2>/dev/null)" = org.localmaxxer.app ]; }
ours() {
  [ -f "$1/manifest.json" ] && [ ! -L "$1/manifest.json" ] && grep -q '"repo"' "$1/manifest.json" && grep -q '"revision"' "$1/manifest.json" && grep -q '"sha256"' "$1/manifest.json"
}
model_file() {
  case "$2" in *.[gG][gG][uU][fF]) return 0 ;; esac
  case "${1%/*}" in */hf-*) return 1 ;; esac
  return 0
}
unfinished() {
  for p in "$1"/*.part.sums "$1"/*.part.sha; do
    [ -f "$p" ] && model_file "$1" "${p%.part.*}" && return 0
  done
  return 1
}
clear_model() {
  [ ! -L "$1" ] && [ ! -L "${1%/*}" ] || return 0
  if ours "$1"; then
    grep -o '"file": *"[^"/]*"' "$1/manifest.json" | sed 's/^"file": *"//; s/"$//' | while IFS= read -r n; do
      case "$n" in ''|.|..) continue ;; esac
      model_file "$1" "$n" || continue
      for e in '' .sums .sha .part .part.sums .part.sha; do rm -f "$1/$n$e"; done
      if [ "$n" = drafter.bin ] && [ ! -L "$1/dense" ]; then
        rm -f "$1"/dense/output.weight "$1"/dense/blk.[0-9]*.weight
      fi
    done
    rm -f "$1/manifest.json" "$1/manifest.json.tmp" "$1/manifest.json.new"
  fi
  for p in "$1"/*.part.sums "$1"/*.part.sha; do
    [ -f "$p" ] && model_file "$1" "${p%.part.*}" && rm -f "$p" "${p%.*}"
  done
  case "${1%/*}" in */hf-*) rmdir "$1" "${1%/*}" 2>/dev/null; return 0 ;; esac
  for p in "$1"/start-*.bin "$1"/start-*.new "$1"/start-*.tmp; do
    n="${p##*/start-}"
    case "${n%.*}" in *[!0-9a-f]*|'') ;; *) rm -f "$p" ;; esac
  done
  for n in expert-usage opening; do rm -f "$1/$n.bin" "$1/$n.new" "$1/$n.tmp"; done
  tidy "$1/dense"
  tidy "$1"
  tidy "$(dirname "$1")"
}
tidy() {
  [ -d "$1" ] && [ ! -L "$1" ] || return 0
  [ "$(ls -A "$1" 2>/dev/null)" = .DS_Store ] && rm -f "$1/.DS_Store"
  rmdir "$1" 2>/dev/null
  return 0
}
variants() {
  printf '%s\n' qwen4-35b-a3b/ggml-org-Q4_K_M qwen4-35b-a3b/unsloth-UD-IQ2_XXS qwen4-35b-a3b/unsloth-UD-Q5_K_M qwen4-35b-a3b/ggml-org-Q8_0 qwen4-35b-a3b/turbo \
    lfm2.5-8b-a1b/LiquidAI-Q4_K_M deepseek-v4.1-flash/unsloth-UD-IQ1_S whisper/base whisper/small whisper/turbo kokoro/v1 \
    qwen-image-2.1-turbo/dit qwen-image-2.1-turbo/dit-q8 qwen-image-2.1-turbo/te qwen-image-2.1-turbo/vae
  if [ -f "$data/catalog.json" ]; then
    grep -Eo '"(model|dir)": *"[^"]*"' "$data/catalog.json" | awk -F'"' '
      function safe(s) { return s ~ /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/ }
      $2 == "model" { m = $4 }
      $2 == "dir" && safe(m) && safe($4) { print m "/" $4; m = "" }'
  fi
}
model_dirs() {
  [ -d "$1" ] && [ ! -L "$1" ] || return 0
  variants | while IFS= read -r v; do
    f="$1/$v"
    [ -d "$f" ] && [ ! -L "$f" ] && [ ! -L "${f%/*}" ] || continue
    if ours "$f" || unfinished "$f"; then printf '%s\n' "$f"; fi
  done
}

custom=""
if [ -f "$data/settings.json" ]; then
  custom="$(plutil -extract modelsDir raw -o - "$data/settings.json" 2>/dev/null)" || custom=""
  case "$custom" in *$'\n'*) custom="" ;; /*) ;; *) custom="" ;; esac
fi
[ "$custom" = "$models" ] && custom=""

if is_app "$app"; then
  if pgrep -f "$app/Contents/" >/dev/null 2>&1; then
    say 'Closing LocalMaxxer...'
    pkill -f "$app/Contents/" 2>/dev/null
    sleep 2
    pkill -9 -f "$app/Contents/" 2>/dev/null
  fi
  rm -rf "$app" 2>/dev/null
  if [ -e "$app" ]; then say "Could not remove $app. Drag it to the Trash."; else say "Removed $app"; fi
elif [ -e "$app" ]; then
  say "$app is not LocalMaxxer, so it was left alone."
fi

loaded="$(model_dirs "$models"; [ -n "$custom" ] && model_dirs "$custom")"
found=""
{ [ -e "$data" ] || [ -n "$loaded" ]; } && found=1
if [ -n "$found" ]; then
  printf '\n  Your downloaded models, chats and settings are still on this Mac:\n'
  [ -e "$data" ] && say "  $data"
  printf '%s\n' "$loaded" | while IFS= read -r t; do [ -n "$t" ] && say "  $t"; done
  [ -n "$custom" ] && say "Other files in $custom are kept."
fi
answer=n
if [ -n "$found" ] && ( exec </dev/tty ) 2>/dev/null; then
  printf '  Delete them too? This cannot be undone. [y/N] ' >/dev/tty
  read -r answer </dev/tty || answer=n
fi
case "$answer" in
  y|Y|yes|YES)
    printf '%s\n' "$loaded" | while IFS= read -r t; do [ -n "$t" ] && clear_model "$t"; done
    tidy "$models"
    if [ -d "$data" ]; then
      find "$data" -mindepth 1 -maxdepth 1 ! -name models -exec rm -rf {} +
      tidy "$data"
    fi
    rm -f "$HOME/Library/Application Support/localmaxxer-panic.json" "$HOME/Library/Preferences/org.localmaxxer.app.plist"
    rm -rf "$HOME/Library/Caches/org.localmaxxer.app" "$HOME/Library/Saved Application State/org.localmaxxer.app.savedState" "$HOME/Library/HTTPStorages/org.localmaxxer.app"
    say 'Deleted models, chats and settings.'
    [ -d "$models" ] && say "Files that are not from LocalMaxxer were kept in $models" ;;
  *) [ -n "$found" ] && say 'Kept them. Reinstalling picks them up again.' ;;
esac
say 'LocalMaxxer was removed.'
echo
