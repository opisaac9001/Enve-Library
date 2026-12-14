import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fixture, epub, password } from './standalone-fixture.mjs'
import { metadataReader, metadataSources } from '../lib/metadata-sources.mjs'
import { rankEditions, shortTitle } from '../lib/edition-ranking.mjs'
import { googleLookup, audibleLookup } from '../lib/edition-providers.mjs'

const base = 'enve/admin/metadata'
const policy = base + '/libraries/1'
const jobs = base + '/jobs'
const key = 'fixture-key-for-books-only'
const product = {
  asin: 'B012345678', content_type: 'Product', title: 'Night Ferry', authors: [{ name: 'Robin West' }],
  narrators: [{ name: 'Lee Hart' }, { name: 'Kate Ward' }, { name: 'lee hart' }],
  publisher_summary: '<p>Over the bay</p>', publisher_name: 'Seven Seas', language: 'english',
  release_date: '2022-05-21', runtime_length_min: 200, series: [{ title: 'On the water', sequence: '2.5' }],
  category_ladders: [{ root: 'Genres', ladder: [{ name: 'Mysteries' }, { name: 'Nautical' }] }],
}
const volume = { id: '_A2-4', volumeInfo: {
  title: 'Coastal Almanac', authors: ['Avery Lane'], pageCount: 175, publisher: 'Harbor Books',
  description: '<p>Handbook</p>', publishedDate: '2023-07', categories: ['Nature'], language: 'en',
  industryIdentifiers: [{ type: 'ISBN_13', identifier: '9780306406157' }, { type: 'ISBN_10', identifier: '0306406152' }],
} }

async function finish(api, token, id) {
  for (let i = 0; i < 300; i++) {
    const job = await api(jobs + '/' + id, { token })
    if (!['running', 'queued'].includes(job.status)) return job
    await delay(20)
  }
  assert.fail('Refresh did not finish')
}

test('Google Books uses ISBN and direct volume IDs, checks response identity and confines the API key', async () => {
  const signal = new AbortController().signal
  const calls = []
  const read = metadataReader(async (address, init) => {
    assert.equal(init.headers['x-goog-api-key'], key)
    assert.ok(!address.includes(key))
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
    calls.push(address)
    return Response.json({ items: [volume] })
  }, key)
  const term = googleLookup({ isbn: '9780306406157', query: 'Not sent' })
  assert.equal(term.url.searchParams.get('q'), 'isbn:9780306406157')
  const result = await read('GoogleBooks', term.url, signal, () => {}, term.parse)
  assert.equal(result[0].googleId, volume.id)
  assert.equal(result[0].isbn10, '0306406152')
  assert.deepEqual(term.parse({ totalItems: 0 }), [])
  assert.deepEqual(term.parse({ items: [null, { ...volume, id: '../foo' }, { ...volume, volumeInfo: {
    ...volume.volumeInfo, industryIdentifiers: [...volume.volumeInfo.industryIdentifiers.slice(0, 1),
      { type: 'ISBN_10', identifier: '0141439513' }],
  } }] }), [])
  const direct = googleLookup({}, volume.id)
  assert.equal(direct.url.pathname, '/books/v1/volumes/' + volume.id)
  assert.deepEqual(direct.parse(volume), result)
  assert.throws(() => direct.parse({ ...volume, id: 'different' }))
  assert.throws(() => googleLookup({}, '../foo'))
  await assert.rejects(read('GoogleBooks', new URL('https://example.org/'), signal, () => {}, term.parse))
  assert.equal(calls.length, 1)
})

