import { test } from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { execFileSync, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { library } from '../server.mjs'
import { chapterArchive } from './epub-fixture.mjs'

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

async function setup(t, options = {}) {
  const environment = { changed: false, denied: false, renew: false, refreshes: 0, pages: [] }
  const koboToken = '11111111-1111-4111-8111-111111111111'
  function book(id, user) {
    return {
      id,
      libraryId: 7,
      readStatus: id === 1 && user === 'one' ? environment.upstreamStatus : undefined,
      libraryName: 'Local',
      shelves: environment.koboShelf ? [{ id: 18 }] : [],
      metadata: { authors: ['Lee'], title: 'Volume ' + id, tags: id % 2 ? ['Coast'] : ['Coast', 'History'],
        ...(environment.hosted && { seriesName: id === 1 ? 'Harbor' : 'harbor', seriesNumber: id }),
      },
      primaryFile: {
        bookType: 'EPUB',
        id: id === 1 ? environment.epubFileId ?? 2 : id * 2,
        fileName: 'test.epub',
        fileSizeKb: environment.changed ? 2 : 1,
        filePath: '/private/test.epub',
      },
      alternativeFormats: [
        { bookType: 'AUDIOBOOK', folderBased: true, id: id * 2 + 1, fileName: 'Audio' },
        ...(environment.paged && id === 1 ? [
          { bookType: 'PDF', id: 1001, fileName: 'test.pdf', fileSizeKb: environment.changed ? 2 : 1 },
          { bookType: 'CBX', id: 1002, fileName: 'test.cbz', fileSizeKb: 1 },
        ] : []),
      ],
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
      if (url.pathname === '/api/kobo/' + koboToken + '/v1/initialization' && environment.kobo)
        return send({ Resources: { library_sync: 'https://library.example.net/api/kobo/' + koboToken + '/v1/library/sync' } })
      if (url.pathname === '/api/kobo/' + koboToken + '/v1/library/sync' && environment.kobo) {
        environment.localCursor = req.headers['x-kobo-synctoken']
        environment.localAuthorization = req.headers.authorization
        res.setHeader('x-kobo-synctoken', 'cursor.' + ++environment.pageNumber)
        if (environment.more) res.setHeader('x-kobo-sync', 'continue')
        return send(environment.syncPage ?? [])
      }
      if (url.pathname === '/api/kobo/' + koboToken + '/v1/library/1/metadata' && environment.kobo) {
        return send([{ EntitlementId: '1', RevisionId: '1', CrossRevisionId: '1', DownloadUrls: [
          { Format: 'KEPUB', Size: 1024, Url: 'https://library.example.net/api/kobo/' + koboToken + '/v1/books/1/download' },
        ] }])
      }
      if (url.pathname === '/api/kobo/' + koboToken + '/v1/books/1/download' && environment.kobo) {
        if (environment.conversionFailed) return send({}, 500)
        res.writeHead(req.headers.range ? 206 : 200, {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="volume.kepub.epub"',
        })
        return res.end(environment.converted ?? 'KEPUB')
      }
      if (url.pathname === '/api/kobo/' + koboToken + '/v1/library/1/state' && environment.kobo) {
        if (req.method === 'PUT') {
          const [next] = body.ReadingStates
          if (environment.deriveKoboStatus)
            environment.upstreamStatus = next.CurrentBookmark.ProgressPercent >= 99 ? 'READ' : 'READING'
          const prior = environment.koboState.at(0)
          if (!prior || Date.parse(next.CurrentBookmark.LastModified) > Date.parse(prior.CurrentBookmark.LastModified))
            environment.koboState = [next]
          return send({ RequestResult: 'Success' })
        }
        return send(environment.koboState)
      }
      if (path === 'auth/login')
        return body.password === 'test'
          ? send({ accessToken: body.username, refreshToken: 'renew-' + body.username })
          : send({}, 401)
      if (path === 'public-settings') return send({
        oidcEnabled: true,
        oidcProviderDetails: { clientId: 'enve-client', scopes: 'profile' },
      })
      if (path === 'auth/oidc/state') return send({ state: crypto.randomUUID() })
      if (path === 'auth/oidc/callback') {
        environment.sso = { origin: req.headers.origin, redirectUri: body.redirectUri }
        if (body.code !== 'fixture-code') return send({}, 401)
        return send({ accessToken: 'one', refreshToken: 'upstream-sso-refresh' })
      }
      if (path === 'auth/refresh') {
        environment.refreshes++
        return send({ accessToken: body.refreshToken.slice(6) + '-fresh' })
      }
      const account = req.headers.authorization?.slice(7)
      if (!account || (environment.renew && !account.endsWith('-fresh'))) return send({}, 401)
      const user = account.split('-')[0]
      if (path === 'users/me') return send({
        id: user === 'one' ? 1 : 2, username: user,
        permissions: {
          admin: !!environment.siteAdmin, canAccessOpds: !!environment.opds,
          canManageLibrary: !!environment.admin, canEditMetadata: !!environment.admin,
          canBulkEditMetadata: !!environment.bulk,
          canAccessBookdrop: !!environment.bookdrop,
          canAccessTaskManager: !!environment.tasks,
          canSyncKoReader: !!environment.koreader && user === 'one',
          demoUser: !!environment.demo, canSyncKobo: !!environment.kobo && user === 'one',
          canDownload: !!environment.download || (!!environment.kobo && user === 'one'),
        },
      })
      if (path === 'auth/logout') return send({})
      if (path === 'books/batch')
        return send(
          environment.denied
            ? []
            : url.searchParams
                .get('ids')
                .split(',')
                .filter((id) => !environment.hiddenIds?.includes(+id))
                .map((id) => book(+id, user)),
        )
      if (environment.denied) return send({}, 403)
      if (path === 'books/ids') {
        environment.lastQuery = url.searchParams
        return send((environment.matches ?? Array.from({ length: 413 }, (_, i) => i + 1))
          .filter((id) => !environment.hiddenIds?.includes(id)))
      }
      if (environment.series && (path === 'books/page' || /^books\/\d+$/.test(path))) {
        const rows = environment.series.map((number, index) => {
          const row = book(index + 1, user)
          Object.assign(row.metadata, { seriesName: 'Harbor, Volume 1', seriesNumber: number })
          return row
        })
        if (path === 'books/page') {
          environment.lastQuery = url.searchParams
          return send({ page: { number: 0, totalElements: rows.length }, content: rows })
        }
        const row = rows[Number(path.slice(6)) - 1]
        row.metadata.seriesTotal = 5
        return send(row)
      }
      if (path === 'books/page' && environment.hosted && url.searchParams.getAll('facet').some(facet => /^(shelf:42|series:Harbor)$/.test(facet))) {
        const ids = url.searchParams.getAll('facet').includes('shelf:42') ? environment.hostedCollection : environment.hostedSeries
        return send({ page: { number: 0, totalElements: ids.length }, content: ids.map(id => book(id, user)) })
      }
      if (path === 'books/page') {
        environment.lastQuery = url.searchParams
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
      if (path === 'books/facets/series') {
        environment.facets = url.searchParams
        return send({
          facets: [{ metadata: { key: 'series' }, links: [
            { value: 'Harbor, Volume 1', properties: { numberOfItems: 3 } },
          ] }],
          links: [{ rel: ['next'] }],
        })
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
      if (environment.missingStatus?.[path]) return send({}, environment.missingStatus[path])
      if (path === 'books/bulk-edit-metadata' && req.method === 'PUT') {
        environment.bulkWrite = body
        return send({}, 204)
      }
      if (environment.bulk && ['books/1', 'books/2'].includes(path)) {
        const row = book(Number(path.slice(6)), user)
        row.metadata.publisherLocked = row.id === 2
        if (environment.bulkWrite?.bookIds.includes(row.id)) row.metadata.publisher = environment.bulkWrite.publisher
        return send(row)
      }
      if (path === 'books/1') return environment.hostedLost ? send({}, 403) : send(book(1, user))
      if (path === 'books/2') return send(book(2))
      if (['shelves', 'shelves/42'].includes(path) && environment.hostedCollection) {
        const row = { id: 42, name: 'My collection', userId: 1 }
        return send(path === 'shelves' ? [row] : row)
      }
      if (path === 'shelves' && environment.kobo) return send([{ id: 18, name: 'Kobo', userId: 1 }])
      if (path === 'kobo-settings' && environment.kobo) return send({ token: koboToken, syncEnabled: true })
      if (path === 'books/progress' && environment.kobo && req.method === 'POST') {
        environment.koboPushes.push(body)
        environment.koboState = [{
          EntitlementId: '1',
          CurrentBookmark: {
            ProgressPercent: body.fileProgress.progressPercent,
            LastModified: time(1),
            ContentSourceProgressPercent: body.fileProgress.contentSourceProgressPercent,
            Location: { Type: 'KoboSpan', Source: body.fileProgress.positionHref, Value: 'kobo.1.3' },
          },
        }]
        return send(undefined, 204)
      }
      if (path === 'libraries') return send([{ id: 7, name: 'Local', paths: [{ id: 9, path: '/private/library' }] }])
      if (path === 'libraries/7/refresh' && req.method === 'PUT') return send(undefined, 204)
      if (path === 'tasks') return send([
        { taskType: 'SYNC_LIBRARY_FILES', cronConfig: { enabled: true, cronExpression: '0 0 3 * * *' } },
        { taskType: 'BOOKDROP_PERIODIC_SCANNING' },
        { taskType: 'CLEANUP_DELETED_BOOKS' },
      ])
      if (path === 'tasks/last') return send({ taskHistories: [{
        type: 'SYNC_LIBRARY_FILES', status: 'COMPLETED', completedAt: '2026-12-12T09:00:00Z', message: '/private/catalog',
      }] })
      if (path === 'tasks/start' && req.method === 'POST') {
        environment.startedTask = body
        return send({ status: 'ACCEPTED' }, 202)
      }
      if (path === 'tasks/BOOKDROP_PERIODIC_SCANNING/cron' && req.method === 'PATCH') {
        environment.taskSchedule = body
        return send(body)
      }
      if (path === 'bookdrop/files') {
        assert.equal(url.searchParams.get('status'), 'pending')
        if (environment.dropRows) return send({ content: environment.dropRows, last: true })
        return send({ content: url.searchParams.get('page') === '1' ? [{
          id: 2, fileName: 'In the inbox.pdf', filePath: '/private/inbox/book.pdf',
          originalMetadata: { subtitle: 'Original subtitle' }, fetchedMetadata: { publisher: 'Fixture' },
        }] : [], last: url.searchParams.get('page') === '1' })
      }
      if (path === 'bookdrop/imports/finalize' && req.method === 'POST') {
        environment.finalized = body
        return send(environment.dropOutcome ?? { successfullyImported: 1, failed: 0 })
      }
      if (path === 'books/1/metadata' && req.method === 'PUT') {
        environment.metadata = { ...body, mode: url.searchParams.get('replaceMode') }
        return send({})
      }
      if (path === 'cbx/1/pages') return send([1, 2])
      if (path === 'media/book/1/cbx/pages/2') {
        res.writeHead(200, { 'Content-Type': 'image/jpeg' })
        return res.end('comic')
      }
      if (path === 'books/1/content') {
        if (url.searchParams.get('bookType') === 'PDF') {
          if (req.headers.range !== 'bytes=0-3') return send({}, 416)
          res.writeHead(206, { 'Content-Type': 'application/pdf', 'Content-Range': 'bytes 0-3/48' })
          return res.end('%PDF')
        }
        res.writeHead(200, { 'Content-Type': 'application/epub+zip' })
        return res.end('download')
      }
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
            fileName: index + (environment.compatibilitySource ? '.m4a' : '.mp3'),
            durationMs: environment.trackLength ?? 10000,
            ...(environment.compatibilitySource ? { fileSizeBytes: environment.compatibilitySource.length }
              : environment.hosted && { fileSizeBytes: 8 }),
          })),
        })
      if (path === 'audiobooks/1/stream' && url.searchParams.get('trackIndex') === '1') {
        if (environment.compatibilitySource && !req.headers.range) {
          environment.compatibilityReads = (environment.compatibilityReads ?? 0) + 1
          res.writeHead(200, { 'Content-Type': 'audio/mp4', 'Content-Length': environment.compatibilitySource.length })
          if (environment.compatibilityHang) {
            environment.finishCompatibility = () => res.end(environment.compatibilitySource.subarray(100))
            return res.write(environment.compatibilitySource.subarray(0, 100))
          }
          return res.end(environment.compatibilitySource)
        }
        if (environment.hostedSlow && !req.headers.range) {
          res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': '8' })
          return res.write('a')
        }
        if (req.headers.range !== 'bytes=2-4') return send({}, 416)
        res.writeHead(206, { 'Content-Range': 'bytes 2-4/8', 'Content-Type': 'audio/mpeg' })
        return res.end('abc')
      }
      return send({}, 404)
    }),
  )
  const root = await listen(t, library({ upstream, ...options }))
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
  return { environment, api, login, first, token: first.accessToken, root }
}

const locator = {
  type: 'application/xhtml+xml',
  href: 'OPS/chapter.xhtml',
  locations: { progression: 0.5, fragments: ['para1'] },
}
const time = (seconds) => new Date(Date.now() - seconds * 1000).toISOString()
const write = () => ({ kind: 'text', editedAt: time(30), fileId: 2, percentage: 50, text: { locator } })

async function storeFixture(t) {
  const calls = []
  const queue = []
  const service = await setup(t, { origin: 'https://library.example.net', koboRequest: async (url, options) => {
    calls.push({ url, ...options })
    if (!queue.length) throw new Error('Unexpected store request')
    const response = queue.shift()
    return typeof response === 'function' ? response() : response
  } })
  const { api, token, environment, root } = service
  const local = { NewEntitlement: { BookEntitlement: { Id: '1' } } }
  Object.assign(environment, { kobo: true, koboShelf: true, pageNumber: 0, syncPage: [local] })
  const key = (await api('enve/kobo-keys', { label: 'Sage', password: 'test' }, token)).data
  const path = 'enve/kobo-keys/' + key.id
  const toggle = (enabled, owner = token) => api(path + '/store', { enabled }, owner, 'PUT')
  const row = async () => (await api('enve/kobo-keys', null, token)).data.find((item) => item.id === key.id)
  const url = root + '/api/kobo/' + key.password
  const headers = { Authorization: 'Bearer signed-in-Kobo', Cookie: 'enve=private', 'X-Kobo-UserKey': 'Kobo account',
    'User-Agent': 'Kobo fixture', 'Accept-Language': 'en',
    'X-Forwarded-Host': 'untrusted.example', 'X-Enve-Account-Id': '1', 'X-Kobo-Unrelated': 'unrelated' }
  const sync = async (cursor, auth = headers, endpoint = url) => {
    const response = await fetch(endpoint + '/v1/library/sync', {
      headers: { ...auth, ...(cursor && { 'X-Kobo-SyncToken': cursor }) },
    })
    return { status: response.status, next: response.headers.get('x-kobo-synctoken'),
      more: response.headers.get('x-kobo-sync'), data: await response.json() }
  }
  const enqueue = (entries, next, more = false) => queue.push(Response.json(entries, { headers: {
    ...(next && { 'X-Kobo-SyncToken': next }), ...(more && { 'X-Kobo-Sync': 'continue' }),
  } }))
  return { ...service, calls, queue, enqueue, key, url, headers, row, local, toggle, sync }
}

test('Kobo Store opt-in keeps purchases, subscription titles and local updates on separate cursors', async (t) => {
  const { local, calls, row, toggle, sync, login, environment, enqueue, api, token, root } = await storeFixture(t)
  const purchase = { NewEntitlement: { BookEntitlement: { Id: crypto.randomUUID(), Accessibility: 'Full' } } }
  const plus = { ChangedEntitlement: { BookEntitlement: { Id: crypto.randomUUID(), Accessibility: 'KoboPlus' } } }
  const initial = await sync()
  assert.equal((await row()).storeSync, false)
  assert.deepEqual(initial.data, [local])
  assert.equal((await toggle(true, (await login('two')).accessToken)).status, 403)
  assert.equal((await toggle('true')).status, 400)
  assert.equal((await toggle(true)).status, 204)
  environment.more = true
  const first = await sync(initial.next)
  assert.equal(first.more, 'continue')
  assert.equal(calls.length, 0)
  environment.more = false
  enqueue([purchase], 'kobo.first', true)
  const second = await sync(first.next)
  assert.equal(second.more, 'continue')
  assert.deepEqual(second.data, [local, purchase])
  assert.equal((await row()).storeStatus.result, 'paging')
  assert.match(second.next, /^ENVE\./)
  assert.equal(environment.localAuthorization, undefined)
  assert.equal(environment.localCursor, 'cursor.2')
  assert.equal(calls[0].url, 'https://storeapi.kobo.com/v1/library/sync')
  assert.equal(calls[0].redirect, 'error')
  assert.deepEqual(calls[0].headers, { authorization: 'Bearer signed-in-Kobo', accept: 'application/json',
    'user-agent': 'Kobo fixture', 'accept-language': 'en', 'x-kobo-userkey': 'Kobo account' })
  enqueue([plus], 'kobo.second')
  const third = await sync(second.next)
  assert.equal(environment.pageNumber, 3)
  assert.equal(calls[1].headers['x-kobo-synctoken'], 'kobo.first')
  assert.deepEqual(third.data, [plus])
  assert.equal(third.more, '')
  assert.equal((await row()).storeStatus.result, 'ok')
  assert.equal((await row()).storeStatus.count, 2)
  const other = (await api('enve/kobo-keys', { label: 'Second', password: 'test' }, token)).data
  assert.deepEqual((await sync(third.next, {}, root + '/api/kobo/' + other.password)).data, [local])
  assert.equal(environment.localCursor, undefined)
  environment.more = true
  const fourth = await sync(third.next)
  assert.equal(environment.localCursor, 'cursor.3')
  assert.equal(calls.length, 2)
  environment.more = false
  enqueue([], 'kobo.third')
  const final = await sync(fourth.next)
  assert.equal(calls[2].headers['x-kobo-synctoken'], 'kobo.second')
  assert.equal((await toggle(false)).status, 204)
  assert.equal((await row()).storeStatus, null)
  assert.deepEqual((await sync(final.next)).data, [local])
  assert.equal(environment.localCursor, 'cursor.6')
  assert.equal(calls.length, 3)
})

