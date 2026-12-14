import { test } from 'node:test'
import assert from 'node:assert/strict'
import { editionSearch, metadataReader, metadataSources, sourcesFor } from '../lib/metadata-sources.mjs'
import { inspectEpub } from '../lib/local-epub.mjs'
import { archive } from './epub-fixture.mjs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const providers = [
  { id: 'OpenLibrary', label: 'Open Library', active: true },
  { id: 'AppleBooks', label: 'Apple Books', active: true },
  { id: 'plugin-local', label: 'Books', active: true },
]
const fields = ['description', 'publisher', 'categories', 'openlibraryId', 'applebooksId']
const settings = {
  enabledFields: Object.fromEntries(fields.map(key => [key, true])),
  fieldOrder: Object.fromEntries(fields.map(key => [key, providers.map(provider => provider.id)])),
  replaceMode: 'REPLACE_MISSING', reviewBeforeApply: false,
}
const source = { title: 'High Water', authors: ['Avery Lane'] }
const book = (metadata = {}) => ({ type: 'EPUB', metadata: JSON.stringify({ ...source, ...metadata }) })
const signal = new AbortController().signal
const validate = () => {}

test('provider selection excludes disabled sources and reserves Open Library for individual books', () => {
  const rows = providers.map(provider => ({ ...provider, active: provider.id !== 'AppleBooks' }))
  assert.deepEqual(sourcesFor(settings, rows, true).map(row => row.id), ['OpenLibrary', 'plugin-local'])
  assert.deepEqual(sourcesFor(settings, rows, false).map(row => row.id), ['plugin-local'])
  assert.deepEqual(sourcesFor({ ...settings, enabledFields: {} }, providers, true), [])
})

test('EPUB identifiers are validated and a source ISBN takes precedence over a title coincidence', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'enve-ids-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'guide.epub')
  await writeFile(path, archive([
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>'],
    ['book.opf', '<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>High Water</dc:title>' +
      '<dc:identifier>9780306406156</dc:identifier><dc:identifier>urn:isbn:0-306-40615-2</dc:identifier>' +
      '</metadata><manifest><item id="s" href="one.xhtml" media-type="application/xhtml+xml"/></manifest>' +
      '<spine><itemref idref="s"/></spine></package>'],
    ['one.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><body>Text</body></html>'],
  ]))
  const { metadata } = await inspectEpub(path)
  assert.equal(metadata.isbn13, '9780306406157')
  const match = metadataSources({ metadataMatches: async (id, terms) => {
    assert.equal(terms.isbn, metadata.isbn13)
    return [{ ...source, isbn13: '9780141439518', publisher: 'Wrong' },
      { title: 'Another title', isbn10: '0306406152', publisher: 'Exact' }]
  } })
  const result = await match(book(metadata), settings, [providers[2]], signal, validate)
  assert.equal(result.candidate.publisher, 'Exact')
  assert.equal(result.review, true)
})

test('conflicting credits cannot auto-apply and partial provider errors require review', async () => {
  const match = metadataSources({ metadataMatches: async () => [{ ...source, publisher: 'Harbor' }] },
    metadataReader(async () => Response.json({ results: [{ trackId: 1, trackName: source.title, artistName: 'Someone Else', description: 'Wrong' }] })))
  const result = await match(book(), settings, providers.slice(1), signal, validate)
  assert.deepEqual(result.candidate, { publisher: 'Harbor' })
  const fallback = metadataSources({ metadataMatches: async () => [{ ...source, publisher: 'Harbor' }] },
    metadataReader(async () => new Response('unavailable', { status: 503 })))
  const degraded = await fallback(book(), settings, providers.slice(1), signal, validate)
  assert.equal(degraded.review, true)
  assert.equal(degraded.failed, true)
  assert.equal(degraded.sources.publisher, 'Books')
})

test('merged categories preserve labels, respect locks and skip disabled fields', async () => {
  const match = metadataSources({ metadataMatches: async () => [
    { ...source, categories: ['Fiction', 'Coastal'], publisher: 'New', description: 'A description' },
  ] })
  const result = await match(book({ categories: ['fiction'], publisherLocked: true }), {
    ...settings, mergeCategories: true, enabledFields: { categories: true, publisher: true },
  }, [providers[2]], signal, validate)
  assert.deepEqual(result.candidate, { categories: ['fiction', 'Coastal'] })
})


