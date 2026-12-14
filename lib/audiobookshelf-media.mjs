import { check, digest } from './common.mjs'
import { sourceChapters } from './audio.mjs'
import { formats } from './local-formats.mjs'
import { conversion } from './ebook-conversion.mjs'
import { isbn } from './duplicate-matches.mjs'
import { configuredApi, sourceClient, sourceLibraries } from './audiobookshelf-live.mjs'
import { migrationMetadata } from './migration-metadata.mjs'
import { sourceText } from './audiobookshelf-source.mjs'

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const changed = 'The source, destination or access changed. Preview again.'
const clean = value => sourceText(value, 400).replace(/[\u0080-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').toWellFormed()
const names = rows => Array.isArray(rows) ? [...new Set(rows.slice(0, 80).map(row => clean(row).slice(0, 120)).filter(Boolean))] : []
export const fileStem = value => [...clean(value).replace(/[\\/:*?"<>|]/g, ' ').replace(/^[.\s]+/, '')].slice(0, 50).join('').trim() || 'Book'

function sourceId(value) {
  check(typeof value === 'string')
  const [id, suffix, ...rest] = value.split('.')
  check(uuid.test(id) && !rest.length && (suffix === undefined || /^s[a-f0-9]{24}$/.test(suffix)))
  return id
}

const supplementId = (id, ino) => id + '.s' + digest(ino).slice(0, 24)

function editions(item, supplements = false) {
  const { media } = item
  const audioFiles = Array.isArray(media.audioFiles) ? media.audioFiles : []
  const audio = audioFiles.filter(track => !track?.exclude)
  const included = new Set([...audio, media.ebookFile].filter(Boolean).map(file => String(file.ino)))
  const omitted = new Set()
  const libraryFiles = Array.isArray(item.libraryFiles) ? item.libraryFiles : []
  for (const file of [...audioFiles, ...libraryFiles]) {
    if (!file?.exclude && !file?.isSupplementary && !['audio', 'ebook'].includes(file?.fileType)) continue
    if (file?.ino != null && !included.has(String(file.ino))) omitted.add(String(file.ino))
  }
  const meta = media.metadata
  const series = Array.isArray(meta.series) ? meta.series[0] : null
  const catalog = migrationMetadata(meta, { seriesName: series?.name, sequence: series?.sequence, genres: meta.genres, tags: media.tags })
  const rows = []
  if (audio.length) rows.push(['audio', audio.sort((a, b) => a?.index - b?.index)])
  if (media.ebookFile) rows.push(['ebook', [media.ebookFile]])
  if (supplements && omitted.size) {
    const unique = new Map()
    for (const file of libraryFiles) {
      const ino = String(file?.ino)
      if (omitted.has(ino)) unique.set(ino, unique.has(ino) ? null : file)
    }
    const excluded = new Set(audioFiles.filter(track => track?.exclude).map(track => String(track.ino)))
    let count = 0
    for (const [ino, file] of unique) {
      if (file?.fileType !== 'ebook' || file.isSupplementary !== true || file.exclude || file.isInvalid || excluded.has(ino)) continue
      const { filename, ext, size } = file.metadata ?? {}
      const format = sourceText(ext, 12).replace(/^\./, '').toLowerCase()
      if (!['string', 'number'].includes(typeof file.ino) || !/^\d{1,32}$/.test(ino) || (typeof file.ino === 'number' && !Number.isSafeInteger(file.ino)) ||
        !formats.has(format) || formats.get(format) === 'AUDIOBOOK' || !Number.isSafeInteger(size) || size <= 0 ||
        typeof filename !== 'string' || !filename.trim() || !filename.toLowerCase().endsWith('.' + format) || /[\\/]/.test(filename)) continue
      rows.push(['ebook', [file], supplementId(item.id, ino)])
      omitted.delete(ino)
      if (++count === 20) break
    }
  }
  if (!rows.length) rows.push(['ebook', []])
  return rows.map(([kind, tracks, supplement], rowIndex) => {
    const parent = clean(meta.title) || 'Untitled'
    const title = supplement ? parent.slice(0, 345).toWellFormed() + ' — ' +
      fileStem(tracks[0].metadata.filename.replace(/\.[^.]+$/, '')) : parent
    const authors = names(Array.isArray(meta.authors) ? meta.authors.map(row => row?.name) : [])
    const narrator = kind === 'audio' ? names(meta.narrators) : []
    const publisher = clean(meta.publisher)
    const code = !supplement && isbn(meta.isbn)
    const asin = sourceText(meta.asin, 20).toUpperCase()
    const metadata = { title, ...(!supplement && catalog), ...(authors.length && { authors }), ...(narrator.length && { narrator }),
      ...(publisher && { publisher }), ...(code && { isbn13: code }),
      ...(kind === 'audio' && /^[A-Z0-9]{10}$/.test(asin) && { audibleId: asin }) }
    const files = tracks.map((track, index) => {
      const file = track?.metadata
      const ext = sourceText(file?.ext, 12).replace(/^\./, '').toLowerCase()
      const ino = String(track?.ino ?? '')
      const name = fileStem(sourceText(file?.filename).replace(/\.[^.]+$/, '')) + '.' + ext
      return { ino, ext, name, bytes: file?.size, modified: file?.mtimeMs, created: file?.ctimeMs, index: track?.index,
        valid: !track?.isInvalid && /^\d{1,32}$/.test(ino) && Number.isSafeInteger(file?.size) && file.size > 0 &&
          formats.has(ext) && (kind === 'audio' ? formats.get(ext) === 'AUDIOBOOK' &&
            (tracks.length === 1 || (Number.isSafeInteger(track.index) && (!index || track.index > tracks[index - 1]?.index))) :
            formats.get(ext) !== 'AUDIOBOOK' && (track.ebookFormat == null || sourceText(track.ebookFormat, 12).toLowerCase() === ext)) }
    })
    const bytes = files.reduce((sum, part) => sum + (Number.isSafeInteger(part.bytes) && part.bytes > 0 ? part.bytes : 0), 0)
    const extensions = [...new Set(files.map(part => part.ext.toUpperCase()).filter(Boolean))]
    const summary = { itemId: supplement || item.id, title, authors, kind,
      ...(supplement && { supplementary: true }),
      ...(!rowIndex && omitted.size && { extraFiles: omitted.size }), bytes: Number.isSafeInteger(bytes) ? bytes : 0,
      files: files.length, format: extensions.slice(0, 4).join(' + ') || 'Unknown' }
    let reason
    if (item.isInvalid || item.isMissing) reason = 'Repair or rescan the source before copying.'
    else if (!files.length || files.some(part => !part.valid) || new Set(files.map(f => f.ino)).size !== files.length)
      reason = 'Check source format, file details and track order. Only complete supported editions can be copied.'
    else if (files.length > 500 || bytes > 8 * 1024 ** 3) reason = 'This edition exceeds 500 files or 8 GiB.'
    else if (kind === 'ebook' && conversion.formats.includes(files[0].ext) && bytes > conversion.maxBytes)
      reason = 'Ebook conversion limit is 64 MiB'
    const chapters = kind === 'audio' ? sourceChapters(media.chapters,
      row => Number.isFinite(row.start) ? Math.round(row.start * 1000) : NaN) : undefined
    // Audiobookshelf can swap the primary ebook and a supplement without touching either file.
    const alternateId = kind === 'ebook' && !reason ? (supplement ? item.id : supplementId(item.id, files[0].ino)) : undefined
    return { summary, metadata, files, reason, chapters, alternateId }
  })
}

async function lookup(get, libraryId, ids) {
  if (!ids.length) return []
  const { libraryItems } = await get('items/batch/get', { libraryItemIds: ids })
  check(Array.isArray(libraryItems) && libraryItems.length === ids.length, 409, changed)
  const items = new Map(libraryItems.map(item => [item?.id, item]))
  return ids.flatMap(id => {
    const item = items.get(id)
    check(item?.libraryId === libraryId && item.mediaType === 'book' && item.media?.metadata, 409, changed)
    return editions(item, true)
  })
}

async function identity(get, libraryId) {
  const library = (await sourceLibraries(get)).find(row => row.id === libraryId)
  check(library, 403, 'Choose a book library available to this key.')
  const user = await get('me')
  check(typeof user.id === 'string' && uuid.test(user.id) && user.permissions?.download === true, 403,
    'The Audiobookshelf account needs download permission.')
  return { id: user.id, username: clean(user.username), name: library.name, canCompare: ['root', 'admin'].includes(user.type) }
}

export function audiobookshelfSource(url) {
  const base = configuredApi(url)
  return {
    id: 'audiobookshelf', name: 'Audiobookshelf', origin: new URL('../', base).href, key: base.href,
    references: editions,
    open(user, { apiKey, libraryId }, signal, itemIds) {
      check(typeof apiKey === 'string' && /^[A-Za-z0-9_.~+/=-]{8,4096}$/.test(apiKey), 400, 'Enter an Audiobookshelf API key')
      check(typeof libraryId === 'string' && uuid.test(libraryId))
      for (const itemId of itemIds) sourceId(itemId)
      const get = sourceClient(base, apiKey, fetch, signal)
      return {
        identity: () => identity(get, libraryId),
        readers: () => get('users'),
        async page(page, size) {
          const { results, total } = await get('libraries/' + libraryId + '/items?sort=addedAt&minified=1&limit=' + size + '&page=' + page)
          check(Array.isArray(results) && Number.isSafeInteger(total) && total >= 0 && total <= 1000000 &&
            results.length === Math.min(size, total - page * size) && (!page || results.length), 409, changed)
          const ids = results.map(row => row?.id)
          check(ids.every(id => typeof id === 'string' && uuid.test(id)) && new Set(ids).size === ids.length, 409, changed)
          return { total, rows: await lookup(get, libraryId, ids) }
        },
        current: itemId => lookup(get, libraryId, [sourceId(itemId)]),
        cover: itemId => get('items/' + sourceId(itemId) + '/cover?raw=1', undefined, 'cover'),
        download: (file, itemId) => get('items/' + sourceId(itemId) + '/file/' + file.ino + '/download', undefined, 'download'),
      }
    },
  }
}
