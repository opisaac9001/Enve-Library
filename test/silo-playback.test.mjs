import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { password } from './standalone-fixture.mjs'
import { setup } from './silo-client.test-helper.mjs'

const audio = { skip: ['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0) }
const context = { deliveries: { original_http: { enabled: true, supported_on_device: true, containers: ['mp3'], audio_decode_codecs: ['mp3'] } } }
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.01, actual + ' is not ' + expected)

async function audiobook(t, hls) {
  const s = await setup(t, hls)
  const { f, token, session, get } = s
  const folder = join(f.media, 'Harbor')
  await mkdir(folder)
  for (const n of [1, 2]) execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=' + (hls ? 28 : 4) + ':frequency=' + n * 300,
    '-metadata', 'album=Harbor', '-metadata', 'artist=Avery Lane', join(folder, n + '.mp3')])
  await f.rescan(token)
  const id = (await f.query(token)).items[0].id
  const files = (await get('catalog/items/audiobook:' + id)).versions.map(v => v.file_id)
  const root = 'audiobooks/' + id + '/'
  const manifest = await f.api(root + 'manifest', { token })
  const [a0, a1] = manifest.assets
  const state = async (as = token) => {
    const response = await fetch(f.url() + root + 'playback-state', { headers: { Authorization: 'Bearer ' + as } })
    if (response.status === 204) return {}
    assert.equal(response.status, 200)
    return response.json()
  }
  const put = async (asset, positionMs) => f.api(root + 'playback-state', { token, method: 'PUT', body: {
    assetId: asset.assetId, positionMs, baseRevision: (await state()).revision ?? 0, manifestRevision: manifest.revision,
    operationId: randomUUID(), capturedAt: new Date().toISOString(),
  } })
  const caps = await get('playback/capabilities')
  const start = (body = {}, { as = session, installation = caps.installation_id, ...options } = {}) => get('playback/start', {
    session: as, ...options, body: { installation_id: installation, profile_id: as.user.id, protocol_version: 3, file_id: files[0],
      playback_attempt_id: randomUUID(), progress_persistence: 'server', client_playback_context: context, ...body },
  })
  const progress = (plan, sequence, position, { as = session, installation = caps.installation_id, ...options } = {}) =>
    get('playback/' + plan.session_id + '/progress', { session: as, ...options,
      body: { installation_id: installation, sequence, position, is_paused: false } })
  const stop = (plan, body = {}, options = {}) => get('playback/' + plan.session_id, { method: 'DELETE', ...options,
    body: { installation_id: caps.installation_id, stop_id: randomUUID(), ...body } })
  const stream = (plan, headers) => fetch(new URL(plan.playback_plan.stream.url, f.url()), { headers })
  return { ...s, id, folder, files, manifest, a0, a1, state, put, caps, start, progress, stop, stream }
}

test('Silo playback starts, replays attempts, serves ranged session streams and stops idempotently', audio, async t => {
  const { caps, start, stream, stop, progress, folder, files, a0, state } = await audiobook(t)
  assert.equal(caps.state, 'available')
  assert.equal(caps.allowed, true)
  assert.deepEqual(caps.protocol_versions, [3])
  assert.ok(caps.installation_id)
  const attempt = randomUUID()
  const plan = await start({ playback_attempt_id: attempt, start_position: 1.5 })
  assert.equal(plan.outcome, 'playable')
  assert.equal(plan.protocol_version, 3)
  assert.equal(plan.playback_plan.delivery, 'original_http')
  assert.equal(plan.playback_plan.stream.protocol, 'http_progressive')
  const { timeline, source } = plan.playback_plan
  assert.equal(timeline.player_start_seconds, 1.5)
  assert.equal(timeline.source_start_seconds, 1.5)
  assert.equal(timeline.timeline_offset_seconds, 0)
  near(source.duration_seconds, a0.durationMs / 1000)
  assert.equal((await start({ playback_attempt_id: attempt, start_position: 1.5 })).session_id, plan.session_id)
  const first = await readFile(join(folder, '1.mp3'))
  const ranged = await stream(plan, { Range: 'bytes=10-99' })
  assert.equal(ranged.status, 206)
  assert.deepEqual(Buffer.from(await ranged.arrayBuffer()), first.subarray(10, 100))
  const whole = await stream(plan)
  assert.equal(whole.status, 200)
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), first)
  const other = await start({ file_id: files[1] })
  assert.notEqual(other.session_id, plan.session_id)
  assert.deepEqual(Buffer.from(await (await stream(other)).arrayBuffer()), await readFile(join(folder, '2.mp3')))
  const stopId = randomUUID()
  await stop(plan, { stop_id: stopId, sequence: 1, position: 2 })
  await stop(plan, { stop_id: stopId, sequence: 1, position: 2 })
  const saved = await state()
  assert.equal(saved.assetId, a0.assetId)
  assert.equal(saved.positionMs, 2000)
  await progress(plan, 2, 2.5, { status: 410 })
  assert.ok(!(await stream(plan)).ok)
  assert.equal((await stream(other, { Range: 'bytes=0-9' })).status, 206)
  await start({ file_id: files[0] + 'x' }, { status: 404 })
})

