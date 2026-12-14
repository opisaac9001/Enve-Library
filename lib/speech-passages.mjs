import { SaxesParser } from 'saxes'
import { check, integer } from './common.mjs'

const hidden = new Set(['script', 'style', 'template', 'iframe', 'object', 'noscript', 'rt', 'rp', 'svg', 'audio', 'video'])
const blocks = new Set('address article aside blockquote br dd div dl dt figcaption figure footer h1 h2 h3 h4 h5 h6 header hr li main ol p pre section table td th tr ul'.split(' '))

function chapterText(bytes) {
  const parser = new SaxesParser()
  const boundaries = []
  let nodes = 0, depth = 0, body = 0, skip = 0, text = ''
  function boundary() {
    if (text.length && boundaries.at(-1) !== text.length) boundaries.push(text.length)
    check(boundaries.length <= 50000, 422)
  }
  parser.on('doctype', value => check(!value.includes('['), 422))
  parser.on('opentag', ({ name, attributes }) => {
    check(++depth <= 128 && ++nodes <= 100000, 422)
    const tag = name.split(':').at(-1).toLowerCase()
    if (tag === 'body' && !body) body = depth
    if (!body || skip) return
    if (hidden.has(tag) || 'hidden' in attributes || attributes['aria-hidden'] === 'true' ||
        /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(attributes.style ?? '')) skip = depth
    if (blocks.has(tag)) boundary()
  })
  parser.on('closetag', ({ name }) => {
    if (body && !skip && blocks.has(name.split(':').at(-1).toLowerCase())) boundary()
    if (skip === depth) skip = 0
    if (body === depth) body = 0
    depth--
  })
  const append = value => {
    if (body && !skip) text += value
  }
  parser.on('text', append)
  parser.on('cdata', append)
  parser.write(new TextDecoder('utf8', { fatal: true }).decode(bytes)).close()
  boundary()
  return { text, boundaries }
}

export function speechIndex(bytes, language) {
  let chapter
  try {
    chapter = chapterText(bytes)
  } catch {
    check(false, 422, 'Cannot read this chapter as XHTML')
  }
  const { text, boundaries } = chapter
  let segmenter
  try {
    segmenter = new Intl.Segmenter(language, { granularity: 'sentence' })
  } catch {
    segmenter = new Intl.Segmenter('en', { granularity: 'sentence' })
  }
  const spans = []
  let start = 0
  for (const end of boundaries) {
    for (const { segment, index } of segmenter.segment(text.slice(start, end))) {
      let offset = start + index + segment.length - segment.trimStart().length
      const limit = start + index + segment.trimEnd().length
      while (offset < limit) {
        let next = Math.min(limit, offset + 320)
        if (next < limit) {
          const space = text.slice(offset, next).lastIndexOf(' ')
          if (space > 160) next = offset + space
          if (/[\uDC00-\uDFFF]/.test(text[next])) next--
        }
        spans.push([offset, next])
        check(spans.length <= 30000, 422, 'Too many sentences in this chapter')
        offset = next
        while (offset < limit && /\s/u.test(text[offset])) offset++
      }
    }
    start = end
  }
  return { text, spans }
}

function locate({ text, spans }, anchor) {
  const progression = anchor.locations?.progression ?? 0
  check(Number.isFinite(progression) && progression >= 0 && progression <= 1)
  let offset = Math.floor(text.length * progression)
  if (anchor.text?.highlight) {
    const { highlight, before = '', after = '' } = anchor.text
    check([highlight, before, after].every(value => typeof value === 'string' && value.length <= 8192))
    const context = before + highlight + after
    const exact = (before || after) && text.includes(context)
    const match = exact ? context : highlight
    const prefix = exact ? before.length : 0
    const left = text.lastIndexOf(match, offset - prefix)
    const right = text.indexOf(match, offset - prefix)
    if (left >= 0 && (right < 0 || offset - prefix - left <= right + prefix - offset)) offset = left + prefix
    else if (right >= 0) offset = right + prefix
  }
  const sentence = spans.findIndex(([, end]) => end > offset)
  return sentence === -1 ? Math.max(0, spans.length - 1) : sentence
}

export function passagePage(index, order, section, { from = 0, anchor }) {
  const { text, spans } = index
  const { href, type } = order[section]
  if (anchor != null) {
    check(typeof anchor === 'object' && !Array.isArray(anchor))
    if (anchor.href !== undefined) {
      let match = false
      try {
        match = decodeURIComponent(anchor.href) === decodeURIComponent(href)
      } catch {}
      check(match)
    }
  }
  const count = spans.length
  integer(from, -1, Math.max(0, count - 1))
  const target = anchor ? locate(index, anchor) : from < 0 ? Math.max(0, count - 1) : from
  const start = Math.floor(target / 32) * 32
  const items = spans.slice(start, start + 32).map(([a, b], i) => {
    const progression = a / text.length
    return {
      sentence: start + i,
      locator: {
        href, type,
        locations: { progression, totalProgression: (section + progression) / order.length },
        text: { before: text.slice(Math.max(0, a - 64), a).replace(/^[\uDC00-\uDFFF]/, ''),
          highlight: text.slice(a, b), after: text.slice(b, b + 64).replace(/[\uD800-\uDBFF]$/, '') },
      },
    }
  })
  return { section, count, start, target, items }
}
