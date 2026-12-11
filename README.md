# Source Control for Herdr

A Herdr mod that shows every git repo under the focused folder, like VS Code's Source
Control with GitLens: changes per worktree and branch, commit graph, branches with
pull/push and a right-click menu, blame, file history and diffs.

![Source Control in Herdr: changes, diff, graph, branches, right-click menu and a confirmed force push](docs/demo.gif)

See [RECIPE.md](RECIPE.md) for what it shows and how it behaves.

## Install

Needs Herdr (herdr-app), git, curl, and jq or python3 for the layout step.

```sh
curl -fsSL https://raw.githubusercontent.com/sergiokarajallo/herdr-scm/master/install.sh | bash
```

- Downloads this repo to a temporary folder and copies `mods/scm` into
  `~/.config/herdr-app/mods/scm` (`HERDR_APP_HOME` picks another home). An existing copy is
  kept as `scm-backups/scm-<time>` in the Herdr home, never overwritten.
- With Herdr open, clones your `main` layout as `scm-main`, makes its **Changes** tab show
  Source Control, and switches to it. `ctrl-shift-l` switches layouts; your own layouts are untouched.
  If Herdr isn't open it says so; run it again later.
- Mod only, no layout: `curl -fsSL …/install.sh | bash -s -- --no-layout`, then open it from
  the palette: **Source Control**.
- Prefer to read it first? `curl -fsSL …/install.sh -o install.sh`, look, then `bash install.sh`.
  From a clone, `./install.sh` installs that checkout.

Update: run the same command again. Uninstall: delete `mods/scm`, `layouts/scm-main.json`
and `scm-backups/` from the Herdr home.

## About this mod

It runs `git` (and `find`, `stat`) through Herdr's `exec`, in the folders you open, on
local and remote machines. It fetches, pulls and pushes when you ask it to. Force pushes,
rebases and deletes ask for confirmation first.

## Develop

```sh
cd mods/scm && node --import ./.tests/register.mjs --test .tests/   # mod tests (recent node)
./tests/install.test.sh                                             # installer tests (needs jq)
herdr-app check mods/scm
```