test('Silo progress replays samples, keeps newer native state and never saves client-only sessions', audio, async t => {
  const { start, progress, stop, stream, state, put, files, a0, a1 } = await audiobook(t)
  const plan = await start()
  const applied = await progress(plan, 2, 1.25)
  assert.equal(applied.outcome, 'applied')
  assert.deepEqual(applied.accepted, { sequence: 2, position: 1.25, is_paused: false })
  assert.equal((await state()).positionMs, 1250)
  assert.equal((await progress(plan, 2, 1.25)).outcome, 'replayed')
  const older = await progress(plan, 1, 3.5)
  assert.equal(older.outcome, 'stale_sample')
  assert.deepEqual(older.accepted, applied.accepted)
  assert.equal((await state()).positionMs, 1250)
  await put(a0, 3000)
  assert.equal((await progress(plan, 3, 1.5)).outcome, 'stale_sample')
  assert.equal((await stop(plan, { sequence: 4, position: 1.75 })).outcome, 'stale_sample')
  assert.equal((await stream(plan)).status, 404)
  const native = await state()
  assert.equal(native.positionMs, 3000)
  assert.equal(native.assetId, a0.assetId)
  const client = await start({ file_id: files[1], progress_persistence: 'client', start_position: 0.5 })
  assert.equal(client.playback_plan.timeline.player_start_seconds, 0.5)
  assert.equal((await progress(client, 1, 2)).outcome, 'applied')
  await stop(client, { sequence: 2, position: 2.5 })
  assert.deepEqual(await state(), native)
  assert.notEqual((await state()).assetId, a1.assetId)
})

test('Silo resumes native positions across tracks and applies offline batches by recency', audio, async t => {
  const { id, get, start, progress, state, put, files, manifest, a0, a1 } = await audiobook(t)
  await put(a1, 1500)
  const resumed = await start({ file_id: files[1] })
  assert.equal(resumed.playback_plan.timeline.player_start_seconds, 1.5)
  assert.equal((await progress(resumed, 1, 2.5)).outcome, 'applied')
  const saved = await state()
  assert.equal(saved.assetId, a1.assetId)
  assert.equal(saved.positionMs, 2500)
  assert.equal(saved.globalPositionMs, a1.startMs + 2500)
  const path = 'progress?library_id=audiobooks-1&status=in_progress&limit=200'
  const page = await get(path)
  assert.equal(page.page.has_more, false)
  assert.equal(page.items.length, 1)
  const [row] = page.items
  assert.equal(row.media_item_id, 'audiobook:' + id)
  near(row.position_seconds, (a1.startMs + 2500) / 1000)
  near(row.duration_seconds, manifest.totalDurationMs / 1000)
  assert.equal(row.completed, false)
  assert.ok(Date.parse(row.updated_at))
  const item = { media_item_id: 'audiobook:' + id, position_ms: a0.startMs + 800, duration_ms: manifest.totalDurationMs }
  const batch = await get('sync/progress', { body: { items: [
    { ...item, updated_at: new Date().toISOString() }, { ...item, media_item_id: 'audiobook:999999' },
  ] } })
  assert.deepEqual(batch.items.map(r => [r.media_item_id, r.status]), [[item.media_item_id, 'success'], ['audiobook:999999', 'failure']])
  const offline = await state()
  assert.equal(offline.assetId, a0.assetId)
  assert.equal(offline.positionMs, 800)
  await get('sync/progress', { body: { items: [{ ...item, position_ms: 100, updated_at: new Date(Date.now() - 3600000).toISOString() }] } })
  assert.deepEqual(await state(), offline)
  near((await get(path)).items[0].position_seconds, 0.8)
  assert.equal((await start()).playback_plan.timeline.player_start_seconds, 0.8)
  await get('progress?library_id=audiobooks-1&status=in_progress&limit=201', { status: 400 })
})

test('Silo playback sessions and progress stay isolated between accounts', audio, async t => {
  const { f, id, token, get, login, start, progress, stream, state, manifest } = await audiobook(t)
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1],
  } })
  const reader = await login('reader')
  const readerToken = await f.login('reader')
  const readerCaps = await get('playback/capabilities', { session: reader })
  const as = { as: reader, installation: readerCaps.installation_id }
  const plan = await start()
  await progress(plan, 1, 1.25)
  await progress(plan, 2, 3, { ...as, status: 404 })
  await get('playback/' + plan.session_id, { session: reader, method: 'DELETE',
    body: { installation_id: readerCaps.installation_id, stop_id: randomUUID() }, status: 404 })
  await start({ profile_id: (await get('profiles')).items[0].id }, { ...as, status: 403 })
  const path = 'progress?library_id=audiobooks-1&status=in_progress&limit=200'
  assert.deepEqual((await get(path, { session: reader })).items, [])
  const own = await start({ start_position: 0.5 }, as)
  assert.notEqual(own.session_id, plan.session_id)
  assert.equal((await progress(own, 1, 2, as)).outcome, 'applied')
  assert.equal((await stream(own, { Range: 'bytes=0-9' })).status, 206)
  const item = { media_item_id: 'audiobook:' + id, position_ms: 3200, duration_ms: manifest.totalDurationMs, updated_at: new Date().toISOString() }
  assert.equal((await get('sync/progress', { session: reader, body: { items: [item] } })).items[0].status, 'success')
  assert.equal((await state()).positionMs, 1250)
  assert.equal((await state(readerToken)).globalPositionMs, 3200)
  near((await get(path, { session: reader })).items[0].position_seconds, 3.2)
  near((await get(path)).items[0].position_seconds, 1.25)
  await get('auth/logout', { session: reader, method: 'POST' })
  await progress(own, 2, 2.5, { ...as, status: 401 })
  assert.equal((await stream(own)).status, 404)
})

