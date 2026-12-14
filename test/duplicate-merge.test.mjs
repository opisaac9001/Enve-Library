import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fixture, managedEdition, password } from './standalone-fixture.mjs'

const base = 'enve/duplicates/'
const admin = { username: 'admin', password }
const pdf = name => Buffer.from('%PDF-1.5\n' + name + '\n%%EOF')
const sameWork = { title: 'Two Lakes', authors: ['Avery Lane'] }

async function pair(t, { scanned, separate } = {}) {
  const f = await fixture(t)
  const options = scanned ? { ...admin, folders: f.folders } : admin
  await f.start(options)
  const token = await f.login('admin')
  const api = (path, body, status = 200, as = token) =>
    f.api(path, { token: as, method: body ? 'POST' : 'GET', status, body })
  const patch = (id, body) => f.api('books/' + id + '/metadata', { token, method: 'PATCH', body })
  const book = id => api('books/' + id)
  const library = separate ? (await api('enve/admin/libraries', { name: 'Other' }, 201)).id : 1
  let mainId
  if (scanned) {
    await writeFile(join(f.media, 'First.pdf'), pdf('First'))
    await f.rescan(token)
    mainId = (await f.query(token)).items[0].id
  } else mainId = await managedEdition(f.url(), token, 'First.pdf', pdf('First'))
  const source = await managedEdition(f.url(), token, 'Second.pdf', pdf('Second'), library)
  await patch(mainId, { ...sameWork, tags: ['Nature', 'Reader'], subtitle: 'A journey' })
  await patch(source, { ...sameWork, tags: ['nature', 'Lakes'], genres: ['Travel'], description: 'On the water.',
    subtitle: 'Another subtitle', publisher: 'Coastal' })
  const lock = async fields => patch(mainId, { locks: { revision: (await book(mainId)).metadataLocks.revision, fields } })
  const scan = async (as = token, mode = 'balanced') => {
    const result = await api(base + 'scan', { mode, query: '' }, 200, as)
    const path = base + result.scan + '/review'
    const request = (action, fields = {}, status = 200) => api(path, { action, ids: [source, mainId], ...fields }, status, as)
    return { result, request,
      preview: (status = 200) => request('metadata-preview', { mainId }, status),
      apply: (plan, fields, status) => request('metadata-apply', { mainId, revision: plan.revision, fields }, status) }
  }
  const account = async (username, permissions) => {
    const row = await api('enve/admin/accounts', { username, email: username + '@example.invalid', password,
      permissions, libraryIds: [1] }, 201)
    return { ...row, token: await f.login(username) }
  }
  const history = async (as = token) => (await api(base + 'merges', undefined, 200, as)).items
  const undo = (item, status, as) => api(base + 'merges/undo', { id: item.id, revision: item.revision }, status, as)
  return { f, token, api, account, scan, book, patch, mainId, source, history, undo, lock, options }
}

