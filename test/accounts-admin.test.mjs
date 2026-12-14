import { test } from 'node:test'
import assert from 'node:assert/strict'
import { accountsAdmin, accountPermissions, selfPassword } from '../lib/accounts-admin.mjs'
import { HTTPError } from '../vendor/club/http.mjs'

const permissionKeys = [
  'admin', 'canUpload', 'canDownload', 'canEditMetadata', 'canManageLibrary', 'canEmailBook', 'canDeleteBook',
  'canAccessOpds', 'canSyncKoReader', 'canSyncKobo', 'canManageMetadataConfig', 'canAccessBookdrop',
  'canAccessLibraryStats', 'canAccessUserStats', 'canAccessTaskManager', 'canManageGlobalPreferences',
  'canManageIcons', 'canManageFonts', 'canBulkAutoFetchMetadata', 'canBulkCustomFetchMetadata', 'canBulkEditMetadata',
  'canBulkRegenerateCover', 'canMoveOrganizeFiles', 'canBulkLockUnlockMetadata', 'canBulkResetBookloreReadProgress',
  'canBulkResetKoReaderReadProgress', 'canBulkResetBookReadStatus',
]
const createFields = {
  admin: 'permissionAdmin', canSyncKoReader: 'permissionSyncKoreader',
}
const createField = (key) => createFields[key] ?? 'permission' + key.slice(3)

const libraries = [
  { id: 1, name: 'Fiction', paths: [{ id: 9, path: '/srv/books/fiction' }] },
  { id: 2, name: 'Audio', paths: [{ id: 10, path: '/srv/books/audio' }] },
]

function grants(values = {}) {
  return { ...Object.fromEntries(permissionKeys.map((key) => [key, false])), demoUser: false, ...values }
}

function account(id, username, values = {}, extra = {}) {
  return {
    id, username, name: username[0].toUpperCase() + username.slice(1), email: username + '@example.test',
    defaultPassword: false, provisioningMethod: 'LOCAL', locale: 'en', theme: 'grimmory',
    assignedLibraries: [libraries[0]], permissions: grants(values),
    userSettings: { koReaderEnabled: true }, ...extra,
  }
}

function setup(me = 1) {
  const state = {
    users: [
      account(1, 'owner', Object.fromEntries(permissionKeys.map((key) => [key, true])), { assignedLibraries: [] }),
      account(2, 'reader', { canDownload: true, canManageFonts: true, canBulkEditMetadata: true }),
      account(3, 'partner', { admin: true }),
      account(4, 'sso', { canDownload: true }, { provisioningMethod: 'OIDC' }),
    ],
    calls: [],
    passwords: new Map([[1, 'current owner passphrase']]),
    revoked: [],
    deleteStatus: 204,
    deleteKeeps: false,
  }
  const find = (id) => state.users.find((user) => user.id === id)
  const client = {
    user: me,
    async request(path, range, signal, method) {
      state.calls.push([method, path])
      assert.equal(method, 'DELETE')
      const id = Number(path.split('/')[1])
      if (state.deleteStatus < 300 && !state.deleteKeeps) state.users = state.users.filter((user) => user.id !== id)
      return new Response(state.deleteStatus === 204 ? null : '{}', { status: state.deleteStatus })
    },
    async get(path) {
      state.calls.push(['GET', path])
      if (path === 'users/me') return structuredClone(find(me))
      if (path === 'users') return structuredClone(state.users)
      if (path === 'libraries') return structuredClone(libraries)
      throw new HTTPError(404, 'Not found')
    },
    async post(path, body) {
      state.calls.push(['POST', path, body])
      assert.equal(path, 'auth/register')
      const id = Math.max(...state.users.map((user) => user.id)) + 1
      state.users.push({
        ...account(id, body.username),
        name: body.name, email: body.email, defaultPassword: true,
        assignedLibraries: libraries.filter(({ id }) => body.selectedLibraries.includes(id)),
        permissions: grants(Object.fromEntries(permissionKeys.map((key) => [key, body[createField(key)]]))),
      })
    },
    async put(path, body) {
      state.calls.push(['PUT', path, body])
      if (path === 'users/change-password') {
        if (state.passwords.get(me) !== body.currentPassword) throw new HTTPError(401, 'Grimmory declined the request')
        state.passwords.set(me, body.newPassword)
        find(me).defaultPassword = false
        return undefined
      }
      if (path === 'users/change-user-password') {
        state.passwords.set(body.userId, body.newPassword)
        return undefined
      }
      const user = find(Number(path.split('/')[1]))
      user.name = body.name
      user.email = body.email
      if (body.permissions) user.permissions = { ...grants(), ...Object.fromEntries(permissionKeys.map((key) => [key, body.permissions[key] === true])) }
      user.assignedLibraries = libraries.filter(({ id }) => body.assignedLibraries.includes(id))
      return structuredClone(user)
    },
  }
  const revokeSessions = async (id) => state.revoked.push(id)
  const call = (method, id, action, body) => accountsAdmin(client, method, id, action, body, revokeSessions)
  return { state, client, call, find }
}

