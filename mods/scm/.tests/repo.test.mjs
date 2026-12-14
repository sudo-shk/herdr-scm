// Run: node --import ./.tests/register.mjs --test .tests/   (from the mod folder)
// Drives repo.js against throwaway git repos, the way the panel does.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, utimesSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as git from "../repo.js";

let base, repo;
const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" });

function makeRepo(dir) {
  mkdirSync(dir, { recursive: true });
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "t@t"); sh(dir, "config", "user.name", "T");
  writeFileSync(join(dir, "a.txt"), "one\n");
  sh(dir, "add", "."); sh(dir, "commit", "-qm", "init");
}

before(() => {
  base = mkdtempSync(join(tmpdir(), "scm-test-"));
  makeRepo(join(base, "alpha"));
  makeRepo(join(base, "group", "beta"));
  mkdirSync(join(base, "node_modules", "dep"), { recursive: true });
  makeRepo(join(base, "node_modules", "dep"));
  repo = { root: join(base, "alpha"), on: null };
});

const roots = (found) => found.map((r) => [r.root, r.worktrees.map((w) => [w.path, w.branch])]);

test("discover finds every repo under a folder that is not a repo, skipping node_modules", async () => {
  assert.deepEqual(roots(await git.discover(base, null)), [
    [join(base, "alpha"), [[join(base, "alpha"), "main"]]],
    [join(base, "group", "beta"), [[join(base, "group", "beta"), "main"]]],
  ]);
});

test("discover from inside a repo includes that repo", async () => {
  mkdirSync(join(base, "alpha", "src"), { recursive: true });
  assert.deepEqual((await git.discover(join(base, "alpha", "src"), null)).map((r) => r.root), [join(base, "alpha")]);
});

test("discover groups a repo's worktrees under it, wherever they live", async () => {
  const outside = mkdtempSync(join(tmpdir(), "scm-wt-"));
  sh(repo.root, "worktree", "add", "-q", join(outside, "far"), "-b", "far");
  sh(repo.root, "worktree", "add", "-q", join(base, "alpha-near"), "-b", "near");
  assert.deepEqual(roots(await git.discover(base, null)), [
    [join(base, "alpha"), [[join(base, "alpha"), "main"], [join(outside, "far"), "far"], [join(base, "alpha-near"), "near"]]],
    [join(base, "group", "beta"), [[join(base, "group", "beta"), "main"]]],
  ]);
  sh(repo.root, "worktree", "remove", join(outside, "far")); sh(repo.root, "branch", "-D", "far");
  sh(repo.root, "worktree", "remove", join(base, "alpha-near")); sh(repo.root, "branch", "-D", "near");
});

test("stage, unstage and commit move files between the groups", async () => {
  writeFileSync(join(repo.root, "a.txt"), "two\n");
  writeFileSync(join(repo.root, "new.txt"), "fresh\n");
  let s = await git.status(repo);
  assert.deepEqual(s.unstaged.map((f) => f.path).sort(), ["a.txt", "new.txt"]);

  await git.stage(repo, ["a.txt"]);
  s = await git.status(repo);
  assert.deepEqual(s.staged.map((f) => f.path), ["a.txt"]);

  await git.unstage(repo, ["a.txt"], s.hasHead);
  s = await git.status(repo);
  assert.equal(s.staged.length, 0);

  await git.commit(repo, "smart commit", { stageAll: true });
  s = await git.status(repo);
  assert.equal(s.staged.length + s.unstaged.length, 0);
  assert.equal((await git.log(repo))[0].subject, "smart commit");
});

test("discard restores tracked files and deletes untracked ones", async () => {
  writeFileSync(join(repo.root, "a.txt"), "scribble\n");
  writeFileSync(join(repo.root, "junk.txt"), "junk\n");
  const s = await git.status(repo);
  await git.discard(repo, s.unstaged);
  assert.equal((await git.status(repo)).unstaged.length, 0);
  assert.equal(existsSync(join(repo.root, "junk.txt")), false);
});

test("diffs show working, staged and untracked changes", async () => {
  writeFileSync(join(repo.root, "a.txt"), "three\n");
  assert.match(await git.fileDiff(repo, { path: "a.txt" }), /\+three/);
  await git.stage(repo, ["a.txt"]);
  assert.match(await git.fileDiff(repo, { path: "a.txt", staged: true }), /\+three/);
  writeFileSync(join(repo.root, "u.txt"), "untracked\n");
  assert.match(await git.fileDiff(repo, { path: "u.txt", untracked: true }), /\+untracked/);
  await git.discard(repo, [{ path: "u.txt", untracked: true }]);
  await git.commit(repo, "three", { stageAll: false });
});

