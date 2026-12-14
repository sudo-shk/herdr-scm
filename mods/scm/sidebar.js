// The Source Control sidebar: every repo under the focused folder, its changes,
// the commit graph and branches/stashes, like VS Code's Source Control and GitLens.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { spaces, panes, focused, window, watchFolder, notify, checking, home, openOverlay, nextCommand, shared } from "herdr";
import * as git from "./repo.js";
import { graphRows, relativeTime, branchState, byActivity, shortTime, vsBase, movedLogs, COMMIT_TIPS } from "./git.js";
import { menuHeight } from "./menu.js";
import { whereFocused } from "./where.js";
import { icon, iconButton, button, statusColor, graphCell, refBadge, openViewer, stateColor, stateTag } from "./ui.js";

const POLL = 10000;
const base = (p) => p.split("/").pop();
const tilde = (p) => (p.startsWith(home() + "/") ? "~" + p.slice(home().length) : p);
// A checkout's sync state from its status (null until its status is in).
// A commit not in sync with a remote, in its branch-state colour (null when synced or not known yet).
const commitPaint = (repo, c, t) => { const kind = repo.states?.get(c.sha); return kind ? { color: stateColor(kind, t), tip: COMMIT_TIPS[kind] } : null; };
const commitTip = (c, now, paint) => `${c.sha.slice(0, 8)} · ${c.author} · ${relativeTime(c.time, now)}${paint ? ` · ${paint.tip}` : ""}\n${c.subject}`;
const checkoutState = (s) => s && branchState({ upstream: s.upstream, gone: s.gone, ahead: s.ahead, behind: s.behind, detached: !s.hasHead || s.head?.startsWith("(") });
// When a checkout or branch was last committed to or edited (seconds), or null.
const activity = (x) => (x.commitTime || x.editTime ? Math.max(x.commitTime ?? 0, x.editTime ?? 0) : null);
const changeCount = (s) => (s ? s.staged.length + s.unstaged.length + s.conflicts.length : 0);

const location = () => whereFocused(spaces(), focused(), panes());