test('Audible distinguishes performances and holds conflicting runtimes or credits for review', async () => {
  const source = { id: 'Audible', settings: { domain: 'co.uk' }, label: 'Audible' }
  const fields = ['narrator', 'audibleId', 'seriesNumber', 'seriesName', 'description', 'language', 'categories']
  const settings = {
    fieldOrder: Object.fromEntries(fields.map(field => [field, ['Audible']])),
    enabledFields: Object.fromEntries(fields.map(field => [field, true])),
    reviewBeforeApply: false, replaceMode: 'REPLACE_WHEN_PROVIDED',
  }
  const other = { ...product, asin: 'B012345679', narrators: [{ name: 'Someone Else' }] }
  const run = (products, details = {}, minutes = 200) => {
    const metadata = JSON.stringify({ title: 'Night Ferry', authors: ['Robin West'], ...details })
    const match = metadataSources({}, metadataReader(async address => {
      const url = new URL(address)
      assert.equal(url.hostname, 'api.audible.co.uk')
      assert.equal(url.searchParams.get('keywords'), 'Night Ferry Robin West')
      return Response.json({ products })
    }))
    return match({ metadata, type: 'AUDIOBOOK', info: JSON.stringify({ durationMs: minutes * 60000 }) },
      settings, [source], new AbortController().signal, () => {})
  }
  assert.equal((await run([other, product])).review, true)
  const choice = await run([other, product], { narrator: ['Lee Hart', 'Kate Ward'] })
  assert.equal(choice.candidate.audibleId, product.asin)
  assert.deepEqual((await run([product])).candidate.narrator, ['Lee Hart', 'Kate Ward'])
  assert.deepEqual((await run([product], { narrator: ['Lee Hart'] })).reasons, ['narrator'])
  assert.equal(choice.candidate.description, 'Over the bay')
  assert.equal(choice.candidate.language, 'en')
  assert.equal(choice.candidate.seriesNumber, 2.5)
  assert.deepEqual(choice.candidate.categories, ['Mysteries', 'Nautical'])
  assert.equal(choice.review, false)
  assert.equal((await run([product], { narrator: ['Someone Else'] })).review, true)
  assert.equal((await run([product], {}, 310)).review, true)
  assert.equal((await run([product], { narratorLocked: true })).candidate.narrator, undefined)
  assert.equal((await run([{ ...product, content_type: 'Podcast' }])).unmatched, true)
  assert.throws(() => audibleLookup('com.example.org', {}, {}))
  assert.throws(() => audibleLookup('com', {}, { audibleId: '../' }))
  assert.throws(() => audibleLookup('com', {}, { audibleId: product.asin }).parse({ product: other }))
})

