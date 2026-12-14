import { createHash } from 'node:crypto'
import { check, digest, integer, transaction } from './common.mjs'
import { incomingPosition, outgoingPosition } from './koreader-positions.mjs'

const sampleSize = 1024
const offsets = [0, ...Array.from({ length: 11 }, (_, i) => sampleSize * 4 ** i)]
const fields = ['document', 'progress', 'percentage', 'device', 'device_id', 'metadata']

function unavailable(error) {
  if ([401, 403].includes(error.status)) throw error
  return null
}

function revision(row, changed) {
  return '"' + digest(JSON.stringify([row.link_id, changed])) + '"'
}

function documentId(value) {
  check(typeof value === 'string' && /^[0-9a-f]{32}$/.test(value), 400, 'Invalid document')
  return value
}

function label(value, max) {
  check(typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value))
  return value
}

async function reject(response, status, message) {
  await response.body?.cancel()
  check(false, status, message)
}

async function sample(client, path, offset, size) {
  const last = (size === undefined ? offset + sampleSize : Math.min(offset + sampleSize, size)) - 1
  const response = await client.request(path, 'bytes=' + offset + '-' + last)
  if (response.status !== 206)
    await reject(
      response,
      response.status === 416 ? 422 : [401, 403, 404].includes(response.status) ? response.status : 502,
      'Grimmory did not return the requested range',
    )
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '')
  const total = range ? Number(range[3]) : NaN
  const end = Math.min(last, total - 1)
  const length = end - offset + 1
  const declared = response.headers.get('content-length')
  if (
    !range ||
    !response.body ||
    !Number.isSafeInteger(total) ||
    (size !== undefined && total !== size) ||
    Number(range[1]) !== offset ||
    Number(range[2]) !== end ||
    length < 1 ||
    (declared !== null && Number(declared) !== length)
  )
    await reject(response, 502, 'Grimmory returned an unexpected range')
  const bytes = Buffer.alloc(length)
  let filled = 0
  const reader = response.body.getReader()
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (filled + value.length > length) {
        await reader.cancel()
        check(false, 502, 'Grimmory returned an unexpected range')
      }
      bytes.set(value, filled)
      filled += value.length
    }
  } finally {
    reader.releaseLock()
  }
  check(filled === length, 502, 'Grimmory returned an unexpected range')
  return { bytes, size: total }
}

export async function partialDigest(client, path, sizes, authorize) {
  const hash = createHash('md5')
  let size
  for (let i = 0; i < offsets.length; i++) {
    authorize?.()
    const part = await sample(client, path, offsets[i], size)
    size = part.size
    if (sizes && !sizes.has(size)) return null
    hash.update(part.bytes)
    if (!(offsets[i + 1] < size)) break
  }
  return { document: hash.digest('hex'), bytes: size }
}

