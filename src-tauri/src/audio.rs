//! Native fallback for reading a video's audio track.
//!
//! The WebView normally decodes the audio itself (decodeAudioData). WebView2 on
//! Windows handles MP4/MOV, but WKWebView on macOS often refuses video containers,
//! iPhone .MOV files especially. This decodes the audio in Rust instead, with
//! Symphonia, or with the bundled FFmpeg for formats Symphonia doesn't know.

use std::fs::File;
use std::path::Path;

use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{CODEC_TYPE_NULL, DecoderOptions};
use symphonia::core::errors::Error;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use tauri::ipc::Response;

use crate::media;
use crate::video::{SUPPORTED_EXTENSIONS, UNSUPPORTED};

const NO_AUDIO: &str = "This video has no audio track, or its audio format can't be decoded.";

/// Mono audio at the track's own sample rate (the WebView resamples to 16 kHz).
#[derive(Debug)]
pub struct MonoAudio {
    pub rate: u32,
    pub samples: Vec<f32>,
}

/// Raw binary reply: sample rate as u32 LE, then mono f32 LE samples.
#[tauri::command]
pub async fn decode_audio(path: String) -> Result<Response, String> {
    let audio = tauri::async_runtime::spawn_blocking(move || decode(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())??;
    let mut bytes = Vec::with_capacity(4 + audio.samples.len() * 4);
    bytes.extend_from_slice(&audio.rate.to_le_bytes());
    for s in &audio.samples {
        bytes.extend_from_slice(&s.to_le_bytes());
    }
    Ok(Response::new(bytes))
}

pub fn decode(path: &Path) -> Result<MonoAudio, String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !SUPPORTED_EXTENSIONS.contains(&ext.as_str()) {
        return Err(UNSUPPORTED.into());
    }
    if !path.is_file() {
        return Err("The file could not be found.".into());
    }
    // Symphonia is fast and covers the usual phone/camera files; FFmpeg covers the rest.
    decode_symphonia(path, &ext).or_else(|_| media::decode_audio(path))
}

fn decode_symphonia(path: &Path, ext: &str) -> Result<MonoAudio, String> {
    let file = File::open(path).map_err(|_| "The file could not be found.".to_string())?;
    let mut hint = Hint::new();
    // QuickTime .mov and .m4v use the same ISO base media layout as .mp4.
    hint.with_extension(if matches!(ext, "mov" | "m4v") { "mp4" } else { ext });
    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            MediaSourceStream::new(Box::new(file), Default::default()),
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|_| NO_AUDIO.to_string())?;
    let mut format = probed.format;

    // The first audio track Symphonia can decode (an iPhone clip may lead with spatial audio).
    let (track_id, mut rate, mut decoder) = format
        .tracks()
        .iter()
        .filter(|t| t.codec_params.codec != CODEC_TYPE_NULL && t.codec_params.sample_rate.is_some())
        .find_map(|t| {
            let decoder = symphonia::default::get_codecs()
                .make(&t.codec_params, &DecoderOptions::default())
                .ok()?;
            Some((t.id, t.codec_params.sample_rate.unwrap_or(0), decoder))
        })
        .ok_or_else(|| NO_AUDIO.to_string())?;

    let mut samples = Vec::new();
    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(Error::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(Error::ResetRequired) => break,
            Err(e) => return Err(format!("Could not read the audio: {e}")),
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            // A damaged packet: skip it, like a media player would.
            Err(Error::DecodeError(_)) => continue,
            Err(e) => return Err(format!("Could not decode the audio: {e}")),
        };
        let spec = *decoded.spec();
        rate = spec.rate;
        let channels = spec.channels.count().max(1);
        let mut sb = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
        sb.copy_interleaved_ref(decoded);
        samples.extend(
            sb.samples()
                .chunks_exact(channels)
                .map(|frame| frame.iter().sum::<f32>() / channels as f32),
        );
    }

    if samples.is_empty() || rate == 0 {
        return Err(NO_AUDIO.into());
    }
    Ok(MonoAudio { rate, samples })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// SUBGEN_VIDEOS="a.mp4;b.MOV" cargo test --release decodes_real_videos -- --ignored --nocapture
    #[test]
    #[ignore]
    fn decodes_real_videos() {
        let list = std::env::var("SUBGEN_VIDEOS").expect("set SUBGEN_VIDEOS");
        for p in list.split(';').filter(|p| !p.is_empty()) {
            let a = decode(Path::new(p)).unwrap_or_else(|e| panic!("{p}: {e}"));
            let secs = a.samples.len() as f64 / a.rate as f64;
            let peak = a.samples.iter().fold(0f32, |m, s| m.max(s.abs()));
            println!("{p}: {} Hz, {secs:.2} s, peak {peak:.3}", a.rate);
            assert!(secs > 1.0 && peak > 0.01);
        }
    }

    #[test]
    fn rejects_other_formats() {
        assert!(decode(Path::new("notes.txt")).unwrap_err().contains("isn't supported"));
    }
}
