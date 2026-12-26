//! Clean only the Lightroom base TIFFs a session explicitly identifies.
//! The export directory may also contain a result from an older release,
//! a hand-off that is not registered yet, or unrelated user files.

use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

pub enum Mode<'a> {
    /// At startup scan all completed renders. During polling check one export.
    Automatic(Option<&'a Path>),
    /// Explicitly requested in Settings, even if automatic cleanup is disabled.
    Manual,
}

#[derive(Serialize, Default)]
pub struct CleanupReport {
    removed: u32,
    freed: u64,
    skipped: u32,
}

#[derive(Deserialize)]
struct Session {
    state: String,
    content_path: PathBuf,
    #[serde(default)]
    render_done: bool,
    result_path: Option<PathBuf>,
    output_path: Option<PathBuf>,
    reference_path: Option<PathBuf>,
    source: Option<Source>,
}

#[derive(Deserialize)]
struct Source {
    raw_path: Option<PathBuf>,
}

#[derive(Deserialize)]
struct HistoryEntry {
    result_path: Option<PathBuf>,
    raw_path: Option<PathBuf>,
}

impl Session {
    fn disposable(&self, mode: &Mode) -> bool {
        if !self.render_done {
            return matches!(mode, Mode::Manual) && self.state == "canceled";
        }
        matches!(
            self.state.as_str(),
            "rendering" | "ready_to_import" | "imported" | "canceled"
        ) && self.result_path.as_ref().is_some_and(|path| path.is_file())
    }
}

/// Accept only regular TIFFs one level below a real export folder. A lexical
/// prefix alone would also allow nested paths and links into another folder.
fn export_size(root: &Path, path: &Path) -> Option<u64> {
    let dir = path.parent()?;
    if dir.parent()? != root || !dir.file_name()?.to_str()?.starts_with("export-") {
        return None;
    }
    let ext = path.extension()?.to_str()?;
    if !ext.eq_ignore_ascii_case("tif") && !ext.eq_ignore_ascii_case("tiff") {
        return None;
    }
    if !root.symlink_metadata().ok()?.is_dir() || !dir.symlink_metadata().ok()?.is_dir() {
        return None;
    }
    let metadata = path.symlink_metadata().ok()?;
    // An alias may still be referenced by Lightroom under another name.
    #[cfg(unix)]
    if std::os::unix::fs::MetadataExt::nlink(&metadata) > 1 {
        return None;
    }
    metadata.is_file().then_some(metadata.len())
}

fn resolved(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_owned())
}

/// A history snapshot can outlive its session record.
fn protect_history(root: &Path, protected: &mut HashSet<PathBuf>) -> io::Result<()> {
    let entries = match fs::read_dir(root.with_file_name("history")) {
        Ok(entries) => entries,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err),
    };
    for entry in entries {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        let bytes = match fs::read(entry.path().join("entry.json")) {
            Ok(bytes) => bytes,
            Err(err) if err.kind() == io::ErrorKind::NotFound => continue,
            Err(err) => return Err(err),
        };
        let snapshot: HistoryEntry = serde_json::from_slice(&bytes)?;
        for path in [snapshot.result_path, snapshot.raw_path]
            .into_iter()
            .flatten()
        {
            protected.insert(resolved(&path));
        }
    }
    Ok(())
}

