import { describe, expect, it } from 'vitest'
import { localBook, resumeBook } from './catalog'

const local = localBook({
  bookId: 7,
  title: 'North',
  authors: ['E. Fox'],
  progress: 0,
  hasCover: true,
  fileId: 1,
  fileFormat: 'm4b',
  readFileId: 3,
  readFileFormat: 'epub',
  readAlongFileId: null,
  hasAudio: true,
  lastReadAt: '2026-11-12T10:00:00Z',
})

describe('Hearth shelves', () => {
  it('keeps independent audio and text formats and a rewind to zero', () => {
    expect(local.formats).toEqual(['epub', 'Audio'])
    expect(local.progress).toBe(0)
  })
  it('keeps the catalog identity for a nomination', () => {
    expect(localBook({ id: 9, title: 'Dawn', authors: ['A. Finch'], formats: ['epub'] })).toMatchObject({ id: 9, title: 'Dawn', byline: 'A. Finch' })
  })
})

it('links each mode of a mixed book to its own file and position', () => {
  const book = resumeBook({
    bookId: 7,
    title: 'North',
    authors: [],
    progress: 55,
    hasCover: true,
    fileId: 3,
    fileFormat: 'epub',
    readFileId: 4,
    readFileFormat: 'pdf',
    readAlongFileId: 3,
    hasAudio: true,
    positions: [3, 4].map((fileId) => ({
      fileId,
      percentage: fileId === 4 ? 0 : 42,
      cfi: null,
      pageNumber: 1,
      positionSeconds: null,
      mediaOverlaySectionIndex: null,
      mediaOverlayFragment: null,
      narrationUpdatedAt: null,
      narrationPercentage: fileId === 3 ? 19 : null,
      updatedAt: '2026-12-12T09:00:00Z',
      textUpdatedAt: null,
    })),
    audioFile: { id: 5, format: 'm4b' },
    audioPosition: {
      currentFileId: 5,
      assetId: 'asset',
      globalPositionMs: 11000,
      totalDurationMs: 20000,
      positionSeconds: 11,
      percentage: 55,
      updatedAt: '2026-12-12T09:00:00Z',
      revision: 1,
      operationId: null,
      manifestRevision: null,
    },
  })
  expect(book.actions).toEqual([
    { label: 'Read', fileId: 4, format: 'pdf', percentage: 0 },
    { label: 'Listen', fileId: 5, format: 'm4b', percentage: 55 },
    { label: 'Read along', fileId: 3, format: 'epub', percentage: 19 },
  ])
})
