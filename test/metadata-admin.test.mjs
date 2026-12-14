import { test } from 'node:test'
import assert from 'node:assert/strict'
import { metadataAdmin } from '../lib/metadata-admin.mjs'
import { HTTPError } from '../vendor/club/http.mjs'

const secrets = ['session-id=amazon-secret-cookie', 'google-secret-key', 'hardcover-secret-token']

function setup(permissions = { admin: true }) {
  const state = {
    me: { id: 7, permissions: { admin: false, canManageMetadataConfig: false, demoUser: false, ...permissions } },
    providers: {
      openLibrary: { enabled: false },
      amazon: { enabled: true, cookie: secrets[0], domain: 'co.uk' },
      google: { enabled: true, language: 'en', apiKey: secrets[1] },
      goodReads: { enabled: true },
      hardcover: { enabled: true, apiKey: secrets[2] },
      comicvine: { enabled: true, apiKey: null },
      ranobedb: { enabled: false, preferRomaji: false },
      douban: { enabled: false },
      lubimyczytac: null,
      audible: null,
      appleBooks: { enabled: false, country: 'US' },
    },
    options: {
      libraryId: null, refreshCovers: false, mergeCategories: true, reviewBeforeApply: false, replaceMode: 'REPLACE_MISSING',
      fieldOptions: {
        title: { p1: 'GoodReads', p2: 'Google', p3: null, p4: null },
        cover: { p1: 'Amazon', p2: null, p3: null, p4: null },
        asin: { p1: null, p2: null, p3: null, p4: null },
      },
      enabledFields: { title: true, cover: true, ranobedbId: false },
    },
    libraries: [{ libraryId: 99, replaceMode: 'REPLACE_ALL', fieldOptions: {}, enabledFields: {}, futureKey: 'kept' }],
    visible: { 3: 'Comics', 4: 'Audiobooks', 99: 'Archive' },
    assigned: [3, 4, 99],
    puts: [],
  }
  const client = {
    user: 7,
    async get(path) {
      if (path === 'users/me') return structuredClone(state.me)
      const library = /^libraries\/(\d+)$/.exec(path)
      if (library) {
        const id = Number(library[1])
        if (!state.visible[id]) throw new HTTPError(404, 'missing')
        if (!state.me.permissions.admin && !state.assigned.includes(id)) throw new HTTPError(403, 'forbidden')
        return { id, name: state.visible[id], paths: [] }
      }
      assert.equal(path, 'settings')
      return {
        oidcEnabled: false,
        metadataProviderSettings: structuredClone(state.providers),
        defaultMetadataRefreshOptions: structuredClone(state.options),
        libraryMetadataRefreshOptions: structuredClone(state.libraries),
      }
    },
    async put(path, body) {
      assert.equal(path, 'settings')
      state.puts.push(structuredClone(body))
      for (const { name, value } of body) {
        if (name === 'METADATA_PROVIDER_SETTINGS') state.providers = value
        else if (name === 'QUICK_BOOK_MATCH') state.options = value
        else if (name === 'LIBRARY_METADATA_REFRESH_OPTIONS') state.libraries = value
        else assert.fail('unexpected key ' + name)
      }
    },
  }
  return { state, client, manage: metadataAdmin() }
}

const rejects = (promise, status) => assert.rejects(promise, (error) => error instanceof HTTPError && error.status === status)

