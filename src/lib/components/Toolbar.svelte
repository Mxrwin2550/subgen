<script lang="ts">
  import { open } from '@tauri-apps/plugin-dialog'
  import { video, VIDEO_EXTENSIONS } from '../stores/video.svelte'
  import { splitPath } from '../format'
  import { transcription, type LangId } from '../stores/transcription.svelte'
  import { isCommandKey, shortcut } from '../platform'
  const busy = $derived(video.loading || transcription.running)
  // whisper.cpp reports progress only after each 30 s window, so spin until the first report.
  const indeterminate = $derived(transcription.phase === 'extracting' || transcription.progress === 0)
  const ringDash = $derived(`${(transcription.progress / 100) * 50.27} 50.27`)

  function startTranscription() {
    if (video.current && !transcription.running) transcription.start(video.current.path, video.current.src)
  }

  let menuOpen = $state(false)
  let menuEl = $state<HTMLElement>()

  async function chooseFile() {
    menuOpen = false
    const picked = await open({
      multiple: false,
      directory: false,
      // Both cases: iPhones name files IMG_1234.MOV.
      filters: [{ name: 'Video', extensions: [...VIDEO_EXTENSIONS, ...VIDEO_EXTENSIONS.map((e) => e.toUpperCase())] }],
    })
    if (typeof picked === 'string') await video.open(picked)
  }

  function openRecent(path: string) {
    menuOpen = false
    video.open(path)
  }

  function onWindowPointerDown(e: PointerEvent) {
    if (menuOpen && menuEl && !menuEl.contains(e.target as Node)) menuOpen = false
  }

  function onWindowKeydown(e: KeyboardEvent) {
    if (menuOpen && e.key === 'Escape') menuOpen = false
  }
</script>

<svelte:window onpointerdown={onWindowPointerDown} onkeydown={onWindowKeydown} />

<header class="toolbar panel">
  <div class="upload" bind:this={menuEl}>
    <button
      class="btn"
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      disabled={busy}
      onclick={() => (menuOpen = !menuOpen)}
    >
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M8 11V2M4.5 5.5 8 2l3.5 3.5M2.5 10.5v2a1.5 1.5 0 0 0 1.5 1.5h8a1.5 1.5 0 0 0 1.5-1.5v-2"
          fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
      {video.loading ? 'Opening…' : 'Upload video'}
      <svg class="chev" width="10" height="6" viewBox="0 0 10 6" aria-hidden="true">
        <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>

    {#if menuOpen}
      <div class="menu" role="menu">
        <button class="item" role="menuitem" onclick={chooseFile}>
          Choose file…
          <span class="kbd">{shortcut('O')}</span>
        </button>
        <div class="sep"></div>
        <div class="label">Recent</div>
        {#each video.recents as path (path)}
          {@const p = splitPath(path)}
          <button class="item recent" role="menuitem" title={path} onclick={() => openRecent(path)}>
            <span class="name">{p.name}</span>
            <span class="folder">{p.folder}</span>
          </button>
        {:else}
          <div class="none">No recent videos</div>
        {/each}
        {#if video.recents.length}
          <div class="sep"></div>
          <button class="item subtle" role="menuitem" onclick={() => video.clearRecents()}>Clear recent</button>
        {/if}
      </div>
    {/if}
  </div>

  <div class="spacer"></div>

  <label class="field">
    Model
    <select
      class="select"
      bind:value={transcription.model}
      disabled={transcription.running}
      onchange={() => transcription.savePrefs()}
    >
      {#each transcription.models as m (m.id)}
        <option value={m.id} disabled={!m.installed}>{m.label}{m.installed ? '' : ' (not installed)'}</option>
      {:else}
        <option value="small">Small</option>
      {/each}
    </select>
  </label>

  <label class="field">
    Language
    <select
      class="select"
      value={transcription.lang}
      disabled={transcription.running}
      onchange={(e) => transcription.setLang(e.currentTarget.value as LangId)}
    >
      <option value="auto">Auto</option>
      <option value="th">Thai</option>
      <option value="en">English</option>
    </select>
  </label>

  {#if transcription.running}
    <div class="running">
      <svg class="ring" class:spin={indeterminate} width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="10" cy="10" r="8" fill="none" stroke="var(--border)" stroke-width="2.5" />
        <circle
          cx="10" cy="10" r="8" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round"
          stroke-dasharray={indeterminate ? '12 50.27' : ringDash}
          transform="rotate(-90 10 10)"
        />
      </svg>
      <span class="pct">
        {#if transcription.phase === 'extracting'}
          Reading audio…
        {:else if transcription.progress === 0}
          Transcribing…
        {:else}
          {transcription.progress}%
        {/if}
      </span>
      <button class="btn" onclick={() => transcription.cancel()}>Cancel</button>
    </div>
  {:else}
    <button
      class="btn primary"
      disabled={!video.current || video.loading}
      title={video.current ? '' : 'Upload a video first'}
      onclick={startTranscription}
    >
      <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M4 2.5v11l9-5.5z" fill="currentColor" />
      </svg>
      {transcription.phase === 'done' ? 'Transcribe again' : 'Transcribe'}
    </button>
  {/if}
</header>

<svelte:document
  onkeydown={(e) => {
    if (isCommandKey(e) && e.key.toLowerCase() === 'o') {
      e.preventDefault()
      if (!busy) chooseFile()
    }
  }}
/>

<style>
  .toolbar {
    display: flex;
    align-items: center;
    gap: var(--gap);
    padding: 8px 10px;
    position: relative;
    z-index: 10;
  }

  .spacer {
    flex: 1;
  }

  .upload {
    position: relative;
  }

  .running {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }

  .ring circle:last-child {
    transition: stroke-dasharray 0.3s var(--ease);
  }

  .ring.spin {
    animation: spin 0.9s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  .pct {
    min-width: 92px;
    color: var(--text-2);
    font-variant-numeric: tabular-nums;
  }

  .chev {
    margin-left: 2px;
    color: var(--text-2);
  }

  .menu {
    position: absolute;
    top: calc(100% + 6px);
    left: 0;
    width: 300px;
    padding: 5px;
    background: var(--surface-2);
    backdrop-filter: blur(24px) saturate(1.6);
    border: 1px solid var(--border);
    border-radius: var(--radius);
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
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    padding: 6px 9px;
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    text-align: left;
  }

  .item:hover {
    background: var(--accent);
    color: var(--on-accent);
  }

  .item:hover .folder,
  .item:hover .kbd {
    color: inherit;
    opacity: 0.8;
  }

  .recent {
    flex-direction: column;
    align-items: stretch;
    gap: 0;
  }

  .name,
  .folder {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .folder,
  .kbd {
    font-size: 11px;
    color: var(--text-3);
  }

  .subtle {
    color: var(--text-2);
  }

  .sep {
    height: 1px;
    margin: 5px 4px;
    background: var(--border);
  }

  .label {
    padding: 2px 9px 4px;
    font-size: 11px;
    font-weight: 600;
    color: var(--text-3);
  }

  .none {
    padding: 4px 9px 6px;
    color: var(--text-3);
  }
</style>
