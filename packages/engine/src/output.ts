import { constants, copyFileSync, linkSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, parse } from "node:path";

import { EngineError } from "./errors.js";

/**
 * Publish a complete render without replacing an earlier edit. The hard link
 * creates a name atomically, even if another job finishes at the same time.
 * Removable volumes without hard links still support exclusive file creation.
 */
function publish(staged: string, requested: string): string {
  const { dir, name, ext } = parse(requested);
  for (let version = 1; ; version++) {
    const path = version === 1 ? requested : join(dir, name + "_" + version + ext);
    try {
      try {
        linkSync(staged, path);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (!["ENOTSUP", "EOPNOTSUPP", "EPERM", "ENOSYS"].includes(code ?? "")) throw error;
        copyFileSync(staged, path, constants.COPYFILE_EXCL);
      }
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw EngineError.io(`cannot publish ${path}: ${(error as Error).message}`, error);
    }
  }
}

/** Private staging stays on the destination volume, away from catalogue paths. */
export async function writeRender<T>(
  requested: string,
  canceled: () => boolean,
  render: (path: string) => Promise<T>,
): Promise<{ out: string; value: T }> {
  let dir: string;
  try {
    dir = mkdtempSync(join(dirname(requested), ".colorfm-"));
  } catch (error) {
    throw EngineError.io(`cannot stage ${requested}: ${(error as Error).message}`, error);
  }
  const stage = join(dir, "render.tif");
  try {
    const value = await render(stage);
    if (canceled()) throw EngineError.canceled();
    return { out: publish(stage, requested), value };
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      console.warn(`cannot remove temporary render directory: ${(error as Error).message}`);
    }
  }
}
