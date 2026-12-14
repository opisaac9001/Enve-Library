import { crc32 } from 'node:zlib'
import { SaxesParser } from 'saxes'
import { openPromise } from 'yauzl'
import { comicFacets, contributorCredits } from './comic-credits.mjs'
import { descriptorPath } from './local-formats.mjs'
import { withArchive } from './comic-archive.mjs'
import { check, digest, integer } from './common.mjs'

const order = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
export const maxComicPage = 32 * 1024 * 1024
const maxInfo = 512 * 1024
const maxDirectory = 4 * 1024 * 1024
const indexes = new Map()
const tags = new Set(['title', 'series', 'number', 'count', 'writer', 'genre', 'tags', 'summary',
  ...Object.keys(comicFacets), 'publisher', 'languageiso', 'year', 'month', 'day', 'manga', 'volume', 'format'])

function comicInfo(bytes) {
  const parser = new SaxesParser()
  const fields = new Map()
  let depth = 0
  let field, value, cover
  parser.on('doctype', () => check(false, 422))
  parser.on('opentag', ({ name, attributes }) => {
    depth++
    check(depth < 32, 422)
    const key = name.toLowerCase()
    if (depth === 1) check(key === 'comicinfo', 422)
    if (depth === 2 && tags.has(key)) {
      field = key
      value = ''
    }
    if (depth === 3 && key === 'page' && attributes.Type === 'FrontCover' && /^\d+$/.test(attributes.Image))
      cover ??= Number(attributes.Image) + 1
  })
  const append = text => { if (field) value += text }
  parser.on('text', append)
  parser.on('cdata', append)
  parser.on('closetag', () => {
    if (depth === 2 && field) {
      const entry = value.replace(/\s+/gu, ' ').trim()
      if (Object.hasOwn(comicFacets, field)) {
        const parts = fields.get(field) ?? []
        parts.push(entry)
        fields.set(field, parts)
      } else fields.set(field, entry)
      field = undefined
    }
    depth--
  })
  parser.write(new TextDecoder('utf8', { fatal: true }).decode(bytes)).close()
  const metadata = {}
  for (const [key, name, max] of [
    ['title', 'title', 300], ['series', 'seriesName', 240], ['summary', 'description', 8000],
    ['publisher', 'publisher', 240], ['languageiso', 'language', 32],
  ]) {
    const text = fields.get(key)
    if (text && text.length <= max) metadata[name] = text
  }
  for (const [key, name] of [['writer', 'authors'], ['genre', 'categories'], ['tags', 'tags']]) {
    const list = fields.get(key)?.split(/[,;]/).map(s => s.trim()).filter(s => s && s.length <= 100)
    if (list?.length) metadata[name] = [...new Set(list)].slice(0, 40)
  }
  for (const [tag, key] of Object.entries(comicFacets)) {
    const names = new Map()
    for (const value of fields.get(tag) ?? []) {
      for (const credit of value.split(/[,;]/)) {
        const name = credit.trim()
        const normalized = name.normalize('NFKC').toLowerCase()
        if (name && name.length <= 120 && !names.has(normalized) && names.size < 80) names.set(normalized, name)
      }
    }
    if (names.size) metadata[key] = [...names.values()]
  }
  const number = fields.get('number')
  if (/^\d{1,5}(?:\.\d+)?$/.test(number)) metadata.seriesNumber = Number(number)
  if (/^[1-9]\d{0,5}$/.test(fields.get('count'))) metadata.seriesTotal = Number(fields.get('count'))
  if (!metadata.title && metadata.seriesName && number && number.length < 32)
    metadata.title = metadata.seriesName + ' #' + number
  const year = fields.get('year')
  if (/^[1-9]\d{3}$/.test(year)) {
    const month = Number(fields.get('month')) || 1
    const day = Number(fields.get('day')) || 1
    const date = new Date(Date.UTC(+year, month - 1, day))
    if (date.getUTCFullYear() === +year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day)
      metadata.publishedDate = date.toISOString().slice(0, 10)
  }
  const volume = fields.get('volume')
  const issueFormat = fields.get('format')?.slice(0, 64)
  const range = /^(\d{1,5})\s*[-–]\s*(\d{1,5})$/.exec(number)
  const issueRange = range && +range[2] > +range[1] ? [+range[1], +range[2]] : undefined
  return { metadata, cover, issueFormat, issueRange, volume: volume?.length <= 64 ? volume : undefined, direction: fields.get('manga')?.toLowerCase() === 'yesandrighttoleft' ? 'rtl' : 'ltr' }
}

