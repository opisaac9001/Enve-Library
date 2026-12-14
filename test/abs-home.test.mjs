import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import test from 'node:test'
import { fixture, managedEdition, password } from './standalone-fixture.mjs'

const audio = { skip: spawnSync('ffmpeg', ['-version']).status !== 0 }
const order = ['continue-listening', 'continue-reading', 'continue-series', 'recently-added',
  'recent-series', 'discover', 'listen-again', 'read-again']
const ids = list => list.map(entry => entry.id)
const sorted = list => [...list].sort()
let frequency = 200

async function setup(t) {
  const f = await fixture(t)
  await f.start({ username: 'owner', password, absClients: true })
  const token = await f.login('owner')
  const vault = (await f.api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Private' }, status: 201 })).id
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1],
  } })
  async function call(path, { access, body, method = body ? 'POST' : 'GET', status = 200 } = {}) {
    const res = await fetch(new URL(path, f.url()), {
      method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json',
        ...(access && { Authorization: 'Bearer ' + access }) },
    })
    assert.equal(res.status, status, method + ' ' + path + ' returned ' + res.status + ' instead of ' + status)
    return status === 200 ? res.json() : undefined
  }
  const login = async username => (await call('/login', { body: { username, password } })).user.accessToken
  async function add(title, metadata = {}, { library = 1, pdf = false } = {}) {
    const bytes = pdf ? Buffer.from('%PDF-1.5\n' + title + '\n%%EOF')
      : execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=4:frequency=' + (frequency += 37),
        '-f', 'mp3', 'pipe:1'])
    const id = await managedEdition(f.url(), token, title + (pdf ? '.pdf' : '.mp3'), bytes, library)
    await f.api('books/' + id + '/metadata', { token, method: 'PATCH', body: { title, authors: ['Mara Quill'], ...metadata } })
    return String(id)
  }
  return { f, token, vault, call, login, add }
}

