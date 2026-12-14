import { mediaTypes } from './media.mjs'

export const ebookFormats = new Set(['epub', 'pdf', 'cbz', 'cbr'])
export const ebooks = "(b.type IN ('EPUB','PDF') OR (b.type='CBX' AND b.extension IN ('cbz','cbr')))"
export const kinds = `(b.type='AUDIOBOOK' OR ${ebooks})`

function fileMetadata(filename, size) {
  const dot = filename.lastIndexOf('.')
  return { filename, ext: dot > 0 ? filename.slice(dot).toLowerCase() : '', path: filename, relPath: filename, size }
}

export function absTracks(book, manifest) {
  if (!manifest) return []
  const file = book.files.find((f) => f.id === manifest.assets[0].fileId)
  const single = manifest.assets.length === 1 && !file.folder
  const width = String(manifest.assets.length).length
  return manifest.assets.map((asset) => {
    const filename = single ? file.filename : String(asset.sequence + 1).padStart(width, '0') + '.' + asset.format
    return {
      index: asset.sequence + 1,
      ino: asset.assetId,
      startOffset: asset.startMs / 1000,
      duration: asset.durationMs / 1000,
      title: filename,
      contentUrl: `/api/items/${book.id}/file/${asset.assetId}`,
      mimeType: mediaTypes[asset.format] ?? 'application/octet-stream',
      codec: null,
      metadata: fileMetadata(filename, asset.sizeBytes),
    }
  })
}

export function absMetadata(book, credits, expanded) {
  const sequence = book.seriesIndex == null ? null : String(book.seriesIndex)
  const { authors, narrators, series } = credits
  const authorName = authors.map(author => author.name).join(', ')
  return {
    title: book.title,
    titleIgnorePrefix: book.title,
    authorNameLF: authorName,
    subtitle: book.subtitle ?? null,
    authorName,
    narratorName: narrators.join(', '),
    seriesName: series ? series.name + (sequence ? ' #' + sequence : '') : '',
    genres: book.genres,
    publishedYear: book.publishedYear ? String(book.publishedYear) : null,
    publisher: book.publisher ?? null,
    description: book.description ?? null,
    isbn: book.isbn13 ?? null,
    asin: book.audibleId ?? null,
    language: book.language ?? null,
    explicit: false,
    abridged: false,
    ...(expanded && {
      authors, narrators,
      series: series ? [{ ...series, sequence }] : [],
      descriptionPlain: book.description ?? null,
    }),
  }
}

export function absItem(book, manifest, { expanded = false, progress, sizeBytes, credits }) {
  const id = String(book.id)
  const at = Date.parse(book.addedAt) || 0
  const tracks = absTracks(book, manifest)
  const source = book.files[0]
  const ebookFile = source && ebookFormats.has(source.format) ? {
    ino: String(source.id),
    metadata: fileMetadata(source.filename, sizeBytes ?? source.sizeKiB * 1024),
    ebookFormat: source.format,
    addedAt: at,
    updatedAt: at,
  } : null
  const size = tracks.reduce((sum, t) => sum + t.metadata.size, 0) + (ebookFile?.metadata.size ?? 0)
  const chapters = (manifest?.chapters ?? []).map((c, i, all) => ({
    id: i,
    start: c.startMs / 1000,
    end: (all[i + 1]?.startMs ?? manifest.totalDurationMs) / 1000,
    title: c.title,
  }))
  const media = {
    id,
    metadata: absMetadata(book, credits, expanded),
    coverPath: book.hasCover === false ? null : `/api/items/${id}/cover`,
    tags: book.tags,
    numTracks: tracks.length,
    numAudioFiles: tracks.length,
    numChapters: chapters.length,
    duration: manifest ? manifest.totalDurationMs / 1000 : 0,
    size,
    ebookFormat: ebookFile?.ebookFormat,
  }
  const libraryFiles = [
    ...tracks.map((t) => ({ ino: t.ino, metadata: t.metadata, addedAt: at, updatedAt: at, fileType: 'audio' })),
    ...(ebookFile ? [{ ino: ebookFile.ino, metadata: ebookFile.metadata, addedAt: at, updatedAt: at, fileType: 'ebook' }] : []),
  ]
  const item = {
    id,
    ino: id,
    oldLibraryItemId: null,
    libraryId: String(book.libraryId),
    folderId: String(book.libraryId),
    path: '',
    relPath: '',
    isFile: !book.files.some((f) => f.folder),
    mtimeMs: at,
    ctimeMs: at,
    birthtimeMs: at,
    addedAt: at,
    updatedAt: at,
    isMissing: false,
    isInvalid: false,
    mediaType: 'book',
    media,
    numFiles: libraryFiles.length,
    size,
    ...(progress && { userMediaProgress: progress }),
  }
  if (!expanded) return item
  return {
    ...item,
    lastScan: null,
    scanVersion: null,
    media: {
      ...media,
      libraryItemId: id,
      audioFiles: tracks.map(({ index, ino, duration, mimeType, codec, metadata }) => (
        { index, ino, duration, mimeType, codec, metadata, manuallyVerified: false, exclude: false, addedAt: at, updatedAt: at }
      )),
      chapters,
      ebookFile,
      tracks,
    },
    libraryFiles,
  }
}
