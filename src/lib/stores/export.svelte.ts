import { invoke } from '@tauri-apps/api/core'
import { save } from '@tauri-apps/plugin-dialog'
import { startDrag } from '@crabnebula/tauri-plugin-drag'
import { toSrt } from '../srt'
import { splitPath } from '../format'
import { joinPath } from '../platform'
import { cues } from './cues.svelte'
import { video } from './video.svelte'

interface ExportPaths {
  srt: string
  icon: string
}

/** File name the .srt gets: the video's name with an .srt extension. */
export function srtName(videoName: string): string {
  const dot = videoName.lastIndexOf('.')
  return `${dot > 0 ? videoName.slice(0, dot) : videoName || 'subtitles'}.srt`
}

class ExportStore {
  /** cues.version when the user pressed Confirm; null until then. */
  confirmedVersion = $state<number | null>(null)
  paths = $state<ExportPaths | null>(null)
  busy = $state(false)
  error = $state<string | null>(null)
  /** Short success note, e.g. where the file was saved. */
  note = $state<string | null>(null)

  /**
   * Confirmed, and nothing changed since: any edit (text, timing, Modify tools,
   * words per line, undo/redo) cancels it, and Save / drag wait for a new Confirm.
   */
  confirmed = $derived(this.confirmedVersion !== null && cues.version === this.confirmedVersion)
  fileName = $derived(video.current ? srtName(video.current.name) : 'subtitles.srt')
  hasContent = $derived(cues.list.some((c) => c.text.trim()))

  private writtenVersion = -1

  reset() {
    this.confirmedVersion = null
    this.paths = null
    this.error = null
    this.note = null
    this.writtenVersion = -1
  }

  /** Writes the current cues to the export file if they changed since the last write. */
  async sync(): Promise<ExportPaths> {
    if (this.paths && this.writtenVersion === cues.version) return this.paths
    const version = cues.version
    const paths = await invoke<ExportPaths>('write_export', {
      videoName: video.current?.name ?? 'subtitles',
      contents: toSrt(cues.list),
    })
    this.paths = paths
    this.writtenVersion = version
    return paths
  }

  async confirm() {
    if (!this.hasContent || this.confirmed) return
    await this.run(async () => {
      await this.sync()
      this.confirmedVersion = cues.version
      this.note = 'Ready to save or drag into CapCut'
    })
  }

  async saveAs() {
    if (!this.confirmed) return
    await this.run(async () => {
      const folder = video.current ? splitPath(video.current.path).folder : ''
      const target = await save({
        title: 'Save subtitles',
        defaultPath: joinPath(folder, this.fileName),
        filters: [{ name: 'SubRip subtitles', extensions: ['srt'] }],
      })
      if (!target) return
      const path = /\.srt$/i.test(target) ? target : `${target}.srt`
      await invoke('save_srt', { path, contents: toSrt(cues.list) })
      this.note = `Saved to ${path}`
    })
  }

  /** Starts a native OS drag of the .srt file (call from pointerdown/drag gesture). */
  async drag() {
    if (!this.confirmed) return
    try {
      const paths = await this.sync()
      await startDrag({ item: [paths.srt], icon: paths.icon, mode: 'copy' })
    } catch (e) {
      this.error = `Couldn't start dragging: ${e instanceof Error ? e.message : String(e)}`
    }
  }

  private async run(action: () => Promise<void>) {
    this.busy = true
    this.error = null
    this.note = null
    try {
      await action()
      // Let the success note fade back to the normal status after a while.
      const shown = this.note
      if (shown) setTimeout(() => this.note === shown && (this.note = null), 6000)
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    } finally {
      this.busy = false
    }
  }
}

export const exporter = new ExportStore()
