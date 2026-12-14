import { randomBytes, randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { check } from './common.mjs'
import { koboConversion } from './kobo-conversion.mjs'
import { indexKepub } from './kepub.mjs'

const kib = 1024
const mib = kib * kib
const keyPattern = /^[\w-]{16,128}$/
const upstreamToken = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const book = '([1-9]\\d{0,15})'
const syncToken = /^[\x21-\x7e]{1,8192}$/
const rangePattern = /^bytes=\d{0,15}-\d{0,15}$/
const streamed = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'content-disposition', 'etag', 'last-modified']

const routes = [
  ['POST', /^api\/v3\/content\/checkforchanges$/, 'marksCheck'],
  ['GET', new RegExp('^api/v3/content/' + book + '/annotations$'), 'marksRead'],
  ['PATCH', new RegExp('^api/v3/content/' + book + '/annotations$'), 'marksWrite'],
  ['GET', /^initialization$/, 'initialization'],
  ['POST', /^auth\/device$/, 'device'],
  ['POST', /^analytics\/gettests$/, 'tests'],
  ['POST', /^analytics\/event$/, 'event'],
  ['POST', new RegExp('^products/' + book + '/rating/([0-5])$'), 'rating'],
  ['GET', /^library\/sync$/, 'sync'],
  ['GET', new RegExp('^library/' + book + '/metadata$'), 'metadata'],
  ['GET', new RegExp('^library/' + book + '/state$'), 'state'],
  ['PUT', new RegExp('^library/' + book + '/state$'), 'saveState'],
  ['GET', new RegExp('^books/' + book + '/download$'), 'download'],
  [
    'GET',
    /^books\/([\w-]{1,128})\/(?:([\w.-]{1,64})\/)?thumbnail\/([1-9]\d{0,3})\/([1-9]\d{0,3})\/(?:([1-9]\d?|100)\/)?(true|false)\/image\.jpg$/,
    'thumbnail',
  ],
]

function base(value, name, path) {
  let url
  try {
    url = new URL(value)
  } catch {
    check(false, 500, name + ' must be a URL')
  }
  check(
    ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash,
    500,
    name + ' must be a plain HTTP(S) URL',
  )
  if (!path) check(url.origin === value, 500, name + ' must be an origin without a path')
  return url
}