test('duplicate merge previews selected descriptive fields, preserves both files and reverses after restart', async t => {
  const { f, token, api, scan, book, mainId, source, history, undo, options } = await pair(t, { scanned: true })
  assert.ok((await api('enve')).features.includes('duplicate-metadata-merge-v1'))
  const { routes } = await api('enve/endpoints')
  for (const path of ['libraries', '{scan}', 'merges']) assert.ok(routes.GET.includes(base + path))
  for (const path of ['scan', '{scan}/review', 'merges/undo']) assert.ok(routes.POST.includes(base + path))
  assert.ok((await api(base + 'libraries')).canMergeMetadata)
  const before = await book(mainId)
  const donor = await book(source)
  const { request, preview, apply } = await scan()
  assert.ok((await request('review')).canMergeMetadata)
  const plan = await preview()
  assert.equal(plan.source.id, source)
  assert.equal(plan.target.id, mainId)
  assert.deepEqual(plan.fields.map(row => row.key), ['description', 'categories', 'tags'])
  assert.deepEqual(plan.fields[2].after, ['Nature', 'Reader', 'Lakes'])
  assert.deepEqual(await history(), [])
  await apply(plan, ['tags', 'publisher'], 400)
  await apply(plan, ['tags', 'tags'], 400)
  await apply(plan, [], 400)
  await request('metadata-apply', { revision: plan.revision, mainId: source, fields: ['tags'] }, 409)
  assert.deepEqual((await book(mainId)).tags, before.tags)
  const merged = await apply(plan, ['tags', 'description'])
  assert.equal(merged.fields.length, 2)
  await apply(plan, ['tags'], 404)
  await f.rescan(token)
  const updated = await book(mainId)
  assert.deepEqual(updated.tags, ['Nature', 'Reader', 'Lakes'])
  assert.deepEqual(updated.genres, [])
  assert.equal(updated.description, donor.description)
  assert.equal(updated.subtitle, before.subtitle)
  assert.deepEqual(updated.files, before.files)
  assert.deepEqual(await book(source), donor)
  assert.deepEqual(await readFile(join(f.media, 'First.pdf')), pdf('First'))
  await f.stop()
  await f.start(options)
  assert.deepEqual(await history(), [merged])
  assert.ok((await undo(merged)).fields.every(row => row.status === 'undone'))
  assert.deepEqual(await book(mainId), before)
  await undo(merged, 409)
})

test('duplicate merge rechecks both records, protects edits even if reverted and respects locks on undo', async t => {
  const { scan, patch, source, mainId, book, history, undo, lock } = await pair(t)
  const { preview, apply } = await scan()
  const plan = await preview()
  await patch(source, { description: 'Revised copy.' })
  await apply(plan, ['description'], 409)
  const newPlan = await preview()
  await lock({ tags: true })
  await apply(newPlan, ['description'], 409)
  const limited = await preview()
  assert.equal(limited.fields.find(field => field.key === 'tags').status, 'locked')
  await apply(limited, ['description', 'tags'], 400)
  await lock({ tags: false })
  const merged = await apply(await preview(), ['description', 'categories', 'tags'])
  await patch(mainId, { description: 'My edit.' })
  await patch(mainId, { description: 'Revised copy.' })
  await lock({ categories: true })
  await undo(merged, 409)
  const [latest] = await history()
  assert.deepEqual(latest.fields.map(row => row.status), ['changed', 'locked', 'ready'])
  const partial = await undo(latest)
  assert.deepEqual(partial.fields.map(row => row.status), ['changed', 'locked', 'undone'])
  await lock({ categories: false })
  await undo((await history())[0])
  const current = await book(mainId)
  assert.equal(current.description, 'Revised copy.')
  assert.deepEqual(current.tags, ['Nature', 'Reader'])
  assert.deepEqual(current.genres, [])
})

test('duplicate merges require an active editor and same-library match with no conflicting edition evidence', async t => {
  const { account, scan, api, f, patch, mainId, token, history, undo } = await pair(t)
  const manager = await account('manager', { canManageLibrary: true })
  const editor = await account('editor', { canEditMetadata: true })
  await api(base + 'merges', undefined, 403, manager.token)
  await (await scan(manager.token)).preview(403)
  const { preview, apply, request } = await scan(editor.token)
  const plan = await preview()
  await request('dismiss')
  await apply(plan, ['tags'], 409)
  await request('restore')
  const merged = await apply(plan, ['tags'])
  assert.deepEqual(await history(), [])
  await undo(merged, 404)
  const other = await api('enve/admin/libraries', { name: 'Elsewhere' }, 201)
  await f.api('enve/admin/accounts/' + editor.id, { token, method: 'PATCH',
    body: { revision: editor.revision, libraryIds: [other.id] } })
  assert.deepEqual(await history(editor.token), [])
  await undo(merged, 404, editor.token)
  await patch(mainId, { publisher: 'Another' })
  const different = await scan()
  assert.equal(different.result.counts.editions, 1)
  await different.preview(409)
  const crossLibrary = await pair(t, { separate: true })
  await (await crossLibrary.scan()).preview(409)
})

