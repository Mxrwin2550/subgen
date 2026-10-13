<script lang="ts">
  import { cues, type Tool } from '../stores/cues.svelte'
  import { transcription } from '../stores/transcription.svelte'
  import { video } from '../stores/video.svelte'

  interface Props {
    /** Called with the ids of newly added lines, so the list can show them. */
    onadded: (ids: number[]) => void
  }

  let { onadded }: Props = $props()

  let open = $state(false)
  let adding = $state(false)
  let count = $state(1)
  let where = $state<'start' | 'end'>('end')
  let confirmReset = $state(false)
  let rootEl = $state<HTMLElement>()
  let triggerEl = $state<HTMLElement>()
  // The window floats above the panels (fixed), so it is never cut off by them.
  let place = $state({ top: 0, right: 0, maxHeight: 400 })

  const lines = $derived(cues.list.length)
  const disabled = $derived(!video.current || transcription.running)

  function close() {
    open = false
    adding = false
    confirmReset = false
  }

  function toggle() {
    if (open) close()
    else {
      cues.cancelTool()
      const r = triggerEl!.getBoundingClientRect()
      const top = r.bottom + 6
      place = { top, right: window.innerWidth - r.right, maxHeight: window.innerHeight - top - 12 }
      open = true
    }
  }

  function use(tool: Tool) {
    close()
    cues.startTool(tool)
  }

  function add() {
    const ids = cues.appendLines(count, where)
    close()
    onadded(ids)
  }

  function reset() {
    if (!confirmReset) {
      confirmReset = true
      return
    }
    cues.resetToOriginal()
    close()
  }

  function onWindowPointerDown(e: PointerEvent) {
    if (open && !rootEl?.contains(e.target as Node)) close()
  }

  function onWindowKeydown(e: KeyboardEvent) {
    if (open && e.key === 'Escape') {
      e.stopPropagation()
      close()
    }
  }
</script>

<svelte:window onpointerdown={onWindowPointerDown} onkeydown={onWindowKeydown} onresize={() => open && close()} />

<div class="modify" bind:this={rootEl}>
  <button
    bind:this={triggerEl}
    class="btn small trigger"
    class:on={open || cues.tool !== null}
    {disabled}
    aria-haspopup="menu"
    aria-expanded={open}
    onclick={toggle}
  >
    <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M10.8 2.2a1.6 1.6 0 0 1 2.3 2.3L5.5 12.1 2.5 13l.9-3z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" />
    </svg>
    Modify
    <svg class="chev" width="9" height="6" viewBox="0 0 10 6" aria-hidden="true">
      <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  </button>

  {#if open}
    <div class="menu" role="menu" style="top: {place.top}px; right: {place.right}px; max-height: {place.maxHeight}px">
      <button class="item" role="menuitem" disabled={lines < 2} onclick={() => use('merge')}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2.5 8h11M8 1.8v4M5.8 3.9 8 6.1l2.2-2.2M8 14.2v-4M5.8 12.1 8 9.9l2.2 2.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <span><b>Merge lines</b><small>Join lines next to each other into one</small></span>
      </button>
      <button class="item" role="menuitem" disabled={lines < 1} onclick={() => use('split')}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2.5 4.5h11M2.5 11.5h11M8 6.5v3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-dasharray="0" />
        </svg>
        <span><b>Split a line</b><small>Cut one line into several, between words</small></span>
      </button>
      <button class="item" role="menuitem" aria-expanded={adding} onclick={() => (adding = !adding)}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
        </svg>
        <span><b>Add lines</b><small>New empty lines at the beginning or the end</small></span>
      </button>
      {#if adding}
        <div class="add-form">
          <label>
            How many
            <input type="number" min="1" max="100" bind:value={count} aria-label="Number of lines to add" />
          </label>
          <div class="where" role="radiogroup" aria-label="Where to add them">
            <button role="radio" aria-checked={where === 'start'} class:on={where === 'start'} onclick={() => (where = 'start')}>At the beginning</button>
            <button role="radio" aria-checked={where === 'end'} class:on={where === 'end'} onclick={() => (where = 'end')}>At the end</button>
          </div>
          <button class="btn small primary" onclick={add}>Add {Math.max(1, Math.floor(count) || 1)} line{(Math.floor(count) || 1) > 1 ? 's' : ''}</button>
          <p class="note">New lines have no length yet — set their start and end times.</p>
        </div>
      {/if}
      <button class="item" role="menuitem" disabled={lines < 1} onclick={() => use('remove')}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 8.5h5.6l.7-8.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <span><b>Remove lines</b><small>Pick lines and delete them all at once</small></span>
      </button>
      <div class="sep"></div>
      <button class="item reset" class:confirm={confirmReset} role="menuitem" disabled={!cues.canReset} onclick={reset}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M3 3v3.5h3.5M3.4 6.3A5 5 0 1 1 3.5 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <span>
          <b>{confirmReset ? 'Click again to reset' : 'Reset changes'}</b>
          <small>{confirmReset ? 'All edits go back to the transcription (Undo brings them back)' : 'Back to the original transcription'}</small>
        </span>
      </button>
    </div>
  {/if}
</div>

<style>
  .modify {
    position: relative;
  }

  @media (prefers-color-scheme: dark) {
    .menu {
      background: #2c2c2e;
    }
  }

  .trigger {
    gap: 5px;
  }

  .trigger.on {
    border-color: transparent;
    background: var(--accent);
    color: var(--on-accent);
  }

  .chev {
    opacity: 0.7;
  }

  .menu {
    position: fixed;
    z-index: 50;
    width: 280px;
    overflow-y: auto;
    padding: 5px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    /* Solid, so the transcript never shows through. */
    background: #ffffff;
    box-shadow: 0 10px 32px rgba(0, 0, 0, 0.18);
    animation: pop 0.14s var(--ease);
  }

  @keyframes pop {
    from {
      opacity: 0;
      transform: translateY(-4px) scale(0.98);
    }
  }

  .item {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    width: 100%;
    padding: 7px 9px;
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    text-align: left;
  }

  .item svg {
    flex: none;
    margin-top: 1px;
    color: var(--accent-text);
  }

  .item span {
    display: grid;
    gap: 1px;
  }

  .item b {
    font-weight: 600;
  }

  .item small {
    color: var(--text-3);
    font-size: 11px;
  }

  .item:hover:not(:disabled),
  .item[aria-expanded='true'] {
    background: var(--accent-soft);
  }

  .item:disabled {
    opacity: 0.4;
  }

  .item.reset svg,
  .item.reset.confirm b {
    color: var(--danger);
  }

  .sep {
    height: 1px;
    margin: 5px 4px;
    background: var(--border);
  }

  .add-form {
    display: grid;
    gap: 8px;
    margin: 2px 4px 6px 35px;
    padding: 9px;
    border-radius: var(--radius-sm);
    background: var(--surface-hover);
    font-size: 12px;
  }

  .add-form label {
    display: flex;
    align-items: center;
    justify-content: space-between;
    color: var(--text-2);
  }

  .add-form input {
    width: 64px;
    height: 26px;
    padding: 0 6px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    text-align: center;
  }

  .where {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 2px;
    padding: 2px;
    border-radius: var(--radius-sm);
    background: var(--border);
  }

  .where button {
    height: 24px;
    border: 0;
    border-radius: 5px;
    background: none;
    color: var(--text-2);
    font-size: 11.5px;
  }

  .where button.on {
    background: var(--surface-2);
    color: var(--text);
    font-weight: 600;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.1);
  }

  .note {
    margin: 0;
    color: var(--text-3);
    font-size: 11px;
  }
</style>
