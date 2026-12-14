import assert from 'node:assert/strict'
import { fixture, password } from './standalone-fixture.mjs'

export async function setup(t, hls = false) {
  const f = await fixture(t)
  await f.start({ username: 'owner', password, siloClients: true, absClients: !hls, folders: f.folders }, undefined,
    { coverEncoder: 'ffmpeg', compatibleAudioDirectory: hls ? f.data + '/compatible' : undefined })
  const token = await f.login('owner')
  async function request(path, { session, body, method = body ? 'POST' : 'GET', headers, status = 200, raw } = {}) {
    const response = await fetch(new URL(path, f.url().replace('/v1/', '/v2/')), {
      method, body: JSON.stringify(body), headers: {
        'Content-Type': 'application/json',
        ...(session && { Authorization: 'Bearer ' + session.access_token, 'X-Profile-Id': session.user.id }), ...headers,
      },
    })
    assert.equal(response.status, status, path + ' returned ' + response.status)
    if (raw) return response
    return status === 204 ? undefined : response.json()
  }
  const login = username => request('auth/login', { body: { username, password } })
  const session = await login('owner')
  const get = (path, options) => request(path, { session, ...options })
  return { f, token, session, request, login, get }
}
