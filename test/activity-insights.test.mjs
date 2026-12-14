import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, managedEdition, password, epub } from './standalone-fixture.mjs'

test('Hearth and activity comparisons follow current account grants, session retries and server restarts', async t => {
  const f = await fixture(t)
  await f.start({ username: 'admin', password })
  const admin = await f.login('admin')
  const path = 'enve/activity-insights'
  assert.ok((await f.api('enve')).features.includes('activity-insights-v1'))
  assert.ok((await f.api('enve/endpoints', { token: admin })).routes.GET.includes(path))
  await f.api(path, { status: 401 })
  const key = await f.api('enve/api-keys', { token: admin, method: 'POST', status: 201,
    body: { label: 'Books', password, libraryId: 1, days: 30, download: false } })
  await f.api(path, { token: key.token, status: 403 })
  const second = await f.api('enve/admin/libraries', { token: admin, method: 'POST', status: 201, body: { name: 'Travel' } })
  const reader = await f.api('enve/admin/accounts', { token: admin, method: 'POST', status: 201,
    body: { username: 'reader', password, email: 'reader@example.invalid', libraryIds: [1] } })
  const token = await f.login('reader')
  const book = await managedEdition(f.url(), admin, 'Harbor.epub', epub)
  const file = (await f.api('books/' + book, { token })).files[0]
  await f.api('books/' + book + '/metadata', { token: admin, method: 'PATCH', body: { genres: ['Travel', 'Nature'] } })
  const start = Date.now() - 3600000
  const log = (sessionType, durationSeconds) => f.api('books/files/' + file.id + '/sessions', {
    token, method: 'POST', status: 204, body: {
      sessionId: 'offline-' + sessionType, source: 'web', sessionType, durationSeconds,
      startedAt: new Date(start).toISOString(), endedAt: new Date(start + durationSeconds * 1000).toISOString(),
    },
  })
  await log('read', 30)
  await log('read', 300)
  await log('read', 30)
  await log('listen', 120)
  await f.api('books/' + book + '/status', { method: 'PATCH', token, status: 204, body: { status: 'read' } })
  await f.stop()
  await f.start()
  const headers = { Authorization: 'Bearer ' + token, 'X-Enve-Account-Id': String(reader.id) }
  const response = await fetch(f.url() + path + '?days=30&timeZone=UTC', { headers })
  assert.equal(response.status, 200)
  assert.match(response.headers.get('cache-control'), /no-store/)
  const report = await response.json()
  assert.equal(report.totalFinishes, 1)
  assert.equal(report.months.at(-1).finishCount, 1)
  assert.equal(report.hours.reduce((sum, h) => sum + h.readingSeconds, 0), 300)
  assert.equal(report.current.readingSeconds, 300)
  assert.equal(report.current.listeningSeconds, 120)
  assert.deepEqual(report.genres.map(g => g.label), ['Nature', 'Travel'])
  assert.deepEqual(report.genres[0].current, { readingSeconds: 150, listeningSeconds: 60 })
  const summary = await f.api('enve/reading-statistics', { token })
  assert.equal(summary.readingSessions, 1)
  assert.deepEqual(summary.days, report.days)
  assert.deepEqual((await f.api(path, { token: admin })).genres, [])
  assert.equal((await fetch(f.url() + path, { headers: { ...headers, 'X-Enve-Account-Id': '999' } })).status, 401)
  await f.api('enve/admin/accounts/' + reader.id, { token: admin, method: 'PATCH',
    body: { revision: reader.revision, libraryIds: [second.id] } })
  const revoked = await f.api(path, { token })
  assert.equal(revoked.current.activeDays, 0)
  assert.equal(revoked.totalFinishes, 0)
  assert.ok(revoked.hours.every(h => !h.readingSeconds && !h.listeningSeconds))
  assert.deepEqual(revoked.genres, [])
  assert.deepEqual((await f.api('enve/reading-statistics', { token })).days, revoked.days)
})
