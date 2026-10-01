<script lang="ts">
  import type { Cue } from '../segment'
  import { cues, MIN_CUE } from '../stores/cues.svelte'
  import { player } from '../stores/player.svelte'
  import TimeField from './TimeField.svelte'

  interface Props {
    cue: Cue
    prev: Cue | undefined
    next: Cue | undefined
    onedittext: () => void
  }

  let { cue, prev, next, onedittext }: Props = $props()

  const duration = $derived(player.duration || Infinity)
  const looping = $derived(!!player.loop && player.loop.start === cue.start && player.loop.end === cue.end)
  const canSplit = $derived(player.currentTime > cue.start + MIN_CUE && player.currentTime < cue.end - MIN_CUE)

  const warnings = $derived(
    [
      prev && prev.end > cue.start ? 'Overlaps the previous line' : null,
      next && next.start < cue.end ? 'Overlaps the next line' : null,
    ].filter(Boolean) as string[],
  )

  const validateStart = (t: number) =>
    t < 0 ? 'Must be 0 or later' : t > cue.end - MIN_CUE ? 'Must be before the end' : null
  const validateEnd = (t: number) =>
    t < cue.start + MIN_CUE ? 'Must be after the start' : t > duration + 0.001 ? 'Past the end of the video' : null

  const clampStart = (t: number) => Math.min(Math.max(0, t), cue.end - MIN_CUE)
  const clampEnd = (t: number) => Math.max(cue.start + MIN_CUE, Math.min(t, duration))

  function setStart(t: number) {
    cues.setTimes(cue.id, clampStart(t), cue.end)
    if (looping) player.loop = { start: clampStart(t), end: cue.end }
  }

  function setEnd(t: number) {
    cues.setTimes(cue.id, cue.start, clampEnd(t))
    if (looping) player.loop = { start: cue.start, end: clampEnd(t) }
  }

  function togglePlay() {
    if (looping) player.stopLoop()
    else player.playLoop(cue.start, cue.end)
  }

  function insertAfter() {
    const id = cues.insertAfter(cue.id, player.duration)
    if (id !== null) {
      cues.selectedId = id
      cues.editingId = id
    }
  }
</script>

<div class="popover" role="dialog" aria-label="Line details">
  <div class="times">
    <TimeField
      label="Start"
      value={cue.start}
      validate={validateStart}
      onchange={setStart}
      onnudge={(d) => setStart(cue.start + d)}
      onplayhead={() => setStart(player.currentTime)}
    />
    <TimeField
      label="End"
      value={cue.end}
      validate={validateEnd}
      onchange={setEnd}
      onnudge={(d) => setEnd(cue.end + d)}
      onplayhead={() => setEnd(player.currentTime)}
    />
  </div>

  <div class="meta">
    <span>Duration {(cue.end - cue.start).toFixed(2)} s</span>
    {#each warnings as w}
      <span class="warn">⚠ {w}</span>
    {/each}
  </div>

  <div class="actions">
    <button class="btn small" class:on={looping} onclick={togglePlay}>
      {#if looping}
        <svg width="10" height="10" viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="3" width="10" height="10" rx="1.5" fill="currentColor" /></svg>
        Stop
      {:else}
        <svg width="10" height="10" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5v11l9-5.5z" fill="currentColor" /></svg>
        Play this line
      {/if}
    </button>
    <button class="btn small" onclick={onedittext}>Edit text</button>
    <div class="spacer"></div>
    <button class="btn small" disabled={!canSplit} title="Move the playhead inside this line to split it" onclick={() => cues.split(cue.id, player.currentTime)}>
      Split at playhead
    </button>
    <button class="btn small" disabled={!next} onclick={() => cues.mergeNext(cue.id)}>Merge with next</button>
    <button class="btn small" onclick={insertAfter}>Insert line after</button>
    <button class="btn small danger" onclick={() => cues.remove(cue.id)}>Delete</button>
  </div>
</div>

<style>
  .popover {
    position: relative;
    margin: 2px 4px 8px;
    padding: 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-2);
    backdrop-filter: blur(24px) saturate(1.6);
    box-shadow: 0 8px 28px rgba(0, 0, 0, 0.14);
    animation: pop 0.14s var(--ease);
  }

  .popover::before {
    content: '';
    position: absolute;
    top: -6px;
    left: 30px;
    width: 10px;
    height: 10px;
    background: inherit;
    border-left: 1px solid var(--border);
    border-top: 1px solid var(--border);
    transform: rotate(45deg);
  }

  @keyframes pop {
    from {
      opacity: 0;
      transform: translateY(-4px);
    }
  }

  .times {
    display: flex;
    flex-wrap: wrap;
    gap: 12px 16px;
  }

  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    margin: 8px 0 10px;
    font-size: 12px;
    color: var(--text-2);
  }

  .warn {
    color: #c27c0e;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .spacer {
    flex: 1;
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

  .btn.danger {
    color: var(--danger);
  }
</style>
