import { check, digest } from './common.mjs'
import { HTTPError } from '../vendor/club/http.mjs'

const types = new Set(['torznab', 'newznab'])
const kinds = new Set(['ebook', 'audiobook'])
const defaults = { ebook: [7020], audiobook: [3030] }
const namespaces = new Set([
  'http://www.newznab.com/DTD/2010/feeds/attributes/',
  'http://torznab.com/schemas/2015/feed',
])
const limits = {
  results: 100,
  searchBytes: 2 * 1024 * 1024,
  descriptorBytes: 16 * 1024 * 1024,
  searchTimeout: 15_000,
  descriptorTimeout: 30_000,
  locator: 4096,
  title: 300,
  trackers: 30,
  depth: 32,
  elements: 50_000,
  attributes: 64,
}
const placeholder = '{apikey}'
const agent = 'EnveLibrary-Indexer/1'

const upstream = (message, status = 502) => new HTTPError(status, message)
const xmlError = () => upstream('Indexer returned malformed XML')

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const legalChar = (cp) => cp === 0x9 || cp === 0xa || cp === 0xd ||
  (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff)

function unescape(text) {
  return text.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z]{1,8});|&/g, (_, ref) => {
    if (!ref) throw xmlError()
    if (ref[0] === '#') {
      const cp = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10)
      if (!legalChar(cp)) throw xmlError()
      return String.fromCodePoint(cp)
    }
    if (!Object.hasOwn(entities, ref)) throw xmlError()
    return entities[ref]
  })
}

// Non-validating, entity-free XML reader: DTDs are skipped (internal subsets rejected), only predefined and numeric references expand.
function parseXml(text) {
  const name = /[\p{L}_][\p{L}\p{N}_.-]*(?::[\p{L}_][\p{L}\p{N}_.-]*)?/uy
  const space = /\s*/y
  const stack = []
  let root = null
  let count = 0
  let i = 0

  const skipSpace = () => { space.lastIndex = i; space.exec(text); i = space.lastIndex }
  const readName = () => {
    name.lastIndex = i
    const match = name.exec(text)
    if (!match) throw xmlError()
    i = name.lastIndex
    return match[0]
  }
  const split = (qname) => {
    const colon = qname.indexOf(':')
    return colon < 0 ? ['', qname] : [qname.slice(0, colon), qname.slice(colon + 1)]
  }

  while (i < text.length) {
    const lt = text.indexOf('<', i)
    const chunk = lt < 0 ? text.slice(i) : text.slice(i, lt)
    if (chunk) {
      if (stack.length) stack.at(-1).text += unescape(chunk)
      else if (chunk.trim()) throw xmlError()
    }
    if (lt < 0) break
    i = lt
    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4)
      if (end < 0) throw xmlError()
      i = end + 3
    } else if (text.startsWith('<![CDATA[', i)) {
      const end = text.indexOf(']]>', i + 9)
      if (end < 0 || !stack.length) throw xmlError()
      stack.at(-1).text += text.slice(i + 9, end)
      i = end + 3
    } else if (text.startsWith('<!DOCTYPE', i)) {
      const end = text.indexOf('>', i)
      if (end < 0 || root || text.slice(i, end).includes('[')) throw xmlError()
      i = end + 1
    } else if (text.startsWith('<?', i)) {
      const end = text.indexOf('?>', i + 2)
      if (end < 0) throw xmlError()
      const encoding = /^<\?xml\s[^>]*?encoding\s*=\s*["']([^"']+)["']/.exec(text.slice(i, end + 2))?.[1]
      if (encoding && !/^utf-?8$/i.test(encoding)) throw xmlError()
      i = end + 2
    } else if (text[i + 1] === '/') {
      i += 2
      const qname = readName()
      skipSpace()
      const element = stack.pop()
      if (text[i] !== '>' || !element || element.qname !== qname) throw xmlError()
      i++
    } else if (text[i + 1] === '!') {
      throw xmlError()
    } else {
      i++
      if (root && !stack.length) throw xmlError()
      if (++count > limits.elements || stack.length >= limits.depth) throw xmlError()
      const qname = readName()
      const attrs = {}
      let attributes = 0
      for (;;) {
        const before = i
        skipSpace()
        if (text.startsWith('/>', i) || text[i] === '>') break
        if (i === before || ++attributes > limits.attributes) throw xmlError()
        const key = readName()
        skipSpace()
        if (text[i] !== '=') throw xmlError()
        i++
        skipSpace()
        const quote = text[i]
        if (quote !== '"' && quote !== "'") throw xmlError()
        const end = text.indexOf(quote, i + 1)
        const raw = end < 0 ? '<' : text.slice(i + 1, end)
        if (raw.includes('<') || Object.hasOwn(attrs, key)) throw xmlError()
        attrs[key] = unescape(raw)
        i = end + 1
      }
      const parent = stack.at(-1)
      const scope = { ...parent?.scope }
      for (const [key, value] of Object.entries(attrs)) {
        if (key === 'xmlns') scope[''] = value
        else if (key.startsWith('xmlns:')) scope[key.slice(6)] = value
      }
      const [prefix, local] = split(qname)
      const element = { qname, prefix, local, ns: scope[prefix] ?? null, scope, attrs, children: [], text: '' }
      if (parent) parent.children.push(element)
      else root = element
      if (text[i] === '/') i += 2
      else {
        i++
        stack.push(element)
      }
    }
  }
  if (!root || stack.length) throw xmlError()
  return root
}

