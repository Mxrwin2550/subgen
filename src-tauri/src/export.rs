use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager};

/// Drag preview shown under the cursor while dragging the .srt out.
const DRAG_ICON: &[u8] = include_bytes!("../icons/128x128.png");

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPaths {
    srt: String,
    icon: String,
}

/// Turns a video file name into a safe `<stem>.srt` file name.
pub fn srt_file_name(video_name: &str) -> String {
    let stem = Path::new(video_name)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let cleaned: String = stem
        .chars()
        .map(|c| if c.is_control() || r#"<>:"/\|?*"#.contains(c) { '_' } else { c })
        .collect();
    let cleaned = cleaned.trim().trim_end_matches('.').trim();
    let stem = if cleaned.is_empty() { "subtitles" } else { cleaned };
    format!("{stem}.srt")
}

fn write_file(path: &Path, contents: &str) -> Result<(), String> {
    // Plain UTF-8 without a BOM: CapCut and most editors read it, and a BOM can
    // show up as a stray character before the first cue number in some tools.
    std::fs::write(path, contents.as_bytes()).map_err(|e| format!("Could not write {}: {e}", path.display()))
}

/// Earlier export versions kept around (a drop may still be reading the previous one).
const EXPORTS_KEEP: usize = 3;

/// Writes the confirmed subtitles to the app's export folder so the file can be
/// dragged into other apps. Called again after every edit so drags use the latest text.
///
/// Every version goes to its own subfolder (same file name, new path): editors such
/// as CapCut remember a file they already imported by its path and would otherwise
/// keep using the old subtitles.
#[tauri::command]
pub fn write_export(app: AppHandle, video_name: String, contents: String) -> Result<ExportPaths, String> {
    let dir: PathBuf = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("No cache folder: {e}"))?
        .join("exports");
    write_export_in(&dir, &video_name, &contents)
}

fn write_export_in(dir: &Path, video_name: &str, contents: &str) -> Result<ExportPaths, String> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let version_dir = (0..)
        .map(|n| dir.join(format!("{stamp}-{n}")))
        .find(|d| !d.exists())
        .expect("a free folder name");
    std::fs::create_dir_all(&version_dir).map_err(|e| format!("Could not create {}: {e}", version_dir.display()))?;

    let srt = version_dir.join(srt_file_name(video_name));
    write_file(&srt, contents)?;
    prune_versions(dir);

    let icon = dir.join("drag-icon.png");
    if !icon.is_file() {
        std::fs::write(&icon, DRAG_ICON).map_err(|e| format!("Could not write drag icon: {e}"))?;
    }

    Ok(ExportPaths {
        srt: srt.to_string_lossy().into_owned(),
        icon: icon.to_string_lossy().into_owned(),
    })
}

/// Deletes all but the newest version folders (also old loose .srt files from earlier builds).
fn prune_versions(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut versions = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            versions.push(path);
        } else if path.extension().is_some_and(|e| e.eq_ignore_ascii_case("srt")) {
            let _ = std::fs::remove_file(path);
        }
    }
    // Folder names start with a millisecond timestamp, so they sort by age.
    versions.sort_by_key(|p| {
        let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let mut parts = name.split('-');
        let ms = parts.next().and_then(|s| s.parse::<u128>().ok()).unwrap_or(0);
        let n = parts.next().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
        std::cmp::Reverse((ms, n))
    });
    for old in versions.into_iter().skip(EXPORTS_KEEP) {
        let _ = std::fs::remove_dir_all(old);
    }
}

/// Saves the subtitles where the user chose in the Save dialog.
#[tauri::command]
pub fn save_srt(path: String, contents: String) -> Result<(), String> {
    let path = PathBuf::from(path);
    let is_srt = path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("srt"));
    if !is_srt {
        return Err("Subtitles can only be saved as a .srt file.".into());
    }
    write_file(&path, &contents)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_srt_after_the_video() {
        assert_eq!(srt_file_name("Test.mp4"), "Test.srt");
        assert_eq!(srt_file_name("คลิปรีวิว ครีม.mov"), "คลิปรีวิว ครีม.srt");
        assert_eq!(srt_file_name("a.b.webm"), "a.b.srt");
        assert_eq!(srt_file_name(r#"bad<>:"|?*name.mp4"#), "bad_______name.srt");
        // A dot-file has no extension, so its whole name is the stem.
        assert_eq!(srt_file_name(".mp4"), ".mp4.srt");
        assert_eq!(srt_file_name(""), "subtitles.srt");
        assert_eq!(srt_file_name("..."), "subtitles.srt");
    }

    #[test]
    fn each_export_gets_a_new_path_and_old_ones_are_pruned() {
        let dir = std::env::temp_dir().join(format!("subgen-export-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let first = write_export_in(&dir, "Clip.MOV", "one").unwrap();
        let second = write_export_in(&dir, "Clip.MOV", "two").unwrap();
        assert_ne!(first.srt, second.srt, "a new version must not reuse the old path");
        assert!(second.srt.ends_with("Clip.srt"));
        assert_eq!(std::fs::read_to_string(&second.srt).unwrap(), "two");
        for _ in 0..5 {
            write_export_in(&dir, "Clip.MOV", "more").unwrap();
        }
        let folders = std::fs::read_dir(&dir).unwrap().flatten().filter(|e| e.path().is_dir()).count();
        assert_eq!(folders, EXPORTS_KEEP);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn save_rejects_other_extensions() {
        let dir = std::env::temp_dir().join(format!("subgen-save-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        let bad = dir.join("notes.txt");
        assert!(save_srt(bad.to_string_lossy().into(), "x".into()).is_err());
        assert!(!bad.exists());

        let good = dir.join("out.SRT");
        save_srt(good.to_string_lossy().into(), "1\r\n00:00:00,000 --> 00:00:01,000\r\nสวัสดี\r\n".into()).unwrap();
        let bytes = std::fs::read(&good).unwrap();
        assert!(!bytes.starts_with(&[0xEF, 0xBB, 0xBF]), "no BOM");
        assert!(String::from_utf8(bytes).unwrap().contains("สวัสดี"));

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
