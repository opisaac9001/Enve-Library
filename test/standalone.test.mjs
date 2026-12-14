import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import test from 'node:test'
import { coverImage, epub, fixture, managedEdition, password } from './standalone-fixture.mjs'

test('the standalone service owns accounts, library access, EPUB media and catalog state', async (t) => {
  const { start, login, api, query, url, stop } = await fixture(t)
  await start({ username: 'administrator', password })
  assert.equal((await api('enve')).standalone, true)
  await api('auth/login', { method: 'POST', status: 401, body: { username: 'administrator', password: 'invalid', clientKind: 'native' } })
  const base = url()
  const admin = await login('administrator')
  assert.equal((await api('auth/me', { token: admin })).canScanLibrary, false)
  const second = await api('enve/admin/libraries', { token: admin, method: 'POST', body: { name: 'Travel' }, status: 201 })
  const reader = await api('enve/admin/accounts', {
    token: admin, method: 'POST', status: 201, body: { username: 'reader', name: 'Reader',
      email: 'reader@example.invalid', password, libraryIds: [second.id], permissions: { canDownload: true } },
  })
  const readerToken = await login('reader')
  assert.deepEqual((await api('libraries', { token: readerToken })).map(({ id }) => id), [second.id])
  async function upload(name, libraryId) {
    const params = new URLSearchParams({ libraryId, pathId: libraryId, filename: name })
    const response = await fetch(base + 'enve/uploads?' + params, {
      method: 'POST', headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/octet-stream' }, body: epub,
    })
    assert.equal(response.status, 201, await response.clone().text())
    return response.json()
  }
  const { bookId } = await upload('Almanac.epub', 1)
  assert.equal((await upload('Same book again.epub', 1)).bookId, bookId)
  assert.equal((await query(admin)).total, 1)
  assert.equal((await query(readerToken)).total, 0)
  await api('books/' + bookId, { token: readerToken, status: 404 })
  await api('books/' + bookId + '/metadata', { token: admin, method: 'PATCH', body: { tags: ['Côte'] } })
  assert.equal((await query(admin, { query: 'Coastal', tags: ['CÔTE'] })).items[0].id, bookId)
  const shelf = await api('collections', { token: admin, method: 'POST', body: { name: 'For later' }, status: 201 })
  const collected = await api('collections/' + shelf.id + '/books/' + bookId, { token: admin, method: 'PUT', body: {} })
  assert.equal(collected.bookCount, 1)
  assert.equal((await query(admin, { shelf: shelf.id })).items[0].id, bookId)
  assert.deepEqual(await api('collections', { token: readerToken }), [])
  const { files } = await api('books/' + bookId, { token: admin })
  const root = 'books/' + bookId + '/files/' + files[0].id
  const manifest = await api(root + '/epub', { token: admin })
  assert.equal(manifest.title, 'Coastal Almanac')
  assert.equal(manifest.readingOrder[0].href, 'OPS/Chapter One+.xhtml')
  const chapter = await fetch(base + root + '/epub/' + manifest.version + '/OPS/Chapter%20One%2B.xhtml',
    { headers: { Authorization: 'Bearer ' + admin } })
  assert.equal(chapter.status, 200)
  assert.match(await chapter.text(), /harbor opens at dawn/)
  const download = base + 'books/files/' + files[0].id + '/download'
  const range = await fetch(download, { headers: { Authorization: 'Bearer ' + admin, Range: 'bytes=-25' } })
  assert.equal(range.status, 206)
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), epub.subarray(-25))
  const inaccessible = await fetch(download, { headers: { Authorization: 'Bearer ' + readerToken } })
  assert.equal(inaccessible.status, 404)

  await api('enve/admin/accounts/' + reader.id, { token: admin, method: 'PATCH',
    body: { revision: reader.revision, libraryIds: [1] } })
  assert.equal((await query(readerToken)).items[0].id, bookId)
  await stop()
  await start()
  const restarted = await login('administrator')
  assert.equal((await query(restarted, { tags: ['Côte'] })).items[0].id, bookId)
})

test('in-place scans preserve the reader’s edition through moves, missing mounts and restart', async (t) => {
  const { start, stop, login, api, query, media, data, url, folders, rescan } = await fixture(t)
  const source = join(media, 'First.epub')
  const moved = join(media, 'Renamed.epub')
  await writeFile(source, epub)
  await symlink(source, join(media, 'Linked.epub'))
  await writeFile(join(media, 'Unreadable.epub'), 'broken')
  await writeFile(join(media, 'Notes.txt'), 'notes')
  await start({ username: 'admin', password, folders })
  const token = await login('admin')
  assert.ok((await api('enve')).features.includes('library-scans-v1'))
  assert.equal((await api('auth/me', { token })).canScanLibrary, true)
  const scans = async () => (await api('enve/libraries/scans', { token })).scans
  const scan = () => rescan(token)
  const first = await scan()
  assert.equal(first.state, 'completed')
  assert.deepEqual([first.visited, first.added, first.errors, first.skipped], [2, 1, 1, 1])
  assert.ok(!JSON.stringify(first).includes(media))
  assert.equal(first.issues[0].name, 'Unreadable.epub')
  assert.equal((await readdir(data)).includes('books'), false)
  const [book] = (await query(token)).items
  const file = book.files[0]
  const root = 'books/' + book.id + '/files/' + file.id
  const headers = { Authorization: 'Bearer ' + token }
  const chapter = await fetch(url() + root + '/epub/' + file.version + '/OPS/Chapter%20One%2B.xhtml', { headers })
  assert.equal(chapter.status, 200)
  assert.match(await chapter.text(), /harbor opens at dawn/)
  const download = () => fetch(url() + root + '/content', { headers })
  assert.deepEqual(Buffer.from(await (await download()).arrayBuffer()), epub)
  const locator = { href: 'OPS/Chapter%20One%2B.xhtml', type: 'application/xhtml+xml', locations: { progression: 0.4 } }
  await api('reading-progress', { token, method: 'PUT', body: { writes: [
    { kind: 'text', editedAt: new Date().toISOString(), fileId: file.id, percentage: 40, text: { locator } },
  ] } })
  await api('books/' + book.id + '/metadata', { token, method: 'PATCH', body: { tags: ['Travel'] } })
  await rename(source, moved)
  assert.equal((await scan()).matched, 1)
  assert.equal((await query(token)).items[0].files[0].version, file.version)
  assert.deepEqual((await query(token)).items[0].tags, ['Travel'])
  await rename(media, media + '-offline')
  assert.equal((await scan()).state, 'failed')
  assert.equal((await query(token)).total, 1)
  assert.equal((await download()).status, 404)
  await mkdir(media)
  const empty = await scan()
  assert.equal(empty.state, 'failed')
  assert.match(empty.message, /empty/)
  assert.equal((await query(token)).total, 1)
  await rm(media, { recursive: true })
  await rename(media + '-offline', media)
  await writeFile(moved, 'incomplete')
  assert.equal((await scan()).errors, 2)
  assert.equal((await query(token)).items[0].id, book.id)
  assert.equal((await download()).status, 412)
  await writeFile(moved, epub)
  await rename(moved, moved + '.offline')
  assert.equal((await scan()).missing, 1)
  assert.equal((await query(token)).total, 0)
  await rename(moved + '.offline', moved)
  assert.equal((await scan()).matched, 1)
  await stop()
  await start({ folders })
  assert.equal((await scans())[0].state, 'completed')
  assert.equal((await query(token)).items[0].id, book.id)
  const progress = await api('reading-progress?bookId=' + book.id, { token })
  assert.deepEqual(progress.items[0].text.locator, locator)
  const different = Buffer.from(epub)
  different.write('Distant', different.indexOf('Coastal'))
  await writeFile(moved, different)
  assert.equal((await download()).status, 412)
  await scan()
  const replacement = (await query(token)).items[0]
  assert.notEqual(replacement.id, book.id)
  assert.equal((await download()).status, 404)
  await stop()
  await start({ folders: [] })
  assert.equal((await query(token)).total, 0)
  assert.equal((await scans()).length, 0)
})