const rejects = (promise, status) => assert.rejects(promise, (error) => error instanceof HTTPError && error.status === status)
const writes = (state) => state.calls.filter(([method]) => method !== 'GET')

test('lists accounts and libraries without settings or paths', async () => {
  const { call } = setup()
  const result = await call('GET')
  assert.deepEqual(result.libraries, [{ id: 2, name: 'Audio' }, { id: 1, name: 'Fiction' }])
  assert.deepEqual(result.permissions, accountPermissions)
  const reader = result.accounts.find((account) => account.username === 'reader')
  assert.deepEqual(Object.keys(reader).sort(), [
    'admin', 'defaultPassword', 'email', 'id', 'libraryIds', 'name', 'permissions', 'provisioningMethod', 'revision',
    'self', 'username',
  ])
  assert.deepEqual(reader.libraryIds, [1])
  assert.deepEqual(Object.keys(reader.permissions), accountPermissions)
  assert.equal(reader.permissions.canDownload, true)
  assert.equal(reader.admin, false)
  assert.equal(result.accounts.find((account) => account.id === 1).self, true)
  assert.doesNotMatch(JSON.stringify(result), /srv|koReaderEnabled|theme|canManageFonts|demoUser/)
})

test('requires a positively identified, non-demo administrator on every request', async () => {
  const reader = setup(2)
  await rejects(reader.call('GET'), 403)
  assert.deepEqual(reader.state.calls, [['GET', 'users/me']])

  const mismatch = setup()
  mismatch.client.user = 3
  await rejects(mismatch.call('GET'), 401)

  const demo = setup()
  demo.find(1).permissions.demoUser = true
  await rejects(demo.call('POST', undefined, undefined, {}), 403)
  assert.equal(writes(demo.state).length, 0)

  const revoked = setup()
  await revoked.call('GET')
  revoked.find(1).permissions.admin = false
  await rejects(revoked.call('PATCH', 2, undefined, { revision: 'x', name: 'New' }), 403)
  assert.equal(writes(revoked.state).length, 0)
})

test('creates a local account with only supported permissions and validated libraries', async () => {
  const { state, call } = setup()
  const created = await call('POST', undefined, undefined, {
    username: ' Mira ', password: 'a long enough passphrase', email: 'mira@example.test',
    libraryIds: [2, 1], permissions: { canDownload: true, canSyncKobo: true },
  })
  const [, , request] = writes(state)[0]
  assert.equal(request.username, 'mira')
  assert.equal(request.name, 'mira')
  assert.deepEqual(request.selectedLibraries, [1, 2])
  assert.equal(request.permissionAdmin, false)
  assert.equal(request.permissionDownload, true)
  assert.equal(request.permissionSyncKobo, true)
  assert.equal(request.permissionManageFonts, false)
  assert.equal(Object.keys(request).filter((key) => key.startsWith('permission')).length, permissionKeys.length)
  assert.equal(created.username, 'mira')
  assert.equal(created.defaultPassword, true)
  assert.deepEqual(created.libraryIds, [1, 2])
  assert.equal(created.permissions.canDownload, true)
})

