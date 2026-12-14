import assert from 'node:assert/strict'
import { test } from 'node:test'
import { absSidecar } from '../web/abs-sidecar.js'
import { epub, fixture, managedEdition, password } from './standalone-fixture.mjs'

const flat = {
  tags: ['Maritime'], chapters: [{ id: 0, start: 0, end: 60, title: 'secret-chapter' }],
  title: 'Coastal Almanac', subtitle: 'Tide Tables', authors: ['Avery Lane'], narrators: ['Noel Fenn', 'Ada Marsh'],
  series: ['Ocean & Coast #2.5', 'Shelf Picks'], genres: ['History'], publishedYear: '2003', publishedDate: '2003-03-25',
  publisher: 'Beacon Press', description: 'A keeper’s log.', isbn: '9780306406157', asin: 'B00ABCDEFG',
  language: 'English', explicit: false, abridged: false,
  path: '/srv/secret-path/Coastal Almanac', relPath: 'secret-path', ino: '4242', libraryItemId: 'li_secret',
  mediaProgress: { currentTime: 999 }, bookmarks: [{ title: 'secret-bookmark' }], lastUpdate: 1700000000000,
}
const legacy = { tags: ['Maritime'], chapters: flat.chapters, metadata: { title: 'Coastal Almanac', authors: ['Avery Lane'],
  narrators: ['Noel Fenn'], series: ['Ocean & Coast #3'], genres: ['History'], publishedYear: '2003', asin: 'B00ABCDEFG' } }
const leaks = /secret|mediaProgress|libraryItemId|relPath|lastUpdate|bookmarks|chapters|explicit|abridged/

