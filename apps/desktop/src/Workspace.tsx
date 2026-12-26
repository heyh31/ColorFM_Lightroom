import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";

import { Engine, EngineError, describeError, type HistoryEntry, type Job, type Session } from "./lib/engine";
import { ArrowRightIcon, CheckIcon, FolderIcon, FilmIcon, ImageIcon, TrashIcon } from "./icons";
import { useI18n } from "./lib/i18n";
import { canImport, canPreview, canWriteBack, type PreviewRequest } from "./lib/preview";
import ZoomableImage, { ZoomProvider } from "./ZoomableImage";
import { StrengthControl, useOriginalPeek, ZoomButton } from "./PhotoControls";
import { renderAndReturn } from "./lib/handoff";
import type { Settings } from "./lib/settings";

type Props = {
  engine: Engine;
  /** The session this window owns, if Lightroom handed one over. */
  session: Session | null;
  /** Preferences that change what "render" writes. */
  settings: Settings;
  settingsOpen: boolean;
  refreshId: number;
  onRefresh: () => void;
  onUpdate: (next: Session) => void;
  onCloseSession: () => void;
};

type PanelProps = {
  label: string;
  hint: string;
  src: string | null;
  version?: string | number;
  onDisplayed?: (path: string | null | false) => void;
  linked?: boolean;
  original?: string;
  /** Changing this resets the panel's zoom (a different photo is on screen). */
  resetKey?: string;
  tone?: "default" | "accent";
  /** Click on the picture itself (only used by the empty style panel). */
  onClick?: () => void;
  /** Click on the small link in the panel header, e.g. "更换". */
  onAction?: () => void;
  actionLabel?: string;
  children?: ReactNode;
};

/** `<photo name>_ColorFM.tif`, the name the engine uses for results. */
function resultName(label: string) {
  const stem = label.replace(/\.[^./]+$/, "") || "ColorFM";
  return `${stem}_ColorFM.tif`;
}

