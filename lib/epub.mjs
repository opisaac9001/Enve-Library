import { check } from './common.mjs'
import { stream } from './media.mjs'

const chapterTypes = new Set(['application/xhtml+xml', 'text/html'])

function pathSegments(href) {
  check(typeof href === 'string' && href.length <= 2048, 404)
  const parts = href.split('/').map((part) => decodeURIComponent(part))
  check(
    parts.length <= 80 &&
      parts.every((part) => part && part !== '.' && part !== '..' && !/[/:?#%\\\x00-\x1f]/.test(part)),
    404,
  )
  return parts
}

async function manifest(client, book, file) {
  const info = await client.get('epub/' + book.id + '/info?bookType=EPUB')
  const metadata = info.metadata ?? {}
  const sizes = new Map((info.manifest ?? []).map((item) => [item.href, item.size]))
  const readingOrder = (info.spine ?? [])
    .filter((item) => item.linear !== false && chapterTypes.has(item.mediaType))
    .map((item) => ({
      href: item.href,
      type: item.mediaType,
      bytes: Math.max(0, Number(sizes.get(item.href)) || 0),
    }))
  check(
    readingOrder.length > 0 && readingOrder.length <= 5000,
    422,
    'This EPUB has no supported reading order',
  )
  try {
    for (const item of readingOrder) pathSegments(item.href)
  } catch {
    check(false, 422, 'This EPUB contains unsupported chapter paths')
  }
  const direction = metadata['page-progression-direction']
  const spread = metadata['rendition:spread']
  const narration = { smil: [], audio: [] }
  for (const item of info.manifest ?? []) {
    const kind = item.mediaType === 'application/smil+xml' ? 'smil' : item.mediaType?.startsWith('audio/') ? 'audio' : null
    if (!kind) continue
    try {
      pathSegments(item.href)
      narration[kind].push(item.href)
    } catch {
      continue
    }
  }
  return {
    title: book.title || file.filename,
    version: file.version,
    language: metadata.language,
    layout: metadata['rendition:layout'] === 'pre-paginated' ? 'fixed' : 'reflowable',
    direction: ['ltr', 'rtl'].includes(direction) ? direction : undefined,
    spread: ['none', 'landscape', 'portrait', 'both', 'auto'].includes(spread) ? spread : undefined,
    readingOrder,
    toc: info.toc ?? null,
    narration: narration.smil.length && narration.audio.length ? narration : undefined,
  }
}

export async function epub(req, res, client, catalog, bookId, fileId, version, resource) {
  const [{ book, file }] = await catalog.byFiles(client, [fileId])
  check(book.id === bookId && file.kind === 'EPUB' && !file.folder, 404)
  check(book.files.filter((candidate) => candidate.kind === 'EPUB').length === 1, 409)
  if (!resource) return manifest(client, book, file)

  check(file.version === version, 412, 'This EPUB edition has changed')
  return stream(req, res, client, epubResourcePath(book.id, resource))
}

export function epubResourcePath(bookId, resource) {
  let parts
  try {
    parts = pathSegments(resource)
  } catch {
    check(false, 404)
  }
  // Grimmory's EPUB controller URL-decodes a path Spring has already decoded.
  const upstreamPath = parts.map((part) => encodeURIComponent(part).replace(/%2B/g, '%252B')).join('/')
  return 'epub/' + bookId + '/file/' + upstreamPath + '?bookType=EPUB'
}
