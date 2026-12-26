import { describe, expect, it, vi } from "vitest";

import { EngineError, type Engine, type Job, type Session } from "../src/lib/engine";
import { renderAndReturn } from "../src/lib/handoff";

const ready: Session = {
  id: "session",
  state: "ready",
  label: "photo",
  content_path: "/export.tif",
  reference_path: "/style.jpg",
  strength: Math.fround(1.35),
  render_done: false,
  created_at: 1,
  updated_at: 2,
};
const job: Job = { id: "render", kind: "render", stage: "done", state: "done", pct: 100 };
const started: Session = { ...ready, state: "rendering", render_job_id: job.id };
const rendered: Session = { ...started, render_done: true, result_path: "/photos/output.tif" };
const sent: Session = { ...rendered, state: "ready_to_import" };

function setup() {
  const engine = {
    confirmSession: vi.fn<Engine["confirmSession"]>().mockResolvedValue(started),
    waitJob: vi.fn<Engine["waitJob"]>(async (_id, onProgress) => {
      onProgress?.(job);
      return job;
    }),
    getSession: vi.fn<Engine["getSession"]>().mockResolvedValue(rendered),
    sessionReadyToImport: vi.fn<Engine["sessionReadyToImport"]>().mockResolvedValue(sent),
  };
  const flow = {
    out: rendered.result_path,
    isCurrent: vi.fn(() => true),
    onUpdate: vi.fn<(session: Session) => void>(),
    onJob: vi.fn<(job: Job) => void>(),
    onImport: vi.fn(),
    activate: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  };
  return { engine, flow, run: (session = ready) => renderAndReturn(engine, session, flow) };
}

describe("render and return to Lightroom", () => {
  it("renders the requested strength and publishes the finished TIFF before activating Lightroom", async () => {
    const { engine, flow, run } = setup();
    await run();
    expect(engine.confirmSession).toHaveBeenCalledWith(ready.id, ready.strength, flow.out);
    expect(engine.waitJob).toHaveBeenCalledWith(job.id, flow.onJob);
    expect(flow.onJob).toHaveBeenCalledWith(job);
    expect(engine.getSession).toHaveBeenCalledWith(ready.id);
    expect(flow.onUpdate.mock.calls).toEqual([[started], [rendered], [sent]]);
    expect(engine.sessionReadyToImport).toHaveBeenCalledWith(ready.id);
    expect(flow.onImport).toHaveBeenCalledTimes(1);
    expect(flow.activate).toHaveBeenCalledTimes(1);
    expect(flow.onUpdate.mock.invocationCallOrder[1]).toBeLessThan(flow.onImport.mock.invocationCallOrder[0]);
    expect(flow.onUpdate.mock.invocationCallOrder[2]).toBeLessThan(flow.activate.mock.invocationCallOrder[0]);
  });

  it.each(["ready_to_import", "imported"] as const)("retries only activation from %s", async (state) => {
    const { engine, flow, run } = setup();
    flow.activate.mockRejectedValueOnce(new Error("activation failed"));
    await expect(run()).rejects.toThrow("activation failed");
    expect(flow.onUpdate).toHaveBeenLastCalledWith(sent);

    await run({ ...sent, state });
    for (const method of Object.values(engine)) expect(method).toHaveBeenCalledTimes(1);
    expect(flow.onImport).toHaveBeenCalledTimes(1);
    expect(flow.activate).toHaveBeenCalledTimes(2);
  });

  it("keeps the completed TIFF for retry when the hand-off request fails", async () => {
    const { engine, flow, run } = setup();
    engine.sessionReadyToImport.mockRejectedValueOnce(new EngineError("E_OFFLINE", "offline"));
    await expect(run()).rejects.toMatchObject({ code: "E_OFFLINE" });
    expect(flow.onUpdate).toHaveBeenLastCalledWith(rendered);
    expect(flow.activate).not.toHaveBeenCalled();

    await run(rendered);
    expect(engine.confirmSession).toHaveBeenCalledTimes(1);
    expect(engine.waitJob).toHaveBeenCalledTimes(1);
    expect(engine.sessionReadyToImport).toHaveBeenCalledTimes(2);
    expect(flow.activate).toHaveBeenCalledTimes(1);
  });

  it("never confirms a canceled session", async () => {
    const { engine, flow, run } = setup();
    await run({ ...ready, state: "canceled" });
    expect(engine.confirmSession).not.toHaveBeenCalled();
    expect(flow.activate).not.toHaveBeenCalled();
  });

  it("ignores a stale click", async () => {
    const { engine, flow, run } = setup();
    flow.isCurrent.mockReturnValue(false);
    await run();
    expect(engine.confirmSession).not.toHaveBeenCalled();
    expect(flow.activate).not.toHaveBeenCalled();
  });

  it.each([
    ["confirmSession", 0],
    ["waitJob", 1],
    ["getSession", 1],
    ["sessionReadyToImport", 2],
  ] as const)("stops if the active session changes during %s", async (method, updates) => {
    const { engine, flow, run } = setup();
    flow.isCurrent.mockImplementation(() => engine[method].mock.calls.length === 0);
    await run();
    expect(engine[method]).toHaveBeenCalledTimes(1);
    expect(flow.onUpdate).toHaveBeenCalledTimes(updates);
    if (method !== "sessionReadyToImport") {
      expect(engine.sessionReadyToImport).not.toHaveBeenCalled();
      expect(flow.onImport).not.toHaveBeenCalled();
    }
    expect(flow.activate).not.toHaveBeenCalled();
  });

  it.each(["E_IO", "E_CANCELED"])("propagates %s without attempting import", async (code) => {
    const { engine, flow, run } = setup();
    engine.waitJob.mockRejectedValueOnce(new EngineError(code, "render stopped"));
    await expect(run()).rejects.toMatchObject({ code });
    expect(engine.getSession).not.toHaveBeenCalled();
    expect(engine.sessionReadyToImport).not.toHaveBeenCalled();
    expect(flow.activate).not.toHaveBeenCalled();
  });

  it("stops when cancellation wins the race with a completed render", async () => {
    const { engine, flow, run } = setup();
    const canceled: Session = { ...rendered, state: "canceled" };
    engine.getSession.mockResolvedValueOnce(canceled);
    await run();
    expect(flow.onUpdate).toHaveBeenLastCalledWith(canceled);
    expect(engine.sessionReadyToImport).not.toHaveBeenCalled();
    expect(flow.activate).not.toHaveBeenCalled();
  });

  it("rejects a confirmation without a job", async () => {
    const { engine, flow, run } = setup();
    engine.confirmSession.mockResolvedValueOnce({ ...started, render_job_id: undefined });
    await expect(run()).rejects.toMatchObject({ code: "E_STATE_CONFLICT" });
    expect(engine.waitJob).not.toHaveBeenCalled();
    expect(flow.activate).not.toHaveBeenCalled();
  });

  it.each([
    { id: "other-session" },
    { render_job_id: "replacement" },
    { render_done: false },
    { result_path: undefined },
  ])("rejects a replaced or incomplete render %j", async (patch) => {
    const { engine, flow, run } = setup();
    engine.getSession.mockResolvedValueOnce({ ...rendered, ...patch });
    await expect(run()).rejects.toMatchObject({ code: "E_STATE_CONFLICT" });
    expect(engine.sessionReadyToImport).not.toHaveBeenCalled();
    expect(flow.activate).not.toHaveBeenCalled();
  });
});
