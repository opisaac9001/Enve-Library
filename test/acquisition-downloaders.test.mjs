import { test } from 'node:test'
import assert from 'node:assert/strict'
import { downloader, DownloaderError } from '../lib/acquisition-downloaders.mjs'

const TAG = 'enve-0f8e2d4c-9a1b-4c3d-8e7f-123456789abc'
const OTHER = 'enve-11111111-2222-4333-8444-555555555555'
const HASH = 'a'.repeat(40)
const torrent = new Uint8Array([100, 56, 58, 97, 110, 110, 111, 117, 110, 99, 101, 101])
const nzb = '<?xml version="1.0"?><nzb xmlns="http://www.newzbin.com/DTD/2003/nzb"></nzb>'

function mock(handler) {
  const calls = []
  const fetcher = async (url, init = {}) => {
    const call = { url: new URL(url), init }
    calls.push(call)
    return handler(call, calls.length)
  }
  return { calls, fetcher }
}

const json = (value, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
const text = (value, status = 200, headers = {}) => new Response(value, { status, headers })
const loggedIn = () => text('Ok.', 200, { 'Set-Cookie': 'QBT_SID_8080=session123; HttpOnly; path=/' })

const qbit = (handler, extra = {}) => {
  const { calls, fetcher } = mock(handler)
  const client = downloader(
    {
      id: 'qb',
      name: 'Torrents',
      type: 'qbittorrent',
      url: 'http://qbit.lan:8080/proxy/',
      username: 'admin',
      password: 'hunter2',
      category: 'enve-books',
      pathPrefix: '/downloads',
      localRoot: '/mnt/downloads',
      ...extra,
    },
    { fetcher },
  )
  return { calls, client }
}

const sab = (handler, extra = {}) => {
  const { calls, fetcher } = mock(handler)
  const client = downloader(
    { id: 'sab', name: 'Usenet', type: 'sabnzbd', url: 'https://sab.lan/sabnzbd', apiKey: 'secretkey123', category: 'books', ...extra },
    { fetcher },
  )
  return { calls, client }
}

async function rejects(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof DownloaderError)
    assert.equal(error.code, code)
    assert.doesNotMatch(error.message, /hunter2|secretkey123|session123|qbit\.lan|sab\.lan|\/downloads/)
    return true
  })
}

async function formOf(call) {
  return new Response(call.init.body).formData()
}

test('configuration is validated and exposes the narrow interface', () => {
  const { client } = qbit(() => assert.fail('no request expected'))
  assert.deepEqual(Object.keys(client).sort(), ['enqueue', 'find', 'id', 'localRoot', 'name', 'pathPrefix', 'stop', 'type'])
  assert.equal(client.pathPrefix, '/downloads')
  assert.equal(client.localRoot, '/mnt/downloads')
  assert.ok(Object.isFrozen(client))
  for (const url of ['ftp://qbit.lan', 'http://user:pass@qbit.lan', 'http://qbit.lan/?x=1', 'not a url'])
    assert.throws(() => qbit(() => {}, { url }), { code: 'config' })
  assert.throws(() => qbit(() => {}, { type: 'unsupported-client' }), { code: 'config' })
  assert.throws(() => qbit(() => {}, { category: 'a,b' }), { code: 'config' })
  assert.throws(() => sab(() => {}, { apiKey: '' }), { code: 'config' })
})

test('qBittorrent logs in once and uploads a tagged torrent as multipart', async () => {
  const { calls, client } = qbit(({ url }) => (url.pathname.endsWith('/auth/login') ? loggedIn() : text('Ok.')))
  assert.equal(await client.enqueue({ format: 'torrent', data: torrent }, TAG), null)
  assert.equal(await client.enqueue({ format: 'magnet', data: 'magnet:?xt=urn:btih:' + HASH }, OTHER), null)
  assert.equal(calls.length, 3)

  const [login, upload, magnet] = calls
  assert.equal(login.url.href, 'http://qbit.lan:8080/proxy/api/v2/auth/login')
  assert.equal(login.init.headers.Referer, 'http://qbit.lan:8080/proxy/')
  assert.equal(login.init.headers.Origin, 'http://qbit.lan:8080')
  assert.equal(login.init.body.get('username'), 'admin')
  assert.equal(login.init.redirect, 'manual')

  assert.equal(upload.url.href, 'http://qbit.lan:8080/proxy/api/v2/torrents/add')
  assert.equal(upload.init.headers.Cookie, 'QBT_SID_8080=session123')
  assert.equal(upload.init.redirect, 'manual')
  const form = await formOf(upload)
  assert.equal(form.get('tags'), TAG)
  assert.equal(form.get('category'), 'enve-books')
  assert.equal(form.get('urls'), null)
  const file = form.get('torrents')
  assert.equal(file.name, TAG + '.torrent')
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), torrent)

  const magnetForm = await formOf(magnet)
  assert.equal(magnetForm.get('urls'), 'magnet:?xt=urn:btih:' + HASH)
  assert.equal(magnetForm.get('tags'), OTHER)
  assert.equal(magnetForm.get('torrents'), null)
})

