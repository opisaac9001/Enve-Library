import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fixture, password } from './standalone-fixture.mjs'

test('multi-disc metadata preview rechecks the sidecar and each disc before saving', async t => {
  const f = await fixture(t)
  const album = join(f.media, 'Voyage')
  for (const number of [1, 2]) {
    const folder = join(album, 'Disc ' + number)
    await mkdir(folder, { recursive: true })
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=' + number * 200 + ':duration=1',
      '-metadata', 'album=Voyage', join(folder, '01.mp3')])
  }
  const sidecar = join(album, 'metadata.json')
  const metadata = { title: 'Ocean', tags: ['Seas'] }
  await writeFile(sidecar, JSON.stringify(metadata))
  await f.start({ username: 'admin', password, folders: f.folders })
  const token = await f.login('admin')
  assert.equal((await f.rescan(token)).added, 1)
  const [book] = (await f.query(token)).items
  const post = (path, body, status = 200) => f.api('enve/metadata-import/' + path, { method: 'POST', token, body, status })
  const { plan, items } = await post('match', { libraryId: 1, document: { schema: 'scanned-metadata-v1', format: 'abs' } })
  assert.equal(items[0].candidates[0].id, book.id)
  const request = { plan, choices: [{ row: 0, bookId: book.id }], fields: ['tags'], mode: 'fill' }
  await writeFile(sidecar, JSON.stringify({ ...metadata, tags: ['Other'] }))
  await post('review', request, 409)
  await writeFile(sidecar, JSON.stringify(metadata))
  const { review } = await post('review', request)
  await writeFile(join(album, 'Disc 2', '.ignore'), '')
  await post('apply', { review }, 409)
  assert.ok(!(await f.api('books/' + book.id, { token })).tags?.includes('Seas'))
})