async function* zipEntries(zip, signal) {
  check(zip.entryCount <= 22000, 422, 'This comic has too many archive entries')
  let size = 0
  for await (const entry of zip.eachEntry()) {
    signal?.throwIfAborted()
    size += 46 + entry.fileNameLength + entry.extraFieldLength + entry.fileCommentLength
    check(size <= maxDirectory, 422, 'This comic has too much archive metadata')
    const mode = (entry.externalFileAttributes >>> 16) & 0o170000
    if (!entry.fileName.endsWith('/'))
      check((mode === 0 || mode === 0o100000) && entry.canDecodeFileData(), 422, 'Unsupported comic archive entry')
    yield entry
  }
}

export async function comicDirectory(entries) {
  const pages = []
  const names = new Set()
  let xml
  for await (const entry of entries) {
    const name = entry.fileName
    if (name.endsWith('/') || name.split('/').some(p => p.startsWith('.') || p === '__MACOSX')) continue
    const info = /(^|\/)ComicInfo\.xml$/i.test(name)
    if (!info && !/\.(png|jpe?g|webp|gif)$/i.test(name)) continue
    check(!names.has(name), 422, 'This comic contains a duplicate entry')
    names.add(name)
    if (info) {
      if (!xml || !name.includes('/')) xml = entry
    } else {
      check(entry.uncompressedSize > 0 && entry.uncompressedSize <= maxComicPage && (entry.compressedSize ?? 0) <= maxComicPage,
        422, 'Comic pages must be nonempty and at most 32 MiB')
      pages.push(entry)
    }
  }
  check(pages.length && pages.length <= 20000, 422, 'Choose a comic with 1 to 20,000 image pages')
  pages.sort((a, b) => order.compare(a.fileName, b.fileName) ||
    (a.fileName < b.fileName ? -1 : 1))
  return { pages, xml }
}

async function read(zip, entry, signal) {
  const bytes = Buffer.alloc(entry.uncompressedSize)
  let length = 0
  for await (const chunk of await zip.openReadStreamPromise(entry)) {
    signal?.throwIfAborted()
    check(length + chunk.length <= bytes.length, 422)
    bytes.set(chunk, length)
    length += chunk.length
  }
  check(length === entry.uncompressedSize && crc32(bytes) === entry.crc32, 422, 'This comic contains damaged data')
  return bytes
}

export function imageType(bytes) {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
      bytes.toString('latin1', 12, 16) === 'IHDR') return 'image/png'
  if (bytes.length >= 12 && bytes.readUIntBE(0, 3) === 0xffd8ff) return 'image/jpeg'
  if (bytes.length >= 16 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  if (bytes.length >= 13 && /^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6))) return 'image/gif'
  check(false, 422, 'This comic page is not a supported image')
}

async function withComic(file, extension, signal, use) {
  let zip
  try {
    signal?.throwIfAborted()
    if (extension !== 'cbz') return await withArchive(file, extension, signal, use)
    const path = typeof file === 'string' ? file : descriptorPath(file)
    zip = await openPromise(path, { lazyEntries: true, autoClose: false, strictFileNames: true })
    return await use(zipEntries(zip, signal), entry => read(zip, entry, signal))
  } catch (error) {
    signal?.throwIfAborted()
    if (error.status) throw error
    check(error.code !== 'ENOENT', 404, 'Comic unavailable')
    check(false, 422, 'This comic archive could not be read')
  } finally {
    zip?.close()
  }
}

