#!/usr/bin/env bash
# Installs the scm (Source Control) mod into Herdr.
#
#   ./install.sh               copy the mod, then make a "scm-main" layout whose Changes tab is Source Control
#   ./install.sh --no-layout   copy the mod only (open it from the palette: "Source Control")
#
# HERDR_APP_HOME picks another Herdr home (default ~/.config/herdr-app).
# An installed copy is never overwritten: it is moved to scm-backups/scm-<time> first.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
home=${HERDR_APP_HOME:-$HOME/.config/herdr-app}
layout=scm-main

# The Changes block of a layout file shows scm instead of Herdr's changes mod.
patch_layout() {
  local file=$1 tmp
  tmp=$(mktemp)
  if command -v jq >/dev/null; then
    jq 'walk(if type == "object" and .id == "changes" and .content.mod? == "changes"
             then .content = {"mod": "scm", "props": {"bare": true}} else . end)' "$file" > "$tmp"
  elif command -v python3 >/dev/null; then
    python3 - "$file" > "$tmp" <<'PY'
import json, sys
def walk(n):
    if isinstance(n, dict):
        if n.get("id") == "changes" and isinstance(n.get("content"), dict) and n["content"].get("mod") == "changes":
            n["content"] = {"mod": "scm", "props": {"bare": True}}
        for v in n.values(): walk(v)
    elif isinstance(n, list):
        for v in n: walk(v)
    return n
print(json.dumps(walk(json.load(open(sys.argv[1]))), indent=2))
PY
  else
    rm -f "$tmp"; echo "Needs jq or python3 to edit $file." >&2; return 1
  fi
  mv "$tmp" "$file"
}

install_mod() {
  local dest=$home/mods/scm
  mkdir -p "$home/mods"
  if [ -e "$dest" ]; then
    # Outside mods/, or Herdr would load the backup as a second mod.
    local backup="$home/scm-backups/scm-$(date +%Y%m%d-%H%M%S)"
    mkdir -p "$home/scm-backups"
    mv "$dest" "$backup"
    echo "Kept the installed copy as $backup"
  fi
  cp -R "$here/mods/scm" "$dest"
  rm -rf "$dest/.tests" "$dest/gpui-kit.d.ts" "$dest/jsconfig.json"
  echo "Installed the mod in $dest"
  if command -v herdr-app >/dev/null; then herdr-app check "$dest"; fi
}

# Clone the person's main layout as scm-main (needs the Herdr window open), point its Changes tab at scm, show it.
install_layout() {
  local file=$home/layouts/$layout.json
  if [ ! -e "$file" ]; then
    if ! herdr-app do layout.clone "{\"name\":\"main\",\"as\":\"$layout\"}" >/dev/null 2>&1 || [ ! -e "$file" ]; then
      echo "Open Herdr and run ./install.sh again to add the $layout layout (or use the palette: Source Control)." >&2
      return 0
    fi
  fi
  patch_layout "$file"
  herdr-app do layout.switch "{\"name\":\"$layout\"}" >/dev/null 2>&1 || true
  echo "Layout $layout: its Changes tab is Source Control (ctrl-shift-l switches layouts)."
}

case "${1:-}" in
  --patch-layout) patch_layout "$2" ;;
  --no-layout) install_mod ;;
  "") install_mod; install_layout ;;
  *) sed -n '2,9p' "$0"; exit 1 ;;
esac
