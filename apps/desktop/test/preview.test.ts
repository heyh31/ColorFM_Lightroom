import { describe, expect, it } from "vitest";
import type { Session } from "../src/lib/engine";
import { canImport, canPreview, canWriteBack } from "../src/lib/preview";

const path = "/cache/first/result.jpg";
const reference = "/reference.jpg";
const ready: Session = {
  id: "s_1",
  state: "ready",
  label: "photo",
  content_path: "/photo.tif",
  reference_path: reference,
  strength: Math.fround(0.8),
  preview_job_id: "first",
  preview_completed_job_id: "first",
  preview_after_path: path,
  render_done: false,
  created_at: 1,
  updated_at: 2,
};

describe("write-back eligibility", () => {
  it("allows a restored preview only after its bitmap loads", () => {
    expect(canWriteBack(ready, null, null)).toBe(false);
    expect(canWriteBack(ready, null, "/history/result.jpg")).toBe(false);
    expect(canWriteBack(ready, null, path)).toBe(true);
  });

  it("locks immediately on slider input, even when the user returns to the same value", () => {
    expect(canWriteBack(ready, { reference, value: 1.3 }, path)).toBe(false);
    expect(canWriteBack(ready, { reference, value: 0.8 }, path)).toBe(false);
    expect(canWriteBack(ready, { reference, value: 0.8, jobId: "next" }, path)).toBe(false);
  });

  it("requires the displayed preview, reference and strength to match the accepted job", () => {
    const desired = { reference, value: 0.8, jobId: "first" };
    expect(canWriteBack(ready, desired, path)).toBe(true);
    expect(canWriteBack(ready, { ...desired, reference: "/other.jpg" }, path)).toBe(false);
    expect(canWriteBack(ready, { ...desired, value: 0.81 }, path)).toBe(false);
    expect(canWriteBack({ ...ready, preview_after_path: "/cache/new.jpg" }, desired, path)).toBe(false);
  });

  it("allows a render retry but blocks a failed or in-flight replacement preview", () => {
    const retry: Session = { ...ready, state: "error", render_job_id: "failed" };
    expect(canWriteBack(retry, null, path)).toBe(true);
    const replaced = { ...retry, preview_job_id: "second" };
    expect(canWriteBack({ ...replaced, state: "previewing" }, null, path)).toBe(false);
    expect(canWriteBack(replaced, null, path)).toBe(false);
    expect(canPreview(replaced)).toBe(true);
  });

  it("never writes an unverified preview from a legacy session", () => {
    expect(canWriteBack({ ...ready, preview_completed_job_id: undefined }, null, path)).toBe(false);
  });
});

describe("Lightroom hand-off", () => {
  it("offers import once the TIFF exists and stops accepting edits as soon as rendering starts", () => {
    const rendering: Session = { ...ready, state: "rendering" };
    expect(canPreview(rendering)).toBe(false);
    expect(canImport(rendering)).toBe(false);
    const done = { ...rendering, render_done: true, result_path: "/output.tif" };
    expect(canImport(done)).toBe(true);
    for (const state of ["ready_to_import", "imported", "canceled"] as const) {
      const session = { ...done, state };
      expect(canImport(session)).toBe(false);
      expect(canPreview(session)).toBe(false);
      expect(canWriteBack(session, null, path)).toBe(false);
    }
  });
});
