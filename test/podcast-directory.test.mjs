import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import test from 'node:test'
import { fixture, password } from './standalone-fixture.mjs'

const root = 'enve/podcasts'
const query = { term: 'Coast & Sea', country: 'ca' }
const results = Array.from({ length: 8 }, (_, i) => ({
  kind: 'podcast', feedUrl: 'https://shows.example.org/' + i + '?private=secret',
  collectionName: 'Show ' + i, artistName: 'Station', primaryGenreName: 'News', trackCount: 9,
  collectionExplicitness: i ? 'notExplicit' : 'explicit', releaseDate: '2026-01-01T00:00:00Z',
}))
const xml = '<rss><channel><title>Live Coast</title><description>From the publisher</description>' +
  Array.from({ length: 8 }, (_, i) => '<item><title>Story ' + i + '</title><pubDate>2025-01-0' +
    (i + 1) + 'T00:00:00Z</pubDate><enclosure url="/' + i + '.mp3?key=private" type="audio/mpeg"/></item>').join('') +
  '</channel></rss>'

async function setup(t, options = {}) {
  const f = await fixture(t)
  const calls = [], feeds = []
  let time = Date.now()
  await f.start({ username: 'admin', password }, undefined, { podcastOptions: {
    now: () => time,
    async searchFetch(url, init) {
      calls.push({ url: new URL(url), init })
      return options.search ? options.search() : Response.json({ results })
    },
    async openFeed(url) {
      feeds.push(url)
      if (options.beforeFeed) await options.beforeFeed()
      const response = Readable.from([Buffer.from(options.xml ?? xml)])
      return { url: new URL(url), response: Object.assign(response, { statusCode: 200, headers: {} }) }
    },
  } })
  const token = await f.login('admin')
  const post = (path, body, status = 200, as = token) => f.api(root + path, { method: 'POST', token: as, body, status })
  const reader = async (username, canDownload) => {
    await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
      username, email: username + '@example.invalid', password, permissions: { canDownload }, libraryIds: [1],
    } })
    return f.login(username)
  }
  return { ...f, calls, feeds, token, reader, post, advance: ms => { time += ms } }
}

test('the directory pages results by region and previews publisher episodes before a private subscription', async t => {
  const { token, api, post, calls, feeds } = await setup(t)
  assert.ok((await api('enve')).features.includes('podcast-discovery-v1'))
  const { routes } = await api('enve/endpoints')
  for (const name of ['/search', '/preview']) assert.ok(routes.POST.includes(root + name))
  const page = await post('/search', query)
  assert.deepEqual([page.page, page.total, page.pageSize, page.items.length], [1, 8, 6, 6])
  assert.equal(page.items[0].explicit, true)
  assert.equal(page.items[1].explicit, false)
  assert.equal(page.items[0].episodes, 9)
  assert.equal(page.items[0].showId, undefined)
  assert.equal((await post('/search', { ...query, page: 2 })).items[0].title, 'Show 6')
  assert.equal(calls.length, 1)
  const { url, init } = calls[0]
  assert.equal(url.origin + url.pathname, 'https://itunes.apple.com/search')
  assert.deepEqual(Object.fromEntries(url.searchParams), { term: query.term, country: 'CA', entity: 'podcast', media: 'podcast', limit: '30' })
  assert.equal(init.redirect, 'error')
  assert.equal(init.credentials, 'omit')
  assert.deepEqual(init.headers, { Accept: 'application/json' })
  assert.equal(feeds.length, 0)
  const { choice } = page.items[0]
  const preview = await post('/preview', { choice })
  assert.equal(preview.title, 'Live Coast')
  assert.equal(preview.total, 8)
  assert.equal(preview.episodes.length, 5)
  assert.equal(preview.episodes[0].title, 'Story 7')
  assert.equal((await api(root, { token })).items.length, 0)
  await post('', { choice, url: 'https://other.example.org' }, 400)
  const show = await post('', { choice })
  assert.equal(show.total, 8)
  assert.equal((await post('', { choice })).id, show.id)
  assert.equal((await post('/search', query)).items[0].showId, show.id)
  assert.equal((await post('/preview', { choice })).showId, show.id)
  const episodes = await api(root + '/' + show.id + '/episodes', { token })
  assert.equal(episodes.total, 8)
  assert.doesNotMatch(JSON.stringify([page, preview, show, episodes]), /secret|private=|key=private|shows\.example/)
  assert.deepEqual(feeds, Array(3).fill(results[0].feedUrl))
  await api(root + '/' + show.id, { token, method: 'DELETE', status: 204 })
  assert.equal((await post('/search', query)).items[0].showId, undefined)
  await post('/search', { ...query, country: 'AU' })
  assert.equal(calls.length, 2)
})