export async function comicFingerprint(file, extension, signal, verify) {
  return withComic(file, extension, signal, async (entries, load, visit) => {
    const { pages } = await comicDirectory(entries)
    check(pages.reduce((total, entry) => total + entry.uncompressedSize, 0) <= 2 ** 31, 413,
      'Compare comics with up to 2 GiB of expanded images.')
    const hashes = new Map()
    const collect = (entry, bytes) => {
      signal.throwIfAborted()
      verify()
      imageType(bytes)
      hashes.set(entry, digest(bytes))
    }
    if (visit) await visit(pages, collect)
    else for (const entry of pages) collect(entry, await load(entry))
    check(hashes.size === pages.length, 422, 'Unable to verify every comic image.')
    return { hash: digest(JSON.stringify(pages.map(entry => hashes.get(entry)))), pages: pages.length }
  })
}

async function embeddedFields(xml, load, signal) {
  if (!xml || xml.uncompressedSize > maxInfo || (xml.compressedSize ?? 0) > maxInfo) return
  try {
    return comicInfo(await load(xml))
  } catch {
    signal?.throwIfAborted()
  }
}

export function readComicCredits(file, extension, signal) {
  return withComic(file, extension, signal, async (entries, load) => {
    const { xml } = await comicDirectory(entries)
    const fields = await embeddedFields(xml, load, signal)
    return contributorCredits(fields?.metadata ?? {})
  })
}

export function inspectComic(file, extension, signal) {
  return withComic(file, extension, signal, async (entries, load) => {
    const { pages, xml } = await comicDirectory(entries)
    const fields = await embeddedFields(xml, load, signal)
    const coverPage = fields?.cover <= pages.length ? fields.cover : 1
    imageType(await load(pages[coverPage - 1]))
    return {
      metadata: { ...fields?.metadata, pageCount: pages.length },
      info: { count: pages.length, coverPage, issueFormat: fields?.issueFormat, issueRange: fields?.issueRange, volume: fields?.volume, direction: fields?.direction ?? 'ltr' },
    }
  })
}

export function comicPage(file, extension, hash, page, signal) {
  return withComic(file, extension, signal, async (entries, load) => {
    // Only the page index is cached. Each read reopens the authorized source.
    let pages = indexes.get(hash)
    if (!pages) {
      pages = (await comicDirectory(entries)).pages
      if (indexes.size >= 8) indexes.delete(indexes.keys().next().value)
      indexes.set(hash, pages)
    }
    const bytes = await load(pages[integer(page, 1, pages.length) - 1])
    return new Response(bytes, { headers: { 'Content-Type': imageType(bytes), 'Content-Length': String(bytes.length) } })
  })
}

export function comicIssues(db, row) {
  const { seriesName, seriesNumber } = JSON.parse(row.metadata)
  if (!seriesName || !Number.isFinite(seriesNumber)) return {}
  const volume = JSON.parse(row.info).volume ?? null
  function adjacent(forward) {
    const choices = db.prepare(`SELECT id, name, json_extract(metadata, '$.title') AS title,
      json_extract(metadata, '$.seriesNumber') AS number FROM catalog_books
      WHERE library=? AND type='CBX' AND json_extract(metadata, '$.seriesName')=?
        AND (SELECT enve_fold(label) FROM local_series_labels WHERE book=catalog_books.id)
          IS (SELECT enve_fold(label) FROM local_series_labels WHERE book=?)
        AND json_extract(info, '$.volume') IS ?
        AND json_type(metadata, '$.seriesNumber') IN ('integer','real')
        AND json_extract(metadata, '$.seriesNumber') ${forward ? '>' : '<'} ?
      ORDER BY number ${forward ? 'ASC' : 'DESC'}, id ${forward ? 'ASC' : 'DESC'} LIMIT 9`)
      .all(row.library, seriesName, row.id, volume, seriesNumber)
    if (!choices.length) return
    const { number } = choices[0]
    const editions = choices.filter(item => item.number === number)
    return {
      number, gap: Math.abs(seriesNumber - number) > 1, more: editions.length > 8,
      items: editions.slice(0, 8).map(item => ({
        bookId: item.id, fileId: item.id, title: item.title, filename: item.name,
      })),
    }
  }
  return { issues: { seriesName, number: seriesNumber, previous: adjacent(false), next: adjacent(true) } }
}
