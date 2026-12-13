import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { library } from '../server.mjs'

async function listen(t, server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve)
        server.closeAllConnections()
      }),
  )
  return 'http://127.0.0.1:' + server.address().port
}

async function setup(t) {
  const environment = { changed: false, denied: false, renew: false, refreshes: 0, pages: [] }
  function book(id) {
    return {
      id,
      libraryId: 7,
      libraryName: 'Local',
      metadata: { authors: ['Lee'], title: 'Volume ' + id, tags: id % 2 ? ['Coast'] : ['Coast', 'History'] },
      primaryFile: {
        bookType: 'EPUB',
        id: id * 2,
        fileName: 'test.epub',
        fileSizeKb: environment.changed ? 2 : 1,
        filePath: '/private/test.epub',
      },
      alternativeFormats: [{ bookType: 'AUDIOBOOK', folderBased: true, id: id * 2 + 1, fileName: 'Audio' }],
    }
  }
  const upstream = await listen(
    t,
    createServer(async (req, res) => {
      const url = new URL(req.url, 'http://local')
      const path = url.pathname.slice(8)
      const send = (value, status = 200) => {
        res.writeHead(status)
        res.end(JSON.stringify(value))
      }
      let input = ''
      for await (const chunk of req) input += chunk
      const body = input ? JSON.parse(input) : {}
      if (path === 'auth/login')
        return body.password === 'test'
          ? send({ accessToken: body.username, refreshToken: 'renew-' + body.username })
          : send({}, 401)
      if (path === 'auth/refresh') {
        environment.refreshes++
        return send({ accessToken: body.refreshToken.slice(6) + '-fresh' })
      }
      const account = req.headers.authorization?.slice(7)
      if (!account || (environment.renew && !account.endsWith('-fresh'))) return send({}, 401)
      const user = account.split('-')[0]
      if (path === 'users/me') return send({ id: user === 'one' ? 1 : 2, username: user })
      if (path === 'auth/logout') return send({})
      if (path === 'books/batch')
        return send(
          environment.denied
            ? []
            : url.searchParams
                .get('ids')
                .split(',')
                .map((id) => book(+id)),
        )
      if (environment.denied) return send({}, 403)
      if (path === 'books/page') {
        const page = +url.searchParams.get('page'),
          size = +url.searchParams.get('size')
        environment.pages.push([page, size])
        if (size > 100) return send({}, 400)
        const tags = url.searchParams.getAll('facet').filter((value) => value.startsWith('+tag:'))
        const visible = Array.from({ length: 413 }, (_, index) => book(index + 1)).filter((book) =>
          tags.every((tag) => book.metadata.tags.includes(tag.slice(5))),
        )
        const content = visible.slice(page * size, (page + 1) * size)
        return send({ page: { number: page, size, totalElements: visible.length }, content })
      }
      if (path === 'books/facets/tag') {
        environment.facets = url.searchParams
        return send({
          facets: [
            {
              metadata: { key: 'tag' },
              links: [
                { value: 'Coast', properties: { numberOfItems: 413 } },
                { value: 'History', properties: { numberOfItems: 206 } },
              ],
            },
          ],
          links: [{ rel: 'next' }],
        })
      }
      if (path === 'books/1') return send(book(1))
      if (path === 'epub/1/info') {
        const href = 'OPS/chapter.xhtml'
        const mediaType = 'application/xhtml+xml'
        return send({
          metadata: {
            'rendition:layout': environment.fixed ? 'pre-paginated' : 'reflowable',
            language: 'en',
          },
          spine: [{ href, mediaType, linear: true }],
          manifest: [{ href, mediaType, size: 1200 }],
        })
      }
      if (path === 'epub/1/file/OPS/chapter.xhtml') {
        res.writeHead(200, { 'Content-Type': 'application/xhtml+xml' })
        return res.end('<html xmlns="http://www.w3.org/1999/xhtml"><body>Sample chapter</body></html>')
      }
      if (path === 'audiobooks/1/info')
        return send({
          bookId: 1,
          bookFileId: 3,
          folderBased: true,
          tracks: [0, 1].map((index) => ({
            index,
            fileName: index + '.mp3',
            durationMs: environment.trackLength ?? 10000,
          })),
        })
      if (path === 'audiobooks/1/stream' && url.searchParams.get('trackIndex') === '1') {
        if (req.headers.range !== 'bytes=2-4') return send({}, 416)
        res.writeHead(206, { 'Content-Range': 'bytes 2-4/8', 'Content-Type': 'audio/mpeg' })
        return res.end('abc')
      }
      return send({}, 404)
    }),
  )
  const root = await listen(t, library({ upstream }))
  async function api(path, body, token, method = body ? 'POST' : 'GET', headers = {}) {
    const response = await fetch(root + '/api/v1/' + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token && { Authorization: 'Bearer ' + token }),
        ...headers,
      },
      body: body && JSON.stringify(body),
    })
    const raw = await response.text()
    return {
      status: response.status,
      headers: response.headers,
      data: raw && response.headers.get('content-type')?.includes('json') ? JSON.parse(raw) : raw,
    }
  }
  const login = async (username = 'one') =>
    (await api('auth/login', { clientKind: 'native', username, password: 'test' })).data
  const first = await login()
  return { environment, api, login, first, token: first.accessToken }
}

