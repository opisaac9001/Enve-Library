import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { fixture, password } from './standalone-fixture.mjs'

const accounts = 'enve/admin/accounts'
const invitations = accounts + '/invitations'

test('first administrator setup requires the current host code, closes atomically and stays closed on restart', async t => {
  const { api, data, login, start, stop, url } = await fixture(t)
  const path = join(data, '.enve-setup-code')
  const setup = { setupDirectory: data }
  await start(setup)
  const old = (await readFile(path, 'utf8')).trim()
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  assert.equal((await api('enve')).setupRequired, true)
  await stop()
  await start(setup)
  const code = (await readFile(path, 'utf8')).trim()
  assert.notEqual(old, code)
  assert.equal(JSON.stringify(await api('enve')).includes(code), false)
  const body = { code, username: 'first', password }
  await api('auth/setup', { method: 'POST', body: { ...body, code: old }, status: 403 })
  await api('auth/setup', { method: 'POST', body: { ...body, password: 'short' }, status: 400 })
  const results = await Promise.all(['first', 'second'].map(username =>
    fetch(url() + 'auth/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, username }) })))
  assert.deepEqual(results.map(item => item.status).sort(), [201, 409])
  const created = results.find(item => item.status === 201)
  assert.ok(created.headers.get('set-cookie'))
  const { user } = await created.json()
  await assert.rejects(readFile(path), { code: 'ENOENT' })
  await stop()
  await start(setup)
  assert.equal((await api('enve')).setupRequired, false)
  await api('auth/setup', { method: 'POST', body, status: 409 })
  const token = await login(user.username)
  const directory = await api(accounts, { token })
  assert.deepEqual(directory.accounts.map(item => item.admin), [true])
})

test('reader invitations are single use, survive restart and carry only the selected library and download grant', async t => {
  const { api, start, stop, login } = await fixture(t)
  const initial = { username: 'admin', password }
  await start(initial)
  const token = await login('admin')
  const library = await api('enve/admin/libraries', { method: 'POST', token, body: { name: 'Comics' }, status: 201 })
  const details = { label: 'Guest', libraryIds: [library.id] }
  await api(invitations, { token, method: 'POST', body: { ...details, admin: true }, status: 400 })
  const { code } = await api(invitations, { token, method: 'POST', body: details, status: 201 })
  const shown = await api(accounts, { token })
  assert.equal(shown.invitations.length, 1)
  assert.equal(JSON.stringify(shown).includes(code), false)
  await stop()
  await start({})
  const body = { code, password, username: 'guest', email: 'guest@example.invalid' }
  const join = (fields, status) => api('auth/join', { method: 'POST', body: { ...body, ...fields }, status })
  await join({ username: 'admin' }, 409)
  await join({ libraryIds: [1] }, 400)
  await join({}, 201)
  await join({}, 403)
  const reader = await login('guest')
  assert.deepEqual((await api('libraries', { token: reader })).map(row => row.id), [library.id])
  await api(invitations, { method: 'POST', token: reader, body: details, status: 403 })
  const directory = await api(accounts, { token: await login('admin') })
  assert.equal(directory.invitations.length, 0)
  const grant = directory.accounts.find(item => item.username === 'guest')
  assert.equal(grant.admin, false)
  assert.deepEqual(Object.keys(grant.permissions).filter(key => grant.permissions[key]), ['canDownload'])
})

test('revoked and expired reader invitations cannot create accounts', async t => {
  const { api, data, start, login } = await fixture(t)
  await start({ username: 'admin', password })
  const token = await login('admin')
  const create = () => api(invitations, { token, method: 'POST', status: 201, body: { label: 'Reader', libraryIds: [1] } })
  const revoked = await create()
  const expired = await create()
  await api(invitations + '/' + revoked.id + '/revoke', { token, method: 'POST', body: {} })
  const db = new DatabaseSync(join(data, 'native.sqlite'))
  try {
    db.prepare('UPDATE local_invitations SET expires=0 WHERE id=?').run(expired.id)
  } finally {
    db.close()
  }
  for (const { code } of [revoked, expired])
    await api('auth/join', { method: 'POST', status: 403, body: { code, username: 'reader', password, email: 'reader@example.invalid' } })
  assert.deepEqual((await api(accounts, { token })).invitations, [])
})
