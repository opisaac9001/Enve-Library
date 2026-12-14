import assert from 'node:assert/strict'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { fixture, epub, password } from './standalone-fixture.mjs'

const base = 'enve/admin/libraries/1/sources'
const path = base + '/changes'
const decision = (item, reviewed) => ({
  previousId: item.previous.id, currentId: item.current.id, revision: item.revision, reviewed,
})

test('changed editions keep private progress on the original and require a fresh admin decision', async t => {
  const { start, stop, login, rescan, api, query, folders, media } = await fixture(t)
  await mkdir(join(media, 'Archive'))
  const file = join(media, 'Archive', 'Book.epub')
  await writeFile(file, epub)
  await start({ username: 'admin', password, folders })
  const token = await login('admin')
  const mark = (body, status = 200) => api(path, { method: 'POST', token, body, status })
  const pending = async () => (await api(base, { token })).scan.pendingChanges
  assert.ok((await api('enve')).features.includes('edition-changes-v1'))
  await api(path, { token, status: 409 })
  await rescan(token)
  assert.equal(await pending(), 0)
  const [original] = (await query(token)).items
  const locator = { href: 'OPS/Chapter%20One%2B.xhtml', type: 'application/xhtml+xml', locations: { progression: 0.4 } }
  await api('reading-progress', { token, method: 'PUT', body: { writes: [
    { kind: 'text', editedAt: new Date().toISOString(), fileId: original.files[0].id, percentage: 40, text: { locator } },
  ] } })
  const other = Buffer.from(epub)
  other.write('Distant', other.indexOf('Coastal'))
  await writeFile(file, other)
  await rescan(token)
  assert.equal(await pending(), 1)
  const [current] = (await query(token)).items
  const { items, more } = await api(path, { token })
  assert.equal(more, false)
  assert.equal(items.length, 1)
  const [item] = items
  assert.equal(item.location, 'Archive/Book.epub')
  assert.ok(!JSON.stringify(item).includes(media))
  assert.deepEqual(item.previous, { id: original.id, title: 'Coastal Almanac', authors: ['Avery Lane'],
    bytes: epub.length, format: 'epub', tracks: 1 })
  assert.equal(item.current.id, current.id)
  assert.equal(item.current.title, 'Distant Almanac')
  assert.equal(item.reviewed, false)
  assert.notEqual(current.id, original.id)
  const accept = decision(item, true)
  await api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'helper', name: 'Library helper', email: 'helper@example.invalid', password,
    permissions: { canManageLibrary: true }, libraryIds: [1],
  } })
  const helper = await login('helper')
  await api(path, { token: helper, status: 403 })
  await api(path, { token: helper, method: 'POST', body: accept, status: 403 })
  await mark({ ...accept, currentId: item.previous.id }, 409)
  await mark({ ...accept, reviewed: 'true' }, 400)
  await mark({ ...accept, revision: 'stale' }, 409)
  assert.deepEqual(await mark(accept), { pendingChanges: 0 })
  await mark(accept, 409)
  assert.deepEqual((await api(path, { token })).items, [])
  await stop()
  await start({ folders })
  assert.equal(await pending(), 0)
  const [reviewed] = (await api(path + '?reviewed=true', { token })).items
  assert.equal(reviewed.reviewed, true)
  assert.deepEqual(await mark(decision(reviewed, false)), { pendingChanges: 1 })
  await mark(accept, 409)
  const latest = (await api(path, { token })).items[0]
  assert.deepEqual(await readFile(file), other)
  await writeFile(file, epub)
  await mark(decision(latest, true), 409)
  await rescan(token)
  assert.equal((await query(token)).items[0].id, original.id)
  const progress = await api('reading-progress?bookId=' + original.id, { token })
  assert.deepEqual(progress.items[0].text.locator, locator)
  const [reverse] = (await api(path, { token })).items
  assert.equal(reverse.current.id, original.id)
  assert.equal(reverse.previous.id, current.id)
  await stop()
  await start({ folders: [] })
  await api(path, { token, status: 404 })
})

test('changed edition pages exclude moved and unreadable sources and survive competing decisions', async t => {
  const { start, login, rescan, api, folders, media, url } = await fixture(t)
  const write = (i, n) => writeFile(join(media, i + '.pdf'), '%PDF-1.7 ' + i + ' edition ' + n)
  for (let i = 0; i < 13; i++) await write(i, 1)
  await start({ username: 'admin', password, folders })
  const token = await login('admin')
  await rescan(token)
  await rename(join(media, '12.pdf'), join(media, 'moved.pdf'))
  for (let i = 0; i < 13; i++) await write(i, 2)
  await rescan(token)
  await writeFile(join(media, '11.pdf'), 'broken')
  assert.equal((await rescan(token)).errors, 1)
  await api(path + '?reviewed=all', { token, status: 400 })
  await api(path + '?page=-1', { token, status: 400 })
  const first = await api(path, { token })
  const last = await api(path + '?page=1&reviewed=false', { token })
  assert.equal(first.items.length, 10)
  assert.equal(first.more, true)
  assert.equal(last.items.length, 1)
  assert.equal(last.more, false)
  const names = new Set([...first.items, ...last.items].map(row => row.location))
  assert.equal(names.size, 11)
  assert.ok(!names.has('12.pdf') && !names.has('11.pdf'))
  const body = decision(last.items[0], true)
  const responses = await Promise.all([1, 2].map(() => fetch(url() + path, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })))
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409])
  assert.equal((await responses.find(r => r.ok).json()).pendingChanges, 10)
  assert.equal((await api(path, { token })).more, false)
})

test('matching relative paths in two libraries have independent reviews and stale metadata cannot be accepted', async t => {
  const { start, login, stop, api, media, rescan } = await fixture(t)
  const first = join(media, 'East')
  const other = join(media, 'West')
  const folders = [{ libraryId: 1, path: first }, { libraryId: 2, path: other }]
  await start({ username: 'admin', password })
  const token = await login('admin')
  await api('enve/admin/libraries', { token, method: 'POST', body: { name: 'West' }, status: 201 })
  await stop()
  for (const folder of folders) await mkdir(folder.path)
  await start({ folders })
  for (const number of [1, 2]) {
    for (const folder of folders) await writeFile(join(folder.path, 'Atlas.pdf'), '%PDF-1.7 edition ' + number)
    await rescan(token)
    await api('enve/libraries/2/scan', { token, method: 'POST', body: {} })
    for (let i = 0; i < 200; i++) {
      const { scans } = await api('enve/libraries/scans', { token })
      if (scans.find(item => item.libraryId === 2).state === 'completed') break
      await delay(10)
    }
  }
  const west = path.replace('/1/', '/2/')
  const [a] = (await api(path, { token })).items
  const [b] = (await api(west, { token })).items
  assert.notEqual(a.folderKey, b.folderKey)
  const mark = { method: 'POST', body: decision(a, true), token }
  await api(west, { ...mark, status: 409 })
  await api('books/' + a.current.id + '/metadata', { token, method: 'PATCH', body: { title: 'New Atlas' } })
  await api(path, { ...mark, status: 409 })
  const [changed] = (await api(path, { token })).items
  assert.equal(changed.current.title, 'New Atlas')
  assert.deepEqual(await api(path, { ...mark, body: decision(changed, true) }), { pendingChanges: 0 })
  assert.deepEqual((await api(west, { token })).items, [b])
})
