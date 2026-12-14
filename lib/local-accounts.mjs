import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { reviewClubRemoval, removeClubMemberships } from './local-club-removal.mjs'
import { check, digest, integer, transaction } from './common.mjs'
import { HTTPError, passwordLength, response, text, username as normalizeUsername } from '../vendor/club/http.mjs'

const scrypt = promisify(scryptCallback)
const cost = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }
const keyLength = 32
const maxPasswordBytes = 2048

const grantable = [
  'canDownload', 'canUpload', 'canEditMetadata', 'canBulkEditMetadata', 'canDeleteBook', 'canManageLibrary', 'canAccessBookdrop',
  'canAccessTaskManager', 'canAccessLibraryStats', 'canAccessUserStats', 'canAccessOpds', 'canSyncKoReader', 'canEmailBook',
  'canSyncKobo', 'canCreateApiKeys',
]
const adminOnly = [
  'canManageMetadataConfig', 'canManageGlobalPreferences', 'canManageIcons', 'canManageFonts', 'canBulkAutoFetchMetadata',
  'canBulkCustomFetchMetadata', 'canBulkRegenerateCover', 'canMoveOrganizeFiles', 'canBulkLockUnlockMetadata',
  'canBulkResetBookloreReadProgress', 'canBulkResetKoReaderReadProgress', 'canBulkResetBookReadStatus',
]
const maxLibraries = 500

const throttleWindow = 15 * 60000
const freeFailures = 5
const maxDelay = 15 * 60000
const maxTracked = 10000
const maxVerifying = 4

async function hashPassword(value) {
  const salt = randomBytes(16)
  const key = await scrypt(value.normalize('NFKC'), salt, keyLength, cost)
  return ['scrypt', cost.N, cost.r, cost.p, salt.toString('base64url'), key.toString('base64url')].join('$')
}

async function verifyPassword(value, stored) {
  const [, N, r, p, salt, expected] = stored.split('$')
  const key = Buffer.from(expected, 'base64url')
  const actual = await scrypt(value.normalize('NFKC'), Buffer.from(salt, 'base64url'), key.length, {
    N: +N, r: +r, p: +p, maxmem: cost.maxmem,
  })
  return timingSafeEqual(actual, key)
}

function newPassword(value) {
  check(typeof value === 'string', 400, 'Enter a password')
  const length = [...value].length
  check(length >= passwordLength.min, 400, `Use at least ${passwordLength.min} characters`)
  check(length <= passwordLength.max, 400, `Use at most ${passwordLength.max} characters`)
  check(!/[\u0000-\u001f\u007f]/u.test(value), 400, 'Remove control characters from the password')
  return value
}

function email(value) {
  const address = text(value, 254)
  check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(address), 400, 'Enter a valid email address')
  return address
}

function fields(body, allowed) {
  check(body && typeof body === 'object' && !Array.isArray(body))
  check(Object.keys(body).every((key) => allowed.includes(key)))
}

function permissionChanges(value) {
  check(value && typeof value === 'object' && !Array.isArray(value))
  const entries = Object.entries(value)
  check(entries.every(([key, granted]) => grantable.includes(key) && typeof granted === 'boolean'))
  return Object.fromEntries(entries)
}

