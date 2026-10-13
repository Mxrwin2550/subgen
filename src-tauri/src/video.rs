use std::path::Path;

use serde::Serialize;
use tauri::{AppHandle, Manager};

/// Video files SubGen opens. The WebView plays the common ones directly; anything it
/// can't play gets a preview copy made by the bundled FFmpeg (see media.rs).
pub const SUPPORTED_EXTENSIONS: &[&str] = &[
    "mp4", "mov", "m4v", "webm", "mkv", "avi", "wmv", "flv", "mpg", "mpeg", "m2v", "mts", "m2ts", "ts",
    "3gp", "3g2", "ogv", "vob", "asf", "dv", "mxf", "f4v", "divx", "hevc",
];
pub const UNSUPPORTED: &str = "This file type isn't supported. Use a video file such as MP4, MOV, MKV, AVI or WMV.";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoInfo {
    path: String,
    name: String,
    size: u64,
}

/// Validates a video picked or dropped by the user and grants the asset
/// protocol access to that single file so the WebView can stream it.
#[tauri::command]
pub fn open_video(app: AppHandle, path: String) -> Result<VideoInfo, String> {
    let file = Path::new(&path);

    let ext = file
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !SUPPORTED_EXTENSIONS.contains(&ext.as_str()) {
        return Err(UNSUPPORTED.into());
    }

    let meta = std::fs::metadata(file).map_err(|_| "The file could not be found.".to_string())?;
    if !meta.is_file() {
        return Err("That's a folder, not a video file.".into());
    }

    app.asset_protocol_scope()
        .allow_file(file)
        .map_err(|e| format!("Could not open the file: {e}"))?;

    Ok(VideoInfo {
        name: file
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.clone()),
        path,
        size: meta.len(),
    })
}