test('scheduled scans and manual controls respect each manager’s library assignments', async (t) => {
  const { start, login, api, query, folders, media, waitForScan } = await fixture(t)
  await writeFile(join(media, 'Coastal.epub'), epub)
  await start({ username: 'admin', password, folders, scanMinutes: 5 })
  const token = await login('admin')
  assert.equal((await waitForScan(token)).added, 1)
  const [library] = await api('enve/admin/libraries', { token })
  assert.equal(library.sourceFolders, 1)
  const other = await api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Travel' }, status: 201 })
  assert.equal(other.sourceFolders, 0)
  const account = async (username, libraryId, canManageLibrary) => {
    await api('enve/admin/accounts', { token, method: 'POST', status: 201,
      body: { username, name: username, email: username + '@example.invalid', password,
        libraryIds: [libraryId], permissions: { canManageLibrary } } })
    return login(username)
  }
  const manager = await account('manager', other.id, true)
  assert.deepEqual((await api('enve/libraries/scans', { token: manager })).scans, [])
  assert.equal((await query(manager)).total, 0)
  assert.equal((await api('auth/me', { token: manager })).canScanLibrary, false)
  await api('enve/libraries/1/scan', { token: manager, method: 'POST', body: {}, status: 404 })
  const reader = await account('reader', 1, false)
  assert.equal((await query(reader)).total, 1)
  assert.equal((await api('auth/me', { token: reader })).canScanLibrary, false)
  await api('enve/libraries/scans', { token: reader, status: 403 })
  await api('enve/libraries/1/scan', { token: reader, method: 'POST', body: {}, status: 403 })
})

const audioTools = ['ffmpeg', 'ffprobe'].every(tool => spawnSync(tool, ['-version']).status === 0)

test('disc folders form one playable audiobook with ordered chapters and stable identity', { skip: !audioTools }, async (t) => {
  const { start, login, api, url, query, folders, media, rescan } = await fixture(t)
  const album = join(media, 'Ocean')
  for (const [disc, title, hz] of [[2, 'Gulls', 600], [1, 'Tides', 440]]) {
    const path = join(album, 'Disc ' + disc)
    await mkdir(path, { recursive: true })
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=' + hz + ':duration=1',
      '-f', 'lavfi', '-i', 'color=c=orange:s=800x400:d=0.1', '-map', '0:a', '-map', '1:v',
      '-frames:v', '1', '-c:v', 'mjpeg', '-disposition:v:0', 'attached_pic', '-metadata', 'artist=Alex Reed',
      '-metadata', disc === 1 ? 'composer=Lee Casey' : 'composer=lee casey;June, Rose', '-metadata', 'date=2025', '-metadata', 'genre=Nature',
      '-metadata', 'album=Bay Recordings', '-metadata', 'title=' + title, join(path, '01.mp3')])
  }
  await start({ username: 'admin', password, folders })
  const token = await login('admin')
  const result = await rescan(token)
  assert.deepEqual([result.visited, result.added, result.errors], [2, 1, 0])
  const [book] = (await query(token, { query: 'Bay Recordings' })).items
  assert.deepEqual(book.authors, ['Alex Reed'])
  assert.deepEqual(book.narrators, ['Lee Casey', 'June, Rose'])
  const filtered = await query(token, { facets: { narrator: 'june, rose' } })
  assert.equal(filtered.items[0].id, book.id)
  assert.equal((await query(token, { exclude: { narrator: ['Lee Casey'] } })).items.length, 0)
  const narrators = await api('books/facets/narrator?search=casey', { token })
  assert.deepEqual(narrators.items, [{ name: 'Lee Casey', bookCount: 1 }])
  assert.deepEqual(book.genres, ['Nature'])
  assert.equal(book.publishedYear, 2025)
  const cover = await fetch(url() + 'books/' + book.id + '/cover?kind=audio', { headers: { Authorization: 'Bearer ' + token } })
  assert.equal(cover.status, 200)
  assert.equal(cover.headers.get('content-type'), 'image/jpeg')
  assert.equal(Buffer.from(await cover.arrayBuffer()).readUInt16BE(), 0xffd8)
  const path = 'audiobooks/' + book.id
  const { assets, chapters } = await api(path + '/manifest', { token })
  assert.equal(assets.length, 2)
  assert.deepEqual(chapters.map(chapter => chapter.title), ['Tides', 'Gulls'])
  const content = () => fetch(url() + path + '/assets/' + assets[1].assetId + '/content',
    { headers: { Authorization: 'Bearer ' + token, Range: 'bytes=475-540' } })
  const expected = (await readFile(join(album, 'Disc 2', '01.mp3'))).subarray(475, 541)
  const stream = await content()
  assert.equal(stream.status, 206)
  assert.deepEqual(Buffer.from(await stream.arrayBuffer()), expected)
  for (const disc of ['Disc 1', 'Disc 2']) {
    const original = join(album, disc)
    const offline = join(album, '.offline')
    await rename(original, offline)
    const partial = await rescan(token)
    assert.deepEqual([partial.added, partial.missing, partial.errors], [0, 0, 1])
    assert.match(partial.issues[0].reason, /Missing audiobook tracks/)
    assert.deepEqual((await query(token)).items.map(row => row.id), [book.id])
    if (disc === 'Disc 2') assert.equal((await content()).status, 404)
    await rename(offline, original)
    assert.equal((await rescan(token)).matched, 1)
    assert.deepEqual(Buffer.from(await (await content()).arrayBuffer()), expected)
  }
  await rename(album, join(media, 'Bay'))
  assert.equal((await rescan(token)).matched, 1)
  assert.equal((await query(token)).items[0].id, book.id)
  assert.deepEqual(Buffer.from(await (await content()).arrayBuffer()), expected)
})

test('partial track sets do not split a known audiobook or affect nearby folders', { skip: !audioTools }, async t => {
  const { start, stop, login, query, folders, media, rescan } = await fixture(t)
  const album = join(media, 'Radio [2026]')
  const other = album + ' live'
  await mkdir(album)
  await mkdir(other)
  for (const number of [1, 2, 3]) {
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=' + number * 120 + ':duration=1',
      join(album, number + '.mp3')])
  }
  await start({ username: 'admin', password, folders })
  const token = await login('admin')
  assert.equal((await rescan(token)).added, 1)
  const [original] = (await query(token)).items
  await rename(join(album, '2.mp3'), join(other, '2.mp3'))
  const interrupted = await rescan(token)
  assert.deepEqual([interrupted.added, interrupted.errors, interrupted.missing], [1, 1, 0])
  assert.equal(interrupted.issues[0].name, 'Radio [2026]')
  await stop()
  await start({ folders })
  assert.equal((await rescan(token)).errors, 1)
  assert.equal((await query(token)).total, 2)
  await rename(join(other, '2.mp3'), join(album, '2.mp3'))
  await rename(join(album, '3.mp3'), join(album, '.last'))
  const shorter = await rescan(token)
  assert.deepEqual([shorter.added, shorter.errors, shorter.missing], [0, 1, 1])
  await rename(join(album, '.last'), join(album, '3.mp3'))
  const restored = await rescan(token)
  assert.deepEqual([restored.matched, restored.errors], [1, 0])
  assert.deepEqual((await query(token)).items.map(row => row.id), [original.id])
})

test('standalone browser uploads advertise the native size limit and ingest FLAC directly', { skip: !audioTools }, async (t) => {
  const { start, login, api, media, query, url } = await fixture(t)
  await start({ username: 'admin', password })
  const token = await login('admin')
  const [destination] = await api('enve/uploads/destinations', { token })
  assert.equal(destination.maxBytes, 8 * 1024 ** 3)
  assert.equal(destination.paths[0].label, 'Managed storage')
  for (const format of ['wav', 'aac', 'flac', 'ogg']) assert.ok(destination.formats.includes(format))
  const input = join(media, 'Almanac.flac')
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=225:duration=1',
    '-metadata', 'title=Harbor', '-metadata', 'narrator=Avery Lane', input])
  const data = await readFile(input)
  const response = await fetch(url() + 'enve/uploads?pathId=1&libraryId=1&filename=Almanac.flac', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' }, body: data,
  })
  assert.equal(response.status, 201)
  const result = await response.json()
  assert.equal(result.scanRequired, false)
  const [book] = (await query(token)).items
  assert.equal(book.id, result.bookId)
  assert.equal(book.title, 'Harbor')
  assert.deepEqual(book.narrators, ['Avery Lane'])
  const path = 'audiobooks/' + book.id
  const { assets } = await api(path + '/manifest', { token })
  const stream = await fetch(url() + path + '/assets/' + assets[0].assetId + '/content',
    { headers: { Authorization: 'Bearer ' + token } })
  assert.equal(stream.status, 200)
  assert.deepEqual(Buffer.from(await stream.arrayBuffer()), data)
})

