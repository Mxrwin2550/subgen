//! The bundled FFmpeg (bundle.externalBin, fetched by scripts/fetch-ffmpeg.ps1).
//!
//! Used only when the faster built-in paths can't handle a file:
//! - audio the Symphonia decoder doesn't know (WMA, AC-3, Opus, MPEG-TS, ...)
//! - video the WebView can't play (MKV, AVI, WMV, HEVC on Windows, ...): SubGen then
//!   plays a small H.264 preview copy, while audio and file names keep using the original.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::audio::MonoAudio;

/// Longest video SubGen accepts (seconds), with a little slack for rounding.
const MAX_DURATION_S: f64 = 300.5;
const PREVIEW_KEEP: usize = 5;

/// Next to the app's executable (installed app and `tauri dev`), or in
/// src-tauri/binaries while running `cargo test`.
pub fn ffmpeg_path() -> Option<PathBuf> {
    let name = format!("ffmpeg{}", std::env::consts::EXE_SUFFIX);
    if let Some(dir) = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)) {
        let p = dir.join(&name);
        if p.is_file() {
            return Some(p);
        }
    }
    if cfg!(debug_assertions) || cfg!(test) {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries");
        return std::fs::read_dir(dir).ok()?.flatten().map(|e| e.path()).find(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("ffmpeg-"))
        });
    }
    None
}

fn run(args: &[&std::ffi::OsStr]) -> Result<Output, String> {
    let exe = ffmpeg_path().ok_or("FFmpeg is missing from this installation.")?;
    let mut cmd = Command::new(exe);
    cmd.args(["-hide_banner", "-nostdin"]).args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.output().map_err(|e| format!("Could not run FFmpeg: {e}"))
}

/// Duration from FFmpeg's "Duration: HH:MM:SS.ss" line.
pub fn duration(path: &Path) -> Option<f64> {
    let out = run(&["-i".as_ref(), path.as_os_str()]).ok()?;
    let text = String::from_utf8_lossy(&out.stderr);
    parse_duration(&text)
}

fn parse_duration(ffmpeg_log: &str) -> Option<f64> {
    let rest = ffmpeg_log.split("Duration: ").nth(1)?;
    let stamp = rest.split(',').next()?.trim();
    let mut parts = stamp.split(':');
    let (h, m, s) = (parts.next()?, parts.next()?, parts.next()?);
    let secs = h.parse::<f64>().ok()? * 3600.0 + m.parse::<f64>().ok()? * 60.0 + s.parse::<f64>().ok()?;
    (secs > 0.0).then_some(secs)
}

/// 16 kHz mono f32 straight from FFmpeg. Tries FFmpeg's pick of audio stream first,
/// then each audio stream in turn (e.g. an iPhone clip whose first track is spatial audio).
pub fn decode_audio(path: &Path) -> Result<MonoAudio, String> {
    let mut last_error = String::new();
    for stream in [None, Some(0), Some(1), Some(2), Some(3)] {
        let map = stream.map(|i| format!("0:a:{i}"));
        let mut args: Vec<&std::ffi::OsStr> = vec!["-v".as_ref(), "error".as_ref(), "-i".as_ref(), path.as_os_str()];
        if let Some(m) = &map {
            args.extend([std::ffi::OsStr::new("-map"), std::ffi::OsStr::new(m)]);
        }
        args.extend(["-vn", "-ac", "1", "-ar", "16000", "-f", "f32le", "pipe:1"].map(std::ffi::OsStr::new));
        let out = run(&args)?;
        if out.status.success() && out.stdout.len() >= 4 {
            let samples = out.stdout.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
            return Ok(MonoAudio { rate: 16_000, samples });
        }
        last_error = String::from_utf8_lossy(&out.stderr).trim().to_string();
        if last_error.contains("matches no streams") {
            break; // no more audio streams to try
        }
    }
    log::warn!("FFmpeg could not decode audio of {}: {last_error}", path.display());
    Err("This video has no audio track, or its audio format can't be decoded.".into())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    path: String,
    duration: f64,
}

/// Makes (or reuses) a small H.264/AAC MP4 copy of a video the WebView can't play,
/// and grants the asset protocol access to it.
#[tauri::command]
pub async fn make_preview(app: AppHandle, path: String) -> Result<Preview, String> {
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("No cache folder: {e}"))?
        .join("previews");
    let source = PathBuf::from(&path);
    let preview = tauri::async_runtime::spawn_blocking(move || build_preview(&source, &dir))
        .await
        .map_err(|e| e.to_string())??;
    app.asset_protocol_scope()
        .allow_file(&preview.path)
        .map_err(|e| format!("Could not open the preview: {e}"))?;
    Ok(preview)
}

