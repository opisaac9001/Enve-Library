import { creditRoles } from './comic-credits.mjs'
import { check, digest, integer } from './common.mjs'
import { canImportCovers, coverKeys, coversMatch } from './cover-transfer.mjs'

const lists = new Set(['authors', 'genres', 'moods', 'tags'])
const lengths = { publisher: 240, seriesName: 240, language: 10, contentRating: 20 }
const keys = new Set([...lists, ...Object.keys(lengths), 'publishedDate', 'seriesTotal', 'ageRating'])
const fold = value => value.trim().toLowerCase()
const empty = value => value == null || value === '' || (Array.isArray(value) && !value.length)
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)

export function canBulkEdit(permissions) {
  return !!permissions && !permissions.demoUser && (permissions.admin === true || permissions.canBulkEditMetadata === true)
}

function name(value, limit) {
  check(typeof value === 'string' && value.trim() && value.length <= limit && !/[\x00-\x1f\x7f<>]/.test(value))
  return value.trim()
}

function operation(key, change) {
  check(keys.has(key) && change && typeof change === 'object' && !Array.isArray(change))
  const { action, value } = change
  check(Object.keys(change).every(field => ['action', 'value'].includes(field)))
  if (action === 'clear') {
    check(value === undefined)
    return { key, action }
  }
  if (lists.has(key)) {
    check(['set', 'add', 'remove'].includes(action) && Array.isArray(value) && value.length && value.length <= 80)
    const names = value.map(item => name(item, key === 'tags' ? 100 : 120))
    check(new Set(names.map(fold)).size === names.length)
    check(key !== 'tags' || names.every(value => !value.includes(',')))
    return { key, action, value: names }
  }
  check(action === 'set')
  if (key === 'publishedDate') {
    check(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !value.startsWith('0000'))
    const date = new Date(value)
    check(Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value)
  } else if (key === 'seriesTotal') integer(value, 1, 1000000)
  else if (key === 'ageRating') integer(value, 0, 255)
  else return { key, action, value: name(value, lengths[key]) }
  return { key, action, value }
}

const importedText = { title: 300, subtitle: 300 }

export function importMetadataValue(key, value) {
  if (empty(value)) return null
  try {
    if (key === 'narrator' || Object.hasOwn(creditRoles, key)) return { ...operation('authors', { action: 'set', value }), key }
    if (Object.hasOwn(importedText, key)) value = name(value, importedText[key])
    else if (key === 'description') {
      check(typeof value === 'string' && value.length <= 10000 && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value))
      value = value.replace(/<[^>]*>/g, ' ').trim()
      check(value)
    } else if (key === 'seriesNumber') check(Number.isFinite(value) && value >= 0 && value <= 100000)
    else if (key === 'pageCount') integer(value, 1, 1000000)
    else if (key === 'isbn10') check(typeof value === 'string' && /^\d{9}[\dX]$/.test(value))
    else if (key === 'isbn13') check(typeof value === 'string' && /^\d{13}$/.test(value))
    else if (key === 'openlibraryId') check(typeof value === 'string' && /^OL\d{1,15}[MW]$/.test(value))
    else if (key === 'googleId') check(typeof value === 'string' && /^[\w-]{1,80}$/.test(value))
    else if (key === 'audibleId') {
      check(typeof value === 'string' && /^[a-zA-Z0-9]{10}$/.test(value))
      value = value.toUpperCase()
    } else if (key === 'applebooksId') check(typeof value === 'string' && /^\d{1,18}$/.test(value))
    else return operation(key, { action: 'set', value })
    return { key, action: 'set', value }
  } catch (error) {
    if (error.status !== 400) throw error
    return null
  }
}

function ordered(key, values) {
  return key === 'authors' ? values : [...values].sort()
}

function nextValue({ key, action, value }, before) {
  if (action === 'clear') return lists.has(key) ? [] : null
  if (!lists.has(key)) return value
  if (action === 'set') return ordered(key, value)
  if (action === 'remove') {
    const remove = new Set(value.map(fold))
    return before.filter(item => !remove.has(fold(item)))
  }
  const existing = new Set(before.map(fold))
  const result = [...before, ...value.filter(item => !existing.has(fold(item)))]
  check(result.length <= 80, 400, 'An edition would have more than 80 entries in one field')
  return ordered(key, result)
}

