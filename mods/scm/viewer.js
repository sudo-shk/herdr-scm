// The viewer pane: a file's diff, a commit, a file's blame or its history.
// It shows whatever the sidebar (or the viewer itself) last asked for: shared("scm.target").
import { div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list } from "gpui-base";
import { settings, setShared } from "herdr";
import * as git from "./repo.js";
import { diffRows, relativeTime } from "./git.js";
import { icon, iconButton, statusColor, refBadge, viewerTarget } from "./ui.js";

const MAX_LINES = 20000;
const rowHeight = (size) => Math.ceil(size * 1.7), charWidth = (size) => size * 0.62;
const shortSha = (sha) => (sha ?? "").slice(0, 8);
const fileParts = (path) => { const p = path.split("/"), name = p.pop(); return { name, dir: p.join("/") }; };
const untab = (text) => text.replace(/\t/g, "    ");

export class Viewer {
  init() { this.back = []; this.key = null; }

  go(target, cx, { push = true } = {}) {
    if (push && this.target) this.back.push(this.target);
    setShared("scm.target", { ...target, seq: Date.now() });
    cx?.notify();
  }

  goBack(cx) {
    const prev = this.back.pop();
    if (prev) this.go(prev, cx, { push: false });
  }

  load(target, cx) {
    this.target = target; this.key = JSON.stringify(target);
    Object.assign(this, { error: null, rows: [], blame: null, history: null, commit: null, loading: true, longest: 0 });
    const key = this.key, repo = { root: target.root, on: target.on ?? null };
    cx.spawn(async (cx) => {
      try {
        if (target.view === "diff") this.setDiff(await git.fileDiff(repo, target));
        else if (target.view === "compare") this.setDiff(await git.compareDiff(repo, target.base, target.branch, target.path));
        else if (target.view === "blame") this.blame = await git.blame(repo, target.path);
        else if (target.view === "history") this.history = await git.log(repo, { path: target.path, limit: 500 });
        else if (target.view === "commit") {
          const c = await git.commitInfo(repo, target.sha);
          if (key !== this.key) return;
          this.commit = c;
          this.file = target.path && c.files.some((f) => f.path === target.path) ? target.path : c.files[0]?.path ?? null;
          if (this.file) this.setDiff(await git.commitFileDiff(repo, c.sha, this.file, c.parents.length > 1));
        }
        if (this.blame) this.longest = Math.max(0, ...this.blame.map((l) => untab(l.text).length));
      } catch (e) { if (key === this.key) this.error = String(e.message ?? e); }
      finally { if (key === this.key) { this.loading = false; cx.notify(); } }
    });
  }

  pickFile(path, cx) {
    const c = this.commit, key = this.key;
    this.file = path; this.rows = []; cx.notify();
    cx.spawn(async (cx) => {
      try { const d = await git.commitFileDiff(this.target, c.sha, path, c.parents.length > 1); if (key === this.key && this.file === path) this.setDiff(d); }
      catch (e) { this.error = String(e.message ?? e); }
      cx.notify();
    });
  }

  setDiff(text) {
    const lines = text.replace(/\n$/, "").split("\n"), first = lines.findIndex((l) => l.startsWith("@@") || l.startsWith("Binary"));
    const body = first < 0 ? [text.trim() ? "No text changes" : "No changes"] : lines.slice(first, first + MAX_LINES);
    this.rows = diffRows(body);
    this.longest = Math.max(0, ...this.rows.map((r) => r.text.length));
    this.gutter = Math.max(3, String(Math.max(0, ...this.rows.map((r) => Math.max(r.old ?? 0, r.number ?? 0)))).length);
  }

  render(cx, t) {
    const target = viewerTarget();
    if (!target) return v_flex().size_full().items_center().justify_center().bg(t.background).text_color(t.dim).child("Pick a change, commit or file in Source Control");
    if (JSON.stringify(target) !== this.key) this.load(target, cx);
    const size = settings().font_size ?? 13;
    return v_flex().id("scm-viewer").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(12.5)
      .child(this.title(target, t))
      .when(Boolean(this.error), (e) => e.child(div().px(12).py(6).text_size(11.5).text_color(t.ansi1).child(this.error)))
      .when(this.loading, (e) => e.child(div().px(12).py(6).text_color(t.dim).child("Loading…")))
      .child(target.view === "commit" ? this.commitView(t, size, target)
        : target.view === "blame" ? this.blameView(t, size, target)
        : target.view === "history" ? this.historyView(t, target)
        : this.diffView(t, size));
  }