const locator = {
  type: 'application/xhtml+xml',
  href: 'OPS/chapter.xhtml',
  locations: { progression: 0.5, fragments: ['para1'] },
}
const time = (seconds) => new Date(Date.now() - seconds * 1000).toISOString()
const write = () => ({ kind: 'text', editedAt: time(30), fileId: 2, percentage: 50, text: { locator } })

test('device rotation, browser isolation, wrong password and concurrent upstream renewal', async (t) => {
  const { api, token, first, environment } = await setup(t)
  assert.equal(
    (await api('auth/login', { username: 'one', password: 'no', clientKind: 'native' })).status,
    401,
  )
  assert.equal((await api('auth/me')).status, 401)
  const response = await api('auth/login', { username: 'one', password: 'test', clientKind: 'browser' })
  const cookie = response.headers.get('set-cookie')
  assert.match(cookie, /HttpOnly; SameSite=Strict/)
  assert.equal(response.data.accessToken, undefined)
  assert.equal(
    (await api('auth/logout', {}, null, 'POST', { cookie, Origin: 'https://other.invalid' })).status,
    403,
  )
  const rotated = (await api('auth/refresh', { refreshToken: first.refreshToken })).data
  assert.equal((await api('auth/refresh', { refreshToken: first.refreshToken })).status, 401)
  assert.equal((await api('auth/me', null, token)).status, 401)
  environment.renew = true
  const results = await Promise.all([1, 2, 3].map(() => api('auth/me', null, rotated.accessToken)))
  assert.ok(results.every((r) => r.status === 200))
  assert.equal(environment.refreshes, 1)
  await api('auth/logout', { refreshToken: rotated.refreshToken })
  assert.equal((await api('auth/me', null, rotated.accessToken)).status, 401)
  assert.equal((await api('auth/me', null, null, 'GET', { cookie })).status, 200)
})

test('large pages respect upstream limits without duplicates or private paths', async (t) => {
  const { api, token, environment } = await setup(t)
  const load = async (page, size) =>
    (await api('libraries/7/books', { pagination: { page, size } }, token)).data
  const a = await load(0, 200),
    b = await load(1, 200),
    c = await load(2, 200)
  assert.deepEqual(
    [...a.items, ...b.items, ...c.items].map((book) => book.id),
    Array.from({ length: 413 }, (_, i) => i + 1),
  )
  assert.equal((await load(1, 167)).items[0].id, 168)
  assert.ok(environment.pages.every(([, n]) => n <= 100))
  assert.ok(!JSON.stringify(a).includes('/private/'))
  const hit = (await api('search?q=coast', null, token)).data.books.items[0]
  assert.equal(hit.matchedField, 'tag')
  assert.deepEqual(hit.item.formats, ['epub', 'mp3'])
})