const child = (element, local) => element.children.find((node) => !node.prefix && node.local === local)
const childText = (element, local) => child(element, local)?.text.trim() ?? ''
const isAttr = (node) => node.local === 'attr' &&
  (namespaces.has(node.ns) || (node.ns === null && (node.prefix === 'newznab' || node.prefix === 'torznab')))

function itemAttributes(item) {
  const attrs = new Map()
  for (const node of item.children) {
    if (!isAttr(node) || typeof node.attrs.name !== 'string' || typeof node.attrs.value !== 'string') continue
    const key = node.attrs.name.toLowerCase()
    attrs.set(key, [...attrs.get(key) ?? [], node.attrs.value.trim()])
  }
  return attrs
}

function upstreamError(element) {
  const code = Number(element.attrs.code)
  if (code >= 100 && code <= 102) throw upstream('Indexer rejected the API key')
  if (code === 500 || code === 501) throw upstream('Indexer request limit reached', 429)
  throw upstream('Indexer returned an error')
}

const size = (value) => {
  if (!/^\d{1,16}$/.test(value ?? '')) return undefined
  const bytes = Number(value)
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : undefined
}

const clean = (value, max) => value.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, max).trim()

const base32 = 'abcdefghijklmnopqrstuvwxyz234567'
function base32Hex(value) {
  let bits = ''
  for (const char of value.toLowerCase()) bits += base32.indexOf(char).toString(2).padStart(5, '0')
  return bits.match(/.{4}/g).map((nibble) => parseInt(nibble, 2).toString(16)).join('')
}

