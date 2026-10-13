<script lang="ts">
  import { untrack } from 'svelte'
  import type { Cue } from '../segment'
  import { cues } from '../stores/cues.svelte'

  interface Props {
    cue: Cue
    index: number
    active: boolean
    onseek: (time: number) => void
  }

  let { cue, index, active, onseek }: Props = $props()

  const selected = $derived(cues.selectedId === cue.id)
  const editing = $derived(cues.editingId === cue.id)
  // Picked for a Modify tool: neighbouring picked lines are drawn as one orange
  // block, rounded where the block starts and ends.
  const picked = $derived(cues.pickedSet.has(cue.id))
  const pickFirst = $derived(picked && !cues.pickedSet.has(cues.list[index - 1]?.id))
  const pickLast = $derived(picked && !cues.pickedSet.has(cues.list[index + 1]?.id))

  let draft = $state('')
  let textarea = $state<HTMLTextAreaElement>()

  function stamp(s: number) {
    const m = Math.floor(s / 60)
    const sec = (s % 60).toFixed(1).padStart(4, '0')
    return `${String(m).padStart(2, '0')}:${sec}`
  }

  function startEdit() {
    if (cues.tool) return // the row click picks it instead
    cues.selectedId = cue.id
    cues.editingId = cue.id
  }

  // Load the text and focus when editing starts (also when started from the popover).
  $effect(() => {
    if (editing && textarea) {
      const el = textarea
      untrack(() => {
        draft = cue.text
        el.focus()
        el.setSelectionRange(draft.length, draft.length)
      })
    }
  })

  function finishEdit(save: boolean) {
    if (!editing) return
    if (save) cues.setText(cue.id, draft)
    cues.editingId = null
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      finishEdit(true)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      finishEdit(false)
    }
  }

  /** Clicking a line anywhere but its text selects it (then Delete/Backspace removes it). */
  function select() {
    if (cues.editingId !== null && cues.editingId !== cue.id) cues.editingId = null
    cues.selectedId = cue.id
  }

  function onRowClick(e: MouseEvent) {
    if (cues.tool) {
      // Merge and Remove pick on press/drag (see TranscriptPanel); Split on click.
      if (cues.tool === 'split') cues.pick(cue.id)
      return
    }
    if ((e.target as HTMLElement).closest('.text, textarea')) return
    select()
  }
</script>

<!-- Row click only selects; the timestamp button is the keyboard-accessible way to do it. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div
  class="row"
  class:active
  class:selected
  class:picked
  class:pick-first={pickFirst}
  class:pick-last={pickLast}
  class:picking={cues.tool !== null}
  data-index={index}
  data-id={cue.id}
  aria-current={active ? 'true' : undefined}
  onclick={onRowClick}
>
  <button class="time" title="Jump to {stamp(cue.start)}" onclick={() => !cues.tool && onseek(cue.start)}>
    {stamp(cue.start)}
  </button>

  {#if editing}
    <textarea
      bind:this={textarea}
      bind:value={draft}
      rows={Math.max(2, draft.split('\n').length)}
      aria-label="Line text"
      {onkeydown}
      onblur={() => finishEdit(true)}
    ></textarea>
  {:else}
    <button class="text" class:empty={!cue.text} title="Click to edit" onclick={startEdit}>
      {cue.text || 'Empty line — click to type'}
    </button>
  {/if}
</div>

<style>
  .row {
    position: relative;
    display: grid;
    grid-template-columns: 58px 1fr;
    gap: 6px;
    padding: 5px 8px 5px 8px;
    border-radius: var(--radius-sm);
    transition: background 0.2s var(--ease);
  }

  .row:hover {
    background: var(--surface-hover);
  }

  .row.active {
    background: var(--accent-soft);
  }

  .row.active::before {
    content: '';
    position: absolute;
    left: 0;
    top: 8px;
    bottom: 8px;
    width: 3px;
    border-radius: 2px;
    background: var(--accent);
  }

  .row.selected {
    box-shadow: inset 0 0 0 1px var(--accent);
  }

  /* While a Modify tool is active, every line is a click target. */
  .row.picking,
  .row.picking .text,
  .row.picking .time {
    cursor: pointer;
  }

  .row.picked {
    border-radius: 0;
    background: rgba(249, 115, 22, 0.16);
    box-shadow:
      inset 2px 0 0 var(--accent),
      inset -2px 0 0 var(--accent);
  }

  .row.picked.pick-first {
    border-top-left-radius: var(--radius-sm);
    border-top-right-radius: var(--radius-sm);
    box-shadow:
      inset 2px 0 0 var(--accent),
      inset -2px 0 0 var(--accent),
      inset 0 2px 0 var(--accent);
  }

  .row.picked.pick-last {
    border-bottom-left-radius: var(--radius-sm);
    border-bottom-right-radius: var(--radius-sm);
    box-shadow:
      inset 2px 0 0 var(--accent),
      inset -2px 0 0 var(--accent),
      inset 0 -2px 0 var(--accent);
  }

  .row.picked.pick-first.pick-last {
    border-radius: var(--radius-sm);
    box-shadow: inset 0 0 0 2px var(--accent);
  }

  .row.picked .time {
    color: var(--accent-text);
  }

  .time {
    align-self: start;
    margin-top: 2px;
    padding: 1px 4px;
    border: 0;
    border-radius: 4px;
    background: none;
    color: var(--text-3);
    font-family: var(--font-mono);
    font-size: 11.5px;
    text-align: left;
  }

  .time:hover {
    background: var(--accent-soft);
    color: var(--accent-text);
  }

  .row.active .time {
    color: var(--accent-text);
  }

  .text {
    padding: 2px 4px;
    border: 0;
    border-radius: 4px;
    background: none;
    font-size: 14px;
    line-height: 1.45;
    text-align: left;
    white-space: pre-line;
    cursor: text;
  }

  .text.empty {
    color: var(--text-3);
    font-style: italic;
  }

  textarea {
    width: 100%;
    padding: 2px 4px;
    border: 0;
    border-radius: 4px;
    outline: 2px solid var(--accent);
    background: var(--surface-2);
    font: inherit;
    font-size: 14px;
    line-height: 1.45;
    resize: none;
    user-select: text;
  }
</style>
