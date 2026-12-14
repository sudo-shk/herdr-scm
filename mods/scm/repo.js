// Git over herdr's exec: discovery, loading and the actions Source Control offers.
import { exec } from "herdr";
import { parseStatus, parseLog, parseRefs, parseStash, parseBlame, parseWorktrees, parseNameStatus, reposFromFind, commitStates as mergeStates, LOG_FORMAT, REF_FORMAT, STASH_FORMAT } from "./git.js";

// Reads write nothing under .git (no index refresh, no fsmonitor cookie), so a folder watch stays quiet.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "color.ui=false"];
const SKIP = ["node_modules", ".venv", "venv", "target", "dist", "build", ".cache", ".terraform", "vendor", ".next"];

async function git(repo, args, { read = true, timeout } = {}) {
  const r = await exec("git", [...(read ? READ : []), ...args], { cwd: repo.root, on: repo.on, timeout });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `git ${args[0]} failed`);
  return r.stdout;
}

// The repo that holds `cwd` (if any) plus every repo below it, like VS Code's repository scan.
// Checkouts of one repo (its worktrees, wherever they live) come back as one entry:
// { root: the main checkout, worktrees: [{ path, branch, main, prunable }] }.
export async function discover(cwd, on, depth = 4) {
  const roots = new Set();
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
  if (top?.code === 0) roots.add(top.stdout.trim());
  const prune = SKIP.flatMap((d, i) => [...(i ? ["-o"] : []), "-name", d]);
  const found = await exec("find", [cwd, "-maxdepth", String(depth), "(", ...prune, ")", "-prune", "-o", "-name", ".git", "-print"],
    { cwd, on, timeout: 8000 }).catch(() => null);
  for (const r of reposFromFind(found?.stdout ?? "")) roots.add(r);
  const repos = new Map();
  for (const path of [...roots].sort().slice(0, 64)) {
    if ([...repos.values()].some((r) => r.worktrees.some((w) => w.path === path))) continue;
    const list = await worktrees({ root: path, on }).catch(() => [{ path, branch: null, main: true, prunable: false }]);
    const root = (list.find((w) => w.main) ?? list[0])?.path ?? path;
    if (!repos.has(root)) repos.set(root, { root, worktrees: list.filter((w) => !w.prunable) });
  }
  return [...repos.values()].sort((a, b) => a.root.localeCompare(b.root));
}

// The main checkout first, then the others by branch.
export async function worktrees(repo) {
  const list = parseWorktrees(await git(repo, ["worktree", "list", "--porcelain"]));
  return [...list.filter((w) => w.main), ...list.filter((w) => !w.main).sort((a, b) => a.branch.localeCompare(b.branch))];
}