test('qBittorrent 5.2+ add responses map to ids, pending or definitive rejection', async () => {
  const cases = [
    [json({ success_count: 1, failure_count: 0, pending_count: 0, added_torrent_ids: [HASH.toUpperCase()] }), HASH],
    [json({ success_count: 1, failure_count: 0, pending_count: 0, added_torrent_ids: [] }), null],
    [json({ success_count: 0, failure_count: 0, pending_count: 1 }, 202), null],
  ]
  for (const [response, expected] of cases) {
    const { client } = qbit(({ url }) => (url.pathname.endsWith('/auth/login') ? new Response(null, { status: 204, headers: { 'Set-Cookie': 'SID=x' } }) : response))
    assert.equal(await client.enqueue({ format: 'torrent', data: torrent }, TAG), expected)
  }
  for (const response of [
    () => json({ success_count: 0, failure_count: 1, pending_count: 0 }, 409),
    () => text('Torrent file is not valid', 415),
    () => text('Fails.'),
  ]) {
    const { client } = qbit(({ url }) => (url.pathname.endsWith('/auth/login') ? loggedIn() : response()))
    await rejects(client.enqueue({ format: 'torrent', data: torrent }, TAG), 'rejected')
  }
})

test('qBittorrent ambiguous add outcomes are never resubmitted', async () => {
  const outcomes = [
    () => Promise.reject(new TypeError('fetch failed http://qbit.lan:8080')),
    () => text('oops', 500),
    () => text('', 302, { Location: 'http://elsewhere.example/' }),
    () => text('<html>proxy</html>'),
    () => json({ success_count: 0, failure_count: 0, pending_count: 0 }),
    () => text('', 400),
  ]
  for (const outcome of outcomes) {
    const { calls, client } = qbit(({ url }) => (url.pathname.endsWith('/auth/login') ? loggedIn() : outcome()))
    await rejects(client.enqueue({ format: 'torrent', data: torrent }, TAG), 'ambiguous')
    assert.equal(calls.filter(({ url }) => url.pathname.endsWith('/torrents/add')).length, 1)
  }
})

test('qBittorrent login failures and expired sessions', async () => {
  for (const response of [() => text('Fails.'), () => text('', 401), () => text('banned', 403), () => text('Ok.')]) {
    const { calls, client } = qbit(response)
    await rejects(client.find(TAG), 'auth')
    assert.equal(calls.length, 1)
  }

  let session = 0
  const { calls, client } = qbit(({ url, init }) => {
    if (url.pathname.endsWith('/auth/login')) return text('Ok.', 200, { 'Set-Cookie': `SID=s${++session}; path=/` })
    return init.headers.Cookie === 'SID=s1' ? text('Forbidden', 403) : json([])
  })
  assert.equal(await client.find(TAG), null)
  assert.deepEqual(
    calls.map(({ url, init }) => [url.pathname.split('/').pop(), init.headers.Cookie ?? null]),
    [
      ['login', null],
      ['info', 'SID=s1'],
      ['login', null],
      ['info', 'SID=s2'],
    ],
  )

  const { calls: bypass, client: open } = qbit(() => json([]), { username: '', password: '' })
  assert.equal(await open.find(TAG), null)
  assert.equal(bypass.length, 1)
  assert.equal(bypass[0].init.headers.Cookie, undefined)
})

test('qBittorrent find reconciles only exact tags and never claims untagged duplicates', async () => {
  const listing = [
    { hash: 'b'.repeat(40), tags: '', state: 'uploading', progress: 1, save_path: '/downloads' },
    { hash: 'c'.repeat(40), tags: TAG + 'x, books', state: 'downloading', progress: 0.5 },
    { hash: 'd'.repeat(40), tags: 'Enve-0F8E2D4C-9A1B-4C3D-8E7F-123456789ABC', state: 'downloading', progress: 0.5 },
    { hash: HASH.toUpperCase(), tags: 'books, ' + TAG, state: 'stalledDL', progress: 0.25, save_path: '/downloads' },
  ]
  const { calls, client } = qbit(({ url }) => (url.pathname.endsWith('/auth/login') ? loggedIn() : json(listing)))
  assert.deepEqual(await client.find(TAG), { id: HASH, status: 'downloading', progress: 0.25 })
  assert.equal(calls[1].url.searchParams.get('tag'), TAG)
  assert.deepEqual(await client.find(TAG, HASH), { id: HASH, status: 'downloading', progress: 0.25 })
  assert.equal(await client.find(TAG, 'b'.repeat(40)), null)
  assert.equal(await client.find(OTHER), null)
  await rejects(client.find(TAG, '../etc'), 'config')

  const { client: doubled } = qbit(({ url }) =>
    url.pathname.endsWith('/auth/login')
      ? loggedIn()
      : json([
          { hash: 'e'.repeat(40), tags: TAG, state: 'downloading', progress: 0 },
          { hash: 'f'.repeat(40), tags: TAG, state: 'downloading', progress: 0 },
        ]),
  )
  await rejects(doubled.find(TAG), 'conflict')
})

test('qBittorrent states map to downloading, completed and failed', async () => {
  const cases = [
    ['stoppedUP', 1, 'completed'],
    ['pausedUP', 1, 'completed'],
    ['stalledUP', 1, 'completed'],
    ['uploading', 0.99, 'downloading'],
    ['checkingUP', 1, 'downloading'],
    ['moving', 1, 'downloading'],
    ['metaDL', 0, 'downloading'],
    ['stoppedDL', 0.4, 'downloading'],
    ['error', 0.4, 'failed'],
    ['missingFiles', 1, 'failed'],
  ]
  for (const [state, progress, status] of cases) {
    const { client } = qbit(({ url }) =>
      url.pathname.endsWith('/auth/login')
        ? loggedIn()
        : url.pathname.endsWith('/files')
          ? json([])
          : json([{ hash: HASH, tags: TAG, state, progress, save_path: '/downloads' }]),
    )
    assert.equal((await client.find(TAG)).status, status, state)
  }
})

