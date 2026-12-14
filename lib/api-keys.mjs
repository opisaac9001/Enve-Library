import { randomBytes, randomUUID } from 'node:crypto'
import { check, digest, integer, transaction } from './common.mjs'
import { text } from '../vendor/club/http.mjs'

const maxKeys = 16
const lifetime = days => integer(days, 1, 365) * 86400000
const token = () => 'elkey.' + randomBytes(32).toString('base64url')
const readable = /^GET (?:enve\/contributors(?:\/[a-f0-9]{64})?|libraries|books\/(?:search|issues|tags|facets\/[a-z]+|series(?:\/volumes)?|\d+(?:\/cover)?)|search|audiobooks\/\d+\/manifest|auth\/api-key)$/
const download = /^GET (?:books\/(?:files\/\d+\/download|\d+\/files\/\d+\/content)|audiobooks\/\d+\/assets\/[\w-]+\/content)$/
const pages = /^GET books\/\d+\/files\/\d+\/pages(?:\/[a-f0-9]{64}\/(?:document|\d+))?$/
const queryBooks = /^POST (?:books\/query|libraries\/\d+\/books)$/

function permitted(account, row) {
  return account?.permissions.canCreateApiKeys && (!row.download || account.permissions.canDownload) &&
    account.assignedLibraries.some(library => library.id === row.libraryId)
}

