/** All dimensions are CSS pixels except the intrinsic size of the preview. */
export type ImageFrame = {
  width: number;
  height: number;
  imageWidth: number;
  imageHeight: number;
};

/** The point at the viewport centre in image coordinates, from 0 to 1. */
export type ZoomView = { x: number; y: number; scale: number };

/** A zero scale follows the frame as it resizes. Other scales are absolute. */
export const FIT: ZoomView = { x: 0.5, y: 0.5, scale: 0 };
const MAX_SCALE = 8;

export function fitScale(frame: ImageFrame): number {
  return Math.min(1, frame.width / frame.imageWidth, frame.height / frame.imageHeight);
}

function constrain(center: number, visibleFraction: number): number {
  const half = Math.min(1, visibleFraction) / 2;
  return Math.max(half, Math.min(1 - half, center));
}

/** Resolve the shared centre separately for each panel, including letterboxing. */
export function visibleView(view: ZoomView, frame: ImageFrame): ZoomView {
  const scale = Math.max(fitScale(frame), view.scale);
  return {
    x: constrain(view.x, frame.width / (frame.imageWidth * scale)),
    y: constrain(view.y, frame.height / (frame.imageHeight * scale)),
    scale,
  };
}

/** Coordinates are offsets from the centre of the frame. */
export function zoomAt(view: ZoomView, frame: ImageFrame, scale: number, dx = 0, dy = 0): ZoomView {
  if (scale <= fitScale(frame)) return FIT;
  const before = visibleView(view, frame);
  const target = Math.min(MAX_SCALE, scale);
  // Keep the image pixel under the pointer in place as magnification changes.
  const delta = 1 / before.scale - 1 / target;
  return visibleView(
    {
      x: before.x + (dx * delta) / frame.imageWidth,
      y: before.y + (dy * delta) / frame.imageHeight,
      scale: target,
    },
    frame,
  );
}

export function toggleZoom(view: ZoomView, frame: ImageFrame, dx = 0, dy = 0): ZoomView {
  const fit = fitScale(frame);
  if (view.scale > fit) return FIT;
  // A small preview may already be at 1:1. Still let double-click magnify it.
  return zoomAt(view, frame, fit === 1 ? 2 : 1, dx, dy);
}

export function panBy(view: ZoomView, frame: ImageFrame, dx: number, dy: number): ZoomView {
  if (view.scale <= fitScale(frame)) return FIT;
  const before = visibleView(view, frame);
  return visibleView(
    {
      x: before.x - dx / (frame.imageWidth * before.scale),
      y: before.y - dy / (frame.imageHeight * before.scale),
      scale: before.scale,
    },
    frame,
  );
}
