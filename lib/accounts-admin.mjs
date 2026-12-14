import { check, digest, integer } from './common.mjs'
import { HTTPError, passwordLength, text, username as normalizeUsername } from '../vendor/club/http.mjs'

const upstreamPermissions = {
  admin: 'permissionAdmin',
  canUpload: 'permissionUpload',
  canDownload: 'permissionDownload',
  canEditMetadata: 'permissionEditMetadata',
  canManageLibrary: 'permissionManageLibrary',
  canEmailBook: 'permissionEmailBook',
  canDeleteBook: 'permissionDeleteBook',
  canAccessOpds: 'permissionAccessOpds',
  canSyncKoReader: 'permissionSyncKoreader',
  canSyncKobo: 'permissionSyncKobo',
  canManageMetadataConfig: 'permissionManageMetadataConfig',
  canAccessBookdrop: 'permissionAccessBookdrop',
  canAccessLibraryStats: 'permissionAccessLibraryStats',
  canAccessUserStats: 'permissionAccessUserStats',
  canAccessTaskManager: 'permissionAccessTaskManager',
  canManageGlobalPreferences: 'permissionManageGlobalPreferences',
  canManageIcons: 'permissionManageIcons',
  canManageFonts: 'permissionManageFonts',
  canBulkAutoFetchMetadata: 'permissionBulkAutoFetchMetadata',
  canBulkCustomFetchMetadata: 'permissionBulkCustomFetchMetadata',
  canBulkEditMetadata: 'permissionBulkEditMetadata',
  canBulkRegenerateCover: 'permissionBulkRegenerateCover',
  canMoveOrganizeFiles: 'permissionMoveOrganizeFiles',
  canBulkLockUnlockMetadata: 'permissionBulkLockUnlockMetadata',
  canBulkResetBookloreReadProgress: 'permissionBulkResetBookloreReadProgress',
  canBulkResetKoReaderReadProgress: 'permissionBulkResetKoReaderReadProgress',
  canBulkResetBookReadStatus: 'permissionBulkResetBookReadStatus',
}

export const accountPermissions = [
  'canDownload', 'canUpload', 'canEditMetadata', 'canBulkEditMetadata', 'canDeleteBook', 'canManageLibrary', 'canAccessBookdrop',
  'canAccessTaskManager', 'canAccessLibraryStats', 'canAccessUserStats', 'canAccessOpds', 'canSyncKoReader', 'canEmailBook',
  'canSyncKobo',
]

const maxLibraries = 500
const bcryptBytes = 72

async function currentAccount(client) {
  const me = await client.get('users/me')
  check(Number.isSafeInteger(me?.id) && me.id > 0 && me.id === client.user, 401)
  check(me.permissions?.demoUser !== true, 403)
  return me
}

async function requireAdmin(client) {
  const me = await currentAccount(client)
  check(me.permissions?.admin === true, 403)
  return me
}

async function directory(client) {
  const [users, libraries] = await Promise.all([client.get('users'), client.get('libraries')])
  check(Array.isArray(users) && Array.isArray(libraries), 502, 'Grimmory returned an unexpected response')
  return { users, libraries: new Map(libraries.map(({ id, name }) => [id, name])) }
}

function grants(user) {
  const permissions = user.permissions ?? {}
  check(
    Object.keys(upstreamPermissions).every((key) => typeof permissions[key] === 'boolean'),
    502,
    'Grimmory returned an unexpected response',
  )
  return Object.fromEntries(Object.keys(upstreamPermissions).map((key) => [key, permissions[key]]))
}

const assigned = (user) => (user.assignedLibraries ?? []).map(({ id }) => id).sort((a, b) => a - b)

function revision(user) {
  return digest(JSON.stringify([user.name, user.email, assigned(user), grants(user)])).slice(0, 24)
}

