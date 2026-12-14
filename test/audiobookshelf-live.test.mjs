import assert from 'node:assert/strict'
import { test } from 'node:test'
import { audiobookshelfLive } from '../lib/audiobookshelf-live.mjs'

const sourceId = '00000000-0000-0000-0000-000000000001'
const hiddenId = '00000000-0000-0000-0000-000000000002'
const podcastId = '00000000-0000-0000-0000-000000000003'
const readerId = '00000000-0000-0000-0000-000000000004'
const itemId = '00000000-0000-0000-0000-000000000005'
const mediaId = '00000000-0000-0000-0000-000000000006'
const secondItemId = '00000000-0000-0000-0000-000000000007'
const secondMediaId = '00000000-0000-0000-0000-000000000008'
const listId = '00000000-0000-0000-0000-000000000009'
const apiKey = 'fixture.account.key'
const time = Date.parse('2026-01-10T12:00:00.000Z')

function setup() {
  const calls = []
  const profile = { id: readerId, username: 'Reader', token: 'legacy-token', email: 'private@example.invalid',
    mediaProgress: [
      { mediaItemType: 'book', mediaItemId: mediaId, userId: readerId, currentTime: 40, lastUpdate: time },
      { mediaItemType: 'book', mediaItemId: mediaId, userId: hiddenId, currentTime: 12, lastUpdate: time + 50000 },
    ],
    bookmarks: [{ libraryItemId: itemId, title: 'Chapter two', time: 20 }, { libraryItemId: hiddenId, title: 'Restricted title', time: 25 }],
  }
  let remoteRejected
  let historyPages = []
  let secondBook = false
  let collections = []
  let playlists = [{ id: mediaId, name: 'At sea', items: [{ libraryItemId: itemId }] }]
  const book = (id, media, title) => ({ id, libraryId: sourceId, mediaType: 'book',
    media: { id: media, metadata: { title, authors: [{ name: 'A Reader' }], narrators: ['A Voice'] },
      audioFiles: [{ index: 1, duration: 60, metadata: { ext: '.m4b', size: 1234, path: '/book-files/audio.m4b' } }] } })
  const source = audiobookshelfLive('https://books.example.test/abs', async (url, options) => {
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers.Authorization, 'Bearer ' + apiKey)
    assert.equal(url.origin, 'https://books.example.test')
    assert.ok(url.pathname.startsWith('/abs/api/'))
    const path = url.pathname.slice('/abs/api/'.length)
    calls.push(path)
    if (remoteRejected) return new Response('the stored token must stay private', { status: remoteRejected })
    if (path === 'libraries') return Response.json({ libraries: [
      { id: sourceId, name: 'Books', mediaType: 'book', folders: [{ fullPath: '/book-files' }] },
      { id: podcastId, name: 'Podcasts', mediaType: 'podcast' },
    ] })
    const ids = secondBook ? [itemId, secondItemId] : [itemId]
    if (path === 'libraries/' + sourceId + '/items') return Response.json({ results: ids.map(id => ({ id })), total: ids.length })
    if (path === 'items/batch/get') {
      assert.equal(options.method, 'POST')
      assert.deepEqual(JSON.parse(options.body), { libraryItemIds: ids })
      return Response.json({ libraryItems: [book(itemId, mediaId, 'Harbor'), book(secondItemId, secondMediaId, 'Lighthouse')].slice(0, ids.length) })
    }
    if (path === 'libraries/' + sourceId + '/collections') return Response.json({ results: collections, total: collections.length })
    if (path === 'libraries/' + sourceId + '/playlists') return Response.json({ results: playlists, total: playlists.length })
    if (path === 'me') return Response.json(profile)
    if (path === 'me/listening-sessions') {
      const page = Number(url.searchParams.get('page'))
      assert.equal(url.searchParams.get('itemsPerPage'), '200')
      return Response.json({ sessions: historyPages[page] ?? [], total: historyPages.reduce((n, batch) => n + batch.length, 0) })
    }
    assert.fail('Unexpected source request: ' + path)
  })
  const client = { user: 5, get: async () => ({ id: 5, permissions: {} }) }
  return { calls, client, run: (action, body = {}, caller = client) => source(caller, action, { apiKey, ...body }),
    rejectSource(status) { remoteRejected = status },
    setHistory(pages) { historyPages = pages },
    setLists(lists, groups = []) {
      playlists = lists
      collections = groups
      secondBook = true
    },
  }
}

