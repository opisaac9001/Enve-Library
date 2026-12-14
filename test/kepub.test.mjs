import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chapterArchive } from './epub-fixture.mjs'
import { indexKepub, quoteForSpan, spanForQuote, verifiedChapter } from '../lib/kepub.mjs'
import { incomingKoboLocator, pushKoboPosition } from '../lib/kobo-positions.mjs'

const href = 'OPS/First + Last.xhtml'
const file = { kind: 'EPUB', role: 'primary', id: 17, format: 'epub' }
const book = { id: 8, files: [file] }
const type = 'application/xhtml+xml'
const raw = '<html><body><p>First. Repeat.</p><p>Second &amp; last. Repeat.</p></body></html>'
const converted = '<html><body><div><script>skip</script><p>First. <span class="koboSpan" id="kobo.1.1">Repeat.</span></p>' +
  '<p>Second &amp; last. <span id="kobo.2.1" class="koboSpan">Rep<em>eat.</em></span></p></div></body></html>'

const client = {
  async get(path) {
    if (path === 'kobo-settings') return { syncEnabled: true }
    assert.equal(path, 'epub/8/info?bookType=EPUB')
    return { spine: [{ href, mediaType: type }] }
  },
  async request(path) {
    assert.equal(path, 'epub/8/file/OPS/First%20%252B%20Last.xhtml?bookType=EPUB')
    return new Response(raw)
  },
}

test('a delivered KEPUB span round trips through a contextual Readium quote without borrowing its ID', async () => {
  const [map] = await indexKepub(chapterArchive(href, converted))
  assert.equal(map.href, href)
  assert.ok(!JSON.stringify(map).includes('Repeat'))
  const lookup = (name) => name === href ? map : undefined
  const bookmark = { Location: { Type: 'KoboSpan', Source: encodeURI(href), Value: 'kobo.2.1' } }
  const locator = await incomingKoboLocator(client, book, file, bookmark, lookup)
  assert.equal(locator.text.highlight, 'Repeat.')
  assert.ok(locator.text.before.endsWith('Second & last. '))
  assert.equal(locator.locations.fragments, undefined)
  const text = { locator, percentage: 74, updatedAt: '2026-01-02T09:05:00.125Z' }
  const state = { EntitlementId: '8', Statistics: { SpentReadingMinutes: 16 } }
  const result = await pushKoboPosition(client, book, file, text, [state], () => text, lookup)
  assert.equal(result.CurrentBookmark.Location.Value, 'kobo.2.1')
  assert.equal(result.CurrentBookmark.Location.Source, href)
  assert.equal(result.CurrentBookmark.LastModified, '2026-01-02T09:05:00.1250000Z')
  assert.deepEqual(result.Statistics, state.Statistics)
  assert.equal(await pushKoboPosition(client, book, file, text, [result], () => text, lookup), false)
  assert.equal(await pushKoboPosition(client, book, file, text, [], () => ({}), lookup), false)
})

test('ambiguous quotes, stale chapter text and incomplete KEPUB maps cannot yield exact positions', async () => {
  const [map] = await indexKepub(chapterArchive(href, converted))
  const chapter = await verifiedChapter(client, book, href, () => map)
  assert.equal(spanForQuote(chapter, { highlight: 'Repeat.' }), null)
  assert.equal(quoteForSpan(chapter, 'kobo.99.1'), null)
  const changed = { request: async () => new Response(raw.replace('First', 'Later')) }
  assert.equal(await verifiedChapter(changed, book, href, () => map), null)
  assert.equal(await verifiedChapter(client, book, href, () => undefined), null)
  const duplicate = converted.replace('kobo.2.1', 'kobo.1.1')
  assert.deepEqual(await indexKepub(chapterArchive(href, duplicate)), [])
  assert.deepEqual(await indexKepub(chapterArchive(href, raw)), [])
  assert.deepEqual(await indexKepub(chapterArchive(href, '<html><body><span>broken')), [])
  assert.deepEqual(await indexKepub(chapterArchive(href, 'x'.repeat(2 * 1024 * 1024 + 1))), [])
})
