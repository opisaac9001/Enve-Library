import { opfCredits, roleIndex } from './opf-credits.mjs'
import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { SaxesParser } from 'saxes'
import { openPromise } from 'yauzl'
import { check } from './common.mjs'
import { isbn } from './duplicate-matches.mjs'

const containerPath = 'META-INF/container.xml'
const packageType = 'application/oebps-package+xml'
const fallbackType = 'application/octet-stream'
const invalid = 'This EPUB could not be read'
const maxEntries = 10000
const maxManifest = 10000
const maxSpine = 5000
const maxTocNodes = 5000
const maxTocDepth = 16
const maxXmlNodes = 100000
const maxXmlDepth = 64
const containerLimit = 64 * 1024
const xmlLimit = 4 * 1024 * 1024
const resourceLimit = 1024 * 1024 * 1024
const cacheSize = 16
const decoder = new TextDecoder('utf-8', { fatal: true })
const mediaType = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/
const unsafeSegment = /[\\/\x00-\x1f\x7f]/
const cache = new Map()

const extensionTypes = {
  xhtml: 'application/xhtml+xml', html: 'text/html', htm: 'text/html', css: 'text/css',
  xml: 'application/xml', opf: packageType, ncx: 'application/x-dtbncx+xml', smil: 'application/smil+xml',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'video/mp4', ogg: 'audio/ogg', js: 'text/javascript',
  ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2',
}

const htmlEntities = {
  nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ', shy: '­', ndash: '–', mdash: '—',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»',
  hellip: '…', middot: '·', bull: '•', copy: '©', reg: '®', trade: '™',
  sect: '§', para: '¶', deg: '°', times: '×', eacute: 'é', egrave: 'è',
  aacute: 'á', agrave: 'à', uuml: 'ü', ouml: 'ö', auml: 'ä', ccedil: 'ç',
}

const isElement = (node) => typeof node === 'object'
const localName = (name) => name.slice(name.indexOf(':') + 1)
const children = (node, name) => node?.children.filter((item) => isElement(item) && item.name === name) ?? []
const child = (node, name) => node?.children.find((item) => isElement(item) && item.name === name)

function attr(node, name) {
  if (!node) return undefined
  if (name in node.attributes) return node.attributes[name]
  const key = Object.keys(node.attributes).find((candidate) => localName(candidate) === name)
  return key && node.attributes[key]
}

function descendants(node, name) {
  const found = []
  const pending = node ? [node] : []
  while (pending.length) {
    const next = pending.pop()
    if (next.name === name) found.push(next)
    for (let i = next.children.length - 1; i >= 0; i--) if (isElement(next.children[i])) pending.push(next.children[i])
  }
  return found
}

function textOf(node) {
  let text = ''
  const pending = node ? [node] : []
  while (pending.length) {
    const next = pending.pop()
    if (typeof next === 'string') text += next
    else for (let i = next.children.length - 1; i >= 0; i--) pending.push(next.children[i])
  }
  return text
}

function clean(value, max = 1000) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) || undefined : undefined
}

function parseXml(bytes, html = false) {
  const parser = new SaxesParser()
  if (html) Object.assign(parser.ENTITIES, htmlEntities)
  const root = { name: '', attributes: {}, children: [] }
  const stack = [root]
  let nodes = 0
  parser.on('doctype', (doctype) => {
    if (doctype.includes('[')) throw new Error('Internal DTD subsets are unsupported')
  })
  parser.on('opentag', ({ name, attributes }) => {
    if (stack.length > maxXmlDepth || ++nodes > maxXmlNodes) throw new Error('XML limits exceeded')
    const element = { name: localName(name), attributes, children: [] }
    stack.at(-1).children.push(element)
    stack.push(element)
  })
  parser.on('closetag', () => stack.pop())
  const append = (value) => {
    if (stack.length < 2) return
    if (++nodes > maxXmlNodes) throw new Error('XML limits exceeded')
    stack.at(-1).children.push(value)
  }
  parser.on('text', append)
  parser.on('cdata', append)
  parser.write(decoder.decode(bytes)).close()
  return root.children.find(isElement)
}

function decodeSegment(part) {
  try {
    return decodeURIComponent(part)
  } catch {
    return null
  }
}

// Resolves a package href against the ZIP path of the document that contains it.
function resolveHref(documentPath, href) {
  if (typeof href !== 'string' || !href || href.length > 2048) return null
  const hash = href.indexOf('#')
  const path = hash >= 0 ? href.slice(0, hash) : href
  const fragment = hash >= 0 ? href.slice(hash + 1) : ''
  if (path.startsWith('/') || path.includes('?') || /^[a-z][a-z\d+.-]*:/i.test(path)) return null
  const parts = documentPath.split('/').filter(Boolean)
  if (path) parts.pop()
  for (const raw of path.split('/')) {
    const part = decodeSegment(raw)
    if (part === null || unsafeSegment.test(part)) return null
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (!parts.length) return null
      parts.pop()
    } else parts.push(part)
  }
  return parts.length && parts.length <= 80 ? { path: parts.join('/'), fragment } : null
}