test('Silo declines incompatible streams and asks clients to renew old installations', audio, async t => {
  const { start, get, files, state } = await audiobook(t)
  const rotated = await start({}, { installation: randomUUID(), status: 409 })
  assert.equal(rotated.type, 'installation_changed')
  const declined = await start({ client_playback_context: { deliveries: { original_http: {
    enabled: true, supported_on_device: true, containers: ['mp3'], audio_decode_codecs: ['flac'],
  } } } })
  assert.equal(declined.outcome, 'adaptation_unavailable')
  assert.equal(declined.session_id, undefined)
  const attempt = randomUUID()
  const plan = await start({ playback_attempt_id: attempt })
  await start({ playback_attempt_id: attempt, file_id: files[1] }, { status: 409 })
  await get(plan.playback_plan.stream.url + 'x', { status: 401 })
  assert.deepEqual(await state(), {})
})

test('Silo catalog and native listening history reflect progress, finish and reset', audio, async t => {
  const { start, progress, stop, f, token, id, manifest, get, state } = await audiobook(t)
  const filtered = field => get('catalog/query', { body: {
    library_id: 'audiobooks-1', groups: [{ rules: [{ field, op: 'is', value: true }] }],
  } })
  const plan = await start()
  await progress(plan, 1, 0.25)
  await new Promise(resolve => setTimeout(resolve, 1050))
  await stop(plan, { sequence: 2, position: 1.5 })
  const history = await f.api('books/' + id + '/sessions', { token })
  assert.equal(history.total, 1)
  assert.equal(history.items[0].durationSeconds, 1)
  assert.equal(history.items[0].source, 'Silo client')
  const detail = await get('catalog/items/audiobook:' + id)
  assert.equal(detail.user_data.position_seconds, 1.5)
  assert.deepEqual((await filtered('in_progress')).items[0].user_state, detail.user_data)
  const item = { media_item_id: 'audiobook:' + id, position_ms: manifest.totalDurationMs, duration_ms: manifest.totalDurationMs }
  await get('sync/progress', { body: { items: [item, item] }, status: 400 })
  const rounded = { ...item, duration_ms: item.duration_ms + 500, position_ms: item.duration_ms + 200 }
  assert.equal((await get('sync/progress', { body: { items: [rounded] } })).items[0].status, 'success')
  assert.equal((await state()).globalPositionMs, item.duration_ms - 1)
  assert.equal((await state()).completed, false)
  const invalid = { ...rounded, position_ms: rounded.duration_ms + 1 }
  assert.equal((await get('sync/progress', { body: { items: [invalid] } })).items[0].failure.status, 400)
  assert.equal((await get('sync/progress', { body: { items: [item] } })).items[0].status, 'success')
  assert.equal((await get('progress?status=completed')).items[0].media_item_id, item.media_item_id)
  assert.equal((await filtered('in_progress')).total, 0)
  assert.equal((await filtered('watched')).items[0].user_state.played, true)
  const before = (await state()).updatedAt
  await f.api('audiobooks/' + id + '/playback-state', { token, method: 'DELETE', status: 204 })
  await get('sync/progress', { body: { items: [{ ...item, updated_at: before }] } })
  assert.deepEqual(await state(), {})
  assert.equal((await get('progress')).items.length, 0)
  assert.equal((await filtered('watched')).total, 0)
})

