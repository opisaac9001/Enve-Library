import { check, digest } from './common.mjs'

const kinds = { EPUB: 'ebook', PDF: 'ebook', AUDIOBOOK: 'audiobook' }

const strings = (value) => (Array.isArray(value) ? value : value ? [value] : []).filter(v => typeof v === 'string' && v)

export function siloFileId(book, asset, hash) {
  const file = book.files[0]
  const identity = asset ? ['track', asset.assetId, asset.sizeBytes] : ['file', file.id, file.version, file.sizeKiB]
  return book.id + '-' + digest(JSON.stringify(['silo-file-v1', book.id, hash, ...identity])).slice(0, 32)
}

export function siloCard(row) {
  const type = kinds[row.type]
  check(type, 404, 'Item unavailable')
  const m = JSON.parse(row.metadata)
  const contentId = type + ':' + row.id
  const authors = strings(m.authors)
  const narrators = strings(m.narrator)
  return {
    content_id: contentId,
    title: m.title,
    type,
    ...(type === 'audiobook' && row.info && { duration_seconds: JSON.parse(row.info)?.durationMs / 1000 || undefined }),
    poster_url: `/api/v2/catalog/items/${contentId}/poster`,
    genres: strings(m.categories),
    keywords: strings(m.tags),
    status: 'matched',
    overview: m.description?.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() || undefined,
    original_language: m.language || undefined,
    year: Number(m.publishedDate?.slice(0, 4)) || undefined,
    added_at: new Date(row.added).toISOString(),
    sort_metrics: { author: authors[0], narrator: narrators[0], series_name: m.seriesName || undefined },
  }
}

function version(fileId, name, container, size, durationMs, addedAt) {
  return {
    file_id: fileId,
    file_name: name,
    container,
    file_size: size,
    duration: Math.round(durationMs / 1000),
    bitrate: durationMs ? Math.round((size * 8) / durationMs) : 0,
    added_at: addedAt,
    resolution: '',
    codec_video: '',
    codec_audio: '',
    hdr: false,
  }
}

export function siloDetail(row, book, media) {
  const card = siloCard(row)
  const file = book.files[0]
  const people = (names) => names.map(name => ({ name }))
  const series = book.seriesName ? {
    name: book.seriesName,
    entries: [{
      content_id: card.content_id, title: card.title, year: card.year,
      series_index: Number.isSafeInteger(book.seriesIndex) ? book.seriesIndex : undefined,
    }],
  } : undefined
  const shared = { authors: people(book.authors), publisher: book.publisher || undefined, series, related: { also_by_author: [], similar: [] } }
  const detail = { ...card, cast: [], crew: [], ratings: [], subtitles: [] }
  if (card.type === 'ebook')
    return { ...detail, versions: [version(siloFileId(book, null, row.hash), file.filename, file.format, row.bytes, 0, card.added_at)], ebook: shared }

  const single = media.assets.length === 1 && !file.folder
  const width = String(media.assets.length).length
  const versions = media.assets.map(asset => version(
    siloFileId(book, asset, row.hash),
    single ? file.filename : String(asset.sequence + 1).padStart(width, '0') + '.' + asset.format,
    asset.format, asset.sizeBytes, asset.durationMs, card.added_at,
  ))
  let chapter = 0
  for (const asset of media.assets) {
    const end = asset.startMs + asset.durationMs
    const chapters = []
    while (chapter < media.chapters.length && media.chapters[chapter].startMs < end) {
      const { title, startMs } = media.chapters[chapter]
      const next = media.chapters[chapter + 1]?.startMs ?? media.totalDurationMs
      chapters.push({
        index: chapters.length, title, start_seconds: Math.max(0, startMs - asset.startMs) / 1000,
        end_seconds: (Math.min(next, end) - asset.startMs) / 1000,
      })
      if (next > end) break
      chapter++
    }
    versions[asset.sequence].chapters = chapters
  }
  const total = Math.round(media.totalDurationMs / 1000)
  return {
    ...detail,
    duration_seconds: media.totalDurationMs / 1000,
    versions,
    playback_variants: [{
      variant_id: book.id + '-' + media.revision.slice(0, 24),
      default_file_id: versions[0].file_id,
      part_count: versions.length,
      total_duration: total,
      parts: versions.map((part, index) => ({
        part_index: index, default_file_id: part.file_id, total_duration: part.duration, versions: [part],
      })),
    }],
    audiobook: { ...shared, narrators: people(book.narrators), other_narrations: [], total_duration_seconds: total },
  }
}
