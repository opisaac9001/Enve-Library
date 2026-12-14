import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import test from 'node:test'
import { fixture, managedEdition, password } from './standalone-fixture.mjs'

const root = 'books/series'
const admin = { username: 'owner', password }
const origin = 'https://library.example'

async function setup(t) {
  const f = await fixture(t)
  const start = () => f.start(admin, undefined, { origin })
  await start()
  const token = await f.login(admin.username)
  const post = (path, body, status = 201, as = token) => f.api(path, { method: 'POST', token: as, body, status })
  const patch = (id, body) => f.api('books/' + id + '/metadata', { token, method: 'PATCH', body })
  async function add(title, seriesNumber, library = 1, bytes) {
    const id = await managedEdition(f.url(), token, title + (bytes ? '.mp3' : '.pdf'),
      bytes ?? Buffer.from('%PDF-1.5\n' + title + '\n%%EOF'), library)
    await patch(id, { title, seriesName: 'Harbor', seriesNumber, seriesTotal: 4 })
    return id
  }
  const list = (query = '', as = token) => f.api(root + '?' + query, { token: as })
  const detail = (query = '', as = token, status = 200) =>
    f.api(root + '/volumes?series=Harbor' + query, { token: as, status })
  const assign = (page, bookIds, label, query = '', status = 200, as) =>
    post(root + '/assign?series=Harbor' + query, { bookIds, label, revision: page.revision }, status, as)
  return { ...f, start, token, post, patch, add, list, detail, assign }
}

test('unrelated series keep separate volumes, totals and gaps without changing the credited series name', async t => {
  const { add, api, token, patch, list, detail, assign, stop, start } = await setup(t)
  assert.ok((await api('enve')).features.includes('series-labels-v1'))
  assert.ok((await api('enve/endpoints')).routes.POST.includes(root + '/assign'))
  const first = await add('Tides', 1)
  await add('Storms', 3)
  const second = await add('Rivers', 2)
  const other = await add('Rivers Illustrated', 2)
  await patch(other, { seriesTotal: 5 })
  const all = await detail()
  assert.equal(all.summary.uncertain, true)
  assert.equal(all.items[1].editions.length, 2)
  assert.equal(all.canAssign, true)
  const result = await assign(all, [second, other], ' Inland  waters ')
  assert.deepEqual(result, { name: 'Harbor', label: 'Inland waters', updated: 2 })
  assert.deepEqual((await list('gaps=1')).items.map(row => row.label), [undefined])
  assert.deepEqual((await detail()).summary.missing, [2, 4])
  assert.equal((await detail()).summary.coverId, first)
  assert.equal((await list('search=INLAND')).items[0].uncertain, true)
  await patch(other, { title: 'Illustrated Rivers', seriesTotal: 4 })
  await stop()
  await start()
  const query = '&label=inland+waters'
  const split = await detail(query)
  assert.deepEqual(split.summary.missing, [1, 3, 4])
  assert.equal(split.summary.owned, 1)
  assert.equal(split.items[1].editions[0].title, 'Illustrated Rivers')
  assert.equal((await api('books/' + other, { token })).seriesName, 'Harbor')
  await patch(other, { seriesName: 'Elsewhere' })
  assert.equal((await detail(query)).summary.bookCount, 1)
  await patch(other, { seriesName: 'Harbor' })
  assert.equal((await detail()).summary.bookCount, 3)
  await assign(await detail(query), [second], '', query)
  assert.equal((await list()).items.length, 1)
  await detail(query, token, 404)
})

test('assignment binds the reviewed page and scope, rejects stale previews and keeps private labels out of scoped reads', async t => {
  const { add, post, detail, list, assign, patch, login } = await setup(t)
  const other = (await post('enve/admin/libraries', { name: 'Private' })).id
  const item = await add('Onshore', 1)
  const hidden = await add('Offshore', 3, other)
  const query = '&library=1&format=PDF'
  const page = await detail(query)
  await assign(page, [item], 'East', '', 409)
  await assign(page, [item, hidden], 'East', query, 400)
  await assign(page, [item, item], 'East', query, 400)
  await assign(page, [item], 'Label\n', query, 400)
  await assign(page, [item], 'x'.repeat(61), query, 400)
  await patch(item, { title: 'Harbor Lights' })
  await assign(page, [item], 'East', query, 409)
  await assign(await detail(), [hidden], 'Private group')
  const { token } = await post('enve/api-keys', { label: 'Browse', password, libraryId: 1, days: 1 })
  await post('enve/admin/accounts', { username: 'reader', password, email: 'reader@example.invalid',
    permissions: { canEditMetadata: true }, libraryIds: [1] })
  for (const as of [token, await login('reader')]) {
    const visible = await detail('', as)
    assert.equal(visible.revision, undefined)
    assert.equal(visible.canAssign, undefined)
    assert.equal(visible.summary.bookCount, 1)
    assert.equal((await list('search=Private', as)).items.length, 0)
    await detail('&label=Private+group', as, 404)
    await assign(await detail(), [item], 'East', '', 403, as)
  }
  assert.equal((await detail()).summary.bookCount, 1)
  await detail('&label=a&label=b', undefined, 400)
})