test('qBittorrent completed jobs list selected files with safely assembled paths', async () => {
  const files = [
    { index: 0, name: 'Book Folder/Book.epub', size: 1234, priority: 1, progress: 1 },
    { index: 1, name: 'Book Folder/sample.txt', size: 9, priority: 0, progress: 0 },
    { index: 2, name: 'Book Folder/Audio/01.m4b', size: 5000, priority: 7, progress: 1 },
  ]
  const run = async (savePath, list = files) => {
    const { calls, client } = qbit(({ url }) =>
      url.pathname.endsWith('/auth/login')
        ? loggedIn()
        : url.pathname.endsWith('/files')
          ? json(list)
          : json([{ hash: HASH, tags: TAG, state: 'stalledUP', progress: 1, save_path: savePath }]),
    )
    const job = await client.find(TAG)
    return { job, calls }
  }

  const { job, calls } = await run('/downloads/enve-books/')
  assert.equal(calls[2].url.searchParams.get('hash'), HASH)
  assert.deepEqual(job, {
    id: HASH,
    status: 'completed',
    progress: 1,
    files: [
      { path: '/downloads/enve-books/Book Folder/Book.epub', bytes: 1234 },
      { path: '/downloads/enve-books/Book Folder/Audio/01.m4b', bytes: 5000 },
    ],
  })
  assert.equal(job.directory, undefined)
  assert.deepEqual((await run('C:/Downloads', [files[0]])).job.files, [{ path: 'C:/Downloads/Book Folder/Book.epub', bytes: 1234 }])
  assert.deepEqual((await run('/', [files[0]])).job.files, [{ path: '/Book Folder/Book.epub', bytes: 1234 }])

  for (const name of ['../escape.epub', '/etc/passwd', 'a//b.epub', 'a/./b.epub', 'a\\..\\b.epub', 'a\nb', '']) {
    await rejects(run('/downloads', [{ name, size: 1, priority: 1 }]), 'unsafe_path')
  }
  for (const savePath of ['relative/path', '/downloads/../etc', '', null]) {
    await rejects(run(savePath, [files[0]]), 'unsafe_path')
  }
})

test('qBittorrent rejects unsupported descriptors and tags before any request', async () => {
  const { calls, client } = qbit(() => assert.fail('no request expected'))
  await rejects(client.enqueue({ format: 'nzb', data: nzb }, TAG), 'unsupported')
  await rejects(client.enqueue({ format: 'torrent', data: 'https://indexer.example/get?apikey=x' }, TAG), 'unsupported')
  await rejects(client.enqueue({ format: 'magnet', data: 'https://indexer.example/get?apikey=x' }, TAG), 'unsupported')
  await rejects(client.enqueue({ format: 'magnet', data: 'magnet:?xt=a\nb' }, TAG), 'unsupported')
  await rejects(client.enqueue({ format: 'torrent', data: new Uint8Array() }, TAG), 'unsupported')
  await rejects(client.enqueue({ format: 'torrent', data: new Uint8Array(10 * 1024 * 1024 + 1) }, TAG), 'unsupported')
  await rejects(client.enqueue({ format: 'torrent', data: torrent }, 'enve-not-a-uuid'), 'config')
  await rejects(client.find(TAG.toUpperCase()), 'config')
  assert.equal(calls.length, 0)
})

test('oversized and interrupted responses are bounded and normalized', async () => {
  const { client } = qbit(({ url }) => (url.pathname.endsWith('/auth/login') ? loggedIn() : text('x'.repeat(8 * 1024 * 1024 + 1))))
  await rejects(client.find(TAG), 'unavailable')

  const { client: broken } = qbit(({ url }) =>
    url.pathname.endsWith('/auth/login')
      ? loggedIn()
      : new Response(
          new ReadableStream({
            pull(controller) {
              controller.error(new Error('socket hang up at /downloads'))
            },
          }),
        ),
  )
  await rejects(broken.enqueue({ format: 'torrent', data: torrent }, TAG), 'ambiguous')
  const { client: garbled } = qbit(({ url }) => (url.pathname.endsWith('/auth/login') ? loggedIn() : text('not json')))
  await rejects(garbled.find(TAG), 'invalid_response')
})

test('SABnzbd uploads NZB content as multipart with the job tag as nzbname', async () => {
  const { calls, client } = sab(() => json({ status: true, nzo_ids: ['SABnzbd_nzo_abc123'] }))
  assert.equal(await client.enqueue({ format: 'nzb', data: new TextEncoder().encode(nzb) }, TAG), 'SABnzbd_nzo_abc123')
  assert.equal(await client.enqueue({ format: 'nzb', data: '\uFEFF ' + nzb }, OTHER), 'SABnzbd_nzo_abc123')

  const [first, second] = calls
  assert.equal(first.url.origin + first.url.pathname, 'https://sab.lan/sabnzbd/api')
  assert.equal(first.url.searchParams.get('mode'), 'addfile')
  assert.equal(first.url.searchParams.get('output'), 'json')
  assert.equal(first.url.searchParams.get('apikey'), 'secretkey123')
  assert.equal(first.init.method, 'POST')
  assert.equal(first.init.redirect, 'manual')
  assert.equal(first.init.headers, undefined)
  const form = await formOf(first)
  assert.equal(form.get('nzbname'), TAG)
  assert.equal(form.get('cat'), 'books')
  assert.equal(form.get('name').name, TAG + '.nzb')
  assert.equal(await form.get('name').text(), nzb)
  assert.equal((await formOf(second)).get('nzbname'), OTHER)

  const { client: uncategorized, calls: plain } = sab(() => json({ status: true, nzo_ids: [] }), { category: undefined })
  assert.equal(await uncategorized.enqueue({ format: 'nzb', data: nzb }, TAG), null)
  assert.equal((await formOf(plain[0])).get('cat'), null)
})

