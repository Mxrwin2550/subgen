import { beforeEach, describe, expect, it } from 'vitest'
import { flatten, joinTexts, rewrap, splitText, type Segment } from '../src/lib/segment'
import { cues } from '../src/lib/stores/cues.svelte'

describe('text helpers', () => {
  it('flattens wrapped lines, without inserting spaces into Thai', () => {
    expect(flatten('Hello everyone\nwelcome back')).toBe('Hello everyone welcome back')
    expect(flatten('สวัสดีครับวันนี้\nเราจะมาทำซับ')).toBe('สวัสดีครับวันนี้เราจะมาทำซับ')
  })

  it('re-wraps long text into two balanced lines', () => {
    const out = rewrap('This line is much too long to fit on a single subtitle line on screen')
    const lines = out.split('\n')
    expect(lines).toHaveLength(2)
    expect(Math.abs(lines[0].length - lines[1].length)).toBeLessThan(12)
  })

  it('splits at the word boundary nearest the ratio', () => {
    expect(splitText('one two three four', 0.5)).toEqual(['one two', 'three four'])
    expect(splitText('one two three four', 0.1)).toEqual(['one', 'two three four'])
    expect(splitText('single', 0.5)).toEqual(['single', ''])
  })

  it('splits Thai only between words', () => {
    const [a, b] = splitText('สวัสดีครับวันนี้เราจะมาทำซับไตเติ้ลกัน', 0.5)
    const words = new Set(
      [...new Intl.Segmenter('th', { granularity: 'word' }).segment('สวัสดีครับวันนี้เราจะมาทำซับไตเติ้ลกัน')].map((s) => s.index),
    )
    expect(a + b).toBe('สวัสดีครับวันนี้เราจะมาทำซับไตเติ้ลกัน')
    expect(words.has(a.length)).toBe(true)
  })

  it('joins with a space except between Thai words', () => {
    expect(joinTexts('Hello', 'world.')).toBe('Hello world.')
    expect(joinTexts('สวัสดี', 'ครับ')).toBe('สวัสดีครับ')
    expect(joinTexts('ใช้', 'CapCut')).toBe('ใช้ CapCut')
    expect(joinTexts('', 'only')).toBe('only')
  })
})

const segment = (start: number, end: number, text: string): Segment => ({
  start,
  end,
  text,
  tokens: [{ text: ' ' + text, start, end }],
})

describe('cue store editing with undo/redo', () => {
  beforeEach(() => {
    cues.load([segment(0, 2, 'first'), segment(2, 4, 'second'), segment(5, 7, 'third')])
  })

  const texts = () => cues.list.map((c) => c.text)

  it('edits text and undoes/redoes it', () => {
    const id = cues.list[0].id
    cues.setText(id, 'changed')
    expect(texts()).toEqual(['changed', 'second', 'third'])
    expect(cues.canUndo).toBe(true)
    cues.undo()
    expect(texts()).toEqual(['first', 'second', 'third'])
    cues.redo()
    expect(texts()).toEqual(['changed', 'second', 'third'])
  })

  it('does not record no-op edits', () => {
    cues.setText(cues.list[0].id, 'first')
    cues.setTimes(cues.list[0].id, 0, 2)
    expect(cues.canUndo).toBe(false)
  })

  it('keeps start < end and rounds to ms when setting times', () => {
    const id = cues.list[1].id
    cues.setTimes(id, 2.12345, 1)
    const c = cues.get(id)!
    expect(c.start).toBe(2.123)
    expect(c.end).toBeGreaterThan(c.start)
  })

  it('re-sorts when a start time moves past another cue', () => {
    const id = cues.list[0].id
    cues.setTimes(id, 4.2, 4.8)
    expect(texts()).toEqual(['second', 'first', 'third'])
  })

  it('splits at a time and merges back', () => {
    cues.load([{ start: 0, end: 4, text: 'one two three four', tokens: [] }])
    const id = cues.list[0].id
    cues.split(id, 2)
    expect(cues.list.map((c) => [c.start, c.end, c.text])).toEqual([
      [0, 2, 'one two'],
      [2, 4, 'three four'],
    ])
    cues.mergeNext(id)
    expect(cues.list.map((c) => [c.start, c.end, c.text])).toEqual([[0, 4, 'one two three four']])
    cues.undo()
    cues.undo()
    expect(cues.list).toHaveLength(1)
    expect(cues.canUndo).toBe(false)
  })

  it('ignores a split outside the cue', () => {
    cues.split(cues.list[0].id, 3)
    expect(cues.list).toHaveLength(3)
    expect(cues.canUndo).toBe(false)
  })

  it('deletes and inserts, clearing stale selection on undo', () => {
    const second = cues.list[1].id
    const newId = cues.insertAfter(second, 10)!
    expect(cues.list.map((c) => [c.start, c.end, c.text])[2]).toEqual([4, 5, ''])
    cues.selectedId = newId
    cues.undo()
    expect(cues.selectedId).toBeNull()
    cues.remove(second)
    expect(texts()).toEqual(['first', 'third'])
    cues.undo()
    expect(texts()).toEqual(['first', 'second', 'third'])
  })

  it('a new edit clears the redo stack', () => {
    cues.setText(cues.list[0].id, 'a')
    cues.undo()
    cues.setText(cues.list[1].id, 'b')
    expect(cues.canRedo).toBe(false)
  })
})