test('page boundaries count split series independently and restrict moves to displayed editions', async t => {
  const { add, patch, detail, list, assign } = await setup(t)
  const ids = []
  for (let i = 1; i <= 9; i++) ids.push(await add('Volume ' + i, i))
  await patch(ids[8], { seriesNumber: 30, seriesTotal: 30 })
  await assign(await detail(), [ids[8]], 'End', '', 400)
  await assign(await detail('&page=1'), [ids[8]], 'End', '&page=1')
  for (const id of ids.slice(0, 7)) await assign(await detail(), [id], 'Group ' + id)
  const first = await list()
  const last = await list('page=1')
  assert.equal(first.hasMore, true)
  assert.equal(last.hasMore, false)
  assert.equal(first.items.length, 8)
  assert.equal(last.items.length, 1)
  assert.equal(new Set([...first.items, ...last.items].map(item => item.coverId)).size, 9)
})

test('series audio shares recheck membership on XML and enclosure reads after separation and restart',
  { skip: spawnSync('ffmpeg', ['-version']).status !== 0 }, async t => {
    const { add, post, detail, assign, stop, start, url } = await setup(t)
    const audio = frequency => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i',
      'sine=frequency=' + frequency + ':duration=1', '-f', 'mp3', 'pipe:1'])
    const left = await add('Left', 1, 1, audio(440))
    const right = await add('Right', 1, 1, audio(660))
    const share = seriesLabel => post('enve/admin/hosted-feeds', { kind: 'series', libraryId: 1, series: 'Harbor',
      seriesLabel, title: 'Radio', lifetimeDays: 1, password })
    const read = href => fetch(new URL(new URL(href).pathname, url()))
    const xml = async feed => (await read(feed.url)).text()
    const base = await share()
    const before = await xml(base)
    const enclosure = before.match(new RegExp('enclosure url="([^"]+/audio/' + right + '/[^"]+)"'))[1]
    assert.equal((await read(enclosure)).status, 200)
    await assign(await detail(), [right], 'West')
    assert.equal((await read(enclosure)).status, 404)
    const west = await share('West')
    await stop()
    await start()
    assert.match(await xml(base), new RegExp('/audio/' + left + '/'))
    assert.doesNotMatch(await xml(base), /Right/)
    assert.match(await xml(west), /Right/)
    assert.doesNotMatch(await xml(west), /Left/)
    const newLink = (await xml(west)).match(/enclosure url="([^"]+)"/)[1]
    await assign(await detail('&label=West'), [right], '', '&label=West')
    assert.equal((await read(newLink)).status, 404)
    assert.match(await xml(base), /Right/)
  })

test('an exact series shelf follows reassignments while name-only searches still include every group', async t => {
  const { add, post, list, detail, assign, api, token, patch, query } = await setup(t)
  const other = (await post('enve/admin/libraries', { name: 'Foreign editions' })).id
  const one = await add('Harbor One', 1)
  const two = await add('Harbor Two', 2)
  const three = await add('Harbor Three', 3, other)
  await patch(one, { tags: ['West'] })
  await patch(two, { tags: ['East'] })
  await assign(await detail(), [one, three], 'West')
  const facets = { series: 'Harbor' }
  const rules = { facets, seriesGroup: { label: 'West', libraryId: 1 }, format: 'PDF' }
  const shelf = await post('smart-scopes', { name: 'West coast', rules }, 200)
  const browse = async () => (await post('smart-scopes/' + shelf.id + '/books/query', { groupEditions: true }, 200)).items
  assert.deepEqual((await browse()).map(item => item.id), [one])
  assert.equal((await query(token, { facets })).total, 3)
  const preview = await post('enve/catalog-export/preview', { source: { kind: 'all' }, filters: rules,
    format: 'json', columns: ['title'] }, 200)
  assert.equal(preview.rows, 1)
  assert.equal((await query(token, { facets, seriesGroup: { label: '' } })).total, 1)
  const { items } = await api('books/facets/tag?series=Harbor&seriesLabel=West&seriesLibrary=1', { token })
  assert.deepEqual(items, [{ name: 'West', bookCount: 1 }])
  const key = (await post('enve/api-keys', { password, label: 'Library', libraryId: 1, days: 1 })).token
  assert.equal((await query(key, { facets, seriesGroup: { label: 'West' } })).total, 1)
  await assign(await detail(), [two], 'WEST')
  assert.equal((await list()).items.length, 1)
  assert.deepEqual((await browse()).map(item => item.id), [one, two])
  await assign(await detail('&label=West'), [one], '', '&label=West')
  assert.deepEqual((await browse()).map(item => item.id), [two])
  for (const filter of [{ seriesGroup: { label: 'West' } }, { facets, seriesGroup: {} },
    { facets, seriesGroup: { label: '', libraryId: 0 } }, { facets, seriesGroup: { label: '', any: true } }])
    await post('books/query', filter, 400)
})
