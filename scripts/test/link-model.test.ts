import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

let root: string;
let target: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "colorfm-link-model-"));
  mkdirSync(join(root, "scripts"));
  mkdirSync(join(root, "models"));
  copyFileSync(new URL("../link-model.mjs", import.meta.url), join(root, "scripts/link-model.mjs"));
  target = join(root, "models/colorfm_l.onnx");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function runLink(source = "") {
  return spawnSync(process.execPath, ["scripts/link-model.mjs"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, COLORFM_MODEL: source },
  });
}

describe("model:link", () => {
  it("repairs a dangling link with a relative source without writing to the old location", () => {
    const old = join(root, "missing.onnx");
    symlinkSync(old, target);
    writeFileSync(join(root, "new checkpoint.onnx"), "new");

    const result = runLink("./new checkpoint.onnx");
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(target, "utf8")).toBe("new");
    expect(existsSync(old)).toBe(false);
  });

  it("uses the local .src fallback when no model is configured", () => {
    writeFileSync(`${target}.src`, "local");
    const result = runLink();
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(target, "utf8")).toBe("local");
  });

  it("repairs a symlink loop with a valid checkpoint", () => {
    symlinkSync(target, target);
    const replacement = join(root, "replacement.onnx");
    writeFileSync(replacement, "new");
    const result = runLink(replacement);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(target, "utf8")).toBe("new");
  });

  it.each(["file", "symlink"])("preserves an existing %s", (kind) => {
    const old = join(root, "existing.onnx");
    writeFileSync(old, "original");
    if (kind === "file") copyFileSync(old, target);
    else symlinkSync(old, target);
    const replacement = join(root, "replacement.onnx");
    writeFileSync(replacement, "new");

    const result = runLink(replacement);
    expect(result.status, result.stderr).toBe(0);
    expect(lstatSync(target).isSymbolicLink()).toBe(kind === "symlink");
    expect(readFileSync(target, "utf8")).toBe("original");
    expect(readFileSync(old, "utf8")).toBe("original");
  });

  it("leaves a dangling link alone and identifies a missing checkpoint", () => {
    const old = join(root, "missing.onnx");
    symlinkSync(old, target);
    const result = runLink("unknown.onnx");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("unknown.onnx");
    expect(result.stderr).toContain("COLORFM_MODEL");
    expect(readlinkSync(target)).toBe(old);
    expect(existsSync(old)).toBe(false);
  });
});
