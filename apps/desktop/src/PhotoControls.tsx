import { useEffect, useRef, useState } from "react";
import { useLinkedZoom } from "./ZoomableImage";
import { useI18n } from "./lib/i18n";
import { ZoomIcon } from "./icons";

export function ZoomButton() {
  const { t } = useI18n();
  const { zoomed, toggle, disabled } = useLinkedZoom();
  return (
    <button className="button zoom-button" disabled={disabled} onClick={toggle} title={t("panel.zoomHint")}>
      <ZoomIcon zoomed={zoomed} />
      {t(zoomed ? "panel.fit" : "panel.zoom")}
    </button>
  );
}

/** Space peeks at the original without changing the result panel's load state.
 * Leave Space to native buttons, text inputs and the settings dialog. */
export function useOriginalPeek(enabled: boolean, viewKey: string) {
  const [holding, setHolding] = useState(false);
  useEffect(() => {
    setHolding(false);
    if (!enabled) return;
    const down = (event: KeyboardEvent) => {
      if (event.code !== "Space" || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey)
        return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest(
          'button, [role="button"], input:not([type="range"]), textarea, select, [contenteditable]',
        )
      )
        return;
      event.preventDefault();
      if (!event.repeat) setHolding(true);
    };
    const release = () => setHolding(false);
    const up = (event: KeyboardEvent) => {
      if (event.code === "Space") release();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", release);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", release);
      document.removeEventListener("visibilitychange", release);
    };
  }, [enabled, viewKey]);
  return enabled && holding;
}

type StrengthProps = { percent: number; disabled: boolean; onChange: (strength: number) => void };

export function StrengthControl({ percent, disabled, onChange }: StrengthProps) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<string | null>(null);
  const discard = useRef(false);
  const commit = (text: string) => {
    const input = text
      .trim()
      .replace(/[%％]$/, "")
      .trim();
    const value = Number(input);
    setDraft(null);
    if (disabled || discard.current || !input || !Number.isFinite(value)) return;
    const next = Math.min(200, Math.max(0, Math.round(value)));
    if (next !== percent) onChange(next / 100);
  };
  const reset = () => {
    if (disabled) return;
    setDraft(null);
    if (percent !== 100) onChange(1);
  };
  return (
    <div className="strength-row">
      <label htmlFor="strength-range" className="strength-label">
        {t("strength.label")}
      </label>
      <input
        id="strength-range"
        type="range"
        min={0}
        max={200}
        step={1}
        value={percent}
        aria-valuetext={percent + "%"}
        disabled={disabled}
        style={{ backgroundSize: percent / 2 + "% 100%" }}
        onDoubleClick={reset}
        onChange={(event) => onChange(event.currentTarget.valueAsNumber / 100)}
      />
      <label className="strength-value" title={t("strength.hint")}>
        <input
          type="text"
          inputMode="numeric"
          aria-label={t("strength.percent")}
          disabled={disabled}
          value={draft ?? percent}
          onFocus={(event) => {
            discard.current = false;
            event.currentTarget.select();
          }}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onBlur={(event) => commit(event.currentTarget.value)}
          onDoubleClick={(event) => {
            discard.current = true;
            event.currentTarget.blur();
            reset();
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" || event.key === "Enter") {
              event.preventDefault();
              discard.current = event.key === "Escape";
              event.currentTarget.blur();
            }
          }}
        />
        <span aria-hidden>%</span>
      </label>
    </div>
  );
}