test('Store outages and stalled cursors leave local sync usable and retry the last accepted page', async (t) => {
  const { toggle, sync, row, local, calls, enqueue, queue, token, key } = await storeFixture(t)
  await toggle(true)
  for (const bearer of ['', token, key.password]) {
    assert.deepEqual((await sync(null, { Authorization: 'Bearer ' + bearer })).data, [local])
    assert.equal((await row()).storeStatus.result, 'sign-in')
  }
  assert.equal(calls.length, 0)
  enqueue([], 'remote-1', true)
  const start = await sync()
  queue.push(new Response('unavailable', { status: 503 }))
  let cursor = await sync(start.next)
  assert.deepEqual(cursor.data, [])
  assert.equal(cursor.more, '')
  assert.equal((await row()).storeStatus.result, 'unavailable')
  for (const [code, failure] of [
    ['stalled', Response.json([], { headers: { 'X-Kobo-Sync': 'continue', 'X-Kobo-SyncToken': 'remote-1' } })],
    ['stalled', Response.json([], { headers: { 'X-Kobo-Sync': 'continue' } })],
    ['invalid', Response.json({ unexpected: true })],
    ['invalid', Response.json([], { headers: { 'X-Kobo-SyncToken': 'a'.repeat(8200) } })],
    ['sign-in', new Response(null, { status: 401 })],
    ['unavailable', new Response(null, { status: 503 })],
  ]) {
    queue.push(failure)
    cursor = await sync(cursor.next)
    assert.equal(calls.at(-1).headers['x-kobo-synctoken'], 'remote-1')
    assert.deepEqual(cursor.data, [local])
    assert.equal(cursor.more, '')
    assert.equal((await row()).storeStatus.result, code)
  }
  const pending = Promise.withResolvers()
  const started = Promise.withResolvers()
  queue.push(() => {
    started.resolve()
    return pending.promise
  })
  const running = sync(cursor.next)
  await started.promise
  await toggle(false)
  pending.resolve(Response.json([{ NewEntitlement: { private: true } }]))
  assert.deepEqual((await running).data, [local])
  assert.equal((await row()).storeStatus, null)
})

test('Store page cycles stop without replaying a local page or repeating the Store change', async (t) => {
  const { toggle, sync, row, local, enqueue, environment } = await storeFixture(t)
  await toggle(true)
  const first = { NewEntitlement: { BookEntitlement: { Id: crypto.randomUUID() } } }
  const second = { NewEntitlement: { BookEntitlement: { Id: crypto.randomUUID() } } }
  enqueue([first], 'one', true)
  enqueue([second], 'two', true)
  enqueue([first], 'one', true)
  const a = await sync()
  assert.deepEqual(a.data, [local, first])
  const b = await sync(a.next)
  assert.deepEqual(b.data, [second])
  const c = await sync(b.next)
  assert.equal(c.more, '')
  assert.deepEqual(c.data, [])
  assert.equal(environment.pageNumber, 1)
  assert.equal((await row()).storeStatus.result, 'stalled')
})

test('Store metadata, covers, reading state and annotations only use their own endpoints and identifiers', async (t) => {
  const { url, toggle, calls, queue, headers, api, token, key } = await storeFixture(t)
  assert.ok((await api('enve')).data.features.includes('kobo-store-sync-v1'))
  const init = async () => (await (await fetch(url + '/v1/initialization')).json()).Resources
  assert.equal((await init()).device_auth, undefined)
  const id = crypto.randomUUID()
  const metadata = url + '/v1/library/' + id + '/metadata'
  const cover = url + '/v1/books/' + id + '/thumbnail/450/600/90/false/image.jpg'
  const state = url + '/v1/library/' + id + '/state'
  const marks = url + '/api/v3/content/' + id + '/annotations'
  const send = (path, body, method = 'PUT') => fetch(path, {
    method, headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  assert.equal((await fetch(metadata, { headers })).status, 404)
  assert.equal((await fetch(cover, { redirect: 'manual' })).status, 404)
  await toggle(true)
  const resources = await init()
  assert.equal(resources.library_sync, 'https://library.example.net/api/kobo/' + key.password + '/v1/library/sync')
  assert.equal(resources.device_auth, 'https://storeapi.kobo.com/v1/auth/device')
  assert.equal(resources.device_refresh, 'https://storeapi.kobo.com/v1/auth/refresh')
  const image = await fetch(cover, { redirect: 'manual' })
  assert.equal(image.headers.get('location'), 'https://cdn.kobo.com/book-images/' + id + '/450/600/90/false/image.jpg')
  assert.equal((await fetch(metadata)).status, 401)
  assert.equal((await send(state, { ReadingStates: [{ EntitlementId: '1' }] })).status, 400)
  assert.equal(calls.length, 0)
  queue.push(Response.json([{ Id: id }], { headers: { 'set-cookie': 'private=1' } }))
  const result = await fetch(metadata, { headers })
  assert.deepEqual(await result.json(), [{ Id: id }])
  assert.equal(result.headers.get('set-cookie'), null)
  assert.equal(calls[0].url, 'https://storeapi.kobo.com/v1/library/' + id + '/metadata')
  queue.push(Response.json({ RequestResult: 'Success' }))
  const update = { ReadingStates: [{ EntitlementId: id, CurrentBookmark: { ProgressPercent: 42 } }] }
  assert.equal((await send(state, update)).status, 200)
  assert.equal(calls[1].body, JSON.stringify(update))
  assert.equal(calls[1].method, 'PUT')
  queue.push(Response.json({ annotations: [] }, { headers: { ETag: 'W/"tag"' } }))
  assert.equal((await fetch(marks, { headers })).headers.get('etag'), 'W/"tag"')
  assert.equal(calls[2].url, 'https://readingservices.kobo.com/api/v3/content/' + id + '/annotations')
  queue.push(new Response(null, { status: 204 }))
  assert.equal((await send(marks, { annotations: [] }, 'PATCH')).status, 204)
  queue.push(Response.json([id, '1']))
  const rows = [{ ContentId: '1', etag: 'local' }, { ContentId: id, etag: 'remote', extra: 'discard' }]
  const changes = await send(url + '/api/v3/content/checkforchanges', rows, 'POST')
  assert.deepEqual(await changes.json(), [id])
  assert.deepEqual(JSON.parse(calls.at(-1).body), [{ ContentId: id, etag: 'remote' }])
  await api('enve/kobo-keys/' + key.id, null, token, 'DELETE')
  assert.equal((await fetch(metadata, { headers })).status, 401)
  assert.equal(calls.length, 5)
})

test('Kobo file preferences affect only device delivery and reoffer eligible copies after changes', async t => {
  const { root, api, environment, token, login } = await setup(t, { origin: 'https://library.example.net' })
  Object.assign(environment, { kobo: true, koboShelf: true, pageNumber: 0 })
  const path = 'enve/kobo-delivery-settings'
  assert.ok((await api('enve')).data.features.includes('kobo-delivery-v1'))
  assert.equal((await api(path)).status, 401)
  assert.equal((await api(path, null, (await login('two')).accessToken)).status, 403)
  const prefs = (await api(path, null, token)).data
  const save = body => api(path, body, token, 'PUT')
  const device = (await api('enve/kobo-keys', { label: 'Paper', password: 'test' }, token)).data
  const base = root + '/api/kobo/' + device.password + '/v1/'
  const download = () => fetch(base + 'books/1/download')
  environment.conversionFailed = true
  assert.equal(await (await download()).text(), 'download')
  environment.conversionFailed = false
  const plain = await save({ ...prefs, mode: 'epub' })
  assert.equal(plain.status, 200)
  assert.equal((await save(prefs)).status, 409)
  assert.equal(await (await download()).text(), 'download')
  const [plainMetadata] = await (await fetch(base + 'library/1/metadata')).json()
  assert.equal(plainMetadata.DownloadUrls[0].Format, 'EPUB3')
  const sync = await fetch(base + 'library/sync')
  const [changed] = await sync.json()
  const [link] = changed.ChangedProductMetadata.BookMetadata.DownloadUrls
  assert.equal(link.Format, 'EPUB3')
  assert.equal(link.Url, 'https://library.example.net/api/kobo/' + device.password + '/v1/books/1/download?delivery=1')
  const acknowledged = await fetch(base + 'library/sync', { headers: { 'x-kobo-synctoken': sync.headers.get('x-kobo-synctoken') } })
  assert.deepEqual(await acknowledged.json(), [])
  await save({ ...plain.data, mode: 'server' })
  assert.equal(await (await download()).text(), 'KEPUB')
  assert.equal((await api('books/files/2/download', null, token)).data, 'download')
  assert.equal((await api('enve/kobo-replacements', null, token)).data.items[0].format, 'KEPUB')
  await api('enve/kobo-keys/' + device.id, null, token, 'DELETE')
  assert.equal((await download()).status, 401)
})

test('Kobo history records bounded, account-scoped results and disappears on revocation', async (t) => {
  const { api, root, token, environment, login } = await setup(t, { origin: 'https://library.example.net' })
  Object.assign(environment, { kobo: true, pageNumber: 0, more: true, syncPage: [
    { NewEntitlement: {} }, { ChangedTag: {} }, { ChangedEntitlement: {} },
  ] })
  const { data: key } = await api('enve/kobo-keys', { label: 'Sage', password: 'test' }, token)
  const base = root + '/api/kobo/' + key.password + '/v1/'
  const history = () => api('enve/kobo-activity', null, token)
  assert.equal((await api('enve/kobo-activity')).status, 401)
  assert.equal((await api('enve/kobo-activity', null, (await login('two')).accessToken)).status, 403)
  await fetch(base + 'library/sync', { method: 'HEAD' })
  assert.deepEqual((await history()).data, [])
  for (let n = 0; n < 31; n++) {
    const response = await fetch(base + 'library/sync')
    assert.equal(response.status, 200)
    await response.json()
  }
  const failed = await fetch(base + 'library/1/state', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}',
  })
  assert.equal(failed.status, 400)
  const { data } = await history()
  assert.equal(data.length, 30)
  assert.deepEqual(data[0], { device: 'Sage', action: 'write', status: 400, count: null, more: false, at: data[0].at })
  assert.deepEqual(data[1], { device: 'Sage', action: 'sync', status: 200, count: 2, more: true, at: data[1].at })
  assert.ok(data[0].at >= data[1].at && data[1].at > 0)
  assert.ok(!JSON.stringify(data).includes(key.password))
  await api('enve/kobo-keys/' + key.id, null, token, 'DELETE')
  assert.deepEqual((await history()).data, [])
})

test('Kobo failures outlive successful retries and can be filtered by device even with duplicate labels', async t => {
  const { api, root, token, environment } = await setup(t, { origin: 'https://library.example.net' })
  Object.assign(environment, { kobo: true, pageNumber: 0, syncPage: [] })
  const pair = async () => (await api('enve/kobo-keys', { label: 'Clara', password: 'test' }, token)).data
  const a = await pair()
  const b = await pair()
  const history = query => api('enve/kobo-activity?' + query, null, token)
  const fail = async key => {
    const response = await fetch(root + '/api/kobo/' + key.password + '/v1/library/1/state', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}',
    })
    assert.equal(response.status, 400)
    await response.text()
  }
  for (let i = 0; i < 31; i++) await fail(a)
  for (let i = 0; i < 31; i++) {
    const result = await fetch(root + '/api/kobo/' + a.password + '/v1/library/sync')
    assert.equal(result.status, 200)
    await result.text()
  }
  assert.ok((await history('')).data.every(entry => entry.status === 200))
  const byDevice = key => history('failures=true&deviceId=' + key.id)
  const failures = (await byDevice(a)).data
  assert.equal(failures.length, 30)
  assert.ok(failures.every(entry => entry.status === 400))
  assert.deepEqual((await byDevice(b)).data, [])
  await fail(b)
  assert.equal((await byDevice(b)).data.length, 1)
  assert.equal((await history('failures=true')).data.length, 30)
  await api('enve/kobo-keys/' + a.id, null, token, 'DELETE')
  assert.deepEqual((await byDevice(a)).data, [])
  assert.equal((await history('failures=true')).data.length, 1)
  for (const query of ['deviceId=0', 'deviceId=one', 'deviceId=1&deviceId=2', 'failures=yes', 'failures=true&failures=false'])
    assert.equal((await history(query)).status, 400)
})

test('Kobo library sync adds newer device positions to the final page and respects current shelf membership', async (t) => {
  const { api, root, token, environment } = await setup(t, { origin: 'https://library.example.net' })
  Object.assign(environment, { kobo: true, koboState: [], koboPushes: [], koboShelf: true, pageNumber: 0 })
  const device = await api('enve/kobo-keys', { label: 'Page test', password: 'test' }, token)
  const deviceRoot = root + '/api/kobo/' + device.data.password + '/v1'
  const sync = async (page) => {
    const response = await fetch(deviceRoot + '/library/sync', {
      headers: page ? { 'x-kobo-synctoken': 'cursor.' + page } : {},
    })
    assert.equal(response.status, 200)
    return response.json()
  }
  await (await fetch(deviceRoot + '/books/1/download')).text()
  const save = async (value) => {
    const result = await api('reading-progress', { writes: [value] }, token, 'PUT')
    assert.equal(result.data.results[0].status, 'saved')
  }
  await save(write())
  environment.more = true
  assert.deepEqual(await sync(), [])
  environment.more = false
  const [entry] = await sync(1)
  assert.equal(entry.ChangedReadingState.ReadingState.CurrentBookmark.ProgressPercent, 50)
  assert.equal(environment.koboPushes.length, 1)
  environment.koboState = []
  assert.deepEqual(await sync(2), [])
  await save({ ...write(), percentage: 73, editedAt: time(12) })
  environment.syncPage = [{ NewEntitlement: { ReadingState: { EntitlementId: '1', Statistics: { SpentReadingMinutes: 8 } } } }]
  const refreshed = await sync(3)
  assert.equal(refreshed.length, 1)
  assert.equal(refreshed[0].NewEntitlement.ReadingState.CurrentBookmark.ProgressPercent, 73)
  assert.equal(refreshed[0].NewEntitlement.ReadingState.Statistics.SpentReadingMinutes, 8)
  environment.syncPage = []
  environment.koboShelf = false
  environment.koboState = []
  await save({ ...write(), percentage: 85, editedAt: time(4) })
  assert.deepEqual(await sync(4), [])
  assert.equal(environment.koboPushes.length, 2)
})

test('podcast subscriptions, episode refresh, range playback and private resume survive feed changes', async t => {
  let version = 1
  const calls = []
  const feed = await listen(t, createServer((req, res) => {
    calls.push(req.headers)
    if (req.url === '/redirect') return res.writeHead(302, { Location: 'http://127.0.0.1:1/no' }).end()
    if (req.url === '/feed?private=token') {
      if (req.headers['if-none-match'] === '"' + version + '"') return res.writeHead(304).end()
      const items = version === 1 ? [1, 2] : [2, 3]
      res.writeHead(200, { 'Content-Type': 'application/rss+xml', ETag: '"' + version + '"' })
      return res.end(version === 3 ? '<invalid>' : `<rss><channel><title>Rain</title>
        ${items.map(n => `<item><guid>${n}</guid><title>Day ${n}</title>
          <pubDate>2025-01-0${n}T00:00:00Z</pubDate><description>Weather</description>
          <enclosure type="audio/mpeg" url="/${n}.mp3?v=${version}"/></item>`).join('')}
        </channel></rss>`)
    }
    if (req.url !== '/2.mp3?v=2') return res.writeHead(404).end()
    res.setHeader('Content-Type', 'audio/mpeg')
    res.setHeader('Accept-Ranges', 'bytes')
    res.setHeader('Set-Cookie', 'remote=ignore')
    if (req.headers.range === 'bytes=1-3')
      return res.writeHead(206, { 'Content-Range': 'bytes 1-3/6', 'Content-Length': 3 }).end('bcd')
    res.end('abcdef')
  }))
  const dir = await mkdtemp(join(tmpdir(), 'enve-podcast-'))
  const database = join(dir, 'library.sqlite')
  const { api, token, login, environment } = await setup(t, { podcastOrigins: feed, database })
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = 'enve/podcasts'
  const url = feed + '/feed?private=token'
  const add = () => api(path, { url }, token)
  assert.ok((await api('enve')).data.features.includes('podcasts-v1'))
  assert.equal((await add()).status, 403)
  environment.download = true
  assert.equal((await api(path, { url: feed + '/redirect' }, token)).status, 403)
  const show = (await add()).data
  assert.equal(show.total, 2)
  assert.equal((await add()).status, 409)
  const subscription = path + '/' + show.id
  const episodes = (q = '') => api(subscription + '/episodes' + q, null, token)
  const first = (await episodes('?pageSize=1')).data
  assert.equal(first.items.length, 1)
  assert.equal(first.items[0].title, 'Day 2')
  const id = first.items[0].id
  const item = path + '/episodes/' + id
  assert.ok(!JSON.stringify([show, first]).includes(feed))
  const position = { positionMs: 52100, finished: false, revision: 0 }
  const put = (body, user = token) => api(item + '/progress', body, user, 'PUT')
  const other = (await login('two')).accessToken
  assert.equal((await put(position, other)).status, 404)
  assert.equal((await api(item + '/stream', null, other)).status, 404)
  assert.equal((await api(subscription, null, other, 'DELETE')).status, 404)
  assert.equal((await api(path, null, other)).data.items.length, 0)
  assert.equal((await put(position)).data.revision, 1)
  assert.equal((await put(position)).status, 409)
  assert.equal((await api(item + '/progress', null, token)).data.positionMs, 52100)
  assert.equal((await api(item + '/progress', null, other)).status, 404)
  const refresh = () => api(subscription + '/refresh', {}, token)
  assert.equal((await refresh()).status, 200)
  assert.equal(calls.at(-1)['if-none-match'], '"1"')
  version++
  assert.equal((await refresh()).data.total, 3)
  const updated = (await episodes('?q=day%202')).data.items[0]
  assert.equal(updated.id, id)
  assert.equal(updated.positionMs, position.positionMs)
  assert.equal((await put({ ...position, finished: true, revision: 1 })).status, 200)
  assert.equal((await episodes('?unplayed=true')).data.total, 2)
  assert.equal((await api(path, null, token)).data.items[0].unplayed, 2)
  const segment = await api(item + '/stream', null, token, 'GET', { Range: 'bytes=1-3' })
  assert.equal(segment.status, 206)
  assert.equal(segment.data, 'bcd')
  assert.equal(segment.headers.get('content-range'), 'bytes 1-3/6')
  assert.equal(segment.headers.get('set-cookie'), null)
  const file = await api(item + '/download', null, token)
  assert.equal(file.data, 'abcdef')
  assert.match(file.headers.get('content-disposition'), /Day%202.mp3/)
  assert.ok(calls.every(h => !h.authorization && !h.cookie))
  version++
  assert.equal((await refresh()).status, 422)
  const db = new DatabaseSync(database)
  try {
    db.prepare("UPDATE podcasts SET checkedAt='2000-01-01T00:00:00Z' WHERE id=?").run(show.id)
  } finally {
    db.close()
  }
  const stale = (await episodes()).data
  assert.equal(stale.refreshFailed, true)
  assert.equal(stale.total, 3)
  version = 2
  const recovered = (await episodes()).data
  assert.equal(recovered.refreshFailed, false)
  assert.equal(recovered.total, 3)
  assert.notEqual(recovered.show.checkedAt, stale.show.checkedAt)
  assert.equal(calls.at(-1)['if-none-match'], '"2"')
  environment.download = false
  assert.equal((await api(item + '/stream', null, token)).status, 403)
  environment.download = true
  assert.equal((await api(subscription, null, token, 'DELETE')).status, 204)
  assert.equal((await api(item + '/stream', null, token)).status, 404)
  assert.equal((await episodes()).status, 404)
})