test('standalone refresh routes by format, persists the region, keeps secrets private and applies selected fields', {
  skip: ['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0),
}, async t => {
  const { api, start, login, stop, media, folders, rescan, query, data } = await fixture(t)
  const calls = []
  const metadataFetch = async (address, init) => {
    const url = new URL(address)
    calls.push(url.hostname)
    if (url.hostname === 'www.googleapis.com') {
      assert.equal(init.headers['x-goog-api-key'], key)
      assert.equal(url.searchParams.get('q'), 'intitle:"Coastal Almanac" inauthor:"Avery Lane"')
      return Response.json({ items: [volume] })
    }
    assert.equal(url.hostname, 'api.audible.ca')
    assert.equal(url.pathname, '/1.0/catalog/products/' + product.asin)
    assert.ok(!url.searchParams.has('keywords'))
    assert.ok(!init.headers['x-goog-api-key'])
    return Response.json({ product: { ...product, rating: { overall_distribution: { average_rating: '4.6' }, num_reviews: 18 } } })
  }
  await writeFile(join(media, 'Almanac.epub'), epub)
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=1', '-metadata', 'artist=Robin West',
    '-metadata', 'title=Night Ferry', '-metadata', 'asin=b012345678', join(media, 'Ferry.mp3')])
  await start({ folders, username: 'admin', password, metadataFetch, googleBooksKey: key })
  const token = await login('admin')
  const get = path => api(path, { token })
  const patch = async (id, options, status = 200) => api(base + '/providers', { token, method: 'PATCH', status,
    body: { id, revision: (await get(base)).revision, enabled: true, ...options } })
  const post = (path, body, status = 200) => api(path, { token, body, status, method: 'POST' })
  const refresh = async (target, status = 202) => post(jobs, { revision: (await get(policy)).revision, ...target }, status)
  assert.ok((await api('enve')).features.includes('edition-providers-v1'))
  assert.ok((await get(base)).providers.every(row => !row.active))
  await rescan(token)
  const books = (await query(token)).items
  const audio = books.find(book => book.audibleId === product.asin)
  const text = books.find(book => book.title === 'Coastal Almanac')
  assert.ok(audio)
  await patch('Audible', { domain: 'co.uk.invalid' }, 400)
  await patch('GoogleBooks', { domain: 'com' }, 400)
  await patch('GoogleBooks', { credential: key }, 400)
  await patch('Audible', { domain: 'ca' })
  await refresh({ bookId: text.id }, 400)
  const first = await finish(api, token, (await refresh({ libraryId: 1 })).id)
  assert.equal(first.progress.total, 1)
  assert.equal(first.proposals.items[0].candidate.audibleRating, undefined)
  assert.deepEqual(first.proposals.items[0].reasons, ['duration'])
  const [recording] = first.proposals.items[0].editions
  assert.equal(recording.id, product.asin)
  assert.equal(recording.minutes, 200)
  assert.ok(recording.durationMs < 2000)
  assert.deepEqual(calls, ['api.audible.ca'])
  const settings = await patch('GoogleBooks')
  assert.ok(!JSON.stringify(settings).includes(key))
  assert.equal(settings.providers.find(row => row.id === 'GoogleBooks').configured, true)
  await api(policy, { token, method: 'PATCH', body: { revision: (await get(policy)).revision, includeRatings: true } })
  const job = await finish(api, token, (await refresh({ libraryId: 1 })).id)
  assert.equal(job.progress.failed, 0)
  assert.equal(job.progress.total, 2)
  assert.deepEqual(calls, ['api.audible.ca', 'www.googleapis.com'])
  assert.ok(!JSON.stringify(job).includes(key))
  assert.equal(job.proposals.remaining, 2)
  const accept = (id, fields) => post(jobs + '/' + job.id + '/review', { decision: 'accept', proposalId: id, fields })
  await accept(audio.id, ['narrator', 'seriesName', 'seriesNumber', 'audibleRating'])
  await accept(text.id, ['googleId', 'pageCount', 'publisher'])
  const saved = await get('books/' + audio.id)
  assert.deepEqual(saved.narrators, ['Lee Hart', 'Kate Ward'])
  assert.equal(saved.publisher, undefined)
  assert.equal(saved.seriesIndex, 2.5)
  assert.deepEqual(saved.audibleRating, { average: 4.6, count: 18, sourceId: product.asin })
  assert.equal((await get('books/' + text.id)).googleId, volume.id)
  const options = { source: { kind: 'all' }, format: 'json' }
  const preview = await post('enve/catalog-export/preview', options)
  const exported = await post('enve/catalog-export/download', { ...options, revision: preview.revision })
  const recordingRow = exported.books.find(book => book.id === audio.id)
  assert.equal(recordingRow.externalIds.audibleId, product.asin)
  assert.equal(exported.books.find(book => book.id === text.id).externalIds.googleId, volume.id)
  recordingRow.externalIds = { asin: product.asin }
  const imported = await post('enve/metadata-import/match', { document: exported, libraryId: 1 })
  assert.equal(imported.items.find(row => row.title === audio.title).reason, 'Matching Audible ID')
  for (const field of ['googleId', 'audibleId']) assert.ok(imported.fields.find(row => row.key === field)?.optIn)
  assert.ok(!JSON.stringify(exported).includes(key))
  await stop()
  assert.ok(!(await readFile(join(data, 'native.sqlite'))).includes(key))
  await start({ folders, metadataFetch })
  const providers = (await get(base)).providers
  assert.equal(providers.find(row => row.id === 'Audible').settings.domain, 'ca')
  const google = providers.find(row => row.id === 'GoogleBooks')
  assert.equal(google.enabled, true)
  assert.equal(google.configured, false)
  assert.equal(google.active, false)
  await patch('GoogleBooks', {}, 400)
  await patch('GoogleBooks', { enabled: false })
  await refresh({ bookId: text.id }, 400)
  assert.equal((await get('books/' + text.id)).pageCount, 175)
})

