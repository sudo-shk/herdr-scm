// Stands in for Herdr's "herdr" module so repo.js runs under node against real git.
import { execFile } from "node:child_process";
export const exec = (cmd, args = [], { cwd } = {}) => new Promise((resolve) =>
  execFile(cmd, args, { cwd, encoding: "utf8" }, (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout, stderr })));
