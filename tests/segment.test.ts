import { describe, expect, it } from 'vitest'
import {
  buildCues,
  displayLength,
  findActiveCue,
  groupByWords,
  LIMITS,
  normalizeTimes,
  toUnits,
  type Cue,
  type Segment,
} from '../src/lib/segment'

/** Builds a segment whose tokens are spread evenly over [start, end]. */
function seg(pieces: string[], start: number, end: number): Segment {
  const step = (end - start) / pieces.length
  return {
    start,
    end,
    text: pieces.join(''),
    tokens: pieces.map((text, i) => ({ text, start: start + i * step, end: start + (i + 1) * step })),
  }
}

const words = (s: string) => s.split(/(?=\s)/) // keep leading spaces like whisper tokens

const thaiWordBoundaries = (text: string) =>
  new Set([...new Intl.Segmenter('th', { granularity: 'word' }).segment(text)].map((s) => s.index))

describe('English', () => {
  it('keeps a short segment as one cue with the segment times', () => {
    const cues = buildCues([seg(words(' Hello everyone.'), 1.2, 2.8)])
    expect(cues).toHaveLength(1)
    expect(cues[0]).toMatchObject({ start: 1.2, end: 2.8, text: 'Hello everyone.' })
  })

  it('splits a long segment into ≤2-line cues without cutting words', () => {
    const sentence =
      ' Today we are going to look at how subtitles are made from a video file, and why the timing of each line matters so much for viewers who read along.'
    const input = seg(words(sentence), 0, 14)
    const cues = buildCues([input])

    expect(cues.length).toBeGreaterThan(1)
    const inputWords = new Set(sentence.trim().split(/\s+/))
    for (const c of cues) {
      const lines = c.text.split('\n')
      expect(lines.length).toBeLessThanOrEqual(LIMITS.maxLines)
      for (const line of lines) {
        expect(displayLength(line)).toBeLessThanOrEqual(LIMITS.en.lineChars)
        for (const w of line.split(/\s+/)) expect(inputWords.has(w)).toBe(true)
      }
      expect(c.end - c.start).toBeLessThanOrEqual(LIMITS.maxDuration + 0.01)
    }
    // Nothing lost or duplicated.
    expect(cues.map((c) => c.text.replace(/\n/g, ' ')).join(' ')).toBe(sentence.trim())
  })

  it('attaches word pieces and punctuation to their word', () => {
    const units = toUnits(seg([' Cap', 'Cut', ',', ' please', '.'], 0, 2).tokens)
    expect(units.map((u) => u.text)).toEqual([' CapCut,', ' please.'])
  })

  it('prefers to break after a sentence ends', () => {
    const cues = buildCues([
      seg(words(' This is the first full sentence here. And this is the second one that follows.'), 0, 5.5),
    ])
    expect(cues[0].text.replace(/\n/g, ' ')).toBe('This is the first full sentence here.')
  })
})

