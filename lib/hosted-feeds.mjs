import { randomBytes } from 'node:crypto'
import { check, digest, groupLabel, integer, transaction } from './common.mjs'
import { stream } from './media.mjs'

const maxBooks = 30
const maxItems = 300
const day = 86400000
const kinds = new Set(['book', 'collection', 'series', 'podcast'])
const mime = new Map([
  ['mp3', 'audio/mpeg'], ['m4a', 'audio/mp4'], ['m4b', 'audio/mp4'], ['aac', 'audio/aac'],
  ['ogg', 'audio/ogg'], ['opus', 'audio/ogg'], ['flac', 'audio/flac'], ['wav', 'audio/wav'], ['webm', 'audio/webm'],
])
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }
const xml = (value) => String(value ?? '').toWellFormed()
  .replace(/[^\x09\x0a\x0d\x20-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
  .replace(/[&<>"']/g, char => entities[char])
const date = (value) => Number.isFinite(Date.parse(value)) ? `<pubDate>${new Date(value).toUTCString()}</pubDate>` : ''

function title(value, max) {
  check(typeof value === 'string' && value.trim() && value.length <= max && !/[\x00-\x1f\x7f]/.test(value),
    400, 'Enter a valid name')
  return value.trim()
}

export function hostedFeeds(db, { auth, books, shelves, player, podcast, origin }) {
  const base = new URL(origin)
  check(['http:', 'https:'].includes(base.protocol) && base.href === base.origin + '/', 500, 'Invalid public origin')
  db.exec(`CREATE TABLE IF NOT EXISTS hosted_feeds (
    id INTEGER PRIMARY KEY AUTOINCREMENT, owner INTEGER NOT NULL,
    secret TEXT NOT NULL UNIQUE, session INTEGER REFERENCES sessions(id) ON DELETE SET NULL,
    kind TEXT NOT NULL, sourceId INTEGER, series TEXT, libraryId INTEGER,
    title TEXT NOT NULL, sourceTitle TEXT NOT NULL, expires INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 0
  )`)
  if (!db.prepare('PRAGMA table_info(hosted_feeds)').all().some(col => col.name === 'seriesLabel'))
    db.exec('ALTER TABLE hosted_feeds ADD COLUMN seriesLabel TEXT')
  const all = db.prepare(`SELECT f.*,s.renewBy FROM hosted_feeds f LEFT JOIN sessions s ON f.session=s.id ORDER BY f.id DESC`)
  const byId = db.prepare('SELECT * FROM hosted_feeds WHERE id=?')
  const bySecret = db.prepare('SELECT * FROM hosted_feeds WHERE secret=?')
  const insert = db.prepare(`INSERT INTO hosted_feeds(owner,secret,session,kind,sourceId,series,libraryId,title,sourceTitle,expires,seriesLabel)
    VALUES(?,?,?,?,?,?,?,?,?,?,?) RETURNING *`)
  const renew = db.prepare(`UPDATE hosted_feeds SET session=?,expires=?,secret=?,version=version+1 WHERE id=? RETURNING *`)
  const remove = db.prepare('DELETE FROM hosted_feeds WHERE id=?')
  const revoke = db.prepare('DELETE FROM sessions WHERE id=?')
  const confirmations = new Map()
  const feedReads = new Set()
  const streams = new Set()
  const disconnect = (id) => {
    for (const request of [...feedReads, ...streams]) {
      if (request.id === id) request.response.destroy()
    }
  }
  const link = (token) => new URL('/rss/' + token + '/feed.xml', base).href
  const present = (row, owner) => ({
    id: row.id, kind: row.kind, title: row.title, sourceTitle: row.sourceTitle, expires: row.expires,
    isOwner: row.owner === owner, paused: !(row.renewBy ?? row.session) || ('renewBy' in row && row.renewBy <= Date.now()),
  })

  async function admin(client, status = 403) {
    const user = await client.get('users/me')
    check(user.id === client.user && user.permissions?.admin && !user.permissions.demoUser, status, 'Administrator access required')
  }

  async function confirm(client, password) {
    check(typeof password === 'string' && password.length && password.length <= 4096, 400, 'Enter your library password')
    const now = Date.now()
    for (const [owner, attempt] of confirmations) {
      if (!attempt.pending && attempt.until <= now) confirmations.delete(owner)
    }
    const attempt = confirmations.get(client.user) ?? { until: now + 60000, rejected: 0, pending: false }
    check(!attempt.pending && attempt.rejected < 5, 429, 'Wait before trying another password')
    confirmations.set(client.user, attempt)
    attempt.pending = true
    try {
      const result = await auth.confirmScoped(client, password)
      check(result.user.permissions?.admin && !result.user.permissions.demoUser, 403, 'Administrator access required')
      confirmations.delete(client.user)
      return result
    } catch (error) {
      if ([400, 401, 403].includes(error.status)) attempt.rejected++
      check(![400, 401, 403].includes(error.status), 403, 'Check your library password')
      throw error
    } finally {
      attempt.pending = false
    }
  }

  async function source(client, row) {
    if (row.kind === 'podcast') return podcast.hostedShow(client, row.sourceId)
    if (row.kind === 'book') {
      const book = await books.detail(client, row.sourceId)
      return { title: book.title, books: [book] }
    }
    if (row.kind === 'series') {
      const label = client.applyMetadata ? row.seriesLabel ?? '' : undefined
      const group = await books.seriesPage(client, [row.series], 'AUDIOBOOK', row.libraryId, 0, label)
      check(group.total <= maxBooks, 422, 'Select a series with up to 30 audiobooks')
      const title = label ? row.series + ' · ' + label : row.series
      return { title, books: label === undefined ? group.items.filter(book => book.seriesName === row.series) : group.items }
    }
    const shelf = await shelves.detail(client, row.sourceId)
    check(shelf.isOwner, 404, 'Collection unavailable')
    const group = await books.page(client, {
      shelf: shelf.id, format: 'AUDIOBOOK', pagination: { size: maxBooks + 1 }, sort: [{ field: 'title', dir: 'asc' }],
    })
    check(group.total <= maxBooks, 422, 'Select a collection with up to 30 audiobooks')
    return { title: shelf.name, books: group.items }
  }

  function enclosures(book, manifest) {
    return manifest.assets.flatMap(asset => {
      const type = mime.get(asset.format)
      if (asset.trackIndex != null && (!Number.isSafeInteger(asset.trackIndex) || asset.trackIndex < 0)) return []
      if (!type || !Number.isSafeInteger(asset.sizeBytes) || asset.sizeBytes <= 0) return []
      const title = (book.title || 'Audiobook') + (manifest.assets.length > 1 ? ' · Track ' + (asset.sequence + 1) : '')
      return [{
        path: 'audio/' + book.id + '/' + asset.assetId,
        title, size: asset.sizeBytes, type, date: book.addedAt, durationMs: asset.durationMs,
        author: book.authors.join(', '), track: asset.trackIndex,
      }]
    })
  }

  async function manifest(client, book) {
    if (!book.files.some(file => file.kind === 'AUDIOBOOK')) return []
    try {
      return enclosures(book, await player.manifest(client, book))
    } catch (error) {
      if ([403, 404, 412, 422].includes(error.status)) return []
      throw error
    }
  }

  async function items(client, media, signal) {
    if (media.episodes) return media.episodes.map(item => ({ ...item, path: 'episode/' + item.id }))
    const result = []
    for (let i = 0; i < media.books.length; i += 4) {
      signal?.throwIfAborted()
      const batch = await Promise.all(media.books.slice(i, i + 4).map(book => manifest(client, book)))
      result.push(...batch.flat())
      check(result.length <= maxItems, 422, 'Select up to 300 audio tracks')
    }
    return result
  }

  async function manage(client, method, id, body) {
    await admin(client)
    if (method === 'GET' && id === undefined) return { items: all.all().map(row => present(row, client.user)) }
    if (method === 'POST' && id === undefined) {
      check(kinds.has(body.kind), 400, 'Choose a feed source')
      const { kind } = body
      const target = kind === 'series'
        ? { kind, series: title(body.series, 200), libraryId: integer(body.libraryId) }
        : { kind, sourceId: integer(body.sourceId) }
      if (body.seriesLabel !== undefined) {
        check(kind === 'series' && client.applyMetadata)
        target.seriesLabel = groupLabel(body.seriesLabel)
      }
      const name = title(body.title, 200)
      const days = integer(body.lifetimeDays, 1, 30)
      check(db.prepare('SELECT count(*) n FROM hosted_feeds').get().n < 100, 409, 'Remove a hosted feed before creating another')
      const password = await confirm(client, body.password)
      const media = await source(client, target)
      check((await items(client, media)).length, 422, 'This source has no playable audio for an RSS feed')
      await admin(client)
      const token = randomBytes(24).toString('base64url')
      const row = transaction(db, () => {
        check(db.prepare('SELECT count(*) n FROM hosted_feeds').get().n < 100, 409, 'Remove a hosted feed before creating another')
        const { session, expires } = auth.storeScoped(password)
        return insert.get(client.user, digest(token), session, kind, target.sourceId ?? null, target.series ?? null,
          target.libraryId ?? null, name, media.title, Math.min(expires, Date.now() + days * day), target.seriesLabel ?? null)
      })
      return { ...present(row, client.user), url: link(token) }
    }
    check(id !== undefined, 405)
    const current = byId.get(id)
    check(current, 404)
    if (method === 'DELETE') {
      transaction(db, () => {
        remove.run(id)
        if (current.session) revoke.run(current.session)
      })
      disconnect(id)
      return
    }
    check(method === 'PATCH', 405)
    check(current.owner === client.user, 403, 'Only the owner can renew this feed')
    check(typeof body.rotate === 'boolean')
    const days = integer(body.lifetimeDays, 1, 30)
    const password = await confirm(client, body.password)
    await source(client, current)
    await admin(client)
    const token = body.rotate ? randomBytes(24).toString('base64url') : null
    const row = transaction(db, () => {
      check(byId.get(id)?.version === current.version, 409, 'Feed changed. Refresh and try again.')
      const { session, expires } = auth.storeScoped(password)
      const saved = renew.get(session, Math.min(expires, Date.now() + days * day), token ? digest(token) : current.secret, id)
      if (current.session) revoke.run(current.session)
      return saved
    })
    if (token) disconnect(id)
    return { ...present(row, client.user), ...(token && { url: link(token) }) }
  }

  function verify(row) {
    const fresh = byId.get(row.id)
    check(fresh?.version === row.version && fresh.session === row.session && fresh.expires > Date.now(), 404, 'Feed unavailable')
  }

  async function publicRead(req, res, token, target) {
    check(['GET', 'HEAD'].includes(req.method), 405)
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive')
    const row = bySecret.get(digest(token))
    check(row?.session && row.expires > Date.now(), 404, 'Feed unavailable')
    const connections = target ? streams : feedReads
    const current = { id: row.id, response: res }
    check(connections.size < (target ? 24 : 6) &&
      [...connections].filter(item => item.id === row.id).length < (target ? 6 : 2), 429, 'Feed busy')
    connections.add(current)
    const cancelled = new AbortController()
    res.once('close', () => cancelled.abort())
    try {
      const client = auth.scopedClient(row.session)
      check(client.user === row.owner, 404)
      await admin(client, 404)
      if (target?.kind === 'episode') {
        check(row.kind === 'podcast', 404)
        return await podcast.hostedMedia(client, row.sourceId, target.id, req, res, () => verify(row))
      }
      const media = await source(client, row)
      if (target) {
        const book = media.books?.find(item => item.id === target.id)
        check(book, 404)
        const asset = (await manifest(client, book)).find(item => item.path.endsWith('/' + target.asset))
        check(asset, 404)
        verify(row)
        const track = asset.track == null ? '' : '&trackIndex=' + asset.track
        return await stream(req, res, client, 'audiobooks/' + book.id + '/stream?bookType=AUDIOBOOK' + track,
          undefined, { type: asset.type, verify: () => verify(row) })
      }
      const tracks = await items(client, media, cancelled.signal)
      verify(row)
      const content = '<?xml version="1.0" encoding="UTF-8"?>\n' +
        '<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>' +
        `<title>${xml(row.title)}</title><link>${xml(base.href)}</link><description>${xml(media.title)}</description>` +
        '<generator>Enve Library</generator><itunes:block>Yes</itunes:block>' +
        tracks.map(item => {
          const url = new URL(item.path, link(token)).href
          const duration = Number.isFinite(item.durationMs) ? `<itunes:duration>${Math.round(item.durationMs / 1000)}</itunes:duration>` : ''
          return `<item><title>${xml(item.title)}</title>` +
            `<guid isPermaLink="false">${digest(row.id + '/' + item.path)}</guid>${date(item.date)}` +
            (item.author ? `<itunes:author>${xml(item.author)}</itunes:author>` : '') + duration +
            `<enclosure url="${xml(url)}" length="${item.size}" type="${xml(item.type)}"/></item>`
        }).join('') +
        '</channel></rss>'
      res.setHeader('Content-Type', 'application/rss+xml; charset=utf-8')
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
      res.setHeader('Content-Length', Buffer.byteLength(content))
      res.end(req.method === 'HEAD' ? undefined : content)
    } catch (error) {
      check(![401, 403, 404, 412].includes(error.status), 404, 'Feed unavailable')
      throw error
    } finally {
      connections.delete(current)
    }
  }

  return { manage, publicRead }
}

