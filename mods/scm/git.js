// Pure parsers for git's machine output. No herdr imports: tested with `node --test .tests/`.

const US = "\x1f", RS = "\x1e";
const ZERO = /^0+$/;

// --- status (git status --porcelain=v2 -z --branch --untracked-files=all) ---

// The one-letter code Source Control shows for a porcelain status letter.
const letter = (c) => (c === "A" || c === "M" || c === "D" || c === "R" || c === "C" || c === "T" ? c : "M");

export function parseStatus(stdout) {
  const s = { head: null, oid: null, hasHead: false, upstream: null, gone: false, ahead: 0, behind: 0, staged: [], unstaged: [], conflicts: [] };
  let tracked = false;
  const parts = stdout.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (!e) continue;
    if (e.startsWith("# branch.oid ")) { s.oid = e.slice(13); s.hasHead = s.oid !== "(initial)"; }
    else if (e.startsWith("# branch.head ")) s.head = e.slice(14);
    else if (e.startsWith("# branch.upstream ")) s.upstream = e.slice(18);
    else if (e.startsWith("# branch.ab ")) { const [a, b] = e.slice(12).split(" "); s.ahead = Math.abs(+a); s.behind = Math.abs(+b); tracked = true; }
    else if (e[0] === "1" || e[0] === "2") {
      const f = e.split(" "), xy = f[1], fields = e[0] === "1" ? 8 : 9;
      const path = f.slice(fields).join(" ");
      const orig = e[0] === "2" ? parts[++i] : undefined;
      if (xy[0] !== ".") s.staged.push({ path, code: letter(xy[0]), ...(orig !== undefined && { orig }) });
      if (xy[1] !== ".") s.unstaged.push({ path, code: letter(xy[1]) });
    } else if (e[0] === "u") s.conflicts.push({ path: e.split(" ").slice(10).join(" "), code: "!" });
    else if (e[0] === "?") s.unstaged.push({ path: e.slice(2), code: "U", untracked: true });
  }
  // git leaves out the ahead/behind line when the upstream branch no longer exists.
  s.gone = Boolean(s.upstream) && !tracked;
  if (s.head === "(detached)" && s.oid) s.head = `(detached ${s.oid.slice(0, 7)})`;
  return s;
}

// --- log ---

export const LOG_FORMAT = "%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s%x1e";

export function parseLog(stdout) {
  return stdout.split(RS).map((r) => r.replace(/^\n/, "")).filter(Boolean).map((r) => {
    const [sha, parents, author, email, time, refs, subject] = r.split(US);
    return { sha, parents: parents ? parents.split(" ") : [], author, email, time: +time, refs: refs ? refs.split(", ") : [], subject };
  });
}

// One row per commit: which lanes carry a line through the top and bottom halves,
// the commit's own lane, and the lanes joined to it at mid-height (merges in, forks out).
export function graphRows(commits) {
  const lanes = [];
  const free = (skip) => { const i = lanes.findIndex((x, k) => x === null && k !== skip); return i < 0 ? Math.max(lanes.length, skip + 1) : i; };
  const trim = (a) => { while (a.length && !a[a.length - 1]) a.pop(); return a; };
  return commits.map((c) => {
    const top = trim(lanes.map((x) => x !== null));
    const matches = lanes.flatMap((x, i) => (x === c.sha ? [i] : []));
    const lane = matches.length ? matches[0] : free(-1);
    const links = matches.slice(1);
    for (const j of links) lanes[j] = null;
    lanes[lane] = c.parents[0] ?? null;
    for (const p of c.parents.slice(1)) {
      const at = lanes.indexOf(p);
      if (at >= 0 && at !== lane) { links.push(at); continue; }
      const k = free(lane);
      lanes[k] = p;
      links.push(k);
    }
    for (let i = 0; i < lanes.length; i++) lanes[i] ??= null;
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    const bottom = trim(lanes.map((x) => x !== null));
    const width = Math.max(top.length, bottom.length, lane + 1, ...links.map((j) => j + 1));
    return { commit: c, lane, links, top, bottom, width };
  });
}

// --- blame (git blame --porcelain) ---

