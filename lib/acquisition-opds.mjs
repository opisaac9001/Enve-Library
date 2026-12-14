import { check, digest } from './common.mjs'
import { HTTPError } from '../vendor/club/http.mjs'

const kinds = new Set(['ebook', 'audiobook'])
const limits = {
  bytes: 2 * 1024 * 1024,
  timeout: 15_000,
  groups: 50,
  publications: 500,
  links: 64,
  rels: 16,
  results: 100,
  url: 4096,
  identifier: 1024,
  title: 300,
  origins: 16,
}
const placeholder = '{searchTerms}'
const agent = 'EnveLibrary-OPDS/1'
const accept = 'application/opds+json, application/json;q=0.9'

// Kept in step with the extensions acquisition-import.mjs files for each kind.
const formats = {
  ebook: new Set(['epub', 'pdf', 'cbz', 'cbr', 'cb7', 'mobi', 'azw3', 'azw', 'fb2']),
  audiobook: new Set(['m4b', 'm4a', 'mp3', 'opus']),
}
const mimeFormats = new Map([
  ['application/epub+zip', 'epub'],
  ['application/pdf', 'pdf'],
  ['application/vnd.comicbook+zip', 'cbz'],
  ['application/x-cbz', 'cbz'],
  ['application/vnd.comicbook-rar', 'cbr'],
  ['application/x-cbr', 'cbr'],
  ['application/x-cb7', 'cb7'],
  ['application/x-mobipocket-ebook', 'mobi'],
  ['application/x-mobi8-ebook', 'azw3'],
  ['application/vnd.amazon.ebook', 'azw'],
  ['application/x-fictionbook+xml', 'fb2'],
  ['audio/mp4', 'm4a'],
  ['audio/x-m4a', 'm4a'],
  ['audio/x-m4b', 'm4b'],
  ['audio/mpeg', 'mp3'],
  ['audio/opus', 'opus'],
  ['audio/ogg', 'ogg'],
  ['audio/flac', 'flac'],
  ['audio/x-flac', 'flac'],
  ['audio/aac', 'aac'],
  ['audio/wav', 'wav'],
  ['audio/x-wav', 'wav'],
])
const opaque = new Set(['application/octet-stream', 'binary/octet-stream'])
const acquire = new Set([
  'http://opds-spec.org/acquisition', 'http://opds-spec.org/acquisition/open-access', 'acquisition', 'open-access', 'download',
])
const transactions = new Set([
  'http://opds-spec.org/acquisition/borrow', 'http://opds-spec.org/acquisition/buy',
  'http://opds-spec.org/acquisition/subscribe', 'http://opds-spec.org/acquisition/sample',
  'borrow', 'buy', 'subscribe', 'sample', 'preview',
])

const upstream = (message, code, status = 502) => new HTTPError(status, message, code)
const invalidConfig = () => check(false, 400, 'Invalid OPDS catalog configuration')
const clean = (value, max) => value.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, max).trim()
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const list = (value, max) => Array.isArray(value) ? value.slice(0, max) : []
const mime = (value) => typeof value === 'string' ? value.split(';')[0].trim().toLowerCase() : ''

function configuredUrl(value) {
  if (typeof value !== 'string' || value.length > limits.url) invalidConfig()
  if (value.endsWith('{?query}') && !value.slice(0, -8).includes('?'))
    value = value.slice(0, -8) + '?query=' + placeholder
  const at = value.indexOf(placeholder)
  const query = value.indexOf('?')
  if (at < 0 || value.indexOf(placeholder, at + 1) >= 0 || query < 0 || at < query) invalidConfig()
  const rest = value.slice(0, at) + value.slice(at + placeholder.length)
  if (/[{}]/.test(rest)) invalidConfig()
  let url
  try { url = new URL(value.replace(placeholder, 'q')) } catch { invalidConfig() }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash || value.includes('#')) invalidConfig()
  return { prefix: value.slice(0, at), suffix: value.slice(at + placeholder.length), origin: url.origin }
}