async function bounded(stream, limit) {
  const chunks = []
  let length = 0
  for await (const chunk of stream) {
    length += chunk.length
    if (length > limit) return null
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function parse(buffer) {
  try {
    return JSON.parse(buffer.toString())
  } catch {
    return undefined
  }
}

export function kobo({ catalog, keys, upstream, origin, onReadingState, onReadingStateRead, sharing, shelves, marks, ingest, store, delivery, statusSync }) {
  const site = base(origin, 'PUBLIC_ORIGIN')
  const grimmory = base(upstream, 'GRIMMORY_URL', true).href.replace(/\/$/, '')
  const forwarded = {
    'X-Forwarded-Host': site.hostname,
    'X-Forwarded-Port': site.port || (site.protocol === 'https:' ? '443' : '80'),
    'X-Forwarded-Proto': site.protocol.slice(0, -1),
  }
  const stateRequests = new Map()
  const convert = koboConversion()
  let indexing = 0

  async function withReadingState(user, bookId, operation) {
    const key = user + ':' + bookId
    const previous = stateRequests.get(key)
    const next = previous ? previous.then(operation, operation) : operation()
    stateRequests.set(key, next)
    try {
      return await next
    } finally {
      if (stateRequests.get(key) === next) stateRequests.delete(key)
    }
  }

  function rewrite(value, device) {
    const covers = new Map()
    const own = origin + '/api/kobo/' + device.key
    const prefixes = [origin, grimmory, site.protocol + '//' + site.hostname]
      .map((prefix) => prefix + '/api/kobo/' + device.token)
    const visit = (node) => {
      if (typeof node === 'string') {
        let text = node === grimmory || node === grimmory + '/' || node === site.protocol + '//' + site.hostname
          ? origin : node
        for (const prefix of prefixes) {
          if (node.startsWith(prefix + '/')) text = own + node.slice(prefix.length)
        }
        check(!text.includes(device.token), 502, 'Grimmory returned an unexpected Kobo link')
        return text
      }
      if (Array.isArray(node)) return node.map(visit)
      if (node && typeof node === 'object') {
        const result = Object.create(null)
        for (const [name, item] of Object.entries(node)) {
          check(!name.includes(device.token), 502, 'Grimmory returned an unexpected Kobo link')
          result[name] = visit(item)
        }
        if (typeof result.CoverImageId === 'string' && /^[\w-]{1,128}$/.test(result.CoverImageId) &&
            /^[1-9]\d{0,15}$/.test(result.EntitlementId ?? '') && Number.isSafeInteger(Number(result.EntitlementId)))
          covers.set(result.CoverImageId, Number(result.EntitlementId))
        return result
      }
      return node
    }
    const result = visit(value)
    if (covers.size) keys.rememberKoboCovers(device.key, covers)
    return result
  }

  async function send(device, path, { method = 'GET', headers, body, signal } = {}) {
    try {
      return await fetch(grimmory + '/api/kobo/' + device.token + '/v1/' + path, {
        method,
        redirect: 'manual',
        headers: { ...headers, ...forwarded, 'Accept-Encoding': 'identity' },
        body,
        signal: signal ?? AbortSignal.timeout(30000),
      })
    } catch {
      check(false, 502, 'Grimmory is unavailable')
    }
  }

  async function refuse(response) {
    await response.body?.cancel()
    check(false, [401, 403, 404].includes(response.status) ? response.status : 502, 'Grimmory declined the request')
  }

  async function json(response, device, limit) {
    if (response.status !== 200) await refuse(response)
    const buffer = await bounded(response.body ?? [], limit)
    check(buffer, 502, 'Grimmory response too large')
    const value = parse(buffer)
    check(value !== undefined, 502, 'Grimmory returned invalid JSON')
    return rewrite(value, device)
  }

  function reply(res, value, headers = {}) {
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json; charset=utf-8' })
    res.end(value === undefined ? '' : JSON.stringify(value))
  }

  async function body(req, limit, array = false) {
    check(req.headers['content-type']?.split(';')[0].trim().toLowerCase() === 'application/json', 415)
    const buffer = await bounded(req, limit)
    check(buffer, 413)
    const value = parse(buffer)
    check(value && typeof value === 'object' && Array.isArray(value) === array)
    return value
  }

  async function authorize(secret) {
    const client = await keys.authenticateKobo(secret)
    const account = await client.get('users/me')
    const permissions = account?.permissions ?? {}
    check(account?.id === client.user, 401, 'Sign in required')
    check(permissions.canSyncKobo === true || permissions.admin === true, 403, 'Kobo sync permission required')
    const settings = await client.get('kobo-settings')
    check(typeof settings?.token === 'string' && upstreamToken.test(settings.token), 409, 'Kobo sync is not set up')
    return { client, device: { key: secret, token: settings.token }, permissions }
  }

  function staleBookmark(copy, state) {
    if (!copy?.replacedAt || !state?.CurrentBookmark) return false
    const at = Date.parse(state.CurrentBookmark.LastModified ?? state.LastModified)
    return !Number.isFinite(at) || at < Math.floor(Date.parse(copy.replacedAt) / 1000) * 1000
  }

  async function readState(device, client, book, delivery, copy = delivery) {
    const read = async () => {
      const value = await json(
        await send(device, 'library/' + book.id + '/state', { headers: { Accept: 'application/json' } }),
        device, 256 * kib,
      )
      const states = Array.isArray(value) ? value : value?.ReadingStates
      if (Array.isArray(states)) {
        for (const state of states) if (staleBookmark(copy, state)) delete state.CurrentBookmark
      }
      return value
    }
    const state = await read()
    if (!delivery || !onReadingStateRead) return { state }
    try {
      const result = await onReadingStateRead(client, book, state, delivery.chapter)
      if (result === true) {
        const fresh = await read()
        return { state: fresh, change: (Array.isArray(fresh) ? fresh : fresh?.ReadingStates)?.[0] }
      }
      if (result) return {
        state: Array.isArray(state) ? [result] : { ...state, ReadingStates: [result] },
        change: result,
      }
      return { state, unchanged: true }
    } catch {
      return { state }
    }
  }

  async function syncPositions(client, device, page, next) {
    if (sharing && !sharing(client.user)) return
    const pending = keys.pendingKoboPositions(device.key)
    if (!pending.length) return
    const books = await catalog.koboBooks(client, pending.map((item) => item.book))
    for (const row of pending) {
      const book = books.get(row.book)
      if (book?.files.find((item) => item.role === 'primary')?.version !== row.version) {
        keys.offerKoboPosition(row, next)
        continue
      }
      const id = String(book.id)
      if (page.some((entry) => entry.ChangedEntitlement?.BookEntitlement?.Id === id)) continue
      await withReadingState(client.user, book.id, async () => {
        const delivery = keys.koboDelivery(device.key, book.id)
        if (delivery?.pending || delivery?.version !== row.version) return
        const { change, unchanged } = await readState(device, client, book, delivery)
        if (sharing && !sharing(client.user)) return
        if (change?.EntitlementId === id) {
          const existing = page.flatMap((entry) => [entry.ChangedReadingState, entry.NewEntitlement])
            .filter((entry) => entry?.ReadingState?.EntitlementId === id)
          for (const entry of existing) entry.ReadingState = { ...entry.ReadingState, ...change }
          if (!existing.length) page.push({ ChangedReadingState: { ReadingState: change } })
        } else if (!unchanged) return
        keys.offerKoboPosition(row, next)
      })
    }
  }

  async function stream(req, res, device, path, edition, client, book) {
    const range = req.headers.range
    const controller = new AbortController()
    res.once('close', () => controller.abort())
    const prefs = edition && delivery?.preferences(client.user)
    const revision = new URL(req.url, site).searchParams.get('delivery')
    const oldFormat = prefs && revision !== null && revision !== String(prefs.revision)
    const part = !oldFormat && typeof range === 'string' && rangePattern.test(range) ? range : undefined
    let response
    if (prefs && prefs.mode !== 'server') {
      response = await convert(client, book, edition, prefs, part, controller.signal, req.headers['if-range'])
    } else {
      response = await send(device, path, { headers: part ? { Range: part } : {}, signal: controller.signal })
      if (prefs && response.status >= 500 && book.files.filter(f => f.kind === 'EPUB').length === 1) {
        await response.body?.cancel()
        response = await convert(client, book, edition, prefs, undefined, controller.signal)
      }
    }
    if (![200, 206, 416].includes(response.status)) await refuse(response)
    if (prefs && delivery.preferences(client.user).revision !== prefs.revision) {
      await response.body?.cancel()
      check(false, 409, 'Kobo settings changed. Restart the download.')
    }
    const headers = {}
    for (const name of streamed) {
      const value = response.headers.get(name)
      if (value) headers[name] = value
    }
    res.writeHead(response.status, headers)
    if (!response.body || req.method === 'HEAD') {
      await response.body?.cancel()
      res.end()
      return false
    }
    const complete = edition && req.method === 'GET' && !part && response.status === 200
    const kepub = complete && /\.kepub(?:\.epub)?(?:"|;|$)/i.test(headers['content-disposition'] ?? '')
    const capture = kepub && indexing < 2 && Number(headers['content-length'] ?? 0) <= 24 * mib
    const chunks = []
    let size = 0
    if (capture) indexing++
    try {
      const source = Readable.fromWeb(response.body)
      if (capture) source.on('data', (chunk) => {
        size += chunk.length
        if (size <= 24 * mib) chunks.push(chunk)
        else chunks.length = 0
      })
      await pipeline(source, res)
      if (!complete) return
      const chapters = chunks.length ? await indexKepub(Buffer.concat(chunks)).catch(() => []) : []
      return { kepub, chapters }
    } catch {
      res.destroy()
    } finally {
      if (capture) indexing--
    }
  }

  async function handle(req, res, pathname) {
    check(req.url.split('?')[0] === pathname, 404, 'Route unavailable')
    const parts = /^\/api\/kobo\/([^/]+)\/(v1\/|api\/v3\/)(.+)$/.exec(pathname)
    check(parts && keyPattern.test(parts[1]), 404, 'Route unavailable')
    const method = req.method === 'HEAD' ? 'GET' : req.method
    let match, name
    for (const [verb, pattern, label] of routes) {
      if (verb !== method) continue
      if ((parts[2] === 'api/v3/') !== label.startsWith('marks')) continue
      match = pattern.exec(parts[2] === 'v1/' ? parts[3] : parts[2] + parts[3])
      if (match) {
        name = label
        break
      }
    }
    const storeRoute = parts[2] + parts[3]
    if (!name && store?.endpoint(req.method, storeRoute)) name = 'store'
    check(name, 404, 'Route unavailable')
    const { client, device, permissions } = await authorize(parts[1])
    const user = client.user
    const metadata = async (book, signal) => json(
      await send(device, 'library/' + book + '/metadata', { headers: { Accept: 'application/json' }, signal }), device, 512 * kib,
    )
    const id = Number(match?.[1])
    const gate = (bookId) => catalog.detail(client, bookId)
    const action = name.startsWith('marks') ? name :
      { sync: 'sync', download: 'download', state: 'read', saveState: 'write', rating: 'rating', event: 'event' }[name]
    let count = null
    let pending = false
    if (action && req.method !== 'HEAD') {
      res.once('close', () => {
        try {
          keys.recordKoboActivity(device.key, action, res.writableFinished ? res.statusCode : 499, count, pending)
        } catch {
          console.warn('Unable to save Kobo activity')
        }
      })
    }

    if (name === 'store') {
      const input = req.method === 'GET' ? undefined : await body(req, 2 * mib)
      const { value, tag, status } = await store.relay(req, device, storeRoute, input)
      if (tag) res.setHeader('ETag', tag)
      if (value !== undefined) res.setHeader('Content-Type', 'application/json; charset=utf-8')
      return res.writeHead(status).end(JSON.stringify(value))
    }
    if (name === 'marksCheck') {
      const rows = await body(req, 2 * mib, true)
      const changes = await marks.changes(client, device.key, rows)
      if (store) changes.push(...await store.changes(req, device, rows))
      return reply(res, changes)
    }
    if (name === 'marksRead' || name === 'marksWrite') {
      check(req.method !== 'HEAD', 405)
      const input = name === 'marksWrite' ? await body(req, 2 * mib) : null
      return withReadingState(user, id, async () => {
        const result = await marks.exchange(client, device.key, id, input, req.headers['if-none-match'])
        if (!result) return res.writeHead(204).end()
        if (!result.payload) return res.writeHead(304, { ETag: result.etag }).end()
        return reply(res, result.payload, { ETag: result.etag })
      })
    }
    if (name === 'initialization') {
      const response = await send(device, 'initialization', { headers: { Accept: 'application/json' } })
      const apiToken = response.headers.get('x-kobo-apitoken')
      const value = await json(response, device, 256 * kib)
      if (value?.Resources && store?.session(device).generation) store.resources(value.Resources)
      if (value?.Resources && marks) value.Resources.reading_services_host = origin
      if (value?.Resources && ingest) {
        const base = origin + '/api/kobo/' + device.key + '/v1'
        value.Resources.rating = base + '/products/{ProductId}/rating/{Rating}'
        value.Resources.post_analytics_event = base + '/analytics/event'
      }
      return reply(res, value, apiToken && !apiToken.includes(device.token) && /^[\w=+/-]{1,256}$/.test(apiToken)
        ? { 'x-kobo-apitoken': apiToken } : {})
    }
    if (name === 'device') {
      const { UserKey } = await body(req, 8 * kib)
      check(typeof UserKey === 'string' && /^[\x21-\x7e]{1,256}$/.test(UserKey))
      return reply(res, {
        AccessToken: randomBytes(18).toString('base64url'),
        RefreshToken: randomBytes(18).toString('base64url'),
        TokenType: 'Bearer',
        TrackingId: randomUUID(),
        UserKey,
      })
    }
    if (name === 'tests') {
      await body(req, 16 * kib)
      return reply(res, { Result: 'Success', TestKey: randomBytes(18).toString('base64url') })
    }
    if (name === 'event') {
      const data = await bounded(req, 256 * kib)
      check(data, 413)
      if (ingest) await ingest(client, device.key, parse(data))
      return reply(res)
    }
    if (name === 'rating') {
      check(await bounded(req, 16 * kib), 413)
      await ingest(client, device.key, null, { type: 'RateBook', book: id, stars: Number(match[2]) })
      return reply(res)
    }
    if (name === 'sync') {
      const incoming = req.headers['x-kobo-synctoken']
      const cursor = typeof incoming === 'string' && syncToken.test(incoming) ? incoming : undefined
      const sync = store ? store.session(device, cursor) : { local: cursor }
      const token = sync.local
      if (req.method === 'GET' && token && sync.id) {
        keys.acknowledgeKoboPositions?.(sync.id, token)
        statusSync?.acknowledge(sync.id, token)
      }
      async function finish(value, local, last) {
        const merged = store && await store.merge(req, device, sync, local, last)
        if (merged?.entries.length) value = value.concat(merged.entries)
        const next = merged?.next ?? local
        pending = merged?.more ?? !last
        count = value.filter((entry) => entry?.NewEntitlement || entry?.ChangedEntitlement || entry?.ChangedProductMetadata || entry?.DeletedEntitlement).length
        return reply(res, value, {
          ...(next && { 'x-kobo-synctoken': next }),
          'x-kobo-sync': pending ? 'continue' : '',
        })
      }
      if (sync.more && req.method === 'GET') return finish([], token, true)
      const tags = req.method === 'GET' && shelves ? await shelves.prepare(client) : null
      const response = await send(device, 'library/sync', {
        headers: { Accept: 'application/json', ...(typeof token === 'string' && syncToken.test(token) && { 'x-kobo-synctoken': token }) },
      })
      const next = response.headers.get('x-kobo-synctoken')
      const more = response.headers.get('x-kobo-sync')
      const page = await json(response, device, 8 * mib)
      check(Array.isArray(page), 502, 'Grimmory returned invalid JSON')
      const lastPage = more?.toLowerCase() !== 'continue'
      let value = tags ? shelves.render(device.key, page, tags, token, next, lastPage) : page
      const redelivering = delivery && req.method === 'GET' && await delivery.updatePage(
        client, sync.id, value, token, next && syncToken.test(next) ? next : undefined, lastPage, metadata,
      )
      const receipt = next && next !== token && syncToken.test(next) ? next : undefined
      if (onReadingStateRead && req.method === 'GET' && lastPage && receipt) {
        // A failed enrichment must leave the upstream page and its sync token usable.
        await syncPositions(client, device, value, receipt).catch(() => {})
      }
      if (onReadingStateRead) value = value.filter((entry) => {
        const change = entry?.ChangedReadingState ?? entry?.NewEntitlement ?? entry?.ChangedEntitlement
        const bookId = Number(change?.ReadingState?.EntitlementId ?? change?.BookEntitlement?.Id)
        if (!change?.ReadingState || !Number.isSafeInteger(bookId) || bookId <= 0) return true
        const copy = keys.koboDelivery(device.key, bookId)
        if (!copy?.pending) {
          if (staleBookmark(copy, change.ReadingState)) delete change.ReadingState.CurrentBookmark
          return true
        }
        if (entry.ChangedReadingState) return false
        delete change.ReadingState
        return true
      })
      let moreStatus = false
      if (statusSync && req.method === 'GET') {
        moreStatus = await statusSync.updatePage(client, sync.id, value, receipt, lastPage, async (book, signal) => {
          const reply = await send(device, 'library/' + book + '/state', { headers: { Accept: 'application/json' }, signal })
          return json(reply, device, 256 * kib)
        }, book => keys.koboDelivery(device.key, book))
      }
      return finish(value, next && syncToken.test(next) ? next : undefined, lastPage && !redelivering && !moreStatus)
    }
    if (name === 'thumbnail') {
      const bookId = keys.koboCover(device.key, match[1])
      const location = !bookId && store?.cover(device, match)
      if (location) return res.writeHead(302, { Location: location, 'Referrer-Policy': 'no-referrer' }).end()
      check(bookId, 404, 'Sync your Kobo to load this cover')
      await gate(bookId)
      const [, imageId, version, width, height, quality, grey] = match
      const path = ['books', imageId, version, 'thumbnail', width, height, quality, grey, 'image.jpg'].filter(Boolean).join('/')
      return stream(req, res, device, path)
    }

    const visibleBook = await gate(id)
    const edition = visibleBook.files?.find(({ role, kind, folder }) => role === 'primary' && kind === 'EPUB' && !folder)
    const delivered = () => {
      const copy = edition && keys.koboDelivery(device.key, id)
      check(!copy?.pending, 409, 'Confirm the new copy in Reader connections')
      check(!copy || [edition.version, 'plain-' + edition.version].includes(copy.version), 409, 'Download the current edition')
      return copy
    }
    if (name === 'download') {
      check(permissions.admin || permissions.canDownload, 403, 'Download permission required')
      return withReadingState(user, id, async () => {
        const delivery = await stream(req, res, device, 'books/' + id + '/download', edition, client, visibleBook)
        if (delivery)
          keys.rememberKoboDelivery(device.key, id, delivery.kepub ? edition.version : 'plain-' + edition.version, delivery.chapters)
      })
    }
    if (name === 'metadata') {
      const value = await metadata(id)
      if (edition && delivery && Array.isArray(value)) {
        const prefs = delivery.preferences(user)
        for (const item of value) delivery.format(item, prefs)
      }
      return reply(res, value)
    }
    const statePath = 'library/' + id + '/state'
    if (name === 'state')
      return withReadingState(user, id, async () => {
        const delivery = delivered()
        const eligible = req.method === 'GET' && edition && delivery?.version === edition.version
        const { state } = await readState(device, client, visibleBook, eligible && delivery, delivery)
        const result = statusSync && req.method === 'GET' ? await statusSync.state(client, visibleBook, state) : state
        return reply(res, result)
      })

    const input = await body(req, 64 * kib)
    const states = input.ReadingStates
    check(
      Object.keys(input).join() === 'ReadingStates' &&
        Array.isArray(states) &&
        states.length >= 1 &&
        states.length <= 4 &&
        states.every((state) => state && typeof state === 'object' && state.EntitlementId === String(id)),
    )
    return withReadingState(user, id, async () => {
      const delivery = delivered()
      if (delivery?.replacedAt) check(states.every((state) =>
        Date.parse(state.CurrentBookmark?.LastModified ?? state.LastModified) >= Date.parse(delivery.replacedAt)),
      409, 'Position belongs to an older copy')
      const response = await send(device, statePath, {
        method: 'PUT',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      })
      const result = await json(response, device, 64 * kib)
      if ((result.RequestResult ?? result.requestResult) === 'Success' && onReadingState) {
        await onReadingState(client, visibleBook, states, delivery?.version === edition?.version && delivery?.chapter)
      }
      return reply(res, result)
    })
  }

  return { handle }
}
