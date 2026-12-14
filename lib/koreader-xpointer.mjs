import { SaxesParser } from 'saxes'

const documentLimit = 2 * 1024 * 1024
const depthLimit = 128
const nodeLimit = 200000
const pathLimit = 4096
const quoteLimit = 4096
const matchLimit = 4096
const minQuote = 32
const maxQuote = 80
const radii = [32, 96, 256]
const ignored = new Set(['script', 'style', 'noscript', 'iframe', 'object', 'template'])
const pointer = /^\/body(?:\[1\])?\/DocFragment(?:\[[1-9]\d{0,5}\])?((?:\/[^/.]+)+)(?:\.(\d{1,9}))?$/
const step = /^(text\(\)|[a-z_][\w-]*)(?:\[([1-9]\d{0,5})\])?$/i
const tagName = /^[a-z_][\w-]*$/
const blank = /^[ \t\r\n]*$/

const isSpace = (code) => code === 32 || code === 9 || code === 10 || code === 13
const splitsPair = (text, index) => /[\udc00-\udfff]/.test(text[index] ?? '')
const pick = (list, index) => (index ? list[index - 1] : list.length === 1 ? list[0] : undefined)

function parse(xml) {
  if (typeof xml !== 'string' || xml.length > documentLimit) return null
  const parser = new SaxesParser()
  const texts = []
  let text = '', depth = 0, nodes = 0, hidden = 0, root, body, current
  parser.on('opentag', ({ name, attributes }) => {
    if (++depth > depthLimit) throw new Error('Too many nested elements')
    const tag = name.split(':').at(-1).toLowerCase()
    if (depth === 1) root = tag
    if (hidden || (!current && (depth !== 2 || root !== 'html' || tag !== 'body'))) return
    if (!current && body) throw new Error('Multiple bodies')
    if (++nodes > nodeLimit) throw new Error('Too many nodes')
    const element = { tag, depth, parent: current, children: [], start: text.length, pre: tag === 'pre' || !!current?.pre }
    if (current) current.children.push(element)
    else body = element
    if (ignored.has(tag) || 'hidden' in attributes) {
      element.hidden = true
      hidden = depth
    } else current = element
  })
  const append = (value) => {
    if (!current || hidden || !value) return
    let node = current.children.at(-1)
    if (node?.raw === undefined) {
      if (++nodes > nodeLimit) throw new Error('Too many nodes')
      node = { parent: current, start: text.length, raw: '' }
      current.children.push(node)
      texts.push(node)
    }
    node.raw += value
    text += value
  }
  parser.on('text', append)
  parser.on('cdata', append)
  parser.on('closetag', () => {
    if (depth === hidden) hidden = 0
    else if (depth === current?.depth) current = current.parent
    depth--
  })
  try {
    parser.write(xml).close()
  } catch {
    return null
  }
  return body ? { text, texts, body } : null
}

// One KOReader unit is a code point, or a whole XML whitespace run outside <pre>.
function advance(node, index) {
  const code = node.raw.codePointAt(index)
  index += code > 0xffff ? 2 : 1
  if (!node.parent.pre && isSpace(code)) while (isSpace(node.raw.charCodeAt(index))) index++
  return index
}

function toRaw(node, units) {
  let index = 0
  for (; units > 0; units--) {
    if (index >= node.raw.length) return -1
    index = advance(node, index)
  }
  return index
}

function toUnits(node, index) {
  let units = 0
  for (let i = 0; i < index; i = advance(node, i)) units++
  return units
}

// KOReader may or may not keep whitespace-only text nodes; callers accept only results both readings agree on.
const textChildren = (element, all) =>
  element.children.filter((child) => child.raw !== undefined && (all || !blank.test(child.raw)))

function textStep(node, all) {
  const siblings = textChildren(node.parent, all)
  const index = siblings.indexOf(node)
  if (index < 0) return null
  return siblings.length > 1 ? `text()[${index + 1}]` : 'text()'
}

function resolve(doc, value) {
  const match = typeof value === 'string' && value.length <= pathLimit && pointer.exec(value)
  if (!match) return -1
  const steps = match[1].slice(1).split('/')
  const offset = match[2] === undefined ? undefined : Number(match[2])
  let element = { children: [doc.body], start: 0 }
  for (const [position, part] of steps.entries()) {
    const parts = step.exec(part)
    if (!parts) return -1
    const name = parts[1].toLowerCase()
    const index = parts[2] && Number(parts[2])
    if (name === 'text()') {
      if (position !== steps.length - 1) return -1
      const units = offset ?? 0
      const nodes = [true, false]
        .map((all) => pick(textChildren(element, all), index))
        .filter((node) => node && toRaw(node, units) >= 0)
      if (!nodes.length || nodes.some((node) => node !== nodes[0])) return -1
      return nodes[0].start + toRaw(nodes[0], units)
    }
    element = pick(element.children.filter((child) => child.tag === name), index)
    if (!element || element.hidden) return -1
  }
  return offset || !element.children.length ? -1 : element.start
}