test('Audiobookshelf personalized shelves follow account progress with item and series resume controls', audio, async t => {
  const { f, token, vault, call, login, add } = await setup(t)
  const coast = n => ({ seriesName: 'Coast', seriesNumber: n })
  const ridge = n => ({ seriesName: 'Ridge', seriesNumber: n })
  const coast3 = await add('Coast Three', coast(3))
  const coast1 = await add('Coast One', coast(1))
  const coastPdf = await add('Coast Interlude', coast(1.5), { pdf: true })
  const coast2 = await add('Coast Two', coast(2))
  const ridge1 = await add('Ridge One', ridge(1))
  const ridge2 = await add('Ridge Two', ridge(2))
  const harbor = await add('Harbor')
  const lantern = await add('Lantern')
  const echo = await add('Echo')
  const atlas = await add('Atlas', {}, { pdf: true })
  const codex = await add('Codex', {}, { pdf: true })
  const fresh = await add('Fresh', {}, { pdf: true })
  const vault1 = await add('Vault One', { seriesName: 'Vault', seriesNumber: 1 }, { library: vault })
  const vault2 = await add('Vault Two', { seriesName: 'Vault', seriesNumber: 2 }, { library: vault })
  const secret = await add('Secret', {}, { library: vault })

  const owner = await login('owner')
  const reader = await login('reader')
  const patch = (id, body, access = owner) => call('/api/me/progress/' + id, { access, method: 'PATCH', body })
  await patch(coast1, { isFinished: true })
  await patch(ridge1, { isFinished: true })
  await patch(echo, { isFinished: true })
  await patch(harbor, { currentTime: 0 })
  await patch(vault1, { isFinished: true })
  await patch(secret, { currentTime: 1.5 })
  await patch(ridge2, { currentTime: 1 })
  await patch(lantern, { currentTime: 2.25 })
  const fileOf = async id => (await f.api('books/' + id, { token })).files[0].id
  await f.api('reading-progress', { token, method: 'PUT', body: { writes: [
    { kind: 'text', editedAt: new Date().toISOString(), fileId: await fileOf(atlas), percentage: 25, text: { page: 3 } },
  ] } })
  await f.api('books/' + codex + '/status', { token, method: 'PATCH', body: { status: 'read' }, status: 204 })

  const seriesId = async (name, library = 1) =>
    (await call('/api/libraries/' + library + '/series', { access: owner })).results.find(row => row.name === name).id
  const coastId = await seriesId('Coast')
  const ridgeId = await seriesId('Ridge')
  const vaultId = await seriesId('Vault', vault)

  const home = async (access = owner, library = 1, query = '') => {
    const shelves = await call('/api/libraries/' + library + '/personalized' + query, { access })
    assert.ok(Array.isArray(shelves))
    const known = shelves.map(shelf => shelf.id).filter(id => order.includes(id))
    assert.deepEqual(known, [...known].sort((a, b) => order.indexOf(a) - order.indexOf(b)))
    for (const shelf of shelves) {
      assert.ok(shelf.entities.length > 0, shelf.id + ' is empty')
      assert.equal(typeof shelf.label, 'string')
      assert.equal(typeof shelf.labelStringKey, 'string')
    }
    return Object.fromEntries(shelves.map(shelf => [shelf.id, shelf]))
  }
  const shelf = (shelves, id) => shelves[id] ? ids(shelves[id].entities) : []
  const library1 = [coast1, coast2, coast3, coastPdf, ridge1, ridge2, harbor, lantern, echo, atlas, codex, fresh]

  const shelves = await home()
  assert.deepEqual(shelf(shelves, 'continue-listening'), [lantern, ridge2])
  assert.equal(shelves['continue-listening'].type, 'book')
  assert.deepEqual(shelf(shelves, 'continue-reading'), [atlas])
  assert.deepEqual(shelf(shelves, 'continue-series'), [coast2])
  assert.deepEqual(sorted(shelf(shelves, 'listen-again')), sorted([coast1, ridge1, echo]))
  assert.deepEqual(shelf(shelves, 'read-again'), [codex])
  assert.equal(shelves['recent-series'].type, 'series')
  assert.deepEqual(sorted(shelf(shelves, 'recent-series')), sorted([coastId, ridgeId]))
  const discover = shelf(shelves, 'discover')
  assert.ok(discover.length > 0)
  for (const id of discover) assert.ok([coast2, coast3, coastPdf, fresh, harbor].includes(id), id + ' is not undiscovered')
  const authors = (await call('/api/libraries/1/authors', { access: owner })).authors
  assert.deepEqual(shelf(shelves, 'newest-authors'), ids(authors))
  for (const entries of Object.values(shelves)) {
    if (entries.type === 'authors') continue
    for (const id of ids(entries.entities)) assert.ok([...library1, coastId, ridgeId].includes(id), id + ' leaked')
  }
  for (const entries of Object.values(await home(owner, 1, '?limit=1'))) {
    assert.equal(entries.entities.length, 1, entries.id + ' ignored the limit')
  }

  const privateShelves = await home(owner, vault)
  assert.deepEqual(shelf(privateShelves, 'continue-listening'), [secret])
  assert.deepEqual(shelf(privateShelves, 'continue-series'), [vault2])
  assert.deepEqual(shelf(privateShelves, 'listen-again'), [vault1])

  const fresher = await home(reader)
  for (const id of ['continue-listening', 'continue-reading', 'continue-series', 'listen-again', 'read-again']) {
    assert.equal(fresher[id], undefined, id + ' leaked another account’s progress')
  }
  assert.ok(fresher.discover.entities.length > 0)
  for (const id of shelf(fresher, 'discover')) assert.ok(library1.includes(id))
  await call('/api/libraries/' + vault + '/personalized', { access: reader, status: 404 })
  await call('/api/libraries/1/personalized', { status: 401 })

  const progressOf = (user, id) => user.mediaProgress.find(entry => entry.libraryItemId === id)
  const remove = (id, access = owner, status = 200) =>
    call('/api/me/progress/' + id + '/remove-from-continue-listening', { access, status })
  const hidden = await remove(lantern)
  assert.equal(hidden.username, 'owner')
  assert.deepEqual(hidden.seriesHideFromContinueListening, [])
  assert.equal(progressOf(hidden, lantern).hideFromContinueListening, true)
  assert.equal(progressOf(hidden, lantern).currentTime, 2.25)
  assert.equal(progressOf(hidden, ridge2).hideFromContinueListening, false)
  assert.deepEqual(await remove(lantern), hidden)
  assert.deepEqual(await call('/api/me', { access: owner }), hidden)
  const stored = await call('/api/me/progress/' + lantern, { access: owner })
  assert.equal(stored.hideFromContinueListening, true)
  assert.equal(stored.currentTime, 2.25)
  assert.equal(stored.isFinished, false)
  let current = await home()
  assert.deepEqual(shelf(current, 'continue-listening'), [ridge2])
  assert.deepEqual(shelf(current, 'continue-series'), [coast2])
  assert.equal(progressOf(await call('/api/me', { access: reader }), lantern), undefined)

  await remove(lantern, reader, 404)
  await remove(coast3, owner, 404)
  assert.equal(progressOf(await remove(atlas), atlas).hideFromContinueListening, true)
  assert.equal((await home())['continue-reading'], undefined)
  await call('/api/me/progress/' + atlas, { access: owner, method: 'PATCH', body: { hideFromContinueListening: false } })
  await remove(secret, reader, 404)
  await remove('999999', owner, 404)
  await call('/api/me/progress/abc/remove-from-continue-listening', { access: owner, status: 404 })
  await remove(lantern, null, 401)

  const toggle = (action, id, access = owner, status = 200) =>
    call('/api/me/series/' + id + '/' + action + '-continue-listening', { access, status })
  const off = await toggle('remove-from', coastId)
  assert.equal(off.username, 'owner')
  assert.deepEqual(off.seriesHideFromContinueListening, [coastId])
  assert.equal(progressOf(off, lantern).hideFromContinueListening, true)
  assert.deepEqual((await toggle('remove-from', coastId)).seriesHideFromContinueListening, [coastId])
  current = await home()
  assert.equal(current['continue-series'], undefined)
  assert.deepEqual(shelf(current, 'continue-listening'), [ridge2])
  assert.deepEqual(sorted(shelf(current, 'listen-again')), sorted([coast1, ridge1, echo]))
  assert.ok(shelf(current, 'recent-series').includes(coastId))
  assert.deepEqual(shelf(current, 'continue-reading'), [atlas])
  assert.deepEqual((await call('/api/me', { access: reader })).seriesHideFromContinueListening, [])
  await toggle('remove-from', vaultId, reader, 404)
  await toggle('readd-to', vaultId, reader, 404)
  await toggle('remove-from', 'f'.repeat(64), owner, 404)
  await toggle('readd-to', 'f'.repeat(64), owner, 404)
  await call('/api/me/series/Coast/remove-from-continue-listening', { access: owner, status: 404 })
  await toggle('remove-from', coastId, null, 401)
  assert.deepEqual(shelf(await home(owner, vault), 'continue-series'), [vault2])

  await f.stop()
  await f.start({ absClients: true })
  const restarted = await call('/api/me', { access: owner })
  assert.deepEqual(restarted.seriesHideFromContinueListening, [coastId])
  assert.equal(progressOf(restarted, lantern).hideFromContinueListening, true)
  assert.equal(progressOf(restarted, lantern).currentTime, 2.25)
  current = await home()
  assert.deepEqual(shelf(current, 'continue-listening'), [ridge2])
  assert.equal(current['continue-series'], undefined)

  const on = await toggle('readd-to', coastId)
  assert.deepEqual(on.seriesHideFromContinueListening, [])
  assert.deepEqual((await toggle('readd-to', coastId)).seriesHideFromContinueListening, [])
  assert.deepEqual(shelf(await home(), 'continue-series'), [coast2])
  assert.equal(progressOf(on, lantern).hideFromContinueListening, true)

  await patch(lantern, { currentTime: 2.25 })
  assert.equal((await call('/api/me/progress/' + lantern, { access: owner })).hideFromContinueListening, true)
  assert.deepEqual(shelf(await home(), 'continue-listening'), [ridge2])
  await patch(lantern, { currentTime: 3 })
  const resumed = await call('/api/me/progress/' + lantern, { access: owner })
  assert.equal(resumed.hideFromContinueListening, false)
  assert.equal(resumed.currentTime, 3)
  assert.deepEqual(shelf(await home(), 'continue-listening'), [lantern, ridge2])

  await patch(coast2, { currentTime: 1 })
  current = await home()
  assert.equal(current['continue-series'], undefined)
  assert.deepEqual(shelf(current, 'continue-listening'), [coast2, lantern, ridge2])
})

