import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { providerImage, providerArtwork } from '../lib/provider-artwork.mjs'
import { fixture, epub, managedEdition, password, coverImage } from './standalone-fixture.mjs'

const base = 'enve/admin/metadata'
const policy = base + '/libraries/1'
const jobs = base + '/jobs'
const apple = 'https://is1-ssl.mzstatic.com/image/thumb/Books/Harbor/100x100bb.jpg'
const match = { kind: 'ebook', trackId: 5, trackName: 'Coastal Almanac', artistName: 'Avery Lane', artworkUrl100: apple }
const image = bytes => new Response(bytes, { headers: { 'Content-Type': 'image/png' } })

async function setup(t, respond) {
  const env = await fixture(t)
  const calls = []
  const png = coverImage('navy')
  const options = { username: 'admin', password, googleBooksKey: 'example-key-for-local-tests',
    metadataFetch: async (address, init) => {
      const url = new URL(address)
      calls.push({ url, init })
      if (url.hostname === 'itunes.apple.com') return Response.json({ results: [match] })
      return respond ? respond(url, init) : image(png)
    } }
  const start = (coverEncoder = 'ffmpeg') => env.start({ ...options, folders: env.folders }, undefined, { coverEncoder })
  await start()
  const token = await env.login('admin')
  const get = path => env.api(path, { token })
  const post = (path, body, status = 200) => env.api(path, { token, method: 'POST', body, status })
  const patch = (path, body, status = 200) => env.api(path, { token, method: 'PATCH', body, status })
  const enable = async id => patch(base + '/providers', { id, enabled: true, revision: (await get(base)).revision })
  const settings = async (body, status) => patch(policy, { revision: (await get(policy)).revision, ...body }, status)
  async function finish({ id }) {
    for (let i = 0; i < 300; i++) {
      const job = await get(jobs + '/' + id)
      if (!['running', 'queued'].includes(job.status)) return job
      await delay(20)
    }
    assert.fail('Artwork refresh timed out')
  }
  const refresh = async (target = { libraryId: 1 }) => finish(await post(jobs, { ...target, revision: (await get(policy)).revision }, 202))
  async function bytes(path, status = 200, as = token) {
    const r = await fetch(env.url() + path, { headers: { Authorization: 'Bearer ' + as } })
    assert.equal(r.status, status, path)
    if (status === 200) assert.equal(r.headers.get('content-type'), 'image/jpeg')
    return Buffer.from(await r.arrayBuffer())
  }
  const review = (job, id, fields, status) =>
    post(jobs + '/' + job.id + '/review', { decision: 'accept', proposalId: id, fields }, status)
  return { ...env, start, calls, token, get, post, patch, enable, settings, finish, refresh, bytes, review }
}

test('reviewed covers stay private and survive restart, then apply exactly the reviewed image without other fields', async t => {
  const { start, stop, token, get, post, url, enable, settings, refresh, bytes, review, calls, login, data } = await setup(t)
  const id = await managedEdition(url(), token, 'Guide.epub', epub)
  const book = 'books/' + id
  assert.ok((await get('enve')).features.includes('cover-refresh-v1'))
  assert.ok((await get('enve/endpoints')).routes.GET.includes(jobs + '/{jobId}/covers/{bookId}'))
  assert.equal((await get(policy)).settings.coverMode, 'off')
  await enable('AppleBooks')
  await refresh()
  assert.equal(calls.length, 1)
  await settings({ coverMode: 'always' }, 400)
  await settings({ coverMode: 'replace', coverOrder: [] }, 400)
  await settings({ coverOrder: ['AppleBooks', 'AppleBooks'] }, 400)
  await settings({ coverOrder: ['plugin-external'] }, 400)
  await settings({ coverMode: 'missing', coverOrder: ['AppleBooks'] })
  const job = await refresh()
  const [item] = job.proposals.items
  assert.equal(item.candidate.cover, 'New artwork')
  assert.equal(item.candidate.applebooksId, '5')
  assert.equal(item.current.cover, null)
  assert.equal(item.sources.cover, 'Apple Books')
  assert.ok(!JSON.stringify(job).includes('mzstatic'))
  assert.equal(calls[1].url.href, apple.replace('100x100', '1200x1200'))
  assert.equal(calls[1].init.credentials, 'omit')
  assert.equal(calls[1].init.redirect, 'error')
  const preview = jobs + '/' + job.id + '/covers/' + id
  const first = await bytes(preview)
  assert.equal(first[0], 255)
  assert.equal((await get(book)).hasCover, false)
  for (const [username, admin, status] of [['reader', false, 403], ['other', true, 404]]) {
    await post('enve/admin/accounts', { username, password, admin, email: username + '@example.invalid', libraryIds: [1] }, 201)
    await bytes(preview, status, await login(username))
  }
  await stop()
  await start()
  assert.deepEqual(await bytes(preview), first)
  await review(job, id, ['cover'])
  assert.deepEqual(await bytes(book + '/cover'), first)
  assert.equal((await get(book)).applebooksId, undefined)
  await bytes(preview, 404)
  assert.equal(calls.length, 2)
  const db = new DatabaseSync(join(data, 'native.sqlite'), { readOnly: true })
  try {
    assert.equal(db.prepare('SELECT count(*) n FROM local_refresh_covers').get().n, 0)
    const row = db.prepare('SELECT metadata FROM local_books WHERE id=?').get(id)
    assert.ok(!Object.hasOwn(JSON.parse(row.metadata), 'cover'))
  } finally { db.close() }
})

