import { createServer } from 'node:http'
import { mkdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { check, integer } from './lib/common.mjs'
import { HTTPError } from './vendor/club/http.mjs'
import { sessions } from './lib/sessions.mjs'
import { catalog } from './lib/catalog.mjs'
import { clubs } from './lib/clubs.mjs'
import { audio, manifest } from './lib/audio.mjs'
import { scopes } from './lib/scopes.mjs'
import { readerState } from './lib/reader-state.mjs'
import { reading } from './lib/reading.mjs'
import { activity } from './lib/activity.mjs'
import { marks } from './lib/marks.mjs'
import { personal } from './lib/personal.mjs'
import { directory } from './lib/routes.mjs'
import { epub } from './lib/epub.mjs'
import { stream } from './lib/media.mjs'

const product = {
  product: 'Enve Library',
  apiVersion: 1,
  features: [
    'native-sessions',
    'player-api-v1',
    'hearth-v1',
    'readium-locator-v1',
    'position-batch-v1',
    'clubs',
    'bookmark-notes-v1',
    'smart-scopes',
  ],
}
const assets = new Map([
  ['/', 'text/html'],
  ['/index.html', 'text/html'],
  ['/app.js', 'text/javascript'],
  ['/generated/reader.js', 'text/javascript'],
  ['/shelves.js', 'text/javascript'],
  ['/smart-shelves.js', 'text/javascript'],
  ['/smart-shelves.css', 'text/css'],
  ['/enve-library.svg', 'image/svg+xml'],
  ['/style.css', 'text/css'],
  ['/reader-marks.css', 'text/css'],
])

async function payload(req) {
  check(req.headers['content-type']?.split(';')[0].toLowerCase() === 'application/json', 415)
  const chunks = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    check(length <= 262144, 413)
    chunks.push(chunk)
  }
  let body
  try {
    body = JSON.parse(Buffer.concat(chunks).toString())
  } catch {
    check(false)
  }
  check(body && typeof body === 'object' && !Array.isArray(body))
  return body
}

