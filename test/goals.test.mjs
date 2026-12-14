import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { library } from '../server.mjs'

async function listen(t, server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve)
        server.closeAllConnections()
      }),
  )
  return 'http://127.0.0.1:' + server.address().port
}

async function setup(t) {
  const upstream = await listen(
    t,
    createServer(async (req, res) => {
      const path = new URL(req.url, 'http://local').pathname.slice(8)
      let input = ''
      for await (const chunk of req) input += chunk
      const body = input ? JSON.parse(input) : {}
      const send = (value, status = 200) => {
        res.writeHead(status)
        res.end(JSON.stringify(value))
      }
      if (path === 'auth/login') return send({ accessToken: body.username, refreshToken: 'r' })
      const user = req.headers.authorization?.slice(7)
      if (path === 'users/me') return send({ id: user === 'one' ? 1 : 2, username: user })
      const id = Number(path.split('/').pop())
      const book = (value) => ({
        id: value,
        libraryId: 1,
        libraryName: 'Local',
        metadata: { authors: ['Lee'], title: 'Volume ' + value },
        primaryFile: { bookType: 'EPUB', id: value * 2, fileName: 'a.epub', fileSizeKb: 1 },
      })
      if (path.startsWith('books/') && id) return send(book(id))
      if (path === 'books/batch') return send([book(1)])
      return send({}, 404)
    }),
  )
  const root = await listen(t, library({ upstream }))
  async function api(path, body, token, method = body ? 'POST' : 'GET') {
    const response = await fetch(root + '/api/v1/' + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
      body: body && JSON.stringify(body),
    })
    const raw = await response.text()
    return { status: response.status, data: raw ? JSON.parse(raw) : undefined }
  }
  const login = async (username) =>
    (await api('auth/login', { clientKind: 'native', username, password: 'x' })).data.accessToken
  return { api, login, one: await login('one'), two: await login('two') }
}

const patch = (api, token, accountId, expected, goals) =>
  api('users/me/settings', { accountId, expectedYearlyGoals: expected, settings: { yearlyReadingGoals: goals } }, token, 'PATCH')
const finish = (api, token, id, status = 'read') =>
  api('books/' + id + '/status', { status }, token, 'PATCH')

test('goals are saved per account, replace omitted years and reject stale or foreign writes', async (t) => {
  const { api, one, two } = await setup(t)
  assert.deepEqual((await api('auth/me', null, one)).data.settings, { yearlyReadingGoals: {} })
  const saved = await patch(api, one, 1, {}, { 2025: 12, 2026: 24 })
  assert.equal(saved.status, 200)
  assert.deepEqual(saved.data, { accountId: 1, settings: { yearlyReadingGoals: { 2025: 12, 2026: 24 } } })
  assert.equal((await patch(api, one, 1, {}, { 2026: 30 })).status, 409)
  assert.equal((await patch(api, one, 1, { 2025: 12 }, { 2026: 30 })).status, 409)
  assert.equal((await patch(api, one, 2, { 2025: 12, 2026: 24 }, { 2026: 30 })).status, 403)
  assert.equal((await patch(api, one, '1', { 2025: 12, 2026: 24 }, { 2026: 30 })).status, 400)
  assert.equal((await patch(api, one, 1, { 2025: 12, 2026: 24 }, { 2026: 30 })).status, 200)
  assert.deepEqual((await api('auth/me', null, one)).data.settings.yearlyReadingGoals, { 2026: 30 })
  assert.deepEqual((await api('auth/me', null, two)).data.settings.yearlyReadingGoals, {})
  assert.equal((await patch(api, one, 1, { 2026: 30 }, {})).status, 200)
  assert.deepEqual((await api('auth/me', null, one)).data.settings.yearlyReadingGoals, {})
  assert.equal((await patch(api, null, 1, {}, {})).status, 401)
})