test('watched directories pick up new subfolders and coalesce file changes', async (t) => {
  const { start, login, api, query, media, waitForScan } = await fixture(t)
  await start({ username: 'admin', password, folders: [{ libraryId: 1, path: media, watch: true }] })
  const token = await login('admin')
  const first = await waitForScan(token)
  assert.equal(first.state, 'completed')
  assert.equal(first.watching, true)
  assert.equal(first.watchUnavailable, false)
  const directory = join(media, 'Incoming')
  await mkdir(directory)
  await writeFile(join(directory, 'One.epub'), epub)
  async function nextScan(previous) {
    for (let i = 0; i < 100; i++) {
      await delay(100)
      const [status] = (await api('enve/libraries/scans', { token })).scans
      if (status.state === 'completed' && status.startedAt !== previous.startedAt) return status
    }
    assert.fail('No automatic rescan')
  }
  const second = await nextScan(first)
  assert.equal(second.added, 1)
  const before = (await query(token)).items[0]
  await rename(join(directory, 'One.epub'), join(directory, 'Two.epub'))
  await writeFile(join(directory, 'notes.txt'), 'notes')
  const third = await nextScan(second)
  assert.equal(third.matched, 1)
  assert.equal(third.skipped, 1)
  assert.equal((await query(token)).items[0].id, before.id)
})

const adminMetadata = 'enve/admin/metadata'
const libraryMetadata = adminMetadata + '/libraries/1'
const jobs = adminMetadata + '/jobs'

async function jobResult(api, token, id) {
  for (let n = 0; n < 250; n++) {
    const result = await api(jobs + '/' + id, { token })
    if (!['running', 'queued'].includes(result.status)) return result
    await delay(10)
  }
  assert.fail('Metadata refresh did not finish')
}

test('native metadata policies persist, constrain providers, protect edits and enforce review', async (t) => {
  const { start, stop, login, api, media, rescan, folders, query } = await fixture(t)
  const requested = []
  const metadataFetch = async (address, init) => {
    const url = new URL(address)
    requested.push(url.hostname)
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
    if (url.hostname === 'openlibrary.org') {
      assert.equal(url.searchParams.get('author'), 'Avery Lane')
      return Response.json({ docs: [
        { key: '/works/OL17W', title: 'Coastal Almanac', author_name: ['Another Author'], subject: ['Wrong'] },
        { key: '/works/OL18W', title: 'Coastal Almanac', author_name: ['Avery Lane'], subject: ['Maps'] },
      ] })
    }
    assert.equal(url.hostname, 'itunes.apple.com')
    assert.equal(url.searchParams.get('term'), 'Coastal Almanac Avery Lane')
    return Response.json({ results: [{ trackId: 111, trackName: 'Coastal Almanac', artistName: 'Avery Lane',
      description: '<p>Regional guide</p>', genres: ['Travel'], releaseDate: '2025-03-17T12:00:00Z' }] })
  }
  await start({ username: 'admin', password, folders, metadataFetch })
  const token = await login('admin')
  for (const feature of ['metadata-admin-v1', 'library-metadata-policies-v1', 'metadata-jobs-v1'])
    assert.ok((await api('enve')).features.includes(feature))
  await api('enve/admin/accounts', { token, method: 'POST', body: { username: 'member', name: 'Member',
    password, email: 'member@example.invalid', libraryIds: [1], permissions: { canEditMetadata: true } }, status: 201 })
  const member = await login('member')
  for (const path of [adminMetadata, libraryMetadata, jobs]) await api(path, { token: member, status: 403 })
  await api(adminMetadata + '/writeback', { token: member, status: 403 })
  const writeback = await api(adminMetadata + '/writeback', { token })
  assert.deepEqual(Object.keys(writeback.settings), ['sidecar'])
  assert.equal(writeback.settings.sidecar.enabled, false)
  assert.ok(!(await api('enve')).features.includes('metadata-writeback-v1'))
  await writeFile(join(media, 'Coastal.epub'), epub)
  await rescan(token)
  const [book] = (await query(token)).items
  const bookId = book.id
  const settings = await api(adminMetadata, { token })
  assert.ok(settings.providers.every(row => !row.active))
  const getPolicy = () => api(libraryMetadata, { token })
  const initial = await getPolicy()
  assert.equal(initial.inherited, true)
  assert.equal(initial.settings.reviewBeforeApply, true)
  assert.equal(initial.settings.autoMatch, false)
  await api(jobs, { token, method: 'POST', body: { revision: initial.revision, bookId }, status: 400 })
  assert.deepEqual(requested, [])
  const provider = (revision, id) => api(adminMetadata + '/providers', { token, method: 'PATCH', body: { id, enabled: true, revision } })
  const open = await provider(settings.revision, 'OpenLibrary')
  await api(jobs, { token, method: 'POST', body: { libraryId: 1, revision: (await getPolicy()).revision }, status: 400 })
  const apple = await provider(open.revision, 'AppleBooks')
  const order = await api(adminMetadata + '/order', { token, method: 'PATCH', body: {
    revision: apple.revision, fields: { categories: ['AppleBooks', 'OpenLibrary'] },
  } })
  assert.deepEqual(order.fieldOrder.categories, ['AppleBooks', 'OpenLibrary'])
  await api(libraryMetadata, { token, method: 'PATCH', body: { revision: initial.revision, autoMatch: true }, status: 409 })
  const revision = (await getPolicy()).revision
  await api(libraryMetadata, { token, method: 'PATCH', body: { revision, fieldOrder: { tags: ['OpenLibrary', 'OpenLibrary'] } }, status: 400 })
  const policy = await api(libraryMetadata, { token, method: 'PATCH', body: { revision,
    fieldOrder: { categories: ['OpenLibrary', 'AppleBooks'] }, enabledFields: { applebooksId: false } } })
  const run = async () => {
    const job = await api(jobs, { token, method: 'POST', body: { revision: policy.revision, bookId }, status: 202 })
    return jobResult(api, token, job.id)
  }
  const detail = await run()
  assert.equal(detail.status, 'completed')
  assert.deepEqual(requested, ['openlibrary.org', 'itunes.apple.com'])
  const [proposal] = detail.proposals.items
  assert.deepEqual(proposal.candidate.categories, ['Maps'])
  assert.equal(proposal.sources.categories, 'Open Library')
  assert.equal(proposal.candidate.description, 'Regional guide')
  assert.equal(proposal.candidate.applebooksId, undefined)
  assert.equal((await query(token)).items[0].description, undefined)
  const review = { proposalId: proposal.proposalId, fields: ['description', 'categories'], decision: 'accept' }
  await api(jobs + '/' + detail.id + '/review', { token: member, method: 'POST', body: review, status: 403 })
  await api('books/' + bookId + '/metadata', { token, method: 'PATCH', body: { tags: ['Mine'] } })
  await api(jobs + '/' + detail.id + '/review', { token, method: 'POST', body: review, status: 409 })
  await api(jobs + '/' + detail.id + '/review', { token, method: 'POST', body: { decision: 'reject', proposalId: bookId } })
  const second = await run()
  assert.equal(requested.length, 2)
  await stop()
  await start({ folders, metadataFetch })
  assert.equal((await getPolicy()).revision, policy.revision)
  const path = jobs + '/' + second.id + '/review'
  await api(path, { token, method: 'POST', body: { ...review, fields: ['title'] }, status: 400 })
  assert.equal((await api(path, { token, method: 'POST', body: review })).progress.applied, 1)
  await api(path, { token, method: 'POST', body: review, status: 409 })
  const [updated] = (await query(token)).items
  assert.equal(updated.description, 'Regional guide')
  assert.deepEqual(updated.genres, ['Maps'])
  assert.deepEqual(updated.tags, ['Mine'])
  assert.equal(updated.publishedYear, undefined)
  const restored = await api(libraryMetadata + '/reset', { token, method: 'POST', body: { revision: policy.revision } })
  assert.equal(restored.inherited, true)
  assert.deepEqual(restored.settings.fieldOrder.categories, ['AppleBooks', 'OpenLibrary'])
})