test("commitInfo lists a commit's files, and blame and file history name it", async () => {
  const [head] = await git.log(repo);
  const c = await git.commitInfo(repo, head.sha);
  assert.equal(c.message, "three");
  assert.deepEqual(c.files.map((f) => [f.path, f.add, f.del]), [["a.txt", 1, 1]]);
  assert.match(await git.commitFileDiff(repo, c.sha, "a.txt"), /-two\n\+three/);
  const blame = await git.blame(repo, "a.txt");
  assert.equal(blame[0].sha, c.sha);
  assert.deepEqual((await git.log(repo, { path: "a.txt" })).map((x) => x.subject), ["three", "smart commit", "init"]);
});

test("branches: create, list, checkout and delete", async () => {
  await git.createBranch(repo, "feature");
  let r = await git.refs(repo);
  assert.equal(r.local.find((b) => b.current).name, "feature");
  await git.checkout(repo, "main");
  await git.deleteBranch(repo, "feature");
  r = await git.refs(repo);
  assert.deepEqual(r.local.map((b) => b.name), ["main"]);
});

test("stash: push with a message, apply and drop", async () => {
  writeFileSync(join(repo.root, "a.txt"), "stashed\n");
  await git.stashPush(repo, "wip thing");
  assert.equal((await git.status(repo)).unstaged.length, 0);
  const [st] = await git.stashes(repo);
  assert.match(st.message, /wip thing/);
  await git.stashApply(repo, st.ref);
  assert.equal((await git.status(repo)).unstaged.length, 1);
  await git.stashDrop(repo, st.ref);
  assert.equal((await git.stashes(repo)).length, 0);
});

test("the all-branches log leaves out a stash's internal commits", async () => {
  writeFileSync(join(repo.root, "a.txt"), "stashed again\n");
  await git.stashPush(repo, "wip graph");
  const subjects = (await git.log(repo, { all: true })).map((c) => c.subject);
  assert.ok(subjects.length > 0);
  assert.ok(!subjects.some((s) => /wip graph|^index on |^WIP on /.test(s)), subjects.join(" | "));
  const [st] = await git.stashes(repo);
  await git.stashDrop(repo, st.ref);
});

test("a failing action rejects with git's message", async () => {
  await assert.rejects(git.checkout(repo, "no-such-branch"), /no-such-branch|invalid reference/);
});

test("log on a repo without commits is empty, not an error", async () => {
  const fresh = join(base, "fresh");
  mkdirSync(fresh); sh(fresh, "init", "-q");
  assert.deepEqual(await git.log({ root: fresh, on: null }), []);
});

test("branches not checked out anywhere show what they changed against the base branch", async () => {
  sh(repo.root, "switch", "-q", "-c", "topic");
  writeFileSync(join(repo.root, "topic.txt"), "t\n");
  sh(repo.root, "add", "topic.txt"); sh(repo.root, "commit", "-qm", "topic work");
  sh(repo.root, "switch", "-q", "main");
  sh(repo.root, "branch", "-q", "parked");
  const base = await git.baseBranch(repo);
  assert.equal(base, "main");
  const list = await git.branchesVsBase(repo, base, ["main"]);
  assert.deepEqual(list.map((b) => [b.name, b.ahead]).sort(), [["parked", 0], ["topic", 1]]);
  assert.deepEqual(await git.compareFiles(repo, base, "topic"), [{ path: "topic.txt", code: "A" }]);
  assert.match(await git.compareDiff(repo, base, "topic", "topic.txt"), /\+t/);
  sh(repo.root, "branch", "-q", "-D", "topic", "parked");
});

test("log of one branch lists that branch's commits, newest first", async () => {
  sh(repo.root, "switch", "-q", "-c", "solo");
  writeFileSync(join(repo.root, "solo.txt"), "s\n");
  sh(repo.root, "add", "solo.txt"); sh(repo.root, "commit", "-qm", "solo work");
  sh(repo.root, "switch", "-q", "main");
  const solo = await git.log(repo, { ref: "solo", limit: 2 });
  assert.deepEqual(solo.map((c) => c.subject), ["solo work", "three"]);
  assert.ok(!(await git.log(repo, { ref: "main" })).some((c) => c.subject === "solo work"));
  sh(repo.root, "branch", "-q", "-D", "solo");
});

