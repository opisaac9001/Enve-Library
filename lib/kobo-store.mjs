import { randomUUID } from 'node:crypto'
import { check, digest, integer, transaction } from './common.mjs'

const store = 'https://storeapi.kobo.com'
const reading = 'https://readingservices.kobo.com'
const prefix = 'ENVE.'
const cursorPattern = /^[\x21-\x7e]{1,8192}$/
const storeId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const storeTitle = (id) => typeof id === 'string' && storeId.test(id)
const headers = ['x-kobo-apitoken', 'x-kobo-deviceid', 'x-kobo-userkey', 'x-kobo-platformid',
  'x-kobo-device', 'x-kobo-version', 'x-kobo-affiliate', 'user-agent', 'accept-language']

function outgoing(req, device) {
  const authorization = req.headers.authorization
  const bearer = /^Bearer ([a-zA-Z0-9._~+/=-]{1,8192})$/i.exec(authorization)?.[1]
  const privateValue = (value) => value.includes(device.key) || value.includes(device.token)
  if (!bearer || privateValue(bearer) || /^[\w-]{43}$/.test(bearer)) return
  const result = { authorization, accept: 'application/json' }
  for (const name of headers) {
    const value = req.headers[name]
    if (typeof value === 'string' && value.length <= 4096 && !privateValue(value)) result[name] = value
  }
  return result
}

async function read(response) {
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body ?? []) {
    bytes += chunk.length
    check(bytes <= 8 * 1024 * 1024, 502)
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}