test('live imports respect key scope, base path and the account that owns the source data', async () => {
  const { calls, run, setHistory } = setup()
  const session = { libraryItemId: itemId, mediaType: 'book', timeListening: 30,
    startedAt: time - 40000, updatedAt: time, startTime: 0, currentTime: 40, duration: 60 }
  const ids = Array.from({ length: 201 }, (_, index) => '00000000-0000-0001-0000-' + index.toString(16).padStart(12, '0'))
  setHistory([ids.slice(0, 200).map((id, index) => ({ ...session, id,
    userId: index === 0 ? readerId : hiddenId })), [{ ...session, id: ids[200], libraryItemId: hiddenId }]])
  assert.deepEqual(await run('libraries'), { libraries: [{ id: sourceId, name: 'Books' }] })
  await assert.rejects(run('convert', { libraryId: hiddenId, includeReading: true }), { status: 404 })
  const { source, document } = await run('convert', { libraryId: sourceId, includeReading: true, url: 'http://unexpected.example' })
  assert.deepEqual(source, { libraryName: 'Books', username: 'Reader', books: 1,
    missingSessions: false, skippedSessions: 0, sessions: 1, bookmarks: 1 })
  const [book] = document.books
  assert.equal(book.audiobookPosition.globalPositionMs, 40000)
  assert.deepEqual(book.collections, [{ id: 1, name: 'At sea', positions: [1] }])
  assert.deepEqual(book.marks.map(mark => mark.title), ['Chapter two'])
  assert.equal(book.sessions[0].durationSeconds, 30)
  assert.equal(calls.filter(path => path === 'me/listening-sessions').length, 2)
  assert.doesNotMatch(JSON.stringify(document), /legacy-token|fixture.account.key|private@example|book-files|Restricted/)
})

test('metadata conversion leaves out private endpoints and validates live source authorization', async () => {
  const { client, calls, run, rejectSource } = setup()
  const { document } = await run('convert', { includeReading: false })
  assert.deepEqual(document.books[0].authors, ['A Reader'])
  assert.equal(document.books[0].readStatus, undefined)
  assert.ok(!calls.includes('me') && !calls.includes('me/listening-sessions'))
  assert.ok(!calls.some(path => path.endsWith('/playlists')))
  await assert.rejects(run('libraries', {}, { ...client, get: async () => ({ id: 5, permissions: { demoUser: true } }) }), { status: 403 })
  rejectSource(401)
  await assert.rejects(run('libraries'), { status: 403, message: 'Audiobookshelf rejected the key or denied access' })
})

test('live playlists keep every selected book occurrence in source order', async () => {
  const { run, setLists } = setup()
  setLists([
    { id: listId, name: 'Rotation', items: [
      { libraryItemId: itemId }, { libraryItemId: hiddenId }, { libraryItemId: secondItemId },
      { libraryItemId: itemId, episodeId: mediaId }, itemId, { libraryItemId: secondItemId }, { libraryItemId: itemId },
    ] },
    { id: mediaId, name: 'Repeats', items: [{ libraryItemId: hiddenId }, { libraryItemId: secondItemId }, secondItemId] },
    { id: hiddenId, name: 'Episodes only', items: [{ libraryItemId: itemId, episodeId: mediaId }] },
  ], [{ id: podcastId, name: 'Shelf', books: [{ id: itemId }, { id: hiddenId }, { id: itemId }] }])
  const { document } = await run('convert', { libraryId: sourceId, includeReading: true })
  const [first, second] = document.books
  assert.deepEqual(first.collections, [{ id: 1, name: 'Shelf' }, { id: 2, name: 'Rotation', positions: [1, 3, 5] }])
  assert.deepEqual(second.collections, [{ id: 2, name: 'Rotation', positions: [2, 4] }, { id: 3, name: 'Repeats', positions: [1, 2] }])

  const metadata = await run('convert', { libraryId: sourceId, includeReading: false })
  assert.deepEqual(metadata.document.books.map(entry => entry.collections), [[{ id: 1, name: 'Shelf' }], []])
})

test('live playlists reject oversized occurrence lists instead of truncating them', async () => {
  const { run, setLists } = setup()
  const list = (index, size) => ({ id: '00000000-0000-0002-0000-' + index.toString(16).padStart(12, '0'),
    name: 'Queue ' + index, items: Array.from({ length: size }, (_, at) => at % 2 ? secondItemId : itemId) })
  setLists([list(0, 5001)])
  await assert.rejects(run('convert', { includeReading: true }), { status: 413, message: /5,000 books each/ })
  setLists([list(0, 5000), list(1, 5000), list(2, 5000), list(3, 5000), list(4, 1)])
  await assert.rejects(run('convert', { includeReading: true }), { status: 413, message: /20,000 books in total/ })
  setLists([list(0, 5000), list(1, 5000), list(2, 5000), list(3, 5000)])
  const { document } = await run('convert', { includeReading: true })
  const [first] = document.books[0].collections
  assert.equal(first.positions.length, 2500)
  assert.deepEqual([first.positions[0], first.positions[1], first.positions.at(-1)], [1, 3, 4999])
})

