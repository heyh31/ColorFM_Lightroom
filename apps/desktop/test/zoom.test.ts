import { describe, expect, it } from "vitest";
import { FIT, fitScale, panBy, toggleZoom, visibleView, zoomAt, type ImageFrame } from "../src/lib/zoom";

const frame: ImageFrame = { width: 320, height: 240, imageWidth: 1280, imageHeight: 960 };

describe("preview magnification", () => {
  it("toggles from fit to one preview pixel per CSS pixel and back", () => {
    expect(fitScale(frame)).toBe(0.25);
    const enlarged = toggleZoom(FIT, frame);
    expect(enlarged).toEqual({ x: 0.5, y: 0.5, scale: 1 });
    expect(toggleZoom(enlarged, frame)).toEqual(FIT);
    // A nearly full-size preview must not overshoot 100%.
    expect(toggleZoom(FIT, { ...frame, imageWidth: 360, imageHeight: 270 }).scale).toBe(1);
  });

  it("fits a portrait by height and leaves a small preview at native size", () => {
    const portrait = { ...frame, imageWidth: 960, imageHeight: 1280 };
    expect(fitScale(portrait)).toBe(240 / 1280);
    expect(toggleZoom(FIT, portrait).scale).toBe(1);
    const small = { ...frame, imageWidth: 200, imageHeight: 200 };
    expect(fitScale(small)).toBe(1);
    expect(toggleZoom(FIT, small).scale).toBe(2);
  });

  it("keeps the same source pixel under the pointer through a double-click and pinch", () => {
    const dx = 70;
    const dy = -40;
    const initial = visibleView(FIT, frame);
    const enlarged = toggleZoom(FIT, frame, dx, dy);
    const pinched = zoomAt(enlarged, frame, 1.6, dx, dy);
    for (const view of [enlarged, pinched]) {
      expect(view.x * frame.imageWidth + dx / view.scale).toBeCloseTo(
        initial.x * frame.imageWidth + dx / initial.scale,
      );
      expect(view.y * frame.imageHeight + dy / view.scale).toBeCloseTo(
        initial.y * frame.imageHeight + dy / initial.scale,
      );
    }
    expect(zoomAt(pinched, frame, 0.01)).toEqual(FIT);
    expect(zoomAt(pinched, frame, 100).scale).toBe(8);
  });
});

describe("linked comparison", () => {
  it("preserves the same image point and absolute scale when the other panel loads or resizes", () => {
    const view = panBy(zoomAt(FIT, frame, 1.25), frame, -160, 60);
    expect(view.x).toBeCloseTo(0.6);
    expect(view.y).toBeCloseTo(0.45);
    expect(visibleView(view, { ...frame, width: 480, height: 360 })).toEqual(view);
    expect(visibleView(FIT, { ...frame, width: 480, height: 360 }).scale).toBe(0.375);
  });

  it("clamps oversized drags and recentres a letterboxed axis without moving the other panel", () => {
    const edge = panBy(toggleZoom(FIT, frame), frame, 9000, -9000);
    expect(edge).toEqual({ x: 0.125, y: 0.875, scale: 1 });
    const taller = visibleView(edge, { ...frame, height: 1100 });
    expect(taller).toEqual({ x: 0.125, y: 0.5, scale: 1 });
    expect(visibleView(edge, frame).y).toBe(0.875);
    expect(panBy(FIT, frame, 30, 30)).toEqual(FIT);
  });
});
