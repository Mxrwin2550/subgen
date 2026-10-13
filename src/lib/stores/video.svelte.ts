import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import { formatClock } from '../format'

export const MAX_DURATION_S = 300
/** Same list as SUPPORTED_EXTENSIONS in src-tauri/src/video.rs. */
export const VIDEO_EXTENSIONS = [
  'mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', 'wmv', 'flv', 'mpg', 'mpeg', 'm2v', 'mts', 'm2ts', 'ts',
  '3gp', '3g2', 'ogv', 'vob', 'asf', 'dv', 'mxf', 'f4v', 'divx', 'hevc',
]

const RECENTS_KEY = 'subgen.recentVideos'
const MAX_RECENTS = 5

export interface LoadedVideo {
  path: string
  name: string
  size: number
  /** asset:// URL the <video> element streams from: the file itself, or a preview copy */
  src: string
  duration: number
}

interface VideoInfo {
  path: string
  name: string
  size: number
}

interface Preview {
  path: string
  duration: number
}

function readRecents(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENTS_KEY) ?? '[]')
    return Array.isArray(list) ? list.filter((p) => typeof p === 'string') : []
  } catch {
    return []
  }
}

function writeRecents(list: string[]) {
  try {
    localStorage.setItem(RECENTS_KEY, JSON.stringify(list))
  } catch {
    // Recents are a convenience; ignore storage failures.
  }
}

/**
 * Loads only the metadata of a video to learn its duration, without showing it.
 * Rejects when the WebView can't show the picture (unknown container or codec,
 * e.g. MKV/AVI, or HEVC on Windows where only the audio would play).
 */
function probeDuration(src: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = document.createElement('video')
    probe.preload = 'metadata'
    probe.muted = true
    const done = () => {
      probe.removeAttribute('src')
      probe.load()
    }
    probe.onloadedmetadata = () => {
      const d = probe.duration
      const hasPicture = probe.videoWidth > 0
      done()
      if (hasPicture) resolve(d)
      else reject(new Error('unplayable'))
    }
    probe.onerror = () => {
      done()
      reject(new Error('unplayable'))
    }
    probe.src = src
  })
}

class VideoStore {
  current = $state<LoadedVideo | null>(null)
  loading = $state(false)
  /** What's happening while loading, for the UI. */
  status = $state('Opening video…')
  error = $state<string | null>(null)
  recents = $state<string[]>(readRecents())

  /** Validates and opens a video by path. The previous video stays if this one is rejected. */
  async open(path: string) {
    if (this.loading) return
    this.loading = true
    this.status = 'Opening video…'
    this.error = null
    try {
      let info: VideoInfo
      try {
        info = await invoke<VideoInfo>('open_video', { path })
      } catch (e) {
        if (String(e).includes('could not be found')) this.forget(path)
        throw new Error(String(e))
      }

      let src = convertFileSrc(info.path)
      let duration: number
      try {
        duration = await probeDuration(src)
      } catch {
        // The WebView can't play it: show a preview copy made by FFmpeg instead.
        // Transcription and the .srt still use the original file.
        this.status = 'Preparing video for playback…'
        const preview = await invoke<Preview>('make_preview', { path: info.path }).catch((e) => {
          throw new Error(String(e))
        })
        src = convertFileSrc(preview.path)
        duration = await probeDuration(src).catch(() => preview.duration)
      }

      if (!Number.isFinite(duration) || duration <= 0) {
        throw new Error(`Couldn't read the length of “${info.name}”.`)
      }
      if (duration > MAX_DURATION_S + 0.5) {
        throw new Error(
          `“${info.name}” is ${formatClock(duration)} long. SubGen handles videos up to 5 minutes.`,
        )
      }

      this.current = { ...info, src, duration }
      this.remember(info.path)
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    } finally {
      this.loading = false
    }
  }

  dismissError() {
    this.error = null
  }

  clearRecents() {
    this.recents = []
    writeRecents(this.recents)
  }

  private remember(path: string) {
    const key = path.toLowerCase()
    this.recents = [path, ...this.recents.filter((p) => p.toLowerCase() !== key)].slice(0, MAX_RECENTS)
    writeRecents(this.recents)
  }

  private forget(path: string) {
    this.recents = this.recents.filter((p) => p !== path)
    writeRecents(this.recents)
  }
}

export const video = new VideoStore()
