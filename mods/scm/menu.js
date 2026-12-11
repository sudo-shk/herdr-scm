// The right-click menu, opened as a popup at the pointer with props
// { view: "menu", id, title, items: [{ key, label, icon, hint, danger, disabled } | { separator: true } | { header }] }.
// Picking an item hands it back to the sidebar that opened it: shared "scm.menuPick", then the "scm.menu" command.
// ↑/↓ move, Enter picks, Esc closes.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, setShared, run } from "herdr";
import { icon } from "./ui.js";

export const ITEM = 28, SEPARATOR = 9, HEADER = 24;

// The popup's height for these items, so it opens without a scrollbar.
export const menuHeight = (items, title) =>
  12 + (title ? HEADER + 4 : 0) + items.reduce((h, i) => h + (i.separator ? SEPARATOR : i.header ? HEADER : ITEM), 0);

export class Menu {
  init(cx) {
    this.at = -1;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  pickable() { return (props()?.items ?? []).map((item, i) => [item, i]).filter(([item]) => item.key && !item.disabled); }

  pick(item) {
    const p = props();
    closeOverlay(p.overlay);
    setShared("scm.menuPick", { id: p.id, key: item.key, seq: Date.now() });
    run("scm.menu");
  }

  key(e, cx) {
    const list = this.pickable();
    if (e.key === "escape") closeOverlay(props().overlay);
    else if (e.key === "down" || e.key === "up") {
      const pos = list.findIndex(([, i]) => i === this.at), step = e.key === "down" ? 1 : -1;
      this.at = list[(pos + step + list.length) % list.length]?.[1] ?? -1;
      cx.notify();
    } else if (e.key === "enter") { const hit = list.find(([, i]) => i === this.at); if (hit) this.pick(hit[0]); }
    else return;
    cx.stop_propagation();
  }

  render(cx, t) {
    const p = props() ?? {};
    return v_flex().id("scm-menu").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().p(6).bg(t.popover).text_color(t.foreground).text_size(12.5)
      .when(Boolean(p.title), (e) => e.child(div().h(HEADER).px(8).pb(4).flex().items_center().text_size(11).text_color(t.dim).truncate().child(String(p.title).split("\n")[0])))
      .children((p.items ?? []).map((item, i) => {
        if (item.separator) return div().h(SEPARATOR).flex().items_center().child(div().w_full().h(1).bg(t.border));
        if (item.header) return div().h(HEADER).px(8).flex().items_end().pb(3).text_size(10.5).font_semibold().text_color(item.danger ? t.ansi1 : t.dim).child(item.header.toUpperCase());
        const color = item.disabled ? t.dim : item.danger ? t.ansi1 : t.foreground;
        return h_flex().id(`mi-${i}`).h(ITEM).px(8).gap(8).items_center().rounded(6)
          .when(!item.disabled, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => this.pick(item)))
          .when(this.at === i, (e) => e.bg(t.selected))
          .on_hover((h, cx) => { if (h && !item.disabled) { this.at = i; cx.notify(); } })
          .child(item.icon ? icon(item.icon, 13, item.danger && !item.disabled ? t.ansi1 : t.muted) : div().w(13))
          .child(div().flex_1().min_w(0).truncate().text_color(color).child(item.label))
          .when(Boolean(item.danger), (e) => e.child(div().text_size(11).text_color(t.ansi1).child("⚠")))
          .when(Boolean(item.hint), (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child(item.hint)));
      }));
  }
}
