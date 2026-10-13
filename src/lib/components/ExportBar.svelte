<script lang="ts">
  import { video } from '../stores/video.svelte'
  import { formatClock } from '../format'
  import { transcription } from '../stores/transcription.svelte'
  import { cues } from '../stores/cues.svelte'
  import { exporter } from '../stores/export.svelte'

  const error = $derived(video.error ?? transcription.error ?? exporter.error)

  function dismiss() {
    video.dismissError()
    transcription.error = null
    exporter.error = null
  }

  // After confirming, keep the export file in step with edits (debounced),
  // so a drag or a later save always carries the latest text.
  $effect(() => {
    cues.version
    if (!exporter.confirmed) return
    const t = setTimeout(() => exporter.sync().catch((e) => (exporter.error = String(e))), 400)
    return () => clearTimeout(t)
  })

  // Native drag starts once the pointer moves a few pixels with the button held.
  let pressAt: { x: number; y: number } | null = null
  function onChipPointerDown(e: PointerEvent) {
    if (!exporter.confirmed || e.button !== 0) return
    pressAt = { x: e.clientX, y: e.clientY }
  }
  function onChipPointerMove(e: PointerEvent) {
    if (!pressAt || !(e.buttons & 1)) return
    if (Math.hypot(e.clientX - pressAt.x, e.clientY - pressAt.y) < 4) return
    pressAt = null
    exporter.drag()
  }
</script>

<svelte:window onpointerup={() => (pressAt = null)} />

<footer class="exportbar panel">
  {#if error}
    <span class="status error" role="alert">
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.4" />
        <path d="M8 4.5v4M8 11v.01" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
      </svg>
      {error}
      <button class="dismiss" aria-label="Dismiss" onclick={dismiss}>✕</button>
    </span>
  {:else if video.loading}
    <span class="status">{video.status}</span>
  {:else if exporter.note}
    <span class="status ok" title={exporter.note}>
      <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
        <path d="m3 8.5 3.2 3L13 4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
      {exporter.note}
    </span>
  {:else if video.current}
    <span class="status" title={video.current.path}>
      <strong>{video.current.name}</strong> · {formatClock(video.current.duration)}
      {#if transcription.phase === 'done'}
        · {cues.list.length} lines in {(transcription.elapsedMs / 1000).toFixed(1)} s
      {:else if transcription.phase === 'cancelled'}
        · transcription cancelled
      {/if}
    </span>
  {:else}
    <span class="status">Ready · no video loaded</span>
  {/if}

  <div class="spacer"></div>

  <button
    class="btn"
    class:done={exporter.confirmed}
    disabled={!exporter.hasContent || exporter.busy || transcription.running}
    title={exporter.confirmed ? 'Edits after confirming are included automatically' : 'Finish reviewing and prepare the .srt'}
    onclick={() => exporter.confirm()}
  >
    <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
      <path d="m3 8.5 3.2 3L13 4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
    {exporter.confirmed ? 'Confirmed' : 'Confirm'}
  </button>

  <button
    class="btn"
    disabled={!exporter.confirmed || exporter.busy}
    title={exporter.confirmed ? '' : 'Confirm the transcript first'}
    onclick={() => exporter.saveAs()}
  >
    <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 2v9M4.5 7.5 8 11l3.5-3.5M2.5 14h11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
    Save .srt
  </button>

  <div
    class="chip"
    class:ready={exporter.confirmed}
    role="button"
    tabindex="-1"
    aria-disabled={!exporter.confirmed}
    title={exporter.confirmed
      ? `Drag ${exporter.fileName} into CapCut or any editor`
      : 'Confirm the transcript to drag the .srt into CapCut'}
    onpointerdown={onChipPointerDown}
    onpointermove={onChipPointerMove}
  >
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4 1.5h5L12.5 5v9a.5.5 0 0 1-.5.5H4a.5.5 0 0 1-.5-.5V2a.5.5 0 0 1 .5-.5z M9 1.5V5h3.5"
        fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
    </svg>
    <span class="name">{exporter.fileName}</span>
    {#if exporter.editedSinceConfirm}
      <span class="dot" title="Includes your latest edits"></span>
    {/if}
  </div>
</footer>

<style>
  .exportbar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 10px;
  }

  .status {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text-2);
  }

  .status strong {
    font-weight: 500;
    color: var(--text);
  }

  .status.error {
    color: var(--danger);
  }

  .status.ok {
    color: var(--success);
  }

  .dismiss {
    border: 0;
    background: none;
    padding: 0 4px;
    color: inherit;
    opacity: 0.7;
  }

  .dismiss:hover {
    opacity: 1;
  }

  .spacer {
    flex: 1;
  }

  .btn.done {
    color: var(--success);
  }

  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 240px;
    height: 30px;
    padding: 0 12px;
    border: 1px dashed var(--border);
    border-radius: var(--radius-sm);
    color: var(--text-3);
    touch-action: none;
  }

  .chip.ready {
    border: 1px solid var(--accent);
    background: var(--accent-soft);
    color: var(--accent-text);
    cursor: grab;
  }

  .chip.ready:active {
    cursor: grabbing;
  }

  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--accent);
  }
</style>
