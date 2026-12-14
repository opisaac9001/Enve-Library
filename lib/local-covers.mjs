import { randomUUID } from 'node:crypto'
import { check, digest } from './common.mjs'
import { maxCoverBytes } from './cover-transfer.mjs'

export function localCovers(db, { accounts, details, encoder, changed, allowCoverSearch }) {
  db.exec(`CREATE TABLE IF NOT EXISTS local_cover_edits(
    book INTEGER PRIMARY KEY REFERENCES local_books(id) ON DELETE CASCADE, revision TEXT NOT NULL, jpeg BLOB
  )`)
  const custom = db.prepare('SELECT jpeg FROM local_cover_edits WHERE book=?')
  const edit = db.prepare('SELECT revision, jpeg IS NOT NULL AS custom FROM local_cover_edits WHERE book=?')
  const folder = db.prepare('SELECT stamp FROM local_folder_covers WHERE book=?')
  const embedded = db.prepare('SELECT 1 FROM local_audio_covers WHERE book=?')
  const image = db.prepare(`SELECT jpeg FROM local_cover_edits WHERE book=$id AND jpeg IS NOT NULL
    UNION ALL SELECT jpeg FROM local_folder_covers WHERE book=$id
    UNION ALL SELECT jpeg FROM local_audio_covers WHERE book=$id LIMIT 1`)
  const save = db.prepare(`INSERT INTO local_cover_edits(book,revision,jpeg) VALUES(?,?,?)
    ON CONFLICT(book) DO UPDATE SET revision=excluded.revision,jpeg=excluded.jpeg`)
  const available = db.prepare(`SELECT 1 FROM local_cover_edits WHERE book=$id AND jpeg IS NOT NULL
    UNION ALL SELECT 1 FROM local_folder_covers WHERE book=$id
    UNION ALL SELECT 1 FROM local_audio_covers WHERE book=$id LIMIT 1`)
  const pending = new Set()

  function state(row) {
    const current = edit.get(row.id)
    const audio = row.type === 'AUDIOBOOK'
    const sidecar = folder.get(row.id)
    const info = JSON.parse(row.info)
    const hasEmbedded = audio ? embedded.get(row.id) : info?.coverPath || info?.coverPage
    const source = sidecar ? 'folder' : hasEmbedded ? 'embedded' : null
    return {
      revision: digest(JSON.stringify([row.id, row.hash, current?.revision, sidecar?.stamp])),
      kind: audio ? 'audio' : 'book',
      ...(allowCoverSearch(row.library) && { searchProviders: ['OpenLibrary'] }),
      custom: Boolean(current?.custom),
      original: Boolean(source), source,
    }
  }

  function replace(row, revision, jpeg) {
    const current = state(row)
    check(current.revision === revision, 412, 'The cover changed. Reopen the book before saving.')
    if (!jpeg && !current.custom) return false
    save.run(row.id, randomUUID(), jpeg)
    return true
  }

  async function manage(req, res, user, id) {
    const revision = req.headers['if-match']?.match(/^"([a-f0-9]{64})"$/)?.[1]
    function authorize() {
      const account = accounts.get(user)
      const permissions = account?.permissions
      check(permissions && !permissions.demoUser && (permissions.admin || permissions.canEditMetadata), 403)
      const row = details(account, id)
      check(revision, 428, 'Send the current cover revision in If-Match')
      return row
    }
    const book = authorize()
    let jpeg = null
    if (req.method === 'PUT') {
      check(state(book).revision === revision, 412, 'The cover changed. Reopen the book before saving.')
      check(pending.size < 3 && !pending.has(user), 429, 'Another cover upload is running')
      check(!req.headers['content-length'] || Number(req.headers['content-length']) <= maxCoverBytes, 413)
      pending.add(user)
      const controller = new AbortController()
      const abort = () => controller.abort()
      res.once('close', abort)
      try {
        const chunks = []
        let size = 0
        for await (const chunk of req.iterator({ destroyOnReturn: false })) {
          size += chunk.length
          check(size <= maxCoverBytes, 413, 'Choose a cover up to 4 MiB')
          chunks.push(chunk)
        }
        jpeg = await encoder.artwork(Buffer.concat(chunks, size), book.type === 'AUDIOBOOK', controller.signal)
        check(!controller.signal.aborted && jpeg, 422, 'Choose a valid JPEG, PNG or WebP image')
      } finally {
        res.off('close', abort)
        pending.delete(user)
      }
    }
    const row = jpeg ? authorize() : book
    if (replace(row, revision, jpeg)) changed(row.library)
    return state(row)
  }

  return {
    state, replace, manage, custom: id => custom.get(id)?.jpeg,
    image: id => image.get({ $id: id })?.jpeg,
    available: id => !!available.get({ $id: id }),
  }
}