test('scheduled podcasts keep only new copies and support byte ranges after the publisher goes offline', async t => {
  let episodes = [1]
  let mediaUp = true
  const hosts = []
  const fetched = []
  const feed = await listen(t, createServer((req, res) => {
    hosts.push(req.headers)
    if (req.url === '/feed') {
      const etag = JSON.stringify(episodes.join(','))
      if (req.headers['if-none-match'] === etag) return res.writeHead(304).end()
      res.writeHead(200, { ETag: etag })
      return res.end(`<rss><channel><title>Coastal Hour</title>${episodes.map(n => `<item><guid>${n}</guid>
        <title>Episode ${n}</title><pubDate>Thu, ${n} Jan 2026 00:00:00 GMT</pubDate>
        <enclosure type="audio/mpeg" url="/${n}.mp3"/></item>`).join('')}</channel></rss>`)
    }
    fetched.push(+req.url.slice(1, -4))
    if (!mediaUp) return res.writeHead(503).end()
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': 6 })
    res.end('abcdef')
  }))
  const dir = await mkdtemp(join(tmpdir(), 'enve-podcast-schedule-'))
  const database = join(dir, 'enve.sqlite')
  let time = Date.now()
  const { api, token, login, environment, root } = await setup(t, {
    podcastOrigins: feed, database, uploadDirectory: dir, origin: 'https://listen.example.com',
    podcastOptions: { now: () => time, tickMs: 10 },
  })
  t.after(() => rm(dir, { recursive: true, force: true }))
  environment.download = true
  assert.ok((await api('enve')).data.features.includes('podcast-automation-v1'))
  const prefix = 'enve/podcasts'
  const show = (await api(prefix, { url: feed + '/feed' }, token)).data
  const path = prefix + '/' + show.id
  const patch = (data, caller = token) => api(path + '/automation', data, caller, 'PATCH')
  const config = { intervalHours: 1, maxNew: 1, keep: 1 }
  const state = async () => (await api(prefix, null, token)).data.items?.[0]
  async function advance(field = 'nextCheck') {
    const before = await state()
    assert.equal(typeof before.automation[field], 'number')
    time = before.automation[field] + 1
  }
  async function until(ready) {
    for (let attempt = 0; attempt < 150; attempt++) {
      const row = await state()
      if (ready(row)) return row
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.fail('Podcast worker did not reach the expected state')
  }
  const other = (await login('two')).accessToken
  assert.equal((await patch(config, other)).status, 404)
  assert.equal((await patch(config)).status, 403)
  assert.equal((await patch({ ...config, password: 'wrong' })).status, 403)
  assert.equal((await patch({ ...config, password: 'test', maxNew: 11 })).status, 400)
  const enabled = await patch({ ...config, password: 'test' })
  assert.equal(enabled.status, 200)
  assert.equal(enabled.data.automation.intervalHours, 1)
  assert.ok(enabled.data.automation.expires > time)
  assert.ok(!JSON.stringify(enabled.data).includes(feed))
  await advance()
  await until(row => row.automation.status === 'no-new-episodes')
  assert.deepEqual(fetched, [])

  const list = async () => (await api(path + '/episodes', null, token)).data.items
  const route = (id, action) => prefix + '/episodes/' + id + '/' + action
  episodes = [1, 2, 3]
  // A manual feed refresh before the scheduled check must not skip the newly discovered episodes.
  assert.equal((await api(path + '/refresh', {}, token)).data.total, 3)
  let [newest] = await list()
  assert.ok(!newest.cached)
  await api(route(newest.id, 'progress'), { positionMs: 10, finished: true, revision: 0 }, token, 'PUT')
  await advance()
  await until(row => row.automation.status === 'updated')
  ;[newest] = await list()
  assert.equal(newest.cached, true)
  assert.ok(newest.finished)
  assert.equal(newest.positionMs, 10)
  assert.deepEqual(fetched, [3])
  mediaUp = false
  const segment = await api(route(newest.id, 'stream'), null, token, 'GET', { Range: 'bytes=-3' })
  assert.equal(segment.status, 206)
  assert.equal(segment.data, 'def')
  assert.equal(segment.headers.get('content-range'), 'bytes 3-5/6')
  const head = await api(route(newest.id, 'download'), null, token, 'HEAD')
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('content-length'), '6')
  assert.match(head.headers.get('content-disposition'), /Episode%203.mp3/)
  assert.equal((await api(route(newest.id, 'stream'), null, token, 'GET', { Range: 'bytes=6-7' })).status, 416)
  assert.equal((await api(route(newest.id, 'download'), null, other)).status, 404)
  assert.deepEqual(fetched, [3])

  episodes = [1, 2, 3, 4]
  await advance()
  const failure = await until(row => row.automation.status === 'download-failed')
  assert.ok(failure.automation.nextRun < failure.automation.nextCheck)
  assert.ok((await list()).find(e => e.id === newest.id).cached)
  assert.deepEqual(await readdir(join(dir, 'podcast-audio')).then(files => files.map(n => n.endsWith('.part'))), [false])
  mediaUp = true
  await advance('nextRun')
  await until(row => row.automation.status === 'updated')
  assert.deepEqual((await list()).filter(e => e.cached).map(e => e.title), ['Episode 4'])
  assert.ok((await list()).find(e => e.id === newest.id).finished)
  assert.deepEqual(fetched, [3, 4, 4])
  assert.ok(hosts.every(h => !h.authorization && !h.cookie))

  environment.siteAdmin = true
  const hosted = await api('enve/admin/hosted-feeds', {
    kind: 'podcast', sourceId: show.id, title: 'Harbor radio', lifetimeDays: 2, password: 'test',
  }, token)
  assert.equal(hosted.status, 201)
  const rss = root + new URL(hosted.data.url).pathname
  const publicFeed = await (await fetch(rss)).text()
  assert.doesNotMatch(publicFeed, /Episode [123]|127\.0\.0\.1|\.mp3/)
  assert.match(publicFeed, /<title>Episode 4<\/title>/)
  const enclosure = root + new URL(/enclosure url="([^"]+)"/.exec(publicFeed)[1]).pathname
  mediaUp = false
  const copy = await fetch(enclosure, { headers: { Range: 'bytes=1-3' } })
  assert.equal(copy.status, 206)
  assert.equal(await copy.text(), 'bcd')
  assert.deepEqual(fetched, [3, 4, 4])
  environment.siteAdmin = false
  assert.equal((await fetch(enclosure)).status, 404)
  mediaUp = true

  episodes = [1, 2, 3, 4, 5]
  await advance()
  environment.download = false
  const db = new DatabaseSync(database, { readOnly: true })
  try {
    const status = db.prepare('SELECT status FROM podcast_schedule WHERE show=?')
    for (let attempts = 0; attempts < 150 && status.get(show.id).status !== 'permission-revoked'; attempts++) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.equal(status.get(show.id).status, 'permission-revoked')
  } finally {
    db.close()
    environment.download = true
  }
  assert.equal((await state()).automation.status, 'permission-revoked')
  assert.deepEqual(fetched, [3, 4, 4])
  assert.equal((await patch(config)).status, 403)
  assert.equal((await patch({ ...config, intervalHours: 6, maxNew: 0, password: 'test' })).status, 200)
  await advance()
  await until(row => row.total === 5 && row.automation.status === 'updated')
  assert.deepEqual(fetched, [3, 4, 4])
  assert.equal((await patch({ ...config, intervalHours: 0 })).data.automation.expires, null)
  assert.equal((await list()).filter(e => e.cached).length, 1)
  assert.equal((await api(path, null, token, 'DELETE')).status, 204)
  assert.deepEqual(await readdir(join(dir, 'podcast-audio')), [])
})

test('hosted RSS hides grant and publisher URLs, ranges original audio, renews and revokes on rotation', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'enve-hosted-rss-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const database = join(dir, 'library.sqlite')
  const { api, login, token, root, environment } = await setup(t, { origin: 'https://listen.example.com', database })
  const admin = 'enve/admin/hosted-feeds'
  const create = (overrides = {}) => api(admin, {
    kind: 'book', sourceId: 1, title: 'Harbor & <Water>', lifetimeDays: 7, password: 'test', ...overrides,
  }, token)
  const publicPath = (url) => root + new URL(url).pathname
  const read = (url, headers = {}, method = 'GET') => fetch(publicPath(url), { headers, method })
  const mediaOf = (xml) => [...xml.matchAll(/<enclosure url="([^"]+)"/g)].map(match => match[1])
  assert.ok((await api('enve')).data.features.includes('hosted-feeds-v1'))
  assert.equal((await create()).status, 403)
  environment.siteAdmin = environment.hosted = true
  assert.equal((await create({ password: 'wrong' })).status, 403)
  const created = await create()
  assert.equal(created.status, 201)
  const { id, url } = created.data
  const manifest = await read(url, { Host: 'untrusted.example.com' })
  assert.equal(manifest.status, 200)
  assert.match(manifest.headers.get('content-type'), /^application\/rss\+xml/)
  assert.equal(manifest.headers.get('cache-control'), 'private, no-store')
  assert.equal(manifest.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(manifest.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive')
  const xml = await manifest.text()
  assert.match(xml, /<title>Harbor &amp; &lt;Water&gt;<\/title>/)
  assert.doesNotMatch(xml, /private|renew-one|untrusted|localhost/)
  const audio = mediaOf(xml)
  assert.equal(audio.length, 2)
  assert.ok(audio.every(url => new URL(url).origin === 'https://listen.example.com'))
  const head = await read(url, {}, 'HEAD')
  assert.equal(head.status, 200)
  assert.equal(await head.text(), '')
  const track = await read(audio[1], { Range: 'bytes=2-4' })
  assert.equal(track.status, 206)
  assert.equal(track.headers.get('content-type'), 'audio/mpeg')
  assert.equal(track.headers.get('content-range'), 'bytes 2-4/8')
  assert.equal(await track.text(), 'abc')
  const otherBook = audio[1].replace('/audio/1/', '/audio/2/')
  assert.equal((await read(otherBook)).status, 404)
  assert.equal((await read(url, {}, 'POST')).status, 405)
  const other = (await login('two')).accessToken
  const list = (await api(admin, null, other)).data.items
  assert.equal(list[0].isOwner, false)
  assert.ok(!JSON.stringify(list).includes(new URL(url).pathname.split('/')[2]))
  const edit = (rotate, caller = token) => api(admin + '/' + id, { rotate, password: 'test', lifetimeDays: 2 }, caller, 'PATCH')
  assert.equal((await edit(false, other)).status, 403)
  assert.equal((await edit(false)).status, 200)
  assert.equal((await read(url)).status, 200)

  environment.trackLength = 12300
  assert.equal((await read(audio[1])).status, 404)
  const replaced = mediaOf(await (await read(url)).text())
  assert.notEqual(replaced[1], audio[1])
  environment.hostedLost = true
  assert.equal((await read(replaced[1])).status, 404)
  environment.hostedLost = false

  const rotated = await edit(true)
  assert.equal(rotated.status, 200)
  assert.notEqual(rotated.data.url, url)
  assert.equal((await read(url)).status, 404)
  const renewedAudio = mediaOf(await (await read(rotated.data.url)).text())
  environment.siteAdmin = false
  assert.equal((await read(renewedAudio[1])).status, 404)
  environment.siteAdmin = true

  const db = new DatabaseSync(database)
  try {
    const secrets = db.prepare('SELECT secret FROM hosted_feeds').all()
    assert.ok(secrets.every(row => /^[a-f0-9]{64}$/.test(row.secret)))
    db.prepare('UPDATE hosted_feeds SET expires=0 WHERE id=?').run(id)
  } finally {
    db.close()
  }
  assert.equal((await read(rotated.data.url)).status, 404)
  assert.equal((await edit(false)).status, 200)
  assert.equal((await read(rotated.data.url)).status, 200)
  environment.hostedSlow = true
  const ongoing = await read(renewedAudio[1])
  assert.equal(ongoing.status, 200)
  const body = ongoing.body.getReader()
  assert.equal(Buffer.from((await body.read()).value).toString(), 'a')
  assert.equal((await api(admin + '/' + id, null, other, 'DELETE')).status, 204)
  await assert.rejects(body.read())
  assert.equal((await read(rotated.data.url)).status, 404)
  assert.deepEqual((await api(admin, null, token)).data.items, [])
  for (let i = 0; i < 5; i++) assert.equal((await create({ password: 'wrong' })).status, 403)
  assert.equal((await create()).status, 429)
})

test('hosted feeds follow their exact collection and library-scoped series membership', async t => {
  const { api, token, root, environment } = await setup(t, { origin: 'https://listen.example.com' })
  environment.siteAdmin = environment.hosted = true
  environment.hostedCollection = [1]
  environment.hostedSeries = [1, 2]
  const host = (source) => api('enve/admin/hosted-feeds', { ...source, title: 'Harbor Radio', lifetimeDays: 1, password: 'test' }, token)
  const read = (url) => fetch(root + new URL(url).pathname)
  const mediaOf = (xml) => [...xml.matchAll(/<enclosure url="([^"]+)"/g)].map(match => match[1])
  const collection = await host({ kind: 'collection', sourceId: 42 })
  assert.equal(collection.status, 201)
  const collectionAudio = mediaOf(await (await read(collection.data.url)).text())
  assert.equal(collectionAudio.length, 2)
  environment.hostedCollection = []
  assert.equal((await read(collectionAudio[0])).status, 404)
  assert.deepEqual(mediaOf(await (await read(collection.data.url)).text()), [])
  const series = await host({ kind: 'series', series: 'Harbor', libraryId: 7 })
  assert.equal(series.status, 201)
  const seriesAudio = mediaOf(await (await read(series.data.url)).text())
  assert.equal(seriesAudio.length, 2)
  environment.hostedSeries = [2]
  assert.equal((await read(seriesAudio[0])).status, 404)
  assert.deepEqual(mediaOf(await (await read(series.data.url)).text()), [])
})

test('manual status reaches each Kobo separately and preserves progress through retries and paging', async t => {
  const { api, environment, token, sync, url } = await storeFixture(t)
  const second = (await api('enve/kobo-keys', { label: 'Clara', password: 'test' }, token)).data
  const other = url.slice(0, url.lastIndexOf('/') + 1) + second.password
  const mark = status => api('books/1/status', { status }, token, 'PATCH')
  const change = page => page.data[0].ChangedReadingState.ReadingState
  environment.syncPage = []
  environment.koboState = []
  await mark('read')
  const lost = await sync()
  assert.equal(change(lost).StatusInfo.Status, 'Finished')
  assert.equal(change(lost).CurrentBookmark, undefined)
  const retry = await sync()
  assert.deepEqual(change(retry), change(lost))
  environment.more = true
  const middle = await sync(retry.next)
  environment.more = false
  assert.deepEqual((await sync(middle.next)).data, [])
  const prior = { EntitlementId: '1', CurrentBookmark: { ProgressPercent: 42, LastModified: time(60) },
    StatusInfo: { Status: 'Reading', TimesStartedReading: 3 }, Statistics: { SpentReadingMinutes: 30 } }
  environment.koboState = [prior]
  const secondPage = await sync(undefined, {}, other)
  const status = change(secondPage)
  assert.equal(status.StatusInfo.TimesStartedReading, 3)
  assert.equal(status.StatusInfo.Status, 'Finished')
  assert.deepEqual(status.CurrentBookmark, prior.CurrentBookmark)
  assert.deepEqual(status.Statistics, prior.Statistics)
  assert.deepEqual(await (await fetch(other + '/v1/library/1/state')).json(), [status])
  await mark('skimmed')
  assert.deepEqual((await sync(secondPage.next, {}, other)).data, [])
  await mark('on_hold')
  environment.syncPage = [{ NewEntitlement: { ReadingState: prior } }]
  const fresh = await sync()
  assert.equal(fresh.data.length, 1)
  assert.equal(fresh.data[0].NewEntitlement.ReadingState.StatusInfo.Status, 'Reading')
  await mark('abandoned')
  environment.syncPage = []
  assert.deepEqual((await sync(fresh.next)).data, [])
  await mark('unread')
  const reset = change(await sync())
  assert.equal(reset.StatusInfo.Status, 'ReadyToRead')
  assert.deepEqual(reset.CurrentBookmark, prior.CurrentBookmark)
})

test('manual status delivery respects sharing, account scope and shelf membership', async t => {
  const { api, environment, token, sync, login } = await storeFixture(t)
  environment.syncPage = []
  environment.koboState = []
  const prefs = 'enve/kobo-progress-settings'
  const current = (await api(prefs, null, token)).data
  const off = (await api(prefs, { ...current, twoWayProgressSync: false }, token, 'PUT')).data
  await api('books/1/status', { status: 'read' }, token, 'PATCH')
  assert.deepEqual((await sync()).data, [])
  await api(prefs, { ...off, twoWayProgressSync: true }, token, 'PUT')
  const restored = await sync()
  assert.equal(restored.data[0].ChangedReadingState.ReadingState.StatusInfo.Status, 'Finished')
  await api('books/1/status', { status: 'unread' }, (await login('two')).accessToken, 'PATCH')
  assert.deepEqual((await sync(restored.next)).data, [])
  await api('books/1/status', { status: 'reading' }, token, 'PATCH')
  environment.koboShelf = false
  assert.deepEqual((await sync()).data, [])
})

test('Kobo status thresholds work independently of sharing and preserve the device finish date', async (t) => {
  const { api, root, environment, token, login } = await setup(t, { origin: 'https://library.example.net' })
  environment.deriveKoboStatus = true
  Object.assign(environment, { kobo: true, koboShelf: true, koboState: [], koboPushes: [], pageNumber: 0 })
  const path = 'enve/kobo-progress-settings'
  const configure = (settings) => api(path, settings, token, 'PUT')
  const defaults = (await api(path, null, token)).data
  assert.deepEqual(defaults, { revision: 0, twoWayProgressSync: true, automaticStatus: true, readingThreshold: 1, finishedThreshold: 99 })
  const other = (await login('two')).accessToken
  assert.equal((await api(path, defaults, other, 'PUT')).status, 403)
  for (const invalid of [
    { readingThreshold: 0 }, { readingThreshold: 1.21 }, { finishedThreshold: 100.1 },
    { readingThreshold: 30, finishedThreshold: 30 }, { automaticStatus: 1 }, { twoWayProgressSync: 'yes' },
  ]) assert.equal((await configure({ ...defaults, ...invalid })).status, 400)
  const off = (await configure({ ...defaults, readingThreshold: 3.5, finishedThreshold: 94, twoWayProgressSync: false })).data
  assert.equal(off.revision, 1)
  assert.equal((await configure(defaults)).status, 409)
  const device = (await api('enve/kobo-keys', { label: 'Clara', password: 'test' }, token)).data
  const base = root + '/api/kobo/' + device.password + '/v1'
  const state = base + '/library/1/state'
  const report = async (percent, day) => {
    const stamp = '2024-12-' + day + 'T12:00:00.000Z'
    const response = await fetch(state, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ReadingStates: [{ EntitlementId: '1',
        CurrentBookmark: { ProgressPercent: percent, LastModified: stamp } }] }) })
    assert.equal(response.status, 200)
  }
  const status = async () => (await api('books/1', null, token)).data.readStatus
  const progress = async () => (await api('reading-progress?bookId=1', null, token)).data.items[0].text
  const finishes = async () => (await api('dashboard/widgets/reading-goal?year=2024', null, token)).data.completedBooks
  await (await fetch(base + '/books/1/download')).arrayBuffer()
  await report(3.4, 11)
  assert.equal(environment.upstreamStatus, 'READING')
  assert.equal(await status(), undefined)
  await report(3.5, 12)
  assert.equal((await status()).status, 'reading')
  await report(90, 14)
  await report(98, 13)
  assert.equal((await status()).status, 'reading')
  await report(94, 15)
  assert.deepEqual(await status(), { status: 'read', updatedAt: '2024-12-15T12:00:00.000Z' })
  assert.equal(await finishes(), 1)
  await report(18, 16)
  assert.equal((await status()).status, 'read')
  assert.equal((await api('books/1', null, other)).data.readStatus, undefined)
  assert.deepEqual(await progress(), {})
  assert.equal((await (await fetch(state)).json())[0].CurrentBookmark.ProgressPercent, 18)
  const on = (await configure({ ...off, automaticStatus: false, twoWayProgressSync: true })).data
  await report(91, 14)
  assert.deepEqual(await progress(), {})
  await report(35, 17)
  assert.equal((await progress()).percentage, 35)
  assert.equal((await status()).status, 'read')
  await api('books/1/status', { status: 'on_hold' }, token, 'PATCH')
  await configure({ ...on, automaticStatus: true })
  await report(100, 18)
  assert.equal((await status()).status, 'on_hold')
  assert.equal(await finishes(), 1)
})