export function localAccounts(db, { username, password, setupDirectory, revokeSessions, reviewKeys } = {}) {
  if (typeof revokeSessions !== 'function') throw new TypeError('localAccounts requires revokeSessions(userId)')
  let dummy, setupHash
  const setupFile = setupDirectory && join(setupDirectory, '.enve-setup-code')
  const setupRequired = () => Boolean(setupHash) && !db.prepare('SELECT 1 FROM local_accounts LIMIT 1').get()
  let verifying = 0
  const attempts = new Map()
  const signInFailed = () => new HTTPError(401, 'Sign in failed')
  const busy = () => new HTTPError(429, 'Too many sign-in attempts. Try again shortly')

  const account = (id) => db.prepare('SELECT * FROM local_accounts WHERE id=?').get(id)
  const assigned = (id) =>
    db.prepare('SELECT library FROM local_account_libraries WHERE account=? ORDER BY library').all(id).map(({ library }) => library)
  const granted = (row) => (row.admin ? grantable : JSON.parse(row.permissions))

  function grants(row) {
    const own = new Set(granted(row))
    return {
      admin: row.admin === 1,
      ...Object.fromEntries(grantable.map((key) => [key, own.has(key)])),
      ...Object.fromEntries(adminOnly.map((key) => [key, row.admin === 1])),
    }
  }

  const revision = (row) =>
    digest(JSON.stringify([row.name, row.email ?? '', assigned(row.id), row.admin, granted(row)])).slice(0, 24)

  function present(row, me) {
    const permissions = grants(row)
    return {
      id: row.id,
      username: row.username,
      name: row.name,
      email: row.email ?? '',
      provisioningMethod: 'LOCAL',
      admin: permissions.admin,
      self: row.id === me.id,
      defaultPassword: false,
      libraryIds: assigned(row.id),
      permissions: Object.fromEntries(grantable.map((key) => [key, permissions[key]])),
      revision: revision(row),
    }
  }

  const libraries = () => db.prepare('SELECT id, name FROM local_libraries ORDER BY name, id').all()
    .map(({ id, name }) => ({ id: Number(id), name }))

  function libraryIds(value, admin) {
    check(Array.isArray(value) && value.length <= maxLibraries)
    const ids = value.map((id) => integer(id))
    check(new Set(ids).size === ids.length)
    const exists = db.prepare('SELECT 1 FROM local_libraries WHERE id=?')
    check(ids.every((id) => exists.get(id)), 409, 'A library is no longer available. Refresh and try again')
    check(admin || ids.length > 0, 400, 'Choose at least one library')
    return ids.sort((a, b) => a - b)
  }

  function assign(id, ids) {
    // Retain unchanged memberships and their migration grant IDs.
    db.prepare('DELETE FROM local_account_libraries WHERE account=? AND library NOT IN (SELECT value FROM json_each(?))')
      .run(id, JSON.stringify(ids))
    const insert = db.prepare('INSERT OR IGNORE INTO local_account_libraries(account, library) VALUES(?, ?)')
    for (const library of ids) insert.run(id, library)
  }

  function changeLibrary(id, library, add) {
    const row = account(id)
    const current = assigned(id)
    check(row && !row.admin && current.includes(library) !== add, 409, 'The library assignment changed.')
    check(add ? current.length < maxLibraries : current.length > 1, 409, add ?
      'This account already has 500 libraries.' : 'Leave each reader at least one library. Assign another library in Accounts first.')
    if (add) db.prepare('INSERT INTO local_account_libraries(account,library) VALUES(?,?)').run(id, library)
    else {
      db.prepare('DELETE FROM local_account_libraries WHERE account=? AND library=?').run(id, library)
      reviewKeys(id)
    }
  }

  const taken = (field, value, except = 0) =>
    db.prepare(`SELECT 1 FROM local_accounts WHERE ${field}=? COLLATE NOCASE AND id<>?`).get(value, except) !== undefined

  function throttled(key) {
    const entry = attempts.get(key)
    if (entry && Date.now() - entry.seen > throttleWindow) attempts.delete(key)
    else if (entry?.until > Date.now()) throw busy()
  }

  function failed(key) {
    const entry = attempts.get(key) ?? { failures: 0 }
    attempts.delete(key)
    if (attempts.size >= maxTracked) attempts.delete(attempts.keys().next().value)
    entry.failures++
    entry.seen = Date.now()
    entry.until = entry.failures >= freeFailures ? entry.seen + Math.min(1000 * 2 ** (entry.failures - freeFailures), maxDelay) : 0
    attempts.set(key, entry)
  }

  async function verify(key, row, supplied) {
    throttled(key)
    if (verifying >= maxVerifying) throw busy()
    verifying++
    let valid
    try {
      valid = await verifyPassword(supplied, row?.password ?? dummy)
    } finally {
      verifying--
    }
    if (valid && row) attempts.delete(key)
    else failed(key)
    return valid && row !== undefined
  }

  async function initialize() {
    db.exec(`CREATE TABLE IF NOT EXISTS local_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL,
      email TEXT UNIQUE COLLATE NOCASE,
      password TEXT NOT NULL,
      admin INTEGER NOT NULL DEFAULT 0 CHECK (admin IN (0, 1)),
      permissions TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE IF NOT EXISTS local_account_libraries (
      account INTEGER NOT NULL REFERENCES local_accounts(id) ON DELETE CASCADE,
      library INTEGER NOT NULL REFERENCES local_libraries(id) ON DELETE CASCADE,
      PRIMARY KEY (account, library)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS local_invitations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, author INTEGER NOT NULL REFERENCES local_accounts(id) ON DELETE CASCADE,
      label TEXT NOT NULL, code TEXT UNIQUE NOT NULL, libraries TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS local_account_libraries_library ON local_account_libraries(library)`)
    dummy = await hashPassword(randomBytes(24).toString('base64url'))
    if (db.prepare('SELECT 1 FROM local_accounts LIMIT 1').get()) return
    if (setupFile && username == null && password == null) {
      const code = randomBytes(24).toString('base64url')
      const temporary = setupFile + '.' + randomBytes(8).toString('hex')
      writeFileSync(temporary, code + '\n', { flag: 'wx', mode: 0o600 })
      renameSync(temporary, setupFile)
      setupHash = digest(code)
      console.info('Finish first administrator setup in the browser using .enve-setup-code in the data directory.')
      return
    }
    if (username == null || password == null) {
      throw new Error('Enve Library has no accounts yet. Supply the first administrator username and password for this start; they are ignored once an account exists')
    }
    let name, secret
    try {
      name = normalizeUsername(username)
      secret = newPassword(password)
    } catch (error) {
      throw new Error('The first administrator credentials are invalid: ' + error.message)
    }
    const stored = await hashPassword(secret)
    db.prepare(`INSERT INTO local_accounts(username, name, password, admin)
      SELECT ?, ?, ?, 1 WHERE NOT EXISTS (SELECT 1 FROM local_accounts)`).run(name, name, stored)
  }

  async function enroll(body, first) {
    fields(body, first ? ['code', 'username', 'password'] : ['code', 'username', 'password', 'email'])
    check(typeof body.code === 'string' && /^[A-Za-z0-9_-]{32}$/.test(body.code), 400, 'Enter the complete code')
    const hash = digest(body.code)
    const invitation = () => db.prepare(`SELECT i.* FROM local_invitations i JOIN local_accounts a ON a.id=i.author
      WHERE i.code=? AND i.expires>? AND a.admin=1`).get(hash, Date.now())
    if (first) {
      check(setupRequired(), 409, 'Setup has finished. Sign in with the administrator account.')
      check(timingSafeEqual(Buffer.from(setupHash), Buffer.from(hash)), 403, 'Check the setup code on the server')
    } else check(invitation(), 403, 'This invitation is invalid or has expired')
    const name = normalizeUsername(body.username)
    const address = first ? null : email(body.email)
    const secret = newPassword(body.password)
    if (verifying >= maxVerifying) throw busy()
    verifying++
    let stored
    try {
      stored = await hashPassword(secret)
    } finally {
      verifying--
    }
    const id = transaction(db, () => {
      let ids
      if (first) check(setupRequired(), 409, 'Setup has already finished')
      else {
        const row = invitation()
        check(row, 403, 'This invitation is invalid or has expired')
        ids = libraryIds(JSON.parse(row.libraries), false)
        db.prepare('DELETE FROM local_invitations WHERE id=?').run(row.id)
      }
      check(!taken('username', name), 409, 'That username is taken')
      check(!address || !taken('email', address), 409, 'That email address is in use')
      const created = db.prepare('INSERT INTO local_accounts(username,name,email,password,admin,permissions) VALUES(?,?,?,?,?,?)')
        .run(name, name, address, stored, Number(first), JSON.stringify(first ? [] : ['canDownload']))
      const user = Number(created.lastInsertRowid)
      if (ids) assign(user, ids)
      return user
    })
    if (first) {
      setupHash = undefined
      try {
        rmSync(setupFile, { force: true })
      } catch {
        console.warn('Remove the expired setup code file from the data directory.')
      }
    }
    return id
  }

  function invite(me, body) {
    fields(body, ['label', 'libraryIds'])
    const label = text(body.label, 80)
    const ids = libraryIds(body.libraryIds, false)
    db.prepare('DELETE FROM local_invitations WHERE expires<=?').run(Date.now())
    check(db.prepare('SELECT count(*) AS count FROM local_invitations').get().count < 100,
      409, 'Revoke an unused invitation before creating another')
    const code = randomBytes(24).toString('base64url')
    const expires = Date.now() + 72 * 3600000
    const result = db.prepare('INSERT INTO local_invitations(author,label,code,libraries,expires) VALUES(?,?,?,?,?)')
      .run(me.id, label, digest(code), JSON.stringify(ids), expires)
    return { id: Number(result.lastInsertRowid), code, expires, label, libraryIds: ids }
  }

  async function authenticate(name, supplied) {
    if (typeof name !== 'string' || typeof supplied !== 'string' || !supplied || Buffer.byteLength(supplied) > maxPasswordBytes) {
      throw signInFailed()
    }
    const normalized = name.normalize('NFKC').trim().toLowerCase()
    check(normalized.length <= 64, 401, 'Sign in failed')
    const row = db.prepare('SELECT * FROM local_accounts WHERE username=?').get(normalized)
    if (!(await verify('login\n' + normalized, row, supplied)) || account(row.id)?.password !== row.password) throw signInFailed()
    return { id: row.id, username: row.username }
  }

  function get(id) {
    const row = account(id)
    if (!row) return undefined
    const permissions = grants(row)
    const own = new Set(assigned(row.id))
    return {
      id: row.id,
      username: row.username,
      name: row.name,
      email: row.email ?? '',
      permissions,
      assignedLibraries: libraries().filter(({ id }) => permissions.admin || own.has(id)),
    }
  }

  function list(me) {
    return {
      accounts: db.prepare('SELECT * FROM local_accounts ORDER BY username').all().map((row) => present(row, me)),
      libraries: libraries(),
      permissions: grantable,
      invitations: db.prepare('SELECT id,label,libraries,expires FROM local_invitations WHERE expires>? ORDER BY expires')
        .all(Date.now()).map(({ libraries, ...row }) => ({ ...row, libraryIds: JSON.parse(libraries) })),
    }
  }

  async function create(me, body) {
    fields(body, ['username', 'password', 'name', 'email', 'libraryIds', 'permissions', 'admin'])
    check(body.admin === undefined || typeof body.admin === 'boolean')
    const admin = body.admin === true
    check(!admin || body.permissions === undefined, 400, 'Administrators receive every permission')
    const name = normalizeUsername(body.username)
    const secret = newPassword(body.password)
    const display = text(body.name, 120, false) ?? name
    const address = email(body.email)
    const changes = permissionChanges(body.permissions ?? {})
    const ids = libraryIds(body.libraryIds, admin)
    const stored = await hashPassword(secret)
    return transaction(db, () => {
      check(account(me.id)?.admin === 1, 403)
      check(!taken('username', name), 409, 'That username is taken')
      check(!taken('email', address), 409, 'That email address is in use')
      const permissions = admin ? [] : grantable.filter((key) => changes[key] === true)
      const { lastInsertRowid } = db.prepare('INSERT INTO local_accounts(username, name, email, password, admin, permissions) VALUES(?, ?, ?, ?, ?, ?)')
        .run(name, display, address, stored, admin ? 1 : 0, JSON.stringify(permissions))
      const id = Number(lastInsertRowid)
      assign(id, libraryIds(ids, admin))
      return present(account(id), me)
    })
  }

  function update(me, id, body) {
    fields(body, ['revision', 'name', 'email', 'libraryIds', 'permissions'])
    check(typeof body.revision === 'string', 400, 'Refresh the account list')
    check(Object.keys(body).length > 1)
    return transaction(db, () => {
      const row = account(id)
      check(row, 404)
      check(revision(row) === body.revision, 409, 'This account changed. Refresh and try again')
      const name = body.name === undefined ? row.name : text(body.name, 120)
      const address = body.email === undefined ? row.email : email(body.email)
      if (body.email !== undefined) check(!taken('email', address, id), 409, 'That email address is in use')
      let permissions = row.permissions
      if (body.permissions !== undefined) {
        check(!row.admin, 409, 'Administrators receive every permission')
        const merged = { ...Object.fromEntries(granted(row).map((key) => [key, true])), ...permissionChanges(body.permissions) }
        permissions = JSON.stringify(grantable.filter((key) => merged[key] === true))
      }
      db.prepare('UPDATE local_accounts SET name=?, email=?, permissions=? WHERE id=?').run(name, address, permissions, id)
      if (body.libraryIds !== undefined) assign(id, libraryIds(body.libraryIds, row.admin === 1))
      reviewKeys?.(id)
      return present(account(id), me)
    })
  }

  async function resetPassword(me, id, body) {
    fields(body, ['password'])
    const secret = newPassword(body.password)
    check(id !== me.id, 409, 'Change your own password from your account settings')
    check(account(id), 404)
    const stored = await hashPassword(secret)
    check(account(me.id)?.admin === 1, 403)
    check(db.prepare('UPDATE local_accounts SET password=? WHERE id=?').run(stored, id).changes, 404)
    await revokeSessions(id, true)
    return { id }
  }

  async function remove(me, id, body) {
    fields(body, ['username', 'revision', 'clubReview'])
    check(typeof body.username === 'string' && typeof body.revision === 'string', 400, 'Type the username to confirm')
    check(id !== me.id, 409, 'You cannot remove your own account')
    transaction(db, () => {
      const row = account(id)
      check(row, 404)
      check(body.username === row.username, 400, 'The username does not match')
      check(revision(row) === body.revision, 409, 'This account changed. Refresh and try again')
      removeClubMemberships(db, id, body.clubReview)
      db.prepare('DELETE FROM local_accounts WHERE id=?').run(id)
    })
    await revokeSessions(id)
    return { id }
  }

  async function selfPassword(me, body) {
    fields(body, ['currentPassword', 'newPassword'])
    check(typeof body.currentPassword === 'string' && body.currentPassword &&
      Buffer.byteLength(body.currentPassword) <= maxPasswordBytes, 400, 'Enter your current password')
    const secret = newPassword(body.newPassword)
    check(secret !== body.currentPassword, 400, 'Choose a different password')
    check(await verify('self\n' + me.id, me, body.currentPassword), 400, 'Your current password is incorrect')
    const stored = await hashPassword(secret)
    check(db.prepare('UPDATE local_accounts SET password=? WHERE id=? AND password=?').run(stored, me.id, me.password).changes,
      409, 'Your password changed. Sign in again')
    await revokeSessions(me.id)
    return { id: me.id, defaultPassword: false }
  }

  async function handle(userId, method, path, body) {
    const route = path.replace(/^\/+/, '').replace(/^api\/v1\//, '')
    const admin = /^enve\/admin\/accounts(?:\/(\d+)(?:\/(password|remove|club-review))?)?$/.exec(route)
    const invitation = /^enve\/admin\/accounts\/invitations(?:\/(\d+)\/revoke)?$/.exec(route)
    if (route !== 'auth/password' && !admin && !invitation) return undefined
    const me = account(userId)
    check(me, 401, 'Sign in required')
    if (invitation) {
      check(me.admin === 1, 403)
      check(method === 'POST', 405)
      if (!invitation[1]) return response(invite(me, body), 201)
      const id = integer(+invitation[1])
      db.prepare('DELETE FROM local_invitations WHERE id=?').run(id)
      return response({ id })
    }
    if (!admin) {
      check(method === 'POST', 405, 'Method not allowed')
      return response(await selfPassword(me, body))
    }
    check(me.admin === 1, 403)
    const [, rawId, action] = admin
    if (rawId === undefined) {
      if (method === 'GET') return response(list(me))
      check(method === 'POST', 405, 'Method not allowed')
      return response(await create(me, body), 201)
    }
    const id = integer(+rawId)
    if (action === 'club-review') {
      check(method === 'GET', 405)
      const row = account(id)
      check(row, 404)
      check(id !== me.id, 409, 'You cannot remove your own account')
      return response({ accountRevision: revision(row), ...reviewClubRemoval(db, id) })
    }
    if (action) {
      check(method === 'POST', 405, 'Method not allowed')
      return response(action === 'password' ? await resetPassword(me, id, body) : await remove(me, id, body))
    }
    check(method === 'PATCH', 405, 'Method not allowed')
    return response(update(me, id, body))
  }

  return { initialize, authenticate, get, handle, enroll, setupRequired, changeLibrary }
}