export function library({ upstream, database = ':memory:', origin }) {
  const source = new URL(upstream)
  check(
    ['http:', 'https:'].includes(source.protocol) &&
      !source.username &&
      !source.password &&
      !source.search &&
      !source.hash,
  )
  const db = new DatabaseSync(database)
  db.exec(
    'PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS source (id INTEGER PRIMARY KEY,url TEXT)',
  )
  db.prepare('INSERT OR IGNORE INTO source VALUES(1,?)').run(source.href)
  check(
    db.prepare('SELECT url FROM source').get().url === source.href,
    500,
    'Use a separate database for this Grimmory server',
  )
  const auth = sessions(db, source.href.replace(/\/$/, ''), origin?.startsWith('https://'))
  const bookStates = readerState(db)
  const books = catalog(db, bookStates)
  const player = audio(db)
  const reader = reading(db, books, player)
  const club = clubs(db, books)
  const accountData = personal(db, books, reader)
  const smart = scopes(db, books)
  const mark = marks(db)
  const events = activity(db, books)

  async function handle(req, res) {
    const { pathname, searchParams: query } = new URL(req.url, 'http://localhost')
    const method = req.method === 'HEAD' ? 'GET' : req.method
    if (method === 'GET' && assets.has(pathname)) {
      res.setHeader('Content-Type', assets.get(pathname) + '; charset=utf-8')
      res.end(readFileSync(new URL('./web' + (pathname === '/' ? '/index.html' : pathname), import.meta.url)))
      return
    }
    check(pathname.startsWith('/api/v1/'), 404)
    const path = pathname.slice(8)
    const route = method + ' ' + path
    if (route === 'GET enve') return product
    if (route === 'GET enve/endpoints') return directory
    if (route === 'GET auth/login-options') return { oidcProviders: [] }
    if (method !== 'GET' && req.headers.origin)
      check(req.headers.origin === (origin || 'http://' + req.headers.host), 403)
    const emptyQueueWrite =
      /^PUT enve\/queue\/\d+$/.test(route) &&
      !req.headers['transfer-encoding'] &&
      !Number(req.headers['content-length'])
    const body = !emptyQueueWrite && ['POST', 'PUT', 'PATCH'].includes(method) ? await payload(req) : {}
    if (route === 'POST auth/login') return auth.login(body, res)
    if (route === 'POST auth/refresh') return auth.refresh(body)
    if (route === 'POST auth/logout') return auth.logout(req, res, body)
    const client = auth.authenticate(req)
    if (path.startsWith('clubs') || path.startsWith('smart-scopes') || route === 'GET enve/hearth') {
      const account = await client.get('users/me')
      check(account.id === client.user, 401)
    }
    if (route === 'GET auth/me') {
      const user = await client.get('users/me')
      check(user.id === client.user, 401)
      return { id: user.id, username: user.username, isSuperuser: false, permissions: [] }
    }
    if (route === 'GET enve/listening-week') return events.week(client, query)
    if (route === 'GET enve/notebook') return accountData.list(client, true, +(query.get('offset') ?? 0))
    if (route === 'GET enve/queue') return accountData.list(client, false)
    if (/^enve\/queue\/\d+(?:\/order)?$/.test(path))
      return accountData.move(client, integer(+path.split('/')[2]), path.endsWith('/order'), body, method)
    if (/^books\/\d+\/personal-note$/.test(path))
      return accountData.note(client, integer(+path.split('/')[1]), method, body)
    if (route === 'GET libraries')
      return (await client.get('libraries')).map(({ id, name }) => ({
        id,
        name,
        folders: [],
        allowedFormats: [],
      }))
    if (route === 'GET collections') {
      let shelves = await client.get('shelves')
      if (query.has('bookIds')) {
        const ids = query
          .get('bookIds')
          .split(',')
          .map((id) => integer(+id))
        check(ids.length <= 50)
        const rows = await client.get('books/batch?ids=' + ids.join(','))
        shelves = shelves.filter(
          (s) => rows.length === ids.length && rows.every((b) => b.shelves?.some((item) => item.id === s.id)),
        )
      }
      return shelves.map(({ id, name, icon, bookCount, userId }, displayOrder) => ({
        id,
        name,
        icon,
        displayOrder,
        bookCount: bookCount ?? 0,
        syncToKobo: false,
        isOwner: userId === client.user,
      }))
    }
    if (route === 'GET books/tags')
      return books.tags(
        client,
        {
          query: query.get('q'),
          search: query.get('search'),
          tags: query.getAll('tags'),
          format: query.get('format'),
          page: Number(query.get('page') ?? 0),
        },
        query.has('library') ? integer(Number(query.get('library'))) : undefined,
      )
    if (route === 'GET smart-scopes') return smart.list(client)
    if (route === 'POST smart-scopes') return smart.create(client, body)
    const smartPath = /^smart-scopes\/(\d+)(\/books\/query)?$/.exec(path)
    if (smartPath) {
      const id = Number(smartPath[1])
      if (smartPath[2]) {
        if (method === 'POST') return smart.page(client, id, body)
      } else {
        if (method === 'GET') return smart.get(client, id)
        if (method === 'PATCH') return smart.edit(client, id, body)
        if (method === 'DELETE') return smart.remove(client, id)
      }
    }
    if (route === 'POST books/query') return books.page(client, body)
    if (route === 'GET search' || route === 'GET books/search') {
      const q = query.get('q')?.trim() ?? ''
      const size = integer(+(query.get('limit') ?? 20), 1, 100)
      const { items, total } = await books.page(client, { query: q, pagination: { size } })
      if (path === 'books/search') return items
      return {
        books: {
          total,
          items: items.map((item) => {
            const tag = item.tags.find((t) => t.toLowerCase() === q.toLowerCase())
            return tag ? { item, matchedField: 'tag', matchedText: tag } : { item }
          }),
        },
      }
    }
    if (route === 'GET enve/hearth') {
      const [currentlyReading, agenda] = await Promise.all([reader.recent(client), club.agenda(client)])
      return { currentlyReading, agenda, readingGoal: null }
    }
    if (route === 'POST enve/positions') return reader.positions(client, body.bookIds)
    if (route === 'GET reading-progress') return reader.list(client, query)
    if (route === 'PUT reading-progress') return reader.save(client, body.writes)
    if (/^DELETE reading-progress\/\d+$/.test(route)) return reader.reset(client, +path.split('/')[1])
    if (/^clubs(?:\/[^/]+){0,4}$/.test(path)) {
      const parts = path.split('/').slice(1)
      if (method === 'GET') return club.browse(client, parts, query)
      if (method === 'POST' && parts.length <= 2) return club.change(client, parts, body)
    }
    const epubRoute = /^books\/(\d+)\/files\/(\d+)\/epub(?:\/([a-f0-9]{64})\/(.+))?$/.exec(path)
    if (method === 'GET' && epubRoute)
      return epub(req, res, client, books, +epubRoute[1], +epubRoute[2], epubRoute[3], epubRoute[4])
    const [, key, action, extra] = path.split('/')
    if (/^GET collections\/\d+\/books$/.test(route))
      return books.page(client, {
        shelf: integer(+key),
        query: query.get('q'),
        pagination: { page: +(query.get('page') ?? 0), size: +(query.get('size') ?? 100) },
      })
    if (/^POST books\/files\/\d+\/sessions$/.test(route)) return events.log(client, +action, body)
    if (/^GET books\/\d+\/sessions$/.test(route)) return events.history(client, +key, query)
    if (/^POST libraries\/\d+\/books$/.test(route)) return books.page(client, body, integer(+key))
    if (/^GET books\/\d+\/cover$/.test(route)) return stream(req, res, client, 'media/book/' + key + '/cover')
    if (/^GET books\/(?:files\/\d+\/download|\d+\/files\/\d+\/content)$/.test(route)) {
      const [{ file, book }] = await books.byFiles(client, [+(key === 'files' ? action : extra)])
      check(key === 'files' || book.id === +key, 404)
      check(
        book.files.filter((f) => f.kind === file.kind).length === 1 && !file.folder,
        409,
        'Select an individual track',
      )
      const account = await client.get('users/me')
      check(
        account.id === client.user && (account.permissions?.admin || account.permissions?.canDownload),
        403,
        'Download permission required',
      )
      const from =
        file.kind === 'AUDIOBOOK' ? 'audiobooks/' + book.id + '/stream' : 'books/' + book.id + '/content'
      return stream(req, res, client, from + '?bookType=' + encodeURIComponent(file.kind), file.filename)
    }
    if (/^(?:books\/\d+\/(?:annotations|bookmarks)|audiobooks\/\d+\/bookmarks)(?:\/[\w-]+)?$/.test(path))
      return mark(
        client,
        await books.detail(client, +key),
        path.startsWith('audio') ? 'audio' : action,
        extra,
        method,
        query,
        body,
      )
    if (/^PATCH books\/\d+\/(?:status|personal-rating)$/.test(route)) {
      const book = await books.detail(client, +key)
      if (action === 'status') bookStates.setStatus(client.user, book.id, body.status)
      else bookStates.setRating(client.user, book.id, body.rating)
      return
    }
    if (/^GET books\/\d+$/.test(route)) {
      const book = await books.detail(client, +key)
      const result = { ...book, authors: book.authors.map((name) => ({ name })) }
      if (book.files.some((f) => f.kind === 'AUDIOBOOK')) {
        try {
          const media = await manifest(client, book)
          result.audioMetadata = {
            durationSeconds: media.totalDurationMs / 1000,
            chapters: media.chapters,
            narrators: book.narrators.map((name) => ({ name })),
          }
        } catch (error) {
          if (![404, 422].includes(error.status)) throw error
        }
      }
      return result
    }
    if (/^audiobooks\/\d+\/(?:manifest|playback-state|assets\/[\w-]+\/content)$/.test(path)) {
      const book = await books.detail(client, +key)
      const media = await manifest(client, book)
      if (action === 'manifest' && method === 'GET') return media
      if (action === 'assets' && method === 'GET') {
        const asset = media.assets.find((a) => a.assetId === extra)
        check(asset, 404)
        const track = asset.trackIndex == null ? '' : '&trackIndex=' + asset.trackIndex
        return stream(req, res, client, 'audiobooks/' + key + '/stream?bookType=AUDIOBOOK' + track)
      }
      if (action === 'playback-state' && method === 'GET') {
        const state = player.read(client.user, book)
        if (state?.manifestRevision === media.revision) {
          if (!state.resetAt) return state
          res.setHeader('X-Enve-Playback-Reset-At', state.resetAt)
        }
        return
      }
      if (action === 'playback-state' && method === 'DELETE') return player.reset(client.user, book, media)
      if (action === 'playback-state' && method === 'PUT') {
        const saved = player.save(client.user, book, media, body)
        if (saved.errorCode) res.statusCode = 409
        return saved
      }
    }
    check(false, 404, 'Route unavailable')
  }

  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Content-Type', 'application/json')
    try {
      const result = await handle(req, res)
      if (res.writableEnded) return
      if (result === undefined) res.writeHead(204)
      res.end(JSON.stringify(result))
    } catch (error) {
      if (res.headersSent || res.destroyed) return res.destroy()
      const expected = error instanceof HTTPError
      if (!expected) console.error('Request failed', error.name, error.code ?? '')
      res.writeHead(expected ? error.status : 500)
      res.end(JSON.stringify({ message: expected ? error.message : 'Request failed' }))
    }
  })
  server.once('close', () => db.close())
  return server
}

if (import.meta.main) {
  process.umask(0o077)
  const folder = process.env.DATA_DIR || './data'
  mkdirSync(folder, { recursive: true })
  const server = library({
    upstream: process.env.GRIMMORY_URL || 'http://127.0.0.1:6060',
    database: folder + '/library.sqlite',
    origin: process.env.PUBLIC_ORIGIN,
  })
  server.listen(Number(process.env.PORT || 8090), process.env.HOST || '127.0.0.1')
}
