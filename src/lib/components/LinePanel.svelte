<script lang="ts">
  import { splitWords } from '../segment'
  import { cues, MIN_CUE } from '../stores/cues.svelte'
  import { player } from '../stores/player.svelte'
  import TimeField from './TimeField.svelte'

  // The selected line's timing tools, in their own small panel so the transcript
  // list never shifts. Blank until a line is clicked; clicking elsewhere clears it.
  const index = $derived(cues.selectedId === null ? -1 : cues.indexOf(cues.selectedId))
  const cue = $derived(index >= 0 ? cues.list[index] : null)
  const prev = $derived(index > 0 ? cues.list[index - 1] : undefined)
  const next = $derived(index >= 0 ? cues.list[index + 1] : undefined)

  // Whole words only: a line is never split inside a word (Thai uses word boundaries).
  const words = $derived(cue ? splitWords(cue) : [])

  const duration = $derived(player.duration || Infinity)
  const looping = $derived(!!cue && !!player.loop && player.loop.start === cue.start && player.loop.end === cue.end)

  const warnings = $derived(
    cue
      ? ([
          prev && prev.end > cue.start ? 'Overlaps the previous line' : null,
          next && next.start < cue.end ? 'Overlaps the next line' : null,
        ].filter(Boolean) as string[])
      : [],
  )

  const validateStart = (t: number) =>
    t < 0 ? 'Must be 0 or later' : cue && t > cue.end - MIN_CUE ? 'Must be before the end' : null
  const validateEnd = (t: number) =>
    cue && t < cue.start + MIN_CUE ? 'Must be after the start' : t > duration + 0.001 ? 'Past the end of the video' : null

  function setStart(t: number) {
    if (!cue) return
    const start = Math.min(Math.max(0, t), cue.end - MIN_CUE)
    cues.setTimes(cue.id, start, cue.end)
    if (looping) player.loop = { start, end: cue.end }
  }

  function setEnd(t: number) {
    if (!cue) return
    const end = Math.max(cue.start + MIN_CUE, Math.min(t, duration))
    cues.setTimes(cue.id, cue.start, end)
    if (looping) player.loop = { start: cue.start, end }
  }

  /** Splits before each word index in `at`; the first piece stays selected. */
  function split(at: number[]) {
    if (!cue) return
    if (looping) player.stopLoop()
    cues.selectedId = cues.split(cue.id, at)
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

<section class="line-panel panel" class:filled={!!cue} aria-label="Selected line">
  {#if cue}
    <header>
      <span class="when">{stamp(cue.start)}</span>
      {#if words.length > 1}
        <span class="words" title="Click between two words to split the line there">
          {#each words as w, k}
            {#if k > 0}
              <button
                class="cut"
                class:space={/^\s/.test(w.text)}
                aria-label="Split before “{w.text.trim()}”"
                onclick={() => split([k])}
              ></button>
            {/if}<span class="word">{w.text.trim()}</span>
          {/each}
        </span>
      {:else}
        <span class="words">{cue.text.replace(/\n/g, ' ') || 'Empty line'}</span>
      {/if}
    </header>

    <div class="times">
      <TimeField label="Start" value={cue.start} validate={validateStart} onchange={setStart} onnudge={(d) => setStart(cue.start + d)} />
      <TimeField label="End" value={cue.end} validate={validateEnd} onchange={setEnd} onnudge={(d) => setEnd(cue.end + d)} />
    </div>

    <div class="foot">
      <span class="meta">
        {(cue.end - cue.start).toFixed(2)} s
        {#each warnings as w}
          <span class="warn">· {w}</span>
        {/each}
      </span>
      <div class="spacer"></div>
      <button class="btn small" class:on={looping} onclick={togglePlay}>
        {#if looping}
          <svg width="10" height="10" viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="3" width="10" height="10" rx="1.5" fill="currentColor" /></svg>
          Stop
        {:else}
          <svg width="10" height="10" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5v11l9-5.5z" fill="currentColor" /></svg>
          Play this line
        {/if}
      </button>
      <button
        class="btn small"
        disabled={words.length < 2}
        title="Put every word on its own line"
        onclick={() => split(words.map((_, k) => k).slice(1))}
      >Split into words</button>
      <button class="btn small" disabled={!next} onclick={() => cues.mergeNext(cue.id)}>Merge with next</button>
    </div>
  {:else}
    <p class="blank">
      {cues.merging ? 'Picking lines to merge — press Merge above when done' : 'Click a line to adjust its timing'}
    </p>
  {/if}
</section>

<style>
  .line-panel {
    display: grid;
    align-content: start;
    gap: 8px;
    /* Same height whether empty or filled, so the transcript above never jumps. */
    min-height: 136px;
    padding: 10px 12px;
  }

  header {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-width: 0;
  }

  .when {
    font-family: var(--font-mono);
    font-size: 11.5px;
    color: var(--accent-text);
  }

  .words {
    flex: 1;
    min-width: 0;
    font-weight: 500;
    line-height: 1.6;
  }

  /* A split point between two words: a faint mark that turns into an orange
     "cut here" bar on hover. Wider where the text has a space. */
  .cut {
    display: inline-block;
    width: 7px;
    height: 1.25em;
    margin: 0 1px;
    padding: 0;
    border: 0;
    border-radius: 2px;
    vertical-align: -0.25em;
    background: linear-gradient(var(--border), var(--border)) center / 1px 60% no-repeat;
    cursor: pointer;
  }

  .cut.space {
    width: 11px;
  }

  .cut:hover,
  .cut:focus-visible {
    background: linear-gradient(var(--accent), var(--accent)) center / 2px 100% no-repeat, var(--accent-soft);
    outline: none;
  }

  .times {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 14px;
  }

  .foot {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
  }

  .meta {
    font-size: 12px;
    color: var(--text-2);
  }

  .warn {
    color: #c27c0e;
  }

  .spacer {
    flex: 1;
  }

  .line-panel:has(.blank) {
    align-content: center;
  }

  .blank {
    margin: 0;
    color: var(--text-3);
    text-align: center;
  }

  :global(.btn.small) {
    height: 26px;
    padding: 0 9px;
    font-size: 12px;
  }

  .btn.on {
    background: var(--accent);
    border-color: transparent;
    color: var(--on-accent);
  }
  /* With a line selected the panel turns orange (white text, white buttons with
     orange text), so it stands apart from the white transcript above it. */
  .line-panel.filled {
    --on-orange-soft: rgba(255, 255, 255, 0.85);
    --deep-orange: #c2410c;
    --accent-text: #ffffff;
    --text-2: var(--on-orange-soft);
    --border: rgba(255, 255, 255, 0.4);
    border-color: transparent;
    background: var(--accent-gradient);
    color: #ffffff;
    box-shadow: 0 1px 2px rgba(234, 88, 12, 0.3), 0 6px 18px rgba(249, 115, 22, 0.28);
  }

  .line-panel.filled .when {
    font-weight: 600;
  }

  .line-panel.filled .warn {
    color: #fef3c7;
    font-weight: 500;
  }

  .line-panel.filled .cut:hover,
  .line-panel.filled .cut:focus-visible {
    background: linear-gradient(#ffffff, #ffffff) center / 2px 100% no-repeat, rgba(255, 255, 255, 0.22);
  }

  .line-panel.filled :global(.btn) {
    border-color: transparent;
    background: #ffffff;
    color: var(--deep-orange);
    font-weight: 500;
  }

  .line-panel.filled :global(.btn:hover:not(:disabled)) {
    background: #fff7ed;
  }

  .line-panel.filled .btn.on,
  .line-panel.filled .btn.on:hover {
    background: #9a3412;
    color: #ffffff;
  }

  .line-panel.filled :global(input) {
    border-color: transparent;
    background: #ffffff;
    color: #1d1d1f;
  }

  .line-panel.filled :global(input:focus) {
    outline: 2px solid #ffffff;
    outline-offset: 1px;
  }

  .line-panel.filled :global(input.invalid) {
    outline: 2px solid #7f1d1d;
  }

  .line-panel.filled :global(.nudge) {
    border-color: rgba(255, 255, 255, 0.4);
    background: rgba(255, 255, 255, 0.16);
    color: #ffffff;
  }

  .line-panel.filled :global(.nudge:hover) {
    background: rgba(255, 255, 255, 0.3);
    color: #ffffff;
  }

  .line-panel.filled :global(.error) {
    color: #ffffff;
    font-weight: 600;
  }
</style>