test('rejects unsafe or conflicting account creation before calling Grimmory', async () => {
  const { state, call } = setup()
  const valid = { username: 'mira', password: 'a long enough passphrase', email: 'mira@example.test', libraryIds: [1] }
  await rejects(call('POST', undefined, undefined, { ...valid, permissions: { admin: true } }), 400)
  await rejects(call('POST', undefined, undefined, { ...valid, permissions: { canManageFonts: true } }), 400)
  await rejects(call('POST', undefined, undefined, { ...valid, permissionAdmin: true }), 400)
  await rejects(call('POST', undefined, undefined, { ...valid, libraryIds: [] }), 400)
  await rejects(call('POST', undefined, undefined, { ...valid, libraryIds: [1, 1] }), 400)
  await rejects(call('POST', undefined, undefined, { ...valid, libraryIds: [99] }), 409)
  await rejects(call('POST', undefined, undefined, { ...valid, password: 'short' }), 400)
  await assert.rejects(call('POST', undefined, undefined, { ...valid, password: 'é'.repeat(40) }), /at most 72 bytes/)
  await assert.rejects(call('POST', undefined, undefined, { ...valid, password: 'short' }), /at least 15 characters/)
  await rejects(call('POST', undefined, undefined, { ...valid, password: 'tab\tinside passphrase' }), 400)
  await rejects(call('POST', undefined, undefined, { ...valid, email: 'not-an-address' }), 400)
  await rejects(call('POST', undefined, undefined, { ...valid, username: 'Reader' }), 409)
  await rejects(call('POST', undefined, undefined, { ...valid, email: 'READER@example.test' }), 409)
  assert.equal(writes(state).length, 0)
})

test('partial edits preserve omitted fields and unsupported permissions', async () => {
  const { state, call, find } = setup()
  const { accounts } = await call('GET')
  const reader = accounts.find((account) => account.id === 2)
  const updated = await call('PATCH', 2, undefined, { revision: reader.revision, name: 'Reader Two' })
  const [, , request] = writes(state)[0]
  assert.deepEqual(request, { name: 'Reader Two', email: 'reader@example.test', assignedLibraries: [1] })
  assert.equal(updated.name, 'Reader Two')

  const edited = await call('PATCH', 2, undefined, {
    revision: updated.revision, libraryIds: [2], permissions: { canUpload: true, canDownload: false },
  })
  const [, , second] = writes(state)[1]
  assert.equal(second.name, 'Reader Two')
  assert.deepEqual(second.assignedLibraries, [2])
  assert.equal(Object.keys(second.permissions).length, permissionKeys.length)
  assert.equal(second.permissions.admin, false)
  assert.equal(second.permissions.canManageFonts, true)
  assert.equal(second.permissions.canBulkEditMetadata, true)
  assert.equal('demoUser' in second.permissions, false)
  assert.equal(find(2).permissions.canManageFonts, true)
  assert.deepEqual(edited.permissions.canUpload, true)
  assert.deepEqual(edited.permissions.canDownload, false)
  assert.deepEqual(edited.libraryIds, [2])
})

test('stale revisions and concurrent upstream changes are refused', async () => {
  const { state, call, find } = setup()
  const { accounts } = await call('GET')
  const reader = accounts.find((account) => account.id === 2)
  find(2).permissions.canManageIcons = true
  await rejects(call('PATCH', 2, undefined, { revision: reader.revision, name: 'Late' }), 409)
  await rejects(call('PATCH', 2, undefined, { name: 'No revision' }), 400)
  await rejects(call('PATCH', 2, undefined, { revision: reader.revision }), 400)
  assert.equal(writes(state).length, 0)
})

test('edits never promote, demote or strip administrators', async () => {
  const { state, call } = setup()
  const { accounts } = await call('GET')
  const byId = (id) => accounts.find((account) => account.id === id)
  await rejects(call('PATCH', 3, undefined, { revision: byId(3).revision, permissions: { canUpload: false } }), 409)
  await rejects(call('PATCH', 1, undefined, { revision: byId(1).revision, permissions: { canUpload: false } }), 409)
  await rejects(call('PATCH', 2, undefined, { revision: byId(2).revision, permissions: { admin: true } }), 400)
  await rejects(call('PATCH', 2, undefined, { revision: byId(2).revision, libraryIds: [] }), 400)
  await rejects(call('PATCH', 2, undefined, { revision: byId(2).revision, libraryIds: [7] }), 409)
  await rejects(call('PATCH', 2, undefined, { revision: byId(2).revision, email: 'Partner@example.test' }), 409)
  await rejects(call('PATCH', 2, undefined, { revision: byId(2).revision, name: '' }), 400)
  await rejects(call('PATCH', 9, undefined, { revision: 'x', name: 'Ghost' }), 404)
  assert.equal(writes(state).length, 0)

  const own = await call('PATCH', 1, undefined, { revision: byId(1).revision, name: 'Owner', libraryIds: [] })
  const [, , request] = writes(state)[0]
  assert.equal('permissions' in request, false)
  assert.equal(own.admin, true)
  assert.deepEqual(own.libraryIds, [])
})

