import { randomUUID } from 'node:crypto'
import { mkdir, rename, rm } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { check, digest, integer } from './common.mjs'

const maxTracks = 500
const lifetime = 24 * 60 * 60 * 1000

export const audiobookOptions = formats => ({ maxTracks, formats })

export function audiobookUploads(db, { root, destinations, audioName, receive, withSpace }) {
  db.exec(`CREATE TABLE IF NOT EXISTS audio_uploads(
    id TEXT PRIMARY KEY, owner INTEGER NOT NULL, identity TEXT NOT NULL, manifest TEXT NOT NULL,
    expires INTEGER NOT NULL, hashes TEXT NOT NULL DEFAULT '{}', UNIQUE(owner,identity)
  )`)
  const lookup = db.prepare('SELECT * FROM audio_uploads WHERE owner=? AND id=? AND expires>?')
  const remove = db.prepare('DELETE FROM audio_uploads WHERE id=?')
  const update = db.prepare('UPDATE audio_uploads SET hashes=? WHERE id=?')
  const locks = new Set()
  const folder = id => join(root, 'album-' + id)
  const path = (id, index) => join(folder(id), String(index))
  let cleanup, timer

  async function discard(id) {
    await rm(folder(id), { force: true, recursive: true })
    remove.run(id)
  }

  function sweep() {
    cleanup ??= (async () => {
      const stale = db.prepare(`SELECT id FROM audio_uploads WHERE expires<=? OR
        NOT EXISTS(SELECT 1 FROM local_accounts WHERE local_accounts.id=audio_uploads.owner)`).all(Date.now())
      for (const { id } of stale) {
        if (locks.has(id)) continue
        locks.add(id)
        try {
          await discard(id)
        } finally {
          locks.delete(id)
        }
      }
    })().catch(() => console.warn('Could not clear expired audiobook uploads')).finally(() => { cleanup = undefined })
    return cleanup
  }

  async function authorize(client, { libraryId, pathId, length }) {
    const target = (await destinations(client)).find(item => item.id === libraryId)
    check(target?.audiobookUpload && target.paths.some(item => item.id === pathId), 404, 'Library folder unavailable')
    check(length <= target.maxBytes, 413, 'The combined audiobook exceeds this library’s upload limit')
  }

  function summary(row) {
    return { id: row.id, expiresAt: new Date(row.expires).toISOString(),
      uploaded: Object.keys(JSON.parse(row.hashes)).map(Number) }
  }

  async function pending(client) {
    const available = new Map((await destinations(client)).map(library => [library.id, library]))
    const uploads = db.prepare('SELECT * FROM audio_uploads WHERE owner=? AND expires>? ORDER BY expires DESC LIMIT 8')
      .all(client.user, Date.now())
    return uploads.flatMap(row => {
      const { libraryId, pathId, title, tracks, length } = JSON.parse(row.manifest)
      const library = available.get(libraryId)
      if (!library?.audiobookUpload || !library.paths.some(path => path.id === pathId)) return []
      const { id, uploaded, expiresAt } = summary(row)
      return [{ id, title, libraryId, pathId, trackCount: tracks.length, completed: uploaded.length, length, expiresAt }]
    })
  }

  async function begin(client, body) {
    const libraryId = integer(body.libraryId)
    const pathId = integer(body.pathId)
    const title = typeof body.title === 'string' && body.title.trim().normalize('NFC')
    check(title && Buffer.byteLength(title) <= 200, 400, 'Enter an audiobook title of up to 200 UTF-8 bytes')
    check(Array.isArray(body.tracks) && body.tracks.length >= 2 && body.tracks.length <= maxTracks,
      400, 'Choose 2 to 500 tracks for one audiobook')
    const tracks = body.tracks.map(item => ({
      name: audioName(item?.name), bytes: integer(item.bytes), lastModified: integer(item.lastModified, 0),
      ...(item.expectedDurationMs !== undefined && { expectedDurationMs: integer(item.expectedDurationMs) }),
    }))
    const name = audioName(title + extname(tracks[0].name).toLowerCase())
    const length = tracks.reduce((sum, track) => sum + track.bytes, 0)
    const manifest = { libraryId, pathId, name, title, tracks, length }
    await authorize(client, manifest)
    await sweep()
    const value = JSON.stringify(manifest)
    const identity = digest(value)
    const existing = db.prepare('SELECT * FROM audio_uploads WHERE owner=? AND identity=?').get(client.user, identity)
    if (existing) {
      check(existing.expires > Date.now() && !locks.has(existing.id), 409, 'This upload is busy. Retry shortly.')
      return summary(existing)
    }
    const count = db.prepare('SELECT count(*) AS n FROM audio_uploads WHERE owner=?').get(client.user).n
    check(count < 8, 429, 'Finish or discard an earlier audiobook upload, or wait for it to expire')
    const id = randomUUID()
    const expires = Date.now() + lifetime
    db.prepare('INSERT INTO audio_uploads(id,owner,identity,manifest,expires) VALUES(?,?,?,?,?)')
      .run(id, client.user, identity, value, expires)
    return summary({ id, expires, hashes: '{}' })
  }

  async function locked(client, id, run) {
    const row = lookup.get(client.user, id, Date.now())
    check(row, 404, 'Upload unavailable or expired. Select the files again.')
    check(!locks.has(id), 409, 'This upload is busy. Retry shortly.')
    locks.add(id)
    try {
      return await run(JSON.parse(row.manifest), JSON.parse(row.hashes))
    } finally {
      locks.delete(id)
    }
  }

  function put(client, id, index, req, verify) {
    return locked(client, id, async (manifest, hashes) => {
      await authorize(client, manifest)
      const track = manifest.tracks[integer(index, 0, manifest.tracks.length - 1)]
      return withSpace(client, track.bytes, async directory => {
        const staged = join(directory, 'track')
        const hash = await receive(req, staged, track.bytes)
        await authorize(client, manifest)
        verify()
        check(lookup.get(client.user, id, Date.now()), 409, 'This upload has expired')
        if (hashes[index]) {
          check(hash === hashes[index], 409, 'Track contents changed. Discard this upload and start again.')
          return { index }
        }
        await mkdir(folder(id), { recursive: true, mode: 0o700 })
        await rename(staged, path(id, index))
        hashes[index] = hash
        update.run(JSON.stringify(hashes), id)
        return { index }
      })
    })
  }

  function finish(client, id, signal, verify) {
    return locked(client, id, async (manifest, hashes) => {
      await authorize(client, manifest)
      const { libraryId, pathId, tracks, name, title, length } = manifest
      const parts = tracks.map(({ name, bytes, expectedDurationMs }, index) => {
        check(hashes[index], 409, 'Upload every track before finishing the audiobook')
        return { name, bytes, expectedDurationMs, staged: path(id, index), expectedHash: hashes[index] }
      })
      return withSpace(client, 0, async () => {
        const saved = await client.ingest({ libraryId, pathId, type: 'AUDIOBOOK', name, parts, length, title, signal, verify })
        await discard(id)
        return { ...saved, uploaded: true, scanRequired: false }
      })
    })
  }

  return {
    begin, put, finish, pending,
    review: (client, id) => locked(client, id, async manifest => {
      await authorize(client, manifest)
      const { libraryId, pathId, title, tracks } = manifest
      return { libraryId, pathId, title, tracks }
    }),
    cancel: (client, id) => locked(client, id, () => discard(id)),
    start() {
      sweep()
      timer = setInterval(sweep, 15 * 60 * 1000).unref()
    },
    close() {
      clearInterval(timer)
      return cleanup
    },
  }
}