test('locator validation, independent timestamps, user scoping, edition change and reset', async (t) => {
  const { api, token, login, environment } = await setup(t)
  const send = async (value) => api('reading-progress', { writes: [value] }, token, 'PUT')
  await api('books/1', null, token)
  for (const href of ['../chapter', '%2e%2e/test', 'https://external', '/file', 'path#fragment']) {
    assert.equal((await send({ ...write(), text: { locator: { ...locator, href } } })).status, 400)
  }
  assert.equal((await send({ ...write(), text: { page: 1, locator } })).status, 400)
  assert.equal((await send(write())).data.results[0].status, 'saved')
  const narration = {
    ...write(),
    kind: 'narration',
    percentage: 23,
    editedAt: time(80),
    narration: { seconds: 15, fragment: 'OPS/chapter.xhtml#para1', sectionIndex: 0 },
  }
  const state = (await send(narration)).data.results[0].progress
  assert.equal(state.narration.percentage, 23)
  assert.equal(state.percentage, 50)
  assert.deepEqual(state.text.locator, locator)
  assert.equal((await send({ ...write(), editedAt: time(50) })).data.results[0].status, 'superseded')
  const other = (await login('two')).accessToken
  assert.equal((await api('reading-progress?bookId=1', null, other)).data.items[0].percentage, 0)
  const read = async () => (await api('enve/hearth', null, token)).data.currentlyReading
  assert.equal((await read()).books[0].readFileId, 2)
  assert.equal((await api('books/files/2/download', null, token)).status, 403)
  environment.changed = true
  assert.equal((await read()).books.length, 0)
  assert.equal((await send(write())).status, 412)
  environment.changed = false
  assert.equal((await api('reading-progress/2', null, token, 'DELETE')).status, 204)
  assert.equal((await send(write())).data.results[0].status, 'superseded')
  assert.equal((await read()).resets[0].kind, 'text')
  environment.denied = true
  assert.equal((await api('books/files/2/download', null, token)).status, 404)
  assert.deepEqual((await read()).resets, [])
})

test('multi-track streams, retries, revision conflicts and listening reset', async (t) => {
  const { api, token, environment } = await setup(t)
  const root = 'audiobooks/1/'
  const path = root + 'playback-state'
  const media = (await api(root + 'manifest', null, token)).data
  const assetId = media.assets[1].assetId
  const url = root + 'assets/' + assetId + '/content'
  const bytes = await api(url, null, token, 'GET', { Range: 'bytes=2-4' })
  assert.equal(bytes.status, 206)
  assert.equal(bytes.headers.get('content-range'), 'bytes 2-4/8')
  assert.equal(bytes.data, 'abc')
  assert.equal((await api(url, null, token, 'GET', { Range: 'bytes=99-' })).status, 416)
  const send = (data) => api(path, data, token, 'PUT')
  const data = {
    assetId,
    manifestRevision: media.revision,
    baseRevision: 0,
    capturedAt: time(5),
    operationId: crypto.randomUUID(),
    positionMs: 5000,
  }
  const saved = (await send(data)).data
  assert.equal(saved.globalPositionMs, 15000)
  assert.equal(saved.percentage, 75)
  assert.deepEqual((await send(data)).data, saved)
  assert.equal((await send({ ...data, positionMs: 4000 })).status, 409)
  assert.equal((await send({ ...data, operationId: crypto.randomUUID() })).status, 409)
  environment.trackLength = 11000
  assert.equal((await send(data)).status, 412)
  environment.trackLength = 10000
  assert.equal((await api(path, null, token, 'DELETE')).status, 204)
  assert.ok((await api(path, null, token)).headers.get('x-enve-playback-reset-at'))
  assert.equal((await send(data)).data.errorCode, 'PLAYBACK_RESET')
})