test('resets local, non-admin passwords and revokes their sessions', async () => {
  const { state, call } = setup()
  assert.deepEqual(await call('POST', 2, 'password', { password: 'replacement passphrase' }), { id: 2 })
  assert.deepEqual(writes(state), [
    ['PUT', 'users/change-user-password', { userId: 2, newPassword: 'replacement passphrase' }],
  ])
  assert.deepEqual(state.revoked, [2])

  await rejects(call('POST', 1, 'password', { password: 'replacement passphrase' }), 409)
  await rejects(call('POST', 3, 'password', { password: 'replacement passphrase' }), 403)
  await rejects(call('POST', 4, 'password', { password: 'replacement passphrase' }), 409)
  await rejects(call('POST', 9, 'password', { password: 'replacement passphrase' }), 404)
  await rejects(call('POST', 2, 'password', { password: 'short' }), 400)
  await rejects(accountsAdmin(setup().client, 'POST', 2, 'password', { password: 'replacement passphrase' }), 500)
  assert.equal(writes(state).length, 1)
})

test('routes reject unknown methods and actions without writing', async () => {
  const { state, call } = setup()
  await rejects(call('DELETE', 2), 405)
  await rejects(call('PUT', 2, undefined, {}), 405)
  await rejects(call('GET', 2, 'password'), 405)
  await rejects(call('POST', 2, 'delete', {}), 404)
  await rejects(call('GET', undefined, 'password'), 404)
  await rejects(call('PATCH', 0, undefined, {}), 400)
  assert.equal(writes(state).length, 0)
})

test('self-service password change verifies identity and reports a wrong current password', async () => {
  const { state, client, find } = setup()
  find(1).defaultPassword = true
  await rejects(selfPassword(client, { currentPassword: 'wrong', newPassword: 'a brand new passphrase' }), 400)
  assert.deepEqual(
    await selfPassword(client, { currentPassword: 'current owner passphrase', newPassword: 'a brand new passphrase' }),
    { id: 1, defaultPassword: false },
  )
  assert.equal(state.passwords.get(1), 'a brand new passphrase')
  assert.equal(find(1).defaultPassword, false)

  await rejects(selfPassword(client, { currentPassword: 'a brand new passphrase', newPassword: 'a brand new passphrase' }), 400)
  await rejects(selfPassword(client, { currentPassword: 'a brand new passphrase', newPassword: 'short' }), 400)
  await rejects(selfPassword(client, { newPassword: 'a brand new passphrase' }), 400)
  await rejects(selfPassword(client, { currentPassword: 'x', newPassword: 'a brand new passphrase', userId: 2 }), 400)

  const reader = setup(2)
  reader.state.passwords.set(2, 'reader passphrase here')
  await selfPassword(reader.client, { currentPassword: 'reader passphrase here', newPassword: 'another fine passphrase' })
  assert.equal(reader.state.passwords.get(2), 'another fine passphrase')

  const sso = setup(4)
  await rejects(selfPassword(sso.client, { currentPassword: 'anything', newPassword: 'a brand new passphrase' }), 409)
  const demo = setup(2)
  demo.find(2).permissions.demoUser = true
  await rejects(selfPassword(demo.client, { currentPassword: 'anything', newPassword: 'a brand new passphrase' }), 403)
  const mismatch = setup(2)
  mismatch.client.user = 1
  await rejects(selfPassword(mismatch.client, { currentPassword: 'anything', newPassword: 'a brand new passphrase' }), 401)
  assert.equal(writes(sso.state).length + writes(demo.state).length + writes(mismatch.state).length, 0)
})

test('accepts passwords up to exactly 72 UTF-8 bytes', async () => {
  const { state, call } = setup()
  const base = { username: 'mira', email: 'mira@example.test', libraryIds: [1] }
  await call('POST', undefined, undefined, { ...base, password: 'é'.repeat(36) })
  assert.equal(writes(state)[0][2].password, 'é'.repeat(36))
  await assert.rejects(call('POST', 2, 'password', { password: 'é'.repeat(36) + 'x' }), /at most 72 bytes/)
})

