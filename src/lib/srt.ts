import type { Cue } from './segment'

/** Whole milliseconds, avoiding float drift such as 59.9995 → 59999.49…. */
const toMs = (seconds: number) => Math.round(Math.max(0, seconds) * 1000)

/** Formats seconds as mm:ss.mmm (h:mm:ss.mmm from one hour) for editing fields. */
export function formatTime(seconds: number): string {
  const ms = toMs(seconds)
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  const s = Math.floor((ms % 60_000) / 1000)
  const frac = String(ms % 1000).padStart(3, '0')
  const mmss = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${frac}`
  return h > 0 ? `${h}:${mmss}` : mmss
}

/**
 * Parses a user-typed time: "ss", "ss.mmm", "mm:ss.mmm" or "h:mm:ss.mmm".
 * A comma is accepted as the decimal separator (SRT style). Returns null if invalid.
 */
export function parseTime(input: string): number | null {
  const text = input.trim().replace(',', '.')
  const m = /^(?:(?:(\d+):)?(\d{1,2}):)?(\d+(?:\.\d{0,3})?)$/.exec(text)
  if (!m) return null
  const [, h, min, sec] = m
  const hasMinutes = min !== undefined
  const seconds = Number(sec)
  if (hasMinutes && seconds >= 60) return null
  if (h !== undefined && Number(min) >= 60) return null
  return Number(h ?? 0) * 3600 + Number(min ?? 0) * 60 + seconds
}

/** Formats seconds as an SRT timestamp: HH:MM:SS,mmm. */
export function formatSrtTime(seconds: number): string {
  const ms = toMs(seconds)
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  const s = Math.floor((ms % 60_000) / 1000)
  const pad = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms % 1000, 3)}`
}

/**
 * Serializes cues as SRT: sequential numbering, HH:MM:SS,mmm times and CRLF
 * line endings for the widest editor compatibility (including CapCut).
 * Empty cues are skipped.
 */
export function toSrt(cues: Cue[]): string {
  const blocks = [...cues]
    .sort((a, b) => a.start - b.start)
    .map((c) => ({ ...c, text: c.text.replace(/\r\n?/g, '\n').trim() }))
    .filter((c) => c.text.length > 0)
    .map((c, i) =>
      [String(i + 1), `${formatSrtTime(c.start)} --> ${formatSrtTime(c.end)}`, ...c.text.split('\n')].join('\r\n'),
    )
  return blocks.length ? blocks.join('\r\n\r\n') + '\r\n' : ''
}