test('Silo HLS delivers AAC MPEG-TS for a selected track when original HTTP is disabled and stop revokes playlist and segments', audio, async t => {
  const { f, start, progress, stop, stream, state, files, a1 } = await audiobook(t, true)
  const features = (await f.api('enve')).features
  assert.ok(features.includes('silo-audio-hls-v3'))
  assert.ok(!features.includes('audiobookshelf-hls-v1'))
  const hls = { enabled: true, supported_on_device: true, containers: ['hls'], audio_decode_codecs: ['aac'], max_channels: 2 }
  for (const excluded of [{ max_channels: 1 }, { containers: ['fmp4'] }, { audio_decode_codecs: ['opus'] }]) {
    const declined = await start({ client_playback_context: { deliveries: { hls: { ...hls, ...excluded } } } })
    assert.equal(declined.outcome, 'adaptation_unavailable')
  }
  const direct = await start({ client_playback_context: { deliveries: { ...context.deliveries, hls } } })
  assert.equal(direct.playback_plan.delivery, 'original_http')
  assert.equal((await fetch(new URL(direct.playback_plan.stream.url + '/output.m3u8', f.url()))).status, 404)
  const plan = await start({ file_id: files[1], client_playback_context: { deliveries: {
    original_http: { enabled: false, supported_on_device: true, containers: ['mp3'], audio_decode_codecs: ['mp3'] },
    hls,
  } } })
  assert.equal(plan.outcome, 'playable')
  assert.ok(plan.session_id)
  const { delivery, stream: target, effective_recipe: recipe, effective_media_file_id: effective, source } = plan.playback_plan
  assert.equal(delivery, 'server_transcode_hls')
  assert.equal(target.protocol, 'hls')
  assert.equal(effective, files[1])
  assert.equal(recipe.audio_codec, 'aac')
  assert.equal(recipe.bitrate_kbps, 128)
  assert.ok(recipe.audio_channels <= 2)
  near(source.duration_seconds, a1.durationMs / 1000)
  const headers = target.headers ?? {}
  const uris = text => text.split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#'))
  const master = await stream(plan, headers)
  assert.equal(master.status, 200)
  const masterUrl = new URL(target.url, f.url())
  const playlistUrl = new URL(uris(await master.text()).find(uri => uri.startsWith('128/')), masterUrl)
  const playlist = await (await fetch(playlistUrl)).text()
  assert.match(playlist, /^#EXTM3U/)
  assert.match(playlist, /#EXT-X-TARGETDURATION:\d+/)
  const listed = [...playlist.matchAll(/#EXTINF:([\d.]+)/g)].reduce((sum, [, seconds]) => sum + Number(seconds), 0)
  assert.ok(Math.abs(listed - a1.durationMs / 1000) < 0.5, listed + ' does not cover ' + a1.durationMs + 'ms')
  assert.equal(uris(playlist).length, 3)
  const segmentUrl = new URL(uris(playlist)[2], playlistUrl)
  assert.equal((await fetch(new URL('.', masterUrl).href.slice(0, -1))).status, 404)
  const segment = await fetch(segmentUrl, { headers })
  assert.equal(segment.status, 200)
  const bytes = Buffer.from(await segment.arrayBuffer())
  assert.equal(bytes[0], 0x47)
  const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=format_name:stream=codec_type,codec_name,channels',
    '-of', 'json', 'pipe:0'], { input: bytes })
  assert.equal(probe.status, 0, String(probe.stderr))
  const { format, streams } = JSON.parse(probe.stdout)
  assert.equal(format.format_name, 'mpegts')
  assert.deepEqual(streams.map(s => [s.codec_type, s.codec_name]), [['audio', 'aac']])
  assert.equal(streams[0].channels, 2)
  const samples = execFileSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-t', '1', '-ac', '1', '-ar', '8000',
    '-f', 's16le', 'pipe:1'], { input: bytes })
  let crossings = 0
  for (let i = 2; i < samples.length; i += 2)
    if (samples.readInt16LE(i - 2) < 0 && samples.readInt16LE(i) >= 0) crossings++
  assert.ok(Math.abs(crossings - 600) < 10, 'Expected the second track at 600 Hz, heard ' + crossings)
  const first = await fetch(new URL(uris(playlist)[0], playlistUrl), { headers: { Range: 'bytes=0-187' } })
  assert.equal(first.status, 206)
  assert.equal((await first.arrayBuffer()).byteLength, 188)
  const applied = await progress(plan, 1, 2.5)
  assert.equal(applied.outcome, 'applied')
  const saved = await state()
  assert.equal(saved.assetId, a1.assetId)
  assert.equal(saved.positionMs, 2500)
  assert.equal(saved.globalPositionMs, a1.startMs + 2500)
  await stop(plan, { sequence: 2, position: 3 })
  assert.equal((await state()).positionMs, 3000)
  assert.ok(!(await stream(plan, headers)).ok)
  assert.ok(!(await fetch(segmentUrl, { headers })).ok)
})

