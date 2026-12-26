# apps/desktop

[简体中文](README-zh.md) | English

The macOS window (Tauri 2 + React 19 + Vite 7) hosts the engine. It starts the
engine with the bundled Node runtime, hands the port and token to the webview,
and manages the engine's lifetime.

No image work happens here — previews, renders and thumbnails all come from the engine's
HTTP API.

## Layout

```
src/                      # frontend (React + TypeScript)
  App.tsx                 # session polling, adopt/hand-back, settings context, ⌘,
  Workspace.tsx           # original, preview, reference and history
  PhotoControls.tsx       # linked zoom button, hold Space, strength controls
  ZoomableImage.tsx       # shared original/preview viewport, independent reference
  lib/handoff.ts          # render, request import and activate Lightroom
  SettingsSheet.tsx       # settings sheet (language / appearance / output / storage / about)
  icons.tsx               # inline SVG icons
  lib/engine.ts           # engine HTTP client and error-code translation
  lib/i18n.ts             # zh/en dictionaries (flat keys + {placeholders}); a missing key shows itself
  lib/settings.ts         # settings type plus read/write through Rust
  styles.css              # all styling (macOS tokens; the canvas color is --canvas)

src-tauri/
  src/main.rs             # window, native menu, engine process lifecycle, system commands
  src/settings.rs         # settings.json read/write and defaults
  tauri.conf.json         # window 1200×800 (min 900×620, resizable), model resource
  capabilities/default.json
```

## Frontend ↔ Rust

Two channels only:

1. **HTTP** (`lib/engine.ts`) — every business operation: sessions, jobs, history, preview images.
2. **`invoke`** (Tauri commands) — system capabilities:

| Command | Purpose |
|---|---|
| `engine_info` / `start_engine` | Read/spawn the engine (Node); returns port and token |
| `pick_reference` / `pick_folder` | Native image / folder pickers |
| `load_settings` / `save_settings` | Read and persist `settings.json` |
| `data_dir` | Data directory for "Reveal in Finder" |
| `cleanup_exports` | Remove eligible registered TIFF exports and preserve results and unregistered files |
| `delete_exported_file` | Delete a session's intermediate TIFF after write-back |
| `reveal_in_finder` / `activate_lightroom` | Reveal a file, bring Lightroom forward |

## Settings

Stored in `~/Library/Application Support/ColorFM-LR/settings.json`, applied immediately:

- `language`: `auto` / `zh-Hans` / `en`
- `appearance` defaults to `auto` (system) and also accepts `light` and `dark`.
- `outputMode` + `outputFolder`: beside the original (default) or a fixed folder
- `deleteExportAfterWriteBack`: defaults to `true`; deletes the 16-bit export once the result exists
- `window`: last window size, restored on launch (fullscreen/maximised is not recorded)

Reachable from the native menu (`ColorFM-LR > Settings…`, ⌘,) and the slider icon in the toolbar.

## Build

From the repository root:

```bash
npm install
npm run model:link       # models/colorfm_l.onnx → the checkpoint (no 118 MB copy)
npm run desktop:dev      # tsc -b for the engine, then Vite + the window
npm run desktop:build    # same, packaged as .app
```

`beforeDevCommand` / `beforeBuildCommand` already run `npm --prefix ../.. run build`, so the
window always starts the engine built from the current sources.

`beforeDevCommand` also runs `scripts/check-port.mjs 1420` first. Vite's port is fixed at 1420
(`strictPort`), and a dev window killed hard can leave an orphan holding it; `tauri dev` then
only prints `Port 1420 is already in use` without saying which process. The preflight prints
the PID and a ready-to-paste `kill` command, then exits.

The window checks `$COLORFM_ENGINE` (an executable),
`.app/Contents/MacOS/colorfm-engine`, `$COLORFM_ENGINE_ENTRY` and
`.app/Contents/Resources/engine/main.js` in order. Development builds also check
`packages/engine/dist/main.js` in this checkout. The app prefers a Node runtime
next to the entry script. It then checks `$COLORFM_NODE`,
`PATH`, then `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin`, `~/.volta/bin`,
`~/.local/bin`. A process started by Finder inherits almost no `PATH`, which is why the
list is explicit.

Development and production builds first check `models/colorfm_l.onnx`. If it
is absent or its symlink is broken, point `COLORFM_MODEL` at a checkpoint or
supply `models/colorfm_l.onnx.src`. Existing valid models are preserved.

The app bundles Node, the engine, production dependencies, model and Lightroom
plug-in. For releases, run `nvm use` at the repository root or use the Node
version in `.nvmrc`. macOS builds keep only the Node architecture that matches
the native dependencies. Check that `node -p process.arch` prints `arm64` on Apple Silicon.

The app installs a missing plug-in on first launch. To update an existing
installation, load the updated `colorfm.lrplugin` in Lightroom Plug-in Manager.

## Comparing and importing

- In Lightroom Classic select a photo and choose File → Plug-in Extras → ColorFM-LR → Process Current Photo. When the original arrives, click the reference panel or drop an image on the window.
- Switch between Three-up and Compare after the first preview. The original and preview zoom and pan together. The reference has its own view. Hold Space to see the original in the preview panel.
- Double-click or use Zoom both to see the preview at 100%, then again to fit. Small previews already at 100% zoom to 200%. Pinch or ⌘+scroll zooms about the pointer. Changing photos resets the view.
- Drag the slider or type 0–200%. Enter commits the edit, Escape discards it, and double-clicking the number restores 100%. Progress stays in the preview header. Rendering requires a fully loaded, current preview.
- Render & Return to Lightroom writes the TIFF, requests import and brings Lightroom forward. Show in Finder is optional.
- Failed renders can be retried. A finished TIFF can be handed off manually after an interruption. Retrying a failed activation only brings Lightroom forward. Reopening the app never automatically imports a restored render.
- The filmstrip button toggles history. With an active session, windows 700 pixels tall or shorter start with the strip collapsed.

## Related

- [`../../packages/engine`](../../packages/engine/README.md): the HTTP service being hosted.
- [`../../hosts/lightroom`](../../hosts/lightroom/README.md): who starts a session.
- [`../../packages/engine/test/host-contract.test.ts`](../../packages/engine/test/host-contract.test.ts):
  checks the wire fields using the plug-in's own JSON scanner.