test('live migration rejects repeated history pages instead of recording a duplicate snapshot', async () => {
  const { run, setHistory } = setup()
  const ids = Array.from({ length: 200 }, (_, index) => '00000000-0000-0001-0000-' + index.toString(16).padStart(12, '0'))
  setHistory([ids.map(id => ({ id })), [{ id: ids[0] }]])
  await assert.rejects(run('convert', { includeReading: true }), { status: 409 })
})

test('operator source configuration refuses credentials, fragments and unsupported transports', () => {
  for (const url of ['file:///tmp/abs', 'http://user:secret@abs.example', 'https://abs.example/#fragment', 'https://abs.example/?path=foo'])
    assert.throws(() => audiobookshelfLive(url), { status: 400 })
})

test('live activity imports narrow a large catalog before loading editions and keep the scoped playlist sequence', async () => {
  const id = n => '00000000-0000-0000-0001-' + String(n).padStart(12, '0')
  const items = Array.from({ length: 5004 }, (_, i) => ({ id: id(i), media: { id: id(i + 10000) } }))
  const active = [id(1), id(2), id(3), id(5003)]
  const profile = { id: readerId, username: 'Avery', bookmarks: [{ libraryItemId: id(2), title: 'Here', time: 12 }],
    mediaProgress: [
      { libraryItemId: id(0), userId: hiddenId, isFinished: true },
      { mediaItemId: id(10001), currentTime: 33, lastUpdate: time },
      { libraryItemId: id(4), currentTime: 0, ebookProgress: 0, isFinished: false },
      { libraryItemId: id(5), mediaItemType: 'podcastEpisode', isFinished: true },
      { libraryItemId: id(5003), ebookProgress: 0.25, lastUpdate: time },
    ] }
  let sessions = [{ id: listId, mediaType: 'book', bookId: id(10003), timeListening: 20, startedAt: time - 20000, updatedAt: time },
    { id: itemId, libraryItemId: id(7), mediaType: 'book', userId: hiddenId, timeListening: 10 }]
  const fetched = []
  const source = audiobookshelfLive('https://books.example.test', async (url, options) => {
    const path = url.pathname.slice(5)
    if (path === 'libraries') return Response.json({ libraries: [{ id: sourceId, name: 'Library', mediaType: 'book' }] })
    if (path === 'me') return Response.json(profile)
    if (path === 'me/listening-sessions') return Response.json({ sessions, total: sessions.length })
    if (path.endsWith('/items')) {
      const offset = Number(url.searchParams.get('page')) * 100
      return Response.json({ total: items.length, results: items.slice(offset, offset + 100) })
    }
    if (path === 'items/batch/get') {
      const { libraryItemIds } = JSON.parse(options.body)
      fetched.push(...libraryItemIds)
      return Response.json({ libraryItems: libraryItemIds.map(key => {
        const item = items.find(row => row.id === key)
        return { ...item, libraryId: sourceId, mediaType: 'book', media: { ...item.media, metadata: { title: key },
          audioFiles: [{ index: 1, duration: 60, metadata: { ext: '.m4b', size: 1234 } }] } }
      }) })
    }
    if (path.endsWith('/collections')) return Response.json({ results: [], total: 0 })
    if (path.endsWith('/playlists')) return Response.json({ results: [{ id: listId, name: 'Queue',
      items: [id(0), id(1), id(2), id(0), id(1)].map(libraryItemId => ({ libraryItemId })) }], total: 1 })
    assert.fail(path)
  })
  const run = overrides => source({ user: 5, get: async () => ({ id: 5, permissions: {} }) }, 'convert',
    { apiKey, includeReading: true, activityOnly: true, ...overrides })
  await assert.rejects(run({ includeReading: false }), { status: 400 })
  await assert.rejects(run({ includeCovers: true }), { status: 400 })
  await assert.rejects(run({ activityOnly: 'false' }), { status: 400 })
  await assert.rejects(run({ activityOnly: false }), { status: 413 })
  const result = await run()
  assert.equal(result.source.activityOnly, true)
  assert.deepEqual(fetched, active)
  const { books } = result.document
  assert.deepEqual(books.map(book => book.title), active)
  assert.deepEqual(books[0].collections[0].positions, [1, 3])
  assert.equal(books[0].audiobookPosition.globalPositionMs, 33000)
  assert.equal(books[1].marks[0].title, 'Here')
  assert.equal(books[2].sessions[0].durationSeconds, 20)
  assert.equal(books[3].readStatus.status, 'reading')
  profile.mediaProgress = []
  profile.bookmarks = [{ libraryItemId: id(5), userId: hiddenId }, { libraryItemId: id(9), episodeId: itemId }]
  sessions = []
  await assert.rejects(run(), { status: 404 })
  assert.deepEqual(fetched, active)
})

