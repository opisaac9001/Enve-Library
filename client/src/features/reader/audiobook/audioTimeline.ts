type Track = { durationMs: number | null }

export function trackOffset(tracks: Track[], seconds: number) {
  let remaining = Math.max(0, seconds)
  for (const [fileIndex, track] of tracks.entries()) {
    const length = (track.durationMs ?? 0) / 1000
    if (!length || remaining < length) return { fileIndex, posInFile: remaining }
    if (fileIndex === tracks.length - 1) return { fileIndex, posInFile: length }
    remaining -= length
  }
  return null
}

export function replayOffset(tracks: Track[], index: number, seconds: number, chapters: { startMs: number }[]) {
  if (!tracks[index] || tracks.some((track) => !track.durationMs)) return null
  const absolute = tracks.slice(0, index).reduce((sum, track) => sum + track.durationMs!, 0) + Math.round(seconds * 1000)
  const start = chapters.reduce((at, ch) => (ch.startMs <= absolute ? Math.max(at, ch.startMs) : at), 0)
  return trackOffset(tracks, Math.max(start, absolute - 30_000) / 1000)
}