export function apiKeys(db, accounts, catalog) {
  db.exec('CREATE TABLE IF NOT EXISTS local_api_keys(' +
    'id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES local_accounts(id) ON DELETE CASCADE,' +
    'libraryId INTEGER NOT NULL REFERENCES local_libraries(id) ON DELETE CASCADE, label TEXT NOT NULL,' +
    'secret TEXT UNIQUE NOT NULL, download INTEGER NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,' +
    'lastUsed INTEGER, paused INTEGER NOT NULL DEFAULT 0, revision TEXT NOT NULL);' +
    'CREATE INDEX IF NOT EXISTS local_api_keys_owner ON local_api_keys(owner,expires)')
  const columns = 'SELECT k.id,k.libraryId,l.name AS libraryName,k.label,k.download,k.created,k.expires,k.lastUsed,k.paused,k.revision ' +
    'FROM local_api_keys k JOIN local_libraries l ON l.id=k.libraryId WHERE k.owner=?'
  const list = db.prepare(columns + ' AND k.expires>? ORDER BY k.created DESC')
  const find = db.prepare(columns + ' AND k.id=? AND k.expires>?')
  const active = db.prepare('SELECT owner,libraryId,download,id,expires,lastUsed FROM local_api_keys WHERE secret=? AND paused=0 AND expires>?')
  const touch = db.prepare('UPDATE local_api_keys SET lastUsed=? WHERE id=?')
  const remove = db.prepare('DELETE FROM local_api_keys WHERE owner=? AND id=?')
  const describe = row => ({ ...row, paused: Boolean(row.paused), download: Boolean(row.download) })

  function invalidate(owner, all = false) {
    if (all) return db.prepare('DELETE FROM local_api_keys WHERE owner=?').run(owner)
    const account = accounts.get(owner)
    for (const key of list.all(owner, Date.now())) {
      if (!permitted(account, key)) remove.run(owner, key.id)
    }
  }

  async function manage(client, method, id, rotate, body, verify) {
    const owner = client.user
    const account = accounts.get(owner)
    check(account?.permissions.canCreateApiKeys, 403, 'API key access is required')
    if (!id && method === 'GET') return {
      libraries: account.assignedLibraries, canDownload: account.permissions.canDownload,
      items: list.all(owner, Date.now()).map(describe), maxKeys,
    }
    check(rotate ? method === 'POST' : id ? ['PATCH', 'DELETE'].includes(method) : method === 'POST', 405)
    if (method === 'DELETE') {
      remove.run(owner, id)
      return
    }
    const allowed = !id ? ['label', 'libraryId', 'download', 'days', 'password']
      : rotate ? ['revision', 'days', 'password'] : ['revision', 'paused']
    check(Object.keys(body).every(key => allowed.includes(key)))
    let input
    if (id) {
      const timestamp = Date.now()
      const key = find.get(owner, id, timestamp)
      check(key, 404, 'API key no longer available')
      check(key.revision === body.revision, 409, 'This key changed. Open API keys again.')
      if (!rotate) {
        check(typeof body.paused === 'boolean')
        db.prepare('UPDATE local_api_keys SET paused=?,revision=? WHERE id=? AND owner=?')
          .run(Number(body.paused), randomUUID(), id, owner)
        return describe(find.get(owner, id, timestamp))
      }
    } else {
      const { download = false } = body
      check(typeof download === 'boolean')
      input = { libraryId: integer(body.libraryId), label: text(body.label, 80), download }
      check(permitted(account, input), 403, 'Choose an available library and access level')
      check(!/[\t\r\n]/.test(input.label))
    }
    const duration = lifetime(body.days)
    try {
      await accounts.authenticate(client.username, body.password)
    } catch (error) {
      check(error.status !== 401, 403, 'Check your current library password')
      throw error
    }
    verify()
    return transaction(db, () => {
      const now = Date.now()
      const current = accounts.get(owner)
      const key = id ? find.get(owner, id, now) : input
      check(key && (!id || key.revision === body.revision), 409, 'This key changed. Open API keys again.')
      check(permitted(current, key), 403, 'Access to this library changed')
      const value = token()
      const revision = randomUUID()
      if (id) {
        db.prepare('UPDATE local_api_keys SET secret=?,expires=?,lastUsed=NULL,revision=? WHERE owner=? AND id=?')
          .run(digest(value), now + duration, revision, owner, id)
      } else {
        db.prepare('DELETE FROM local_api_keys WHERE owner=? AND expires<=?').run(owner, now)
        check(list.all(owner, now).length < maxKeys, 409, 'Revoke an API key before creating another')
        id = randomUUID()
        db.prepare('INSERT INTO local_api_keys(id,owner,libraryId,label,secret,download,created,expires,revision) VALUES(?,?,?,?,?,?,?,?,?)')
          .run(id, owner, key.libraryId, key.label, digest(value), Number(key.download), now, now + duration, revision)
      }
      return { key: describe(find.get(owner, id, now)), token: value }
    })
  }

  function authorize(req, route, query) {
    const header = req.headers.authorization ?? ''
    if (!/^Bearer\s+elkey\./i.test(header)) return
    const value = /^Bearer (elkey\.[\w-]{43})$/i.exec(header)?.[1]
    check(value, 401, 'Invalid API key')
    const secret = digest(value)
    const now = Date.now()
    const row = active.get(secret, now)
    const owner = row && accounts.get(row.owner)
    check(row && permitted(owner, row), 401, 'API key unavailable')
    const claim = req.headers['x-enve-account-id']
    check(claim === undefined || claim === String(row.owner), 401)
    check(readable.test(route) || queryBooks.test(route) || (row.download && (download.test(route) || pages.test(route))), 403, 'Outside API key access')
    check(!query.has('collection'), 403)
    if (query.has('library')) check(query.get('library') === String(row.libraryId), 404)
    if (route.startsWith('POST libraries/')) check(route === 'POST libraries/' + row.libraryId + '/books', 404)
    if (row.lastUsed == null || now - row.lastUsed >= 60000) touch.run(now, row.id)

    const verify = () => {
      check(active.get(secret, Date.now()), 401, 'API key unavailable')
      check(permitted(accounts.get(row.owner), row), 403)
    }
    const account = { id: row.owner, permissions: { canDownload: Boolean(row.download) }, assignedLibraries: owner.assignedLibraries.filter(library => library.id === row.libraryId) }
    async function request(path, range, signal) {
      verify()
      if (path === 'users/me') return Response.json(account)
      const response = await catalog.handle(account, 'GET', path, undefined, range, signal)
      check(response, 404)
      try {
        verify()
      } catch (error) {
        await response.body?.cancel()
        throw error
      }
      return response
    }
    return {
      user: row.owner, apiKey: { libraryId: row.libraryId, download: Boolean(row.download), expires: row.expires },
      request,
      async get(path, signal) {
        const response = await request(path, undefined, signal)
        check(response.ok, response.status)
        return response.json()
      },
    }
  }

  return { manage, authorize, invalidate }
}