test("a branch that is not checked out can be published, pushed and fast-forward pulled", async () => {
  const origin = mkdtempSync(join(tmpdir(), "scm-origin-")), other = mkdtempSync(join(tmpdir(), "scm-other-"));
  sh(origin, "init", "-q", "--bare", "-b", "main");
  sh(repo.root, "remote", "add", "origin", origin);
  sh(repo.root, "push", "-q", "-u", "origin", "main");
  sh(repo.root, "branch", "-q", "parked");

  await git.pushBranch(repo, "parked", null); // publish: sets the upstream
  let parked = (await git.refs(repo)).local.find((b) => b.name === "parked");
  assert.equal(parked.upstream, "origin/parked");

  // Someone else adds a commit to parked on the remote.
  sh(other, "clone", "-q", "-b", "parked", origin, ".");
  sh(other, "config", "user.email", "o@o"); sh(other, "config", "user.name", "O");
  writeFileSync(join(other, "remote.txt"), "r\n");
  sh(other, "add", "."); sh(other, "commit", "-qm", "remote work"); sh(other, "push", "-q");

  await git.pullBranch(repo, "parked", parked.upstream);
  assert.equal((await git.log(repo, { ref: "parked", limit: 1 }))[0].subject, "remote work");

  // A local commit on parked goes up with pushBranch.
  sh(repo.root, "switch", "-q", "parked");
  writeFileSync(join(repo.root, "local.txt"), "l\n");
  sh(repo.root, "add", "local.txt"); sh(repo.root, "commit", "-qm", "local work");
  sh(repo.root, "switch", "-q", "main");
  await git.pushBranch(repo, "parked", "origin/parked");
  assert.match(sh(origin, "log", "-1", "--format=%s", "parked"), /local work/);
  sh(repo.root, "branch", "-q", "-D", "parked");
});

test("after a rebase, force push (with lease) replaces the remote branch; a plain push is refused", async () => {
  const origin = sh(repo.root, "remote", "get-url", "origin").trim();
  sh(repo.root, "switch", "-q", "-c", "rebased");
  writeFileSync(join(repo.root, "r.txt"), "1\n");
  sh(repo.root, "add", "r.txt"); sh(repo.root, "commit", "-qm", "first try");
  sh(repo.root, "push", "-q", "-u", "origin", "rebased");
  sh(repo.root, "commit", "-q", "--amend", "-m", "rewritten"); // history rewritten, like a rebase
  sh(repo.root, "switch", "-q", "main");
  const br = (await git.refs(repo)).local.find((b) => b.name === "rebased");
  await assert.rejects(git.pushBranch(repo, "rebased", br.upstream));
  await git.pushBranch(repo, "rebased", br.upstream, { force: true });
  assert.match(sh(origin, "log", "-1", "--format=%s", "rebased"), /rewritten/);
  sh(repo.root, "switch", "-q", "rebased");
  sh(repo.root, "commit", "-q", "--amend", "-m", "rewritten again");
  await git.push(repo, "origin/rebased", { force: true });
  assert.match(sh(origin, "log", "-1", "--format=%s", "rebased"), /rewritten again/);
  sh(repo.root, "switch", "-q", "main"); sh(repo.root, "branch", "-q", "-D", "rebased");
});

test("branchesVsBase also reports each branch's upstream and whether it is gone", async () => {
  sh(repo.root, "branch", "-q", "lonely");
  const list = await git.branchesVsBase(repo, "main", []);
  const lonely = list.find((b) => b.name === "lonely");
  assert.equal(lonely.upstream, null);
  assert.equal(lonely.gone, false);
  sh(repo.root, "branch", "-q", "-D", "lonely");
});

test("menu actions: plain force push, merge, rebase, force delete, delete remote branch, remove worktree", async () => {
  sh(repo.root, "reset", "-q", "--hard"); sh(repo.root, "clean", "-qfd"); // start clean: earlier tests leave edits
  const origin = sh(repo.root, "remote", "get-url", "origin").trim();
  const log1 = (ref) => sh(repo.root, "log", "-1", "--format=%s", ref).trim();

  // force push without lease
  sh(repo.root, "switch", "-q", "-c", "hard");
  writeFileSync(join(repo.root, "h.txt"), "1\n"); sh(repo.root, "add", "h.txt"); sh(repo.root, "commit", "-qm", "h1");
  sh(repo.root, "push", "-q", "-u", "origin", "hard");
  sh(repo.root, "commit", "-q", "--amend", "-m", "h2");
  await git.push(repo, "origin/hard", { force: "force" });
  assert.match(sh(origin, "log", "-1", "--format=%s", "hard"), /h2/);

  // merge a branch into the checkout, then rebase another onto main
  sh(repo.root, "switch", "-q", "main");
  await git.merge(repo, "hard");
  assert.equal(log1("main"), "h2");
  sh(repo.root, "switch", "-q", "-c", "behind", "main~1");
  writeFileSync(join(repo.root, "b.txt"), "b\n"); sh(repo.root, "add", "b.txt"); sh(repo.root, "commit", "-qm", "b1");
  await git.rebase(repo, "main");
  assert.equal(sh(repo.root, "log", "-2", "--format=%s").trim(), "b1\nh2");

  // force delete an unmerged branch, delete a remote branch
  sh(repo.root, "switch", "-q", "main");
  await assert.rejects(git.deleteBranch(repo, "behind"));
  await git.deleteBranch(repo, "behind", { force: true });
  await git.deleteRemoteBranch(repo, "origin/hard");
  assert.throws(() => sh(origin, "rev-parse", "--verify", "-q", "hard"));
  sh(repo.root, "branch", "-q", "-D", "hard");

  // remove a linked worktree
  const wt = join(mkdtempSync(join(tmpdir(), "scm-rm-")), "wt");
  sh(repo.root, "worktree", "add", "-q", wt, "-b", "gone-soon");
  await git.removeWorktree(repo, wt);
  assert.equal((await git.worktrees(repo)).some((w) => w.path === wt), false);
  sh(repo.root, "branch", "-q", "-D", "gone-soon");
});