async function readItem(client, id, operations, library, covers, signal) {
  // The batch listing omits individual metadata locks.
  const book = await client.get('books/' + id)
  const data = book.metadata
  check(book.id === id && data && Number.isSafeInteger(book.libraryId), 502)
  check(library === undefined || book.libraryId === library, 404, 'Edition is outside the destination library')
  const fields = await Promise.all(operations.map(op => {
    const key = op.key
    if (coverKeys.includes(key)) {
      check(covers, 409, 'Cover import is unavailable')
      return covers.read(client, book, op, signal)
    }
    const source = key === 'genres' ? 'categories' : key
    const lock = data[source + 'Locked']
    const locked = data.allMetadataLocked || (client.applyMetadata ? lock === true : lock !== false)
    const raw = data[source]
    if (lists.has(key)) check(raw == null || (Array.isArray(raw) && raw.every(item => typeof item === 'string')), 502)
    const before = lists.has(key) ? ordered(key, raw ?? []) : raw ?? null
    const next = locked ? before : nextValue(op, before)
    const preserved = op.fill && !empty(before) && !equal(before, next)
    const after = locked || preserved ? before : next
    return { key, before, after, status: locked ? 'locked' : preserved ? 'preserved' : equal(before, after) ? 'unchanged' : 'change' }
  }))
  const untouched = [...keys].filter(key => !operations.some(op => op.key === key)).map(key => {
    const value = data[key === 'genres' ? 'categories' : key]
    return lists.has(key) ? ordered(key, value ?? []) : value ?? null
  })
  const stable = key => operations.some(op => op.key === key) ? null : data[key]
  const identity = digest(JSON.stringify([book.libraryId, book.primaryFile?.id, stable('title'), stable('seriesNumber'), untouched]))
  return { id, title: data.title || book.title || 'Book ' + id, identity, fields }
}

export async function authorizeBulkEdit(client) {
  const account = await client.get('users/me')
  check(account.id === client.user, 401)
  check(canBulkEdit(account.permissions), 403)
  return account
}

async function snapshot(client, ids, operations) {
  const items = []
  for (let i = 0; i < ids.length; i += 5) {
    const batch = ids.slice(i, i + 5)
    items.push(...await Promise.all(batch.map(id => readItem(client, id, operations))))
  }
  return items
}

function patch(item, operations) {
  const body = {}
  // Grimmory shares one merge switch for authors and genres.
  const mergeCredits = operations.every(op => !['authors', 'genres'].includes(op.key) || op.action === 'add')
  for (const [index, { key, before, after, status }] of item.fields.entries()) {
    if (status !== 'change' || coverKeys.includes(key)) continue
    if (operations[index].action === 'add' && (mergeCredits || key === 'tags' || key === 'moods')) {
      const flag = key === 'tags' ? 'mergeTags' : key === 'moods' ? 'mergeMoods' : 'mergeCategories'
      body[flag] = true
      body[key] = after.filter(value => !before.includes(value))
    } else if (after === null || (Array.isArray(after) && !after.length))
      body['clear' + key[0].toUpperCase() + key.slice(1)] = true
    else body[key] = after
  }
  return body
}

function verify(before, current) {
  if (before.identity !== current.identity) return 'unverified'
  let saved = 0
  let pending = 0
  for (const [i, field] of before.fields.entries()) {
    const value = current.fields[i].before
    if (equal(field.after, value) || (coverKeys.includes(field.key) && coversMatch(field.after, value))) {
      if (field.status === 'change') saved++
    } else if (equal(field.before, value)) pending++
    else return 'unverified'
  }
  return pending === 0 ? 'updated' : saved ? 'partial' : 'failed'
}

function writeFields(client, rows, body) {
  if (client.applyMetadata) return client.applyMetadata(rows)
  return client.put('books/bulk-edit-metadata', { bookIds: rows.map(row => row.id), ...body })
}

