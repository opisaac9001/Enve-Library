import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { fixture, password } from './standalone-fixture.mjs'

test('standalone requests can switch CBR releases without exposing source URLs or losing their history', async t => {
  const catalog = createServer((_req, res) => {
    res.setHeader('Content-Type', 'application/opds+json')
    res.end(JSON.stringify({ publications: ['Seasons', 'Seasons restored'].map((title, i) => ({
      metadata: { title, identifier: 'urn:issue:' + i },
      links: [{ href: '/private/' + i + '.cbr', type: 'application/vnd.comicbook-rar',
        rel: 'http://opds-spec.org/acquisition/open-access' }],
    })) }))
  })
  catalog.listen(0, '127.0.0.1')
  await once(catalog, 'listening')
  t.after(() => catalog.close())
  const { start, api, login } = await fixture(t)
  const account = { username: 'reader', password }
  const url = 'http://127.0.0.1:' + catalog.address().port + '/search?q={searchTerms}'
  await start(account, undefined, { acquisitionConfig: {
    importAccount: account, indexers: [{ id: 'issues', type: 'opds2', name: 'Issues', url }],
    destinations: { ebook: { libraryId: 1, pathId: 1 } },
  } })
  const token = await login(account.username)
  const post = (path, body, status) => api(path, { token, method: 'POST', body, status })
  const { features } = await api('enve')
  assert.ok(features.includes('acquisition-history-v1') && features.includes('acquisition-replacement-v1'))
  const query = { indexerId: 'issues', query: 'Seasons' }
  const search = await post('enve/acquisition/search', { ...query, kind: 'ebook' })
  const { request } = await post('enve/acquisition/requests', { candidateId: search.matches[0].id })
  const admin = 'enve/admin/acquisition'
  const path = admin + '/' + request.id
  await post('enve/acquisition/requests/' + request.id + '/cancel', {})
  const { transfers: [row] } = await api(admin, { token })
  assert.equal(row.canReplaceRelease, true)
  const { revision } = row
  await post(path + '/releases', query, 409)
  const { matches } = await post(path + '/releases', { ...query, revision })
  assert.equal(matches.length, 1)
  assert.equal(matches[0].format, 'cbr')
  const { request: updated } = await post(path + '/replace', { candidateId: matches[0].id, revision })
  assert.equal(updated.id, request.id)
  assert.equal(updated.release.title, 'Seasons restored')
  const { events } = await api(path + '/history', { token })
  assert.deepEqual(events.map(event => [event.attempt, event.status]), [[2, 'queued'], [1, 'cancelled'], [1, 'queued']])
  assert.doesNotMatch(JSON.stringify(events), /private|127\.0\.0\.1/)
  const older = await api(path + '/history?before=' + events[1].id, { token })
  assert.deepEqual(older.events, events.slice(2))
})

test('standalone request destinations respect library grants and server defaults', async t => {
  const { start, api, login } = await fixture(t)
  const account = { username: 'admin', password }
  await start(account, undefined, { acquisitionConfig: {
    importAccount: account, indexers: [{ id: 'issues', type: 'opds2', name: 'Issues', url: 'https://example.invalid/search?q={searchTerms}' }],
    destinations: { ebook: [{ libraryId: 1, pathId: 1 }, { libraryId: 2, pathId: 2 }] },
  } })
  const token = await login(account.username)
  const admin = 'enve/admin/acquisition/destinations'
  const create = (path, body) => api('enve/admin/' + path, { token, method: 'POST', body, status: 201 })
  await create('libraries', { name: 'Comics' })
  await create('libraries', { name: 'Unlisted' })
  await create('accounts', { username: 'member', name: 'Member', email: 'member@example.invalid',
    password, libraryIds: [1], permissions: { canAccessBookdrop: true, canUpload: true } })
  const reader = await login('member')
  assert.ok((await api('enve')).features.includes('acquisition-destinations-v1'))
  const settings = await api(admin, { token })
  assert.equal(settings.destinations.length, 2)
  const [books, comics] = settings.destinations
  books.preferred = false
  comics.preferred = true
  await api(admin, { token: reader, status: 403 })
  await api(admin, { token: reader, method: 'PUT', status: 403, body: settings })
  const saved = await api(admin, { token, method: 'PUT', body: settings })
  assert.deepEqual(saved.destinations, settings.destinations)
  await api(admin, { token, method: 'PUT', body: settings, status: 409 })
  const directory = async token => (await api('enve/acquisition', { token })).destinations
  assert.equal((await directory(token)).find(item => item.preferred).name, 'Comics')
  const available = await directory(reader)
  assert.equal(available.length, 1)
  assert.equal(available[0].preferred, true)
  assert.equal(available[0].destinationId, books.destinationId)
  await api('enve/acquisition/search', { token: reader, method: 'POST', status: 403,
    body: { indexerId: 'issues', query: 'Winter', kind: 'ebook', destinationId: comics.destinationId } })
})
