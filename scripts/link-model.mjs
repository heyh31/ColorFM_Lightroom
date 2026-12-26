/**
 * Tauri bundles models/colorfm_l.onnx. Keep an existing model or link a
 * checkpoint supplied through COLORFM_MODEL or models/colorfm_l.onnx.src.
 */
import { constants, copyFileSync, lstatSync, mkdirSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(root, "models", "colorfm_l.onnx");

function existingModel(entry) {
  if (!entry?.isSymbolicLink()) return entry;
  try {
    return statSync(target, { throwIfNoEntry: false });
  } catch (error) {
    if (error.code === "ELOOP" || error.code === "ENOTDIR") return undefined;
    throw error;
  }
}

function linkModel() {
  mkdirSync(dirname(target), { recursive: true });
  const entry = lstatSync(target, { throwIfNoEntry: false });
  const existing = existingModel(entry);
  if (existing) {
    if (!existing.isFile() || !existing.size) {
      throw new Error(`${target} is not a non-empty model file. Check it before running model:link again.`);
    }
    console.log(`models/colorfm_l.onnx already present (${Math.round(existing.size / 1e6)} MB)`);
    return;
  }

  // Resolve a relative setting from the command's working directory. A relative
  // symlink would otherwise resolve from models/ after installation.
  const source = process.env.COLORFM_MODEL ? resolve(process.env.COLORFM_MODEL) : `${target}.src`;
  const checkpoint = statSync(source, { throwIfNoEntry: false });
  if (!checkpoint?.isFile() || !checkpoint.size) {
    throw new Error(`No usable checkpoint at ${source}. Set COLORFM_MODEL to a non-empty .onnx file.`);
  }

  // Only a dangling symlink reaches this point. Remove the link itself after
  // checking the replacement, so a copy cannot follow it to the old location.
  if (entry?.isSymbolicLink()) unlinkSync(target);
  try {
    symlinkSync(source, target);
    console.log(`linked models/colorfm_l.onnx -> ${source}`);
  } catch (error) {
    // Some volumes disallow symlinks. Never replace a file another build just created.
    if (error.code === "EEXIST") throw error;
    copyFileSync(source, target, constants.COPYFILE_EXCL);
    console.log(`copied ${source} to models/colorfm_l.onnx (${error.message})`);
  }
}

try {
  linkModel();
} catch (error) {
  console.error(`model:link failed: ${error.message}`);
  process.exitCode = 1;
}
