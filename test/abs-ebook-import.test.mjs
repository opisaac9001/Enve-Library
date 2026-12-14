import assert from 'node:assert/strict'
import test from 'node:test'
import { epub, fixture, managedEdition, password } from './standalone-fixture.mjs'
import { portableAudiobookshelf } from '../lib/audiobookshelf-source.mjs'

const updatedAt = '2026-01-05T18:10:00.000Z'

function audiobookshelfDocument(size) {
  const row = { id: 'li-1', itemId: 'item-1', title: 'Coastal Almanac', audioFiles: '[]',
    ebookFile: JSON.stringify({ ebookFormat: 'epub', metadata: { ext: '.epub', size } }) }
  return portableAudiobookshelf({ rows: [row], authors: new Map([['li-1', [{ name: 'Avery Lane' }]]]),
    series: new Map(), memberships: new Map(), username: 'reader', libraryName: 'Books', missingSessions: 0,
    sessions: new Map(), bookmarks: new Map(),
    progress: new Map([['li-1', [{ ebookProgress: 0.375, currentTime: 0, isFinished: false, updatedAt }]]]) }).document
}

async function setup(t, canDownload = true) {
  const f = await fixture(t)
  await f.start({ username: 'admin', password })
  const admin = await f.login('admin')
  const bookId = await managedEdition(f.url(), admin, 'Coastal.epub', epub)
  await f.api('enve/admin/accounts', { token: admin, method: 'POST', status: 201,
    body: { username: 'sam', password, email: 'sam@example.invalid', libraryIds: [1], permissions: { canDownload } } })
  const reader = await f.login('sam')
  const post = (route, body, token = reader, status = 200) =>
    f.api('enve/catalog-import/' + route, { method: 'POST', token, body, status })
  const progress = async (token = reader) => (await f.api('reading-progress?bookId=' + bookId, { token })).items[0].text
  const run = async document => {
    const plan = await post('preview', { document, libraryId: 1 })
    assert.equal((plan.items[0].target ?? plan.items[0].candidates[0]).id, bookId)
    return { plan, applied: await post('apply', { plan: plan.plan, choices: [{ row: 0, bookId }] }) }
  }
  return { f, admin, reader, bookId, post, progress, run }
}

test('Audiobookshelf ebook progress imports as a percentage-only text position with undo', async t => {
  const { f, admin, reader, bookId, post, progress, run } = await setup(t)
  const document = audiobookshelfDocument(epub.length)
  const { plan, applied } = await run(document)
  assert.equal(plan.items[0].ebookPercentage, 37.5)
  assert.equal(applied.counts.textPositions, 1)
  const saved = await progress()
  assert.equal(saved.percentage, 37.5)
  assert.equal(saved.locator, undefined)
  assert.equal(new Date(saved.updatedAt).toISOString(), updatedAt)
  assert.deepEqual(await progress(admin), {})

  const repeat = await run(document)
  assert.equal(repeat.applied.counts.textPositions, undefined)
  assert.equal((await progress()).percentage, 37.5)

  const { files: [file] } = await f.api('books/' + bookId, { token: reader })
  const locator = { href: 'OPS/Chapter%20One%2B.xhtml', type: 'application/xhtml+xml', locations: { totalProgression: 0.5 } }
  await f.api('reading-progress', { token: reader, method: 'PUT', body: { writes: [
    { kind: 'text', editedAt: new Date().toISOString(), fileId: file.id, percentage: 50, text: { locator } },
  ] } })
  const undone = await post(applied.run + '/undo', {})
  assert.equal(undone.restored, 1)
  assert.ok(undone.skipped >= 1)
  const kept = await progress()
  assert.equal(kept.percentage, 50)
  assert.deepEqual(kept.locator, locator)
})

test('Audiobookshelf ebook progress is rejected when the source byte count differs', async t => {
  const { progress, run } = await setup(t)
  const { applied } = await run(audiobookshelfDocument(epub.length + 1))
  assert.equal(applied.counts.textPositions, undefined)
  assert.equal(applied.counts.rejectedPositions, 1)
  assert.deepEqual(await progress(), {})
})

test('undo removes an imported Audiobookshelf ebook percentage that was not changed afterwards', async t => {
  const { post, progress, run } = await setup(t)
  const { applied } = await run(audiobookshelfDocument(epub.length))
  assert.equal((await progress()).percentage, 37.5)
  assert.deepEqual(await post(applied.run + '/undo', {}), { restored: 2, skipped: 0 })
  assert.deepEqual(await progress(), {})
})

test('importing a percentage requires permission to check the ebook', async t => {
  const { progress, run } = await setup(t, false)
  const { applied } = await run(audiobookshelfDocument(epub.length))
  assert.equal(applied.counts.textPositions, undefined)
  assert.deepEqual(await progress(), {})
})

test('a reader reset takes precedence over an imported percentage', async t => {
  const { f, reader, bookId, progress, run } = await setup(t)
  const { files: [file] } = await f.api('books/' + bookId, { token: reader })
  await f.api('reading-progress/' + file.id, { token: reader, method: 'DELETE', status: 204 })
  const { applied } = await run(audiobookshelfDocument(epub.length))
  assert.equal(applied.counts.textPositions, undefined)
  assert.deepEqual(await progress(), {})
})
