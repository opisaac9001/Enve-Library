import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { encodeCompatibleMp3 } from '../lib/audio-export.mjs'
import { fetchAudioWindow, windowStartMs } from '../web/audio-window.js'
import { fixture, password } from './standalone-fixture.mjs'

function recording(path, seconds) {
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
    'sine=frequency=523:sample_rate=8000:duration=' + seconds, '-af', 'volume=enable=lt(t\\,61):volume=0',
    '-c:a', 'alac', '-movflags', 'faststart', '-f', 'ipod', path])
}

function checkAudio(path, duration) {
  const samples = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', path,
    '-map', '0:a:0', '-ar', '8000', '-ac', '1', '-f', 's16le', 'pipe:1'], { maxBuffer: 3 * 1024 * 1024 })
  const pcm = new Int16Array(samples.buffer, samples.byteOffset, samples.length / 2)
  assert.ok(Math.abs(pcm.length / 8000 - duration) < 0.05)
  const tone = pcm.findIndex(sample => Math.abs(sample) > 1000) / 8000
  assert.ok(tone >= 1 && tone < 1.13, 'Expected the first tone just after one second, got ' + tone)
}

test('a final partial MP3 section preserves the requested position and ends with the source', async t => {
  const { media } = await fixture(t)
  const source = join(media, 'sample.m4a')
  recording(source, 64.375)
  const { output } = await encodeCompatibleMp3({
    directory: media, source, demuxer: 'mp4', startMs: 60000, durationMs: 4375,
    outputLimit: 2 * 1024 ** 2, signal: AbortSignal.timeout(15000),
  })
  checkAudio(output, 4.375)
})

test('a long conversion serves a seekable section first and switches back to one range-capable track', async t => {
  const f = await fixture(t)
  const cache = join(f.data, 'compatible')
  recording(join(f.media, 'Recording.m4b'), 600)
  await f.start({ username: 'admin', password, folders: f.folders }, undefined, { compatibleAudioDirectory: cache })
  const token = await f.login('admin')
  await f.rescan(token)
  const [{ id }] = (await f.query(token)).items
  const book = 'audiobooks/' + id
  const media = await f.api(book + '/manifest', { token })
  const path = book + '/assets/' + media.assets[0].assetId + '/compatible'
  const url = f.url() + path + '/window'
  const request = (body, user = token) => fetch(url, { method: 'POST', headers: {
    Authorization: 'Bearer ' + user, 'Content-Type': 'application/json',
  }, body: JSON.stringify(body) })
  assert.ok((await f.api('enve')).features.includes('audio-window-v1'))
  assert.equal((await request({ startMs: 0 }, 'expired')).status, 401)
  for (const body of [{}, { startMs: -1 }, { startMs: 1000 }, { startMs: '0' }, { startMs: 600000 }, { startMs: 0, file: 'x' }])
    assert.equal((await request(body)).status, 400)
  assert.equal((await request({ startMs: 0 })).status, 404)
  const other = await f.api('enve/admin/libraries', { method: 'POST', token, body: { name: 'Other' }, status: 201 })
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201,
    body: { username: 'reader', email: 'reader@example.invalid', password, permissions: { canDownload: true }, libraryIds: [other.id] } })
  const restricted = await f.login('reader')
  const init = await f.api(path, { token, method: 'POST', status: 202 })
  assert.deepEqual(init, { state: 'preparing', windowMs: 120000 })
  const excerpt = async () => {
    for (let i = 0; i < 200; i++) {
      const response = await request({ startMs: 60000 })
      if (response.status !== 202) return response
      await response.body.cancel()
      await delay(20)
    }
    assert.fail('The source was not staged')
  }
  const [a, b] = await Promise.all([excerpt(), excerpt()])
  assert.equal(a.status, 200)
  assert.equal(b.status, 200)
  assert.equal(a.headers.get('content-type'), 'audio/mpeg')
  assert.match(a.headers.get('cache-control'), /no-store/)
  const bytes = Buffer.from(await a.arrayBuffer())
  assert.deepEqual(Buffer.from(await b.arrayBuffer()), bytes)
  assert.ok(bytes.length < 2 * 1024 ** 2)
  const sample = join(f.data, 'sample.mp3')
  await writeFile(sample, bytes)
  checkAudio(sample, 120)
  assert.equal((await request({ startMs: 60000 }, restricted)).status, 404)
  for (let i = 0; i < 300; ++i) {
    const res = await fetch(f.url() + path, { headers: { Authorization: 'Bearer ' + token } })
    if (res.status === 200) break
    assert.equal(res.status, 202)
    await res.body.cancel()
    await delay(100)
  }
  await f.api(path + '/window', { token, method: 'POST', status: 204, body: { startMs: 0 } })
  const range = await fetch(f.url() + path + '/content', { headers: { Authorization: 'Bearer ' + token, Range: 'bytes=10-30' } })
  assert.equal(range.status, 206)
  assert.equal((await range.arrayBuffer()).byteLength, 21)
  let cached = await readdir(cache)
  for (let i = 0; i < 100 && cached.includes('.preparing'); i++) {
    await delay(20)
    cached = await readdir(cache)
  }
  assert.equal(cached.length, 1)
  assert.match(cached[0], /^[a-f0-9]{64}\.mp3$/)
  assert.ok((await stat(join(cache, cached[0]))).size > bytes.length)
  assert.deepEqual(await f.api(book + '/manifest', { token }), media)
})

test('the browser requests the minute containing the playhead, including at the end', () => {
  assert.equal(windowStartMs(0, 180000), 0)
  assert.equal(windowStartMs(59.999, 180000), 0)
  assert.equal(windowStartMs(60, 180000), 60000)
  assert.equal(windowStartMs(180, 180000), 120000)
  assert.equal(windowStartMs(180.001, 180001), 180000)
})

test('a busy or staging section can become a complete track, and failed requests fall back', async () => {
  const controller = new AbortController()
  const delays = []
  const statuses = [202, 429, 204, 422, 200]
  const options = {
    path: '/track', startMs: 60000, signal: controller.signal,
    jsonBody: body => ({ body: JSON.stringify(body) }),
    wait: async ms => delays.push(ms),
    api: async (path, request) => {
      assert.equal(path, '/track/compatible/window')
      assert.equal(request.method, 'POST')
      assert.equal(request.signal, controller.signal)
      assert.deepEqual(JSON.parse(request.body), { startMs: 60000 })
      return new Response(null, { status: statuses.shift(), headers: { 'Content-Type': 'audio/mpeg' } })
    },
  }
  assert.deepEqual(await fetchAudioWindow(options), { full: true })
  assert.deepEqual(delays, [200, 500])
  assert.deepEqual(await fetchAudioWindow(options), { failed: true })
  assert.deepEqual(await fetchAudioWindow(options), { failed: true })
  controller.abort()
  statuses.push(200)
  await assert.rejects(fetchAudioWindow(options), { name: 'AbortError' })
})