test('lists every provider without exposing credentials', async () => {
  const { manage, client } = setup()
  const view = await manage(client, 'GET')
  const serialized = JSON.stringify(view)
  for (const secret of secrets) assert.ok(!serialized.includes(secret))
  assert.equal(view.providers.length, 11)
  const byId = Object.fromEntries(view.providers.map((provider) => [provider.id, provider]))
  assert.deepEqual(byId.Amazon, {
    id: 'Amazon', enabled: true, active: true, settings: { domain: 'co.uk' }, credential: { required: false, hasCredential: true },
  })
  assert.deepEqual(byId.Comicvine.credential, { required: true, hasCredential: false })
  assert.equal(byId.Comicvine.active, false)
  assert.deepEqual(byId.Audible, { id: 'Audible', enabled: false, active: false, settings: { domain: 'com' }, credential: null })
  assert.equal(byId.GoodReads.credential, null)
  assert.deepEqual(view.fieldOrder.title, ['GoodReads', 'Google'])
  assert.deepEqual(view.fieldOrder.asin, [])
  assert.deepEqual(view.fieldOrder.tags, [])
  assert.equal(Object.keys(view.fieldOrder).length, 43)
  assert.ok(view.choices.settings.Amazon.domain.includes('co.jp'))
  assert.match(view.revision, /^[0-9a-f]{64}$/)
})

test('requires admin or metadata configuration permission', async () => {
  const reader = setup({})
  await rejects(reader.manage(reader.client, 'GET'), 403)
  const demo = setup({ admin: true, demoUser: true })
  await rejects(demo.manage(demo.client, 'GET'), 403)
  const manager = setup({ canManageMetadataConfig: true })
  const settings = await manager.manage(manager.client, 'GET')
  assert.equal(settings.providers.length, 11)
  await rejects(manager.manage(manager.client, 'PATCH', 'providers', { revision: settings.revision, id: 'Google', enabled: false }), 403)
  const other = setup()
  other.client.user = 8
  await rejects(other.manage(other.client, 'GET'), 401)
})

test('updates provider settings and keeps hidden credentials and other providers', async () => {
  const { manage, client, state } = setup()
  const { revision } = await manage(client, 'GET')
  const view = await manage(client, 'PATCH', 'providers', { revision, id: 'Amazon', enabled: false, domain: 'de' })
  assert.equal(state.puts.length, 1)
  assert.equal(state.puts[0][0].name, 'METADATA_PROVIDER_SETTINGS')
  assert.deepEqual(state.providers.amazon, { enabled: false, cookie: secrets[0], domain: 'de' })
  assert.equal(state.providers.google.apiKey, secrets[1])
  assert.equal(state.providers.hardcover.apiKey, secrets[2])
  assert.equal(state.providers.lubimyczytac, null)
  assert.notEqual(view.revision, revision)
  assert.ok(!JSON.stringify(view).includes(secrets[0]))

  await manage(client, 'PATCH', 'providers', { revision: view.revision, id: 'AppleBooks', enabled: true, country: 'gb' })
  assert.deepEqual(state.providers.appleBooks, { enabled: true, country: 'GB' })
  const next = await manage(client, 'GET')
  await manage(client, 'PATCH', 'providers', { revision: next.revision, id: 'Audible', enabled: true, domain: 'co.jp' })
  assert.deepEqual(state.providers.audible, { enabled: true, domain: 'co.jp' })
})

test('replaces and clears credentials', async () => {
  const { manage, client, state } = setup()
  let { revision } = await manage(client, 'GET')
  let view = await manage(client, 'PATCH', 'providers', { revision, id: 'Comicvine', credential: '  fresh-key  ' })
  assert.equal(state.providers.comicvine.apiKey, 'fresh-key')
  assert.equal(view.providers.find(({ id }) => id === 'Comicvine').active, true)
  view = await manage(client, 'PATCH', 'providers', { revision: view.revision, id: 'Google', credential: null, language: '' })
  assert.deepEqual(state.providers.google, { enabled: true, language: null, apiKey: null })
  assert.deepEqual(view.providers.find(({ id }) => id === 'Google').credential, { required: false, hasCredential: false })
  revision = view.revision
  await rejects(manage(client, 'PATCH', 'providers', { revision, id: 'Amazon', credential: 'a=1\r\nX-Injected: 1' }), 400)
  await rejects(manage(client, 'PATCH', 'providers', { revision, id: 'Amazon', credential: '   ' }), 400)
  await rejects(manage(client, 'PATCH', 'providers', { revision, id: 'GoodReads', credential: 'x' }), 400)
})