test('Silo HLS ladder serves aligned 64, 96 and 128 kbps renditions and logout revokes every rate', audio, async t => {
  const { f, get, start, stream, files, a1 } = await audiobook(t, true)
  const hls = { enabled: true, supported_on_device: true, containers: ['hls'], audio_decode_codecs: ['aac'], max_channels: 2 }
  const plan = await start({ file_id: files[1], client_playback_context: { deliveries: {
    original_http: { enabled: false, supported_on_device: true, containers: ['mp3'], audio_decode_codecs: ['mp3'] }, hls,
  } } })
  const { stream: target } = plan.playback_plan
  const headers = target.headers ?? {}
  const uris = text => text.split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#'))
  const masterUrl = new URL(target.url, f.url())
  assert.match(masterUrl.pathname, /\/output\.m3u8$/)
  const master = await (await stream(plan, headers)).text()
  assert.match(master, /^#EXTM3U/)
  assert.deepEqual(uris(master).toSorted(), ['128/index.m3u8', '64/index.m3u8', '96/index.m3u8'])
  const variants = await Promise.all(uris(master).map(async uri => {
    const url = new URL(uri, masterUrl)
    const response = await fetch(url, { headers })
    assert.equal(response.status, 200)
    const text = await response.text()
    return { rate: uri.split('/')[0], url, text, segments: uris(text).map(s => new URL(s, url)),
      extinf: [...text.matchAll(/#EXTINF:([\d.]+)/g)].map(([, s]) => Number(s)),
      target: /#EXT-X-TARGETDURATION:(\d+)/.exec(text)?.[1] }
  }))
  const [reference] = variants
  assert.ok(Math.abs(reference.extinf.reduce((sum, s) => sum + s, 0) - a1.durationMs / 1000) < 0.022)
  for (const v of variants) {
    assert.deepEqual(v.extinf, reference.extinf, v.rate + ' segment durations differ')
    assert.equal(v.target, reference.target)
    assert.equal(v.segments.length, reference.extinf.length)
  }
  const n = 1
  const fetched = await Promise.all(variants.map(async v => {
    const response = await fetch(v.segments[n], { headers })
    assert.equal(response.status, 200)
    const bytes = Buffer.from(await response.arrayBuffer())
    assert.equal(bytes[0], 0x47)
    const probe = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'packet=pts_time,duration_time',
      '-of', 'json', 'pipe:0'], { input: bytes })
    assert.equal(probe.status, 0, String(probe.stderr))
    const packets = JSON.parse(probe.stdout).packets.map(p => [Number(p.pts_time), Number(p.duration_time)])
    const end = packets.at(-1)[0] + packets.at(-1)[1]
    return { rate: v.rate, size: bytes.length, first: packets[0][0], end }
  }))
  const sizes = fetched.toSorted((a, b) => a.rate - b.rate).map(s => s.size)
  assert.ok(sizes[0] < sizes[1] && sizes[1] < sizes[2])
  for (const s of fetched) {
    assert.ok(Math.abs(s.end - s.first - reference.extinf[n]) < 0.001, s.rate + ' segment spans ' + (s.end - s.first))
    assert.ok(Math.abs(s.first - fetched[0].first) < 0.001, s.rate + ' segment starts at ' + s.first)
    assert.ok(Math.abs(s.end - fetched[0].end) < 0.001, s.rate + ' segment ends at ' + s.end)
  }
  const segment = reference.segments[n].href
  for (const rate of ['0', '65', '192', '128k', '-64']) {
    assert.ok(!(await fetch(new URL(rate + '/index.m3u8', masterUrl), { headers })).ok, rate + ' playlist accepted')
    assert.ok(!(await fetch(segment.replace('/' + reference.rate + '/', '/' + rate + '/'), { headers })).ok, rate + ' segment accepted')
  }
  await get('auth/logout', { method: 'POST' })
  assert.ok(!(await stream(plan, headers)).ok)
  for (const v of variants) {
    assert.ok(!(await fetch(v.url, { headers })).ok, v.rate + ' playlist survived logout')
    assert.ok(!(await fetch(v.segments[n], { headers })).ok, v.rate + ' segment survived logout')
  }
})

test('Silo caps the master playlist and restricts signed URLs to selected qualities', audio, async t => {
  const { start, stream, f } = await audiobook(t, true)
  const hls = { enabled: true, supported_on_device: true, containers: ['hls'], audio_decode_codecs: ['aac'] }
  const adaptive = { client_playback_context: { deliveries: { hls } } }
  const capped = await start({ ...adaptive, bandwidth_cap_kbps: 150 })
  const options = plan => plan.playback_plan.available_qualities.map(option => option.label)
  assert.deepEqual(options(capped), ['64k', '96k'])
  const text = await (await stream(capped)).text()
  assert.doesNotMatch(text, /128\/index/)
  const url = new URL(capped.playback_plan.stream.url, f.url())
  for (const file of ['128/index.m3u8', '128/0.ts'])
    assert.equal((await fetch(new URL(file, url))).status, 404)
  const both = { client_playback_context: { deliveries: { ...context.deliveries, hls } } }
  const pinned = await start({ ...both, quality_preference: '96k' })
  assert.deepEqual(options(pinned), ['96k'])
  assert.equal(pinned.playback_plan.effective_recipe.bitrate_kbps, 96)
  assert.deepEqual(options(await start({ ...both, quality_preference: 'original' })), ['original'])
  for (const body of [{ ...both, bandwidth_cap_kbps: 30 }, { ...adaptive, bandwidth_cap_kbps: 100 },
    { ...both, quality_preference: '128k', bandwidth_cap_kbps: 150 }]) {
    const result = await start(body)
    assert.equal(result.terminal.reason, 'bitrate_policy_unavailable')
    assert.equal(result.session_id, undefined)
  }
  await start({ ...adaptive, bandwidth_cap_kbps: -1 }, { status: 400 })
})

test('Silo player revoked from the native API loses streams and refresh while another device keeps playing', audio, async t => {
  const { f, token, request, start, stream } = await audiobook(t)
  const login = agent => request('auth/login', { body: { username: 'owner', password }, headers: { 'User-Agent': agent } })
  const play = async session => {
    const { installation_id } = await request('playback/capabilities', { session })
    return start({}, { as: session, installation: installation_id })
  }
  const kept = await login('Enve Kept/1')
  const revoked = await login('Enve Revoked/1')
  const keptPlan = await play(kept)
  const revokedPlan = await play(revoked)
  const range = { Range: 'bytes=0-9' }
  assert.equal((await stream(keptPlan, range)).status, 206)
  assert.equal((await stream(revokedPlan, range)).status, 206)
  const { sessions } = await f.api('enve/player-sessions', { token })
  const target = sessions.find(s => s.userAgent === 'Enve Revoked/1')
  assert.equal(target.protocol, 'silo')
  assert.ok(sessions.some(s => s.userAgent === 'Enve Kept/1' && s.protocol === 'silo'))
  await f.api('enve/player-sessions/' + target.id, { token, method: 'DELETE' })
  assert.equal((await stream(revokedPlan, range)).status, 404)
  assert.equal((await stream(keptPlan, range)).status, 206)
  assert.ok(!(await f.api('enve/player-sessions', { token })).sessions.some(s => s.id === target.id))
  await request('auth/refresh', { body: { refresh_token: revoked.refresh_token }, status: 401 })
})

test('Silo progress snapshots advertise full replace and return an empty complete page', async t => {
  const { get } = await setup(t)
  const caps = await get('sync/progress/capabilities')
  assert.equal(caps.allowed, true)
  assert.equal(caps.mode, 'full_replace')
  const snapshot = await get('sync/progress/snapshots', { status: 201, body: { request_id: randomUUID(), limit: 1 } })
  assert.ok(snapshot.snapshot_id)
  assert.deepEqual(snapshot.items, [])
  assert.deepEqual(snapshot.items, (await get('progress')).items)
  assert.equal(snapshot.complete, true)
  assert.ok(snapshot.completion_token)
})

test('Silo progress snapshots replay immutably, reject changed limits and cap active snapshots', audio, async t => {
  const { get, put, a0, a1 } = await audiobook(t)
  await put(a1, 1500)
  const before = (await get('progress')).items
  assert.equal(before.length, 1)
  const request = { request_id: randomUUID(), limit: 1 }
  const snapshot = await get('sync/progress/snapshots', { status: 201, body: request })
  assert.ok(snapshot.snapshot_id)
  assert.deepEqual(snapshot.items, before)
  assert.equal(snapshot.complete, true)
  assert.ok(snapshot.completion_token)
  await put(a0, 800)
  assert.notDeepEqual((await get('progress')).items, before)
  assert.deepEqual(await get('sync/progress/snapshots', { status: 201, body: request }), snapshot)
  await get('sync/progress/snapshots', { status: 409, body: { ...request, limit: 2 } })
  const second = await get('sync/progress/snapshots', { status: 201, body: { request_id: randomUUID(), limit: 1 } })
  assert.notEqual(second.snapshot_id, snapshot.snapshot_id)
  assert.deepEqual(second.items, (await get('progress')).items)
  await get('sync/progress/snapshots', { status: 429, body: { request_id: randomUUID(), limit: 1 } })
})

test('Silo snapshot continuations survive restart and reject other accounts, snapshots and removed editions', audio, async t => {
  const { f, token, get, login, put, a0, id, caps } = await audiobook(t)
  const folder = join(f.media, 'River')
  await mkdir(folder)
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=8', '-metadata', 'album=River', join(folder, '1.mp3')])
  await f.rescan(token)
  const other = (await f.query(token)).items.find(book => book.id !== id)
  await put(a0, 900)
  const item = { media_item_id: 'audiobook:' + other.id, position_ms: 2300, duration_ms: 8000 }
  await get('sync/progress', { body: { items: [item] } })
  const before = (await get('progress')).items
  assert.equal(before.length, 2)
  const path = 'sync/progress/snapshots'
  const first = await get(path, { status: 201, body: { request_id: randomUUID(), limit: 1 } })
  assert.equal(first.installation_id, caps.installation_id)
  assert.equal(first.complete, false)
  assert.equal(first.completion_token, undefined)
  assert.equal(first.item_count, 2)
  const next = '?cursor=' + encodeURIComponent(first.page.next_cursor)
  const url = path + '/' + first.snapshot_id
  await get(url, { status: 400 })
  await get(url + next + 'x', { status: 400 })
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1],
  } })
  await get(url + next, { session: await login('reader'), status: 404 })
  await put(a0, 1700)
  const second = await get(path, { status: 201, body: { request_id: randomUUID(), limit: 1 } })
  await get(path + '/' + second.snapshot_id + next, { status: 400 })
  await f.stop()
  await f.start({ siloClients: true, folders: f.folders })
  const last = await get(url + next)
  assert.deepEqual([...first.items, ...last.items], before)
  assert.equal(last.complete, true)
  assert.ok(last.completion_token)
  await get(url + '?cursor=' + last.completion_token, { status: 400 })
  await rm(join(f.media, 'Harbor'), { recursive: true })
  await f.rescan(token)
  await get(url + next, { status: 409 })
})