test('native automatic matching runs once per imported book and a plugin refresh can be cancelled', async (t) => {
  const { start, login, api, media, rescan, folders, query } = await fixture(t)
  const entered = Promise.withResolvers()
  let calls = 0
  const fetcher = async (address, init) => {
    if (address.endsWith('provider/info')) return Response.json({ name: 'Book data', key: 'data', version: '1', capabilities: ['search'] })
    calls++
    if (calls > 1) {
      entered.resolve()
      await delay(2000, null, { signal: init.signal })
    }
    return Response.json({ matches: [{ id: '11', title: 'Coastal Almanac', authors: ['Avery Lane'], publisher: 'Independent Press' }] })
  }
  await start({ username: 'admin', password, folders }, { origins: 'http://provider.test', fetcher })
  const token = await login('admin')
  await api('enve/admin/plugins', { token, method: 'POST', body: { baseUrl: 'http://provider.test', enabled: true } })
  const current = await api(libraryMetadata, { token })
  const provider = current.providers.find(row => row.plugin)
  const policy = await api(libraryMetadata, { token, method: 'PATCH', body: { revision: current.revision,
    fieldOrder: { publisher: [provider.id] }, autoMatch: true, reviewBeforeApply: false } })
  await writeFile(join(media, 'Coastal.epub'), epub)
  await rescan(token)
  const [job] = (await api(jobs, { token })).items
  assert.equal(job.automatic, true)
  const result = await jobResult(api, token, job.id)
  assert.equal(result.progress.applied, 1)
  assert.equal((await query(token)).items[0].publisher, 'Independent Press')
  await rescan(token)
  assert.equal((await api(jobs, { token })).items.length, 1)
  assert.equal(calls, 1)
  const refresh = await api(jobs, { token, method: 'POST', status: 202, body: { revision: policy.revision, libraryId: 1 } })
  await Promise.race([entered.promise, delay(2000, null, { ref: false }).then(() => assert.fail('No provider search'))])
  const cancelled = await api(jobs + '/' + refresh.id + '/cancel', { token, method: 'POST', body: {} })
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.progress.completed, 0)
})

test('native bulk edits apply reviewed values and reject a stale preview', async (t) => {
  const { start, login, api, media, rescan, folders, query } = await fixture(t)
  await start({ username: 'admin', password, folders })
  const token = await login('admin')
  await writeFile(join(media, 'Coastal.epub'), epub)
  await rescan(token)
  const [book] = (await query(token)).items
  const changes = { tags: { action: 'add', value: ['Favorite'] }, genres: { action: 'set', value: ['Nature'] } }
  const body = { bookIds: [book.id], changes }
  const preview = () => api('books/metadata/bulk/preview', { token, method: 'POST', body })
  const original = await preview()
  assert.ok(original.items[0].fields.every(field => field.status === 'change'))
  await api('books/' + book.id + '/metadata', { token, method: 'PATCH', body: { tags: ['Existing'] } })
  const apply = (revision, status) => api('books/metadata/bulk', { token, method: 'PUT', body: { ...body, revision }, status })
  await apply(original.revision, 409)
  assert.equal((await apply((await preview()).revision, 200)).items[0].status, 'updated')
  const [updated] = (await query(token)).items
  assert.deepEqual(updated.tags, ['Existing', 'Favorite'])
  assert.deepEqual(updated.genres, ['Nature'])
})

test('field protection survives direct editing and blocks automatic matches, imports and bulk changes', async (t) => {
  const { start, login, api, media, rescan, folders, query } = await fixture(t)
  const metadataFetch = async () => Response.json({ results: [{ kind: 'ebook', trackId: 7, trackName: 'Coastal Almanac',
    artistName: 'Avery Lane', genres: ['Fiction'], description: 'New description' }] })
  await start({ username: 'admin', password, folders, metadataFetch })
  const token = await login('admin')
  await writeFile(join(media, 'Guide.epub'), epub)
  await rescan(token)
  const [book] = (await query(token)).items
  const path = 'books/' + book.id
  const current = () => api(path, { token })
  const patch = (body, status = 200) => api(path + '/metadata', { token, method: 'PATCH', body, status })
  const { revision } = (await current()).metadataLocks
  const locked = await patch({ genres: ['Nature'], locks: { revision, fields: { categories: true, description: true } } })
  assert.equal(locked.metadataLocks.fields.categories, true)
  await patch({ genres: ['Old'], locks: { revision, fields: { categories: false } } }, 409)
  await patch({ locks: { revision: locked.metadataLocks.revision, fields: { unknown: true } } }, 400)
  await patch({ genres: ['Oceans'] })
  const preview = await api('books/metadata/bulk/preview', { token, method: 'POST',
    body: { bookIds: [book.id], changes: { genres: { action: 'clear' } } } })
  assert.equal(preview.items[0].fields[0].status, 'locked')
  const transfer = (path, body) => api('enve/metadata-import/' + path, { token, method: 'POST', body })
  const source = { title: book.title, authors: book.authors, formats: book.formats, genres: ['Fiction'], publisher: 'Review Press' }
  const { plan } = await transfer('match', { libraryId: 1, document: { schema: 'enve-catalog-v1', books: [source] } })
  const reviewed = await transfer('review', { plan, choices: [{ row: 0, bookId: book.id }], fields: ['publisher', 'genres'], mode: 'replace' })
  assert.equal(reviewed.items[0].fields.find(field => field.key === 'genres').status, 'locked')
  const imported = await transfer('apply', { review: reviewed.review })
  assert.equal(imported.items[0].status, 'updated')
  assert.equal((await current()).publisher, 'Review Press')
  const settings = await api(adminMetadata, { token })
  await api(adminMetadata + '/providers', { token, method: 'PATCH', body: { revision: settings.revision, id: 'AppleBooks', enabled: true } })
  const policy = await api(libraryMetadata, { token, method: 'PATCH', body: { revision: (await api(libraryMetadata, { token })).revision,
    reviewBeforeApply: false, replaceMode: 'REPLACE_WHEN_PROVIDED' } })
  const run = async () => {
    const job = await api(jobs, { token, method: 'POST', body: { revision: policy.revision, bookId: book.id }, status: 202 })
    return jobResult(api, token, job.id)
  }
  await run()
  const after = await current()
  assert.deepEqual(after.genres, ['Oceans'])
  assert.equal(after.description, undefined)
  await patch({ locks: { revision: after.metadataLocks.revision, fields: { description: false } } })
  await run()
  assert.equal((await current()).description, 'New description')
})

test('automatic refresh waits for review on ambiguous matches and recovers interrupted work', async (t) => {
  const { start, stop, login, api, media, folders, query, rescan } = await fixture(t)
  const started = Promise.withResolvers()
  const metadataFetch = async (_, { signal }) => {
    started.resolve()
    await delay(10000, null, { signal })
  }
  await start({ username: 'admin', password, folders, metadataFetch })
  const token = await login('admin')
  const settings = await api(adminMetadata, { token })
  await api(adminMetadata + '/providers', { token, method: 'PATCH', body: { revision: settings.revision, id: 'AppleBooks', enabled: true } })
  await api(libraryMetadata, { token, method: 'PATCH', body: { revision: (await api(libraryMetadata, { token })).revision,
    reviewBeforeApply: false, autoMatch: true } })
  await writeFile(join(media, 'Guide.epub'), epub)
  await rescan(token)
  await Promise.race([started.promise, delay(1000, null, { ref: false }).then(() => assert.fail('Refresh not started'))])
  const [job] = (await api(jobs, { token })).items
  assert.equal(job.status, 'running')
  await stop()
  await start({ folders, metadataFetch: async () => Response.json({ results: [1, 2].map(trackId => ({
    trackId, trackName: 'Coastal Almanac', artistName: 'Avery Lane', description: 'Edition ' + trackId,
  })) }) })
  const result = await jobResult(api, token, job.id)
  assert.equal(result.status, 'completed')
  assert.equal(result.progress.applied, 0)
  assert.equal(result.proposals.remaining, 1)
  assert.equal(result.proposals.items[0].uncertain, true)
  assert.equal((await query(token)).items[0].description, undefined)
})

