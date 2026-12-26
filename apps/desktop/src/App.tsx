import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { Engine, EngineError, describeError, type Session } from "./lib/engine";
import { I18nContext, createTranslator, resolveLanguage } from "./lib/i18n";
import { DEFAULT_SETTINGS, loadSettings, type Settings } from "./lib/settings";
import SettingsSheet from "./SettingsSheet";
import Workspace from "./Workspace";
import { BrandMark, RefreshIcon, SlidersIcon } from "./icons";

/** How often the window asks the engine whether Lightroom handed it a task. */
const POLL_MS = 1200;

function needsClaim(session: Session) {
  return session.state === "created" || session.state === "waiting_for_ui";
}

export default function App() {
  const [engine, setEngine] = useState<Engine | null>(null);
  const [unloadedModel, setUnloadedModel] = useState<string | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [refreshId, setRefreshId] = useState(0);

  const language = resolveLanguage(settings.language);
  const t = useMemo(() => createTranslator(language), [language]);
  const i18n = useMemo(() => ({ language, t }), [language, t]);

  // Read by the poll loop, which must not restart every time a preference moves.
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  /** Sessions whose exported TIFF has already been cleaned up. */
  const cleaned = useRef(new Set<string>());

  useEffect(() => {
    void loadSettings().then(setSettings);
  }, []);

  useLayoutEffect(() => {
    document.documentElement.lang = language;
    const dark = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const appearance = settings.appearance;
      document.documentElement.dataset.theme =
        appearance === "dark" || appearance === "light" ? appearance : dark.matches ? "dark" : "light";
    };
    apply();
    dark.addEventListener("change", apply);
    return () => dark.removeEventListener("change", apply);
  }, [settings.appearance, language]);

  // `ColorFM-LR > Settings…` (⌘,) is a native menu item; it only emits an event.
  useEffect(() => {
    let off: (() => void) | null = null;
    let dropped = false;
    listen("settings:open", () => setSettingsOpen(true))
      .then((fn) => {
        if (dropped) fn();
        else off = fn;
      })
      .catch((err) => console.warn("colorfm: cannot listen for settings", err));
    return () => {
      dropped = true;
      off?.();
    };
  }, []);

  // Same shortcut when the event never arrives (menu bar hidden, app in
  // full screen, or a window that lost its menu).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "," && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setSettingsOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const connecting = useRef(false);
  const connect = useCallback(async () => {
    if (connecting.current) return;
    connecting.current = true;
    setBootError(null);
    try {
      const connected = await Engine.connect();
      const health = await connected.health();
      setUnloadedModel(health.model_loaded ? null : health.model);
      setEngine(connected);
    } catch (err) {
      setEngine(null);
      setBootError(String(err));
    } finally {
      connecting.current = false;
    }
  }, []);

  // Start the sidecar on launch; the UI should never need a "start" click.
  useEffect(() => {
    void connect();
  }, [connect]);

  // Retry while the engine is missing (the app may have opened before the
  // sidecar was ready, or the engine was restarted underneath us).
  useEffect(() => {
    if (engine) return;
    const timer = window.setTimeout(() => void connect(), 3000);
    return () => window.clearTimeout(timer);
  }, [engine, bootError, connect]);

  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;
  const currentEngine = useRef(engine);
  currentEngine.current = engine;
  const polling = useRef<Engine | null>(null);
  const updateSession = useCallback((next: Session) => {
    if (next.id !== sessionRef.current?.id) return;
    sessionRef.current = next;
    setSession(next);
  }, []);

  /**
   * The engine owns the workflow, so the window only mirrors it: pick up a
   * session waiting for a UI, follow the one we own, and step aside when
   * Lightroom starts a new one.
   */
  const poll = useCallback(async () => {
    if (!engine || engine !== currentEngine.current || polling.current === engine) return;
    // A manual refresh and the timer may coincide. A late response must never
    // restore a closed session or replace the new Lightroom hand-off.
    polling.current = engine;
    const current = sessionRef.current;
    const stillCurrent = () => engine === currentEngine.current && current?.id === sessionRef.current?.id;

    const adopt = async (candidate: Session) => {
      const claimed = needsClaim(candidate) ? await engine.claimSession(candidate.id) : candidate;
      if (stillCurrent()) setSession(claimed);
    };

    try {
      const active = await engine.listSessions(true);
      if (!stillCurrent()) return;
      const newest = active.sessions[0];

      if (!current) {
        if (newest) await adopt(newest);
        setPollError(null);
        return;
      }

      const handoff =
        newest &&
        newest.id !== current.id &&
        (newest.state === "created" || newest.state === "waiting_for_ui");

      if (handoff) {
        await adopt(newest);
        setPollError(null);
        return;
      }

      const fresh = await engine.getSession(current.id).catch((err) => {
        if (err instanceof EngineError && err.code === "E_NOT_FOUND") return null;
        throw err;
      });
      if (!stillCurrent() || current !== sessionRef.current) return;
      if (fresh) {
        // Terminal states stay on screen until the user closes them, so
        // "imported" and "canceled" are visible rather than just vanishing.
        setSession(fresh);

        // Housekeeping the user opted into: the 16-bit export is scratch space
        // the moment the result exists — nothing reads it again, and the window
        // locks strength and reference after a write-back.
        if (
          fresh.render_done &&
          !fresh.error &&
          settingsRef.current.deleteExportAfterWriteBack &&
          !cleaned.current.has(fresh.id)
        ) {
          cleaned.current.add(fresh.id);
          void invoke("delete_exported_file", { path: fresh.content_path }).catch((err) =>
            console.warn("colorfm: cannot remove the exported TIFF", err),
          );
        }
      } else if (newest) {
        await adopt(newest);
      } else {
        setSession(null);
      }
      setPollError(null);
    } catch (err) {
      if (stillCurrent()) setPollError(describeError(err, t));
    } finally {
      if (polling.current === engine) polling.current = null;
    }
  }, [engine, t]);

  useEffect(() => {
    if (!engine) return;
    const timer = window.setInterval(() => void poll(), POLL_MS);
    void poll();
    return () => window.clearInterval(timer);
  }, [engine, poll]);

  const refresh = useCallback(() => {
    setRefreshId((id) => id + 1);
    if (pollError) void connect();
    else void poll();
  }, [connect, poll, pollError]);

  const connected = engine && !pollError;
  return (
    <I18nContext.Provider value={i18n}>
      <div className="app" inert={settingsOpen}>
        <header className="topbar">
          <div className="brand">
            <BrandMark className="mark" />
            <span className="brand-name">ColorFM-LR</span>
          </div>

          <div className="status">
            <span className={connected ? "dot on" : bootError || pollError ? "dot off" : "dot"} aria-hidden />
            <span
              className="status-text"
              title={engine ? t("engine.port", { port: engine.port }) : undefined}
            >
              {connected
                ? t("engine.connected")
                : bootError || pollError
                  ? t("engine.offline")
                  : t("engine.working")}
            </span>
            <button
              className="icon-button"
              onClick={refresh}
              title={t("engine.refresh")}
              aria-label={t("engine.refresh")}
            >
              <RefreshIcon />
            </button>
            <button
              className="icon-button"
              onClick={() => setSettingsOpen(true)}
              title={t("settings.title")}
              aria-label={t("settings.title")}
            >
              <SlidersIcon />
            </button>
          </div>
        </header>

        <main className="content">
          {bootError && (
            <section className="card notice error-card">
              <h2>{t("engine.failed.title")}</h2>
              <p className="muted">{bootError}</p>
              <div className="actions">
                <button className="button primary" onClick={() => void connect()}>
                  {t("engine.retry")}
                </button>
              </div>
            </section>
          )}

          {engine && unloadedModel !== null && (
            <p className="banner" role="status" title={unloadedModel}>
              {t("engine.modelUnavailable")}
            </p>
          )}

          {engine && (
            <Workspace
              key={`${engine.port}:${session?.id ?? "none"}`}
              engine={engine}
              session={session}
              settings={settings}
              settingsOpen={settingsOpen}
              refreshId={refreshId}
              onRefresh={poll}
              onUpdate={updateSession}
              onCloseSession={() => setSession(null)}
            />
          )}

          {pollError && <p className="inline-error">{pollError}</p>}
        </main>
      </div>

      {settingsOpen && (
        <SettingsSheet settings={settings} onChange={setSettings} onClose={() => setSettingsOpen(false)} />
      )}
    </I18nContext.Provider>
  );
}