test("branchTimes gives each local branch's last commit time; newestEdit the latest change on disk", async () => {
  const times = await git.branchTimes(repo);
  assert.equal(typeof times.main, "number");
  assert.ok(times.main > 1_000_000_000);
  writeFileSync(join(repo.root, "edit-a.txt"), "a\n");
  writeFileSync(join(repo.root, "edit-b.txt"), "b\n");
  const past = new Date(Date.UTC(2020, 0, 1));
  utimesSync(join(repo.root, "edit-a.txt"), past, past);
  const newest = await git.newestEdit(repo, ["edit-a.txt", "edit-b.txt", "deleted-file.txt"]);
  assert.ok(Math.abs(newest - Date.now() / 1000) < 60, `newest ${newest}`);
  assert.equal(await git.newestEdit(repo, ["edit-a.txt"]), past.getTime() / 1000);
  assert.equal(await git.newestEdit(repo, []), null);
  rmSync(join(repo.root, "edit-a.txt")); rmSync(join(repo.root, "edit-b.txt"));
});

test("commitStates: commits to push, to pull and never published, by sha", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scm-states-")), me = { root: join(dir, "me"), on: null };
  makeRepo(me.root);
  assert.deepEqual(await git.commitStates(me), new Map(), "no remote: nothing to paint");
  const origin = join(dir, "origin.git");
  sh(dir, "init", "-q", "--bare", "-b", "main", origin);
  sh(me.root, "remote", "add", "origin", origin); sh(me.root, "push", "-q", "-u", "origin", "main");
  const head = (cwd) => sh(cwd, "rev-parse", "HEAD").trim();
  const pushed = head(me.root);
  // Someone else pushes to main.
  sh(dir, "clone", "-q", origin, "other");
  const other = join(dir, "other");
  sh(other, "config", "user.email", "o@o"); sh(other, "config", "user.name", "O");
  writeFileSync(join(other, "r.txt"), "r\n"); sh(other, "add", "."); sh(other, "commit", "-qm", "theirs"); sh(other, "push", "-q");
  sh(me.root, "fetch", "-q");
  const theirs = sh(me.root, "rev-parse", "origin/main").trim();
  // A local commit on main, and one on a branch never published.
  writeFileSync(join(me.root, "l.txt"), "l\n"); sh(me.root, "add", "."); sh(me.root, "commit", "-qm", "mine");
  const mine = head(me.root);
  sh(me.root, "switch", "-q", "-c", "draft");
  writeFileSync(join(me.root, "d.txt"), "d\n"); sh(me.root, "add", "."); sh(me.root, "commit", "-qm", "draft");
  const draft = head(me.root);
  const states = await git.commitStates(me);
  assert.equal(states.get(mine), "ahead");
  assert.equal(states.get(theirs), "behind");
  assert.equal(states.get(draft), "unpublished");
  assert.equal(states.get(pushed), undefined);
  rmSync(dir, { recursive: true, force: true });
});

test("graphTips changes when a commit lands, and not for a stash", async () => {
  const me = { root: mkdtempSync(join(tmpdir(), "scm-tips-")), on: null };
  makeRepo(me.root);
  const before = await git.graphTips(me);
  assert.equal(await git.graphTips(me), before);
  writeFileSync(join(me.root, "a.txt"), "stashed\n"); sh(me.root, "stash", "-q");
  assert.equal(await git.graphTips(me), before, "the graph leaves stashes out");
  writeFileSync(join(me.root, "b.txt"), "b\n"); sh(me.root, "add", "."); sh(me.root, "commit", "-qm", "from a terminal");
  assert.notEqual(await git.graphTips(me), before);
  rmSync(me.root, { recursive: true, force: true });
});