test('mixed live imports attribute ebook-only finishes once and normalize a shared image for each edition', async () => {
  let requests = 0
  const item = { id: itemId, mediaType: 'book', libraryId: sourceId, media: {
    id: mediaId, coverPath: '/private/cover.png', metadata: { title: 'Harbor', narrators: ['Pat'], asin: 'B012345678' },
    audioFiles: [{ index: 1, duration: 60, metadata: { ext: '.m4b', size: 123 } }],
    ebookFile: { metadata: { ext: '.azw3' } },
  } }
  const client = { user: 1, get: async () => ({ id: 1, permissions: { admin: true } }) }
  const convert = audiobookshelfLive('https://books.example.test', async url => {
    const path = url.pathname.slice(5)
    if (path === 'libraries') return Response.json({ libraries: [{ id: sourceId, name: 'Books', mediaType: 'book' }] })
    if (path.endsWith('/items')) return Response.json({ total: 1, results: [item] })
    if (path === 'items/batch/get') return Response.json({ libraryItems: [item] })
    if (path.endsWith('/collections') || path.endsWith('/playlists')) return Response.json({ total: 0, results: [] })
    if (path === 'me') return Response.json({ id: readerId, username: 'Reader', bookmarks: [], mediaProgress: [
      { libraryItemId: itemId, currentTime: 0, ebookProgress: 1, isFinished: true, finishedAt: time, lastUpdate: time },
    ] })
    if (path === 'me/listening-sessions') return Response.json({ total: 0, sessions: [] })
    if (path === 'items/' + itemId + '/cover') {
      requests++
      return new Response('shared')
    }
    assert.fail(path)
  }, { async normalize(bytes, key) { return bytes.toString() + '-' + key } })
  const { document, source } = await convert(client, 'convert', { apiKey, includeReading: true, includeCovers: true })
  const [audio, ebook] = document.books
  assert.equal(requests, 1)
  assert.equal(source.coverCount, 2)
  assert.deepEqual(audio.formats, ['m4b'])
  assert.deepEqual(ebook.formats, ['azw3', 'epub'])
  assert.deepEqual(audio.covers, { audiobookCover: 'shared-audiobookCover' })
  assert.deepEqual(ebook.covers, { cover: 'shared-cover' })
  assert.equal(audio.externalIds.asin, 'B012345678')
  assert.equal(ebook.externalIds.asin, undefined)
  assert.deepEqual(ebook.narrators, [])
  assert.equal(audio.readStatus, undefined)
  assert.equal(audio.finishedDates, undefined)
  assert.equal(ebook.readStatus.status, 'read')
  assert.deepEqual(ebook.finishedDates, [new Date(time).toISOString()])
  assert.equal(ebook.positions, undefined)
  assert.doesNotMatch(JSON.stringify(document), /private|cover.png/)
})

const editionId = (group, n) => '00000000-0000-0000-' + group + '-' + n.toString(16).padStart(12, '0')

function edition(libraryId, n, { title = editionId('0003', n), ...media } = {}) {
  return { id: editionId('0003', n), libraryId, mediaType: 'book', media: { id: editionId('0004', n), metadata: { title },
    audioFiles: [{ index: 1, duration: 60, metadata: { ext: '.m4b', size: 1234 } }], ...media } }
}

function batchCatalog(libraries, { profile, sessions = [], covers, playlists = [] } = {}) {
  const fetched = []
  const source = audiobookshelfLive('https://books.example.test', async (url, options) => {
    const path = url.pathname.slice(5)
    if (path === 'libraries') return Response.json({ libraries: libraries.map(({ id, name }) => ({ id, name, mediaType: 'book' })) })
    if (path === 'me') return Response.json(profile)
    if (path === 'me/listening-sessions') return Response.json({ sessions, total: sessions.length })
    if (path.endsWith('/playlists')) return Response.json({ results: playlists, total: playlists.length })
    if (path.endsWith('/collections')) {
      assert.equal(playlists.length, 0)
      return Response.json({ results: [], total: 0 })
    }
    const library = libraries.find(entry => path === 'libraries/' + entry.id + '/items')
    if (library) {
      const limit = Number(url.searchParams.get('limit'))
      const offset = Number(url.searchParams.get('page')) * limit
      return Response.json({ total: library.items.length, results: library.items.slice(offset, offset + limit)
        .map(({ id, media }) => ({ id, media: { id: media.id, metadata: media.metadata } })) })
    }
    if (path === 'items/batch/get') {
      const { libraryItemIds } = JSON.parse(options.body)
      fetched.push(...libraryItemIds)
      const all = libraries.flatMap(entry => entry.items)
      return Response.json({ libraryItems: libraryItemIds.map(key => all.find(item => item.id === key)) })
    }
    assert.fail('Unexpected source request: ' + path)
  }, covers)
  const reader = { user: 5, get: async () => ({ id: 5, permissions: {} }) }
  return { fetched, run: (body, client = reader) => source(client, 'convert', { apiKey, includeReading: false, ...body }) }
}