test('rejects unknown providers, keys and regions', async () => {
  const { manage, client, state } = setup()
  const { revision } = await manage(client, 'GET')
  await rejects(manage(client, 'PATCH', 'providers', { revision, id: 'Evil', enabled: true }), 400)
  await rejects(manage(client, 'PATCH', 'providers', { revision, id: 'Amazon', domain: 'evil.example' }), 400)
  await rejects(manage(client, 'PATCH', 'providers', { revision, id: 'Audible', domain: 'nl' }), 400)
  await rejects(manage(client, 'PATCH', 'providers', { revision, id: 'Amazon', cookie: 'x' }), 400)
  await rejects(manage(client, 'PATCH', 'providers', { revision, id: 'Google', language: 'english' }), 400)
  await rejects(manage(client, 'PATCH', 'providers', { revision, id: 'AppleBooks', country: 'USA' }), 400)
  await rejects(manage(client, 'PATCH', 'providers', { revision, id: 'Ranobedb', preferRomaji: 'yes' }), 400)
  await rejects(manage(client, 'PATCH', 'providers', { revision, id: 'OpenLibrary', enabled: 'true' }), 400)
  await rejects(manage(client, 'PATCH', 'providers', { revision, id: 'OpenLibrary', __proto__: { enabled: true }, extra: 1 }), 400)
  await rejects(manage(client, 'PATCH', 'other', { revision }), 404)
  await rejects(manage(client, 'POST', 'providers', { revision }), 405)
  assert.equal(state.puts.length, 0)
})

test('rejects stale revisions and concurrent saves', async () => {
  const { manage, client, state } = setup()
  const { revision } = await manage(client, 'GET')
  state.providers.hardcover.apiKey = 'rotated-elsewhere'
  await rejects(manage(client, 'PATCH', 'providers', { revision, id: 'OpenLibrary', enabled: true }), 409)
  await rejects(manage(client, 'PATCH', 'providers', { id: 'OpenLibrary', enabled: true }), 409)
  assert.equal(state.puts.length, 0)

  const fresh = (await manage(client, 'GET')).revision
  let release
  const put = client.put
  client.put = async (...args) => { await new Promise((resolve) => { release = resolve }); return put(...args) }
  const first = manage(client, 'PATCH', 'providers', { revision: fresh, id: 'OpenLibrary', enabled: true })
  while (!release) await new Promise((resolve) => setImmediate(resolve))
  await rejects(manage(client, 'PATCH', 'providers', { revision: fresh, id: 'Douban', enabled: true }), 409)
  release()
  await first
  assert.equal(state.providers.openLibrary.enabled, true)
  assert.equal(state.providers.douban.enabled, false)
  assert.equal(state.providers.hardcover.apiKey, 'rotated-elsewhere')
})

test('updates field order without touching other refresh options', async () => {
  const { manage, client, state } = setup()
  const { revision } = await manage(client, 'GET')
  const before = structuredClone(state.options)
  const view = await manage(client, 'PATCH', 'order', {
    revision, fields: { title: ['Hardcover', 'GoodReads', 'Google', 'Amazon'], cover: [], tags: ['Audible'] },
  })
  assert.equal(state.puts[0][0].name, 'QUICK_BOOK_MATCH')
  assert.deepEqual(state.options.fieldOptions.title, { p1: 'Hardcover', p2: 'GoodReads', p3: 'Google', p4: 'Amazon' })
  assert.deepEqual(state.options.fieldOptions.cover, { p1: null, p2: null, p3: null, p4: null })
  assert.deepEqual(state.options.fieldOptions.tags, { p1: 'Audible', p2: null, p3: null, p4: null })
  assert.deepEqual(state.options.fieldOptions.asin, before.fieldOptions.asin)
  for (const key of ['libraryId', 'refreshCovers', 'mergeCategories', 'reviewBeforeApply', 'replaceMode', 'enabledFields'])
    assert.deepEqual(state.options[key], before[key])
  assert.deepEqual(view.fieldOrder.title, ['Hardcover', 'GoodReads', 'Google', 'Amazon'])
  assert.equal(state.providers.amazon.cookie, secrets[0])
})

