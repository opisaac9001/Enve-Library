import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fixture, password } from './standalone-fixture.mjs'

const audio = { skip: ['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0) }
const lengths = [13, 9]

async function setup(t) {
  const f = await fixture(t)
  const folder = join(f.media, 'Harbor')
  await mkdir(folder)
  for (const [i, seconds] of lengths.entries()) {
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `sine=duration=${seconds}:frequency=${(i + 1) * 300}:sample_rate=${i ? 44100 : 8000}`,
      '-metadata', 'album=Harbor', '-metadata', 'track=' + (i + 1), join(folder, i + 1 + '.mp3')])
  }
  await f.start({ username: 'owner', password, absClients: true, folders: f.folders }, undefined,
    { compatibleAudioDirectory: join(f.data, 'compatible') })
  const token = await f.login('owner')
  await f.rescan(token)
  const id = (await f.query(token)).items[0].id
  const root = new URL('/', f.url())
  async function call(path, { access, body, method = body ? 'POST' : 'GET', status = 200 } = {}) {
    const res = await fetch(new URL(path, root), {
      method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json',
        ...(access && { Authorization: 'Bearer ' + access }) },
    })
    assert.equal(res.status, status, path + ' returned ' + res.status + ' instead of ' + status)
    return res.json()
  }
  const login = async () => (await call('/login', { body: { username: 'owner', password } })).user.accessToken
  const access = await login()
  const play = body => call('/api/items/' + id + '/play', { access, body })
  const close = session => call('/api/session/' + session.id + '/close', { access, method: 'POST' })
  const state = () => f.api('audiobooks/' + id + '/playback-state', { token })
  return { f, id, root, token, access, call, login, play, close, state }
}

function get(url, access) {
  return fetch(url, { headers: access ? { Authorization: 'Bearer ' + access } : {} })
}

function playlistUrl(root, session, query) {
  const url = new URL('/hls/' + session.id + '/output.m3u8', root)
  if (query) url.searchParams.set('token', query)
  return url
}

function parse(text) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  assert.equal(lines[0], '#EXTM3U')
  assert.ok(lines.includes('#EXT-X-PLAYLIST-TYPE:VOD'), 'Expected a VOD playlist')
  assert.equal(lines.at(-1), '#EXT-X-ENDLIST')
  assert.ok(!lines.some(line => line.startsWith('#EXT-X-STREAM-INF')), 'Expected a media playlist')
  const target = Number(lines.find(line => line.startsWith('#EXT-X-TARGETDURATION:'))?.slice(22))
  assert.ok(Number.isInteger(target) && target > 0 && target <= 12, 'Unexpected target duration ' + target)
  const segments = []
  let pending
  for (const line of lines) {
    if (line.startsWith('#EXTINF:')) pending = parseFloat(line.slice(8))
    else if (!line.startsWith('#')) {
      assert.ok(pending > 0, 'Segment without a duration: ' + line)
      assert.ok(Math.round(pending) <= target, 'Segment longer than target: ' + pending)
      segments.push({ duration: pending, uri: line })
      pending = undefined
    }
  }
  return segments
}

async function segment(url, access) {
  const res = await get(url, access)
  assert.equal(res.status, 200, url.pathname)
  assert.match(res.headers.get('content-type'), /video\/mp2t/i)
  return Buffer.from(await res.arrayBuffer())
}

function probe(bytes) {
  const { format, streams } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_packets', '-show_entries',
    'format=format_name:stream=codec_type,codec_name', '-of', 'json', '-i', 'pipe:0'], { input: bytes }))
  assert.equal(format.format_name, 'mpegts')
  assert.deepEqual(streams.map(s => [s.codec_type, s.codec_name]), [['audio', 'aac']])
}

function decodedSeconds(bytes) {
  const pcm = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-f', 'mpegts', '-i', 'pipe:0',
    '-map', '0:a:0', '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1'], { input: bytes, maxBuffer: 16 * 1024 ** 2 })
  return pcm.length / 2 / 8000
}

