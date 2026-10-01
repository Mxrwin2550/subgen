use std::ffi::c_void;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Emitter, State};
use whisper_rs::{
    DtwMode, DtwModelPreset, DtwParameters, FullParams, SamplingStrategy, WhisperContext,
    WhisperContextParameters,
};

use crate::models;

pub const SAMPLE_RATE: usize = 16_000;
/// 5 minutes plus a little slack for rounding in the WebView resampler.
const MAX_SAMPLES: usize = SAMPLE_RATE * 302;

/// DTW word times land consistently late. Against text-to-speech with known
/// word onsets (61 words, clean + noisy, Small and Large): DTW was +0.23–0.25 s
/// late but steady (±0.07 s), while decoder timestamps wandered from −0.52 s to
/// +0.02 s (±0.20–0.33 s). Subtracting slightly less than the lag keeps captions
/// from ever appearing noticeably late.
const DTW_LATENCY: f64 = 0.2;

#[derive(Serialize, Debug, Clone)]
pub struct Token {
    pub text: String,
    pub start: f64,
    pub end: f64,
    /// Word-level time aligned by DTW on the attention heads, when available.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dtw: Option<f64>,
}

/// Per-run decoding choices.
///
/// Beam search was measured and left out: on English (clean and noisy) it
/// changed nothing for Large; on Thai it fixed one word, broke two and was 23%
/// slower. Hint words (an initial prompt) were removed at the user's request.
#[derive(Debug, Clone, Default)]
pub struct DecodeOptions {
    /// Decode in short overlapping pieces (for models without timestamp tokens).
    pub pieces: bool,
}

/// Receives overall progress, 0–100.
pub type Progress = Arc<dyn Fn(i32) + Send + Sync>;

#[derive(Serialize, Debug, Clone)]
pub struct Segment {
    pub start: f64,
    pub end: f64,
    pub text: String,
    pub tokens: Vec<Token>,
}

#[derive(Serialize, Debug)]
pub struct TranscribeResult {
    pub language: String,
    pub segments: Vec<Segment>,
}

#[derive(Default)]
pub struct TranscribeState {
    cancel: Arc<AtomicBool>,
    busy: Arc<AtomicBool>,
    /// The last loaded model, kept so repeated runs skip the load.
    cache: Arc<Mutex<Option<(PathBuf, Arc<WhisperContext>)>>>,
}

/// Opts the process out of Windows 11 power throttling (EcoQoS) while alive.
/// Otherwise a minimized or background Subtly gets moved to efficiency cores:
/// measured 12 s of audio taking 60 s (Small) / 309 s (Large) instead of ~14 s.
struct FullSpeed;

impl FullSpeed {
    fn new() -> Self {
        Self::set(true);
        FullSpeed
    }

    #[cfg(windows)]
    fn set(full_speed: bool) {
        use windows_sys::Win32::System::Threading::{
            GetCurrentProcess, ProcessPowerThrottling, SetProcessInformation,
            PROCESS_POWER_THROTTLING_CURRENT_VERSION, PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
            PROCESS_POWER_THROTTLING_STATE,
        };
        let state = PROCESS_POWER_THROTTLING_STATE {
            Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
            // Mask set + state clear = never throttle; mask clear = Windows decides.
            ControlMask: if full_speed { PROCESS_POWER_THROTTLING_EXECUTION_SPEED } else { 0 },
            StateMask: 0,
        };
        // SAFETY: valid pseudo-handle and a correctly sized, initialized struct.
        unsafe {
            SetProcessInformation(
                GetCurrentProcess(),
                ProcessPowerThrottling,
                &state as *const _ as *const c_void,
                std::mem::size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
            );
        }
    }

    #[cfg(not(windows))]
    fn set(_full_speed: bool) {}
}

impl Drop for FullSpeed {
    fn drop(&mut self) {
        Self::set(false);
    }
}

/// Clears the busy flag however the transcription ends.
struct BusyGuard(Arc<AtomicBool>);
impl Drop for BusyGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// Transcribes 16 kHz mono f32 PCM sent as a raw little-endian byte body.
/// Headers: `x-model` (small|large), `x-lang` (auto|th|en).
#[tauri::command]
pub async fn transcribe(
    app: AppHandle,
    state: State<'_, TranscribeState>,
    request: Request<'_>,
) -> Result<TranscribeResult, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected raw audio samples.".into());
    };
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_owned()
    };
    let model_id = header("x-model");
    let lang = match header("x-lang").as_str() {
        "th" => Some("th"),
        "en" => Some("en"),
        "auto" | "" => None,
        other => return Err(format!("Unsupported language “{other}”.")),
    };
    let options = DecodeOptions { pieces: models::spec(&model_id).is_some_and(|m| m.needs_pieces) };

    if bytes.len() % 4 != 0 {
        return Err("Audio data is malformed.".into());
    }
    let samples: Vec<f32> = bytes
        .chunks_exact(4)
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect();
    if samples.is_empty() {
        return Err("The video has no audio.".into());
    }
    if samples.len() > MAX_SAMPLES {
        return Err("The audio is longer than 5 minutes.".into());
    }

    let model_path = models::model_path(&app, &model_id)?;

    if state.busy.swap(true, Ordering::SeqCst) {
        return Err("A transcription is already running.".into());
    }
    let guard = BusyGuard(state.busy.clone());
    state.cancel.store(false, Ordering::SeqCst);

    let cancel = state.cancel.clone();
    let cache = state.cache.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let _full_speed = FullSpeed::new();
        let ctx = load_context(&cache, &model_path)?;
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".to_string());
        }
        let emitter = app.clone();
        let progress: Progress = Arc::new(move |p| {
            let _ = emitter.emit("transcribe-progress", p);
        });
        run_whisper(&ctx, &samples, lang, &options, cancel, progress)
    })
    .await
    .map_err(|e| format!("Transcription crashed: {e}"))??;

    Ok(result)
}