test('numbered live batches order every selected library by source item and load only the requested slice', async () => {
  const first = { id: sourceId, name: 'Books', items: [] }
  const second = { id: podcastId, name: 'More books', items: [] }
  for (let n = 59; n >= 0; n--) {
    const library = n % 3 ? first : second
    library.items.push(edition(library.id, n))
  }
  const catalog = batchCatalog([first, second])
  const order = [...first.items, ...second.items].map(item => item.id).sort()
  const run = batch => catalog.run(batch ? { batch } : {})

  const whole = await run()
  assert.equal(whole.source.batch, undefined)
  assert.equal(whole.document.books.length, 60)

  const revisions = []
  for (let number = 1; number <= 3; number++) {
    catalog.fetched.length = 0
    const { document, source } = await run({ size: 25, number })
    const slice = order.slice((number - 1) * 25, number * 25)
    assert.deepEqual([...catalog.fetched].sort(), slice)
    assert.deepEqual(document.books.map(book => book.title).sort(), slice)
    const { revision, ...shape } = source.batch
    assert.deepEqual(shape, { number, size: 25, total: 60, pages: 3 })
    assert.match(revision, /^[a-f0-9]{64}$/)
    revisions.push(revision)
  }
  assert.equal(new Set(revisions).size, 1)
  assert.equal((await run({ size: 25, number: 2 })).source.batch.revision, revisions[0])

  catalog.fetched.length = 0
  await assert.rejects(run({ size: 25, number: 4 }), { status: 404 })
  assert.deepEqual(catalog.fetched, [])

  second.items.push(edition(podcastId, 60))
  await assert.rejects(run({ size: 25, number: 3, revision: revisions[0] }), { status: 409 })
  const changed = await run({ size: 25, number: 3 })
  assert.deepEqual(changed.source.batch, { number: 3, size: 25, total: 61, pages: 3, revision: changed.source.batch.revision })
  assert.notEqual(changed.source.batch.revision, revisions[0])
})

test('numbered live batches page past the default catalog limit and slice after activity filtering', async () => {
  const library = { id: sourceId, name: 'Library', items: [] }
  for (let n = 5003; n >= 0; n--) library.items.push(edition(sourceId, n))
  const id = n => editionId('0003', n)
  const profile = { id: readerId, username: 'Avery', bookmarks: [{ libraryItemId: id(4000), title: 'Mark', time: 5 }],
    mediaProgress: [
      { libraryItemId: id(10), currentTime: 30, lastUpdate: time },
      { libraryItemId: id(3), ebookProgress: 0.5, lastUpdate: time },
      { libraryItemId: id(20), userId: hiddenId, isFinished: true },
    ] }
  const sessions = [{ id: listId, mediaType: 'book', bookId: editionId('0004', 4500), timeListening: 20,
    startedAt: time - 20000, updatedAt: time }]
  const catalog = batchCatalog([library], { profile, sessions })

  await assert.rejects(catalog.run({}), { status: 413 })
  assert.deepEqual(catalog.fetched, [])

  const tail = await catalog.run({ batch: { size: 2500, number: 3 } })
  const last = [5000, 5001, 5002, 5003].map(id)
  assert.deepEqual([...catalog.fetched].sort(), last)
  assert.deepEqual(tail.document.books.map(book => book.title).sort(), last)
  assert.deepEqual(tail.source.batch, { number: 3, size: 2500, total: 5004, pages: 3, revision: tail.source.batch.revision })

  const activity = batch => catalog.run({ includeReading: true, activityOnly: true, batch })
  catalog.fetched.length = 0
  const opening = await activity({ size: 3, number: 1 })
  assert.deepEqual([...catalog.fetched].sort(), [3, 10, 4000].map(id))
  assert.equal(opening.source.activityOnly, true)
  assert.deepEqual(opening.source.batch, { number: 1, size: 3, total: 4, pages: 2, revision: opening.source.batch.revision })
  assert.equal(opening.document.books.find(book => book.title === id(4000)).marks[0].title, 'Mark')
  assert.equal(opening.document.books.find(book => book.title === id(10)).audiobookPosition.globalPositionMs, 30000)

  catalog.fetched.length = 0
  const closing = await activity({ size: 3, number: 2 })
  assert.deepEqual(catalog.fetched, [id(4500)])
  assert.deepEqual(closing.document.books.map(book => book.title), [id(4500)])
  assert.equal(closing.document.books[0].sessions[0].durationSeconds, 20)
  assert.ok(!closing.document.books[0].marks?.length)
  assert.equal(closing.source.batch.revision, opening.source.batch.revision)
  assert.notEqual(closing.source.batch.revision, tail.source.batch.revision)

  catalog.fetched.length = 0
  await assert.rejects(activity({ size: 3, number: 3 }), { status: 404 })
  assert.deepEqual(catalog.fetched, [])
})