test('goal validation bounds targets, years, keys and body shape', async (t) => {
  const { api, one } = await setup(t)
  for (const bad of [0, 1001, 1.5, '5', null, -1, true, [3]])
    assert.equal((await patch(api, one, 1, {}, { 2026: bad })).status, 400, JSON.stringify(bad))
  for (const year of ['26', '20260', 'abc', '1899', '__proto__', '2026 '])
    assert.equal((await patch(api, one, 1, {}, { [year]: 5 })).status, 400, year)
  const base = { accountId: 1, expectedYearlyGoals: {}, settings: { yearlyReadingGoals: {} } }
  for (const body of [
    { ...base, extra: 1 },
    { ...base, expectedYearlyGoals: undefined },
    { ...base, settings: { yearlyReadingGoals: {}, theme: 'dark' } },
    { ...base, settings: {} },
    { ...base, settings: { yearlyReadingGoals: [] } },
    { ...base, expectedYearlyGoals: [] },
  ])
    assert.equal((await api('users/me/settings', body, one, 'PATCH')).status, 400, JSON.stringify(body))
  assert.equal((await patch(api, one, 1, {}, { 2026: 1 })).status, 200)
  assert.equal((await patch(api, one, 1, { 2026: 1 }, { 2026: 1000 })).status, 200)
})

test('completed books count once per year, keep reread history and undo mistaken finishes', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2025-12-31T23:59:59Z') })
  t.after(() => mock.timers.reset())
  const { api, login, one: oldOne, two: oldTwo } = await setup(t)
  let one = oldOne
  let two = oldTwo
  const widget = (token, year = '') => api('dashboard/widgets/reading-goal' + year, null, token)
  const done = async (token, year) => (await widget(token, '?year=' + year)).data.completedBooks
  assert.equal((await api('dashboard/widgets/reading-goal')).status, 401)

  assert.equal((await finish(api, one, 1)).status, 204)
  assert.equal((await finish(api, one, 1)).status, 204)
  mock.timers.setTime(Date.parse('2026-06-01T12:00:00Z'))
  one = await login('one')
  two = await login('two')
  assert.equal((await finish(api, one, 1)).status, 204)
  assert.equal((await finish(api, one, 2)).status, 204)
  assert.equal((await finish(api, one, 3, 'skimmed')).status, 204)
  assert.equal((await finish(api, two, 1)).status, 204)
  assert.deepEqual([await done(one, 2025), await done(one, 2026)], [1, 1])
  assert.deepEqual([await done(two, 2025), await done(two, 2026)], [0, 1])
  assert.deepEqual((await widget(one)).data, { year: 2026, goalBooks: null, completedBooks: 1 })

  assert.equal((await finish(api, one, 1, 'rereading')).status, 204)
  assert.deepEqual([await done(one, 2025), await done(one, 2026)], [1, 1])
  assert.equal((await finish(api, one, 1)).status, 204)
  assert.deepEqual([await done(one, 2025), await done(one, 2026)], [1, 2])
  assert.equal((await finish(api, one, 1, 'rereading')).status, 204)
  assert.equal((await finish(api, one, 1)).status, 204)
  assert.equal(await done(one, 2026), 2)

  assert.equal((await finish(api, one, 2, 'unread')).status, 204)
  assert.equal(await done(one, 2026), 1)
  assert.equal((await finish(api, one, 1, 'unread')).status, 204)
  assert.deepEqual([await done(one, 2025), await done(one, 2026)], [1, 1])
  assert.equal((await finish(api, one, 1, 'unread')).status, 204)
  assert.deepEqual([await done(one, 2025), await done(one, 2026)], [1, 1])
  assert.equal((await finish(api, one, 2, 'bogus')).status, 400)
  assert.equal(await done(one, 2026), 1)

  assert.equal((await patch(api, one, 1, {}, { 2026: 10 })).status, 200)
  assert.deepEqual((await widget(one)).data, { year: 2026, goalBooks: 10, completedBooks: 1 })
  assert.deepEqual((await api('enve/hearth', null, one)).data.readingGoal, {
    year: 2026,
    goalBooks: 10,
    completedBooks: 1,
  })
  assert.deepEqual((await api('enve/hearth', null, two)).data.readingGoal, {
    year: 2026,
    goalBooks: null,
    completedBooks: 1,
  })
  for (const year of ['?year=1800', '?year=abc', '?year=2026.5'])
    assert.equal((await widget(one, year)).status, 400, year)
})

test('discovery lists the goals feature and routes', async (t) => {
  const { api } = await setup(t)
  assert.ok((await api('enve')).data.features.includes('yearly-reading-goals'))
  const { routes } = (await api('enve/endpoints')).data
  assert.ok(routes.GET.includes('dashboard/widgets/reading-goal'))
  assert.ok(routes.PATCH.includes('users/me/settings'))
})