test('manual recording search ranks ASIN ahead of title, shows runtime conflicts and saves only edited fields', async t => {
  const f = await fixture(t)
  const lookups = []
  const alternate = { ...product, asin: 'B012345679', narrators: [{ name: 'Another voice' }], runtime_length_min: 1 }
  const metadataFetch = async address => {
    const url = new URL(address)
    lookups.push(url)
    return Response.json(url.pathname.endsWith(product.asin) ? { product } : { products: [alternate, product] })
  }
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=1', '-metadata', 'artist=Robin West',
    '-metadata', 'title=Night Ferry', '-metadata', 'asin=b012345678', join(f.media, 'Ferry.mp3')])
  await f.start({ folders: f.folders, username: 'admin', password, metadataFetch })
  const token = await f.login('admin')
  const get = path => f.api(path, { token })
  await f.rescan(token)
  const [{ id }] = (await f.query(token)).items
  const target = 'books/' + id
  const post = (action, body, status = 200) => f.api(target + '/match/' + action, { token, method: 'POST', body, status })
  await f.api(base + '/providers', { token, method: 'PATCH', body: { id: 'Audible', domain: 'ca',
    enabled: true, revision: (await get(base)).revision } })
  const setup = await get(target + '/match')
  assert.equal(setup.audio, true)
  assert.equal(setup.asin, product.asin)
  assert.ok(setup.durationMs < 2000)
  await post('search', { provider: 'Audible', identifier: 'invalid' }, 400)
  const direct = await post('search', { provider: 'Audible', identifier: setup.asin.toLowerCase() })
  assert.equal(direct.items[0].audibleId, product.asin)
  assert.equal(lookups[0].hostname, 'api.audible.ca')
  const results = await post('search', { provider: 'Audible', title: 'Night Ferry', author: 'Robin West' })
  assert.equal(lookups[1].searchParams.get('keywords'), 'Night Ferry Robin West')
  assert.deepEqual(results.items.map(item => item.audibleId), [product.asin, alternate.asin])
  assert.ok(results.items[0].evidence.includes('Same ASIN'))
  assert.ok(results.items[0].warnings.includes('200 min longer'))
  assert.ok(results.items[1].warnings.includes('Different ASIN'))
  await post('review', { search: direct.search, index: 0 }, 409)
  const { fields, review } = await post('review', { search: results.search, index: 1 })
  assert.ok(fields.every(row => !row.selected))
  assert.deepEqual(fields.find(row => row.key === 'narrator').value, ['Another voice'])
  await post('apply', { review, fields: { narrator: [] } }, 400)
  await post('apply', { review, fields: { narrator: ['Lee Hart'], seriesNumber: 1.5 } })
  assert.deepEqual((await get(target)).narrators, ['Lee Hart'])
  assert.equal((await get(target)).seriesIndex, 1.5)
  assert.equal((await get(target)).audibleId, product.asin)
  assert.equal((await get(target)).publisher, undefined)
})

