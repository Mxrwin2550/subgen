use std::path::Path;

use serde::Serialize;
use tauri::{AppHandle, Manager};

/// Containers WebView2 can play natively (no bundled FFmpeg).
pub const SUPPORTED_EXTENSIONS: &[&str] = &["mp4", "mov", "m4v", "webm"];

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
        return Err("This format isn't supported. Use MP4, MOV, M4V or WEBM.".into());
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
