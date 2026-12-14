import assert from 'node:assert/strict'
import test from 'node:test'
import { fileRelocation, relocationAvailable } from '../lib/file-relocation.mjs'

const revision = 'a'.repeat(64)
const request = { bookIds: [10, 20], libraryId: 7, folderId: 11 }
const ready = { id: 10, title: 'First', status: 'ready', fileCount: 2, destination: '10 First' }
const conflict = { id: 20, title: 'Second', status: 'conflict', fileCount: 1, destination: '20 Second' }

function fixture() {
  const state = { available: true, admin: true, calls: [] }
  const client = {
    user: 1,
    get: async path => {
      if (path === 'users/me') return { id: 1, permissions: { admin: state.admin, demoUser: state.demo } }
      assert.equal(path, 'libraries')
      return [{ id: 7, name: 'Archive', paths: [{ id: 11, path: '/private/root/archive' }] }]
    },
    request: async (path, _range, _signal, method, body) => {
      state.calls.push({ path, method, body })
      if (path === 'files/relocation') return state.available
        ? Response.json({ guardedRelocationV1: true }) : new Response(null, { status: 404 })
      if (path.endsWith('preview')) return Response.json({ revision, items: [ready, conflict] })
      if (state.wait) await state.wait
      return Response.json({ items: [{ ...ready, status: 'moved' }, conflict] })
    },
  }
  return { client, state }
}

test('file relocation requires the guarded backend and a real administrator', async () => {
  const { client, state } = fixture()
  const move = fileRelocation(() => assert.fail('No files moved'))
  assert.deepEqual(await move(client, 'destinations'), {
    items: [{ id: 7, name: 'Archive', folders: [{ id: 11, label: 'archive' }] }],
  })
  state.demo = true
  await assert.rejects(move(client, 'preview', request), { status: 403 })
  state.demo = false
  state.admin = false
  await assert.rejects(move(client, 'preview', request), { status: 403 })
  state.admin = true
  state.available = false
  assert.ok(!await relocationAvailable(client))
  await assert.rejects(move(client, 'apply', { ...request, revision }), { status: 503 })
  assert.ok(state.calls.every(call => call.path === 'files/relocation'))
})

test('file relocation validates the preview and serializes apply while preserving per-book conflicts', async () => {
  const { client, state } = fixture()
  const changed = []
  const move = fileRelocation(user => changed.push(user))
  await assert.rejects(move(client, 'preview', { ...request, bookIds: [10, 10] }), { status: 400 })
  await assert.rejects(move(client, 'apply', { ...request, revision: 'unknown' }), { status: 400 })
  const preview = await move(client, 'preview', request)
  assert.deepEqual(preview, { revision, items: [ready, conflict] })
  let unblock
  state.wait = new Promise(resolve => { unblock = resolve })
  const applying = move(client, 'apply', { ...request, revision })
  try {
    await new Promise(resolve => setImmediate(resolve))
    await assert.rejects(move(client, 'apply', { ...request, revision }), { status: 409 })
  } finally {
    unblock()
  }
  assert.deepEqual(await applying, { items: [{ ...ready, status: 'moved' }, conflict] })
  assert.deepEqual(changed, [1])
  assert.deepEqual(state.calls.filter(call => call.method === 'POST').map(call => call.body), [request, { ...request, revision }])
})