test('manual ebook matching supports an author-free retry, ISBN search, per-book locks and revoked access', async t => {
  const f = await fixture(t)
  const requests = []
  const metadataFetch = async address => {
    const q = new URL(address).searchParams.get('q')
    requests.push(q)
    return Response.json(q.includes('inauthor:') ? { totalItems: 0 } : { items: [volume] })
  }
  await writeFile(join(f.media, 'Almanac.epub'), epub)
  await f.start({ folders: f.folders, username: 'admin', password, metadataFetch, googleBooksKey: key })
  const token = await f.login('admin')
  await f.rescan(token)
  const [{ id }] = (await f.query(token)).items
  const path = 'books/' + id + '/match'
  const get = route => f.api(route, { token })
  for (const provider of ['GoogleBooks', 'Audible'])
    await f.api(base + '/providers', { token, method: 'PATCH', body: { id: provider, enabled: true, revision: (await get(base)).revision } })
  assert.deepEqual((await get(path)).providers.map(item => item.id), ['GoogleBooks'])
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: { username: 'guest',
    password, email: 'guest@example.invalid', libraryIds: [1] } })
  const guest = await f.login('guest')
  await f.api(path, { token: guest, status: 403 })
  const post = (action, body, status = 200) => f.api(path + '/' + action, { token, body, method: 'POST', status })
  await post('search', { provider: 'Audible', title: 'Other' }, 400)
  await post('search', { provider: 'GoogleBooks', identifier: '9780306406158' }, 400)
  const book = await get('books/' + id)
  await f.api('books/' + id + '/metadata', { token, method: 'PATCH', body: { locks: {
    revision: book.metadataLocks.revision, fields: { publisher: true } } } })
  const result = await post('search', { provider: 'GoogleBooks', title: 'Coastal Almanac', author: 'Nobody' })
  assert.equal(result.fallback, true)
  assert.deepEqual(requests, ['intitle:"Coastal Almanac" inauthor:"Nobody"', 'intitle:"Coastal Almanac"'])
  assert.ok(!JSON.stringify(result).includes(key))
  const lookup = await post('search', { provider: 'GoogleBooks', identifier: '0-306-40615-2' })
  assert.equal(requests.at(-1), 'isbn:9780306406157')
  const { review, fields } = await post('review', { search: lookup.search, index: 0 })
  assert.ok(!fields.some(item => item.key === 'publisher'))
  await post('apply', { review, fields: { publisher: 'Other' } }, 400)
  await post('apply', { review, fields: { isbn13: '9780306406158' } }, 400)
  await post('apply', { review, fields: { isbn13: '9780306406157', categories: ['Seafaring'], pageCount: 175 } })
  const saved = await get('books/' + id)
  assert.equal(saved.isbn13, '9780306406157')
  assert.deepEqual(saved.genres, ['Seafaring'])
  assert.equal(saved.pageCount, 175)
  const other = await f.api('enve/admin/libraries', { token, method: 'POST', status: 201, body: { name: 'Other' } })
  const editor = await f.api('enve/admin/accounts', { token, method: 'POST', status: 201,
    body: { username: 'editor', password, email: 'editor@example.invalid', libraryIds: [1], permissions: { canEditMetadata: true } } })
  const editorToken = await f.login('editor')
  const asEditor = (action, body, status = 200) => f.api(path + '/' + action, { token: editorToken, method: 'POST', body, status })
  const picked = await asEditor('search', { provider: 'GoogleBooks', identifier: saved.isbn13 })
  const pending = await asEditor('review', { search: picked.search, index: 0 })
  await f.api('enve/admin/accounts/' + editor.id, { token, method: 'PATCH',
    body: { revision: editor.revision, libraryIds: [other.id] } })
  await asEditor('apply', { review: pending.review, fields: { googleId: volume.id } }, 404)
  assert.equal((await get('books/' + id)).googleId, undefined)
})

test('Quick Match restricts the batch to one provider, preserves existing details and reviews replacements', async t => {
  const f = await fixture(t)
  const requests = []
  const metadataFetch = async address => {
    requests.push(new URL(address).hostname)
    return Response.json({ items: [volume] })
  }
  await writeFile(join(f.media, 'Almanac.epub'), epub)
  await f.start({ folders: f.folders, username: 'admin', password, metadataFetch, googleBooksKey: key })
  const token = await f.login('admin')
  await f.rescan(token)
  const [{ id }] = (await f.query(token)).items
  const get = path => f.api(path, { token })
  const patch = (path, body) => f.api(path, { token, method: 'PATCH', body })
  for (const provider of ['GoogleBooks', 'AppleBooks', 'OpenLibrary', 'Audible'])
    await patch(base + '/providers', { id: provider, enabled: true, revision: (await get(base)).revision })
  await patch('books/' + id + '/metadata', { publisher: 'Reader Press' })
  const options = { provider: 'GoogleBooks', overrideDetails: false, overrideCover: false }
  const body = { libraryId: 1, revision: (await get(policy)).revision, bookIds: [id], ...options }
  const queue = (extra, status = 202) => f.api(jobs, { token, method: 'POST', status, body: { ...body, ...extra } })
  await queue({ bookIds: [] }, 400)
  await queue({ bookIds: [id, id] }, 400)
  await queue({ bookIds: [id, id + 1000] }, 404)
  await queue({ bookIds: Array.from({ length: 51 }, (_, i) => i + 1) }, 400)
  await queue({ overrideDetails: true }, 400)
  await queue({ overrideCover: true }, 400)
  await queue({ provider: 'OpenLibrary' }, 400)
  await queue({ provider: 'Audible' }, 400)
  await queue({ revision: 'old' }, 409)
  assert.equal((await get(jobs)).items.length, 0)
  const saved = await patch(policy, { revision: body.revision, replaceMode: 'REPLACE_WHEN_PROVIDED' })
  body.revision = saved.revision
  const first = await finish(f.api, token, (await queue({})).id)
  assert.deepEqual(first.quick, options)
  assert.equal(first.proposals.items[0].candidate.publisher, undefined)
  assert.equal(first.proposals.items[0].candidate.pageCount, 175)
  const second = await finish(f.api, token, (await queue({ overrideDetails: true })).id)
  assert.equal(second.proposals.items[0].candidate.publisher, 'Harbor Books')
  assert.equal((await get('books/' + id)).publisher, 'Reader Press')
  await f.api(jobs + '/' + second.id + '/review', { token, method: 'POST',
    body: { proposalId: id, decision: 'accept', fields: ['publisher'] } })
  assert.equal((await get('books/' + id)).publisher, 'Harbor Books')
  assert.deepEqual(requests, ['www.googleapis.com'])
})

