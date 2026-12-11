import { test } from "node:test";
import assert from "node:assert/strict";
import { whereFocused } from "../where.js";

const space = { active: true, folder: "/home/me", machine: null };
const term = (pane, cwd, tab = "t1") => ({ pane, tab, terminal: `x${pane}`, cwd });
const viewer = (pane, tab = "t1") => ({ pane, tab, terminal: null, mod: "scm", cwd: null });

test("a focused terminal gives its folder", () => {
  assert.deepEqual(whereFocused([space], { pane: "a", tab: "t1" }, [term("a", "/code/app")]), { cwd: "/code/app", on: null });
});

test("a focused mod pane gives the folder of a terminal in the same tab", () => {
  const panes = [term("x", "/elsewhere", "t2"), viewer("v"), term("a", "/code/app")];
  assert.deepEqual(whereFocused([space], { pane: "v", tab: "t1" }, panes), { cwd: "/code/app", on: null });
});

test("a focused mod pane with no terminal beside it gives nothing, so the last folder stays", () => {
  assert.equal(whereFocused([space], { pane: "v", tab: "t1" }, [viewer("v"), term("x", "/elsewhere", "t2")]), null);
});

test("no focused pane falls back to the space's folder and machine", () => {
  assert.deepEqual(whereFocused([{ ...space, machine: "box" }], { pane: undefined }, []), { cwd: "/home/me", on: "box" });
});
