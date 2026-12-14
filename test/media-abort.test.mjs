import assert from 'node:assert/strict'
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { localCatalog } from '../lib/local-catalog.mjs'
import { epub } from './standalone-fixture.mjs'

test('canceling a range while a scanned file opens keeps later streams usable', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'enve-cancel-'))
  const path = join(directory, 'books')
  const data = join(directory, 'data')
  const db = new DatabaseSync(':memory:')
  let catalog
  t.after(async () => {
    await catalog?.scans.close()
    db.close()
    await rm(directory, { recursive: true, force: true })
  })
  await mkdir(path)
  await mkdir(data)
  await writeFile(join(path, 'Harbor.epub'), epub)
  const account = { id: 1, permissions: { admin: true } }
  catalog = localCatalog(db, data, new Map([[1, account]]), {
    folders: [{ libraryId: 1, path }], changed() {},
  })
  assert.equal(await catalog.scans.scanAll(), true)
  const request = signal => catalog.handle(account, 'GET', 'books/1/content', undefined, 'bytes=0-95', signal)
  const opening = new AbortController()
  const pending = request(opening.signal)
  opening.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  const active = new AbortController()
  const response = await request(active.signal)
  active.abort()
  await assert.rejects(response.arrayBuffer(), { name: 'AbortError' })
  const retry = await request()
  assert.equal(retry.status, 206)
  assert.deepEqual(Buffer.from(await retry.arrayBuffer()), epub.subarray(0, 96))
})
