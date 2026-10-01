/** Playback state shared between the video player, transcript and overlay. */
class PlayerStore {
  el = $state<HTMLVideoElement | null>(null)
  currentTime = $state(0)
  duration = $state(0)
  paused = $state(true)
  /** When set, playback loops within this range ("Play this line"). */
  loop = $state<{ start: number; end: number } | null>(null)

  /** Plays a range on repeat until stopLoop() is called. */
  playLoop(start: number, end: number) {
    this.loop = { start, end }
    this.seek(start)
    this.play()
  }

  stopLoop() {
    if (!this.loop) return
    this.loop = null
    this.pause()
  }

  /** Called on every time update; wraps around inside an active loop. */
  enforceLoop() {
    const l = this.loop
    if (l && this.el && (this.currentTime >= l.end || this.currentTime < l.start - 0.25)) {
      this.seek(l.start)
    }
  }

  seek(time: number) {
    const t = Math.max(0, Math.min(time, this.duration || time))
    this.currentTime = t
    if (this.el) this.el.currentTime = t
  }

  /**
   * Seeks to the start of a line. The media element can report a hair less than
   * the requested time (16.72 → 16.719999), which would still show the previous
   * line, so land 1 ms inside.
   */
  seekToLine(start: number) {
    this.seek(start + 0.001)
  }

  play() {
    this.el?.play()
  }

  pause() {
    this.el?.pause()
  }

  toggle() {
    if (!this.el) return
    if (this.el.paused) this.el.play()
    else this.el.pause()
  }

  /** Stops playback and rewinds to 0:00. */
  rewind() {
    this.pause()
    this.seek(0)
  }
}

export const player = new PlayerStore()
