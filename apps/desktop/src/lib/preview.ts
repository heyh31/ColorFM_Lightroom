import type { Session } from "./engine";

/** A slider change becomes the desired preview before the debounce expires. */
export type PreviewRequest = {
  reference: string;
  value: number;
  jobId?: string;
};

export function canPreview(session: Session | null): boolean {
  return Boolean(
    session &&
    !session.render_done &&
    ["waiting_for_reference", "previewing", "ready", "error"].includes(session.state),
  );
}

/** Only a decoded, successful preview of the latest request may be rendered. */
export function canWriteBack(
  session: Session | null,
  requested: PreviewRequest | null,
  displayedPath: string | null,
): session is Session {
  if (!session || session.render_done || !session.reference_path) return false;
  const retry = session.state === "error" && session.render_job_id;
  if (session.state !== "ready" && !retry) return false;
  if (!session.preview_job_id || session.preview_job_id !== session.preview_completed_job_id) return false;
  if (!displayedPath || session.preview_after_path !== displayedPath) return false;
  // Restored sessions have no local request. A new request, even a repeated
  // value, must wait for its own job to finish and the session poll to catch up.
  return (
    !requested ||
    (requested.jobId === session.preview_completed_job_id &&
      requested.reference === session.reference_path &&
      Math.fround(requested.value) === Math.fround(session.strength))
  );
}

export function canImport(session: Session | null): boolean {
  return Boolean(session?.state === "rendering" && session.render_done && session.result_path);
}
