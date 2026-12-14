import { randomUUID } from 'node:crypto'
import { check, digest, integer, transaction } from './common.mjs'
import { isbn } from './duplicate-matches.mjs'
import { pdfTools } from './pdf-fingerprint.mjs'
import { creditRoles } from './comic-credits.mjs'

const stale = 'The copies changed. Review them again.'
const stamp = data => digest(JSON.stringify(data))
const normalize = value => String(value ?? '').normalize('NFKC').trim().toLowerCase()
const names = value => [value ?? []].flat().map(normalize).filter(Boolean).sort()
const identifiers = ['hardcoverId', 'googleId', 'asin', 'audibleId', 'applebooksId']
const describe = row => ({
  id: row.id, title: JSON.parse(row.metadata).title || row.name,
  filename: row.name, format: row.extension, bytes: row.bytes, available: !!row.available,
})

function conflict(a, b) {
  if (a.library !== b.library || a.type !== b.type || a.extension !== b.extension)
    return 'Only copies of the same format within one library can be combined.'
  if (a.grouped || b.grouped) return 'Separate the edition group before combining copies.'
  if (a.parent || b.parent) return 'This copy already belongs to another listing.'
  const left = JSON.parse(a.metadata)
  const right = JSON.parse(b.metadata)
  const x = JSON.parse(a.info) ?? {}
  const y = JSON.parse(b.info) ?? {}
  const fields = ['title', 'subtitle', 'language', 'publisher', 'publishedDate', 'pageCount', 'seriesName',
    'seriesNumber', 'seriesTotal', 'contentRating', 'ageRating', 'hardcoverBookId', 'openlibraryId']
  if (!normalize(left.title) || !names(left.authors).length || fields.some(key => normalize(left[key]) !== normalize(right[key])) ||
      ['authors', 'narrator', ...Object.keys(creditRoles)].some(key => stamp(names(left[key])) !== stamp(names(right[key]))) ||
      a.people !== b.people || a.label !== b.label || a.editionName !== b.editionName || a.firstPublished !== b.firstPublished ||
      x.count !== y.count || x.volume !== y.volume || x.direction !== y.direction)
    return 'Check the title, language, credits and edition details. Different editions should stay separate.'
  if (a.type === 'AUDIOBOOK') {
    const times = info => [info.durationMs, info.tracks?.map(track => track.durationMs), info.chapters?.map(c => c.startTimeMs)]
    if (!names(left.narrator).length || !x.durationMs || stamp(times(x)) !== stamp(times(y)))
      return 'Recordings need matching narrators, duration, tracks and chapter times.'
  }
  const codes = [left, right].map(m => isbn(m.isbn13) || isbn(m.isbn10))
  if (codes[0] !== codes[1] || identifiers.some(key => (left[key] || '') !== (right[key] || '')))
    return 'The edition identifiers differ. Check both records before combining.'
  if (!['EPUB', 'AUDIOBOOK'].includes(a.type) && (!normalize(left.language) || !(codes[0] || identifiers.some(key => left[key]))))
    return 'Both copies need the same language and a matching ISBN or edition identifier.'
}