test('creates administrators only on an explicit boolean with every permission', async () => {
  const { state, call } = setup()
  const created = await call('POST', undefined, undefined, {
    username: 'second', password: 'second admin passphrase', email: 'second@example.test', libraryIds: [], admin: true,
  })
  const [, , request] = writes(state)[0]
  assert.deepEqual(request.selectedLibraries, [])
  assert.equal(Object.entries(request).filter(([key, value]) => key.startsWith('permission') && value === true).length, permissionKeys.length)
  assert.equal(created.admin, true)
  assert.equal(created.defaultPassword, true)

  const regular = await call('POST', undefined, undefined, {
    username: 'third', password: 'regular user passphrase', email: 'third@example.test', libraryIds: [1], admin: false,
  })
  assert.equal(writes(state)[1][2].permissionAdmin, false)
  assert.equal(regular.admin, false)

  const valid = { username: 'fourth', password: 'a long enough passphrase', email: 'fourth@example.test', libraryIds: [1] }
  await rejects(call('POST', undefined, undefined, { ...valid, admin: 'true' }), 400)
  await rejects(call('POST', undefined, undefined, { ...valid, admin: 1 }), 400)
  await rejects(call('POST', undefined, undefined, { ...valid, admin: true, permissions: { canUpload: true } }), 400)
  await rejects(call('POST', undefined, undefined, { ...valid, libraryIds: [], admin: false }), 400)
  assert.equal(writes(state).length, 2)

  const reader = setup(2)
  await rejects(reader.call('POST', undefined, undefined, { ...valid, admin: true }), 403)
  const demo = setup()
  demo.find(1).permissions.demoUser = true
  await rejects(demo.call('POST', undefined, undefined, { ...valid, admin: true }), 403)
  assert.equal(writes(reader.state).length + writes(demo.state).length, 0)
})

test('removes a regular account after exact confirmation and then revokes its sessions', async () => {
  const { state, call } = setup()
  const { accounts } = await call('GET')
  const reader = accounts.find((account) => account.id === 2)
  assert.deepEqual(await call('POST', 2, 'remove', { username: 'reader', revision: reader.revision }), { id: 2 })
  assert.deepEqual(writes(state), [['DELETE', 'users/2']])
  assert.deepEqual(state.revoked, [2])
  assert.equal(state.users.some((user) => user.id === 2), false)

  const sso = accounts.find((account) => account.id === 4)
  await call('POST', 4, 'remove', { username: 'sso', revision: sso.revision })
  assert.deepEqual(state.revoked, [2, 4])
})

test('refuses removal of self, admins, mismatched confirmations and stale revisions', async () => {
  const { state, call, find, client } = setup()
  const { accounts } = await call('GET')
  const byId = (id) => accounts.find((account) => account.id === id)
  const confirm = (id) => ({ username: byId(id).username, revision: byId(id).revision })
  await rejects(call('POST', 1, 'remove', confirm(1)), 409)
  await rejects(call('POST', 3, 'remove', confirm(3)), 403)
  await rejects(call('POST', 2, 'remove', { ...confirm(2), username: 'Reader' }), 400)
  await rejects(call('POST', 2, 'remove', { ...confirm(2), username: ' reader' }), 400)
  await rejects(call('POST', 2, 'remove', { ...confirm(2), username: 'partner' }), 400)
  await rejects(call('POST', 2, 'remove', { username: 'reader' }), 400)
  await rejects(call('POST', 2, 'remove', { ...confirm(2), force: true }), 400)
  await rejects(call('POST', 9, 'remove', { username: 'ghost', revision: 'x' }), 404)
  await rejects(call('DELETE', 2, 'remove', confirm(2)), 405)
  await rejects(call('GET', 2, 'remove'), 405)
  await rejects(accountsAdmin(client, 'POST', 2, 'remove', confirm(2)), 500)

  find(2).permissions.admin = true
  await rejects(call('POST', 2, 'remove', confirm(2)), 403)
  find(2).permissions.admin = false
  find(2).name = 'Renamed elsewhere'
  await rejects(call('POST', 2, 'remove', confirm(2)), 409)

  const reader = setup(2)
  await rejects(reader.call('POST', 4, 'remove', { username: 'sso', revision: 'x' }), 403)
  assert.equal(writes(state).length + writes(reader.state).length, 0)
  assert.deepEqual(state.revoked, [])
})

test('revokes sessions only after Grimmory confirms the removal', async () => {
  const declined = setup()
  const { accounts } = await declined.call('GET')
  const confirm = { username: 'reader', revision: accounts.find((account) => account.id === 2).revision }
  declined.state.deleteStatus = 400
  await rejects(declined.call('POST', 2, 'remove', confirm), 400)
  declined.state.deleteStatus = 500
  await rejects(declined.call('POST', 2, 'remove', confirm), 502)
  assert.deepEqual(declined.state.revoked, [])

  const ignored = setup()
  ignored.state.deleteKeeps = true
  await rejects(ignored.call('POST', 2, 'remove', confirm), 502)
  assert.deepEqual(ignored.state.revoked, [])
})