#[tauri::command]
pub fn cancel_transcription(state: State<'_, TranscribeState>) {
    state.cancel.store(true, Ordering::SeqCst);
}

/// Alignment-head preset for DTW word timestamps, matched to the model file.
fn dtw_preset(path: &std::path::Path) -> Option<DtwModelPreset> {
    let name = path.file_name()?.to_str()?;
    if name.starts_with("ggml-large-v3-turbo") {
        Some(DtwModelPreset::LargeV3Turbo)
    } else if name.starts_with("ggml-thonburian-large-v3") {
        // Fine-tuned from Whisper Large-v3, so it shares its alignment heads.
        Some(DtwModelPreset::LargeV3)
    } else if name.starts_with("ggml-small") {
        Some(DtwModelPreset::Small)
    } else {
        None
    }
}

fn load_context(
    cache: &Mutex<Option<(PathBuf, Arc<WhisperContext>)>>,
    path: &PathBuf,
) -> Result<Arc<WhisperContext>, String> {
    let mut slot = cache.lock().map_err(|_| "Model cache is poisoned.".to_string())?;
    if let Some((cached, ctx)) = slot.as_ref() {
        if cached == path {
            return Ok(ctx.clone());
        }
    }
    // Drop the previous model before loading the next to cap memory use.
    *slot = None;
    let mut params = WhisperContextParameters::default();
    if let Some(model_preset) = dtw_preset(path) {
        params.dtw_parameters(DtwParameters {
            mode: DtwMode::ModelPreset { model_preset },
            ..DtwParameters::default()
        });
    }
    let ctx = WhisperContext::new_with_params(path, params)
        .map_err(|e| format!("Could not load the model: {e}"))?;
    let ctx = Arc::new(ctx);
    *slot = Some((path.clone(), ctx.clone()));
    Ok(ctx)
}

unsafe extern "C" fn abort_if_cancelled(user_data: *mut c_void) -> bool {
    // SAFETY: user_data points at the AtomicBool kept alive by `run_whisper`.
    unsafe { (*(user_data as *const AtomicBool)).load(Ordering::Relaxed) }
}

/// One decoded BPE token, with times in seconds from the start of the whole clip.
#[derive(Debug, Clone)]
struct RawToken {
    bytes: Vec<u8>,
    t0: f64,
    t1: f64,
    /// DTW time, already corrected for DTW_LATENCY.
    dtw: Option<f64>,
}

/// Whisper's byte-level BPE can split a Thai character across tokens, so
/// buffer bytes until they form valid UTF-8 and carry the first piece's times.
fn merge_utf8(raw: &[RawToken]) -> Vec<Token> {
    let mut tokens = Vec::new();
    let mut pending: Vec<u8> = Vec::new();
    let mut first: Option<&RawToken> = None;
    for r in raw {
        if pending.is_empty() {
            first = Some(r);
        }
        pending.extend_from_slice(&r.bytes);
        if let Ok(text) = std::str::from_utf8(&pending) {
            let f = first.unwrap();
            tokens.push(Token { text: text.to_owned(), start: f.t0, end: r.t1, dtw: f.dtw });
            pending.clear();
        }
    }
    if let (false, Some(f), Some(last)) = (pending.is_empty(), first, raw.last()) {
        tokens.push(Token {
            text: String::from_utf8_lossy(&pending).into_owned(),
            start: f.t0,
            end: last.t1,
            dtw: f.dtw,
        });
    }
    tokens
}

/// Settings shared by every decode: greedy, no fallback, the chosen language.
fn base_params<'a, 'b>(lang: Option<&'a str>, cancel: &Arc<AtomicBool>) -> FullParams<'a, 'b> {
    // One thread per physical core measured fastest on a 12-core hybrid i7 (4 P + 8 E):
    // 12 threads 144 s, 8 threads 158 s, 4 threads 219 s for 34 s of Thai audio.
    let threads = num_cpus::get_physical().clamp(1, 16);

    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    params.set_n_threads(threads as i32);
    // No temperature fallback: on real Thai speech it produced mixed-script
    // garbage (Cyrillic/CJK) and nearly doubled the run time.
    params.set_temperature_inc(0.0);
    // "auto" makes whisper.cpp detect the language and then transcribe.
    // (set_detect_language(true) would detect and stop.)
    params.set_language(Some(lang.unwrap_or("auto")));
    params.set_translate(false);
    params.set_token_timestamps(true);
    params.set_split_on_word(true);
    params.set_suppress_nst(true);
    params.set_print_special(false);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    // whisper-rs 0.16's set_abort_callback_safe casts its boxed closure to the
    // wrong type, so register a plain function reading the cancel flag instead.
    unsafe {
        params.set_abort_callback(Some(abort_if_cancelled));
        params.set_abort_callback_user_data(Arc::as_ptr(cancel) as *mut c_void);
    }
    params
}

