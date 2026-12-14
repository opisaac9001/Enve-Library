import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { HTTPError } from '../vendor/club/http.mjs'
import { check, integer, transaction } from './common.mjs'
import { attachment } from './media.mjs'
import { podcastDirectory } from './podcast-directory.mjs'
import { podcastFeed } from './podcast-feed.mjs'
import { podcastHttp } from './podcast-http.mjs'
import { podcastCache } from './podcast-cache.mjs'
import { podcastSchedule } from './podcast-schedule.mjs'

const limit = 100
const feedLimit = 6 * 1024 * 1024
const mediaLimit = 1024 ** 3
const formats = new Map([
  ['audio/mpeg', 'mp3'], ['audio/mp3', 'mp3'], ['audio/mp4', 'm4a'], ['audio/x-m4a', 'm4a'],
  ['audio/aac', 'aac'], ['audio/ogg', 'ogg'], ['audio/opus', 'opus'], ['audio/flac', 'flac'],
  ['audio/wav', 'wav'], ['audio/webm', 'webm'], ['application/ogg', 'ogg'],
])

export function mayUsePodcasts(account) {
  const permissions = account.permissions
  return !!(permissions && !permissions.demoUser && (permissions.admin || permissions.canDownload))
}

async function access(client) {
  const account = await client.get('users/me')
  check(account.id === client.user, 401)
  check(mayUsePodcasts(account), 403)
}

function fromFeed(error) {
  if (error instanceof HTTPError) throw error
  check(false, 502, 'Could not reach the podcast host')
}