function locate(text, { before, highlight, after }, strict) {
  let match = -1, last = -1, count = 0
  for (let i = text.indexOf(highlight); i >= 0; i = text.indexOf(highlight, i + 1)) {
    if (++count > matchLimit) return -1
    last = i
    if (i >= before.length && text.startsWith(before, i - before.length) && text.startsWith(after, i + highlight.length)) {
      if (match >= 0) return -1
      match = i
    }
  }
  return match >= 0 || strict ? match : count === 1 ? last : -1
}

function textAt(texts, index) {
  let low = 0, high = texts.length - 1
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (texts[middle].start <= index) low = middle
    else high = middle - 1
  }
  return texts[low]
}

export function quoteForXPointer(xml, progress) {
  const doc = parse(xml)
  const offset = doc ? resolve(doc, progress) : -1
  if (offset < 0) return null
  const { text } = doc
  let start = offset
  while (start < text.length && /\s/.test(text[start])) start++
  const ahead = text.slice(start, start + maxQuote)
  const space = ahead.slice(minQuote).search(/\s/)
  let end = start + (space < 0 ? ahead.length : minQuote + space)
  if (splitsPair(text, end)) end--
  if (end <= start) return null
  return passage(text, start, end)
}

function passage(text, start, end) {
  const highlight = text.slice(start, end)
  for (const radius of radii) {
    let from = Math.max(0, start - radius)
    let to = Math.min(text.length, end + radius)
    if (splitsPair(text, from)) from++
    if (splitsPair(text, to)) to--
    const quote = { before: text.slice(from, start), highlight, after: text.slice(end, to) }
    if (locate(text, quote, true) === start) return { quote, progression: start / text.length }
  }
  return null
}

function pathAt(doc, fragment, index, end = false) {
  const node = textAt(doc.texts, end ? index - 1 : index)
  const text = textStep(node, true)
  if (!text || text !== textStep(node, false)) return null
  const path = []
  for (let element = node.parent; element; element = element.parent) {
    if (!tagName.test(element.tag)) return null
    const same = (element.parent?.children ?? [element]).filter((child) => child.tag === element.tag)
    path.unshift(same.length > 1 ? element.tag + '[' + (same.indexOf(element) + 1) + ']' : element.tag)
  }
  const pointer = '/body/DocFragment[' + fragment + ']/' + path.join('/') + '/' + text + '.' + toUnits(node, index - node.start)
  return pointer.length <= pathLimit ? pointer : null
}

export function xpointerForQuote(xml, fragment, quote, range = false) {
  if (!Number.isSafeInteger(fragment) || fragment < 1 || fragment > 999999) return null
  const { before = '', highlight, after = '' } = quote ?? {}
  const parts = [before, highlight, after]
  if (!parts.every((part) => typeof part === 'string' && part.length <= quoteLimit) || !highlight.trim()) return null
  const doc = parse(xml)
  const match = doc ? locate(doc.text, { before, highlight, after }, false) : -1
  if (match < 0) return null
  const index = match + highlight.length - highlight.trimStart().length
  const start = pathAt(doc, fragment, index)
  if (!range || !start) return start
  const end = match + highlight.trimEnd().length
  const finish = pathAt(doc, fragment, end, true)
  return finish && resolve(doc, start) === index && resolve(doc, finish) === end ? { start, finish } : null
}

const normalized = value => value.normalize('NFC').replace(/\s+/gu, ' ').trim()

export function quoteForRange(xml, first, last, expected) {
  const doc = parse(xml)
  if (!doc) return null
  const start = resolve(doc, first)
  const end = resolve(doc, last)
  if (start < 0 || end <= start || end - start > quoteLimit) return null
  const text = doc.text.slice(start, end)
  if (!text.trim() || normalized(text) !== normalized(expected)) return null
  return passage(doc.text, start, end)
}

// Keep the original DOM offsets when imported quotes collapse whitespace or combine accents.
function searchable(text) {
  if (!/[^\S ]| {2}|\p{M}/u.test(text)) return { value: text }
  const offsets = new Uint32Array(text.length + 1)
  let raw = 0, pos = 0
  const value = text.replace(/\s+|[^\s]\p{M}+/gu, (run, index) => {
    while (raw < index) offsets[pos++] = raw++
    const replacement = /^\s/u.test(run) ? ' ' : run.normalize('NFC')
    for (let i = 0; i < replacement.length; i++) offsets[pos++] = index + i
    raw += run.length
    return replacement
  })
  while (raw <= text.length) offsets[pos++] = raw++
  return { value, offsets }
}

export function findPassages(xml, expected, from, limit) {
  const doc = parse(xml)
  const needle = normalized(expected)
  if (!doc || !needle || needle.length > quoteLimit) return null
  const { text } = doc
  const { value, offsets } = searchable(text)
  const items = []
  let ambiguous = 0
  let start = value.indexOf(needle, from)
  while (start >= 0 && items.length < limit && ambiguous < 12) {
    const left = offsets?.[start] ?? start, right = offsets?.[start + needle.length] ?? start + needle.length
    const match = right - left <= quoteLimit && !splitsPair(text, left) && !splitsPair(text, right) &&
      normalized(text.slice(left, right)) === needle && passage(text, left, right)
    if (match) items.push({ start, ...match })
    else ambiguous++
    start = value.indexOf(needle, start + 1)
  }
  return { items, ambiguous, next: start < 0 ? null : start }
}