test('rejects invalid field orders', async () => {
  const { manage, client, state } = setup()
  const { revision } = await manage(client, 'GET')
  const order = (fields, extra) => manage(client, 'PATCH', 'order', { revision, fields, ...extra })
  await rejects(order({ title: ['Amazon', 'Google', 'GoodReads', 'Hardcover', 'Douban'] }), 400)
  await rejects(order({ title: ['Amazon', 'Amazon'] }), 400)
  await rejects(order({ title: ['Unknown'] }), 400)
  await rejects(order({ title: 'Amazon' }), 400)
  await rejects(order({ notAField: ['Amazon'] }), 400)
  await rejects(order({}), 400)
  await rejects(order(['Amazon']), 400)
  await rejects(order({ title: ['Amazon'] }, { replaceMode: 'REPLACE_ALL' }), 400)
  assert.equal(state.puts.length, 0)
})

const library = (manage, client, method, id, body) => manage(client, method, 'library', body, id)

test('library settings inherit defaults without exposing credentials', async () => {
  const { manage, client } = setup()
  const view = await library(manage, client, 'GET', 3)
  assert.equal(view.inherited, true)
  assert.deepEqual(view.library, { id: 3, name: 'Comics' })
  assert.deepEqual(view.settings, view.defaults)
  assert.deepEqual(view.settings.fieldOrder.title, ['GoodReads', 'Google'])
  assert.equal(view.settings.enabledFields.ranobedbId, false)
  assert.equal(view.settings.enabledFields.tags, true)
  assert.equal(view.settings.replaceMode, 'REPLACE_MISSING')
  assert.deepEqual(view.choices.replaceModes, ['REPLACE_MISSING', 'REPLACE_WHEN_PROVIDED', 'REPLACE_ALL'])
  assert.match(view.revision, /^[0-9a-f]{64}$/)
  const serialized = JSON.stringify(view)
  for (const secret of secrets) assert.ok(!serialized.includes(secret))
  const archive = await library(manage, client, 'GET', 99)
  assert.equal(archive.inherited, false)
  assert.equal(archive.settings.replaceMode, 'REPLACE_ALL')
  assert.equal(archive.settings.enabledFields.title, true)
})