test('cover-only policies support auto-match, skip protected or existing covers, and require review for a custom replacement', async t => {
  let png = coverImage('green')
  const { token, get, patch, url, enable, settings, refresh, bytes, review, calls, finish } = await setup(t, () => image(png))
  await enable('AppleBooks')
  const enabledFields = Object.fromEntries((await get(policy)).choices.fields.map(key => [key, false]))
  await settings({ coverMode: 'missing', coverOrder: ['AppleBooks'], enabledFields, autoMatch: true, reviewBeforeApply: false })
  const id = await managedEdition(url(), token, 'Guide.epub', epub)
  const book = 'books/' + id
  const initial = await finish((await get(jobs)).items[0])
  assert.equal(initial.progress.applied, 1)
  const first = await bytes(book + '/cover')
  assert.equal((await refresh()).progress.applied, 0)
  assert.equal(calls.length, 2)
  await settings({ coverMode: 'replace' })
  assert.equal((await refresh()).proposals.remaining, 0)
  png = coverImage('coral')
  const next = await refresh()
  assert.deepEqual(next.proposals.items[0].reasons, ['customCover'])
  const preview = jobs + '/' + next.id + '/covers/' + id
  assert.notDeepEqual(await bytes(preview), first)
  const details = await get(book)
  const changed = await fetch(url() + book + '/cover', { method: 'PUT', body: coverImage('navy'),
    headers: { Authorization: 'Bearer ' + token, 'If-Match': '"' + details.coverArt.revision + '"', 'Content-Type': 'image/png' } })
  assert.equal(changed.status, 200)
  await bytes(preview, 409)
  await review(next, id, ['cover'], 409)
  const saved = await bytes(book + '/cover')
  await patch(book + '/metadata', { locks: { revision: details.metadataLocks.revision, fields: { cover: true } } })
  const n = calls.length
  assert.equal((await refresh()).proposals.remaining, 0)
  assert.equal(calls.length, n)
  assert.deepEqual(await bytes(book + '/cover'), saved)
})

test('a scheduled Google Books cover has no credentials, outranks Apple and always waits for review', async t => {
  const png = coverImage('orange')
  const { get, token, url, enable, patch, post, settings, finish, calls, bytes, review } = await setup(t, target => {
    if (target.hostname === 'www.googleapis.com') return Response.json({ items: [
      { id: 'guide', volumeInfo: { title: match.trackName, authors: [match.artistName],
        imageLinks: { thumbnail: 'http://books.google.com/books/content?id=guide&zoom=1' } } },
    ] })
    return image(png)
  })
  const id = await managedEdition(url(), token, 'Guide.epub', epub)
  await enable('AppleBooks')
  await enable('GoogleBooks')
  const enabledFields = Object.fromEntries((await get(policy)).choices.fields.map(key => [key, false]))
  await settings({ coverMode: 'missing', coverOrder: ['GoogleBooks', 'AppleBooks'], reviewBeforeApply: false, enabledFields })
  const path = policy + '/schedule'
  const revisions = async () => ({ revision: (await get(path)).revision, policyRevision: (await get(policy)).revision })
  await patch(path, { ...await revisions(), time: '12:00', batchSize: 2, enabled: true })
  const job = await finish(await post(path, await revisions(), 202))
  assert.equal(job.progress.applied, 0)
  assert.equal(job.proposals.items[0].sources.cover, 'Google Books')
  assert.deepEqual(calls.map(call => call.url.hostname), ['itunes.apple.com', 'www.googleapis.com', 'books.google.com'])
  assert.equal(calls[2].url.protocol, 'https:')
  assert.equal(calls[2].init.headers['x-goog-api-key'], undefined)
  const preview = jobs + '/' + job.id + '/covers/' + id
  await bytes(preview)
  await settings({ coverMode: 'off' })
  await bytes(preview, 409)
  await review(job, id, ['cover'], 409)
  await post(jobs + '/' + job.id + '/review', { proposalId: id, decision: 'reject' })
  await bytes(preview, 404)
  assert.equal((await get('books/' + id)).hasCover, false)
})