describe('Thai', () => {
  // Whisper-like pieces: splits inside words, a token starting with a combining
  // vowel (ั), and a leading vowel (เ) as its own token.
  const pieces = [
    'ส', 'วั', 'ส', 'ดี', 'ครับ', 'วัน', 'นี้', 'เรา', 'จะ', 'มา', 'ทำ', 'ซับ', 'ไต', 'เ', 'ติ้ล',
    'กัน', 'นะ', 'ครับ', 'โดย', 'ใช้', 'โปร', 'แกรม', 'ที่', 'ทำงาน', 'แบบ', 'ออฟ', 'ไลน์',
    'ทั้งหมด', 'บน', 'เครื่อง', 'ของ', 'เรา', 'เอง',
  ]
  const full = pieces.join('')

  it('never breaks inside a Thai word, before a combining mark, or after a leading vowel', () => {
    const cues = buildCues([seg(pieces, 0, 10)])
    expect(cues.length).toBeGreaterThan(1)

    const boundaries = thaiWordBoundaries(full)
    let offset = 0
    for (const c of cues) {
      const lines = c.text.split('\n')
      expect(lines.length).toBeLessThanOrEqual(LIMITS.maxLines)
      for (const line of lines) {
        expect(boundaries.has(offset)).toBe(true)
        expect(line).not.toMatch(/^[ัิ-ฺ็-๎]/)
        expect(line).not.toMatch(/[เ-ไ]$/)
        expect(displayLength(line)).toBeLessThanOrEqual(LIMITS.th.lineChars)
        offset += line.length
      }
    }
    expect(cues.map((c) => c.text.replace(/\n/g, '')).join('')).toBe(full)
  })

  it('keeps misspelled words whole where the dictionary fails (real whisper output)', () => {
    // Large-v3-turbo tokens from a real Thai clip; "บำลุง" and "สัปดาละ" are whisper typos.
    const a = ['เป', '็', 'น', 'เห', 'ม', 'ื', 'อน', 'ด', 'ี', 'ท', 'อ', 'ค', 'ผ', 'ิ', 'ว', 'แล', '้', 'วก', '็', 'บ', 'ำ', 'ล', 'ุ', 'ง', 'ใ', 'น', 'ต', 'ั', 'ว', 'เด', 'ี', 'ย', 'ว', 'เลย']
    const b = ['จ', 'ิ', '้', 'ม', 'เ', 'น', 'ี่', 'ย', 'แต', '่', 'ก', 'ล', '้', 'า', 'ไป', 'ข', 'ั', 'ด', 'ด', 'ว', 'น', 'ๆ', 'แ', 'ค', '่', 'ส', 'ั', 'ป', 'ด', 'า', 'ล', 'ะ', ' 2', '-', '3', ' ', 'คร', 'ั้', 'ง', 'อ', '่', 'ะ', 'ห', 'ร', 'ู', 'เร', 'ื่', 'อง', 'เลย']
    const ua = toUnits(seg(a, 24.42, 26.88).tokens).map((u) => u.text)
    const ub = toUnits(seg(b, 29.92, 33.7).tokens).map((u) => u.text)
    expect(ua.some((u) => u.startsWith('แล้ว'))).toBe(true)
    expect(ub.some((u) => u.includes('สัปดา'))).toBe(true)
    for (const u of [...ua, ...ub]) expect(u.trim()).not.toMatch(/^[ะาำๅๆ]/)

    for (const c of buildCues([seg(a, 24.42, 26.88), seg(b, 29.92, 33.7)])) {
      expect(c.text).not.toContain('แล้\n')
      expect(c.text).not.toContain('สัปด\n')
    }
  })

  it('breaks at phrase spaces (as Thonburian writes them) instead of mid-phrase', () => {
    // Real Thonburian output: phrases separated by spaces, e.g. "ไม่บาดผิว ไม่แสบ".
    const text = 'สูตรนี้ทำออกมาให้ผัดซิลผิวได้อ่อนโยน ไม่บาดผิว ไม่แสบ เป็นเหมือน Detox ผิว แล้วก็บำรุงในตัวเดียวเลย'
    const pieces = [...new Intl.Segmenter('th', { granularity: 'word' }).segment(text)].map((s) => s.segment)
    const cues = buildCues([seg(pieces, 0, 8)])
    const strip = (s: string) => s.replace(/\s+/g, '')
    expect(cues.map((c) => strip(c.text)).join('')).toBe(strip(text))
    expect(cues.length).toBeGreaterThan(1)

    // Positions (in the whitespace-free text) that are followed by a space in the original.
    const phraseEnds = new Set<number>()
    let n = 0
    for (const ch of text) {
      if (/\s/.test(ch)) phraseEnds.add(n)
      else n++
    }
    let at = 0
    for (const c of cues.slice(0, -1)) {
      at += strip(c.text).length
      expect(phraseEnds.has(at), `cue "${c.text}" should end where a phrase ends`).toBe(true)
    }
    // Two-line cues also wrap at a phrase space when one keeps the lines reasonably balanced.
    at = 0
    for (const c of cues) {
      const [first, second] = c.text.split('\n')
      if (second !== undefined && Math.abs(displayLength(first) - displayLength(second)) < 20) {
        expect(phraseEnds.has(at + strip(first).length), `"${first} / ${second}" should wrap at a space`).toBe(true)
      }
      at += strip(c.text).length
    }
  })

  it('breaks a long subtitle at a phrase space rather than inside "อ่อนโยน"', () => {
    // Real Test.mp4 text; the subtitle used to end "…ได้อ่อน" with the next starting "โยน…".
    const text = 'ไม่ต้องไปสปาดเป็นแพง แค่ใช้ตัวนี้เลย Moras สูตรนี้ทำออกมาให้ผัดซิลผิวได้อ่อนโยน ไม่บาดผิว ไม่แสบ'
    const pieces = [...new Intl.Segmenter('th', { granularity: 'word' }).segment(text)].map((s) => s.segment)
    const cues = buildCues([seg(pieces, 17.6, 25)])
    expect(cues.length).toBeGreaterThan(1)
    expect(cues.some((c) => c.text.replace(/\s+/g, '').includes('อ่อนโยน'))).toBe(true)
    expect(cues.every((c) => !/^โยน/.test(c.text.trim()))).toBe(true)
  })

  it('keeps ๆ with the word before it, even after a space', () => {
    // Real IMG_8505 tokens: "เฮ้ย เดี๋ยว ๆ ๆ ๆ ใจ…" — 4-word mode once started a subtitle with "ๆ".
    // Both ways whisper writes it: " ๆ" as one token, and " " then "ๆ" as two.
    for (const pieces of [
      ['เฮ', '้', 'ย', ' เด', 'ี', '๋', 'ยว', ' ๆ', ' ๆ', ' ๆ', ' ใจ', 'เง', 'ิน', 'ประชาชน'],
      ['เฮ', '้', 'ย', ' ', 'เด', 'ี', '๋', 'ยว', ' ', 'ๆ', ' ', 'ๆ', ' ', 'ๆ', ' ', 'ใจ', 'เง', 'ิน'],
    ]) {
      const units = toUnits(seg(pieces, 0, 3).tokens).map((u) => u.text)
      expect(units).toContain(' เดี๋ยว ๆ ๆ ๆ')
      expect(units.every((u) => u.trim().length > 0), 'no space-only units').toBe(true)
      for (const n of [1, 2, 3, 4]) {
        for (const c of buildCues([seg(pieces, 0, 3)], { wordsPerCue: n })) {
          expect(c.text.trim(), `${n} words: "${c.text}"`).not.toMatch(/^ๆ/)
        }
      }
    }
  })

  it('merges syllable tokens into whole words', () => {
    const units = toUnits(seg(['ส', 'วั', 'ส', 'ดี', 'ครับ'], 0, 1).tokens)
    expect(units.map((u) => u.text)).toEqual(['สวัสดี', 'ครับ'])
  })

  it('does not count combining marks toward line length', () => {
    expect(displayLength('ที่')).toBe(1)
    expect(displayLength('สวัสดี')).toBe(4)
  })
})