test('numbered live batches keep mixed editions together, cap cover batches and reject invalid options', async () => {
  const mixed = { id: sourceId, name: 'Books', items: [2, 0, 1].map(n => edition(sourceId, n, { ebookFile: { metadata: { ext: '.epub' } } })) }
  const catalog = batchCatalog([mixed])
  const middle = editionId('0003', 1)
  const single = await catalog.run({ batch: { size: 1, number: 2 } })
  assert.deepEqual(catalog.fetched, [middle])
  assert.equal(single.document.books.length, 2)
  assert.deepEqual(single.document.books.map(book => book.title), [middle, middle])
  assert.deepEqual(single.document.books.map(book => book.formats.includes('m4b')).sort(), [false, true])
  assert.deepEqual(single.source.batch, { number: 2, size: 1, total: 3, pages: 3, revision: single.source.batch.revision })
  const pair = await catalog.run({ batch: { size: 2, number: 2 } })
  assert.deepEqual(pair.document.books.map(book => book.title), [editionId('0003', 2), editionId('0003', 2)])
  assert.deepEqual(pair.source.batch, { number: 2, size: 2, total: 3, pages: 2, revision: pair.source.batch.revision })

  catalog.fetched.length = 0
  for (const batch of [[], 1, 'all', {}, { size: 25 }, { number: 1 }, { size: 0, number: 1 }, { size: 2501, number: 1 },
    { size: 2.5, number: 1 }, { size: '25', number: 1 }, { size: 25, number: 0 }, { size: 25, number: -1 },
    { size: 25, number: 1.5 }, { size: 25, number: '1' }])
    await assert.rejects(catalog.run({ batch }), { status: 400 })
  assert.deepEqual(catalog.fetched, [])

  const editor = { user: 1, get: async () => ({ id: 1, permissions: { admin: true } }) }
  const shelf = { id: sourceId, name: 'Books', items: [] }
  for (let n = 64; n >= 0; n--) shelf.items.push(edition(sourceId, n, { title: (n < 60 ? 'Tide ' : 'Dune ') + n }))
  const covered = batchCatalog([shelf], { covers: { async normalize(bytes) { return bytes.toString() } } })
  const tides = shelf.items.filter(item => item.media.metadata.title.startsWith('Tide')).map(item => item.id).sort()
  const run = batch => covered.run({ includeCovers: true, coverQuery: 'tide', ...(batch && { batch }) }, editor)
  await assert.rejects(run(), { status: 413, message: /50/ })
  await assert.rejects(run({ size: 51, number: 1 }), { status: 400 })
  covered.fetched.length = 0
  const rest = await run({ size: 50, number: 2 })
  assert.deepEqual([...covered.fetched].sort(), tides.slice(50))
  assert.equal(rest.document.books.length, 10)
  assert.deepEqual(rest.source.batch, { number: 2, size: 50, total: 60, pages: 2, revision: rest.source.batch.revision })
  assert.equal(rest.source.coverCount, 0)
})

function playlistCatalog(items, playlists) {
  const catalog = batchCatalog([{ id: sourceId, name: 'Books', items }], { playlists })
  return { fetched: catalog.fetched, run: body => catalog.run({ includeReading: true, ...body }) }
}

const playlistBook = n => editionId('0003', n)
const playlistEntry = n => ({ libraryItemId: playlistBook(n) })

