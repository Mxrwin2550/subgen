import { invoke } from '@tauri-apps/api/core'

/** Whisper expects 16 kHz mono 32-bit float PCM. */
export const WHISPER_SAMPLE_RATE = 16_000

const CANT_DECODE = "This video has no audio track, or its audio format can't be decoded."

/**
 * Reads the audio track of a video as 16 kHz mono Float32.
 * The backend decodes it natively, with the bundled FFmpeg for unusual formats
 * (same result on Windows and macOS, where WKWebView can't decode audio inside
 * most video files). The WebView's own decoder is a last resort.
 */
export async function extractAudio(path: string, src: string, signal?: AbortSignal): Promise<Float32Array> {
  let decoded: AudioBuffer
  try {
    decoded = await decodeNative(path)
  } catch (nativeError) {
    signal?.throwIfAborted()
    try {
      decoded = await decodeInWebView(src, signal)
    } catch (e) {
      if (signal?.aborted) throw e
      throw new Error(String(nativeError).includes('could not be found') ? String(nativeError) : CANT_DECODE)
    }
  }
  signal?.throwIfAborted()
  return toWhisperRate(decoded, signal)
}

/** Backend reply: sample rate (u32 LE), then mono f32 LE samples. */
async function decodeNative(path: string): Promise<AudioBuffer> {
  const reply = await invoke<ArrayBuffer>('decode_audio', { path })
  const rate = new DataView(reply).getUint32(0, true)
  const samples = new Float32Array(reply.slice(4))
  if (samples.length === 0) throw new Error(CANT_DECODE)
  const buffer = new AudioBuffer({ length: samples.length, numberOfChannels: 1, sampleRate: rate })
  buffer.copyToChannel(samples, 0)
  return buffer
}

async function decodeInWebView(src: string, signal?: AbortSignal): Promise<AudioBuffer> {
  const res = await fetch(src, { signal })
  if (!res.ok) throw new Error(`Could not read the video file (HTTP ${res.status}).`)
  const encoded = await res.arrayBuffer()
  signal?.throwIfAborted()
  // decodeAudioData output is at the context's rate; resampling happens below.
  const ctx = new AudioContext()
  try {
    return await ctx.decodeAudioData(encoded)
  } finally {
    ctx.close()
  }
}

async function toWhisperRate(decoded: AudioBuffer, signal?: AbortSignal): Promise<Float32Array> {
  const length = Math.ceil(decoded.duration * WHISPER_SAMPLE_RATE)
  if (length === 0) throw new Error('This video has no audio.')

  // An OfflineAudioContext with 1 channel down-mixes and resamples in one pass.
  const offline = new OfflineAudioContext(1, length, WHISPER_SAMPLE_RATE)
  const source = offline.createBufferSource()
  source.buffer = decoded
  source.connect(offline.destination)
  source.start()
  const rendered = await offline.startRendering()
  signal?.throwIfAborted()

  return rendered.getChannelData(0)
}