describe('words per subtitle', () => {
  it('splits evenly so the average matches the target', () => {
    const sizes = (n: number, target: number) => groupByWords([...Array(n).keys()], target).map((g) => g.length)
    expect(sizes(12, 4)).toEqual([4, 4, 4])
    expect(sizes(10, 4)).toEqual([3, 3, 4])
    expect(sizes(14, 4)).toEqual([3, 4, 3, 4])
    for (const [n, target] of [[10, 4], [13, 4], [7, 3], [25, 6], [3, 4], [1, 5], [9, 1]] as const) {
      const s = sizes(n, target)
      expect(s.reduce((a, b) => a + b, 0), `${n}/${target} keeps every word`).toBe(n)
      expect(Math.max(...s) - Math.min(...s), `${n}/${target} balanced`).toBeLessThanOrEqual(1)
      expect(s.length).toBe(Math.max(1, Math.round(n / target)))
    }
  })

  it('builds English cues of about N words, back to back, keeping every word', () => {
    const sentence = ' Today we are going to look at how subtitles are made from a video file and why timing matters.'
    const input = seg(words(sentence), 0, 9)
    const cues = buildCues([input], { wordsPerCue: 4 })
    const counts = cues.map((c) => c.text.split(/\s+/).length)
    const avg = counts.reduce((a, b) => a + b, 0) / counts.length
    expect(Math.abs(avg - 4)).toBeLessThan(0.5)
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1)
    expect(cues.map((c) => c.text.replace(/\n/g, ' ')).join(' ')).toBe(sentence.trim())
    for (let i = 1; i < cues.length; i++) expect(cues[i].start).toBe(cues[i - 1].end) // no gaps
    expect(cues[0].start).toBe(0)
    expect(cues.at(-1)!.end).toBe(9)
  })

  it('counts Thai words by dictionary word, never splitting inside one', () => {
    const pieces = ['ส', 'วั', 'ส', 'ดี', 'ครับ', 'วัน', 'นี้', 'เรา', 'จะ', 'มา', 'ทำ', 'ซับ', 'ไต', 'เ', 'ติ้ล', 'กัน']
    const full = pieces.join('')
    const cues = buildCues([seg(pieces, 0, 6)], { wordsPerCue: 3 })
    expect(cues.map((c) => c.text).join('')).toBe(full)
    const boundaries = thaiWordBoundaries(full)
    let offset = 0
    for (const c of cues) {
      expect(boundaries.has(offset)).toBe(true)
      offset += c.text.length
    }
    expect(cues.length).toBeGreaterThanOrEqual(3)
  })

  it('uses DTW word times when whisper provides them', () => {
    const s: Segment = {
      start: 0,
      end: 4,
      text: ' one two three four',
      tokens: [
        { text: ' one', start: 0, end: 1, dtw: 0.1 },
        { text: ' two', start: 1, end: 2, dtw: 1.4 },
        { text: ' three', start: 2, end: 3, dtw: 2.2 },
        { text: ' four', start: 3, end: 4, dtw: 3.3 },
      ],
    }
    const cues = buildCues([s], { wordsPerCue: 1 })
    // Even the first cue follows DTW rather than the less reliable segment start.
    expect(cues.map((c) => c.start)).toEqual([0.1, 1.4, 2.2, 3.3])
    expect(cues.at(-1)!.end).toBe(4)
  })

  it('Auto (null) keeps the length-based behaviour', () => {
    const input = seg(words(' Hello everyone, welcome back to the channel.'), 0, 3)
    expect(buildCues([input], { wordsPerCue: null })).toHaveLength(1)
  })
})