async function stream(root, session, { access, query }) {
  const url = playlistUrl(root, session, query)
  const res = await get(url, access)
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type') ?? '', /mpegurl/i)
  const text = await res.text()
  if (!query) assert.ok(!text.includes('token='), 'Bearer playlists must not carry a token')
  const segments = parse(text)
  assert.ok(segments.length >= Math.ceil(session.duration / 12))
  const total = segments.reduce((sum, s) => sum + s.duration, 0)
  assert.ok(Math.abs(total - session.duration) < 0.5, `Playlist covers ${total}s of ${session.duration}s`)
  const urls = segments.map(s => new URL(s.uri, url))
  const chunks = []
  for (const next of urls) {
    assert.equal(next.origin, url.origin)
    assert.deepEqual(next.searchParams.getAll('token'), query ? [query] : [])
    const bytes = await segment(next, query ? undefined : access)
    assert.equal(bytes[0], 0x47, 'Expected an MPEG-TS sync byte')
    probe(bytes)
    assert.ok(decodedSeconds(bytes) > 0)
    chunks.push(bytes)
  }
  const decoded = decodedSeconds(Buffer.concat(chunks))
  assert.ok(Math.abs(decoded - session.duration) < 0.5, `Decoded ${decoded}s of ${session.duration}s`)
  return urls
}

test('play chooses direct play or one HLS track from client capabilities', audio, async t => {
  const { id, play, close } = await setup(t)
  const direct = async body => {
    const session = await play(body)
    assert.equal(session.playMethod, 0)
    assert.equal(session.audioTracks.length, lengths.length)
    for (const track of session.audioTracks) assert.ok(track.contentUrl.startsWith('/api/items/' + id + '/file/'))
    await close(session)
  }
  const transcode = async body => {
    const session = await play(body)
    assert.equal(session.playMethod, 2)
    assert.equal(session.audioTracks.length, 1)
    assert.equal(session.audioTracks[0].contentUrl, '/hls/' + session.id + '/output.m3u8')
    await close(session)
  }
  await direct({})
  await direct({ supportedMimeTypes: [] })
  await direct({ supportedMimeTypes: ['audio/mpeg'] })
  await direct({ forceDirectPlay: true, forceTranscode: true })
  await direct({ forceDirectPlay: true, supportedMimeTypes: ['audio/wav'] })
  await transcode({ forceTranscode: true })
  await transcode({ supportedMimeTypes: ['audio/wav'] })
  await transcode({ forceTranscode: true, supportedMimeTypes: ['audio/mpeg'] })
})

test('HLS playlists cover the whole multi-track book in decodable AAC segments with Bearer or query tokens', audio, async t => {
  const { root, access, play } = await setup(t)
  const session = await play({ forceTranscode: true })
  assert.ok(Math.abs(session.duration - lengths.reduce((a, b) => a + b)) < 0.5)
  await stream(root, session, { access })
  await stream(root, session, { query: access })
})

test('HLS access is denied to other sessions, invalid tokens and closed playback while sync stays global', audio, async t => {
  const { root, token, access, login, call, play, close, state } = await setup(t)
  const { audioTracks: tracks } = await play({})
  const session = await play({ supportedMimeTypes: ['audio/wav'] })
  const [first] = await stream(root, session, { access })
  const url = playlistUrl(root, session)
  const other = await login()
  const denied = async (target, auth, status) => {
    const res = await get(target, auth)
    await res.arrayBuffer()
    assert.equal(res.status, status, target.pathname + ' returned ' + res.status + ' instead of ' + status)
  }
  const withToken = (target, value) => {
    const next = new URL(target)
    next.searchParams.set('token', value)
    return next
  }
  for (const target of [url, first]) {
    const bare = new URL(target.pathname, root)
    await denied(bare, undefined, 401)
    await denied(bare, 'invalid', 401)
    await denied(bare, token, 401)
    await denied(withToken(bare, 'invalid'), undefined, 401)
    await denied(withToken(bare, token), undefined, 401)
    await denied(bare, other, 404)
    await denied(withToken(bare, other), undefined, 404)
  }

  const path = '/api/session/' + session.id
  const position = tracks[1].startOffset + 2.5
  const body = { currentTime: position, duration: session.duration, timeListened: 1 }
  await call(path + '/sync', { access, body })
  const saved = await state()
  assert.equal(saved.globalPositionMs, Math.round(position * 1000))
  assert.equal(saved.assetId, tracks[1].ino)
  assert.equal(saved.positionMs, 2500)
  assert.equal((await call(path, { access })).playMethod, 2)
  await call(path, { access: other, status: 404 })
  await call(path + '/sync', { access: other, body, status: 404 })

  await call(path + '/close', { access, body })
  for (const target of [url, first]) {
    const bare = new URL(target.pathname, root)
    await denied(bare, access, 404)
    await denied(withToken(bare, access), undefined, 404)
  }
  await call(path, { access, status: 404 })
  const reopened = await play({ forceTranscode: true })
  assert.equal(reopened.currentTime, position)
  assert.notEqual(reopened.audioTracks[0].contentUrl, session.audioTracks[0].contentUrl)
  await close(reopened)
})