test('marks are scoped and duplicate session reports count once', async (t) => {
  const { api, token, login } = await setup(t)
  const path = 'books/1/bookmarks'
  const item = { bookFileId: 2, locator, title: 'Remember', note: 'private' }
  const first = await api(path, item, token)
  assert.equal(first.status, 200)
  await api(path + '/' + first.data.id, { title: 'Edited' }, token, 'PATCH')
  assert.equal((await api(path, item, token)).data.title, 'Edited')
  const other = (await login('two')).accessToken
  assert.deepEqual((await api(path, null, other)).data, [])
  assert.equal((await api(path + '/' + first.data.id, null, other, 'DELETE')).status, 404)
  const session = { sessionId: 'reader-1', startedAt: time(90), endedAt: time(5), sessionType: 'read' }
  for (const durationSeconds of [20, 70, 20])
    assert.equal((await api('books/files/2/sessions', { ...session, durationSeconds }, token)).status, 204)
  const history = (await api('books/1/sessions?page=1', null, token)).data
  assert.equal(history.total, 1)
  assert.equal(history.items[0].durationSeconds, 70)
})

test('quote-only Readium highlights stay private and scoped to the current edition', async (t) => {
  const { api, token, login, environment } = await setup(t)
  const path = 'books/1/annotations'
  const list = path + '?readerFileId=2'
  const { href, type } = locator
  const excerpt = { highlight: 'Sample chapter', before: 'A ', after: ' opens here.' }
  const body = { bookFileId: 2, text: excerpt.highlight, style: 'highlight', color: '#F5921A' }
  const progress = async () => (await api('reading-progress?bookId=1', null, token)).data
  const originalProgress = await progress()
  assert.equal((await api(path, { ...body, locator: { href, type } }, token)).status, 400)
  const saved = await api(path, { ...body, locator: { href, type, text: excerpt } }, token)
  assert.equal(saved.status, 200)
  assert.deepEqual(saved.data.locator, { href, type, locations: {}, text: excerpt })
  assert.deepEqual((await api(list, null, token)).data, [saved.data])
  assert.deepEqual(await progress(), originalProgress)
  const other = (await login('two')).accessToken
  assert.deepEqual((await api(list, null, other)).data, [])
  assert.equal(
    (await api(path + '/' + saved.data.id, { note: 'Another account' }, other, 'PATCH')).status,
    404,
  )
  environment.changed = true
  assert.deepEqual((await api(list, null, token)).data, [])
})

test('one-time club invite, host controls, restricted reads and spoiler checkpoints', async (t) => {
  const { api, token, login, environment } = await setup(t)
  const guest = (await login('two')).accessToken
  const { id } = (await api('clubs', { name: 'Readers' }, token)).data
  const path = 'clubs/' + id
  const action = (key, body, who = token) => api(path + '/' + key, body, who)
  const room = async () => (await api(path, null, guest)).data
  assert.equal((await api(path, null, guest)).status, 404)
  const invite = (await action('invite', {})).data
  assert.equal((await api('clubs/join', invite, guest)).status, 200)
  assert.equal((await api('clubs/join', invite, guest)).status, 404)
  await action('nominate', { bookId: 1 })
  const pickId = (await room()).ballot[0].id
  await action('vote', { pickId }, guest)
  assert.equal((await room()).ballot[0].votes, 1)
  assert.equal((await action('start', { pickId }, guest)).status, 403)
  await action('start', { pickId })
  await action('checkpoint', { pickId, checkpoint: 50 })
  await action('discuss', { pickId, checkpoint: 50, body: 'Secret' })
  assert.deepEqual((await room()).current.posts, [])
  await action('checkpoint', { pickId, checkpoint: 50 }, guest)
  assert.equal((await room()).current.posts[0].body, 'Secret')
  await action('meeting', { pickId, checkpoint: 75, startsAt: time(-3600) })
  const meetingId = (await room()).current.meeting.id
  await action('attend', { pickId, meetingId, attending: true }, guest)
  assert.equal((await room()).current.meeting.going, 1)
  environment.denied = true
  assert.equal((await room()).current, null)
  assert.equal((await room()).restricted, true)
  assert.deepEqual((await api('clubs/agenda', null, guest)).data, [])
  environment.denied = false
  await action('finish', { pickId })
  assert.equal((await api(path + '/archive', null, guest)).data.picks[0].id, pickId)
})

