import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_SETTINGS, loadSettings, saveSettings } from "../src/lib/settings";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

beforeEach(() => {
  vi.mocked(invoke).mockReset();
});

describe("appearance settings", () => {
  it("uses system appearance when preferences are unavailable", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("no settings file"));
    expect((await loadSettings()).appearance).toBe("auto");
  });

  it.each([undefined, "unknown"])("preserves other settings when appearance is %s", async (appearance) => {
    const previous = { language: "en", outputMode: "folder", outputFolder: "/photos" };
    vi.mocked(invoke).mockResolvedValueOnce(appearance ? { ...previous, appearance } : previous);
    expect(await loadSettings()).toEqual({ ...DEFAULT_SETTINGS, ...previous, appearance: "auto" });
  });

  it.each(["auto", "light", "dark"] as const)("saves and loads %s", async (appearance) => {
    const settings = { ...DEFAULT_SETTINGS, appearance, deleteExportAfterWriteBack: false };
    vi.mocked(invoke).mockResolvedValue(settings);
    expect(await saveSettings(settings)).toEqual(settings);
    expect(invoke).toHaveBeenCalledWith("save_settings", { value: settings });
    expect(await loadSettings()).toEqual(settings);
    expect(invoke).toHaveBeenCalledWith("load_settings");
  });
});
