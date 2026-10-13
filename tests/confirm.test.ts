import { beforeEach, describe, expect, it } from 'vitest'
import type { Segment } from '../src/lib/segment'
import { cues } from '../src/lib/stores/cues.svelte'
import { exporter } from '../src/lib/stores/export.svelte'

const segment = (start: number, end: number, text: string): Segment => ({
  start,
  end,
  text,
  tokens: [{ text: ' ' + text, start, end }],
})

describe('Confirm before saving', () => {
  beforeEach(() => {
    cues.load([segment(0, 2, 'first'), segment(2, 4, 'second')])
    exporter.reset()
    // What confirm() records once the export file is written.
    exporter.confirmedVersion = cues.version
  })

  it('is cancelled by any change, and stays cancelled after undo', () => {
    expect(exporter.confirmed).toBe(true)
    cues.setText(cues.list[0].id, 'changed')
    expect(exporter.confirmed).toBe(false)
    cues.undo()
    expect(exporter.confirmed).toBe(false)
  })

  it('is cancelled by timing changes and the Modify tools too', () => {
    cues.setTimes(cues.list[0].id, 0.5, 2)
    expect(exporter.confirmed).toBe(false)
    exporter.confirmedVersion = cues.version
    cues.startTool('remove')
    expect(exporter.confirmed).toBe(true) // picking alone changes nothing
    cues.pick(cues.list[1].id)
    cues.finishTool()
    expect(exporter.confirmed).toBe(false)
  })

  it('is not cancelled by just selecting a line', () => {
    cues.selectedId = cues.list[1].id
    expect(exporter.confirmed).toBe(true)
  })
})