function contentType(declared, path) {
  const value = declared?.trim().toLowerCase()
  if (value && mediaType.test(value)) return value
  return extensionTypes[path.slice(path.lastIndexOf('.') + 1).toLowerCase()] ?? fallbackType
}

async function withArchive(file, use) {
  let zip
  try {
    zip = await openPromise(file, { lazyEntries: true, autoClose: false, strictFileNames: true })
    check(zip.entryCount <= maxEntries, 422, 'This EPUB has too many entries')
    const names = new Set()
    const entries = new Map()
    for await (const entry of zip.eachEntry()) {
      check(!names.has(entry.fileName), 422, 'This EPUB contains duplicate entries')
      names.add(entry.fileName)
      const type = (entry.externalFileAttributes >>> 16) & 0o170000
      if (!entry.fileName.endsWith('/') && (type === 0 || type === 0o100000) && !entry.isEncrypted() &&
          [0, 8].includes(entry.compressionMethod)) entries.set(entry.fileName, entry)
    }
    return await use(zip, entries)
  } catch (error) {
    if (error.status) throw error
    check(error.code !== 'ENOENT', 404, 'This EPUB is unavailable')
    check(false, 422, invalid)
  } finally {
    // Open read streams hold their own reference, so a returned response keeps streaming.
    zip?.close()
  }
}

