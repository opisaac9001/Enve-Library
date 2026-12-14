import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from 'node:crypto'
import { HTTPError } from '../vendor/club/http.mjs'
import { check, integer, transaction } from './common.mjs'

const capacity = 32
const timeoutMs = 8000
const globalSlots = 8
const pluginSlots = 2
const limits = { info: 16 * 1024, search: 512 * 1024, book: 128 * 1024, request: 16 * 1024 }
const knownCapabilities = ['search', 'book', 'request']
const dailyRequests = 10
const day = 24 * 60 * 60 * 1000
const candidateLifetime = 30 * 60 * 1000
const uncertainClientErrors = [408, 425, 429]
const requestMessages = {
  pending: 'Sending the request',
  submitted: 'Request sent to the provider',
  failed: 'The provider declined the request',
  unknown: 'Outcome unknown; the provider may have received it',
  awaiting_approval: 'Waiting for an admin to approve',
  rejected: 'An admin declined the request',
}
const dispatched = ['pending', 'submitted', 'failed', 'unknown']
const reviewLimit = 100
const keyPattern = /^[a-z][a-z0-9-]{1,39}$/
const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const versionPattern = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,31}$/
const segmentPattern = /^[A-Za-z0-9._~-]+$/
const invisible = /[\p{Cc}\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu

function parseOrigins(value) {
  const allowed = new Set()
  for (const entry of String(value ?? '').split(/[\s,]+/).filter(Boolean)) {
    let url
    try {
      url = new URL(entry)
    } catch {
      check(false, 500, 'ENVE_PLUGIN_ORIGINS entries must be HTTP(S) origins')
    }
    check(
      ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password &&
        url.pathname === '/' && !url.search && !url.hash && !/[?#@]/.test(entry) && entry.replace(/\/$/, '') === url.origin,
      500,
      'ENVE_PLUGIN_ORIGINS entries must be exact HTTP(S) origins such as http://metadata.lan:8080',
    )
    allowed.add(url.origin)
  }
  return allowed
}

function sealingKey(secret) {
  if (secret == null || secret === '') return null
  check(typeof secret === 'string' && secret.length >= 32, 500, 'ENVE_PLUGIN_SECRET must be at least 32 characters')
  return Buffer.from(hkdfSync('sha256', secret, 'enve-provider-plugins', 'authorization-header', 32))
}

function clean(value, max, multiline = false) {
  if (typeof value !== 'string') return null
  let result = value.normalize('NFC')
  if (multiline) {
    result = result.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/\r\n?/g, '\n')
      .split('\n').map((line) => line.replace(invisible, '').replace(/\s+/g, ' ').trim()).join('\n')
      .replace(/\n{3,}/g, '\n\n').trim()
  } else {
    result = result.replace(invisible, '').replace(/\s+/g, ' ').trim()
  }
  if (!result) return null
  const points = [...result]
  return points.length > max ? points.slice(0, max).join('').trimEnd() : result
}

function list(value, maxItems, maxLength, accept = () => true) {
  if (!Array.isArray(value)) return null
  const seen = new Set()
  const items = []
  for (const raw of value.slice(0, maxItems * 4)) {
    const item = clean(raw, Infinity)
    if (!item || [...item].length > maxLength || !accept(item) || seen.has(item.toLowerCase())) continue
    seen.add(item.toLowerCase())
    items.push(item)
    if (items.length === maxItems) break
  }
  return items.length ? items : null
}

function isbn(value) {
  if (typeof value !== 'string') return null
  const digits = value.replace(/[\s-]/g, '').toUpperCase()
  if (/^\d{13}$/.test(digits)) {
    const sum = [...digits].reduce((total, digit, index) => total + Number(digit) * (index % 2 ? 3 : 1), 0)
    return sum % 10 === 0 ? digits : null
  }
  if (/^\d{9}[\dX]$/.test(digits)) {
    const sum = [...digits].reduce((total, digit, index) => total + (digit === 'X' ? 10 : Number(digit)) * (10 - index), 0)
    return sum % 11 === 0 ? digits : null
  }
  return null
}

function number(value, min, max, whole) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max &&
    (!whole || Number.isInteger(value)) ? value : null
}

function publishedDate(value) {
  if (typeof value !== 'string' || !/^\d{4}(-\d\d(-\d\d)?)?$/.test(value)) return null
  const [year, month = 1, day = 1] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? value : null
}

