import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";

// lipo calls Intel Macs x86_64, whereas Node calls them x64.
export function nodeSlice(arch, architectures) {
  const target = arch === "x64" ? "x86_64" : arch;
  const slices = architectures.trim().split(/\s+/);
  if (!slices.includes(target))
    throw new Error("Node runtime lacks " + target + " (" + architectures.trim() + ")");
  return slices.length > 1 ? target : null;
}

export function copyNode(destination) {
  const source = process.execPath;
  const slice =
    process.platform === "darwin"
      ? nodeSlice(process.arch, execFileSync("lipo", ["-archs", source], { encoding: "utf8" }))
      : null;
  if (slice) {
    execFileSync("lipo", [source, "-thin", slice, "-output", destination]);
  } else {
    copyFileSync(source, destination);
  }
  chmodSync(destination, 0o755);
}

// Some releases ship two regular files for one dylib. Keep both if the
// binding changes its load path or the versioned file has different bytes.
export function pruneOnnxDuplicates(dir) {
  const binding = join(dir, "onnxruntime_binding.node");
  const loaded = join(dir, "libonnxruntime.1.dylib");
  if (!existsSync(binding) || !existsSync(loaded)) return;
  const links = execFileSync("otool", ["-L", binding], { encoding: "utf8" });
  if (!links.includes("@rpath/libonnxruntime.1.dylib ")) return;

  for (const file of readdirSync(dir)) {
    if (!/^libonnxruntime\.1\.\d+\.\d+\.dylib$/.test(file) || links.includes(file)) continue;
    const alternate = join(dir, file);
    if (spawnSync("cmp", ["-s", loaded, alternate]).status === 0) unlinkSync(alternate);
  }
}