test('an Audible cover follows the matched ASIN, uses the audio lock and produces a square JPEG', async t => {
  const png = coverImage('coral')
  const { get, enable, settings, refresh, review, bytes, patch, calls, media, rescan, query, token } =
    await setup(t, target => {
      if (target.hostname === 'api.audible.com') return Response.json({ product: {
        content_type: 'Product', asin: 'B012345678', title: 'Night Ferry', authors: [{ name: 'Robin West' }],
        product_images: { 1000: 'https://m.media-amazon.com/images/I/81Book._SL1000_.jpg' },
      } })
      return image(png)
    })
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=1', '-metadata', 'artist=Robin West',
    '-metadata', 'title=Night Ferry', '-metadata', 'asin=b012345678', join(media, 'Ferry.mp3')])
  await rescan(token)
  const [{ id }] = (await query(token)).items
  await enable('Audible')
  await settings({ coverMode: 'replace', coverOrder: ['Audible'] })
  const job = await refresh()
  const [item] = job.proposals.items
  assert.equal(item.sources.audiobookCover, 'Audible')
  assert.equal(calls[0].url.searchParams.get('image_sizes'), '1000')
  const jpeg = await bytes(jobs + '/' + job.id + '/covers/' + id)
  const shape = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', 'pipe:0'], { input: jpeg })
  assert.equal(shape.toString().trim(), '720,720')
  await review(job, id, ['audiobookCover'])
  assert.deepEqual(await bytes('books/' + id + '/cover?kind=audio'), jpeg)
  const { metadataLocks } = await get('books/' + id)
  await patch('books/' + id + '/metadata', { locks: { revision: metadataLocks.revision, fields: { audiobookCover: true } } })
  await refresh()
  assert.equal(calls.length, 2)
})

test('image failures keep partial text matches for review and retry only the missing image', async t => {
  const png = coverImage('blue')
  let offline = true
  const { get, url, token, calls, enable, settings, refresh, finish, post, review, bytes } = await setup(t, () =>
    offline ? new Response('unavailable', { status: 502 }) : image(png))
  const id = await managedEdition(url(), token, 'Guide.epub', epub)
  await enable('AppleBooks')
  await settings({ coverMode: 'missing', reviewBeforeApply: false })
  const job = await refresh()
  assert.equal(job.progress.applied, 0)
  assert.equal(job.recovery.partial, 1)
  assert.deepEqual(job.recovery.items[0].providers, ['Apple Books artwork'])
  assert.deepEqual(job.proposals.items[0].candidate, { applebooksId: '5' })
  offline = false
  const retried = await finish(await post(jobs + '/' + job.id + '/retry', {}, 202))
  assert.equal(calls.length, 3)
  assert.equal(calls[1].url.href, calls[2].url.href)
  assert.equal(retried.proposals.items[0].sources.cover, 'Apple Books')
  await review(retried, id, ['applebooksId'])
  await bytes(jobs + '/' + retried.id + '/covers/' + id, 404)
  assert.equal((await get('books/' + id)).hasCover, false)
})

test('cover URLs are restricted by provider, redirects and excess data are refused, and throttling is honored', async () => {
  for (const value of ['https://example.org/p.png', apple.replace('is1-ssl.', 'is1-ssl.evil.'),
    apple.replace('https:', 'http:'), apple.replace('is1-ssl', 'user@is1-ssl'), apple + '?key=hidden'])
    assert.equal(providerImage('AppleBooks', value), undefined)
  assert.equal(providerImage('GoogleBooks', 'https://books.google.com/books/content?id=wrong', 'id'), undefined)
  assert.equal(providerImage('plugin-x', apple), undefined)
  let calls = 0
  const download = providerArtwork(null, null, async () => {
    calls++
    if (calls === 1) return new Response(null, { status: 302, headers: { location: 'https://example.org' } })
    if (calls === 2) return image(Buffer.alloc(4194305))
    return new Response(null, { status: 429, headers: { 'retry-after': '120' } })
  })
  const run = () => download('AppleBooks', { coverImage: apple }, false, new AbortController().signal, () => {})
  await assert.rejects(run(), /unavailable/)
  await assert.rejects(run(), { status: 413 })
  const now = Date.now()
  for (let i = 0; i < 2; i++) await assert.rejects(run(), error => error.retryAt >= now + 119000)
  assert.equal(calls, 3)
})

