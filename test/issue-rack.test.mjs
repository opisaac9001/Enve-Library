import assert from 'node:assert/strict'
import test from 'node:test'
import { fixture, managedEdition, password } from './standalone-fixture.mjs'
import { archive } from './epub-fixture.mjs'
import { pdfFixture } from './pdf-fixture.mjs'
import { pdfTools } from '../lib/pdf-fingerprint.mjs'
import { parseIssue } from '../lib/issue-name.mjs'

const art = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN14AAAAASUVORK5CYII=', 'base64')

async function setup(t) {
  const f = await fixture(t)
  await f.start({ username: 'admin', password })
  const token = await f.login('admin')
  const get = (query = '', as = token, status = 200) => f.api('books/issues?' + query, { token: as, status })
  const pdf = name => managedEdition(f.url(), token, name + '.pdf', Buffer.from('%PDF-1.5\n' + name + '\n%%EOF'))
  const comic = (name, number, volume = 1, format = 'Comic') => managedEdition(f.url(), token, name + '.cbz',
    archive([['1.png', art], ['ComicInfo.xml', '<ComicInfo><Series>Sea Road</Series><Volume>' + volume +
      '</Volume><Number>' + number + '</Number><Format>' + format + '</Format><Title>' + name + '</Title></ComicInfo>']]))
  return { f, token, get, pdf, comic }
}

test('ComicInfo takes priority and double issues, repeats, specials and separate volumes keep their place', async t => {
  const { get, comic } = await setup(t)
  const one = await comic('First', '1')
  await comic('Variant', '1')
  await comic('Two in one', '2-3')
  await comic('Anniversary', '4', 1, 'Annual')
  await comic('Return', '5')
  await comic('Restart', '1', 2)
  const runs = await get('kind=comics&q=sea')
  assert.equal(runs.items.length, 2)
  const { publication, items } = await get('key=' + one)
  assert.equal(publication.volume, '1')
  assert.deepEqual(publication.gaps, ['4'])
  assert.deepEqual(items.map(row => row.number), [1, 1, 2, 5, 4])
  assert.equal(items[2].end, 3)
  assert.equal(items.at(-1).special, 'Annual')
  assert.equal((await get('kind=magazines')).items.length, 0)
})

test('dated magazines list newest first, track combined months and respect account grants', async t => {
  const { f, token, get, pdf } = await setup(t)
  const jan = await pdf('Tidelines - January 2024')
  await pdf('Tidelines - March-April 2024')
  await pdf('Tidelines - 2024-05')
  await pdf('Ordinary Manual 2024')
  const rack = await get('kind=magazines')
  assert.equal(rack.items.length, 1)
  assert.deepEqual(rack.items[0].months, ['2024-02'])
  const issues = await get('key=' + jan)
  assert.deepEqual(issues.items.map(x => x.date), ['2024-05', '2024-03', '2024-01'])
  assert.equal(issues.items[1].through, '2024-04')
  const other = await f.api('enve/admin/libraries', { token, method: 'POST', status: 201, body: { name: 'Other' } })
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201,
    body: { username: 'guestreader', password, email: 'guest@example.invalid', libraryIds: [other.id] } })
  const guest = await f.login('guestreader')
  assert.deepEqual((await get('', guest)).items, [])
  await get('key=' + jan, guest, 404)
  await get('kind=invalid', token, 400)
  await get('page=0&page=1', token, 400)
  const key = await f.api('enve/api-keys', { token, method: 'POST', status: 201,
    body: { label: 'Rack', libraryId: 1, days: 1, password } })
  await f.api('books/' + jan, { token })
  await f.api('reading-progress', { token, method: 'PUT', body: { writes: [{
    kind: 'text', fileId: jan, text: { page: 1 }, percentage: 50, editedAt: new Date().toISOString(),
  }] } })
  assert.equal((await get('key=' + jan)).items.at(-1).percentage, 50)
  assert.deepEqual((await get('key=' + jan, key.token)).items, issues.items)
})

test('rack pages publications and editions, rebuilding labels on metadata edits', async t => {
  const { get, pdf, token, f } = await setup(t)
  for (let i = 1; i <= 13; i++) await pdf('Trail ' + i + ' - 2025-04')
  const first = await get()
  assert.equal(first.hasMore, true)
  assert.equal(first.items.length, 12)
  assert.equal((await get('page=1')).items.length, 1)
  const id = first.items[0].key
  await f.api('books/' + id + '/metadata', { token, method: 'PATCH', body: { seriesName: 'Outdoors' } })
  assert.equal((await get('q=outdoors')).items[0].key, id)
  for (let i = 1; i <= 25; i++) await pdf('Weekly - 2025-01-' + String(i).padStart(2, '0'))
  const weekly = (await get('q=weekly')).items[0]
  assert.equal(weekly.count, 25)
  assert.equal((await get('key=' + weekly.key)).items.length, 24)
  assert.equal((await get('key=' + weekly.key + '&page=1')).items[0].date, '2025-01-01')
})

test('issue names preserve fractional numbers, double editions and annuals', () => {
  assert.deepEqual(parseIssue('Trail Vol. 02 #003.5 (Digital).cbz'), { name: 'Trail', number: 3.5, volume: '2' })
  assert.deepEqual(parseIssue('Trail v2 001 (2023).cbr'), { name: 'Trail', date: '2023', number: 1, volume: '2' })
  assert.deepEqual(parseIssue('Trail Annual #1.cb7'), { name: 'Trail', number: 1, special: 'Annual' })
  assert.deepEqual(parseIssue('Trail Issue 7–8.pdf'), { name: 'Trail', number: 7, end: 8 })
  assert.deepEqual(parseIssue('Trail (2025 March).pdf'), { name: 'Trail', date: '2025-03' })
  assert.equal(parseIssue('Trail 2025-02-29.pdf'), undefined)
  assert.equal(parseIssue('Annual Report 2024.pdf'), undefined)
})

test('magazine covers use page one and remain restricted to authorized libraries', { skip: !pdfTools }, async t => {
  const { f, token } = await setup(t)
  const upload = (name, color) => managedEdition(f.url(), token, name, pdfFixture([color + ' rg 0 0 216 288 re f', '0 g 0 0 216 288 re f']))
  const id = await upload('Trail - 2025-03.pdf', '0 1 0')
  const url = f.url() + 'books/' + id + '/cover'
  const cover = token => fetch(url, { headers: { Authorization: 'Bearer ' + token } })
  const response = await cover(token)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'image/jpeg')
  const jpeg = Buffer.from(await response.arrayBuffer())
  assert.equal(jpeg.readUInt16BE(0), 0xffd8)
  assert.deepEqual(Buffer.from(await (await cover(token)).arrayBuffer()), jpeg)
  const other = await f.api('enve/admin/libraries', { token, method: 'POST', status: 201, body: { name: 'Other' } })
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201,
    body: { username: 'guestreader', password, email: 'guest@example.invalid', libraryIds: [other.id] } })
  assert.equal((await cover(await f.login('guestreader'))).status, 404)
})
