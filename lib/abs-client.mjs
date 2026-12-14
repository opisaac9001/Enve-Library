import { check, integer } from './common.mjs'
import { stream } from './media.mjs'
import { absDevices } from './abs-devices.mjs'
import { absYear } from './abs-year.mjs'
import { absHistory } from './abs-history.mjs'
import { absBookmarks } from './abs-bookmarks.mjs'
import { absAuth, absIdentity, protocol } from './abs-auth.mjs'
import { absPlaylists } from './abs-playlists.mjs'
import { absPeople } from './abs-people.mjs'
import { absSeries } from './abs-series.mjs'
import { absCatalog } from './abs-catalog.mjs'
import { absItem, absTracks } from './abs-items.mjs'
import { serveHls } from './abs-hls.mjs'
import { absHome } from './abs-home.mjs'
import { absPlayback } from './abs-playback.mjs'

const media = /^\/api\/items\/\d+\/(?:cover|file\/[\w-]+(?:\/download)?|ebook(?:\/\d+)?|download)$/

function parseComicPage(file, body) {
  const location = body.ebookLocation
  if (location == null) return undefined
  const count = file.comic?.count
  check(Number.isSafeInteger(count) && count > 0, 422, 'This comic has no page count yet')
  let page
  if (typeof location === 'number') page = location
  else if (typeof location === 'string' && /^[1-9]\d{0,15}$/.test(location)) page = Number(location)
  check(Number.isSafeInteger(page) && page >= 1 && page <= count, 422, 'Invalid comic page')
  const fraction = body.ebookProgress
  check(Math.abs(fraction - (page - 1) / count) <= 1e-6, 422, 'Comic page and progress disagree')
  return { page }
}