// Rebuilds from xt/dn/xl/tr only; ws, as, xs, x.pe, kt and other keys are dropped so clients get no web seeds or extra sources.
function safeMagnet(value, secret) {
  if (typeof value !== 'string' || value.length > limits.locator || !/^magnet:\?/i.test(value)) return null
  let hash = null
  let name = ''
  let length = ''
  const trackers = []
  for (const [key, raw] of new URLSearchParams(value.slice(8))) {
    if (key === 'xt') {
      const match = /^urn:btih:([0-9a-f]{40}|[a-z2-7]{32})$/i.exec(raw)
      if (!match) continue
      const normalized = match[1].length === 32 ? base32Hex(match[1]) : match[1].toLowerCase()
      if (hash && hash !== normalized) return null
      hash = normalized
    } else if (key === 'dn') {
      name = clean(raw, 255)
    } else if (key === 'xl' && /^\d{1,16}$/.test(raw)) {
      length = raw
    } else if (key === 'tr' && trackers.length < limits.trackers && !(secret && raw.includes(secret))) {
      let tracker
      try { tracker = new URL(raw) } catch { continue }
      if (!['http:', 'https:', 'udp:'].includes(tracker.protocol) || tracker.username || tracker.password || tracker.hash) continue
      if (!trackers.includes(tracker.href)) trackers.push(tracker.href)
    }
  }
  if (!hash) return null
  return 'magnet:?xt=urn:btih:' + hash +
    (name ? '&dn=' + encodeURIComponent(name) : '') +
    (length ? '&xl=' + length : '') +
    trackers.map((tracker) => '&tr=' + encodeURIComponent(tracker)).join('')
}

function bencodedTorrent(bytes) {
  const fail = () => { throw upstream('Indexer returned an invalid torrent') }
  let i = 0
  let hasInfo = false
  const digits = (terminator, signed) => {
    const start = i
    if (signed && bytes[i] === 0x2d) i++
    const first = i
    while (bytes[i] >= 0x30 && bytes[i] <= 0x39) i++
    if (i === first || i - first > 16 || bytes[i] !== terminator) fail()
    if (bytes[first] === 0x30 && i - first > 1) fail()
    const value = Number(Buffer.from(bytes.subarray(start, i)).toString('latin1'))
    i++
    return value
  }
  const string = () => {
    const length = digits(0x3a, false)
    if (i + length > bytes.length) fail()
    const value = bytes.subarray(i, i + length)
    i += length
    return value
  }
  const value = (depth) => {
    if (depth > 64 || i >= bytes.length) fail()
    const tag = bytes[i]
    if (tag === 0x69) {
      i++
      digits(0x65, true)
    } else if (tag === 0x6c) {
      i++
      while (bytes[i] !== 0x65) value(depth + 1)
      i++
    } else if (tag === 0x64) {
      i++
      while (bytes[i] !== 0x65) {
        const key = string()
        if (depth === 0 && key.length === 4 && Buffer.from(key).toString('latin1') === 'info') {
          if (bytes[i] !== 0x64) fail()
          hasInfo = true
        }
        value(depth + 1)
      }
      i++
    } else {
      string()
    }
  }
  if (bytes[0] !== 0x64) fail()
  value(0)
  if (i !== bytes.length || !hasInfo) fail()
}

function validNzb(text) {
  let root
  try { root = parseXml(text) } catch { throw upstream('Indexer returned an invalid NZB') }
  if (root.local === 'error') upstreamError(root)
  const valid = root.local === 'nzb' && root.children.some((file) => file.local === 'file' &&
    file.children.some((segments) => segments.local === 'segments' && segments.children.some((segment) => segment.local === 'segment')))
  if (!valid) throw upstream('Indexer returned an invalid NZB')
}

function configuredUrl(value) {
  let url
  try { url = new URL(value) } catch { check(false, 400, 'Invalid indexer configuration') }
  check(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash,
    400, 'Invalid indexer configuration')
  const path = url.pathname.replace(/\/+$/, '')
  url.pathname = path.endsWith('/api') ? path : path + '/api'
  return url
}

function configuredCategories(value) {
  if (value === undefined || value === null) return defaults
  check(typeof value === 'object' && !Array.isArray(value), 400, 'Invalid indexer configuration')
  const result = {}
  for (const kind of kinds) {
    const list = value[kind] ?? defaults[kind]
    check(Array.isArray(list) && list.length >= 1 && list.length <= 20 &&
      list.every((id) => Number.isSafeInteger(id) && id >= 1000 && id <= 999_999), 400, 'Invalid indexer configuration')
    result[kind] = [...new Set(list)]
  }
  return result
}

