// Small pieces both the sidebar and the viewer draw with.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, focused, run, setShared, shared } from "herdr";

export const icon = (name, size, color) => svg(`mods/scm/icons/${name}.svg`).size(size).flex_none().text_color(color);

export function iconButton(t, id, name, tip, onClick, { color, size = 14 } = {}) {
  return div().id(id).size(22).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
    .hover((s) => s.bg(t.raised)).tooltip(tip)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
    .child(icon(name, size, color ?? t.muted));
}

export function button(t, id, label, onClick, { primary, enabled = true } = {}) {
  return h_flex().id(id).h(26).px(10).flex_none().items_center().justify_center().rounded(6).text_size(12)
    .bg(primary && enabled ? t.solid : t.raised).text_color(primary && enabled ? t.solid_foreground : enabled ? t.foreground : t.dim)
    .when(enabled, (e) => e.cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => onClick(cx)))
    .child(label);
}

// VS Code's letters and colors: added/untracked green, deleted red, modified yellow, renamed blue.
export function statusColor(code, t) {
  return { A: t.ansi2, U: t.ansi2, D: t.ansi1, "!": t.ansi1, R: t.ansi4, C: t.ansi4 }[code] ?? t.ansi3;
}

// GitLens' branch colors: ahead green, behind cyan, diverged (e.g. rebased) yellow,
// unpublished purple, upstream gone red, up to date plain.
export function stateColor(kind, t) {
  return { ahead: t.ansi2, behind: t.ansi6, diverged: t.ansi3, unpublished: t.ansi5, gone: t.ansi1, detached: t.muted }[kind] ?? t.foreground;
}

// The short colored sync label after a branch name, explained on hover.
export function stateTag(t, id, state) {
  if (!state.label) return null;
  return div().id(`state-${id}`).flex_none().text_size(10.5).text_color(stateColor(state.kind, t)).tooltip(state.tip).child(state.label);
}

export const laneColor = (i, t) => [t.ansi4, t.ansi5, t.ansi2, t.ansi3, t.ansi6, t.ansi1][i % 6];

// One commit's slice of the graph: lines through the lanes, joins at mid-height, and its dot.
export function graphCell(row, t, height, lane = 12) {
  const mid = height / 2, x = (i) => i * lane + lane / 2, line = 2;
  const parts = [];
  for (let i = 0; i < row.width; i++) {
    const c = laneColor(i, t);
    if (row.top[i]) parts.push(div().absolute().left(x(i) - line / 2).top(0).w(line).h(mid).bg(c));
    if (row.bottom[i]) parts.push(div().absolute().left(x(i) - line / 2).top(mid).w(line).h(height - mid).bg(c));
  }
  for (const j of row.links) {
    const a = Math.min(x(j), x(row.lane)), b = Math.max(x(j), x(row.lane));
    parts.push(div().absolute().left(a).top(mid - line / 2).w(b - a).h(line).bg(laneColor(j, t)));
  }
  const merge = row.commit.parents.length > 1, head = row.commit.refs.some((r) => r.startsWith("HEAD"));
  const dot = head ? 10 : 8, c = laneColor(row.lane, t);
  parts.push(div().absolute().left(x(row.lane) - dot / 2).top(mid - dot / 2).size(dot).rounded_full()
    .bg(merge ? t.background : c).border_2().border_color(head ? t.foreground : c));
  return div().relative().flex_none().w(Math.max(1, row.width) * lane + 4).h(height).children(parts);
}

// A ref as GitLens shows it: local branches, remotes and tags in their own colors.
export function refBadge(ref, t) {
  const tag = ref.startsWith("tag: "), headRef = ref.startsWith("HEAD -> ");
  const name = tag ? ref.slice(5) : headRef ? ref.slice(8) : ref;
  const remote = !tag && !headRef && name.includes("/");
  const color = tag ? t.ansi3 : remote ? t.ansi5 : t.ansi4;
  return h_flex().flex_none().px(5).h(16).items_center().gap(3).rounded(4).border_1().border_color(color + "88")
    .bg(color + "22").text_size(10.5).text_color(color).when(headRef, (e) => e.font_semibold())
    .child(icon(tag ? "tag" : "branch", 10, color)).child(div().max_w(140).truncate().child(name));
}

// Where diffs, commits, blame and history show: one viewer pane per tab, reused.
export function openViewer(target) {
  setShared("scm.target", { ...target, seq: Date.now() });
  const tab = focused()?.tab;
  if (!panes().some((p) => p.mod === "scm" && p.tab === tab)) run("pane.split", { direction: "right", mod: "scm", props: { view: "viewer" } });
}

export const viewerTarget = () => shared("scm.target");
