import { check, digest, transaction } from './common.mjs'
import { koboPassages } from './kobo-marks.mjs'
import { toKoboRange } from './kobo-ranges.mjs'
import { revisionOf } from './koreader-highlights.mjs'
import { highlightPositions } from './koreader-positions.mjs'

const stale = 'The highlight or reader connection changed. Refresh sync details.'
const retryable = new Set(['pending', 'offered', 'synced'])

async function verify(match) {
  try {
    return await match() ? null : 'unmatched'
  } catch (error) {
    if ([401, 403].includes(error.status)) throw error
    return 'unavailable'
  }
}

export function annotationSync(db, catalog, highlights) {
  const find = db.prepare("SELECT edition,data FROM marks WHERE id=? AND user=? AND kind='annotations'")
  const devices = db.prepare(`SELECT id,label,kind,created FROM device_keys
    WHERE user=? AND expires>? AND kind IN ('kobo','koreader') ORDER BY kind,id LIMIT 8`)
  const links = db.prepare(`SELECT d.link_id AS link,d.method,d.version,s.grant_id,r.accepted,r.offered,q.offered AS retry
    FROM koreader_documents d LEFT JOIN koreader_sharing s ON s.link=d.link_id
    LEFT JOIN koreader_mark_receipts r ON r.link=d.link_id AND r.device=? AND r.mark=?
    LEFT JOIN koreader_mark_retries q ON q.link=d.link_id AND q.device=? AND q.mark=?
    WHERE d.user=? AND d.book=? AND d.file=? ORDER BY d.method,d.link_id LIMIT 50`)
  const delivery = db.prepare(`SELECT d.version, x.revision, x.confirmed, b.known, b.offered, i.external,
      l.mark AS linked, q.offered AS retry, q.nonce
    FROM kobo_deliveries d LEFT JOIN kobo_replacements x USING(device,book)
    LEFT JOIN kobo_mark_books b ON b.device=d.device AND b.book=d.book AND b.edition=d.version
    LEFT JOIN kobo_mark_ids i ON i.mark=?
    LEFT JOIN kobo_mark_links l ON l.device=d.device AND l.book=d.book AND l.mark=i.mark
    LEFT JOIN kobo_mark_retries q ON q.device=d.device AND q.book=d.book AND q.mark=?
    WHERE d.device=? AND d.book=?`)
  const settings = db.prepare('SELECT send,revision FROM kobo_mark_settings WHERE user=?')
  const chapter = db.prepare('SELECT hash,spans FROM kobo_chapters WHERE device=? AND book=? AND href=?')
  const queueKobo = db.prepare(`INSERT OR REPLACE INTO kobo_mark_retries(device,book,mark,nonce)
    VALUES(?,?,?,lower(hex(randomblob(16))))`)
  const queueKo = db.prepare('INSERT OR REPLACE INTO koreader_mark_retries(device,link,mark) VALUES(?,?,?)')

  function connections(user, row, mark, permissions) {
    const rows = []
    const prefs = settings.get(user)
    for (const device of devices.all(user, Date.now())) {
      const { id, created, label, kind } = device
      const base = { deviceId: id, label, protocol: kind, created }
      if (kind === 'koreader') {
        if (!permissions.admin && !permissions.canSyncKoReader) continue
        const documents = links.all(id, mark.id, id, mark.id, user, row.book, mark.bookFileId)
        if (!documents.length) rows.push({ ...base, state: 'unlinked' })
        for (const doc of documents) {
          const state = doc.version !== row.edition ? 'edition' : !doc.grant_id ? 'disabled' : null
          rows.push({ ...base, ...doc, state })
        }
      } else if (permissions.admin || permissions.canSyncKobo) {
        const copy = delivery.get(mark.id, mark.id, id, row.book)
        let state
        if (!copy) state = 'download'
        else if (copy.revision && !copy.confirmed) state = 'replacement'
        else if (copy.version === 'plain-' + row.edition) state = 'kepub'
        else if (copy.version !== row.edition) state = 'edition'
        else if (!prefs?.send && !copy.linked) state = 'disabled'
        const known = new Map(JSON.parse(copy?.known ?? '[]'))
        const offered = new Map(JSON.parse(copy?.offered ?? '[]'))
        rows.push({ ...base, ...copy, settings: prefs?.revision, state,
          accepted: known.get(copy?.external), offered: offered.get(copy?.external), known: undefined })
      }
    }
    return rows
  }

  async function inspect(client, row, mark, book, file, targets) {
    const kobo = targets.filter(t => t.protocol === 'kobo')
    const failures = new Map()
    if (kobo.length) {
      let shelved
      try {
        shelved = (await catalog.koboBooks(client, [row.book])).get(row.book)
      } catch (error) {
        if (error.status !== 404) throw error
      }
      const cache = {}
      for (const target of kobo) {
        if (!shelved) failures.set(target.deviceId, 'shelf')
        else if (file.role !== 'primary' || file.folder || book.files.filter(f => f.kind === 'EPUB').length !== 1)
          failures.set(target.deviceId, 'edition')
        else if (!target.state && mark.locator?.text?.highlight) {
          const delivery = { chapter(href) {
            const map = chapter.get(target.deviceId, row.book, href)
            return map && { hash: map.hash, spans: JSON.parse(map.spans) }
          } }
          const issue = await verify(async () => {
            const { href } = mark.locator
            const found = (await koboPassages(client, book, delivery, new Set([href]), cache)).get(href)
            return found && toKoboRange(found, found.href, mark.locator, mark.text, mark.chapterTitle)
          })
          if (issue) failures.set(target.deviceId, issue)
        }
      }
    }
    if (mark.locator?.text?.highlight && targets.some(t => t.protocol === 'koreader' && !t.state)) {
      const issue = await verify(() => highlightPositions(client, book, file).outgoing(mark))
      if (issue) failures.set('koreader', issue)
    }
    return failures
  }

  return async function sync(client, id, retry) {
    const { user } = client
    const { row, book, file, mark } = await highlights.activeEdition(client, id)
    if (retry) {
      check(typeof retry.retryToken === 'string' && /^[a-f0-9]{64}$/.test(retry.retryToken))
      check(retry.expectedUpdatedAt === mark.updatedAt, 409, stale)
    }
    const account = await client.get('users/me')
    check(account.id === user, 401)
    check(file.kind === 'EPUB' && ['epub', 'kepub'].includes(file.format), 422)
    const permissions = account.permissions ?? {}
    const targets = connections(user, row, mark, permissions)
    const failures = await inspect(client, row, mark, book, file, targets)
    const { id: accountId, permissions: latest } = await client.get('users/me')
    check(accountId === user, 401)
    const visible = (await catalog.batch(client, [row.book])).get(row.book)
    check(visible?.files.some(f => f.id === file.id && f.version === row.edition), 404)
    const revision = revisionOf({ mark: id, data: row.data })
    return transaction(db, () => {
      const current = find.get(id, user)
      check(current?.edition === row.edition && current.data === row.data, 409, stale)
      check(JSON.stringify(connections(user, row, mark, latest ?? {})) === JSON.stringify(targets), 409, stale)
      let queued = false
      const items = targets.map(target => {
        const { deviceId, label, protocol, method } = target
        const item = { deviceId, label, protocol, method }
        const kobo = protocol === 'kobo'
        const stamp = kobo ? mark.updatedAt : revision
        let state = kobo ? failures.get(deviceId) ?? target.state : target.state ?? failures.get('koreader')
        if (!state) {
          if (!mark.locator?.text?.highlight) state = mark.positionStatus === 'exact' ? 'unmatched' : 'unplaced'
          else if (target.retry === 0) state = 'queued'
          else if (target.retry === 1 || (target.offered === stamp && target.accepted !== stamp)) state = 'offered'
          else state = target.accepted === stamp ? 'synced' : 'pending'
        }
        if (retryable.has(state)) {
          const token = digest(JSON.stringify([user, revision, target]))
          if (retry?.retryToken === token) {
            if (kobo) queueKobo.run(deviceId, row.book, id)
            else queueKo.run(deviceId, target.link, id)
            queued = true
            state = 'queued'
          } else item.retryToken = token
        }
        return { ...item, state }
      })
      check(!retry || queued, 409, stale)
      return { updatedAt: mark.updatedAt, positionStatus: mark.positionStatus, items }
    })
  }
}
