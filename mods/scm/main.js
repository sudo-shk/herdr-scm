// Source Control for Herdr: every repo under the focused folder (like VS Code's
// Source Control) plus GitLens-style graph, blame, file history and branches.
// Docked: the sidebar. As a pane (props { view: "viewer" }): the diff/commit/blame viewer.
// As a popup (props { view: "menu" }): a right-click menu.
import { View } from "gpui-kit";
import { props, theme } from "herdr";
import { Sidebar } from "./sidebar.js";
import { Viewer } from "./viewer.js";
import { Menu } from "./menu.js";

export default class Scm extends View {
  init(_props, cx) {
    const view = props()?.view;
    this.part = view === "viewer" ? new Viewer() : view === "menu" ? new Menu() : new Sidebar();
    this.part.init(cx);
  }

  close() { this.part.close?.(); }

  render(cx) { return this.part.render(cx, theme()); }
}
