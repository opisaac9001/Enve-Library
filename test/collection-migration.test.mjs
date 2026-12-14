import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { collectionMigration } from '../lib/collection-migration.mjs'
import { collectionSnapshot } from '../lib/collections.mjs'

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec("CREATE TABLE catalog_imports(id TEXT PRIMARY KEY); INSERT INTO catalog_imports VALUES ('run')")
  const members = new Set([1, 2])
  const events = []
  const client = { user: 1 }
  const signal = AbortSignal.timeout(5000)
  let mode
  let generation = 0
  const name = 'Reading list'
  const collections = {
    async migrationSnapshot(_client, _id) {
      const ids = [...members]
      return { name, ids, generation, stamp: collectionSnapshot(name, ids, generation) }
    },
    async membership(_client, target, ids, method, expected) {
      assert.equal(target, 5)
      assert.equal(expected.generation, generation)
      assert.ok(ids.length <= 50)
      const failure = mode
      mode = undefined
      events.push([method, ids])
      if (failure === 'before') throw new Error('Connection lost before write')
      for (const id of ids) {
        if (method === 'POST') members.add(id)
        else members.delete(id)
      }
      if (failure === 'after') throw new Error('Reply lost after write')
    },
  }
  const create = () => collectionMigration(db, collections)
  let work = create()
  const valid = () => true
  return { members, events,
    prepare(ids) { work.prepare('run', [{ target: 5, name, books: ids.map(id => ({ id, stamp: String(id) })) }]) },
    next(validBook = valid) { return work.apply(client, 'run', validBook, signal) },
    undo() { return work.undo(client, 'run', valid, signal) },
    summary() { return work.summary('run') },
    fail(value) { mode = value },
    edit(id) { generation++; if (id) members.add(id) },
    restart() { work = create() },
  }
}

test('collection undo removes confirmed additions and keeps previous members across restart', async t => {
  const f = fixture(t)
  f.prepare([2, 3, 4])
  await f.next()
  assert.deepEqual(f.summary().counts, { collectionMemberships: 2, existingMemberships: 1 })
  assert.deepEqual([...f.members], [1, 2, 3, 4])
  f.restart()
  await f.next()
  assert.deepEqual(f.events, [['POST', [3, 4]]])
  assert.deepEqual(await f.undo(), { restored: 2, skipped: 0 })
  assert.deepEqual([...f.members], [1, 2])
  assert.deepEqual(await f.undo(), { restored: 2, skipped: 0 })
  assert.deepEqual(f.events, [['POST', [3, 4]], ['DELETE', [3, 4]]])
})

test('recovers a lost response without treating uncertain additions as safe to undo', async t => {
  const f = fixture(t)
  f.prepare(Array.from({ length: 55 }, (_, at) => at + 3))
  f.fail('after')
  await f.next()
  assert.equal(f.summary().pending, true)
  assert.equal(f.members.size, 52)
  f.restart()
  await f.next()
  assert.deepEqual(f.summary().counts, { collectionMemberships: 5, unconfirmedMemberships: 50 })
  assert.equal(f.summary().pending, false)
  assert.equal(f.events.length, 2)
  assert.deepEqual(await f.undo(), { restored: 0, skipped: 55 })
  assert.equal(f.members.size, 57)
})

test('undo preserves a later edit even when the user restores the same membership set', async t => {
  const f = fixture(t)
  f.prepare([3, 4])
  await f.next()
  f.edit()
  assert.deepEqual(await f.undo(), { restored: 0, skipped: 2 })
  assert.deepEqual([...f.members], [1, 2, 3, 4])
  assert.deepEqual(f.events, [['POST', [3, 4]]])
})

test('retries no-effect adds and reconciles lost undo replies without resending', async t => {
  const f = fixture(t)
  f.prepare([3, 4])
  f.fail('before')
  await f.next()
  f.restart()
  await f.next(book => book.id === 3)
  assert.deepEqual(f.summary().counts, { collectionMemberships: 1, skippedMemberships: 1 })
  f.fail('after')
  await assert.rejects(f.undo(), /Reply lost/)
  assert.equal(f.summary().undoing, true)
  f.restart()
  assert.deepEqual(await f.undo(), { restored: 1, skipped: 0 })
  assert.deepEqual(f.events, [['POST', [3, 4]], ['POST', [3]], ['DELETE', [3]]])
  assert.deepEqual([...f.members], [1, 2])
})

