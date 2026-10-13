import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { extractAudio } from '../audio'
import type { Segment } from '../segment'
import { cues } from './cues.svelte'
import { exporter } from './export.svelte'
import { player } from './player.svelte'

export type ModelId = 'small' | 'large'
export type LangId = 'auto' | 'th' | 'en'

export interface ModelInfo {
  id: ModelId
  label: string
  installed: boolean
}

interface TranscribeResult {
  language: string
  segments: Segment[]
}

export type Phase = 'idle' | 'extracting' | 'transcribing' | 'done' | 'cancelled' | 'error'

const PREFS_KEY = 'subgen.prefs'

function readPrefs(): { model?: ModelId; lang?: LangId } {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') ?? {}
  } catch {
    return {}
  }
}

const savedPrefs = readPrefs()

class TranscriptionStore {
  // Thai by default; Large suits Thai, so it's preferred when installed (see refreshModels).
  model = $state<ModelId>(savedPrefs.model ?? 'large')
  lang = $state<LangId>(savedPrefs.lang ?? 'th')
  models = $state<ModelInfo[]>([])

  phase = $state<Phase>('idle')
  /** 0–100 during the transcribing phase */
  progress = $state(0)
  error = $state<string | null>(null)
  segments = $state<Segment[]>([])
  detectedLang = $state<string | null>(null)
  elapsedMs = $state(0)

  running = $derived(this.phase === 'extracting' || this.phase === 'transcribing')

  private abort: AbortController | null = null
  /** Bumped on every start/cancel so a stale run's result is ignored. */
  private runId = 0
  /**
   * whisper.cpp only checks the cancel flag between 30 s windows, so a
   * cancelled run can linger for a few seconds; the next run waits for it.
   */
  private inflight: Promise<unknown> | null = null

  constructor() {
    listen<number>('transcribe-progress', (e) => {
      if (this.phase === 'transcribing') this.progress = Math.max(this.progress, e.payload)
    })
  }

  async refreshModels() {
    try {
      this.models = await invoke<ModelInfo[]>('list_models')
      if (!this.isInstalled(this.model)) {
        // Prefer Large for Thai, otherwise the first (smallest) installed model.
        const fallback =
          this.lang === 'th' && this.isInstalled('large') ? 'large' : this.models.find((m) => m.installed)?.id
        if (fallback) this.model = fallback
      }
    } catch (e) {
      console.error('list_models failed', e)
    }
  }

  isInstalled(id: ModelId) {
    return !!this.models.find((m) => m.id === id)?.installed
  }

  /** Small can't handle Thai, so choosing Thai switches to Large when it's installed. */
  setLang(lang: LangId) {
    this.lang = lang
    if (lang === 'th' && this.isInstalled('large')) this.model = 'large'
    this.savePrefs()
  }

  savePrefs() {
    try {
      localStorage.setItem(
        PREFS_KEY,
        JSON.stringify({ model: this.model, lang: this.lang }),
      )
    } catch {
      // Preferences are a convenience; ignore storage failures.
    }
  }

  /** Clears the result, e.g. when a different video is opened. */
  reset() {
    if (this.running) this.cancel()
    this.phase = 'idle'
    this.progress = 0
    this.error = null
    this.segments = []
    this.detectedLang = null
    cues.clear()
    exporter.reset()
  }

  async start(path: string, src: string) {
    if (this.running) return
    this.savePrefs()
    const run = ++this.runId
    this.abort = new AbortController()
    const signal = this.abort.signal
    const t0 = performance.now()

    this.phase = 'extracting'
    this.progress = 0
    this.error = null
    this.segments = []
    this.detectedLang = null

    try {
      const samples = await extractAudio(path, src, signal)
      // Let a cancelled run finish unwinding in the backend first.
      if (this.inflight) await this.inflight
      if (run !== this.runId) return

      this.phase = 'transcribing'
      // Raw binary IPC: ~19 MB for 5 minutes instead of a huge JSON array.
      const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)
      const call = invoke<TranscribeResult>('transcribe', bytes, {
        headers: {
          'x-model': this.model,
          'x-lang': this.lang,
        },
      })
      this.inflight = call.catch(() => {})
      const result = await call
      if (run !== this.runId) return

      this.segments = result.segments
      this.detectedLang = result.language
      this.progress = 100
      this.phase = 'done'
      cues.load(result.segments)
      exporter.reset()
      // Start review from the beginning with transcript sync on.
      player.rewind()
    } catch (e) {
      if (run !== this.runId) return
      const msg = e instanceof Error ? e.message : String(e)
      if (signal.aborted || msg === 'cancelled') {
        this.phase = 'cancelled'
      } else {
        this.error = msg
        this.phase = 'error'
      }
    } finally {
      if (run === this.runId) {
        this.elapsedMs = performance.now() - t0
        this.abort = null
      }
    }
  }

  /** Cancels immediately in the UI; the backend stops at its next checkpoint. */
  cancel() {
    if (!this.running) return
    const wasTranscribing = this.phase === 'transcribing'
    this.runId++
    this.abort?.abort()
    this.abort = null
    this.phase = 'cancelled'
    this.progress = 0
    if (wasTranscribing) invoke('cancel_transcription').catch(() => {})
  }
}

export const transcription = new TranscriptionStore()
