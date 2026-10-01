import {
  buildCues,
  findActiveCue,
  joinTexts,
  newCueId,
  rewrap,
  splitText,
  type Cue,
  type Segment,
} from '../segment'
import { player } from './player.svelte'

const HISTORY_LIMIT = 200
/** Shortest cue the editor will create or allow. */
export const MIN_CUE = 0.1

const clone = (list: Cue[]) => list.map((c) => ({ ...c }))
const round3 = (n: number) => Math.round(n * 1000) / 1000

const LAYOUT_KEY = 'subtly.layout'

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
  /** The transcription the cues were built from, for re-splitting. */
  private source: Segment[] = []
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
    this.source = segments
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
   * Changes how many words each subtitle holds and re-splits the transcript.
   * This rebuilds the lines from the original transcription, so it's one
   * undoable step (text edits made before it can be restored with Undo).
   */
  setWordsPerCue(n: number | null) {
    this.wordsPerCue = n && n > 0 ? n : null
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify({ wordsPerCue: this.wordsPerCue }))
    } catch {
      // A convenience only; ignore storage failures.
    }
    if (!this.source.length) return
    const rebuilt = buildCues(this.source, { wordsPerCue: this.wordsPerCue })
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

  /** Splits a cue at `time`, dividing its text at the nearest word boundary. */
  split(id: number, time: number) {
    const cue = this.get(id)
    if (!cue || time <= cue.start + MIN_CUE || time >= cue.end - MIN_CUE) return
    const [a, b] = splitText(cue.text, (time - cue.start) / (cue.end - cue.start))
    const at = round3(time)
    this.commit((list) => {
      const i = list.findIndex((c) => c.id === id)
      const second: Cue = { id: newCueId(), start: at, end: cue.end, text: b }
      list[i] = { ...list[i], end: at, text: a }
      list.splice(i + 1, 0, second)
    })
  }

  /** Merges a cue with the one after it. */
  mergeNext(id: number) {
    const i = this.indexOf(id)
    if (i < 0 || i >= this.list.length - 1) return
    this.commit((list) => {
      const [a, b] = [list[i], list[i + 1]]
      list[i] = { ...a, end: Math.max(a.end, b.end), text: joinTexts(a.text, b.text) }
      list.splice(i + 1, 1)
    })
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

  /** Inserts an empty cue after `id`, filling the gap before the next cue. Returns its id. */
  insertAfter(id: number, duration: number): number | null {
    const i = this.indexOf(id)
    if (i < 0) return null
    const cur = this.list[i]
    const next = this.list[i + 1]
    const start = cur.end
    const room = next ? next.start - start : Infinity
    const end = Math.min(duration || Infinity, start + Math.min(2, room >= 0.5 ? room : 2))
    const cue: Cue = { id: newCueId(), start: round3(start), end: round3(Math.max(end, start + MIN_CUE)), text: '' }
    this.commit((list) => {
      list.splice(i + 1, 0, cue)
    })
    return cue.id
  }
}

export const cues = new CueStore()