  title(target, t) {
    const labels = { diff: target.untracked ? "New file" : target.staged ? "Staged" : "Working tree", blame: "Blame", history: "File history", commit: "Commit",
      compare: `${target.base}…${target.branch}` };
    const name = target.view === "commit" ? shortSha(target.sha) : target.path;
    const file = target.path && target.view !== "commit" && target.view !== "compare";
    return h_flex().h(34).flex_none().px(8).gap(6).items_center().border_b(1).border_color(t.border)
      .when(this.back.length > 0, (e) => e.child(iconButton(t, "v-back", "discard", "Back", (cx) => this.goBack(cx))))
      .child(div().px(6).h(18).flex().items_center().rounded(4).bg(t.raised).text_size(10.5).text_color(t.muted).child(labels[target.view]))
      .child(div().min_w(0).truncate().font_medium().child(name ?? ""))
      .child(div().flex_1())
      .when(file && target.view !== "blame" && !target.untracked, (e) => e.child(iconButton(t, "v-blame", "blame", "Blame", (cx) => this.go({ view: "blame", root: target.root, on: target.on, path: target.path }, cx))))
      .when(file && target.view !== "history" && !target.untracked, (e) => e.child(iconButton(t, "v-hist", "history", "File history", (cx) => this.go({ view: "history", root: target.root, on: target.on, path: target.path }, cx))))
      .child(iconButton(t, "v-refresh", "refresh", "Reload", (cx) => { this.key = null; cx.notify(); }));
  }

  // --- diff ---

  diffRow(r, t, size, H) {
    const gw = Math.ceil(this.gutter * charWidth(size)) + 8;
    if (r.kind === "@") return div().w_full().h(H).flex_none().px(10).flex().items_center().bg(t.raised).text_color(t.dim).truncate().child(r.text);
    const bg = r.kind === "+" ? t.ansi2 + "1c" : r.kind === "-" ? t.ansi1 + "1c" : null;
    const num = (n) => div().w(gw).flex_none().text_right().pr(4).text_color(t.dim).child(n === undefined ? "" : String(n));
    return h_flex().w_full().h(H).flex_none().when(Boolean(bg), (e) => e.bg(bg))
      .child(num(r.old)).child(num(r.number))
      .child(div().w(14).flex_none().text_center().text_color(r.kind === "+" ? t.ansi2 : r.kind === "-" ? t.ansi1 : t.dim).child(r.kind.trim()))
      .child(div().flex_1().whitespace_nowrap().child(r.text));
  }

