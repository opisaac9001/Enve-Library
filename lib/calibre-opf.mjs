import { opfCredits, roleIndex } from './opf-credits.mjs'
import { SaxesParser } from 'saxes'
import { check } from './common.mjs'
import { isbn } from './duplicate-matches.mjs'

const opfNs = 'http://www.idpf.org/2007/opf'
const dcNs = 'http://purl.org/dc/elements/1.1/'
const maxFiles = 500
const maxFileBytes = 1024 ** 2
const maxTotalBytes = 8 * 1024 ** 2
const maxDepth = 16
const maxNodes = 20000
const maxText = 128 * 1024
const maxList = 80
const undefinedYear = 101
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…' }
const blocks = new Set(['p', 'div', 'br', 'li', 'blockquote', 'tr', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'])

const label = entry => `Calibre metadata file ${entry}`
const line = value => value.replace(/\s+/g, ' ').trim()
const fold = value => value.toLowerCase()
const safeName = (value, limit) => value && value.length <= limit && !/[<>\x00-\x1f\x7f-\x9f]/.test(value)

function readEntries(xml, entry) {
  const parser = new SaxesParser({ xmlns: true })
  const entries = []
  const stack = []
  let metadata = null
  let current = null
  let nodes = 0
  const count = () => check(++nodes <= maxNodes, 413, `${label(entry)} has too many XML nodes`)
  parser.on('xmldecl', ({ encoding }) =>
    check(!encoding || /^utf-?8$/i.test(encoding), 400, `${label(entry)} must be UTF-8`))
  parser.on('doctype', () => check(false, 400, `${label(entry)} must not contain a DTD`))
  parser.on('opentag', tag => {
    count()
    check(stack.length < maxDepth, 413, `${label(entry)} is nested too deeply`)
    if (!stack.length) {
      check(tag.uri === opfNs && tag.local === 'package', 400, `${label(entry)} is not an OPF package document`)
    } else if (stack.length === 1 && tag.uri === opfNs && tag.local === 'metadata') {
      check(!metadata, 400, `${label(entry)} has multiple metadata sections`)
      metadata = tag
    } else if (stack.length === 2 && stack[1] === metadata) {
      const attributes = {}
      for (const { uri, local, value } of Object.values(tag.attributes)) {
        if (uri === '' || uri === opfNs) attributes[local] ??= value
      }
      current = { uri: tag.uri, local: tag.local, attributes, text: '' }
      entries.push(current)
    }
    stack.push(tag)
  })
  parser.on('closetag', () => {
    stack.pop()
    if (stack.length === 2) current = null
  })
  const append = text => {
    count()
    if (current && current.text.length < maxText) current.text += text.slice(0, maxText - current.text.length)
  }
  parser.on('text', append)
  parser.on('cdata', append)
  try {
    parser.write(xml).close()
  } catch (error) {
    if (error.status) throw error
    check(false, 400, `${label(entry)} is not well-formed XML`)
  }
  check(metadata, 400, `${label(entry)} has no OPF metadata`)
  return entries
}

function decodeEntity(match, body) {
  if (body[0] !== '#') return entities[body.toLowerCase()] ?? match
  const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : Number(body.slice(1))
  const allowed = code === 9 || code === 10 || (code >= 0x20 && code < 0x7f) || (code > 0x9f && code <= 0x10ffff &&
    (code < 0xd800 || code > 0xdfff))
  return allowed ? String.fromCodePoint(code) : ''
}

// Calibre stores comments as escaped HTML; reduce it to paragraphs of plain text.
export function plainText(html) {
  let text = ''
  let skipping = null
  for (const [token] of html.matchAll(/<[^<>]*>|[^<]+|</g)) {
    const tag = token.length > 1 && token[0] === '<' ? /^<(\/?)([a-z][a-z0-9]*)/i.exec(token) : null
    if (skipping) {
      if (tag?.[1] && fold(tag[2]) === skipping) skipping = null
    } else if (tag) {
      const name = fold(tag[2])
      if (!tag[1] && (name === 'script' || name === 'style') && !token.endsWith('/>')) skipping = name
      else if (blocks.has(name)) text += '\n'
    } else if (token.length === 1 || token[0] !== '<') text += token
  }
  const lines = text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, decodeEntity)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').split(/\r\n?|\n/).map(line)
  let result = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 10000).trimEnd()
  if (/[\ud800-\udbff]$/.test(result)) result = result.slice(0, -1)
  return result || undefined
}

export function names(values, limit, comma = true) {
  const seen = new Set()
  const result = []
  for (const value of values) {
    if (result.length >= maxList) break
    if (!safeName(value, limit) || (!comma && value.includes(',')) || seen.has(fold(value))) continue
    seen.add(fold(value))
    result.push(value)
  }
  return result
}

