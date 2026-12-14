import assert from 'node:assert/strict'
import { test } from 'node:test'
import { epub, fixture, managedEdition, password } from './standalone-fixture.mjs'

const xml = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uuid_id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:identifier opf:scheme="calibre" id="calibre_id">96</dc:identifier>
    <dc:identifier opf:scheme="uuid" id="uuid_id">5bd40d99-cd0b-4457-9034-3d06c620fca6</dc:identifier>
    <dc:title>Coastal Almanac</dc:title>
    <dc:creator opf:role="aut" opf:file-as="Lane, Avery">Avery Lane</dc:creator>
    <dc:contributor opf:role="bkp">calibre</dc:contributor>
    <dc:subject>Maritime history</dc:subject>
    <dc:subject>Oceanography</dc:subject>
    <dc:publisher>Beacon Press</dc:publisher>
    <dc:date>2003-03-25T00:00:00+00:00</dc:date>
    <meta name="calibre:series" content="Ocean &amp; Coast"/>
    <meta name="calibre:series_index" content="2.5"/>
    <meta name="calibre:user_metadata:#private" content="personal-only"/>
    <meta name="calibre:rating" content="8"/>
  </metadata>
  <guide><reference type="cover" title="Cover" href="cover.jpg"/></guide>
</package>`

test('Calibre sidecars use the standalone metadata review, locks and per-reader grants', async t => {
  const { start, login, api, url, query } = await fixture(t)
  await start({ username: 'admin', password })
  assert.ok((await api('enve')).features.includes('calibre-opf-import-v1'))
  const token = await login('admin')
  const bookId = await managedEdition(url(), token, 'Sea.epub', epub)
  const book = () => api('books/' + bookId, { token })
  const post = (action, body, status = 200, user = token) => api('enve/metadata-import/' + action,
    { token: user, method: 'POST', body, status })
  const batch = files => ({ libraryId: 1, document: { schema: 'calibre-opf-v1', files } })
  await api('enve/admin/accounts', { token, method: 'POST', status: 201,
    body: { username: 'reader', password, email: 'reader@example.invalid', libraryIds: [1], permissions: { canDownload: true } } })
  const reader = await login('reader')
  await post('match', batch([xml]), 403, reader)
  await post('match', batch([xml, '<broken>']), 400)
  await post('match', { ...batch([xml]), libraryId: 999 }, 404)
  await api('books/' + bookId + '/metadata', { token, method: 'PATCH',
    body: { publisher: 'Original', locks: { revision: (await book()).metadataLocks.revision, fields: { publisher: true } } } })
  const first = await post('match', batch([xml, xml.replace('Coastal Almanac', 'Unrelated book')]))
  assert.equal(first.items[0].status, 'review')
  assert.equal(first.items[0].candidates[0].id, bookId)
  assert.equal(first.items[1].status, 'unmatched')
  assert.ok(first.fields.every(field => field.optIn))
  const choices = [{ row: 0, bookId }]
  const fields = ['tags', 'publisher', 'seriesName', 'seriesNumber']
  const request = { plan: first.plan, choices, fields, mode: 'replace' }
  await post('review', { ...request, fields: ['cover'] }, 400)
  await post('review', request, 403, reader)
  const review = await post('review', request)
  assert.doesNotMatch(JSON.stringify([review, first]), /personal-only|cover.jpg|calibre:user_metadata/)
  assert.equal(review.items[0].fields.find(field => field.key === 'publisher').status, 'locked')
  assert.notEqual((await book()).seriesIndex, 2.5)
  await post('apply', { review: review.review, allowReplace: true })
  const result = await book()
  assert.equal(result.publisher, 'Original')
  assert.equal(result.seriesIndex, 2.5)
  assert.deepEqual(result.tags, ['Maritime history', 'Oceanography'])
  assert.ok(result.rating == null)
  assert.deepEqual((await query(reader, { tags: ['oceanography'] })).items.map(book => book.id), [bookId])
  const again = await post('match', batch([xml]))
  const repeat = await post('review', { ...request, mode: 'fill', plan: again.plan })
  assert.ok(repeat.items[0].fields.every(field => field.status !== 'change'))
})
