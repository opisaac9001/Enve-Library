import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, rename, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { epub, fixture, password } from './standalone-fixture.mjs'
import { bookdropRoots, localFolders } from '../lib/local-folders.mjs'

const sources = id => 'enve/admin/libraries/' + id + '/sources'
const options = media => ({ mediaRoots: [{ name: 'Books', path: media }] })
const bootstrap = { username: 'admin', password }

function editor(api, token, id = 1) {
  const base = sources(id)
  const get = (status = 200) => api(base, { token, status })
  const browse = (root, path = '', status = 200, after = '') =>
    api(base + '/browse?' + new URLSearchParams({ root, path, after }), { token, status })
  const connect = (revision, root, path, watch = false, status = 200) =>
    api(base, { method: 'POST', body: { revision, root, path, watch }, token, status })
  const toggle = (revision, key, watch, status = 200) =>
    api(base + '/' + key, { method: 'PATCH', body: { revision, watch }, token, status })
  const remove = (revision, key, status = 200) =>
    api(base + '/' + key + '/remove', { method: 'POST', body: { revision }, token, status })
  return { get, browse, connect, toggle, remove }
}

test('an administrator connects, disconnects and recovers an edition with its metadata and reading position', async t => {
  const { start, stop, media, api, login, query, waitForScan, url } = await fixture(t)
  const shelf = 'Travels & Tales'
  const path = join(media, shelf)
  await mkdir(path)
  await writeFile(join(path, 'Sea.epub'), epub)
  await start({ ...bootstrap, ...options(media) })
  const token = await login('admin')
  const { get, browse, connect, remove } = editor(api, token)
  const permissions = () => api('auth/me', { token })
  const tasks = () => api('enve/tasks', { token })
  assert.ok((await api('enve')).features.includes('library-folders-v1'))
  assert.equal((await permissions()).canScanLibrary, false)
  assert.deepEqual(await tasks(), [])
  const initial = await get()
  assert.equal(initial.scan, null)
  assert.equal(JSON.stringify(initial).includes(media), false)
  const root = initial.roots[0].id
  assert.deepEqual((await browse(root)).items, [{ name: shelf, path: shelf }])
  const added = await connect(initial.revision, root, shelf)
  assert.equal(added.folders[0].watch, false)
  assert.equal((await waitForScan(token)).added, 1)
  assert.equal((await permissions()).canScanLibrary, true)
  assert.equal((await tasks())[0].id, 'library-scan')
  const saved = await get()
  assert.equal(saved.folders[0].bookCount, 1)
  assert.equal(saved.folders[0].available, true)
  assert.equal(saved.folders[0].path, shelf)
  assert.equal((await browse(root)).canConnect, false)
  await connect(initial.revision, root, '', false, 409)
  await connect(saved.revision, root, '', false, 409)
  const [book] = (await query(token)).items
  const file = book.files[0]
  const locator = { href: 'OPS/Chapter%20One%2B.xhtml', type: 'application/xhtml+xml', locations: { progression: 0.3 } }
  await api('reading-progress', { token, method: 'PUT', body: { writes: [
    { kind: 'text', editedAt: new Date().toISOString(), fileId: file.id, percentage: 30, text: { locator } },
  ] } })
  await api('books/' + book.id + '/metadata', { token, method: 'PATCH', body: { tags: ['Coast'] } })
  const download = () => fetch(url() + 'books/' + book.id + '/files/' + file.id + '/content', {
    headers: { Authorization: 'Bearer ' + token } })
  await stop()
  await start(options(media))
  assert.equal((await get()).folders[0].key, saved.folders[0].key)
  assert.deepEqual(Buffer.from(await (await download()).arrayBuffer()), epub)
  const key = saved.folders[0].key
  await remove(initial.revision, key, 409)
  const detached = await remove(saved.revision, key)
  assert.equal(detached.scan, null)
  assert.deepEqual(detached.folders, [])
  assert.equal((await permissions()).canScanLibrary, false)
  assert.equal((await permissions()).canManageTasks, false)
  assert.deepEqual(await tasks(), [])
  assert.equal((await query(token)).total, 0)
  await api('books/' + book.id, { token, status: 404 })
  assert.equal((await download()).status, 404)
  assert.deepEqual(await readFile(join(path, 'Sea.epub')), epub)
  assert.deepEqual(await readdir(path), ['Sea.epub'])
  await connect(detached.revision, root, shelf)
  assert.equal((await waitForScan(token)).matched, 1)
  const [recovered] = (await query(token)).items
  assert.equal(recovered.id, book.id)
  assert.deepEqual(recovered.tags, ['Coast'])
  assert.deepEqual((await api('reading-progress?bookId=' + book.id, { token })).items[0].text.locator, locator)
  await remove(saved.revision, key, 409)
})