export function koreader(db, catalog, reading) {
  db.exec(`CREATE TABLE IF NOT EXISTS koreader_documents (
    user INTEGER, document TEXT, book INTEGER, file INTEGER, version TEXT, method TEXT, link_id TEXT,
    PRIMARY KEY(user,document)
  );
  CREATE TABLE IF NOT EXISTS koreader_progress (
    user INTEGER, document TEXT, version TEXT, progress TEXT, percentage REAL,
    device TEXT, device_id TEXT, timestamp INTEGER, edited TEXT, PRIMARY KEY(user,document,version)
  );
  CREATE TABLE IF NOT EXISTS koreader_exports (
    user INTEGER, document TEXT, version TEXT, progress TEXT, percentage REAL, edited TEXT,
    PRIMARY KEY(user,document)
  )`)
  if (!db.prepare('PRAGMA table_info(koreader_progress)').all().some(column => column.name === 'edited'))
    db.exec('ALTER TABLE koreader_progress ADD COLUMN edited TEXT')
  if (!db.prepare('PRAGMA table_info(koreader_documents)').all().some(column => column.name === 'link_id'))
    db.exec('ALTER TABLE koreader_documents ADD COLUMN link_id TEXT')
  db.exec('UPDATE koreader_documents SET link_id=lower(hex(randomblob(16))) WHERE link_id IS NULL')
  db.exec('CREATE INDEX IF NOT EXISTS koreader_links ON koreader_documents(user,book,file,link_id)')
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS koreader_identity ON koreader_documents(link_id)')
  db.exec('CREATE TABLE IF NOT EXISTS koreader_sharing (' +
    'link TEXT PRIMARY KEY REFERENCES koreader_documents(link_id) ON DELETE CASCADE, grant_id TEXT NOT NULL)')
  const shared = db.prepare('SELECT 1 FROM koreader_sharing WHERE link=?')
  const disable = db.prepare('DELETE FROM koreader_sharing WHERE link=?')
  db.exec('CREATE TABLE IF NOT EXISTS koreader_seen (' +
    'device INTEGER REFERENCES device_keys(id) ON DELETE CASCADE, ' +
    'link TEXT REFERENCES koreader_documents(link_id) ON DELETE CASCADE ON UPDATE CASCADE, ' +
    'revision TEXT NOT NULL, PRIMARY KEY(device,link))')
  const seen = db.prepare('SELECT revision FROM koreader_seen WHERE device=? AND link=?')
  const acknowledge = db.prepare('INSERT OR REPLACE INTO koreader_seen VALUES(?,?,?)')
  const find = db.prepare('SELECT * FROM koreader_documents WHERE user=? AND document=?')
  const insert = db.prepare('INSERT INTO koreader_documents VALUES(?,?,?,?,?,?,lower(hex(randomblob(16))))')
  const relink = db.prepare('UPDATE koreader_documents SET version=?, method=?, link_id=lower(hex(randomblob(16))) WHERE user=? AND document=?')
  const links = db.prepare('SELECT * FROM koreader_documents WHERE user=? AND book=? AND file=? ORDER BY method,link_id LIMIT 50')
  const remove = db.prepare('DELETE FROM koreader_documents WHERE user=? AND book=? AND file=? AND link_id=? RETURNING document')
  const clear = db.prepare('DELETE FROM koreader_progress WHERE user=? AND document=?')
  const stored = db.prepare('SELECT * FROM koreader_progress WHERE user=? AND document=? AND version=?')
  const store = db.prepare('INSERT OR REPLACE INTO koreader_progress VALUES(?,?,?,?,?,?,?,?,?)')
  const exported = db.prepare('SELECT * FROM koreader_exports WHERE user=? AND document=? AND version=?')
  const remember = db.prepare('INSERT OR REPLACE INTO koreader_exports VALUES(?,?,?,?,?,?)')
  const forget = db.prepare('DELETE FROM koreader_exports WHERE user=? AND document=?')

  async function edition(client, bookId, fileId) {
    const book = await catalog.detail(client, bookId)
    const file = book.files.find((item) => item.id === fileId)
    check(file, 404, 'Edition unavailable')
    return { book, file }
  }

  async function list(client, bookId, fileId) {
    const { file } = await edition(client, integer(bookId), integer(fileId))
    return links.all(client.user, bookId, fileId).map(row => {
      const last = stored.get(client.user, row.document, row.version)
      return {
        id: row.link_id, method: row.method, stale: row.version !== file.version,
        highlights: !!shared.get(row.link_id),
        lastUpload: last && {
          device: last.device, percentage: last.percentage * 100,
          editedAt: last.edited ?? new Date(last.timestamp * 1000).toISOString(),
        },
      }
    })
  }

  async function share(client, bookId, fileId, id, body) {
    check(body && typeof body.highlights === 'boolean' && Object.keys(body).length === 1)
    const { file } = await edition(client, integer(bookId), integer(fileId))
    const link = links.all(client.user, bookId, fileId).find(item => item.link_id === id)
    check(link && file.kind === 'EPUB', 404)
    if (body.highlights) {
      check(link.version === file.version, 412, 'Link the current edition first')
      db.prepare('INSERT OR IGNORE INTO koreader_sharing VALUES(?,lower(hex(randomblob(16))))').run(id)
    } else disable.run(id)
    return { highlights: body.highlights }
  }

  async function unlink(client, bookId, fileId, id) {
    await edition(client, integer(bookId), integer(fileId))
    transaction(db, () => {
      const row = remove.get(client.user, bookId, fileId, id)
      check(row, 404, 'Link no longer available')
      clear.run(client.user, row.document)
      forget.run(client.user, row.document)
    })
  }

  async function link(client, bookId, fileId, body, download) {
    integer(bookId)
    integer(fileId)
    check(body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 1)
    const { method } = body
    check(['binary', 'filename'].includes(method))
    const account = await client.get('users/me')
    check(
      account?.id === client.user && (account.permissions?.admin || account.permissions?.canDownload),
      403,
      'Download permission required',
    )
    const { book, file } = await edition(client, bookId, fileId)
    if (download) check(download.version === file.version, 412)
    check(file.kind !== 'AUDIOBOOK' && !file.folder, 409, 'KOReader sync supports single ebook files')
    let document
    if (method === 'filename') document = createHash('md5').update(file.filename, 'utf8').digest('hex')
    else {
      check(book.files.filter((item) => item.kind === file.kind).length === 1, 409, 'Select a distinct edition')
      const match = await partialDigest(client, 'books/' + book.id + '/content?bookType=' + encodeURIComponent(file.kind),
        undefined, download?.authorize)
      document = match.document
      if (download?.bytes != null) check(match.bytes === download.bytes, 409, 'File length changed')
      const after = await edition(client, bookId, fileId)
      check(after.file.version === file.version, 409, 'This file changed while linking')
    }
    if (download) {
      download.authorize()
      check(download.document === document, 409, 'Downloaded document does not match')
    }
    transaction(db, () => {
      const existing = find.get(client.user, document)
      if (!existing) return insert.run(client.user, document, book.id, file.id, file.version, method)
      check(
        existing.book === book.id && existing.file === file.id,
        409,
        'This KOReader document is linked to another edition',
      )
      if (existing.version === file.version) return
      check(!download, 409, 'Confirm the updated edition in Enve Library')
      disable.run(existing.link_id)
      clear.run(client.user, document)
      forget.run(client.user, document)
      relink.run(file.version, method, client.user, document)
    })
    return { document, method }
  }

  async function resolve(client, value) {
    const row = find.get(client.user, documentId(value))
    check(row, 404, 'Link this document in Enve Library first')
    const { book, file } = await edition(client, row.book, row.file)
    check(find.get(client.user, value)?.link_id === row.link_id, 412, 'This link changed during sync')
    check(file.version === row.version, 412, 'This edition has changed. Link it again.')
    return { row, book, file }
  }

  function unchanged(row, file, changed) {
    const current = find.get(row.user, row.document)
    check(current?.link_id === row.link_id && current.file === file.id && current.version === file.version && file.version === row.version,
      412, 'This link changed during sync')
    return reading.textChangedAt(row.user, file) === changed
  }

  async function get(client, document, res) {
    const { row, book, file } = await resolve(client, document)
    const changed = reading.textChangedAt(client.user, file)
    check(unchanged(row, file, changed), 409)
    const respond = result => {
      const tag = revision(row, changed)
      acknowledge.run(client.syncKey, row.link_id, tag)
      res?.setHeader('ETag', tag)
      return result
    }
    const saved = stored.get(client.user, document, row.version)
    const text = reading.textPosition(client.user, file)
    if (!text.updatedAt) return respond({})
    if (saved && (saved.edited ? saved.edited === changed : saved.timestamp === Math.floor(Date.parse(changed) / 1000))) {
      const { progress, percentage, device, device_id, timestamp } = saved
      return respond({ document, progress, percentage, device, device_id, timestamp })
    }
    const cached = exported.get(client.user, document, row.version)
    const progress = cached?.edited === changed ? cached.progress :
      await outgoingPosition(client, book, file, text).catch(unavailable)
    check(unchanged(row, file, changed), 409, 'Reading position changed during sync')
    if (!progress) return respond({})
    const percentage = Math.round(text.percentage * 1e4) / 1e6
    if (cached?.edited !== changed)
      remember.run(client.user, document, row.version, progress, percentage, changed)
    return respond({
      document, progress, percentage, device: 'Enve Library', device_id: 'enve-library',
      timestamp: Math.floor(Date.parse(changed) / 1000),
    })
  }

  async function put(client, body, ifMatch) {
    check(body && typeof body === 'object' && !Array.isArray(body))
    check(Object.keys(body).every((key) => fields.includes(key)))
    if (body.metadata != null) {
      check(typeof body.metadata === 'object' && !Array.isArray(body.metadata))
      check(Object.entries(body.metadata).every(([name, value]) =>
        ['filename', 'title', 'authors'].includes(name) && typeof value === 'string' && value.length <= 4096))
    }
    const document = documentId(body.document)
    const progress = label(body.progress, 8192)
    const { percentage } = body
    check(Number.isFinite(percentage) && percentage >= 0 && percentage <= 1)
    const device = label(body.device, 200)
    const deviceId = label(body.device_id, 200)
    const editedAt = new Date().toISOString()
    const timestamp = Math.floor(Date.parse(editedAt) / 1000)
    const { row, book, file } = await resolve(client, document)
    const changed = reading.textChangedAt(client.user, file)
    check(unchanged(row, file, changed), 409)
    check(ifMatch === undefined || ifMatch === revision(row, changed), 412, 'Refresh the reading position first')
    const saved = stored.get(client.user, document, row.version)
    if (saved?.progress === progress && saved.percentage === percentage && saved.device_id === deviceId &&
        (ifMatch === undefined || saved.edited === changed))
      return { document, timestamp: saved.timestamp }
    const sent = exported.get(client.user, document, row.version)
    if (sent?.progress === progress && Math.abs(sent.percentage - percentage) <= 0.00005 &&
        (ifMatch === undefined || sent.edited === changed))
      return { document, timestamp: Math.floor(Date.parse(sent.edited) / 1000) }
    if (ifMatch === undefined && changed)
      check(seen.get(client.syncKey, row.link_id)?.revision === revision(row, changed),
        409, 'Pull the latest reading position before uploading')
    const text = await incomingPosition(client, book, file, progress).catch(unavailable)
    const { results } = await reading.save(client, [{
      fileId: file.id, kind: 'text', ...(text && { text }),
      percentage: Math.round(percentage * 1e6) / 1e4, editedAt,
    }], {
      source: 'koreader',
      allow: current => unchanged(row, current, changed),
      onSaved: () => {
        store.run(client.user, document, row.version, progress, percentage, device, deviceId, timestamp, editedAt)
        acknowledge.run(client.syncKey, row.link_id, revision(row, editedAt))
      },
    })
    check(results[0].status === 'saved', ifMatch === undefined ? 409 : 412, 'Reading position changed during sync')
    return { document, timestamp }
  }

  return { link, list, unlink, share, resolve, get, put }
}
