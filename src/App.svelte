<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import { getCurrentWebview } from '@tauri-apps/api/webview'
  import Toolbar from './lib/components/Toolbar.svelte'
  import VideoPlayer from './lib/components/VideoPlayer.svelte'
  import TranscriptPanel from './lib/components/TranscriptPanel.svelte'
  import ExportBar from './lib/components/ExportBar.svelte'
  import LinePanel from './lib/components/LinePanel.svelte'
  import { isCommandKey } from './lib/platform'
  import { video, VIDEO_EXTENSIONS } from './lib/stores/video.svelte'
  import { transcription } from './lib/stores/transcription.svelte'
  import { cues } from './lib/stores/cues.svelte'
  import { player } from './lib/stores/player.svelte'

  let dragging = $state(false)

  // "Play this line" belongs to the open details; stop it when they close or switch.
  $effect(() => {
    cues.selectedId
    untrack(() => player.stopLoop())
  })

  const isTextInput = (el: EventTarget | null) =>
    el instanceof HTMLElement && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))

  function seekToCue(offset: number) {
    const list = cues.list
    if (!list.length) return
    const t = player.currentTime
    let i = cues.activeIndex
    if (i < 0) {
      // Between lines: ↓ goes to the next line, ↑ to the one before.
      const nextIdx = list.findIndex((c) => c.start > t)
      i = nextIdx < 0 ? list.length : nextIdx
      i = offset > 0 ? i - 1 : i
    }
    const target = list[Math.min(list.length - 1, Math.max(0, i + offset))]
    player.seekToLine(target.start)
  }

  function onKeydown(e: KeyboardEvent) {
    const typing = isTextInput(e.target)
    const key = e.key.toLowerCase()

    // Undo: Ctrl+Z / ⌘Z. Redo: Ctrl+Y, Ctrl+Shift+Z / ⌘⇧Z.
    if (isCommandKey(e) && !e.altKey && (key === 'z' || key === 'y')) {
      if (typing) return // native undo inside the field being edited
      e.preventDefault()
      if (key === 'y' || e.shiftKey) cues.redo()
      else cues.undo()
      return
    }
    if (typing || e.ctrlKey || e.altKey || e.metaKey) return

    // Picking lines to merge: Esc leaves, Enter merges the picked lines.
    if (cues.merging && (e.key === 'Escape' || e.key === 'Enter')) {
      e.preventDefault()
      if (e.key === 'Escape') cues.cancelMerge()
      else cues.finishMerge()
      return
    }

    if (e.key === ' ') {
      if (!video.current) return
      e.preventDefault()
      player.toggle()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!cues.list.length) return
      e.preventDefault()
      seekToCue(e.key === 'ArrowDown' ? 1 : -1)
    } else if (e.key === 'Escape') {
      cues.selectedId = null
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && cues.selectedId !== null) {
      // Delete the selected line (never while typing in a field; Ctrl+Z brings it back).
      e.preventDefault()
      cues.remove(cues.selectedId)
    }
  }

  /**
   * Clicking anywhere else clears the selected line, returning the Line panel to
   * blank. Kept: lines themselves (they select on click), the Line panel, and "+"
   * (it inserts after the selection, so it must still see it).
   */
  function onPointerDown(e: PointerEvent) {
    if (cues.selectedId === null) return
    if ((e.target as Element | null)?.closest?.('.row, .line-panel, .icon.add')) return
    cues.selectedId = null
  }

  // A different video invalidates the previous transcript.
  let lastPath: string | undefined
  $effect(() => {
    const path = video.current?.path
    if (path !== lastPath) {
      lastPath = path
      transcription.reset()
    }
  })

  const isVideo = (p: string) => VIDEO_EXTENSIONS.includes(p.split('.').pop()?.toLowerCase() ?? '')

  // Tauri delivers OS file drops with real paths, which the asset protocol needs.
  onMount(() => {
    transcription.refreshModels()
    const unlisten = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === 'enter' || payload.type === 'over') {
        dragging = true
      } else if (payload.type === 'leave') {
        dragging = false
      } else if (payload.type === 'drop') {
        dragging = false
        const path = payload.paths.find(isVideo) ?? payload.paths[0]
        if (path && !transcription.running) video.open(path)
      }
    })
    return () => {
      unlisten.then((fn) => fn())
    }
  })
</script>

<svelte:window onkeydown={onKeydown} onpointerdown={onPointerDown} />

<main class="app">
  <Toolbar />
  <section class="workspace">
    <VideoPlayer />
    <div class="side">
      <TranscriptPanel />
      <LinePanel />
    </div>
  </section>
  <ExportBar />

  {#if dragging}
    <div class="drop">
      <div class="drop-card">
        <svg width="28" height="28" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8 2v9M4.5 7.5 8 11l3.5-3.5M2.5 14h11" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        Drop to open video
      </div>
    </div>
  {/if}
</main>

<style>
  .app {
    display: grid;
    grid-template-rows: auto 1fr auto;
    gap: var(--gap);
    height: 100%;
    padding: var(--gap);
  }

  .workspace {
    display: grid;
    grid-template-columns: minmax(0, 1.6fr) minmax(300px, 1fr);
    gap: var(--gap);
    min-height: 0;
  }

  .side {
    display: grid;
    grid-template-rows: minmax(0, 1fr) auto;
    gap: var(--gap);
    min-height: 0;
  }

  .drop {
    position: fixed;
    inset: 6px;
    z-index: 100;
    display: grid;
    place-items: center;
    border: 2px dashed var(--accent);
    border-radius: var(--radius-lg);
    background: var(--accent-soft);
    backdrop-filter: blur(6px);
    pointer-events: none;
    animation: fade 0.12s var(--ease);
  }

  .drop-card {
    display: grid;
    justify-items: center;
    gap: 8px;
    padding: 20px 28px;
    border-radius: var(--radius-lg);
    background: var(--surface-2);
    box-shadow: var(--shadow);
    color: var(--accent-text);
    font-size: 15px;
    font-weight: 500;
  }

  @keyframes fade {
    from {
      opacity: 0;
    }
  }
</style>
