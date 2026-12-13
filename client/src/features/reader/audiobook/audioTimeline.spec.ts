import { describe, it, expect } from 'vitest'
import { trackOffset, replayOffset } from './audioTimeline'
const tracks = [{ durationMs: 60000 }, { durationMs: 120000 }]
describe('audiobook timeline', () => {
  it('moves across boundaries, including the exact start of a track', () => {
    expect(trackOffset(tracks, 60)).toEqual({ fileIndex: 1, posInFile: 0 })
    expect(trackOffset(tracks, 75)).toEqual({ fileIndex: 1, posInFile: 15 })
    expect(trackOffset(tracks, 190)).toEqual({ fileIndex: 1, posInFile: 120 })
    expect(trackOffset(tracks, -2)).toEqual({ fileIndex: 0, posInFile: 0 })
  })
  it('allows a recap across tracks without crossing the current chapter', () => {
    expect(replayOffset(tracks, 1, 10, [{ startMs: 1000 }])).toEqual({ fileIndex: 0, posInFile: 40 })
    expect(replayOffset(tracks, 1, 10, [{ startMs: 61000 }])).toEqual({ fileIndex: 1, posInFile: 1 })
    expect(replayOffset([{ durationMs: null }, ...tracks], 1, 10, [])).toBeNull()
    expect(replayOffset(tracks, -1, 10, [])).toBeNull()
  })
})