export function koboStore(db, request = fetch) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS kobo_store(
      device INTEGER PRIMARY KEY REFERENCES device_keys(id) ON DELETE CASCADE,
      generation TEXT NOT NULL, status TEXT
    );
    CREATE TABLE IF NOT EXISTS kobo_store_pages(
      id INTEGER PRIMARY KEY, device INTEGER REFERENCES device_keys(id) ON DELETE CASCADE,
      cursor TEXT UNIQUE, local TEXT NOT NULL, remote TEXT, more INTEGER NOT NULL, total INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS kobo_store_device ON kobo_store_pages(device,id);
  `)
  const setting = db.prepare('SELECT generation,status FROM kobo_store WHERE device=?')
  const active = db.prepare(`SELECT k.id,s.generation FROM device_keys k LEFT JOIN kobo_store s ON s.device=k.id
    WHERE k.secret=? AND k.kind='kobo' AND k.expires>?`)
  const restore = db.prepare('SELECT local,remote,more,total FROM kobo_store_pages WHERE cursor=? AND device=?')
  const save = db.prepare('INSERT INTO kobo_store_pages(device,cursor,local,remote,more,total) VALUES(?,?,?,?,?,?)')
  const seen = db.prepare('SELECT 1 FROM kobo_store_pages WHERE device=? AND local=? AND remote=? AND more=1')
  const trim = db.prepare(`DELETE FROM kobo_store_pages WHERE id IN (
    SELECT id FROM kobo_store_pages WHERE device=? ORDER BY id DESC LIMIT -1 OFFSET 16)`)

  function list(keys) {
    return keys.map((key) => {
      const row = setting.get(key.id)
      return { ...key, storeSync: !!row, storeStatus: row?.status ? JSON.parse(row.status) : null }
    })
  }

  async function configure(client, id, enabled) {
    check(typeof enabled === 'boolean')
    const account = await client.get('users/me')
    check(account.id === client.user, 401)
    check(account.permissions?.admin || account.permissions?.canSyncKobo, 403)
    check(db.prepare("SELECT 1 FROM device_keys WHERE id=? AND user=? AND kind='kobo' AND expires>?")
      .get(integer(id), client.user, Date.now()), 404)
    if (enabled) db.prepare('INSERT OR IGNORE INTO kobo_store(device,generation) VALUES(?,?)').run(id, randomUUID())
    else transaction(db, () => {
      db.prepare('DELETE FROM kobo_store WHERE device=?').run(id)
      db.prepare('UPDATE kobo_store_pages SET remote=NULL,more=0 WHERE device=?').run(id)
    })
  }

  function session(device, cursor) {
    const key = active.get(digest(device.key), Date.now())
    check(key, 401)
    const page = cursor?.startsWith(prefix) ? restore.get(cursor, key.id) : { local: cursor }
    return { ...key, local: page?.local, remote: page?.remote, more: !!page?.more, total: page?.more ? page.total : 0 }
  }

  function current(device, sync) {
    const live = active.get(digest(device.key), Date.now())
    check(live && live.id === sync.id, 401)
    return live.generation && live.generation === sync.generation
  }

  async function page(req, device, remote) {
    const options = outgoing(req, device)
    if (!options) return { result: 'sign-in' }
    if (remote) options['x-kobo-synctoken'] = remote
    const response = await request(store + '/v1/library/sync', {
      headers: options, redirect: 'error', signal: AbortSignal.timeout(8000),
    })
    if (response.status !== 200) {
      await response.body?.cancel()
      return { result: [401, 403].includes(response.status) ? 'sign-in' : 'unavailable' }
    }
    const items = await read(response).catch(() => null)
    if (!Array.isArray(items) || !items.every((entry) => entry && typeof entry === 'object' && !Array.isArray(entry)))
      return { result: 'invalid' }
    const next = response.headers.get('x-kobo-synctoken')
    const more = response.headers.get('x-kobo-sync')?.toLowerCase() === 'continue'
    const valid = next && cursorPattern.test(next) && !next.startsWith(prefix) && !next.includes(device.key) &&
      !next.includes(device.token) && !next.includes(options.authorization.slice(7))
    if (more && (!valid || next === remote)) return { result: 'stalled', items }
    if (next && !valid) return { result: 'invalid', items }
    return { result: 'ok', items, next, more }
  }

  async function merge(req, device, sync, local, last) {
    const fallback = { entries: [], next: local, more: !last }
    if (!sync.generation || !local || req.method !== 'GET' || !current(device, sync)) return fallback
    let result = last ? await page(req, device, sync.remote).catch(() => ({ result: 'unavailable' })) : null
    if (!current(device, sync)) return fallback
    if (result?.more && sync.more && seen.get(sync.id, local, result.next)) result = { result: 'stalled' }
    const entries = result?.items ?? []
    const total = sync.total + entries.length
    const remote = result?.next || sync.remote
    const next = remote ? prefix + randomUUID() : local
    transaction(db, () => {
      if (result) {
        const status = { at: new Date().toISOString(), result: result.more ? 'paging' : result.result, count: total }
        db.prepare('UPDATE kobo_store SET status=? WHERE device=?').run(JSON.stringify(status), sync.id)
      }
      if (remote) {
        save.run(sync.id, next, local, remote, Number(!!result?.more), total)
        trim.run(sync.id)
      }
    })
    return { entries, next, more: !last || !!result?.more }
  }

  function resources(value) {
    for (const [name, path] of Object.entries({
      device_auth: 'auth/device', device_refresh: 'auth/refresh', library_book: 'user/library/books/{LibraryItemId}',
      library_search: 'library/search', user_profile: 'user/profile', deals: 'deals',
      get_download_keys: 'library/downloadkeys', get_download_link: 'library/downloadlink',
    })) value[name] = store + '/v1/' + path
  }

  function endpoint(method, path) {
    const parts = path.split('/')
    if (parts.length === 4 && parts[0] === 'v1' && parts[1] === 'library' && storeTitle(parts[2])) {
      if (method === 'GET' && parts[3] === 'metadata') return store
      if (['GET', 'PUT'].includes(method) && parts[3] === 'state') return store
    }
    if (parts.length === 5 && path.startsWith('api/v3/content/') && storeTitle(parts[3]) &&
        parts[4] === 'annotations' && ['GET', 'PATCH'].includes(method)) return reading
  }

  async function relay(req, device, path, data) {
    const host = path === 'api/v3/content/checkforchanges' ? reading : endpoint(req.method, path)
    const sync = session(device)
    check(host && sync.generation, 404)
    const headers = outgoing(req, device)
    check(headers, 401, 'Sign in on the Kobo')
    if (path.endsWith('/state') && req.method === 'PUT') {
      const states = data?.ReadingStates
      check(Array.isArray(states) && states.length > 0 && states.length <= 4 &&
        states.every((state) => state?.EntitlementId === path.split('/')[2]))
    }
    if (data !== undefined) headers['content-type'] = 'application/json'
    for (const name of ['if-none-match', 'if-match']) {
      const tag = req.headers[name]
      if (typeof tag === 'string' && tag.length <= 512 && !tag.includes(device.key) && !tag.includes(device.token))
        headers[name] = tag
    }
    const response = await request(host + '/' + path, {
      method: req.method, headers, body: JSON.stringify(data), redirect: 'error', signal: AbortSignal.timeout(8000),
    }).catch(() => check(false, 502, 'Kobo is unavailable'))
    if (![200, 201, 204, 304].includes(response.status)) {
      await response.body?.cancel()
      check(false, [400, 401, 403, 404, 409, 412, 429].includes(response.status) ? response.status : 502, 'Kobo declined the request')
    }
    const status = response.status
    const value = [204, 304].includes(status) ? undefined : await read(response).catch(() => check(false, 502))
    check(current(device, sync), 404)
    const tag = response.headers.get('etag')
    return { status, value, tag }
  }

  async function changes(req, device, rows) {
    const ids = []
    for (const row of rows) {
      const id = row?.ContentId ?? row?.contentId
      const tag = row?.etag ?? row?.ETag
      if (storeTitle(id) && typeof tag === 'string' && tag.length <= 512)
        ids.push({ ContentId: id, etag: tag })
    }
    if (!ids.length || !session(device).generation) return []
    const result = await relay(req, device, 'api/v3/content/checkforchanges', ids).catch(() => null)
    return Array.isArray(result?.value) ? result.value.filter(storeTitle).slice(0, 10000) : []
  }

  function cover(device, match) {
    const [, image, , width, height, quality, gray] = match
    if (!storeTitle(image) || !session(device).generation) return
    return 'https://cdn.kobo.com/book-images/' + [image, width, height, quality, gray, 'image.jpg'].filter(Boolean).join('/')
  }

  return { list, configure, session, merge, resources, endpoint, relay, cover, changes }
}