test('Silo snapshot retries respect grants, expiry and the request retention window', async t => {
  const { f, get, session } = await setup(t)
  const path = 'sync/progress/snapshots'
  const body = { request_id: randomUUID() }
  await get(path, { status: 403, body, headers: { 'X-Profile-Id': 'another' } })
  for (const invalid of [{}, { request_id: 'bad' }, { ...body, limit: 201 }, { ...body, limit: 0 }, { ...body, cursor: 'x' }])
    await get(path, { status: 400, body: invalid })
  const response = await get(path, { status: 201, body, raw: true })
  const first = await response.json()
  assert.equal(first.profile_id, String(session.user.id))
  assert.equal(response.headers.get('location'), '/api/v2/' + path + '/' + first.snapshot_id)
  assert.match(response.headers.get('cache-control'), /no-store/)
  const db = new DatabaseSync(join(f.data, 'native.sqlite'))
  t.after(() => db.close())
  db.exec("UPDATE silo_snapshots SET libraries='[9999]'")
  await get(path, { status: 409, body })
  db.exec('UPDATE silo_snapshots SET expires=0')
  await get(path, { status: 409, body })
  assert.equal(db.prepare('SELECT count(*) AS n FROM silo_snapshot_pages').get().n, 0)
  db.exec('UPDATE silo_snapshots SET captured=0')
  const replacement = await get(path, { status: 201, body })
  assert.notEqual(replacement.snapshot_id, first.snapshot_id)
  await get(path + '/' + first.snapshot_id, { status: 404 })
})

