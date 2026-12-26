#!/bin/sh
set -u
printf '\n  Uninstalling LocalMaxxer...\n'
say() { printf '  %s\n' "$*"; }

share="${XDG_DATA_HOME:-$HOME/.local/share}"
dir="${LMX_INSTALL_DIR:-$share/LocalMaxxer/app}"
if [ -x "$dir/localmaxxer" ] && [ -d "$dir/resources/app" ]; then
  pkill -f "$dir/" 2>/dev/null || true
  sleep 1
  rm -rf "$dir"
elif [ -e "$dir" ]; then
  say "$dir is not a LocalMaxxer install, so it was left alone."
fi
rm -f "$HOME/.local/bin/localmaxxer" "$share/applications/localmaxxer.desktop" "$share/icons/hicolor/256x256/apps/localmaxxer.png"
desk="$(xdg-user-dir DESKTOP 2>/dev/null || echo "$HOME/Desktop")"
rm -f "$desk/localmaxxer.desktop"
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$share/applications" >/dev/null 2>&1
if [ -f /etc/apparmor.d/localmaxxer ]; then
  say 'Removing the AppArmor rule (needs sudo)...'
  sudo sh -c 'apparmor_parser -R /etc/apparmor.d/localmaxxer 2>/dev/null; rm -f /etc/apparmor.d/localmaxxer' || say 'Could not remove /etc/apparmor.d/localmaxxer; delete it with sudo if you like.'
fi
data="${XDG_CONFIG_HOME:-$HOME/.config}/LocalMaxxer"
targets="$data
$share/LocalMaxxer"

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
  rmdir "$1/dense" 2>/dev/null
  rmdir "$1" 2>/dev/null
  rmdir "$(dirname "$1")" 2>/dev/null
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
  custom="$(sed -n 's/.*"modelsDir": *"\(\/[^"\\]*\)".*/\1/p' "$data/settings.json" | head -1)"
fi
loaded="$(model_dirs "$custom")"
shown="$targets"
[ -n "$loaded" ] && shown="$targets
$loaded"

found=""
printf '%s\n' "$shown" | while IFS= read -r t; do [ -n "$t" ] && [ -e "$t" ] && exit 1; done || found=1
if [ -n "$found" ]; then
  printf '\n  Your downloaded models, chats and settings are still on this computer:\n'
  printf '%s\n' "$shown" | while IFS= read -r t; do [ -n "$t" ] && [ -e "$t" ] && say "  $t"; done
  [ -n "$loaded" ] && say "Other files in $custom are kept."
fi
answer=n
if [ -n "$found" ] && ( exec </dev/tty ) 2>/dev/null; then
  printf '  Delete them too? This cannot be undone. [y/N] ' >/dev/tty
  read -r answer </dev/tty || answer=n
fi
case "$answer" in
  y|Y|yes|YES)
    rm -rf "$data" "$share/LocalMaxxer"
    printf '%s\n' "$loaded" | while IFS= read -r t; do [ -n "$t" ] && clear_model "$t"; done
    say 'Deleted models, chats and settings.' ;;
  *) [ -n "$found" ] && say 'Kept them. Reinstalling picks them up again.' ;;
esac
say 'LocalMaxxer was removed.'
echo