test('Kobo sharing does not consume an outbound position while paused or update status when disabled', async (t) => {
  const { api, root, environment, token } = await setup(t, { origin: 'https://library.example.net' })
  environment.deriveKoboStatus = true
  Object.assign(environment, { kobo: true, koboShelf: true, koboState: [], koboPushes: [], pageNumber: 0 })
  const path = 'enve/kobo-progress-settings'
  const defaults = (await api(path, null, token)).data
  const off = (await api(path, { ...defaults, twoWayProgressSync: false, automaticStatus: false }, token, 'PUT')).data
  const device = (await api('enve/kobo-keys', { label: 'Sage', password: 'test' }, token)).data
  const base = root + '/api/kobo/' + device.password + '/v1'
  const state = base + '/library/1/state'
  await (await fetch(base + '/books/1/download')).arrayBuffer()
  await api('reading-progress', { writes: [write()] }, token, 'PUT')
  assert.deepEqual(await (await fetch(base + '/library/sync')).json(), [])
  assert.deepEqual(await (await fetch(state)).json(), [])
  assert.equal(environment.koboPushes.length, 0)
  await api(path, { ...off, twoWayProgressSync: true }, token, 'PUT')
  const page = await (await fetch(base + '/library/sync')).json()
  assert.equal(page[0].ChangedReadingState.ReadingState.CurrentBookmark.ProgressPercent, 50)
  const response = await fetch(state, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ReadingStates: [{ EntitlementId: '1', CurrentBookmark: { ProgressPercent: 100, LastModified: time(1) } }] }) })
  assert.equal(response.status, 200)
  assert.equal(environment.upstreamStatus, 'READ')
  assert.equal((await api('books/1', null, token)).data.readStatus, undefined)
  assert.equal((await api('reading-progress?bookId=1', null, token)).data.items[0].text.percentage, 100)
})

test('Kobo and Enve share chapter progress for an eligible EPUB without replacing newer positions', async (t) => {
  const { api, root, token, environment, login } = await setup(t, { origin: 'https://library.example.net' })
  environment.kobo = true
  environment.koboState = []
  environment.koboPushes = []
  const device = await api('enve/kobo-keys', { label: 'Test Kobo', password: 'test' }, token)
  assert.equal(device.status, 200)
  const deviceRoot = root + '/api/kobo/' + device.data.password + '/v1'
  const path = deviceRoot + '/library/1/state'
  const update = (bookmark) => fetch(path, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ReadingStates: [{ EntitlementId: '1', CurrentBookmark: bookmark }] }),
  })
  await api('books/1', null, token)
  const initial = write()
  assert.equal((await api('reading-progress', { writes: [initial] }, token, 'PUT')).status, 200)
  assert.deepEqual(await (await fetch(path)).json(), [])
  const partial = await fetch(deviceRoot + '/books/1/download', { headers: { Range: 'bytes=0-3' } })
  assert.equal(partial.status, 206)
  await partial.text()
  assert.deepEqual(await (await fetch(path)).json(), [])
  const download = await fetch(deviceRoot + '/books/1/download')
  assert.equal(download.status, 200)
  await download.text()
  assert.equal((await fetch(path, { method: 'HEAD' })).status, 200)
  assert.equal(environment.koboPushes.length, 0)

  const [left, right] = await Promise.all([fetch(path), fetch(path)])
  for (const res of [left, right]) {
    assert.equal(res.status, 200)
    assert.equal((await res.json())[0].CurrentBookmark.Location.Value, 'kobo.1.3')
  }
  assert.deepEqual(environment.koboPushes, [{
    bookId: 1,
    fileProgress: {
      bookFileId: 2, positionHref: locator.href, progressPercent: 50, contentSourceProgressPercent: 50,
    },
  }])
  const paired = (await api('enve/kobo-keys', { label: 'Second Kobo', password: 'test' }, token)).data
  environment.koboState = []
  const otherState = root + '/api/kobo/' + paired.password + '/v1/library/1/state'
  assert.deepEqual(await (await fetch(otherState)).json(), [])
  assert.equal(environment.koboPushes.length, 1)

  const bookmark = {
    ProgressPercent: 62, ContentSourceProgressPercent: 80, LastModified: new Date().toISOString(),
    Location: { Type: 'KoboSpan', Source: locator.href, Value: 'kobo.4.8' },
  }
  assert.equal((await update(bookmark)).status, 200)
  const read = async (key = token) => (await api('reading-progress?bookId=1', null, key)).data.items[0].text
  const imported = await read()
  assert.deepEqual(imported.locator, { href: locator.href, type: locator.type, locations: { progression: 0.8 } })
  assert.deepEqual(imported.lastLocator.locator, locator)

  await update({ ...bookmark, LastModified: time(3600), ProgressPercent: 5 })
  assert.equal((await read()).percentage, 62)
  const latest = { ProgressPercent: 91, LastModified: new Date(Date.parse(bookmark.LastModified) + 1000).toISOString() }
  assert.equal((await update(latest)).status, 200)
  const fallback = await read()
  assert.equal(fallback.percentage, 91)
  assert.equal(fallback.locator, undefined)
  assert.deepEqual(fallback.lastLocator.locator, locator)
  await fetch(path)
  assert.equal(environment.koboPushes.length, 1)

  environment.changed = true
  environment.epubFileId = 101
  environment.koboShelf = true
  const replacement = { ...bookmark, LastModified: new Date(Date.parse(latest.LastModified) + 1000).toISOString() }
  assert.equal((await update(replacement)).status, 409)
  assert.deepEqual(await read(), {})
  const redownload = await fetch(deviceRoot + '/books/1/download')
  assert.equal(redownload.status, 200)
  await redownload.text()
  assert.equal((await update(replacement)).status, 409)
  assert.equal((await fetch(path)).status, 409)
  assert.deepEqual(await read(), {})
  const priorState = { EntitlementId: '1', CurrentBookmark: { ...bookmark, LastModified: time(120) } }
  const untouched = { ChangedReadingState: { ReadingState: { EntitlementId: '2' } } }
  environment.syncPage = [
    { ChangedReadingState: { ReadingState: priorState } },
    { NewEntitlement: { BookEntitlement: { Id: '1' }, ReadingState: priorState } },
    untouched,
  ]
  const sync = async () => (await fetch(deviceRoot + '/library/sync')).json()
  assert.deepEqual(await sync(), [{ NewEntitlement: { BookEntitlement: { Id: '1' } } }, untouched])
  const [copy] = (await api('enve/kobo-replacements', null, token)).data.items
  assert.equal(copy.deviceId, device.data.id)
  assert.equal((await api('enve/kobo-replacements/confirm', copy, token)).status, 204)
  environment.koboState = [priorState]
  assert.deepEqual(await (await fetch(path)).json(), [{ EntitlementId: '1' }])
  assert.deepEqual((await sync())[0].ChangedReadingState.ReadingState, { EntitlementId: '1' })
  assert.equal((await update({ ...replacement, LastModified: time(120) })).status, 409)
  const next = new Date(Date.parse(replacement.LastModified) + 1000).toISOString()
  assert.equal((await update({ ...replacement, LastModified: next })).status, 200)
  assert.equal((await read()).locator.href, locator.href)

  const second = await login('two')
  assert.deepEqual(await read(second.accessToken), {})
  assert.equal((await api('enve/kobo-keys', { label: 'Forbidden', password: 'test' }, second.accessToken)).status, 403)
})

