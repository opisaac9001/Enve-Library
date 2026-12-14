import { test } from 'node:test'
import assert from 'node:assert/strict'
import { quoteForXPointer, xpointerForQuote } from '../lib/koreader-xpointer.mjs'

const xml = '<html><body><div><h2>North</h2><p>Blue</p><hr/><p>Blue</p><p>A <em>ship</em> ⚓️   sets sail.</p></div></body></html>'
const base = '/body/DocFragment[3]/body/div/'

test('XPointer counts siblings by tag, handles inline text and disambiguates repeated text', () => {
  for (const suffix of ['p[1]/text().0', 'p[2]/text().0', 'p[3]/em/text().0', 'p[3]/text()[2].4']) {
    const path = base + suffix
    const match = quoteForXPointer(xml, path)
    assert.ok(match, path)
    assert.equal(xpointerForQuote(xml, 3, match.quote), path)
    assert.ok(match.progression >= 0 && match.progression < 1)
  }
  assert.equal(xpointerForQuote(xml, 3, { highlight: 'Blue' }), null)
  assert.equal(xpointerForQuote(xml, 3, { highlight: 'Blue', before: 'NorthBlue' }), base + 'p[2]/text().0')
})

test('unavailable, hidden, invalid and out-of-range XPointer targets stay unresolved', () => {
  for (const path of [
    base + 'p[99]/text().0', base + 'p[-2]/text().0', base + 'p[2]/text().99999',
    base + 'p[1]/text()[2].0', base + 'p[2]/text().-5', base + 'p[1]/../p[2]/text().0',
    '/body/DocFragment[0]/body/div/p[2]/text().1', '//p/text().0', '42',
  ]) assert.equal(quoteForXPointer(xml, path), null, path)
  for (const value of [
    '<html><body><p>bad</body></html>', '<html><body><p hidden="">bad</p></body></html>',
    '<html><body><script>bad</script></body></html>',
    '<!DOCTYPE html [<!ENTITY x "bad">]><html><body><p>&x;</p></body></html>',
    '<html><body>' + '<div>'.repeat(150) + 'bad' + '</div>'.repeat(150) + '</body></html>',
  ]) assert.equal(xpointerForQuote(value, 3, { highlight: 'bad' }), null)
})