test('Quick Match compares recording lengths and holds close calls and approximate credits for review', async () => {
  const source = { id: 'plugin-audio', label: 'Recordings' }
  const settings = { enabledFields: { publisher: true }, fieldOrder: { publisher: [source.id] }, reviewBeforeApply: false }
  const book = { metadata: JSON.stringify({ title: 'Night Ferry', authors: ['Robin West'] }),
    type: 'AUDIOBOOK', info: JSON.stringify({ durationMs: 200 * 60000 }) }
  const edition = { title: 'Night Ferry', authors: ['West, Robin'], minutes: 200, publisher: 'Coast' }
  const run = async matches => {
    const lookup = metadataSources({ metadataMatches: async () => matches })
    return lookup(book, settings, [source], new AbortController().signal, () => {}, {}, undefined, true)
  }
  const wrong = { ...edition, minutes: 216, publisher: 'Other' }
  const preferred = await run([wrong, edition])
  assert.equal(preferred.candidate.publisher, 'Coast')
  assert.equal(preferred.review, true)
  const exact = { ...edition, authors: ['Robin West'] }
  assert.equal((await run([exact])).review, false)
  assert.ok((await run([exact, { ...exact, minutes: 201 }])).reasons.includes('tie'))
  assert.equal((await run([{ ...exact, title: 'Night Ferrry' }])).review, true)
  assert.equal((await run([{ ...exact, minutes: 250 }])).review, true)
  assert.equal((await run([{ ...exact, title: 'Unrelated' }])).unmatched, true)
})

test('match confidence uses the runtime curve for recordings and the title and author for ebooks', () => {
  const book = { title: 'Night Ferry', authors: ['Robin West'] }
  const timings = [10, 5, 1, 2].map(gap => ({ ...book, minutes: 120 + gap }))
  const ranked = rankEditions(book, 120 * 60000, timings)
  assert.deepEqual(ranked.map(row => Math.round(row.confidence * 100)), [100, 93, 72, 30])
  assert.equal(shortTitle('Night Ferry (Unabridged): The Crossing'), book.title)
  const [first, second] = rankEditions(book, null, [{ ...book, title: 'Night Ferrry' }, { ...book, authors: ['West, Robin'] }])
  assert.equal(first.confidence, 1)
  assert.ok(second.confidence > 0.9 && second.confidence < 1)
})