test('the service issues native and browser SSO sessions without passing through upstream tokens', async (t) => {
  const origin = 'https://library.example.net'
  const { api, root, environment } = await setup(t, {
    origin, authorizationEndpoint: 'https://id.example.net/authorize',
  })
  const options = await api('auth/login-options')
  assert.equal(options.data.oidcProviders[0].slug, 'enve')
  const native = await api('auth/oidc/enve/state', {})
  const callback = {
    state: native.data.state, code: 'fixture-code', codeVerifier: 'A'.repeat(43), nonce: 'nonce',
    clientKind: 'native', deviceLabel: 'Enve Book Player for iOS', redirectUri: 'com.enve.library://oauth2-callback',
  }
  const result = await api('auth/oidc/callback', callback)
  assert.equal(result.status, 200)
  assert.equal(result.data.mode, 'login')
  assert.notEqual(result.data.refreshToken, 'upstream-sso-refresh')
  assert.equal((await api('auth/me', null, result.data.accessToken)).data.username, 'one')
  assert.equal((await api('auth/oidc/callback', callback)).status, 401)
  const start = await fetch(root + '/api/v1/auth/oidc/start', { redirect: 'manual' })
  const provider = new URL(start.headers.get('location'))
  const preflight = start.headers.getSetCookie()[0].split(';')[0]
  assert.equal(provider.searchParams.get('redirect_uri'), origin + '/oauth2-callback')
  const browser = await fetch(root + '/oauth2-callback?' +
    new URLSearchParams({ state: provider.searchParams.get('state'), code: 'fixture-code' }), {
      headers: { Cookie: preflight }, redirect: 'manual',
    })
  assert.equal(browser.status, 303)
  assert.equal(browser.headers.get('location'), '/')
  assert.equal(browser.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(environment.sso.origin, origin)
  const cookie = browser.headers.getSetCookie().find((entry) => entry.startsWith('enve=')).split(';')[0]
  assert.equal((await api('auth/me', null, '', 'GET', { Cookie: cookie })).data.username, 'one')
})

test('bulk metadata routes use a distinct grant, a fresh preview and verified per-edition results', async t => {
  const { api, token, environment } = await setup(t)
  const path = 'books/metadata/bulk'
  const body = { bookIds: [1, 2], changes: { publisher: { action: 'set', value: 'Bluewater' } } }
  environment.admin = true
  assert.equal((await api('auth/me', null, token)).data.canBulkEditMetadata, false)
  assert.equal((await api(path + '/preview', body, token)).status, 403)
  environment.bulk = true
  environment.admin = false
  const user = (await api('auth/me', null, token)).data
  assert.equal(user.canBulkEditMetadata, true)
  assert.equal(user.canEditMetadata, false)
  const { revision, items } = (await api(path + '/preview', body, token)).data
  assert.deepEqual(items.map(item => item.fields[0].status), ['change', 'locked'])
  environment.demo = true
  assert.equal((await api(path, { ...body, revision }, token, 'PUT')).status, 403)
  assert.equal(environment.bulkWrite, undefined)
  environment.demo = false
  const result = await api(path, { ...body, revision }, token, 'PUT')
  assert.deepEqual(result.data.items.map(item => item.status), ['updated', 'skipped'])
  assert.deepEqual(environment.bulkWrite, { bookIds: [1], publisher: 'Bluewater' })
  assert.equal((await api(path, { ...body, revision }, token, 'PUT')).status, 409)
})

test('scan and metadata edits preserve upstream permissions, library access and partial fields', async (t) => {
  const { api, token, environment } = await setup(t)
  assert.equal((await api('enve/libraries/7/scan', {}, token)).status, 403)
  assert.equal((await api('books/1/metadata', { title: 'A new title' }, token, 'PATCH')).status, 403)
  environment.admin = true
  assert.equal((await api('enve/libraries/8/scan', {}, token)).status, 404)
  assert.equal((await api('enve/libraries/7/scan', {}, token)).status, 204)
  assert.equal((await api('books/1/metadata', { title: 'A new title', description: null }, token, 'PATCH')).status, 200)
  assert.deepEqual(environment.metadata, {
    metadata: { title: 'A new title' }, clearFlags: { description: true }, mode: 'REPLACE_WHEN_PROVIDED',
  })
  assert.equal((await api('books/1/metadata', { authors: ['A. Reader'], genres: ['Mystery'], tags: [] }, token, 'PATCH')).status, 200)
  assert.deepEqual(environment.metadata, {
    metadata: { authors: ['A. Reader'], categories: ['Mystery'] }, clearFlags: { tags: true }, mode: 'REPLACE_WHEN_PROVIDED',
  })
  assert.equal((await api('books/1/metadata', { seriesNumber: 1.5, seriesTotal: 10 }, token, 'PATCH')).status, 200)
  assert.deepEqual(environment.metadata.metadata, { seriesNumber: 1.5, seriesTotal: 10 })
  for (const invalid of [{ seriesNumber: -1 }, { seriesNumber: '3' }, { seriesTotal: 0 }, { seriesTotal: 1.2 }])
    assert.equal((await api('books/1/metadata', invalid, token, 'PATCH')).status, 400)
  await api('books/1/metadata', { seriesNumber: null, seriesTotal: null }, token, 'PATCH')
  assert.deepEqual(environment.metadata.clearFlags, { seriesNumber: true, seriesTotal: true })
  assert.equal((await api('books/1/metadata', { tags: ['Coast', 'coast'] }, token, 'PATCH')).status, 400)
  assert.equal((await api('books/1/metadata', { userId: 2 }, token, 'PATCH')).status, 400)
  environment.denied = true
  assert.equal((await api('books/1/metadata', { title: 'Hidden' }, token, 'PATCH')).status, 403)
})

test('scheduled scans enforce task permissions and forward only supported scan actions', async (t) => {
  const { api, token, environment } = await setup(t)
  assert.equal((await api('enve/tasks', null, token)).status, 403)
  assert.equal((await api('enve/tasks/library-scan', {}, token)).status, 403)
  environment.tasks = true
  const { data: tasks } = await api('enve/tasks', null, token)
  assert.deepEqual(tasks, [
    { id: 'library-scan', name: 'Scan library folders', enabled: true, cronExpression: '0 0 3 * * *',
      last: { status: 'COMPLETED', updatedAt: '2026-12-12T09:00:00Z' } },
    { id: 'bookdrop-scan', name: 'Check the BookDrop inbox', enabled: false, cronExpression: '' },
  ])
  assert.equal((await api('enve/tasks/cleanup-deleted-books', {}, token)).status, 404)
  assert.equal((await api('enve/tasks/bookdrop-scan', { enabled: true, cronExpression: '' }, token, 'PATCH')).status, 400)
  assert.equal((await api('enve/tasks/bookdrop-scan', { enabled: true, cronExpression: '0  15 4 * * MON' }, token, 'PATCH')).status, 200)
  assert.deepEqual(environment.taskSchedule, { enabled: true, cronExpression: '0 15 4 * * MON' })
  assert.equal((await api('enve/tasks/library-scan', {}, token)).data.status, 'ACCEPTED')
  assert.deepEqual(environment.startedTask, { taskType: 'SYNC_LIBRARY_FILES', options: null })
})

test('BookDrop imports files from the selected queue page with upstream metadata and a fallback title', async (t) => {
  const { api, token, environment } = await setup(t)
  const request = { fileIds: [2], libraryId: 7, pathId: 9, page: 1 }
  assert.equal((await api('enve/bookdrop?page=1', null, token)).status, 403)
  assert.equal((await api('enve/bookdrop/import', request, token)).status, 403)
  environment.bookdrop = true
  const { data: queue } = await api('enve/bookdrop?page=1', null, token)
  assert.deepEqual(queue, {
    rows: [{ id: 2, fileName: 'In the inbox.pdf' }], more: false,
    libraries: [{ id: 7, name: 'Local', paths: [{ id: 9, label: 'Folder 1' }] }],
  })
  assert.equal((await api('enve/bookdrop/import', { ...request, page: 0 }, token)).status, 409)
  assert.equal((await api('enve/bookdrop/import', { ...request, pathId: 4 }, token)).status, 404)
  assert.deepEqual((await api('enve/bookdrop/import', request, token)).data, { imported: 1, failed: 0 })
  assert.deepEqual(environment.finalized, { selectAll: false, files: [{
    fileId: 2, libraryId: 7, pathId: 9,
    metadata: { title: 'In the inbox', publisher: 'Fixture', subtitle: 'Original subtitle' },
  }] })
})

test('BookDrop reviews filename metadata and validates the exact queue, account and folder before importing', async t => {
  const { api, token, environment, login } = await setup(t)
  const request = { fileIds: [3, 2], libraryId: 7, pathId: 9, page: 0, pattern: 'series-number-title' }
  const preview = (body = request, actor = token) => api('enve/bookdrop/preview', body, actor)
  const importFiles = (body, actor = token) => api('enve/bookdrop/import', body, actor)
  assert.equal((await preview()).status, 403)
  environment.bookdrop = true
  const other = (await login('two')).accessToken
  environment.dropRows = [
    { id: 2, fileName: 'Coast - 1.5 - Low tide.epub', filePath: '/private/book.epub',
      originalMetadata: { title: 'From file', authors: ['Rowan Vale'], subtitle: 'Unedited' },
      fetchedMetadata: { publisher: 'West Press' } },
    { id: 3, fileName: 'The islands.pdf', originalMetadata: { title: 'The islands' } },
  ]
  const plan = (await preview()).data
  assert.deepEqual(plan.items.map(row => row.id), [3, 2])
  assert.equal(plan.items[0].matched, false)
  assert.equal(plan.items[1].matched, true)
  assert.deepEqual(plan.items[1].metadata, {
    title: 'Low tide', authors: ['Rowan Vale'], publisher: 'West Press', seriesName: 'Coast',
    seriesNumber: 1.5, tags: [], language: null,
  })
  assert.ok(!JSON.stringify(plan).includes('/private'))
  const payload = { ...request, revision: plan.revision, edits: [
    { id: 3, metadata: { authors: ['Rowan Vale'], tags: ['Coast'], seriesNumber: 2 } },
    { id: 2, metadata: { title: 'Low Tide', publisher: null } },
  ] }
  assert.equal((await preview({ ...request, pattern: '(.*)' })).status, 400)
  assert.equal((await preview({ ...request, fileIds: [2, 2] })).status, 400)
  assert.equal((await importFiles(payload, other)).status, 409)
  assert.equal((await importFiles({ ...payload, fileIds: [2, 3] })).status, 409)
  assert.equal((await importFiles({ ...payload, page: 1 })).status, 409)
  assert.equal((await importFiles({ ...payload, pathId: 4 })).status, 404)
  assert.equal((await importFiles({ ...payload, edits: [{ id: 5, metadata: {} }] })).status, 400)
  assert.equal((await importFiles({ ...payload, edits: [{ id: 2, metadata: { src: null } }] })).status, 400)
  assert.equal((await importFiles({ ...payload, edits: [{ id: 2, metadata: { title: '' } }] })).status, 400)
  environment.dropRows[0].fetchedMetadata.publisher = 'East Press'
  assert.equal((await importFiles(payload)).status, 409)
  environment.dropRows[0].fetchedMetadata.publisher = 'West Press'
  environment.demo = true
  assert.equal((await importFiles(payload)).status, 403)
  assert.equal(environment.finalized, undefined)
  environment.demo = false
  environment.dropOutcome = { successfullyImported: 1, failed: 1 }
  const imported = await importFiles(payload)
  assert.deepEqual(imported.data, { imported: 1, failed: 1 })
  assert.deepEqual(environment.finalized.files, [
    { fileId: 3, libraryId: 7, pathId: 9, metadata: {
      title: 'The islands', authors: ['Rowan Vale'], tags: ['Coast'], seriesNumber: 2,
    } },
    { fileId: 2, libraryId: 7, pathId: 9, metadata: {
      title: 'Low Tide', subtitle: 'Unedited', authors: ['Rowan Vale'], publisher: null,
      seriesName: 'Coast', seriesNumber: 1.5,
    } },
  ])
})

test('OPDS keys are revocable and scoped to acquisition and the owning account', async (t) => {
  const { api, token, first, login, environment } = await setup(t)
  assert.equal((await api('opds')).status, 401)
  assert.match((await api('opds')).headers.get('www-authenticate'), /^Basic/)
  assert.equal((await api('opds', null, token)).status, 401)
  assert.equal((await api('enve/opds-keys', { label: 'Reader', password: 'test' }, token)).status, 403)
  environment.opds = true
  const created = await api('enve/opds-keys', { label: 'Reader', password: 'test' }, token)
  assert.equal(created.status, 200)
  const { id, username, password } = created.data
  assert.equal(username, 'enve')
  assert.match(password, /^[\w-]{43}$/)
  const basic = { Authorization: 'Basic ' + Buffer.from(username + ':' + password).toString('base64') }
  const request = (path) => api(path, null, '', 'GET', basic)
  assert.equal((await request('auth/me')).status, 401)
  const catalog = await request('opds')
  assert.match(catalog.headers.get('content-type'), /^application\/atom\+xml/)
  assert.match(catalog.data, /rel="http:\/\/opds-spec.org\/acquisition"/)
  assert.match(catalog.data, /rel="next"/)
  assert.equal((await request('opds/books/1/files/2')).status, 403)
  environment.download = true
  assert.equal((await request('opds/books/1/files/2')).data, 'download')
  assert.equal((await request('opds/books/2/files/2')).status, 404)
  const other = (await login('two')).accessToken
  assert.deepEqual((await api('enve/opds-keys', null, other)).data, [])
  await api('enve/opds-keys/' + id, null, other, 'DELETE')
  assert.equal((await request('opds')).status, 200)
  assert.equal((await api('auth/logout', { refreshToken: first.refreshToken }, token)).status, 200)
  assert.equal((await request('opds')).status, 200)
  const signedIn = (await login()).accessToken
  const listed = (await api('enve/opds-keys', null, signedIn)).data
  assert.equal(listed[0].label, 'Reader')
  assert.equal(listed[0].password, undefined)
  await api('enve/opds-keys/' + id, null, signedIn, 'DELETE')
  assert.equal((await request('opds')).status, 401)
})

test('paged editions stream only their own PDF ranges and comic pages', async (t) => {
  const { api, token, environment } = await setup(t)
  environment.paged = true
  const pdf = 'books/1/files/1001/pages'
  const comic = 'books/1/files/1002/pages'
  await api('books/1', null, token)
  const document = (await api(pdf, null, token)).data
  const pages = (await api(comic, null, token)).data
  assert.equal(document.kind, 'PDF')
  assert.deepEqual(pages, { kind: 'CBX', version: pages.version, count: 2 })
  assert.equal((await api(pdf + '/' + document.version + '/document')).status, 401)
  const partial = await api(pdf + '/' + document.version + '/document', null, token, 'GET', { Range: 'bytes=0-3' })
  assert.equal(partial.status, 206)
  assert.equal(partial.data, '%PDF')
  assert.equal((await api(comic + '/' + pages.version + '/2', null, token)).data, 'comic')
  assert.equal((await api('books/2/files/1001/pages', null, token)).status, 404)
  environment.changed = true
  assert.equal((await api(pdf + '/' + document.version + '/document', null, token)).status, 412)
  environment.denied = true
  assert.equal((await api(comic + '/' + pages.version + '/2', null, token)).status, 404)
})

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

test('audiobook export advertises its capability and checks download permission and catalog access', async (t) => {
  const exportDirectory = await mkdtemp(join(tmpdir(), 'enve-export-http-'))
  const { api, token, environment } = await setup(t, { exportDirectory })
  t.after(() => rm(exportDirectory, { recursive: true, force: true }))
  assert.ok((await api('enve')).data.features.includes('m4b-export'))
  const job = 'audiobooks/1/export-m4b'
  assert.equal((await api(job, {})).status, 401)
  assert.equal((await api(job, {}, token)).status, 403)
  environment.download = true
  environment.demo = true
  assert.equal((await api(job, {}, token)).status, 403)
  assert.equal((await api('auth/me', null, token)).data.canExportAudio, false)
  environment.demo = false
  assert.equal((await api('auth/me', null, token)).data.canExportAudio, true)
  const id = '00000000-0000-4000-8000-000000000001'
  assert.equal((await api(job + '/' + id, null, token)).status, 404)
  assert.equal((await api(job + '/' + id + '/download', null, token, 'HEAD')).status, 405)
  environment.denied = true
  assert.equal((await api(job, {}, token)).status, 403)
})

const hasAudioEncoder = ['ffmpeg', 'ffprobe'].every((tool) =>
  spawnSync(tool, ['-version'], { stdio: 'ignore' }).status === 0)

test('browser-compatible audio is shared by authorized listeners, keeps original bytes and rechecks range access',
  { skip: !hasAudioEncoder }, async (t) => {
    const scratch = await mkdtemp(join(tmpdir(), 'enve-compatible-http-'))
    const compatibleAudioDirectory = join(scratch, 'cache')
    const source = join(scratch, 'lossless.m4a')
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=10',
      '-c:a', 'alac', source])
    const { api, token, environment, login } = await setup(t, { compatibleAudioDirectory })
    t.after(() => rm(scratch, { recursive: true, force: true }))
    environment.compatibilitySource = await readFile(source)
    environment.compatibilityHang = true
    const book = 'audiobooks/1/'
    const { assets, revision } = (await api(book + 'manifest', null, token)).data
    const asset = book + 'assets/' + assets[1].assetId
    const prepare = asset + '/compatible'
    const content = prepare + '/content'
    assert.ok((await api('enve')).data.features.includes('audio-compatible-v1'))
    assert.equal((await api('auth/me', null, token)).data.canUseCompatibleAudio, true)
    assert.equal((await api(prepare, null, undefined, 'POST')).status, 401)
    assert.equal((await api(content, null, token)).status, 404)
    assert.equal((await api(prepare, null, token, 'POST')).status, 202)
    assert.equal((await api(book + 'assets/' + assets[0].assetId + '/compatible', null, token, 'POST')).status, 429)
    const other = (await login('two')).accessToken
    assert.equal((await api(prepare, null, other, 'POST')).status, 202)
    for (let i = 0; !environment.finishCompatibility && i < 20; ++i) await delay(25)
    environment.finishCompatibility()
    let ready
    for (let i = 0; i < 60; ++i) {
      ready = await api(prepare, null, token)
      if (ready.status !== 202) break
      await delay(50)
    }
    assert.deepEqual([ready.status, ready.data], [200, { state: 'ready' }])
    assert.equal(environment.compatibilityReads, 1)
    const partial = await api(content, null, other, 'GET', { Range: 'bytes=25-36' })
    assert.equal(partial.status, 206)
    assert.equal(partial.headers.get('content-type'), 'audio/mpeg')
    assert.equal(partial.headers.get('content-length'), '12')
    assert.match(partial.headers.get('content-range'), /^bytes 25-36\/\d+$/)
    const head = await api(content, null, token, 'HEAD', { Range: 'bytes=-40' })
    assert.equal(head.status, 206)
    assert.equal(head.headers.get('content-length'), '40')
    assert.equal(head.data, '')
    assert.equal((await api(content, null, token, 'GET', { Range: 'bytes=-0' })).status, 416)
    const [cached] = await readdir(compatibleAudioDirectory)
    assert.match(cached, /^[a-f0-9]{64}\.mp3$/)
    const codec = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries',
      'stream=codec_name', '-of', 'csv=p=0', join(compatibleAudioDirectory, cached)], { encoding: 'utf8' }).trim()
    assert.equal(codec, 'mp3')
    const original = await api(asset + '/content', null, token, 'GET', { Range: 'bytes=2-4' })
    assert.equal(original.data, 'abc')
    assert.equal((await api(book + 'manifest', null, token)).data.revision, revision)
    environment.hostedLost = true
    assert.equal((await api(content, null, other)).status, 403)
    environment.hostedLost = false
    environment.trackLength = 11000
    assert.equal((await api(content, null, token)).status, 404)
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
  assert.ok(identity.features.includes('listening-history-v1'))
  assert.equal(identity.features.includes('kobo-store-sync-v1'), false)
  const { routes, basePath, limits } = (await api('enve/endpoints')).data
  assert.equal(basePath, 'api/v1/')
  assert.equal(limits.positionBatch, 50)
  assert.equal(limits.listeningPage, 100)
  assert.equal(limits.listeningExport, 10000)
  assert.ok(routes.GET.includes('enve/listening-history'))
  assert.ok(routes.GET.includes('enve/listening-history/export'))
  assert.equal(limits.bulkMetadata, 50)
  assert.ok(routes.GET.includes('books/series'))
  assert.ok(routes.GET.includes('books/series/volumes'))
  assert.ok(routes.POST.includes('books/metadata/bulk/preview'))
  assert.ok(routes.PUT.includes('books/metadata/bulk'))
  assert.ok(routes.GET.includes('enve/hearth'))
  assert.ok(routes.POST.includes('clubs/{clubId}/discuss'))
  assert.ok(routes.PUT.includes('audiobooks/{bookId}/playback-state'))
  assert.ok(routes.PUT.includes('enve/kobo-keys/{keyId}/store'))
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

