# Source Control

A right-sidebar Source Control panel for Herdr, in the spirit of VS Code's Source Control
plus GitLens. It finds every git repo under the folder of the focused terminal and shows
each one as a tree: worktrees and their changes, branches against the base branch, a
commit graph, and local/remote branches, stashes and tags with pull, push and a
right-click menu. Diffs, commits, blame and file history open in a viewer pane beside it.

![Source Control](preview.png)

## What you see

- **Header:** a branch logo, "Source Control", a badge with the total count of changed
  files, and a refresh button. Under it three tabs: **Changes**, **Graph**, **Branches**,
  then the scanned folder in dim text (`~/…`, or `machine:/path` on another machine).
- **Changes:** one row per repo (chevron, name, current branch, "N worktrees", change
  badge). Open, a repo lists its worktrees, most recently committed to or edited first.
  Each worktree row: branch name coloured by sync state, a short state tag (`↑2`, `↓1`,
  `↓1 ↑2 diverged`, `unpublished`, `gone`), the path (or "main worktree"), its age
  (`5m`, `2h`, `3d`) and a change badge. Open, a worktree shows a commit box (message
  input, Commit button) and the groups **Merge conflicts**, **Staged changes**,
  **Changes**, each foldable, with file rows (name, dim folder, status letter in colour:
  M, A, D, R, U). Below the worktrees, **Branches vs <base>**: local branches not checked
  out, with "N ahead, M behind base"; open, a branch lists the files it changed.
- **Graph:** a tree of repos; each opens a commit graph of all branches (50 commits,
  "Load more" adds 100). Rows are 24px: coloured lanes and dots, subject, ref badges,
  author and relative time.
- **Branches:** a tree of repos; each opens **Local**, **Remote** (folded), **Stashes**,
  **Tags** (folded). Branch rows open to list their last 25 commits ("Load more" +50).
- **Viewer pane:** a diff (old/new line numbers, green/red rows), a commit (message, file
  list, per-file diff), a branch-vs-base comparison, blame with a GitLens-style heat
  stripe (newer lines stronger), and file history. A Back button walks the stack.
- **Right-click menu:** a 300px popup at the pointer with the branch name and its state as
  title.

### Sync state colours (theme ANSI colours)

synced: foreground · ahead: ansi2 (green) · behind: ansi6 (cyan) · diverged: ansi3
(yellow) · unpublished: ansi5 (purple) · upstream gone: ansi1 (red) · detached: muted.
Hovering the tag explains it, for example: "Diverged from origin/main: 2 commits to push
and 1 to pull. After a rebase or amend, force push (with lease)…".

Commits use the same colours, in the Graph and in a branch's commit list: not pushed yet
(on a branch with an upstream, on no remote) ahead green; on an upstream but on no local
branch behind cyan; on no remote and only on unpublished branches purple. Pushed commits
stay plain, and so does every commit in a repo with no remote. The commit's tooltip says
which (from `git rev-list … --not --remotes` / `--not --branches`, at most 2000 each).

## How it behaves

- Rescans when the focused terminal's folder changes (depth 4, skipping node_modules,
  .venv, venv, target, dist, build, .cache, .terraform, vendor, .next). Focusing a mod
  pane does not rescan. Repos with up to 3 worktrees, or containing the focused folder,
  start open.
- Watches local worktrees for file changes; every 10 s it relists worktrees and refreshes
  what is due. Open branch commit lists and an open graph reload when a branch or tag
  moved, so commits made in a terminal show up. Works on remote machines through `exec`'s `on`.
- Hover a file: stage/unstage, discard (asks), open diff. Hover a worktree: pull, push
  (becomes force push with lease, confirmed, when diverged), fetch. Hover a branch:
  pull/push, go to its worktree, check out, delete (asks). Remote: check out. Stash:
  apply, pop, drop (asks).
- While an action runs its row shows a spinner, and so does its repo row; errors show as
  a notification.
- **Right-click** a worktree, a branch (Changes or Branches tab) or a remote branch:
  Pull from upstream (disabled without one), Push / Publish to origin (plain push),
  Fetch all remotes; a red **Push options** section with Force push (with lease) and
  Force push (overwrite); Check out / Show worktree, Merge into current, Rebase current
  onto it; Delete branch, Force delete, Delete the remote branch; Remove worktree for a
  linked worktree. Items marked ⚠ show a red confirm bar under the row, saying what will
  be lost; nothing runs until its button is pressed. ↑/↓, Enter and Esc work in the menu.
- Clicking a file, commit, blame line or history entry opens or updates the viewer pane
  (split right in the focused tab if there is none).

## Built from

- One mod, `scm`, `place: "none"`, palette entries "Source Control" (`mod.open`) and
  "Source Control viewer pane" (`pane.split` with `props {view:"viewer"}`).
- `main.js` picks a part by `props().view`: none → sidebar, `"viewer"` → viewer,
  `"menu"` → right-click menu.
- `git.js`: pure parsers (porcelain v2 status, log, graph lanes, blame, refs, stashes,
  worktrees, name-status, diff rows, branch state, activity order). `repo.js`: git calls
  through `exec` (reads use `--no-optional-locks -c core.fsmonitor=false`).
  `sidebar.js`, `viewer.js`, `menu.js`, `ui.js`: the views. `icons/*.svg`: the art.
- herdr: `exec`, `focused`, `spaces`, `panes`, `watchFolder`, `shared`/`setShared`
  (`scm.target` for the viewer, `scm.menuPick` for menu picks), `openOverlay`/
  `closeOverlay` (popup menu), `run("scm.menu")` + `nextCommand()`, `notify`, `theme`.
- Layout: a clone of `main` whose right panel's `changes` block has content
  `{ "mod": "scm", "props": { "bare": true } }`, so the tab bar's Changes button opens it.
- Programs: `git`, `find`, `stat`.

## Watch out

- Virtual-list rows cannot take `on_click` or tooltips: use the list's `on_item_click`.
- `flex_shrink` needs a number; a box whose children are all absolute needs an explicit
  `.h()`; create `InputState` in `init` or handlers, never in `render`.
- `place: "right"` auto-docks a second copy next to the layout's block: keep `none`.
- `nextCommand()` gives only the command name: pass menu picks through shared state.
- When the upstream is gone, porcelain v2 omits the `branch.ab` line.
- Pull on a branch that is not checked out is `git fetch <remote> <b>:<b>` (fast-forward only).
- Pause only the periodic polling while `window().active` is false; first loads of an opened
  section must still run, or a background window shows "Loading…" until focused.
- `git log --all` includes `refs/stash` and its "index on …" commits: pass `--exclude=refs/stash`.
- A focused mod pane (the viewer) has no folder: follow a terminal in the same tab instead.
- Menu titles are one line: a multi-line tooltip used as a title overflows the header.

## Done when

- Under a folder with several repos, Changes lists each, with worktrees and change counts.
- Editing a file updates its worktree's badge within seconds and moves it to the top.
- Clicking a changed file opens its diff in a viewer pane on the right.
- Graph and Branches open per repo; a branch opens to its commits.
- An unpublished branch is purple, a gone upstream red; hover explains the state.
- Right-clicking a branch opens the menu; Fetch runs; Force push shows a confirm bar first,
  and pressing it moves the remote branch.
- With the viewer focused after a restart, the sidebar still shows the tab's terminal folder.