function Panel({
  label,
  hint,
  src,
  version,
  onDisplayed,
  linked,
  original,
  resetKey,
  tone,
  onClick,
  onAction,
  actionLabel,
  children,
}: PanelProps) {
  const { t } = useI18n();
  const empty = !src;
  const [displayed, setDisplayed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);

  const query = [
    version !== undefined ? `v=${encodeURIComponent(String(version))}` : "",
    attempt > 0 ? `r=${attempt}` : "",
  ]
    .filter(Boolean)
    .join("&");
  const target = src ? `${convertFileSrc(src)}${query ? `?${query}` : ""}` : null;

  // A different picture starts over: no stale failure, no leftover retry.
  useEffect(() => {
    setAttempt(0);
    setFailed(false);
  }, [src, version]);

  // Keep the previous bitmap until the replacement has decoded. Without this,
  // every strength preview briefly cleared all three panels while JPEGs loaded.
  useLayoutEffect(() => {
    if (!target) {
      setDisplayed(null);
      return;
    }

    let current = true;
    const image = new Image();
    let settle: number | null = null;

    const retry = () => {
      if (!current) return;
      if (attempt < 3) setAttempt((value) => value + 1);
      else {
        setDisplayed(null);
        setFailed(true);
        onDisplayed?.(false);
      }
    };

    image.onload = () => {
      if (!current) return;
      if (settle !== null) window.clearTimeout(settle);
      setDisplayed(target);
      onDisplayed?.(src);
      setFailed(false);
    };
    image.onerror = () => {
      if (!current) return;
      if (settle !== null) window.clearTimeout(settle);
      retry();
    };
    // The asset protocol can leave a request hanging — no load, no error. A
    // deadline turns "spinner forever" into a retry with a fresh URL.
    settle = window.setTimeout(retry, 4000);
    image.src = target;

    return () => {
      current = false;
      onDisplayed?.(null);
      if (settle !== null) window.clearTimeout(settle);
    };
  }, [target, attempt, src, onDisplayed]);

  return (
    <div className={`panel${empty ? " is-empty" : ""}${tone === "accent" ? " accent" : ""}`}>
      <div className="panel-head">
        <span className="panel-label">{label}</span>
        {children}
        {actionLabel && onAction && (
          <button type="button" className="panel-action" onClick={onAction}>
            {actionLabel}
          </button>
        )}
      </div>

      <div
        className="panel-body"
        onClick={onClick}
        role={onClick ? "button" : undefined}
        tabIndex={onClick ? 0 : undefined}
        onKeyDown={(event) => {
          if (onClick && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault();
            onClick();
          }
        }}
      >
        {src && displayed ? (
          <ZoomableImage
            src={original ?? displayed}
            linked={linked}
            alt={label}
            resetKey={resetKey ?? displayed}
          />
        ) : src && !failed ? (
          // The file is there but the bitmap is still decoding; saying "no
          // result" here would be a lie for the second it takes to load.
          <div className="panel-empty">
            <span className="spinner" aria-hidden />
          </div>
        ) : (
          <div className="panel-empty">
            <ImageIcon size={22} />
            <span>{failed ? t(onDisplayed ? "panel.hint.loadFailed" : "panel.hint.unavailable") : hint}</span>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Compare the original and result, optionally alongside the reference.
 * The filmstrip orders past results with the newest on the right.
 */
export default function Workspace({
  engine,
  session,
  settings,
  settingsOpen,
  refreshId,
  onRefresh,
  onUpdate,
  onCloseSession,
}: Props) {
  const { t } = useI18n();
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [requested, setRequested] = useState<PreviewRequest | null>(null);
  const [displayedPath, setDisplayedPath] = useState<string | null | false>(null);
  const [compare, setCompare] = useState(false);
  const [showStrip, setShowStrip] = useState<boolean | null>(null);
  const [compact, setCompact] = useState(() => window.matchMedia("(max-height: 700px)").matches);
  const [focusFailed, setFocusFailed] = useState(false);
  const committing = useRef(false);
  useEffect(() => {
    const media = window.matchMedia("(max-height: 700px)");
    const resize = () => setCompact(media.matches);
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);
  const [busy, setBusy] = useState<"preview" | "render" | "delete" | "cancel" | "import" | null>(null);
  // Deleting is irreversible, so the button asks once more before it fires.
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  /** Entries whose thumbnail is really gone, after retrying the load. */
  const [brokenThumbs, setBrokenThumbs] = useState<Set<string>>(new Set());
  const [thumbAttempts, setThumbAttempts] = useState<Record<string, number>>({});
  /** The filmstrip waits a beat so the three panels get the load slots first. */
  const [thumbsReady, setThumbsReady] = useState(false);

  const strip = useRef<HTMLDivElement | null>(null);
  const mounted = useRef(false);
  const strength = requested?.value ?? session?.strength ?? 1;
  // Read by the drag-and-drop listener, which is registered once: without this
  // a drop would use whatever strength the session had when it was mounted.
  const strengthRef = useRef(strength);
  strengthRef.current = strength;
  const previewTimer = useRef<number | null>(null);
  const previewRunning = useRef(false);
  const pendingPreview = useRef<PreviewRequest | null>(null);

  // The engine lists newest-first; the strip runs oldest → newest so the newest
  // card sits on the right (the strip is scrolled to its end on load) — the
  // direction Lightroom's own filmstrip uses.
  const stripEntries = [...history].reverse();
  const stripVisible = history.length > 0 && (showStrip ?? (!compact || !session));
  const selected = history.find((entry) => entry.id === selectedId) ?? null;
  const live = selected ? null : session;
  const sessionId = session?.id ?? null;
  const failedPreview = live?.state === "error" && live.preview_job_id !== live.preview_completed_job_id;
  const contentSrc = selected?.content_thumb ?? live?.preview_before_path ?? null;
  const resultSrc = failedPreview ? null : (selected?.result_thumb ?? live?.preview_after_path ?? null);
  const styleSrc = failedPreview ? null : (selected?.reference_thumb ?? live?.preview_style_path ?? null);
  const contentVersion = selected?.imported_at ?? sessionId ?? "";
  const resultVersion = selected?.imported_at ?? live?.preview_completed_job_id ?? "";
  const styleVersion = selected?.imported_at ?? sessionId ?? "";
  /** Identifies the photo currently on screen; zoom resets when it changes. */
  const viewKey = selected ? `history-${selected.id}` : (sessionId ?? "none");
  const shownStrength = selected ? selected.strength : strength;
  // The slider can move while the new reference is still being posted.
  const reference = requested?.reference ?? live?.reference_path;
  const editable = canPreview(live) && (busy === null || busy === "preview");
  const hasPair = Boolean(contentSrc && resultSrc);
  const dual = hasPair && compare;
  const peeking = useOriginalPeek(hasPair && !settingsOpen, viewKey);
  const editableRef = useRef(editable);
  editableRef.current = editable && !settingsOpen;

  const loadHistory = useCallback(async () => {
    try {
      setHistory(await engine.history());
    } catch (err) {
      setError(describeError(err, t));
    }
  }, [engine, t]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory, refreshId]);

  useEffect(() => {
    const timer = window.setTimeout(() => setThumbsReady(true), 500);
    return () => window.clearTimeout(timer);
  }, []);

  const clearPending = useCallback(() => {
    pendingPreview.current = null;
    if (previewTimer.current !== null) {
      window.clearTimeout(previewTimer.current);
      previewTimer.current = null;
    }
  }, []);

  // App keys this component by engine and session. A late file picker, timer,
  // or worker completion must not dispatch another action after a hand-off.
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearPending();
    };
  }, [clearPending]);

  useLayoutEffect(() => {
    if (!canPreview(session)) clearPending();
  }, [session, clearPending]);

  // The filmstrip grows on the right; keep the newest card in view.
  useEffect(() => {
    const node = strip.current;
    if (node) node.scrollLeft = node.scrollWidth;
  }, [history.length, stripVisible]);

  // Refresh the strip once the plug-in confirms the import.
  const importedId = session?.state === "imported" ? sessionId : null;
  useEffect(() => {
    if (importedId) void loadHistory();
  }, [importedId, loadHistory]);

  const runPreviewQueue = useCallback(async () => {
    if (!sessionId || !mounted.current || previewRunning.current || !pendingPreview.current) return;

    previewRunning.current = true;
    setBusy("preview");
    setError(null);

    try {
      // Keep only the newest slider value. The active preview may finish, but
      // we never launch a burst of overlapping jobs.
      while (mounted.current && pendingPreview.current) {
        const next = pendingPreview.current;
        clearPending();
        setJob(null);
        try {
          const started = await engine.previewSession(sessionId, next.reference, next.value);
          if (!mounted.current) return;
          onUpdate(started);
          const jobId = started.preview_job_id;
          setRequested((current) => (current === next ? { ...next, jobId } : current));
          if (jobId) await engine.waitJob(jobId, setJob);
        } catch (err) {
          // A failed, superseded request must not discard the slider's final value.
          if (!pendingPreview.current && mounted.current) setError(describeError(err, t));
        }
      }
    } finally {
      previewRunning.current = false;
      if (mounted.current) {
        setBusy(null);
        onRefresh();
      }
    }
  }, [engine, sessionId, onRefresh, onUpdate, clearPending, t]);

  const bumpThumb = useCallback((id: string) => {
    setThumbAttempts((current) => {
      const attempt = current[id] ?? 0;
      if (attempt >= 3) {
        setBrokenThumbs((broken) => new Set(broken).add(id));
        return current;
      }
      return { ...current, [id]: attempt + 1 };
    });
  }, []);

  const queuePreview = useCallback(
    (reference: string, value: number, delay = 260) => {
      if (!sessionId || !mounted.current || committing.current || !editableRef.current) return;
      clearPending();
      const next = { reference, value };
      pendingPreview.current = next;
      setRequested(next);
      setError(null);

      if (delay <= 0) {
        if (!previewRunning.current) void runPreviewQueue();
        return;
      }
      previewTimer.current = window.setTimeout(() => {
        previewTimer.current = null;
        if (!previewRunning.current) void runPreviewQueue();
      }, delay);
    },
    [runPreviewQueue, sessionId, clearPending],
  );

  const pickStyle = useCallback(async () => {
    if (busy || !editableRef.current) return;
    try {
      const picked = await invoke<string | null>("pick_reference");
      if (picked) queuePreview(picked, strengthRef.current, 0);
    } catch (err) {
      setError(String(err));
    }
  }, [busy, queuePreview]);

  // Dropping an image anywhere on the window sets the reference.
  useEffect(() => {
    const unlisten = getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type === "over") setDragging(editableRef.current);
      if (event.payload.type === "leave") setDragging(false);
      if (event.payload.type === "drop") {
        setDragging(false);
        const path = event.payload.paths[0];
        if (path) queuePreview(path, strengthRef.current, 0);
      }
    });
    return () => {
      void unlisten.then((off) => off());
    };
  }, [queuePreview]);

  const submit = async () => {
    if (!live || busy || pendingPreview.current || previewRunning.current || committing.current) return;
    if (!live.render_done && !canWriteBack(live, requested, displayedPath || null)) return;
    committing.current = true;
    setBusy(live.render_done ? "import" : "render");
    setFocusFailed(false);
    setError(null);
    setJob(null);
    try {
      await renderAndReturn(engine, live, {
        out: customOut,
        isCurrent: () => mounted.current,
        onUpdate,
        onJob: setJob,
        onImport: () => setBusy("import"),
        activate: async () => {
          try {
            await invoke("activate_lightroom");
          } catch {
            if (mounted.current) setFocusFailed(true);
          }
        },
      });
    } catch (err) {
      if (mounted.current) setError(describeError(err, t));
    } finally {
      committing.current = false;
      if (mounted.current) {
        setBusy(null);
        onRefresh();
      }
    }
  };

  const deleteEntry = useCallback(async () => {
    if (!pendingDelete) return;
    setBusy("delete");
    setError(null);
    try {
      await engine.deleteHistory(pendingDelete);
      setPendingDelete(null);
      setSelectedId(null);
      await loadHistory();
    } catch (err) {
      setError(describeError(err, t));
    } finally {
      setBusy(null);
    }
  }, [engine, pendingDelete, loadHistory, t]);

  const cancel = async () => {
    if (!live || busy) return;
    clearPending();
    setBusy("cancel");
    setError(null);
    try {
      const canceled = await engine.cancelSession(live.id);
      if (mounted.current) onUpdate(canceled);
    } catch (err) {
      setError(describeError(err, t));
    } finally {
      setBusy(null);
      if (mounted.current) onRefresh();
    }
  };

  const renderDone = Boolean(live?.render_done);
  const terminal = live?.state === "imported" || live?.state === "canceled";
  const rendering = !renderDone && (busy === "render" || live?.state === "rendering");
  const loadingImage = live?.state === "ready" && resultSrc && displayedPath === null;
  const previewing =
    editable &&
    (busy === "preview" || pendingPreview.current !== null || live?.state === "previewing" || loadingImage);
  const stateLabel = previewing
    ? "previewing"
    : rendering
      ? "rendering"
      : renderDone && live?.state === "rendering"
        ? "rendered"
        : live?.state === "ready" && (displayedPath === false || error)
          ? "error"
          : live?.state;
  const sessionError = live?.state === "error" && !busy && !previewing ? live.error : undefined;
  const message =
    error ??
    (focusFailed && live ? t("error.focus") : undefined) ??
    (sessionError && describeError(new EngineError(sessionError.code, sessionError.message), t));
  const customOut =
    live && settings.outputMode === "folder" && settings.outputFolder
      ? settings.outputFolder.replace(/\/+$/, "") + "/" + resultName(live.label)
      : undefined;
  const outputPath =
    selected?.result_path ??
    live?.result_path ??
    (rendering ? live?.output_path : (customOut ?? live?.output_path));
  const outputLabel =
    selected || renderDone
      ? outputPath
      : customOut || rendering
        ? outputPath
        : live?.output_path
          ? t("settings.output.alongside")
          : t("output.fallback");
  const retryFocus = (focusFailed && live?.state === "imported") || live?.state === "ready_to_import";
  const mayWrite = canWriteBack(live, requested, displayedPath || null);
  const showPhoto = Boolean(live || selected);

  const toggleStrip = history.length > 0 && (
    <button
      className="icon-button film-toggle"
      aria-label={t("filmstrip.title")}
      title={t("filmstrip.title")}
      aria-expanded={stripVisible}
      aria-controls="filmstrip"
      onClick={() => setShowStrip(!stripVisible)}
    >
      <FilmIcon />
    </button>
  );

  return (
    <section className={dragging ? "workspace dragging" : "workspace"}>
      <ZoomProvider resetKey={viewKey}>
        {showPhoto ? (
          <>
            <header className="workspace-head">
              <div className="title-block">
                <h1 title={live?.source?.raw_path ?? selected?.raw_path ?? live?.label ?? selected?.label}>
                  {live?.label ?? selected?.label}
                </h1>
                <span className="eyebrow">{selected ? t("eyebrow.history") : "Lightroom Classic"}</span>
              </div>
              <div className="head-actions">
                <div className="segmented" role="group" aria-label={t("view.layout")}>
                  <button
                    className={!dual ? "on" : ""}
                    aria-pressed={!dual}
                    onClick={() => setCompare(false)}
                  >
                    {t("view.triple")}
                  </button>
                  <button
                    className={dual ? "on" : ""}
                    aria-pressed={dual}
                    disabled={!hasPair}
                    onClick={() => setCompare(true)}
                  >
                    {t("view.pair")}
                  </button>
                </div>
                <ZoomButton />
                {toggleStrip}
              </div>
            </header>

            {live?.notice && <p className="banner">{live.notice}</p>}

            <div className={dual ? "stage dual" : "stage"}>
              <Panel
                key={"content-" + viewKey}
                label={t("panel.content")}
                hint={live ? t("panel.hint.waitingPreview") : t("panel.hint.noContent")}
                src={contentSrc}
                version={contentVersion}
                resetKey={viewKey}
                linked
              />

              <Panel
                key={"result-" + viewKey}
                label={t(peeking ? "panel.original" : "panel.transferred")}
                hint={
                  previewing
                    ? t("panel.busy.preview")
                    : reference || !editable
                      ? t("panel.hint.noResult")
                      : t("panel.hint.pickReference")
                }
                src={resultSrc}
                onDisplayed={live ? setDisplayedPath : undefined}
                version={resultVersion}
                resetKey={viewKey}
                linked
                tone="accent"
                original={
                  peeking && contentSrc
                    ? convertFileSrc(contentSrc) + "?v=" + encodeURIComponent(contentVersion)
                    : undefined
                }
              >
                {live && (previewing || rendering) ? (
                  <span className="panel-progress" role="status">
                    <span className="spinner" aria-hidden />
                    {t(rendering ? "panel.busy.render" : "panel.busy.preview")}
                    {job?.state === "running" && " " + job.pct + "%"}
                  </span>
                ) : (
                  hasPair && !peeking && <span className="peek-hint">{t("panel.peek")}</span>
                )}
              </Panel>

              {!dual && (
                <Panel
                  key={"style-" + viewKey}
                  label={t("panel.style")}
                  hint={
                    editable && !busy
                      ? t("panel.hint.dropReference")
                      : previewing
                        ? t("panel.hint.waitingPreview")
                        : t("panel.hint.noStyle")
                  }
                  src={styleSrc}
                  version={styleVersion}
                  resetKey={styleSrc ?? viewKey}
                  actionLabel={styleSrc && live ? t("action.replace") : undefined}
                  onAction={editable && !busy ? pickStyle : undefined}
                  onClick={editable && !busy && !styleSrc ? pickStyle : undefined}
                />
              )}
            </div>

            <StrengthControl
              key={viewKey}
              percent={Math.round(shownStrength * 100)}
              disabled={!editable || !reference}
              onChange={(value) => {
                if (reference) queuePreview(reference, value);
              }}
            />

            <footer className="workspace-foot">
              <div className="output-location">
                {live && (
                  <span role="status" className={"state " + stateLabel}>
                    {t("state." + stateLabel)}
                  </span>
                )}
                {outputLabel && live?.state !== "canceled" && (
                  <span className="path" title={outputPath ?? outputLabel}>
                    {outputLabel}
                  </span>
                )}
              </div>
              <div className="head-actions">
                {live && !terminal && !renderDone && (
                  <>
                    <button
                      className="button ghost"
                      disabled={busy !== null}
                      onClick={cancel}
                      title={t("action.cancelSession")}
                    >
                      {t("action.cancel")}
                    </button>
                    <button
                      className="button primary"
                      disabled={busy !== null || !mayWrite || peeking}
                      onClick={submit}
                    >
                      {t(rendering ? "action.writing" : "action.writeBack")}
                      {!rendering && <ArrowRightIcon />}
                    </button>
                  </>
                )}

                {(selected || renderDone) && (
                  <button
                    className="button"
                    disabled={!outputPath}
                    onClick={() =>
                      outputPath &&
                      invoke("reveal_in_finder", { path: outputPath }).catch((err) => setError(String(err)))
                    }
                  >
                    <FolderIcon />
                    {t("action.reveal")}
                  </button>
                )}
                {live && renderDone && (canImport(live) || retryFocus) && live.state !== "canceled" && (
                  <button className="button primary" disabled={busy !== null} onClick={submit}>
                    {t(busy ? "action.returning" : retryFocus ? "action.focus" : "action.import")}
                  </button>
                )}
                {live?.state === "imported" && (
                  <button className="button" onClick={onCloseSession}>
                    <CheckIcon />
                    {t("action.done")}
                  </button>
                )}
                {live?.state === "canceled" && (
                  <button className="button" onClick={onCloseSession}>
                    {t("action.close")}
                  </button>
                )}

                {selected && (
                  <>
                    <button
                      className={pendingDelete === selected.id ? "button danger" : "button"}
                      disabled={busy !== null}
                      title={t("history.deleteHint")}
                      onClick={() =>
                        pendingDelete === selected.id ? void deleteEntry() : setPendingDelete(selected.id)
                      }
                    >
                      <TrashIcon />
                      {t(pendingDelete === selected.id ? "action.deleteConfirm" : "action.delete")}
                    </button>
                    <button
                      className="button"
                      onClick={() => {
                        setPendingDelete(null);
                        setSelectedId(null);
                      }}
                    >
                      {t("action.back")}
                    </button>
                  </>
                )}
              </div>
            </footer>
          </>
        ) : (
          <div className="empty-workspace">
            <ImageIcon size={36} />
            <h1>{t("title.empty")}</h1>
            <p>{t("title.emptyHint")}</p>
            {history.length > 0 && (
              <button
                className="button"
                aria-expanded={stripVisible}
                aria-controls="filmstrip"
                onClick={() => setShowStrip(!stripVisible)}
              >
                <FilmIcon />
                {t(stripVisible ? "filmstrip.hide" : "filmstrip.show")}
              </button>
            )}
          </div>
        )}
      </ZoomProvider>

      <div
        className="filmstrip"
        id="filmstrip"
        ref={strip}
        hidden={!stripVisible}
        role="group"
        aria-label={t("filmstrip.title")}
      >
        {stripEntries.map((entry, index) => (
          <button
            key={entry.id}
            className={entry.id === selectedId ? "film-card active" : "film-card"}
            aria-pressed={entry.id === selectedId}
            disabled={busy !== null || rendering || pendingPreview.current !== null}
            onClick={() => {
              setError(null);
              setPendingDelete(null);
              setSelectedId(entry.id === selectedId ? null : entry.id);
            }}
            title={entry.label + " · " + t("strength.label") + " " + Math.round(entry.strength * 100) + "%"}
          >
            {entry.result_thumb && !brokenThumbs.has(entry.id) && thumbsReady ? (
              <img
                src={
                  convertFileSrc(entry.result_thumb) +
                  "?v=" +
                  entry.imported_at +
                  (thumbAttempts[entry.id] ? "&r=" + thumbAttempts[entry.id] : "")
                }
                alt={entry.label}
                loading="lazy"
                onError={() => bumpThumb(entry.id)}
              />
            ) : (
              <span className="thumb-placeholder">
                <ImageIcon size={16} />
              </span>
            )}
            <span className="film-index">{index + 1}</span>
          </button>
        ))}
      </div>

      {message && (
        <p className="inline-error" role="alert">
          {message}
          {!focusFailed && (
            <button
              className="link-button"
              onClick={() => {
                setError(null);
                void loadHistory();
                onRefresh();
              }}
            >
              {t("error.refresh")}
            </button>
          )}
        </p>
      )}
    </section>
  );
}