test('account listening history and downloads enforce current catalog permissions', async t => {
  const { api, token, login, environment } = await setup(t)
  const path = 'enve/listening-history'
  const json = path + '/export?format=json'
  for (const route of [path, json]) assert.equal((await api(route)).status, 401)
  await api('books/1', null, token)
  const session = {
    sessionId: 'enve-mobile', startedAt: time(600), endedAt: time(1),
    sessionType: 'listen', source: 'ios', durationSeconds: 300, endProgress: 36,
  }
  for (let i = 0; i < 2; i++) assert.equal((await api('books/files/3/sessions', session, token)).status, 204)
  const history = (await api(path + '?pageSize=1&source=ios', null, token)).data
  assert.equal(history.total, 1)
  assert.equal(history.totalSeconds, 300)
  assert.equal(history.items[0].endProgress, 36)
  assert.deepEqual((await api(json, null, token)).data, history.items)
  const csv = await api(path + '/export?format=csv', null, token)
  assert.match(csv.headers.get('content-disposition'), /attachment.*enve-listening-history\.csv/)
  assert.match(csv.data, /ios/)
  const other = (await login('two')).accessToken
  assert.deepEqual((await api(json, null, other)).data, [])
  environment.hiddenIds = [1]
  assert.deepEqual((await api(json, null, token)).data, [])
  assert.equal((await api(path, null, token)).data.total, 0)
  assert.equal((await api('enve/reading-statistics', null, token)).data.listeningSeconds, 0)
  assert.ok((await api('enve/listening-week', null, token)).data.days.every(day => day.seconds === 0))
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

test('Discover passes exclusions and inclusive ranges to catalog, suggestions and private shelf queries', async t => {
  const { api, token, login, environment } = await setup(t)
  const rules = {
    tags: ['Coast'], facets: { language: 'en' },
    exclude: { tag: ['History'], author: ['A. Lane', 'Rios, K.'] },
    ranges: { publishedYear: { min: 1980, max: 2026 }, pageCount: { max: 200 },
      fileSizeKiB: { min: 0 }, ageRating: { min: 12, max: 12 } },
  }
  const expected = ['+tag:Coast', 'language:en', '-tag:History', '-author:A. Lane', '-author:Rios, K.',
    'published_year:1980..2026', 'page_count:*..200', 'file_size:0..*', 'age_rating:12..12']
  const page = await api('libraries/7/books', { ...rules, pagination: { page: 1, size: 20 } }, token)
  assert.equal(page.status, 200)
  assert.deepEqual(environment.lastQuery.getAll('facet'), ['library:7', ...expected])
  assert.equal(environment.lastQuery.get('page'), '1')
  const params = new URLSearchParams({ tags: 'Coast', language: 'en', 'exclude.tag': 'History' })
  for (const author of rules.exclude.author) params.append('exclude.author', author)
  for (const [field, range] of Object.entries(rules.ranges))
    for (const [side, value] of Object.entries(range)) params.set(side + '.' + field, value)
  const suggestions = await api('books/facets/tag?' + params, null, token)
  assert.equal(suggestions.status, 200)
  assert.deepEqual(environment.facets.getAll('facet'), expected)
  assert.deepEqual(suggestions.data.items, [])
  const shelf = (await api('smart-scopes', { name: 'Quick reads', rules }, token)).data
  assert.deepEqual(shelf.rules, { ...rules, format: null })
  const path = 'smart-scopes/' + shelf.id
  assert.equal((await api(path + '/books/query', {}, (await login('two')).accessToken)).status, 404)
  await api(path + '/books/query', { q: 'Volume', ranges: {}, exclude: {} }, token)
  assert.deepEqual(environment.lastQuery.getAll('facet'), expected)
  assert.equal(environment.lastQuery.get('query'), 'Volume')
  const edit = async (revision, rules) => api(path, { revision, rules }, token, 'PATCH')
  assert.equal((await edit(1, { exclude: { series: ['Harbor, Volume 1'] } })).status, 200)
  await api(path + '/books/query', {}, token)
  assert.deepEqual(environment.lastQuery.getAll('facet'), ['-series:Harbor, Volume 1', ''])
  assert.equal((await edit(2, { ranges: { publishedYear: { max: 2000 } } })).status, 200)
  await api(path + '/books/query', {}, token)
  assert.deepEqual(environment.lastQuery.getAll('facet'), ['published_year:*..2000'])
})

test('filter validation rejects ambiguous, out-of-bounds or unsupported shelf rules', async t => {
  const { api, token } = await setup(t)
  for (const rules of [
    { ranges: null }, { ranges: [] }, { ranges: { year: { min: 1990 } } },
    { ranges: { pageCount: { min: 5, max: 4 } } }, { ranges: { fileSizeKiB: { min: -1 } } },
    { ranges: { ageRating: { max: 256 } } }, { ranges: { publishedYear: { min: 10000 } } },
    ...[null, {}, [], '0', { max: 1.5 }, { min: null }, { min: 0 }, { min: '1' }, { start: 3 }]
      .map(pageCount => ({ ranges: { pageCount } })),
    ...[null, [], { tag: [] }, { library: ['7'] }, { genre: 'History' }, { author: [''] },
      { tag: ['coast', ' COAST '] }, { author: ['One'], tag: Array.from({ length: 10 }, (_, i) => String(i)) }]
      .map(exclude => ({ exclude })),
    { tags: ['A'], exclude: { tag: ['a'] } }, { facets: { author: 'River' }, exclude: { author: ['river'] } },
  ]) {
    assert.equal((await api('books/query', rules, token)).status, 400, JSON.stringify(rules))
    assert.equal((await api('smart-scopes', { name: 'Invalid', rules }, token)).status, 400)
  }
  for (const param of ['min.pageCount=1&min.pageCount=2', 'max.fileSizeKiB=', 'min.ageRating=1e2',
    'max.constructor=1', 'exclude.__proto__=Hidden', 'exclude.tag.inject=Hidden', 'exclude.library=1'])
    assert.equal((await api('books/facets/series?' + param, null, token)).status, 400, param)
  assert.deepEqual((await api('smart-scopes', null, token)).data, [])
})

test('series list and detail share scoped, edition-aware gaps and recheck access', async t => {
  const { api, token, environment } = await setup(t)
  const root = 'books/series'
  const detail = root + '/volumes?series=Harbor%2C+Volume+1'
  environment.series = [1, 3, 3]
  assert.equal((await api(root)).status, 401)
  const result = await api(root + '?search=har&format=EPUB&library=7&gaps=1', null, token)
  assert.equal(result.status, 200)
  assert.deepEqual(environment.facets.getAll('facet'), ['library:7', 'file_type:EPUB'])
  assert.equal(environment.facets.get('search'), 'har')
  assert.deepEqual(environment.lastQuery.getAll('facet'), ['library:7', 'file_type:EPUB', 'series:Harbor, Volume 1'])
  assert.equal(result.data.hasMore, true)
  const [summary] = result.data.items
  assert.deepEqual(summary.missing, [2, 4, 5])
  assert.equal(summary.owned, 2)
  const { data } = await api(detail, null, token)
  assert.deepEqual(environment.lastQuery.getAll('facet'), ['series:Harbor, Volume 1', ''])
  assert.deepEqual(data.summary, summary)
  assert.deepEqual(data.items.map(item => item.editions.map(row => row.id)), [[1], [], [2, 3], [], []])
  environment.series = [1, 2, 3, 4, 5]
  assert.deepEqual((await api(root + '?gaps=1', null, token)).data.items, [])
  for (const url of [root + '?search=' + 'a'.repeat(101), root + '?gaps=0', root + '?library=-1',
    root + '?page=2&page=3', root + '?format=other', detail + '&gaps=1', root + '/volumes?series='])
    assert.equal((await api(url, null, token)).status, 400)
  environment.denied = true
  assert.equal((await api(detail, null, token)).status, 403)
  assert.equal((await api(root, null, token)).status, 403)
})

test('Discover restricts suggestions to the active filters and saves exact matches as private smart shelves', async t => {
  const { api, token, login, environment } = await setup(t)
  const params = new URLSearchParams({ author: 'M. Lane', genre: 'History', tags: 'Coast', library: 7, search: 'har', page: 1 })
  const response = await api('books/facets/series?' + params, null, token)
  assert.deepEqual(response.data, { items: [{ name: 'Harbor, Volume 1', bookCount: 3 }], hasMore: true })
  assert.deepEqual(environment.facets.getAll('facet'), ['library:7', '+tag:Coast', 'author:M. Lane', 'genre:History'])
  assert.equal(environment.facets.get('page'), '1')
  assert.equal(environment.facets.get('search'), 'har')
  const facets = { series: response.data.items[0].name }
  const shelf = (await api('smart-scopes', { name: 'Harbor', rules: { facets } }, token)).data
  assert.deepEqual(shelf.rules.facets, facets)
  const path = 'smart-scopes/' + shelf.id + '/books/query'
  assert.equal((await api(path, {}, (await login('two')).accessToken)).status, 404)
  assert.equal((await api(path, {}, token)).status, 200)
  assert.deepEqual(environment.lastQuery.getAll('facet'), ['series:Harbor, Volume 1', ''])
  assert.equal(environment.lastQuery.get('sort'), 'seriesNumber,title')
  const sort = [{ field: 'seriesName', dir: 'asc' }]
  await api('books/query', { sort, facets: { narrator: 'Sky', publisher: 'Sea', mood: 'Calm', language: 'en' } }, token)
  assert.equal(environment.lastQuery.get('sort'), 'seriesName,seriesNumber,title')
  assert.deepEqual(environment.lastQuery.getAll('facet'), ['narrator:Sky', 'publisher:Sea', 'mood:Calm', 'language:en'])
  for (const invalid of [null, [], { series: 7 }, { author: ' ' }, { library: '1' }, { publisher: 'x'.repeat(513) }])
    assert.equal((await api('books/query', { facets: invalid }, token)).status, 400)
  assert.equal((await api('books/facets/private', null, token)).status, 400)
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

test('the pending-write account assertion matches the authenticated account before a write', async (t) => {
  const { api, token } = await setup(t)
  assert.equal((await api('reading-progress', { writes: [write()] }, token, 'PUT', { 'X-Enve-Account-Id': '2' })).status, 401)
  assert.deepEqual((await api('reading-progress?bookId=1', null, token)).data.items[0].text, {})
  const applied = await api('reading-progress', { writes: [write()] }, token, 'PUT', { 'X-Enve-Account-Id': '1' })
  assert.equal(applied.data.results[0].status, 'saved')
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

async function pairedMarks(t) {
  const fixture = await setup(t, { origin: 'https://library.example.net' })
  const { api, root, token, environment } = fixture
  Object.assign(environment, {
    kobo: true, koboShelf: true,
    converted: chapterArchive(locator.href, '<html><body><span class="koboSpan" id="kobo.1.1">Sample chapter</span></body></html>'),
  })
  async function pair(label) {
    const key = (await api('enve/kobo-keys', { label, password: 'test' }, token)).data
    const base = root + '/api/kobo/' + key.password
    const content = base + '/api/v3/content/'
    const path = content + '1/annotations'
    const headers = { 'Content-Type': 'application/json' }
    return {
      key,
      events: (Events) => fetch(base + '/v1/analytics/event', { method: 'POST', headers, body: JSON.stringify({ Events }) }),
      rate: (stars) => fetch(base + '/v1/products/1/rating/' + stars, { method: 'POST' }),
      download: async () => (await fetch(base + '/v1/books/1/download')).arrayBuffer(),
      pull: (etag) => fetch(path, { headers: etag ? { 'If-None-Match': etag } : {} }),
      push: (body) => fetch(path, { method: 'PATCH', headers, body: JSON.stringify(body) }),
      changes: async (etag) => {
        const response = await fetch(content + 'checkforchanges', {
          method: 'POST', headers, body: JSON.stringify(etag ? [{ ContentId: '1', etag }] : []),
        })
        assert.equal(response.status, 200)
        return response.json()
      },
    }
  }
  const span = {
    chapterFilename: locator.href, chapterTitle: 'The cove',
    startPath: 'span#kobo\\.1\\.1', startChar: 0, endPath: 'span#kobo\\.1\\.1', endChar: 6,
  }
  const highlight = {
    id: 'shore-1', type: 'highlight', highlightedText: 'Sample', highlightColor: '#C6E09E',
    location: { span }, clientLastModifiedUtc: time(90),
  }
  const bookmark = {
    id: 'shore-2', type: 'dogear', highlightedText: '', clientLastModifiedUtc: time(80),
    location: { span: { ...span, startChar: 7, endChar: 7 } },
  }
  return { ...fixture, pair, highlight, bookmark, device: await pair('Kobo') }
}

test('a replacement needs a fresh confirmation on each Kobo before marks and activity resume', async (t) => {
  const { api, token, device, pair, environment, highlight, login } = await pairedMarks(t)
  const second = await pair('Other reader')
  const path = 'enve/kobo-replacements'
  const pending = async () => (await api(path, null, token)).data.items
  const confirm = async (copy, owner = token) => (await api(path + '/confirm', copy, owner)).status
  const download = async (reader) => {
    await reader.download()
    await reader.pull()
  }
  await download(device)
  await download(second)
  await download(device)
  assert.deepEqual(await pending(), [])
  environment.epubFileId = 101
  await download(device)
  const [first] = await pending()
  assert.equal(first.format, 'KEPUB')
  assert.equal(first.deviceId, device.key.id)
  assert.equal(first.bookId, 1)
  assert.equal((await device.pull()).status, 409)
  assert.equal((await device.push({ annotations: [highlight] })).status, 409)
  assert.equal((await device.rate(4)).status, 404)
  assert.deepEqual(await device.changes(), [])
  assert.equal(await confirm(first, (await login('two')).accessToken), 403)
  assert.equal(await confirm({ ...first, deviceId: second.key.id }), 404)
  await download(device)
  assert.deepEqual(await pending(), [first])
  environment.epubFileId = 102
  assert.deepEqual(await pending(), [])
  assert.equal(await confirm(first), 404)
  await download(device)
  await download(second)
  assert.equal(await confirm(first), 409)
  const [fresh, other] = await pending()
  assert.notEqual(fresh.revision, first.revision)
  assert.equal(other.deviceId, second.key.id)
  assert.equal(await confirm({ ...other, revision: fresh.revision }), 409)
  environment.koboShelf = false
  assert.deepEqual(await pending(), [])
  assert.equal(await confirm(fresh), 404)
  environment.koboShelf = true
  assert.equal(await confirm(fresh), 204)
  assert.equal(await confirm(fresh), 404)
  assert.deepEqual(await pending(), [other])
  assert.equal((await second.pull()).status, 409)
  assert.equal((await device.push({ annotations: [highlight] })).status, 204)
  assert.deepEqual((await (await device.pull()).json()).annotations, [])
  const recent = { ...highlight, clientLastModifiedUtc: new Date().toISOString() }
  assert.equal((await device.push({ annotations: [recent] })).status, 204)
  assert.equal((await (await device.pull()).json()).annotations[0].id, highlight.id)
  await api('enve/kobo-keys/' + second.key.id, null, token, 'DELETE')
  assert.deepEqual(await pending(), [])
  assert.equal(await confirm(other), 404)
})

test('Kobo marks preserve exact passages, resolve edits and acknowledge deletions without resurrecting them', async (t) => {
  const { api, token, device, highlight, bookmark } = await pairedMarks(t)
  const read = async (kind) => (await api('books/1/' + kind, null, token)).data
  assert.equal((await device.pull()).status, 404)
  await device.download()
  const body = { updatedAnnotations: [highlight, bookmark] }
  assert.equal((await device.push(body)).status, 204)
  assert.equal((await device.push(body)).status, 204)
  const notes = await read('annotations')
  assert.equal(notes.length, 1)
  assert.equal(notes[0].locator.text.highlight, 'Sample')
  assert.equal(notes[0].color, highlight.highlightColor)
  assert.equal(notes[0].origin, 'kobo')
  const [saved] = await read('bookmarks')
  assert.equal(saved.title, 'The cove')
  assert.equal(saved.locator.text.highlight, 'chapter')
  const initial = await device.pull()
  assert.equal(initial.status, 200)
  const tag = initial.headers.get('etag')
  assert.deepEqual((await initial.json()).annotations.map((row) => row.id), ['shore-1', 'shore-2'])
  assert.deepEqual(await device.changes(), ['1'])
  assert.deepEqual(await device.changes(tag), [])
  assert.equal((await device.pull(tag)).status, 304)
  assert.equal((await device.push(body)).status, 204)
  assert.deepEqual(await device.changes(tag), [])
  const edit = await api('books/1/annotations/' + notes[0].id, { note: 'New note' }, token, 'PATCH')
  assert.equal(edit.status, 200)
  assert.equal((await device.push({ deletedAnnotationIds: [highlight.id] })).status, 204)
  assert.equal((await device.push(body)).status, 204)
  assert.equal((await read('annotations'))[0].note, 'New note')
  const newer = await device.pull(tag)
  const updated = newer.headers.get('etag')
  assert.notEqual(updated, tag)
  assert.equal((await newer.json()).annotations[0].noteText, 'New note')
  assert.deepEqual(await device.changes(tag), ['1'])
  assert.deepEqual(await device.changes(updated), [])
  await api('books/1/annotations/' + notes[0].id, null, token, 'DELETE')
  assert.deepEqual(await device.changes(updated), ['1'])
  assert.equal((await device.push(body)).status, 204)
  assert.deepEqual(await read('annotations'), [])
  const removed = await device.pull()
  assert.deepEqual((await removed.json()).annotations.map((row) => row.id), [bookmark.id])
  assert.deepEqual(await device.changes(removed.headers.get('etag')), [])
  const note = { ...bookmark, type: 'note', noteText: 'Marked at sea', clientLastModifiedUtc: time(5) }
  assert.equal((await device.push({ updatedAnnotations: [note] })).status, 204)
  assert.equal((await read('bookmarks'))[0].note, 'Marked at sea')
  assert.equal((await device.push({ deletedAnnotationIds: [bookmark.id] })).status, 204)
  assert.deepEqual(await read('bookmarks'), [])
})

test('Kobo sharing requires opt-in per account, keeps links per key and stops on access or edition loss', async (t) => {
  const { api, token, device, environment, pair, login } = await pairedMarks(t)
  const settings = 'enve/kobo-mark-settings'
  const update = (sendMarks, revision) => api(settings, { sendMarks, revision }, token, 'PUT')
  assert.equal((await api(settings, null, (await login('two')).accessToken)).status, 403)
  assert.deepEqual((await api(settings, null, token)).data, { sendMarks: false, revision: 0 })
  await device.download()
  const position = { ...locator, text: { before: 'Sample ', highlight: 'chapter' } }
  const { data: added } = await api('books/1/annotations', {
    text: 'chapter', style: 'highlight', color: '#F5921A', note: 'From Enve', bookFileId: 2, locator: position,
  }, token)
  assert.deepEqual(await device.changes(), [])
  const empty = await device.pull()
  assert.deepEqual((await empty.json()).annotations, [])
  assert.equal((await update(true, 0)).status, 200)
  assert.equal((await update(false, 0)).status, 409)
  assert.deepEqual(await device.changes(empty.headers.get('etag')), ['1'])
  const shared = await device.pull()
  const [highlight] = (await shared.json()).annotations
  assert.equal(highlight.noteText, 'From Enve')
  assert.equal(highlight.location.span.startChar, 7)
  assert.equal(highlight.location.span.endChar, 14)
  assert.deepEqual(await device.changes(shared.headers.get('etag')), [])
  assert.equal((await update(false, 1)).status, 200)
  const other = await pair('Second key')
  await other.download()
  assert.deepEqual((await (await other.pull()).json()).annotations, [])
  await api('books/1/annotations/' + added.id, { note: 'Still linked' }, token, 'PATCH')
  assert.equal((await (await device.pull()).json()).annotations[0].noteText, 'Still linked')
  environment.koboShelf = false
  assert.equal((await device.pull()).status, 404)
  assert.deepEqual(await device.changes(), [])
  environment.koboShelf = true
  environment.changed = true
  assert.equal((await device.pull()).status, 404)
  assert.equal((await device.push({ deletedAnnotationIds: [highlight.id] })).status, 404)
  environment.changed = false
  await api('enve/kobo-keys/' + device.key.id, null, token, 'DELETE')
  assert.equal((await device.pull()).status, 401)
})

test('a malformed Kobo range rolls back the entire patch and invalidated content cannot be synced', async (t) => {
  const { api, token, device, highlight, bookmark, environment } = await pairedMarks(t)
  await device.download()
  const invalid = { ...highlight, highlightedText: 'Wrong' }
  assert.equal((await device.push({ updatedAnnotations: [bookmark, invalid] })).status, 422)
  assert.deepEqual((await api('books/1/bookmarks', null, token)).data, [])
  assert.equal((await device.push({ annotations: [{ ...highlight, clientLastModifiedUtc: time(-600) }] })).status, 400)
  environment.denied = true
  assert.notEqual((await device.push({ annotations: [highlight] })).status, 204)
})

test('Kobo reading sessions survive split and replayed event batches without changing progress or listening time', async (t) => {
  const { device, pair, token, api, environment } = await pairedMarks(t)
  const other = await pair('Another reader')
  await device.download()
  await other.download()
  const open = { Id: 'a', EventType: 'OpenContent', Timestamp: time(200), Attributes: { volumeid: '1', progress: '25' } }
  const leave = { Id: 'b', EventType: 'LeaveContent', Timestamp: time(140), Attributes: { volumeid: '1', progress: '23' },
    Metrics: { SecondsRead: 51, IdleTime: 9 } }
  const history = async () => (await api('books/1/sessions', null, token)).data
  assert.equal((await device.events([open])).status, 200)
  assert.equal((await other.events([{ ...open, Attributes: { volumeid: '1', progress: '80' } }])).status, 200)
  assert.equal((await device.events([leave])).status, 200)
  await device.events([leave, open])
  const sessions = await history()
  assert.equal(sessions.total, 1)
  assert.deepEqual(sessions.items[0], {
    id: sessions.items[0].id, source: 'Kobo', sessionType: 'read', startedAt: open.Timestamp, endedAt: leave.Timestamp,
    bookFileId: 2, format: 'epub', durationSeconds: 51, progressDelta: -2, endProgress: 23,
  })
  await other.events([leave])
  assert.equal((await history()).items.find((row) => row.progressDelta !== -2).progressDelta, -57)
  await device.events([{ ...leave, Id: 'c', Timestamp: time(30), Metrics: { SecondsRead: 12 } }])
  const fallback = (await history()).items[0]
  assert.equal(fallback.progressDelta, null)
  assert.equal(Date.parse(fallback.endedAt) - Date.parse(fallback.startedAt), 12000)
  await device.events([null, { ...leave, Id: 'x', Metrics: { SecondsRead: -1 } },
    { ...leave, Id: 'y', Attributes: { volumeid: '2' } }, { ...leave, Id: 'z', Timestamp: time(-900) }])
  environment.koboShelf = false
  await device.events([{ ...leave, Id: 'removed' }])
  assert.equal((await history()).total, 3)
  assert.ok((await api('enve/listening-week', null, token)).data.days.every((day) => day.seconds === 0))
  assert.deepEqual((await api('reading-progress?bookId=1', null, token)).data.items[0].text, {})
})

test('Kobo ratings use the Enve five-star scale and cannot replace newer user edits on replay', async (t) => {
  const { device, token, api, environment, login } = await pairedMarks(t)
  const rating = async (session = token) => (await api('books/1', null, session)).data.rating
  const item = { EventType: 'RateBook', Attributes: { volumeid: '1' }, Timestamp: time(100), Metrics: { stars: 4 } }
  assert.equal((await device.rate(4)).status, 404)
  await device.download()
  assert.equal((await device.events([item])).status, 200)
  assert.equal(await rating(), 4)
  assert.equal(await rating((await login('two')).accessToken), undefined)
  await device.events([{ ...item, Timestamp: time(30), Metrics: { stars: 0 } }])
  assert.equal(await rating(), null)
  await api('books/1/personal-rating', { rating: 3.5 }, token, 'PATCH')
  await device.events([item, { ...item, Metrics: { stars: 8 } }])
  assert.equal(await rating(), 3.5)
  assert.equal((await device.rate(5)).status, 200)
  assert.equal(await rating(), 5)
  assert.equal((await device.rate(0)).status, 200)
  assert.equal(await rating(), null)
  environment.changed = true
  assert.equal((await device.rate(3)).status, 404)
  assert.equal(await rating(), null)
})

test('Kobo note edits and deletions reach a second reader and stale replays cannot recreate the mark', async (t) => {
  const { device, highlight, pair, api, token } = await pairedMarks(t)
  const second = await pair('Kobo two')
  await device.download()
  await second.download()
  assert.equal((await device.push({ updatedAnnotations: [highlight] })).status, 204)
  assert.deepEqual(await second.changes(), [])
  const empty = await second.pull()
  assert.deepEqual(await second.changes(empty.headers.get('etag')), [])
  await api('enve/kobo-mark-settings', { revision: 0, sendMarks: true }, token, 'PUT')
  assert.deepEqual(await second.changes(), ['1'])
  const copy = await second.pull()
  const [entry] = (await copy.json()).annotations
  assert.equal(entry.id, highlight.id)
  assert.deepEqual(await second.changes(copy.headers.get('etag')), [])
  const edit = { ...entry, type: 'note', noteText: 'Second reader', clientLastModifiedUtc: time(20) }
  assert.equal((await second.push({ annotations: [edit] })).status, 204)
  const updated = await device.pull()
  assert.equal((await updated.json()).annotations[0].noteText, 'Second reader')
  assert.deepEqual(await device.changes(updated.headers.get('etag')), [])
  await second.push({ deletedAnnotations: [{ id: entry.id, clientLastModifiedUtc: time(5) }] })
  assert.deepEqual(await device.changes(updated.headers.get('etag')), ['1'])
  const cleared = await device.pull()
  assert.deepEqual((await cleared.json()).annotations, [])
  await device.push({ annotations: [edit] })
  assert.deepEqual(await device.changes(cleared.headers.get('etag')), [])
  assert.deepEqual((await api('books/1/annotations', null, token)).data, [])
})

function highlightOn(bookId, text, extra = {}) {
  return {
    bookFileId: bookId * 2, text, style: 'highlight', color: '#F5921A',
    locator: { ...locator, text: { highlight: text } }, ...extra,
  }
}

test('Notebook searches visible annotations across books with stable pages, facets and mobile filters', async (t) => {
  const { api, token, login, environment } = await setup(t)
  const get = async (params = '', user = token) => (await api('annotations' + params, null, user)).data
  const { data: first } = await api('books/1/annotations', highlightOn(1, 'L’Étoile du matin', {
    note: 'Low tide', chapterTitle: 'North', style: 'underline',
  }), token)
  const { data: second } = await api('books/2/annotations', highlightOn(2, 'Storm', { color: '#ABCDEF' }), token)
  await api('books/1/bookmarks', { bookFileId: 2, title: 'Private bookmark', locator }, token)
  const page = await get('?pageSize=1&sortBy=book&sortDir=asc')
  assert.equal(page.total, 2)
  assert.equal(page.items[0].id, first.id)
  assert.equal(page.items[0].author, 'Lee')
  assert.equal(page.items[0].positionStatus, 'exact')
  assert.deepEqual(page.stats, { books: 2, withNotes: 1, originBreakdown: [{ origin: 'enve', count: 2 }] })
  assert.equal((await get('?pageSize=1&page=2&sortBy=book&sortDir=asc')).items[0].id, second.id)
  for (const q of ['search=étoile', 'search=TIDE', 'chapter=north', 'search=Volume%201', 'hasNote=true',
    'colors=%23f5921a&styles=underline&origins=enve,kobo', 'bookId=1']) {
    assert.deepEqual((await get('?' + q)).items.map((row) => row.id), [first.id], q)
  }
  assert.equal((await get('?search=lee')).total, 2)
  assert.equal((await get('?dateFrom=2099-02-01')).total, 0)
  assert.equal((await get('?search=%25')).total, 0)
  assert.deepEqual(await get('/books?q=volume%202'), [{ bookId: 2, bookTitle: 'Volume 2', author: 'Lee', count: 1 }])
  assert.equal((await get('/books?q=unknown&selectedId=1'))[0].bookId, 1)
  assert.equal((await get('/' + first.id)).text, first.text)
  assert.equal((await get('', (await login('two')).accessToken)).total, 0)
  for (const q of ['page=0', 'sortBy=bad', 'pageSize=101', 'status=bad', 'hasNote=yes']) {
    assert.equal((await api('annotations?' + q, null, token)).status, 400)
  }
  environment.changed = true
  assert.deepEqual((await get()).items, [])
  assert.deepEqual(await get('/books'), [])
  assert.equal((await api('annotations/' + first.id, null, token)).status, 404)
  assert.equal((await api('annotations/bulk', { ids: [first.id], action: 'trash' }, token)).status, 404)
})

test('highlight trash works with Kobo deletes, restores and stale device echoes', async (t) => {
  const { api, token, device, highlight } = await pairedMarks(t)
  const list = async (status) => (await api('annotations?status=' + status, null, token)).data.items
  await device.download()
  await device.push({ annotations: [highlight] })
  const [saved] = await list('active')
  assert.equal(saved.origin, 'kobo')
  const response = await device.pull()
  const etag = response.headers.get('etag')
  assert.deepEqual(await device.changes(etag), [])
  const path = 'annotations/' + saved.id
  assert.equal((await api(path, null, token, 'DELETE')).status, 409)
  assert.equal((await api('books/1/annotations/' + saved.id, null, token, 'DELETE')).status, 204)
  assert.deepEqual(await list('active'), [])
  assert.ok((await list('trashed'))[0].deletedAt)
  assert.deepEqual(await device.changes(etag), ['1'])
  const empty = await device.pull()
  assert.deepEqual((await empty.json()).annotations, [])
  assert.deepEqual(await device.changes(empty.headers.get('etag')), [])
  assert.equal((await api(path + '/restore', null, token, 'POST')).data.id, saved.id)
  assert.deepEqual(await device.changes(empty.headers.get('etag')), ['1'])
  const restored = await device.pull()
  assert.equal((await restored.json()).annotations[0].id, highlight.id)
  assert.deepEqual(await device.changes(restored.headers.get('etag')), [])
  await device.push({ deletedAnnotationIds: [highlight.id] })
  assert.equal((await list('trashed'))[0].id, saved.id)
  const removed = await device.pull()
  assert.deepEqual((await removed.json()).annotations, [])
  assert.deepEqual(await device.changes(removed.headers.get('etag')), [])
  assert.equal((await api(path + '/restore', null, token, 'POST')).data.id, saved.id)
  assert.deepEqual(await device.changes(removed.headers.get('etag')), ['1'])
  await device.push({ deletedAnnotationIds: [highlight.id] })
  assert.equal((await list('active'))[0].id, saved.id)
  const again = await device.pull()
  assert.equal((await again.json()).annotations[0].id, highlight.id)
  assert.deepEqual(await device.changes(again.headers.get('etag')), [])
  await device.push({ deletedAnnotationIds: [highlight.id] })
  assert.equal((await api(path, null, token, 'DELETE')).status, 204)
  await device.push({ annotations: [highlight] })
  assert.deepEqual(await list('active'), [])
  assert.deepEqual(await list('trashed'), [])
  assert.equal((await api(path + '/restore', {}, token)).status, 404)
})

test('annotation bulk actions are atomic and private and stale note edits cannot overwrite other clients', async (t) => {
  const { api, token, login } = await setup(t)
  const other = (await login('two')).accessToken
  const create = async (name, owner = token) => (await api('books/1/annotations', highlightOn(1, name), owner)).data
  const first = await create('Fog')
  const second = await create('Clouds')
  const third = await create('Storm', other)
  const bulk = (action, ids, extra) => api('annotations/bulk', { ids, action, ...extra }, token)
  const list = async () => (await api('books/1/annotations', null, token)).data
  assert.equal((await bulk('trash', [first.id, third.id])).status, 404)
  assert.equal((await list()).length, 2)
  assert.equal((await bulk('purge', [first.id])).status, 400)
  assert.equal((await bulk('star', [first.id, first.id])).data.affected, 1)
  assert.equal((await api('annotations?starred=true', null, token)).data.total, 1)
  assert.equal((await bulk('unstar', [first.id])).data.affected, 1)
  assert.equal((await bulk('restyle', [first.id, second.id], { style: 'underline', color: '#ABCDEF' })).data.affected, 2)
  const patch = (stamp) => api('books/1/annotations/' + first.id, { note: 'Edited', expectedUpdatedAt: stamp }, token, 'PATCH')
  assert.equal((await patch(first.updatedAt)).status, 409)
  const current = (await list()).find((item) => item.id === first.id)
  assert.equal(current.color, '#ABCDEF')
  assert.equal((await patch(current.updatedAt)).status, 200)
  assert.equal((await bulk('trash', [first.id, second.id])).data.affected, 2)
  assert.equal((await patch(current.updatedAt)).status, 404)
  assert.deepEqual(await list(), [])
  const duplicate = await create('Fog')
  assert.notEqual(duplicate.id, first.id)
  assert.equal((await bulk('restore', [second.id, first.id])).status, 409)
  assert.equal((await list()).length, 1)
  assert.equal((await bulk('restore', [second.id])).data.affected, 1)
  assert.equal((await api('annotations/' + first.id, null, other, 'DELETE')).status, 404)
})

test('annotation exports include the entire filtered set, quote CSV safely and exclude revoked books', async (t) => {
  const { api, token, environment } = await setup(t)
  const all = (format, tail = '') => api('annotations/export?pageSize=1&format=' + format + tail, null, token)
  for (const value of ['=1+1', 'Wind "and" rain', '<script>']) {
    await api('books/1/annotations', highlightOn(1, value, { note: 'line one\nline two' }), token)
  }
  const file = await all('json')
  assert.equal(file.status, 200)
  assert.equal(file.data.length, 3)
  assert.equal(file.data[0].locator.text.highlight, '<script>')
  assert.match(file.headers.get('content-disposition'), /enve-highlights.json/)
  assert.equal((await all('json', '&search=wind')).data.length, 1)
  const csv = (await all('csv')).data
  assert.ok(csv.includes('"\'=1+1"'))
  assert.ok(csv.includes('Wind ""and"" rain'))
  const md = (await all('md')).data
  assert.ok(md.includes('## Volume 1'))
  assert.ok(!md.includes('<script>'))
  assert.equal((await all('html')).status, 400)
  environment.denied = true
  assert.deepEqual((await all('json')).data, [])
})

test('Kobo renewal preserves the working address and sync history while replacing the scoped login', async t => {
  const { api, key, token, login, sync, row, environment } = await storeFixture(t)
  const path = 'enve/kobo-keys/' + key.id
  assert.ok((await api('enve')).data.features.includes('kobo-renewal-v1'))
  const renew = (changes = {}, user = token) => api(path + '/renew', { ...params, ...changes }, user)
  assert.equal((await sync()).status, 200)
  const before = await row()
  const params = { created: before.created, expires: before.expires, password: 'test' }
  assert.equal((await renew({ password: 'bad' })).status, 403)
  assert.equal((await renew({ created: 'stale' })).status, 409)
  assert.equal((await renew({}, (await login('two')).accessToken)).status, 404)
  environment.kobo = false
  assert.equal((await renew()).status, 403)
  environment.kobo = true
  assert.deepEqual(await row(), before)
  const results = await Promise.all([renew(), renew()])
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409])
  const updated = results.find(r => r.status === 200).data
  assert.deepEqual(updated, { id: key.id, expires: updated.expires })
  assert.ok(updated.expires > params.expires)
  assert.deepEqual(await row(), { ...before, expires: updated.expires })
  assert.equal((await sync()).status, 200)
  assert.equal((await renew()).status, 409)
  await api(path, null, token, 'DELETE')
  assert.equal((await renew({ expires: updated.expires })).status, 404)
  assert.equal((await sync()).status, 401)
})

test('Kobo names and completed sync times are independent of keys, paging and recent requests', async (t) => {
  const { api, environment, sync, key, token, row, login } = await storeFixture(t)
  const path = 'enve/kobo-keys/' + key.id
  const original = await row()
  assert.equal(original.lastSync, null)
  const rename = (label, user = token) => api(path, { label, created: original.created, previousLabel: original.label }, user, 'PATCH')
  assert.equal((await rename('  ')).status, 400)
  assert.equal((await rename('Another reader', (await login('two')).accessToken)).status, 403)
  assert.equal((await rename('  Libra Colour  ')).data.label, 'Libra Colour')
  assert.equal((await rename('Stale')).status, 409)
  environment.more = true
  assert.equal((await sync()).status, 200)
  assert.equal((await row()).lastSync, null)
  environment.more = false
  assert.equal((await sync()).status, 200)
  const reader = await row()
  assert.ok(reader.lastSync > 0)
  assert.equal(reader.label, 'Libra Colour')
  assert.ok(!JSON.stringify(reader).includes(key.password))
  environment.more = true
  for (let i = 0; i < 31; i++) await sync()
  assert.equal((await row()).lastSync, reader.lastSync)
  assert.equal((await api('enve/kobo-activity', null, token)).data[0].device, reader.label)
  await api(path, null, token, 'DELETE')
  assert.equal((await rename('Gone')).status, 404)
})

test('shared chapters follow the audio edition, retain playback and require a fresh edit revision', async (t) => {
  const { api, environment, login, token } = await setup(t)
  const root = 'audiobooks/1/'
  const manifest = async () => (await api(root + 'manifest', null, token)).data
  const before = await manifest()
  const edit = (chapters, chapterRevision = before.chapterRevision) =>
    api(root + 'chapters', { chapters, chapterRevision }, token, 'PUT')
  const first = { title: 'Opening', startMs: 0 }
  const chapters = [first, { title: 'End', startMs: 12765 }]
  assert.equal((await edit(chapters)).status, 403)
  environment.admin = true
  environment.demo = true
  assert.equal((await edit(chapters)).status, 403)
  environment.demo = false
  for (const bad of [[], [null], [first, first], [chapters[1]], [{ ...first, title: '  ' }],
    [first, { ...first, startMs: 20000 }], [first, { ...first, startMs: 1.2 }], Array(2001).fill(first)]) {
    assert.equal((await edit(bad)).status, 400)
  }
  const saved = await api(root + 'playback-state', {
    assetId: before.assets[1].assetId, positionMs: 123, baseRevision: 0, manifestRevision: before.revision,
    operationId: crypto.randomUUID(), capturedAt: time(1),
  }, token, 'PUT')
  assert.equal(saved.data.globalPositionMs, 10123)
  const results = await Promise.all([edit(chapters), edit(chapters)])
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409])
  const after = await manifest()
  assert.equal(after.chaptersEdited, true)
  assert.deepEqual(after.chapters, chapters)
  assert.equal(after.revision, before.revision)
  assert.deepEqual(after.assets, before.assets)
  assert.deepEqual((await api(root + 'playback-state', null, token)).data, saved.data)
  const second = (await login('two')).accessToken
  assert.deepEqual((await api('books/1', null, second)).data.audioMetadata.chapters, chapters)
  environment.denied = true
  assert.equal((await edit(null, after.chapterRevision)).status, 403)
  environment.denied = false
  environment.trackLength = 15000
  assert.equal((await manifest()).chaptersEdited, false)
  assert.equal((await edit(null, after.chapterRevision)).status, 409)
  environment.trackLength = 10000
  const reset = (await edit(null, after.chapterRevision)).data
  assert.equal(reset.chaptersEdited, false)
  assert.deepEqual(reset.chapters, before.chapters)
  assert.equal((await edit(chapters)).status, 409)
})

test('custom fields are shared within book access, unique and protected by edit permission and revision', async t => {
  const { api, token, environment, login } = await setup(t)
  const other = (await login('two')).accessToken
  const route = 'books/1/custom-fields'
  const get = () => api(route, null, other)
  const set = (fields, revision = 0) => api(route, { fields, revision }, token, 'PUT')
  const field = { name: 'Shelf code', value: 'A-101' }
  assert.ok((await api('enve')).data.features.includes('custom-fields-v1'))
  assert.deepEqual((await get()).data, { fields: [], revision: 0, canEdit: false })
  assert.equal((await set([field])).status, 403)
  environment.admin = environment.demo = true
  assert.equal((await set([field])).status, 403)
  environment.demo = false
  for (const fields of [
    [null], [{ name: ' ', value: 'A' }], [{ name: 'A', value: '' }],
    [{ name: 'A', value: 'A\nB' }], [field, { name: ' ＳHELF CODE ', value: 'duplicate' }],
    [{ name: 'A'.repeat(65), value: 'ok' }], [{ name: 'A', value: 'v'.repeat(501) }],
    Array.from({ length: 21 }, (_, i) => ({ name: String(i), value: 'v' })),
  ]) assert.equal((await set(fields)).status, 400)
  const next = [field, { name: 'Print', value: '1' }]
  const race = await Promise.all([set(next), set(next)])
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409])
  environment.admin = false
  assert.deepEqual((await get()).data, { fields: next, revision: 1, canEdit: false })
  environment.siteAdmin = true
  environment.denied = true
  assert.equal((await get()).status, 403)
  assert.equal((await set([], 1)).status, 403)
  environment.denied = false
  assert.deepEqual((await set([], 1)).data, { fields: [], revision: 2, canEdit: true })
  assert.equal((await set(next)).status, 409)
})

