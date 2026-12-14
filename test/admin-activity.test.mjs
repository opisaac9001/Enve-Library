import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { adminActivity } from '../lib/admin-activity.mjs'
import { epub, fixture, managedEdition, password } from './standalone-fixture.mjs'

const route = 'enve/admin/activity'
const categories = ['sign-in', 'accounts', 'libraries', 'backups', 'access', 'settings']
const secrets = {
  ghost: 'wandering-ghost-visitor',
  absGhost: 'harbor-lamp-stranger',
  wrong: 'Plainly wrong passphrase guess',
  email: 'quiet-lantern@example.invalid',
  edited: 'renamed-lantern@example.invalid',
  library: 'Saltmarsh Private Stacks',
  bulk: 'Driftwood Vault',
}

async function setup(t) {
  const f = await fixture(t)
  const options = { username: 'steward', password, absClients: true }
  await f.start(options)
  const raw = (path, { token, method = 'GET', body } = {}) => fetch(new URL(path, f.url()), {
    method, body: body && JSON.stringify(body),
    headers: { ...(body && { 'Content-Type': 'application/json' }), ...(token && { Authorization: 'Bearer ' + token }) },
  })
  const activity = (token, params = {}, status = 200) =>
    f.api(route + (Object.keys(params).length ? '?' + new URLSearchParams(params) : ''), { token, status })
  async function all(token, params = {}) {
    const items = []
    let before
    for (let page = 0; page < 200; page++) {
      const result = await activity(token, { ...params, limit: 7, ...(before && { before }) })
      items.push(...result.items)
      if (result.nextBefore === null) return items
      before = result.nextBefore
    }
    assert.fail('Activity pagination did not finish')
  }
  return { f, options, raw, activity, all }
}

function shape(result) {
  assert.deepEqual(Object.keys(result).sort(), ['items', 'maxEntries', 'nextBefore', 'retentionDays'])
  assert.equal(result.retentionDays, 90)
  assert.equal(result.maxEntries, 20000)
  assert.ok(result.nextBefore === null || Number.isInteger(result.nextBefore))
  for (const item of result.items) {
    assert.deepEqual(Object.keys(item).sort(),
      ['action', 'actor', 'actorId', 'at', 'category', 'id', 'label', 'outcome', 'targetId'])
    assert.ok(Number.isInteger(item.id) && item.id > 0)
    assert.equal(new Date(item.at).toISOString(), item.at)
    assert.ok(categories.includes(item.category), item.category)
    assert.equal(typeof item.action, 'string')
    assert.ok(item.action.length > 0)
    assert.equal(typeof item.label, 'string')
    assert.ok(item.label.length > 0)
    assert.ok(['success', 'failure'].includes(item.outcome))
    assert.ok(item.actorId === null || Number.isInteger(item.actorId))
    assert.ok(item.actor === null || typeof item.actor === 'string')
    if (item.actorId === null) assert.equal(item.actor, null)
    assert.ok(item.targetId === null || Number.isInteger(item.targetId))
  }
  const ids = result.items.map(({ id }) => id)
  assert.deepEqual(ids, [...ids].sort((a, b) => b - a))
  assert.equal(new Set(ids).size, ids.length)
  return result
}

const matching = (items, fields) => items.filter(item => Object.entries(fields).every(([key, value]) => item[key] === value))

function leaks(items, tokens) {
  const text = JSON.stringify(items)
  for (const value of [password, ...Object.values(secrets), ...tokens]) {
    assert.equal(text.toLowerCase().includes(value.toLowerCase()), false, 'Activity exposed ' + value)
  }
}