test('manual store ID lookups preserve case, validate the provider and reopen with the saved IDs', async t => {
  const f = await fixture(t)
  const calls = []
  const metadataFetch = async address => {
    const url = new URL(address)
    calls.push(url)
    if (url.hostname === 'www.googleapis.com') return Response.json({ ...volume, id: 'aB-c_D' })
    return Response.json({ results: [{ kind: 'ebook', trackId: 123, trackName: 'Coastal Almanac', artistName: 'Avery Lane' }] })
  }
  await writeFile(join(f.media, 'Almanac.epub'), epub)
  await f.start({ folders: f.folders, username: 'admin', password, metadataFetch, googleBooksKey: key })
  const token = await f.login('admin')
  await f.rescan(token)
  const [{ id }] = (await f.query(token)).items
  const path = 'books/' + id + '/match'
  const get = route => f.api(route, { token })
  const post = (action, body, status = 200) => f.api(path + '/' + action, { token, body, method: 'POST', status })
  for (const provider of ['GoogleBooks', 'AppleBooks'])
    await f.api(base + '/providers', { token, method: 'PATCH', body: { id: provider, enabled: true, revision: (await get(base)).revision } })
  await post('search', { provider: 'AppleBooks', identifier: 'abc' }, 400)
  await post('search', { provider: 'AppleBooks', volumeId: '123', title: 'Ignored' }, 400)
  await post('search', { provider: 'GoogleBooks', identifier: '9780306406157', volumeId: 'xyz' }, 400)
  await post('search', { provider: 'GoogleBooks', volumeId: '../x' }, 400)
  assert.equal(calls.length, 0)
  for (const [provider, input, field, value] of [
    ['GoogleBooks', { volumeId: 'aB-c_D' }, 'googleId', 'aB-c_D'],
    ['AppleBooks', { identifier: '123' }, 'applebooksId', '123'],
  ]) {
    const result = await post('search', { provider, ...input })
    assert.equal(result.items[0][field], value)
    const { review } = await post('review', { search: result.search, index: 0 })
    await post('apply', { review, fields: { [field]: value } })
    assert.equal((await get(path))[field], value)
  }
  assert.equal(calls[0].pathname, '/books/v1/volumes/aB-c_D')
  assert.equal(calls[1].pathname, '/lookup')
  assert.equal(calls[1].searchParams.get('id'), '123')
})

test('Google Books rating is reviewed as a structured value, applied unchanged, rejects tampering and honors locks', async t => {
  const f = await fixture(t)
  const rated = { ...volume, volumeInfo: { ...volume.volumeInfo, averageRating: 4.25, ratingsCount: 42 } }
  const rating = { average: 4.25, count: 42, sourceId: volume.id }
  let calls = 0
  const metadataFetch = async () => { calls++; return Response.json(rated) }
  await writeFile(join(f.media, 'Almanac.epub'), epub)
  await f.start({ folders: f.folders, username: 'admin', password, metadataFetch, googleBooksKey: key })
  const token = await f.login('admin')
  await f.rescan(token)
  const [{ id }] = (await f.query(token)).items
  const path = 'books/' + id + '/match'
  const get = (route, as = token) => f.api(route, { token: as })
  const post = (action, body, status = 200) => f.api(path + '/' + action, { token, body, method: 'POST', status })
  await f.api(base + '/providers', { token, method: 'PATCH',
    body: { id: 'GoogleBooks', enabled: true, revision: (await get(base)).revision } })
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201,
    body: { username: 'guest', password, email: 'guest@example.invalid', libraryIds: [1] } })
  const guest = await f.login('guest')

  await f.api('books/' + id + '/personal-rating', { token, method: 'PATCH', body: { rating: 2.5 }, status: 204 })
  const found = await post('search', { provider: 'GoogleBooks', volumeId: volume.id })
  assert.deepEqual(found.items[0].googleBooksRating, rating)
  const { review, fields } = await post('review', { search: found.search, index: 0 })
  const offered = fields.find(row => row.key === 'googleBooksRating')
  assert.deepEqual(offered.value, rating)
  assert.equal(offered.current, null)
  assert.equal(offered.selected, false)

  for (const tampered of [
    { ...rating, average: 5 },
    { ...rating, count: '42' },
    { ...rating, sourceId: 'other' },
    { ...rating, average: Number.NaN },
    { average: 4.25, count: 42 },
    { ...rating, extra: true },
    4.25,
  ]) await post('apply', { review, fields: { googleBooksRating: tampered } }, 400)
  assert.equal((await get('books/' + id)).googleBooksRating, undefined)

  await post('apply', { review, fields: { googleBooksRating: rating } })
  assert.deepEqual((await get('books/' + id)).googleBooksRating, rating)

  const shared = await get('books/' + id, guest)
  assert.deepEqual(shared.googleBooksRating, rating)
  assert.equal(shared.personalRating ?? null, null)
  assert.equal((await get('books/' + id)).personalRating, 2.5)
  const patch = (body, status = 200) => f.api('books/' + id + '/metadata', { token, method: 'PATCH', body, status })
  await patch({ googleBooksRating: { ...rating, average: 5 } }, 400)
  await patch({ googleBooksRating: null }, 400)
  await patch({ googleBooksRating: null, locks: { revision: (await get('books/' + id)).metadataLocks.revision, fields: {} } })
  assert.equal((await get('books/' + id)).googleBooksRating, undefined)

  const book = await get('books/' + id)
  await f.api('books/' + id + '/metadata', { token, method: 'PATCH',
    body: { locks: { revision: book.metadataLocks.revision, fields: { googleBooksRating: true } } } })
  const again = await post('search', { provider: 'GoogleBooks', volumeId: volume.id })
  const locked = await post('review', { search: again.search, index: 0 })
  assert.ok(!locked.fields.some(row => row.key === 'googleBooksRating'))
  await post('apply', { review: locked.review, fields: { googleBooksRating: rating } }, 400)
  assert.equal(calls, 1)
})

