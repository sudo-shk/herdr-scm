// Which folder (and machine) Source Control follows, from Herdr's focus. Pure: the sidebar passes
// spaces(), focused() and panes() in.
// A mod pane (like the viewer) has no folder: use a terminal in the same tab, or null to keep the last one.
export function whereFocused(spaces, f, panes) {
  const space = spaces.find((s) => s.active);
  let pane = f?.pane ? panes.find((p) => p.pane === f.pane) : null;
  if (pane?.mod) {
    pane = panes.find((p) => !p.mod && p.tab === pane.tab && p.cwd);
    if (!pane) return null;
  }
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder || null, on };
}