test('admin activity records sign-ins and administration without secrets, survives restart and pages stably', async t => {
  const { f, options, raw, activity, all } = await setup(t)
  const { api, login } = f
  const admin = await login('steward')
  const adminId = (await api('enve/admin/accounts', { token: admin })).accounts.find(({ self }) => self).id

  for (const params of [{ limit: 101 }, { limit: 0 }, { before: -1 }, { category: 'books' }, { outcome: 'all' }])
    await activity(admin, params, 400)
  assert.match((await raw(route, { token: admin })).headers.get('cache-control'), /no-store/)
  shape(await activity(admin))
  const signIns = matching(await all(admin, { category: 'sign-in' }), { outcome: 'success', actorId: adminId })
  assert.ok(signIns.length >= 1)
  assert.equal(signIns[0].actor, 'steward')

  const baseline = Math.max(0, ...(await all(admin)).map(({ id }) => id))
  await api('auth/login', { method: 'POST', status: 401,
    body: { username: secrets.ghost, password: secrets.wrong, clientKind: 'native' } })
  const fresh = items => items.filter(({ id }) => id > baseline)
  const ghost = fresh(matching(await all(admin, { category: 'sign-in' }), { outcome: 'failure' }))
  assert.equal(ghost.length, 1)
  assert.equal(ghost[0].actorId, null)
  assert.equal(ghost[0].actor, null)
  assert.equal(ghost[0].targetId, null)

  const library = await api('enve/admin/libraries', { token: admin, method: 'POST', status: 201,
    body: { name: secrets.library } })
  await api('enve/admin/libraries', { token: admin, method: 'POST', status: 409, body: { name: secrets.library } })
  const duplicates = fresh(matching(await all(admin, { category: 'libraries' }), { outcome: 'failure' }))
  assert.equal(duplicates.length, 1)
  assert.equal(duplicates[0].targetId, null)
  const reader = await api('enve/admin/accounts', { token: admin, method: 'POST', status: 201,
    body: { username: 'tidewater', name: 'Tidewater', email: secrets.email, password,
      libraryIds: [library.id], permissions: { canDownload: true } } })
  await api('enve/admin/accounts/' + reader.id, { token: admin, method: 'PATCH',
    body: { revision: reader.revision, email: secrets.edited, libraryIds: [1, library.id] } })

  const created = fresh(matching(await all(admin, { category: 'libraries' }), { outcome: 'success' }))
  assert.equal(created.length, 1)
  assert.equal(created[0].targetId, library.id)
  assert.equal(created[0].actorId, adminId)
  assert.equal(created[0].actor, 'steward')
  const accountWork = fresh(matching(await all(admin, { category: 'accounts' }), { outcome: 'success' }))
  assert.equal(accountWork.length, 2)
  for (const item of accountWork) {
    assert.equal(item.targetId, reader.id)
    assert.equal(item.actorId, adminId)
  }
  assert.ok(accountWork[0].id > accountWork[1].id)

  const readerToken = await login('tidewater')
  const readerIn = fresh(matching(await all(admin, { category: 'sign-in', outcome: 'success' }), { actorId: reader.id }))
  assert.equal(readerIn.length, 1)
  assert.equal(readerIn[0].actor, 'tidewater')

  const before = Math.max(...(await all(admin)).map(({ id }) => id))
  await api('enve/admin/libraries', { token: readerToken, method: 'POST', status: 403, body: { name: secrets.bulk } })
  const denied = matching((await all(admin)).filter(({ id }) => id > before), { actorId: reader.id })
  assert.equal(denied.length, 1)
  assert.equal(denied[0].outcome, 'failure')
  assert.ok(['libraries', 'access'].includes(denied[0].category))
  assert.equal(matching(await all(admin, { category: 'libraries', outcome: 'success' }), { actorId: reader.id }).length, 0)

  await activity(undefined, {}, 401)
  await activity(readerToken, {}, 403)
  await activity(readerToken, { category: 'sign-in' }, 403)
  assert.equal((await raw(route, { token: 'not-a-session' })).status, 401)

  const absOk = await raw('/login', { method: 'POST', body: { username: 'steward', password } })
  assert.equal(absOk.status, 200)
  const { user: absUser } = await absOk.json()
  assert.equal((await raw('/login', { method: 'POST', body: { username: secrets.absGhost, password: secrets.wrong } })).status, 401)
  assert.equal((await raw(route, { token: absUser.accessToken })).status, 401)
  const absSignIns = (await all(admin, { category: 'sign-in' })).filter(({ id }) => id > before)
  assert.equal(matching(absSignIns, { outcome: 'success', actorId: adminId }).length, 1)
  const absGhost = matching(absSignIns, { outcome: 'failure' })
  assert.equal(absGhost.length, 1)
  assert.equal(absGhost[0].actorId, null)
  assert.equal(absGhost[0].actor, null)

  const quiet = Math.max(...(await all(admin)).map(({ id }) => id))
  const bookId = await managedEdition(f.url(), admin, 'Almanac.epub', epub)
  await api('books/' + bookId + '/metadata', { token: admin, method: 'PATCH', body: { tags: ['Tidal'] } })
  await api('books/' + bookId, { token: admin })
  const shelf = await api('collections', { token: admin, method: 'POST', body: { name: 'Evening' }, status: 201 })
  await api('collections/' + shelf.id + '/books/' + bookId, { token: admin, method: 'PUT', body: {} })
  await f.query(admin, { query: 'Coastal' })
  assert.equal(Math.max(...(await all(admin)).map(({ id }) => id)), quiet)

  for (let n = 0; n < 27; n++) {
    await api('enve/admin/libraries', { token: admin, method: 'POST', status: 201, body: { name: secrets.bulk + ' ' + n } })
  }

  const everything = await all(admin)
  leaks(everything, [admin, readerToken, absUser.accessToken, absUser.refreshToken].filter(Boolean))
  assert.doesNotMatch(JSON.stringify(everything), /Coastal Almanac|Almanac\.epub|Evening|Tidal/)

  const first = shape(await activity(admin))
  assert.equal(first.items.length, 25)
  assert.equal(first.nextBefore, first.items.at(-1).id)
  const widest = shape(await activity(admin, { limit: 100 }))
  assert.ok(widest.items.length <= 100)
  assert.deepEqual(widest.items.slice(0, 25), first.items)
  assert.deepEqual(shape(await activity(admin, { limit: 1 })).items, first.items.slice(0, 1))

  const pageOne = shape(await activity(admin, { limit: 10 }))
  await login('steward')
  await api('enve/admin/libraries', { token: admin, method: 'POST', status: 201, body: { name: secrets.bulk + ' late' } })
  const pageTwo = shape(await activity(admin, { limit: 10, before: pageOne.nextBefore }))
  assert.ok(pageTwo.items.every(({ id }) => id < pageOne.nextBefore))
  assert.deepEqual(pageTwo.items, everything.filter(({ id }) => id < pageOne.nextBefore).slice(0, 10))
  const pivot = pageTwo.items[3].id
  assert.ok(shape(await activity(admin, { before: pivot })).items.every(({ id }) => id < pivot))

  const complete = await all(admin)
  assert.ok(complete.length > everything.length)
  assert.deepEqual(complete.filter(({ id }) => id <= Math.max(...everything.map(({ id }) => id))), everything)

  for (const category of categories) {
    const filtered = await all(admin, { category })
    assert.ok(filtered.every(item => item.category === category))
    assert.deepEqual(filtered, complete.filter(item => item.category === category))
  }
  for (const outcome of ['success', 'failure']) {
    const filtered = await all(admin, { outcome })
    assert.deepEqual(filtered, complete.filter(item => item.outcome === outcome))
  }
  const failedSignIns = await all(admin, { category: 'sign-in', outcome: 'failure' })
  assert.deepEqual(failedSignIns, complete.filter(item => item.category === 'sign-in' && item.outcome === 'failure'))
  assert.ok(failedSignIns.length >= 2)
  const lastLibraries = shape(await activity(admin, { category: 'libraries', limit: 100 }))
  assert.ok(lastLibraries.items.length >= 29)
  assert.ok(lastLibraries.items.every(item => item.category === 'libraries'))

  await f.stop()
  await f.start(options)
  const restarted = await login('steward')
  const after = await all(restarted)
  const preserved = after.filter(({ id }) => id <= Math.max(...complete.map(({ id }) => id)))
  assert.deepEqual(preserved, complete)
  const newest = matching(after.filter(({ id }) => id > complete[0].id), { category: 'sign-in', outcome: 'success', actorId: adminId })
  assert.equal(newest.length, 1)
  leaks(after, [admin, restarted, readerToken, absUser.accessToken, absUser.refreshToken].filter(Boolean))
  await activity(await login('tidewater'), {}, 403)
})