  codeList(id, count, t, size, minChars, row, onItem) {
    const H = rowHeight(size);
    return div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "monospace").text_size(size)
      .child(div().id(`${id}-x`).size_full().overflow_x_scrollbar()
        .child(div().h_full().min_w(Math.max(300, minChars * charWidth(size) + 40)).w_full()
          .child(v_virtual_list(id, count, H, (i) => String(i), (range) => {
            const out = [];
            for (let i = range.start; i < range.end; i++) out.push(row(i, H));
            return out;
          }).size_full().when(Boolean(onItem), (e) => e.on_item_click((key, cx) => onItem(+key, cx))))))
      .child(Scrollbar.vertical(id).viewport_from_layout().absolute().inset_0());
  }

  diffView(t, size) {
    const gutters = 2 * (this.gutter ?? 3) + 4;
    return this.codeList("v-diff", this.rows.length, t, size, this.longest + gutters, (i, H) => this.diffRow(this.rows[i], t, size, H));
  }

  // --- commit ---

  commitView(t, size, target) {
    const c = this.commit;
    if (!c) return div();
    const [subject, ...body] = c.message.split("\n"), now = Date.now() / 1000;
    const date = new Date(c.time * 1000).toLocaleString();
    const head = v_flex().flex_none().px(14).py(10).gap(6).border_b(1).border_color(t.border)
      .child(div().text_size(14).font_semibold().child(subject))
      .when(body.join("\n").trim().length > 0, (e) => e.child(div().text_size(12).text_color(t.muted).child(body.join("\n").trim())))
      .child(h_flex().flex_wrap().gap(6).items_center().text_size(11.5).text_color(t.muted)
        .child(icon("blame", 12, t.muted)).child(div().id("c-author").tooltip(c.email).child(c.author))
        .child(div().text_color(t.dim).child("·")).child(div().id("c-date").tooltip(date).child(relativeTime(c.time, now)))
        .child(div().text_color(t.dim).child("·")).child(div().text_color(t.accent).child(shortSha(c.sha)))
        .children(c.parents.map((p) => div().id(`par-${p}`).px(5).rounded(4).bg(t.raised).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Open parent")
          .on_click((_e, cx) => this.go({ view: "commit", root: target.root, on: target.on, sha: p }, cx)).child(`← ${shortSha(p)}`))))
      .when(c.refs.length > 0, (e) => e.child(h_flex().flex_wrap().gap(4).children(c.refs.map((r) => refBadge(r, t)))));
    const files = div().flex_none().h(Math.min(200, c.files.length * 24 + 8)).relative().border_b(1).border_color(t.border)
      .child(v_flex().id("c-files").absolute().inset_0().overflow_y_scroll().py(4).children(c.files.map((f) => {
        const { name, dir } = fileParts(f.path);
        return h_flex().id(`cf-${f.path}`).h(24).flex_none().px(12).gap(6).items_center().cursor_pointer()
          .when(this.file === f.path, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.pickFile(f.path, cx))
          .child(div().min_w(0).truncate().child(name)).child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(dir))
          .when(f.binary, (e) => e.child(div().text_size(11).text_color(t.dim).child("binary")))
          .when(f.add > 0, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${f.add}`)))
          .when(f.del > 0, (e) => e.child(div().text_size(11).text_color(t.ansi1).child(`−${f.del}`)))
          .child(iconButton(t, `cfb-${f.path}`, "blame", "Blame at this file", (cx) => this.go({ view: "blame", root: target.root, on: target.on, path: f.path }, cx), { size: 12 }));
      })))
      .child(Scrollbar.vertical("c-files").absolute().inset_0());
    return v_flex().flex_1().min_h(0).child(head).child(files).child(this.diffView(t, size));
  }

  // --- blame ---

  blameView(t, size, target) {
    const lines = this.blame ?? [];
    if (!lines.length) return div();
    const times = lines.filter((l) => !l.uncommitted).map((l) => l.time), oldest = Math.min(...times), newest = Math.max(...times);
    const now = Date.now() / 1000, numW = Math.ceil(String(lines.length).length * charWidth(size)) + 10;
    // GitLens' heatmap: the newer the line, the stronger its stripe.
    const heat = (l) => {
      if (l.uncommitted) return t.ansi2;
      const r = newest === oldest ? 1 : (l.time - oldest) / (newest - oldest);
      return t.ansi3 + Math.round(0x22 + r * (0xff - 0x22)).toString(16).padStart(2, "0");
    };
    return this.codeList("v-blame", lines.length, t, size, this.longest + 40, (i, H) => {
      const l = lines[i];
      const note = l.first
        ? h_flex().gap(6).child(div().w(64).flex_none().text_color(l.uncommitted ? t.ansi2 : t.accent).child(l.uncommitted ? "working" : shortSha(l.sha)))
            .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(l.author ?? ""))
            .child(div().flex_none().text_color(t.dim).child(relativeTime(l.time, now).replace(" ago", "")))
        : div();
      return h_flex().w_full().h(H).flex_none().when(l.first && i > 0, (e) => e.border_t(1).border_color(t.border))
        .child(div().w(3).h_full().flex_none().bg(heat(l)))
        .child(div().w(250).flex_none().px(8).h_full().flex().items_center().text_size(Math.max(10, size - 1.5))
          .when(!l.uncommitted, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)))
          .child(note))
        .child(div().w(numW).flex_none().text_right().pr(10).text_color(t.dim).child(String(l.line)))
        .child(div().flex_1().whitespace_nowrap().child(untab(l.text) || " "));
    }, (i, cx) => {
      // Virtual rows take no handlers: a click on any line opens the commit that last changed it.
      const l = lines[i];
      if (l && !l.uncommitted) this.go({ view: "commit", root: target.root, on: target.on, sha: l.sha, path: target.path }, cx);
    });
  }

  // --- file history ---

  historyView(t, target) {
    const list = this.history ?? [], now = Date.now() / 1000;
    if (!list.length) return div().p(12).text_color(t.dim).child(this.loading ? "" : "No history");
    return div().flex_1().min_h(0).relative()
      .child(v_virtual_list("v-hist", list.length, 44, (i) => list[i].sha, (range) => list.slice(range.start, range.end).map((c) =>
        v_flex().h(44).flex_none().px(14).justify_center().gap(2).cursor_pointer().border_b(1).border_color(t.border).hover((s) => s.bg(t.hover))
          .child(h_flex().gap(6).items_center().child(icon("commit", 13, t.accent)).child(div().flex_1().min_w(0).truncate().child(c.subject))
            .children(c.refs.slice(0, 2).map((r) => refBadge(r, t))))
          .child(h_flex().gap(6).pl(19).text_size(11).text_color(t.dim)
            .child(div().text_color(t.accent).child(shortSha(c.sha))).child(div().child(c.author)).child(div().child(relativeTime(c.time, now))))))
        .size_full().on_item_click((sha, cx) => this.go({ view: "commit", root: target.root, on: target.on, sha, path: target.path }, cx)))
      .child(Scrollbar.vertical("v-hist").viewport_from_layout().absolute().inset_0());
  }
}