/// Reads the text tokens of every segment, shifting times by `offset` seconds.
fn read_tokens(ctx: &WhisperContext, state: &whisper_rs::WhisperState, offset: f64) -> Vec<Vec<RawToken>> {
    let eot = ctx.token_eot();
    (0..state.full_n_segments())
        .filter_map(|i| state.get_segment(i))
        .map(|seg| {
            (0..seg.n_tokens())
                .filter_map(|t| seg.get_token(t))
                // Special and timestamp tokens all have ids >= end-of-text.
                .filter(|tok| tok.token_id() < eot)
                .filter_map(|tok| {
                    let bytes = tok.to_bytes().ok()?.to_vec();
                    let d = tok.token_data();
                    Some(RawToken {
                        bytes,
                        t0: offset + d.t0 as f64 / 100.0,
                        t1: offset + d.t1 as f64 / 100.0,
                        dtw: (d.t_dtw >= 0).then(|| (offset + d.t_dtw as f64 / 100.0 - DTW_LATENCY).max(0.0)),
                    })
                })
                .collect()
        })
        .collect()
}

/// Runs whisper.cpp over `samples`. `lang = None` auto-detects the language.
pub fn run_whisper(
    ctx: &WhisperContext,
    samples: &[f32],
    lang: Option<&str>,
    options: &DecodeOptions,
    cancel: Arc<AtomicBool>,
    progress: Progress,
) -> Result<TranscribeResult, String> {
    if options.pieces {
        return run_in_pieces(ctx, samples, lang, cancel, progress);
    }

    let mut state = ctx
        .create_state()
        .map_err(|e| format!("Could not start the model: {e}"))?;
    let mut params = base_params(lang, &cancel);
    params.set_progress_callback_safe(move |p| progress(p));

    let outcome = state.full(params, samples);
    if cancel.load(Ordering::SeqCst) {
        return Err("cancelled".into());
    }
    outcome.map_err(|e| format!("Transcription failed: {e}"))?;

    let language = whisper_rs::get_lang_str(state.full_lang_id_from_state())
        .unwrap_or("unknown")
        .to_string();

    let per_segment = read_tokens(ctx, &state, 0.0);
    let mut segments = Vec::new();
    for (i, raw) in per_segment.iter().enumerate() {
        let Some(seg) = state.get_segment(i as i32) else { continue };
        let tokens = merge_utf8(raw);
        let text: String = tokens.iter().map(|t| t.text.as_str()).collect();
        let text = text.trim().to_string();
        if text.is_empty() {
            continue;
        }
        segments.push(Segment {
            start: seg.start_timestamp() as f64 / 100.0,
            end: seg.end_timestamp() as f64 / 100.0,
            text,
            tokens,
        });
    }

    Ok(TranscribeResult { language, segments: drop_zero_length_repeats(segments) })
}

// ---- Piece-by-piece decoding (models without timestamp tokens) ----
//
// Thonburian Whisper was fine-tuned without timestamp tokens, so whisper.cpp
// treats each 30 s window as one segment; Thai text is token-heavy and hit the
// ~224-token limit after ~13 s, silently dropping the rest of the window.
// Measured on the user's 34 s Thai clip (D:\PROJECT\TEMPORARY\bench):
//   whole windows:            coverage 6/12, spelling 5/8
//   pieces, no safeguards:    coverage 12/12 but repeated/invented tails
//   pieces as below:          coverage 12/12, spelling 8/8, no repeats, 95 s
// The invented tails are stamped by DTW at a single instant at the end of the
// piece, so decoding with overlap and keeping only tokens timed inside the
// piece removes them without touching real speech.

const PIECE_MIN_S: f64 = 10.0;
const PIECE_MAX_S: f64 = 14.0;
const PIECE_OVERLAP_S: f64 = 1.0;
/// Speech measured at 13–15 tokens/s; runaway repetition reached 22+.
const MAX_TOKENS_PER_S: f64 = 20.0;
/// This many consecutive tokens at one DTW instant = text with no audio behind it.
const STALL_RUN: usize = 6;
/// A pause this long between words starts a new segment.
const SEGMENT_GAP_S: f64 = 0.6;

/// Piece boundaries (sample indices): every MIN..MAX seconds, cut at the
/// quietest 50 ms frame (usually a breath between words).
fn cut_points(samples: &[f32], min_s: f64, max_s: f64) -> Vec<(usize, usize)> {
    let frame = SAMPLE_RATE / 20;
    let energy: Vec<f32> = samples
        .chunks(frame)
        .map(|c| c.iter().map(|x| x * x).sum::<f32>() / c.len() as f32)
        .collect();
    let total = samples.len();
    let (min, max) = ((min_s * SAMPLE_RATE as f64) as usize, (max_s * SAMPLE_RATE as f64) as usize);
    let mut cuts = vec![0usize];
    while total - cuts.last().unwrap() > max {
        let last = *cuts.last().unwrap();
        let (from, to) = ((last + min) / frame, ((last + max) / frame).min(energy.len()));
        let best = (from..to).min_by(|a, b| energy[*a].total_cmp(&energy[*b])).unwrap_or(from);
        cuts.push((best * frame + frame / 2).min(total));
    }
    cuts.push(total);
    cuts.windows(2).map(|w| (w[0], w[1])).collect()
}

