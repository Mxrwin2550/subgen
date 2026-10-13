import { beforeEach, describe, expect, it } from 'vitest'
import { flatten, joinTexts, rewrap, splitWords, type Segment } from '../src/lib/segment'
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

  it('merges with the next line and undoes it', () => {
    const id = cues.list[0].id
    cues.mergeNext(id)
    expect(cues.list.map((c) => [c.start, c.end, c.text])[0]).toEqual([0, 4, 'first second'])
    cues.undo()
    expect(texts()).toEqual(['first', 'second', 'third'])
  })

  it('inserts at the very beginning when no line is given', () => {
    cues.load([segment(1.5, 3, 'first'), segment(3, 4, 'second')])
    const id = cues.insertLine(null, 10)
    expect(cues.list[0]).toMatchObject({ id, start: 0, end: 1.5, text: '' })
    expect(texts()).toEqual(['', 'first', 'second'])
    // Into an empty transcript too.
    cues.load([])
    cues.insertLine(null, 10)
    expect(cues.list.map((c) => [c.start, c.end])).toEqual([[0, 2]])
  })

  it('deletes and inserts after a line, clearing stale selection on undo', () => {
    const second = cues.list[1].id
    const newId = cues.insertLine(second, 10)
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

/** One segment with word-level tokens: [text, start] pairs, each word ending at the next start. */
function wordSegment(words: [string, number][], end: number): Segment {
  const tokens = words.map(([text, start], i) => ({ text, start, end: words[i + 1]?.[1] ?? end }))
  return { start: words[0][1], end, text: words.map((w) => w[0]).join(''), tokens }
}

describe('splitting a line', () => {
  const english = () =>
    wordSegment([[' We', 1], [' make', 1.4], [' subtitles', 1.9], [' every', 2.8], [' day.', 3.3]], 4)

  beforeEach(() => {
    cues.setWordsPerCue(null)
    cues.load([english()])
  })

  const rows = () => cues.list.map((c) => [c.text, c.start, c.end])

  it('offers only whole words as split points', () => {
    expect(splitWords(cues.list[0]).map((w) => w.text.trim())).toEqual(['We', 'make', 'subtitles', 'every', 'day.'])
    // Thai: dictionary word boundaries, never inside a word or syllable.
    cues.load([wordSegment([['สวัสดี', 0], ['ครับ', 0.6], ['วันนี้', 1], ['เรา', 1.5], ['จะ', 1.8], ['มา', 2], ['ทำ', 2.2], ['ซับ', 2.5]], 3)])
    expect(splitWords(cues.list[0]).map((w) => w.text)).toEqual(['สวัสดี', 'ครับ', 'วันนี้', 'เรา', 'จะ', 'มา', 'ทำ', 'ซับ'])
  })

  it('splits where the user chose, each piece starting when its first word is spoken', () => {
    const id = cues.list[0].id
    expect(cues.split(id, [2])).toBe(id)
    expect(rows()).toEqual([
      ['We make', 1, 1.9],
      ['subtitles every day.', 1.9, 4],
    ])
    cues.undo()
    expect(rows()).toEqual([['We make subtitles every day.', 1, 4]])
  })

  it('splits into one word per line', () => {
    const id = cues.list[0].id
    cues.split(id, [1, 2, 3, 4])
    expect(rows()).toEqual([
      ['We', 1, 1.4],
      ['make', 1.4, 1.9],
      ['subtitles', 1.9, 2.8],
      ['every', 2.8, 3.3],
      ['day.', 3.3, 4],
    ])
    // A piece can be split again, and pieces merge back.
    cues.mergeNext(cues.list[0].id)
    cues.split(cues.list[0].id, [1])
    expect(rows()[1]).toEqual(['make', 1.4, 1.9])
  })

  it('shares the time by text length after the text was edited', () => {
    const id = cues.list[0].id
    cues.setText(id, 'aaaa bbbb cccc')
    cues.split(id, [1, 2])
    expect(rows()).toEqual([
      ['aaaa', 1, 2],
      ['bbbb', 2, 3],
      ['cccc', 3, 4],
    ])
  })

  it('keeps every piece inside the line and at least 0.1 s long', () => {
    // Word times bunched past the end of a line whose end was moved earlier.
    const id = cues.list[0].id
    cues.setTimes(id, 1, 1.5)
    cues.split(id, [1, 2, 3, 4])
    for (const [, start, end] of rows()) expect((end as number) - (start as number)).toBeGreaterThanOrEqual(0.099)
    expect(rows().at(-1)![2]).toBe(1.5)
  })

  it('ignores split points at the edges', () => {
    const id = cues.list[0].id
    cues.split(id, [0, 5, 9])
    expect(cues.list).toHaveLength(1)
    expect(cues.canUndo).toBe(false)
  })
})

describe('changing words per subtitle keeps edits', () => {
  // Two spoken sentences, 6 and 4 words.
  const sentences = () => [
    wordSegment([[' One', 0], [' two', 0.5], [' three', 1], [' four', 1.5], [' five', 2], [' six.', 2.5]], 3),
    wordSegment([[' Seven', 4], [' eight', 4.5], [' nine', 5], [' ten.', 5.5]], 6),
  ]
  const all = () => cues.list.map((c) => c.text.replace(/\n/g, ' ')).join(' | ')
  const words = () => cues.list.map((c) => c.text.replace(/\n/g, ' ')).join(' ')

  beforeEach(() => {
    cues.setWordsPerCue(2)
    cues.load(sentences())
  })

  it('keeps corrected text through 2 → 10 → 1 → 2 words', () => {
    expect(all()).toBe('One two | three four | five six. | Seven eight | nine ten.')
    cues.setText(cues.list[1].id, 'THREE FOUR')
    for (const n of [10, 1, 2]) {
      cues.setWordsPerCue(n)
      expect(words()).toBe('One two THREE FOUR five six. Seven eight nine ten.')
    }
    cues.setWordsPerCue(10)
    // Words are regrouped only within their own sentence.
    expect(all()).toBe('One two THREE FOUR five six. | Seven eight nine ten.')
  })

  it('keeps deleted lines deleted and added lines added', () => {
    cues.remove(cues.list[3].id) // "Seven eight"
    const added = cues.insertLine(cues.list.at(-1)!.id, 10)
    cues.setText(added, 'Thanks for watching')
    cues.setWordsPerCue(1)
    expect(words()).toBe('One two three four five six. nine ten. Thanks for watching')
    cues.setWordsPerCue(10)
    expect(all()).toBe('One two three four five six. | nine ten. | Thanks for watching')
  })

  it('keeps a moved start time and the word timing of untouched lines', () => {
    cues.setTimes(cues.list[3].id, 3.6, 5) // "Seven eight" now starts earlier
    cues.setWordsPerCue(1)
    const seven = cues.list.find((c) => c.text === 'Seven')!
    const nine = cues.list.find((c) => c.text === 'nine')!
    expect(seven.start).toBe(3.6)
    expect(nine.start).toBe(5)
  })

  it('keeps an edit in English apart from its neighbour when regrouping', () => {
    cues.setText(cues.list[1].id, 'tree for') // typed without the leading space
    cues.setWordsPerCue(10)
    expect(all()).toBe('One two tree for five six. | Seven eight nine ten.')
  })

  it('changes nothing but the grouping when nothing was edited, and is one undo step', () => {
    const before = all()
    cues.setWordsPerCue(1)
    cues.setWordsPerCue(2)
    expect(all()).toBe(before)
    cues.undo()
    expect(cues.list).toHaveLength(10)
  })
})

describe('punctuation when splitting and regrouping', () => {
  it('keeps an opening bracket with its word and adds no stray spaces', () => {
    cues.setWordsPerCue(5)
    cues.load([wordSegment([['คน', 0], ['ส่วน', 0.3], ['ใหญ่', 0.6], ['คิด', 0.9], ['ว่า', 1.2]], 1.5)])
    cues.setText(cues.list[0].id, 'คนส่วนใหญ่คิดว่า [แก้แล้ว] (see this)')
    expect(splitWords(cues.list[0]).map((w) => w.text.trim())).toContain('[แก้')
    for (const n of [1, 5, 10]) cues.setWordsPerCue(n)
    expect(cues.list.map((c) => c.text.replace(/\n/g, ' ')).join(' ')).toBe('คนส่วนใหญ่คิดว่า [แก้แล้ว] (see this)')
  })
})

describe('timing after the text was edited', () => {
  const english = () =>
    wordSegment([[' We', 1], [' make', 1.4], [' subtitles', 1.9], [' every', 2.8], [' day.', 3.3]], 4)
  const starts = () => Object.fromEntries(splitWords(cues.list[0]).map((w) => [w.text.trim(), +w.start.toFixed(3)]))

  beforeEach(() => {
    cues.setWordsPerCue(null)
    cues.load([english()])
  })

  it('keeps the real time of every word that was not changed', () => {
    cues.setText(cues.list[0].id, 'We create subtitles every day.')
    expect(starts()).toMatchObject({ We: 1, subtitles: 1.9, every: 2.8, 'day.': 3.3 })
    // The retyped word sits between its neighbours.
    expect(starts().create).toBeGreaterThan(1)
    expect(starts().create).toBeLessThan(1.9)
  })

  it('places a typed-in word between the words around it', () => {
    cues.setText(cues.list[0].id, 'We make great subtitles every day.')
    const s = starts()
    expect(s).toMatchObject({ make: 1.4, subtitles: 1.9, every: 2.8 })
    expect(s.great).toBeGreaterThan(1.4)
    expect(s.great).toBeLessThan(1.9)
  })

  it('keeps a word on time when only a letter in it was corrected', () => {
    cues.setText(cues.list[0].id, 'We make subtittles evry day.')
    expect(starts()).toMatchObject({ subtittles: 1.9, evry: 2.8, 'day.': 3.3 })
  })

  it('keeps the time of a Thai word after a typo inside it is fixed', () => {
    cues.load([wordSegment([['ผิว', 1], ['หมอง', 1.2], ['เพราะ', 1.42], ['ว่า', 1.56], ['ทา', 1.66]], 2)])
    cues.setText(cues.list[0].id, 'ผิวหม่องเพราะว่าทา')
    expect(starts()).toMatchObject({ ผิว: 1, หม่อง: 1.2, เพราะ: 1.42, ว่า: 1.56, ทา: 1.66 })
  })

  it('uses the time of each character, not just of the whole word', () => {
    // "subtitles" was spoken as two tokens: " sub" at 1.9 s and "titles" at 2.3 s.
    const seg: Segment = {
      start: 1, end: 3, text: ' We sub titles',
      tokens: [
        { text: ' We', start: 1, end: 1.9 },
        { text: ' sub', start: 1.9, end: 2.3 },
        { text: 'titles', start: 2.3, end: 3 },
      ],
    }
    cues.load([seg])
    expect(splitWords(cues.list[0]).map((w) => w.text.trim())).toEqual(['We', 'subtitles'])
    // Deleting "sub": the word now starts where "titles" was said.
    cues.setText(cues.list[0].id, 'We titles')
    expect(starts().titles).toBe(2.3)
  })

  it('splits an edited line at the real time of the chosen word', () => {
    cues.setText(cues.list[0].id, 'We make great subtitles every day.')
    cues.split(cues.list[0].id, [3])
    expect(cues.list.map((c) => [c.text, c.start, c.end])).toEqual([
      ['We make great', 1, 1.9],
      ['subtitles every day.', 1.9, 4],
    ])
  })
})

describe('Modify tools', () => {
  const five = () => ['one', 'two', 'three', 'four', 'five'].map((t, i) => segment(i, i + 1, t))
  const id = (i: number) => cues.list[i].id
  const picked = () => cues.picked.map((p) => cues.get(p)!.text)
  const rows = () => cues.list.map((c) => [c.text, c.start, c.end])

  beforeEach(() => {
    cues.setWordsPerCue(null)
    cues.load(five())
  })

  describe('merge', () => {
    beforeEach(() => cues.startTool('merge'))

    it('extends to include the lines in between, and only trims at the ends', () => {
      cues.pick(id(1))
      cues.pick(id(3))
      expect(picked()).toEqual(['two', 'three', 'four'])
      cues.pick(id(2)) // inside the run: nothing changes
      expect(picked()).toEqual(['two', 'three', 'four'])
      cues.pick(id(3)) // last: taken off
      expect(picked()).toEqual(['two', 'three'])
      cues.pick(id(0)) // before: added
      expect(picked()).toEqual(['one', 'two', 'three'])
    })

    it('merges the picked lines into one, as one undo step', () => {
      cues.pick(id(1))
      cues.pick(id(3))
      cues.finishTool()
      expect(rows()).toEqual([
        ['one', 0, 1],
        ['two three four', 1, 4],
        ['five', 4, 5],
      ])
      expect(cues.tool).toBeNull()
      expect(cues.get(cues.selectedId!)!.text).toBe('two three four')
      cues.undo()
      expect(cues.list).toHaveLength(5)
    })

    it('starts from the selected line and needs at least two lines', () => {
      cues.cancelTool()
      cues.selectedId = id(2)
      cues.startTool('merge')
      expect(picked()).toEqual(['three'])
      expect(cues.canFinish).toBe(false)
      cues.finishTool()
      expect(cues.list).toHaveLength(5)
      expect(cues.canUndo).toBe(false)
    })

    it('picks the run dragged over, in either direction', () => {
      cues.pickRange(3, 1, [], true)
      expect(picked()).toEqual(['two', 'three', 'four'])
    })

    it('refuses lines that are not next to each other', () => {
      expect(cues.mergeLines([id(0), id(2)])).toBeNull()
      expect(cues.list).toHaveLength(5)
    })
  })

  describe('split', () => {
    beforeEach(() => {
      cues.load([wordSegment([[' We', 1], [' make', 1.4], [' subtitles', 1.9], [' every', 2.8], [' day.', 3.3]], 4)])
      cues.startTool('split')
    })

    it('picks only one line, and splits it where chosen', () => {
      cues.pick(id(0))
      expect(cues.canFinish).toBe(false) // no split point yet
      cues.toggleSplitAt(3)
      cues.toggleSplitAt(1)
      expect(cues.splitAt).toEqual([1, 3])
      cues.toggleSplitAt(1) // off again
      cues.toggleSplitAt(2)
      cues.finishTool()
      expect(rows()).toEqual([
        ['We make', 1, 1.9],
        ['subtitles', 1.9, 2.8],
        ['every day.', 2.8, 4],
      ])
    })

    it('can split before every word, and picking another line starts over', () => {
      cues.load([...five(), wordSegment([[' We', 6], [' make', 6.4], [' it.', 6.9]], 7.5)])
      cues.startTool('split')
      cues.pick(id(0))
      cues.toggleSplitAt(1)
      cues.pick(id(5))
      expect(cues.picked).toEqual([id(5)])
      expect(cues.splitAt).toEqual([])
      cues.chooseSplitMode('all', 3)
      expect(cues.splitAt).toEqual([1, 2])
      cues.finishTool()
      expect(cues.list.slice(5).map((c) => c.text)).toEqual(['We', 'make', 'it.'])
    })

    it('keeps word timing when merged lines are split again', () => {
      cues.cancelTool()
      cues.split(id(0), [1, 2, 3, 4])
      cues.startTool('merge')
      for (const c of [...cues.list]) cues.pick(c.id)
      cues.finishTool()
      expect(cues.list.map((c) => c.text)).toEqual(['We make subtitles every day.'])
      cues.split(id(0), [2])
      expect(cues.list.map((c) => [c.start, c.end])).toEqual([[1, 1.9], [1.9, 4]])
    })
  })

  describe('remove', () => {
    it('starts with nothing picked, even when a line is selected', () => {
      cues.selectedId = id(1)
      cues.startTool('remove')
      expect(cues.picked).toEqual([])
    })

    it('picks by dragging: a run is added, or taken off when the drag starts on a picked line', () => {
      cues.startTool('remove')
      cues.pick(id(0))
      cues.pickRange(2, 4, [...cues.picked], true)
      expect(picked()).toEqual(['one', 'three', 'four', 'five'])
      cues.pickRange(3, 4, [...cues.picked], false)
      expect(picked()).toEqual(['one', 'three'])
    })

    it('removes any picked lines (not only adjacent ones) in one undo step', () => {
      cues.startTool('remove')
      cues.pick(id(0))
      cues.pick(id(2))
      cues.pick(id(4))
      cues.pick(id(2)) // picked twice: taken off
      cues.pick(id(3))
      cues.finishTool()
      expect(cues.list.map((c) => c.text)).toEqual(['two', 'three'])
      cues.undo()
      expect(cues.list).toHaveLength(5)
    })
  })

  describe('add lines', () => {
    it('adds empty lines with no length at the beginning', () => {
      const ids = cues.appendLines(2, 'start')
      expect(cues.list.slice(0, 3).map((c) => [c.id, c.text, c.start, c.end])).toEqual([
        [ids[0], '', 0, 0],
        [ids[1], '', 0, 0],
        [id(2), 'one', 0, 1],
      ])
    })

    it('adds them at the end, after the last line, as one undo step', () => {
      cues.appendLines(3, 'end')
      expect(cues.list.slice(5).map((c) => [c.text, c.start, c.end])).toEqual([
        ['', 5, 5],
        ['', 5, 5],
        ['', 5, 5],
      ])
      cues.undo()
      expect(cues.list).toHaveLength(5)
    })

    it('lets a new line get times later, its end following a later start', () => {
      const [added] = cues.appendLines(1, 'end')
      cues.setTimes(added, 6, 6)
      expect(cues.get(added)).toMatchObject({ start: 6, end: 6.1 })
      cues.setText(added, 'Thanks for watching')
      cues.setWordsPerCue(1)
      expect(cues.list.slice(-3).map((c) => c.text)).toEqual(['Thanks', 'for', 'watching'])
    })
  })

  describe('reset changes', () => {
    it('brings back the original transcription, and Undo takes the reset back', () => {
      expect(cues.canReset).toBe(false)
      cues.setText(id(0), 'changed')
      cues.startTool('remove')
      cues.pick(id(1))
      cues.finishTool()
      cues.appendLines(2, 'end')
      expect(cues.canReset).toBe(true)
      cues.resetToOriginal()
      expect(cues.list.map((c) => c.text)).toEqual(['one', 'two', 'three', 'four', 'five'])
      cues.undo()
      expect(cues.list.map((c) => c.text)).toEqual(['changed', 'three', 'four', 'five', '', ''])
    })
  })
})