test('native cover edits respect grants, stale previews and source media across restart', { skip: !audioTools }, async t => {
  const { start, stop, login, api, media, rescan, folders, url, query } = await fixture(t)
  const options = { coverEncoder: 'ffmpeg' }
  await start({ username: 'admin', password, folders }, undefined, options)
  const token = await login('admin')
  await writeFile(join(media, 'Guide.epub'), epub)
  await rescan(token)
  const [book] = (await query(token)).items
  const path = 'books/' + book.id
  assert.equal(book.hasCover, false)
  const { coverArt } = await api(path, { token })
  assert.equal(coverArt.custom, false)
  assert.equal(coverArt.original, false)
  assert.equal(coverArt.kind, 'book')
  const features = (await api('enve')).features
  assert.ok(features.includes('cover-edit-v1') && features.includes('cover-migration-v1'))
  const cover = (user, method = 'GET', revision, body, claim) => fetch(url() + path + '/cover', {
    method, body, headers: { Authorization: 'Bearer ' + user,
      ...(revision && { 'If-Match': '"' + revision + '"' }), ...(claim && { 'X-Enve-Account-Id': claim }) },
  })
  const artwork = coverImage('teal')
  const other = await api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Personal' }, status: 201 })
  const reader = await api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1], permissions: {} } })
  const user = await login('reader')
  assert.equal((await api(path, { token: user })).coverArt, undefined)
  assert.equal((await cover(user, 'PUT', coverArt.revision, artwork)).status, 403)
  assert.equal((await cover(token, 'PUT', coverArt.revision, artwork, reader.id)).status, 401)
  assert.equal((await cover(token, 'PUT', undefined, artwork)).status, 428)
  assert.equal((await cover(token, 'PUT', coverArt.revision, Buffer.from('<svg/>'))).status, 422)
  assert.equal((await cover(token, 'PUT', coverArt.revision, Buffer.alloc(4194305))).status, 413)
  assert.equal((await cover(token)).status, 404)
  const saved = await cover(token, 'PUT', coverArt.revision, artwork)
  assert.equal(saved.status, 200)
  const current = await saved.json()
  assert.equal(current.custom, true)
  assert.equal((await query(token)).items[0].hasCover, true)
  assert.notEqual(current.revision, coverArt.revision)
  assert.equal((await cover(token, 'DELETE', coverArt.revision)).status, 412)
  assert.equal((await cover(user, 'DELETE', current.revision)).status, 403)
  const bytes = Buffer.from(await (await cover(user)).arrayBuffer())
  assert.equal(bytes.readUInt16BE(), 0xffd8)
  await api('enve/admin/accounts/' + reader.id, { token, method: 'PATCH',
    body: { revision: reader.revision, libraryIds: [other.id], permissions: { canEditMetadata: true } } })
  assert.equal((await cover(user)).status, 404)
  assert.equal((await cover(user, 'DELETE', current.revision)).status, 404)
  await stop()
  await start({ folders }, undefined, options)
  const admin = await login('admin')
  assert.deepEqual(Buffer.from(await (await cover(admin)).arrayBuffer()), bytes)
  assert.equal((await cover(admin, 'DELETE', current.revision)).status, 200)
  assert.equal((await cover(admin)).status, 404)
  assert.equal((await api(path, { token: admin })).hasCover, false)
  assert.equal((await cover(admin, 'PUT', coverArt.revision, artwork)).status, 412)
  assert.deepEqual(await readFile(join(media, 'Guide.epub')), epub)
})

test('standalone migration reviews, protects and applies artwork with the selected catalog fields', { skip: !audioTools }, async t => {
  const { start, login, api, media, rescan, folders, url, query } = await fixture(t)
  await start({ username: 'admin', password, folders }, undefined, { coverEncoder: 'ffmpeg' })
  const token = await login('admin')
  const file = join(media, 'Lighthouse.mp3')
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=1', '-f', 'lavfi', '-i', 'color=c=orange:s=400x400',
    '-map', '0:a', '-map', '1:v', '-frames:v', '1', '-c:v', 'mjpeg', '-disposition:v:0', 'attached_pic',
    '-metadata', 'artist=Alex Reed', '-metadata', 'title=Lighthouse', file])
  await rescan(token)
  const [book] = (await query(token)).items
  const path = 'books/' + book.id
  const state = () => api(path, { token })
  const cover = (method = 'GET', revision, body) => fetch(url() + path + '/cover?kind=audio', {
    method, headers: { Authorization: 'Bearer ' + token, ...(revision && { 'If-Match': '"' + revision + '"' }) }, body,
  })
  const bytes = async () => Buffer.from(await (await cover()).arrayBuffer())
  const original = await bytes()
  const { coverArt, metadataLocks } = await state()
  assert.equal(coverArt.original, true)
  assert.equal(coverArt.kind, 'audio')
  assert.equal(metadataLocks.fields.audiobookCover, false)
  const post = (path, body, status = 200) => api('enve/' + path, { token, method: 'POST', body, status })
  const options = { source: { kind: 'all' }, format: 'json', includeCovers: true }
  const { revision, coverCount } = await post('catalog-export/preview', options)
  assert.equal(coverCount, 1)
  const document = await post('catalog-export/download', { ...options, revision })
  assert.ok(document.books[0].covers.audiobookCover)
  document.books[0].publisher = 'Cove Press'
  const manage = async locked => api(path + '/metadata', { token, method: 'PATCH',
    body: { locks: { revision: (await state()).metadataLocks.revision, fields: { audiobookCover: locked } } } })
  const review = async mode => {
    const { plan } = await post('metadata-import/match', { libraryId: 1, document })
    return post('metadata-import/review', { plan, choices: [{ row: 0, bookId: book.id }], fields: ['publisher', 'audiobookCover'], mode })
  }
  const status = result => result.items[0].fields.find(field => field.key === 'audiobookCover').status
  assert.equal(status(await review('replace')), 'unchanged')
  const uploaded = await cover('PUT', coverArt.revision, coverImage('blue'))
  assert.equal(uploaded.status, 200)
  const replaced = await bytes()
  const dimensions = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', 'pipe:0'], { input: replaced })
  assert.equal(dimensions.toString().trim(), '720,720')
  assert.equal(status(await review('fill')), 'preserved')
  await manage(true)
  assert.equal(status(await review('replace')), 'locked')
  await manage(false)
  const stale = await review('replace')
  assert.equal(status(stale), 'change')
  assert.equal((await cover('PUT', (await uploaded.json()).revision, coverImage('green'))).status, 200)
  await post('metadata-import/apply', { review: stale.review, allowReplace: true }, 409)
  assert.equal((await state()).publisher, undefined)
  const { review: selected } = await review('replace')
  await post('metadata-import/apply', { review: selected }, 400)
  const saved = await post('metadata-import/apply', { review: selected, allowReplace: true })
  assert.equal(saved.items[0].status, 'updated')
  assert.equal((await state()).publisher, 'Cove Press')
  assert.equal(status(await review('replace')), 'unchanged')
  assert.equal((await cover('DELETE', (await state()).coverArt.revision)).status, 200)
  assert.deepEqual(await bytes(), original)
})

test('scanned artwork follows its edition, refreshes independently and never overwrites custom covers', { skip: !audioTools }, async t => {
  const { start, login, api, media, rescan, folders, url, query } = await fixture(t)
  const dir = join(media, 'Guides')
  await mkdir(dir)
  const folderArt = join(dir, 'Cover.PNG')
  const namedArt = join(dir, 'Guide.png')
  const blue = coverImage('blue')
  const gold = coverImage('gold')
  await writeFile(join(dir, 'Guide.epub'), epub)
  await writeFile(folderArt, gold)
  await start({ username: 'admin', password, folders }, undefined, { coverEncoder: 'ffmpeg' })
  const token = await login('admin')
  assert.equal((await rescan(token)).errors, 0)
  const [book] = (await query(token)).items
  const current = async () => (await api('books/' + book.id, { token })).coverArt
  const image = async (method = 'GET', revision, body) => fetch(url() + 'books/' + book.id + '/cover', {
    method, headers: { Authorization: 'Bearer ' + token, ...(revision && { 'If-Match': '"' + revision + '"' }) }, body,
  })
  const read = async () => Buffer.from(await (await image()).arrayBuffer())
  const first = await current()
  assert.equal(first.source, 'folder')
  const initial = await read()
  assert.equal(initial.readUInt16BE(), 0xffd8)
  await writeFile(namedArt, blue)
  assert.equal((await rescan(token)).matched, 1)
  const second = await current()
  assert.notEqual(first.revision, second.revision)
  assert.notDeepEqual(await read(), initial)
  assert.equal((await image('PUT', first.revision, gold)).status, 412)
  assert.equal((await image('PUT', second.revision, coverImage('green'))).status, 200)
  const custom = await read()
  await rm(namedArt)
  await rescan(token)
  assert.deepEqual(await read(), custom)
  assert.equal((await image('DELETE', (await current()).revision)).status, 200)
  assert.deepEqual(await read(), initial)
  await writeFile(join(dir, 'Other.pdf'), '%PDF-1.7\n')
  await rescan(token)
  assert.equal((await image()).status, 404)
  await symlink(folderArt, namedArt)
  await rescan(token)
  assert.equal((await image()).status, 404)
  await rm(namedArt)
  await writeFile(namedArt, 'not a PNG')
  const failed = await rescan(token)
  assert.equal(failed.issues[0].reason, 'Could not read cover')
  assert.equal(failed.matched, 2)
  assert.equal((await image()).status, 404)
  assert.deepEqual(await readFile(folderArt), gold)
  assert.deepEqual(await readFile(join(dir, 'Guide.epub')), epub)
})