test('custom field searches respect visibility, sort and page boundaries, edition groups and live smart shelves', async t => {
  const { api, token, environment } = await setup(t)
  environment.admin = true
  environment.matches = [3, 2, 1]
  const set = (id, value, revision = 0) => api('books/' + id + '/custom-fields',
    { fields: [{ name: 'Café', value }], revision }, token, 'PUT')
  assert.equal((await set(1, 'North_100%')).status, 200)
  assert.equal((await set(2, 'North')).status, 200)
  const rule = { name: 'Cafe\u0301', value: 'NORTH', match: 'contains' }
  const query = (customField, params) => api('libraries/7/books', {
    customField, tags: ['Coast'], sort: [{ field: 'title', dir: 'asc' }], ...params,
  }, token)
  for (const invalid of [null, {}, { ...rule, match: 'unknown' }, { ...rule, match: 'exact', value: '' }])
    assert.equal((await query(invalid)).status, 400)
  const first = (await query(rule, { pagination: { size: 1 } })).data
  assert.equal(first.total, 2)
  assert.equal(first.items[0].id, 2)
  assert.deepEqual(environment.lastQuery.getAll('facet'), ['library:7', '+tag:Coast'])
  assert.equal(environment.lastQuery.get('sort'), 'title')
  assert.equal((await query(rule, { pagination: { size: 1, page: 1 } })).data.items[0].id, 1)
  assert.equal((await query({ ...rule, value: '%' })).data.total, 1)
  const view = async id => (await api('books/' + id + '/editions', null, token)).data
  assert.equal((await api('books/1/editions', {
    action: 'add', revision: (await view(1)).revision, picks: [{ id: 2, revision: (await view(2)).revision }],
  }, token, 'PUT')).status, 200)
  assert.equal((await query({ ...rule, value: '' }, { groupEditions: true })).data.items[0].editionCount, 2)
  assert.equal((await query(rule)).data.total, 2)
  const exact = { ...rule, match: 'exact' }
  const one = (await query(exact, { groupEditions: true })).data
  assert.deepEqual(one.items.map(book => book.id), [2])
  assert.equal(one.items[0].editionCount, undefined)
  const shelf = (await api('smart-scopes', { name: 'North', rules: { customField: exact } }, token)).data
  const page = async () => (await api('smart-scopes/' + shelf.id + '/books/query', {}, token)).data
  assert.equal((await page()).total, 1)
  environment.hiddenIds = [2]
  assert.equal((await page()).total, 0)
  environment.hiddenIds = []
  assert.equal((await set(2, 'West', 1)).status, 200)
  assert.equal((await page()).total, 0)
})

test('edition group permissions, competing changes, whole-group joins and removal', async (t) => {
  const { api, token, environment } = await setup(t)
  const path = (id) => 'books/' + id + '/editions'
  const view = async (id) => (await api(path(id), null, token)).data
  const put = (id, body) => api(path(id), body, token, 'PUT')
  const pick = async (id) => ({ id, revision: (await view(id)).revision })
  const search = () => api(path(1) + '/search', { query: 'Volume', page: 0 }, token)
  assert.equal((await view(1)).canEdit, false)
  assert.equal((await search()).status, 403)
  assert.equal((await put(1, { action: 'main', id: 1 })).status, 403)
  environment.admin = environment.demo = true
  assert.equal((await view(1)).canEdit, false)
  environment.demo = false
  const found = (await search()).data
  assert.equal(found.hasMore, true)
  assert.deepEqual(found.items.map((item) => item.id), [2,3,4,5,6,7,8,9,10])
  const revision = (await view(1)).revision
  const first = { action: 'add', revision, picks: [await pick(2)] }
  const competing = await Promise.all([put(1, first), put(1, first)])
  assert.deepEqual(competing.map((r) => r.status).sort(), [200,409])
  const stale = await pick(4)
  const pair = (await put(3, { revision: (await view(3)).revision, action: 'add', picks: [stale] })).data
  assert.equal(pair.mainId, 3)
  const groupOffer = (await search()).data.items.find((row) => row.id === 3)
  assert.equal(groupOffer.groupSize, 2)
  assert.deepEqual(groupOffer.otherTitles, ['Volume 4'])
  environment.hiddenIds = [4]
  assert.ok(!(await search()).data.items.some((item) => item.id === 3))
  environment.hiddenIds = []
  const join = async (picks) => put(1, { revision: (await view(1)).revision, action: 'add', picks })
  assert.equal((await join([stale])).status, 409)
  assert.equal((await join([await pick(3), await pick(4)])).status, 400)
  assert.equal((await join([await pick(3)])).data.items.length, 4)
  assert.equal((await view(4)).mainId, 1)
  const many = await Promise.all([5,6,7,8,9,10,11].map(pick))
  assert.equal((await join(many)).status, 400)
  assert.equal((await join(many.slice(0,6))).data.items.length, 10)
  const full = await view(1)
  environment.hiddenIds = [1,2,3]
  const partial = await view(4)
  assert.equal(partial.items.length, 7)
  assert.equal(partial.canEdit, false)
  assert.equal(partial.mainId, null)
  assert.equal(partial.revision, null)
  assert.equal((await api(path(1), null, token)).status, 404)
  assert.equal((await put(4, { revision: full.revision, action: 'remove', id: 4 })).status, 404)
  environment.hiddenIds = []
  const removed = (await put(1, { revision: full.revision, action: 'remove', id: 1 })).data
  assert.deepEqual(removed.items.map((item) => item.id), [1])
  assert.equal((await view(10)).mainId, 2)
  assert.equal((await view(10)).items.length, 9)
})