test('library overrides coexist and preserve unrelated entries and unknown keys', async () => {
  const { manage, client, state } = setup()
  const comics = await library(manage, client, 'GET', 3)
  const audio = await library(manage, client, 'GET', 4)
  const before = structuredClone(state.options)
  const saved = await library(manage, client, 'PATCH', 3, {
    revision: comics.revision, fieldOrder: { title: ['Comicvine', 'Hardcover'] }, enabledFields: { description: false },
    replaceMode: 'REPLACE_WHEN_PROVIDED', refreshCovers: true,
  })
  assert.equal(saved.inherited, false)
  assert.deepEqual(saved.settings.fieldOrder.title, ['Comicvine', 'Hardcover'])
  assert.deepEqual(saved.settings.fieldOrder.cover, ['Amazon'])
  assert.equal(saved.settings.enabledFields.description, false)
  assert.equal(saved.settings.enabledFields.ranobedbId, false)
  assert.equal(saved.settings.refreshCovers, true)
  assert.equal(saved.settings.mergeCategories, true)
  assert.deepEqual(state.puts[0].map(({ name }) => name), ['LIBRARY_METADATA_REFRESH_OPTIONS'])

  await library(manage, client, 'PATCH', 4, { revision: audio.revision, fieldOrder: { title: ['Audible'] }, mergeCategories: false })
  assert.deepEqual(state.libraries.map(({ libraryId }) => libraryId), [99, 3, 4])
  assert.equal(state.libraries[0].futureKey, 'kept')
  assert.deepEqual(state.libraries[1].fieldOptions.title, { p1: 'Comicvine', p2: 'Hardcover', p3: null, p4: null })
  assert.deepEqual(state.libraries[2].fieldOptions.title, { p1: 'Audible', p2: null, p3: null, p4: null })
  assert.equal(state.libraries[2].mergeCategories, false)
  assert.notEqual(state.libraries[2].enabledFields.description, false)
  assert.deepEqual(state.options, before)

  const again = await library(manage, client, 'GET', 3)
  await library(manage, client, 'PATCH', 3, { revision: again.revision, reviewBeforeApply: true })
  assert.equal(state.libraries[1].reviewBeforeApply, true)
  assert.deepEqual(state.libraries[1].fieldOptions.title, { p1: 'Comicvine', p2: 'Hardcover', p3: null, p4: null })
  assert.equal(state.libraries.length, 3)
  const global = await manage(client, 'GET')
  assert.deepEqual(Object.keys(global).sort(), ['choices', 'fieldOrder', 'providers', 'revision'])
})

test('reset returns a library to the changing default', async () => {
  const { manage, client, state } = setup()
  let view = await library(manage, client, 'GET', 3)
  view = await library(manage, client, 'PATCH', 3, { revision: view.revision, fieldOrder: { title: ['Douban'] } })
  const other = await library(manage, client, 'GET', 4)
  await library(manage, client, 'PATCH', 4, { revision: other.revision, replaceMode: 'REPLACE_ALL' })
  view = await library(manage, client, 'GET', 3)
  view = await library(manage, client, 'DELETE', 3, { revision: view.revision })
  assert.equal(view.inherited, true)
  assert.deepEqual(state.libraries.map(({ libraryId }) => libraryId), [99, 4])

  const global = await manage(client, 'GET')
  await manage(client, 'PATCH', 'order', { revision: global.revision, fields: { title: ['Hardcover'] } })
  view = await library(manage, client, 'GET', 3)
  assert.deepEqual(view.settings.fieldOrder.title, ['Hardcover'])
  assert.equal((await library(manage, client, 'GET', 4)).settings.fieldOrder.title[0], 'GoodReads')

  const puts = state.puts.length
  const unchanged = await library(manage, client, 'DELETE', 3, { revision: view.revision })
  assert.equal(unchanged.inherited, true)
  assert.equal(state.puts.length, puts)
})

test('reset removes shadowed duplicate entries for the library', async () => {
  const { manage, client, state } = setup()
  state.libraries.push({ libraryId: 3, replaceMode: 'REPLACE_ALL' }, { libraryId: 3, replaceMode: 'REPLACE_MISSING' })
  const view = await library(manage, client, 'GET', 3)
  assert.equal(view.settings.replaceMode, 'REPLACE_ALL')
  await library(manage, client, 'DELETE', 3, { revision: view.revision })
  assert.deepEqual(state.libraries.map(({ libraryId }) => libraryId), [99])
})

