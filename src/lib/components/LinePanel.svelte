<script lang="ts">
  import { cues, MIN_CUE } from '../stores/cues.svelte'
  import { player } from '../stores/player.svelte'
  import TimeField from './TimeField.svelte'

  // The selected line's timing tools, in their own small panel so the transcript
  // list never shifts. Blank until a line is clicked; clicking elsewhere clears it.
  const index = $derived(cues.selectedId === null ? -1 : cues.indexOf(cues.selectedId))
  const cue = $derived(index >= 0 ? cues.list[index] : null)
  const prev = $derived(index > 0 ? cues.list[index - 1] : undefined)
  const next = $derived(index >= 0 ? cues.list[index + 1] : undefined)

  const duration = $derived(player.duration || Infinity)
  const looping = $derived(!!cue && !!player.loop && player.loop.start === cue.start && player.loop.end === cue.end)

  const warnings = $derived(
    cue
      ? ([
          cue.end - cue.start < MIN_CUE ? 'No length yet — set its start and end' : null,
          prev && prev.end > cue.start ? 'Overlaps the previous line' : null,
          next && next.start < cue.end ? 'Overlaps the next line' : null,
        ].filter(Boolean) as string[])
      : [],
  )

  // A start after the end moves the end along (new lines start with no length).
  const validateStart = (t: number) =>
    t < 0 ? 'Must be 0 or later' : t > duration - MIN_CUE + 0.001 ? 'Past the end of the video' : null
  const validateEnd = (t: number) =>
    cue && t < cue.start + MIN_CUE ? 'Must be after the start' : t > duration + 0.001 ? 'Past the end of the video' : null

  function setStart(t: number) {
    if (!cue) return
    const start = Math.max(0, t)
    const end = Math.max(cue.end, start + MIN_CUE)
    cues.setTimes(cue.id, start, end)
    if (looping) player.loop = { start, end }
  }

  function setEnd(t: number) {
    if (!cue) return
    const end = Math.max(cue.start + MIN_CUE, Math.min(t, duration))
    cues.setTimes(cue.id, cue.start, end)
    if (looping) player.loop = { start: cue.start, end }
  }

  /** Shortcut for Modify → Merge lines with just this line and the next. */
  function mergeNext() {
    if (!cue || !next) return
    if (looping) player.stopLoop()
    cues.mergeNext(cue.id)
  }

  function togglePlay() {
    if (!cue) return
    if (looping) player.stopLoop()
    else player.playLoop(cue.start, cue.end)
  }

  function stamp(s: number) {
    const m = Math.floor(s / 60)
    return `${String(m).padStart(2, '0')}:${(s % 60).toFixed(1).padStart(4, '0')}`
  }
</script>

<section class="line-panel panel" aria-label="Selected line">
  {#if cue}
    <header>
      <span class="when">{stamp(cue.start)}</span>
      <span class="words">{cue.text.replace(/\n/g, ' ') || 'Empty line'}</span>
      <span class="length" title="Length of this line">{(cue.end - cue.start).toFixed(2)} s</span>
    </header>

    <div class="controls">
      <TimeField label="Start" value={cue.start} validate={validateStart} onchange={setStart} onnudge={(d) => setStart(cue.start + d)} />
      <TimeField label="End" value={cue.end} validate={validateEnd} onchange={setEnd} onnudge={(d) => setEnd(cue.end + d)} />
      <div class="buttons">
      <button class="btn small primary play" class:on={looping} onclick={togglePlay}>
        {#if looping}
          <svg width="10" height="10" viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="3" width="10" height="10" rx="1.5" fill="currentColor" /></svg>
          Stop
        {:else}
          <svg width="10" height="10" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5v11l9-5.5z" fill="currentColor" /></svg>
          Play this line
        {/if}
      </button>
      <button
        class="btn small merge"
        disabled={!next}
        title={next ? 'Join this line with the one after it' : 'This is the last line'}
        onclick={mergeNext}
      >
        <svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2.5 8h11M8 1.8v4M5.8 3.9 8 6.1l2.2-2.2M8 14.2v-4M5.8 12.1 8 9.9l2.2 2.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        Merge with next
      </button>
      </div>
      {#if warnings.length}
        <p class="warn">{warnings.join(' · ')}</p>
      {/if}
    </div>
  {:else}
    <p class="blank">
      {cues.tool ? 'Pick lines in the transcript, then confirm above' : 'Click a line to adjust its timing'}
    </p>
  {/if}
</section>

<style>
  /* Rows with matching edges: the line (its length on the right), Start on the
     left and End on the right, any warning, then Play and Merge with next. */
  .line-panel {
    display: grid;
    align-content: center;
    gap: 10px;
    /* Same height whether empty or filled, so the transcript above never jumps. */
    min-height: 136px;
    padding: 12px 14px;
  }

  header {
    display: flex;
    align-items: baseline;
    gap: 10px;
    min-width: 0;
  }

  .when {
    flex: none;
    font-family: var(--font-mono);
    font-size: 11.5px;
    color: var(--accent-text);
  }

  .words {
    flex: 1;
    min-width: 0;
    font-weight: 500;
    line-height: 1.5;
  }

  .length {
    flex: none;
    padding: 1px 8px;
    border-radius: 999px;
    background: var(--surface-hover);
    color: var(--text-2);
    font-size: 11.5px;
    font-variant-numeric: tabular-nums;
  }

  .controls {
    display: grid;
    grid-template-columns: auto auto;
    justify-content: space-between;
    gap: 10px 16px;
  }

  /* Play and Merge with next share the bottom row, equal widths. */
  .buttons {
    display: grid;
    grid-template-columns: 1fr 1fr;
    grid-column: 1 / -1;
    order: 1;
    gap: 8px;
  }

  .buttons .btn {
    justify-content: center;
    height: 30px;
  }

  .play.on {
    background: #c2410c;
    box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.25);
  }

  .warn {
    grid-column: 1 / -1;
    margin: 0;
    color: #c27c0e;
    font-size: 12px;
  }

  .blank {
    margin: 0;
    color: var(--text-3);
    text-align: center;
  }
</style>
