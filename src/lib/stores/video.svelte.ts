import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import { formatClock } from '../format'

export const MAX_DURATION_S = 300
export const VIDEO_EXTENSIONS = ['mp4', 'mov', 'm4v', 'webm']

const RECENTS_KEY = 'subtly.recentVideos'
const MAX_RECENTS = 5

export interface LoadedVideo {
  path: string
  name: string
  size: number
  /** asset:// URL the <video> element streams from */
  src: string
  duration: number
}

interface VideoInfo {
  path: string
  name: string
  size: number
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

/** Loads only the metadata of a video to learn its duration, without showing it. */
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
      done()
      resolve(d)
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
  error = $state<string | null>(null)
  recents = $state<string[]>(readRecents())

  /** Validates and opens a video by path. The previous video stays if this one is rejected. */
  async open(path: string) {
    if (this.loading) return
    this.loading = true
    this.error = null
    try {
      let info: VideoInfo
      try {
        info = await invoke<VideoInfo>('open_video', { path })
      } catch (e) {
        if (String(e).includes('could not be found')) this.forget(path)
        throw new Error(String(e))
      }

      const src = convertFileSrc(info.path)
      let duration: number
      try {
        duration = await probeDuration(src)
      } catch {
        throw new Error(
          `“${info.name}” can't be played. Its codec may not be supported — try an H.264 MP4.`,
        )
      }

      if (!Number.isFinite(duration) || duration <= 0) {
        throw new Error(`Couldn't read the length of “${info.name}”.`)
      }
      if (duration > MAX_DURATION_S + 0.5) {
        throw new Error(
          `“${info.name}” is ${formatClock(duration)} long. Subtly handles videos up to 5 minutes.`,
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