test('SABnzbd add failures are definitive or ambiguous', async () => {
  for (const [response, code] of [
    [() => json({ status: false, nzo_ids: [] }), 'rejected'],
    [() => json({ status: false, error: 'API Key Incorrect' }), 'auth'],
    [() => text('error: API Key Incorrect'), 'auth'],
    [() => text('', 403), 'auth'],
    [() => Promise.reject(new DOMException('timed out', 'TimeoutError')), 'ambiguous'],
    [() => text('bad gateway', 502), 'ambiguous'],
    [() => text('', 301, { Location: 'https://login.example/' }), 'ambiguous'],
    [() => text('<html>'), 'ambiguous'],
    [() => json({ nzo_ids: ['SABnzbd_nzo_x'] }), 'ambiguous'],
  ]) {
    const { calls, client } = sab(response)
    await rejects(client.enqueue({ format: 'nzb', data: nzb }, TAG), code)
    assert.equal(calls.length, 1)
  }
  const { calls, client } = sab(() => assert.fail('no request expected'))
  await rejects(client.enqueue({ format: 'nzb', data: 'https://indexer.example/getnzb?apikey=secret' }, TAG), 'unsupported')
  await rejects(client.enqueue({ format: 'torrent', data: torrent }, TAG), 'unsupported')
  await rejects(client.enqueue({ format: 'magnet', data: 'magnet:?xt=urn:btih:' + HASH }, TAG), 'unsupported')
  assert.equal(calls.length, 0)
})

const queue = (slots) => json({ queue: { slots } })
const history = (slots) => json({ history: { slots } })

test('SABnzbd find matches queue jobs by exact id or exact nzbname', async () => {
  const slots = [
    { nzo_id: 'SABnzbd_nzo_decoy1', filename: TAG + '.1', percentage: '90' },
    { nzo_id: 'SABnzbd_nzo_decoy2', filename: TAG.toUpperCase(), percentage: '80' },
    { nzo_id: 'SABnzbd_nzo_mine', filename: TAG, percentage: '42' },
  ]
  const { calls, client } = sab(() => queue(slots))
  assert.deepEqual(await client.find(TAG), { id: 'SABnzbd_nzo_mine', status: 'downloading', progress: 0.42 })
  assert.equal(calls[0].url.searchParams.get('mode'), 'queue')
  assert.equal(calls[0].url.searchParams.get('search'), TAG)
  assert.equal(calls[0].url.searchParams.get('limit'), '50')

  assert.deepEqual(await client.find(TAG, 'SABnzbd_nzo_decoy1'), { id: 'SABnzbd_nzo_decoy1', status: 'downloading', progress: 0.9 })
  assert.equal(calls[1].url.searchParams.get('nzo_ids'), 'SABnzbd_nzo_decoy1')
  assert.equal(calls[1].url.searchParams.get('search'), null)
  await rejects(client.find(TAG, 'SABnzbd_nzo_x,SABnzbd_nzo_y'), 'config')

  const { client: doubled } = sab(() =>
    queue([
      { nzo_id: 'SABnzbd_nzo_1', filename: TAG },
      { nzo_id: 'SABnzbd_nzo_2', filename: TAG },
    ]),
  )
  await rejects(doubled.find(TAG), 'conflict')
})

test('SABnzbd find falls back to history and archive and reports storage', async () => {
  const run = async (slot, archived = false) => {
    const { calls, client } = sab(({ url }) => {
      if (url.searchParams.get('mode') === 'queue') return queue([])
      return history(slot && archived === (url.searchParams.get('archive') === '1') ? [slot] : [])
    })
    return { job: await client.find(TAG), calls }
  }
  const done = { nzo_id: 'SABnzbd_nzo_done', name: TAG, status: 'Completed', storage: '/data/complete/books/' + TAG + '/' }
  const { job, calls } = await run(done)
  assert.deepEqual(job, { id: 'SABnzbd_nzo_done', status: 'completed', progress: 1, directory: '/data/complete/books/' + TAG })
  assert.equal(calls.length, 2)
  assert.equal(calls[1].url.searchParams.get('mode'), 'history')

  const archived = await run({ ...done, storage: 'C:\\Complete\\Book' }, true)
  assert.deepEqual(archived.job.directory, 'C:\\Complete\\Book')
  assert.equal(archived.calls[2].url.searchParams.get('archive'), '1')

  assert.deepEqual((await run({ nzo_id: 'SABnzbd_nzo_f', name: TAG, status: 'Failed', fail_message: 'Out of retention' })).job, {
    id: 'SABnzbd_nzo_f',
    status: 'failed',
  })
  assert.deepEqual((await run({ nzo_id: 'SABnzbd_nzo_p', name: TAG, status: 'Extracting' })).job, {
    id: 'SABnzbd_nzo_p',
    status: 'downloading',
  })
  assert.equal((await run({ nzo_id: 'SABnzbd_nzo_o', name: TAG + '-other', status: 'Completed', storage: '/x' })).job, null)

  const missing = await run(null)
  assert.equal(missing.job, null)
  assert.equal(missing.calls.length, 3)

  for (const storage of ['relative/dir', '/data/../etc', '', null, '/data/\0x']) {
    await rejects(run({ ...done, storage }), 'unsafe_path')
  }
})

