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
    this.merging = null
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
    this.merging = null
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
    if (this.merging) this.merging = this.merging.filter((id) => this.get(id))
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
    this.mergeLines([id, this.list[i + 1].id])
  }

  /**
   * Merges a run of adjacent lines into the first of them, as one undoable step.
   * The words keep their spoken times (see wordsInCue in segment.ts). Returns the
   * merged line's id, or null if the lines aren't two or more adjacent ones.
   */
  mergeLines(ids: number[]): number | null {
    const idx = [...new Set(ids.map((id) => this.indexOf(id)))].filter((i) => i >= 0).sort((a, b) => a - b)
    if (idx.length < 2 || idx.at(-1)! - idx[0] !== idx.length - 1) return null
    const from = idx[0]
    const firstId = this.list[from].id
    this.commit((list) => {
      const run = list.slice(from, from + idx.length)
      const words = run.flatMap((c) => c.words ?? [])
      list.splice(from, run.length, {
        ...run[0],
        end: Math.max(...run.map((c) => c.end)),
        text: run.slice(1).reduce((text, c) => joinTexts(text, c.text), run[0].text),
        words: words.length ? words : undefined,
      })
    })
    if (this.selectedId !== null && !this.get(this.selectedId)) this.selectedId = firstId
    return firstId
  }

  /** Lines picked with the Merge button (always adjacent), or null when not picking. */
  merging = $state<number[] | null>(null)

  /** Starts picking lines to merge, beginning with the selected line if there is one. */
  startMerge() {
    const sel = this.selectedId !== null && this.get(this.selectedId) ? this.selectedId : null
    this.editingId = null
    this.selectedId = null
    this.merging = sel === null ? [] : [sel]
  }

  cancelMerge() {
    this.merging = null
  }

  /**
   * Adds or removes a line while picking, keeping the pick one run of adjacent lines:
   * a line outside the run extends it (with the lines in between), the first or
   * last line of the run is taken off, and a line inside it changes nothing.
   */
  pickForMerge(id: number) {
    if (this.merging === null) return
    const i = this.indexOf(id)
    if (i < 0) return
    const picked = this.merging.map((p) => this.indexOf(p)).filter((k) => k >= 0)
    if (!picked.length) {
      this.merging = [id]
      return
    }
    let lo = Math.min(...picked)
    let hi = Math.max(...picked)
    if (i < lo) lo = i
    else if (i > hi) hi = i
    else if (i === lo) lo++
    else if (i === hi) hi--
    else return
    this.merging = lo > hi ? [] : this.list.slice(lo, hi + 1).map((c) => c.id)
  }

  /** Merges the picked lines (two or more) and leaves picking. Returns the merged id. */
  finishMerge(): number | null {
    const ids = this.merging ?? []
    this.merging = null
    const merged = this.mergeLines(ids)
    if (merged !== null) this.selectedId = merged
    return merged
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
