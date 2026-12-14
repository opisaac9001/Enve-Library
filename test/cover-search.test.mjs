import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import test from 'node:test'
import { fixture, managedEdition, password, epub } from './standalone-fixture.mjs'

const admin = 'enve/admin/metadata'
const library = admin + '/libraries/1'
const art = { skip: spawnSync('ffmpeg', ['-version']).status !== 0 }
const work = { key: '/works/OL12W', title: 'Coastal Almanac', cover_i: 258027, author_name: ['Avery Lane'], first_publish_year: 1923 }
const query = { query: work.title, author: work.author_name[0] }
const picture = () => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:size=720x1000',
  '-frames:v', '1', '-c:v', 'mjpeg', '-threads', '1', '-f', 'image2pipe', 'pipe:1'])
const image = bytes => new Response(bytes, { headers: { 'Content-Type': 'image/jpeg' } })
const redirect = location => new Response(null, { status: 302, headers: { location } })

async function setup(t, respond) {
  const { api, url, start, login } = await fixture(t)
  const requests = []
  async function metadataFetch(address, init) {
    const target = new URL(address)
    requests.push({ target, init })
    return respond(target)
  }
  await start({ username: 'admin', password, metadataFetch }, undefined, { coverEncoder: 'ffmpeg' })
  const token = await login('admin')
  const id = await managedEdition(url(), token, 'Sea.epub', epub)
  const path = 'books/' + id
  const book = () => api(path, { token })
  const provider = async enabled => api(admin + '/providers', { token, method: 'PATCH',
    body: { revision: (await api(admin, { token })).revision, id: 'OpenLibrary', enabled } })
  const allow = async allowCoverSearch => api(library, { token, method: 'PATCH',
    body: { revision: (await api(library, { token })).revision, allowCoverSearch } })
  const post = (action, body, status = 200, user = token, target = path) =>
    api(target + '/cover/' + action, { token: user, method: 'POST', status, body })
  const account = async (username, permissions) => {
    await api('enve/admin/accounts', { token, method: 'POST', status: 201,
      body: { username, name: username, email: username + '@example.invalid', password, libraryIds: [1], permissions } })
    return login(username)
  }
  return { api, token, book, provider, allow, post, account, requests, url, path }
}

test('cover discovery is opt-in, scoped to the library, account and edition, and only sends requested terms', async t => {
  const { api, book, provider, allow, post, account, requests, token, url } = await setup(t, target => {
    if (target.pathname === '/works/OL12W.json') return Response.json({ key: work.key, covers: [258027, 1, 2, 2, -1, '3', null] })
    return Response.json({ docs: [work, work, null, { ...work, key: '/books/OL123M' }, { ...work, cover_i: -1 }] })
  })
  assert.ok((await api('enve')).features.includes('cover-search-v1'))
  const editor = await account('editor', { canEditMetadata: true })
  const reader = await account('viewer', {})
  const other = await managedEdition(url(), token, 'Other.pdf', '%PDF-1.7\nOther')
  assert.equal((await book()).coverArt.searchProviders, undefined)
  await post('search', query, 403)
  await provider(true)
  assert.deepEqual((await book()).coverArt.searchProviders, ['OpenLibrary'])
  await post('search', query, 403, reader)
  await post('search', query, 404, editor, 'books/9900')
  await post('search', { query: ' ' }, 400)
  await post('search', { ...query, url: 'https://example.invalid/' }, 400)
  await allow(false)
  await post('search', query, 403, editor)
  assert.equal(requests.length, 0)
  await allow(true)
  const { items } = await post('search', query, 200, editor)
  assert.equal(items.length, 1)
  const [{ key }] = items
  assert.deepEqual(items[0], { title: work.title, authors: work.author_name, year: 1923, workId: 'OL12W', key })
  assert.equal(requests[0].target.searchParams.get('title'), query.query)
  assert.equal(requests[0].target.searchParams.get('author'), query.author)
  assert.equal(requests[0].init.credentials, 'omit')
  assert.deepEqual(Object.keys(requests[0].init.headers).sort(), ['accept', 'user-agent'])
  await post('preview', { key }, 410)
  await post('preview', { key }, 410, editor, 'books/' + other)
  await post('search', { work: key }, 410)
  await post('preview', { key, thumbnail: 'false' }, 400, editor)
  assert.equal(requests.length, 1)
  const more = await post('search', { work: key }, 200, editor)
  assert.equal(more.items.length, 2)
  assert.equal(requests.length, 2)
  await allow(false)
  await post('preview', { key }, 403, editor)
  await allow(true)
  await provider(false)
  await post('search', { work: key }, 403, editor)
  assert.equal(requests.length, 2)
})