const tone = (folder, name, seconds, hz) => execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=duration=' + seconds + ':frequency=' + hz,
  '-metadata', 'album=Harbor', '-metadata', 'artist=Avery Lane', join(folder, name)])

test('Silo keeps exact track positions when a scanned audiobook folder only grows', audio, async t => {
  const { f, token, id, folder, manifest, a0, a1, state, put, get, start } = await audiobook(t)
  await put(a1, 1500)
  const before = await state()
  tone(folder, '3.mp3', 4, 900)
  await f.rescan(token)
  const { items } = await f.query(token)
  assert.equal(items.length, 1)
  assert.equal(items[0].id, id)
  const root = 'audiobooks/' + id + '/'
  const grown = await f.api(root + 'manifest', { token })
  assert.notEqual(grown.revision, manifest.revision)
  assert.equal(grown.assets.length, 3)
  assert.deepEqual(grown.assets.slice(0, 2).map(a => [a.startMs, a.durationMs]),
    [a0, a1].map(a => [a.startMs, a.durationMs]))
  const carried = await state()
  assert.equal(carried.assetId, grown.assets[1].assetId)
  assert.equal(carried.positionMs, 1500)
  assert.equal(carried.globalPositionMs, a1.startMs + 1500)
  assert.equal(carried.revision, before.revision + 1)
  assert.equal(carried.updatedAt, before.updatedAt)
  assert.equal(carried.capturedAt, before.capturedAt)
  assert.equal(carried.totalDurationMs, grown.totalDurationMs)
  near(carried.percentage, carried.globalPositionMs * 100 / grown.totalDurationMs)
  assert.equal(carried.manifestRevision, grown.revision)
  const files = (await get('catalog/items/audiobook:' + id)).versions.map(v => v.file_id)
  assert.equal(files.length, 3)
  const resumed = await start({ file_id: files[1] })
  assert.equal(resumed.playback_plan.timeline.player_start_seconds, 1.5)
  const path = 'progress?library_id=audiobooks-1&status=in_progress&limit=200'
  near((await get(path)).items[0].position_seconds, (a1.startMs + 1500) / 1000)
  await f.api(root + 'playback-state', { token, method: 'PUT', status: 412, body: {
    assetId: a1.assetId, positionMs: 3000, baseRevision: carried.revision, manifestRevision: manifest.revision,
    operationId: randomUUID(), capturedAt: new Date().toISOString(),
  } })
  assert.deepEqual(await state(), carried)
  await f.stop()
  await f.start({ siloClients: true, folders: f.folders })
  assert.equal((await f.api(root + 'manifest', { token })).revision, grown.revision)
  assert.deepEqual(await state(), carried)
  assert.equal((await start({ file_id: files[1] })).playback_plan.timeline.player_start_seconds, 1.5)
  near((await get(path)).items[0].position_seconds, (a1.startMs + 1500) / 1000)
})


test('Silo keeps a rewritten recording separate when a new track arrives', audio, async t => {
  const { f, token, id, folder, a1, put, get } = await audiobook(t)
  await put(a1, 1500)
  tone(folder, '1.mp3', 4, 450)
  tone(folder, '3.mp3', 4, 900)
  await f.rescan(token)
  const { items } = await f.query(token)
  assert.equal(items.length, 1)
  assert.notEqual(items[0].id, id)
  await f.api('audiobooks/' + items[0].id + '/playback-state', { token, status: 204 })
  assert.deepEqual((await get('progress')).items, [])
})

