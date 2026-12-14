import { check, integer } from './common.mjs'
import { stream } from './media.mjs'
import { siloAuth, siloUser } from './silo-auth.mjs'
import { siloCollections } from './silo-collections.mjs'
import { siloCatalog } from './silo-catalog.mjs'
import { siloFacets } from './silo-facets.mjs'
import { siloPlayback } from './silo-playback.mjs'
import { siloProgress } from './silo-progress.mjs'
import { siloSnapshots } from './silo-snapshots.mjs'
import { siloReading } from './silo-reading.mjs'
import { siloAnnotations } from './silo-annotations.mjs'
import { siloDetail, siloFileId } from './silo-items.mjs'

export function siloClient(db, { native, auth, books, player, payload, events, updates, reader, mark, shelves, playlists, smart, segments }) {
  const annotations = siloAnnotations(db, mark, books)
  const sessions = siloAuth(db, auth, native)
  const catalog = siloCatalog(db)
  const collections = siloCollections(db, { shelves, playlists, catalog, native, updates, smart })
  const facets = siloFacets(db)
  const progress = siloProgress(db, { player, updates })
  const snapshots = siloSnapshots(db, progress)
  const playback = siloPlayback(db, { installation: snapshots.installation_id, auth, player, events, updates, progress, segments })
  const lookup = db.prepare("SELECT * FROM catalog_books WHERE id=? AND type IN ('EPUB','PDF','AUDIOBOOK')")

  return async function handle(req, res, path, query) {
    res.setHeader('Cache-Control', 'private, no-store')
    const method = req.method === 'HEAD' ? 'GET' : req.method
    const route = method + ' ' + path
    if (route === 'GET /auth/oauth/capabilities') return {
      state: 'unsupported', available: false, native: false, linking: false, provider_logout: false, select_account: false,
    }
    if (route === 'GET /auth/providers') return {
      items: [{ id: 'local', display_name: 'Enve Library account', mode: 'credentials', default: true }],
      page: { has_more: false }, password_login: true,
    }
    if (route === 'POST /auth/login') return sessions.login(await payload(req, 8192), req.headers)
    if (route === 'POST /auth/refresh') return sessions.renew(await payload(req, 8192))
    const ticket = method === 'GET' && /^\/playback\/media\/([\w-]+)\/([\w-]+)(?:\/(output\.m3u8|[1-9]\d{0,2}\/(?:index\.m3u8|\d{1,5}\.ts)))?$/.exec(path)
    const signed = method === 'GET' && path.endsWith('/poster') && query.has('sig')
    const identify = () => {
      if (ticket) return playback.authorize(ticket[1], ticket[2])
      return signed ? sessions.poster(path, query) : sessions.identify(req)
    }
    const client = identify()
    if (route === 'POST /auth/logout') return sessions.logout(client)
    const account = native.account(client.user)
    check(account, 401)
    sessions.touch(client)
    if (route === 'GET /auth/sessions/capabilities') return {
      state: 'available', available: true, last_seen: true, admin_management: false,
    }
    if (route === 'GET /auth/sessions') return sessions.list(client, query)
    const signIn = /^\/auth\/sessions\/([^/]+)$/.exec(path)
    if (method === 'DELETE' && signIn) return sessions.revoke(client, signIn[1])
    const profile = String(account.id)
    if (route === 'GET /account/me') return siloUser(account)
    if (route === 'GET /profiles') return {
      items: [{ id: profile, name: account.name || account.username, is_primary: true, has_pin: false }],
      page: { has_more: false },
    }
    check(signed || ticket || req.headers['x-profile-id'] === profile, 403, 'Select your profile')
    async function resolve(id) {
      const row = lookup.get(integer(id))
      check(row?.type === 'AUDIOBOOK' && account.assignedLibraries.some(library => library.id === row.library), 404)
      const book = await books.detail(client, id)
      const media = await player.manifest(client, book)
      function verify() {
        const current = native.account(identify().user)
        const latest = lookup.get(id)
        check(latest?.type === 'AUDIOBOOK' && latest.hash === row.hash &&
          current?.assignedLibraries.some(library => library.id === latest.library), 404)
      }
      verify()
      return { book, media, verify, hash: row.hash, info: JSON.parse(row.info) }
    }

    if (ticket) return playback.serve(req, res, client, ticket[1], resolve, ticket[3])
    if (route === 'GET /sync/progress/capabilities') return snapshots.capabilities(account)
    if (route === 'POST /sync/progress/snapshots') {
      const body = await payload(req, 8192)
      const current = native.account(identify().user)
      check(current, 401)
      return snapshots.create(current, body, res)
    }
    const snapshot = /^\/sync\/progress\/snapshots\/([^/]+)$/.exec(path)
    if (method === 'GET' && snapshot) return snapshots.read(account, snapshot[1], query, res)
    if (route === 'GET /progress') return progress.list(account, query)
    if (route === 'POST /sync/progress') return progress.sync(client, await payload(req), resolve)
    if (route === 'GET /playback/capabilities') return playback.capabilities
    if (route === 'POST /playback/start' || /^(?:POST \/playback\/[\w-]+\/progress|DELETE \/playback\/[\w-]+)$/.test(route)) {
      const body = await payload(req, 65536)
      identify()
      if (body.installation_id !== playback.capabilities.installation_id) {
        res.statusCode = 409
        return { type: 'installation_changed', status: 409, detail: 'Reload playback capabilities' }
      }
      if (route === 'POST /playback/start') return playback.start(client, body, resolve)
      return playback.mutate(client, path.split('/')[2], body, method === 'DELETE', resolve)
    }
    if (route === 'GET /user/libraries') return catalog.libraries(account)
    if (/^\/(?:collections(?:\/|$)|library\/[^/]+\/(?:user-)?collections(?:\/|$))/.test(path)) {
      const body = ['POST', 'PUT', 'PATCH'].includes(method) ? await payload(req) : undefined
      const result = collections.handle(client, native.account(identify().user), method, path, query, body, res)
      if (result?.items && (result.page || path === '/collections/preview')) sessions.posters(client, result.items)
      return result
    }
    if (route === 'GET /catalog' || route === 'POST /catalog/query') {
      const params = method === 'GET' ? Object.fromEntries(query) : await payload(req)
      const current = native.account(identify().user)
      const page = params.source === 'user_collection'
        ? collections.browse(current, params) : catalog.page(current, params)
      sessions.posters(client, page.items)
      return page
    }
    if (route === 'GET /catalog/search/capabilities') return { facet_value_search: true }
    const ebook = /^\/ebooks\/ebook(?::|%3[Aa])(\d+)\/(progress|annotations)(?:\/([\w.-]+))?$/.exec(path)
    if (ebook) {
      const id = integer(+ebook[1])
      const row = lookup.get(id)
      check(row && row.type !== 'AUDIOBOOK' && account.assignedLibraries.some(library => library.id === row.library), 404)
      const body = ['POST', 'PUT', 'PATCH'].includes(method) ? await payload(req, 65536) : undefined
      const book = await books.detail(client, id)
      const fileId = siloFileId(book, null, row.hash)
      function verify() {
        const current = native.account(identify().user)
        const latest = lookup.get(id)
        check(latest?.hash === row.hash && latest.type === row.type && latest.name === row.name &&
          latest.added === row.added && current?.assignedLibraries.some(library => library.id === latest.library), 404)
      }
      verify()
      if (ebook[2] === 'progress') {
        check(!ebook[3] && (method === 'GET' || method === 'PUT'), 404)
        return siloReading({ reader, updates, client, book, fileId, verify }, body)
      }
      return annotations({ client, book, fileId, verify, query, method, req, res, id: ebook[3], body })
    }
    check(method === 'GET', 404)
    if (['/catalog/filters', '/catalog/filters/search', '/catalog/audiobook-groups'].includes(path))
      return facets(account, path, query)

    const item = /^\/catalog\/items\/(ebook|audiobook)(?::|%3[Aa])(\d+)(\/poster)?$/.exec(path)
    const read = /^\/ebooks\/(ebook)(?::|%3[Aa])(\d+)\/files\/([\w-]+)\/read$/.exec(path)
    const fileId = read?.[3] ?? (path === '/direct-download' ? query.get('file_id') : null)
    const fileBook = fileId && /^(\d+)-[a-f0-9]{32}$/.exec(fileId)?.[1]
    check(item || (fileBook && (!read || fileBook === read[2])), 404)
    const id = integer(Number(item?.[2] ?? fileBook))
    const row = lookup.get(id)
    check(row && account.assignedLibraries.some(library => library.id === row.library), 404)
    const audio = row.type === 'AUDIOBOOK'
    if (item || read) check((item ?? read)[1] === (audio ? 'audiobook' : 'ebook'), 404)
    if (fileId) check(siloUser(account).download_allowed, 403, 'Download permission required')

    function verify() {
      const current = native.account(identify().user)
      const latest = lookup.get(id)
      check(latest?.hash === row.hash && latest.type === row.type &&
        current?.assignedLibraries.some(library => library.id === latest.library), 404)
      if (fileId) check(siloUser(current).download_allowed, 403, 'Download permission required')
    }

    if (item?.[3]) return stream(req, res, client, 'media/book/' + id + '/cover', undefined, { verify })
    const book = await books.detail(client, id)
    const media = audio ? await player.manifest(client, book) : null
    verify()
    const detail = siloDetail(row, book, media)
    if (item) {
      if (media) {
        const state = player.read(client.user, book)
        if (state && !state.resetAt && state.manifestRevision === media.revision)
          detail.user_data = { position_seconds: state.globalPositionMs / 1000, duration_seconds: media.totalDurationMs / 1000, played: state.completed }
      }
      sessions.posters(client, [detail])
      return detail
    }
    const index = detail.versions.findIndex(version => version.file_id === fileId)
    check(index >= 0, 404)
    const filename = read ? undefined : detail.versions[index].file_name
    const track = media?.assets[index].trackIndex
    const source = audio
      ? 'audiobooks/' + id + '/stream?bookType=AUDIOBOOK' + (track == null ? '' : '&trackIndex=' + track)
      : 'books/' + id + '/content?bookType=' + book.files[0].kind
    return stream(req, res, client, source, filename, { verify })
  }
}
