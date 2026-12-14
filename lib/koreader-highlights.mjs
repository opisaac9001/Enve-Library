import { check, digest, integer, transaction } from './common.mjs'
import { text } from '../vendor/club/http.mjs'
import { editTime, markIdentity, trashAnnotation } from './marks.mjs'
import { highlightPositions } from './koreader-positions.mjs'

const styles = ['highlight', 'underline', 'strikethrough', 'invert', 'squiggly']
const keyPattern = /^[0-9a-f]{32}$/
const revisionPattern = /^[0-9a-f]{64}$/
const colorPattern = /^#[0-9a-f]{6}$/i
const pageSize = 10

function changes(input, ack) {
  check(Array.isArray(input) && input.length && input.length <= (ack ? 50 : 4))
  const keys = new Set()
  return input.map(item => {
    check(typeof item?.key === 'string' && keyPattern.test(item.key) && !keys.has(item.key))
    keys.add(item.key)
    const { key, revision, deleted } = item
    if (ack || deleted || revision != null) check(typeof revision === 'string' && revisionPattern.test(revision))
    if (ack) return { key, revision }
    if (deleted === true) return { key, revision, deleted }
    check(deleted == null || deleted === false)
    check(styles.includes(item.style) && typeof item.color === 'string' && colorPattern.test(item.color))
    return {
      key, revision, start: text(item.start, 4096), finish: text(item.finish, 4096),
      text: text(item.text, 4096), note: text(item.note, 4000, false), chapter: text(item.chapter, 500, false),
      style: item.style, color: item.color,
    }
  })
}

export const revisionOf = row => digest(JSON.stringify([row.mark, row.data]))