test('HLS supports out-of-order range reads and keeps audio segments on the recording timeline', audio, async t => {
  const { root, play, access, f } = await setup(t)
  assert.ok((await f.api('enve')).features.includes('audiobookshelf-hls-v1'))
  const session = await play({ forceTranscode: true })
  const url = playlistUrl(root, session, access)
  const parts = parse(await (await get(url)).text())
  const last = new URL(parts.at(-1).uri, url)
  const [a, b] = await Promise.all([segment(last), segment(last)])
  assert.deepEqual(a, b)
  const response = await fetch(last, { headers: { Range: 'bytes=188-375' } })
  assert.equal(response.status, 206)
  assert.equal(response.headers.get('content-range'), 'bytes 188-375/' + a.length)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), a.subarray(188, 376))
  const head = await fetch(url, { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal((await head.arrayBuffer()).byteLength, 0)
  let expected = 0
  for (const part of parts) {
    const data = await segment(new URL(part.uri, url))
    if (part === parts[1]) {
      const pcm = execFileSync('ffmpeg', ['-v', 'error', '-f', 'mpegts', '-i', 'pipe:0',
        '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1'], { input: data })
      const crossings = Array.from({ length: 8000 }, (_, i) => pcm.readInt16LE(i * 2) <= 0 && pcm.readInt16LE(i * 2 + 2) > 0)
      assert.ok(Math.abs(crossings.filter(Boolean).length - 300) <= 3)
    }
    const { streams: [stream] } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_packets',
      '-show_entries', 'stream=start_time,nb_read_packets,sample_rate', '-of', 'json', '-i', 'pipe:0'], { input: data }))
    assert.ok(Math.abs(+stream.start_time - expected) < 0.001)
    const seconds = stream.nb_read_packets * 1024 / stream.sample_rate
    assert.ok(Math.abs(seconds - part.duration) < 0.001)
    expected += seconds
  }
  assert.ok(Math.abs(expected - session.duration) <= 1024 / 48000)
})

test('revoking library access blocks a staged recording and its playlist', audio, async t => {
  const { f, id, token, call, root } = await setup(t)
  const other = await f.api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Other' }, status: 201 })
  const user = await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1],
  } })
  const access = (await call('/login', { body: { username: 'reader', password } })).user.accessToken
  const session = await call('/api/items/' + id + '/play', { access, body: { forceTranscode: true } })
  const playlist = playlistUrl(root, session, access)
  const [first] = parse(await (await get(playlist)).text())
  const url = new URL(first.uri, playlist)
  await segment(url)
  await f.api('enve/admin/accounts/' + user.id, { token, method: 'PATCH',
    body: { revision: user.revision, libraryIds: [other.id] } })
  for (const target of [playlist, url]) {
    const res = await get(target)
    assert.ok([401, 403, 404].includes(res.status), String(res.status))
    await res.arrayBuffer()
  }
})

test('raw AAC timelines use packet time instead of the estimated bitrate', audio, async t => {
  const f = await fixture(t)
  const folder = join(f.media, 'Long Recording')
  await mkdir(folder)
  for (const i of [1, 2]) {
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=26:frequency=' + i * 300,
      '-c:a', 'aac', '-f', 'adts', join(folder, i + '.aac')])
  }
  await f.start({ username: 'owner', password, folders: f.folders })
  const token = await f.login('owner')
  await f.rescan(token)
  const { id } = (await f.query(token)).items[0]
  const manifest = await f.api('audiobooks/' + id + '/manifest', { token })
  assert.equal(manifest.assets.length, 2)
  assert.ok(Math.abs(manifest.totalDurationMs - 52000) < 100)
  assert.ok(Math.abs(manifest.assets[1].startMs - 26000) < 50)
})
