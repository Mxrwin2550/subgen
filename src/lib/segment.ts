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
  /**
   * The transcription's words with their spoken start times, so a split puts each
   * piece where its first word is said. Ignored once the text no longer matches.
   */
  words?: Word[]
  /**
   * The spoken sentence (transcription segment) the line came from. Changing the
   * words per subtitle regroups words only within a sentence. Added lines get a
   * sentence of their own (a negative number).
   */
  seg?: number
}

/** A word (unit that is never split) with the time it is spoken. */
export interface Word {
  text: string
  start: number
  end: number
  /** When each non-space character of `text` is spoken (from whisper's token times). */
  chars?: number[]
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

type Unit = Word

/** Appends `u` to `prev` (text, end and per-character times). */
function append(prev: Unit, u: Pick<Unit, 'text' | 'end' | 'chars'>) {
  prev.text += u.text
  prev.end = Math.max(prev.end, u.end)
  if (prev.chars && u.chars) prev.chars = [...prev.chars, ...u.chars]
  else delete prev.chars
}

/**
 * Times for each non-space character of a token: its letters are spread evenly
 * from the token's start to the next token's, and a Thai mark (tone, vowel above
 * or below) shares the time of the letter it sits on.
 */
function charTimes(text: string, from: number, to: number): number[] {
  const chars = [...text.replace(/\s+/g, '')]
  const letters = chars.filter((c) => !THAI_COMBINING.test(c)).length || 1
  const step = Math.max(0, to - from) / letters
  const times: number[] = []
  let k = 0
  for (const c of chars) {
    if (THAI_COMBINING.test(c) && times.length) times.push(times.at(-1)!)
    else times.push(from + step * k++)
  }
  return times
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
  const spoken = tokens.filter((t) => t.text)
  spoken.forEach((tok, i) => {
    if (/^\s+$/.test(tok.text)) {
      space += tok.text
      return
    }
    const next = spoken.slice(i + 1).find((t) => !/^\s+$/.test(t.text))
    const chars = charTimes(tok.text, tokenStart(tok), next ? tokenStart(next) : tok.end)
    const text = space + tok.text
    space = ''
    const prev = units.at(-1)
    const startsWord = /^\s/.test(text)
    const attach =
      prev &&
      !startsWord &&
      // Latin word pieces and punctuation, Thai marks, and text after a leading vowel.
      (!isThai(text) || THAI_COMBINING.test(text) || THAI_LEADING_VOWEL.test(prev.text))
    if (attach) append(prev, { text, end: tok.end, chars })
    else units.push({ text, start: tokenStart(tok), end: tok.end, chars })
  })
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
    if (glue) append(prev, u)
    else out.push({ ...u })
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
    if (prev && !boundaries.has(offset)) append(prev, u)
    else out.push({ ...u })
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
  // An opening bracket or quote belongs to the word after it ("[แก้ไข]", "(see").
  for (let i = units.length - 2; i >= 0; i--) {
    if (/^\s*[([{"“‘«]+$/.test(units[i].text)) {
      units[i + 1] = { ...units[i + 1], text: units[i].text + units[i + 1].text.trimStart() }
      units.splice(i, 1)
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


/** Joins two cue texts, adding a space unless both sides are Thai. */
export function joinTexts(a: string, b: string): string {
  const left = flatten(a)
  const right = flatten(b)
  if (!left || !right) return rewrap(left || right)
  const sep = isThai(lastChar(left)) && isThai(right[0]) ? '' : ' '
  return rewrap(left + sep + right)
}

const squash = (s: string) => s.replace(/\s+/g, '')

/** The cue's words with their times, if the text still matches the transcription. */
function timedWords(cue: Cue): Word[] | null {
  const w = cue.words
  return w?.length && squash(w.map((u) => u.text).join('')) === squash(cue.text) ? w : null
}

/**
 * The original transcription's characters (no spaces) and when each is spoken.
 * Words saved before per-character times existed get evenly spread times.
 */
function spokenChars(words: Word[]): { chars: string[]; times: number[] } {
  const chars: string[] = []
  const times: number[] = []
  words.forEach((w, i) => {
    const own = [...squash(w.text)]
    const t = w.chars?.length === own.length ? w.chars : charTimes(w.text, w.start, words[i + 1]?.start ?? w.end)
    chars.push(...own)
    times.push(...t)
  })
  return { chars, times }
}

/**
 * Lines the edited characters `b` up with the original ones `a` (longest common
 * subsequence): for each character of `b`, the index of the same character in `a`,
 * or -1 if it was typed in. A lone matching letter inside retyped text is a
 * coincidence, not the same sound, so only runs of two or more count.
 */
function matchChars(a: string[], b: string[]): number[] {
  const n = a.length
  const m = b.length
  const match = new Array<number>(m).fill(-1)
  if (!n || !m || n * m > 4_000_000) return match
  const w = m + 1
  const lcs = new Uint16Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] = a[i] === b[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1])
    }
  }
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[i] === b[j]) match[j++] = i++
    else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) i++
    else j++
  }
  if (n === 1 || m === 1) return match
  return match.map((i, j) => (i >= 0 && (match[j - 1] === i - 1 || match[j + 1] === i + 1) ? i : -1))
}

/**
 * The cue's words, each with the time it is spoken, inside the cue's start and end
 * (so moved times stick). Unedited words keep whisper's times, down to the
 * character; after an edit, every character that is still there keeps its time
 * and only typed-in text is placed between its neighbours, by letters (Thai marks
 * take no time). Lines without any word times are shared out by letters.
 */
function wordsInCue(cue: Cue): Word[] {
  const exact = timedWords(cue)
  const words: Word[] = exact ?? textUnits(flatten(cue.text))
  if (!words.length) return []
  const typed = words.flatMap((w) => [...squash(w.text)])

  // Known times: matched characters, never earlier than the one before.
  const known: (number | null)[] = new Array(typed.length).fill(null)
  const original = cue.words?.length ? spokenChars(cue.words) : null
  const match = !original ? [] : exact ? typed.map((_, j) => j) : matchChars(original.chars, typed)
  let last = cue.start
  const clamp = (t: number) => Math.min(Math.max(t, last), cue.end)
  match.forEach((i, j) => {
    if (i < 0) return
    last = clamp(original!.times[i])
    known[j] = last
  })

  // Fill in the rest between the nearest known times, by letters.
  const pos: number[] = []
  let total = 0
  for (const c of typed) {
    pos.push(total)
    if (!THAI_COMBINING.test(c)) total++
  }
  const times = known.slice() as number[]
  for (let j = 0; j < typed.length; ) {
    if (known[j] !== null) {
      j++
      continue
    }
    let k = j
    while (k < typed.length && known[k] === null) k++
    let [p0, t0] = j > 0 ? [pos[j - 1] + 1, times[j - 1]] : [0, cue.start]
    const [p1, t1] = k < typed.length ? [pos[k], known[k]!] : [total, cue.end]
    if (original) {
      // Text typed in place of original characters is said when those were: start
      // where the replaced characters started, not just after the letter before.
      const iL = j > 0 ? match[j - 1] : -1
      const iR = k < typed.length ? match[k] : original.chars.length
      if (iR - iL > 1) {
        p0 = pos[j]
        t0 = Math.min(Math.max(original.times[iL + 1], t0), t1)
      }
    }
    for (let x = j; x < k; x++) times[x] = t0 + ((t1 - t0) * (pos[x] - p0)) / Math.max(1, p1 - p0)
    j = k
  }

  let at = 0
  const out = words.map((w) => {
    const n = [...squash(w.text)].length
    const chars = times.slice(at, at + n)
    at += n
    return { text: w.text, start: chars[0] ?? cue.start, end: cue.end, chars }
  })
  out[0].start = cue.start
  out.forEach((w, i) => (w.end = out[i + 1]?.start ?? cue.end))
  return out
}

/**
 * The places a cue can be split: its words (Thai via ICU word boundaries, others at
 * spaces), never inside a word, each with the time it is spoken. Splitting before
 * `words[k]` for k ≥ 1 is allowed.
 */
export function splitWords(cue: Cue): Word[] {
  return wordsInCue(cue)
}

/** Shortest piece a split creates. */
const MIN_PIECE = 0.1

/**
 * Splits a cue before each word index in `at` (see splitWords). Each piece starts
 * when its first word is spoken (see wordsInCue). The first piece keeps the cue's id.
 */
export function splitCue(cue: Cue, at: number[]): Cue[] {
  const words = wordsInCue(cue)
  const cuts = [...new Set(at)].filter((k) => k > 0 && k < words.length).sort((a, b) => a - b)
  if (!cuts.length) return [cue]

  const span = cue.end - cue.start
  const bounds = [cue.start]
  cuts.forEach((k, i) => {
    // Keep every piece at least MIN_PIECE long and inside the cue.
    const lo = bounds[i] + MIN_PIECE
    const hi = cue.end - MIN_PIECE * (cuts.length - i)
    bounds.push(lo <= hi ? Math.min(Math.max(words[k].start, lo), hi) : cue.start + (span * (i + 1)) / (cuts.length + 1))
  })
  bounds.push(cue.end)

  const edges = [0, ...cuts, words.length]
  return edges.slice(0, -1).map((from, i) => {
    const part = words.slice(from, edges[i + 1])
    return {
      id: i === 0 ? cue.id : newCueId(),
      start: round3(bounds[i]),
      end: round3(bounds[i + 1]),
      text: wrap(part, lineCharsFor(joinText(part))),
      seg: cue.seg,
      words: part.map((w) => ({ ...w })),
    }
  })
}

let nextId = 1
export const newCueId = () => nextId++

/** Converts whisper segments into timed subtitle cues. */
export function buildCues(segments: Segment[], options: BuildOptions = {}): Cue[] {
  const cues: Cue[] = []
  segments.forEach((seg, n) => {
    const units = toUnits(seg.tokens)
    if (units.length === 0) {
      if (seg.text.trim()) {
        cues.push({ id: newCueId(), start: seg.start, end: seg.end, text: seg.text.trim(), seg: n })
      }
      return
    }
    // DTW word times are steadier than whisper's segment timestamps (measured
    // ±0.07 s vs ±0.2–0.3 s), so prefer them for where speech starts.
    const aligned = seg.tokens.some((t) => t.dtw != null)
    cues.push(...layoutSentence(units, aligned ? units[0].start : seg.start, seg.end, n, options))
  })
  return normalizeTimes(cues)
}

/** Lays out one spoken sentence's words as subtitle cues running from `start` to `end`. */
function layoutSentence(units: Word[], start: number, end: number, seg: number | undefined, options: BuildOptions): Cue[] {
  const wordsPerCue = options.wordsPerCue && options.wordsPerCue > 0 ? options.wordsPerCue : null
  const lineChars = lineCharsFor(joinText(units))
  const groups = wordsPerCue ? groupByWords(units, wordsPerCue) : groupByLength(units, lineChars)
  const cues: Cue[] = []
  groups.forEach((g, i) => {
    const text = wrap(g, lineChars)
    if (!text) return
    const last = i === groups.length - 1
    // Short word-count captions run back to back so text never blinks off mid-sentence.
    const cueEnd = last ? end : wordsPerCue ? groups[i + 1][0].start : g.at(-1)!.end
    cues.push({ id: newCueId(), start: i === 0 ? start : g[0].start, end: cueEnd, text, words: g.map((u) => ({ ...u })), seg })
  })
  return cues
}

/**
 * Re-groups the current (possibly edited) cues for a new words-per-subtitle
 * setting. Corrected text, deleted and added lines, splits, merges and moved
 * times all carry over; words are only regrouped within the same spoken sentence.
 */
export function relayout(cues: Cue[], options: BuildOptions = {}): Cue[] {
  const out: Cue[] = []
  let run: Cue[] = []
  const flush = () => {
    if (!run.length) return
    const words: Word[] = []
    for (const cue of run) {
      const own = wordsInCue(cue)
      const prev = words.at(-1)
      // An edited line lost its leading space: joined back to the line before, it
      // needs one, except Thai to Thai. (Unedited words still carry their own.)
      const edited = !timedWords(cue)
      if (edited && prev && own.length && !/^\s/.test(own[0].text) && !(isThai(lastChar(prev.text)) && isThai(own[0].text[0]))) {
        own[0] = { ...own[0], text: ' ' + own[0].text }
      }
      words.push(...own)
    }
    if (words.length) {
      words[0] = { ...words[0], text: words[0].text.trimStart() }
      out.push(...layoutSentence(words, run[0].start, run.at(-1)!.end, run[0].seg, options))
    } else {
      out.push(...run.map((c) => ({ ...c })))
    }
    run = []
  }
  for (const cue of [...cues].sort((a, b) => a.start - b.start)) {
    // Added lines (no sentence) and empty lines stay lines of their own.
    const joins = run.length > 0 && cue.seg !== undefined && cue.seg === run[0].seg && cue.text.trim() !== ''
    if (!joins) flush()
    run.push(cue)
    if (cue.seg === undefined || !cue.text.trim()) flush()
  }
  flush()
  return normalizeTimes(out)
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