describe('timing', () => {
  const cue = (id: number, start: number, end: number): Cue => ({ id, start, end, text: `c${id}` })

  it('removes overlaps and enforces a minimum duration', () => {
    const out = normalizeTimes([cue(2, 1.9, 3), cue(1, 0, 2), cue(3, 5, 5)])
    expect(out.map((c) => c.id)).toEqual([1, 2, 3])
    expect(out[1].start).toBe(2)
    expect(out[2].end - out[2].start).toBeCloseTo(LIMITS.minDuration)
  })

  it('rounds to milliseconds', () => {
    const [c] = normalizeTimes([cue(1, 1.23456, 2.98765)])
    expect(c).toMatchObject({ start: 1.235, end: 2.988 })
  })

  it('finds the active cue, including gaps and edges', () => {
    const list = [cue(1, 0, 2), cue(2, 2, 4), cue(3, 6, 8)]
    expect(findActiveCue(list, 0)).toBe(0)
    expect(findActiveCue(list, 1.999)).toBe(0)
    expect(findActiveCue(list, 2)).toBe(1)
    expect(findActiveCue(list, 5)).toBe(-1)
    expect(findActiveCue(list, 7)).toBe(2)
    expect(findActiveCue(list, 8)).toBe(-1)
    expect(findActiveCue([], 1)).toBe(-1)
  })
})
