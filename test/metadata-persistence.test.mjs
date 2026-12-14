import { test } from 'node:test'
import assert from 'node:assert/strict'
import { metadataPersistence } from '../lib/metadata-persistence.mjs'

const format = (enabled = false) => ({ enabled, maxFileSizeInMb: 250 })

function setup(permissions = { admin: true }, stored) {
  const state = {
    me: { id: 7, permissions: { admin: false, canManageMetadataConfig: false, demoUser: false, ...permissions } },
    stored: stored ?? {
      saveToOriginalFile: { epub: format(true), pdf: { enabled: false, maxFileSizeInMb: 40 }, cbx: format(), audiobook: format() },
      convertCbrCb7ToCbz: true,
      moveFilesToLibraryPattern: true,
      sidecarSettings: null,
      futureKey: { kept: true },
    },
    puts: [],
  }
  const client = {
    user: 7,
    async get(path) {
      if (path === 'users/me') return structuredClone(state.me)
      assert.equal(path, 'settings')
      return { oidcEnabled: false, metadataPersistenceSettings: structuredClone(state.stored) }
    },
    async put(path, body) {
      assert.equal(path, 'settings')
      state.puts.push(structuredClone(body))
      assert.equal(body.length, 1)
      assert.equal(body[0].name, 'METADATA_PERSISTENCE_SETTINGS')
      state.stored = structuredClone(body[0].value)
    },
  }
  return { state, client, handle: metadataPersistence() }
}

async function rejects(promise, status) {
  await assert.rejects(promise, (error) => error.status === status)
}

test('reads a normalized writeback view', async () => {
  const { client, handle } = setup()
  const result = await handle(client, 'GET')
  assert.match(result.revision, /^[0-9a-f]+$/)
  assert.deepEqual(result.settings, {
    saveToOriginalFile: { epub: true, pdf: false, cbx: false, audiobook: false },
    sidecar: { enabled: false, writeOnUpdate: false, writeOnScan: false, includeCoverFile: false },
  })
})

test('updates only requested flags and preserves everything else', async () => {
  const { state, client, handle } = setup()
  const { revision } = await handle(client, 'GET')
  const result = await handle(client, 'PATCH', { revision, saveToOriginalFile: { pdf: true }, sidecar: { enabled: true, writeOnUpdate: true } })
  assert.equal(state.puts.length, 1)
  assert.deepEqual(state.stored, {
    saveToOriginalFile: { epub: format(true), pdf: { enabled: true, maxFileSizeInMb: 40 }, cbx: format(), audiobook: format() },
    convertCbrCb7ToCbz: true,
    moveFilesToLibraryPattern: true,
    sidecarSettings: { enabled: true, writeOnUpdate: true, writeOnScan: false, includeCoverFile: false },
    futureKey: { kept: true },
  })
  assert.equal(result.settings.saveToOriginalFile.pdf, true)
  assert.equal(result.settings.sidecar.writeOnUpdate, true)
  assert.notEqual(result.revision, revision)
})

test('fills missing format entries with Grimmory defaults', async () => {
  const { state, client, handle } = setup(undefined, { saveToOriginalFile: { epub: { enabled: false } }, convertCbrCb7ToCbz: false })
  const { revision } = await handle(client, 'GET')
  await handle(client, 'PATCH', { revision, saveToOriginalFile: { epub: true, audiobook: true } })
  assert.deepEqual(state.stored.saveToOriginalFile, { epub: format(true), audiobook: format(true) })

  const fresh = setup(undefined, { convertCbrCb7ToCbz: false })
  const current = await fresh.handle(fresh.client, 'GET')
  await fresh.handle(fresh.client, 'PATCH', { revision: current.revision, saveToOriginalFile: { cbx: true } })
  assert.deepEqual(fresh.state.stored.saveToOriginalFile, { epub: format(), pdf: format(), cbx: format(true), audiobook: format() })
})

test('requires a fresh, matching, non-demo server admin', async () => {
  for (const permissions of [{ canManageMetadataConfig: true }, { admin: true, demoUser: true }, {}]) {
    const { state, client, handle } = setup(permissions)
    await rejects(handle(client, 'GET'), 403)
    await rejects(handle(client, 'PATCH', { revision: 'x', sidecar: { enabled: true } }), 403)
    assert.equal(state.puts.length, 0)
  }
  const { state, client, handle } = setup()
  state.me.id = 8
  await rejects(handle(client, 'GET'), 401)
})

test('rejects stale revisions and concurrent writers', async () => {
  const { state, client, handle } = setup()
  const { revision } = await handle(client, 'GET')
  state.stored.saveToOriginalFile.cbx.enabled = true
  await rejects(handle(client, 'PATCH', { revision, sidecar: { enabled: true } }), 409)
  assert.equal(state.puts.length, 0)

  const current = await handle(client, 'GET')
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const put = client.put
  client.put = async (...args) => { await gate; return put(...args) }
  const first = handle(client, 'PATCH', { revision: current.revision, sidecar: { enabled: true } })
  await new Promise((resolve) => setImmediate(resolve))
  await rejects(handle(client, 'PATCH', { revision: current.revision, sidecar: { writeOnScan: true } }), 409)
  release()
  await first
  await rejects(handle(client, 'PATCH', { revision: current.revision, sidecar: { writeOnScan: true } }), 409)
  assert.equal(state.puts.length, 1)
})

test('accepts only supported boolean flags', async () => {
  const { state, client, handle } = setup()
  const { revision } = await handle(client, 'GET')
  for (const body of [
    { revision },
    { revision, convertCbrCb7ToCbz: false },
    { revision, moveFilesToLibraryPattern: true },
    { revision, saveToOriginalFile: { epub: 'true' } },
    { revision, saveToOriginalFile: { mobi: true } },
    { revision, saveToOriginalFile: { pdf: { enabled: true, maxFileSizeInMb: 1 } } },
    { revision, saveToOriginalFile: {} },
    { revision, saveToOriginalFile: [true] },
    { revision, sidecar: { enabled: 1 } },
    { revision, sidecar: null },
  ]) await rejects(handle(client, 'PATCH', body), 400)
  await rejects(handle(client, 'PATCH', null), 400)
  await rejects(handle(client, 'DELETE', { revision }), 405)
  assert.equal(state.puts.length, 0)
})