test('SABnzbd lookup errors are normalized without secrets', async () => {
  for (const [response, code] of [
    [() => json({ status: false, error: 'API Key Required' }), 'auth'],
    [() => json({ queue: {} }), 'invalid_response'],
    [() => text('oops', 500), 'unavailable'],
    [() => Promise.reject(new TypeError('connect ECONNREFUSED https://sab.lan/sabnzbd/api?apikey=secretkey123')), 'unavailable'],
  ]) {
    const { client } = sab(response)
    await rejects(client.find(TAG), code)
  }
})

function nzbget(handler, extra = {}) {
  const { calls, fetcher } = mock(call => {
    call.rpc = JSON.parse(call.init.body)
    return handler(call)
  })
  const config = {
    id: 'nzbget', name: 'NZBGet', type: 'nzbget', url: 'https://downloads.lan/proxy/',
    username: 'enve', password: 'fixture:private', category: 'books', ...extra,
  }
  return { calls, client: downloader(config, { fetcher }) }
}

const rpc = result => json({ id: 1, error: null, result })
const nzbJob = (fields = {}) => ({ Kind: 'NZB', NZBID: 17, DupeKey: TAG, ...fields })

test('NZBGet authenticates at the RPC endpoint and sends the NZB with a stable duplicate key', async () => {
  const { client, calls } = nzbget(() => rpc(17))
  assert.equal(await client.enqueue({ format: 'nzb', data: nzb }, TAG), '17')
  assert.equal(calls[0].url.href, 'https://downloads.lan/proxy/jsonrpc')
  assert.equal(calls[0].init.headers.Authorization, 'Basic ' + Buffer.from('enve:fixture:private').toString('base64'))
  assert.equal(calls[0].init.redirect, 'manual')
  assert.deepEqual(calls[0].rpc, {
    id: 1, method: 'append',
    params: [TAG + '.nzb', Buffer.from(nzb).toString('base64'), 'books', 0, false, false, TAG, 0, 'SCORE', false, []],
  })
  await rejects(client.enqueue({ format: 'torrent', data: torrent }, TAG), 'unsupported')
  assert.equal(calls.length, 1)
  for (const config of [{ username: 'user:injection' }, { username: '' }, { password: '\ninvalid' }])
    assert.throws(() => nzbget(() => {}, config), {code: 'config'})
})

test('NZBGet recovers missing replies by the duplicate key and waits for queue post-processing to end', async () => {
  let active = [nzbJob({ FileSizeHi: 1, FileSizeLo: 0, RemainingSizeHi: 0, RemainingSizeLo: -2147483648 }),
    nzbJob({ NZBID: 18, DupeKey: OTHER, NZBName: TAG })]
  const { client, calls } = nzbget(({ rpc: { method } }) => {
    if (method === 'append') return Promise.reject(new Error('fixture:private'))
    if (method === 'listgroups') return rpc(active)
    return rpc([nzbJob({ Status: 'SUCCESS/UNPACK', DestDir: '/incomplete/book', FinalDir: '/complete/book/' })])
  })
  await rejects(client.enqueue({ format: 'nzb', data: nzb }, TAG), 'ambiguous')
  assert.deepEqual(await client.find(TAG), { id: '17', status: 'downloading', progress: 0.5 })
  assert.deepEqual(calls[1].rpc.params,[0])
  active = [nzbJob({ Status: 'PP_FINISHED', FileSizeMB: 10, RemainingSizeMB: 0 })]
  assert.deepEqual(await client.find(TAG, '17'), { id: '17', status: 'downloading', progress: 1 })
  active = [nzbJob({ NZBID: 18, DupeKey: OTHER })]
  assert.equal(await client.find(TAG, '18'), null)
  assert.deepEqual(await client.find(TAG, '17'), { id: '17', status: 'completed', progress: 1, directory: '/complete/book' })
  assert.deepEqual(calls.at(-1).rpc.params,[false])
  active = [nzbJob(), nzbJob({ NZBID: 19 })]
  await rejects(client.find(TAG), 'conflict')
})

test('NZBGet maps rejected appends, failed and hidden history, unsafe paths and credentials distinctly', async () => {
  const item = { format: 'nzb', data: nzb }
  for (const [response, code] of [
    [() => rpc(0), 'rejected'], [() => rpc(false), 'ambiguous'],
    [() => json({ id: 9, result: 11 }), 'ambiguous'],
    [() => json({ id: 1, error: { code: 401, message: 'fixture:private' } }), 'auth'],
    [() => text('fixture:private', 401), 'auth'],
    [() => text('', 302, { Location: 'https://another.lan' }), 'ambiguous'],
  ]) {
    const { client } = nzbget(response)
    await assert.rejects(client.enqueue(item, TAG), error => error.code === code && !error.message.includes('fixture:private'))
  }
  let finished = nzbJob({ Status: 'FAILURE/MOVE', DestDir: '/complete/book' })
  const { client } = nzbget(({ rpc: { method } }) => rpc(method === 'listgroups' ? [] : [finished]))
  for (const status of ['FAILURE/MOVE', 'DELETED/DUPE', 'WARNING/PASSWORD']) {
    finished.Status = status
    assert.deepEqual(await client.find(TAG), { id: '17', status: 'failed' })
  }
  finished = nzbJob({ Kind: 'DUP', Status: 'SUCCESS/HIDDEN', DestDir: '/complete/book' })
  assert.equal(await client.find(TAG), null)
  finished = nzbJob({ Status: 'SUCCESS/HEALTH', DestDir: '/complete/../../unsafe' })
  await rejects(client.find(TAG), 'unsafe_path')
  finished.DestDir = '/complete/book'
  assert.deepEqual(await client.find(TAG), { id: '17', status: 'completed', progress: 1, directory: '/complete/book' })
  await rejects(client.find(TAG, '-1'), 'config')
})