test('refresh scores require opt-in, respect locks and retain provider identities and counts', async () => {
  const data = {
    AppleBooks: { results: [{ trackId: 22, trackName: 'Coastal Almanac', artistName: 'Avery Lane', averageUserRating: 4.3, userRatingCount: 98 }] },
    OpenLibrary: { docs: [{ key: '/works/OL21W', title: 'Coastal Almanac', author_name: ['Avery Lane'], ratings_average: 3.7, ratings_count: 12 }] },
  }
  const providers = Object.keys(data).map(id => ({ id, label: id }))
  const refresh = metadataSources({}, async (id, url, signal, validate, parse) => parse(data[id]))
  const run = (settings, metadata) => refresh({ metadata: JSON.stringify({ title: 'Coastal Almanac', authors: ['Avery Lane'], ...metadata }),
    type: 'EPUB' }, { fieldOrder: {}, enabledFields: {}, ...settings }, providers, new AbortController().signal, () => {})
  assert.deepEqual((await run({})).candidate, {})
  const settings = { includeRatings: true, replaceMode: 'REPLACE_MISSING' }
  const scores = { applebooksRating: { average: 4.3, count: 98, sourceId: '22' },
    openlibraryRating: { average: 3.7, count: 12, sourceId: 'OL21W' } }
  assert.deepEqual((await run(settings)).candidate, scores)
  const before = { applebooksRatingLocked: true, openlibraryRating: { ...scores.openlibraryRating, average: 4 } }
  assert.deepEqual((await run(settings, before)).candidate, {})
  assert.deepEqual((await run({ ...settings, replaceMode: 'REPLACE_WHEN_PROVIDED' }, before)).candidate,
    { openlibraryRating: scores.openlibraryRating })
  assert.deepEqual((await run(settings, { allMetadataLocked: true })).candidate, {})
})

test('Audible ratings only use the overall score and malformed ratings leave the edition usable', () => {
  const lookup = audibleLookup('com', {}, { audibleId: product.asin })
  const parse = (average, count) => lookup.parse({ product: { ...product,
    rating: { overall_distribution: { average_rating: average }, num_reviews: count } } })[0]
  assert.ok(lookup.url.searchParams.get('response_groups').split(',').includes('rating'))
  assert.deepEqual(parse('4.6', 204).audibleRating, { average: 4.6, count: 204, sourceId: product.asin })
  for (const [value, count] of [[6, 1], [0, 0], [4.5, -1], [true, 2], [3, '1'], ['4 stars', 120]]) {
    const match = parse(value, count)
    assert.equal(match.title, product.title)
    assert.equal(match.audibleRating, undefined)
  }
})