function present(user, me) {
  const permissions = grants(user)
  return {
    id: user.id,
    username: user.username,
    name: user.name ?? '',
    email: user.email ?? '',
    provisioningMethod: user.provisioningMethod ?? 'LOCAL',
    admin: permissions.admin,
    self: user.id === me.id,
    defaultPassword: user.defaultPassword === true,
    libraryIds: assigned(user),
    permissions: Object.fromEntries(accountPermissions.map((key) => [key, permissions[key]])),
    revision: revision(user),
  }
}

function fields(body, allowed) {
  check(body && typeof body === 'object' && !Array.isArray(body))
  check(Object.keys(body).every((key) => allowed.includes(key)))
}

function newPassword(value) {
  check(typeof value === 'string', 400, 'Enter a password')
  check([...value].length >= passwordLength.min, 400, `Use at least ${passwordLength.min} characters`)
  check(
    Buffer.byteLength(value) <= bcryptBytes,
    400,
    `Use at most ${bcryptBytes} bytes. Accented letters and symbols take 2 to 4 bytes each`,
  )
  check(!/[\u0000-\u001f\u007f]/u.test(value), 400, 'Remove control characters from the password')
  return value
}

function email(value) {
  const address = text(value, 254)
  check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(address), 400, 'Enter a valid email address')
  return address
}

function libraryIds(value, libraries, admin) {
  check(Array.isArray(value) && value.length <= maxLibraries)
  const ids = value.map((id) => integer(id))
  check(new Set(ids).size === ids.length)
  check(ids.every((id) => libraries.has(id)), 409, 'A library is no longer available. Refresh and try again')
  check(admin || ids.length > 0, 400, 'Choose at least one library')
  return ids.sort((a, b) => a - b)
}

function permissionChanges(value) {
  check(value && typeof value === 'object' && !Array.isArray(value))
  const entries = Object.entries(value)
  check(entries.every(([key, granted]) => accountPermissions.includes(key) && typeof granted === 'boolean'))
  return Object.fromEntries(entries)
}

function unique(users, field, value, except) {
  const folded = value.toLowerCase()
  return !users.some((user) => user.id !== except && typeof user[field] === 'string' && user[field].toLowerCase() === folded)
}

async function list(client, me) {
  const { users, libraries } = await directory(client)
  return {
    accounts: users
      .map((user) => present(user, me))
      .sort((a, b) => a.username.localeCompare(b.username)),
    libraries: [...libraries].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
    permissions: accountPermissions,
  }
}

async function create(client, me, body) {
  fields(body, ['username', 'password', 'name', 'email', 'libraryIds', 'permissions', 'admin'])
  check(body.admin === undefined || typeof body.admin === 'boolean')
  const admin = body.admin === true
  check(!admin || body.permissions === undefined, 400, 'Administrators receive every permission')
  const username = normalizeUsername(body.username)
  const password = newPassword(body.password)
  const name = text(body.name, 120, false) ?? username
  const address = email(body.email)
  const changes = permissionChanges(body.permissions ?? {})
  const { users, libraries } = await directory(client)
  const ids = libraryIds(body.libraryIds, libraries, admin)
  check(unique(users, 'username', username), 409, 'That username is taken')
  check(unique(users, 'email', address), 409, 'That email address is in use')
  const request = { username, password, name, email: address, selectedLibraries: ids }
  // Grimmory checks each flag separately, so an admin without them could not upload, download or sync.
  for (const [key, field] of Object.entries(upstreamPermissions)) request[field] = admin || (key !== 'admin' && changes[key] === true)
  await client.post('auth/register', request)
  const created = (await client.get('users')).find((user) => user.username === username)
  check(created, 502, 'Grimmory did not return the new account')
  return present(created, me)
}