test('public discovery exposes the supported mobile routes without returning account data', async (t) => {
  const { api } = await setup(t)
  const identity = (await api('enve')).data
  assert.equal(identity.product, 'Enve Library')
  assert.ok(identity.features.includes('player-api-v1'))
  const { routes, basePath, limits } = (await api('enve/endpoints')).data
  assert.equal(basePath, 'api/v1/')
  assert.equal(limits.positionBatch, 50)
  assert.ok(routes.GET.includes('enve/hearth'))
  assert.ok(routes.POST.includes('clubs/{clubId}/discuss'))
  assert.ok(routes.PUT.includes('audiobooks/{bookId}/playback-state'))
  assert.equal((await api('enve/hearth')).status, 401)
  for (const paths of Object.values(routes)) assert.equal(new Set(paths).size, paths.length)
})

test('Up next preserves order and private notes reject stale edits', async (t) => {
  const { api, token, login, environment } = await setup(t)
  const other = (await login('two')).accessToken
  const queue = async (who) => (await api('enve/queue', null, who)).data.books.map((b) => b.id)
  const add = (id) => api('enve/queue/' + id, null, token, 'PUT')
  for (const id of [2, 1, 2]) assert.equal((await add(id)).status, 204)
  assert.deepEqual(await queue(token), [2, 1])
  assert.deepEqual(await queue(other), [])
  assert.equal((await api('enve/queue/1/order', { beforeBookId: 2 }, token, 'PUT')).status, 204)
  assert.deepEqual(await queue(token), [1, 2])
  assert.equal((await api('enve/queue/1', null, token, 'DELETE')).status, 204)
  assert.deepEqual(await queue(token), [2])
  const edit = (note, revision) => api('books/1/personal-note', { note, revision }, token, 'PATCH')
  assert.equal((await edit('draft', 0)).data.revision, 1)
  assert.equal((await edit('old phone', 0)).status, 409)
  assert.deepEqual((await api('enve/notebook', null, other)).data.books, [])
  assert.equal((await api('enve/notebook', null, token)).data.books[0].note, 'draft')
  environment.denied = true
  assert.deepEqual(await queue(token), [])
  assert.deepEqual((await api('enve/notebook', null, token)).data.books, [])
})

test('the listening week counts real elapsed seconds once per session', async (t) => {
  const { api, token } = await setup(t)
  await api('books/1', null, token)
  const session = {
    sessionId: 'audio',
    startedAt: time(65),
    endedAt: time(1),
    sessionType: 'listen',
    durationSeconds: 60,
  }
  for (let i = 0; i < 2; i++) assert.equal((await api('books/files/3/sessions', session, token)).status, 204)
  const { days } = (await api('enve/listening-week?offsetMinutes=480', null, token)).data
  assert.equal(days.length, 7)
  assert.equal(
    days.reduce((sum, day) => sum + day.seconds, 0),
    60,
  )
})

test('EPUB reading follows library access and rejects stale editions', async (t) => {
  const { api, token, environment } = await setup(t)
  await api('books/1', null, token)
  const path = 'books/1/files/2/epub'
  assert.equal((await api(path)).status, 401)
  const result = await api(path, null, token)
  assert.equal(result.status, 200)
  const { version, layout, readingOrder } = result.data
  assert.equal(layout, 'reflowable')
  assert.deepEqual(readingOrder, [{ href: 'OPS/chapter.xhtml', type: 'application/xhtml+xml', bytes: 1200 }])
  const chapter = path + '/' + version + '/OPS/chapter.xhtml'
  const resource = await api(chapter, null, token)
  assert.equal(resource.status, 200)
  assert.match(resource.data, /Sample chapter/)
  assert.match(resource.headers.get('content-security-policy'), /default-src 'none'; sandbox/)
  assert.equal((await api(path + '/' + '0'.repeat(64) + '/OPS/chapter.xhtml', null, token)).status, 412)
  assert.equal((await api(path + '/' + version + '/OPS%2Fchapter.xhtml', null, token)).status, 404)
  environment.fixed = true
  assert.equal((await api(path, null, token)).data.layout, 'fixed')
  environment.denied = true
  assert.equal((await api(chapter, null, token)).status, 404)
})

