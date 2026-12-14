import test from 'node:test'
import assert from 'node:assert/strict'
import { fromKoboRange, toKoboRange } from '../lib/kobo-ranges.mjs'

const href = 'Text/ch1.xhtml'
const title = 'Chapter 1'

function chapter(...parts) {
  let text = ''
  const spans = []
  for (const [id, value] of parts) {
    if (id) spans.push([id, text.length, text.length + value.length])
    text += value
  }
  return { text, spans }
}

const book = chapter(
  ['kobo.1.1', 'The end. Alpha begins here.'],
  [null, '\n  '],
  ['kobo.2.1', 'The end. Beta follows'],
  [null, ' x '],
  ['kobo.2.2', 'and then 😀 more.'],
  [null, '\n'],
  ['kobo.3.1', 'The end.'],
)

const css = (id) => 'span#' + id.replaceAll('.', '\\.')
const range = (startId, startChar, endId, endChar) => ({
  chapterFilename: href,
  startPath: css(startId),
  startChar,
  endPath: css(endId),
  endChar,
  chapterProgress: 0,
  chapterTitle: title,
})
const roundTrip = (span, highlightedText, chapterTitle = title) => {
  const locator = fromKoboRange(book, href, span, highlightedText)
  assert.ok(locator)
  return [locator, toKoboRange(book, href, { href, type: 'application/xhtml+xml', ...locator }, highlightedText, chapterTitle)]
}

test('single-span highlight maps both ways', () => {
  const span = range('kobo.2.1', 9, 'kobo.2.1', 13)
  const [locator, back] = roundTrip(span, 'Beta')
  const progression = book.text.indexOf('Beta') / book.text.length
  assert.equal(locator.text.highlight, 'Beta')
  assert.equal(locator.locations.progression, progression)
  assert.deepEqual(Object.keys(locator).sort(), ['locations', 'text'])
  assert.deepEqual(back, { ...span, chapterProgress: progression })
})

test('cross-span highlight keeps gap text and compares normalized whitespace', () => {
  const span = range('kobo.1.1', 9, 'kobo.2.1', 8)
  const [locator, back] = roundTrip(span, 'Alpha begins here. The end.')
  assert.equal(locator.text.highlight, 'Alpha begins here.\n  The end.')
  assert.deepEqual(back, { ...span, chapterProgress: 9 / book.text.length })
})

test('repeated passages resolve through context and never fall back to the first match', () => {
  for (const id of ['kobo.1.1', 'kobo.2.1', 'kobo.3.1']) {
    const span = range(id, 0, id, 8)
    assert.deepEqual(roundTrip(span, 'The end.')[1].startPath, css(id))
  }
  assert.equal(toKoboRange(book, href, { text: { highlight: 'The end.' } }, 'The end.', title), null)
  assert.equal(toKoboRange(book, href, { text: { before: 'Gamma ', highlight: 'The end.' } }, 'The end.'), null)
  const repetitive = chapter(['kobo.1.1', 'la '.repeat(2000)])
  assert.equal(fromKoboRange(repetitive, href, range('kobo.1.1', 3000, 'kobo.1.1', 3002), 'la'), null)
})

test('inbound rejects mismatched text, files, paths and indices', () => {
  const good = range('kobo.2.1', 9, 'kobo.2.1', 13)
  assert.ok(fromKoboRange(book, href, good, 'Beta'))
  assert.equal(fromKoboRange(book, href, good, 'Gamma'), null)
  assert.equal(fromKoboRange(book, href, good, '   '), null)
  assert.equal(fromKoboRange(null, href, good, 'Beta'), null)
  assert.equal(fromKoboRange(book, '', good, 'Beta'), null)
  for (const bad of [
    null,
    5,
    { ...good, chapterFilename: 'Text/ch2.xhtml' },
    { ...good, chapterFilename: 'Text/%E0%A4%A.xhtml' },
    { ...good, chapterFilename: undefined },
    { ...good, startPath: 'span#kobo\\.9\\.9' },
    { ...good, startPath: 'div#kobo\\.2\\.1' },
    { ...good, startPath: 'kobo.2.1' },
    { ...good, startPath: '#kobo.2.1' },
    { ...good, startPath: 'span#kobo\\.2\\.1;' },
    { ...good, startPath: 'Text/ch2.xhtml#kobo.2.1' },
    { ...good, startChar: -1 },
    { ...good, startChar: 1.5 },
    { ...good, startChar: '9' },
    { ...good, startChar: 21 },
    { ...good, endChar: 0 },
    { ...good, endChar: 22 },
    { ...good, endChar: 9 },
    { ...good, endPath: css('kobo.1.1'), endChar: 5 },
  ])
    assert.equal(fromKoboRange(book, href, bad, 'Beta'), null, JSON.stringify(bad))
  assert.ok(fromKoboRange(book, href, { ...good, startPath: `${href}#kobo.2.1` }, 'Beta'))
  assert.ok(fromKoboRange(book, 'Text/ch%201.xhtml', { ...good, chapterFilename: 'Text/ch 1.xhtml' }, 'Beta'))
})

