import { describe, expect, it } from 'vitest'
import { formatSrtTime, formatTime, parseTime, toSrt } from '../src/lib/srt'

describe('formatSrtTime', () => {
  it('formats HH:MM:SS,mmm', () => {
    expect(formatSrtTime(0)).toBe('00:00:00,000')
    expect(formatSrtTime(3.2)).toBe('00:00:03,200')
    expect(formatSrtTime(83.456)).toBe('00:01:23,456')
    expect(formatSrtTime(3723.004)).toBe('01:02:03,004')
  })

  it('rounds to the nearest millisecond, carrying into seconds and minutes', () => {
    expect(formatSrtTime(59.9995)).toBe('00:01:00,000')
    expect(formatSrtTime(59.9994)).toBe('00:00:59,999')
    expect(formatSrtTime(0.1 + 0.2)).toBe('00:00:00,300')
    expect(formatSrtTime(3599.9999)).toBe('01:00:00,000')
  })

  it('clamps negatives to zero', () => {
    expect(formatSrtTime(-1)).toBe('00:00:00,000')
  })
})

describe('formatTime / parseTime', () => {
  it('formats mm:ss.mmm', () => {
    expect(formatTime(5.8)).toBe('00:05.800')
    expect(formatTime(72.05)).toBe('01:12.050')
    expect(formatTime(59.9995)).toBe('01:00.000')
    expect(formatTime(3725.5)).toBe('1:02:05.500')
  })

  it('parses the formats people type', () => {
    expect(parseTime('00:05.800')).toBeCloseTo(5.8)
    expect(parseTime('1:12.05')).toBeCloseTo(72.05)
    expect(parseTime('12.5')).toBeCloseTo(12.5)
    expect(parseTime('75')).toBe(75)
    expect(parseTime('00:01:23,456')).toBeCloseTo(83.456)
    expect(parseTime(' 02:03 ')).toBe(123)
  })

  it('rejects invalid input', () => {
    for (const bad of ['', 'abc', '1:75', '1:2:3:4', '00:05.8000', '-3', '1:60:00']) {
      expect(parseTime(bad), bad).toBeNull()
    }
  })

  it('round-trips', () => {
    for (const t of [0, 0.001, 9.999, 61.5, 299.999]) expect(parseTime(formatTime(t))).toBeCloseTo(t, 3)
  })
})

describe('toSrt', () => {
  it('numbers cues, sorts them, keeps two-line text and uses CRLF', () => {
    const srt = toSrt([
      { id: 2, start: 3.5, end: 5, text: 'สวัสดีครับ' },
      { id: 1, start: 0, end: 2.25, text: 'Hello everyone\nwelcome back' },
    ])
    expect(srt).toBe(
      '1\r\n00:00:00,000 --> 00:00:02,250\r\nHello everyone\r\nwelcome back\r\n\r\n' +
        '2\r\n00:00:03,500 --> 00:00:05,000\r\nสวัสดีครับ\r\n',
    )
  })

  it('skips empty cues without leaving gaps in numbering', () => {
    const srt = toSrt([
      { id: 1, start: 0, end: 1, text: 'one' },
      { id: 2, start: 1, end: 2, text: '   ' },
      { id: 3, start: 2, end: 3, text: 'three' },
    ])
    expect(srt).toContain('2\r\n00:00:02,000 --> 00:00:03,000\r\nthree')
    expect(srt).not.toContain('3\r\n')
  })

  it('returns an empty string for no cues', () => {
    expect(toSrt([])).toBe('')
  })
})
