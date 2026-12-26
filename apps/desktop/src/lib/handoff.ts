import { EngineError, type Engine, type Job, type Session } from "./engine";
import { canImport } from "./preview";

type Client = Pick<Engine, "confirmSession" | "waitJob" | "getSession" | "sessionReadyToImport">;

type Handoff = {
  out?: string;
  isCurrent: () => boolean;
  onUpdate: (session: Session) => void;
  onJob: (job: Job) => void;
  onImport: () => void;
  activate: () => Promise<void>;
};

/** Only a user action starts this sequence. Polling a restored session must
 * never silently import a previously rendered photo or steal focus. */
export async function renderAndReturn(engine: Client, session: Session, flow: Handoff) {
  let current = session;
  if (!flow.isCurrent() || current.state === "canceled") return;
  if (!current.render_done) {
    const started = await engine.confirmSession(session.id, session.strength, flow.out);
    if (!flow.isCurrent()) return;
    flow.onUpdate(started);
    const job = started.render_job_id;
    if (!job) throw new EngineError("E_STATE_CONFLICT", "Missing render job");
    await engine.waitJob(job, flow.onJob);
    if (!flow.isCurrent()) return;
    current = await engine.getSession(session.id);
    if (!flow.isCurrent()) return;
    if (current.id !== session.id || current.render_job_id !== job) {
      throw new EngineError("E_STATE_CONFLICT", "Render was replaced");
    }
    // Keep the finished TIFF available for manual hand-off if the POST fails.
    flow.onUpdate(current);
  }
  if (current.state === "canceled") return;
  if (canImport(current)) {
    flow.onImport();
    current = await engine.sessionReadyToImport(session.id);
    if (!flow.isCurrent()) return;
    flow.onUpdate(current);
  }
  if (current.state !== "ready_to_import" && current.state !== "imported") {
    throw new EngineError("E_STATE_CONFLICT", "Result is not ready for import");
  }
  // Focusing Lightroom is independent of the plug-in's catalogue operation.
  // A failed activation can be retried without sending a second import request.
  await flow.activate();
}