export function parseBlame(stdout) {
  const info = {}, lines = [];
  let cur = null, prev = null;
  for (const l of stdout.split("\n")) {
    if (l[0] === "\t") {
      const i = info[cur.sha];
      lines.push({ sha: cur.sha, line: cur.line, author: i.author, time: i.time, summary: i.summary,
        uncommitted: ZERO.test(cur.sha), first: cur.sha !== prev, text: l.slice(1) });
      prev = cur.sha;
      continue;
    }
    const head = /^([0-9a-f]{40}) \d+ (\d+)/.exec(l) ?? /^([0-9a-f]{4,}) \d+ (\d+)/.exec(l);
    if (head) { cur = { sha: head[1], line: +head[2] }; info[cur.sha] ??= {}; continue; }
    if (!cur) continue;
    const sp = l.indexOf(" "), k = l.slice(0, sp), v = l.slice(sp + 1);
    if (k === "author") info[cur.sha].author = v;
    else if (k === "author-time") info[cur.sha].time = +v;
    else if (k === "summary") info[cur.sha].summary = v;
  }
  return lines;
}

// --- refs and stashes ---

export const REF_FORMAT = "%(refname)%1f%(objectname:short)%1f%(upstream:short)%1f%(upstream:track)%1f%(HEAD)%1f%(committerdate:unix)%1f%(subject)";

export function parseRefs(stdout) {
  const r = { local: [], remote: [], tags: [] };
  for (const l of stdout.split("\n")) {
    if (!l) continue;
    const [ref, sha, upstream, track, head, time, subject] = l.split(US);
    const ahead = +(/ahead (\d+)/.exec(track)?.[1] ?? 0), behind = +(/behind (\d+)/.exec(track)?.[1] ?? 0);
    const base = { sha, time: +time, subject };
    if (ref.startsWith("refs/heads/")) r.local.push({ ...base, name: ref.slice(11), upstream: upstream || null, ahead, behind, gone: track === "[gone]", current: head === "*" });
    else if (ref.startsWith("refs/remotes/") && !ref.endsWith("/HEAD")) r.remote.push({ ...base, name: ref.slice(13) });
    else if (ref.startsWith("refs/tags/")) r.tags.push({ ...base, name: ref.slice(10) });
  }
  return r;
}

// The loaded commit lists (ref -> { commits }) whose branch now points elsewhere, e.g. after a
// commit made in a terminal. A list still loading, or of a branch that is gone, is left alone.
export function movedLogs(logs, refs) {
  const tips = new Map([...refs.local.map((b) => [`refs/heads/${b.name}`, b.sha]), ...refs.remote.map((b) => [`refs/remotes/${b.name}`, b.sha])]);
  return [...logs].filter(([ref, l]) => l.commits && tips.has(ref) && !l.commits[0]?.sha.startsWith(tips.get(ref))).map(([ref]) => ref);
}

export const STASH_FORMAT = "%gd%x1f%gs%x1f%ct";

export function parseStash(stdout) {
  return stdout.split("\n").filter(Boolean).map((l) => { const [ref, message, time] = l.split(US); return { ref, message, time: +time }; });
}

// --- worktrees (git worktree list --porcelain) ---

// The first entry is the main checkout (unless the repo is bare: then it has none).
export function parseWorktrees(stdout) {
  return stdout.split("\n\n").map((block, index) => {
    const lines = block.split("\n").filter(Boolean);
    const field = (k) => lines.find((l) => l === k || l.startsWith(k + " "))?.slice(k.length + 1);
    const path = field("worktree");
    if (!path || field("bare") !== undefined) return null;
    const branch = field("branch")?.replace(/^refs\/heads\//, "") ?? `(detached ${(field("HEAD") ?? "").slice(0, 7)})`;
    return { path, branch, main: index === 0, prunable: field("prunable") !== undefined };
  }).filter(Boolean);
}

// --- name-status (git diff --name-status -z --no-renames) ---

export function parseNameStatus(stdout) {
  const parts = stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i]) out.push({ path: parts[i + 1], code: letter(parts[i][0]) });
  return out;
}

// --- discovery (find <dir> -name .git) ---

export function reposFromFind(stdout) {
  return [...new Set(stdout.split("\n").filter((l) => l.endsWith("/.git")).map((l) => l.slice(0, -5)))].sort();
}

// --- diff ---

// Text draws a tab as nothing: pad each to the next 4-column stop.
const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));