/// Marks runs of STALL_RUN+ consecutive tokens that DTW places at the same instant.
fn stalled(times: &[Option<f64>]) -> Vec<bool> {
    let mut out = vec![false; times.len()];
    let mut run_start = 0;
    for i in 1..=times.len() {
        let same = i < times.len()
            && matches!((times[i], times[run_start]), (Some(a), Some(b)) if (a - b).abs() < 0.011);
        if !same {
            if i - run_start >= STALL_RUN {
                out[run_start..i].iter_mut().for_each(|s| *s = true);
            }
            run_start = i;
        }
    }
    out
}

/// Thai characters that can never begin a syllable: following vowels (ะ า ำ ๅ),
/// above/below vowels, tone marks and the repetition mark ๆ.
fn continues_syllable(c: char) -> bool {
    matches!(c, '\u{0E30}'..='\u{0E3A}' | '\u{0E45}'..='\u{0E4E}')
}

/// Leading vowels (เ แ โ ใ ไ) are written before the consonant they belong to.
fn is_leading_vowel(c: char) -> bool {
    matches!(c, '\u{0E40}'..='\u{0E44}')
}

/// Whether a token's bytes can start a new character cluster after `prev`:
/// not mid-UTF-8, not a Thai vowel/tone mark, not right after a leading vowel.
fn starts_cluster(prev: Option<&[u8]>, bytes: &[u8]) -> bool {
    let Some(&b0) = bytes.first() else { return false };
    if (0x80..=0xBF).contains(&b0) {
        return false; // continuation byte: the rest of the previous token's character
    }
    let first = String::from_utf8_lossy(&bytes[..bytes.len().min(4)]).chars().next();
    let prev_last = prev.and_then(|p| String::from_utf8_lossy(p).chars().last());
    match first {
        Some(c) if c.is_whitespace() => true,
        Some(c) if continues_syllable(c) => false,
        _ => !prev_last.is_some_and(is_leading_vowel),
    }
}

/// Keeps the tokens a piece is responsible for: whole character clusters (never half
/// a syllable) whose first token DTW places inside [lo, hi), skipping stalled tails.
fn keep_inside(raw: Vec<RawToken>, lo: f64, hi: f64, is_last: bool) -> Vec<RawToken> {
    let stall = stalled(&raw.iter().map(|r| r.dtw).collect::<Vec<_>>());
    let mut out = Vec::new();
    let mut keep = false;
    let mut prev: Option<Vec<u8>> = None;
    for (r, stalled) in raw.into_iter().zip(stall) {
        if prev.is_none() || starts_cluster(prev.as_deref(), &r.bytes) {
            let t = r.dtw.unwrap_or(r.t0);
            keep = !stalled && t >= lo.max(0.0) - 1e-9 && (t < hi || is_last);
        }
        prev = Some(r.bytes.clone());
        if keep {
            out.push(r);
        }
    }
    out
}

/// Drops the start of a piece that repeats the end of the previous one. Near a
/// boundary both pieces can keep the same syllable because their DTW times differ
/// slightly (IMG_8505: "น" at 43.97 s in one piece, 44.29 s in the next → "ให้นันักเรียน").
/// Only an exact text repeat that overlaps in time is dropped, so a genuine
/// repeat said again later ("ครับ ครับ") is kept.
fn drop_boundary_repeat(stream: &[RawToken], mut next: Vec<RawToken>) -> Vec<RawToken> {
    let (Some(last), Some(first)) = (stream.last(), next.first()) else { return next };
    let (last_t, first_t) = (last.dtw.unwrap_or(last.t0), first.dtw.unwrap_or(first.t0));
    if first_t > last_t + 0.3 {
        return next;
    }
    let tail: Vec<u8> = stream.iter().rev().take(16).rev().flat_map(|r| r.bytes.iter().copied()).collect();
    let mut best = 0;
    let mut head: Vec<u8> = Vec::new();
    for (j, r) in next.iter().enumerate().take(16) {
        head.extend_from_slice(&r.bytes);
        let whole = next.get(j + 1).is_none_or(|n| starts_cluster(Some(&r.bytes), &n.bytes));
        if whole && tail.ends_with(&head) && head.iter().any(|b| !b.is_ascii_whitespace()) {
            best = j + 1;
        }
    }
    next.drain(..best);
    next
}