fn build_preview(source: &Path, dir: &Path) -> Result<Preview, String> {
    let name = source.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let duration = duration(source).ok_or_else(|| format!("“{name}” can't be read as a video."))?;
    if duration > MAX_DURATION_S {
        let total = duration.round() as u64;
        return Err(format!(
            "“{name}” is {}:{:02} long. SubGen handles videos up to 5 minutes.",
            total / 60,
            total % 60
        ));
    }

    std::fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let out = dir.join(format!("{:016x}.mp4", cache_key(source)));
    if !out.is_file() {
        let partial = out.with_extension("part.mp4");
        // libx264 where the build has it, else the OS's hardware encoder.
        let encoders: &[&str] = if cfg!(target_os = "macos") {
            &["libx264", "h264_videotoolbox"]
        } else {
            &["libx264", "h264_mf"]
        };
        let mut error = String::new();
        for encoder in encoders {
            let mut args: Vec<&std::ffi::OsStr> = vec!["-v".as_ref(), "error".as_ref(), "-y".as_ref(), "-i".as_ref(), source.as_os_str()];
            args.extend(
                [
                    "-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn",
                    "-vf", "scale=-2:'min(720,ih)',format=yuv420p",
                    "-c:v", encoder,
                ]
                .map(std::ffi::OsStr::new),
            );
            if *encoder == "libx264" {
                args.extend(["-preset", "veryfast", "-crf", "26"].map(std::ffi::OsStr::new));
            } else {
                args.extend(["-b:v", "2500k"].map(std::ffi::OsStr::new));
            }
            args.extend(["-c:a", "aac", "-b:a", "128k", "-ac", "2", "-movflags", "+faststart"].map(std::ffi::OsStr::new));
            args.push(partial.as_os_str());
            let result = run(&args)?;
            if result.status.success() {
                std::fs::rename(&partial, &out).map_err(|e| format!("Could not save the preview: {e}"))?;
                error.clear();
                break;
            }
            error = String::from_utf8_lossy(&result.stderr).trim().to_string();
        }
        let _ = std::fs::remove_file(&partial);
        if !error.is_empty() {
            log::warn!("FFmpeg could not convert {}: {error}", source.display());
            return Err(format!("“{name}” can't be played: its video format isn't supported."));
        }
        prune(dir, &out);
    }
    Ok(Preview { path: out.to_string_lossy().into_owned(), duration })
}

/// Same file (path, size, modification time) → same preview.
fn cache_key(source: &Path) -> u64 {
    let mut h = DefaultHasher::new();
    source.hash(&mut h);
    if let Ok(meta) = std::fs::metadata(source) {
        meta.len().hash(&mut h);
        if let Ok(t) = meta.modified() {
            t.duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0).hash(&mut h);
        }
    }
    h.finish()
}

/// Keeps only the most recent previews.
fn prune(dir: &Path, keep: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<_> = entries
        .flatten()
        .filter(|e| e.path() != keep)
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .collect();
    files.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path) in files.into_iter().skip(PREVIEW_KEEP - 1) {
        let _ = std::fs::remove_file(path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_ffmpeg_duration_line() {
        let log = "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'a.mov':\n  Duration: 00:01:01.08, start: 0.000000, bitrate: 9000 kb/s";
        assert_eq!(parse_duration(log), Some(61.08));
        assert_eq!(parse_duration("  Duration: N/A, bitrate: N/A"), None);
        assert_eq!(parse_duration("no input"), None);
    }

    /// SUBGEN_VIDEOS="a.mkv;b.avi" cargo test --release ffmpeg_handles -- --ignored --nocapture
    #[test]
    #[ignore]
    fn ffmpeg_handles_real_videos() {
        let list = std::env::var("SUBGEN_VIDEOS").expect("set SUBGEN_VIDEOS");
        let dir = std::env::temp_dir().join(format!("subgen-preview-test-{}", std::process::id()));
        for p in list.split(';').filter(|p| !p.is_empty()) {
            let path = Path::new(p);
            let a = decode_audio(path).unwrap_or_else(|e| panic!("{p}: {e}"));
            let t = std::time::Instant::now();
            let preview = build_preview(path, &dir).unwrap_or_else(|e| panic!("{p}: {e}"));
            println!(
                "{p}: audio {:.2} s; preview {:.1} s long, {} KB, made in {:.1} s",
                a.samples.len() as f64 / 16_000.0,
                preview.duration,
                std::fs::metadata(&preview.path).unwrap().len() / 1024,
                t.elapsed().as_secs_f64()
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