test('two editors racing for one cover cannot overwrite each other and empty resets keep the revision', { skip: !audioTools }, async t => {
  const { start, login, api, media, folders, rescan, query, url } = await fixture(t)
  await start({ username: 'admin', password, folders }, undefined, { coverEncoder: 'ffmpeg' })
  const admin = await login('admin')
  await api('enve/admin/accounts', { token: admin, method: 'POST', status: 201, body: {
    username: 'editor', name: 'Editor', email: 'editor@example.invalid', password, libraryIds: [1], permissions: { canEditMetadata: true } } })
  const editor = await login('editor')
  assert.equal((await api('auth/me', { token: editor })).canTransferCovers, false)
  await writeFile(join(media, 'Coast.epub'), epub)
  await rescan(admin)
  const [book] = (await query(editor)).items
  const path = 'books/' + book.id
  const { coverArt } = await api(path, { token: editor })
  const edit = (token, body) => fetch(url() + path + '/cover', {
    method: body ? 'PUT' : 'DELETE', headers: { Authorization: 'Bearer ' + token, 'If-Match': '"' + coverArt.revision + '"' }, body,
  })
  const empty = await edit(editor)
  assert.deepEqual(await empty.json(), coverArt)
  const pair = [coverImage('red'), coverImage('green')]
  const results = await Promise.all([edit(admin, pair[0]), edit(editor, pair[1])])
  assert.deepEqual(results.map(res => res.status).sort(), [200, 412])
  const winner = await results.find(res => res.ok).json()
  assert.equal(winner.custom, true)
  assert.deepEqual((await api(path, { token: editor })).coverArt, winner)
  const denied = await fetch(url() + 'enve/sources/audiobookshelf/backup', {
    method: 'POST', headers: { Authorization: 'Bearer ' + editor, 'Content-Type': 'application/octet-stream' }, body: epub,
  })
  assert.equal(denied.status, 403)
})

async function waitForInbox(api, token) {
  for (let i = 0; i < 200; i++) {
    const queue = await api('enve/bookdrop', { token })
    if (queue.scan.state !== 'running') return queue
    await delay(15)
  }
  assert.fail('BookDrop scan did not settle')
}

test('standalone BookDrop copies reviewed files, leaves originals alone and remembers imports across restarts', async t => {
  const { start, stop, login, api, media, query, url } = await fixture(t)
  const nested = join(media, 'private subfolder')
  await mkdir(nested)
  await writeFile(join(nested, 'Tides - 1.5 - Sunrise.epub'), epub)
  await writeFile(join(media, 'Invalid.epub'), 'broken')
  await writeFile(join(media, 'Notes.txt'), 'ignored')
  await symlink(join(nested, 'Tides - 1.5 - Sunrise.epub'), join(media, 'Other.epub'))
  await writeFile(join(media, '.hidden.pdf'), '%PDF-1.7')
  await start({ username: 'admin', password, bookdropFolder: media })
  const token = await login('admin')
  const { features } = await api('enve')
  assert.ok(features.includes('bookdrop-review-v1') && features.includes('catalog-tasks-v1'))
  const queue = await waitForInbox(api, token)
  assert.equal(queue.total, 1)
  assert.equal(queue.scan.skipped, 1)
  assert.equal(queue.scan.errors, 1)
  assert.equal(queue.scan.issues[0].name, 'Invalid.epub')
  assert.doesNotMatch(JSON.stringify(queue), /private subfolder|enve-standalone-/)
  assert.equal(queue.rows[0].title, 'Coastal Almanac')
  const id = queue.rows[0].id
  const request = { libraryId: 1, pathId: 1, fileIds: [id], pattern: 'series-number-title' }
  const post = (action, body, status = 200) => api('enve/bookdrop/' + action, { token, method: 'POST', body, status })
  const { revision, items } = await post('preview', request)
  assert.equal(items[0].metadata.title, 'Sunrise')
  assert.equal(items[0].metadata.seriesNumber, 1.5)
  assert.deepEqual(items[0].metadata.authors, ['Avery Lane'])
  await post('import', request, 409)
  await post('import', { ...request, revision, edits: [{ id, metadata: { extension: 'other' } }] }, 400)
  const apply = { ...request, revision, edits: [{ id, metadata: { tags: ['Morning'], publisher: 'Coast Press' } }] }
  assert.deepEqual(await post('import', apply), { imported: 1, duplicates: 0, failed: 0, issues: [] })
  await post('import', apply, 409)
  const [book] = (await query(token)).items
  assert.equal(book.title, 'Sunrise')
  assert.equal(book.seriesName, 'Tides')
  assert.equal(book.seriesIndex, 1.5)
  assert.equal(book.publisher, 'Coast Press')
  assert.deepEqual(book.tags, ['Morning'])
  assert.deepEqual(await readFile(join(nested, 'Tides - 1.5 - Sunrise.epub')), epub)
  await stop()
  await start({ bookdropFolder: media })
  const admin = await login('admin')
  assert.equal((await waitForInbox(api, admin)).total, 0)
  await rm(nested, { recursive: true })
  const download = await fetch(url() + 'books/files/' + book.files[0].id + '/download', { headers: { Authorization: 'Bearer ' + admin } })
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), epub)
})

test('inbox page, source version, destination and access changes invalidate a native import', async t => {
  const { start, login, api, media, query } = await fixture(t)
  for (let n = 1; n <= 31; n++) await writeFile(join(media, 'File-' + n + '.pdf'), '%PDF-1.7\n' + n)
  await start({ username: 'admin', password, bookdropFolder: media })
  const token = await login('admin')
  const library = await api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Shared' }, status: 201 })
  const user = await api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'helper', name: 'Library helper', email: 'helper@example.invalid', password, libraryIds: [library.id],
    permissions: { canAccessBookdrop: true, canUpload: true } } })
  const helper = await login('helper')
  const queue = await waitForInbox(api, helper)
  assert.equal(queue.rows.length, 30)
  assert.equal(queue.more, true)
  assert.deepEqual(queue.libraries.map(row => row.name), ['Shared'])
  const [file] = (await api('enve/bookdrop?page=1', { token: helper })).rows
  const input = { page: 1, fileIds: [file.id], libraryId: library.id, pathId: library.id }
  const post = (action, body, status = 200, owner = helper) => api('enve/bookdrop/' + action, { token: owner, method: 'POST', body, status })
  await post('preview', { ...input, page: 0 }, 409)
  await post('preview', { ...input, pathId: 1, libraryId: 1 }, 404)
  const { revision } = await post('preview', input)
  const apply = { ...input, revision, edits: [] }
  await post('import', apply, 409, token)
  await writeFile(join(media, file.fileName), '%PDF-1.7\nnew file')
  await post('import', apply, 409)
  await post('rescan', {})
  await waitForInbox(api, helper)
  await post('import', apply, 409)
  const updated = (await api('enve/bookdrop?page=1', { token: helper })).rows[0]
  assert.notEqual(updated.id, file.id)
  input.fileIds = [updated.id]
  const second = await post('preview', input)
  await api('enve/admin/libraries/' + library.id, { token, method: 'PATCH', body: { name: 'Renamed', revision: library.revision } })
  await post('import', { ...input, revision: second.revision, edits: [] }, 409)
  await api('enve/admin/accounts/' + user.id, { token, method: 'PATCH',
    body: { revision: user.revision, permissions: { canUpload: false } } })
  await post('preview', input, 403)
  await api('enve/bookdrop', { token: helper, status: 403 })
  const me = await api('auth/me', { token: helper })
  assert.equal(me.canRequestBooks, true)
  assert.equal(me.canAccessBookdrop, false)
  assert.equal((await query(token)).total, 0)
})