test('live playlist imports keep only the named playlist membership in source order with repeats', async () => {
  const items = Array.from({ length: 5004 }, (_, n) => edition(sourceId, n, { ebookFile: { metadata: { ext: '.epub' } } }))
  const catalog = playlistCatalog(items, [
    { id: listId, name: 'Road Trip', items: [playlistEntry(2), { libraryItemId: hiddenId }, playlistEntry(0),
      { libraryItemId: playlistBook(2), episodeId: mediaId }, playlistEntry(2), playlistEntry(0)] },
    { id: mediaId, name: 'road trip', items: [playlistEntry(1)] },
    { id: hiddenId, name: 'Elsewhere', items: [playlistEntry(3), playlistEntry(0)] },
  ])
  const { source, document } = await catalog.run({ playlistName: '  Road Trip  ' })
  assert.equal(source.playlistName, 'Road Trip')
  assert.equal(source.playlistEntries, 4)
  assert.equal(source.skippedPlaylistEntries, 2)
  assert.deepEqual([...catalog.fetched].sort(), [playlistBook(0), playlistBook(2)])
  assert.deepEqual(document.books.map(book => book.title).sort(), [playlistBook(0), playlistBook(2)])
  const byTitle = n => document.books.find(book => book.title === playlistBook(n))
  assert.deepEqual(byTitle(2).collections, [{ id: 1, name: 'Road Trip', positions: [1, 3] }])
  assert.deepEqual(byTitle(0).collections, [{ id: 1, name: 'Road Trip', positions: [2, 4] }])
  for (const book of document.books) {
    assert.equal(book.readStatus, undefined)
    assert.ok(!book.sessions?.length && !book.marks?.length)
    assert.equal(book.audiobookPosition, undefined)
  }
  assert.doesNotMatch(JSON.stringify(document), /road trip"|Elsewhere|fixture.account.key/)
})

test('live playlist imports reject unknown, empty, ambiguous and invalid names before loading editions', async () => {
  const items = [0, 1].map(n => edition(sourceId, n))
  const catalog = playlistCatalog(items, [
    { id: listId, name: 'Twice', items: [playlistEntry(0)] },
    { id: mediaId, name: 'Twice', items: [playlistEntry(1)] },
    { id: hiddenId, name: 'Restricted only', items: [{ libraryItemId: hiddenId }, { libraryItemId: playlistBook(0), episodeId: mediaId }] },
    { id: podcastId, name: 'Nothing', items: [] },
  ])
  await assert.rejects(catalog.run({ playlistName: 'Missing' }), { status: 404 })
  await assert.rejects(catalog.run({ playlistName: 'twice' }), { status: 404 })
  await assert.rejects(catalog.run({ playlistName: 'Restricted only' }), { status: 404 })
  await assert.rejects(catalog.run({ playlistName: 'Nothing' }), { status: 404 })
  await assert.rejects(catalog.run({ playlistName: 'Twice' }), { status: 409 })
  for (const playlistName of ['', '   ', 'x'.repeat(101), 42, ['Twice'], { name: 'Twice' }])
    await assert.rejects(catalog.run({ playlistName }), { status: 400 })
  for (const extra of [{ batch: { size: 1, number: 1 } }, { activityOnly: true }, { includeCovers: true }, { includeReading: false }])
    await assert.rejects(catalog.run({ playlistName: 'Twice', ...extra }), { status: 400 })
  assert.deepEqual(catalog.fetched, [])
})

test('live playlist names accept the 100 character limit after trimming', async () => {
  const name = 'n'.repeat(100)
  const catalog = playlistCatalog([edition(sourceId, 0)], [{ id: listId, name, items: [playlistEntry(0), playlistEntry(0)] }])
  const { source, document } = await catalog.run({ playlistName: ' ' + name + ' ' })
  assert.equal(source.playlistName, name)
  assert.equal(source.playlistEntries, 2)
  assert.deepEqual(document.books[0].collections, [{ id: 1, name, positions: [1, 2] }])
})

const windowBook = n => editionId('0003', n)
const windowSession = (n, book, iso) => ({ id: editionId('0005', n), mediaType: 'book', libraryItemId: windowBook(book),
  timeListening: 10, startedAt: Date.parse(iso), updatedAt: Date.parse(iso) + 10000 })

function sessionWindowCatalog() {
  const profile = { id: readerId, username: 'Avery', bookmarks: [{ libraryItemId: windowBook(1), title: 'Kept', time: 5 }],
    mediaProgress: [
      { libraryItemId: windowBook(0), currentTime: 30, lastUpdate: time },
      { libraryItemId: windowBook(1), currentTime: 60, isFinished: true, finishedAt: time, lastUpdate: time },
    ] }
  const sessions = [
    windowSession(0, 2, '2026-01-09T00:00:00.000Z'),
    windowSession(1, 2, '2026-01-10T23:59:59.999Z'),
    windowSession(2, 3, '2026-01-08T23:59:59.999Z'),
    windowSession(3, 3, '2026-01-10T12:00:00.000Z'),
    windowSession(4, 4, '2026-01-11T00:00:00.000Z'),
  ]
  const catalog = batchCatalog([{ id: sourceId, name: 'Books', items: [0, 1, 2, 3, 4].map(n => edition(sourceId, n)) }],
    { profile, sessions })
  return { fetched: catalog.fetched, run: body => catalog.run({ includeReading: true, ...body }) }
}

const sessionCounts = document => Object.fromEntries(document.books
  .filter(book => book.sessions?.length).map(book => [book.title, book.sessions.length]))

function assertNonSessionRowsKept(document) {
  const byTitle = n => document.books.find(book => book.title === windowBook(n))
  assert.equal(byTitle(0).audiobookPosition.globalPositionMs, 30000)
  assert.deepEqual(byTitle(1).marks.map(mark => mark.title), ['Kept'])
  assert.deepEqual(byTitle(1).finishedDates, [new Date(time).toISOString()])
}

test('live reading imports filter session rows by UTC start day or skip them without touching other reading data', async () => {
  const catalog = sessionWindowCatalog()

  const batch = { size: 2, number: 1 }
  const first = await catalog.run({ batch, sessionWindow: 'none' })
  await assert.rejects(catalog.run({ batch: { ...batch, number: 2, revision: first.source.batch.revision } }), { status: 409 })
  const whole = await catalog.run({})
  assert.equal(whole.source.sessionWindow, undefined)
  assert.deepEqual(sessionCounts(whole.document), { [windowBook(2)]: 2, [windowBook(3)]: 2, [windowBook(4)]: 1 })
  assertNonSessionRowsKept(whole.document)

  const windowed = await catalog.run({ sessionWindow: '2026-01-09/2026-01-10' })
  assert.equal(windowed.source.sessionWindow, '2026-01-09/2026-01-10')
  assert.equal(windowed.document.books.length, 5)
  assert.deepEqual(sessionCounts(windowed.document), { [windowBook(2)]: 2, [windowBook(3)]: 1 })
  assert.equal(windowed.document.books.find(book => book.title === windowBook(3)).sessions[0].durationSeconds, 10)
  assertNonSessionRowsKept(windowed.document)

  const day = await catalog.run({ sessionWindow: '2026-01-11/2026-01-11' })
  assert.deepEqual(sessionCounts(day.document), { [windowBook(4)]: 1 })

  const skipped = await catalog.run({ sessionWindow: 'none' })
  assert.equal(skipped.source.sessionWindow, 'none')
  assert.equal(skipped.document.books.length, 5)
  assert.deepEqual(sessionCounts(skipped.document), {})
  assertNonSessionRowsKept(skipped.document)
})

test('live session windows narrow activity-only selection and reject invalid or unsupported combinations', async () => {
  const catalog = sessionWindowCatalog()
  const activity = async sessionWindow => {
    catalog.fetched.length = 0
    const result = await catalog.run({ activityOnly: true, ...(sessionWindow && { sessionWindow }) })
    assert.deepEqual([...catalog.fetched].sort(), result.document.books.map(book => book.title).sort())
    return result
  }

  const all = await activity()
  assert.deepEqual(all.document.books.map(book => book.title).sort(), [0, 1, 2, 3, 4].map(windowBook))

  const windowed = await activity('2026-01-09/2026-01-10')
  assert.equal(windowed.source.activityOnly, true)
  assert.equal(windowed.source.sessionWindow, '2026-01-09/2026-01-10')
  assert.deepEqual(windowed.document.books.map(book => book.title).sort(), [0, 1, 2, 3].map(windowBook))
  assert.deepEqual(sessionCounts(windowed.document), { [windowBook(2)]: 2, [windowBook(3)]: 1 })
  assertNonSessionRowsKept(windowed.document)

  const skipped = await activity('none')
  assert.equal(skipped.source.sessionWindow, 'none')
  assert.deepEqual(skipped.document.books.map(book => book.title).sort(), [0, 1].map(windowBook))
  assert.deepEqual(sessionCounts(skipped.document), {})
  assertNonSessionRowsKept(skipped.document)

  catalog.fetched.length = 0
  for (const sessionWindow of ['', 'None', 'all', '2026-01-09', '2026-01-09/', '/2026-01-10', '2026-1-09/2026-01-10',
    '2026-01-09/2026-01-10/2026-01-11', '2026-02-30/2026-03-01', '2026-01-10/2026-01-09',
    '2026-01-09T00:00:00Z/2026-01-10T00:00:00Z', ' 2026-01-09/2026-01-10', 42, true, ['none'], { start: '2026-01-09' }])
    await assert.rejects(catalog.run({ sessionWindow }), { status: 400 })
  for (const extra of [{ includeReading: false }, { includeCovers: true }, { playlistName: 'Queue' }])
    await assert.rejects(catalog.run({ sessionWindow: 'none', ...extra }), { status: 400 })
  assert.deepEqual(catalog.fetched, [])
})
