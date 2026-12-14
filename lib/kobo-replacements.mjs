import { check, integer } from './common.mjs'

export function koboReplacements(db, catalog) {
  const pending = `SELECT r.id, r.device AS deviceId, k.label AS device, r.book AS bookId,
      r.downloaded AS downloadedAt, r.revision, d.version
    FROM kobo_replacements r JOIN kobo_deliveries d USING(device,book)
    JOIN device_keys k ON k.id=r.device
    WHERE k.user=? AND k.kind='kobo' AND k.expires>? AND r.confirmed IS NULL`
  const page = db.prepare(pending + ' AND r.id>? ORDER BY r.id LIMIT 51')
  const find = db.prepare(pending + ' AND r.device=? AND r.book=?')
  const confirm = db.prepare('UPDATE kobo_replacements SET confirmed=? WHERE id=? AND revision=? AND confirmed IS NULL')

  function current(row, book) {
    const file = book?.files.find((file) => file.role === 'primary' && file.kind === 'EPUB' && !file.folder)
    return file && (row.version === file.version || row.version === 'plain-' + file.version)
  }

  return async function replacements(client, query, body) {
    const account = await client.get('users/me')
    check(account.id === client.user, 401)
    check(account.permissions?.admin || account.permissions?.canSyncKobo, 403)
    if (body) {
      const { deviceId, bookId, revision } = body
      check(typeof revision === 'string' && revision.length === 36)
      const row = find.get(client.user, Date.now(), integer(deviceId), integer(bookId))
      check(row, 404)
      check(row.revision === revision, 409, 'A different copy was downloaded')
      const books = await catalog.koboBooks(client, [bookId])
      check(current(row, books.get(bookId)), 404)
      check(find.get(client.user, Date.now(), deviceId, bookId)?.revision === revision, 409)
      check(confirm.run(new Date().toISOString(), row.id, revision).changes === 1, 409)
      return
    }

    const cursor = query.has('cursor') ? integer(+query.get('cursor')) : 0
    const rows = page.all(client.user, Date.now(), cursor)
    const nextCursor = rows.length > 50 ? rows[49].id : null
    const items = []
    if (rows.length) {
      const batch = rows.slice(0, 50)
      const books = await catalog.koboBooks(client, [...new Set(batch.map((row) => row.bookId))])
      for (const row of batch) {
        const { deviceId, bookId, device, downloadedAt, revision, version } = row
        const book = books.get(bookId)
        if (!current(row, book) || find.get(client.user, Date.now(), deviceId, bookId)?.revision !== revision) continue
        const format = version.startsWith('plain-') ? 'EPUB' : 'KEPUB'
        items.push({ deviceId, device, bookId, title: book.title, format, downloadedAt, revision })
      }
    }
    return { items, nextCursor }
  }
}