test('admin edition repairs require confirmed deletions and recheck the exact missing members', async (t) => {
  const { api, token, environment } = await setup(t)
  const view = async (id) => (await api('books/' + id + '/editions', null, token)).data
  const put = (body) => api('books/2/editions', body, token, 'PUT')
  environment.admin = true
  const picks = await Promise.all([1,3].map(async (id) => ({ id, revision: (await view(id)).revision })))
  const linked = (await put({ action: 'add', revision: (await view(2)).revision, picks })).data
  const full = (await put({ action: 'main', revision: linked.revision, id: 1 })).data
  environment.hiddenIds = [1]
  environment.missingStatus = { 'books/1': 404, 'books/3': 404 }
  assert.equal((await view(2)).repair, undefined)
  const repair = (revision) => put({ action: 'repair', revision })
  assert.equal((await repair(full.revision)).status, 403)
  environment.siteAdmin = true
  environment.demo = true
  assert.equal((await view(2)).repair, undefined)
  environment.demo = false
  const offer = (await view(2)).repair
  assert.equal(offer.count, 1)
  assert.equal((await repair(full.revision)).status, 409)
  for (const status of [403, 503, 200]) {
    environment.missingStatus['books/1'] = status
    assert.equal((await view(2)).repair, undefined)
    assert.equal((await repair(offer.revision)).status, 409)
  }
  environment.missingStatus['books/1'] = 404
  environment.hiddenIds = [3]
  assert.equal((await repair(offer.revision)).status, 409)
  environment.hiddenIds = []
  assert.equal((await view(2)).revision, full.revision)
  assert.equal((await repair(offer.revision)).status, 409)
  environment.hiddenIds = [1]
  const fixed = (await repair(offer.revision)).data
  assert.equal(fixed.canEdit, true)
  assert.equal(fixed.mainId, 2)
  assert.deepEqual(fixed.items.map((item) => item.id), [2,3])
  assert.equal((await repair(offer.revision)).status, 409)
  environment.hiddenIds = [3]
  const single = (await repair((await view(2)).repair.revision)).data
  assert.deepEqual(single.items.map((item) => item.id), [2])
  environment.hiddenIds = []
  assert.equal((await view(1)).items.length, 1)
  assert.equal((await view(3)).items.length, 1)
})

test('grouped catalog pages keep filtered order, individual downloads, account progress and distinct works', async (t) => {
  const { api, token, environment, login } = await setup(t)
  const two = (await login('two')).accessToken
  environment.admin = true
  const view = async (id, owner = token) => (await api('books/' + id + '/editions', null, owner)).data
  const change = async (input) => (await api('books/1/editions', {
    revision: (await view(1)).revision, ...input,
  }, token, 'PUT')).data
  await change({ action: 'add', picks: [{ id: 2, revision: (await view(2)).revision }] })
  await change({ action: 'main', id: 2 })
  environment.matches = [1,3,4,5,2,6]
  const query = async (page, owner = token) => (await api('libraries/7/books', {
    groupEditions: true, pagination: { page, size: 2 }, query: 'Volume',
    facets: { series: 'A, B' }, sort: [{field:'title',dir:'asc'}],
  }, owner)).data
  const first = await query(0)
  assert.equal(first.total, 5)
  assert.deepEqual(first.items.map((b) => b.id), [2,3])
  assert.equal(first.items[0].editionCount, 2)
  assert.deepEqual(environment.lastQuery.getAll('facet'), ['library:7','series:A, B'])
  assert.equal(environment.lastQuery.get('sort'), 'title')
  assert.deepEqual((await query(1)).items.map((b) => b.id), [4,5])
  assert.deepEqual((await query(2)).items.map((b) => b.id), [6])
  const plain = (await api('books/query', { pagination: { size: 200 } }, token)).data
  assert.equal(plain.total, 413)
  assert.deepEqual(plain.items.slice(0,2).map((b) => b.id), [1,2])
  assert.equal((await api('reading-progress', { writes: [write()] }, token, 'PUT')).data.results[0].status, 'saved')
  assert.equal((await query(0)).items[0].id, 1)
  assert.equal((await query(0, two)).items[0].id, 2)
  assert.equal((await view(2)).items.find((item) => item.id === 1).readingPercent, 50)
  assert.equal((await view(2, two)).items.find((item) => item.id === 1).readingPercent, null)
  environment.hiddenIds = [1]
  assert.equal((await query(0)).items[0].editionCount, undefined)
  assert.deepEqual((await query(0)).items.map((b) => b.id), [3,4])
  environment.hiddenIds = []
  for (const id of [1,2]) assert.equal((await api('books/' + id + '/status', { status:'read' }, token, 'PATCH')).status, 204)
  const completed = async () => (await api('user-statistics/summary', null, token)).data.completedBooks
  assert.equal(await completed(), 1)
  assert.equal((await api('enve/hearth', null, token)).data.readingGoal.completedBooks, 2)
  await change({ action: 'remove', id: 2 })
  assert.equal((await view(1)).items.length, 1)
  assert.equal((await view(2)).items.length, 1)
  assert.equal((await view(1)).items[0].readingPercent, 50)
  assert.equal(await completed(), 2)
})

test('edition labels are shared, versioned, validated and survive separation', async (t) => {
  const { api, token, login, environment } = await setup(t)
  environment.admin = true
  const path = 'books/1/editions'
  const view = async (id) => (await api('books/' + id + '/editions', null, token)).data
  const describe = async (revision, fields = {}) => api(path, {
    action: 'describe', id: 1, editionName: '  Unabridged  ', firstPublished: 1997, revision, ...fields,
  }, token, 'PUT')
  const before = (await view(1)).revision
  for (const bad of [{firstPublished: 0}, {firstPublished: '1997'}, {id: 5}, {editionName:'a'.repeat(101)}])
    assert.equal((await describe(before, bad)).status, 400)
  const details = (await describe(before)).data
  assert.notEqual(details.revision, before)
  assert.equal((await describe(before)).status, 409)
  const other = (await login('two')).accessToken
  assert.equal((await api(path, null, other)).data.items[0].editionName, 'Unabridged')
  const added = (await api(path, {
    action: 'add', revision: details.revision, picks: [{id: 2, revision: (await view(2)).revision}],
  }, token, 'PUT')).data
  assert.equal(added.items[0].firstPublished, 1997)
  assert.equal((await describe(added.revision, { editionName: 'New reading' })).status, 200)
  assert.equal((await describe(added.revision)).status, 409)
  const detached = (await api(path, {
    action: 'remove', id: 2, revision: (await view(1)).revision,
  }, token, 'PUT')).data
  assert.equal(detached.items[0].editionName, 'New reading')
  assert.equal((await view(2)).items[0].editionName, undefined)
  const cleared = await describe(detached.revision, { editionName: '', firstPublished: null })
  assert.equal(cleared.data.items[0].editionName, null)
  assert.equal(cleared.data.items[0].firstPublished, null)
})

test('Notebook reattaches an approximate EPUB highlight only for its owner and original revision', async t => {
  const { api, token, login, environment } = await setup(t)
  const create = async progression => (await api('books/1/annotations', {
    bookFileId: 2, note: 'Private', text: 'Sample chapter', color: '#774422', style: 'highlight',
    locator: { ...locator, locations: { progression } },
  }, token)).data
  const mark = await create(0.6)
  const path = 'annotations/' + mark.id
  const review = () => api('annotations?needsReview=true', null, token)
  assert.equal((await review()).data.total, 1)
  const other = (await login('two')).accessToken
  assert.equal((await api(path + '/passages', null, other)).status, 404)
  assert.equal((await api(path + '/passages?cursor=bad', null, token)).status, 400)
  environment.fixed = true
  assert.equal((await api(path + '/passages', null, token)).status, 422)
  environment.fixed = false
  const page = (await api(path + '/passages', null, token)).data
  const { match, chapter, start } = page.items[0]
  const choice = { match, chapter, start, expectedUpdatedAt: page.updatedAt }
  const attach = body => api(path + '/reattach', body, token)
  assert.equal((await api(path + '/reattach', choice, other)).status, 404)
  assert.equal((await attach({ ...choice, start: 1 })).status, 409)
  assert.equal((await attach({ ...choice, match: '0'.repeat(64) })).status, 409)
  assert.equal((await attach({ ...choice, expectedUpdatedAt: time(10) })).status, 409)
  const attached = (await attach(choice)).data
  assert.equal(attached.id, mark.id)
  assert.equal(attached.note, mark.note)
  assert.equal(attached.locator.text.highlight, mark.text)
  assert.equal(attached.locator.locations.progression, 0)
  assert.equal((await review()).data.total, 0)
  assert.equal((await attach(choice)).status, 409)
  const next = await create(0.7)
  const route = 'annotations/' + next.id
  const repeat = (await api(route + '/passages', null, token)).data
  const duplicate = { ...repeat.items[0], expectedUpdatedAt: repeat.updatedAt }
  assert.equal((await api(route + '/reattach', duplicate, token)).status, 409)
  await api('annotations/bulk', { ids: [next.id], action: 'trash' }, token)
  assert.equal((await api(route + '/reattach', duplicate, token)).status, 404)
  assert.equal((await review()).data.total, 0)
})

test('repaired highlights go to the delivered KEPUB only after opt-in and track subsequent edits', async t => {
  const { api, token, device } = await pairedMarks(t)
  await device.download()
  const mark = (await api('books/1/annotations', {
    bookFileId: 2, note: 'From the shore', text: 'chapter', color: '#F5921A', style: 'highlight',
    locator: { ...locator, locations: { progression: 0.3 } },
  }, token)).data
  const path = 'annotations/' + mark.id
  const page = (await api(path + '/passages', null, token)).data
  const choice = { ...page.items[0], expectedUpdatedAt: page.updatedAt }
  assert.equal((await api(path + '/reattach', choice, token)).status, 200)
  const pull = async () => (await (await device.pull()).json()).annotations
  assert.deepEqual(await pull(), [])
  await api('enve/kobo-mark-settings', { sendMarks: true, revision: 0 }, token, 'PUT')
  const [sent] = await pull()
  assert.equal(sent.noteText, mark.note)
  assert.equal(sent.highlightedText, 'chapter')
  assert.equal(sent.location.span.startChar, 7)
  assert.equal(sent.location.span.endChar, 14)
  await api('books/1/annotations/' + mark.id, { note: 'Updated' }, token, 'PATCH')
  const rows = await pull()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].id, sent.id)
  assert.equal(rows[0].noteText, 'Updated')
  assert.deepEqual((await api('reading-progress?bookId=1', null, token)).data.items[0].text, {})
})

async function syncFixture(t) {
  const fixture = await pairedMarks(t)
  const { api, token } = fixture
  const mark = (await api('books/1/annotations', {
    text: 'chapter', note: 'Private note', style: 'highlight', color: '#EEBB22', bookFileId: 2,
    locator: { ...locator, text: { before: 'Sample ', highlight: 'chapter' } },
  }, token)).data
  const path = 'annotations/' + mark.id + '/sync'
  const inspect = async () => {
    const result = await api(path, null, token)
    assert.equal(result.status, 200)
    return result.data.items
  }
  const retry = (item, updatedAt = mark.updatedAt) =>
    api(path + '/retry', { retryToken: item.retryToken, expectedUpdatedAt: updatedAt }, token)
  return { ...fixture, path, mark, inspect, retry }
}

test('Kobo sync details distinguish delivered, pending and confirmed on each reader and retry survives a lost reply', async t => {
  const { api, token, device, pair, inspect, retry, mark, path, login } = await syncFixture(t)
  const second = await pair('Second')
  const states = async () => (await inspect()).map(item => item.state)
  assert.deepEqual(await states(), ['download', 'download'])
  await device.download()
  await second.download()
  assert.deepEqual(await states(), ['disabled', 'disabled'])
  await api('enve/kobo-mark-settings', { sendMarks: true, revision: 0 }, token, 'PUT')
  assert.deepEqual(await states(), ['pending', 'pending'])
  const response = await device.pull()
  const old = response.headers.get('etag')
  const [first] = (await response.json()).annotations
  assert.deepEqual(await states(), ['offered', 'pending'])
  await device.changes(old)
  assert.deepEqual(await states(), ['synced', 'pending'])
  const [target] = await inspect()
  assert.deepEqual(Object.keys(target).sort(), ['deviceId', 'label', 'protocol', 'retryToken', 'state'])
  const other = (await login('two')).accessToken
  assert.equal((await api(path, null, other)).status, 404)
  assert.equal((await api(path + '/retry', { expectedUpdatedAt: mark.updatedAt, retryToken: target.retryToken }, other)).status, 404)
  assert.equal((await retry(target, time(3600))).status, 409)
  assert.equal((await retry(target)).data.items[0].state, 'queued')
  assert.equal((await retry(target)).status, 409)
  assert.deepEqual(await device.changes(old), ['1'])
  assert.deepEqual(await states(), ['queued', 'pending'])
  const resent = await device.pull(old)
  const tag = resent.headers.get('etag')
  assert.notEqual(tag, old)
  assert.deepEqual((await resent.json()).annotations, [first])
  assert.deepEqual(await states(), ['offered', 'pending'])
  assert.deepEqual(await device.changes(old), ['1'])
  const repeat = await device.pull(old)
  assert.equal(repeat.headers.get('etag'), tag)
  assert.deepEqual((await repeat.json()).annotations, [first])
  assert.equal((await device.pull(tag)).status, 304)
  assert.deepEqual(await states(), ['synced', 'pending'])
  assert.equal((await api('annotations/' + mark.id, null, token)).data.updatedAt, mark.updatedAt)
  assert.deepEqual((await api('reading-progress?bookId=1', null, token)).data.items[0].text, {})
})

test('sync details recheck reader permissions, shelf, placement and mark revision before queuing', async t => {
  const { api, token, device, inspect, retry, mark, path, environment } = await syncFixture(t)
  await device.download()
  await api('enve/kobo-mark-settings', { sendMarks: true, revision: 0 }, token, 'PUT')
  const [target] = await inspect()
  environment.koboShelf = false
  assert.equal((await inspect())[0].state, 'shelf')
  assert.equal((await retry(target)).status, 409)
  environment.koboShelf = true
  environment.kobo = false
  assert.deepEqual(await inspect(), [])
  assert.equal((await retry(target)).status, 409)
  environment.kobo = true
  assert.equal((await retry(target)).status, 200)
  await api('books/1/annotations/' + mark.id, { note: 'Later' }, token, 'PATCH')
  assert.equal((await inspect())[0].state, 'pending')
  assert.equal((await retry(target)).status, 409)
  environment.denied = true
  assert.equal((await api(path, null, token)).status, 404)
  environment.denied = false
  environment.changed = true
  assert.equal((await api(path, null, token)).status, 404)
  environment.changed = false
  await api('enve/kobo-keys/' + device.key.id, null, token, 'DELETE')
  assert.deepEqual(await inspect(), [])
  await api('books/1/annotations/' + mark.id, null, token, 'DELETE')
  assert.equal((await api(path, null, token)).status, 404)
})

test('KOReader highlight retries stay with one key and document until its current revision is acknowledged', async t => {
  const { api, root, token, environment, inspect, retry } = await syncFixture(t)
  environment.koreader = true
  const pair = async label => (await api('enve/koreader-keys', { label, password: 'test' }, token)).data
  const left = await pair('Left')
  const right = await pair('Right')
  const connections = async () => (await inspect()).filter(item => item.protocol === 'koreader')
  const states = async () => (await connections()).map(item => item.state)
  assert.deepEqual(await states(), ['unlinked', 'unlinked'])
  const path = 'books/1/files/2/koreader'
  const { document } = (await api(path, { method: 'filename' }, token)).data
  const [link] = (await api(path, null, token)).data
  const sharing = highlights => api(path + '/' + link.id, { highlights }, token, 'PATCH')
  assert.deepEqual(await states(), ['disabled', 'disabled'])
  await sharing(true)
  assert.deepEqual(await states(), ['pending', 'pending'])
  async function exchange(device, body = { after: 0 }) {
    const response = await fetch(root + '/api/koreader/annotations/' + document, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-auth-user': 'enve',
        'x-auth-key': createHash('md5').update(device.password).digest('hex') },
      body: JSON.stringify(body),
    })
    assert.equal(response.status, 200)
    return response.json()
  }
  const [sent] = (await exchange(left)).items
  assert.deepEqual(await states(), ['offered', 'pending'])
  await exchange(left, { ack: [sent] })
  const [target] = await connections()
  assert.equal(target.state, 'synced')
  assert.equal(target.method, 'filename')
  assert.equal((await retry(target)).status, 200)
  await exchange(left, { ack: [sent] })
  assert.deepEqual(await states(), ['queued', 'pending'])
  assert.deepEqual((await exchange(right)).items, [sent])
  await exchange(right, { ack: [sent] })
  assert.deepEqual(await states(), ['queued', 'synced'])
  assert.deepEqual((await exchange(left)).items, [sent])
  assert.deepEqual((await exchange(left)).items, [sent])
  assert.deepEqual(await states(), ['offered', 'synced'])
  await exchange(left, { ack: [sent] })
  assert.deepEqual((await exchange(left)).items, [])
  assert.deepEqual(await states(), ['synced', 'synced'])
  const [again] = await connections()
  assert.equal((await retry(again)).status, 200)
  await sharing(false)
  assert.deepEqual(await states(), ['disabled', 'disabled'])
  await sharing(true)
  assert.deepEqual(await states(), ['synced', 'synced'])
  assert.equal((await retry(again)).status, 409)
})

test('sync diagnostics verify each delivered KEPUB independently and reject retries after replacement', async t => {
  const { api, token, device, pair, inspect, retry, environment } = await syncFixture(t)
  const other = await pair('New reader')
  await api('enve/kobo-mark-settings', { sendMarks: true, revision: 0 }, token, 'PUT')
  await device.download()
  const original = environment.converted
  environment.converted = chapterArchive(locator.href,
    '<html><body><span class="koboSpan" id="kobo.1.1">Different chapter</span></body></html>')
  await other.download()
  const [first, second] = await inspect()
  assert.equal(first.state, 'pending')
  assert.equal(second.state, 'unmatched')
  assert.equal(second.retryToken, undefined)
  environment.missingStatus = { 'epub/1/info': 502 }
  assert.deepEqual((await inspect()).map(item => item.state), ['unavailable', 'unavailable'])
  assert.equal((await retry(first)).status, 409)
  environment.missingStatus = {}
  await device.download()
  const [replacement] = await inspect()
  assert.equal(replacement.state, 'replacement')
  assert.equal(replacement.retryToken, undefined)
  assert.equal((await retry(first)).status, 409)
  environment.converted = original
  await other.download()
  // The download ends before the server finishes indexing the new chapters.
  assert.equal((await other.pull()).status, 409)
  const changes = (await api('enve/kobo-replacements', null, token)).data.items
  const current = changes.find(entry => entry.deviceId === other.key.id)
  assert.equal((await api('enve/kobo-replacements/confirm', current, token)).status, 204)
  assert.deepEqual((await inspect()).map(item => item.state), ['replacement', 'pending'])
})
