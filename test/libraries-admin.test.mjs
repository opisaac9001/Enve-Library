import { test } from 'node:test'
import assert from 'node:assert/strict'
import { librariesAdmin } from '../lib/libraries-admin.mjs'

function setup() {
  const account = { id: 1, permissions: { admin: true } }
  const records = new Map([[7, {
    id: 7, name: 'Original', paths: [{ id: 1, path: '/books/reading' }], watch: true,
    fileNamingPattern: '{title}', metadataSource: 'SIDECAR', organizationMode: 'BOOK_PER_FOLDER',
    formatPriority: ['EPUB', 'PDF'], allowedFormats: ['EPUB', 'PDF'], icon: 'book', iconType: 'PRIME_NG',
  }]])
  const calls = []
  const client = {
    user: 1,
    async get(route) {
      if (route === 'users/me') return account
      if (route === 'libraries') return [...records.values()]
      if (route === 'libraries/health') return { 7: false, 50: true }
      return records.get(+route.split('/').at(-1))
    },
    async post(route, body) {
      calls.push([route, body])
      const record = { ...body, id: 8 }
      records.set(record.id, record)
      return record
    },
    async put(route, body) {
      calls.push([route, body])
      const id = +route.split('/').at(-1)
      const saved = { ...records.get(id), ...body, id }
      records.set(id, saved)
      return saved
    },
    async patch(route, body) {
      calls.push([route, body])
      return { ...records.get(7), ...body }
    },
    async request(route, range, signal, method) {
      calls.push([route, method])
      records.delete(+route.split('/').at(-1))
      return new Response(null, { status: 204 })
    },
  }
  return { client, account, calls, records, manage: librariesAdmin() }
}

test('library administration filters health and requires an authenticated administrator', async () => {
  const { account, client, manage } = setup()
  const [library] = await manage(client, 'GET')
  assert.equal(library.available, false)
  assert.equal(library.paths[0].path, '/books/reading')
  assert.equal(library.revision.length, 64)
  account.permissions.demoUser = true
  await assert.rejects(manage(client, 'GET'), { status: 403 })
  account.permissions = { canManageLibrary: true }
  await assert.rejects(manage(client, 'POST', undefined, undefined, {}), { status: 403 })
  await assert.rejects(manage({ ...client, user: 2 }, 'GET'), { status: 401 })
})

test('library creation validates paths and formats and updates preserve untouched fields', async () => {
  const { client, calls, manage } = setup()
  const create = (body) => manage(client, 'POST', undefined, undefined, body)
  await assert.rejects(create({ name: 'New library', paths: ['relative/bad'] }), { status: 400 })
  await assert.rejects(create({ name: 'New library', paths: ['/books/new'], allowedFormats: ['EXE'] }), { status: 400 })
  await assert.rejects(create({ name: 'New library', paths: ['/books/new', '/books/new'] }), { status: 400 })
  assert.equal((await create({ name: '  New library  ', paths: ['/books/new'] })).name, 'New library')
  assert.deepEqual(calls[0][1].paths, [{ path: '/books/new' }])
  const [original] = await manage(client, 'GET')
  const updated = await manage(client, 'PATCH', 7, undefined, { name: 'Renamed', revision: original.revision })
  assert.notEqual(updated.revision, original.revision)
  assert.equal(calls[1][1].icon, 'book')
  assert.equal(calls[1][1].organizationMode, 'BOOK_PER_FOLDER')
  assert.equal(updated.metadataSource, 'SIDECAR')
  assert.deepEqual(calls[1][1].paths, [{ path: '/books/reading' }])
  assert.deepEqual(updated.allowedFormats, ['EPUB', 'PDF'])
  await assert.rejects(manage(client, 'PATCH', 7, undefined, { name: 'Stale edit', revision: original.revision }), { status: 409 })
})

test('naming changes and confirmed removal respect the current library revision', async () => {
  const { client, calls, manage } = setup()
  const [{ revision }] = await manage(client, 'GET')
  const named = await manage(client, 'PATCH', 7, 'naming', { revision, pattern: '{currentFilename}' })
  assert.equal(named.fileNamingPattern, '{currentFilename}')
  assert.deepEqual(calls[0], ['libraries/7/file-naming-pattern', { fileNamingPattern: '{currentFilename}' }])
  await assert.rejects(manage(client, 'POST', 7, 'remove', { revision, name: 'original' }), { status: 400 })
  assert.equal(calls.length, 1)
  await manage(client, 'POST', 7, 'remove', { revision, name: 'Original' })
  assert.deepEqual(calls[1], ['libraries/7', 'DELETE'])
  assert.deepEqual(await manage(client, 'GET'), [])
})