/// Splits a continuous token stream into segments at pauses. Never inside a
/// syllable: DTW can put 0.6–1 s between a Thai consonant and its drawn-out vowel
/// ("เด … ี๋ยว"), and splitting there left subtitles starting with a floating vowel.
fn segments_from_stream(tokens: Vec<Token>, audio_end: f64) -> Vec<Segment> {
    let time = |t: &Token| t.dtw.unwrap_or(t.start);
    let mut groups: Vec<Vec<Token>> = Vec::new();
    for tok in tokens {
        match groups.last_mut() {
            Some(g)
                if time(&tok) - time(g.last().unwrap()) < SEGMENT_GAP_S
                    || !starts_cluster(Some(g.last().unwrap().text.as_bytes()), tok.text.as_bytes()) =>
            {
                g.push(tok)
            }
            _ => groups.push(vec![tok]),
        }
    }
    let starts: Vec<f64> = groups.iter().map(|g| time(&g[0])).collect();
    groups
        .into_iter()
        .enumerate()
        .filter_map(|(i, g)| {
            let text: String = g.iter().map(|t| t.text.as_str()).collect();
            let text = text.trim().to_string();
            if text.is_empty() {
                return None;
            }
            // DTW marks where each word starts; let the last word run a little.
            let next = starts.get(i + 1).copied().unwrap_or(audio_end);
            let end = (time(g.last().unwrap()) + 0.4).min(next).min(audio_end);
            Some(Segment { start: starts[i], end: end.max(starts[i] + 0.1), text, tokens: g })
        })
        .collect()
}

fn run_in_pieces(
    ctx: &WhisperContext,
    samples: &[f32],
    lang: Option<&str>,
    cancel: Arc<AtomicBool>,
    progress: Progress,
) -> Result<TranscribeResult, String> {
    let mut state = ctx
        .create_state()
        .map_err(|e| format!("Could not start the model: {e}"))?;
    let ranges = cut_points(samples, PIECE_MIN_S, PIECE_MAX_S);
    let overlap = (PIECE_OVERLAP_S * SAMPLE_RATE as f64) as usize;
    let rate = SAMPLE_RATE as f64;
    let n = ranges.len() as i32;

    // whisper.cpp's per-window progress isn't monotonic across pieces; only report gains.
    let best = Arc::new(std::sync::atomic::AtomicI32::new(0));
    let report_forward = {
        let best = best.clone();
        let progress = progress.clone();
        move |v: i32| {
            if best.fetch_max(v, Ordering::SeqCst) < v {
                progress(v);
            }
        }
    };
    let report_forward: Progress = Arc::new(report_forward);

    let mut stream: Vec<RawToken> = Vec::new();
    let mut language: Option<String> = None;
    for (i, &(from, to)) in ranges.iter().enumerate() {
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".into());
        }
        // Decode a wider window, then keep only what falls inside [from, to).
        let (wf, wt) = (from.saturating_sub(overlap), (to + overlap).min(samples.len()));
        let secs = (wt - wf) as f64 / rate;

        let mut params = base_params(lang, &cancel);
        params.set_max_tokens((secs * MAX_TOKENS_PER_S).ceil() as i32);
        // Encode only the piece's real length (one encoder frame = 20 ms, 1500 = 30 s)
        // instead of a zero-padded 30 s window: ~2.5x faster here.
        params.set_audio_ctx(((secs * 50.0).ceil() as i32 + 32).min(1500));
        let report = report_forward.clone();
        let piece = i as i32;
        params.set_progress_callback_safe(move |p: i32| report((piece * 100 + p.clamp(0, 100)) / n));

        let outcome = state.full(params, &samples[wf..wt]);
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".into());
        }
        outcome.map_err(|e| format!("Transcription failed: {e}"))?;
        if language.is_none() {
            language = whisper_rs::get_lang_str(state.full_lang_id_from_state()).map(str::to_string);
        }

        let raw: Vec<RawToken> = read_tokens(ctx, &state, wf as f64 / rate).into_iter().flatten().collect();
        // DTW_LATENCY was already subtracted, so compare against the shifted bounds.
        let (lo, hi) = (from as f64 / rate - DTW_LATENCY, to as f64 / rate - DTW_LATENCY);
        let kept = keep_inside(raw, lo, hi, to == samples.len());
        let kept = drop_boundary_repeat(&stream, kept);
        stream.extend(kept);
        report_forward((piece + 1) * 100 / n);
    }

    let audio_end = samples.len() as f64 / rate;
    let tokens = retime_from_dtw(merge_utf8(&stream), audio_end);
    let segments = segments_from_stream(tokens, audio_end);
    Ok(TranscribeResult { language: language.unwrap_or_else(|| "unknown".into()), segments })
}

/// Without timestamp tokens, whisper's decoder times (t0/t1) are meaningless; one bad
/// end time pushed every later subtitle out of place. Use DTW for both ends instead:
/// a token starts at its DTW time and ends where the next one starts.
fn retime_from_dtw(mut tokens: Vec<Token>, audio_end: f64) -> Vec<Token> {
    let starts: Vec<f64> = tokens.iter().map(|t| t.dtw.unwrap_or(t.start)).collect();
    for (i, t) in tokens.iter_mut().enumerate() {
        t.start = starts[i];
        t.end = starts.get(i + 1).copied().unwrap_or((starts[i] + 0.4).min(audio_end)).max(t.start);
    }
    tokens
}

