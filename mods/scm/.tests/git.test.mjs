// Run: node --test ~/.config/herdr-app/mods/scm/.tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseStatus, parseLog, graphRows, parseBlame, parseRefs, parseStash,
  reposFromFind, diffRows, relativeTime, LOG_FORMAT, parseWorktrees, parseNameStatus, branchState, byActivity, shortTime, vsBase, movedLogs,
} from "../git.js";

const NUL = "\0";

test("parseStatus reads branch, tracking and groups files the way Source Control shows them", () => {
  const out = [
    "# branch.oid 775bc33",
    "# branch.head main",
    "# branch.upstream origin/main",
    "# branch.ab +2 -1",
    "1 M. N... 100644 100644 100644 aaa bbb a",
    "1 .M N... 100644 100644 100644 ccc ccc b",
    "1 MM N... 100644 100644 100644 ddd eee both",
    "2 R. N... 100644 100644 100644 fff fff R100 new name", "old name",
    "u UU N... 100644 100644 100644 100644 g h i conflict",
    "? d/sp ace",
    "",
  ].join(NUL);
  const s = parseStatus(out);
  assert.equal(s.head, "main");
  assert.equal(s.upstream, "origin/main");
  assert.equal(s.ahead, 2);
  assert.equal(s.behind, 1);
  assert.equal(s.hasHead, true);
  assert.deepEqual(s.staged.map(f => [f.path, f.code]), [["a", "M"], ["both", "M"], ["new name", "R"]]);
  assert.equal(s.staged[2].orig, "old name");
  assert.deepEqual(s.unstaged.map(f => [f.path, f.code]), [["b", "M"], ["both", "M"], ["d/sp ace", "U"]]);
  assert.equal(s.unstaged[2].untracked, true);
  assert.deepEqual(s.conflicts.map(f => f.path), ["conflict"]);
});

test("parseStatus handles a fresh repo and a detached head", () => {
  const fresh = parseStatus(["# branch.oid (initial)", "# branch.head main", ""].join(NUL));
  assert.equal(fresh.hasHead, false);
  assert.equal(fresh.upstream, null);
  assert.equal(fresh.ahead, 0);
  const detached = parseStatus(["# branch.oid 1234567890abcdef", "# branch.head (detached)", ""].join(NUL));
  assert.equal(detached.head, "(detached 1234567)");
});

const US = "\x1f", RS = "\x1e";
const rec = (sha, parents, subject, refs = "") => [sha, parents.join(" "), "T", "t@t", "100", refs, subject].join(US) + RS + "\n";

test("parseLog splits records and refs", () => {
  const out = rec("c3", ["c2", "c1"], "Merge", "HEAD -> main, origin/main, tag: v1") + rec("c1", [], "init");
  const commits = parseLog(out);
  assert.equal(commits.length, 2);
  assert.deepEqual(commits[0].parents, ["c2", "c1"]);
  assert.deepEqual(commits[0].refs, ["HEAD -> main", "origin/main", "tag: v1"]);
  assert.equal(commits[0].time, 100);
  assert.deepEqual(commits[1].parents, []);
  assert.ok(LOG_FORMAT.includes("%x1f"));
});

test("graphRows lays a merge out in two lanes that fork and rejoin", () => {
  // m merges f (feature) into a (main); both come from root r.
  const commits = [
    { sha: "m", parents: ["a", "f"] },
    { sha: "f", parents: ["r"] },
    { sha: "a", parents: ["r"] },
    { sha: "r", parents: [] },
  ];
  const rows = graphRows(commits);
  assert.deepEqual(rows.map(r => r.lane), [0, 1, 0, 0]);
  // merge opens lane 1 below itself
  assert.deepEqual(rows[0].links, [1]);
  assert.deepEqual(rows[0].bottom, [true, true]);
  assert.deepEqual(rows[0].top, []);
  // the root closes lane 1 into lane 0
  assert.deepEqual(rows[3].links, [1]);
  assert.deepEqual(rows[3].top, [true, true]);
  assert.deepEqual(rows[3].bottom, []);
  assert.equal(Math.max(...rows.map(r => r.width)), 2);
});

test("graphRows keeps a linear history in one lane", () => {
  const rows = graphRows([{ sha: "b", parents: ["a"] }, { sha: "a", parents: [] }]);
  assert.deepEqual(rows.map(r => [r.lane, r.links.length, r.width]), [[0, 0, 1], [0, 0, 1]]);
});