test('activity limits stored rows, expires old events and resolves actors only while their accounts exist', t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec("CREATE TABLE local_accounts(id INTEGER PRIMARY KEY, username TEXT); INSERT INTO local_accounts VALUES(1,'owner')")
  const log = adminActivity(db, user => assert.equal(user, 1))
  db.prepare(`WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<20000)
    INSERT INTO admin_activity(at, category, action, outcome, actorId)
    SELECT ?, 'sign-in', 'password', 'success', 1 FROM ids`).run(new Date().toISOString())
  log.watch('PATCH enve/admin/metadata/libraries/27', 1)(true)
  const query = new URLSearchParams('limit=1')
  const newest = () => log.list(1, query).items[0]
  assert.equal(newest().actor, 'owner')
  assert.equal(newest().targetId, 27)
  assert.equal(newest().category, 'settings')
  assert.equal(db.prepare('SELECT MIN(id) AS oldest FROM admin_activity').get().oldest, 2)
  db.exec("DELETE FROM local_accounts; UPDATE admin_activity SET at='2000-01-01T00:00:00.000Z' WHERE id=20001")
  assert.equal(newest().id, 20000)
  assert.equal(newest().actor, null)
  assert.equal(newest().actorId, 1)
  log.watch('PUT enve/admin/backups/schedule', 1)(false)
  assert.equal(newest().outcome, 'failure')
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM admin_activity').get().total, 20000)
  assert.equal(db.prepare('SELECT 1 FROM admin_activity WHERE id=20001').get(), undefined)
})

test('repeated failed requests cannot fill the entire log', t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const log = adminActivity(db, () => {})
  log.watch('POST enve/admin/libraries', 1)(true, 17)
  const denied = log.watch('POST enve/admin/accounts', 2)
  for (let i = 0; i < 2010; i++) denied(false)
  const rows = db.prepare('SELECT COUNT(*) AS total, MIN(id) AS first FROM admin_activity GROUP BY outcome ORDER BY outcome').all()
  assert.deepEqual(rows.map(row => [row.total, row.first]), [[2000, 12], [1, 1]])
})
