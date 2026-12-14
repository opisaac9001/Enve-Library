import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { syncBuiltinESMExports } from 'node:module'
import fs, { mkdir, rename, writeFile } from 'node:fs/promises'
import { fixture, password, epub } from './standalone-fixture.mjs'

const path = 'enve/admin/health'
const credentials = { username: 'admin', password }

test('only admins can check capacity and recover a missing source without revealing paths or triggering scans', async t => {
  const { start, api, login, data, media, rescan } = await fixture(t)
  const source = join(media, 'private-folder')
  const backupDirectory = join(media, 'private-snapshots')
  await mkdir(source)
  await mkdir(backupDirectory)
  await writeFile(join(source, 'classified.epub'), epub)
  await start({ ...credentials, folders: [{ libraryId: 1, path: source }], backupDirectory })
  const token = await login('admin')
  await api('enve/admin/accounts', { token, method: 'POST', body: { username: 'member', password,
    email: 'user@example.invalid', libraryIds: [1], permissions: { canManageLibrary: true, canAccessTaskManager: true } }, status: 201 })
  const reader = await login('member')
  assert.ok((await api('enve')).features.includes('server-health-v1'))
  assert.ok((await api('enve/endpoints')).routes.GET.includes(path))
  await api(path, { status: 401 })
  await api(path, { token: reader, status: 403 })
  await api(path + '?page=-1', { token, status: 400 })
  assert.equal((await rescan(token)).added, 1)
  const health = () => api(path, { token })
  const scan = info => info.jobs.find(item => item.title.startsWith('Library scan ·'))
  const before = await health()
  assert.equal(before.schemaVersion, 1)
  assert.equal(before.storage.length, 2)
  assert.ok(before.storage.every(disk => disk.totalBytes >= disk.availableBytes && disk.availableBytes > 0))
  assert.equal(scan(before).state, 'completed')
  await rename(source, source + '.offline')
  await rename(backupDirectory, backupDirectory + '.offline')
  const offline = await health()
  assert.equal(offline.storage[1].state, 'unavailable')
  assert.equal(scan(offline).state, 'attention')
  assert.equal(scan(offline).action.target, 'libraries')
  assert.equal(scan(offline).updatedAt, scan(before).updatedAt)
  assert.equal(offline.jobs[0].state, 'attention')
  for (const name of [data, media, source, backupDirectory, 'classified.epub']) assert.ok(!JSON.stringify(offline).includes(name))
  await rename(source + '.offline', source)
  assert.equal(scan(await health()).action.type, 'scan')
  assert.equal((await rescan(token)).matched, 1)
})

test('provider checks distinguish denied credentials, outage and recovery without sending probes from health', async t => {
  const { start, stop, api, login } = await fixture(t)
  const origins = 'https://origin.example'
  const base = 'enve/admin/plugins'
  let calls = 0, outcome = 200
  const options = { origins, secret: 'test-sealing-secret-0123456789abcdef', fetcher: async () => {
    calls++
    if (outcome === 0) throw new Error('private address')
    return Response.json({ key: 'books', name: 'Coastal index', version: '1.0', capabilities: ['search', 'book'] }, { status: outcome })
  } }
  await start(credentials, options)
  const token = await login('admin')
  await api(base, { token, method: 'POST', body: { baseUrl: origins, enabled: true, authorization: 'private-token' } })
  const probe = () => api(base + '/books/test', { token, method: 'POST', body: {} })
  const status = async () => {
    const before = calls
    const info = await api(path, { token })
    assert.equal(calls, before)
    assert.doesNotMatch(JSON.stringify(info), /origin\.example|private-token|private address/)
    return info.jobs.find(row => row.title === 'Provider · Coastal index')
  }
  assert.equal((await status()).state, 'completed')
  outcome = 401
  await probe()
  assert.match((await status()).detail, /credentials/)
  await stop()
  await start({}, options)
  assert.match((await status()).detail, /credentials/)
  outcome = 0
  await probe()
  assert.match((await status()).detail, /could not reach/)
  outcome = 200
  await probe()
  assert.equal((await status()).state, 'completed')
})

test('health pages keep distinct scan targets and count all libraries', async t => {
  const { start, api, login, media, stop } = await fixture(t)
  await start(credentials)
  const token = await login('admin')
  const folders = []
  for (let i = 0; i < 26; i++) {
    const { id } = await api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Shelf ' + i }, status: 201 })
    const directory = join(media, 'root-' + id)
    await mkdir(directory)
    folders.push({ libraryId: id, path: directory })
  }
  await stop()
  await start({ folders })
  const first = await api(path, { token })
  const second = await api(path + '?page=1', { token })
  assert.equal(first.jobs.length, 25)
  assert.equal(first.more, true)
  assert.equal(second.more, false)
  const all = [...first.jobs, ...second.jobs]
  assert.equal(all.length, first.total)
  assert.deepEqual(new Set(all.filter(job => job.action?.type === 'scan').map(job => job.action.target)),
    new Set(folders.map(folder => folder.libraryId)))
})

test('free space reports filesystem blocks available to the service account and separates a full volume from a missing one', async t => {
  const { start, api, login } = await fixture(t)
  await start(credentials)
  const token = await login('admin')
  const real = fs.statfs
  let blocks = 1000
  const mock = t.mock.method(fs, 'statfs', async path => ({ ...await real(path), bsize: 4096, blocks: 1000, bavail: blocks }))
  syncBuiltinESMExports()
  try {
    for (const [free, state] of [[1000, 'ready'], [49, 'low'], [0, 'full']]) {
      blocks = free
      const { storage: [data] } = await api(path, { token })
      assert.equal(data.state, state)
      assert.equal(data.availableBytes, free * 4096)
    }
  } finally {
    mock.mock.restore()
    syncBuiltinESMExports()
  }
})