test("parseBlame attributes every line, reusing commit info for repeated shas", () => {
  const out = [
    "aaaa 1 1 2", "author Ann", "author-time 50", "summary first", "filename f", "\tone",
    "aaaa 2 2", "\ttwo",
    "0000000000000000000000000000000000000000 3 3 1", "author Not Committed Yet", "author-time 60", "summary Version of f", "filename f", "\tthree",
    "",
  ].join("\n");
  const lines = parseBlame(out);
  assert.deepEqual(lines.map(l => [l.sha, l.author, l.text, l.line]), [
    ["aaaa", "Ann", "one", 1], ["aaaa", "Ann", "two", 2],
    ["0000000000000000000000000000000000000000", "Not Committed Yet", "three", 3],
  ]);
  assert.equal(lines[0].first, true);
  assert.equal(lines[1].first, false);
  assert.equal(lines[2].uncommitted, true);
  assert.equal(lines[1].summary, "first");
});

test("parseRefs groups local, remote and tags and reads tracking", () => {
  const row = (...f) => f.join(US);
  const out = [
    row("refs/heads/main", "775bc33", "origin/main", "[ahead 1, behind 2]", "*", "100", "Merge"),
    row("refs/heads/feat", "f50aa50", "", "", " ", "90", "f1"),
    row("refs/remotes/origin/HEAD", "775bc33", "", "", " ", "100", "Merge"),
    row("refs/remotes/origin/main", "775bc33", "", "", " ", "100", "Merge"),
    row("refs/tags/v1", "775bc33", "", "", " ", "100", "Merge"),
    "",
  ].join("\n");
  const r = parseRefs(out);
  assert.deepEqual(r.local.map(b => [b.name, b.current, b.ahead, b.behind]), [["main", true, 1, 2], ["feat", false, 0, 0]]);
  assert.deepEqual(r.remote.map(b => b.name), ["origin/main"]);
  assert.deepEqual(r.tags.map(b => b.name), ["v1"]);
});

test("parseStash reads ref and message", () => {
  const s = parseStash(["stash@{0}", "On main: wip", "100"].join(US) + "\n");
  assert.deepEqual(s, [{ ref: "stash@{0}", message: "On main: wip", time: 100 }]);
});

test("reposFromFind turns .git entries into sorted, unique repo roots", () => {
  const out = "/p/b/.git\n/p/a/.git\n/p/a/sub/.git\n/p/b/.git\n";
  assert.deepEqual(reposFromFind(out), ["/p/a", "/p/a/sub", "/p/b"]);
});

test("diffRows numbers old and new lines from hunk headers", () => {
  const rows = diffRows(["diff --git a/x b/x", "@@ -3,2 +3,3 @@", " ctx", "-old", "+new", "+more"]);
  assert.deepEqual(rows.map(r => [r.kind, r.old, r.number]), [
    ["", undefined, undefined], ["@", undefined, undefined], [" ", 3, 3], ["-", 4, undefined], ["+", undefined, 4], ["+", undefined, 5],
  ]);
});

test("relativeTime speaks like GitLens", () => {
  assert.equal(relativeTime(1000, 1000), "just now");
  assert.equal(relativeTime(1000 - 120, 1000), "2 minutes ago");
  assert.equal(relativeTime(1000 - 3600, 1000), "1 hour ago");
  assert.equal(relativeTime(0, 86400 * 400), "1 year ago");
});

test("parseWorktrees lists the main checkout first, then linked ones, skipping bare and noting detached", () => {
  const out = [
    "worktree /p/repo", "HEAD aaa", "branch refs/heads/main", "",
    "worktree /w/repo/feat", "HEAD bbb", "branch refs/heads/feat/x", "",
    "worktree /w/repo/det", "HEAD ccc1234567", "detached", "prunable gitdir file points to non-existent location", "",
  ].join("\n");
  assert.deepEqual(parseWorktrees(out), [
    { path: "/p/repo", branch: "main", main: true, prunable: false },
    { path: "/w/repo/feat", branch: "feat/x", main: false, prunable: false },
    { path: "/w/repo/det", branch: "(detached ccc1234)", main: false, prunable: true },
  ]);
  assert.deepEqual(parseWorktrees(["worktree /p/bare.git", "bare", "", "worktree /p/wt", "HEAD a", "branch refs/heads/x", ""].join("\n")),
    [{ path: "/p/wt", branch: "x", main: false, prunable: false }]);
});

