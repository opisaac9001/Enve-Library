import { check, digest } from './common.mjs'

const pageSize = 8
const statusFor = status => {
  if (status === 'read' || status === 'skimmed') return 'Finished'
  if (status === 'unread' || status === 'want_to_read') return 'ReadyToRead'
  return 'Reading'
}

function primary(book) {
  return book?.files.find(file => file.role === 'primary' && file.kind === 'EPUB' && !file.folder)
}

function projected(id, change, state) {
  const { status, edited } = change
  const info = { TimesStartedReading: status === 'ReadyToRead' ? 0 : 1, ...state?.StatusInfo,
    Status: status, LastModified: edited }
  if (status === 'Finished') info.LastTimeFinished = edited
  else delete info.LastTimeFinished
  const latest = value => Date.parse(value) > Date.parse(edited) ? value : edited
  return {
    Created: edited, ...state, EntitlementId: String(id), StatusInfo: info,
    LastModified: latest(state?.LastModified), PriorityTimestamp: latest(state?.PriorityTimestamp),
  }
}

export function koboStatus(db, catalog, sharing) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS kobo_status(
      id INTEGER PRIMARY KEY AUTOINCREMENT, user INTEGER NOT NULL, book INTEGER NOT NULL,
      status TEXT NOT NULL, edited TEXT NOT NULL, UNIQUE(user,book)
    );
    CREATE TABLE IF NOT EXISTS kobo_status_queue(
      device INTEGER REFERENCES device_keys(id) ON DELETE CASCADE,
      change INTEGER REFERENCES kobo_status(id) ON DELETE CASCADE,
      cursor TEXT, retryAt INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(device,change)
    );
    CREATE INDEX IF NOT EXISTS kobo_status_change ON kobo_status_queue(change);
    CREATE INDEX IF NOT EXISTS kobo_status_ack ON kobo_status_queue(device,cursor);
  `)
  const find = db.prepare('SELECT id, status, edited FROM kobo_status WHERE user=? AND book=?')
  const replace = db.prepare('INSERT OR REPLACE INTO kobo_status(user,book,status,edited) VALUES(?,?,?,?)')
  const enqueue = db.prepare(`INSERT INTO kobo_status_queue(device,change)
    SELECT id,? FROM device_keys WHERE user=? AND kind='kobo' AND expires>?`)
  const ack = db.prepare('DELETE FROM kobo_status_queue WHERE device=? AND cursor=?')
  const pending = db.prepare(`SELECT s.id,s.book FROM kobo_status_queue q JOIN kobo_status s ON s.id=q.change
    WHERE q.device=? AND s.user=? AND q.retryAt<=?
    AND NOT EXISTS (SELECT 1 FROM kobo_replacements r WHERE r.device=q.device AND r.book=s.book AND r.confirmed IS NULL)
    ORDER BY q.change LIMIT ?`)
  const remove = db.prepare('DELETE FROM kobo_status_queue WHERE device=? AND change=?')
  const offer = db.prepare('UPDATE kobo_status_queue SET cursor=?,retryAt=0 WHERE device=? AND change=?')
  const defer = db.prepare('UPDATE kobo_status_queue SET retryAt=? WHERE device=? AND change=?')
  const active = db.prepare("SELECT 1 FROM device_keys WHERE id=? AND user=? AND kind='kobo' AND expires>?")

  function record(user, book, readStatus, automatic) {
    if (!primary(book)) return
    const status = statusFor(readStatus.status)
    const prior = find.get(user, book.id)
    // Only replace an earlier Enve override. Grimmory already handles ordinary Kobo progress.
    if ((automatic && !prior) || prior?.status === status) return
    const row = replace.run(user, book.id, status, readStatus.updatedAt)
    enqueue.run(row.lastInsertRowid, user, Date.now())
  }

  function acknowledge(device, cursor) {
    if (cursor) ack.run(device, digest(cursor))
  }

  async function state(client, book, value) {
    const { user } = client
    if (!find.get(user, book.id) || !sharing(user) || !primary(book)) return value
    const visible = await catalog.koboBooks(client, [book.id])
    const change = find.get(user, book.id)
    if (!change || !sharing(user) || primary(visible.get(book.id))?.version !== primary(book).version) return value
    const states = Array.isArray(value) ? value : value?.ReadingStates
    if (!Array.isArray(states) || states.length > 1 || (states.length && states[0]?.EntitlementId !== String(book.id))) return value
    const updated = [projected(book.id, change, states[0])]
    return Array.isArray(value) ? updated : { ...value, ReadingStates: updated }
  }

  async function updatePage(client, device, page, next, last, read, copy) {
    const { user } = client
    if (!sharing(user)) return false
    const rows = last ? pending.all(device, user, Date.now(), pageSize + 1) : []
    const batch = rows.slice(0, pageSize)
    const targets = new Map()
    const removed = new Set()
    for (const entry of page) {
      const item = entry.ChangedReadingState ?? entry.NewEntitlement ?? entry.ChangedEntitlement ?? entry.DeletedEntitlement
      const id = Number(item?.BookEntitlement?.Id ?? item?.ReadingState?.EntitlementId)
      if (!Number.isSafeInteger(id) || id <= 0 || !find.get(user, id)) continue
      if (entry.DeletedEntitlement || item.BookEntitlement?.IsRemoved) removed.add(id)
      else if (item.ReadingState?.EntitlementId === String(id) || (entry.NewEntitlement && !item.ReadingState)) {
        if (!targets.has(id)) targets.set(id, [])
        targets.get(id).push(item)
      }
    }
    const ids = [...new Set([...targets.keys(), ...batch.map(row => row.book)])]
    if (!ids.length) return false
    const visible = new Map()
    for (let i = 0; i < ids.length; i += 50) {
      for (const [id, book] of await catalog.koboBooks(client, ids.slice(i, i + 50))) visible.set(id, book)
    }
    const eligible = id => !removed.has(id) && primary(visible.get(id))
    const deadline = AbortSignal.timeout(6000)
    const extra = new Map()
    await Promise.all(batch.map(async ({ book, id }) => {
      if (!eligible(book) || targets.has(book)) return
      try {
        const value = await read(book, deadline)
        const states = Array.isArray(value) ? value : value?.ReadingStates
        check(Array.isArray(states) && (states.length === 0 || (states.length === 1 && states[0]?.EntitlementId === String(book))), 502)
        extra.set(book, states[0])
      } catch {
        defer.run(Date.now() + 60000, device, id)
      }
    }))
    check(active.get(device, user, Date.now()), 401)
    if (!sharing(user)) return false
    const token = next && digest(next)
    for (const id of ids) {
      const change = find.get(user, id)
      if (!change) continue
      if (!targets.has(id) && !batch.some(row => row.id === change.id)) continue
      const file = eligible(id)
      if (!file) {
        remove.run(device, change.id)
        continue
      }
      const delivery = copy(id)
      if (delivery?.pending) continue
      if (delivery && ![file.version, 'plain-' + file.version].includes(delivery.version)) {
        defer.run(Date.now() + 60000, device, change.id)
        continue
      }
      if (targets.has(id)) {
        for (const item of targets.get(id)) item.ReadingState = projected(id, change, item.ReadingState)
      } else if (extra.has(id)) {
        const state = extra.get(id)
        if (state && delivery?.replacedAt && Date.parse(state.CurrentBookmark?.LastModified) < Date.parse(delivery.replacedAt))
          delete state.CurrentBookmark
        page.push({ ChangedReadingState: { ReadingState: projected(id, change, state) } })
      } else continue
      if (token) offer.run(token, device, change.id)
    }
    return !!next && rows.length > pageSize
  }

  return { record, acknowledge, state, updatePage }
}