function transmission(handler, config = {}) {
  const { calls, fetcher } = mock(call => {
    call.rpc = JSON.parse(call.init.body)
    return handler(call, calls.length)
  })
  const client = downloader({
    id: 'tr', name: 'Transmission', type: 'transmission', url: 'https://torrents.lan/proxy/rpc',
    username: 'enve', password: 'fixture:private', category: 'ebooks', pathPrefix: '/complete/books',
    ...config,
  }, { fetcher })
  return { client, calls }
}

const trReply = result => json({ jsonrpc: '2.0', id: 1, result })
const challenge = session => text('', 409, { 'X-Transmission-Session-Id': session })
const metainfo = { format: 'torrent', data: torrent }

test('Transmission negotiates JSON-RPC, submits a unique label and retries only the session challenge', async () => {
  const { client, calls } = transmission(({ rpc, init }, n) => {
    if (n === 1) return challenge('first')
    if (n === 2) {
      assert.equal(init.headers['X-Transmission-Session-Id'], 'first')
      return trReply({ rpc_version: 18 })
    }
    if (n === 3) return challenge('rotated')
    assert.equal(init.headers['X-Transmission-Session-Id'], 'rotated')
    assert.equal(rpc.method, 'torrent_add')
    return trReply({ torrent_added: { hash_string: HASH.toUpperCase() } })
  })
  assert.equal(await client.enqueue(metainfo, TAG), HASH)
  assert.ok(calls.every(call => call.url.href === 'https://torrents.lan/proxy/rpc' && call.init.redirect === 'manual'))
  assert.ok(calls.every(call => call.init.headers.Authorization === 'Basic ' + Buffer.from('enve:fixture:private').toString('base64')))
  assert.deepEqual(calls[2].rpc.params, {
    metainfo: Buffer.from(torrent).toString('base64'), download_dir: '/complete/books/' + TAG,
    labels: [TAG, 'ebooks'], paused: false,
  })
  assert.deepEqual(calls[2].rpc, calls[3].rpc)
})

test('Transmission 4.0 uses the legacy RPC shape and leaves duplicate torrents untouched', async () => {
  const { client, calls } = transmission(({ rpc }) => {
    if (rpc.method === 'session_get') return json({ result: 'method name not recognized' })
    if (rpc.method === 'session-get') return json({ tag: 1, result: 'success', arguments: { 'rpc-version': 17 } })
    assert.equal(rpc.method, 'torrent-add')
    return json({ tag: 1, result: 'success', arguments: { 'torrent-duplicate': { hashString: HASH } } })
  }, { url: 'http://transmission.lan:9091' })
  const magnet = { format: 'magnet', data: 'magnet:?xt=urn:btih:' + HASH }
  await rejects(client.enqueue(magnet, TAG), 'rejected')
  assert.equal(calls.length, 3)
  assert.equal(calls[2].url.pathname, '/transmission/rpc')
  assert.deepEqual(calls[2].rpc.arguments, {
    filename: magnet.data, 'download-dir': '/complete/books/' + TAG, labels: [TAG, 'ebooks'], paused: false,
  })
})

test('Transmission recovers a lost response and imports only complete wanted files from a labeled torrent', async () => {
  const mine = { hash_string: HASH, labels: [TAG], percent_done: 1, metadata_percent_complete: 1,
    left_until_done: 0, status: 2, error: 0 }
  const unrelated = { ...mine, labels: [OTHER], hash_string: 'b'.repeat(40) }
  const payload = {
    download_dir: '/complete/books/' + TAG, files: [
      { name: 'Book/One.epub', length: 18, bytes_completed: 12 },
      { name: 'Book/Another.epub', length: 14, bytes_completed: 0 },
    ], file_stats: [{ wanted: true }, { wanted: false }],
  }
  const { client, calls } = transmission(({ rpc }) => {
    if (rpc.method === 'session_get') return trReply({ rpc_version: 18 })
    if (rpc.method === 'torrent_add') return Promise.reject(new Error('fixture:private'))
    if (rpc.params.fields.includes('files')) return trReply({ torrents: [{ ...mine, ...payload }] })
    return trReply({ torrents: [unrelated, mine] })
  })
  await rejects(client.enqueue(metainfo, TAG), 'ambiguous')
  assert.deepEqual(await client.find(TAG), { id: HASH, status: 'downloading', progress: 1 })
  assert.ok(!calls.at(-1).rpc.params.fields.includes('files'))
  mine.status = 6
  assert.deepEqual(await client.find(TAG), { id: HASH, status: 'downloading', progress: 1 })
  payload.files[0].bytes_completed = 18
  assert.deepEqual(await client.find(TAG, HASH), {
    id: HASH, status: 'completed', progress: 1,
    files: [{ path: '/complete/books/' + TAG + '/Book/One.epub', bytes: 18 }],
  })
  assert.equal(await client.find(TAG, unrelated.hash_string), null)
  assert.equal(calls.filter(call => call.rpc.method === 'torrent_add').length, 1)
  payload.files[0].name = '../One.epub'
  await rejects(client.find(TAG, HASH), 'unsafe_path')
  mine.error = 3
  assert.deepEqual(await client.find(TAG), { id: HASH, status: 'failed' })
  mine.error = 2
  mine.status = 4
  assert.deepEqual(await client.find(TAG), { id: HASH, status: 'downloading', progress: 1 })
})