export function providerRetryAt(response) {
  if (response.status !== 429 && response.status !== 503) return 0
  const now = Date.now()
  const header = response.headers.get('retry-after')?.trim()
  const until = /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header)
  return Number.isFinite(until) ? Math.min(now + day, Math.max(now + 1000, until)) : now + 60000
}

export function bibliographic(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = typeof raw.id === 'string' && idPattern.test(raw.id) ? raw.id : null
  const title = clean(raw.title, 300)
  if (!id || !title) return null
  const [isbn13, isbn10] = [isbn(raw.isbn13), isbn(raw.isbn10)]
  const fields = {
    id,
    title,
    subtitle: clean(raw.subtitle, 300),
    authors: list(raw.authors, 20, 120),
    narrator: list(raw.narrator, 80, 120),
    description: clean(raw.description, 8000, true),
    publisher: clean(raw.publisher, 240),
    publishedDate: publishedDate(raw.publishedDate),
    language: typeof raw.language === 'string' && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/.test(raw.language)
      ? raw.language : null,
    isbn13: isbn13?.length === 13 ? isbn13 : null,
    isbn10: isbn10?.length === 10 ? isbn10 : null,
    seriesName: clean(raw.seriesName, 240),
    seriesNumber: number(raw.seriesNumber, 0, 100000, false),
    seriesTotal: number(raw.seriesTotal, 1, 100000, true),
    pageCount: number(raw.pageCount, 1, 100000, true),
    categories: list(raw.categories, 20, 120),
    tags: list(raw.tags, 20, 100, (tag) => !tag.includes(',')),
  }
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null))
}

function manifest(raw) {
  check(raw && typeof raw === 'object' && !Array.isArray(raw), 502, 'Provider returned an invalid manifest')
  const name = clean(raw.name, 80)
  const declared = raw.capabilities
  let capabilities = []
  if (Array.isArray(declared)) capabilities = knownCapabilities.filter((capability) => declared.includes(capability))
  else if (declared && typeof declared === 'object') capabilities = knownCapabilities.filter((capability) =>
    capability === 'search' ? declared.search !== false : declared[capability === 'book' ? 'lookup' : capability] === true)
  if (!capabilities.includes('search')) capabilities = capabilities.filter((capability) => capability !== 'book')
  check(
    typeof raw.key === 'string' && keyPattern.test(raw.key) && name &&
      typeof raw.version === 'string' && versionPattern.test(raw.version) && capabilities.length > 0,
    502,
    'Provider returned an invalid manifest',
  )
  return { key: raw.key, name, version: raw.version, capabilities }
}

function authorizationValue(value) {
  check(
    typeof value === 'string' && value.length > 0 && value.length <= 4096 && /^[\x20-\x7e]+$/.test(value) && value.trim() === value,
    400,
    'Enter the authorization header value on one line',
  )
  return value
}

function object(body) {
  check(body && typeof body === 'object' && !Array.isArray(body))
  return body
}

function only(body, keys) {
  check(Object.keys(body).every((key) => keys.includes(key)), 400, 'Unsupported provider plugin field')
}

function searchTerms(input) {
  object(input)
  only(input, ['query', 'author', 'isbn', 'limit'])
  const query = input.query == null || input.query === '' ? null : clean(input.query, 200)
  const author = input.author == null || input.author === '' ? null : clean(input.author, 200)
  const code = input.isbn == null || input.isbn === '' ? null : isbn(input.isbn)
  check(input.isbn == null || input.isbn === '' || code, 400, 'Enter a valid ISBN')
  check(query || code, 400, 'Enter a title or ISBN to search')
  return { query, author, isbn: code, limit: input.limit === undefined ? 10 : integer(input.limit, 1, 25) }
}

function boolean(value, fallback) {
  if (value === undefined) return fallback
  check(typeof value === 'boolean')
  return value
}