async function update(client, me, id, body) {
  fields(body, ['revision', 'name', 'email', 'libraryIds', 'permissions'])
  check(typeof body.revision === 'string', 400, 'Refresh the account list')
  check(Object.keys(body).length > 1)
  const { users, libraries } = await directory(client)
  const user = users.find((user) => user.id === id)
  check(user, 404)
  check(revision(user) === body.revision, 409, 'This account changed. Refresh and try again')
  const current = grants(user)
  const request = {
    name: body.name === undefined ? user.name : text(body.name, 120),
    email: body.email === undefined ? user.email : email(body.email),
    assignedLibraries: body.libraryIds === undefined ? assigned(user) : libraryIds(body.libraryIds, libraries, current.admin),
  }
  if (body.email !== undefined) check(unique(users, 'email', request.email, id), 409, 'That email address is in use')
  if (body.permissions !== undefined) {
    check(!current.admin, 409, 'Administrator permissions are managed in Grimmory')
    request.permissions = { ...current, ...permissionChanges(body.permissions), admin: false }
  }
  const saved = await client.put('users/' + id, request)
  check(saved?.id === id, 502, 'Grimmory returned an unexpected response')
  return present(saved, me)
}

async function resetPassword(client, me, id, body, revokeSessions) {
  check(typeof revokeSessions === 'function', 500, 'Session revocation is not configured')
  fields(body, ['password'])
  const password = newPassword(body.password)
  check(id !== me.id, 409, 'Change your own password from your account settings')
  const user = (await client.get('users')).find((user) => user.id === id)
  check(user, 404)
  check((user.provisioningMethod ?? 'LOCAL') === 'LOCAL', 409, 'This account signs in through an identity provider')
  check(!grants(user).admin, 403, 'Administrators change their own passwords')
  await client.put('users/change-user-password', { userId: id, newPassword: password })
  await revokeSessions(id)
  return { id }
}

async function remove(client, me, id, body, revokeSessions) {
  check(typeof revokeSessions === 'function', 500, 'Session revocation is not configured')
  fields(body, ['username', 'revision'])
  check(typeof body.username === 'string' && typeof body.revision === 'string', 400, 'Type the username to confirm')
  check(id !== me.id, 409, 'You cannot remove your own account')
  const user = (await client.get('users')).find((user) => user.id === id)
  check(user, 404)
  check(!grants(user).admin, 403, 'Administrator accounts cannot be removed here')
  check(body.username === user.username, 400, 'The username does not match')
  check(revision(user) === body.revision, 409, 'This account changed. Refresh and try again')
  const response = await client.request('users/' + id, undefined, undefined, 'DELETE')
  await response.body?.cancel()
  check(response.ok, [400, 403, 404, 409].includes(response.status) ? response.status : 502, 'Grimmory declined the request')
  check(!(await client.get('users')).some((user) => user.id === id), 502, 'Grimmory did not remove the account')
  await revokeSessions(id)
  return { id }
}

export async function accountsAdmin(client, method, id, action, body, revokeSessions) {
  const me = await requireAdmin(client)
  if (id == null) {
    check(!action, 404)
    if (method === 'GET') return list(client, me)
    check(method === 'POST', 405, 'Method not allowed')
    return create(client, me, body)
  }
  integer(id)
  if (action === 'password') {
    check(method === 'POST', 405, 'Method not allowed')
    return resetPassword(client, me, id, body, revokeSessions)
  }
  if (action === 'remove') {
    check(method === 'POST', 405, 'Method not allowed')
    return remove(client, me, id, body, revokeSessions)
  }
  check(!action, 404)
  check(method === 'PATCH', 405, 'Method not allowed')
  return update(client, me, id, body)
}

export async function selfPassword(client, body) {
  fields(body, ['currentPassword', 'newPassword'])
  check(typeof body.currentPassword === 'string' && body.currentPassword && Buffer.byteLength(body.currentPassword) <= bcryptBytes, 400, 'Enter your current password')
  const password = newPassword(body.newPassword)
  check(password !== body.currentPassword, 400, 'Choose a different password')
  const me = await currentAccount(client)
  check((me.provisioningMethod ?? 'LOCAL') === 'LOCAL', 409, 'This account signs in through an identity provider')
  try {
    await client.put('users/change-password', { currentPassword: body.currentPassword, newPassword: password })
  } catch (error) {
    if (error instanceof HTTPError && error.status === 401) throw new HTTPError(400, 'Your current password is incorrect')
    throw error
  }
  return { id: me.id, defaultPassword: false }
}