test('native schedule settings persist, fire, and stop while manual runs remain available', async t => {
  const { start, stop, login, api, media, folders, query } = await fixture(t)
  await start({ username: 'admin', password, folders })
  const token = await login('admin')
  const path = 'enve/tasks/library-scan'
  await api('enve/bookdrop', { token, status: 404 })
  assert.equal((await api('auth/me', { token })).canAccessBookdrop, false)
  const patch = (user, enabled, cronExpression, status = 200) => api(path, { token: user, method: 'PATCH',
    body: { enabled, cronExpression }, status })
  await patch(token, true, '* * * * *', 400)
  await patch(token, true, '0 70 1 * * *', 400)
  await patch(token, true, '0 0 2 31 2 *', 400)
  const saved = await patch(token, true, '0 30 3 * * MON')
  assert.ok(Date.parse(saved.nextRun) > Date.now())
  assert.ok(saved.timezone)
  await stop()
  await start({ folders })
  const admin = await login('admin')
  const rows = await api('enve/tasks', { token: admin })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].cronExpression, saved.cronExpression)
  assert.equal(rows[0].enabled, true)
  await writeFile(join(media, 'Guide.epub'), epub)
  await patch(admin, true, '* * * * * *')
  for (let n = 0; n < 120 && !(await query(admin)).total; n++) await delay(30)
  assert.equal((await query(admin)).total, 1)
  const disabled = await patch(admin, false, '')
  assert.equal(disabled.nextRun, null)
  await writeFile(join(media, 'Guide.pdf'), '%PDF-1.7')
  await delay(1150)
  assert.equal((await query(admin)).total, 1)
  assert.equal((await api(path, { token: admin, method: 'POST', body: {} })).status, 'IN_PROGRESS')
  for (let n = 0; n < 100 && (await api('enve/tasks', { token: admin }))[0].last.status === 'IN_PROGRESS'; n++) await delay(25)
  assert.equal((await query(admin)).total, 2)
  assert.equal((await api('enve/tasks', { token: admin }))[0].last.status, 'COMPLETED')
})

test('BookDrop keeps only failed files pending and preserves the catalog on duplicate and missing input', async t => {
  const { start, stop, api, media, data, login, query } = await fixture(t)
  const original = '%PDF-1.7\nfirst'
  await writeFile(join(media, 'Same.pdf'), original)
  await start({ username: 'admin', password, bookdropFolder: media })
  let token = await login('admin')
  const post = (action, body, status = 200) => api('enve/bookdrop/' + action, { token, method: 'POST', body, status })
  async function apply(publisher) {
    const { rows } = await waitForInbox(api, token)
    const request = { libraryId: 1, pathId: 1, fileIds: rows.map(row => row.id) }
    const { revision } = await post('preview', request)
    const edits = rows.map(({ id }) => ({ id, metadata: { publisher } }))
    return post('import', { ...request, revision, edits })
  }
  assert.equal((await apply('Original')).imported, 1)
  await writeFile(join(media, 'Same.pdf'), '%PDF-1.7\nsecond')
  await writeFile(join(media, 'New.pdf'), '%PDF-1.7\nthird')
  await writeFile(join(media, 'Copy.pdf'), original)
  await post('rescan', {})
  const { issues, ...counts } = await apply('New')
  assert.deepEqual(counts, { imported: 1, duplicates: 1, failed: 1 })
  assert.equal(issues[0].name, 'Same.pdf')
  assert.equal((await readdir(join(data, 'books', 'objects'))).length, 2)
  assert.equal((await query(token)).items.find(row => row.title === 'Same').publisher, 'Original')
  await stop()
  await start({ bookdropFolder: media })
  token = await login('admin')
  const pending = await waitForInbox(api, token)
  assert.equal(pending.total, 1)
  assert.equal(pending.rows[0].fileName, 'Same.pdf')
  await rename(media, media + '-offline')
  await post('rescan', {})
  const offline = await waitForInbox(api, token)
  assert.equal(offline.scan.state, 'failed')
  assert.equal(offline.total, 1)
  await post('preview', { libraryId: 1, pathId: 1, fileIds: [pending.rows[0].id] }, 409)
  await rename(media + '-offline', media)
  await rename(join(media, 'Same.pdf'), join(media, 'Renamed.pdf'))
  await post('rescan', {})
  assert.equal((await apply('Recovered')).imported, 1)
  assert.equal((await query(token)).total, 3)
  assert.equal((await waitForInbox(api, token)).total, 0)
})

test('scoped task managers cannot schedule other libraries and revoked inbox access stops scheduled runs', async t => {
  const { start, api, folders, media, login } = await fixture(t)
  const bookdropFolder = join(media, '..', 'inbox')
  await mkdir(bookdropFolder)
  await start({ username: 'admin', password, folders, bookdropFolder })
  const token = await login('admin')
  const library = await api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Shared' }, status: 201 })
  const user = await api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'helper', name: 'Library helper', email: 'helper@example.invalid', password, libraryIds: [library.id],
    permissions: { canAccessTaskManager: true, canManageLibrary: true, canAccessBookdrop: true, canUpload: true } } })
  const helper = await login('helper')
  const tasks = () => api('enve/tasks', { token: helper })
  assert.deepEqual((await tasks()).map(row => row.id), ['bookdrop-scan'])
  const body = { enabled: true, cronExpression: '* * * * * *' }
  for (const method of ['POST', 'PATCH']) {
    await api('enve/tasks/library-scan', { token: helper, method, body, status: 403 })
  }
  await api('enve/tasks/bookdrop-scan', { token: helper, method: 'PATCH', body })
  await api('enve/admin/accounts/' + user.id, { token, method: 'PATCH',
    body: { revision: user.revision, permissions: { canAccessBookdrop: false } } })
  await writeFile(join(bookdropFolder, 'No.pdf'), '%PDF-1.7')
  assert.deepEqual(await tasks(), [])
  let task
  for (let n = 0; n < 100; n++) {
    task = (await api('enve/tasks', { token })).find(row => row.id === 'bookdrop-scan')
    if (!task.enabled) break
    await delay(25)
  }
  assert.equal(task.enabled, false)
  assert.equal(task.last.status, 'INTERRUPTED')
  assert.equal((await waitForInbox(api, token)).total, 0)
})

test('a broken saved schedule cannot prevent the library from starting', async t => {
  const { start, stop, login, api, folders, data } = await fixture(t)
  await start({ username: 'admin', password, folders })
  await stop()
  const db = new DatabaseSync(join(data, 'native.sqlite'))
  db.exec("UPDATE local_tasks SET owner=1, enabled=1, expression='0 70 1 * * *'")
  db.close()
  await start({ folders })
  const token = await login('admin')
  const [task] = await api('enve/tasks', { token })
  assert.equal(task.enabled, false)
  assert.equal(task.last.status, 'FAILED')
  assert.equal(task.nextRun, null)
  const result = await api('enve/tasks/library-scan', { token, method: 'POST', body: {} })
  assert.equal(result.status, 'IN_PROGRESS')
})

test('standalone library moves keep file identity and private positions while switching access', async t => {
  const { start, stop, login, api, url, query } = await fixture(t)
  await start({ username: 'admin', password })
  const token = await login('admin')
  const moves = 'enve/file-moves/'
  assert.ok((await api('enve')).features.includes('file-relocation-v1'))
  const create = (path, body) => api('enve/admin/' + path, { token, method: 'POST', body, status: 201 })
  const target = await create('libraries', { name: 'Travel' })
  const account = (username, libraryIds, permissions) => create('accounts', {
    username, name: username, password, email: username + '@example.invalid', libraryIds, permissions,
  })
  const manager = await account('manager', [1, target.id], { canManageLibrary: true })
  await account('reader', [1], { canDownload: true })
  await account('guest', [target.id], { canDownload: true })
  const helper = await login('manager')
  const original = await login('reader')
  const guest = await login('guest')
  assert.equal((await api('auth/me', { token: helper })).canRelocateBooks, true)
  await api(moves + 'destinations', { token: original, status: 403 })
  const targets = await api(moves + 'destinations', { token: helper })
  assert.equal(targets.items[1].folders[0].label, 'Managed storage')
  const id = await managedEdition(url(), token, 'Sea.epub', epub)
  const [book] = (await query(token)).items
  assert.equal((await query(original)).items[0].id, id)
  assert.equal((await query(guest)).total, 0)
  const file = book.files[0]
  const locator = { href: 'OPS/Chapter%20One%2B.xhtml', type: 'application/xhtml+xml', locations: { progression: 0.4 } }
  await api('reading-progress', { token, method: 'PUT', body: { writes: [
    { kind: 'text', editedAt: new Date().toISOString(), fileId: file.id, percentage: 40, text: { locator } },
  ] } })
  const body = { libraryId: target.id, folderId: target.id, bookIds: [id] }
  const preview = async () => (await api(moves + 'preview', { token: helper, method: 'POST', body })).revision
  const apply = (owner, revision, status) => api(moves + 'apply', { token: owner, method: 'POST', body: { ...body, revision }, status })
  const first = await preview()
  await apply(token, first, 409)
  await api('books/' + id + '/metadata', { token, method: 'PATCH', body: { tags: ['Voyage'] } })
  await apply(helper, first, 409)
  const second = await preview()
  const revoked = await api('enve/admin/accounts/' + manager.id, { token, method: 'PATCH',
    body: { revision: manager.revision, libraryIds: [1] } })
  await apply(helper, second, 404)
  await api('enve/admin/accounts/' + manager.id, { token, method: 'PATCH',
    body: { revision: revoked.revision, libraryIds: [1, target.id] } })
  const ready = await preview()
  assert.equal((await apply(helper, ready, 200)).items[0].status, 'moved')
  await apply(helper, ready, 409)
  assert.equal((await query(original)).total, 0)
  await api('books/' + id, { token: original, status: 404 })
  const download = user => fetch(url() + 'books/files/' + file.id + '/download', { headers: { Authorization: 'Bearer ' + user } })
  assert.equal((await download(original)).status, 404)
  assert.equal((await query(guest)).items[0].id, id)
  assert.deepEqual(Buffer.from(await (await download(guest)).arrayBuffer()), epub)
  const [progress] = (await api('reading-progress?bookId=' + id, { token: guest })).items
  assert.equal(progress.percentage, 0)
  assert.deepEqual(progress.text, {})
  await stop()
  await start()
  const admin = await login('admin')
  const [moved] = (await query(admin, { tags: ['Voyage'] })).items
  assert.equal(moved.libraryId, target.id)
  assert.equal(moved.id, id)
  assert.deepEqual(moved.files, book.files)
  assert.deepEqual((await api('reading-progress?bookId=' + id, { token: admin })).items[0].text.locator, locator)
})

