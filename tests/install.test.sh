#!/usr/bin/env bash
# Installs into a throwaway herdr home and checks the result. No running window needed:
# the layout step is tested by patching a copy of a layout file directly.
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
fail() { echo "FAIL: $*"; exit 1; }

# 1. Fresh install copies the mod, without dev files.
HERDR_APP_HOME="$tmp/home" "$here/install.sh" --no-layout >/dev/null
[ -f "$tmp/home/mods/scm/main.js" ] || fail "mod not copied"
[ -f "$tmp/home/mods/scm/icons/branch.svg" ] || fail "icons not copied"
[ ! -e "$tmp/home/mods/scm/.tests" ] || fail "tests copied"

# 2. Reinstall keeps the old copy as a backup instead of overwriting it.
echo "// local edit" >> "$tmp/home/mods/scm/main.js"
HERDR_APP_HOME="$tmp/home" "$here/install.sh" --no-layout >/dev/null
ls -d "$tmp"/home/scm-backups/scm-* >/dev/null 2>&1 || fail "no backup on reinstall"
grep -q "local edit" "$tmp"/home/scm-backups/scm-*/main.js || fail "backup lost the edit"
[ "$(ls "$tmp/home/mods")" = "scm" ] || fail "backup left in mods/, where Herdr would load it as a mod"
! grep -q "local edit" "$tmp/home/mods/scm/main.js" || fail "reinstall kept the old file"

# 3. The layout patch swaps the Changes block's mod for scm and leaves the rest alone.
cat > "$tmp/l.json" <<'J'
{"id":"root","children":[{"id":"changes","type":"block","content":{"mod":"changes"}},{"id":"files","type":"block","content":{"mod":"files"}}]}
J
"$here/install.sh" --patch-layout "$tmp/l.json"
jq -e '.children[0].content == {"mod":"scm","props":{"bare":true}}' "$tmp/l.json" >/dev/null || fail "changes block not patched"
jq -e '.children[1].content.mod == "files"' "$tmp/l.json" >/dev/null || fail "other block changed"

# 4. Piped from curl (no clone): the script downloads the repo tarball and installs from it.
mkdir -p "$tmp/src" "$tmp/empty"
tar -C "$here/.." -czf "$tmp/src/herdr-scm.tar.gz" --exclude=.git "$(basename "$here")"
(cd "$tmp/empty" && HERDR_SCM_TARBALL="file://$tmp/src/herdr-scm.tar.gz" HERDR_APP_HOME="$tmp/piped" \
  bash -s -- --no-layout < "$here/install.sh" >/dev/null)
[ -f "$tmp/piped/mods/scm/main.js" ] || fail "piped install did not install the mod"
[ -z "$(ls -A "$tmp/empty")" ] || fail "piped install left files in the current folder"

echo "install tests pass"