// What branches are compared against: the remote's default branch, else a local main/master.
export async function baseBranch(repo) {
  const remote = await git(repo, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).catch(() => "");
  if (remote.trim()) return remote.trim();
  for (const name of ["main", "master", "trunk", "develop"]) {
    if (await git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`]).then(() => true, () => false)) return name;
  }
  return null;
}

// Local branches other than `exclude` (the checked-out ones), newest first, with commits ahead of base.
export async function branchesVsBase(repo, base, exclude = []) {
  const US = "\x1f", fields = `%(refname:short)${US}%(committerdate:unix)${US}%(subject)${US}%(upstream:short)${US}%(upstream:track)`;
  const out = await git(repo, ["for-each-ref", "--sort=-committerdate", `--format=${fields}${base ? `${US}%(ahead-behind:${base})` : ""}`, "refs/heads"])
    .catch(() => git(repo, ["for-each-ref", "--sort=-committerdate", `--format=${fields}`, "refs/heads"]));
  return out.split("\n").filter(Boolean).map((l) => {
    const [name, time, subject, upstream, track, ab] = l.split(US);
    const [ahead, behind] = (ab ?? "").split(" ").map(Number);
    // ahead/behind are against base; up.* are against the branch's own upstream.
    const up = { upstream: upstream || null, gone: track === "[gone]",
      ahead: +(/ahead (\d+)/.exec(track)?.[1] ?? 0), behind: +(/behind (\d+)/.exec(track)?.[1] ?? 0) };
    return { name, time: +time, subject, ahead: Number.isFinite(ahead) ? ahead : null, behind: Number.isFinite(behind) ? behind : null,
      upstream: up.upstream, gone: up.gone, up };
  }).filter((b) => !exclude.includes(b.name) && b.name !== base);
}

// Each local branch's last commit time (seconds), by name.
export async function branchTimes(repo) {
  const out = await git(repo, ["for-each-ref", "--format=%(refname:short)%09%(committerdate:unix)", "refs/heads"]);
  return Object.fromEntries(out.split("\n").filter(Boolean).map((l) => { const [name, time] = l.split("\t"); return [name, +time]; }));
}

// When the newest of these changed files was last written (seconds), or null. Deleted files are skipped.
export async function newestEdit(repo, paths) {
  if (!paths.length) return null;
  const some = paths.slice(0, 200);
  let r = await exec("stat", ["-c", "%Y", "--", ...some], { cwd: repo.root, on: repo.on }).catch(() => null);
  if (!r?.stdout.trim()) r = await exec("stat", ["-f", "%m", "--", ...some], { cwd: repo.root, on: repo.on }).catch(() => null); // BSD/macOS
  const times = (r?.stdout ?? "").split("\n").map(Number).filter((n) => n > 0);
  return times.length ? Math.max(...times) : null;
}

// The files a branch changed since it left base (base...branch), like a pull request's.
export const compareFiles = async (repo, base, branch) =>
  parseNameStatus(await git(repo, ["diff", "--name-status", "-z", "--no-renames", `${base}...${branch}`]));

export const status = async (repo) =>
  parseStatus(await git(repo, ["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all"]));

// One file's history (path), one branch's (ref), every branch's (all) or the checkout's.
export const log = async (repo, { all = true, limit = 300, path, ref } = {}) => parseLog(await git(repo, [
  "log", ...(path ? ["--follow"] : ref ? ["--date-order", ref] : all ? ["--exclude=refs/stash", "--all", "--date-order"] : ["--date-order"]), `-n${limit}`, `--format=${LOG_FORMAT}`,
  "--", ...(path ? [path] : []),
]).catch((e) => { if (/does not have any commits|bad default revision/.test(e.message)) return ""; throw e; }));

// sha -> ahead | behind | unpublished for commits not in sync with a remote (at most 2000 of each).
// Without a remote there is nothing to be in sync with, so nothing is painted.
export async function commitStates(repo) {
  if (!(await git(repo, ["remote"])).trim()) return new Map();
  const US = "\x1f", branches = (await git(repo, ["for-each-ref", `--format=%(refname)${US}%(upstream)${US}%(upstream:track)`, "refs/heads"]))
    .split("\n").filter(Boolean).map((l) => { const [ref, upstream, track] = l.split(US); return { ref, upstream: track === "[gone]" ? "" : upstream }; });
  const tracked = branches.filter((b) => b.upstream);
  const revs = (tips, not) => (tips.length ? git(repo, ["rev-list", "-n2000", ...tips, "--not", not]) : "");
  const [toPush, toPull, unpublished] = await Promise.all([
    revs(tracked.map((b) => b.ref), "--remotes"),
    revs(tracked.map((b) => b.upstream), "--branches"),
    revs(branches.filter((b) => !b.upstream).map((b) => b.ref), "--remotes"),
  ]);
  return mergeStates({ toPush, toPull, unpublished });
}

// Every tip the graph draws from (HEAD, branches, remotes, tags; not stashes), as one string:
// when it changes the graph is out of date. An empty repo has none.
export const graphTips = async (repo) => (await git(repo, ["show-ref", "--head"]).catch(() => ""))
  .split("\n").filter((l) => l && !l.endsWith(" refs/stash")).join("\n");

export const refs = async (repo) => parseRefs(await git(repo, ["for-each-ref", `--format=${REF_FORMAT}`, "--sort=-committerdate", "refs/heads", "refs/remotes", "refs/tags"]));
export const stashes = async (repo) => parseStash(await git(repo, ["stash", "list", `--format=${STASH_FORMAT}`]));
export const blame = async (repo, path) => parseBlame(await git(repo, ["blame", "--porcelain", "--", path], { timeout: 60000 }));

// --- diffs ---

const DIFF = ["--no-ext-diff", "--no-textconv", "--no-color"];
export async function fileDiff(repo, { path, staged, untracked }) {
  if (untracked) {
    const r = await exec("git", [...READ, "diff", ...DIFF, "--no-index", "--", "/dev/null", path], { cwd: repo.root, on: repo.on });
    return r.stdout; // --no-index exits 1 when files differ
  }
  return git(repo, ["diff", ...DIFF, ...(staged ? ["--cached"] : []), "--", path]);
}

export async function commitInfo(repo, sha) {
  const US = "\x1f";
  const head = await git(repo, ["show", "-s", `--format=%H${US}%P${US}%an${US}%ae${US}%at${US}%D${US}%B`, sha]);
  const [full, parents, author, email, time, refsText, body] = head.split(US);
  const stat = await git(repo, ["show", "--format=", "--numstat", "-z", "--no-renames", ...(parents.includes(" ") ? ["--first-parent", "-m"] : []), sha]);
  const files = stat.split("\0").filter(Boolean).map((e) => {
    const [a, d, ...p] = e.split("\t");
    return { path: p.join("\t"), add: Number(a) || 0, del: Number(d) || 0, binary: a === "-" };
  });
  return { sha: full, parents: parents ? parents.split(" ") : [], author, email, time: +time, refs: refsText ? refsText.split(", ") : [], message: body.trim(), files };
}

export const compareDiff = (repo, base, branch, path) => git(repo, ["diff", ...DIFF, `${base}...${branch}`, "--", path]);

export const commitFileDiff = (repo, sha, path, merge) =>
  git(repo, ["show", ...DIFF, "--format=", ...(merge ? ["--first-parent", "-m"] : []), sha, "--", path]);

// --- actions (each one git step; the panel refreshes after) ---

const act = (repo, args, timeout) => git(repo, args, { read: false, timeout });
export const stage = (repo, paths) => act(repo, ["add", "-A", "--", ...paths]);
export const unstage = (repo, paths, hasHead) => act(repo, hasHead ? ["restore", "--staged", "--", ...paths] : ["rm", "--cached", "-r", "-q", "--", ...paths]);
export async function discard(repo, files) {
  const tracked = files.filter((f) => !f.untracked).map((f) => f.path), fresh = files.filter((f) => f.untracked).map((f) => f.path);
  if (tracked.length) await act(repo, ["restore", "--worktree", "--", ...tracked]);
  if (fresh.length) await act(repo, ["clean", "-f", "-q", "--", ...fresh]);
}
// Like VS Code's smart commit: with nothing staged, commit every change.
export const commit = async (repo, message, { stageAll }) => {
  if (stageAll) await act(repo, ["add", "-A"]);
  return act(repo, ["commit", "-m", message]);
};
export const fetch = (repo) => act(repo, ["fetch", "--all", "--prune"], 120000);
export const pull = (repo) => act(repo, ["pull", "--no-edit"], 120000);
// force: true or "lease" replaces the remote branch only if nobody pushed since our last fetch
// (after a rebase/amend); "force" replaces it whatever is there.
const forceFlag = (force, ref) => (force === "force" ? ["--force"] : force ? [ref ? `--force-with-lease=${ref}` : "--force-with-lease"] : []);
export const push = (repo, upstream, { force } = {}) =>
  act(repo, upstream ? ["push", ...forceFlag(force)] : ["push", "-u", "origin", "HEAD"], 120000);
// For a branch that isn't checked out: push it (publishing it when it has no upstream),
// or fast-forward it from its upstream without checking it out (git refuses if it diverged).
const splitUpstream = (upstream) => { const i = upstream.indexOf("/"); return [upstream.slice(0, i), upstream.slice(i + 1)]; };
export const pushBranch = (repo, name, upstream, { force } = {}) => {
  if (!upstream) return act(repo, ["push", "-u", "origin", `refs/heads/${name}:refs/heads/${name}`], 120000);
  const [remote, branch] = splitUpstream(upstream);
  return act(repo, ["push", ...forceFlag(force, `refs/heads/${branch}`), remote, `refs/heads/${name}:refs/heads/${branch}`], 120000);
};
export const pullBranch = (repo, name, upstream) => {
  const [remote, branch] = splitUpstream(upstream);
  return act(repo, ["fetch", remote, `refs/heads/${branch}:refs/heads/${name}`], 120000);
};
export const checkout = (repo, name) => act(repo, ["switch", name]);
export const checkoutRemote = (repo, remote) => act(repo, ["switch", "--track", remote]);
export const createBranch = (repo, name) => act(repo, ["switch", "-c", name]);
export const deleteBranch = (repo, name, { force } = {}) => act(repo, ["branch", force ? "-D" : "-d", name]);
export const deleteRemoteBranch = (repo, remoteBranch) => { const [remote, branch] = splitUpstream(remoteBranch); return act(repo, ["push", remote, "--delete", branch], 120000); };
export const merge = (repo, name) => act(repo, ["merge", "--no-edit", name], 120000);
export const rebase = (repo, onto) => act(repo, ["rebase", onto], 120000);
export const removeWorktree = (repo, path) => act(repo, ["worktree", "remove", path]);
export const stashPush = (repo, message) => act(repo, ["stash", "push", "-u", ...(message ? ["-m", message] : [])]);
export const stashApply = (repo, ref) => act(repo, ["stash", "apply", ref]);
export const stashPop = (repo, ref) => act(repo, ["stash", "pop", ref]);
export const stashDrop = (repo, ref) => act(repo, ["stash", "drop", ref]);
