/**
 * A banded render must produce the exact bytes of a single-threaded render
 * and apply the same safeguards to its destination.
 */

import { linkSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { cleanupScratch, deterministicParams, makeTiff, scratch } from "../../core/test/helpers.js";
import { planRenderBands } from "../src/bands.js";
import { call, startApi, tempApp, waitForJob } from "./helpers.js";

afterAll(cleanupScratch);

/** Enough pixels for four bands, even when Lightroom puts the frame in one strip. */
function makeFixture(name: string, rowsPerStrip = 1003) {
  const dir = scratch(name);
  const content = join(dir, "export.tiff");
  makeTiff(content, { width: 1000, height: 1003, kind: "wide", rowsPerStrip });
  expect(planRenderBands(content, 4)?.bands).toHaveLength(4);

  const params = join(dir, "params.txt");
  writeFileSync(params, deterministicParams().join("\n"));
  return { dir, content, params };
}

async function render(paramsFile: string, content: string, out: string, workers: number) {
  const temp = tempApp(`parallel-${workers}`);
  const api = await startApi(temp.app);
  const previous = process.env.COLORFM_WORKERS;
  process.env.COLORFM_WORKERS = String(workers);
  try {
    const created = await call(api, "POST", "/v1/jobs", {
      kind: "render",
      content,
      out,
      params: paramsFile,
      grid: 17,
      strength: 0.8,
    });
    return await waitForJob(api, String(created.body.data?.job_id));
  } finally {
    if (previous === undefined) delete process.env.COLORFM_WORKERS;
    else process.env.COLORFM_WORKERS = previous;
    await api.close();
    temp.cleanup();
  }
}

describe("banded render", () => {
  it.each([30, 1003])("matches one worker byte for byte with %i rows per strip", async (rowsPerStrip) => {
    const { dir, content, params } = makeFixture(`bands-${rowsPerStrip}`, rowsPerStrip);
    const single = join(dir, "single.tiff");
    const banded = join(dir, "banded.tiff");
    expect(await render(params, content, single, 1)).toMatchObject({ state: "done" });
    expect(await render(params, content, banded, 4)).toMatchObject({ state: "done" });

    const expected = readFileSync(single);
    expect(expected.equals(readFileSync(content))).toBe(false);
    expect(readFileSync(banded).equals(expected)).toBe(true);
  });

  it.each([1, 4])("rejects a destination that aliases the source with %i workers", async (workers) => {
    const { dir, content, params } = makeFixture(`aliases-${workers}`);
    const before = readFileSync(content);
    const hardLink = join(dir, "hard-link.tiff");
    const symlink = join(dir, "symlink.tiff");
    linkSync(content, hardLink);
    symlinkSync(content, symlink);

    for (const out of [content, hardLink, symlink]) {
      const job = await render(params, content, out, workers);
      expect(job).toMatchObject({ state: "error", error: { code: "E_UNSUPPORTED" } });
      expect(readFileSync(content).equals(before)).toBe(true);
    }
  });
});
