import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type PointerEvent,
  type ReactNode,
  type SetStateAction,
} from "react";
import { useI18n } from "./lib/i18n";
import {
  FIT,
  fitScale,
  panBy,
  toggleZoom,
  visibleView,
  zoomAt,
  type ImageFrame,
  type ZoomView,
} from "./lib/zoom";

type LinkedZoom = {
  view: ZoomView;
  setView: Dispatch<SetStateAction<ZoomView>>;
  frame: ImageFrame | null;
  register: (frame: ImageFrame) => () => void;
};

const ZoomContext = createContext<LinkedZoom | null>(null);

/** The view outlives either bitmap, including while a new preview is loading. */
export function ZoomProvider({ children, resetKey }: { children: ReactNode; resetKey: string }) {
  const [view, setView] = useState(FIT);
  const [frame, setFrame] = useState<ImageFrame | null>(null);
  const frames = useRef(new Set<ImageFrame>());

  // The toolbar can target either image, even when only one has loaded.
  const register = useCallback((size: ImageFrame) => {
    const active = frames.current;
    active.add(size);
    setFrame(active.values().next().value ?? null);
    return () => {
      active.delete(size);
      setFrame(active.values().next().value ?? null);
    };
  }, []);

  useLayoutEffect(() => setView(FIT), [resetKey]);

  return <ZoomContext.Provider value={{ view, setView, frame, register }}>{children}</ZoomContext.Provider>;
}

export function useLinkedZoom() {
  const linked = useContext(ZoomContext);
  const frame = linked?.frame;
  return {
    disabled: !frame,
    zoomed: Boolean(linked && frame && linked.view.scale > fitScale(frame)),
    toggle: () => {
      if (linked && frame) linked.setView((current) => toggleZoom(current, frame));
    },
  };
}

type Props = {
  src: string;
  alt: string;
  resetKey: string;
  linked?: boolean;
};

export default function ZoomableImage({ src, alt, resetKey, linked = false }: Props) {
  const { t } = useI18n();
  const group = useContext(ZoomContext);
  const shared = linked ? group : null;
  const [local, setLocal] = useState(FIT);
  const view = shared?.view ?? local;
  const setView = shared?.setView ?? setLocal;
  const register = shared?.register;
  const frame = useRef<HTMLDivElement | null>(null);
  const picture = useRef<HTMLImageElement | null>(null);
  const [size, setSize] = useState<ImageFrame | null>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const scale = useRef(1);

  const measure = useCallback(() => {
    const rect = frame.current?.getBoundingClientRect();
    const image = picture.current;
    if (!rect?.width || !rect.height || !image?.naturalWidth || !image.naturalHeight) {
      setSize(null);
      return;
    }
    const { width, height } = rect;
    const { naturalWidth: imageWidth, naturalHeight: imageHeight } = image;
    setSize((old) =>
      old?.width === width &&
      old.height === height &&
      old.imageWidth === imageWidth &&
      old.imageHeight === imageHeight
        ? old
        : { width, height, imageWidth, imageHeight },
    );
  }, []);

  useLayoutEffect(() => {
    const node = frame.current;
    if (!node) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [measure]);

  useLayoutEffect(() => {
    if (size && register) return register(size);
  }, [register, size]);

  useLayoutEffect(() => {
    drag.current = null;
    setLocal(FIT);
  }, [resetKey]);

  const visible = size ? visibleView(view, size) : null;
  const zoomed = !!size && view.scale > fitScale(size);
  useLayoutEffect(() => {
    scale.current = visible?.scale ?? 1;
    if (!zoomed) drag.current = null;
  }, [visible?.scale, zoomed]);

  const anchor = useCallback((event: { clientX?: number; clientY?: number }) => {
    const rect = frame.current!.getBoundingClientRect();
    const dx = event.clientX === undefined ? 0 : event.clientX - rect.left - rect.width / 2;
    const dy = event.clientY === undefined ? 0 : event.clientY - rect.top - rect.height / 2;
    return { dx, dy };
  }, []);

  useEffect(() => {
    const node = frame.current;
    if (!node || !size) return;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const { dx, dy } = anchor(event);
      const factor = Math.exp(-event.deltaY * 0.01);
      setView((prev) => zoomAt(prev, size, visibleView(prev, size).scale * factor, dx, dy));
    };

    // WebKit's gesture scale is cumulative from gesturestart.
    let base = scale.current;
    const start = (event: Event) => {
      event.preventDefault();
      base = scale.current;
    };
    const pinch = (event: Event) => {
      event.preventDefault();
      const gesture = event as Event & { scale: number; clientX?: number; clientY?: number };
      if (!Number.isFinite(gesture.scale)) return;
      const { dx, dy } = anchor(gesture);
      const target = base * gesture.scale;
      setView((prev) => zoomAt(prev, size, target, dx, dy));
    };
    node.addEventListener("wheel", wheel, { passive: false });
    node.addEventListener("gesturestart", start, { passive: false });
    node.addEventListener("gesturechange", pinch, { passive: false });
    return () => {
      node.removeEventListener("wheel", wheel);
      node.removeEventListener("gesturestart", start);
      node.removeEventListener("gesturechange", pinch);
    };
  }, [anchor, setView, size]);

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  // CSS fits and centres the untransformed bitmap. The transform expands that
  // fit to the absolute scale while keeping the linked point at the centre.
  const x = size && visible ? (0.5 - visible.x) * size.imageWidth * visible.scale : 0;
  const y = size && visible ? (0.5 - visible.y) * size.imageHeight * visible.scale : 0;
  const factor = size && visible ? visible.scale / fitScale(size) : 1;
  const percent = Math.round((visible?.scale ?? 1) * 100);
  const hint = t("panel.zoomHint");
  const scaleLabel = t("panel.previewScale", { percent });

  return (
    <div
      ref={frame}
      className={`zoom${zoomed ? " is-zoomed" : ""}`}
      title={zoomed ? `${scaleLabel} · ${hint}` : hint}
      onDoubleClick={(event) => {
        if (!size) return;
        const { dx, dy } = anchor(event);
        setView((prev) => toggleZoom(prev, size, dx, dy));
      }}
      onPointerDown={(event) => {
        if (!zoomed || event.button !== 0 || !event.isPrimary) return;
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const last = drag.current;
        if (!size || !last || last.id !== event.pointerId) return;
        const dx = event.clientX - last.x;
        const dy = event.clientY - last.y;
        last.x = event.clientX;
        last.y = event.clientY;
        setView((prev) => panBy(prev, size, dx, dy));
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
    >
      <img
        ref={picture}
        src={src}
        alt={alt}
        draggable={false}
        onLoad={measure}
        style={{ transform: `translate3d(${x}px, ${y}px, 0) scale(${factor})` }}
      />
      {zoomed && (
        <span className="zoom-badge" aria-label={scaleLabel}>
          {percent}%
        </span>
      )}
    </div>
  );
}
