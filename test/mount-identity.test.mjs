import { setTimeout as delay } from 'node:timers/promises'
import { execFileSync, spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { epub, fixture, password } from './standalone-fixture.mjs'

test('mount markers on fixed folders gate scans and media while preserving catalog and progress', async t => {
  const { start, login, api, query, media, url, rescan } = await fixture(t)
  const marker = join(media, '.enve-mount')
  await writeFile(marker, 'harbor-disk')
  await writeFile(join(media, 'Coastal.epub'), epub)
  await start({ username: 'admin', password, folders: [{ libraryId: 1, path: media, mountId: 'harbor-disk' }] })
  const token = await login('admin')
  const first = await rescan(token)
  assert.deepEqual([first.state, first.added], ['completed', 1])
  const [book] = (await query(token)).items
  const file = book.files[0]
  const locator = { href: 'OPS/Chapter%20One%2B.xhtml', type: 'application/xhtml+xml', locations: { progression: 0.4 } }
  await api('reading-progress', { token, method: 'PUT', body: { writes: [
    { kind: 'text', editedAt: new Date().toISOString(), fileId: file.id, percentage: 40, text: { locator } },
  ] } })
  const download = () => fetch(url() + 'books/files/' + file.id + '/download', { headers: { Authorization: 'Bearer ' + token } })
  const sources = () => api('enve/admin/libraries/1/sources', { token })
  for (const change of [() => writeFile(marker, 'other-disk'), () => rm(marker)]) {
    await change()
    const failed = await rescan(token)
    assert.equal(failed.state, 'failed')
    assert.match(failed.message, /mount/i)
    const status = await sources()
    assert.equal(status.folders[0].available, false)
    assert.ok(!JSON.stringify(status).includes('harbor-disk'))
    assert.ok(!JSON.stringify(failed).includes(media))
    assert.deepEqual((await query(token)).items.map(row => row.id), [book.id])
    assert.deepEqual((await api('reading-progress?bookId=' + book.id, { token })).items[0].text.locator, locator)
    assert.equal((await download()).status, 404)
    assert.deepEqual(await readFile(join(media, 'Coastal.epub')), epub)
  }
  const offline = media + '-offline'
  await rename(media, offline)
  await mkdir(media)
  await writeFile(join(media, 'README.txt'), 'wrong disk')
  assert.equal((await rescan(token)).state, 'failed')
  assert.equal((await query(token)).total, 1)
  await rm(media, { recursive: true })
  await rename(offline, media)
  await writeFile(marker, 'harbor-disk\r\n')
  assert.equal((await sources()).folders[0].available, true)
  const recovered = await rescan(token)
  assert.deepEqual([recovered.state, recovered.matched, recovered.added], ['completed', 1, 0])
  assert.equal((await query(token)).items[0].files[0].version, file.version)
  assert.deepEqual(Buffer.from(await (await download()).arrayBuffer()), epub)
})

test('a symlinked mount marker is rejected even when its target holds the expected token', async t => {
  const { start, login, query, media, rescan } = await fixture(t)
  const outside = join(media, '..', 'mount-token')
  const marker = join(media, '.enve-mount')
  await writeFile(outside, 'harbor-disk')
  await symlink(outside, marker)
  await writeFile(join(media, 'Coastal.epub'), epub)
  await start({ username: 'admin', password, folders: [{ libraryId: 1, path: media, mountId: 'harbor-disk' }] })
  const token = await login('admin')
  const rejected = await rescan(token)
  assert.equal(rejected.state, 'failed')
  assert.match(rejected.message, /mount/i)
  assert.equal((await query(token)).total, 0)
  await rm(marker)
  await writeFile(marker, 'harbor-disk' + ' '.repeat(512))
  assert.equal((await rescan(token)).state, 'failed')
  await writeFile(marker, 'harbor-disk')
  assert.equal((await rescan(token)).added, 1)
  assert.equal((await query(token)).total, 1)
})

const audioTools = ['ffmpeg', 'ffprobe'].every(tool => spawnSync(tool, ['-version']).status === 0)

test('a watched library waits for both volumes before indexing and recovers without a manual scan', { skip: !audioTools }, async t => {
  const { start, login, media, query, waitForScan } = await fixture(t)
  const audio = media + '-audio'
  await mkdir(audio)
  await writeFile(join(media, 'Coastal.epub'), epub)
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=1', join(audio, 'Tide.mp3')])
  await start({ username: 'admin', password, folders: [
    { libraryId: 1, path: media, watch: true },
    { libraryId: 1, path: audio, watch: true, mountId: 'audio' },
  ] })
  const token = await login('admin')
  const first = await waitForScan(token)
  assert.deepEqual([first.state, first.visited, first.watchUnavailable], ['failed', 0, true])
  assert.equal((await query(token)).total, 0)
  await writeFile(join(audio, '.enve-mount'), 'audio\n')
  for (let i = 0; i < 120; i++) {
    await delay(100)
    if ((await query(token)).total === 2) break
  }
  const result = await waitForScan(token)
  assert.deepEqual([result.state, result.added, result.watchUnavailable], ['completed', 2, false])
})
