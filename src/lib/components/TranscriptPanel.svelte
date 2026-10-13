<script lang="ts">
  import { transcription } from '../stores/transcription.svelte'
  import { cues } from '../stores/cues.svelte'
  import { player } from '../stores/player.svelte'
  import { video } from '../stores/video.svelte'
  import CueRow from './CueRow.svelte'
  import { WORDS_PER_CUE_CHOICES } from '../segment'
  import { isMac, shortcut } from '../platform'

  const LANG_NAMES: Record<string, string> = { th: 'Thai', en: 'English' }
  const RESUME_AFTER_MS = 5000

  let listEl = $state<HTMLElement>()
  let follow = $state(true)
  let resumeTimer: ReturnType<typeof setTimeout> | undefined

  function scrollToActive(behavior: ScrollBehavior = 'smooth') {
    const idx = cues.activeIndex
    if (!listEl || idx < 0) return
    const row = listEl.querySelector<HTMLElement>(`[data-index="${idx}"]`)
    if (!row) return
    const top = row.offsetTop - listEl.clientHeight / 2 + row.offsetHeight / 2
    listEl.scrollTo({ top: Math.max(0, top), behavior })
  }

  // Editing or inspecting a line pins the list where the user is working.
  const pinned = $derived(cues.selectedId !== null || cues.editingId !== null)

  // Keep the active cue centred while following playback.
  $effect(() => {
    cues.activeIndex
    if (follow && !pinned) scrollToActive()
  })

  /** Manual scrolling pauses following; it resumes after a short idle period. */
  function pauseFollow() {
    follow = false
    clearTimeout(resumeTimer)
    resumeTimer = setTimeout(resumeFollow, RESUME_AFTER_MS)
  }

  function resumeFollow() {
    clearTimeout(resumeTimer)
    follow = true
    scrollToActive()
  }

  /** "Back to current line" also closes any open details. */
  function backToCurrent() {
    cues.editingId = null
    cues.selectedId = null
    resumeFollow()
  }

  function onPointerDown(e: PointerEvent) {
    // Only the scrollbar itself, not clicks on rows.
    if (e.target === listEl) pauseFollow()
  }

  function onKeydown(e: KeyboardEvent) {
    if (['PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) pauseFollow()
  }

  /** "+": a new empty line at the very beginning, or after the selected line. */
  function addLine() {
    const id = cues.insertLine(cues.selectedId, player.duration)
    cues.selectedId = id
    cues.editingId = id
    // The new row mounts on the next frame; bring it into view.
    requestAnimationFrame(() => {
      const row = listEl?.querySelector<HTMLElement>(`[data-id="${id}"]`)
      row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    })
  }

  /** Merge button: start picking lines, or leave picking without merging. */
  function toggleMerge() {
    if (cues.merging) cues.cancelMerge()
    else cues.startMerge()
  }

  const pickedCount = $derived(cues.merging?.length ?? 0)

  function seek(time: number) {
    player.seekToLine(time)
    resumeFollow()
  }

  $effect(() => () => clearTimeout(resumeTimer))
</script>

<aside class="transcript panel">
  <header>
    <h2>Transcript</h2>
    {#if cues.list.length}
      <span class="count">{cues.list.length} lines</span>
    {/if}
    <div class="spacer"></div>
    <label class="words" title="Average number of words shown in each subtitle">
      Words
      <select
        class="select mini"
        value={cues.wordsPerCue ?? 'auto'}
        disabled={transcription.running}
        onchange={(e) => {
          const v = e.currentTarget.value
          cues.setWordsPerCue(v === 'auto' ? null : Number(v))
        }}
      >
        <option value="auto">Auto</option>
        {#each WORDS_PER_CUE_CHOICES as n}
          <option value={n}>{n}</option>
        {/each}
      </select>
    </label>
    <button
      class="icon add"
      disabled={!video.current || transcription.running}
      title={cues.selectedId === null ? 'Add a line at the beginning' : 'Add a line after the selected one'}
      aria-label={cues.selectedId === null ? 'Add a line at the beginning' : 'Add a line after the selected line'}
      onclick={addLine}
    >
      <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M8 2.5v11M2.5 8h11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
      </svg>
    </button>
    <button
      class="icon merge"
      class:on={cues.merging !== null}
      disabled={cues.list.length < 2 || transcription.running}
      title="Merge lines: pick the lines next to each other, then press Merge"
      aria-label="Merge lines"
      aria-pressed={cues.merging !== null}
      onclick={toggleMerge}
    >
      <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M2.5 8h11M8 1.8v4M5.8 3.9 8 6.1l2.2-2.2M8 14.2v-4M5.8 12.1 8 9.9l2.2 2.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
    {#if cues.list.length}
      <div class="history">
        <button class="icon" disabled={!cues.canUndo} title="Undo ({shortcut('Z')})" aria-label="Undo" onclick={() => cues.undo()}>
          <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M5.5 3 2.5 6l3 3M2.5 6h7a4 4 0 0 1 0 8H7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
        <button class="icon" disabled={!cues.canRedo} title="Redo ({isMac ? shortcut('Z', true) : shortcut('Y')})" aria-label="Redo" onclick={() => cues.redo()}>
          <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M10.5 3l3 3-3 3M13.5 6h-7a4 4 0 0 0 0 8H9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      </div>
    {/if}
    {#if transcription.phase === 'done' && transcription.detectedLang}
      <span class="badge">{LANG_NAMES[transcription.detectedLang] ?? transcription.detectedLang}</span>
    {/if}
  </header>

  {#if cues.merging}
    <div class="merge-bar" role="status">
      <span class="what">
        {#if pickedCount === 0}
          Click the lines to merge
        {:else if pickedCount === 1}
          1 line picked · click the next or previous line
        {:else}
          <b>{pickedCount} lines</b> picked
        {/if}
      </span>
      <button class="btn small" onclick={() => cues.cancelMerge()}>Cancel</button>
      <button class="btn small primary" disabled={pickedCount < 2} onclick={() => cues.finishMerge()}>
        Merge{pickedCount >= 2 ? ` ${pickedCount} lines` : ''}
      </button>
    </div>
  {/if}

  <!-- svelte-ignore a11y_no_noninteractive_element_interactions (listeners only detect manual scrolling) -->
  <div
    class="list"
    bind:this={listEl}
    onwheel={pauseFollow}
    ontouchmove={pauseFollow}
    onpointerdown={onPointerDown}
    onkeydown={onKeydown}
    role="list"
  >
    {#if cues.list.length}
      {#each cues.list as cue, i (cue.id)}
        <CueRow {cue} index={i} active={i === cues.activeIndex} onseek={seek} />
      {/each}
    {:else if transcription.running}
      <p class="empty">
        {transcription.phase === 'extracting' ? 'Reading the audio track…' : 'Listening… this may take a minute.'}
      </p>
    {:else if transcription.phase === 'done'}
      <p class="empty">No speech was found in this video.</p>
    {:else}
      <p class="empty">The transcript will appear here after you transcribe a video.</p>
    {/if}
  </div>

  {#if (!follow || pinned) && cues.activeIndex >= 0}
    <button class="resume" onclick={backToCurrent}>
      <svg width="10" height="10" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M8 2v11M3.5 8.5 8 13l4.5-4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
      Back to current line
    </button>
  {/if}
</aside>

<style>
  .transcript {
    position: relative;
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow: hidden;
  }

  .transcript {
    container-type: inline-size;
  }

  header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 8px;
    padding: 12px 14px 8px;
    border-bottom: 1px solid var(--border);
  }

  /* At the narrowest window sizes, drop the line count rather than overflow. */
  @container (max-width: 380px) {
    .count {
      display: none;
    }
  }

  h2 {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
  }

  .count {
    color: var(--text-3);
    font-size: 12px;
  }

  .spacer {
    flex: 1;
  }

  .words {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 12px;
    color: var(--text-2);
  }

  .select.mini {
    height: 24px;
    padding: 0 22px 0 8px;
    background-position: right 7px center;
    font-size: 12px;
  }

  .history {
    display: flex;
    gap: 2px;
  }

  .icon {
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    padding: 0;
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--text-2);
  }

  .icon:hover:not(:disabled) {
    background: var(--surface-hover);
    color: var(--text);
  }

  .icon:disabled {
    opacity: 0.35;
  }

  .icon.add {
    border: 1px solid var(--border);
    background: var(--surface-2);
  }

  .icon.add:hover:not(:disabled) {
    background: var(--accent-soft);
    color: var(--accent-text);
  }

  .icon.merge {
    border: 1px solid var(--border);
    background: var(--surface-2);
  }

  .icon.merge:hover:not(:disabled) {
    background: var(--accent-soft);
    color: var(--accent-text);
  }

  .icon.merge.on {
    border-color: transparent;
    background: var(--accent);
    color: var(--on-accent);
  }

  .merge-bar {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 7px 10px 7px 14px;
    border-bottom: 1px solid var(--border);
    background: var(--accent-soft);
    font-size: 12px;
    animation: drop 0.15s var(--ease);
  }

  .merge-bar .what {
    flex: 1;
    min-width: 0;
    color: var(--text-2);
  }

  .merge-bar b {
    color: var(--accent-text);
    font-weight: 600;
  }

  @keyframes drop {
    from {
      opacity: 0;
      transform: translateY(-4px);
    }
  }

  .badge {
    padding: 1px 8px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent-text);
    font-size: 11px;
    font-weight: 500;
  }

  .list {
    position: relative;
    flex: 1;
    overflow-y: auto;
    padding: 6px;
  }

  .empty {
    margin: 40px 16px;
    color: var(--text-3);
    text-align: center;
  }

  .resume {
    position: absolute;
    left: 50%;
    bottom: 12px;
    transform: translateX(-50%);
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 12px;
    border: 0;
    border-radius: 999px;
    background: var(--accent);
    color: var(--on-accent);
    font-size: 12px;
    font-weight: 500;
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.18);
    animation: rise 0.18s var(--ease);
  }

  @keyframes rise {
    from {
      opacity: 0;
      transform: translate(-50%, 6px);
    }
  }
</style>
