/**
 * Stages the engine for the app bundle.
 *
 * The `.app` is a Rust shell that spawns `node main.js serve`, so a release has
 * to carry three things the user's machine cannot be assumed to have: a Node
 * runtime, the engine's own JavaScript, and the two native addons it loads
 * (onnxruntime for the model, sharp for the codecs).
 *
 * Output: `build/engine/`, laid out so `node main.js` runs from that directory
 * with no `node_modules` above it:
 *
 *   build/engine/main.js            the engine, with its sibling workers
 *   build/engine/node               the runtime
 *   build/engine/node_modules/      @colorfm/core + the addons
 *
 * Node and the native addons must all match the host architecture.
 */

import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { copyNode, pruneOnnxDuplicates } from "./package-runtime.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "build/engine");

function log(message) {
  process.stdout.write(`package-engine: ${message}\n`);
}

/** Copies the compiled JavaScript of a package, leaving declarations behind. */
function copyJs(from, to) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, entry.name);
    const dst = join(to, entry.name);
    if (entry.isDirectory()) {
      copyJs(src, dst);
      continue;
    }
    // Source maps and `.d.ts` files are development aids; they are a third of
    // the bytes and nothing reads them at run time.
    if (entry.name.endsWith(".d.ts") || entry.name.endsWith(".d.ts.map") || entry.name.endsWith(".js.map")) {
      continue;
    }
    copyFileSync(src, dst);
  }
}

/** Copies a dependency, optionally pruning subtrees that are platform-specific. */
function copyDep(name, { keep } = {}) {
  const from = join(ROOT, "node_modules", name);
  const to = join(OUT, "node_modules", name);
  if (!existsSync(from)) throw new Error(`missing dependency: ${name}`);
  cpSync(from, to, { recursive: true, dereference: true, filter: keep ? (src) => keep(relative(from, src)) : undefined });
  return to;
}

// Tauri bundles this entire directory, including leftovers from older builds.
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

// --- the engine itself ------------------------------------------------------
const enginePkg = JSON.parse(readFileSync(join(ROOT, "packages/engine/package.json"), "utf8"));
copyJs(join(ROOT, "packages/engine/dist"), OUT);
writeFileSync(
  join(OUT, "package.json"),
  `${JSON.stringify({ name: "colorfm-engine-bundle", private: true, type: enginePkg.type ?? "module" }, null, 2)}\n`,
);

// --- the library it imports ------------------------------------------------
const coreTo = join(OUT, "node_modules/@colorfm/core");
mkdirSync(coreTo, { recursive: true });
copyFileSync(join(ROOT, "packages/core/package.json"), join(coreTo, "package.json"));
copyJs(join(ROOT, "packages/core/dist"), join(coreTo, "dist"));

// --- native addons ---------------------------------------------------------
// onnxruntime: keep the binding and the dylibs for this OS/arch only.
const arch = process.arch;
const platform = process.platform;
const nativeBin = `bin/napi-v6/${platform}/${arch}`;
const onnx = copyDep("onnxruntime-node", {
  // Keep the wanted subtree *and its ancestors*: filtering a directory out
  // stops the walk before the files under it are ever considered.
  keep: (path) => !path.startsWith("bin") || path === nativeBin || nativeBin.startsWith(`${path}/`) || path.startsWith(`${nativeBin}/`),
});
if (platform === "darwin") pruneOnnxDuplicates(join(onnx, nativeBin));

// The bindings' own runtime dependencies: onnxruntime-node is a thin wrapper
// around onnxruntime-common, and sharp needs a libc probe and a semver parser.
for (const name of ["onnxruntime-common", "adm-zip", "global-agent"]) {
  if (existsSync(join(ROOT, "node_modules", name))) copyDep(name);
}

// sharp and the libvips build it loads.
for (const name of [
  "sharp",
  "detect-libc",
  "semver",
  "@img/color",
  `@img/sharp-${platform}-${arch}`,
  `@img/sharp-libvips-${platform}-${arch}`,
]) {
  if (existsSync(join(ROOT, "node_modules", name))) copyDep(name);
}

// --- the runtime -----------------------------------------------------------
copyNode(join(OUT, "node"));

const size = (path) => {
  const stats = statSync(path);
  if (!stats.isDirectory()) return stats.size;
  return readdirSync(path).reduce((sum, name) => sum + size(join(path, name)), 0);
};
log(`${OUT} (${Math.round(size(OUT) / 1e6)} MB, ${platform}/${arch}, Node ${process.version})`);