function configuredOrigins(value, feed) {
  if (value === undefined || value === null) return new Set([feed])
  if (!Array.isArray(value) || value.length > limits.origins) invalidConfig()
  const origins = new Set([feed])
  for (const entry of value) {
    let url
    try { url = new URL(entry) } catch { invalidConfig() }
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== entry) invalidConfig()
    origins.add(url.origin)
  }
  return origins
}

function text(value) {
  if (typeof value === 'string') return value
  if (isObject(value)) return Object.values(value).find((entry) => typeof entry === 'string') ?? ''
  return ''
}

function extension(url) {
  const name = url.pathname.split('/').at(-1).toLowerCase()
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1) : ''
}

export function opdsIndexer({ id, name, url, authorization, mediaOrigins } = {}, { fetcher = fetch, localFormats } = {}) {
  if (typeof id !== 'string' || !/^[\w.-]{1,64}$/.test(id) || typeof name !== 'string' ||
      name.trim().length < 1 || name.length > 120) invalidConfig()
  if (authorization !== undefined && authorization !== null &&
      (typeof authorization !== 'string' || !/^[\x21-\x7e][\x20-\x7e]{0,1022}[\x21-\x7e]$/.test(authorization))) invalidConfig()
  const template = configuredUrl(url)
  const feedOrigin = template.origin
  const allowed = configuredOrigins(mediaOrigins, feedOrigin)

  function normalize(query, kind) {
    check(typeof query === 'string', 400, 'Search text must be 1 to 160 characters')
    const q = clean(query.normalize('NFC'), 161)
    check(q.length >= 1 && q.length <= 160, 400, 'Search text must be 1 to 160 characters')
    check(kinds.has(kind), 400, 'Invalid book kind')
    return q
  }

  async function fetchFeed(target, cancel) {
    const deadline = AbortSignal.timeout(limits.timeout)
    const signal = cancel ? AbortSignal.any([cancel, deadline]) : deadline
    const timedOut = (error) => error?.name === 'TimeoutError' || error?.name === 'AbortError'
    let response
    try {
      response = await fetcher(target, {
        method: 'GET', redirect: 'manual', credentials: 'omit', signal,
        headers: { accept, 'user-agent': agent, ...(authorization ? { authorization } : {}) },
      })
    } catch (error) {
      throw upstream(timedOut(error) ? 'Catalog timed out' : 'Catalog is unreachable', 'unreachable', 504)
    }
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel()
      throw upstream('Catalog redirected; redirects are not followed', 'redirect')
    }
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 401 || response.status === 403) throw upstream('Catalog rejected the credentials', 'auth')
      if (response.status === 429) throw upstream('Catalog request limit reached', 'limit', 429)
      throw upstream('Catalog request failed', 'failed')
    }
    const type = mime(response.headers.get('content-type'))
    if (type !== 'application/json' && !/^application\/[\w.+-]*\+json$/.test(type)) {
      await response.body?.cancel()
      throw upstream('Catalog did not return an OPDS 2 feed', 'format')
    }
    if (Number(response.headers.get('content-length')) > limits.bytes) {
      await response.body?.cancel()
      throw upstream('Catalog response is too large', 'size')
    }
    const chunks = []
    let total = 0
    try {
      const reader = response.body?.getReader()
      while (reader) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > limits.bytes) {
          await reader.cancel()
          throw upstream('Catalog response is too large', 'size')
        }
        chunks.push(value)
      }
    } catch (error) {
      if (error instanceof HTTPError) throw error
      throw upstream(timedOut(error) ? 'Catalog timed out' : 'Catalog is unreachable', 'unreachable', 504)
    }
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, total)))
    } catch {
      throw upstream('Catalog returned malformed JSON', 'format')
    }
  }

  function mediaUrl(href, base) {
    if (typeof href !== 'string' || href.length > limits.url) return null
    let link
    try { link = new URL(href, base) } catch { return null }
    if (!['http:', 'https:'].includes(link.protocol) || link.username || link.password || !allowed.has(link.origin)) return null
    link.hash = ''
    return link.href.length <= limits.url ? link : null
  }

  function acquisitions(publication, base, kind) {
    const found = []
    for (const link of list(publication.links, limits.links)) {
      if (!isObject(link) || link.templated === true) continue
      const rels = (Array.isArray(link.rel) ? link.rel.slice(0, limits.rels) : [link.rel])
        .filter((rel) => typeof rel === 'string').map((rel) => rel.toLowerCase())
      if (!rels.some((rel) => acquire.has(rel)) || rels.some((rel) => transactions.has(rel))) continue
      const properties = isObject(link.properties) ? link.properties : {}
      if (properties.indirectAcquisition !== undefined || properties.price !== undefined) continue
      if (isObject(properties.availability) && properties.availability.state !== 'available') continue
      const target = mediaUrl(link.href, base)
      if (!target) continue
      const type = mime(link.type)
      const suffix = extension(target)
      const format = (type === 'audio/mp4' && suffix === 'm4b') || (type === 'audio/ogg' && suffix === 'opus') ? suffix
        : mimeFormats.get(type) ?? (!type || opaque.has(type) ? suffix : '')
      const supported = localFormats
        ? localFormats.has(format) && (localFormats.get(format) === 'AUDIOBOOK') === (kind === 'audiobook')
        : formats[kind].has(format)
      if (supported) found.push({ url: target.href, format })
    }
    return found
  }

  function publicationsOf(feed) {
    const sources = [feed.publications, ...list(feed.groups, limits.groups).map((group) => isObject(group) ? group.publications : null)]
    const out = []
    for (const source of sources) {
      for (const publication of list(source, limits.publications - out.length)) out.push(publication)
      if (out.length >= limits.publications) break
    }
    return out
  }

  async function collect(query, kind, signal) {
    const q = normalize(query, kind)
    const target = template.prefix + encodeURIComponent(q) + template.suffix
    const feed = await fetchFeed(target, signal)
    if (!isObject(feed) || (!Array.isArray(feed.publications) && !Array.isArray(feed.groups))) {
      throw upstream('Catalog did not return an OPDS 2 feed', 'format')
    }
    const entries = new Map()
    for (const publication of publicationsOf(feed)) {
      if (!isObject(publication) || !isObject(publication.metadata)) continue
      const title = clean(text(publication.metadata.title), limits.title)
      if (!title) continue
      const identifier = typeof publication.metadata.identifier === 'string' &&
        publication.metadata.identifier.length <= limits.identifier ? publication.metadata.identifier.trim() : ''
      for (const offer of acquisitions(publication, target, kind)) {
        const key = identifier ? 'id:' + identifier : 'url:' + offer.url
        const entryId = digest(['opds', id, kind, key, offer.format].join('\n')).slice(0, 32)
        const prior = entries.get(entryId)
        if (!prior) entries.set(entryId, { id: entryId, title, url: offer.url, format: offer.format, query: q })
        else if (prior.url !== offer.url) prior.ambiguous = true
      }
    }
    return entries
  }

  async function search({ query, kind, signal } = {}) {
    const results = []
    for (const entry of (await collect(query, kind, signal)).values()) {
      if (entry.ambiguous) continue
      results.push({ id: entry.id, title: entry.title, format: entry.format, query: entry.query })
      if (results.length >= limits.results) break
    }
    return results
  }

  async function descriptor({ id: entryId, query, kind } = {}) {
    check(typeof entryId === 'string' && /^[0-9a-f]{32}$/.test(entryId), 400, 'Invalid release')
    const entry = (await collect(query, kind)).get(entryId)
    if (!entry) throw upstream('Catalog no longer offers this edition', 'missing', 404)
    if (entry.ambiguous) throw upstream('Catalog offers several matching downloads for this edition', 'ambiguous', 409)
    const headers = authorization && new URL(entry.url).origin === feedOrigin ? { authorization } : {}
    return { url: entry.url, format: entry.format, headers }
  }

  return { id, name: name.trim(), type: 'opds2', search, descriptor }
}