const rejects = (value, pattern) => assert.throws(() => absSidecar(value), error => {
  assert.ok(error instanceof Error)
  if (pattern) assert.match(error.message, pattern)
  assert.doesNotMatch(error.message, /secret-marker|\{|\[object/)
  return true
})

test('projects flat Audiobookshelf metadata.json to supported strings only', () => {
  const row = absSidecar(structuredClone(flat))
  assert.deepEqual(row, {
    title: 'Coastal Almanac', subtitle: 'Tide Tables', description: 'A keeper’s log.', publisher: 'Beacon Press',
    language: 'English', publishedYear: '2003', publishedDate: '2003-03-25', isbn: '9780306406157', asin: 'B00ABCDEFG',
    authors: ['Avery Lane'], narrators: ['Noel Fenn', 'Ada Marsh'], series: ['Ocean & Coast #2.5', 'Shelf Picks'],
    genres: ['History'], tags: ['Maritime'],
  })
  assert.doesNotMatch(JSON.stringify(row), leaks)
  const sparse = absSidecar({ ...flat, subtitle: null, isbn: null, asin: null })
  assert.ok(!['subtitle', 'isbn', 'asin'].some(key => Object.hasOwn(sparse, key)))
})

test('reads legacy nested metadata and keeps tags', () => {
  const row = absSidecar(structuredClone(legacy))
  assert.equal(row.title, 'Coastal Almanac')
  assert.deepEqual([row.authors, row.narrators, row.series, row.tags], [['Avery Lane'], ['Noel Fenn'], ['Ocean & Coast #3'], ['Maritime']])
  assert.equal(row.asin, 'B00ABCDEFG')
  assert.doesNotMatch(JSON.stringify(row), leaks)
})

test('legacy author and series objects retain only names and sequence', () => {
  const row = absSidecar({ metadata: { title: 'Almanac', authors: [{ id: 'secret', name: 'Avery Lane' }],
    series: [{ name: 'Sea', sequence: 0, path: 'secret' }, { name: 'Other', sequence: { private: true } }] } })
  assert.deepEqual(row, { title: 'Almanac', authors: ['Avery Lane'], series: ['Sea #0', 'Other'] })
})

test('rejects podcasts and malformed sidecars with safe errors', () => {
  for (const value of [null, 'secret-marker', 42, ['secret-marker'], {}, { title: '   ' }, { title: 7 },
    { metadata: { authors: ['secret-marker'] } }, { title: 'Fine', authors: 'secret-marker' },
    { title: 'Fine', narrators: [{ name: 'secret-marker' }] }, { title: 'Fine', description: { html: 'secret-marker' } }]) rejects(value)
  rejects({ title: 'secret-marker', feedUrl: 'https://example.invalid/feed', itunesId: 1, type: 'episodic' }, /podcast/i)
  rejects({ metadata: { title: 'secret-marker', feedUrl: 'https://example.invalid/feed' }, episodes: [] }, /podcast/i)
})

test('Audiobookshelf sidecars use opt-in metadata review with series, narrators and permissions', async t => {
  const { start, login, api, url } = await fixture(t)
  await start({ username: 'admin', password })
  const token = await login('admin')
  const bookId = await managedEdition(url(), token, 'Sea.epub', epub)
  const book = () => api('books/' + bookId, { token })
  const post = (action, body, status = 200, user = token) => api('enve/metadata-import/' + action,
    { token: user, method: 'POST', body, status })
  const batch = files => ({ libraryId: 1, document: { schema: 'audiobookshelf-metadata-v1', files } })
  const row = absSidecar(flat)
  for (const [username, permissions] of [['reader', { canDownload: true }], ['editor', { canBulkEditMetadata: true }]]) {
    await api('enve/admin/accounts', { token, method: 'POST', status: 201, body: { username, password,
      email: username + '@example.invalid', libraryIds: [1], permissions } })
  }
  await post('match', batch([row]), 403, await login('reader'))
  await post('match', { ...batch([row]), libraryId: 999 }, 404)
  await post('match', { ...batch([row]), document: { ...batch([row]).document, extra: true } }, 400)
  for (const bad of [[], [{ title: 7 }], [row, { ...row, title: '' }], [{ ...row, feedUrl: 'https://example.invalid' }], 'secret-marker']) {
    await post('match', batch(bad), 400)
  }
  await post('match', batch(Array(251).fill(row)), 413)
  await post('match', batch([row, { ...row, description: 'x'.repeat(2 * 1024 ** 2) }]), 413)
  await post('match', batch(Array(9).fill({ ...row, description: 'x'.repeat(1.85 * 1024 ** 2) })), 413)

  const first = await post('match', batch([{ ...row, path: '/srv/secret-path', chapters: flat.chapters },
    { ...row, title: 'Unrelated book', authors: ['Nobody'], isbn: undefined, asin: undefined }]), 200, await login('editor'))
  assert.equal(first.items[0].candidates?.[0]?.id ?? first.items[0].target?.id, bookId)
  assert.equal(first.items[1].status, 'unmatched')
  assert.ok(first.fields.every(field => field.optIn))
  const keys = first.fields.map(field => field.key)
  for (const key of ['title', 'subtitle', 'narrator', 'seriesName', 'seriesNumber', 'genres', 'tags', 'audibleId']) {
    assert.ok(keys.includes(key), key)
  }
  assert.ok(!keys.includes('cover') && !keys.includes('audiobookCover'))
  const fresh = await post('match', batch([row]))
  const choices = [{ row: 0, bookId }]
  const fields = ['narrator', 'seriesName', 'seriesNumber', 'subtitle']
  const review = await post('review', { plan: fresh.plan, choices, fields, mode: 'replace' })
  assert.doesNotMatch(JSON.stringify([first, fresh, review]), leaks)
  assert.ok(review.items[0].fields.every(field => fields.includes(field.key)))
  assert.equal((await book()).seriesIndex ?? null, null)
  await post('apply', { review: review.review, allowReplace: true })
  const result = await book()
  assert.deepEqual(result.narrators, ['Noel Fenn', 'Ada Marsh'])
  assert.deepEqual([result.seriesName, result.seriesIndex, result.subtitle], ['Ocean & Coast', 2.5, 'Tide Tables'])
  assert.equal(result.publisher ?? null, null)
  assert.ok(!result.tags?.includes('Maritime'))
  assert.notEqual(result.audibleId, 'B00ABCDEFG')
})