const appleLookup = (results, calls) => metadataReader(async url => {
  calls.push(new URL(url))
  return Response.json({ resultCount: results.length, results })
})
const appleOnly = {
  ...settings,
  fieldOrder: Object.fromEntries(fields.map(key => [key, ['AppleBooks']])),
}
const ebookRecord = { kind: 'ebook', trackId: 123, trackName: source.title, artistName: source.authors[0], description: 'Direct ebook' }
const audioRecord = { wrapperType: 'audiobook', collectionId: 456, collectionName: source.title, artistName: source.authors[0], description: 'Direct audiobook' }

test('direct Apple Books ebook lookup keeps only an identical ebook trackId', async () => {
  const calls = []
  const search = editionSearch({}, appleLookup([
    ebookRecord,
    { ...ebookRecord, trackId: 124 },
    { ...ebookRecord, wrapperType: 'audiobook' },
    { ...ebookRecord, collectionId: 123, wrapperType: 'audiobook' },
    { ...audioRecord, collectionId: 123 },
    { ...ebookRecord, trackId: '123' },
  ], calls))
  const matches = await search({ id: 'AppleBooks', settings: {} }, { query: source.title, author: source.authors[0] },
    { ...source, applebooksId: '123' }, false, signal, validate)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].origin + calls[0].pathname, 'https://itunes.apple.com/lookup')
  assert.equal(calls[0].searchParams.get('id'), '123')
  assert.equal(calls[0].searchParams.has('term'), false)
  assert.deepEqual(matches.map(match => [match.applebooksId, match.description]), [['123', 'Direct ebook']])
})

test('direct Apple Books audiobook lookup keeps only an identical audiobook collectionId', async () => {
  const calls = []
  const search = editionSearch({}, appleLookup([
    audioRecord,
    { ...audioRecord, collectionId: 457 },
    { ...audioRecord, kind: 'ebook' },
    { ...audioRecord, trackId: 456 },
    { ...ebookRecord, trackId: 456 },
    { ...audioRecord, wrapperType: 'collection' },
  ], calls))
  const matches = await search({ id: 'AppleBooks', settings: {} }, { query: source.title },
    { ...source, applebooksId: '456' }, true, signal, validate)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].pathname, '/lookup')
  assert.equal(calls[0].searchParams.get('id'), '456')
  assert.deepEqual(matches.map(match => [match.applebooksId, match.description]), [['456', 'Direct audiobook']])
})

test('direct Apple Books ID applies the identical record without review', async () => {
  const calls = []
  const match = metadataSources({}, appleLookup([ebookRecord], calls))
  const result = await match(book({ applebooksId: '123' }), appleOnly, [providers[1]], signal, validate)
  assert.equal(calls.length, 1)
  assert.equal(result.candidate.description, 'Direct ebook')
  assert.equal(result.sources.description, 'Apple Books')
  assert.equal(result.review, false)
})

test('direct Apple Books ID with no identical result does not fall back to search', async () => {
  for (const [type, results] of [['EPUB', []], ['EPUB', [{ ...audioRecord, collectionId: 123 }]],
    ['AUDIOBOOK', [{ ...ebookRecord, trackId: 456 }]]]) {
    for (const quick of [false, true]) {
      const calls = []
      const match = metadataSources({}, appleLookup(results, calls))
      const id = type === 'EPUB' ? '123' : '456'
      const result = await match({ ...book({ applebooksId: id }), type }, appleOnly, [providers[1]],
        signal, validate, {}, undefined, quick)
      assert.equal(calls.length, 1)
      assert.equal(calls[0].pathname, '/lookup')
      assert.equal(calls[0].searchParams.get('id'), id)
      assert.deepEqual(result.candidate, {})
      assert.equal(result.unmatched, true)
      assert.equal(result.failed, false)
    }
  }
})

test('Apple Books IDs keep mismatched credits in review and separate ebook and recording caches', async () => {
  const calls = []
  const match = metadataSources({}, appleLookup([ebookRecord], calls))
  const local = book({ title: 'Different title', applebooksId: '123' })
  const proposal = await match(local, appleOnly, [providers[1]], signal, validate)
  assert.equal(proposal.review, true)
  assert.ok(proposal.reasons.includes('credits'))
  assert.equal(proposal.editions[0].id, '123')
  const audio = await match({ ...local, type: 'AUDIOBOOK' }, appleOnly, [providers[1]], signal, validate)
  assert.equal(audio.unmatched, true)
  assert.deepEqual(calls.map(url => url.searchParams.get('entity')), ['ebook', 'audiobook'])
})
