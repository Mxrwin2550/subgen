<script lang="ts">
  import { video } from '../stores/video.svelte'
  import { player } from '../stores/player.svelte'
  import { cues } from '../stores/cues.svelte'
  import { formatClock } from '../format'

  let scrubbing = $state(false)
  let scrubValue = $state(0)

  const shownTime = $derived(scrubbing ? scrubValue : player.currentTime)
  const progress = $derived(player.duration > 0 ? (shownTime / player.duration) * 100 : 0)

  // timeupdate fires only ~4×/s; follow every frame while playing for tight sync.
  let raf = 0
  function syncTime() {
    if (!player.el) return
    player.currentTime = player.el.currentTime
    player.enforceLoop()
  }
  function frame() {
    syncTime()
    raf = requestAnimationFrame(frame)
  }
  function onPlay() {
    player.paused = false
    cancelAnimationFrame(raf)
    raf = requestAnimationFrame(frame)
  }
  function onPause() {
    player.paused = true
    cancelAnimationFrame(raf)
    syncTime()
  }

  function onScrubInput(e: Event) {
    scrubbing = true
    scrubValue = Number((e.currentTarget as HTMLInputElement).value)
    player.seek(scrubValue)
  }

  $effect(() => () => cancelAnimationFrame(raf))

  // The picture is letterboxed (landscape) or pillarboxed (portrait) inside the
  // stage; subtitles belong on the picture, not the black bars.
  let stageW = $state(0)
  let stageH = $state(0)
  let videoW = $state(0)
  let videoH = $state(0)
  const picture = $derived.by(() => {
    if (!stageW || !stageH || !videoW || !videoH) return null
    const scale = Math.min(stageW / videoW, stageH / videoH)
    const w = videoW * scale
    const h = videoH * scale
    return { left: (stageW - w) / 2, top: (stageH - h) / 2, width: w, height: h }
  })
</script>

<div class="player panel">
  <div class="stage" bind:clientWidth={stageW} bind:clientHeight={stageH}>
    {#if video.current}
      {#key video.current.src}
        <!-- svelte-ignore a11y_media_has_caption (captions are drawn by the overlay below) -->
        <video
          bind:this={player.el}
          bind:duration={player.duration}
          src={video.current.src}
          preload="auto"
          onclick={() => player.toggle()}
          onplay={onPlay}
          onpause={onPause}
          onended={onPause}
          ontimeupdate={syncTime}
          onseeked={syncTime}
          onloadedmetadata={(e) => {
            // A newly opened video starts paused at 0:00.
            cancelAnimationFrame(raf)
            player.paused = true
            videoW = e.currentTarget.videoWidth
            videoH = e.currentTarget.videoHeight
            syncTime()
          }}
        ></video>
      {/key}
      {#if cues.active && picture}
        <div
          class="picture"
          style="left: {picture.left}px; top: {picture.top}px; width: {picture.width}px; height: {picture.height}px; --caption-size: {Math.max(14, Math.min(26, picture.width * 0.045))}px"
        >
          <div class="overlay" aria-live="polite">
            <span>{cues.active.text}</span>
          </div>
        </div>
      {/if}
    {:else}
      <div class="empty">
        <svg width="40" height="40" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="2.5" y="5" width="14" height="14" rx="3" fill="none" stroke="currentColor" stroke-width="1.4" />
          <path d="M16.5 10.5 21.5 7.5v9l-5-3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
        </svg>
        <p class="title">{video.loading ? video.status : 'Drop a video here'}</p>
        <p class="hint">MP4, MOV, MKV, AVI, WMV and more · up to 5 minutes</p>
      </div>
    {/if}
  </div>

  {#if video.current}
    <div class="controls">
      <button class="play" onclick={() => player.toggle()} aria-label={player.paused ? 'Play' : 'Pause'}>
        {#if player.paused}
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5v11l9-5.5z" fill="currentColor" /></svg>
        {:else}
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
            <rect x="3.5" y="2.5" width="3" height="11" rx="1" fill="currentColor" />
            <rect x="9.5" y="2.5" width="3" height="11" rx="1" fill="currentColor" />
          </svg>
        {/if}
      </button>
      <input
        class="scrubber"
        type="range"
        min="0"
        max={player.duration || 0}
        step="0.01"
        value={shownTime}
        style="--p: {progress}%"
        aria-label="Seek"
        oninput={onScrubInput}
        onchange={() => (scrubbing = false)}
      />
      <span class="time">{formatClock(shownTime)} / {formatClock(player.duration)}</span>
    </div>
  {/if}
</div>

<style>
  .player {
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow: hidden;
  }

  .stage {
    position: relative;
    flex: 1;
    display: grid;
    place-items: center;
    min-height: 0;
    margin: 8px;
    border-radius: var(--radius);
    background: var(--video-bg);
    overflow: hidden;
  }

  /* Absolutely positioned so the video's intrinsic size (e.g. 1440×2560
     portrait) can't grow the stage; object-fit letterboxes inside it. */
  video {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
  }

  /* The rectangle the picture actually occupies inside the stage. */
  .picture {
    position: absolute;
    pointer-events: none;
  }

  .overlay {
    position: absolute;
    left: 5%;
    right: 5%;
    bottom: 7%;
    display: flex;
    justify-content: center;
  }

  .overlay span {
    padding: 0.2em 0.55em;
    border-radius: 6px;
    background: rgba(0, 0, 0, 0.62);
    color: #fff;
    font-size: var(--caption-size, 18px);
    font-weight: 500;
    line-height: 1.35;
    text-align: center;
    white-space: pre-line;
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.6);
  }

  .empty {
    display: grid;
    justify-items: center;
    gap: 4px;
    color: #8e8e93;
    text-align: center;
  }

  .empty p {
    margin: 0;
  }

  .title {
    margin-top: 8px !important;
    color: #f5f5f7;
    font-size: 15px;
    font-weight: 500;
  }

  .hint {
    font-size: 12px;
  }

  .controls {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 0 14px 10px;
  }

  .play {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border: 0;
    border-radius: 50%;
    background: var(--surface-hover);
    color: var(--text);
  }

  .play:hover {
    background: var(--accent-soft);
    color: var(--accent-text);
  }

  .time {
    min-width: 88px;
    text-align: right;
    font-variant-numeric: tabular-nums;
    color: var(--text-2);
  }

  .scrubber {
    flex: 1;
    height: 16px;
    margin: 0;
    appearance: none;
    background: transparent;
  }

  .scrubber::-webkit-slider-runnable-track {
    height: 4px;
    border-radius: 2px;
    background: linear-gradient(to right, var(--accent) var(--p), var(--border) var(--p));
  }

  .scrubber::-webkit-slider-thumb {
    appearance: none;
    width: 14px;
    height: 14px;
    margin-top: -5px;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.2), 0 1px 3px rgba(0, 0, 0, 0.3);
    transition: transform 0.12s var(--ease);
  }

  .scrubber:hover::-webkit-slider-thumb {
    transform: scale(1.15);
  }
</style>