test('merging and undo keep reader positions, private ratings, collections and file links independent', async t => {
  const { f, api, mainId, source, account, history, undo, scan } = await pair(t)
  const reader = await account('reader', { canDownload: true })
  const other = await account('other', { canDownload: true })
  const shelf = await api('collections', { name: 'Reader picks' }, 201, reader.token)
  await f.api('collections/' + shelf.id + '/books/' + source, { token: reader.token, method: 'PUT', body: {} })
  for (const [user, id, page, rating] of [[reader, mainId, 7, 4.5], [reader, source, 12, 3], [other, mainId, 5, 1]]) {
    const { files } = await f.api('books/' + id, { token: user.token })
    await f.api('reading-progress', { token: user.token, method: 'PUT', body: { writes: [
      { kind: 'text', editedAt: new Date().toISOString(), fileId: files[0].id, percentage: page, text: { page } },
    ] } })
    await f.api('books/' + id + '/personal-rating', { token: user.token, method: 'PATCH', status: 204, body: { rating } })
  }
  const checkPersonal = async () => {
    for (const [user, expected] of [[reader, [[mainId, 7, 4.5], [source, 12, 3]]], [other, [[mainId, 5, 1]]]]) {
      const books = (await f.query(user.token)).items
      assert.equal(books.length, 2)
      for (const [id, page, rating] of expected) {
        assert.equal(books.find(row => row.id === id).rating, rating)
        const [progress] = (await f.api('reading-progress?bookId=' + id, { token: user.token })).items
        assert.equal(progress.text.page, page)
      }
    }
    assert.equal((await f.api('reading-progress?bookId=' + source, { token: other.token })).items[0].percentage, 0)
    assert.deepEqual((await f.query(reader.token, { shelf: shelf.id })).items.map(row => row.id), [source])
    assert.deepEqual(await f.api('collections', { token: other.token }), [])
    for (const [id, name] of [[mainId, 'First'], [source, 'Second']]) {
      const data = await fetch(f.url() + 'books/files/' + id + '/download', { headers: { Authorization: 'Bearer ' + reader.token } })
      assert.deepEqual(Buffer.from(await data.arrayBuffer()), pdf(name))
    }
  }
  await checkPersonal()
  const { preview, apply } = await scan()
  const result = await apply(await preview(), ['tags', 'description'])
  assert.doesNotMatch(JSON.stringify(await history()), /Reader picks|rating|progress|percentage/)
  await checkPersonal()
  await undo(result)
  await checkPersonal()
})

test('concurrent commits claim the same duplicate preview only once', async t => {
  const { api, f, scan, source, mainId, token, history } = await pair(t)
  const { result, preview } = await scan()
  const { revision } = await preview()
  const send = () => fetch(f.url() + base + result.scan + '/review', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ action: 'metadata-apply', ids: [source, mainId], mainId, revision, fields: ['tags'] }) })
  const replies = await Promise.all([send(), send()])
  assert.equal(replies.filter(reply => reply.ok).length, 1)
  assert.ok([404, 409].includes(replies.find(reply => !reply.ok).status))
  for (const reply of replies) await reply.body.cancel()
  assert.equal((await history()).length, 1)
  await api(base + 'merges?page=-1', undefined, 400)
})

test('merge history pages newest first and clamps the last page', async t => {
  const { api, scan, undo } = await pair(t)
  const ids = []
  for (let i = 0; i < 11; i++) {
    const { preview, apply } = await scan()
    const item = await apply(await preview(), ['tags'])
    ids.unshift(item.id)
    await undo(item)
  }
  const first = await api(base + 'merges')
  assert.equal(first.total, 11)
  assert.equal(first.pages, 2)
  assert.deepEqual(first.items.map(row => row.id), ids.slice(0, 10))
  const last = await api(base + 'merges?page=99')
  assert.equal(last.page, 1)
  assert.deepEqual(last.items.map(row => row.id), ids.slice(10))
  assert.equal(last.items[0].fields[0].status, 'undone')
  await api(base + 'merges?page=-1', undefined, 400)
})