/// whisper.cpp sometimes emits a zero-length segment that is a partial,
/// slightly different copy of the next one, starting at the same moment
/// (seen on Thai speech). Keep only the complete segment.
fn drop_zero_length_repeats(segments: Vec<Segment>) -> Vec<Segment> {
    let mut out: Vec<Segment> = Vec::with_capacity(segments.len());
    let mut iter = segments.into_iter().peekable();
    while let Some(seg) = iter.next() {
        let zero_length = seg.end - seg.start < 0.01;
        if zero_length && iter.peek().is_some_and(|next| (next.start - seg.start).abs() < 0.1) {
            continue;
        }
        out.push(seg);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn seg(start: f64, end: f64, text: &str) -> Segment {
        Segment { start, end, text: text.into(), tokens: vec![] }
    }

    #[test]
    fn drops_zero_length_partial_repeats() {
        let out = drop_zero_length_repeats(vec![
            seg(0.0, 4.0, "a"),
            seg(13.12, 13.12, "ถ้าอย่างได้ผิว"),
            seg(13.12, 16.72, "ถ้าอยากได้ผิวฟิลลืด"),
            seg(20.0, 20.0, "kept: next starts later"),
            seg(21.0, 22.0, "b"),
            seg(30.0, 30.0, "kept: last"),
        ]);
        let texts: Vec<_> = out.iter().map(|s| s.text.as_str()).collect();
        assert_eq!(texts, ["a", "ถ้าอยากได้ผิวฟิลลืด", "kept: next starts later", "b", "kept: last"]);
    }

    fn fixture(name: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(name)
    }

    fn read_wav(path: &Path) -> Vec<f32> {
        let mut reader = hound::WavReader::open(path).expect("open wav");
        let spec = reader.spec();
        assert_eq!(spec.sample_rate, SAMPLE_RATE as u32, "fixture must be 16 kHz");
        assert_eq!(spec.channels, 1, "fixture must be mono");
        reader
            .samples::<i16>()
            .map(|s| s.unwrap() as f32 / i16::MAX as f32)
            .collect()
    }

    fn small_model() -> Option<Arc<WhisperContext>> {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("models/ggml-small-q5_1.bin");
        if !path.is_file() {
            eprintln!("skipping: run scripts/fetch-models.ps1 first");
            return None;
        }
        let cache = Mutex::new(None);
        Some(load_context(&cache, &path).expect("load model"))
    }

    #[test]
    fn transcribes_english_sample() {
        let Some(ctx) = small_model() else { return };
        let samples = read_wav(&fixture("english.wav"));
        let result = run_whisper(&ctx, &samples, None, &DecodeOptions::default(), Arc::new(AtomicBool::new(false)), no_progress())
            .expect("transcribe");

        assert_eq!(result.language, "en");
        // DTW word timing is enabled for the Small preset.
        assert!(result.segments.iter().flat_map(|s| &s.tokens).any(|t| t.dtw.is_some()), "no DTW times");
        let text = result
            .segments
            .iter()
            .map(|s| s.text.to_lowercase())
            .collect::<Vec<_>>()
            .join(" ");
        assert!(text.contains("subtitle"), "unexpected transcript: {text}");

        let duration = samples.len() as f64 / SAMPLE_RATE as f64;
        for s in &result.segments {
            assert!(s.start <= s.end && s.end <= duration + 1.0, "bad times: {s:?}");
            assert!(!s.tokens.is_empty());
        }
    }

    /// Manual benchmark: SUBTLY_WAV=<16 kHz mono wav> SUBTLY_MODEL=<file in models/>
    /// [SUBTLY_LANG=th|en] [SUBTLY_OUT=result.json]
    /// cargo test --release transcribe_file -- --ignored --nocapture
    #[test]
    #[ignore]
    fn transcribe_file() {
        let wav = std::env::var("SUBTLY_WAV").expect("set SUBTLY_WAV");
        let model = std::env::var("SUBTLY_MODEL").unwrap_or("ggml-small-q5_1.bin".into());
        let lang = std::env::var("SUBTLY_LANG").ok();
        let options = DecodeOptions {
            pieces: crate::models::MODELS.iter().any(|m| m.file == model && m.needs_pieces),
        };
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("models").join(&model);
        let ctx = load_context(&Mutex::new(None), &path).expect("load model");
        let samples = read_wav(Path::new(&wav));

        let t0 = std::time::Instant::now();
        let result = run_whisper(&ctx, &samples, lang.as_deref(), &options, Arc::new(AtomicBool::new(false)), no_progress())
            .expect("transcribe");
        println!("model={model} lang={} audio={:.1}s took={:.1}s",
            result.language,
            samples.len() as f64 / SAMPLE_RATE as f64, t0.elapsed().as_secs_f64());
        for s in &result.segments {
            println!("[{:6.2} → {:6.2}] {}", s.start, s.end, s.text);
        }
        if let Ok(out) = std::env::var("SUBTLY_OUT") {
            std::fs::write(out, serde_json::to_string(&result.segments).unwrap()).unwrap();
        }
    }

    #[test]
    fn cancel_flag_aborts() {
        let Some(ctx) = small_model() else { return };
        let samples = read_wav(&fixture("english.wav"));
        let result = run_whisper(&ctx, &samples, Some("en"), &DecodeOptions::default(), Arc::new(AtomicBool::new(true)), no_progress());
        assert_eq!(result.unwrap_err(), "cancelled");
    }

    fn no_progress() -> Progress {
        Arc::new(|_| {})
    }

    #[test]
    fn cuts_pieces_at_the_quietest_point_within_bounds() {
        // 30 s of "speech" (constant tone) with a silent 50 ms gap at 12.0 s.
        let mut samples = vec![0.5f32; SAMPLE_RATE * 30];
        let gap = 12 * SAMPLE_RATE;
        samples[gap..gap + SAMPLE_RATE / 20].iter_mut().for_each(|s| *s = 0.0);

        let pieces = cut_points(&samples, 10.0, 14.0);
        assert_eq!(pieces[0].0, 0);
        assert_eq!(pieces.last().unwrap().1, samples.len());
        for w in pieces.windows(2) {
            assert_eq!(w[0].1, w[1].0, "pieces are contiguous");
        }
        let first_cut = pieces[0].1 as f64 / SAMPLE_RATE as f64;
        assert!((first_cut - 12.025).abs() < 0.05, "cut at the silent gap, got {first_cut}");
        for (a, b) in &pieces {
            assert!((b - a) as f64 / SAMPLE_RATE as f64 <= 14.0 + 1e-6);
        }
        // Short audio is a single piece.
        assert_eq!(cut_points(&vec![0.1; SAMPLE_RATE * 5], 10.0, 14.0), vec![(0, SAMPLE_RATE * 5)]);
    }

    #[test]
    fn marks_runs_of_tokens_stuck_at_one_instant() {
        let mut times: Vec<Option<f64>> = (0..10).map(|i| Some(i as f64 * 0.1)).collect();
        // A hallucinated tail: 7 tokens all at 8.04 s (as measured on the real clip).
        times.extend(std::iter::repeat_n(Some(8.04), 7));
        times.push(Some(8.16));
        let s = stalled(&times);
        assert!(s[..10].iter().all(|x| !x), "real speech untouched");
        assert!(s[10..17].iter().all(|x| *x), "tail marked");
        assert!(!s[17]);
        // Short same-time pairs (common in real Thai) are not stalls.
        assert!(stalled(&[Some(1.0), Some(1.0), Some(1.2), Some(1.2), Some(1.2)]).iter().all(|x| !x));
    }

    fn tok(text: &str, t: f64) -> Token {
        Token { text: text.into(), start: t, end: t + 0.1, dtw: Some(t) }
    }

    #[test]
    fn splits_the_stream_into_segments_at_pauses() {
        let segs = segments_from_stream(
            vec![tok("สวัสดี", 0.2), tok("ครับ", 0.6), tok(" วันนี้", 2.0), tok("เรา", 2.3)],
            5.0,
        );
        assert_eq!(segs.len(), 2);
        assert_eq!(segs[0].text, "สวัสดีครับ");
        assert_eq!((segs[0].start, segs[0].end), (0.2, 1.0));
        assert_eq!(segs[1].text, "วันนี้เรา");
        assert_eq!(segs[1].start, 2.0);
        assert!(segs[1].end <= 5.0);
    }

    #[test]
    fn never_splits_a_segment_inside_a_syllable() {
        // Real timings from IMG_8505: DTW put 0.9 s between " เด" and its vowel "ี".
        let segs = segments_from_stream(
            vec![tok("เฮ้ย", 0.28), tok(" เด", 0.84), tok("ี", 1.72), tok("๋", 1.76), tok("ยว", 1.80), tok(" ๆ", 2.0)],
            5.0,
        );
        assert_eq!(segs.len(), 1, "{segs:?}");
        assert_eq!(segs[0].text, "เฮ้ย เดี๋ยว ๆ");

        // "อ … ันนี้" (3.38 → 4.76 s) stays together; a pause before a new syllable splits,
        // with or without a space ("…คนดูไป | แล้วไปไหนต่อ", a new speaker).
        let segs = segments_from_stream(
            vec![tok(" อ", 3.38), tok("ั", 4.76), tok("นนี้", 4.8), tok("ไป", 5.0), tok("แล้ว", 5.9), tok(" ไหน", 6.1)],
            8.0,
        );
        let texts: Vec<_> = segs.iter().map(|s| s.text.as_str()).collect();
        assert_eq!(texts, ["อันนี้ไป", "แล้ว ไหน"]);
    }

    #[test]
    fn drops_a_syllable_repeated_across_a_piece_boundary() {
        let text = |v: &[RawToken]| String::from_utf8(v.iter().flat_map(|r| r.bytes.clone()).collect()).unwrap();
        // Real case at the 44.38 s boundary in IMG_8505.
        let a = vec![raw("ให", 43.35), raw("้", 43.63), raw("น", 43.97), raw("ั", 44.38)];
        let b = vec![raw("น", 44.29), raw("ั", 44.38), raw("ก", 44.38), raw("เร", 44.47), raw("ี", 44.49), raw("ยน", 44.53)];
        let b = drop_boundary_repeat(&a, b);
        assert_eq!(text(&a) + &text(&b), "ให้นักเรียน");

        // A real repeat spoken later is kept.
        let a = vec![raw(" ครับ", 10.0)];
        let b = vec![raw(" ครับ", 10.8)];
        assert_eq!(text(&drop_boundary_repeat(&a, b)), " ครับ");
        // Never drops half a syllable ("นั" vs a piece starting "น" + "ี").
        let a = vec![raw("น", 5.0)];
        let b = vec![raw("น", 5.1), raw("ี", 5.2)];
        assert_eq!(text(&drop_boundary_repeat(&a, b)), "นี");
    }

    fn raw(text: &str, t: f64) -> RawToken {
        RawToken { bytes: text.as_bytes().to_vec(), t0: t, t1: t, dtw: Some(t) }
    }

    #[test]
    fn keeps_whole_syllables_at_piece_boundaries() {
        // A syllable straddling the boundary at 12.0 s: "อ" before it, "ั" after.
        let decoded = || vec![raw(" อ", 11.9), raw("ั", 12.1), raw("นนี้", 12.3), raw(" ครับ", 12.6)];
        let text = |v: Vec<RawToken>| String::from_utf8(v.into_iter().flat_map(|r| r.bytes).collect()).unwrap();
        // The piece where the syllable starts keeps all of it…
        assert_eq!(text(keep_inside(decoded(), 0.0, 12.0, false)), " อั");
        // …and the next piece keeps the rest, so nothing is doubled or cut.
        assert_eq!(text(keep_inside(decoded(), 12.0, 24.0, false)), "นนี้ ครับ");

        // A character split across tokens mid-UTF-8 is also kept or dropped as a whole.
        let bytes = " ครีม".as_bytes();
        let split = vec![
            RawToken { bytes: bytes[..5].to_vec(), t0: 11.9, t1: 11.9, dtw: Some(11.9) },
            RawToken { bytes: bytes[5..].to_vec(), t0: 12.2, t1: 12.2, dtw: Some(12.2) },
        ];
        assert_eq!(text(keep_inside(split, 0.0, 12.0, false)), " ครีม");
    }

    #[test]
    fn syllable_rules() {
        assert!(!starts_cluster(Some(b"x"), "ี".as_bytes()), "vowel mark continues");
        assert!(!starts_cluster(Some(b"x"), "า".as_bytes()), "following vowel continues");
        assert!(!starts_cluster(Some("เ".as_bytes()), "ด".as_bytes()), "after a leading vowel");
        assert!(starts_cluster(Some(b"x"), "ด".as_bytes()));
        assert!(starts_cluster(Some("เ".as_bytes()), " ไป".as_bytes()), "a space always starts");
        assert!(!starts_cluster(Some(b"x"), &[0xB8, 0x94]), "mid-character bytes continue");
    }

    #[test]
    fn retimes_tokens_from_dtw() {
        // Decoder times are garbage (as with Thonburian); DTW times are right.
        let bad = |text: &str, dtw: f64| Token { text: text.into(), start: 0.0, end: 22.9, dtw: Some(dtw) };
        let out = retime_from_dtw(vec![bad("ง่าย", 16.96), bad("มาก", 17.39), bad("ไม่", 17.64)], 34.0);
        let spans: Vec<_> = out.iter().map(|t| (t.start, t.end)).collect();
        assert_eq!(spans, [(16.96, 17.39), (17.39, 17.64), (17.64, 17.64 + 0.4)]);
    }

    #[test]
    fn merges_split_utf8_across_pieces() {
        // "ครีม" split mid-character across two raw tokens, as whisper's BPE can do.
        let bytes = "ครีม".as_bytes();
        let raw = vec![
            RawToken { bytes: bytes[..4].to_vec(), t0: 1.0, t1: 1.1, dtw: Some(1.0) },
            RawToken { bytes: bytes[4..].to_vec(), t0: 1.1, t1: 1.3, dtw: Some(1.1) },
        ];
        let merged = merge_utf8(&raw);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].text, "ครีม");
        assert_eq!((merged[0].start, merged[0].end, merged[0].dtw), (1.0, 1.3, Some(1.0)));
    }

    /// The real model on the user's Thai clip, if both are present locally:
    /// SUBTLY_THAI_WAV=<16 kHz mono wav of D:\PROJECT\VIDEO_EDIT\Test.mp4>
    /// cargo test --release thonburian_covers_the_whole_clip -- --ignored --nocapture
    #[test]
    #[ignore]
    fn thonburian_covers_the_whole_clip() {
        let wav = std::env::var("SUBTLY_THAI_WAV").expect("set SUBTLY_THAI_WAV");
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("models/ggml-thonburian-large-v3-q5_0.bin");
        let ctx = load_context(&Mutex::new(None), &path).expect("load model");
        let samples = read_wav(Path::new(&wav));
        let options = DecodeOptions { pieces: true };
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        let result = run_whisper(&ctx, &samples, Some("th"), &options, Arc::new(AtomicBool::new(false)), Arc::new(move |p| log.lock().unwrap().push(p)))
            .expect("transcribe");
        let text: String = result.segments.iter().map(|s| s.text.as_str()).collect();
        println!("{text}");
        // One phrase from each part of the clip; the old whole-window decode lost 13–30 s.
        for phrase in ["คนส่วนใหญ่", "เซลล์ผิว", "ข้อพับ", "ไม่มีทางออก", "ไม่มีวัน", "ไม่ต้องไป", "อ่อนโยน", "ตัวเดียว", "ซึมไว", "ครั้ง"] {
            assert!(text.contains(phrase), "missing “{phrase}”");
        }
        for word in ["ผิวหมอง", "ทาครีม", "ข้อศอก", "บำรุง", "คุณหนู", "สัปดาห์"] {
            assert!(text.contains(word), "expected Thonburian spelling “{word}”");
        }
        let progress = seen.lock().unwrap();
        assert_eq!(progress.last(), Some(&100));
        assert!(progress.windows(2).all(|w| w[0] < w[1]), "progress only moves forward: {progress:?}");
    }
}
