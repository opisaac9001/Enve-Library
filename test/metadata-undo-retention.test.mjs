import assert from 'node:assert/strict'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { epub, fixture, password } from './standalone-fixture.mjs'

test('metadata undo retains the latest thirty imports and skips unavailable editions', async t => {
  const f = await fixture(t)
  const folder = join(f.media, 'Sea')
  await mkdir(folder)
  await writeFile(join(folder, 'Ocean.epub'), epub)
  await f.start({ username: 'admin', password, folders: f.folders })
  const token = await f.login('admin')
  await f.rescan(token)
  const [book] = (await f.query(token)).items
  const base = 'enve/metadata-import/'
  const post = (path, body, status = 200) => f.api(base + path, { method: 'POST', token, body, status })
  const history = async () => (await f.api(base + 'history', { token })).items
  const runs = []
  for (let i = 0; i < 31; i++) {
    const document = { schema: 'audiobookshelf-metadata-v1', files: [{ title: book.title, authors: book.authors, publisher: 'Press ' + i }] }
    const { plan } = await post('match', { libraryId: 1, document })
    const { review } = await post('review', { plan, choices: [{ row: 0, bookId: book.id }], fields: ['publisher'], mode: 'replace' })
    const result = await post('apply', { review, allowReplace: true })
    assert.equal(result.canUndo, true)
    runs.push(result.run)
  }
  assert.deepEqual((await history()).map(item => item.run), runs.slice(1).reverse())
  await post(runs[0] + '/undo-preview', {}, 404)
  const latest = runs.at(-1)
  await writeFile(join(folder, '.ignore'), '')
  await f.rescan(token)
  const hidden = await post(latest + '/undo-preview', {})
  assert.deepEqual(hidden.items, [])
  assert.equal(hidden.unavailable, 1)
  await post(latest + '/undo', { revision: hidden.revision }, 409)
  await rm(join(folder, '.ignore'))
  await f.rescan(token)
  const visible = await post(latest + '/undo-preview', {})
  assert.equal(visible.items[0].fields[0].after, 'Press 29')
  await post(latest + '/undo', { revision: hidden.revision }, 409)
  await post(latest + '/undo', { revision: visible.revision })
  assert.equal((await f.api('books/' + book.id, { token })).publisher, 'Press 29')
})
