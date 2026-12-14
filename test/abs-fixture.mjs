import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture, password } from './standalone-fixture.mjs'

export const options = { username: 'owner', password, absClients: true }
export const audio = { skip: ['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0) }

export async function setup(t, tracks = 0) {
  const f = await fixture(t)
  const folder = join(f.media, 'Harbor')
  if (tracks) {
    await mkdir(folder)
    for (let i = 1; i <= tracks; i++) {
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=6:frequency=' + i * 300,
        '-metadata', 'album=Harbor', join(folder, i + '.mp3')])
    }
  }
  await f.start({ ...options, folders: f.folders })
  const token = await f.login('owner')
  if (tracks) await f.rescan(token)
  const id = tracks && (await f.query(token)).items[0].id
  async function call(path, { access, body, method = body ? 'POST' : 'GET', status = 200, headers = {}, raw } = {}) {
    const res = await fetch(new URL(path, f.url()), {
      method, body: JSON.stringify(body), headers: { ...headers, 'Content-Type': 'application/json',
        ...(access && { Authorization: 'Bearer ' + access }) },
    })
    assert.equal(res.status, status, path + ' returned ' + res.status + ' instead of ' + status)
    if (raw) return Buffer.from(await res.arrayBuffer())
    return res.json()
  }
  async function login(username = 'owner') {
    return (await call('/login', { body: { username, password } })).user
  }
  const { accessToken: access, refreshToken } = await login()
  const item = '/api/items/' + id
  const play = () => call(item + '/play', { access, body: {} })
  const state = () => f.api('audiobooks/' + id + '/playback-state', { token })
  return { f, id, folder, token, login, call, access, refreshToken, play, state, item }
}
