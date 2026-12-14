import assert from 'node:assert/strict'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { bookdropRoots } from '../lib/local-folders.mjs'
import { epub, fixture, password } from './standalone-fixture.mjs'

async function setup(t) {
  const { api, login, media, start, stop, query } = await fixture(t)
  const first = join(media, 'Main')
  const second = join(media, 'West')
  const bookdropFolders = [{ libraryId: 1, path: first }, { libraryId: 2, path: second }]
  await mkdir(first)
  await mkdir(second)
  await writeFile(join(first, 'Private.pdf'), '%PDF-1.7')
  await writeFile(join(second, 'Shared.epub'), epub)
  await start({ username: 'admin', password })
  const admin = await login('admin')
  for (const name of ['West', 'East']) {
    await api('enve/admin/libraries', { token: admin, method: 'POST', body: { name }, status: 201 })
  }
  const helper = await api('enve/admin/accounts', { token: admin, method: 'POST', status: 201, body: {
    username: 'helper', name: 'Library helper', email: 'helper@example.invalid', password, libraryIds: [2, 3],
    permissions: { canAccessTaskManager: true, canAccessBookdrop: true, canUpload: true } } })
  const token = await login('helper')
  const restart = async () => {
    await stop()
    await start({ bookdropFolders })
  }
  await restart()
  const queue = async (owner, id) => {
    for (let i = 0; i < 200; i++) {
      const result = await api('enve/bookdrop' + (id ? '?libraryId=' + id : ''), { token: owner })
      if (result.scan.state !== 'running') return result
      await delay(15)
    }
    assert.fail('Inbox did not finish scanning')
  }
  const post = (owner, action, body, status = 200) =>
    api('enve/bookdrop/' + action, { token: owner, method: 'POST', body, status })
  return { admin, helper, token, first, second, api, query, queue, post, restart }
}

test('per-library queues isolate filenames, destinations, scan reports, schedules and reviewed imports', async t => {
  const { admin, token, second, api, query, queue, post, restart } = await setup(t)
  assert.ok((await api('enve')).features.includes('library-inboxes-v1'))
  const privateQueue = await queue(admin, 1)
  const west = await queue(token)
  assert.deepEqual(privateQueue.libraries.map(row => row.id), [1, 2])
  assert.equal(privateQueue.rows[0].fileName, 'Private.pdf')
  assert.equal(west.inboxLibraryId, 2)
  assert.deepEqual(west.libraries.map(row => row.id), [2])
  assert.deepEqual(west.rows.map(row => row.fileName), ['Shared.epub'])
  assert.equal(west.scan.visited, 1)
  assert.deepEqual((await api('enve/tasks', { token })).map(row => row.id), ['bookdrop-scan-2'])
  for (const libraryId of [1, 3]) {
    await api('enve/bookdrop?libraryId=' + libraryId, { token, status: 404 })
    await post(token, 'rescan', { libraryId }, 404)
  }
  await api('enve/bookdrop?libraryId=invalid', { token, status: 400 })
  for (const method of ['POST', 'PATCH']) {
    await api('enve/tasks/bookdrop-scan-1', { token, method, body: {}, status: 403 })
  }
  await api('enve/tasks/bookdrop-scan-2', { token, method: 'PATCH', body: { enabled: true, cronExpression: '0 15 4 * * *' } })
  const request = { libraryId: 2, pathId: 2, fileIds: [west.rows[0].id] }
  await post(admin, 'preview', { ...request, libraryId: 1, pathId: 1 }, 409)
  await post(token, 'preview', { ...request, fileIds: [privateQueue.rows[0].id] }, 409)
  await post(token, 'preview', { ...request, libraryId: 1, pathId: 1 }, 404)
  const { revision } = await post(token, 'preview', request)
  assert.equal((await post(token, 'import', { ...request, revision })).imported, 1)
  assert.equal((await query(token)).total, 1)
  await restart()
  assert.equal((await queue(token)).total, 0)
  assert.equal((await queue(admin, 1)).total, 1)
  assert.equal((await api('enve/tasks', { token }))[0].enabled, true)
  assert.deepEqual(await readFile(join(second, 'Shared.epub')), epub)
})

test('an offline inbox does not block another library and revocation invalidates outstanding reviews', async t => {
  const { admin, token, helper, api, first, second, queue, post } = await setup(t)
  await queue(token)
  await rename(first, first + ' offline')
  await writeFile(join(second, 'Local.pdf'), '%PDF-1.7')
  await Promise.all([post(admin, 'rescan', { libraryId: 1 }), post(token, 'rescan', { libraryId: 2 })])
  const failed = await queue(admin, 1)
  assert.equal(failed.scan.state, 'failed')
  assert.equal(failed.total, 1)
  const updated = await queue(token)
  assert.equal(updated.scan.state, 'completed')
  assert.equal(updated.total, 2)
  const request = { libraryId: 2, pathId: 2, fileIds: [updated.rows[0].id] }
  const { revision } = await post(token, 'preview', request)
  const library = (await api('enve/admin/libraries', { token: admin })).find(row => row.id === 2)
  await api('enve/admin/libraries/2/remove', { token: admin, method: 'POST', status: 409,
    body: { name: library.name, revision: library.revision } })
  await api('enve/admin/accounts/' + helper.id, { token: admin, method: 'PATCH',
    body: { revision: helper.revision, libraryIds: [3] } })
  assert.equal((await api('auth/me', { token })).canAccessBookdrop, false)
  await api('enve/bookdrop', { token, status: 403 })
  await post(token, 'import', { ...request, revision }, 403)
  assert.deepEqual(await api('enve/tasks', { token }), [])
})

test('shared, nested, repeated and source-overlapping inbox mappings are rejected', async t => {
  const { media, data, folders } = await fixture(t)
  const root = { libraryId: 1, path: media }
  const bookdropFolders = [root]
  assert.throws(() => bookdropRoots({ bookdropFolder: media, bookdropFolders }, data), /shared/)
  assert.throws(() => bookdropRoots({ folders, bookdropFolders }, data), /separate/)
  assert.throws(() => bookdropRoots({ bookdropFolders: [root, root] }, data), /one BookDrop/)
  assert.throws(() => bookdropRoots({ bookdropFolders: [root, { libraryId: 2, path: join(media, 'nested') }] }, data), /separate/)
})