test('native moves skip scanned files and collisions and reject a damaged batch before moving any book', async t => {
  const { start, login, media, data, api, url, folders, rescan, query } = await fixture(t)
  await writeFile(join(media, 'Scanned.epub'), epub)
  await start({ username: 'admin', password, folders })
  const token = await login('admin')
  const { id } = await api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Sea' }, status: 201 })
  await rescan(token)
  const [scan] = (await query(token)).items
  const pdf = (name, text, library) => managedEdition(url(), token, name + '.pdf', '%PDF-1.7\n' + text, library)
  const bookIds = [scan.id, await pdf('One', '1'), await pdf('Another', '2'), await pdf('Same', '3'),
    await pdf('Duplicate', '4'), await pdf('Same', '5', id), await pdf('Already', '4', id)]
  const input = { bookIds, libraryId: id, folderId: id }
  const post = (path, body, status = 200) => api('enve/file-moves/' + path, { token, method: 'POST', body, status })
  const preview = await post('preview', input)
  assert.deepEqual(preview.items.map(row => row.status),
    ['unavailable', 'ready', 'ready', 'conflict', 'conflict', 'already-there', 'already-there'])
  assert.ok(!JSON.stringify(preview).includes(media))
  const objects = join(data, 'books', 'objects')
  const damaged = join(objects, createHash('sha256').update('%PDF-1.7\n2').digest('hex'))
  await writeFile(damaged, '%PDF-1.7\nx')
  await post('apply', { ...input, revision: preview.revision }, 409)
  const next = await post('preview', input)
  await post('apply', { ...input, revision: next.revision }, 422)
  assert.equal((await query(token)).items.filter(book => book.libraryId === 1).length, 5)
  await writeFile(damaged, '%PDF-1.7\n2')
  const { revision } = await post('preview', input)
  const result = await post('apply', { ...input, revision })
  assert.deepEqual(result.items.map(row => row.status),
    ['unavailable', 'moved', 'moved', 'conflict', 'conflict', 'already-there', 'already-there'])
  await rescan(token)
  assert.equal((await query(token)).total, 7)
  assert.deepEqual(await readFile(join(media, 'Scanned.epub')), epub)
})

test('standalone OPDS keys require current feed permission and enforce download and library access separately', async t => {
  const { start, api, login, url } = await fixture(t)
  await start({ username: 'admin', password })
  const admin = await login('admin')
  const book = await managedEdition(url(), admin, 'Coast.epub', epub)
  const second = await api('enve/admin/libraries', { token: admin, method: 'POST', status: 201, body: { name: 'Other' } })
  let reader = await api('enve/admin/accounts', { token: admin, method: 'POST', status: 201, body: {
    username: 'reader', password, email: 'reader@example.invalid', libraryIds: [1],
  } })
  async function update(changes) {
    reader = await api('enve/admin/accounts/' + reader.id, { token: admin, method: 'PATCH',
      body: { revision: reader.revision, ...changes } })
  }
  const token = await login('reader')
  const create = (status, secret = password) => api('enve/opds-keys', { token, method: 'POST', status,
    body: { label: 'E-reader', password: secret } })
  await create(403)
  await update({ permissions: { canAccessOpds: true } })
  await create(403, 'incorrect')
  const key = await create(200)
  const headers = { Authorization: 'Basic ' + Buffer.from(key.username + ':' + key.password).toString('base64') }
  const feed = () => fetch(url() + 'opds', { headers })
  const download = () => fetch(url() + 'opds/books/' + book + '/files/' + book, { headers })
  assert.match(await (await feed()).text(), /Coastal Almanac/)
  assert.equal((await download()).status, 403)
  await update({ permissions: { canDownload: true } })
  assert.deepEqual(Buffer.from(await (await download()).arrayBuffer()), epub)
  await update({ libraryIds: [second.id] })
  assert.doesNotMatch(await (await feed()).text(), /Coastal Almanac/)
  assert.equal((await download()).status, 404)
  await update({ permissions: { canAccessOpds: false } })
  assert.equal((await feed()).status, 403)
  await api('enve/opds-keys/' + key.id, { token, method: 'DELETE', status: 204 })
  assert.equal((await feed()).status, 401)
})

test('standalone audiobook feeds stream original audio and invalidate old RSS and enclosure links', { skip: !audioTools }, async t => {
  const { start, api, login, url, media } = await fixture(t)
  await start({ username: 'admin', password }, undefined, { origin: 'https://library.example' })
  const token = await login('admin')
  const file = join(media, 'Voyage.flac')
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=420:duration=1', file])
  const audio = await readFile(file)
  const sourceId = await managedEdition(url(), token, 'Voyage.flac', audio)
  const root = 'enve/admin/hosted-feeds'
  const body = { kind: 'book', title: 'At sea', sourceId, password, lifetimeDays: 7 }
  const feed = await api(root, { token, method: 'POST', body, status: 201 })
  const local = href => new URL(new URL(href).pathname, url()).href
  const xml = await (await fetch(local(feed.url))).text()
  assert.match(xml, /<title>At sea<\/title>/)
  const [, enclosure] = xml.match(/<enclosure url="([^"]+)"/)
  const bytes = await fetch(local(enclosure), { headers: { Range: 'bytes=20-39' } })
  assert.equal(bytes.status, 206)
  assert.equal(bytes.headers.get('content-type'), 'audio/flac')
  assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), audio.subarray(20, 40))
  const next = await api(root + '/' + feed.id, { token, method: 'PATCH', body: { password, lifetimeDays: 2, rotate: true } })
  for (const href of [feed.url, enclosure]) assert.equal((await fetch(local(href))).status, 404)
  assert.equal((await fetch(local(next.url))).status, 200)
  await api(root + '/' + feed.id, { token, method: 'DELETE', status: 204 })
  assert.equal((await fetch(local(next.url))).status, 404)
})

test('streamed FLAC with no header duration imports without rewriting the recording', { skip: !audioTools }, async t => {
  const { start, login, api, url } = await fixture(t)
  await start({ username: 'admin', password })
  const token = await login('admin')
  const bytes = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=225:duration=2',
    '-metadata', 'title=Harbor', '-f', 'flac', 'pipe:1'])
  const id = await managedEdition(url(), token, 'Harbor.flac', bytes)
  const { assets } = await api('audiobooks/' + id + '/manifest', { token })
  assert.equal(assets.length, 1)
  assert.equal(assets[0].durationMs, 2000)
  const stream = await fetch(url() + 'audiobooks/' + id + '/assets/' + assets[0].assetId + '/content',
    { headers: { Authorization: 'Bearer ' + token } })
  assert.equal(stream.status, 200)
  assert.deepEqual(Buffer.from(await stream.arrayBuffer()), bytes)
})
