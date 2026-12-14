import { check, transaction } from './common.mjs'
import { collectionSnapshot } from './collections.mjs'

const batchSize = 50
const transient = error => !error.status || [401, 408, 429, 502, 503, 504].includes(error.status)
const otherTargets = new Set([400, 403, 404, 409, 413])

function changedSnapshot(current, ids, removing) {
  const next = new Set(current.ids)
  for (const id of ids) {
    if (removing) next.delete(id)
    else next.add(id)
  }
  return collectionSnapshot(current.name, next, current.generation)
}

const without = (ids, taken) => {
  const remove = new Set(taken)
  return ids.filter(id => !remove.has(id))
}

export function collectionMigration(db, collections, playlists) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS catalog_collection_work (
      run TEXT NOT NULL REFERENCES catalog_imports(id) ON DELETE CASCADE, target INTEGER NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(run,target)
    );
  `)
  const insert = db.prepare('INSERT INTO catalog_collection_work VALUES(?,?,?)')
  const write = db.prepare('UPDATE catalog_collection_work SET data=? WHERE run=? AND target=?')
  const entries = db.prepare('SELECT target,data FROM catalog_collection_work WHERE run=? ORDER BY target')

  function load(id) {
    return entries.all(id).map(({ target, data }) => ({ target, ...JSON.parse(data) }))
  }

  function store(id, task) {
    const { target, ...record } = task
    write.run(JSON.stringify(record), id, target)
  }

  function prepare(id, plans, client) {
    for (const { target, name, books, create, sequence } of plans) {
      if (create) {
        const added = books.map(book => book.id)
        const collection = collections.createImported(client, name, added)
        if (sequence) {
          const ordered = new Set(sequence)
          playlists.save(collection, sequence.concat(added.filter(id => !ordered.has(id))))
        }
        insert.run(id, collection, JSON.stringify({ name, books, added, created: true, phase: 'done',
          remaining: [], existing: 0, unconfirmed: 0, skipped: 0 }))
        continue
      }
      insert.run(id, target, JSON.stringify({ name, books, remaining: books.map(book => book.id),
        added: [], existing: 0, unconfirmed: 0, skipped: 0, phase: 'apply' }))
    }
  }

  function summary(id) {
    let pending = false
    let undoing = false
    const books = new Set()
    const counts = {}
    for (const task of load(id)) {
      if (task.created) counts.createdCollections = (counts.createdCollections ?? 0) + 1
      pending ||= task.phase === 'apply'
      undoing ||= ['undo', 'undone'].includes(task.phase)
      for (const book of task.added) books.add(book)
      for (const [name, n] of [
        ['collectionMemberships', task.added.length], ['existingMemberships', task.existing],
        ['unconfirmedMemberships', task.unconfirmed], ['skippedMemberships', task.skipped],
      ]) if (n) counts[name] = (counts[name] ?? 0) + n
    }
    return { books, counts, pending, undoing }
  }

  async function snapshot(client, task) {
    try {
      const state = await collections.migrationSnapshot(client, task.target)
      return state.name === task.name ? state : null
    } catch (error) {
      if (otherTargets.has(error.status)) return null
      throw error
    }
  }

  function abandon(id, task, state) {
    if (task.pending) {
      const present = new Set(state?.ids ?? [])
      const unknown = task.pending.ids.filter(id => !state || present.has(id))
      task.unconfirmed += unknown.length
      task.remaining = without(task.remaining, unknown)
    }
    task.skipped += task.remaining.length
    task.remaining = []
    task.pending = null
    task.tainted = true
    task.phase = 'done'
    store(id, task)
  }

  function reconcile(id, task, current) {
    if (!task.pending) return true
    const { ids, before, after } = task.pending
    if (current.stamp === after) {
      task.unconfirmed += ids.length
      task.remaining = without(task.remaining, ids)
      task.stamp = current.stamp
      task.tainted = true
    } else if (current.stamp !== before) {
      abandon(id, task, current)
      return false
    }
    task.pending = null
    store(id, task)
    return true
  }

  async function applyTarget(client, id, task, available, signal) {
    let current = await snapshot(client, task)
    if (!current) return abandon(id, task)
    if (!reconcile(id, task, current)) return
    if (task.stamp && task.stamp !== current.stamp) return abandon(id, task, current)
    const eligible = new Set(task.books.filter(available).map(book => book.id))
    const invalid = task.remaining.filter(book => !eligible.has(book))
    task.remaining = without(task.remaining, invalid)
    task.skipped += invalid.length
    const present = new Set(current.ids)
    const existing = task.remaining.filter(book => present.has(book))
    task.existing += existing.length
    task.remaining = without(task.remaining, existing)
    task.stamp = current.stamp
    store(id, task)
    while (task.remaining.length) {
      if (signal.aborted) return
      const ids = task.remaining.slice(0, batchSize)
      const after = changedSnapshot(current, ids, false)
      task.pending = { ids, before: current.stamp, after }
      store(id, task)
      await collections.membership(client, task.target, ids, 'POST', current)
      current = await snapshot(client, task)
      if (current?.stamp !== after) return abandon(id, task, current)
      task.added.push(...ids)
      task.remaining = without(task.remaining, ids)
      task.stamp = current.stamp
      task.pending = null
      store(id, task)
    }
    task.phase = 'done'
    store(id, task)
  }

  async function apply(client, id, available, signal) {
    const tasks = load(id)
    check(tasks.every(task => task.phase !== 'undo' && task.phase !== 'undone'), 409, 'Undo for this import has started')
    for (const task of tasks.filter(item => item.phase === 'apply')) {
      if (signal.aborted) return
      try {
        await applyTarget(client, id, task, available, signal)
      } catch (error) {
        if (!transient(error) && !otherTargets.has(error.status)) throw error
        if (otherTargets.has(error.status)) abandon(id, task)
      }
    }
  }

  function undoSkipped(id, task) {
    task.undo.skipped += task.undo.remaining.length
    task.undo.remaining = []
    task.undo.pending = null
    task.phase = 'undone'
    store(id, task)
  }

  async function undoTarget(client, id, task, available, signal) {
    if (task.created) {
      check(!signal.aborted, 408, 'Collection undo is still pending')
      return transaction(db, () => {
        const remove = task.books.every(available) && collections.undoImported(client, task)
        task.undo = { restored: remove ? task.added.length : 0, skipped: remove ? 0 : task.added.length }
        task.phase = 'undone'
        store(id, task)
      })
    }
    let current = await snapshot(client, task)
    if (task.phase === 'apply') {
      if (!current || (reconcile(id, task, current) && task.stamp && task.stamp !== current.stamp)) abandon(id, task, current)
      else if (task.phase === 'apply') {
        task.skipped += task.remaining.length
        task.remaining = []
        task.phase = 'done'
        store(id, task)
      }
    }
    if (!task.undo) {
      task.undo = { restored: 0, skipped: task.unconfirmed, remaining: [...task.added], pending: null }
      task.phase = 'undo'
      store(id, task)
    }
    const eligible = new Set(task.books.filter(available).map(book => book.id))
    if (!current || task.tainted || task.undo.remaining.some(book => !eligible.has(book)))
      return undoSkipped(id, task)
    if (task.undo.pending) {
      const { ids, before, after } = task.undo.pending
      if (current.stamp === after) {
        task.undo.restored += ids.length
        task.undo.remaining = without(task.undo.remaining, ids)
        task.stamp = current.stamp
      } else if (current.stamp !== before) return undoSkipped(id, task)
      task.undo.pending = null
      store(id, task)
    }
    if (current.stamp !== task.stamp) return undoSkipped(id, task)
    while (task.undo.remaining.length) {
      check(!signal.aborted, 408, 'Collection undo is still pending')
      const ids = task.undo.remaining.slice(0, batchSize)
      const after = changedSnapshot(current, ids, true)
      task.undo.pending = { ids, before: current.stamp, after }
      store(id, task)
      try {
        await collections.membership(client, task.target, ids, 'DELETE', current)
      } catch (error) {
        if (otherTargets.has(error.status)) return undoSkipped(id, task)
        throw error
      }
      current = await snapshot(client, task)
      if (current?.stamp !== after) return undoSkipped(id, task)
      task.undo.restored += ids.length
      task.undo.remaining = without(task.undo.remaining, ids)
      task.undo.pending = null
      task.stamp = current.stamp
      store(id, task)
    }
    task.phase = 'undone'
    store(id, task)
  }

  async function undo(client, id, available, signal) {
    for (const task of load(id)) {
      if (task.phase !== 'undone') await undoTarget(client, id, task, available, signal)
    }
    return load(id).reduce((total, task) => ({
      restored: total.restored + (task.undo?.restored ?? 0),
      skipped: total.skipped + (task.undo?.skipped ?? 0),
    }), { restored: 0, skipped: 0 })
  }

  function pendingBooks(id) {
    return [...new Set(load(id).flatMap(task => task.books.map(book => book.id)))]
  }

  return { prepare, summary, apply, undo, pendingBooks }
}