// Glossary: a *repo* is one git repository; a *checkout* is one of its working trees
// (the main one and any `git worktree`), each with its own branch and changes; a repo's
// *branches* here are the local ones not checked out anywhere, shown against its base branch.
export class Sidebar {
  init(cx) {
    this.tab = "changes";
    this.repos = new Map(); // repo root -> { root, on, name, open, checkouts: [path], branches }
    this.checkouts = new Map(); // path -> { root: path, on, repo, branch, main, status, open, ... }
    this.collapsed = new Set();
    this.busy = new Set();
    this.hover = null;
    this.confirm = null; // { key, text, label, run }
    this.prompt = null; // { kind: "branch" | "stash", root: repo root }
    this.expanded = new Set(); // "graph:<root>" / "refs:<root>": repos open in the Graph and Branches trees
    this.message = "";
    this.input = InputState.new({ placeholder: "Message (Enter to commit)" });
    this.input.on("change", (_e, cx) => { const had = !!this.message.trim(); this.message = this.input.value(); if (had !== !!this.message.trim()) cx.notify(); });
    this.input.on("submit", (_e, cx) => this.commit(cx));
    this.prompts = { branch: InputState.new({ placeholder: "New branch name" }), stash: InputState.new({ placeholder: "Stash message (optional)" }) };
    for (const input of Object.values(this.prompts)) input.on("submit", (_e, cx) => this.submitPrompt(cx));
    if (checking()) return;
    cx.timer.every(1000, (cx) => this.tick(cx));
    this.tick(cx);
    // A right-click menu (another copy, in a popup) hands the picked item back with "scm.menu".
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        const pick = shared("scm.menuPick");
        if (command === "menu" && pick && this.menu?.id === pick.id) { const run = this.menu.actions[pick.key]; this.menu = null; run?.(cx); }
        cx.notify();
      }
    });
  }

  // --- right-click menus ---

  // entries: { label, icon, hint, run(cx), danger: "confirm text" } | "-" | { header }.
  // A danger entry asks first, in the confirm bar under the row it was opened on (rowKey).
  openMenu(title, rowKey, entries) {
    const id = `${Date.now()}-${Math.random()}`, actions = {}, items = [];
    entries.filter(Boolean).forEach((e, i) => {
      if (e === "-") return items.push({ separator: true });
      if (e.header) return items.push({ header: e.header, danger: e.danger });
      const key = String(i);
      actions[key] = e.danger ? (cx) => this.ask(`menu:${rowKey}`, e.danger, e.confirm ?? e.label, e.run, cx) : e.run;
      items.push({ key, label: e.label, icon: e.icon, hint: e.hint, danger: Boolean(e.danger), disabled: !e.run });
    });
    while (items.at(-1)?.separator) items.pop();
    this.menu = { id, actions };
    openOverlay({ mod: "scm", kind: "popup", width: 300, height: menuHeight(items, title), props: { view: "menu", id, title, items } });
  }

  // Pull, push (plain by default, the forcing kinds behind a confirmation) and the rest, for a local branch.
  // holder: the checkout that has the branch (pull/push run there), else null (they act on the branch itself).
  branchMenu(repo, b, holder, rowKey, extra = []) {
    const main = this.actor(repo), current = main?.branch, tag = rowKey, name = b.name;
    const up = b.gone ? null : b.upstream, state = branchState(b);
    const run = (label, work, on = holder ?? main) => (cx) => this.act(on, label, work, cx, { tag });
    const elsewhere = holder && holder !== main;
    const behind = b.behind ? `↓${b.behind}` : "", ahead = b.ahead ? `↑${b.ahead}` : "";
    this.openMenu(`${name} · ${state.tip}`, rowKey, [
      { label: up ? `Pull from ${up}` : "Pull", icon: "pull", hint: behind, run: up && (holder ? run("Pull", () => git.pull(holder)) : run("Pull", () => git.pullBranch(main, name, up))) },
      { label: up ? `Push to ${up}` : `Publish to origin`, icon: "push", hint: ahead,
        run: holder ? run("Push", () => git.push(holder, up)) : run("Push", () => git.pushBranch(main, name, up)) },
      { label: "Fetch all remotes", icon: "fetch", run: run("Fetch", () => git.fetch(main), main) },
      up && { header: "Push options", danger: true },
      up && { label: "Force push (with lease)", icon: "push", confirm: "Force push",
        danger: `Force push ${name} to ${up} with lease? Remote commits not in your branch are replaced; refused if someone pushed since your last fetch.`,
        run: holder ? run("Force push", () => git.push(holder, up, { force: "lease" })) : run("Force push", () => git.pushBranch(main, name, up, { force: "lease" })) },
      up && { label: "Force push (overwrite)", icon: "push", confirm: "Overwrite remote",
        danger: `Force push ${name} to ${up} WITHOUT lease? Whatever is on ${up} now, including commits others pushed, is overwritten.`,
        run: holder ? run("Force push", () => git.push(holder, up, { force: "force" })) : run("Force push", () => git.pushBranch(main, name, up, { force: "force" })) },
      "-",
      !holder && { label: `Check out in ${tilde(main.root)}`, icon: "check", run: run("Checkout", () => git.checkout(main, name), main) },
      elsewhere && { label: `Show worktree ${tilde(holder.root)}`, icon: "worktree", run: (cx) => { this.showCheckout(holder, cx); } },
      current && name !== current && { label: `Merge into ${current}`, icon: "branch", run: run("Merge", () => git.merge(main, name), main) },
      current && name !== current && { label: `Rebase ${current} onto ${name}`, icon: "branch", confirm: "Rebase",
        danger: `Rebase ${current} onto ${name}? This rewrites ${current}'s commits; pushing it afterwards needs a force push.`, run: run("Rebase", () => git.rebase(main, name), main) },
      "-",
      !holder && { label: "Delete branch", icon: "trash", confirm: "Delete", danger: `Delete branch ${name}? Refused if it has commits not merged anywhere.`,
        run: run("Delete branch", () => git.deleteBranch(main, name), main) },
      !holder && { label: "Force delete branch", icon: "trash", confirm: "Force delete", danger: `Force delete ${name}? Its unmerged commits are lost.`,
        run: run("Delete branch", () => git.deleteBranch(main, name, { force: true }), main) },
      up && { label: `Delete ${up}`, icon: "trash", confirm: "Delete remote", danger: `Delete the remote branch ${up}? Everyone loses it.`,
        run: run("Delete remote branch", () => git.deleteRemoteBranch(main, up), main) },
      ...extra,
    ]);
  }

  remoteMenu(repo, name, rowKey) {
    const main = this.actor(repo), current = main?.branch;
    const run = (label, work) => (cx) => this.act(main, label, work, cx, { tag: rowKey });
    this.openMenu(name, rowKey, [
      { label: "Check out as a local branch", icon: "check", run: run("Checkout", () => git.checkoutRemote(main, name)) },
      { label: "Fetch all remotes", icon: "fetch", run: run("Fetch", () => git.fetch(main)) },
      current && { label: `Merge into ${current}`, icon: "branch", run: run("Merge", () => git.merge(main, name)) },
      current && { label: `Rebase ${current} onto ${name}`, icon: "branch", confirm: "Rebase",
        danger: `Rebase ${current} onto ${name}? This rewrites ${current}'s commits; pushing it afterwards needs a force push.`, run: run("Rebase", () => git.rebase(main, name)) },
      "-",
      { label: `Delete ${name}`, icon: "trash", confirm: "Delete remote", danger: `Delete the remote branch ${name}? Everyone loses it.`, run: run("Delete remote branch", () => git.deleteRemoteBranch(main, name)) },
    ]);
  }

  // A worktree's branch menu, plus removing the worktree when it is a linked one (git refuses while it has changes).
  checkoutMenu(repo, c, rowKey) {
    const s = c.status, main = this.checkouts.get(repo.checkouts[0]);
    if (!s || !c.branch || c.branch.startsWith("(")) return;
    const b = { name: c.branch, upstream: s.upstream, gone: s.gone, ahead: s.ahead, behind: s.behind };
    this.branchMenu(repo, b, c, rowKey, c.main || !main ? [] : ["-",
      { label: "Remove worktree", icon: "trash", confirm: "Remove", danger: `Remove the worktree at ${tilde(c.root)}? Its branch ${c.branch} stays.`,
        run: (cx) => this.act(main, "Remove worktree", () => git.removeWorktree(main, c.root), cx, { tag: rowKey }) }]);
  }

  showCheckout(c, cx) {
    this.select(c.root, cx); this.tab = "changes"; c.open = true; this.repos.get(c.repo).open = true; cx.notify();
  }

  close() { for (const c of this.checkouts.values()) c.watch?.cancel(); }

  // --- data ---

  tick(cx) {
    const loc = location(), key = loc && JSON.stringify(loc);
    if (key && key !== this.key) { this.key = key; this.discover(loc, cx); return; }
    // Polling pauses while the window is in the background; first loads of what is shown do not.
    const polling = window()?.active !== false, now = Date.now();
    for (const r of this.repos.values()) {
      if (polling && !r.listing && now >= (r.nextList ?? 0)) this.relist(r, cx);
      // Branches load the first time an open repo shows its (open) Branches section.
      if (r.open && !r.branches && r.checkouts.length && this.isOpen(`${r.root}:branches`)) this.loadRepoBranches(r, cx);
      // The Graph and Branches trees load a repo the first time it is opened there.
      if (this.tab === "graph" && this.expanded.has(`graph:${r.root}`) && !r.graph) this.loadGraph(r, cx);
      if (this.tab === "branches" && this.expanded.has(`refs:${r.root}`) && !r.refs) this.loadRefs(r, cx);
      if (this.tab === "branches" && this.expanded.has(`refs:${r.root}`)) {
        for (const k of this.expanded) {
          const ref = k.startsWith(`blog:${r.root}:`) && k.slice(`blog:${r.root}:`.length);
          if (ref && !r.logs?.has(ref)) this.loadBranchLog(r, ref, cx);
        }
      }
    }
    for (const c of this.checkouts.values()) if (!c.loading && (c.dirty || (polling && now >= c.nextPoll))) this.refresh(c, cx);
  }

  discover({ cwd, on }, cx) {
    this.cwd = cwd; this.on = on;
    this.close();
    this.repos = new Map(); this.checkouts = new Map(); this.selected = null; this.expanded = new Set();
    if (!cwd) { cx.notify(); return; }
    const key = this.key;
    this.scanning = true;
    cx.spawn(async (cx) => {
      const found = await git.discover(cwd, on).catch(() => []);
      if (key !== this.key) return;
      this.scanning = false;
      const inside = (path) => cwd === path || cwd.startsWith(path + "/");
      for (const { root, worktrees } of found) {
        const name = root.startsWith(cwd + "/") ? root.slice(cwd.length + 1) : base(root);
        const repo = { root, on, name, checkouts: [], branches: null, times: {}, nextList: 0,
          open: found.length <= 3 || worktrees.some((w) => inside(w.path)) };
        this.repos.set(root, repo);
        // Remotes and tags are long: they start folded in the Branches tree.
        this.collapsed.add(`${root}:remote`); this.collapsed.add(`${root}:tags`);
        if (repo.open) { this.expanded.add(`graph:${root}`); this.expanded.add(`refs:${root}`); }
        this.setCheckouts(repo, worktrees, cx);
      }
      // The checkout you're in comes first selected; otherwise the first repo's main one.
      this.selected = [...this.checkouts.keys()].find(inside) ?? found[0]?.root ?? null;
      this.tick(cx);
      cx.notify();
    });
  }

  // Keeps known checkouts (their state, watch and folds), adds new worktrees and drops removed ones.
  setCheckouts(repo, worktrees, cx) {
    const paths = worktrees.map((w) => w.path);
    for (const path of repo.checkouts) if (!paths.includes(path)) { this.checkouts.get(path)?.watch?.cancel(); this.checkouts.delete(path); }
    for (const w of worktrees) {
      let c = this.checkouts.get(w.path);
      if (!c) {
        const here = this.cwd === w.path || this.cwd?.startsWith(w.path + "/");
        c = { root: w.path, on: repo.on, repo: repo.root, status: null, nextPoll: 0, open: w.main || here };
        this.checkouts.set(w.path, c);
        this.watch(c, cx);
        this.refresh(c, cx);
      }
      Object.assign(c, { branch: w.branch, main: w.main });
    }
    repo.checkouts = paths;
  }

  relist(repo, cx) {
    repo.listing = true;
    cx.spawn(async (cx) => {
      try {
        this.setCheckouts(repo, await git.worktrees(repo), cx);
        // Last commit per branch, for ordering by activity.
        const main = this.checkouts.get(repo.checkouts[0]);
        if (main) repo.times = await git.branchTimes(main).catch(() => repo.times);
      } catch { /* keep what we have */ }
      finally { repo.listing = false; repo.nextList = Date.now() + POLL; }
      if (repo.branches && this.isOpen(`${repo.root}:branches`)) this.loadRepoBranches(repo, cx);
      if (repo.refs && this.tab === "branches") this.loadRefs(repo, cx);
      // An open graph reloads when a branch or tag moved, e.g. after a commit made in a terminal.
      const g = repo.graph, actor = this.actor(repo);
      if (actor && g?.rows && !g.loading && this.tab === "graph" && this.expanded.has(`graph:${repo.root}`)
        && await git.graphTips(actor).then((tips) => tips !== g.tips, () => false)) this.loadGraph(repo, cx);
      cx.notify();
    });
  }

  watch(checkout, cx) {
    if (checkout.on) return; // remote folders are polled
    cx.spawn(async (cx) => {
      try {
        while (this.checkouts.get(checkout.root) === checkout) {
          checkout.watch = watchFolder(checkout.root);
          const paths = await checkout.watch;
          if (paths.length) { checkout.dirty = true; this.tick(cx); }
        }
      } catch { /* too many folders to watch: polling covers it */ }
    });
  }

  refresh(checkout, cx) {
    checkout.loading = true; checkout.dirty = false;
    cx.spawn(async (cx) => {
      try {
        const s = await git.status(checkout);
        // When its uncommitted changes were last edited, for ordering by activity.
        const paths = [...new Set([...s.staged, ...s.unstaged, ...s.conflicts].map((f) => f.path))];
        checkout.editTime = await git.newestEdit(checkout, paths).catch(() => null);
        checkout.status = s; checkout.error = null;
      }
      catch (e) { checkout.error = String(e.message ?? e); }
      finally { checkout.loading = false; checkout.nextPoll = Date.now() + POLL; }
      cx.notify();
    });
  }

  // The repo's branches not checked out anywhere, with what each changed against the base branch.
  loadRepoBranches(repo, cx) {
    const main = this.checkouts.get(repo.checkouts[0]);
    if (!main) return;
    repo.branches ??= { list: [], loading: true };
    cx.spawn(async (cx) => {
      try {
        const base = await git.baseBranch(main);
        const out = this.repoCheckouts(repo).map((c) => c.branch);
        const list = await git.branchesVsBase(main, base, out);
        const old = new Map((repo.branches.list ?? []).map((b) => [b.name, b]));
        // Keep folds and loaded files of branches we already had.
        repo.branches = { base, loading: false, list: list.map((b) => {
          // A branch's files stay loaded until it gets a new commit.
          const was = old.get(b.name);
          return { ...b, open: was?.open, files: was?.time === b.time ? was.files : null };
        }) };
        for (const b of repo.branches.list) if (b.open && !b.files) this.loadBranchFiles(repo, b, cx);
      } catch (e) { repo.branches = { list: [], loading: false, error: String(e.message ?? e) }; }
      cx.notify();
    });
  }

  loadBranchFiles(repo, branch, cx) {
    const main = this.checkouts.get(repo.checkouts[0]), base = repo.branches?.base;
    if (!main || !base) { branch.files = []; return; }
    branch.loading = true;
    cx.spawn(async (cx) => {
      try { branch.files = await git.compareFiles(main, base, branch.name); branch.error = null; }
      catch (e) { branch.files = []; branch.error = String(e.message ?? e); }
      finally { branch.loading = false; cx.notify(); }
    });
  }

  // A repo's checkouts, most recently committed to or edited first.
  repoCheckouts(repo) {
    return repo.checkouts.map((p) => this.checkouts.get(p)).filter(Boolean)
      .map((c) => Object.assign(c, { name: c.branch ?? c.root, commitTime: repo.times?.[c.branch] })).sort(byActivity);
  }
  repoOf(path) { const c = this.checkouts.get(path); return c && this.repos.get(c.repo); }
  isOpen(key) { return !this.collapsed.has(key); }
  toggle(key, cx) { this.collapsed.has(key) ? this.collapsed.delete(key) : this.collapsed.add(key); cx.notify(); }
  hoverOn(hk) { return (h, cx) => { this.hover = h ? hk : this.hover === hk ? null : this.hover; cx.notify(); }; }

  // Runs one git action in a checkout, shows its error, then refreshes what it changed.
  // `tag` names the row the action was started from (a branch, a stash) so it can show it running.
  act(checkout, label, work, cx, { graph, tag } = {}) {
    if (this.busy.has(checkout.root)) return;
    this.busy.add(checkout.root); if (tag) this.busy.add(tag); checkout.note = null;
    cx.spawn(async (cx) => {
      try { await work(); }
      catch (e) { checkout.note = `${label} failed: ${e.message ?? e}`; notify({ title: `${label} failed`, body: String(e.message ?? e).slice(0, 400), level: "error" }); }
      finally {
        this.busy.delete(checkout.root); if (tag) this.busy.delete(tag);
        this.refresh(checkout, cx);
        const repo = this.repos.get(checkout.repo);
        if (repo && graph !== false) {
          repo.nextList = 0;
          if (repo.graph) this.loadGraph(repo, cx);
          if (repo.refs) this.loadRefs(repo, cx);
          for (const ref of repo.logs?.keys() ?? []) this.loadBranchLog(repo, ref, cx);
          this.tick(cx);
        }
        cx.notify();
      }
    });
    cx.notify();
  }

  // The checkout a repo's branch actions run in: the selected one if it is this repo's, else the main one.
  actor(repo) {
    const c = this.checkouts.get(this.selected);
    return c?.repo === repo.root ? c : this.checkouts.get(repo.checkouts[0]);
  }

  loadGraph(repo, cx) {
    const g = repo.graph ??= { all: true, limit: 50 }, main = this.actor(repo);
    if (!main) return;
    const req = { all: g.all, limit: g.limit };
    g.loading = true; g.error = null;
    this.loadStates(repo, cx);
    cx.spawn(async (cx) => {
      try {
        const [commits, tips] = await Promise.all([git.log(main, req), git.graphTips(main)]);
        if (g.all !== req.all || g.limit !== req.limit) return;
        g.rows = graphRows(commits); g.more = commits.length >= req.limit; g.tips = tips;
      } catch (e) { g.error = String(e.message ?? e); g.rows = []; }
      finally { g.loading = false; cx.notify(); }
    });
  }

  // A branch's own commits for the Branches tree, newest first, a page at a time.
  loadBranchLog(repo, ref, cx) {
    const main = this.actor(repo);
    repo.logs ??= new Map();
    const l = repo.logs.get(ref) ?? { limit: 25 };
    repo.logs.set(ref, l);
    if (!main || l.loading) return;
    l.loading = true; l.error = null;
    const limit = l.limit;
    cx.spawn(async (cx) => {
      try { const commits = await git.log(main, { ref, limit }); if (l.limit === limit) { l.commits = commits; l.more = commits.length >= limit; } }
      catch (e) { l.error = String(e.message ?? e); l.commits ??= []; }
      finally { l.loading = false; cx.notify(); }
    });
  }

  // Which commits are to push, to pull or unpublished, for the Graph and the branch commit lists.
  loadStates(repo, cx) {
    const main = this.actor(repo);
    if (!main) return;
    cx.spawn(async (cx) => {
      try { repo.states = await git.commitStates(main); }
      catch { repo.states = null; } // painting is a hint: without it commits show plain
      finally { cx.notify(); }
    });
  }

  loadRefs(repo, cx) {
    const main = this.actor(repo);
    if (!main) return;
    const r = repo.refs ??= { loading: true };
    this.loadStates(repo, cx);
    cx.spawn(async (cx) => {
      try {
        const [refs, stashes] = await Promise.all([git.refs(main), git.stashes(main)]);
        Object.assign(r, { refs, stashes, error: null });
        for (const ref of movedLogs(repo.logs ?? new Map(), refs)) this.loadBranchLog(repo, ref, cx);
      }
      catch (e) { r.error = String(e.message ?? e); }
      finally { r.loading = false; cx.notify(); }
    });
  }

  select(path, cx) {
    if (this.selected !== path) { this.selected = path; this.message = ""; this.input.set_value(""); }
    cx.notify();
  }

  setTab(tab, cx) {
    this.tab = tab;
    this.tick(cx);
    cx.notify();
  }

  commit(cx) {
    const repo = this.checkouts.get(this.selected), s = repo?.status, message = this.message.trim();
    if (!repo || !s || !message) return;
    const stageAll = s.staged.length === 0;
    if (stageAll && !s.unstaged.length) return;
    this.act(repo, "Commit", async () => {
      await git.commit(repo, message, { stageAll });
      this.message = ""; this.input.set_value("");
    }, cx);
  }

  ask(key, text, label, run, cx) { this.confirm = { key, text, label, run }; cx.notify(); }

  openPrompt(kind, root, cx) {
    this.prompt = { kind, root };
    this.prompts[kind].set_value("");
    this.prompts[kind].focus();
    cx.notify();
  }

  submitPrompt(cx) {
    const p = this.prompt, repo = p && this.repos.get(p.root) && this.actor(this.repos.get(p.root)), text = p ? this.prompts[p.kind].value().trim() : "";
    if (!repo) return;
    if (p.kind === "branch" && !text) return;
    this.prompt = null;
    this.act(repo, p.kind === "branch" ? "Create branch" : "Stash", () => (p.kind === "branch" ? git.createBranch(repo, text) : git.stashPush(repo, text)), cx);
  }

  sync(repo, cx) {
    const s = repo.status;
    this.act(repo, "Sync", async () => { if (s?.upstream) await git.pull(repo); await git.push(repo, s?.upstream); }, cx);
  }

  // --- drawing ---

  render(cx, t) {
    const repos = [...this.repos.values()];
    return v_flex().id("scm").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(12.5).bg(t.background)
      .child(this.header(t, cx))
      .child(this.tab === "changes" ? this.changes(t, repos) : this.tab === "graph" ? this.graphPanel(t, repos) : this.branchesPanel(t, repos));
  }

  header(t) {
    const tab = (id, label) => div().id(`tab-${id}`).px(8).h(24).flex().items_center().rounded(6).cursor_pointer()
      .text_color(this.tab === id ? t.foreground : t.muted).when(this.tab === id, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.setTab(id, cx)).child(label);
    const total = [...this.checkouts.values()].reduce((n, c) => n + changeCount(c.status), 0);
    return v_flex().flex_none().border_b(1).border_color(t.border)
      .child(h_flex().h(34).px(10).gap(6).items_center()
        .child(icon("logo", 14, t.muted)).child(div().font_semibold().child("Source Control"))
        .when(total > 0, (e) => e.child(div().px(5).rounded(8).bg(t.accent).text_color(t.accent_foreground).text_size(10.5).child(String(total))))
        .child(div().flex_1())
        .child(iconButton(t, "rescan", "refresh", "Rescan repositories", (cx) => { this.key = null; this.tick(cx); })))
      .child(h_flex().px(8).pb(6).gap(2).child(tab("changes", "Changes")).child(tab("graph", "Graph")).child(tab("branches", "Branches")))
      .child(div().px(10).pb(6).text_size(10.5).text_color(t.dim).truncate().child(this.cwd ? (this.on ? `${this.on}:${this.cwd}` : tilde(this.cwd)) : "No folder"));
  }

  scroll(id, t, children) {
    return div().flex_1().min_h(0).relative()
      .child(v_flex().id(id).absolute().inset_0().overflow_y_scroll().py(4).children(children))
      .child(Scrollbar.vertical(id).absolute().inset_0());
  }

  empty(t) {
    return div().p(12).text_color(t.dim).child(this.scanning ? "Looking for repositories…" : this.cwd ? "No git repositories here" : "Focus a terminal to see its repositories");
  }

  spinner(t) { return div().text_size(11).text_color(t.dim).frames(["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"], 90); }
  badge(t, n) { return div().flex_none().px(5).rounded(8).bg(t.raised).text_size(10.5).text_color(t.muted).child(String(n)); }

  // A checkout's branch, painted by its sync state, with the short state after it.
  branchLabel(t, c) {
    const state = checkoutState(c.status), color = state && state.kind !== "synced" ? stateColor(state.kind, t) : t.muted;
    return h_flex().id(`bl-${c.root}`).gap(3).items_center().min_w(0).text_size(11.5).text_color(color).when(Boolean(state), (e) => e.tooltip(state.tip))
      .child(icon(c.main ? "branch" : "worktree", 11, color)).child(div().truncate().child(c.branch ?? ""))
      .when(Boolean(state?.label), (e) => e.child(div().flex_none().text_size(10.5).child(state.label)));
  }

  // --- Changes: repo › checkouts (worktrees) › changes, and repo › branches › files ---

  changes(t, repos) {
    if (!repos.length) return this.empty(t);
    return this.scroll("scm-changes", t, repos.flatMap((r) => this.repoBlock(r, t)));
  }

  repoBlock(repo, t) {
    const checkouts = this.repoCheckouts(repo), main = checkouts.find((c) => c.main) ?? checkouts[0];
    const count = checkouts.reduce((n, c) => n + changeCount(c.status), 0);
    const hk = `repo:${repo.root}`, hovered = this.hover === hk, mine = this.repoOf(this.selected) === repo;
    const head = h_flex().id(hk).h(28).px(6).gap(5).mx(4).items_center().rounded(6).cursor_pointer()
      .when(mine && this.repos.size > 1, (e) => e.bg(t.selected)).hover((st) => st.bg(t.hover))
      .on_hover(this.hoverOn(hk))
      .on_click((_e, cx) => { repo.open = !repo.open; if (!mine && main) this.select(main.root, cx); this.tick(cx); cx.notify(); })
      .child(icon(repo.open ? "chevron-down" : "chevron-right", 12, t.dim))
      .child(div().font_semibold().min_w(0).truncate().child(repo.name))
      .when(!repo.open && Boolean(main?.branch), (e) => e.child(this.branchLabel(t, main)))
      .when(checkouts.length > 1, (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child(`${checkouts.length} worktrees`)))
      .child(div().flex_1())
      .when(checkouts.some((c) => c.loading && !c.status), (e) => e.child(this.spinner(t)))
      .when(hovered && Boolean(main), (e) => e
        .child(iconButton(t, `fetch-${repo.root}`, "fetch", "Fetch", (cx) => this.act(main, "Fetch", () => git.fetch(main), cx)))
        .child(iconButton(t, `hist-${repo.root}`, "history", "Commit graph", (cx) => { this.select(main.root, cx); this.expanded.add(`graph:${repo.root}`); this.setTab("graph", cx); })))
      .when(count > 0, (e) => e.child(this.badge(t, count)));
    if (!repo.open) return [head];
    return [head, ...checkouts.flatMap((c) => this.checkoutBlock(repo, c, checkouts.length, t)), ...this.branchesBlock(repo, t)];
  }

  checkoutBlock(repo, c, siblings, t) {
    const s = c.status, count = changeCount(s), hk = `co:${c.root}`, hovered = this.hover === hk;
    const selected = this.selected === c.root, busy = this.busy.has(c.root);
    const where = c.main ? (siblings > 1 ? "main worktree" : "") : c.root.startsWith(repo.root + "/") ? c.root.slice(repo.root.length + 1) : tilde(c.root);
    const state = checkoutState(s), color = state ? stateColor(state.kind, t) : t.foreground, forceKey = `force:${c.root}`;
    const head = h_flex().id(hk).h(26).pl(20).pr(6).mx(4).gap(5).items_center().rounded(6).cursor_pointer()
      .when(selected && this.checkouts.size > 1, (e) => e.bg(t.selected)).hover((st) => st.bg(t.hover))
      .on_hover(this.hoverOn(hk))
      .on_click((_e, cx) => { c.open = selected ? !c.open : true; this.select(c.root, cx); })
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.checkoutMenu(repo, c, hk); })
      .child(icon(c.open ? "chevron-down" : "chevron-right", 11, t.dim))
      .child(icon(c.main ? "branch" : "worktree", 12, state && state.kind !== "synced" ? color : c.main ? t.muted : t.ansi5))
      .child(div().id(`coname-${c.root}`).min_w(0).flex_shrink(1).truncate().font_medium().text_color(color).when(Boolean(state), (e) => e.tooltip(state.tip)).child(c.branch ?? s?.head ?? ""))
      .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(where))
      .when(Boolean(state?.label), (e) => e.child(stateTag(t, c.root, state)))
      .when(Boolean(activity(c)) && !hovered, (e) => e.child(div().id(`age-${c.root}`).flex_none().text_size(10.5).text_color(t.dim)
        .tooltip(c.editTime > (c.commitTime ?? 0) ? `Last edited ${relativeTime(c.editTime)}` : `Last commit ${relativeTime(c.commitTime)}`).child(shortTime(activity(c)))))
      .when(busy, (e) => e.child(this.spinner(t)))
      .when(hovered && !busy, (e) => e
        .child(iconButton(t, `pull-${c.root}`, "pull", "Pull", (cx) => this.act(c, "Pull", () => git.pull(c), cx)))
        .child(state?.kind === "diverged"
          ? iconButton(t, `fpush-${c.root}`, "push", "Force push (with lease)", (cx) => this.ask(forceKey,
              `Force push ${c.branch} to ${s.upstream}? Its ${s.behind} remote commit${s.behind === 1 ? "" : "s"} not here will be replaced (refused if someone pushed since your last fetch).`,
              "Force push", (cx) => this.act(c, "Force push", () => git.push(c, s.upstream, { force: true }), cx), cx), { color: stateColor("diverged", t) })
          : iconButton(t, `push-${c.root}`, "push", s?.upstream && !s.gone ? "Push" : "Publish branch", (cx) => this.act(c, "Push", () => git.push(c, s?.gone ? null : s?.upstream), cx)))
        .child(iconButton(t, `chist-${c.root}`, "history", "Commit graph", (cx) => { this.select(c.root, cx); this.expanded.add(`graph:${repo.root}`); this.setTab("graph", cx); })))
      .when(count > 0, (e) => e.child(this.badge(t, count)));
    const out = [head];
    if (this.confirm?.key === forceKey || this.confirm?.key === `menu:${hk}`) out.push(this.confirmBar(t));
    if (!c.open) return out;
    if (c.error) out.push(div().pl(44).pr(8).py(2).text_size(11).text_color(t.ansi1).child(c.error));
    if (c.note) out.push(div().id(`note-${c.root}`).pl(44).pr(8).py(2).text_size(11).text_color(t.ansi1).cursor_pointer().on_click((_e, cx) => { c.note = null; cx.notify(); }).child(c.note));
    if (!s) return out;
    if (count || selected) out.push(this.commitBox(c, t));
    if (s.conflicts.length) out.push(...this.group(c, "conflicts", "Merge Changes", s.conflicts, t));
    if (s.staged.length) out.push(...this.group(c, "staged", "Staged Changes", s.staged, t));
    if (s.unstaged.length) out.push(...this.group(c, "unstaged", "Changes", s.unstaged, t));
    if (!count) out.push(div().pl(44).py(2).text_size(11.5).text_color(t.dim).child(s.hasHead ? "No changes" : "No commits yet"));
    return out;
  }

  branchesBlock(repo, t) {
    const key = `${repo.root}:branches`, open = this.isOpen(key), b = repo.branches;
    const head = h_flex().id(`brs-${repo.root}`).h(24).pl(20).pr(8).mx(4).gap(5).items_center().rounded(6).cursor_pointer().hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => { this.toggle(key, cx); if (!this.collapsed.has(key) && !repo.branches) this.loadRepoBranches(repo, cx); })
      .child(icon(open ? "chevron-down" : "chevron-right", 11, t.dim))
      .child(div().text_size(11).font_semibold().text_color(t.muted).child("BRANCHES"))
      .when(Boolean(b?.base), (e) => e.child(div().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(`vs ${b.base}`)))
      .child(div().flex_1())
      .when(Boolean(b?.loading), (e) => e.child(this.spinner(t)))
      .when(Boolean(b && !b.loading), (e) => e.child(this.badge(t, b.list.length)));
    if (!open) return [head];
    if (!b) return [head, div().pl(44).py(2).text_size(11).text_color(t.dim).child("Loading…")];
    const out = [head];
    if (b.error) out.push(div().pl(44).pr(8).py(2).text_size(11).text_color(t.ansi1).child(b.error));
    if (!b.loading && !b.list.length && !b.error) out.push(div().pl(44).py(2).text_size(11.5).text_color(t.dim).child("No other branches"));
    for (const br of b.list) out.push(...this.branchBlock(repo, br, t));
    return out;
  }

  branchBlock(repo, br, t) {
    const hk = `brn:${repo.root}:${br.name}`, hovered = this.hover === hk, main = this.checkouts.get(repo.checkouts[0]);
    const state = branchState(br.up ?? {}), color = stateColor(state.kind, t), base = repo.branches.base;
    const vsBaseText = vsBase(br.ahead, br.behind, base), vsBaseDetail = vsBaseText ? ` · ${vsBaseText}` : "";
    const head = h_flex().id(hk).h(24).pl(34).pr(6).mx(4).gap(5).items_center().rounded(6).cursor_pointer().hover((st) => st.bg(t.hover))
      .on_hover(this.hoverOn(hk))
      .on_click((_e, cx) => { br.open = !br.open; if (br.open && !br.files) this.loadBranchFiles(repo, br, cx); cx.notify(); })
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.branchMenu(repo, { name: br.name, ...br.up }, null, hk); })
      .child(icon(br.open ? "chevron-down" : "chevron-right", 11, t.dim))
      .child(icon("branch", 12, state.kind === "synced" ? t.ansi4 : color))
      .child(div().id(`bn-${hk}`).min_w(0).flex_shrink(1).truncate().text_color(color).tooltip(state.tip).child(br.name))
      .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(relativeTime(br.time) + vsBaseDetail))
      .child(stateTag(t, hk, state) ?? div())
      .when(Boolean(br.loading) || this.busy.has(hk), (e) => e.child(this.spinner(t)))
      .when(hovered && Boolean(main), (e) => e
        .child(iconButton(t, `sw-${hk}`, "check", `Switch ${tilde(main.root)} to ${br.name}`, (cx) => this.act(main, "Checkout", () => git.checkout(main, br.name), cx))))
      .when(Boolean(br.files?.length), (e) => e.child(this.badge(t, br.files.length)));
    const confirmed = this.confirm?.key === `menu:${hk}` ? [this.confirmBar(t)] : [];
    if (!br.open) return [head, ...confirmed];
    const out = [head, ...confirmed];
    if (br.error) out.push(div().pl(58).pr(8).py(2).text_size(11).text_color(t.ansi1).child(br.error));
    if (br.files && !br.files.length && !br.error) out.push(div().pl(58).py(2).text_size(11.5).text_color(t.dim).child(`No changes vs ${repo.branches.base}`));
    for (const f of br.files ?? []) {
      const parts = f.path.split("/"), name = parts.pop();
      out.push(h_flex().id(`bf:${hk}:${f.path}`).h(22).pl(58).pr(8).mx(4).gap(6).items_center().rounded(5).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click(() => openViewer({ view: "compare", root: main.root, on: main.on, base: repo.branches.base, branch: br.name, path: f.path }))
        .child(div().min_w(0).flex_shrink(1).truncate().when(f.code === "D", (e) => e.line_through()).child(name))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(parts.join("/")))
        .child(div().w(12).flex_none().text_size(11).font_semibold().text_color(statusColor(f.code, t)).child(f.code)));
    }
    return out;
  }

  commitBox(repo, t) {
    const s = repo.status, selected = this.selected === repo.root;
    const can = selected && !!this.message.trim() && !this.busy.has(repo.root) && (s.staged.length || s.unstaged.length);
    const label = s.staged.length ? "Commit" : "Commit All";
    const sync = s.upstream && (s.ahead || s.behind), publish = !s.upstream && s.hasHead && s.head && !s.head.startsWith("(");
    return v_flex().pr(10).pl(44).py(4).gap(5)
      .child(selected
        ? div().id(`msg-${repo.root}`).h(28).px(8).flex().items_center().rounded(6).border_1().border_color(t.input).bg(t.surface)
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(this.input).h_full().text_size(12).text_color(t.foreground))
        : div().id(`msg-${repo.root}`).h(28).px(8).flex().items_center().rounded(6).border_1().border_color(t.border).text_color(t.dim).text_size(12).cursor_text()
            .on_click((_e, cx) => { this.select(repo.root, cx); this.input.focus(); }).child("Message"))
      .child(h_flex().gap(5)
        .child(div().flex_1().child(button(t, `commit-${repo.root}`, label, (cx) => this.commit(cx), { primary: true, enabled: !!can })))
        .when(Boolean(sync), (e) => e.child(button(t, `sync-${repo.root}`, `Sync ${s.behind ? `↓${s.behind}` : ""}${s.ahead ? `↑${s.ahead}` : ""}`, (cx) => this.sync(repo, cx))))
        .when(Boolean(publish), (e) => e.child(button(t, `publish-${repo.root}`, "Publish", (cx) => this.act(repo, "Publish", () => git.push(repo, null), cx)))));
  }

  group(repo, kind, title, files, t) {
    const key = `${repo.root}:${kind}`, closed = this.collapsed.has(key), hk = `grp:${key}`, hovered = this.hover === hk;
    const name = base(repo.root);
    const head = h_flex().id(hk).h(22).pl(38).pr(8).mx(4).gap(4).items_center().rounded(5).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_hover(this.hoverOn(hk))
      .on_click((_e, cx) => this.toggle(key, cx))
      .child(icon(closed ? "chevron-right" : "chevron-down", 11, t.dim))
      .child(div().text_size(11).font_semibold().text_color(t.muted).child(title.toUpperCase()))
      .child(div().flex_1())
      .when(hovered, (e) => kind === "staged"
        ? e.child(iconButton(t, `unall-${key}`, "minus", "Unstage all", (cx) => this.act(repo, "Unstage", () => git.unstage(repo, files.map((f) => f.path), repo.status.hasHead), cx, { graph: false })))
        : e.when(kind === "unstaged", (e) => e.child(iconButton(t, `disall-${key}`, "discard", "Discard all changes", (cx) =>
            this.ask(`grp:${key}`, `Discard ALL ${files.length} changes in ${name}? This cannot be undone.`, "Discard all", (cx) => this.act(repo, "Discard", () => git.discard(repo, files), cx, { graph: false }), cx))))
          .child(iconButton(t, `stall-${key}`, "plus", "Stage all", (cx) => this.act(repo, "Stage", () => git.stage(repo, files.map((f) => f.path)), cx, { graph: false }))))
      .child(this.badge(t, files.length));
    const out = [head];
    if (this.confirm?.key === `grp:${key}`) out.push(this.confirmBar(t));
    if (!closed) for (const f of files) {
      out.push(this.fileRow(repo, kind, f, t));
      if (this.confirm?.key === `file:${repo.root}:${kind}:${f.path}`) out.push(this.confirmBar(t));
    }
    return out;
  }

  fileRow(repo, kind, f, t) {
    const hk = `file:${repo.root}:${kind}:${f.path}`, hovered = this.hover === hk;
    const parts = f.path.split("/"), name = parts.pop(), dir = parts.join("/");
    const deleted = f.code === "D";
    return h_flex().id(hk).h(22).pl(56).pr(8).mx(4).gap(6).items_center().rounded(5).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_hover(this.hoverOn(hk))
      .on_click(() => openViewer({ view: "diff", root: repo.root, on: repo.on, path: f.path, staged: kind === "staged", untracked: !!f.untracked }))
      .child(div().min_w(0).flex_shrink(1).truncate().when(deleted, (e) => e.line_through()).child(name))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(f.orig ? `${f.orig} → ${dir}` : dir))
      .when(hovered, (e) => e
        .when(!f.untracked && !deleted, (e) => e
          .child(iconButton(t, `blame-${hk}`, "blame", "Blame", () => openViewer({ view: "blame", root: repo.root, on: repo.on, path: f.path })))
          .child(iconButton(t, `fh-${hk}`, "history", "File history", () => openViewer({ view: "history", root: repo.root, on: repo.on, path: f.path }))))
        .when(kind === "unstaged", (e) => e.child(iconButton(t, `dis-${hk}`, "discard", "Discard changes", (cx) =>
          this.ask(hk, f.untracked ? `Delete untracked ${name}?` : `Discard changes to ${name}?`, f.untracked ? "Delete" : "Discard",
            (cx) => this.act(repo, "Discard", () => git.discard(repo, [f]), cx, { graph: false }), cx))))
        .child(kind === "staged"
          ? iconButton(t, `un-${hk}`, "minus", "Unstage", (cx) => this.act(repo, "Unstage", () => git.unstage(repo, [f.path], repo.status.hasHead), cx, { graph: false }))
          : iconButton(t, `st-${hk}`, "plus", kind === "conflicts" ? "Mark resolved" : "Stage", (cx) => this.act(repo, "Stage", () => git.stage(repo, [f.path]), cx, { graph: false }))))
      .child(div().w(12).flex_none().text_size(11).font_semibold().text_color(statusColor(f.code, t)).child(f.code));
  }

  confirmBar(t) {
    const c = this.confirm;
    return v_flex().mx(8).my(4).p(8).gap(6).rounded(6).border_1().border_color(t.ansi1 + "88").bg(t.ansi1 + "14")
      .child(div().text_size(11.5).child(c.text))
      .child(h_flex().gap(6).justify_end()
        .child(button(t, "cf-no", "Cancel", (cx) => { this.confirm = null; cx.notify(); }))
        .child(h_flex().id("cf-yes").h(26).px(10).items_center().rounded(6).bg(t.ansi1).text_color(t.background).text_size(12).cursor_pointer()
          .on_click((_e, cx) => { const run = c.run; this.confirm = null; run(cx); }).child(c.label)));
  }

  // --- Graph and Branches: the same repo tree as Changes, one open repo at a time or many ---

  // A repo row for the Graph/Branches trees: click opens or folds it there.
  treeRepo(repo, kind, t, extra) {
    const key = `${kind}:${repo.root}`, open = this.expanded.has(key), main = this.actor(repo);
    return h_flex().id(`${kind}-repo-${repo.root}`).h(28).px(6).gap(5).mx(4).items_center().rounded(6).cursor_pointer().hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => { open ? this.expanded.delete(key) : this.expanded.add(key); this.tick(cx); cx.notify(); })
      .child(icon(open ? "chevron-down" : "chevron-right", 12, t.dim))
      .child(div().font_semibold().min_w(0).truncate().child(repo.name))
      .when(Boolean(main?.branch), (e) => e.child(this.branchLabel(t, main)))
      .child(div().flex_1())
      .when(this.repoCheckouts(repo).some((c) => this.busy.has(c.root)), (e) => e.child(this.spinner(t)))
      .children(extra ?? []);
  }

  graphPanel(t, repos) {
    if (!repos.length) return this.empty(t);
    return this.scroll("scm-graph", t, repos.flatMap((repo) => {
      const g = repo.graph, open = this.expanded.has(`graph:${repo.root}`);
      const head = this.treeRepo(repo, "graph", t, [g?.loading ? this.spinner(t) : null, g?.rows && !g.loading ? div().text_size(10.5).text_color(t.dim).child(`${g.rows.length}${g.more ? "+" : ""}`) : null].filter(Boolean));
      if (!open) return [head];
      if (!g?.rows) return [head, div().pl(28).py(2).text_size(11).text_color(t.dim).child(g?.error ?? "Loading…")];
      const main = this.actor(repo), H = 26;
      const toggle = (id, label, on, all) => div().id(`${id}-${repo.root}`).cursor_pointer().text_color(on ? t.foreground : t.muted).hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { g.all = all; g.limit = 50; this.loadGraph(repo, cx); cx.notify(); }).child(label);
      const out = [head, h_flex().pl(28).pr(8).h(24).gap(6).items_center().text_size(11).text_color(t.muted)
        .child(toggle("g-all", "All branches", g.all, true)).child(div().text_color(t.dim).child("·"))
        .child(toggle("g-cur", main?.branch ?? "Current", !g.all, false))
        .child(div().flex_1())
        .child(iconButton(t, `g-refresh-${repo.root}`, "refresh", "Refresh graph", (cx) => this.loadGraph(repo, cx), { size: 12 }))];
      if (g.error) out.push(div().pl(28).pr(8).text_size(11).text_color(t.ansi1).child(g.error));
      if (!g.rows.length && !g.error) out.push(div().pl(28).py(2).text_size(11.5).text_color(t.dim).child("No commits"));
      for (const row of g.rows) out.push(this.graphRow(repo, main, row, t, H));
      if (g.more) out.push(div().id(`g-more-${repo.root}`).h(24).pl(28).flex().items_center().text_size(11.5).text_color(t.accent).cursor_pointer()
        .on_click((_e, cx) => { g.limit += 100; this.loadGraph(repo, cx); cx.notify(); }).child(g.loading ? "Loading…" : "Load more commits…"));
      return out;
    }));
  }

  graphRow(repo, main, row, t, H) {
    const c = row.commit, now = Date.now() / 1000, paint = commitPaint(repo, c, t);
    return h_flex().id(`c-${repo.root}-${c.sha}`).h(H).flex_none().pl(20).pr(8).mx(4).gap(6).items_center().rounded(5).cursor_pointer().hover((s) => s.bg(t.hover))
      .tooltip(commitTip(c, now, paint))
      .on_click(() => openViewer({ view: "commit", root: main.root, on: main.on, sha: c.sha }))
      .child(graphCell(row, t, H))
      .children(c.refs.slice(0, 3).map((r) => refBadge(r, t)))
      .child(div().flex_1().min_w(0).truncate().when(Boolean(paint), (e) => e.text_color(paint.color)).child(c.subject))
      .child(div().flex_none().max_w(80).truncate().text_size(11).text_color(t.dim).child(c.author))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(relativeTime(c.time, now).replace(" ago", "")));
  }

  branchesPanel(t, repos) {
    if (!repos.length) return this.empty(t);
    return this.scroll("scm-branches", t, repos.flatMap((repo) => {
      const r = repo.refs, open = this.expanded.has(`refs:${repo.root}`);
      const head = this.treeRepo(repo, "refs", t, [r?.loading ? this.spinner(t) : null, r?.refs ? this.badge(t, r.refs.local.length) : null].filter(Boolean));
      if (!open) return [head];
      if (!r?.refs) return [head, div().pl(28).py(2).text_size(11).text_color(t.dim).child(r?.error ?? "Loading…")];
      return [head, ...this.refsTree(repo, r, t)];
    }));
  }

  refsTree(repo, b, t) {
    const rows = [], main = this.actor(repo), now = Date.now() / 1000, root = repo.root;
    // Which local branches some checkout has: those can't be checked out again here.
    const checkedOut = new Map(this.repoCheckouts(repo).map((c) => [c.branch, c]));
    const section = (key, title, count, actions) => {
      const k = `${root}:${key}`, closed = this.collapsed.has(k);
      rows.push(h_flex().id(`br-${k}`).h(24).pl(20).pr(8).mx(4).gap(4).items_center().rounded(5).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.toggle(k, cx))
        .child(icon(closed ? "chevron-right" : "chevron-down", 11, t.dim))
        .child(div().text_size(11).font_semibold().text_color(t.muted).child(title.toUpperCase()))
        .child(div().flex_1()).children(actions ?? []).child(this.badge(t, count)));
      return !closed;
    };
    const line = (id, ico, color, name, detail, extra, onClick, actions, fold, style = {}) => {
      const hk = `bl:${root}:${id}`, hovered = this.hover === hk, running = this.busy.has(hk);
      return h_flex().id(hk).h(24).pl(fold === undefined ? 38 : 26).pr(8).mx(4).gap(6).items_center().rounded(5).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_hover(this.hoverOn(hk))
        .when(Boolean(onClick), (e) => e.on_click((_e, cx) => onClick(cx)))
        .when(Boolean(style.menu), (e) => e.on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); style.menu(hk); }))
        .when(fold !== undefined, (e) => e.child(icon(fold ? "chevron-down" : "chevron-right", 11, t.dim)))
        .child(icon(ico, 12, color)).child(div().min_w(0).flex_shrink(1).truncate().when(Boolean(style.color), (e) => e.text_color(style.color)).child(name))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(detail ?? ""))
        .when(running, (e) => e.child(this.spinner(t)))
        .when(hovered && !running, (e) => e.children(actions ?? []))
        .when(Boolean(extra), (e) => e.child(div().id(`ex-${hk}`).flex_none().text_size(11).text_color(style.extraColor ?? t.muted)
          .when(Boolean(style.tip), (e) => e.tooltip(style.tip)).child(extra)));
    };
    const confirm = (key) => { if (this.confirm?.key === key) rows.push(this.confirmBar(t)); };
    // A branch row folds open to its commits: click toggles, the hover buttons act.
    const foldKey = (ref) => `blog:${root}:${ref}`;
    const toggleLog = (ref) => (cx) => {
      const k = foldKey(ref);
      if (this.expanded.has(k)) this.expanded.delete(k);
      else { this.expanded.add(k); if (!repo.logs?.get(ref)?.commits) this.loadBranchLog(repo, ref, cx); }
      cx.notify();
    };
    const commits = (ref) => {
      if (!this.expanded.has(foldKey(ref))) return;
      const l = repo.logs?.get(ref);
      if (!l?.commits) { rows.push(div().pl(56).py(2).text_size(11).text_color(t.dim).child(l?.error ?? "Loading…")); return; }
      if (l.error) rows.push(div().pl(56).pr(8).py(2).text_size(11).text_color(t.ansi1).child(l.error));
      for (const c of l.commits) {
        const paint = commitPaint(repo, c, t);
        rows.push(h_flex().id(`bc:${root}:${ref}:${c.sha}`).h(22).pl(56).pr(8).mx(4).gap(6).items_center().rounded(5).cursor_pointer()
        .hover((s) => s.bg(t.hover)).tooltip(commitTip(c, now, paint))
        .on_click(() => openViewer({ view: "commit", root: main.root, on: main.on, sha: c.sha }))
        .child(icon("commit", 12, paint?.color ?? t.accent))
        .child(div().flex_1().min_w(0).truncate().when(Boolean(paint), (e) => e.text_color(paint.color)).child(c.subject))
        .child(div().flex_none().max_w(80).truncate().text_size(11).text_color(t.dim).child(c.author))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(relativeTime(c.time, now).replace(" ago", ""))));
      }
      if (l.more) rows.push(div().id(`bc-more:${root}:${ref}`).h(22).pl(56).flex().items_center().text_size(11.5).text_color(t.accent).cursor_pointer()
        .on_click((_e, cx) => { l.limit += 50; this.loadBranchLog(repo, ref, cx); cx.notify(); }).child(l.loading ? "Loading…" : "Load more commits…"));
    };
    if (b.error) rows.push(div().pl(28).pr(8).text_size(11).text_color(t.ansi1).child(b.error));
    const r = b.refs;
    if (section("local", "Branches", r.local.length, [iconButton(t, `new-branch-${root}`, "plus", `Create branch in ${tilde(main.root)}`, (cx) => this.openPrompt("branch", root, cx))])) {
      if (this.prompt?.kind === "branch" && this.prompt.root === root) rows.push(this.promptBox(t));
      // Most recent activity first: a checked-out branch counts its worktree's uncommitted edits too.
      const local = r.local.map((br) => ({ ...br, commitTime: br.time, editTime: checkedOut.get(br.name)?.editTime })).sort(byActivity);
      for (const br of local) {
        const here = br.name === main.branch, elsewhere = !here && checkedOut.get(br.name);
        const state = branchState(br), color = stateColor(state.kind, t), tag = `bl:${root}:l-${br.name}`;
        const detail = elsewhere ? `worktree · ${relativeTime(br.time, now)}` : relativeTime(br.time, now);
        const ref = `refs/heads/${br.name}`;
        // Pull/push: in the checkout that has the branch, else on the branch itself (fast-forward only).
        const holder = here ? main : elsewhere, id = `${root}-${br.name}`;
        const behind = br.behind ? ` ↓${br.behind}` : "", ahead = br.ahead ? ` ↑${br.ahead}` : "";
        const sync = [
          br.upstream && !br.gone ? iconButton(t, `bpull-${id}`, "pull", `Pull${behind} from ${br.upstream}${holder ? "" : " (fast-forward)"}`, (cx) =>
            holder ? this.act(holder, "Pull", () => git.pull(holder), cx, { tag: `bl:${root}:l-${br.name}` }) : this.act(main, "Pull", () => git.pullBranch(main, br.name, br.upstream), cx, { tag: `bl:${root}:l-${br.name}` })) : null,
          state.kind === "diverged"
            ? iconButton(t, `bfpush-${id}`, "push", `Force push (with lease) to ${br.upstream}`, (cx) => this.ask(`force-${id}`,
                `Force push ${br.name} to ${br.upstream}? Its ${br.behind} remote commit${br.behind === 1 ? "" : "s"} not here will be replaced (refused if someone pushed since your last fetch).`, "Force push",
                (cx) => holder ? this.act(holder, "Force push", () => git.push(holder, br.upstream, { force: true }), cx, { tag })
                  : this.act(main, "Force push", () => git.pushBranch(main, br.name, br.upstream, { force: true }), cx, { tag }), cx), { color })
            : iconButton(t, `bpush-${id}`, "push", br.upstream && !br.gone ? `Push${ahead} to ${br.upstream}` : `Publish ${br.name} to origin`, (cx) =>
                holder ? this.act(holder, "Push", () => git.push(holder, br.gone ? null : br.upstream), cx, { tag })
                  : this.act(main, "Push", () => git.pushBranch(main, br.name, br.gone ? null : br.upstream), cx, { tag })),
        ].filter(Boolean);
        const actions = elsewhere
          ? [...sync, iconButton(t, `goto-${root}-${br.name}`, "worktree", `Show worktree ${tilde(elsewhere.root)} in Changes`, (cx) => {
              this.select(elsewhere.root, cx); this.tab = "changes"; elsewhere.open = true; this.repos.get(root).open = true; cx.notify(); })]
          : here ? sync : [...sync,
              iconButton(t, `co-${root}-${br.name}`, "check", `Check out in ${tilde(main.root)}`, (cx) => this.act(main, "Checkout", () => git.checkout(main, br.name), cx, { tag: `bl:${root}:l-${br.name}` })),
              iconButton(t, `del-${root}-${br.name}`, "trash", "Delete branch", (cx) =>
                this.ask(`br-del-${root}-${br.name}`, `Delete branch ${br.name}?`, "Delete", (cx) => this.act(main, "Delete branch", () => git.deleteBranch(main, br.name), cx, { tag: `bl:${root}:l-${br.name}` }), cx))];
        rows.push(line(`l-${br.name}`, here ? "check" : elsewhere ? "worktree" : "branch", state.kind !== "synced" ? color : here ? t.accent : elsewhere ? t.ansi5 : t.muted,
          br.name, detail, state.label || null, toggleLog(ref), actions, this.expanded.has(foldKey(ref)),
          { color: state.kind === "synced" ? null : color, extraColor: color, tip: state.tip,
            menu: (hk) => this.branchMenu(repo, br, here ? main : elsewhere || null, hk) }));
        confirm(`br-del-${root}-${br.name}`);
        confirm(`force-${id}`);
        confirm(`menu:bl:${root}:l-${br.name}`);
        commits(ref);
      }
    }
    if (r.remote.length && section("remote", "Remotes", r.remote.length)) {
      for (const br of r.remote) {
        const ref = `refs/remotes/${br.name}`;
        rows.push(line(`r-${br.name}`, "branch", t.ansi5, br.name, relativeTime(br.time, now), null, toggleLog(ref),
          [iconButton(t, `rco-${root}-${br.name}`, "check", `Check out as a local branch in ${tilde(main.root)}`, (cx) => this.act(main, "Checkout", () => git.checkoutRemote(main, br.name), cx, { tag: `bl:${root}:r-${br.name}` }))],
          this.expanded.has(foldKey(ref)), { menu: (hk) => this.remoteMenu(repo, br.name, hk) }));
        confirm(`menu:bl:${root}:r-${br.name}`);
        commits(ref);
      }
    }
    if (section("stash", "Stashes", b.stashes.length, [iconButton(t, `new-stash-${root}`, "stash", `Stash changes in ${tilde(main.root)}`, (cx) => this.openPrompt("stash", root, cx))])) {
      if (this.prompt?.kind === "stash" && this.prompt.root === root) rows.push(this.promptBox(t));
      for (const st of b.stashes) {
        const k = `st-${root}-${st.ref}`;
        rows.push(line(`s-${st.ref}`, "stash", t.ansi3, st.message, `${st.ref} · ${relativeTime(st.time, now)}`, null, null, [
          iconButton(t, `sa-${k}`, "check", "Apply", (cx) => this.act(main, "Stash apply", () => git.stashApply(main, st.ref), cx, { tag: `bl:${root}:s-${st.ref}` })),
          iconButton(t, `sp-${k}`, "pull", "Pop", (cx) => this.act(main, "Stash pop", () => git.stashPop(main, st.ref), cx, { tag: `bl:${root}:s-${st.ref}` })),
          iconButton(t, `sd-${k}`, "trash", "Drop", (cx) => this.ask(k, `Drop ${st.ref}? This cannot be undone.`, "Drop", (cx) => this.act(main, "Stash drop", () => git.stashDrop(main, st.ref), cx, { tag: `bl:${root}:s-${st.ref}` }), cx)),
        ]));
        confirm(k);
      }
    }
    if (r.tags.length && section("tags", "Tags", r.tags.length)) {
      for (const tg of r.tags) rows.push(line(`t-${tg.name}`, "tag", t.ansi3, tg.name, tg.subject, null,
        () => openViewer({ view: "commit", root: main.root, on: main.on, sha: tg.name })));
    }
    return rows;
  }

  promptBox(t) {
    return h_flex().pr(10).pl(38).py(4).gap(5)
      .child(div().id("prompt-box").flex_1().h(26).px(8).flex().items_center().rounded(6).border_1().border_color(t.accent).bg(t.surface)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(Input.new(this.prompts[this.prompt.kind]).h_full().text_size(12).text_color(t.foreground)))
      .child(button(t, "prompt-ok", this.prompt.kind === "branch" ? "Create" : "Stash", (cx) => this.submitPrompt(cx), { primary: true }))
      .child(iconButton(t, "prompt-x", "minus", "Cancel", (cx) => { this.prompt = null; cx.notify(); }));
  }
}
