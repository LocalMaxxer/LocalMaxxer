#!/bin/sh
set -u
printf '\n  Uninstalling LocalMaxxer...\n'
say() { printf '  %s\n' "$*"; }

share="${XDG_DATA_HOME:-$HOME/.local/share}"
dir="${LMX_INSTALL_DIR:-$share/LocalMaxxer/app}"
if [ -x "$dir/localmaxxer" ] && [ -d "$dir/resources/app" ]; then
  for p in $(pgrep -f "$dir/" 2>/dev/null); do [ "$p" = "$$" ] || [ "$p" = "$PPID" ] || kill "$p" 2>/dev/null; done
  sleep 1
  rm -rf "$dir"
elif [ -e "$dir" ]; then
  say "$dir is not a LocalMaxxer install, so it was left alone."
fi
lmx="$HOME/.local/bin/lmx"
if [ -f "$lmx" ] && grep -q '^# LocalMaxxer lmx launcher$' "$lmx" 2>/dev/null; then rm -f "$lmx"; fi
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
  [ -f "$1/manifest.json" ] && grep -q '"repo"' "$1/manifest.json" && grep -q '"revision"' "$1/manifest.json" && grep -q '"sha256"' "$1/manifest.json"
}
names() {
  ours "$1" && grep -o '"file": *"[^"/]*"' "$1/manifest.json" | sed 's/^"file": *"//; s/"$//'
  for p in "$1"/*.part.sums "$1"/*.part.sha; do
    [ -f "$p" ] && basename "${p%.part.*}"
  done
}
clear_model() {
  list="$(names "$1")"
  ours "$1" && rm -f "$1/manifest.json" "$1/manifest.json.tmp" "$1/manifest.json.new"
  printf '%s\n' "$list" | while IFS= read -r n; do
    case "$n" in ''|.|..) continue ;; esac
    for e in '' .sums .sha .part .part.sums .part.sha; do rm -f "$1/$n$e"; done
    [ "$n" = drafter.bin ] && rm -f "$1"/dense/* 2>/dev/null
  done
  for p in "$1"/start-*.bin "$1"/start-*.new "$1"/start-*.tmp; do
    n="${p##*/start-}"
    case "${n%.*}" in *[!0-9a-f]*|'') ;; *) rm -f "$p" ;; esac
  done
  for n in expert-usage opening; do rm -f "$1/$n.bin" "$1/$n.new" "$1/$n.tmp"; done
  rmdir "$1/dense" 2>/dev/null
  rmdir "$1" 2>/dev/null
  rmdir "$(dirname "$1")" 2>/dev/null
}

custom=""
if [ -f "$data/settings.json" ]; then
  custom="$(sed -n 's/.*"modelsDir": *"\([^"]*\)".*/\1/p' "$data/settings.json" | head -1)"
fi
loaded=""
if [ -n "$custom" ] && [ -d "$custom" ]; then
  loaded="$(find "$custom" -mindepth 2 -maxdepth 2 -type d 2>/dev/null | while IFS= read -r f; do
    if ours "$f"; then
      printf '%s\n' "$f"
      continue
    fi
    for p in "$f"/*.part.sums "$f"/*.part.sha; do
      if [ -f "$p" ]; then
        printf '%s\n' "$f"
        break
      fi
    done
  done)"
fi
shown="$targets"
[ -n "$loaded" ] && shown="$targets
$loaded"

found=""
echo "$shown" | while IFS= read -r t; do [ -n "$t" ] && [ -e "$t" ] && exit 1; done || found=1
if [ -n "$found" ]; then
  printf '\n  Your downloaded models, chats and settings are still on this computer:\n'
  echo "$shown" | while IFS= read -r t; do [ -n "$t" ] && [ -e "$t" ] && say "  $t"; done
  [ -n "$loaded" ] && say "Other files in $custom are kept."
fi
answer=n
if [ -n "$found" ] && ( exec </dev/tty ) 2>/dev/null; then
  printf '  Delete them too? This cannot be undone. [y/N] ' >/dev/tty
  read -r answer </dev/tty || answer=n
fi
case "$answer" in
  y|Y|yes|YES)
    echo "$targets" | while IFS= read -r t; do [ -n "$t" ] && [ -e "$t" ] && rm -rf "$t"; done
    echo "$loaded" | while IFS= read -r t; do [ -n "$t" ] && clear_model "$t"; done
    say 'Deleted models, chats and settings.' ;;
  *) [ -n "$found" ] && say 'Kept them. Reinstalling picks them up again.' ;;
esac
say 'LocalMaxxer was removed.'
echo