export function providerPlugins(db, { origins = '', secret, fetcher = fetch, timeout = timeoutMs } = {}) {
  const allowed = parseOrigins(origins)
  const sealing = sealingKey(secret)
  const inflight = new Map()
  let active = 0

  db.exec(`CREATE TABLE IF NOT EXISTS provider_plugins (
    key TEXT PRIMARY KEY, instance TEXT NOT NULL, name TEXT NOT NULL, version TEXT NOT NULL, capabilities TEXT NOT NULL,
    base TEXT NOT NULL, enabled INTEGER NOT NULL, allow_requests INTEGER NOT NULL, authorization TEXT, status TEXT NOT NULL,
    checked TEXT, revision INTEGER NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL, require_approval INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS provider_request_candidates (
    user INTEGER NOT NULL, plugin TEXT NOT NULL, instance TEXT NOT NULL, id TEXT NOT NULL, fields TEXT NOT NULL,
    expires INTEGER NOT NULL, PRIMARY KEY(user, instance, id)
  );
  CREATE TABLE IF NOT EXISTS provider_requests (
    id INTEGER PRIMARY KEY, user INTEGER NOT NULL, plugin TEXT NOT NULL, instance TEXT NOT NULL, provider TEXT NOT NULL,
    result TEXT NOT NULL, title TEXT NOT NULL, authors TEXT, idempotency TEXT NOT NULL, status TEXT NOT NULL,
    reference TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL, base TEXT, payload TEXT, UNIQUE(user, instance, result)
  );
  CREATE INDEX IF NOT EXISTS provider_requests_recent ON provider_requests(user, created)`)
  const columns = (table) => db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map(({ name }) => name)
  if (!columns('provider_plugins').includes('checked_http'))
    db.exec('ALTER TABLE provider_plugins ADD COLUMN checked_http INTEGER')
  if (!columns('provider_plugins').includes('require_approval'))
    db.exec('ALTER TABLE provider_plugins ADD COLUMN require_approval INTEGER NOT NULL DEFAULT 0')
  if (!columns('provider_requests').includes('payload'))
    db.exec('ALTER TABLE provider_requests ADD COLUMN base TEXT; ALTER TABLE provider_requests ADD COLUMN payload TEXT')
  db.exec("CREATE INDEX IF NOT EXISTS provider_requests_review ON provider_requests(status, created) WHERE status='awaiting_approval'")
  db.prepare("UPDATE provider_requests SET status='unknown', updated=? WHERE status='pending'").run(Date.now())

  function base(value) {
    check(typeof value === 'string' && value.length <= 2048, 400, 'Enter the plugin address')
    let url
    try {
      url = new URL(value)
    } catch {
      check(false, 400, 'Enter the plugin address as an HTTP(S) URL')
    }
    check(['http:', 'https:'].includes(url.protocol), 400, 'Plugin addresses must use HTTP or HTTPS')
    check(!url.username && !url.password && !/[\s@?#\\%]/.test(value), 400, 'Plugin addresses cannot include credentials, queries, fragments or escapes')
    const segments = url.pathname.split('/').filter(Boolean)
    check(
      !/(^|\/)\.{1,2}(\/|$)/.test(value.slice(url.protocol.length + 2)) && !/\/\//.test(url.pathname) &&
        segments.every((segment) => segmentPattern.test(segment) && segment !== '.' && segment !== '..'),
      400,
      'Plugin addresses must use a plain path',
    )
    check(allowed.has(url.origin), 400, 'The host operator has not allowed this plugin origin')
    return url.origin + (segments.length ? '/' + segments.join('/') + '/' : '/')
  }

  function endpoint(root, path, query) {
    const url = new URL(path, root)
    if (query) for (const [name, value] of Object.entries(query)) if (value != null) url.searchParams.set(name, String(value))
    check(url.origin === new URL(root).origin && url.pathname.startsWith(new URL(root).pathname) && !url.username, 500)
    return url
  }

  function seal(value, key, origin) {
    check(sealing, 400, 'Set ENVE_PLUGIN_SECRET before storing plugin authorization')
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', sealing, iv)
    cipher.setAAD(Buffer.from(key + '\n' + origin))
    const sealed = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
    return 'v1.' + Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64url')
  }

  function unseal(row) {
    if (!row.authorization) return null
    check(sealing && row.authorization.startsWith('v1.'), 503, 'Provider authorization cannot be read; enter it again')
    try {
      const raw = Buffer.from(row.authorization.slice(3), 'base64url')
      const decipher = createDecipheriv('aes-256-gcm', sealing, raw.subarray(0, 12))
      decipher.setAAD(Buffer.from(row.key + '\n' + new URL(row.base).origin))
      decipher.setAuthTag(raw.subarray(12, 28))
      return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
    } catch {
      check(false, 503, 'Provider authorization cannot be read; enter it again')
    }
  }

  function usable(row) {
    if (!row.authorization) return true
    try {
      unseal(row)
      return true
    } catch {
      return false
    }
  }

  async function body(response, max) {
    const declared = Number(response.headers.get('content-length'))
    if (declared > max) {
      await response.body?.cancel()
      check(false, 502, 'Provider response is too large')
    }
    const reader = response.body?.getReader()
    if (!reader) return ''
    const chunks = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > max) {
        await reader.cancel()
        check(false, 502, 'Provider response is too large')
      }
      chunks.push(value)
    }
    return Buffer.concat(chunks).toString('utf8')
  }

  async function request(row, url, max, { signal, authorization = unseal(row), method = 'GET', payload, headers: extra } = {}) {
    check(allowed.has(url.origin) && allowed.has(new URL(row.base).origin), 503, 'The host operator no longer allows this plugin origin')
    const busy = inflight.get(row.key) ?? 0
    check(active < globalSlots && busy < pluginSlots, 429, 'Provider plugins are busy; try again shortly')
    active++
    inflight.set(row.key, busy + 1)
    try {
      const headers = { accept: 'application/json', 'user-agent': 'EnveLibrary-ProviderPlugin/1', ...extra }
      if (authorization) headers.authorization = authorization
      if (payload) headers['content-type'] = 'application/json'
      let response
      try {
        response = await fetcher(url.href, {
          method, headers, body: payload && JSON.stringify(payload), redirect: 'manual', credentials: 'omit',
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
        })
      } catch (error) {
        check(false, 504, error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'Provider timed out' : 'Provider is unreachable')
      }
      if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
        await response.body?.cancel()
        check(false, 502, 'Provider redirected; plugin redirects are not followed')
      }
      if (!response.ok) {
        await response.body?.cancel()
        const error = response.status === 404
          ? new HTTPError(404, 'Provider has no matching record')
          : new HTTPError(502, 'Provider responded with status ' + integer(response.status, 100, 599))
        error.upstream = response.status
        error.retryAt = providerRetryAt(response)
        throw error
      }
      if (!/^application\/([\w.+-]+\+)?json\b/i.test(response.headers.get('content-type') ?? '')) {
        await response.body?.cancel()
        check(false, 502, 'Provider returned an invalid response')
      }
      let text
      try {
        text = await body(response, max)
      } catch (error) {
        if (error instanceof HTTPError) throw error
        check(false, 504, error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'Provider timed out' : 'Provider is unreachable')
      }
      try {
        return JSON.parse(text)
      } catch {
        check(false, 502, 'Provider returned an invalid response')
      }
    } finally {
      active--
      const remaining = inflight.get(row.key) - 1
      if (remaining) inflight.set(row.key, remaining)
      else inflight.delete(row.key)
    }
  }

  const info = (row, authorization) =>
    request(row, endpoint(row.base, 'provider/info'), limits.info, { authorization }).then(manifest)

  async function account(client) {
    const me = await client.get('users/me')
    check(me?.id === client.user, 401)
    return me.permissions ?? {}
  }

  async function requireAdmin(client) {
    const permissions = await account(client)
    check(permissions.admin && !permissions.demoUser, 403)
  }

  async function requireEditor(client) {
    const permissions = await account(client)
    check(!permissions.demoUser && (permissions.admin || permissions.canEditMetadata), 403)
  }

  async function requireRequester(client) {
    const permissions = await account(client)
    check(!permissions.demoUser && (permissions.admin || permissions.canAccessBookdrop), 403)
  }

  const read = (key) => db.prepare('SELECT * FROM provider_plugins WHERE key=?').get(key)

  function adminView(row) {
    return {
      key: row.key,
      name: row.name,
      version: row.version,
      capabilities: JSON.parse(row.capabilities),
      baseUrl: row.base,
      enabled: row.enabled === 1,
      allowRequests: row.allow_requests === 1,
      requireApproval: row.require_approval === 1,
      hasAuthorization: Boolean(row.authorization),
      authorizationUsable: usable(row),
      originAllowed: allowed.has(new URL(row.base).origin),
      status: row.status,
      checkedAt: row.checked,
      revision: row.revision,
      createdAt: row.created,
      updatedAt: row.updated,
    }
  }

  function existing(key) {
    check(typeof key === 'string' && keyPattern.test(key), 404, 'Provider plugin not found')
    const row = read(key)
    check(row, 404, 'Provider plugin not found')
    return row
  }

  function revision(body, row) {
    check(body.revision === row.revision, 409, 'Reload provider plugins before saving changes')
  }

  async function register(body) {
    only(object(body), ['baseUrl', 'enabled', 'allowRequests', 'requireApproval', 'authorization'])
    const root = base(body.baseUrl)
    const enabled = boolean(body.enabled, false)
    const allowRequests = boolean(body.allowRequests, false)
    const requireApproval = boolean(body.requireApproval, false)
    const authorization = body.authorization == null ? null : authorizationValue(body.authorization)
    if (authorization) check(sealing, 400, 'Set ENVE_PLUGIN_SECRET before storing plugin authorization')
    check(db.prepare('SELECT count(*) count FROM provider_plugins').get().count < capacity, 409, 'Remove a provider plugin before adding another')
    const identity = await info({ key: '\u0000register', base: root }, authorization)
    check(!(allowRequests || requireApproval) || identity.capabilities.includes('request'), 400, 'This provider does not support requests')
    const now = new Date().toISOString()
    try {
      db.prepare(`INSERT INTO provider_plugins(key,instance,name,version,capabilities,base,enabled,allow_requests,require_approval,authorization,status,checked,revision,created,updated)
        VALUES(?,?,?,?,?,?,?,?,?,?,'ok',?,1,?,?)`).run(
        identity.key, randomBytes(16).toString('hex'), identity.name, identity.version, JSON.stringify(identity.capabilities), root, enabled ? 1 : 0,
        allowRequests ? 1 : 0, requireApproval ? 1 : 0, authorization && seal(authorization, identity.key, new URL(root).origin), now, now, now,
      )
    } catch (error) {
      check(!/UNIQUE|PRIMARY KEY/.test(error.message), 409, 'A provider plugin with this key is already registered')
      throw error
    }
    return adminView(read(identity.key))
  }

  async function update(row, body) {
    only(object(body), ['revision', 'baseUrl', 'enabled', 'allowRequests', 'requireApproval', 'authorization'])
    revision(body, row)
    const root = body.baseUrl === undefined ? row.base : base(body.baseUrl)
    const enabled = boolean(body.enabled, row.enabled === 1)
    const allowRequests = boolean(body.allowRequests, root === row.base && row.allow_requests === 1)
    const requireApproval = boolean(body.requireApproval, row.require_approval === 1)
    const origin = new URL(root).origin
    let sealed = row.authorization
    let plain
    let replaced = false
    if (body.authorization === null) {
      sealed = null
      replaced = Boolean(row.authorization)
    } else if (body.authorization !== undefined) {
      plain = authorizationValue(body.authorization)
      sealed = seal(plain, row.key, origin)
      replaced = !row.authorization || !usable(row) || unseal(row) !== plain
    } else if (origin !== new URL(row.base).origin) sealed = null
    let identity
    if (root !== row.base) {
      identity = await info({ ...row, base: root }, sealed ? plain ?? unseal(row) : null)
      check(identity.key === row.key, 409, 'The new address identifies as a different provider')
    }
    check(!(allowRequests || (requireApproval && body.requireApproval !== undefined)) ||
      (identity?.capabilities ?? JSON.parse(row.capabilities)).includes('request'), 400, 'This provider does not support requests')
    const now = new Date().toISOString()
    const status = identity ? 'ok' : replaced && row.status !== 'mismatch' ? 'unchecked' : null
    const changed = transaction(db, () => {
      const result = db.prepare(`UPDATE provider_plugins SET base=?,instance=?,enabled=?,allow_requests=?,require_approval=?,authorization=?,
      name=COALESCE(?,name),version=COALESCE(?,version),capabilities=COALESCE(?,capabilities),
      status=COALESCE(?,status),checked=CASE WHEN ? IS NULL THEN checked WHEN ? THEN ? ELSE NULL END,
      revision=revision+1,updated=? WHERE key=? AND instance=? AND revision=?`).run(
        root, identity ? randomBytes(16).toString('hex') : row.instance, enabled ? 1 : 0, allowRequests ? 1 : 0,
        requireApproval ? 1 : 0, sealed, identity?.name ?? null, identity?.version ?? null,
        identity ? JSON.stringify(identity.capabilities) : null, status, status, identity ? 1 : 0, now,
        now, row.key, row.instance, row.revision,
      )
      if (result.changes && (identity || !allowRequests || !enabled))
        db.prepare('DELETE FROM provider_request_candidates WHERE instance=?').run(row.instance)
      return result
    })
    check(changed.changes === 1, 409, 'Reload provider plugins before saving changes')
    return adminView(read(row.key))
  }

  async function test(row) {
    let status = 'ok'
    let responseStatus = null
    let error = null
    let identity
    try {
      identity = await info(row)
      if (identity.key !== row.key) {
        status = 'mismatch'
        error = 'Provider now identifies as a different provider'
      }
    } catch (failure) {
      if (!(failure instanceof HTTPError) || failure.status === 429) throw failure
      responseStatus = failure.upstream ?? null
      status = failure.status === 504 ? 'unreachable' : 'invalid'
      error = failure.message
    }
    const changes = status === 'ok'
      ? ['name', 'version', 'capabilities'].filter((field) =>
        field === 'capabilities' ? JSON.stringify(identity.capabilities) !== row.capabilities : identity[field] !== row[field])
      : []
    const adopt = changes.length > 0
    const now = new Date().toISOString()
    const allowRequests = status === 'ok' && !identity.capabilities.includes('request') ? 0 : row.allow_requests
    transaction(db, () => {
      const written = db.prepare(`UPDATE provider_plugins SET status=?,checked=?,checked_http=?,name=?,version=?,capabilities=?,allow_requests=?,
      revision=revision+?,updated=CASE WHEN ? THEN ? ELSE updated END WHERE key=? AND instance=? AND revision=?`).run(
        status, now, responseStatus, adopt ? identity.name : row.name, adopt ? identity.version : row.version,
        adopt ? JSON.stringify(identity.capabilities) : row.capabilities, allowRequests, adopt ? 1 : 0, adopt ? 1 : 0, now,
        row.key, row.instance, row.revision,
      )
      check(written.changes === 1, 409, 'Provider plugin changed during the check; run it again')
      if (!allowRequests || status === 'mismatch') db.prepare('DELETE FROM provider_request_candidates WHERE instance=?').run(row.instance)
    })
    return { ok: status === 'ok', error, changes, plugin: adminView(read(row.key)) }
  }

  async function manage(client, method, key, action, body) {
    await requireAdmin(client)
    if (!key) {
      check(!action, 404)
      if (method === 'GET') return {
        plugins: db.prepare('SELECT * FROM provider_plugins ORDER BY name COLLATE NOCASE, key').all().map(adminView),
        allowedOrigins: [...allowed],
        canStoreAuthorization: Boolean(sealing),
      }
      check(method === 'POST', 405)
      return register(body)
    }
    const row = existing(key)
    if (action) {
      check(action === 'test', 404)
      check(method === 'POST', 405)
      return test(row)
    }
    if (method === 'GET') return adminView(row)
    if (method === 'PATCH') return update(row, body)
    check(method === 'DELETE', 405)
    if (body?.revision !== undefined) revision(body, row)
    transaction(db, () => {
      db.prepare('DELETE FROM provider_plugins WHERE key=?').run(row.key)
      db.prepare('DELETE FROM provider_request_candidates WHERE instance=?').run(row.instance)
    })
    return { deleted: row.key }
  }

  function available(key, capability) {
    check(typeof key === 'string' && keyPattern.test(key), 404, 'Provider unavailable')
    const row = read(key)
    check(
      row && row.enabled === 1 && row.status !== 'mismatch' && allowed.has(new URL(row.base).origin) &&
        JSON.parse(row.capabilities).includes(capability) && (capability !== 'request' || row.allow_requests === 1),
      404,
      'Provider unavailable',
    )
    return row
  }

  const publicView = (row) => ({ key: row.key, name: row.name, version: row.version, capabilities: JSON.parse(row.capabilities) })

  function offered(capability) {
    return db.prepare("SELECT * FROM provider_plugins WHERE enabled=1 AND status!='mismatch' ORDER BY name COLLATE NOCASE, key").all()
      .filter((row) => allowed.has(new URL(row.base).origin) && JSON.parse(row.capabilities).includes(capability) &&
        (capability !== 'request' || row.allow_requests === 1))
  }

  async function listPublic(client) {
    await requireEditor(client)
    return offered('search').map(publicView)
  }

  async function matches(row, terms, purpose, signal) {
    const result = await request(row, endpoint(row.base, 'search', { ...terms, purpose }), limits.search, { signal })
    check(result && Array.isArray(result.matches), 502, 'Provider returned an invalid response')
    return result.matches.slice(0, 100).map(bibliographic).filter(Boolean).slice(0, terms.limit)
  }

  async function search(client, key, input) {
    await requireEditor(client)
    const terms = searchTerms(input)
    const row = available(key, 'search')
    return { provider: publicView(row), matches: await matches(row, terms) }
  }

  async function lookup(client, key, id) {
    await requireEditor(client)
    check(typeof id === 'string' && idPattern.test(id), 400, 'Invalid provider book id')
    const row = available(key, 'search')
    check(JSON.parse(row.capabilities).includes('book'), 404, 'Provider does not support book lookups')
    const result = await request(row, endpoint(row.base, 'book/' + encodeURIComponent(id)), limits.book)
    const book = bibliographic(result && typeof result.book === 'object' ? result.book : result)
    check(book && book.id === id, 502, 'Provider returned an invalid response')
    return { provider: publicView(row), book }
  }

  function requestView(row) {
    return {
      id: row.id,
      provider: { key: row.plugin, name: row.provider },
      resultId: row.result,
      title: row.title,
      authors: row.authors ? JSON.parse(row.authors) : [],
      status: row.status,
      reference: row.status === 'submitted' ? row.reference : null,
      message: requestMessages[row.status],
      createdAt: new Date(row.created).toISOString(),
      updatedAt: new Date(row.updated).toISOString(),
    }
  }

  const recent = (user, now) =>
    db.prepare('SELECT count(*) count FROM provider_requests WHERE user=? AND created>?').get(user, now - day).count

  async function requests(client) {
    await requireRequester(client)
    return {
      providers: offered('request').map(({ key, name, version }) => ({ key, name, version })),
      requests: db.prepare('SELECT * FROM provider_requests WHERE user=? ORDER BY created DESC, id DESC LIMIT 50')
        .all(client.user).map(requestView),
      quota: { limit: dailyRequests, remaining: Math.max(0, dailyRequests - recent(client.user, Date.now())) },
    }
  }

  async function searchRequests(client, key, input) {
    await requireRequester(client)
    const terms = searchTerms(input)
    const row = available(key, 'request')
    const found = await matches(row, terms, 'request')
    const current = available(key, 'request')
    check(current.instance === row.instance && current.revision === row.revision, 409, 'Provider changed; search again')
    const now = Date.now()
    transaction(db, () => {
      db.prepare('DELETE FROM provider_request_candidates WHERE expires<=? OR (user=? AND plugin=?)').run(now, client.user, row.key)
      const insert = db.prepare(`INSERT OR REPLACE INTO provider_request_candidates(user,plugin,instance,id,fields,expires)
        VALUES(?,?,?,?,?,?)`)
      for (const match of found) insert.run(client.user, row.key, row.instance, match.id, JSON.stringify(match), now + candidateLifetime)
    })
    return { provider: publicView(row), matches: found }
  }

  function outcome(result) {
    if (!result || typeof result !== 'object' || Array.isArray(result)) return { status: 'unknown', reference: null }
    const reference = typeof result.reference === 'string' && idPattern.test(result.reference) ? result.reference : null
    if (result.status === 'accepted' || result.status === 'duplicate') return { status: 'submitted', reference }
    return { status: result.status === 'rejected' ? 'failed' : 'unknown', reference: null }
  }

  async function dispatch(row, local, payload, idempotency, authorization) {
    let result
    try {
      result = outcome(await request(row, endpoint(row.base, 'request'), limits.request, {
        authorization, method: 'POST', payload, headers: { 'idempotency-key': idempotency },
      }))
    } catch (error) {
      const definite = error?.upstream >= 400 && error.upstream < 500 && !uncertainClientErrors.includes(error.upstream)
      result = { status: definite ? 'failed' : 'unknown', reference: null }
    }
    db.prepare('UPDATE provider_requests SET status=?,reference=?,updated=? WHERE id=?').run(result.status, result.reference, Date.now(), local)
    return requestView(db.prepare('SELECT * FROM provider_requests WHERE id=?').get(local))
  }

  const ready = (row) => active < globalSlots && (inflight.get(row.key) ?? 0) < pluginSlots

  async function submitRequest(client, key, id) {
    await requireRequester(client)
    check(typeof id === 'string' && idPattern.test(id), 400, 'Invalid request result id')
    const row = available(key, 'request')
    const previous = db.prepare('SELECT * FROM provider_requests WHERE user=? AND instance=? AND result=?').get(client.user, row.instance, id)
    if (previous) return { request: requestView(previous), repeated: true }
    const now = Date.now()
    const candidate = db.prepare(`SELECT fields FROM provider_request_candidates
      WHERE user=? AND instance=? AND id=? AND expires>?`).get(client.user, row.instance, id, now)
    check(candidate, 409, 'Search this provider again before requesting')
    check(recent(client.user, now) < dailyRequests, 429, 'Daily request limit reached; try again tomorrow')
    const approval = row.require_approval === 1
    const authorization = approval ? null : unseal(row)
    check(approval || ready(row), 429, 'Provider plugins are busy; try again shortly')
    const book = JSON.parse(candidate.fields)
    const payload = Object.fromEntries(Object.entries({
      id, title: book.title, authors: book.authors, isbn13: book.isbn13, isbn10: book.isbn10,
    }).filter(([, value]) => value !== undefined))
    const idempotency = randomUUID()
    const local = transaction(db, () => {
      const inserted = db.prepare(`INSERT INTO provider_requests(user,plugin,instance,provider,result,title,authors,idempotency,status,created,updated,base,payload)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`).get(
        client.user, row.key, row.instance, row.name, id, book.title, book.authors ? JSON.stringify(book.authors) : null,
        idempotency, approval ? 'awaiting_approval' : 'pending', now, now, row.base, JSON.stringify(payload),
      )
      db.prepare('DELETE FROM provider_request_candidates WHERE user=? AND instance=? AND id=?').run(client.user, row.instance, id)
      return inserted.id
    })
    if (approval) return { request: requestView(db.prepare('SELECT * FROM provider_requests WHERE id=?').get(local)), repeated: false }
    return { request: await dispatch(row, local, payload, idempotency, authorization), repeated: false }
  }

  async function reviewRequests(client, { order = 'newest' } = {}) {
    await requireAdmin(client)
    check(order === 'newest' || order === 'oldest', 400, 'Order must be newest or oldest')
    const direction = order === 'newest' ? 'DESC' : 'ASC'
    return {
      requests: db.prepare(`SELECT * FROM provider_requests WHERE status='awaiting_approval'
        ORDER BY created ${direction}, id ${direction} LIMIT ${reviewLimit}`).all()
        .map((row) => ({ ...requestView(row), requester: row.user })),
    }
  }

  function approvable(local) {
    const row = read(local.plugin)
    if (row) check(row.base === local.base, 409, 'The provider address changed after this request; reject it and ask the reader to request again')
    check(row?.instance === local.instance, 409, 'This provider was removed or re-registered; reject the request instead')
    check(
      row.enabled === 1 && row.status !== 'mismatch' && JSON.parse(row.capabilities).includes('request') && row.allow_requests === 1,
      409,
      'This provider is disabled or not accepting requests; re-enable it or reject the request',
    )
    check(allowed.has(new URL(row.base).origin), 409, 'The host operator no longer allows this provider origin')
    return row
  }

  async function reviewRequest(client, id, input) {
    await requireAdmin(client)
    only(object(input), ['decision'])
    check(input.decision === 'approve' || input.decision === 'reject', 400, 'Decision must be approve or reject')
    check(Number.isSafeInteger(id) && id > 0, 404, 'Request not found')
    const local = db.prepare('SELECT * FROM provider_requests WHERE id=?').get(id)
    check(local, 404, 'Request not found')
    const settled = (current) => {
      const approved = dispatched.includes(current.status)
      check(input.decision === 'approve' ? approved : current.status === 'rejected', 409,
        approved ? 'This request was already approved' : 'This request was already rejected')
      return { request: requestView(current), repeated: true }
    }
    if (local.status !== 'awaiting_approval') return settled(local)
    const now = Date.now()
    if (input.decision === 'reject') {
      const changed = db.prepare("UPDATE provider_requests SET status='rejected',updated=? WHERE id=? AND status='awaiting_approval'").run(now, id)
      const current = db.prepare('SELECT * FROM provider_requests WHERE id=?').get(id)
      return changed.changes ? { request: requestView(current), repeated: false } : settled(current)
    }
    const row = approvable(local)
    const authorization = unseal(row)
    check(ready(row), 429, 'Provider plugins are busy; try again shortly')
    const changed = db.prepare("UPDATE provider_requests SET status='pending',updated=? WHERE id=? AND status='awaiting_approval' AND base=?")
      .run(now, id, row.base)
    if (!changed.changes) return settled(db.prepare('SELECT * FROM provider_requests WHERE id=?').get(id))
    return { request: await dispatch(row, id, JSON.parse(local.payload), local.idempotency, authorization), repeated: false }
  }

  function metadataSources() {
    return offered('search').filter(usable).map(row => ({
      id: 'plugin-' + row.instance, label: row.name, plugin: true, revision: row.revision,
    }))
  }

  function metadataMatches(id, input, signal) {
    const row = offered('search').find(row => 'plugin-' + row.instance === id)
    check(row && usable(row), 404, 'Provider unavailable')
    return matches(row, searchTerms(input), undefined, signal)
  }

  return { metadataSources, metadataMatches, manage, list: listPublic, search, lookup, requests, searchRequests, submitRequest, reviewRequests, reviewRequest }
}