// kind: "@" hunk, "+", "-", " " context, "" anything else (file headers). old/number: line numbers.
export function diffRows(lines) {
  let old = 0, next = 0;
  return lines.map((line) => {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (m) { old = +m[1]; next = +m[2]; return { kind: "@", text: line }; }
    const kind = line[0], text = untab(line.slice(1)) || " ";
    if (kind === "-" && !line.startsWith("--- ")) return { kind, old: old++, text };
    if (kind === "+" && !line.startsWith("+++ ")) return { kind, number: next++, text };
    if (kind === " ") return { kind, old: old++, number: next++, text };
    return { kind: "", text: line };
  });
}

// --- time ---

export function relativeTime(then, now = Date.now() / 1000) {
  const s = Math.max(0, now - then);
  const units = [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]];
  for (const [name, size] of units) {
    const n = Math.floor(s / size);
    if (n >= 1) return `${n} ${name}${n > 1 ? "s" : ""} ago`;
  }
  return "just now";
}

// --- branch sync state (GitLens: ahead, behind, diverged, unpublished, missing upstream) ---

// b: { upstream, gone, ahead, behind, detached } from a status or a ref.
// kind: synced | ahead | behind | diverged | unpublished | gone | detached; label: short text; tip: a sentence.
export function branchState(b) {
  const ahead = b.ahead ?? 0, behind = b.behind ?? 0, up = b.upstream;
  const push = `${ahead} commit${ahead === 1 ? "" : "s"} to push`, pull = `${behind} to pull`;
  if (b.detached) return { kind: "detached", label: "detached", tip: "Not on a branch (detached HEAD)" };
  if (!up) return { kind: "unpublished", label: "unpublished", tip: "Not published: no upstream branch yet" };
  if (b.gone) return { kind: "gone", label: "gone", tip: `Upstream ${up} no longer exists` };
  if (ahead && behind) return { kind: "diverged", label: `↓${behind} ↑${ahead} diverged`,
    tip: `Diverged from ${up}: ${push} and ${pull}.\nAfter a rebase or amend, force push (with lease) to replace the remote; otherwise pull to merge.` };
  if (ahead) return { kind: "ahead", label: `↑${ahead}`, tip: `${push} to ${up}` };
  if (behind) return { kind: "behind", label: `↓${behind}`, tip: `${behind} commit${behind === 1 ? "" : "s"} to pull from ${up}` };
  return { kind: "synced", label: "", tip: `Up to date with ${up}` };
}

// --- commit sync state (painted like its branch's) ---

// Each list is the shas `git rev-list` printed. A commit on a tracked branch and an unpublished
// one counts as to push. kind: ahead (to push) | behind (to pull) | unpublished; synced commits are left out.
export function commitStates({ toPush = "", toPull = "", unpublished = "" }) {
  const states = new Map(), add = (out, kind) => { for (const sha of out.split("\n")) if (sha && !states.has(sha)) states.set(sha, kind); };
  add(toPush, "ahead"); add(toPull, "behind"); add(unpublished, "unpublished");
  return states;
}

export const COMMIT_TIPS = { ahead: "Not pushed yet", behind: "On the upstream, not pulled yet", unpublished: "On no remote: its branch is not published" };

// --- ordering by last activity ---

// Newest first by the later of the last commit and the last edit on disk (seconds); ties by name; unknown last.
export function byActivity(a, b) {
  const at = (x) => Math.max(x.commitTime ?? -1, x.editTime ?? -1);
  return at(b) - at(a) || String(a.name).localeCompare(String(b.name));
}

export function shortTime(then, now = Date.now() / 1000) {
  if (then == null) return "";
  const s = Math.max(0, now - then);
  for (const [unit, size] of [["y", 31536000], ["mo", 2592000], ["w", 604800], ["d", 86400], ["h", 3600], ["m", 60]]) {
    if (s >= size) return `${Math.floor(s / size)}${unit}`;
  }
  return "now";
}

// How far a branch is from base, naming only the non-zero side: "2 ahead of main", "1 ahead, 3 behind main".
export function vsBase(ahead, behind, base) {
  if (ahead && behind) return `${ahead} ahead, ${behind} behind ${base}`;
  return ahead ? `${ahead} ahead of ${base}` : behind ? `${behind} behind ${base}` : "";
}