test('source browser lists only visible directories, pages results and restricts changes to administrators', async t => {
  const { start, media, data, api, login, waitForScan } = await fixture(t)
  await mkdir(join(media, '.hidden'))
  await mkdir(join(media, 'Visible'))
  await writeFile(join(media, 'Sea.epub'), epub)
  await symlink(data, join(media, 'Link'))
  for (let i = 0; i < 55; i++) await mkdir(join(media, 'Book ' + String(i).padStart(2, '0')))
  await start({ ...bootstrap, ...options(media) })
  const token = await login('admin')
  const { browse, get, connect, toggle, remove } = editor(api, token)
  const { revision, roots: [{ id }] } = await get()
  const first = await browse(id)
  assert.equal(first.items.length, 50)
  const second = await browse(id, '', 200, first.next)
  assert.equal(second.next, null)
  assert.equal(second.items.length, 6)
  assert.equal(second.items.at(-1).name, 'Visible')
  assert.equal(new Set([...first.items, ...second.items].map(item => item.name)).size, 56)
  await browse('other', '', 404)
  for (const path of ['.', '../data', '/tmp', '.hidden', 'Visible/../data', 'Visible//a', 'Visible\\a']) {
    await browse(id, path, 400)
    await connect(revision, id, path, false, 400)
  }
  for (const path of ['Link', 'Sea.epub', 'Missing']) {
    await browse(id, path, 404)
    await connect(revision, id, path, false, 404)
  }
  await connect(revision, id, '', 'yes', 400)
  const added = await connect(revision, id, '')
  await waitForScan(token)
  const key = added.folders[0].key
  await api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'manager', name: 'Manager', email: 'manager@example.invalid', password, libraryIds: [1],
    permissions: { canManageLibrary: true, canAccessTaskManager: true } } })
  const manager = await login('manager')
  const other = editor(api, manager)
  await other.get(403)
  await other.browse(id, '', 403)
  await other.connect(added.revision, id, '', false, 403)
  await other.toggle(added.revision, key, true, 403)
  await other.remove(added.revision, key, 403)
  assert.equal((await api('enve/libraries/scans', { token: manager })).scans[0].folders, 1)
  const library = await api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Audio' }, status: 201 })
  const secondLibrary = editor(api, token, library.id)
  const otherVersion = (await secondLibrary.get()).revision
  await secondLibrary.connect(otherVersion, id, 'Visible', false, 409)
  await secondLibrary.remove(otherVersion, key, 404)
  await toggle(added.revision, key, 'no', 400)
  await remove(added.revision, key)
})

test('removing a deployment grant hides its books and still lets the administrator disconnect it', async t => {
  const { start, stop, media, api, login, waitForScan, query } = await fixture(t)
  await writeFile(join(media, 'Sea.epub'), epub)
  await start({ ...bootstrap, ...options(media) })
  const token = await login('admin')
  const { get, connect, remove, toggle } = editor(api, token)
  const view = await get()
  const saved = await connect(view.revision, view.roots[0].id, '')
  await waitForScan(token)
  await stop()
  await start()
  const unavailable = await get()
  assert.deepEqual(unavailable.roots, [])
  assert.equal(unavailable.folders[0].available, false)
  assert.equal((await query(token)).total, 0)
  await toggle(unavailable.revision, saved.folders[0].key, true, 409)
  assert.deepEqual((await remove(unavailable.revision, saved.folders[0].key)).folders, [])
  assert.deepEqual(await readFile(join(media, 'Sea.epub')), epub)
})

test('deployment assignments cannot be edited and browser mounts stay separate from private data and the inbox', async t => {
  const { start, login, folders, media, data, api } = await fixture(t)
  assert.throws(() => localFolders(null, { directory: data, folders: [], ...options(data) }), /separate/)
  const inboxes = bookdropRoots({ bookdropFolder: join(media, 'inbox') }, data)
  assert.throws(() => localFolders(null, { directory: data, folders: [], ...options(media), inboxes }), /separate/)
  await start({ ...bootstrap, folders, ...options(media) })
  const token = await login('admin')
  const { get, remove, toggle, connect } = editor(api, token)
  const { folders: [fixed], revision, roots: [mount] } = await get()
  assert.ok(fixed.fixed)
  await toggle(revision, fixed.key, true, 409)
  await remove(revision, fixed.key, 409)
  await connect(revision, mount.id, '', false, 409)
})

test('folder watches can be enabled and stopped without a server restart', async t => {
  const { start, media, login, api, query, waitForScan } = await fixture(t)
  await mkdir(join(media, 'Sea'))
  await start({ ...bootstrap, ...options(media) })
  const token = await login('admin')
  const { get, connect, toggle } = editor(api, token)
  const view = await get()
  const added = await connect(view.revision, view.roots[0].id, 'Sea')
  await waitForScan(token)
  const key = added.folders[0].key
  const enabled = await toggle(added.revision, key, true)
  assert.equal((await waitForScan(token)).watching, true)
  await writeFile(join(media, 'Sea', 'Book.epub'), epub)
  for (let n = 0; n < 80 && !(await query(token)).total; n++) await delay(100)
  assert.equal((await query(token)).total, 1)
  await waitForScan(token)
  const off = await toggle(enabled.revision, key, false)
  assert.equal((await waitForScan(token)).watching, false)
  await rename(join(media, 'Sea'), join(media, 'Offline'))
  const missing = await get()
  assert.equal(missing.folders[0].available, false)
  assert.equal(missing.revision, off.revision)
})