test('Open Library artwork follows archive redirects, caches thumbnails and leaves saving to the editor', art, async t => {
  const jpeg = picture()
  const { post, provider, requests, book, token, path, url } = await setup(t, target => {
    if (target.hostname === 'openlibrary.org') return Response.json({ docs: [{
      ...work, cover_i: 14, editions: { docs: [{ title: 'Special edition', publish_date: ['1995'], cover_i: 258027 }] },
    }] })
    const size = target.href.includes('-M.') ? 'M' : 'L'
    if (target.hostname === 'covers.openlibrary.org')
      return redirect('https://archive.org/download/olcovers25/olcovers25-' + size + '.zip/258027-' + size + '.jpg')
    if (target.hostname === 'archive.org')
      return redirect('https://ia601604.us.archive.org/view_archive.php?archive=/29/items/olcovers25/olcovers25-' + size + '.zip&file=258027-' + size + '.jpg')
    return image(jpeg)
  })
  await provider(true)
  const revision = (await book()).coverArt.revision
  const { items: [{ key, title, year }] } = await post('search', { query: '0-306-40615-2', author: 'Unused' })
  assert.equal(title, 'Special edition')
  assert.equal(year, 1995)
  assert.equal(requests[0].target.searchParams.get('isbn'), '9780306406157')
  assert.equal(requests[0].target.searchParams.has('author'), false)
  const thumbnail = await post('preview', { key, thumbnail: true })
  assert.deepEqual(await post('preview', { key, thumbnail: true }), thumbnail)
  assert.equal(requests.length, 4)
  assert.equal(requests[1].target.pathname, '/b/id/258027-M.jpg')
  const full = await post('preview', { key })
  assert.ok(full.jpeg.length > thumbnail.jpeg.length)
  assert.equal(requests.length, 7)
  for (const { init } of requests.slice(1)) {
    assert.equal(init.redirect, 'manual')
    assert.equal(init.credentials, 'omit')
  }
  assert.equal((await book()).coverArt.revision, revision)
  const save = await fetch(url() + path + '/cover', { method: 'PUT',
    headers: { Authorization: 'Bearer ' + token, 'If-Match': '"' + revision + '"' }, body: Buffer.from(full.jpeg, 'base64') })
  assert.equal(save.status, 200)
  assert.equal((await book()).coverArt.custom, true)
  await post('preview', { key }, 410)
})

test('cover search rejects a redirect outside the image service and rechecks a revoked policy mid-request', async t => {
  const { provider, post, requests, allow } = await setup(t, async target => {
    if (target.hostname === 'openlibrary.org') return Response.json({ docs: [work] })
    if (target.pathname.endsWith('-M.jpg')) return redirect('https://example.invalid/external')
    await allow(false)
    return redirect('https://archive.org/download/olcovers25/olcovers25-L.zip/258027-L.jpg')
  })
  await provider(true)
  const { items: [{ key }] } = await post('search', query)
  await post('preview', { key, thumbnail: true }, 502)
  assert.equal(requests.length, 2)
  await post('preview', { key }, 403)
  assert.equal(requests.length, 3)
})

test('missing or malformed provider data is isolated and provider backoff is shared between editors', async t => {
  const { provider, post, requests, account } = await setup(t, target => {
    if (target.searchParams.get('title') === 'Missing') return Response.json({ docs: [] })
    if (target.searchParams.get('title') === 'Unavailable') return new Response(null, { status: 429 })
    return new Response('no json')
  })
  await provider(true)
  const editor = await account('second', { canEditMetadata: true })
  assert.deepEqual(await post('search', { query: 'Missing' }), { items: [], more: false })
  await post('search', query, 502)
  await post('search', { query: 'Unavailable' }, 502)
  await post('search', query, 429, editor)
  assert.equal(requests.length, 3)
})

test('alternative covers page through one work and both kinds of result expire', async t => {
  const { provider, post, requests } = await setup(t, url => url.pathname === '/search.json'
    ? Response.json({ docs: [work] })
    : Response.json({ key: work.key, title: work.title, covers: Array.from({ length: 12 }, (_, i) => i + 1) }))
  await provider(true)
  const { items: [{ key }] } = await post('search', query)
  const page = await post('search', { work: key })
  assert.equal(page.items.length, 8)
  assert.ok(page.more)
  const last = await post('search', { work: key, offset: 8 })
  assert.equal(last.items.length, 4)
  assert.equal(last.more, false)
  await post('search', { work: key, offset: -1 }, 400)
  assert.equal(requests.length, 2)
  const later = Date.now() + 16 * 60 * 1000
  t.mock.method(Date, 'now', () => later)
  await post('preview', { key: last.items[0].key }, 410)
  await post('search', { work: key }, 410)
  assert.equal(requests.length, 2)
})

test('changing pages can load new thumbnails while the old response is finishing', art, async t => {
  const jpeg = picture()
  const waiting = Promise.withResolvers()
  const started = Promise.withResolvers()
  const { provider, post } = await setup(t, async url => {
    if (url.hostname === 'openlibrary.org') return Response.json({ docs: [work, { ...work, cover_i: 14 }] })
    if (url.pathname.endsWith('/258027-M.jpg')) {
      started.resolve()
      await waiting.promise
    }
    return image(jpeg)
  })
  await provider(true)
  const { items } = await post('search', query)
  const preview = item => post('preview', { key: item.key, thumbnail: true })
  const first = preview(items[0])
  try {
    await started.promise
    assert.ok((await preview(items[1])).jpeg)
  } finally {
    waiting.resolve()
    await first
  }
})