async function readBytes(zip, entry, limit) {
  check(entry, 422, invalid)
  check(entry.uncompressedSize <= limit, 422, 'This EPUB package document is too large')
  const chunks = []
  let size = 0
  for await (const chunk of await zip.openReadStreamPromise(entry)) {
    size += chunk.length
    check(size <= limit, 422, 'This EPUB package document is too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}

function tocItem(label, target, items, known) {
  const href = target && known.has(target.path) ? target.path + (target.fragment ? '#' + target.fragment : '') : null
  return { label: label ?? '', href, children: items.length ? items : null }
}

function navItems(list, path, known, budget, depth) {
  const items = []
  if (!list || depth >= maxTocDepth) return items
  for (const li of children(list, 'li')) {
    if (++budget.nodes > maxTocNodes) break
    const link = child(li, 'a') ?? child(li, 'span')
    const label = clean(textOf(link), 500)
    const target = link?.name === 'a' ? resolveHref(path, attr(link, 'href')) : null
    const nested = navItems(child(li, 'ol'), path, known, budget, depth + 1)
    if (label || nested.length) items.push(tocItem(label, target, nested, known))
  }
  return items
}

function ncxItems(parent, path, known, budget, depth) {
  const items = []
  if (!parent || depth >= maxTocDepth) return items
  for (const point of children(parent, 'navPoint')) {
    if (++budget.nodes > maxTocNodes) break
    const label = clean(textOf(child(child(point, 'navLabel'), 'text')), 500)
    const target = resolveHref(path, attr(child(point, 'content'), 'src'))
    const nested = ncxItems(point, path, known, budget, depth + 1)
    if (label || nested.length) items.push(tocItem(label, target, nested, known))
  }
  return items
}

async function readToc(zip, entries, manifest, ncx) {
  const known = new Set(manifest.map((item) => item.href))
  const nav = manifest.find((item) => item.properties?.includes('nav'))
  const sources = [
    nav && [nav, true, (root) => {
      const navs = descendants(root, 'nav')
      const toc = navs.find((node) => attr(node, 'type')?.split(/\s+/).includes('toc')) ?? navs[0]
      return navItems(descendants(toc, 'ol')[0], nav.href, known, { nodes: 0 }, 0)
    }],
    ncx && [ncx, false, (root) => ncxItems(descendants(root, 'navMap')[0], ncx.href, known, { nodes: 0 }, 0)],
  ]
  for (const source of sources) {
    if (!source) continue
    const [item, html, read] = source
    try {
      const items = read(parseXml(await readBytes(zip, entries.get(item.href), xmlLimit), html))
      if (items.length) return { label: 'Table of Contents', href: null, children: items }
    } catch {
      continue
    }
  }
  return null
}

function seriesNumber(value) {
  const number = value?.trim() ? Number(value) : NaN
  return Number.isFinite(number) && number >= 0 && number <= 1e6 ? number : undefined
}

function readMetadata(opf, spineNode) {
  const node = child(opf, 'metadata')
  const dc = (name) => children(node, name)
  const refines = new Map()
  const roles = roleIndex()
  const properties = []
  const named = new Map()
  for (const meta of children(node, 'meta')) {
    const property = attr(meta, 'property')
    const name = attr(meta, 'name')
    if (property) {
      const value = clean(textOf(meta))
      const target = attr(meta, 'refines')
      if (property === 'role') roles.add(target, value)
      if (target?.startsWith('#')) {
        const id = target.slice(1)
        if (!refines.has(id)) refines.set(id, new Map())
        if (!refines.get(id).has(property)) refines.get(id).set(property, value)
      } else properties.push({ property, value, id: attr(meta, 'id') })
    } else if (name && !named.has(name)) named.set(name, clean(attr(meta, 'content')))
  }
  const refined = (element, property) => refines.get(attr(element, 'id'))?.get(property)
  const property = (name) => properties.find((entry) => entry.property === name)?.value

  const titles = dc('title')
    .map((element) => ({ value: clean(textOf(element)), type: refined(element, 'title-type') }))
    .filter((title) => title.value)
  const main = titles.find((title) => title.type === 'main') ?? titles.find((title) => title.type !== 'subtitle') ?? titles[0]
  const subtitle = titles.find((title) => title.type === 'subtitle' && title !== main)

  const { authors = [], ...credits } = opfCredits([...dc('creator'), ...dc('contributor')].map(element => ({
    name: clean(textOf(element), 500), creator: element.name === 'creator',
    roles: roles.get(attr(element, 'id'), attr(element, 'role')),
  })))
  const categories = [...new Set(dc('subject').map((element) => clean(textOf(element), 200)).filter(Boolean))].slice(0, 100)
  const language = clean(textOf(dc('language')[0]), 64)
  const publisher = clean(textOf(dc('publisher')[0]), 500)
  const description = textOf(dc('description')[0]).trim().slice(0, 65536) || undefined
  const uniqueId = attr(opf, 'unique-identifier')
  const identifiers = dc('identifier')
  const identifier = clean(textOf(identifiers.find((element) => uniqueId && attr(element, 'id') === uniqueId) ?? identifiers[0]), 500)

  const collections = properties.filter((entry) => entry.property === 'belongs-to-collection' && entry.value)
  const collectionType = (entry) => entry.id && refines.get(entry.id)?.get('collection-type')
  const collection = collections.find((entry) => collectionType(entry) === 'series') ??
    collections.find((entry) => !collectionType(entry))
  const series = collection
    ? { name: collection.value, number: seriesNumber(collection.id && refines.get(collection.id)?.get('group-position')) }
    : { name: named.get('calibre:series'), number: seriesNumber(named.get('calibre:series_index')) }

  const upstream = Object.fromEntries(Object.entries({
    title: main?.value,
    creator: authors[0],
    language,
    publisher,
    identifier,
    description,
    'rendition:layout': property('rendition:layout'),
    'rendition:orientation': property('rendition:orientation'),
    'rendition:spread': property('rendition:spread'),
    'media:duration': property('media:duration'),
    'page-progression-direction': clean(attr(spineNode, 'page-progression-direction'), 16),
  }).filter(([, value]) => value !== undefined))

  const metadata = {
    title: main?.value ?? null,
    subtitle: subtitle?.value ?? null,
    authors, ...credits,
    language: language ?? null,
    description: description ?? null,
    publisher: publisher ?? null,
    categories,
  }
  const code = identifiers.map(element => isbn(textOf(element).trim().replace(/^(?:urn:)?isbn:/i, ''))).find(Boolean)
  if (code) metadata.isbn13 = code
  if (series.name) {
    metadata.seriesName = series.name
    if (series.number !== undefined) metadata.seriesNumber = series.number
  }
  return { upstream, metadata, coverId: named.get('cover') }
}

async function readEpub(zip, entries) {
  const container = parseXml(await readBytes(zip, entries.get(containerPath), containerLimit))
  const rootfiles = descendants(container, 'rootfile')
  const rootfile = rootfiles.find((node) => attr(node, 'media-type') === packageType) ?? rootfiles[0]
  const opfPath = resolveHref('', attr(rootfile, 'full-path'))?.path
  check(opfPath && entries.has(opfPath), 422, 'This EPUB has no package document')
  const opf = parseXml(await readBytes(zip, entries.get(opfPath), xmlLimit))
  const manifestNode = child(opf, 'manifest')
  const spineNode = child(opf, 'spine')
  check(opf?.name === 'package' && manifestNode && spineNode, 422, invalid)

  const declared = children(manifestNode, 'item')
  check(declared.length <= maxManifest, 422, 'This EPUB manifest is too large')
  const manifest = []
  const byId = new Map()
  const resources = new Map([[containerPath, 'application/xml'], [opfPath, packageType]])
  for (const node of declared) {
    const id = attr(node, 'id')
    const target = resolveHref(opfPath, attr(node, 'href'))
    const entry = target && !target.fragment && entries.get(target.path)
    if (!id || byId.has(id) || !entry || manifest.some((item) => item.href === target.path)) continue
    const properties = attr(node, 'properties')?.split(/\s+/).filter(Boolean).slice(0, 16)
    const item = {
      id,
      href: target.path,
      mediaType: contentType(attr(node, 'media-type'), target.path),
      properties: properties?.length ? properties : null,
      size: entry.uncompressedSize,
    }
    manifest.push(item)
    byId.set(id, item)
    resources.set(item.href, item.mediaType)
  }

  const references = children(spineNode, 'itemref')
  check(references.length <= maxSpine, 422, 'This EPUB reading order is too large')
  const spine = references
    .map((node) => [byId.get(attr(node, 'idref')), attr(node, 'linear') !== 'no'])
    .filter(([item]) => item)
    .map(([item, linear]) => ({ idref: item.id, href: item.href, mediaType: item.mediaType, linear }))

  const { upstream, metadata, coverId } = readMetadata(opf, spineNode)
  const ncx = byId.get(attr(spineNode, 'toc')) ?? manifest.find((item) => item.mediaType === 'application/x-dtbncx+xml')
  const cover = manifest.find((item) => item.properties?.includes('cover-image')) ?? byId.get(coverId)
  const info = {
    containerPath: opfPath,
    rootPath: opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '',
    spine,
    manifest,
    toc: await readToc(zip, entries, manifest, ncx),
    metadata: upstream,
    coverPath: cover?.mediaType.startsWith('image/') ? cover.href : null,
  }
  return { info, metadata, resources }
}

async function loadPackage(file) {
  const stats = await stat(file).catch(() => null)
  check(stats?.isFile(), 404, 'This EPUB is unavailable')
  const key = [file, stats.dev, stats.ino, stats.size, stats.mtimeMs].join('\0')
  let pending = cache.get(key)
  if (pending) cache.delete(key)
  else {
    pending = withArchive(file, readEpub)
    pending.catch(() => cache.get(key) === pending && cache.delete(key))
  }
  cache.set(key, pending)
  if (cache.size > cacheSize) cache.delete(cache.keys().next().value)
  return pending
}

function locate(pkg, resource) {
  check(typeof resource === 'string' && resource.length > 0 && resource.length <= 2048, 404)
  const raw = resource.replace(/^\/+/, '').split('/')
  check(raw.length <= 80, 404)
  const valid = (parts) => parts.every((part) => part && part !== '.' && part !== '..' && part.length <= 255 && !unsafeSegment.test(part))
  const { rootPath } = pkg.info
  for (const parts of [raw.map(decodeSegment), raw]) {
    if (!parts.every((part) => part !== null) || !valid(parts)) continue
    const path = parts.join('/')
    if (pkg.resources.has(path)) return path
    if (rootPath && pkg.resources.has(rootPath + path)) return rootPath + path
  }
  check(false, 404, 'This EPUB resource is unavailable')
}

export function epubFingerprint(file, signal) {
  return withArchive(file, async (zip, entries) => {
    const hash = createHash('sha256')
    let remaining = 128 * 1024 ** 2
    for (const name of [...entries.keys()].sort()) {
      signal?.throwIfAborted()
      const entry = entries.get(name)
      remaining -= entry.uncompressedSize
      check(remaining >= 0, 413, 'EPUB comparison is limited to 128 MiB per expanded book.')
      hash.update(JSON.stringify([name, entry.uncompressedSize]))
      for await (const chunk of await zip.openReadStreamPromise(entry)) {
        signal?.throwIfAborted()
        hash.update(chunk)
      }
    }
    return hash.digest('hex')
  })
}

export async function inspectEpub(file) {
  const { info, metadata } = await loadPackage(file)
  return structuredClone({ info, metadata })
}

export async function epubEntry(file, resource) {
  const pkg = await loadPackage(file)
  const path = locate(pkg, resource)
  return withArchive(file, async (zip, entries) => {
    const entry = entries.get(path)
    check(entry, 404, 'This EPUB resource is unavailable')
    check(entry.uncompressedSize <= resourceLimit, 413, 'This EPUB resource is too large')
    const body = Readable.toWeb(await zip.openReadStreamPromise(entry))
    return new Response(body, {
      headers: { 'content-type': pkg.resources.get(path), 'content-length': String(entry.uncompressedSize) },
    })
  })
}
