/** Whisper expects 16 kHz mono 32-bit float PCM. */
export const WHISPER_SAMPLE_RATE = 16_000

/**
 * Decodes the audio track of a video (streamed from its asset:// URL) and
 * resamples it to 16 kHz mono Float32 in the WebView — no FFmpeg needed.
 */
export async function extractAudio(src: string, signal?: AbortSignal): Promise<Float32Array> {
  const res = await fetch(src, { signal })
  if (!res.ok) throw new Error(`Could not read the video file (HTTP ${res.status}).`)
  const encoded = await res.arrayBuffer()
  signal?.throwIfAborted()

  // decodeAudioData output is at the context's rate; resampling happens below.
  const ctx = new AudioContext()
  let decoded: AudioBuffer
  try {
    decoded = await ctx.decodeAudioData(encoded)
  } catch {
    throw new Error("This video has no audio track, or its audio format can't be decoded.")
  } finally {
    ctx.close()
  }
  signal?.throwIfAborted()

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