export function koreaderHighlights(db, resolve, updates) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS koreader_marks (
      user INTEGER, book INTEGER, edition TEXT, external TEXT, mark INTEGER PRIMARY KEY,
      UNIQUE(user, book, edition, external)
    );
    CREATE INDEX IF NOT EXISTS koreader_mark_page ON koreader_marks(user,book,edition,mark);
    CREATE TABLE IF NOT EXISTS koreader_mark_retries (
      device INTEGER REFERENCES device_keys(id) ON DELETE CASCADE,
      link TEXT REFERENCES koreader_sharing(link) ON DELETE CASCADE,
      mark INTEGER REFERENCES marks(id) ON DELETE CASCADE,
      offered INTEGER DEFAULT 0, PRIMARY KEY(device,link,mark)
    );
    CREATE INDEX IF NOT EXISTS koreader_retry_mark ON koreader_mark_retries(mark);
    CREATE INDEX IF NOT EXISTS koreader_retry_link ON koreader_mark_retries(link);
    CREATE TRIGGER IF NOT EXISTS koreader_clear_mark_retry AFTER UPDATE OF data ON marks BEGIN
      DELETE FROM koreader_mark_retries WHERE mark=new.id;
    END;
    CREATE TABLE IF NOT EXISTS koreader_mark_receipts (
      device INTEGER REFERENCES device_keys(id) ON DELETE CASCADE,
      link TEXT REFERENCES koreader_documents(link_id) ON DELETE CASCADE ON UPDATE CASCADE,
      mark INTEGER REFERENCES koreader_marks(mark) ON DELETE CASCADE,
      offered TEXT, accepted TEXT, request TEXT, PRIMARY KEY(device,link,mark)
    );
  `)
  const grant = db.prepare('SELECT grant_id FROM koreader_sharing WHERE link=?')
  const key = db.prepare("SELECT user FROM device_keys WHERE id=? AND kind='koreader' AND expires>?")
  const known = db.prepare(`SELECT k.mark,m.data,r.offered,r.accepted,r.request FROM koreader_marks k
    LEFT JOIN marks m ON m.id=k.mark
    LEFT JOIN koreader_mark_receipts r ON r.mark=k.mark AND r.device=? AND r.link=?
    WHERE k.user=? AND k.book=? AND k.edition=? AND k.external=?`)
  const acknowledge = db.prepare(`INSERT OR REPLACE INTO koreader_mark_receipts(device,link,mark,accepted,request)
    VALUES(?,?,?,?,?)`)
  const offer = db.prepare(`INSERT INTO koreader_mark_receipts(device,link,mark,offered) VALUES(?,?,?,?)
    ON CONFLICT(device,link,mark) DO UPDATE SET offered=excluded.offered`)
  const create = db.prepare("INSERT INTO marks(user,book,edition,kind,identity,data) VALUES(?,?,?,'annotations',?,?)")
  const update = db.prepare('UPDATE marks SET identity=?, data=? WHERE id=?')
  const assign = db.prepare('INSERT INTO koreader_marks(user,book,edition,external,mark) VALUES(?,?,?,?,?)')
  const duplicate = db.prepare("SELECT id FROM marks WHERE user=? AND book=? AND edition=? AND kind='annotations' AND identity=?")
  const register = db.prepare(`INSERT OR IGNORE INTO koreader_marks(user,book,edition,external,mark)
    SELECT user,book,edition,lower(hex(randomblob(16))),id FROM marks
    WHERE user=? AND book=? AND edition=? AND kind='annotations' AND id>? AND data->>'deletedAt' IS NULL
    ORDER BY id LIMIT ?`)
  const retrySent = db.prepare('UPDATE koreader_mark_retries SET offered=1 WHERE device=? AND link=? AND mark=?')
  const retryDone = db.prepare('DELETE FROM koreader_mark_retries WHERE device=? AND link=? AND mark=? AND offered=1')
  const next = db.prepare(`SELECT k.mark,k.external,m.data,r.accepted,retry.mark AS retry FROM koreader_marks k
    LEFT JOIN marks m ON m.id=k.mark
    LEFT JOIN koreader_mark_receipts r ON r.mark=k.mark AND r.device=? AND r.link=?
    LEFT JOIN koreader_mark_retries retry ON retry.mark=k.mark AND retry.device=? AND retry.link=?
    WHERE k.user=? AND k.book=? AND k.edition=? AND k.mark>?
    ORDER BY k.mark LIMIT ?`)

  return async function exchange(client, document, body) {
    check(body && typeof body === 'object' && Object.keys(body).length === 1)
    const { row, book, file } = await resolve(client, document)
    const { user } = client
    const permission = grant.get(row.link_id)
    check(permission && file.kind === 'EPUB', 403, 'Enable highlight sync for this document')
    check(key.get(client.syncKey, Date.now())?.user === user, 401)
    const device = [client.syncKey, row.link_id]
    const scope = [user, book.id, file.version]
    const positions = highlightPositions(client, book, file)
    const lookup = external => known.get(...device, ...scope, external)

    async function recheck() {
      const current = await resolve(client, document)
      check(current.row.link_id === row.link_id && grant.get(row.link_id)?.grant_id === permission.grant_id, 409)
      check(key.get(client.syncKey, Date.now())?.user === user, 401)
    }
    if (body.hello === true) return { scope: digest(JSON.stringify(scope)) }

    if (body.recover) {
      check(Array.isArray(body.recover) && body.recover.length <= 50)
      const results = body.recover.map(external => {
        check(typeof external === 'string' && keyPattern.test(external))
        const prior = lookup(external)
        if (!prior) return { key: external, status: 'missing' }
        if (prior.request && prior.accepted === revisionOf(prior))
          return { key: external, status: 'saved', revision: prior.accepted }
        return { key: external, status: 'conflict' }
      })
      return { results }
    }

    if (body.ack) {
      const rows = changes(body.ack, true)
      transaction(db, () => {
        for (const item of rows) {
          const prior = lookup(item.key)
          if (prior?.offered === item.revision && revisionOf(prior) === item.revision) {
            acknowledge.run(...device, prior.mark, item.revision, prior.accepted === item.revision ? prior.request : null)
            retryDone.run(...device, prior.mark)
          }
        }
      })
      return { results: [] }
    }

    if (body.changes) {
      const incoming = changes(body.changes, false)
      const locators = new Map()
      for (const item of incoming) {
        if (!item.deleted) locators.set(item.key, await positions.incoming(item))
      }
      await recheck()
      let modified = false
      const results = transaction(db, () => incoming.map(item => {
        const prior = lookup(item.key)
        const current = prior && revisionOf(prior)
        const request = digest(JSON.stringify(item))
        const conflict = { key: item.key, status: 'conflict' }
        const previous = prior?.data && JSON.parse(prior.data)
        const position = locators.get(item.key)
        const status = item.deleted || position ? 'saved' : 'approximate'
        if (prior && request === prior.request && current === prior.accepted)
          return { key: item.key, revision: current, status }
        if (prior ? !previous || previous.deletedAt || item.revision !== current ||
            (current !== prior.accepted && current !== prior.offered) : item.revision != null) return conflict

        if (item.deleted) {
          trashAnnotation(db, prior.mark, previous)
        } else {
          const now = previous ? editTime(previous) : new Date().toISOString()
          const before = previous?.locator
          const samePassage = before && position && before.href === position.href && previous.text === item.text &&
            before.locations.progression === position.locations.progression && before.text?.highlight === position.text.highlight
          const data = {
            ...previous, bookId: book.id, bookFileId: file.id, origin: previous?.origin ?? (previous ? 'enve' : 'koreader'),
            text: item.text, note: item.note, style: item.style, color: item.color, chapterTitle: item.chapter,
            createdAt: previous?.createdAt ?? now, updatedAt: now, locator: samePassage ? before : position ?? undefined,
          }
          if (previous?.locator && !position) return conflict
          const identity = position ? markIdentity(data) : digest(JSON.stringify([item.start, item.finish, item.text]))
          const other = duplicate.get(...scope, identity)
          if (other && other.id !== prior?.mark) return conflict
          if (prior) update.run(identity, JSON.stringify(data), prior.mark)
          else {
            const result = create.run(...scope, identity, JSON.stringify(data))
            assign.run(...scope, item.key, result.lastInsertRowid)
          }
        }
        const saved = lookup(item.key)
        const revision = revisionOf(saved)
        acknowledge.run(...device, saved.mark, revision, request)
        modified = true
        return { key: item.key, revision, status }
      }))
      if (modified) updates.publish(user, 'book')
      return { results }
    }

    const after = integer(body.after, 0)
    register.run(...scope, after, pageSize + 1)
    const rows = next.all(...device, ...device, ...scope, after, pageSize + 1)
    const items = []
    let skipped = 0
    const pending = []
    for (const entry of rows.slice(0, pageSize)) {
      const revision = revisionOf(entry)
      if (!entry.retry && entry.accepted === revision) continue
      const data = entry.data && JSON.parse(entry.data)
      const item = { key: entry.external, revision }
      if (!data || data.deletedAt) item.deleted = true
      else {
        const range = await positions.outgoing(data)
        if (!range) {
          skipped++
          continue
        }
        Object.assign(item, range, {
          text: data.text, ...(data.note && { note: data.note }), ...(data.chapterTitle && { chapter: data.chapterTitle }),
          color: colorPattern.test(data.color) ? data.color : '#F6F3B3',
          style: styles.includes(data.style) ? data.style : 'highlight',
        })
      }
      items.push(item)
      pending.push([entry, revision])
    }
    await recheck()
    transaction(db, () => {
      for (const [entry, revision] of pending) {
        const current = lookup(entry.external)
        check(current && revisionOf(current) === revision, 409, 'Highlight changed during sync')
        offer.run(...device, entry.mark, revision)
        if (entry.retry) retrySent.run(...device, entry.mark)
      }
    })
    return { items, skipped, ...(rows.length > pageSize && { next: rows[pageSize - 1].mark }) }
  }
}
