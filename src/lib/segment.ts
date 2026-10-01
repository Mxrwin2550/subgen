/**
 * Splits whisper segments into subtitle cues of at most 2 lines and ~6 s.
 * Splits only at token boundaries, so Thai text (no spaces between words) is
 * never cut inside a syllable cluster.
 */

export interface Token {
  text: string
  start: number
  end: number
  /** Word-level start aligned by whisper.cpp's DTW, when available. */
  dtw?: number
}

export interface BuildOptions {
  /** Target average words per subtitle; null/undefined = automatic (by length). */
  wordsPerCue?: number | null
}

/** Allowed "words per subtitle" choices in the UI. */
export const WORDS_PER_CUE_CHOICES = [1, 2, 3, 4, 5, 6, 7, 8, 10, 12] as const

export interface Segment {
  start: number
  end: number
  text: string
  tokens: Token[]
}

export interface Cue {
  id: number
  start: number
  end: number
  /** Up to two lines separated by "\n". */
  text: string
}

export const LIMITS = {
  en: { lineChars: 42 },
  th: { lineChars: 30 },
  maxLines: 2,
  maxDuration: 6,
  minDuration: 0.5,
}

const THAI = /[฀-๿]/
// Above/below vowels, tone marks and other marks that attach to the previous consonant.
const THAI_COMBINING = /^[ัิ-ฺ็-๎]/
// Leading vowels (เ แ โ ใ ไ) that are written before the consonant they belong to.
const THAI_LEADING_VOWEL = /[เ-ไ]$/
// Following vowels and the repetition mark (ะ า ำ ๅ ๆ) can never start a syllable.
const THAI_NO_BREAK_BEFORE = /^[ะาำๅๆ]/
// An open syllable after a leading vowel (e.g. "แล้") whose final ว/ย/อ follows ("แล้ว").
const THAI_OPEN_SYLLABLE = /[เ-โ][ก-ฮ]{1,2}[ัิ-ฺ็-๎]*$/
const THAI_SEMIVOWEL_FINAL = /^[วยอ]/
const SENTENCE_END = /[.!?。…]["')\]]?$/

export const isThai = (text: string) => THAI.test(text)

/** Visible length, ignoring Thai combining marks that take no horizontal space. */
export function displayLength(text: string): number {
  let n = 0
  for (const ch of text) if (!THAI_COMBINING.test(ch)) n++
  return n
}

/** When a token starts: DTW-aligned time if whisper provided it, else its decoder timestamp. */
export const tokenStart = (t: Token) => t.dtw ?? t.start

interface Unit {
  text: string
  start: number
  end: number
}

/**
 * Groups tokens into units that must stay together: English words, and Thai
 * words as found by ICU's dictionary-based word segmenter.
 */
export function toUnits(tokens: Token[]): Unit[] {
  const units: Unit[] = []
  // A whitespace-only token (whisper often emits " " on its own) is not a word; it
  // becomes the leading space of the next token, so "เดี๋ยว", " ", "ๆ" reads as "เดี๋ยว ๆ".
  let space = ''
  for (const tok of tokens) {
    if (!tok.text) continue
    if (/^\s+$/.test(tok.text)) {
      space += tok.text
      continue
    }
    const text = space + tok.text
    space = ''
    const prev = units.at(-1)
    const startsWord = /^\s/.test(text)
    const attach =
      prev &&
      !startsWord &&
      // Latin word pieces and punctuation, Thai marks, and text after a leading vowel.
      (!isThai(text) || THAI_COMBINING.test(text) || THAI_LEADING_VOWEL.test(prev.text))
    if (attach) {
      prev.text += text
      prev.end = Math.max(prev.end, tok.end)
    } else {
      units.push({ text, start: tokenStart(tok), end: tok.end })
    }
  }
  return mergeUnsafeThaiBreaks(mergeInsideThaiWords(units))
}

/**
 * Spelling-independent Thai rules on top of the dictionary: whisper's typos
 * (e.g. "บำลุง", "สัปดาละ") make ICU split words like "แล้|ว" or "สัปด|า".
 * Merging only removes break opportunities, so it is always safe.
 */
function mergeUnsafeThaiBreaks(units: Unit[]): Unit[] {
  const out: Unit[] = []
  for (const u of units) {
    const prev = out.at(-1)
    const glue =
      prev &&
      // ๆ repeats the word before it, even when written after a space ("เดี๋ยว ๆ ๆ").
      (/^\s*ๆ/.test(u.text) ||
        (!/^\s/.test(u.text) &&
          (THAI_NO_BREAK_BEFORE.test(u.text) ||
            THAI_COMBINING.test(u.text) ||
            THAI_LEADING_VOWEL.test(prev.text) ||
            (THAI_OPEN_SYLLABLE.test(prev.text) && THAI_SEMIVOWEL_FINAL.test(u.text)))))
    if (glue) {
      prev.text += u.text
      prev.end = Math.max(prev.end, u.end)
    } else {
      out.push({ ...u })
    }
  }
  return out
}

/** Merges units whose boundary falls inside a Thai word (e.g. "สวัส" + "ดี"). */
function mergeInsideThaiWords(units: Unit[]): Unit[] {
  const full = units.map((u) => u.text).join('')
  if (!isThai(full) || typeof Intl.Segmenter !== 'function') return units

  const boundaries = new Set<number>()
  for (const s of new Intl.Segmenter('th', { granularity: 'word' }).segment(full)) {
    boundaries.add(s.index)
  }

  const out: Unit[] = []
  let offset = 0
  for (const u of units) {
    const prev = out.at(-1)
    if (prev && !boundaries.has(offset)) {
      prev.text += u.text
      prev.end = Math.max(prev.end, u.end)
    } else {
      out.push({ ...u })
    }
    offset += u.text.length
  }
  return out
}

const joinText = (units: Unit[]) => units.map((u) => u.text).join('').trim()

/** Breaks a cue's units into at most `maxLines` balanced lines. */
function wrap(units: Unit[], lineChars: number): string {
  const text = joinText(units)
  if (displayLength(text) <= lineChars || units.length < 2) return text

  // Choose the break that keeps both lines within the limit and most balanced,
  // preferring a phrase space when the text has them (Thai: "ไม่ / บาดผิว" is worse
  // than a slightly less balanced break at "ไม่บาดผิว / ไม่แสบ").
  const hasPhrases = units.some((u, i) => i > 0 && /^\s/.test(u.text))
  let best = -1
  let bestScore = Infinity
  for (let i = 1; i < units.length; i++) {
    const a = displayLength(joinText(units.slice(0, i)))
    const b = displayLength(joinText(units.slice(i)))
    const over = Math.max(0, a - lineChars) + Math.max(0, b - lineChars)
    const midPhrase = hasPhrases && !/^\s/.test(units[i].text) ? 10 : 0
    const score = over * 1000 + Math.abs(a - b) + midPhrase
    if (score < bestScore) {
      bestScore = score
      best = i
    }
  }
  return `${joinText(units.slice(0, best))}\n${joinText(units.slice(best))}`
}

// ---- Text helpers for editing (split, merge, re-wrap) ----

const lastChar = (s: string) => [...s].at(-1) ?? ''

/** Joins wrapped lines back into one line; Thai lines were broken without a space. */
export function flatten(text: string): string {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .reduce((acc, line) => {
      if (!acc) return line
      return acc + (isThai(lastChar(acc)) && isThai(line[0]) ? '' : ' ') + line
    }, '')
}

/** Splits plain text into unbreakable units using ICU word boundaries (Thai-aware). */
export function textUnits(text: string): Unit[] {
  const units: Unit[] = []
  let space = ''
  for (const s of new Intl.Segmenter('th', { granularity: 'word' }).segment(text)) {
    const prev = units.at(-1)
    if (/^\s+$/.test(s.segment)) {
      space += s.segment
    } else if (prev && !space && (!s.isWordLike || !isThai(s.segment[0]) || THAI_COMBINING.test(s.segment))) {
      // Punctuation and non-Thai pieces glued to the previous word stay with it.
      prev.text += s.segment
    } else {
      units.push({ text: space + s.segment, start: 0, end: 0 })
      space = ''
    }
  }
  return mergeUnsafeThaiBreaks(units)
}

const lineCharsFor = (text: string) => (isThai(text) ? LIMITS.th.lineChars : LIMITS.en.lineChars)

/** Re-wraps text into at most two balanced lines. */
export function rewrap(text: string): string {
  const flat = flatten(text)
  return wrap(textUnits(flat), lineCharsFor(flat))
}

/**
 * Splits text at the word boundary closest to `ratio` (0–1) of its length,
 * e.g. the playhead's position within the cue.
 */
export function splitText(text: string, ratio: number): [string, string] {
  const units = textUnits(flatten(text))
  if (units.length < 2) return [flatten(text), '']
  const total = displayLength(joinText(units))
  let best = 1
  let bestDiff = Infinity
  let acc = 0
  for (let i = 1; i < units.length; i++) {
    acc += displayLength(units[i - 1].text)
    const diff = Math.abs(acc / total - ratio)
    if (diff < bestDiff) {
      bestDiff = diff
      best = i
    }
  }
  return [rewrap(joinText(units.slice(0, best))), rewrap(joinText(units.slice(best)))]
}

/** Joins two cue texts, adding a space unless both sides are Thai. */
export function joinTexts(a: string, b: string): string {
  const left = flatten(a)
  const right = flatten(b)
  if (!left || !right) return rewrap(left || right)
  const sep = isThai(lastChar(left)) && isThai(right[0]) ? '' : ' '
  return rewrap(left + sep + right)
}

let nextId = 1
export const newCueId = () => nextId++

/** Converts whisper segments into timed subtitle cues. */
export function buildCues(segments: Segment[], options: BuildOptions = {}): Cue[] {
  const cues: Cue[] = []
  const wordsPerCue = options.wordsPerCue && options.wordsPerCue > 0 ? options.wordsPerCue : null

  for (const seg of segments) {
    const lineChars = isThai(seg.text) ? LIMITS.th.lineChars : LIMITS.en.lineChars
    const units = toUnits(seg.tokens)

    if (units.length === 0) {
      if (seg.text.trim()) {
        cues.push({ id: newCueId(), start: seg.start, end: seg.end, text: seg.text.trim() })
      }
      continue
    }

    const groups = wordsPerCue ? groupByWords(units, wordsPerCue) : groupByLength(units, lineChars)
    // DTW word times are steadier than whisper's segment timestamps (measured
    // ±0.07 s vs ±0.2–0.3 s), so prefer them for where speech starts.
    const aligned = seg.tokens.some((t) => t.dtw != null)

    groups.forEach((g, i) => {
      const text = wrap(g, lineChars)
      if (!text) return
      const last = i === groups.length - 1
      const start = i === 0 && !aligned ? seg.start : g[0].start
      // Short word-count captions run back to back so text never blinks off mid-sentence.
      const end = last ? seg.end : wordsPerCue ? groups[i + 1][0].start : g.at(-1)!.end
      cues.push({ id: newCueId(), start, end, text })
    })
  }

  return normalizeTimes(cues)
}

/**
 * Automatic mode: greedily packs units within the character and duration limits.
 * When a subtitle is full, it breaks at the last phrase boundary (a space — Thai
 * writes spaces between phrases, not words) if one is reasonably far in, rather
 * than splitting a phrase like "ไม่ | แสบ".
 */
function groupByLength(units: Unit[], lineChars: number): Unit[][] {
  const maxChars = lineChars * LIMITS.maxLines
  const groups: Unit[][] = []
  let group: Unit[] = []
  for (const unit of units) {
    if (group.length) {
      const chars = displayLength(joinText([...group, unit]))
      const duration = unit.end - group[0].start
      const prevText = group.at(-1)!.text.trim()
      const sentenceBreak = SENTENCE_END.test(prevText) && displayLength(joinText(group)) >= lineChars / 2
      if (sentenceBreak) {
        groups.push(group)
        group = []
      } else if (chars > maxChars || duration > LIMITS.maxDuration) {
        const k = lastPhraseStart(group, lineChars)
        if (k > 0 && !startsWithSpace(unit)) {
          groups.push(group.slice(0, k))
          group = group.slice(k)
        } else {
          groups.push(group)
          group = []
        }
      }
    }
    group.push(unit)
  }
  if (group.length) groups.push(group)
  return groups
}

const startsWithSpace = (u: Unit) => /^\s/.test(u.text)

/**
 * Index of the last unit that starts a phrase, if the text before it fills at least
 * 30% of a subtitle. (At 60%, a break before " สูตรนี้" at 35 of 60 characters was
 * refused and the subtitle split inside "อ่อน|โยน" — ICU's dictionary treats that
 * compound as two words, so only a phrase space reliably avoids such splits.)
 */
function lastPhraseStart(group: Unit[], lineChars: number): number {
  const minChars = lineChars * LIMITS.maxLines * 0.3
  for (let k = group.length - 1; k > 0; k--) {
    if (startsWithSpace(group[k]) && displayLength(joinText(group.slice(0, k))) >= minChars) return k
  }
  return -1
}

/**
 * Word-count mode: splits a segment's words into round(words / target) groups
 * whose sizes differ by at most one, so the average is as close to the target
 * as the segment allows (e.g. 10 words at 4 per subtitle → groups of 3, 3, 4).
 */
export function groupByWords<T>(units: T[], target: number): T[][] {
  const count = units.length
  const k = Math.max(1, Math.round(count / target))
  const base = Math.floor(count / k)
  const extra = count % k
  const groups: T[][] = []
  let at = 0
  for (let i = 0; i < k; i++) {
    // Spread the larger groups evenly rather than bunching them at the start.
    const size = base + (Math.floor(((i + 1) * extra) / k) - Math.floor((i * extra) / k))
    groups.push(units.slice(at, at + size))
    at += size
  }
  return groups.filter((g) => g.length > 0)
}

/** Sorts cues, removes overlaps and enforces a minimum on-screen time. */
export function normalizeTimes(cues: Cue[]): Cue[] {
  const out = [...cues].sort((a, b) => a.start - b.start)
  for (let i = 0; i < out.length; i++) {
    const c = out[i]
    const prev = out[i - 1]
    if (prev && c.start < prev.end) c.start = prev.end
    if (c.end - c.start < LIMITS.minDuration) {
      const next = out[i + 1]
      c.end = next ? Math.min(c.start + LIMITS.minDuration, Math.max(next.start, c.start + 0.1)) : c.start + LIMITS.minDuration
    }
    c.start = round3(c.start)
    c.end = round3(c.end)
  }
  return out
}

const round3 = (n: number) => Math.round(n * 1000) / 1000

/** Index of the cue showing at `time`, or -1. `cues` must be sorted. */
export function findActiveCue(cues: Cue[], time: number): number {
  let lo = 0
  let hi = cues.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (time < cues[mid].start) hi = mid - 1
    else if (time >= cues[mid].end) lo = mid + 1
    else return mid
  }
  return -1
}
