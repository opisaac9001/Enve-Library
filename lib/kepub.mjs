import { fromBufferPromise } from 'yauzl'
import { SaxesParser } from 'saxes'
import { check, digest } from './common.mjs'
import { epubResourcePath } from './epub.mjs'

const chapterLimit = 2 * 1024 * 1024
const documentLimit = 24 * 1024 * 1024
const decoder = new TextDecoder('utf-8', { fatal: true })
const spanId = /^kobo\.\d{1,9}\.\d{1,9}$/
const ignored = new Set(['script', 'style', 'noscript', 'iframe', 'object', 'template'])

function parseChapter(bytes, collectSpans) {
  const parser = new SaxesParser()
  const spans = []
  const ids = new Set()
  let text = '', depth = 0, body = 0, hidden = 0, active
  parser.on('opentag', ({ name, attributes }) => {
    if (++depth > 128) throw new Error('Too many nested elements')
    const tag = name.split(':').at(-1).toLowerCase()
    if (tag === 'body') body = depth
    if (!body || hidden) return
    if (ignored.has(tag) || 'hidden' in attributes) {
      hidden = depth
      return
    }
    if (collectSpans && tag === 'span' && spanId.test(attributes.id) &&
        attributes.class?.split(/\s+/).includes('koboSpan')) {
      if (active || ids.has(attributes.id) || ids.size >= 30000) throw new Error('Invalid span map')
      ids.add(attributes.id)
      active = { id: attributes.id, start: text.length, depth }
    }
  })
  const append = (value) => {
    if (body && !hidden) text += value
  }
  parser.on('text', append)
  parser.on('cdata', append)
  parser.on('closetag', () => {
    if (depth === active?.depth) {
      if (active.start < text.length) spans.push([active.id, active.start, text.length])
      active = undefined
    }
    if (depth === hidden) hidden = 0
    if (depth === body) body = 0
    depth--
  })
  parser.write(decoder.decode(bytes)).close()
  return { text, spans }
}

async function readChapter(stream) {
  const chunks = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.length
    if (size > chapterLimit) throw new Error('Chapter too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

// Persist only IDs, offsets and a digest. All quoted text comes from the authorized original EPUB.
export async function indexKepub(bytes) {
  if (!bytes?.length || bytes.length > documentLimit) return []
  const zip = await fromBufferPromise(bytes, { strictFileNames: true })
  const chapters = []
  const paths = new Set()
  let remaining = documentLimit
  let spanCount = 0
  try {
    if (zip.entryCount > 10000) return []
    for await (const entry of zip.eachEntry()) {
      const href = entry.fileName
      if (!/\.x?html?$/i.test(href) || href.length > 2048) continue
      if (paths.has(href)) return []
      paths.add(href)
      if (entry.uncompressedSize > chapterLimit || entry.isEncrypted()) continue
      remaining -= entry.uncompressedSize
      if (remaining < 0) return []
      const data = await readChapter(await zip.openReadStreamPromise(entry))
      try {
        const { text, spans } = parseChapter(data, true)
        if (!spans.length) continue
        spanCount += spans.length
        if (spanCount > 100000) return []
        chapters.push({ href, hash: digest(text), spans })
      } catch {
        // Unparseable chapters retain percentage-based resume.
      }
    }
    return chapters
  } finally {
    zip.close()
  }
}

export async function chapterBytes(client, book, href) {
  const response = await client.request(epubResourcePath(book.id, href), undefined, AbortSignal.timeout(8000))
  if (response.status !== 200 || !response.body || Number(response.headers.get('content-length')) > chapterLimit) {
    await response.body?.cancel()
    check(![401, 403].includes(response.status), response.status, 'Chapter access denied')
    return null
  }
  return readChapter(response.body)
}

export async function verifiedChapter(client, book, href, lookup, cache) {
  const map = lookup?.(decodeURIComponent(href))
  if (!map) return null
  let source = cache?.chapter
  if (source?.href !== href) {
    const bytes = await chapterBytes(client, book, href)
    if (!bytes) return null
    const { text } = parseChapter(bytes, false)
    source = { href, text, hash: digest(text) }
    if (cache) cache.chapter = source
  }
  return source.hash === map.hash ? { text: source.text, spans: map.spans } : null
}

function uniqueIndex(text, passage) {
  if (!passage) return -1
  const index = text.indexOf(passage)
  return index >= 0 && text.indexOf(passage, index + 1) === -1 ? index : -1
}

export function spanForQuote(chapter, quote) {
  if (!chapter || !quote?.highlight?.trim()) return null
  const { text, spans } = chapter
  const { before = '', highlight, after = '' } = quote
  let start = uniqueIndex(text, before + highlight + after)
  if (start >= 0) start += before.length
  else start = uniqueIndex(text, highlight)
  if (start < 0) return null
  const match = spans.find(([, left, right]) => left <= start && start < right)
  return match ? { value: match[0], progression: start / text.length } : null
}

export function quoteForSpan(chapter, value) {
  const match = chapter?.spans.find(([id]) => id === value)
  if (!match) return null
  const { text } = chapter
  const [, start, end] = match
  const highlight = text.slice(start, Math.min(start + 240, end)).trim()
  if (!highlight) return null
  const offset = text.indexOf(highlight, start)
  const after = offset + highlight.length
  for (const radius of [48, 128, 320]) {
    const quote = {
      before: text.slice(Math.max(0, offset - radius), offset),
      highlight,
      after: text.slice(after, after + radius),
    }
    if (uniqueIndex(text, quote.before + quote.highlight + quote.after) >= 0)
      return { quote, progression: offset / text.length }
  }
  return null
}
