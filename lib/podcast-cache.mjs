import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, renameSync, rmSync, statSync, createWriteStream } from 'node:fs'
import { open, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { check, transaction } from './common.mjs'
import { HTTPError } from '../vendor/club/http.mjs'

const fileLimit = 128 * 1024 ** 2
const userLimit = 512 * 1024 ** 2
const libraryLimit = 2 * 1024 ** 3
const reserve = 256 * 1024 ** 2
const namePattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:\.part)?$/

export function podcastCache(db, directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  db.exec(`
    CREATE TABLE IF NOT EXISTS podcast_audio (
      episode INTEGER PRIMARY KEY REFERENCES podcast_episodes(id) ON DELETE CASCADE,
      name TEXT NOT NULL UNIQUE, type TEXT NOT NULL, bytes INTEGER NOT NULL
    );
  `)
  const lookup = db.prepare('SELECT name,type,bytes FROM podcast_audio WHERE episode=?')
  const list = db.prepare(`SELECT a.name,a.episode,a.bytes FROM podcast_audio a JOIN podcast_episodes e ON e.id=a.episode
    WHERE e.show=? ORDER BY e.publishedAt DESC,e.id DESC`)
  const size = db.prepare(`SELECT COALESCE(SUM(bytes),0) total,
    COALESCE(SUM(bytes) FILTER(WHERE p.user=?),0) personal
    FROM podcast_audio a JOIN podcast_episodes e ON e.id=a.episode JOIN podcasts p ON p.id=e.show`)
  const newer = db.prepare(`SELECT COUNT(*) n FROM podcast_audio a JOIN podcast_episodes e ON e.id=a.episode
    JOIN podcast_episodes incoming ON incoming.id=? WHERE e.show=incoming.show AND
    (COALESCE(e.publishedAt,'')>COALESCE(incoming.publishedAt,'') OR
     (e.publishedAt IS incoming.publishedAt AND e.id>incoming.id))`)
  const drop = db.prepare('DELETE FROM podcast_audio WHERE episode=?')
  const save = db.prepare('INSERT INTO podcast_audio(episode,name,type,bytes) VALUES(?,?,?,?)')

  function unlink(name) {
    try {
      rmSync(join(directory, name), { force: true })
    } catch (error) {
      console.error('Could not remove podcast audio', error.code ?? error.name)
    }
  }

  const stored = new Set()
  for (const { episode, name, bytes } of db.prepare('SELECT episode,name,bytes FROM podcast_audio').iterate()) {
    if (statSync(join(directory, name), { throwIfNoEntry: false })?.size === bytes) stored.add(name)
    else drop.run(episode)
  }
  for (const name of readdirSync(directory)) if (namePattern.test(name) && !stored.has(name)) unlink(name)

  function trim(show, keep) {
    const removed = transaction(db, () => {
      const rows = list.all(show).slice(keep)
      for (const row of rows) drop.run(row.episode)
      return rows
    })
    for (const { name } of removed) unlink(name)
  }

  async function store({ item, user, keep, openMedia, verify, signal }) {
    if (newer.get(item.id).n >= keep) return
    const used = size.get(user)
    const freed = list.all(item.show).slice(keep - 1).reduce((sum, row) => sum + row.bytes, 0)
    const { bavail, bsize } = await statfs(directory)
    const limit = Math.min(fileLimit, userLimit - used.personal + freed, libraryLimit - used.total + freed, bavail * bsize - reserve)
    check(limit > 0, 507, 'Podcast storage limit reached')
    const name = randomUUID()
    const path = join(directory, name)
    const partial = path + '.part'
    let response
    let published = false
    try {
      const media = await openMedia(item, signal)
      response = media.response
      let bytes = 0
      const declared = Number(response.headers['content-length'] ?? 0)
      check(declared <= fileLimit, 413, 'Podcast episode exceeds the download limit')
      check(declared <= limit, 507, 'Podcast storage limit reached')
      await pipeline(response, new Transform({
        transform(chunk, _encoding, done) {
          bytes += chunk.length
          done(bytes > limit ? new HTTPError(limit === fileLimit ? 413 : 507, 'Podcast download limit reached') : null, chunk)
        },
      }), createWriteStream(partial, { flags: 'wx', mode: 0o600 }), { signal })
      check(bytes > 0 && (!declared || bytes === declared), 502, 'Incomplete podcast episode')
      await verify()
      signal.throwIfAborted()
      renameSync(partial, path)
      let removed
      try {
        removed = transaction(db, () => {
          save.run(item.id, name, media.type, bytes)
          const rows = list.all(item.show).slice(keep)
          const kept = rows.every(row => row.episode !== item.id)
          const remaining = size.get(user)
          const reclaimed = rows.reduce((sum, row) => sum + row.bytes, 0)
          check(kept && remaining.personal - reclaimed <= userLimit && remaining.total - reclaimed <= libraryLimit,
            507, 'Podcast storage limit reached')
          for (const row of rows) drop.run(row.episode)
          return rows
        })
        published = true
      } finally {
        if (!published) unlink(name)
      }
      for (const row of removed) unlink(row.name)
      return true
    } finally {
      response?.destroy()
      if (!published) unlink(name + '.part')
    }
  }

  async function serve(item, headers, req, res, signal, verify) {
    const cache = lookup.get(item.id)
    if (!cache) return false
    const handle = await open(join(directory, cache.name), 'r').catch(error => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    if (!handle) return false
    const { bytes, type } = cache
    try {
      verify?.()
      let start = 0, end = bytes - 1
      if (headers.Range) {
        const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(headers.Range)
        if (from) {
          start = Number(from)
          if (to) end = Math.min(end, Number(to))
        } else {
          start = Math.max(0, bytes - Number(to))
        }
        if (start > end) {
          res.writeHead(416, { 'Content-Range': `bytes */${bytes}` }).end()
          return true
        }
        res.setHeader('Content-Range', `bytes ${start}-${end}/${bytes}`)
      }
      res.setHeader('Content-Type', type)
      res.setHeader('Accept-Ranges', 'bytes')
      res.setHeader('Content-Length', end - start + 1)
      res.writeHead(headers.Range ? 206 : 200)
      if (req.method === 'HEAD') res.end()
      else await pipeline(handle.createReadStream({ start, end, autoClose: false }), res, { signal })
      return true
    } finally {
      await handle.close()
    }
  }

  return { trim, store, serve, type: (id) => lookup.get(id)?.type }
}

