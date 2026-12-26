import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { nodeSlice, pruneOnnxDuplicates } from "../package-runtime.mjs";

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFileSync: vi.fn(),
}));

describe("macOS release packaging", () => {
  it("extracts only the slice matching the native addons", () => {
    expect(nodeSlice("arm64", "x86_64 arm64\n")).toBe("arm64");
    expect(nodeSlice("x64", "arm64 x86_64")).toBe("x86_64");
  });

  it("copies thin runtimes intact and rejects an incompatible runtime", () => {
    expect(nodeSlice("arm64", "arm64\n")).toBeNull();
    expect(nodeSlice("x64", "x86_64")).toBeNull();
    expect(() => nodeSlice("arm64", "x86_64")).toThrow(/arm64/);
  });

  it.skipIf(process.platform === "win32")("removes only identical, unreferenced ONNX libraries", () => {
    const dir = mkdtempSync(join(tmpdir(), "colorfm-runtime-"));
    try {
      const loaded = join(dir, "libonnxruntime.1.dylib");
      const extra = join(dir, "libonnxruntime.1.31.1.dylib");
      const other = join(dir, "libonnxruntime.1.32.0.dylib");
      writeFileSync(join(dir, "onnxruntime_binding.node"), "");
      writeFileSync(loaded, "same");
      writeFileSync(extra, "same");
      writeFileSync(other, "different");
      const links = "\t@rpath/libonnxruntime.1.dylib (compatibility version 1.0.0)\n";
      vi.mocked(execFileSync).mockReturnValueOnce(links + "\t@rpath/libonnxruntime.1.31.1.dylib (linked)");
      pruneOnnxDuplicates(dir);
      expect(existsSync(extra)).toBe(true);
      vi.mocked(execFileSync).mockReturnValueOnce(links);
      pruneOnnxDuplicates(dir);
      expect(existsSync(extra)).toBe(false);
      expect(readFileSync(loaded, "utf8")).toBe("same");
      expect(readFileSync(other, "utf8")).toBe("different");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
