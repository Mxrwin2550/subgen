import {
  buildCues,
  findActiveCue,
  joinTexts,
  newCueId,
  relayout,
  rewrap,
  splitCue,
  type Cue,
  type Segment,
} from '../segment'
import { player } from './player.svelte'

const HISTORY_LIMIT = 200
/** Shortest cue the editor will create or allow. */
export const MIN_CUE = 0.1

const clone = (list: Cue[]) => list.map((c) => ({ ...c }))
const round3 = (n: number) => Math.round(n * 1000) / 1000

const LAYOUT_KEY = 'subgen.layout'

function readWordsPerCue(): number | null {
  try {
    const n = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '{}')?.wordsPerCue
    return typeof n === 'number' && n > 0 ? n : null
  } catch {
    return null
  }
}

/** The editable subtitle cues, with undo/redo. */
class CueStore {
  list = $state<Cue[]>([])
  /** Target average words per subtitle; null = automatic (by length). */
  wordsPerCue = $state<number | null>(readWordsPerCue())
  /** Bumped on every change to `list`, so exports know when they're stale. */
  version = $state(0)
  /** Cue whose details popover is open. */
  selectedId = $state<number | null>(null)
  /** Cue whose text is being edited inline. */
  editingId = $state<number | null>(null)

  private past = $state<Cue[][]>([])
  private future = $state<Cue[][]>([])

  canUndo = $derived(this.past.length > 0)
  canRedo = $derived(this.future.length > 0)

  /** Index of the cue under the playhead, or -1 between cues. */
  activeIndex = $derived(findActiveCue(this.list, player.currentTime))
  active = $derived(this.activeIndex >= 0 ? this.list[this.activeIndex] : null)

  load(segments: Segment[]) {
    this.list = buildCues(segments, { wordsPerCue: this.wordsPerCue })
    this.version++
    this.past = []
    this.future = []
    this.selectedId = null
    this.editingId = null
  }

  clear() {
    this.load([])
  }

  /**
   * Changes how many words each subtitle holds and regroups the lines. Works on
   * the current lines, so corrected text, added/deleted lines, splits and moved
   * times are kept. One undoable step.
   */
  setWordsPerCue(n: number | null) {
    this.wordsPerCue = n && n > 0 ? n : null
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify({ wordsPerCue: this.wordsPerCue }))
    } catch {
      // A convenience only; ignore storage failures.
    }
    if (!this.list.length) return
    const rebuilt = relayout(this.list, { wordsPerCue: this.wordsPerCue })
    this.commit((list) => {
      list.splice(0, list.length, ...rebuilt)
    })
    this.selectedId = null
    this.editingId = null
  }

  indexOf(id: number) {
    return this.list.findIndex((c) => c.id === id)
  }

  get(id: number): Cue | undefined {
    return this.list.find((c) => c.id === id)
  }

  /** Applies one undoable change to a copy of the list. */
  private commit(change: (list: Cue[]) => void) {
    const before = clone(this.list)
    const next = clone(this.list)
    change(next)
    next.sort((a, b) => a.start - b.start)
    this.past = [...this.past.slice(-(HISTORY_LIMIT - 1)), before]
    this.future = []
    this.list = next
    this.version++
  }

  undo() {
    const prev = this.past.at(-1)
    if (!prev) return
    this.future = [...this.future, clone(this.list)]
    this.past = this.past.slice(0, -1)
    this.list = prev
    this.version++
    this.dropStaleSelection()
  }

  redo() {
    const next = this.future.at(-1)
    if (!next) return
    this.past = [...this.past, clone(this.list)]
    this.future = this.future.slice(0, -1)
    this.list = next
    this.version++
    this.dropStaleSelection()
  }

  private dropStaleSelection() {
    if (this.selectedId !== null && !this.get(this.selectedId)) this.selectedId = null
    if (this.editingId !== null && !this.get(this.editingId)) this.editingId = null
  }

  setText(id: number, text: string) {
    const cleaned = rewrap(text)
    const cue = this.get(id)
    if (!cue || cue.text === cleaned) return
    this.commit((list) => {
      list.find((c) => c.id === id)!.text = cleaned
    })
  }

  /** Sets start and/or end. Callers validate; this only keeps start < end. */
  setTimes(id: number, start: number, end: number) {
    const cue = this.get(id)
    if (!cue) return
    start = round3(Math.max(0, start))
    end = round3(Math.max(start + MIN_CUE, end))
    if (cue.start === start && cue.end === end) return
    this.commit((list) => {
      const c = list.find((c) => c.id === id)!
      c.start = start
      c.end = end
    })
  }

  /** Merges a cue with the one after it. */
  mergeNext(id: number) {
    const i = this.indexOf(id)
    if (i < 0 || i >= this.list.length - 1) return
    this.commit((list) => {
      const [a, b] = [list[i], list[i + 1]]
      const words = a.words && b.words ? [...a.words, ...b.words] : undefined
      list[i] = { ...a, end: Math.max(a.end, b.end), text: joinTexts(a.text, b.text), words }
      list.splice(i + 1, 1)
    })
  }

  /**
   * Splits a line before each word index in `at` (see splitWords in segment.ts);
   * every piece gets its own timing. Returns the first piece's id (the same line).
   */
  split(id: number, at: number[]): number {
    const cue = this.get(id)
    if (!cue) return id
    const pieces = splitCue(cue, at)
    if (pieces.length < 2) return id
    this.commit((list) => {
      list.splice(list.findIndex((c) => c.id === id), 1, ...pieces)
    })
    return pieces[0].id
  }

  remove(id: number) {
    if (this.indexOf(id) < 0) return
    this.commit((list) => {
      list.splice(
        list.findIndex((c) => c.id === id),
        1,
      )
    })
    if (this.selectedId === id) this.selectedId = null
    if (this.editingId === id) this.editingId = null
  }

  /**
   * Inserts an empty line after `afterId`, or at the very beginning when it's null
   * (or unknown), filling the gap before the next line (up to 2 s). Returns its id.
   */
  insertLine(afterId: number | null, duration: number): number {
    const i = afterId === null ? -1 : this.indexOf(afterId)
    const prev = i >= 0 ? this.list[i] : undefined
    const next = this.list[i + 1]
    const start = prev ? prev.end : 0
    const room = next ? next.start - start : Infinity
    const end = Math.min(duration || Infinity, start + Math.min(2, room >= 0.5 ? room : 2))
    const id = newCueId()
    // An added line is a sentence of its own (negative ids never clash with segment indexes).
    const cue: Cue = { id, start: round3(start), end: round3(Math.max(end, start + MIN_CUE)), text: '', seg: -id }
    this.commit((list) => {
      list.splice(i + 1, 0, cue)
    })
    return id
  }
}

export const cues = new CueStore()
