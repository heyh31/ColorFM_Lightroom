/**
 * An export may be on disk before the plug-in registers its session. Only a
 * session record can establish ownership. In particular, older versions saved
 * finished results beside those exports, so never sweep a directory by name.
 */
import { existsSync, lstatSync, rmdirSync, statSync, unlinkSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

import { isVisible, nowSecs, type Session } from "./session.js";
import type { App } from "./state.js";

export interface SweepOptions {
  /** Only startup expires old unfinished sessions. Zero disables expiration. */
  staleSecs?: number;
}

export interface SweepResult {
  removed: string[];
  cancelled: string[];
  kept: number;
}

/** Only plain TIFF files immediately inside a real export directory qualify. */
function isScratchFile(root: string, file: string): boolean {
  const dir = dirname(file);
  return (
    dirname(dir) === root &&
    basename(dir).startsWith("export-") &&
    /\.tiff?$/i.test(file) &&
    lstatSync(root).isDirectory() &&
    lstatSync(dir).isDirectory() &&
    lstatSync(file).isFile()
  );
}

/** Stat once per protected path, including aliases on case-insensitive volumes. */
function identity(file: string): string | undefined {
  const stat = statSync(file, { bigint: true, throwIfNoEntry: false });
  return stat ? `${stat.dev}:${stat.ino}` : undefined;
}

/** Explicit history deletion and startup use identical file ownership rules. */
export function removeExports(app: App, candidates: Session[]): string[] {
  if (!candidates.length) return [];
  const ids = new Set(candidates.map((session) => session.id));
  const root = resolve(app.store.root, "lightroom");
  const keep = new Set<string>();
  for (const session of app.sessions.list(false)) {
    if (!ids.has(session.id)) keep.add(session.content_path);
    for (const path of [
      session.result_path,
      session.output_path,
      session.reference_path,
      session.source?.raw_path,
    ]) {
      if (path) keep.add(path);
    }
  }
  for (const entry of app.history.list()) {
    if (entry.result_path) keep.add(entry.result_path);
    if (entry.raw_path) keep.add(entry.raw_path);
  }

  const protectedFiles = new Set<string>();
  try {
    for (const path of keep) {
      const key = identity(path);
      if (key) protectedFiles.add(key);
    }
  } catch {
    // A locked volume or unreadable record cannot establish safe ownership.
    return [];
  }
  const removed: string[] = [];
  for (const session of candidates) {
    if (!session.content_path) continue;
    const file = resolve(session.content_path);
    try {
      if (keep.has(file) || !isScratchFile(root, file)) continue;
      const key = identity(file);
      if (!key || protectedFiles.has(key)) continue;
      unlinkSync(file);
      removed.push(file);
      // Only remove a now-empty directory. A legacy result may still live here.
      rmdirSync(dirname(file));
    } catch {
      // Missing, locked, or uncertain ownership. Never broaden deletion on error.
    }
  }
  return removed;
}

export function sweepExports(app: App, options: SweepOptions = {}): SweepResult {
  const staleSecs = options.staleSecs ?? 0;
  const now = nowSecs();
  const sessions = app.sessions.list(false);
  const candidates = sessions.filter(
    (session) =>
      session.state === "canceled" ||
      (staleSecs > 0 &&
        isVisible(session.state) &&
        !session.render_done &&
        !session.result_path &&
        now - session.created_at > staleSecs),
  );
  const removed = removeExports(app, candidates);
  const cancelled: string[] = [];
  for (const session of candidates) {
    if (session.state === "canceled" || existsSync(session.content_path)) continue;
    try {
      app.sessions.transition(session.id, "canceled", (target) => {
        target.notice = "The export was cleaned up after the session went idle.";
      });
      cancelled.push(session.id);
    } catch (error) {
      console.warn(`cannot retire stale session ${session.id}: ${(error as Error).message}`);
    }
  }
  const kept = new Set(
    sessions.map((session) => session.content_path).filter((file) => file && existsSync(file)),
  );
  return { removed, cancelled, kept: kept.size };
}