function publication(entries) {
  const dates = entries.filter(item => item.uri === dcNs && item.local === 'date')
  const chosen = dates.find(item => fold(item.attributes.event ?? '') === 'publication') ??
    dates.find(item => !item.attributes.event)
  const match = /^(\d{4})(?:-(\d{2})-(\d{2}))?(?:T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(line(chosen?.text ?? ''))
  return publicationDate(match)
}

export function publicationDate(match) {
  if (!match || Number(match[1]) <= undefinedYear) return {}
  const publishedYear = Number(match[1])
  if (!match[2]) return { publishedYear }
  const publishedDate = `${match[1]}-${match[2]}-${match[3]}`
  const date = new Date(publishedDate + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(publishedDate)
    ? { publishedYear, publishedDate } : { publishedYear }
}

function seriesOf(metas, refined) {
  const named = key => metas.find(item => item.attributes.name === key)?.attributes.content
  let name = named('calibre:series')
  let position = named('calibre:series_index')
  if (name === undefined) {
    const collections = metas.filter(item => item.attributes.property === 'belongs-to-collection' && !item.attributes.refines)
    const kind = item => line(refined(item.attributes.id, 'collection-type') ?? '')
    const collection = collections.find(item => kind(item) === 'series') ?? collections.find(item => !kind(item))
    name = collection?.text
    position = refined(collection?.attributes.id, 'group-position')
  }
  name = line(name ?? '')
  if (!safeName(name, 240)) return {}
  const index = line(position ?? '') ? Number(line(position)) : NaN
  return { series: name, ...(Number.isFinite(index) && index >= 0 && index <= 100000 && { seriesIndex: index }) }
}

function identifiers(entries) {
  const found = {}
  for (const item of entries) {
    if (item.uri !== dcNs || item.local !== 'identifier') continue
    let value = line(item.text)
    let scheme = item.attributes.scheme && fold(item.attributes.scheme)
    if (!scheme) {
      const prefixed = /^(?:urn:)?([a-z][a-z0-9_-]{0,31}):(.+)$/i.exec(value)
      if (!prefixed) continue
      scheme = fold(prefixed[1])
      value = prefixed[2].trim()
    }
    if (scheme === 'isbn' || scheme === 'isbn10' || scheme === 'isbn13') {
      const key = value.replace(/[\s-]+/g, '').toUpperCase()
      if (isbn(key)) found[key.length === 13 ? 'isbn13' : 'isbn10'] ??= key
    } else if (scheme === 'google' && /^[\w-]{1,80}$/.test(value)) found.googleId ??= value
    else if (scheme === 'openlibrary' && /^OL\d{1,15}[MW]$/.test(value)) found.openlibraryId ??= value
    else if (scheme === 'applebooks' && /^\d{1,18}$/.test(value)) found.applebooksId ??= value
  }
  const { isbn10, isbn13, ...externalIds } = found
  return { ...(isbn10 && { isbn10 }), ...(isbn13 && { isbn13 }), externalIds }
}

function calibreRow(xml, entry) {
  const entries = readEntries(xml, entry)
  const dc = local => entries.filter(item => item.uri === dcNs && item.local === local)
  const metas = entries.filter(item => item.uri === opfNs && item.local === 'meta')
  const refinements = new Map()
  const roles = roleIndex()
  for (const { attributes: { refines, property }, text } of metas) {
    if (property === 'role') roles.add(refines, text)
    if (refines?.startsWith('#') && property) {
      const key = refines.slice(1) + '\0' + property
      if (!refinements.has(key)) refinements.set(key, text)
    }
  }
  const refined = (id, property) => id ? refinements.get(id + '\0' + property) : undefined
  const title = line(dc('title')[0]?.text ?? '')
  check(title, 400, `${label(entry)} has no title`)
  check(title.length <= 300, 400, `${label(entry)} has a title longer than 300 characters`)
  const people = [...dc('creator'), ...dc('contributor')].map(item => ({
    name: line(item.text), creator: item.local === 'creator',
    roles: roles.get(item.attributes.id, item.attributes.role),
  }))
  const { authors = [], narrator: narrators = [], ...credits } = opfCredits(
    people.filter(({ name }) => safeName(name, 120) && name !== 'Unknown'), maxList)
  const tags = names(dc('subject').map(item => line(item.text)), 100, false)
  const publisher = dc('publisher').map(item => line(item.text)).find(value => safeName(value, 240))
  const fallback = metas.find(item => item.attributes.name === 'calibre:fallback_language')?.attributes.content
  const language = dc('language').map(item => line(item.text)).filter(value => value !== fallback)
    .find(value => value.length <= 10 && /^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/i.test(value) && fold(value) !== 'und')
  const description = plainText(dc('description')[0]?.text ?? '')
  return {
    title, authors, narrators, tags, ...credits,
    ...(publisher && { publisher }), ...(language && { language }), ...(description && { description }),
    ...publication(entries), ...seriesOf(metas, refined), ...identifiers(entries),
  }
}

export function calibreRows(files) {
  check(Array.isArray(files) && files.length > 0, 400, 'Choose between 1 and 500 Calibre metadata files')
  check(files.length <= maxFiles, 413, 'Choose between 1 and 500 Calibre metadata files')
  let total = 0
  for (let index = 0; index < files.length; index++) {
    const xml = files[index]
    const entry = index + 1
    check(typeof xml === 'string' && xml.length > 0, 400, `${label(entry)} must be XML text`)
    check(xml.isWellFormed(), 400, `${label(entry)} must be UTF-8`)
    const size = xml.length > maxFileBytes ? Infinity : Buffer.byteLength(xml, 'utf8')
    check(size <= maxFileBytes, 413, `${label(entry)} is larger than 1 MiB`)
    total += size
    check(total <= maxTotalBytes, 413, `${label(entry)} exceeds the 8 MiB total for Calibre metadata files`)
  }
  return files.map((xml, index) => calibreRow(xml, index + 1))
}