test('Open Library artwork needs editor opt-in and an individual refresh, and ambiguous editions stay in review', async t => {
  const jpeg = execFileSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-c:v', 'mjpeg', '-threads', '1',
    '-f', 'image2pipe', 'pipe:1'], { input: coverImage('orange') })
  const { get, url, token, calls, enable, settings, refresh, post, bytes } = await setup(t, target => {
    if (target.hostname === 'openlibrary.org') return Response.json({ docs: [1, 2].map(id => ({
      key: '/works/OL' + id + 'W', title: match.trackName, author_name: [match.artistName], cover_i: id,
    })) })
    return new Response(jpeg, { headers: { 'content-type': 'image/jpeg' } })
  })
  const id = await managedEdition(url(), token, 'Guide.epub', epub)
  await enable('OpenLibrary')
  const enabledFields = Object.fromEntries((await get(policy)).choices.fields.map(key => [key, false]))
  const initial = await settings({ coverMode: 'missing', coverOrder: ['OpenLibrary'], enabledFields,
    allowCoverSearch: false, reviewBeforeApply: false })
  await post(jobs, { bookId: id, revision: initial.revision }, 400)
  const enabled = await settings({ allowCoverSearch: true })
  await post(jobs, { libraryId: 1, revision: enabled.revision }, 400)
  assert.equal(calls.length, 0)
  const job = await refresh({ bookId: id })
  assert.equal(job.progress.applied, 0)
  assert.deepEqual(job.proposals.items[0].reasons, ['tie'])
  assert.equal(calls[1].url.href, 'https://covers.openlibrary.org/b/id/1-L.jpg?default=false')
  await bytes(jobs + '/' + job.id + '/covers/' + id)
})

test('a changed metadata lock during an artwork download prevents any automatic update', async t => {
  const started = Promise.withResolvers()
  const pending = Promise.withResolvers()
  const { get, patch, url, token, enable, settings, refresh } = await setup(t, () => {
    started.resolve()
    return pending.promise
  })
  const id = await managedEdition(url(), token, 'Guide.epub', epub)
  await enable('AppleBooks')
  await settings({ coverMode: 'missing', reviewBeforeApply: false })
  const job = refresh()
  await started.promise
  const path = 'books/' + id
  const { metadataLocks } = await get(path)
  await patch(path + '/metadata', { locks: { revision: metadataLocks.revision, fields: { cover: true } } })
  pending.resolve(image(coverImage('white')))
  assert.equal((await job).progress.failed, 1)
  const book = await get(path)
  assert.equal(book.hasCover, false)
  assert.equal(book.applebooksId, undefined)
})

test('removing the administrator releases pending artwork without applying it', async t => {
  const { url, token, api, get, login, enable, settings, refresh, bytes, data, post } = await setup(t)
  const id = await managedEdition(url(), token, 'Guide.epub', epub)
  await enable('AppleBooks')
  await settings({ coverMode: 'missing' })
  const job = await refresh()
  const path = jobs + '/' + job.id + '/covers/' + id
  await bytes(path)
  const accounts = 'enve/admin/accounts'
  await post(accounts, { username: 'second', admin: true, email: 'second@example.invalid', password, libraryIds: [1] }, 201)
  const other = await login('second')
  const { revision, username, id: user } = (await get(accounts)).accounts.find(account => account.username === 'admin')
  await api(accounts + '/' + user + '/remove', { token: other, method: 'POST', body: { username, revision } })
  const db = new DatabaseSync(join(data, 'native.sqlite'), { readOnly: true })
  try {
    assert.equal(db.prepare('SELECT count(*) n FROM local_refresh_covers').get().n, 0)
  } finally { db.close() }
  await bytes(path, 401)
  assert.equal((await api('books/' + id, { token: other })).hasCover, false)
})

