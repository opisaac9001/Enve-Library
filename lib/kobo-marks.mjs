import { randomUUID } from 'node:crypto'
import { check, digest, integer, timestamp, transaction } from './common.mjs'
import { text } from '../vendor/club/http.mjs'
import { locator } from './reading.mjs'
import { markIdentity, trashAnnotation } from './marks.mjs'
import { verifiedChapter } from './kepub.mjs'
import { fromKoboRange, toKoboRange } from './kobo-ranges.mjs'

const limit = 2000
const externalId = /^[A-Za-z0-9_-]{1,128}$/
const yellow = '#F6F3B3'

function updates(body) {
  const items = new Map()
  for (const field of ['updatedAnnotations', 'annotations', 'deletedAnnotations', 'deletedAnnotationIds', 'removedAnnotations']) {
    if (!(field in body)) continue
    const values = body[field]
    check(Array.isArray(values) && values.length <= 250)
    for (const item of values) {
      const id = typeof item === 'string' ? item : item?.id
      check(typeof id === 'string' && externalId.test(id))
      const remove = !['annotations', 'updatedAnnotations'].includes(field) ||
        [item.deleted, item.isDeleted, item.isRemoved, item._deleted].includes(true)
      const at = item.clientLastModifiedUtc ? timestamp(item.clientLastModifiedUtc) : null
      check((remove || at) && (!at || Date.parse(at) <= Date.now() + 300000))
      const prior = items.get(id)
      if (prior && (prior.at ?? 'z') > (at ?? 'z')) continue
      if (prior?.remove && at === prior.at) continue
      if (remove) {
        items.set(id, { id, remove, at })
        continue
      }
      check(['note', 'dogear', 'highlight'].includes(item.type))
      const span = item.location?.span
      const href = typeof span === 'string' ? span.split('#')[0] : span?.chapterFilename
      check(typeof href === 'string' && href && href.length <= 2048)
      const quote = text(item.highlightedText, 4096, false)
      check(quote ? item.type !== 'dogear' : item.type !== 'highlight')
      const color = item.highlightColor ?? yellow
      check(typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color))
      const title = text(span.chapterTitle, 300, false)
      items.set(id, { id, at, href, span, title, color, quote, note: text(item.noteText, 4000, false) })
    }
  }
  check(items.size <= 250 && Object.keys(body).some((key) =>
    ['updatedAnnotations', 'annotations', 'deletedAnnotations', 'deletedAnnotationIds', 'removedAnnotations'].includes(key)))
  return [...items.values()]
}

function eligible(book, version) {
  const files = book?.files.filter((file) => file.kind === 'EPUB')
  return files?.length === 1 && files[0].role === 'primary' && !files[0].folder && files[0].version === version
}

export async function koboPassages(client, book, delivery, hrefs, cache) {
  const chapters = new Map()
  if (!hrefs.size) return chapters
  check(hrefs.size <= 100, 413)
  const info = cache?.info ?? await client.get('epub/' + book.id + '/info?bookType=EPUB')
  if (cache) cache.info = info
  const spine = info.spine.filter((item) => item.linear !== false && ['application/xhtml+xml', 'text/html'].includes(item.mediaType))
  let remaining = 24 * 1024 * 1024
  for (const requested of hrefs) {
    let path
    try {
      path = decodeURIComponent(requested)
    } catch {
      continue
    }
    const matches = spine.filter((item) => item.href === requested || item.href === path || encodeURI(item.href) === requested)
    if (matches.length !== 1) continue
    const href = matches[0].href
    const chapter = await verifiedChapter(client, book, href, delivery.chapter, cache)
    if (!chapter) continue
    remaining -= Buffer.byteLength(chapter.text)
    check(remaining >= 0, 413)
    chapters.set(requested, { ...chapter, href, type: matches[0].mediaType })
  }
  return chapters
}