test('directory choices expire and cannot be reused by another account or reveal another reader’s subscriptions', async t => {
  const { post, feeds, calls, reader, advance } = await setup(t)
  const other = await reader('second', true)
  const restricted = await reader('restricted', false)
  const { choice } = (await post('/search', query)).items[0]
  await post('/search', query, 403, restricted)
  await post('/preview', { choice }, 403, restricted)
  await post('', { choice }, 403, restricted)
  assert.equal(calls.length, 1)
  for (const path of ['/preview', '']) await post(path, { choice }, 404, other)
  assert.equal(feeds.length, 0)
  await post('', { choice })
  const [match] = (await post('/search', query, 200, other)).items
  assert.notEqual(match.choice, choice)
  assert.equal(match.showId, undefined)
  advance(600000)
  await post('/preview', { choice }, 404)
  await post('', { choice }, 404)
  assert.notEqual((await post('/search', query)).items[0].choice, choice)
})

test('unusable and duplicate directory entries are filtered before paging and never contact publishers', async t => {
  const entries = [null, {}, { kind: 'song' }, { feedUrl: results[0].feedUrl + '#another' },
    ...['http://example.org', 'https://localhost/', 'https://[::1]/', 'https://10.0.0.1/',
      'https://example.org:8443', 'https://user:password@example.org', 'file:///file', 'broken'].map(feedUrl => ({ feedUrl }))]
  const { post, feeds } = await setup(t, { search: () => Response.json({ results: [
    results[0], ...entries.map(change => change ? { ...results[0], ...change } : null),
  ] }) })
  const page = await post('/search', query)
  assert.equal(page.total, 1)
  assert.equal(feeds.length, 0)
})

test('invalid searches, private URLs and throttling do not reach the directory', async t => {
  const { post, calls, advance } = await setup(t)
  for (const invalid of [{ term: 'a' }, { term: 'https://example.org/rss?key=private' }, { term: 'a'.repeat(121) },
    { term: 'feed.example.org/rss?key=private' }, { term: 'example.org/rss/private' }, { country: 'USA' }, { page: 0 }, { page: 6 }, { page: '2' }])
    await post('/search', { ...query, ...invalid }, 400)
  assert.equal(calls.length, 0)
  for (let n = 0; n < 8; n++) await post('/search', { term: 'Show ' + n })
  await post('/search', query, 429)
  await post('/search', { term: 'show 1', page: 2 })
  assert.equal(calls.length, 8)
  advance(60000)
  await post('/search', query)
  assert.equal(calls.length, 9)
})

test('provider failure, oversized results and broken feeds do not create subscriptions', async t => {
  const responses = [new Response(null, { status: 429 }), new Response('broken'), Response.json({ results: {} }),
    new Response(' '.repeat(1024 * 1024 + 1)), Response.json({ results: [] }), Response.json({ results })]
  const { post, api, token } = await setup(t, { search: () => responses.shift(), xml: '<invalid/>' })
  for (const status of [429, 502, 502, 502]) await post('/search', query, status)
  assert.deepEqual((await post('/search', query)).items, [])
  const { choice } = (await post('/search', { term: 'News' })).items[0]
  await post('/preview', { choice }, 422)
  await post('', { choice }, 422)
  assert.deepEqual((await api(root, { token })).items, [])
})

test('signing out during a publisher request prevents a late subscription', async t => {
  const f = await setup(t, { beforeFeed() {
    const db = new DatabaseSync(join(f.data, 'native.sqlite'))
    try { db.exec('DELETE FROM sessions') } finally { db.close() }
  } })
  const { choice } = (await f.post('/search', query)).items[0]
  await f.post('', { choice }, 401)
  assert.equal(f.feeds.length, 1)
  const token = await f.login('admin')
  assert.deepEqual((await f.api(root, { token })).items, [])
})