export function metadataEditor(editMetadata, covers) {
  const writing = new Set()

  async function single(client, catalog, id, body) {
    check(!writing.has(id), 409, 'This edition is being edited')
    writing.add(id)
    try {
      return await editMetadata(client, catalog, id, body)
    } finally {
      writing.delete(id)
    }
  }

  async function batch(client, body, apply) {
    await authorizeBulkEdit(client)
    check(body && Object.keys(body).every(key => ['bookIds', 'changes', 'revision'].includes(key)))
    const { bookIds, changes, revision } = body
    check(Array.isArray(bookIds) && bookIds.length && bookIds.length <= 50)
    check(new Set(bookIds).size === bookIds.length)
    for (const id of bookIds) integer(id)
    check(changes && typeof changes === 'object' && !Array.isArray(changes) && Object.keys(changes).length)
    const operations = Object.keys(changes).sort().map(key => operation(key, changes[key]))
    if (apply) {
      check(typeof revision === 'string' && /^[a-f0-9]{64}$/.test(revision))
      check(!bookIds.some(id => writing.has(id)), 409, 'Another batch is editing this selection')
      for (const id of bookIds) writing.add(id)
    }
    try {
      const items = await snapshot(client, bookIds, operations)
      const version = digest(JSON.stringify([client.user, operations, items]))
      if (!apply) return { revision: version, items: items.map(({ id, title, fields }) => ({ id, title, fields })) }
      check(revision === version, 409, 'Review the latest values before applying')
      const groups = new Map()
      const report = new Map()
      for (const item of items) {
        const body = patch(item, operations)
        const hasChanges = Object.keys(body).length > 0
        report.set(item.id, { id: item.id, title: item.title, status: hasChanges ? 'notAttempted' : 'skipped' })
        if (!hasChanges) continue
        const key = JSON.stringify(body)
        if (!groups.has(key)) groups.set(key, { body, rows: [] })
        groups.get(key).rows.push(item)
      }
      for (const { body, rows } of groups.values()) {
        const ids = rows.map(item => item.id)
        let sent = false
        try {
          await authorizeBulkEdit(client)
          if (!equal(rows, await snapshot(client, ids, operations))) {
            for (const id of ids) report.get(id).status = 'failed'
            continue
          }
          sent = true
          await writeFields(client, rows, body)
        } catch {
          if (sent) for (const id of ids) report.get(id).status = 'unverified'
          break
        }
        // Grimmory returns 204 even when one transaction failed.
        for (let i = 0; i < rows.length; i += 5) {
          const batch = rows.slice(i, i + 5)
          const results = await Promise.allSettled(batch.map(item => readItem(client, item.id, operations)))
          for (const [index, item] of batch.entries()) {
            const result = results[index]
            report.get(item.id).status = result.status === 'fulfilled' ? verify(item, result.value) : 'unverified'
          }
        }
      }
      return { items: [...report.values()] }
    } finally {
      if (apply) for (const id of bookIds) writing.delete(id)
    }
  }
  async function writeOverlay(client, library, item, operations, recordSending, signal, capture) {
    const { id } = item
    check(!writing.has(id), 409, 'This edition is being edited')
    writing.add(id)
    try {
      const account = await authorizeBulkEdit(client)
      const images = item.fields.filter(field => field.status === 'change' && coverKeys.includes(field.key))
      check(!images.length || (covers && canImportCovers(account)), 403, 'Cover editing permission changed')
      const current = await readItem(client, id, operations, library, covers, signal)
      if (!equal(item, current)) return 'stale'
      const fields = patch(item, operations)
      recordSending()
      try {
        if (client.applyMetadata) await client.applyMetadata([item], capture)
        else {
          if (Object.keys(fields).length) await writeFields(client, [item], fields)
          for (const image of images) await covers.write(client, library, id, image, signal)
        }
      } catch {
        // Read back because a response can be lost after the write.
      }
      return await readOverlayResult(client, library, item, operations, signal)
    } finally {
      writing.delete(id)
    }
  }

  async function readOverlayResult(client, library, item, operations, signal) {
    try {
      const current = await readItem(client, item.id, operations, library, covers, signal)
      return verify(item, current)
    } catch (error) {
      return [403, 404].includes(error.status) ? 'unverified' : 'sending'
    }
  }

  return { single, batch, writeOverlay, readOverlayResult,
    readOverlay: (client, id, operations, library, signal) => readItem(client, id, operations, library, covers, signal) }
}
