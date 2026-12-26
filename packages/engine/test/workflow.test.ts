/** Exercise the real Lightroom HTTP contract with synthetic TIFFs, isolated
 * library directories and deterministic model output. Only ONNX is stubbed. */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { paramsFromSlice } from "@colorfm/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { deterministicParams, makeTiff } from "../../core/test/helpers.js";
import { sweepExports } from "../src/exports.js";
import { writeRender } from "../src/output.js";
import type { Session } from "../src/session.js";
import { call, startApi, tempApp, waitForJob } from "./helpers.js";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

async function setup() {
  const temp = tempApp("workflow");
  cleanups.push(temp.cleanup);
  const dir = join(temp.library, "lightroom/export-20261117-123456");
  mkdirSync(dir, { recursive: true });
  const input = join(dir, "IMG_0001.tif");
  const ref = join(temp.root, "ref.tif");
  makeTiff(input, { width: 240, height: 160, rowsPerStrip: 160 });
  makeTiff(ref, { width: 260, height: 160, kind: "wide" });
  // An older plug-in may already have exported a TIFF before starting us.
  sweepExports(temp.app, { staleSecs: 1800 });
  const predict = vi.spyOn(temp.app, "predict").mockResolvedValue(paramsFromSlice(deterministicParams()));
  const api = await startApi(temp.app);
  cleanups.push(api.close);
  const sessions = "/v1/lightroom/sessions";
  const history = "/v1/lightroom/history";
  async function request(path: string, body?: object): Promise<Session> {
    const response = await call(api, body ? "POST" : "GET", path, body);
    expect(response.body.error).toBeUndefined();
    return response.body.data?.session as Session;
  }
  async function create(output_path?: string) {
    const created = await request(sessions, { content_path: input, output_path });
    const path = sessions + "/" + created.id;
    await request(path + "/claim", {});
    const read = () => request(path);
    const preview = (strength: number, reference_path = ref) =>
      request(path + "/preview", { reference_path, strength });
    const confirm = (out?: string) => request(path + "/confirm", { out });
    const finish = async () => {
      await request(path + "/ready-to-import", {});
      return request(path + "/imported", {});
    };
    return { path, read, preview, confirm, finish };
  }
  async function wait(session: Session, state = "done") {
    const id = session.state === "previewing" ? session.preview_job_id : session.render_job_id;
    const job = await waitForJob(api, id!);
    expect(job, JSON.stringify(job.error)).toMatchObject({ state });
    return job;
  }
  return { ...temp, create, history, input, predict, api, wait };
}

describe("Lightroom hand-off", () => {
  it("keeps unregistered exports and stores fallback results outside temporary folders", async () => {
    const { input, library, history, api, create, wait } = await setup();
    await call(api, "GET", history);
    expect(existsSync(input)).toBe(true);
    const workflow = await create();
    await wait(await workflow.preview(1.5));
    await wait(await workflow.confirm());
    const finished = await workflow.finish();
    const expected = join(library, "results/IMG_0001_ColorFM_150.tif");
    expect(finished.result_path).toBe(expected);
    const before = readFileSync(expected);
    expect((await call(api, "GET", history)).body.data?.entries).toMatchObject([{ result_path: expected }]);
    await call(api, "DELETE", history + "/" + finished.id);
    expect(existsSync(input)).toBe(false);
    expect(readFileSync(expected).equals(before)).toBe(true);
  });

  it("publishes a different result for each session and keeps the previous edit", async () => {
    const { create, wait, root, api, history } = await setup();
    const desired = join(root, "IMG_0001_ColorFM.tif");
    const first = await create(desired);
    await wait(await first.preview(0.25));
    await wait(await first.confirm());
    const original = await first.finish();
    const bytes = readFileSync(desired);
    const second = await create(desired);
    await wait(await second.preview(1.5));
    await wait(await second.confirm());
    const edited = await second.finish();
    expect(edited.result_path).toBe(join(root, "IMG_0001_ColorFM_2.tif"));
    expect(edited.output_path).toBe(edited.result_path);
    expect(readFileSync(desired).equals(bytes)).toBe(true);
    expect(readFileSync(edited.result_path!).equals(bytes)).toBe(false);
    await call(api, "DELETE", history + "/" + original.id);
    expect(existsSync(edited.content_path)).toBe(true);
    expect(existsSync(edited.result_path!)).toBe(true);
  });

  it("changes the displayed JPEG and version together only when a preview finishes", async () => {
    const { create, predict, wait } = await setup();
    const w = await create();
    await wait(await w.preview(0.2));
    const old = await w.read();
    const jpeg = readFileSync(old.preview_after_path!);
    const pending = await w.preview(1.7);
    expect(pending.preview_after_path).toBe(old.preview_after_path);
    expect(pending.preview_completed_job_id).toBe(old.preview_job_id);
    expect(pending.preview_job_id).not.toBe(old.preview_job_id);
    await wait(pending);
    const current = await w.read();
    expect(current.preview_completed_job_id).toBe(pending.preview_job_id);
    expect(current.preview_after_path).not.toBe(old.preview_after_path);
    expect(readFileSync(current.preview_after_path!).equals(jpeg)).toBe(false);
    expect(existsSync(old.preview_after_path!)).toBe(false);
    expect(predict).toHaveBeenCalledTimes(1);
    const other = await create();
    await wait(await other.preview(0.5));
    expect((await other.read()).preview_after_path).not.toBe(current.preview_after_path);
    expect(existsSync(current.preview_after_path!)).toBe(true);
  });

  it("refuses a failed preview, retries a failed write and allows cancellation from error", async () => {
    const { create, wait, api, root } = await setup();
    const invalid = join(root, "invalid.tif");
    writeFileSync(invalid, "not a TIFF");
    const w = await create(join(root, "corrected.tif"));
    await wait(await w.preview(1));
    await wait(await w.preview(0.5, invalid), "error");
    expect((await call(api, "POST", w.path + "/confirm", {})).status).toBe(409);
    await wait(await w.preview(0.5));
    await wait(await w.confirm(join(root, "missing/out.tif")), "error");
    expect((await w.read()).state).toBe("error");
    await wait(await w.confirm());
    expect(await w.finish()).toMatchObject({ state: "imported", result_path: join(root, "corrected.tif") });
    const another = await create();
    await wait(await another.preview(1, invalid), "error");
    const canceled = await call(api, "POST", another.path + "/cancel");
    expect(canceled.body.data?.session).toMatchObject({ state: "canceled" });
  });
});

describe("render publication", () => {
  it("keeps a competing file and removes partial output on failure or cancellation", async () => {
    const temp = tempApp("publish");
    cleanups.push(temp.cleanup);
    const desired = join(temp.library, "edit.tif");
    const write = async (stage: string) => {
      writeFileSync(stage, "render");
      writeFileSync(desired, "competing file");
    };
    await expect(writeRender(desired, () => true, write)).rejects.toMatchObject({ code: "E_CANCELED" });
    await expect(
      writeRender(
        desired,
        () => false,
        async (stage) => {
          writeFileSync(stage, "partial");
          throw new Error("write failed");
        },
      ),
    ).rejects.toThrow("write failed");
    expect(readdirSync(temp.library)).toEqual(["edit.tif", "history"]);
    const { out } = await writeRender(desired, () => false, write);
    expect(out).toBe(join(temp.library, "edit_2.tif"));
    expect(readFileSync(out, "utf8")).toBe("render");
    expect(readFileSync(desired, "utf8")).toBe("competing file");
  });
});