test('smart shelves combine tags in the catalog and remain private across sessions', async (t) => {
  const { api, token, login, environment } = await setup(t)
  const distinct = (await login('two')).accessToken
  const suggestions = (await api('books/tags?tags=History&search=coa&format=EPUB&library=7', null, token))
    .data
  assert.deepEqual(suggestions, { items: [{ name: 'Coast', bookCount: 413 }], hasMore: true })
  assert.deepEqual(environment.facets.getAll('facet'), ['library:7', 'file_type:EPUB', '+tag:History'])
  assert.equal(environment.facets.get('search'), 'coa')
  const invalid = await api('smart-scopes', { name: 'Empty', rules: {} }, token)
  assert.equal(invalid.status, 400)
  const shelf = (
    await api('smart-scopes', { name: 'On the coast', rules: { tags: ['Coast', 'History'] } }, token)
  ).data
  const path = 'smart-scopes/' + shelf.id
  assert.deepEqual((await api('smart-scopes', null, distinct)).data, [])
  assert.equal((await api(path, null, distinct)).status, 404)
  const page = await api(path + '/books/query', { pagination: { page: 0, size: 150 } }, token)
  assert.equal(page.data.total, 206)
  assert.equal(page.data.items.length, 150)
  assert.ok(page.data.items.every((book) => book.tags.includes('History')))
  assert.equal((await api(path, { revision: 0, name: 'Other' }, token, 'PATCH')).status, 400)
  const renamed = await api(path, { revision: 1, name: 'Coastal history' }, token, 'PATCH')
  assert.equal(renamed.data.revision, 2)
  assert.equal((await api(path, { revision: 1, name: 'Outdated' }, token, 'PATCH')).status, 409)
  assert.equal((await api(path, null, distinct, 'DELETE')).status, 404)
  assert.equal((await api(path, null, token, 'DELETE')).status, 204)
  assert.deepEqual((await api('smart-scopes', null, token)).data, [])
})

test('reading status and rating stay private and update independently of position', async (t) => {
  const { api, token, login, environment } = await setup(t)
  const other = (await login('two')).accessToken
  const path = 'books/1'
  await api(path, null, token)
  await api('reading-progress', { writes: [write()] }, token, 'PUT')
  assert.equal((await api(path + '/status', { status: 'reading' }, token, 'PATCH')).status, 204)
  assert.equal((await api(path + '/personal-rating', { rating: 4.5 }, token, 'PATCH')).status, 204)
  const detail = (await api(path, null, token)).data
  assert.equal(detail.rating, 4.5)
  assert.equal(detail.readStatus.status, 'reading')
  const cards = await api('books/query', { pagination: { page: 0, size: 10 } }, token)
  assert.equal(cards.data.items[0].readStatus.status, 'reading')
  assert.equal(cards.data.items[0].rating, 4.5)
  assert.equal((await api(path, null, other)).data.readStatus, undefined)
  assert.equal((await api(path, null, other)).data.rating, undefined)
  assert.equal((await api(path + '/personal-rating', { rating: null }, token, 'PATCH')).status, 204)
  assert.equal((await api(path, null, token)).data.rating, null)
  assert.equal((await api(path, null, token)).data.readStatus.status, 'reading')
  assert.equal((await api('reading-progress?fileId=2', null, token)).data.items[0].percentage, 50)
  environment.denied = true
  assert.equal((await api(path + '/personal-rating', { rating: 3 }, token, 'PATCH')).status, 403)
})