function deluge(handler, config = {}) {
  const { calls, fetcher } = mock(call => {
    call.rpc = JSON.parse(call.init.body)
    return handler(call, calls.length)
  })
  const client = downloader({
    id: 'deluge', name: 'Deluge', type: 'deluge', url: 'http://deluge.lan/proxy/',
    password: 'fixture:private', category: 'books', pathPrefix: '/finished', ...config,
  }, { fetcher })
  return { client, calls }
}

const delugeReply = result => json({ id: 1, result, error: null })
const delugeFail = (code, message) => json({ id: 1, result: null, error: { code, message } })
const delugeLogin = session => text(JSON.stringify({ id: 1, result: true, error: null }), 200, {
  'Set-Cookie': '_session_id=' + session + '; Path=/proxy',
})

test('torrent cancellation pauses only an owned job and confirms the stopped state', async () => {
  for (const legacy of [false, true]) {
    let state = 'downloading'
    let tracked = TAG
    const { client, calls } = qbit(({ url, init }) => {
      const action = url.pathname.split('/').at(-1)
      if (action === 'login') return loggedIn()
      if (action === 'info') return json([{ hash: HASH, tags: tracked, state }])
      assert.equal(init.method, 'POST')
      assert.equal(init.body.toString(), 'hashes=' + HASH)
      if (legacy && action === 'stop') return text('', 404)
      assert.equal(action, legacy ? 'pause' : 'stop')
      state = legacy ? 'pausedDL' : 'stoppedDL'
      return text('')
    })
    assert.equal(await client.stop(TAG, HASH), 'pending')
    assert.equal(await client.stop(TAG, HASH), 'stopped')
    tracked = OTHER
    assert.equal(await client.stop(TAG, HASH), 'missing')
    assert.ok(!calls.some(call => call.url.pathname.includes('delete')))
  }

  for (const modern of [true, false]) {
    let status = 4
    let labels = [OTHER]
    const { client } = transmission(({ rpc }) => {
      if (rpc.method === 'session_get') return modern ? trReply({ rpc_version: 18 }) : json({})
      if (rpc.method === 'session-get') return json({ tag: 1, result: 'success', arguments: { 'rpc-version': 17 } })
      const reply = value => modern ? trReply(value) : json({ tag: 1, result: 'success', arguments: value })
      if (['torrent_get', 'torrent-get'].includes(rpc.method))
        return reply({ torrents: [{ [modern ? 'hash_string' : 'hashString']: HASH, status, labels }] })
      assert.equal(rpc.method, modern ? 'torrent_stop' : 'torrent-stop')
      assert.deepEqual(rpc.params ?? rpc.arguments, { ids: [HASH] })
      status = 0
      return reply({})
    })
    assert.equal(await client.stop(TAG, HASH), 'missing')
    labels = [TAG]
    assert.equal(await client.stop(TAG, HASH), 'pending')
    assert.equal(await client.stop(TAG, HASH), 'stopped')
  }

  let location = '/finished/books/' + OTHER
  let state = 'Downloading'
  const { client: daemon } = deluge(({ rpc }) => {
    if (rpc.method === 'auth.login') return delugeLogin('ready')
    if (rpc.method === 'web.connected') return delugeReply(true)
    if (rpc.method === 'core.get_torrents_status') return delugeReply({ [HASH]: { download_location: location, state } })
    assert.equal(rpc.method, 'core.pause_torrents')
    assert.deepEqual(rpc.params, [[HASH]])
    state = 'Paused'
    return delugeReply(null)
  })
  assert.equal(await daemon.stop(TAG, HASH), 'missing')
  location = '/finished/books/' + TAG
  assert.equal(await daemon.stop(TAG, HASH), 'pending')
  assert.equal(await daemon.stop(TAG, HASH), 'stopped')
})

test('Usenet cancellation scopes the pause to one tagged NZB and waits through post-processing', async () => {
  const id = 'SABnzbd_nzo_mine'
  let record = { nzo_id: id, filename: OTHER, status: 'Downloading' }
  const { client: sabClient } = sab(({ url }) => {
    const mode = url.searchParams.get('mode')
    if (mode === 'history') return json({ history: { slots: [] } })
    assert.equal(mode, 'queue')
    if (!url.searchParams.has('name')) return json({ queue: { slots: [record] } })
    assert.deepEqual([url.searchParams.get('name'), url.searchParams.get('value')], ['pause', id])
    record.status = 'Paused'
    return json({ status: true, nzo_ids: [id] })
  })
  assert.equal(await sabClient.stop(TAG, id), 'missing')
  record.filename = TAG
  assert.equal(await sabClient.stop(TAG, id), 'pending')
  assert.equal(await sabClient.stop(TAG, id), 'stopped')

  let job = nzbJob({ DupeKey: OTHER, Status: 'DOWNLOADING', ActiveDownloads: 1 })
  const { client: nzbClient } = nzbget(({ rpc: request }) => {
    if (request.method === 'listgroups') return rpc(job ? [job] : [])
    if (request.method === 'history') return rpc(job ? [] : [nzbJob({ Status: 'SUCCESS/ALL' })])
    assert.equal(request.method, 'editqueue')
    assert.deepEqual(request.params, ['GroupPause', '', [17]])
    job.Status = 'PAUSED'
    job.ActiveDownloads = 0
    return rpc(true)
  })
  assert.equal(await nzbClient.stop(TAG, '17'), 'missing')
  job.DupeKey = TAG
  assert.equal(await nzbClient.stop(TAG, '17'), 'pending')
  assert.equal(await nzbClient.stop(TAG, '17'), 'stopped')
  job.Status = 'UNPACKING'
  assert.equal(await nzbClient.stop(TAG, '17'), 'pending')
  job = null
  assert.equal(await nzbClient.stop(TAG, '17'), 'stopped')
})

