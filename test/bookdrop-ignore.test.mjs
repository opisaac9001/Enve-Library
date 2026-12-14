import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { epub, fixture, password } from './standalone-fixture.mjs'

const audio = { skip: ['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0) }

function sound(path, n) {
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=' + n * 150 + ':duration=1',
    ...['album=Tide Pool', 'artist=Robin West', 'title=Wave ' + n].flatMap(t => ['-metadata', t]), path])
}

async function inbox(t, arrange) {
  const env = await fixture(t)
  const { media, start, login, api } = env
  await arrange(media)
  await start({ username: 'admin', password, bookdropFolders: [{ libraryId: 1, path: media }] })
  const token = await login('admin')
  const post = (path, body, status = 200) => api('enve/bookdrop/' + path, { token, method: 'POST', body, status })
  const queue = async (rescan = false) => {
    if (rescan) await post('rescan', { libraryId: 1 })
    for (let i = 0; i < 500; i++) {
      const value = await api('enve/bookdrop', { token })
      if (value.scan.state !== 'running') return value
      await delay(15)
    }
    assert.fail('BookDrop did not finish')
  }
  return { ...env, post, queue }
}

test('BookDrop skips marked and system folders, exempts its root and rejects imports once a marker appears', async t => {
  const files = {}
  const { media, post, queue } = await inbox(t, async media => {
    await writeFile(join(media, '.ignore'), '')
    for (const folder of ['Skip/Nested', '@eaDir', '#recycle', 'Author/Series', 'Later']) {
      await mkdir(join(media, folder), { recursive: true })
    }
    await writeFile(join(media, 'Skip', '.ignore'), 'private marker text')
    Object.assign(files, {
      'Keep.epub': epub, 'Skip/Nested/Hidden.epub': epub, '@eaDir/Thumb.epub': epub, '#recycle/Old.pdf': '%PDF-1.7',
      'Author/Series/Deep.pdf': '%PDF-1.7', 'Later/Stale.epub': epub,
    })
    for (const [name, body] of Object.entries(files)) await writeFile(join(media, name), body)
  })
  const first = await queue()
  assert.equal(first.scan.state, 'completed')
  assert.equal(first.scan.errors, 0)
  assert.equal(first.scan.excludedFolders, 3)
  assert.deepEqual(first.rows.map(row => row.fileName).sort(), ['Deep.pdf', 'Keep.epub', 'Stale.epub'])
  assert.ok(!JSON.stringify(first).includes('.ignore') && !JSON.stringify(first).includes('private marker'))
  const id = name => first.rows.find(row => row.fileName === name).id
  const request = name => ({ libraryId: 1, pathId: 1, fileIds: [id(name)] })

  const { revision } = await post('preview', request('Stale.epub'))
  await writeFile(join(media, 'Later', '.ignore'), '')
  await post('preview', request('Stale.epub'), 409)
  await post('import', { ...request('Stale.epub'), revision }, 409)
  await writeFile(join(media, 'Author', '.ignore'), '')
  await post('preview', request('Deep.pdf'), 409)
  assert.equal((await queue()).total, 3)

  const rescanned = await queue(true)
  assert.equal(rescanned.scan.state, 'completed')
  assert.deepEqual(rescanned.rows.map(row => row.fileName), ['Keep.epub'])
  const kept = { libraryId: 1, pathId: 1, fileIds: [rescanned.rows[0].id] }
  const preview = await post('preview', kept)
  assert.equal((await post('import', { ...kept, revision: preview.revision })).imported, 1)

  await rm(join(media, 'Later', '.ignore'))
  assert.deepEqual((await queue(true)).rows.map(row => row.fileName), ['Stale.epub'])
  for (const [name, body] of Object.entries(files)) assert.deepEqual(await readFile(join(media, name)), Buffer.from(body))
  assert.equal(await readFile(join(media, 'Skip', '.ignore'), 'utf8'), 'private marker text')
})

test('BookDrop never publishes a disc set with an excluded disc and drops a fully excluded audiobook', audio, async t => {
  const { media, queue } = await inbox(t, async media => {
    for (const folder of ['Tide/Disc 1', 'Tide/Disc 2', 'Shore/Disc 1', 'Shore/Disc 2']) {
      await mkdir(join(media, folder), { recursive: true })
    }
    sound(join(media, 'Tide', 'Disc 1', '01.mp3'), 1)
    sound(join(media, 'Tide', 'Disc 2', '01.mp3'), 2)
    sound(join(media, 'Shore', 'Disc 1', '01.mp3'), 3)
    sound(join(media, 'Shore', 'Disc 2', '01.mp3'), 4)
    await writeFile(join(media, 'Shore', 'Disc 2', '.ignore'), '')
  })
  const first = await queue()
  assert.equal(first.scan.state, 'completed')
  assert.equal(first.scan.errors, 1)
  assert.equal(first.scan.issues[0].name, 'Shore')
  assert.deepEqual(first.rows.map(row => [row.title, row.trackCount]), [['Tide Pool', 2]])

  await writeFile(join(media, 'Tide', 'Disc 2', '.ignore'), '')
  const held = await queue(true)
  assert.equal(held.scan.errors, 2)
  assert.equal(held.total, 0)

  await rm(join(media, 'Tide', 'Disc 2', '.ignore'))
  const restored = await queue(true)
  assert.deepEqual(restored.rows.map(row => [row.id, row.trackCount]), [[first.rows[0].id, 2]])

  await writeFile(join(media, 'Tide', '.ignore'), '')
  await writeFile(join(media, 'Shore', '.ignore'), '')
  const dropped = await queue(true)
  assert.equal(dropped.scan.errors, 0)
  assert.equal(dropped.total, 0)
})