test('appending an audio track keeps chapter edits, private marks, resets and a finished listener at the new track', audio, async t => {
  const { f, folder, id, manifest, a1, token, state, put, get } = await audiobook(t)
  const root = 'audiobooks/' + id + '/'
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1],
  } })
  const reader = await f.login('reader')
  await f.api(root + 'playback-state', { token: reader, method: 'DELETE', status: 204 })
  const reset = async () => {
    const res = await fetch(f.url() + root + 'playback-state', { headers: { Authorization: 'Bearer ' + reader } })
    assert.equal(res.status, 204)
    return res.headers.get('x-enve-playback-reset-at')
  }
  const resetAt = await reset()
  assert.ok(resetAt)
  const chapters = [{ title: 'Opening', startMs: 0 }, { title: 'Arrival', startMs: 3100 }]
  await f.api(root + 'chapters', { token, method: 'PUT', body: { chapterRevision: manifest.chapterRevision, chapters } })
  await f.api(root + 'bookmarks', { token, method: 'POST', body: { clientId: 'ship', title: 'Wake', positionMs: 2010 } })
  const marks = await f.api(root + 'bookmarks', { token })
  await put(a1, a1.durationMs)
  assert.equal((await state()).completed, true)
  const request = { request_id: randomUUID() }
  await get('sync/progress/snapshots', { body: request, status: 201 })
  tone(folder, '3.mp3', 4, 950)
  await f.rescan(token)
  const next = await f.api(root + 'manifest', { token })
  const carried = await state()
  assert.equal(carried.completed, false)
  assert.equal(carried.assetId, next.assets[2].assetId)
  assert.equal(carried.positionMs, 0)
  assert.equal(carried.globalPositionMs, manifest.totalDurationMs)
  assert.equal(await reset(), resetAt)
  assert.deepEqual(await f.api(root + 'bookmarks', { token }), marks)
  assert.deepEqual(await f.api(root + 'bookmarks', { token: reader }), [])
  assert.ok(next.chaptersEdited)
  assert.deepEqual(next.chapters.slice(0, 2), chapters)
  assert.equal(next.chapters[2].startMs, manifest.totalDurationMs)
  await get('sync/progress/snapshots', { body: request, status: 409 })
  await f.rescan(token)
  assert.deepEqual(await state(), carried)
  await rm(join(folder, '3.mp3'))
  await f.rescan(token)
  assert.deepEqual(await state(), carried)
})

test('a single scanned track can grow into an album without losing Audiobookshelf visibility or progress', audio, async t => {
  const { f, token } = await setup(t)
  const folder = join(f.media, 'Harbor')
  await mkdir(folder)
  tone(folder, '1.mp3', 4, 300)
  await f.rescan(token)
  const [{ id }] = (await f.query(token)).items
  const root = 'audiobooks/' + id + '/'
  const first = await f.api(root + 'manifest', { token })
  await f.api(root + 'playback-state', { token, method: 'PUT', body: {
    assetId: first.assets[0].assetId, positionMs: 2222, baseRevision: 0, operationId: randomUUID(),
    manifestRevision: first.revision, capturedAt: new Date().toISOString(),
  } })
  const auth = await fetch(new URL('/login', f.url()), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'owner', password }),
  })
  const headers = { Authorization: 'Bearer ' + (await auth.json()).user.accessToken }
  const progress = new URL('/api/me/progress/' + id, f.url())
  const hide = await fetch(progress.href + '/remove-from-continue-listening', { headers })
  assert.equal(hide.status, 200)
  await hide.body.cancel()
  tone(folder, '2.mp3', 4, 600)
  const scan = await f.rescan(token)
  assert.deepEqual([scan.matched, scan.added, scan.missing, scan.errors], [1, 0, 0, 0])
  const current = await f.api(root + 'manifest', { token })
  assert.equal(current.assets.length, 2)
  const saved = await (await fetch(progress, { headers })).json()
  near(saved.currentTime, 2.222)
  near(saved.duration, current.totalDurationMs / 1000)
  assert.equal(saved.hideFromContinueListening, true)
  const refreshed = await f.api(root + 'playback-state', { token })
  assert.equal(refreshed.assetId, current.assets[0].assetId)
  assert.equal(refreshed.positionMs, 2222)
})

test('inserting a track in the middle of a playlist creates a separate edition', audio, async t => {
  const { f, token, id, folder, a1, put, get } = await audiobook(t)
  await put(a1, 1800)
  tone(folder, '3.mp3', 4, 900)
  await writeFile(join(folder, 'order.m3u'), '1.mp3\n3.mp3\n2.mp3\n')
  const scan = await f.rescan(token)
  assert.deepEqual([scan.added, scan.missing, scan.errors], [1, 1, 0])
  const [other] = (await f.query(token)).items
  assert.notEqual(other.id, id)
  assert.deepEqual((await get('progress')).items, [])
})