test('Deluge uses a Web UI login and reauthenticates when an expired cookie was rejected before execution', async () => {
  let loginCount = 0
  const { client, calls } = deluge(({ rpc, init }) => {
    if (rpc.method === 'auth.login') {
      assert.deepEqual(rpc.params, ['fixture:private'])
      return delugeLogin('session' + ++loginCount)
    }
    if (rpc.method === 'web.connected') return delugeReply(true)
    assert.equal(rpc.method, 'core.add_torrent_file')
    return init.headers.Cookie === '_session_id=session1'
      ? delugeFail(1, 'Not authenticated')
      : delugeReply(HASH)
  })
  assert.equal(await client.enqueue(metainfo, TAG), HASH)
  assert.equal(loginCount, 2)
  assert.ok(calls.every(call => call.url.href === 'http://deluge.lan/proxy/json' && call.init.redirect === 'manual'))
  const attempts = calls.filter(call => call.rpc.method === 'core.add_torrent_file')
  assert.equal(attempts.length, 2)
  assert.deepEqual(attempts[0].rpc, attempts[1].rpc)
  assert.deepEqual(attempts[1].rpc.params, [TAG + '.torrent', Buffer.from(torrent).toString('base64'), {
    download_location: '/finished/books/' + TAG, move_completed: false, add_paused: false, remove_at_ratio: false,
  }])
})

test('Deluge reconciles a lost magnet reply by its exact directory and waits for the selected files', async () => {
  const mine = { download_location: '/finished/books/' + TAG, state: 'Checking', progress: 100,
    total_wanted: 20, total_remaining: 0, is_finished: true }
  const payload = {
    files: [{ index: 0, path: 'A/One.epub', size: 20 }, { index: 1, path: 'A/Other.epub', size: 9 }],
    file_priorities: [4, 0], file_progress: [0.8, 0],
  }
  const { client, calls } = deluge(({ rpc }) => {
    if (rpc.method === 'auth.login') return delugeLogin('initial')
    if (rpc.method === 'web.connected') return delugeReply(true)
    if (rpc.method === 'core.add_torrent_magnet') return Promise.reject(new Error('fixture:private'))
    assert.equal(rpc.method, 'core.get_torrents_status')
    return delugeReply(rpc.params[1].includes('files') ? { [HASH]: { ...mine, ...payload } }
      : { [HASH]: mine, ['b'.repeat(40)]: { ...mine, download_location: mine.download_location + 'extra' } })
  })
  await rejects(client.enqueue({ format: 'magnet', data: 'magnet:?xt=urn:btih:' + HASH }, TAG), 'ambiguous')
  assert.deepEqual(await client.find(TAG), { id: HASH, status: 'downloading', progress: 1 })
  assert.ok(!calls.at(-1).rpc.params[1].includes('files'))
  assert.deepEqual(calls.at(-1).rpc.params[0], { download_location: [mine.download_location, mine.download_location + '/'] })
  mine.state = 'Seeding'
  assert.deepEqual(await client.find(TAG), { id: HASH, status: 'downloading', progress: 1 })
  payload.file_progress[0] = 1
  assert.deepEqual(await client.find(TAG, HASH), {
    id: HASH, status: 'completed', progress: 1, files: [{ path: mine.download_location + '/A/One.epub', bytes: 20 }],
  })
  assert.deepEqual(calls.at(-1).rpc.params[0], { id: [HASH] })
  assert.equal(await client.find(OTHER, HASH), null)
  payload.files[0].path = '../One.epub'
  await rejects(client.find(TAG), 'unsafe_path')
  mine.state = 'Error'
  assert.deepEqual(await client.find(TAG), { id: HASH, status: 'failed' })
  assert.equal(calls.filter(call => call.rpc.method === 'core.add_torrent_magnet').length, 1)
})

test('Deluge rejects duplicate downloads and a disconnected daemon without touching existing torrents', async () => {
  let connected = false
  const { client, calls } = deluge(({ rpc }) => {
    if (rpc.method === 'auth.login') return delugeLogin('initial')
    if (rpc.method === 'web.connected') return delugeReply(connected)
    return delugeFail(4, 'Torrent already in session (' + HASH + ')')
  }, { url: 'https://deluge.lan/proxy/json' })
  await rejects(client.enqueue(metainfo, TAG), 'config')
  assert.equal(calls.length, 2)
  connected = true
  await rejects(client.enqueue(metainfo, TAG), 'rejected')
  assert.ok(calls.every(call => call.url.pathname === '/proxy/json'))
  assert.equal(calls.at(-1).rpc.method, 'core.add_torrent_file')
  assert.throws(() => deluge(() => {}, { category: '../other' }), { code: 'config' })
})

