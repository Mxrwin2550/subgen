<script lang="ts">
  import { transcription } from '../stores/transcription.svelte'
  import { cues } from '../stores/cues.svelte'
  import { player } from '../stores/player.svelte'
  import { video } from '../stores/video.svelte'
  import CueRow from './CueRow.svelte'
  import ModifyMenu from './ModifyMenu.svelte'
  import { splitWords, WORDS_PER_CUE_CHOICES } from '../segment'
  import { isMac, shortcut } from '../platform'

  const LANG_NAMES: Record<string, string> = { th: 'Thai', en: 'English' }
  const TOOL_TITLES = { merge: 'Merge lines', split: 'Split a line', remove: 'Remove lines' }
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

  // Merge and Remove pick lines by clicking, or by pressing on a line and dragging
  // over the others. A press without moving to another line counts as a click.
  let drag: { anchor: number; id: number; base: number[]; adding: boolean; moved: boolean } | null = null
  const dragPicks = () => cues.tool === 'merge' || cues.tool === 'remove'

  function onPointerDown(e: PointerEvent) {
    // Only the scrollbar itself, not clicks on rows.
    if (e.target === listEl) pauseFollow()
    if (!dragPicks() || e.button !== 0 || !listEl) return
    const row = (e.target as Element).closest<HTMLElement>('.row')
    if (!row) return
    const id = Number(row.dataset.id)
    drag = { anchor: Number(row.dataset.index), id, base: [...cues.picked], adding: !cues.pickedSet.has(id), moved: false }
    try {
      listEl.setPointerCapture(e.pointerId) // keep receiving moves outside the list
    } catch {
      // Not a real pointer (e.g. synthetic); moves over the list still work.
    }
    e.preventDefault() // no text selection while dragging
  }

  function onPointerMove(e: PointerEvent) {
    if (!drag || !listEl) return
    const box = listEl.getBoundingClientRect()
    // Near the top or bottom edge, scroll so lines out of view can be reached.
    if (e.clientY < box.top + 28) listEl.scrollTop -= 14
    else if (e.clientY > box.bottom - 28) listEl.scrollTop += 14
    const y = Math.min(Math.max(e.clientY, box.top + 2), box.bottom - 2)
    const row = document.elementFromPoint(box.left + 24, y)?.closest<HTMLElement>('.row')
    if (!row) return
    const i = Number(row.dataset.index)
    if (i !== drag.anchor) drag.moved = true
    if (drag.moved) cues.pickRange(drag.anchor, i, drag.base, drag.adding)
  }

  function onPointerUp() {
    if (!drag) return
    const { moved, id } = drag
    drag = null
    if (!moved) cues.pick(id)
  }

  function onKeydown(e: KeyboardEvent) {
    if (['PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) pauseFollow()
  }

  /** Newly added lines: select the first and bring it into view. */
  function showAdded(ids: number[]) {
    if (!ids.length) return
    cues.selectedId = ids[0]
    // The new rows mount on the next frame.
    requestAnimationFrame(() => {
      const row = listEl?.querySelector<HTMLElement>(`[data-id="${ids[0]}"]`)
      row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    })
  }

  const pickedCount = $derived(cues.picked.length)
  // Split tool: the chosen line's words, with the split points between them.
  const splitLine = $derived(cues.tool === 'split' && cues.picked.length ? cues.get(cues.picked[0]) : undefined)
  const splitLineWords = $derived(splitLine ? splitWords(splitLine) : [])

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
    <ModifyMenu onadded={showAdded} />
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

  {#if cues.tool}
    <div class="tool-bar" role="status">
      <div class="info">
        <span class="title">{TOOL_TITLES[cues.tool]}</span>
        {#if cues.tool === 'split'}
          {#if !splitLine}
            <span class="what">Click the line to split</span>
          {:else if splitLineWords.length < 2}
            <span class="what">This line has only one word — pick another</span>
          {:else}
            <div class="seg" role="radiogroup" aria-label="How to split">
              <button role="radio" aria-checked={cues.splitMode === 'all'} class:on={cues.splitMode === 'all'} onclick={() => cues.chooseSplitMode('all', splitLineWords.length)}>
                Split all
              </button>
              <button role="radio" aria-checked={cues.splitMode === 'selected'} class:on={cues.splitMode === 'selected'} onclick={() => cues.chooseSplitMode('selected', splitLineWords.length)}>
                Split at selected
              </button>
            </div>
            {#if cues.splitMode === 'all'}
              <span class="what">Every word gets its own line · <b>{splitLineWords.length} lines</b></span>
            {:else if cues.splitMode === 'selected'}
              <span class="what">Click between words to choose the cuts</span>
              <div class="words">
                {#each splitLineWords as w, k}
                  {#if k > 0}
                    <button
                      class="cut"
                      class:space={/^\s/.test(w.text)}
                      class:on={cues.splitAt.includes(k)}
                      aria-pressed={cues.splitAt.includes(k)}
                      aria-label="Split before “{w.text.trim()}”"
                      onclick={() => cues.toggleSplitAt(k)}
                    ></button>
                  {/if}<span class="word">{w.text.trim()}</span>
                {/each}
              </div>
            {:else}
              <span class="what">Choose how to split this line</span>
            {/if}
          {/if}
        {:else}
          <span class="what">
            {#if pickedCount === 0}
              Click lines, or press and drag over them
            {:else}
              <b>{pickedCount} line{pickedCount > 1 ? 's' : ''}</b> picked
            {/if}
          </span>
        {/if}
      </div>
      <div class="actions">
        <button class="btn small" onclick={() => cues.cancelTool()}>Cancel</button>
        <button class="btn small primary" disabled={!cues.canFinish} onclick={() => cues.finishTool()}>Confirm</button>
      </div>
    </div>
  {/if}

  <!-- svelte-ignore a11y_no_noninteractive_element_interactions (listeners only detect manual scrolling) -->
  <div
    class="list"
    bind:this={listEl}
    onwheel={pauseFollow}
    ontouchmove={pauseFollow}
    onpointerdown={onPointerDown}
    onpointermove={onPointerMove}
    onpointerup={onPointerUp}
    onpointercancel={() => (drag = null)}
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

  /* The active Modify tool: what to do on the left, Cancel / Confirm on the right. */
  .tool-bar {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 9px 12px 9px 14px;
    border-bottom: 1px solid var(--border);
    background: var(--accent-soft);
    font-size: 12px;
    animation: drop 0.15s var(--ease);
  }

  .tool-bar .info {
    display: grid;
    flex: 1;
    min-width: 0;
    justify-items: start;
    gap: 6px;
  }

  .tool-bar .title {
    color: var(--accent-text);
    font-weight: 600;
  }

  .tool-bar .what {
    color: var(--text-2);
  }

  .tool-bar b {
    color: var(--accent-text);
    font-weight: 600;
  }

  .tool-bar .actions {
    display: flex;
    flex: none;
    gap: 6px;
  }

  /* Split all / Split at selected */
  .seg {
    display: inline-grid;
    grid-auto-flow: column;
    gap: 2px;
    padding: 2px;
    border-radius: var(--radius-sm);
    background: rgba(0, 0, 0, 0.06);
  }

  .seg button {
    height: 24px;
    padding: 0 10px;
    border: 0;
    border-radius: 5px;
    background: none;
    color: var(--text-2);
    font-size: 12px;
    white-space: nowrap;
  }

  .seg button.on {
    background: var(--accent);
    color: var(--on-accent);
    font-weight: 600;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
  }

  .tool-bar .words {
    color: var(--text);
    font-size: 14px;
    font-weight: 500;
    line-height: 1.7;
  }

  /* A split point: a faint mark between words; chosen ones are solid orange. */
  .cut {
    display: inline-block;
    width: 9px;
    height: 1.3em;
    margin: 0 1px;
    padding: 0;
    border: 0;
    border-radius: 2px;
    vertical-align: -0.3em;
    background: linear-gradient(var(--text-3), var(--text-3)) center / 1px 55% no-repeat;
    cursor: pointer;
  }

  .cut.space {
    width: 13px;
  }

  .cut:hover {
    background: linear-gradient(var(--accent), var(--accent)) center / 2px 100% no-repeat, rgba(249, 115, 22, 0.18);
  }

  .cut.on {
    background: linear-gradient(var(--accent), var(--accent)) center / 3px 100% no-repeat;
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
