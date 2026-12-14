import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fixture, password } from './standalone-fixture.mjs'

const audio = { skip: ['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0) }
const lengths = [13, 9]
const total = lengths.reduce((a, b) => a + b)

async function setup(t) {
  const f = await fixture(t)
  const folder = join(f.media, 'Harbor')
  await mkdir(folder)
  for (const [i, seconds] of lengths.entries()) {
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `sine=duration=${seconds}:frequency=${(i + 1) * 300}:sample_rate=${i ? 44100 : 8000}`,
      '-metadata', 'album=Harbor', '-metadata', 'track=' + (i + 1), join(folder, i + 1 + '.mp3')])
  }
  await f.start({ username: 'owner', password, folders: f.folders }, undefined,
    { compatibleAudioDirectory: join(f.data, 'compatible') })
  const token = await f.login('owner')
  await f.rescan(token)
  const id = (await f.query(token)).items[0].id
  const root = new URL('/', f.url())
  const manifest = await f.api('audiobooks/' + id + '/manifest', { token })
  const master = new URL(manifest.hlsUrl, root)
  return { f, id, root, token, manifest, master }
}

async function get(url, token, headers = {}) {
  return fetch(url, { headers: { ...headers, ...(token && { Authorization: 'Bearer ' + token }) } })
}

async function status(url, token, expected) {
  const res = await get(url, token)
  await res.arrayBuffer()
  const list = [expected].flat()
  assert.ok(list.includes(res.status), url.pathname + ' returned ' + res.status + ' instead of ' + list.join('/'))
}

async function text(url, token) {
  const res = await get(url, token)
  assert.equal(res.status, 200, url.pathname)
  assert.match(res.headers.get('content-type') ?? '', /mpegurl/i)
  const body = await res.text()
  assert.ok(!body.includes('token='), 'Bearer playlists must not carry a token')
  return body
}

async function variants(master, token) {
  const lines = (await text(master, token)).split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  assert.equal(lines[0], '#EXTM3U')
  const uris = lines.filter(line => !line.startsWith('#'))
  assert.deepEqual(uris, ['64/index.m3u8', '96/index.m3u8', '128/index.m3u8'])
  return uris.map(uri => new URL(uri, master))
}

async function segments(playlist, token) {
  const lines = (await text(playlist, token)).split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  assert.equal(lines[0], '#EXTM3U')
  assert.ok(lines.includes('#EXT-X-PLAYLIST-TYPE:VOD'))
  assert.equal(lines.at(-1), '#EXT-X-ENDLIST')
  return lines.filter(line => !line.startsWith('#')).map(line => ({ url: new URL(line, playlist) }))
}

async function segment(url, token) {
  const res = await get(url, token)
  assert.equal(res.status, 200, url.pathname)
  assert.match(res.headers.get('content-type') ?? '', /video\/mp2t/i)
  const bytes = Buffer.from(await res.arrayBuffer())
  assert.equal(bytes[0], 0x47, 'Expected an MPEG-TS sync byte')
  return bytes
}

function pcm(bytes) {
  return execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-f', 'mpegts', '-i', 'pipe:0',
    '-map', '0:a:0', '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1'], { input: bytes, maxBuffer: 16 * 1024 ** 2 })
}

function crossings(samples, second) {
  let count = 0
  for (let i = second * 8000; i < (second + 1) * 8000 - 1; i++)
    if (samples.readInt16LE(i * 2) <= 0 && samples.readInt16LE(i * 2 + 2) > 0) count++
  return count
}

test('native adaptive HLS covers the whole multi-track book in decodable AAC variants', audio, async t => {
  const { f, id, token, manifest, master } = await setup(t)
  assert.ok((await f.api('enve', { token })).features.includes('audio-adaptive-v1'))
  assert.match(manifest.hlsUrl, new RegExp('^/api/v1/audiobooks/' + id + '/hls/[0-9a-f]{64}/master\\.m3u8$'))
  for (const playlist of await variants(master, token)) {
    const chunks = []
    for (const part of await segments(playlist, token)) {
      const bytes = await segment(part.url, token)
      const segmentPath = join(f.data, 'probe.ts')
      await writeFile(segmentPath, bytes)
      const { format, streams } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries',
        'format=format_name:stream=codec_type,codec_name', '-of', 'json', '-i', segmentPath]))
      assert.equal(format.format_name, 'mpegts')
      assert.deepEqual(streams.map(s => [s.codec_type, s.codec_name]), [['audio', 'aac']])
      chunks.push(bytes)
    }
    const samples = pcm(Buffer.concat(chunks))
    assert.ok(Math.abs(samples.length / 2 / 8000 - total) < 0.5, playlist.pathname + ' decoded the wrong length')
    assert.ok(Math.abs(crossings(samples, 5) - 300) <= 3, 'First track tone missing in ' + playlist.pathname)
    assert.ok(Math.abs(crossings(samples, lengths[0] + 3) - 600) <= 3, 'Second track tone missing in ' + playlist.pathname)
  }
})

test('native HLS rejects missing credentials, stale revisions, other libraries and signed-out sessions', audio, async t => {
  const { f, id, root, token, master } = await setup(t)
  const [playlist] = await variants(master, token)
  const [first] = await segments(playlist, token)
  await segment(first.url, token)
  const targets = [master, playlist, first.url]

  for (const target of targets) {
    await status(target, undefined, 401)
    await status(target, 'invalid', 401)
  }

  const revision = master.pathname.split('/').at(-2)
  const stale = '0'.repeat(64)
  for (const target of targets) await status(new URL(target.pathname.replace('/' + revision + '/', '/' + stale + '/'), root), token, 409)

  const other = await f.api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Other' }, status: 201 })
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [other.id],
  } })
  const reader = await f.login('reader')
  await f.api('audiobooks/' + id + '/manifest', { token: reader, status: 404 })
  for (const target of targets) await status(target, reader, [403, 404])

  const session = await f.api('auth/login', { method: 'POST', body: { username: 'owner', password, clientKind: 'native' } })
  await segment(first.url, session.accessToken)
  await f.api('auth/logout', { token: session.accessToken, method: 'POST', body: { refreshToken: session.refreshToken } })
  for (const target of targets) await status(target, session.accessToken, 401)
  await segment(first.url, token)
})

test('native HLS segments honour byte ranges and stay identical across concurrent reads', audio, async t => {
  const { token, master } = await setup(t)
  const [playlist] = await variants(master, token)
  const parts = await segments(playlist, token)
  const last = parts.at(-1).url
  const [a, b] = await Promise.all([segment(last, token), segment(last, token)])
  assert.deepEqual(a, b)
  const ranged = await get(last, token, { Range: 'bytes=188-375' })
  assert.equal(ranged.status, 206)
  assert.equal(ranged.headers.get('content-range'), 'bytes 188-375/' + a.length)
  assert.deepEqual(Buffer.from(await ranged.arrayBuffer()), a.subarray(188, 376))
  const tail = await get(last, token, { Range: 'bytes=-188' })
  assert.equal(tail.status, 206)
  assert.deepEqual(Buffer.from(await tail.arrayBuffer()), a.subarray(a.length - 188))
  const outside = await get(last, token, { Range: 'bytes=' + a.length + '-' })
  assert.equal(outside.status, 416)
  await outside.arrayBuffer()
  assert.ok(pcm(a).length > 0)
})
