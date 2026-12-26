/**
 * Stray export cleanup.
 *
 * The cases that are easy to get wrong: a file whose session is still on screen
 * must survive (a retry re-reads it), an imported one belongs to the plug-in's
 * own setting, and an abandoned one has to take its session with it — otherwise
 * the window offers to continue a session whose content file is gone.
 */

import { existsSync, linkSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { sweepExports } from "../src/exports.js";
import { newSession, nowSecs } from "../src/session.js";

import { tempApp } from "./helpers.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

/** Writes `<library>/lightroom/<dir>/<file>` and returns its path. */
function exportFile(library: string, dir: string, file: string): string {
  const path = join(library, "lightroom", dir, file);
  mkdirSync(join(library, "lightroom", dir), { recursive: true });
  writeFileSync(path, "tiff");
  return path;
}

describe("sweepExports", () => {
  it("removes the export of a cancelled session", () => {
    const temp = tempApp("sweep-cancelled");
    cleanups.push(temp.cleanup);

    const path = exportFile(temp.library, "export-1", "IMG_0001.tif");
    const session = newSession("s_cancelled", path, "IMG_0001", 1, undefined);
    session.state = "canceled";
    temp.app.sessions.create(session);

    const swept = sweepExports(temp.app);
    expect(swept.removed).toEqual([path]);
    expect(existsSync(path)).toBe(false);
    expect(existsSync(join(temp.library, "lightroom/export-1"))).toBe(false);
  });

  it("preserves an export awaiting registration even when the engine starts", () => {
    const temp = tempApp("sweep-orphan");
    cleanups.push(temp.cleanup);

    const orphan = exportFile(temp.library, "export-4", "IMG_0004.tif");
    const swept = sweepExports(temp.app, { staleSecs: 1800 });
    expect(swept.removed).toEqual([]);
    expect(existsSync(orphan)).toBe(true);
  });

  it("keeps what a live session still needs", () => {
    const temp = tempApp("sweep-live");
    cleanups.push(temp.cleanup);

    const active = exportFile(temp.library, "export-2", "IMG_0002.tif");
    const failed = exportFile(temp.library, "export-3", "IMG_0003.tif");
    const imported = exportFile(temp.library, "export-5", "IMG_0005.tif");

    temp.app.sessions.create(newSession("s_active", active, "IMG_0002", 1, undefined));
    const retryable = newSession("s_error", failed, "IMG_0003", 1, undefined);
    retryable.state = "error";
    temp.app.sessions.create(retryable);
    const done = newSession("s_imported", imported, "IMG_0005", 1, undefined);
    done.state = "imported";
    temp.app.sessions.create(done);

    const swept = sweepExports(temp.app);
    expect(swept.removed).toEqual([]);
    expect(swept.kept).toBe(3);
    // A failed session is retryable, and the retry re-reads the export.
    expect(existsSync(failed)).toBe(true);
    // An imported export is the plug-in's call, not ours.
    expect(existsSync(imported)).toBe(true);
  });

  it("cancels an abandoned session and takes its export", () => {
    const temp = tempApp("sweep-stale");
    cleanups.push(temp.cleanup);

    const path = exportFile(temp.library, "export-6", "IMG_0006.tif");
    const session = newSession("s_stale", path, "IMG_0006", 1, undefined);
    // Older than the rule, and freshly "touched" — recovery does exactly this
    // to every session it loads, so the sweep must not trust `updated_at`.
    session.created_at = nowSecs() - 3600;
    session.updated_at = nowSecs();
    temp.app.sessions.create(session);

    const swept = sweepExports(temp.app, { staleSecs: 30 * 60 });
    expect(swept.removed).toEqual([path]);
    expect(swept.cancelled).toEqual(["s_stale"]);
    // The session must not keep pointing at a file that is gone.
    expect(temp.app.sessions.get("s_stale")?.state).toBe("canceled");
  });

  it("cancels a stale session whose export is already gone", () => {
    const temp = tempApp("sweep-stale-gone");
    cleanups.push(temp.cleanup);

    const path = join(temp.library, "lightroom", "export-8", "IMG_0008.tif");
    const session = newSession("s_zombie", path, "IMG_0008", 1, undefined);
    session.created_at = nowSecs() - 3600;
    session.updated_at = nowSecs();
    temp.app.sessions.create(session);

    const swept = sweepExports(temp.app, { staleSecs: 30 * 60 });
    expect(swept.cancelled).toEqual(["s_zombie"]);
    expect(swept.removed).toEqual([]);
    expect(temp.app.sessions.get("s_zombie")?.state).toBe("canceled");
  });

  it("cancels stale errors without losing their session record", () => {
    const temp = tempApp("sweep-stale-error");
    cleanups.push(temp.cleanup);

    const session = newSession(
      "s_dead",
      join(temp.library, "lightroom/export-9/x.tif"),
      "IMG_0009",
      1,
      undefined,
    );
    session.state = "error";
    session.created_at = nowSecs() - 3600;
    temp.app.sessions.create(session);

    const swept = sweepExports(temp.app, { staleSecs: 30 * 60 });
    expect(swept.cancelled).toEqual(["s_dead"]);
    expect(temp.app.sessions.get("s_dead")?.state).toBe("canceled");
  });

  it("leaves a recent session alone even with a staleness rule", () => {
    const temp = tempApp("sweep-fresh");
    cleanups.push(temp.cleanup);

    const path = exportFile(temp.library, "export-7", "IMG_0007.tif");
    temp.app.sessions.create(newSession("s_fresh", path, "IMG_0007", 1, undefined));

    const swept = sweepExports(temp.app, { staleSecs: 30 * 60 });
    expect(swept.removed).toEqual([]);
    expect(temp.app.sessions.get("s_fresh")?.state).not.toBe("canceled");
  });

  it("never removes legacy results or unknown siblings from an export directory", () => {
    const temp = tempApp("sweep-legacy");
    cleanups.push(temp.cleanup);
    const scratch = exportFile(temp.library, "export-10", "img.tif");
    const result = exportFile(temp.library, "export-10", "img_ColorFM_85.tif");
    const unknown = exportFile(temp.library, "export-10", "other.tif");
    const finished = newSession("s_legacy", scratch, "img", 0.85, undefined);
    finished.render_done = true;
    finished.result_path = result;
    finished.state = "imported";
    temp.app.sessions.create(finished);
    const canceled = newSession("s_other", result, "img", 1, undefined);
    canceled.state = "canceled";
    temp.app.sessions.create(canceled);
    expect(sweepExports(temp.app).removed).toEqual([]);
    expect(existsSync(result)).toBe(true);
    expect(existsSync(unknown)).toBe(true);
  });

  it("skips aliased results, references, links and paths outside the export tree", () => {
    const temp = tempApp("sweep-paths");
    cleanups.push(temp.cleanup);
    const known = exportFile(temp.library, "export-11", "base.tif");
    const alias = exportFile(temp.library, "export-11", "alias.tif");
    const outside = join(temp.root, "photo.tif");
    linkSync(alias, outside);
    const ref = exportFile(temp.library, "export-11", "ref.tif");
    const owner = newSession("s_keep", known, "base", 1, undefined);
    owner.result_path = outside;
    owner.reference_path = ref;
    temp.app.sessions.create(owner);
    const link = join(temp.library, "lightroom/export-11/link.tif");
    symlinkSync(known, link);
    const sibling = join(temp.library, "lightroom-backup/export-1");
    mkdirSync(sibling, { recursive: true });
    const other = join(sibling, "img.tiff");
    writeFileSync(other, "user data");
    const symdir = join(temp.library, "lightroom/export-linked");
    symlinkSync(sibling, symdir);
    const paths = [alias, ref, link, other, join(symdir, "img.tiff")];
    paths.forEach((path, i) => {
      const session = newSession(`s_dead_${i}`, path, "base", 1, undefined);
      session.state = "canceled";
      temp.app.sessions.create(session);
    });
    expect(sweepExports(temp.app).removed).toEqual([]);
    for (const path of paths) expect(existsSync(path)).toBe(true);
  });

  it("leaves the rest of the library alone", () => {
    const temp = tempApp("sweep-scope");
    cleanups.push(temp.cleanup);

    const result = join(temp.library, "IMG_0008_ColorFM.tif");
    writeFileSync(result, "rendered");
    const historyFile = join(temp.library, "history", "s_x", "entry.json");
    mkdirSync(join(temp.library, "history", "s_x"), { recursive: true });
    writeFileSync(historyFile, "{}");

    sweepExports(temp.app);
    expect(existsSync(result)).toBe(true);
    expect(existsSync(historyFile)).toBe(true);
  });
});
