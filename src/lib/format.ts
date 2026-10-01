/** Formats seconds as m:ss (or h:mm:ss) for player readouts. */
export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0
  const total = Math.floor(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

/** Splits a Windows/POSIX path into file name and parent folder. */
export function splitPath(path: string): { name: string; folder: string } {
  const i = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return { name: path.slice(i + 1), folder: i > 0 ? path.slice(0, i) : '' }
}