pub fn clean(home: &Path, root: &Path, mode: Mode) -> io::Result<CleanupReport> {
    let mut report = CleanupReport::default();
    let entries = match fs::read_dir(home.join("lightroom/sessions")) {
        Ok(entries) => entries,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(report),
        Err(err) => return Err(err),
    };

    // Build the entire protection set before unlinking anything. An unreadable
    // record may be the only one that still needs a shared export.
    let mut protected = HashSet::new();
    let mut exports = HashSet::new();
    for entry in entries {
        let path = entry?.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let session: Session = serde_json::from_slice(&fs::read(path)?)?;
        for path in [
            session.result_path.as_deref(),
            session.output_path.as_deref(),
            session.reference_path.as_deref(),
            session
                .source
                .as_ref()
                .and_then(|source| source.raw_path.as_deref()),
        ]
        .into_iter()
        .flatten()
        {
            protected.insert(resolved(path));
        }
        if !session.disposable(&mode) {
            protected.insert(resolved(&session.content_path));
        }
        exports.insert(session.content_path);
    }

    protect_history(root, &mut protected)?;
    for path in exports {
        if let Mode::Automatic(Some(requested)) = mode {
            if path != requested {
                continue;
            }
        }
        let Some(size) = export_size(root, &path) else {
            continue;
        };
        if protected.contains(&resolved(&path)) {
            report.skipped += 1;
            continue;
        }
        match fs::remove_file(&path) {
            Ok(()) => {
                report.removed += 1;
                report.freed += size;
                // An old result or any other sibling keeps its directory.
                if let Some(parent) = path.parent() {
                    let _ = fs::remove_dir(parent);
                }
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => (),
            Err(err) => return Err(err),
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Creates a fake home with the given sessions, plus the files they refer
    /// to; returns (home, library root).
    fn fixture(tag: &str, rows: &[(&str, bool, &str, Option<&str>)]) -> (PathBuf, PathBuf) {
        let home = std::env::temp_dir().join(format!("colorfm-{tag}-{}", std::process::id()));
        let sessions = home.join("lightroom").join("sessions");
        std::fs::create_dir_all(&sessions).unwrap();
        let root = home.join("lightroom");

        for (index, (state, render_done, content, result)) in rows.iter().enumerate() {
            let content = home.join("lightroom").join(content);
            std::fs::create_dir_all(content.parent().unwrap()).unwrap();
            std::fs::write(&content, b"pixels").unwrap();
            if let Some(result) = result {
                let result = home.join("results").join(result);
                std::fs::create_dir_all(result.parent().unwrap()).unwrap();
                std::fs::write(&result, b"graded").unwrap();
            }
            let body = serde_json::json!({
                "state": state,
                "render_done": render_done,
                "content_path": content,
                "result_path": result.map(|name| home.join("results").join(name)),
            });
            std::fs::write(sessions.join(format!("{index}.json")), body.to_string()).unwrap();
        }
        (home, root)
    }

    #[test]
    fn manual_cleanup_skips_live_retryable_and_unregistered_exports() {
        let (home, root) = fixture(
            "manual",
            &[
                ("previewing", false, "export-live/IMG_1.tif", None),
                (
                    "imported",
                    true,
                    "export-done/IMG_2.tif",
                    Some("IMG_2_ColorFM.tif"),
                ),
                ("error", false, "export-retry/IMG_3.tif", None),
                ("canceled", false, "export-idle/IMG_4.TIFF", None),
            ],
        );
        let pending = root.join("export-pending/IMG_5.tif");
        fs::create_dir(pending.parent().unwrap()).unwrap();
        fs::write(&pending, b"pending").unwrap();
        let legacy = root.join("export-done/IMG_2_ColorFM_100.tif");
        fs::write(&legacy, b"result").unwrap();

        let report = clean(&home, &root, Mode::Manual).unwrap();
        assert_eq!((report.removed, report.skipped, report.freed), (2, 2, 12));
        assert_eq!(fs::read(&legacy).unwrap(), b"result");
        assert!(pending.exists());
        assert!(root.join("export-live/IMG_1.tif").exists());
        assert!(root.join("export-retry/IMG_3.tif").exists());
        assert!(!root.join("export-done/IMG_2.tif").exists());
        assert!(!root.join("export-idle").exists());
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn automatic_cleanup_requires_a_result_on_disk_and_respects_the_requested_path() {
        let (home, root) = fixture(
            "automatic",
            &[
                (
                    "ready_to_import",
                    true,
                    "export-done/IMG_2.tif",
                    Some("IMG_2_ColorFM.tif"),
                ),
                (
                    "rendering",
                    true,
                    "export-later/IMG_4.tif",
                    Some("IMG_4_ColorFM.tif"),
                ),
                (
                    "imported",
                    true,
                    "export-lost/IMG_5.tif",
                    Some("IMG_5_ColorFM.tif"),
                ),
                ("canceled", false, "export-idle/IMG_6.tif", None),
            ],
        );
        fs::remove_file(home.join("results/IMG_5_ColorFM.tif")).unwrap();
        let done = root.join("export-done/IMG_2.tif");
        let later = root.join("export-later/IMG_4.tif");
        clean(&home, &root, Mode::Automatic(Some(&done))).unwrap();
        assert!(!done.exists());
        assert!(later.exists());

        clean(&home, &root, Mode::Automatic(None)).unwrap();
        assert!(!later.exists());
        assert!(root.join("export-lost/IMG_5.tif").exists());
        assert!(root.join("export-idle/IMG_6.tif").exists());
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn one_finished_session_cannot_delete_another_sessions_input_or_result() {
        let (home, root) = fixture(
            "shared",
            &[
                (
                    "ready_to_import",
                    true,
                    "export-shared/IMG_5.tif",
                    Some("IMG_5_ColorFM.tif"),
                ),
                ("previewing", false, "export-shared/IMG_5.tif", None),
                (
                    "imported",
                    true,
                    "export-shared/old.tif",
                    Some("IMG_6_ColorFM.tif"),
                ),
                (
                    "imported",
                    true,
                    "export-shared/planned.tif",
                    Some("IMG_7_ColorFM.tif"),
                ),
            ],
        );

        let shared = root.join("export-shared/IMG_5.tif");
        let old = root.join("export-shared/old.tif");
        let planned = root.join("export-shared/planned.tif");
        let record = serde_json::json!({
            "state": "rendering", "content_path": shared,
            "result_path": old, "output_path": planned
        });
        fs::write(root.join("sessions/extra.json"), record.to_string()).unwrap();
        for mode in [
            Mode::Automatic(Some(&shared)),
            Mode::Automatic(None),
            Mode::Manual,
        ] {
            assert_eq!(clean(&home, &root, mode).unwrap().removed, 0);
        }
        assert!(shared.exists() && old.exists() && planned.exists());
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn keeps_snapshots_and_fails_closed_when_a_session_is_unreadable() {
        let (home, root) = fixture(
            "history",
            &[
                ("imported", true, "export-1/IMG.tif", Some("result.tif")),
                ("canceled", false, "export-2/IMG.tif", None),
            ],
        );
        let history = home.join("history/legacy");
        fs::create_dir_all(&history).unwrap();
        let result = root.join("export-1/IMG.tif");
        let entry = serde_json::json!({ "result_path": result });
        fs::write(history.join("entry.json"), entry.to_string()).unwrap();
        let broken = root.join("sessions/broken.json");
        fs::write(&broken, b"{").unwrap();
        assert!(clean(&home, &root, Mode::Manual).is_err());
        assert!(root.join("export-2/IMG.tif").exists());
        fs::remove_file(broken).unwrap();
        assert_eq!(clean(&home, &root, Mode::Manual).unwrap().removed, 1);
        assert!(result.exists());
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn skips_links_nested_paths_and_non_export_files() {
        let (home, root) = fixture(
            "scope",
            &[
                ("imported", true, "export-1/sub/IMG.tif", Some("result.tif")),
                ("imported", true, "export-1/note.txt", Some("result.tif")),
                ("imported", true, "other/IMG.tif", Some("result.tif")),
            ],
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let link = root.join("export-link");
            symlink(root.join("other"), &link).unwrap();
            assert!(export_size(&root, &link.join("IMG.tif")).is_none());
            let file = root.join("export-1/file.tif");
            symlink(root.join("other/IMG.tif"), &file).unwrap();
            assert!(export_size(&root, &file).is_none());
            let alias = root.join("export-1/alias.tif");
            fs::hard_link(root.join("other/IMG.tif"), &alias).unwrap();
            assert!(export_size(&root, &alias).is_none());
        }
        assert_eq!(clean(&home, &root, Mode::Manual).unwrap().removed, 0);
        assert!(root.join("other/IMG.tif").exists());
        fs::remove_dir_all(home).unwrap();
    }
}