test("parseNameStatus maps each changed path to its Source Control letter", () => {
  const out = ["M", "src/a.js", "A", "new file.txt", "D", "gone.md", "T", "link", ""].join(NUL);
  assert.deepEqual(parseNameStatus(out), [
    { path: "src/a.js", code: "M" }, { path: "new file.txt", code: "A" }, { path: "gone.md", code: "D" }, { path: "link", code: "T" },
  ]);
});

test("parseStatus notices an upstream that is gone (no ahead/behind line)", () => {
  const s = parseStatus(["# branch.oid abc", "# branch.head feat", "# branch.upstream origin/feat", ""].join(NUL));
  assert.equal(s.gone, true);
  const ok = parseStatus(["# branch.oid abc", "# branch.head feat", "# branch.upstream origin/feat", "# branch.ab +0 -0", ""].join(NUL));
  assert.equal(ok.gone, false);
});

test("branchState names a branch's sync state the way GitLens colors it", () => {
  const state = (b) => branchState(b).kind;
  assert.equal(state({ upstream: "origin/x", ahead: 0, behind: 0 }), "synced");
  assert.equal(state({ upstream: "origin/x", ahead: 2, behind: 0 }), "ahead");
  assert.equal(state({ upstream: "origin/x", ahead: 0, behind: 3 }), "behind");
  assert.equal(state({ upstream: "origin/x", ahead: 1, behind: 1 }), "diverged");
  assert.equal(state({ upstream: "origin/x", gone: true }), "gone");
  assert.equal(state({ upstream: null }), "unpublished");
  assert.equal(state({ detached: true }), "detached");
  assert.equal(branchState({ upstream: "origin/x", ahead: 2, behind: 1 }).label, "↓1 ↑2 diverged");
  assert.match(branchState({ upstream: "origin/x", ahead: 2, behind: 1 }).tip, /origin\/x: 2 commits to push and 1 to pull/);
});

test("byActivity puts the most recently committed or edited first, ties by name", () => {
  const items = [
    { name: "old", commitTime: 100 },
    { name: "edited", commitTime: 50, editTime: 300 },
    { name: "fresh", commitTime: 200 },
    { name: "b-tie", commitTime: 150 }, { name: "a-tie", commitTime: 150 },
    { name: "unknown" },
  ];
  assert.deepEqual(items.sort(byActivity).map((i) => i.name), ["edited", "fresh", "a-tie", "b-tie", "old", "unknown"]);
});

test("shortTime is a compact age for tight rows", () => {
  assert.equal(shortTime(1000, 1030), "now");
  assert.equal(shortTime(1000, 1000 + 5 * 60), "5m");
  assert.equal(shortTime(0, 3 * 3600), "3h");
  assert.equal(shortTime(0, 2 * 86400), "2d");
  assert.equal(shortTime(0, 3 * 604800), "3w");
  assert.equal(shortTime(0, 400 * 86400), "1y");
  assert.equal(shortTime(null, 100), "");
});

test("vsBase names only the non-zero side of a branch's distance from base", () => {
  assert.equal(vsBase(1, 0, "origin/main"), "1 ahead of origin/main");
  assert.equal(vsBase(0, 3, "origin/main"), "3 behind origin/main");
  assert.equal(vsBase(2, 5, "main"), "2 ahead, 5 behind main");
  assert.equal(vsBase(0, 0, "main"), "");
  assert.equal(vsBase(undefined, undefined, "main"), "");
});

test("movedLogs names the loaded branch commit lists whose branch has a new tip", () => {
  const refs = { local: [{ name: "master", sha: "fab5a18" }, { name: "same", sha: "aaaaaaa" }], remote: [{ name: "origin/master", sha: "48258cc" }], tags: [] };
  const log = (sha) => ({ commits: sha ? [{ sha: `${sha}0123456789` }] : [] });
  const logs = new Map([
    ["refs/heads/master", log("48258cc")],        // committed to since it was loaded
    ["refs/heads/same", log("aaaaaaa")],           // unchanged
    ["refs/remotes/origin/master", log("48258cc")],
    ["refs/heads/gone", log("bbbbbbb")],           // deleted: nothing to reload
    ["refs/heads/loading", {}],                    // still loading
  ]);
  assert.deepEqual(movedLogs(logs, refs), ["refs/heads/master"]);
});