test('dogears map to quoted points and back to href#id paths', () => {
  const [locator, back] = roundTrip(`${href}#kobo.2.1`, '', null)
  const start = book.spans[1][1]
  assert.equal(locator.text.highlight, 'The end. Beta follows')
  assert.equal(locator.locations.progression, start / book.text.length)
  assert.deepEqual(back, {
    chapterFilename: href,
    startPath: `${href}#kobo.2.1`,
    startChar: 0,
    endPath: `${href}#kobo.2.1`,
    endChar: 0,
    chapterProgress: start / book.text.length,
  })
  const object = { chapterFilename: href, startPath: `${href}#kobo.2.1`, startChar: 4 }
  assert.equal(roundTrip(object, '')[1].startChar, 4)
  assert.equal(fromKoboRange(book, href, 'Text/ch2.xhtml#kobo.2.1', ''), null)
  assert.equal(fromKoboRange(book, href, 'span#kobo\\.2\\.1', ''), null)
  assert.equal(fromKoboRange(book, href, `${href}#kobo.2.1`, 'The end.'), null)
  const between = { text: { before: 'Alpha begins here.\n  ', after: 'The end. Beta' } }
  assert.equal(toKoboRange(book, href, between, '').startPath, `${href}#kobo.2.1`)
})

test('surrogate pairs are never split', () => {
  const [, back] = roundTrip(range('kobo.2.2', 9, 'kobo.2.2', 11), '😀')
  assert.equal(back.startChar, 9)
  assert.equal(back.endChar, 11)
  assert.equal(fromKoboRange(book, href, range('kobo.2.2', 10, 'kobo.2.2', 11), '\uDE00'), null)
  assert.equal(fromKoboRange(book, href, range('kobo.2.2', 0, 'kobo.2.2', 10), 'and then \uD83D'), null)
  const split = { text: { before: 'then \uD83D', highlight: '\uDE00 more' } }
  assert.equal(toKoboRange(book, href, split, '\uDE00 more'), null)
  const edge = chapter(['kobo.1.1', 'a'.repeat(31) + '😀b'])
  assert.equal(fromKoboRange(edge, href, `${href}#kobo.1.1`, '').text.highlight, 'a'.repeat(31))
})

test('lengths are bounded', () => {
  const long = chapter(['kobo.1.1', 'x'.repeat(5000)])
  assert.ok(fromKoboRange(long, href, range('kobo.1.1', 0, 'kobo.1.1', 4096), 'x'.repeat(4096)))
  assert.equal(fromKoboRange(long, href, range('kobo.1.1', 0, 'kobo.1.1', 4097), 'x'.repeat(4097)), null)
  assert.equal(toKoboRange(long, href, { text: { highlight: 'x'.repeat(4097) } }, 'x'.repeat(4097)), null)
  assert.equal(fromKoboRange(book, href, { ...range('kobo.2.1', 0, 'kobo.2.1', 1), startPath: 'span#' + 'k'.repeat(3000) }, 'T'), null)
})

test('outbound trims only whitespace gaps between spans', () => {
  const lead = { text: { before: 'Alpha begins here.', highlight: '\n  The end. Beta' } }
  assert.deepEqual(toKoboRange(book, href, lead, 'The end. Beta', title), {
    ...range('kobo.2.1', 0, 'kobo.2.1', 13),
    chapterProgress: book.spans[1][1] / book.text.length,
  })
  const trail = { text: { before: 'The end. ', highlight: 'Alpha begins here.\n ' } }
  assert.equal(toKoboRange(book, href, trail, 'Alpha begins here.').endChar, 27)
  const visible = { text: { before: 'Beta follows', highlight: ' x and then' } }
  assert.equal(toKoboRange(book, href, visible, 'x and then'), null)
})

test('outbound rejects foreign files, bad titles and differing text', () => {
  const locator = { href, text: { before: 'The end. ', highlight: 'Beta', after: ' follows' } }
  assert.ok(toKoboRange(book, href, locator, 'Beta'))
  assert.equal(toKoboRange(book, href, { ...locator, href: 'Text/ch2.xhtml' }, 'Beta'), null)
  assert.equal(toKoboRange(book, href, locator, 'Beta', 5), null)
  assert.equal(toKoboRange(book, href, locator, 'Gamma'), null)
  assert.equal(toKoboRange(book, href, null, 'Beta'), null)
  assert.equal(toKoboRange(book, href, { text: { highlight: 5 } }, 'Beta'), null)
})
