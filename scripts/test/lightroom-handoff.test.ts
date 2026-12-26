import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// The engine contract tests always parse the plugin as Lua 5.1. Where an
// interpreter is installed, exercise its real Session and EngineClient too.
const lua = ["lua5.1", "lua", "texlua"].find((name) => spawnSync(name, ["-v"]).status === 0);
const root = fileURLToPath(new URL("../../", import.meta.url));

describe.skipIf(!lua)("Lightroom hand-off with a simulated SDK", () => {
  it.each([
    "automatic",
    "manual",
    "legacy",
    "custom",
    "old-sdk",
    "existing",
    "imported",
    "canceled",
    "failed-import",
    "retry",
    "offline",
  ])("handles %s without opening Finder or a modal", (scenario) => {
    const result = spawnSync(lua!, ["scripts/test/lightroom-handoff.lua", scenario], {
      cwd: root,
      encoding: "utf8",
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);
  });
});