export function absClient(db, { mail, deliverBooks, segments, native, books, auth, events, player, reader, updates, payload, mark, shelves, playlists: sequences, setStatus }) {
  const devices = absDevices(mail, deliverBooks, books)
  const bookmarks = absBookmarks(db, mark)
  const sessions = absAuth(db, auth, native)
  const catalog = absCatalog(db, books, player)
  const yearStats = absYear(db, native, catalog)
  const history = absHistory(db, native, catalog)
  const people = absPeople(db, native, catalog)
  const series = absSeries(db, native, catalog)
  const home = absHome(db, native, catalog, people, series)
  const playlists = absPlaylists(db, native, catalog, shelves, sequences)
  const playback = absPlayback(db, player, events, updates, !!segments)

  async function resolve(client, id) {
    return catalog.edition(client, await books.detail(client, integer(+id)))
  }

  function recordStatus(user, book, finished, partial, editedAt) {
    const status = finished ? 'read' : partial ? 'reading' : 'unread'
    if (book.readStatus?.status === status) return
    setStatus(user, book, status, editedAt)
    updates.publish(user, 'book')
    updates.publish(user, 'goals')
  }

  async function saveEbook(client, edition, body, verify) {
    const file = edition.book.files[0]
    const { ebookProgress: fraction, lastUpdate } = body
    check([body.currentTime, body.duration, body.progress].every(value => value == null || value === 0),
      422, 'Keep listening progress separate from reading')
    const editedAt = new Date(lastUpdate == null ? Date.now() : integer(lastUpdate, 1, Date.now())).toISOString()
    const { book, progress } = edition
    if (lastUpdate != null && book.readStatus?.updatedAt)
      check(book.readStatus.updatedAt < editedAt, 409, 'A newer status is available')
    if (fraction === undefined && typeof body.isFinished === 'boolean') {
      const changed = reader.textChangedAt(client.user, file)
      if (lastUpdate != null && changed) check(changed < editedAt, 409, 'A newer position is available')
      if (body.hideFromContinueListening !== undefined) setHidden(client, edition, body.hideFromContinueListening)
      if (body.isFinished !== !!progress?.isFinished) {
        const partial = progress?.ebookProgress > 0 && progress.ebookProgress < 1
        recordStatus(client.user, book, body.isFinished, partial, lastUpdate == null ? undefined : editedAt)
      }
      return (await catalog.edition(client, book)).progress ?? { success: true, isFinished: false }
    }
    check(Number.isFinite(fraction) && fraction >= 0 && fraction <= 1, 422, 'Invalid ebook progress')
    check(body.isFinished === undefined || body.isFinished === (fraction === 1 || edition.book.readStatus?.status === 'read'),
      422, 'Send changes to reading status separately from the percentage')
    const page = file.kind === 'CBX' ? parseComicPage(file, body) : undefined
    const { results: [result] } = await reader.save(client, [{
      fileId: file.id, kind: 'text', percentage: Number((fraction * 100).toFixed(8)), editedAt, ...(page && { text: page }),
    }], {
      onSaved: () => {
        if (body.hideFromContinueListening !== undefined) setHidden(client, edition, body.hideFromContinueListening)
      },
      allow: current => {
        verify()
        check(current.version === file.version && current.comic?.count === file.comic?.count, 409, 'This edition has changed')
        const text = reader.textPosition(client.user, current)
        check(!text.locator && (!text.page || page) && !text.lastLocator, 422,
          'This book has an exact reading position. Continue it in Enve.')
        return true
      },
    })
    check(result.status === 'saved', 409, 'A newer position is available')
    updates.publish(client.user, 'reading')
    return (await catalog.edition(client, edition.book)).progress
  }

  function setHidden(client, { book, media }, hide) {
    if (media) catalog.visibility.setItem(client.user, book.id, hide)
    else catalog.visibility.setReading(client.user, book.id, book.files[0].version, hide)
  }

  async function patchProgress(client, edition, body, verify) {
    check(body.isFinished === undefined || typeof body.isFinished === 'boolean')
    check(body.episodeId == null, 422, 'Episodes are not supported')
    const hide = body.hideFromContinueListening
    if (hide !== undefined) {
      check(typeof hide === 'boolean')
      if (Object.keys(body).length === 1) {
        check(edition.progress, 404)
        setHidden(client, edition, hide)
        return { ...edition.progress, hideFromContinueListening: hide }
      }
    }
    if (!edition.media) return saveEbook(client, edition, body, verify)
    const { book } = edition
    if (body.isFinished != null && body.lastUpdate != null && book.readStatus?.updatedAt)
      check(integer(body.lastUpdate, 1, Date.now()) > Date.parse(book.readStatus.updatedAt), 409, 'A newer status is available')
    const saved = playback.write(client, edition, body)
    check(saved, 409, 'A newer position is available')
    if (body.isFinished === true || (body.isFinished === false && book.readStatus?.status === 'read'))
      recordStatus(client.user, book, !!saved.completed, saved.globalPositionMs > 0, body.lastUpdate == null ? undefined : new Date(body.lastUpdate).toISOString())
    if (hide !== undefined) catalog.visibility.setItem(client.user, edition.book.id, hide)
    return catalog.audioProgress(client.user, edition.book.id, saved)
  }

  function batchItemId(value) {
    if (typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value)) value = Number(value)
    return Number.isSafeInteger(value) && value > 0 ? value : null
  }

  async function patchProgressBatch(client, rows, verify) {
    check(rows.length > 0)
    check(rows.length <= 200, 413, 'Send up to 200 updates at a time')
    const results = []
    for (const row of rows) {
      verify()
      const id = row && typeof row === 'object' && !Array.isArray(row) ? batchItemId(row.libraryItemId) : null
      const libraryItemId = id === null ? null : String(id)
      try {
        check(id !== null)
        const { libraryItemId: _, ...body } = row
        const edition = await resolve(client, id)
        verify()
        await patchProgress(client, edition, body, verify)
        results.push({ libraryItemId, success: true })
      } catch (error) {
        if (![400, 403, 404, 409, 412, 422].includes(error.status)) throw error
        results.push({ libraryItemId, success: false, status: error.status })
      }
    }
    return { results }
  }

  async function serve(req, res, client, edition, part, ino, verify) {
    const { book, media } = edition
    const root = 'media/book/' + book.id + '/'
    if (part === 'cover') return stream(req, res, client, root + 'cover', undefined, { verify })
    const download = part.endsWith('download')
    if (download || !media) check(native.account(client.user)?.permissions.canDownload, 403, 'Download permission required')
    const file = book.files[0]
    if (!media) {
      check(!ino || ino === String(file.id), 404)
      return stream(req, res, client, 'books/' + book.id + '/content?bookType=' + file.kind,
        download ? file.filename : undefined, { verify })
    }
    check(!part.startsWith('ebook'), 404)
    if (!ino) check(media.assets.length === 1, 409, 'Download individual tracks')
    const asset = ino ? media.assets.find(a => a.assetId === ino) : media.assets[0]
    check(asset, 404)
    const suffix = asset.trackIndex == null ? '' : '&trackIndex=' + asset.trackIndex
    const filename = download ? absTracks(book, media)[asset.sequence].metadata.filename : undefined
    return stream(req, res, client, 'audiobooks/' + book.id + '/stream?bookType=AUDIOBOOK' + suffix, filename, { verify })
  }

  return async function handle(req, res, path, query) {
    const method = req.method === 'HEAD' ? 'GET' : req.method
    const route = method + ' ' + path
    res.setHeader('Cache-Control', 'private, no-store')
    if (route === 'GET /ping') return { success: true }
    if (route === 'GET /status') return {
      app: 'audiobookshelf', serverVersion: protocol, isInit: !native.setupRequired(),
      language: 'en-us', authMethods: ['local'], authFormData: {}, source: 'Enve Library',
    }
    if (route === 'POST /logout') return sessions.logout(req)
    res.setHeader('Referrer-Policy', 'no-referrer')
    const hls = /^\/hls\/([a-f0-9-]{36})\/(?:output\.m3u8|(\d{1,5})\.ts)$/.exec(path)
    const token = method === 'GET' && (media.test(path) || hls) ? query.get('token') : null
    const { client, tokens } = route === 'POST /login' ? await sessions.login(await payload(req, 8192), req.headers['user-agent'])
      : route === 'POST /auth/refresh' ? sessions.refresh(req)
        : { client: sessions.identify(req, token) }
    const account = native.account(client.user)
    check(account, 401)
    const identity = () => absIdentity(account, catalog.progress(account), bookmarks.all(account),
      catalog.visibility.hiddenSeries(account), tokens, devices.list(account))
    if (tokens || route === 'POST /api/authorize' || route === 'GET /api/me') {
      return path === '/api/me' ? identity().user : identity()
    }
    const verify = () => check(sessions.identify(req, token).sessionId === client.sessionId, 401)
    if (route === 'POST /api/me/ereader-devices' || route === 'POST /api/emails/send-ebook-to-device') {
      const body = await payload(req, 131072)
      verify()
      const current = native.account(client.user)
      check(current, 401)
      if (path === '/api/me/ereader-devices') return devices.replace(current, body)
      return devices.send(client, current, body, verify)
    }
    if (hls) {
      check(method === 'GET', 405)
      const row = playback.session(client, hls[1])
      check(row.transcode && segments, 404)
      const current = async () => {
        const edition = await resolve(client, row.book)
        verify()
        playback.session(client, row.id)
        check(row.manifest === edition.media?.revision, 409, 'Recording changed. Reopen this book.')
        return edition.media
      }
      const media = await current()
      return serveHls(req, res, client, segments, row, media, hls[2], req.headers.authorization ? null : token, current)
    }
    const optionalBody = async () => req.headers['transfer-encoding'] || Number(req.headers['content-length']) ? payload(req, 16384) : {}
    if (route === 'GET /api/libraries') return { libraries: catalog.libraries(account) }
    if (route === 'GET /api/me/sessions') return sessions.list(client, query)
    const loginSession = /^\/api\/me\/sessions\/([^/]+)$/.exec(path)
    if (loginSession && method === 'DELETE') return sessions.remove(client, loginSession[1])
    if (route === 'GET /api/me/listening-sessions') return history.list(client, query)
    const year = /^\/api\/me\/stats\/year\/([^/]+)$/.exec(path)
    if (method === 'GET' && year) return yearStats(client, year[1])
    if (route === 'GET /api/me/listening-stats') return history.stats(client)
    const itemHistory = /^\/api\/me\/item\/listening-sessions\/(\d+)$/.exec(path)
    if (method === 'GET' && itemHistory) return history.list(client, query, integer(+itemHistory[1]))
    if (route === 'PATCH /api/me/progress/batch/update') {
      const rows = await payload(req, 1024 * 1024, true)
      verify()
      return patchProgressBatch(client, rows, verify)
    }
    if (route === 'GET /api/me/progress') return catalog.progress(account, query)
    if (route === 'GET /api/me/items-in-progress') {
      const { mediaProgress, ...page } = catalog.progress(account, query, true)
      const rows = mediaProgress.map(entry => ({ id: +entry.id }))
      const libraryItems = await catalog.items(client, rows)
      verify()
      return { ...page, libraryItems: libraryItems.map(item => ({ ...item, progressLastUpdate: item.userMediaProgress?.lastUpdate })) }
    }

    if (route === 'GET /api/playlists') return playlists.read(client, verify, query)
    if (method !== 'GET' && (path === '/api/playlists' || path.startsWith('/api/playlists/'))) {
      const body = method === 'DELETE' || path.startsWith('/api/playlists/collection/') ? {} : await payload(req, 1024 * 1024)
      verify()
      const result = await playlists.write(client, verify, method, path, body)
      updates.publish(client.user, 'book')
      return result
    }
    const playlist = /^\/api\/playlists\/(\d+)-(\d+)$/.exec(path)
    if (playlist && method === 'GET') return playlists.read(client, verify, query, integer(+playlist[1]), integer(+playlist[2]))
    const profile = /^\/api\/(authors|series)\/([a-f0-9]{64})$/.exec(path)
    if (profile && method === 'GET') {
      const directory = profile[1] === 'authors' ? people : series
      return directory.detail(client, verify, profile[2], query)
    }
    const library = /^\/api\/libraries\/(\d+)(?:\/(?:(items|search|personalized|filterdata|playlists|authors|narrators|series)|series\/([a-f0-9]{64})))?$/.exec(path)
    if (library && method === 'GET') {
      const id = integer(+library[1])
      const target = catalog.libraries(account).find(row => +row.id === id)
      check(target, 404)
      const action = library[2]
      if (library[3]) return series.detail(client, verify, library[3], query, id)
      if (action === 'series') return series.list(client, verify, id, query)
      if (action === 'authors' || action === 'narrators') return people.list(client, verify, id, query, action.slice(0, -1))
      if (action === 'playlists') return playlists.read(client, verify, query, id)
      if (action === 'items') return catalog.page(client, id, query)
      if (action === 'search') {
        const result = await catalog.page(client, id, query, true)
        const options = new URLSearchParams({ q: query.get('q'), limit: query.get('limit') || '50',
          page: query.get('page') || '0', minified: '1' })
        if (!Number(options.get('limit'))) options.set('limit', '200')
        const matches = await series.list(client, verify, id, options, true)
        result.series = matches.results.map(({ books, ...series }) => ({ series, books }))
        result.authors = people.list(client, verify, id, options, 'author').results
        result.narrators = people.list(client, verify, id, options, 'narrator').results
        return result
      }
      if (action === 'personalized') return home(client, verify, id, query)
      if (action === 'filterdata') return catalog.filters(id)
      return query.get('include')?.split(',').includes('filterdata')
        ? { library: target, filterdata: catalog.filters(id), issues: 0, numUserPlaylists: playlists.count(client.user, id) } : target
    }
    if (route === 'POST /api/items/batch/get') {
      const { libraryItemIds } = await payload(req)
      verify()
      check(Array.isArray(libraryItemIds) && libraryItemIds.length <= 50)
      const ids = libraryItemIds.map(id => ({ id: integer(+id) }))
      const libraryItems = await catalog.items(client, ids, true)
      check(libraryItems.length === ids.length, 403)
      return { libraryItems }
    }
    const item = /^\/api\/items\/(\d+)(?:\/(play|cover|download|(?:ebook|file)(?:\/([\w-]+)(?:\/download)?)?))?$/.exec(path)
    if (item) {
      const part = item[2]
      if (method === 'POST' && part === 'play') {
        const body = await optionalBody()
        const edition = await resolve(client, item[1])
        verify()
        return playback.open(client, edition, body)
      }
      check(method === 'GET', 405)
      const edition = await resolve(client, item[1])
      if (!part) return absItem(edition.book, edition.media, { ...edition, expanded: true })
      check(media.test(path), 404)
      return serve(req, res, client, edition, part, item[3], verify)
    }
    if (route === 'GET /api/me/bookmarks') return bookmarks.all(account, query)
    const marks = /^\/api\/me\/bookmarks\/(\d+)$/.exec(path)
    if (method === 'GET' && marks) return bookmarks.handle(client, await resolve(client, marks[1]), method)
    const change = /^\/api\/me\/item\/(\d+)\/bookmark(?:\/(\d+(?:\.\d+)?))?$/.exec(path)
    if (change) {
      check(change[2] ? method === 'DELETE' : ['POST', 'PATCH'].includes(method), 405)
      const body = change[2] ? { time: +change[2] } : await payload(req, 8192)
      verify()
      return bookmarks.handle(client, await resolve(client, change[1]), method, body.time, body.title)
    }
    if (route === 'POST /api/session/local' || route === 'POST /api/session/local-all') {
      const body = await payload(req)
      const batch = path.endsWith('-all')
      const rows = batch ? body.sessions : [body]
      check(Array.isArray(rows) && rows.length <= 100)
      const results = []
      for (const row of rows) {
        verify()
        try {
          check(row && (typeof row.libraryItemId === 'string' || Number.isInteger(row.libraryItemId)))
          const edition = await resolve(client, row.libraryItemId)
          results.push(playback.offline(client, edition, row))
        } catch (error) {
          if (!batch || ![400, 403, 404, 409, 422].includes(error.status)) throw error
          results.push({ id: typeof row?.id === 'string' ? row.id : '', success: false, progressSynced: false, error: error.message })
        }
      }
      return batch ? { results } : results[0]
    }
    const session = /^\/api\/session\/([a-f0-9-]{36})(?:\/(sync|close))?$/.exec(path)
    if (session) {
      check(method === (session[2] ? 'POST' : 'GET'), 405)
      const body = session[2] ? await optionalBody() : {}
      verify()
      const row = playback.session(client, session[1])
      const edition = await resolve(client, row.book)
      return playback.sync(client, edition, row, session[2], body)
    }
    const switchSeries = /^\/api\/me\/series\/([a-f0-9]{64})\/(remove-from|readd-to)-continue-listening$/.exec(path)
    if (switchSeries) {
      check(req.method === 'GET', 405)
      series.detail(client, verify, switchSeries[1], new URLSearchParams())
      catalog.visibility.setSeries(client.user, switchSeries[1], switchSeries[2] === 'remove-from')
      return identity().user
    }
    const dismiss = /^\/api\/me\/progress\/(\d+)\/remove-from-continue-listening$/.exec(path)
    if (dismiss) {
      check(req.method === 'GET', 405)
      const edition = await resolve(client, dismiss[1])
      verify()
      check(edition.progress, 404)
      setHidden(client, edition, true)
      return identity().user
    }
    const progress = /^\/api\/me\/progress\/(\d+)$/.exec(path)
    if (progress) {
      const body = method === 'PATCH' ? await payload(req, 16384) : null
      verify()
      const edition = await resolve(client, progress[1])
      verify()
      if (method === 'GET') {
        check(edition.progress, 404)
        return edition.progress
      }
      if (method === 'PATCH') return patchProgress(client, edition, body, verify)
      if (method === 'DELETE') {
        check(edition.media && edition.progress, 404)
        player.reset(client.user, edition.book, edition.media)
        updates.publish(client.user, 'listening')
        return { success: true }
      }
    }
    check(false, 404, 'Unsupported player operation')
  }
}