test('library writes compare scoped revisions', async () => {
  const { manage, client, state } = setup()
  const comics = await library(manage, client, 'GET', 3)
  const audio = await library(manage, client, 'GET', 4)
  await library(manage, client, 'PATCH', 4, { revision: audio.revision, refreshCovers: true })
  const saved = await library(manage, client, 'PATCH', 3, { revision: comics.revision, refreshCovers: true })
  assert.equal(saved.settings.refreshCovers, true)

  await rejects(library(manage, client, 'PATCH', 4, { revision: audio.revision, refreshCovers: false }), 409)
  const inherited = await library(manage, client, 'GET', 99)
  state.libraries[0].mergeCategories = true
  await rejects(library(manage, client, 'DELETE', 99, { revision: inherited.revision }), 409)
  await rejects(library(manage, client, 'PATCH', 3, { refreshCovers: false }), 409)

  const before = await library(manage, client, 'GET', 4)
  state.libraries.splice(state.libraries.findIndex(({ libraryId }) => libraryId === 3), 1)
  const fresh = await library(manage, client, 'GET', 4)
  assert.equal(fresh.revision, before.revision)
  const defaults = await manage(client, 'GET')
  const pending = await library(manage, client, 'GET', 3)
  await manage(client, 'PATCH', 'order', { revision: defaults.revision, fields: { cover: ['Google'] } })
  await rejects(library(manage, client, 'PATCH', 3, { revision: pending.revision, refreshCovers: true }), 409)
})

test('library settings check identity, permissions and visibility', async () => {
  const manager = setup({ canManageMetadataConfig: true })
  const view = await library(manager.manage, manager.client, 'GET', 3)
  await rejects(library(manager.manage, manager.client, 'PATCH', 3, { revision: view.revision, refreshCovers: true }), 403)
  await rejects(library(manager.manage, manager.client, 'DELETE', 99, { revision: view.revision }), 403)
  manager.state.assigned = [4]
  await rejects(library(manager.manage, manager.client, 'GET', 3), 404)
  const reader = setup({})
  await rejects(library(reader.manage, reader.client, 'GET', 3), 403)
  const demo = setup({ admin: true, demoUser: true })
  await rejects(library(demo.manage, demo.client, 'GET', 3), 403)
  const other = setup()
  other.client.user = 8
  await rejects(library(other.manage, other.client, 'GET', 3), 401)

  const admin = setup()
  await rejects(library(admin.manage, admin.client, 'GET', 5), 404)
  for (const id of [undefined, 0, -1, 1.5, '3']) await rejects(library(admin.manage, admin.client, 'GET', id), 404)
  admin.client.get = async (path) => {
    if (path === 'libraries/3') return { id: 4, name: 'Wrong' }
    return setup().client.get(path)
  }
  await rejects(library(admin.manage, admin.client, 'GET', 3), 404)
  for (const state of [manager.state, reader.state, demo.state, other.state, admin.state]) assert.equal(state.puts.length, 0)
})

test('rejects invalid library changes', async () => {
  const { manage, client, state } = setup()
  const { revision } = await library(manage, client, 'GET', 3)
  const patch = (body) => library(manage, client, 'PATCH', 3, { revision, ...body })
  await rejects(patch({}), 400)
  await rejects(patch({ libraryId: 4 }), 400)
  await rejects(patch({ fieldOptions: {} }), 400)
  await rejects(patch({ replaceMode: 'REPLACE_SOME' }), 400)
  await rejects(patch({ refreshCovers: 'true' }), 400)
  await rejects(patch({ reviewBeforeApply: null }), 400)
  await rejects(patch({ enabledFields: { title: 'no' } }), 400)
  await rejects(patch({ enabledFields: { notAField: false } }), 400)
  await rejects(patch({ enabledFields: {} }), 400)
  await rejects(patch({ enabledFields: [false] }), 400)
  await rejects(patch({ fieldOrder: { title: ['Amazon', 'Amazon'] } }), 400)
  await rejects(patch({ fieldOrder: { title: ['Unknown'] } }), 400)
  await rejects(patch({ fieldOrder: { title: ['Amazon', 'Google', 'GoodReads', 'Hardcover', 'Douban'] } }), 400)
  await rejects(library(manage, client, 'POST', 3, { revision }), 405)
  await rejects(library(manage, client, 'PUT', 3, { revision }), 405)
  await rejects(library(manage, client, 'DELETE', 3), 400)
  await rejects(manage(client, 'DELETE', 'order', { revision }), 405)
  assert.equal(state.puts.length, 0)
})