test('losing FFmpeg pauses image lookups without discarding pending previews or blocking text refreshes', async t => {
  const { token, url, enable, settings, get, refresh, bytes, review, calls, start, stop } = await setup(t)
  const id = await managedEdition(url(), token, 'Guide.epub', epub)
  await enable('AppleBooks')
  const saved = await settings({ coverMode: 'missing', coverOrder: ['AppleBooks'] })
  const before = await refresh()
  const path = jobs + '/' + before.id + '/covers/' + id
  const image = await bytes(path)
  await stop()
  await start(null)
  const paused = await get(policy)
  assert.deepEqual(paused.choices.coverProviders, [])
  assert.equal(paused.revision, saved.revision)
  assert.deepEqual(await bytes(path), image)
  const job = await refresh()
  assert.deepEqual(job.proposals.items[0].candidate, { applebooksId: '5' })
  assert.equal(calls.length, 3)
  await review(before, id, ['applebooksId'])
  assert.equal((await get('books/' + id)).applebooksId, '5')
  await settings({ mergeCategories: true })
  await settings({ coverMode: 'replace' }, 400)
  await stop()
  await start()
  const restored = await get(policy)
  assert.deepEqual(restored.settings.coverOrder, ['AppleBooks'])
  assert.equal((await refresh()).proposals.items[0].candidate.cover, 'New artwork')
  const lookup = calls.findLast(call => call.url.hostname === 'itunes.apple.com').url
  assert.equal(lookup.pathname, '/lookup')
  assert.equal(lookup.searchParams.get('id'), '5')
  assert.equal(lookup.searchParams.get('entity'), 'ebook')
})

test('interactive matches isolate the cover by login, recheck the policy and accept only reviewed fields', async t => {
  const f = await setup(t)
  const id = await managedEdition(f.url(), f.token, 'Guide.epub', epub)
  const book = 'books/' + id
  const path = book + '/match'
  const options = { provider: 'AppleBooks', title: 'Coastal Almanac', author: 'Avery Lane' }
  assert.ok((await f.get('enve')).features.includes('book-match-v1'))
  const routes = (await f.get('enve/endpoints')).routes
  for (const action of ['search', 'review', 'apply']) assert.ok(routes.POST.includes('books/{bookId}/match/' + action))
  assert.deepEqual((await f.get(path)).providers, [])
  await f.post(path + '/search', options, 400)
  await f.enable('AppleBooks')
  await f.settings({ coverMode: 'missing', coverOrder: ['AppleBooks'] })
  const { search, items } = await f.post(path + '/search', options)
  assert.equal(items[0].hasCover, true)
  assert.equal(f.calls.length, 1)
  assert.ok(!JSON.stringify(items).includes('mzstatic'))
  const thumbnail = path + '/thumbnail/' + search + '/0'
  await f.bytes(thumbnail, 404, await f.login('admin'))
  await f.bytes(path + '/thumbnail/' + search + '/1', 404)
  const small = await f.bytes(thumbnail)
  assert.deepEqual(await f.bytes(thumbnail), small)
  assert.equal(f.calls.length, 2)
  assert.ok(f.calls[1].url.href.endsWith('/220x220bb.jpg'))
  const review = () => f.post(path + '/review', { search, index: 0 })
  const first = await review()
  assert.deepEqual(first.fields.map(f => f.key), ['applebooksId', 'cover'])
  const cover = path + '/cover/' + first.review
  const other = await f.login('admin')
  await f.bytes(cover, 404, other)
  await f.api(path + '/apply', { method: 'POST', token: other, status: 404, body: { review: first.review, fields: { cover: true } } })
  await f.post(path + '/apply', { review: first.review, fields: { title: 'Not proposed' } }, 400)
  await f.post(path + '/apply', { review: first.review, fields: { cover: 'url' } }, 400)
  const jpeg = await f.bytes(cover)
  const result = await f.post(path + '/apply', { review: first.review, fields: { cover: true } })
  assert.deepEqual(result.updated, ['cover'])
  assert.deepEqual(await f.bytes(book + '/cover'), jpeg)
  assert.equal((await f.get(book)).applebooksId, undefined)
  await f.bytes(cover, 404)
  await f.bytes(thumbnail, 404)
  const next = await f.post(path + '/search', options)
  assert.equal(next.items[0].hasCover, false)
  const another = await f.post(path + '/review', { search: next.search, index: 0 })
  await f.settings({ coverMode: 'off' })
  await f.post(path + '/apply', { review: another.review, fields: { applebooksId: '5' } }, 409)
})