export function koboMarks(db, catalog, keys, retryPlain) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS kobo_mark_settings(
      user INTEGER PRIMARY KEY, send INTEGER NOT NULL, revision INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS kobo_mark_ids(
      user INTEGER, book INTEGER, edition TEXT, external TEXT, mark INTEGER UNIQUE REFERENCES marks(id) ON DELETE SET NULL,
      PRIMARY KEY(user, book, edition, external)
    );
    CREATE TABLE IF NOT EXISTS kobo_mark_versions(
      user INTEGER, book INTEGER, edition TEXT, revision INTEGER NOT NULL, PRIMARY KEY(user, book, edition)
    );
    CREATE TABLE IF NOT EXISTS kobo_mark_books(
      device INTEGER, book INTEGER, edition TEXT, revision INTEGER, settings INTEGER, etag TEXT,
      known TEXT NOT NULL, offered TEXT, PRIMARY KEY(device,book),
      FOREIGN KEY(device,book) REFERENCES kobo_deliveries(device,book) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS kobo_mark_links(
      device INTEGER, book INTEGER, mark INTEGER REFERENCES marks(id) ON DELETE CASCADE,
      PRIMARY KEY(device,book,mark),
      FOREIGN KEY(device,book) REFERENCES kobo_deliveries(device,book) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS kobo_mark_retries(
      device INTEGER, book INTEGER, mark INTEGER REFERENCES marks(id) ON DELETE CASCADE,
      nonce TEXT NOT NULL, offered INTEGER DEFAULT 0, PRIMARY KEY(device,book,mark),
      FOREIGN KEY(device,book) REFERENCES kobo_deliveries(device,book) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS kobo_retry_mark ON kobo_mark_retries(mark);
    CREATE TRIGGER IF NOT EXISTS kobo_clear_mark_retry AFTER UPDATE OF data ON marks BEGIN
      DELETE FROM kobo_mark_retries WHERE mark=new.id;
    END;
    CREATE INDEX IF NOT EXISTS kobo_links_mark ON kobo_mark_links(mark);
    INSERT OR IGNORE INTO kobo_mark_versions
      SELECT DISTINCT user, book, edition, 1 FROM marks WHERE kind IN ('annotations','bookmarks');
  `)
  for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
    const row = event === 'DELETE' ? 'old' : 'new'
    db.exec(`CREATE TRIGGER IF NOT EXISTS kobo_marks_${event} AFTER ${event} ON marks
      WHEN ${row}.kind IN ('annotations','bookmarks') BEGIN
        INSERT INTO kobo_mark_versions VALUES(${row}.user,${row}.book,${row}.edition,1)
        ON CONFLICT(user,book,edition) DO UPDATE SET revision=revision+1;
      END`)
  }

  const settings = db.prepare('SELECT send,revision FROM kobo_mark_settings WHERE user=?')
  const active = db.prepare("SELECT id FROM device_keys WHERE secret=? AND kind='kobo' AND user=? AND expires>?")
  const current = db.prepare('SELECT revision FROM kobo_mark_versions WHERE user=? AND book=? AND edition=?')
  const receipt = db.prepare('SELECT * FROM kobo_mark_books WHERE device=? AND book=? AND edition=?')
  const save = db.prepare('INSERT OR REPLACE INTO kobo_mark_books VALUES(?,?,?,?,?,?,?,?)')
  const link = db.prepare('INSERT INTO kobo_mark_ids VALUES(?,?,?,?,?)')
  const remember = db.prepare('INSERT OR IGNORE INTO kobo_mark_links VALUES(?,?,?)')
  const lookup = db.prepare(`SELECT i.mark,m.kind,m.data FROM kobo_mark_ids i LEFT JOIN marks m ON m.id=i.mark
    WHERE i.user=? AND i.book=? AND i.edition=? AND i.external=?`)
  const list = db.prepare(`SELECT m.id,m.kind,m.data,i.external,l.mark AS linked
    FROM marks m LEFT JOIN kobo_mark_ids i ON m.id=i.mark
    LEFT JOIN kobo_mark_links l ON l.device=? AND l.book=m.book AND l.mark=m.id
    WHERE m.user=? AND m.book=? AND m.edition=? AND m.kind IN ('annotations','bookmarks')
    AND json_extract(m.data,'$.deletedAt') IS NULL ORDER BY m.id LIMIT ?`)
  const pending = db.prepare(`SELECT d.book,d.version,v.revision,b.settings,b.revision AS served,b.etag,b.offered,
      EXISTS(SELECT 1 FROM kobo_mark_retries r WHERE r.device=d.device AND r.book=d.book AND r.offered=0) AS retry
    FROM kobo_deliveries d JOIN kobo_mark_versions v ON v.user=? AND v.book=d.book AND v.edition=d.version
    LEFT JOIN kobo_mark_books b ON b.device=d.device AND b.book=d.book AND b.edition=d.version
    WHERE d.device=? AND NOT EXISTS (
      SELECT 1 FROM kobo_replacements x WHERE x.device=d.device AND x.book=d.book AND x.confirmed IS NULL
    ) AND (?=1 OR b.known <> '[]' OR b.offered IS NOT NULL OR EXISTS(
      SELECT 1 FROM kobo_mark_links l JOIN marks m ON m.id=l.mark
      WHERE l.device=d.device AND l.book=d.book AND m.edition=d.version
    )) AND EXISTS(
      SELECT 1 FROM kobo_chapters c WHERE c.device=d.device AND c.book=d.book
    ) ORDER BY d.book`)
  const retries = db.prepare('SELECT * FROM kobo_mark_retries WHERE device=? AND book=? ORDER BY mark')
  const offeredRetry = db.prepare('UPDATE kobo_mark_retries SET offered=1 WHERE device=? AND book=? AND mark=? AND nonce=?')
  const confirmedRetries = db.prepare('DELETE FROM kobo_mark_retries WHERE device=? AND book=? AND offered=1')
  const confirm = db.prepare('UPDATE kobo_mark_books SET known=offered,offered=NULL WHERE device=? AND book=? AND etag=? AND offered IS NOT NULL')

  function acknowledge(device, book, tag) {
    transaction(db, () => {
      if (confirm.run(device, book, tag).changes) confirmedRetries.run(device, book)
    })
  }

  function preferences(user) {
    const row = settings.get(user)
    return { sendMarks: !!row?.send, revision: row?.revision ?? 0 }
  }

  async function configure(client, body) {
    const account = await client.get('users/me')
    check(account.id === client.user, 401)
    check(account.permissions?.admin || account.permissions?.canSyncKobo, 403)
    if (body !== undefined) {
      check(typeof body?.sendMarks === 'boolean')
      const previous = preferences(client.user)
      check(integer(body.revision, 0) === previous.revision, 409, 'Kobo settings changed')
      if (body.sendMarks && !previous.sendMarks) retryPlain?.(client.user)
      db.prepare('INSERT OR REPLACE INTO kobo_mark_settings VALUES(?,?,?)')
        .run(client.user, Number(body.sendMarks), body.revision + 1)
    }
    return preferences(client.user)
  }

  async function changes(client, secret, body) {
    check(Array.isArray(body) && body.length <= 10000)
    const reported = new Map()
    for (const row of body) {
      const id = row?.ContentId ?? row?.contentId
      const etag = row?.etag ?? row?.ETag
      if (typeof id === 'string' && typeof etag === 'string') reported.set(id, etag)
    }
    const device = active.get(digest(secret), client.user, Date.now())?.id
    check(device, 401)
    const prefs = preferences(client.user)
    const candidates = []
    for (const item of pending.iterate(client.user, device, Number(prefs.sendMarks))) {
      const tag = reported.get(String(item.book))
      const seen = item.etag && tag === item.etag
      if (seen && item.offered) acknowledge(device, item.book, tag)
      if (item.retry || item.served !== item.revision || item.settings !== prefs.revision ||
          (!seen && (tag || item.offered))) candidates.push(item)
      if (candidates.length === 500) break
    }
    const changed = []
    for (let i = 0; i < candidates.length; i += 50) {
      const batch = candidates.slice(i, i + 50)
      const visible = await catalog.koboBooks(client, batch.map((row) => row.book))
      for (const row of batch) if (eligible(visible.get(row.book), row.version)) changed.push(String(row.book))
    }
    return changed
  }

  async function exchange(client, secret, bookId, input, ifNoneMatch) {
    const book = (await catalog.koboBooks(client, [integer(bookId)])).get(bookId)
    const delivery = keys.koboDelivery(secret, bookId)
    check(delivery && eligible(book, delivery.version), 404, 'Download this EPUB through Kobo first')
    check(!delivery.pending, 409, 'Confirm the new copy in Reader connections')
    const { device, version } = delivery
    check(db.prepare('SELECT 1 FROM kobo_chapters WHERE device=? AND book=? LIMIT 1').get(device, bookId),
      409, 'Kobo chapter map unavailable')
    const file = book.files.find((item) => item.version === version)
    const scope = [client.user, bookId, version]
    const prefs = preferences(client.user)
    const revision = current.get(...scope)?.revision ?? 0
    const previous = receipt.get(device, bookId, version)
    const known = new Map(JSON.parse(previous?.known ?? '[]'))
    const offered = new Map(JSON.parse(previous?.offered ?? '[]'))
    const stamps = new Map([...known, ...offered])
    const matches = (tag) => tag && ifNoneMatch?.split(',').some((value) => value.trim() === tag)

    async function resolve(hrefs) {
      const chapters = await koboPassages(client, book, delivery, hrefs)
      const visible = await catalog.koboBooks(client, [bookId])
      check(eligible(visible.get(bookId), version) && keys.koboDelivery(secret, bookId)?.version === version, 409)
      check((current.get(...scope)?.revision ?? 0) === revision &&
        preferences(client.user).revision === prefs.revision, 409, 'Marks changed during sync')
      return chapters
    }

    if (input) {
      const operations = updates(input)
      const chapters = await resolve(new Set(operations.filter((op) => !op.remove).map((op) => op.href)))
      transaction(db, () => {
        for (const op of operations) {
          if (delivery.replacedAt && op.at && op.at < delivery.replacedAt) continue
          const row = lookup.get(...scope, op.id)
          if (row && (!row.mark || !stamps.has(op.id))) continue
          const prior = row && JSON.parse(row.data)
          if (prior?.deletedAt) continue
          if (op.remove) {
            if (!prior || (op.at ? op.at < prior.updatedAt : known.get(op.id) !== prior.updatedAt)) continue
            if (row.kind === 'annotations') {
              remember.run(device, bookId, row.mark)
              trashAnnotation(db, row.mark, prior)
            } else db.prepare('DELETE FROM marks WHERE id=?').run(row.mark)
            known.delete(op.id)
            offered.delete(op.id)
            continue
          }
          if (prior && op.at <= prior.updatedAt) continue
          const chapter = chapters.get(op.href)
          const range = chapter && fromKoboRange(chapter, chapter.href, op.span, op.quote ?? '')
          check(range, 422, 'Kobo passage does not match this edition')
          const position = locator({ href: chapter.href, type: chapter.type, ...range }, file)
          const data = {
            bookId, bookFileId: file.id, createdAt: prior?.createdAt ?? op.at, updatedAt: op.at,
            note: op.note, locator: position, origin: prior?.origin ?? (prior ? 'enve' : 'kobo'),
          }
          const kind = op.quote ? 'annotations' : 'bookmarks'
          if (op.quote) Object.assign(data, {
            text: op.quote, style: 'highlight', color: op.color, chapterTitle: op.title,
          })
          else data.title = op.title ?? prior?.title ?? 'Kobo bookmark'
          if (prior?.starredAt) data.starredAt = prior.starredAt
          const identity = markIdentity(data)
          const duplicate = db.prepare('SELECT id FROM marks WHERE user=? AND book=? AND edition=? AND kind=? AND identity=?')
            .get(...scope, kind, identity)
          check(!duplicate || duplicate.id === row?.mark, 409, 'Passage already saved')
          if (prior) {
            db.prepare('UPDATE marks SET kind=?,identity=?,data=? WHERE id=?')
              .run(kind, identity, JSON.stringify(data), row.mark)
          } else {
            const created = db.prepare('INSERT INTO marks(user,book,edition,kind,identity,data) VALUES(?,?,?,?,?,?)')
              .run(...scope, kind, identity, JSON.stringify(data))
            link.run(...scope, op.id, created.lastInsertRowid)
            remember.run(device, bookId, created.lastInsertRowid)
          }
          known.set(op.id, op.at)
          offered.delete(op.id)
        }
        if ((current.get(...scope)?.revision ?? 0) === revision) return
        check(known.size <= limit, 413)
        save.run(device, bookId, version, -1, prefs.revision, null, JSON.stringify([...known]),
          offered.size ? JSON.stringify([...offered]) : null)
      })
      return
    }

    const requested = retries.all(device, bookId)
    if (!requested.some(row => !row.offered) && previous?.revision === revision &&
        previous.settings === prefs.revision && matches(previous.etag)) {
      acknowledge(device, bookId, previous.etag)
      return { etag: previous.etag }
    }
    const rows = list.all(device, ...scope, limit + 1)
    check(rows.length <= limit, 413)
    const marks = rows.filter((row) => prefs.sendMarks || row.linked || stamps.has(row.external))
      .map((row) => ({ ...row, data: JSON.parse(row.data) }))
    const chapters = await resolve(new Set(marks.map(({ data }) => data.locator?.href).filter(Boolean)))
    const annotations = []
    const sent = new Map()
    const resends = new Map(requested.map(row => [row.mark, row.nonce]))
    const nonces = []
    transaction(db, () => {
      for (const { kind, id, external, data, linked } of marks) {
        const href = data.locator?.href
        const chapter = chapters.get(href)
        const quote = kind === 'annotations' ? data.text : ''
        const title = data.title ?? data.chapterTitle ?? ''
        const span = chapter && toKoboRange(chapter, chapter.href, data.locator, quote, title)
        if (!span) {
          check(!linked && !stamps.has(external), 409, 'A linked Kobo mark could not be placed')
          continue
        }
        const key = external ?? randomUUID()
        if (!external) link.run(...scope, key, id)
        if (!linked) remember.run(device, bookId, id)
        const color = /^#[a-f0-9]{6}$/i.test(data.color) ? data.color : yellow
        annotations.push({
          id: key, attachments: {}, context: null, clientLastModifiedUtc: data.updatedAt,
          type: data.note ? 'note' : quote ? 'highlight' : 'dogear',
          highlightedText: quote, location: { span },
          ...(quote || data.note ? { highlightColor: color } : {}),
          ...(data.note ? { noteText: data.note } : {}),
        })
        sent.set(key, data.updatedAt)
        const nonce = resends.get(id)
        if (nonce && offeredRetry.run(device, bookId, id, nonce).changes) nonces.push(nonce)
      }
      const payload = { annotations, nextPageOffsetToken: null }
      const serialized = JSON.stringify(payload)
      check(Buffer.byteLength(serialized) <= 8 * 1024 * 1024, 413)
      // A requested resend must not be satisfied by the reader's previous ETag.
      const etag = 'W/"' + digest(version + serialized + nonces.join('')) + '"'
      save.run(device, bookId, version, revision, prefs.revision, etag, JSON.stringify([...known]), JSON.stringify([...sent]))
    })
    const etag = receipt.get(device, bookId, version).etag
    if (matches(etag)) {
      acknowledge(device, bookId, etag)
      return { etag }
    }
    return { etag, payload: { annotations, nextPageOffsetToken: null } }
  }

  return { configure, changes, exchange }
}
