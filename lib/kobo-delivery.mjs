import { check, digest, integer, transaction } from './common.mjs'

const pageSize = 10
const modes = ['server', 'kepub', 'epub']

function format(metadata, prefs) {
  for (const item of metadata?.DownloadUrls ?? []) {
    if (!['EPUB3', 'KEPUB'].includes(item.Format)) continue
    if (prefs.mode !== 'server')
      item.Format = prefs.mode === 'kepub' && !(item.Size > prefs.limitMiB * 1024 * 1024) ? 'KEPUB' : 'EPUB3'
    if (item.Url && URL.canParse(item.Url)) {
      const address = new URL(item.Url)
      address.searchParams.set('delivery', prefs.revision)
      item.Url = address.href
    }
  }
}

export function koboDelivery(db, catalog) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS kobo_delivery_settings(
      user INTEGER PRIMARY KEY, revision INTEGER NOT NULL, mode TEXT NOT NULL,
      limitMiB INTEGER NOT NULL, hyphenate INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS kobo_redelivery(
      id INTEGER PRIMARY KEY AUTOINCREMENT, device INTEGER NOT NULL, book INTEGER NOT NULL, cursor TEXT,
      checkSize INTEGER NOT NULL, retryAt INTEGER NOT NULL DEFAULT 0,
      UNIQUE(device,book), FOREIGN KEY(device,book) REFERENCES kobo_deliveries(device,book) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS redelivery_device ON kobo_redelivery(device,id);
  `)
  const settings = db.prepare('SELECT revision,mode,limitMiB,hyphenate FROM kobo_delivery_settings WHERE user=?')
  const queue = db.prepare(`INSERT OR REPLACE INTO kobo_redelivery(device,book,checkSize)
    SELECT d.device,d.book,CASE WHEN r.id IS NULL THEN ? ELSE 0 END
    FROM kobo_deliveries d JOIN device_keys k ON d.device=k.id
    LEFT JOIN kobo_redelivery r ON r.device=d.device AND r.book=d.book
    WHERE k.user=? AND k.kind='kobo' AND k.expires>? AND
      ((? AND d.version LIKE 'plain-%') OR (? AND d.version NOT LIKE 'plain-%'))`)
  const counts = db.prepare(`SELECT count(*) AS copies FROM kobo_deliveries d JOIN device_keys k ON d.device=k.id
    WHERE k.user=? AND k.kind='kobo' AND k.expires>?`)
  const acknowledge = db.prepare('DELETE FROM kobo_redelivery WHERE device=? AND cursor=?')
  const pending = db.prepare('SELECT id,book,checkSize FROM kobo_redelivery WHERE device=? AND retryAt<=? ORDER BY id LIMIT ?')
  const defer = db.prepare('UPDATE kobo_redelivery SET retryAt=?,cursor=NULL WHERE id=? AND device=?')
  const offer = db.prepare('UPDATE kobo_redelivery SET cursor=?,retryAt=0 WHERE id=? AND device=? AND retryAt<=?')
  const discard = db.prepare('DELETE FROM kobo_redelivery WHERE id=? AND device=?')

  function preferences(user) {
    const row = settings.get(user)
    return row ? { ...row, hyphenate: !!row.hyphenate }
      : { revision: 0, mode: 'server', limitMiB: 24, hyphenate: false }
  }

  function retryPlain(user) {
    if (preferences(user).mode !== 'epub') queue.run(0, user, Date.now(), 1, 0)
  }

  async function configure(client, body) {
    const account = await client.get('users/me')
    check(account.id === client.user, 401)
    check(account.permissions?.admin || account.permissions?.canSyncKobo, 403)
    const prefs = preferences(client.user)
    const copies = counts.get(client.user, Date.now()).copies
    if (body === undefined) return { ...prefs, copies }
    check(body && typeof body === 'object' && Object.keys(body).every(key => Object.hasOwn(prefs, key) || key === 'copies'))
    const { revision, mode, limitMiB, hyphenate } = body
    check(modes.includes(mode) && typeof hyphenate === 'boolean')
    integer(limitMiB, 1, 100)
    check(integer(revision, 0) === prefs.revision, 409, 'Kobo settings changed')
    if (mode === prefs.mode && limitMiB === prefs.limitMiB && hyphenate === prefs.hyphenate) return { ...prefs, copies }
    transaction(db, () => {
      db.prepare('INSERT OR REPLACE INTO kobo_delivery_settings VALUES(?,?,?,?,?)')
        .run(client.user, revision + 1, mode, limitMiB, Number(hyphenate))
      if (mode !== prefs.mode) queue.run(0, client.user, Date.now(), 1, 1)
      else if (mode === 'kepub') {
        const raised = limitMiB > prefs.limitMiB
        const lowered = limitMiB < prefs.limitMiB
        const restyled = hyphenate !== prefs.hyphenate
        queue.run(Number(lowered && !restyled), client.user, Date.now(), Number(raised), Number(lowered || restyled))
      }
    })
    return { ...preferences(client.user), copies }
  }

  async function updatePage(client, device, page, cursor, next, last, readMetadata) {
    const prefs = preferences(client.user)
    if (cursor) acknowledge.run(device, digest(cursor))
    const rows = last && next ? pending.all(device, Date.now(), pageSize + 1) : []
    const included = new Map()
    for (const change of page) {
      const entry = change.NewEntitlement ?? change.ChangedProductMetadata ?? change.ChangedEntitlement
      const id = Number(entry?.BookEntitlement?.Id ?? entry?.BookMetadata?.EntitlementId)
      if (Number.isSafeInteger(id) && id > 0) included.set(id, entry.BookMetadata)
    }
    if (prefs.mode === 'server') {
      for (const metadata of included.values()) format(metadata, prefs)
    } else {
      const ids = [...included.keys()].filter(id => included.get(id)?.DownloadUrls?.length)
      for (let i = 0; i < ids.length; i += 50) {
        const visible = await catalog.batch(client, ids.slice(i, i + 50))
        for (const [id, book] of visible)
          if (book.files.some(f => f.role === 'primary' && f.kind === 'EPUB' && !f.folder)) format(included.get(id), prefs)
      }
    }
    if (!rows.length) return false
    const batch = rows.slice(0, pageSize)
    const books = await catalog.koboBooks(client, batch.map(row => row.book)).catch(() => null)
    if (!books) return false
    const changes = []
    const deadline = AbortSignal.timeout(8000)
    for (const { id, book, checkSize } of batch) {
      const file = books.get(book)?.files.find(f => f.role === 'primary')
      if (file?.kind !== 'EPUB' || file.folder) {
        discard.run(id, device)
        continue
      }
      if (included.has(book)) continue
      let metadata
      try {
        metadata = (await readMetadata(book, deadline))[0]
        check(metadata?.EntitlementId === String(book) && metadata.DownloadUrls?.length, 502)
        format(metadata, prefs)
      } catch {
        defer.run(Date.now() + 60000, id, device)
        continue
      }
      if (checkSize && metadata.DownloadUrls.every(item => item.Format === 'KEPUB')) {
        discard.run(id, device)
        continue
      }
      const now = new Date().toISOString()
      changes.push({ ChangedProductMetadata: {
        BookMetadata: metadata,
        BookEntitlement: {
          Id: String(book), CrossRevisionId: metadata.CrossRevisionId, RevisionId: metadata.RevisionId,
          Status: 'Active', IsRemoved: false, LastModified: now, ActivePeriod: { From: now },
          Accessibility: 'Full', IsHiddenFromArchive: false, IsLocked: false, OriginCategory: 'Imported',
        },
      } })
    }
    check(preferences(client.user).revision === prefs.revision, 409, 'Kobo settings changed during sync')
    const token = digest(next)
    for (const row of batch) offer.run(token, row.id, device, Date.now())
    page.push(...changes)
    return rows.length > pageSize
  }

  return { preferences, configure, retryPlain, updatePage, format }
}