export function podcasts(db, origins, { directory, auth, now, tickMs, searchFetch, openFeed } = {}) {
  const trusted = new Set((origins || '').split(',').map(s => s.trim()).filter(Boolean))
  const get = podcastHttp(trusted)
  db.function('episode_contains', { deterministic: true }, (text, search) => Number(text.toLowerCase().includes(search)))
  db.exec(`
    CREATE TABLE IF NOT EXISTS podcasts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user INTEGER NOT NULL, url TEXT NOT NULL,
      title TEXT NOT NULL, author TEXT NOT NULL, description TEXT NOT NULL, checkedAt TEXT NOT NULL,
      etag TEXT, modified TEXT, UNIQUE(user,url)
    );
    CREATE TABLE IF NOT EXISTS podcast_episodes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, show INTEGER NOT NULL REFERENCES podcasts(id) ON DELETE CASCADE,
      identity TEXT NOT NULL, url TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
      publishedAt TEXT, durationMs INTEGER, positionMs INTEGER NOT NULL DEFAULT 0,
      finished INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0,
      updatedAt TEXT, UNIQUE(show,identity)
    );
    CREATE INDEX IF NOT EXISTS podcast_order ON podcast_episodes(show,publishedAt DESC,id DESC);
  `)
  const shows = `SELECT p.id,p.title,p.author,p.description,p.checkedAt,count(e.id) total,
    count(e.id) FILTER(WHERE e.finished=0) unplayed FROM podcasts p LEFT JOIN podcast_episodes e ON e.show=p.id
    WHERE p.user=?`
  const list = db.prepare(shows + ' GROUP BY p.id ORDER BY p.title COLLATE NOCASE,p.id')
  const summary = db.prepare(shows + ' AND p.id=? GROUP BY p.id')
  const find = db.prepare('SELECT * FROM podcasts WHERE user=? AND id=?')
  const subscribed = db.prepare('SELECT id FROM podcasts WHERE user=? AND url=?')
  const discovery = podcastDirectory({ trusted, subscribed, fetcher: searchFetch, now })
  const insert = db.prepare('INSERT INTO podcasts(user,url,title,author,description,checkedAt,etag,modified) VALUES(?,?,?,?,?,?,?,?)')
  const update = db.prepare('UPDATE podcasts SET title=?,author=?,description=?,checkedAt=?,etag=?,modified=? WHERE id=?')
  const upsert = db.prepare(`INSERT INTO podcast_episodes(show,identity,url,title,description,publishedAt,durationMs)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(show,identity) DO UPDATE SET
    url=excluded.url,title=excluded.title,description=excluded.description,publishedAt=excluded.publishedAt,durationMs=excluded.durationMs`)
  const selectEpisode = db.prepare(`SELECT e.*,p.url feed FROM podcast_episodes e JOIN podcasts p ON p.id=e.show
    WHERE p.user=? AND e.id=?`)
  const busy = new Set()
  const streams = new Set()
  const cache = directory && podcastCache(db, directory)
  const schedule = cache && podcastSchedule(db, { auth, cache, refresh, openMedia: openDownload, access, mayUsePodcasts, now, tickMs })
  const describe = (show) => schedule ? schedule.describe(show) : show

  async function refresh(client, url, show, { signal, verify = () => access(client), preview = false } = {}) {
    const { user } = client
    check(!busy.has(user) && busy.size < 8, 429, 'A podcast refresh is in progress')
    if (!show && !preview) {
      check(!subscribed.get(user, url), 409, 'Already subscribed')
      check(db.prepare('SELECT count(*) n FROM podcasts WHERE user=?').get(user).n < limit, 409, 'Podcast limit reached')
    }
    busy.add(user)
    let response
    try {
      const validators = {}
      if (show?.etag) validators['If-None-Match'] = show.etag
      if (show?.modified) validators['If-Modified-Since'] = show.modified
      const timeout = AbortSignal.timeout(15000)
      const result = await (openFeed ?? get)(url, validators, signal ? AbortSignal.any([signal, timeout]) : timeout)
      response = result.response
      const checked = new Date().toISOString()
      if (show && response.statusCode === 304) {
        await verify()
        check(db.prepare('UPDATE podcasts SET checkedAt=? WHERE user=? AND id=?').run(checked, user, show.id).changes, 404)
        return describe(summary.get(user, show.id))
      }
      check(response.statusCode === 200, 502, 'Podcast feed unavailable')
      let bytes = 0
      const chunks = []
      for await (const chunk of response) {
        bytes += chunk.length
        check(bytes <= feedLimit, 413, 'Podcast feed exceeds 6 MiB')
        chunks.push(chunk)
      }
      const parsed = podcastFeed(Buffer.concat(chunks).toString('utf8'), result.url)
      await verify()
      if (preview) {
        const { title, author, description, episodes } = parsed
        return { title, author, description, total: episodes.length, showId: subscribed.get(user, url)?.id,
          episodes: episodes.slice(0, 5).map(({ title, publishedAt, durationMs }) => ({ title, publishedAt, durationMs })) }
      }
      return transaction(db, () => {
        if (show) check(find.get(user, show.id), 404)
        const fields = [parsed.title, parsed.author, parsed.description, checked, response.headers.etag ?? null,
          response.headers['last-modified'] ?? null]
        let id = show?.id
        if (show) update.run(...fields, id)
        else id = insert.run(user, url, ...fields).lastInsertRowid
        for (const episode of parsed.episodes.reverse()) {
          upsert.run(id, episode.identity, episode.url, episode.title, episode.description, episode.publishedAt, episode.durationMs)
        }
        if (db.prepare('SELECT count(*) n FROM podcast_episodes WHERE show=?').get(id).n > 10000) {
          throw new HTTPError(409, 'This podcast has reached the saved episode limit', 'podcast_episode_limit')
        }
        return describe(summary.get(user, id))
      })
    } catch (error) {
      fromFeed(error)
    } finally {
      response?.destroy()
      busy.delete(user)
    }
  }

  function page(id, query) {
    const page = integer(Number(query.get('page') ?? 1), 1, 10000)
    const pageSize = integer(Number(query.get('pageSize') ?? 20), 1, 100)
    const search = (query.get('q') || '').trim().toLowerCase()
    const unplayed = query.get('unplayed') ?? 'false'
    check(search.length <= 200 && ['true', 'false'].includes(unplayed))
    const where = ` FROM podcast_episodes WHERE show=?` +
      (unplayed === 'true' ? ' AND finished=0' : '') +
      (search ? ' AND (episode_contains(title,?) OR episode_contains(description,?))' : '')
    const args = search ? [id, search, search] : [id]
    const total = db.prepare('SELECT count(*) total' + where).get(...args).total
    const rows = db.prepare(`SELECT id,title,description,publishedAt,durationMs,positionMs,finished,revision,updatedAt` +
      where + ' ORDER BY publishedAt DESC,id DESC LIMIT ? OFFSET ?').all(...args, pageSize, (page - 1) * pageSize)
    return { items: rows.map(row => ({ ...row, finished: !!row.finished, cached: Boolean(cache?.type(row.id)) })), total, page, pageSize }
  }

  function openMedia(item, headers, signal) {
    const url = new URL(item.url)
    check(!trusted.has(url.origin) || trusted.has(new URL(item.feed).origin), 403)
    return get(url, headers, signal)
  }

  async function openDownload(item, signal) {
    const { response } = await openMedia(item, {}, AbortSignal.any([signal, AbortSignal.timeout(120000)]))
    try {
      check(response.statusCode === 200, 502)
      check(!response.headers['content-encoding'] || response.headers['content-encoding'] === 'identity', 502)
      const type = response.headers['content-type']?.split(';')[0].trim().toLowerCase()
      check(formats.has(type), 415, 'The episode is not supported audio')
      return { response, type }
    } catch (error) {
      response.destroy()
      throw error
    }
  }

  async function media(client, item, req, res, download) {
    const headers = {}
    if (req.headers.range) {
      check(/^bytes=(?:\d{1,15}-\d{0,15}|-\d{1,15})$/.test(req.headers.range), 416)
      headers.Range = req.headers.range
    }
    check(streams.size < 24 && [...streams].filter(s => s.user === client.user).length < 4, 429)
    const current = { user: client.user, show: item.show, abort: new AbortController() }
    streams.add(current)
    res.once('close', () => current.abort.abort())
    let response
    try {
      const signal = AbortSignal.any([current.abort.signal, AbortSignal.timeout(6 * 3600000)])
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
      const cachedType = cache?.type(item.id)
      if (cachedType) {
        if (download) res.setHeader('Content-Disposition', attachment(item.title.replace(/[/\\]/g, '-') + '.' + formats.get(cachedType)))
        if (await cache.serve(item, headers, req, res, signal)) return
        res.removeHeader('Content-Disposition')
      }
      response = (await openMedia(item, headers, signal)).response
      const status = response.statusCode
      if (status === 416) {
        if (/^bytes \*\/\d+$/.test(response.headers['content-range'])) res.setHeader('Content-Range', response.headers['content-range'])
        return res.writeHead(416).end()
      }
      check(status === 200 || (status === 206 && headers.Range), 502)
      const type = response.headers['content-type']?.split(';')[0].trim().toLowerCase()
      const ext = formats.get(type)
      check(ext, 415, 'The episode is not supported audio')
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers['content-range'])
      if (status === 206) check(range && +range[1] <= +range[2] && +range[2] < +range[3], 502)
      check(Number(status === 206 ? range[3] : response.headers['content-length'] ?? 0) <= mediaLimit, 413)
      await access(client)
      check(selectEpisode.get(client.user, item.id)?.url === item.url, 404)
      res.setHeader('Content-Type', type)
      if (download) res.setHeader('Content-Disposition', attachment(item.title.replace(/[/\\]/g, '-') + '.' + ext))
      if (status === 206) res.setHeader('Content-Range', range[0])
      if (response.headers['content-length']) res.setHeader('Content-Length', response.headers['content-length'])
      if (response.headers['accept-ranges'] === 'bytes') res.setHeader('Accept-Ranges', 'bytes')
      res.writeHead(status)
      if (req.method === 'HEAD') return res.end()
      let bytes = 0
      await pipeline(response, new Transform({
        transform(chunk, encoding, done) {
          bytes += chunk.length
          if (bytes > mediaLimit) done(new Error('Podcast too large'))
          else done(null, chunk)
        },
      }), res)
    } catch (error) {
      fromFeed(error)
    } finally {
      response?.destroy()
      streams.delete(current)
    }
  }

  async function hostedShow(client, id) {
    await access(client)
    const show = find.get(client.user, id)
    check(show && cache, 404)
    const episodes = db.prepare(`SELECT e.id,e.title,e.publishedAt date,e.durationMs,a.type,a.bytes size
      FROM podcast_audio a JOIN podcast_episodes e ON a.episode=e.id WHERE e.show=?
      ORDER BY e.publishedAt DESC,e.id DESC LIMIT 31`).all(id)
    return { title: show.title, episodes }
  }

  async function hostedMedia(client, show, id, req, res, verify) {
    await access(client)
    const item = selectEpisode.get(client.user, id)
    check(cache && item?.show === show, 404)
    const headers = {}
    if (req.headers.range) {
      check(/^bytes=(?:\d{1,15}-\d{0,15}|-\d{1,15})$/.test(req.headers.range), 416)
      headers.Range = req.headers.range
    }
    const cancel = new AbortController()
    res.once('close', () => cancel.abort())
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
    check(await cache.serve(item, headers, req, res, cancel.signal, verify), 404)
  }

  async function handle(client, method, path, query, body, req, res) {
    await access(client)
    const { user } = client
    if (path === 'enve/podcasts/search' || path === 'enve/podcasts/preview' ||
        (path === 'enve/podcasts' && method === 'POST' && body.choice !== undefined)) {
      check(method === 'POST', 405)
      res.setHeader('Cache-Control', 'private, no-store')
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      const { signal } = controller
      const verify = async () => {
        await access(client)
        signal.throwIfAborted()
        check(auth.authenticate(req).sessionId === client.sessionId, 401)
      }
      if (path === 'enve/podcasts/search') return discovery.search(user, body, signal, verify)
      check(body.url === undefined)
      const url = discovery.resolve(user, body.choice)
      const preview = path === 'enve/podcasts/preview'
      const prior = subscribed.get(user, url)
      if (!preview && prior) return describe(summary.get(user, prior.id))
      return refresh(client, url, undefined, { signal, verify, preview })
    }
    if (path === 'enve/podcasts') {
      if (method === 'GET') return { items: list.all(user).map(describe), limit }
      check(method === 'POST', 405)
      check(typeof body.url === 'string' && body.url.length <= 4096 && URL.canParse(body.url))
      const url = new URL(body.url)
      url.hash = ''
      return refresh(client, url.href)
    }
    const episode = /^enve\/podcasts\/episodes\/(\d+)\/(progress|stream|download)$/.exec(path)
    if (episode) {
      const item = selectEpisode.get(user, integer(+episode[1]))
      check(item, 404)
      if (episode[2] !== 'progress') {
        check(method === 'GET', 405)
        return media(client, item, req, res, episode[2] === 'download')
      }
      if (method === 'GET') {
        const { positionMs, finished, revision, updatedAt } = item
        return { positionMs, finished: !!finished, revision, updatedAt }
      }
      check(method === 'PUT', 405)
      integer(body.positionMs, 0, 604800000)
      check(typeof body.finished === 'boolean')
      check(integer(body.revision, 0) === item.revision, 409, 'Episode changed. Reload to continue.')
      const updated = db.prepare(`UPDATE podcast_episodes SET positionMs=?,finished=?,updatedAt=?,revision=revision+1
        WHERE id=? RETURNING positionMs,finished,revision,updatedAt`)
        .get(body.positionMs, Number(body.finished), new Date().toISOString(), item.id)
      return { ...updated, finished: !!updated.finished }
    }
    const match = /^enve\/podcasts\/(\d+)(?:\/(episodes|refresh|automation))?$/.exec(path)
    check(match, 404)
    const id = integer(+match[1])
    const show = find.get(user, id)
    check(show, 404)
    if (method === 'PATCH' && match[2] === 'automation' && schedule) {
      await schedule.configure(client, show, body)
      return describe(summary.get(user, id))
    }
    if (method === 'POST' && match[2] === 'refresh') return refresh(client, show.url, show)
    if (method === 'GET' && match[2] === 'episodes') {
      let refreshFailed = false
      if (req.method === 'GET' && !busy.has(user) && (query.get('page') ?? '1') === '1' && !schedule?.checking(id) &&
          Date.now() - Date.parse(show.checkedAt) >= 3600000) {
        try {
          await refresh(client, show.url, show)
        } catch (error) {
          if (![413, 422, 429, 502].includes(error.status)) throw error
          await access(client)
          check(find.get(user, id), 404)
          refreshFailed = true
        }
      }
      return { ...page(id, query), refreshFailed, show: describe(summary.get(user, id)) }
    }
    check(method === 'DELETE' && !match[2], 405)
    for (const active of streams) if (active.show === id) active.abort.abort()
    const remove = () => db.prepare('DELETE FROM podcasts WHERE user=? AND id=?').run(user, id)
    if (schedule) schedule.remove(show, remove)
    else remove()
  }
  return { handle, hostedShow, hostedMedia, start: schedule?.start, close: schedule?.close }
}