export function recordMerges(db, accounts, changed, fingerprint) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_record_merges(
      id TEXT PRIMARY KEY, book INTEGER NOT NULL UNIQUE REFERENCES local_books(id),
      main INTEGER NOT NULL REFERENCES local_books(id), createdAt TEXT NOT NULL, CHECK(book<>main)
    );
    CREATE INDEX IF NOT EXISTS local_record_main ON local_record_merges(main);
    CREATE TEMP VIEW active_record_aliases AS
      SELECT m.book,m.main FROM local_record_merges m JOIN visible_local_books b ON b.id=m.book
      JOIN visible_local_books p ON p.id=m.main AND p.library=b.library;
    CREATE TEMP VIEW catalog_books AS
      SELECT * FROM visible_local_books WHERE id NOT IN (SELECT book FROM active_record_aliases);
  `)
  const raw = db.prepare(`SELECT b.id,b.library,b.name,b.extension,b.type,b.bytes,b.hash,b.metadata,b.info,
    EXISTS(SELECT 1 FROM visible_local_books v WHERE v.id=b.id) AS available FROM local_books b WHERE b.id=?`)
  const parent = db.prepare('SELECT main FROM active_record_aliases WHERE book=?')
  const children = db.prepare('SELECT book FROM active_record_aliases WHERE main=? ORDER BY book')
  const find = db.prepare('SELECT * FROM local_record_merges WHERE id=?')
  const insert = db.prepare('INSERT INTO local_record_merges VALUES(?,?,?,?)')
  const pending = new Set()

  function permitted(user) {
    const permissions = accounts.get(user)?.permissions
    return !!permissions?.admin && !permissions.demoUser
  }

  function detail(id) {
    const mainId = parent.get(id)?.main ?? id
    const copies = children.all(mainId)
    if (copies.length) return { mainId, items: [mainId, ...copies.map(c => c.book)].map(key => describe(raw.get(key))) }
  }

  function inspect(user, pair) {
    check(permitted(user), 403)
    const read = db.prepare(`SELECT e.editionName,e.firstPublished,s.label,g.main AS grouped,m.main AS parent,
      (SELECT json_group_array(json_array(role,person) ORDER BY role,person) FROM local_contributor_credits
        WHERE book=b.id) AS people,
      (SELECT count(*) FROM local_record_merges WHERE main=b.id) AS copies FROM local_books b
      LEFT JOIN edition_labels e ON e.book=b.id LEFT JOIN local_series_labels s ON s.book=b.id
      LEFT JOIN edition_groups g ON g.book=b.id LEFT JOIN local_record_merges m ON m.book=b.id WHERE b.id=?`)
    return pair.ids.map(id => {
      const row = raw.get(id)
      check(row?.available, 404, 'Book unavailable')
      return { ...row, ...read.get(id) }
    })
  }

  function offer(user, pair) {
    const rows = inspect(user, pair)
    const reason = conflict(...rows) || (rows.every(row => row.copies) || rows.some(row => row.copies >= 9)
      ? 'Undo a previous combination first. A listing can hold up to ten copies.' : '')
    if (!reason && rows[0].type === 'PDF' && !pdfTools) return { recordReason: 'Install Poppler utilities to compare PDF pages.' }
    return reason ? { recordReason: reason } : { canMergeRecords: true, requiredMainId: rows.find(row => row.copies)?.id }
  }

  function plan(user, pair, mainId) {
    check(pair.ids.includes(mainId), 400, 'Choose the main copy.')
    const rows = inspect(user, pair)
    const reason = conflict(...rows)
    check(!reason, 409, reason)
    const main = rows.find(row => row.id === mainId)
    const copy = rows.find(row => row.id !== mainId)
    check(!copy.copies && main.copies < 9, 409, 'Keep the existing listing as the main copy. It can hold up to ten copies.')
    return { main, copy, revision: stamp([user, pair.stamp, main, copy]) }
  }

  function entry(row) {
    const main = raw.get(row.main)
    const copy = raw.get(row.book)
    return { id: row.id, main: describe(main), copy: describe(copy), createdAt: row.createdAt, revision: stamp([row, main, copy]) }
  }

  async function review(user, pair, body, signal, verify) {
    const { main, copy, revision } = plan(user, pair, body.mainId)
    const apply = body.action === 'record-apply'
    if (apply) check(revision === body.revision, 409, stale)
    const method = { EPUB: 'epub-files', AUDIOBOOK: 'audio-streams', PDF: 'pdf-pages', CBX: 'comic-images' }[main.type]
    check(method, 422, 'This format cannot be compared.')
    check(!pending.has(user) && pending.size < 2, 429, 'Wait for the current comparison to finish.')
    pending.add(user)
    const timeout = AbortSignal.timeout(90000)
    let verification
    try {
      const stop = signal ? AbortSignal.any([signal, timeout]) : timeout
      const validate = () => {
        verify()
        check(permitted(user), 403)
      }
      const one = await fingerprint(main, stop, validate)
      const two = await fingerprint(copy, stop, validate)
      await Promise.all([one.recheck?.(), two.recheck?.()])
      stop.throwIfAborted()
      check(one.hash && one.hash === two.hash && one.pages === two.pages, 422, 'The files differ. Keep these as separate editions.')
      verification = { method, pages: one.pages }
    } catch (error) {
      signal?.throwIfAborted()
      check(!timeout.aborted, 408, 'The comparison exceeded the time limit.')
      if (error.status) throw error
      check(false, 422, 'Unable to verify both copies.')
    } finally {
      pending.delete(user)
    }
    signal?.throwIfAborted()
    verify()
    const item = transaction(db, () => {
      check(revision === plan(user, pair, body.mainId).revision, 409, stale)
      if (!apply) return { main: describe(main), copy: describe(copy), revision, verification }
      const id = randomUUID()
      insert.run(id, copy.id, main.id, new Date().toISOString())
      return entry(find.get(id))
    })
    if (apply) changed(main.library)
    return item
  }

  function history(user, page) {
    check(permitted(user), 403)
    const total = db.prepare('SELECT count(*) AS n FROM local_record_merges').get().n
    const pages = Math.max(1, Math.ceil(total / 10))
    page = Math.min(integer(page, 0), pages - 1)
    const rows = db.prepare('SELECT * FROM local_record_merges ORDER BY createdAt DESC,rowid DESC LIMIT 10 OFFSET ?').all(page * 10)
    return { total, pages, page, items: rows.map(entry) }
  }

  function undo(user, body) {
    check(permitted(user), 403)
    const library = transaction(db, () => {
      check(typeof body.id === 'string', 400)
      const row = find.get(body.id)
      check(row, 404, 'Combination unavailable')
      check(entry(row).revision === body.revision, 409, stale)
      db.prepare('DELETE FROM local_record_merges WHERE id=?').run(row.id)
      return raw.get(row.main).library
    })
    changed(library)
    return { id: body.id }
  }

  return { permitted, detail, offer, review, history, undo }
}