test('native playback and client visibility share the same recording without changing its position', audio, async t => {
  const { f, token, call, login, add } = await setup(t)
  const id = await add('Crossings')
  const access = await login('owner')
  const key = '/api/me/progress/' + id
  const patch = body => call(key, { access, method: 'PATCH', body })
  const root = 'audiobooks/' + id + '/'
  const state = () => f.api(root + 'playback-state', { token })
  await patch({ currentTime: 1.75 })
  const prior = await state()
  assert.equal((await patch({ hideFromContinueListening: true })).hideFromContinueListening, true)
  assert.deepEqual(await state(), prior)
  const active = await call('/api/me/items-in-progress', { access })
  assert.equal(active.libraryItems[0].userMediaProgress.hideFromContinueListening, true)
  assert.equal((await patch({ hideFromContinueListening: false })).currentTime, 1.75)
  assert.deepEqual(await state(), prior)
  await call(key + '/remove-from-continue-listening', { access })
  const manifest = await f.api(root + 'manifest', { token })
  await f.api(root + 'playback-state', { token, method: 'PUT', body: {
    assetId: manifest.assets[0].assetId, positionMs: 2200, baseRevision: prior.revision,
    manifestRevision: manifest.revision, operationId: crypto.randomUUID(), capturedAt: new Date().toISOString(),
  } })
  const current = await call(key, { access })
  assert.equal(current.currentTime, 2.2)
  assert.equal(current.hideFromContinueListening, false)
  const home = await call('/api/libraries/1/personalized', { access })
  assert.deepEqual(ids(home.find(s => s.id === 'continue-listening').entities), [id])
})

test('reading a volume suggests the next ebook and keeps the audio edition separate', audio, async t => {
  const { f, token, call, login, add } = await setup(t)
  const access = await login('owner')
  const volume = seriesNumber => ({ seriesName: 'Bay', seriesNumber })
  const first = await add('First', volume(1), { pdf: true })
  await add('Narrated', volume(1))
  const next = await add('Second', volume(2), { pdf: true })
  const write = (fileId, percentage) => f.api('reading-progress', { token, method: 'PUT', body: { writes: [
    { kind: 'text', editedAt: new Date().toISOString(), fileId: +fileId, percentage, text: { page: 5 } },
  ] } })
  await write(first, 100)
  const home = () => call('/api/libraries/1/personalized', { access })
  const shelves = await home()
  assert.deepEqual(ids(shelves.find(s => s.id === 'continue-series').entities), [next])
  assert.deepEqual(ids(shelves.find(s => s.id === 'read-again').entities), [first])
  assert.equal(shelves.some(s => s.id === 'continue-reading'), false)
  await write(next, 10)
  assert.equal((await home()).some(s => s.id === 'continue-series'), false)
})
