/** User preferences; Rust persists them in `<app home>/settings.json`. */
import { invoke } from "@tauri-apps/api/core";

export type OutputMode = "alongside" | "folder";
export type Appearance = "auto" | "light" | "dark";

export type Settings = {
  /** `"auto"` follows the system language. */
  language: string;
  /** `"auto"` follows the system color scheme. */
  appearance: Appearance;
  outputMode: OutputMode;
  outputFolder: string;
  /** Deletes the 16-bit export as soon as a write-back succeeds. */
  deleteExportAfterWriteBack: boolean;
};

export const DEFAULT_SETTINGS: Settings = {
  language: "auto",
  appearance: "auto",
  outputMode: "alongside",
  outputFolder: "",
  deleteExportAfterWriteBack: true,
};

export async function loadSettings(): Promise<Settings> {
  try {
    const saved = await invoke<Partial<Settings>>("load_settings");
    const appearance = saved.appearance;
    return {
      ...DEFAULT_SETTINGS,
      ...saved,
      appearance: appearance === "light" || appearance === "dark" ? appearance : "auto",
    };
  } catch {
    // A missing/broken settings file must not stop the window from opening.
    return DEFAULT_SETTINGS;
  }
}

export async function saveSettings(value: Settings): Promise<Settings> {
  return invoke<Settings>("save_settings", { value });
}