const categoryMatch = (wanted, found) => found.some((id) =>
  wanted.some((want) => want === id || (want % 1000 === 0 && want < 100_000 && Math.floor(id / 1000) * 1000 === want)))

export function indexer({ id, name, type, url, apiKey, categories } = {}, { fetcher = fetch } = {}) {
  check(typeof id === 'string' && /^[\w.-]{1,64}$/.test(id) &&
    typeof name === 'string' && name.trim().length >= 1 && name.length <= 120 &&
    types.has(type) && typeof url === 'string' && url.length <= 2048 &&
    typeof apiKey === 'string' && /^[\x21-\x7e]{1,256}$/.test(apiKey), 400, 'Invalid indexer configuration')
  const endpoint = configuredUrl(url)
  const origin = endpoint.origin
  const wanted = configuredCategories(categories)
  const torznab = type === 'torznab'

  async function request(target, accept, max, timeout, cancel) {
    const deadline = AbortSignal.timeout(timeout)
    const signal = cancel ? AbortSignal.any([cancel, deadline]) : deadline
    const timedOut = (error) => error?.name === 'TimeoutError' || error?.name === 'AbortError'
    let response
    try {
      response = await fetcher(target.href, {
        method: 'GET', redirect: 'manual', credentials: 'omit', signal,
        headers: { accept, 'user-agent': agent },
      })
    } catch (error) {
      throw upstream(timedOut(error) ? 'Indexer timed out' : 'Indexer is unreachable', 504)
    }
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      const location = response.headers.get('location') ?? ''
      await response.body?.cancel()
      return { redirect: location }
    }
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 401 || response.status === 403) throw upstream('Indexer rejected the API key')
      if (response.status === 429) throw upstream('Indexer request limit reached', 429)
      throw upstream('Indexer request failed')
    }
    if (Number(response.headers.get('content-length')) > max) {
      await response.body?.cancel()
      throw upstream('Indexer response is too large')
    }
    const chunks = []
    let total = 0
    try {
      const reader = response.body?.getReader()
      while (reader) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > max) {
          await reader.cancel()
          throw upstream('Indexer response is too large')
        }
        chunks.push(value)
      }
    } catch (error) {
      if (error instanceof HTTPError) throw error
      throw upstream(timedOut(error) ? 'Indexer timed out' : 'Indexer is unreachable', 504)
    }
    const body = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      body.set(chunk, offset)
      offset += chunk.byteLength
    }
    return { body }
  }

  function sameOrigin(value) {
    let link
    try { link = new URL(value) } catch { return null }
    if (link.origin !== origin || link.username || link.password) return null
    link.hash = ''
    return link
  }

  function redact(link) {
    const params = new URLSearchParams(link.search)
    for (const [key, value] of [...params]) if (value === apiKey) params.set(key, placeholder)
    link.search = params.toString()
    return link.href
  }

  function restore(link) {
    const params = new URLSearchParams(link.search)
    for (const [key, value] of [...params]) if (value === placeholder) params.set(key, apiKey)
    link.search = params.toString()
    return link
  }

  function result(item, categories) {
    const attrs = itemAttributes(item)
    const found = (attrs.get('category') ?? []).map(Number).filter(Number.isSafeInteger)
    if (!categoryMatch(categories, found)) return null
    const title = clean(childText(item, 'title'), limits.title)
    if (!title) return null
    const enclosure = child(item, 'enclosure')
    const href = enclosure?.attrs.url?.trim() || childText(item, 'link')
    const magnet = torznab
      ? safeMagnet(attrs.get('magneturl')?.[0], apiKey) ?? safeMagnet(href, apiKey)
      : null
    const link = href && href.length <= limits.locator && !/^magnet:/i.test(href) ? sameOrigin(href) : null
    const locator = link ? redact(link) : magnet
    if (!locator || locator.length > limits.locator) return null
    const hash = magnet?.slice(20, 60) ?? (torznab && /^[0-9a-f]{40}$/i.test(attrs.get('infohash')?.[0] ?? '')
      ? attrs.get('infohash')[0].toLowerCase() : null)
    const guid = attrs.get('guid')?.[0] || childText(item, 'guid')
    const key = hash ? 'btih:' + hash : guid ? 'guid:' + guid : 'locator:' + locator
    const bytes = size(attrs.get('size')?.[0]) ?? size(childText(item, 'size')) ?? size(enclosure?.attrs.length)
    const seedCount = attrs.get('seeders')?.[0]
    const seeders = torznab && /^\d{1,9}$/.test(seedCount ?? '') ? Number(seedCount) : undefined
    const published = Date.parse(childText(item, 'pubDate'))
    return {
      id: digest(type + '\n' + id + '\n' + key).slice(0, 32),
      title,
      ...(bytes ? { bytes } : {}),
      ...(seeders != null && { seeders }),
      ...(Number.isFinite(published) && { publishedAt: new Date(published).toISOString() }),
      locator,
      ...(magnet ? { magnet } : {}),
    }
  }

  async function search({ query, kind, signal } = {}) {
    check(typeof query === 'string', 400, 'Search text must be 1 to 160 characters')
    const q = clean(query.normalize('NFC'), 161)
    check(q.length >= 1 && q.length <= 160, 400, 'Search text must be 1 to 160 characters')
    check(kinds.has(kind), 400, 'Invalid book kind')
    const target = new URL(endpoint)
    target.search = new URLSearchParams({
      t: 'search', q, cat: wanted[kind].join(','), extended: '1', limit: String(limits.results), apikey: apiKey,
    }).toString()
    const response = await request(target, 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8',
      limits.searchBytes, limits.searchTimeout, signal)
    if (response.redirect !== undefined) throw upstream('Indexer redirected; redirects are not followed')
    let root
    try { root = parseXml(new TextDecoder().decode(response.body)) } catch { throw xmlError() }
    if (root.local === 'error') upstreamError(root)
    const channel = root.local === 'rss' ? child(root, 'channel') : null
    if (!channel) throw upstream('Indexer returned an invalid feed')
    const results = new Map()
    for (const item of channel.children) {
      if (item.prefix || item.local !== 'item') continue
      const entry = result(item, wanted[kind])
      if (entry && !results.has(entry.id)) results.set(entry.id, entry)
      if (results.size >= limits.results) break
    }
    return [...results.values()]
  }

  async function descriptor(entry) {
    const locator = entry?.locator
    check(typeof locator === 'string' && locator.length >= 1 && locator.length <= limits.locator, 400, 'Invalid release')
    if (/^magnet:/i.test(locator)) {
      const magnet = torznab ? safeMagnet(locator, apiKey) : null
      check(magnet, 400, 'Invalid release')
      return { format: 'magnet', data: magnet }
    }
    const link = sameOrigin(locator)
    check(link && link.search.length <= limits.locator, 400, 'Invalid release')
    const response = await request(restore(link),
      torznab ? 'application/x-bittorrent, */*;q=0.5' : 'application/x-nzb, application/xml;q=0.9, */*;q=0.5',
      limits.descriptorBytes, limits.descriptorTimeout)
    if (response.redirect !== undefined) {
      const magnet = torznab ? safeMagnet(response.redirect, apiKey) : null
      if (!magnet) throw upstream('Indexer redirected; redirects are not followed')
      return { format: 'magnet', data: magnet }
    }
    if (torznab) {
      bencodedTorrent(response.body)
      return { format: 'torrent', data: response.body }
    }
    const text = new TextDecoder().decode(response.body)
    validNzb(text)
    return { format: 'nzb', data: text }
  }

  return { id, name: name.trim(), type, search, descriptor }
}
