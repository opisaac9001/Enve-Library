import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assembleDownloadedAudiobook, audioExports } from '../lib/audio-export.mjs'

const hasFFmpeg = ['ffmpeg', 'ffprobe'].every((tool) => spawnSync(tool, ['-version']).status === 0)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function wav(seconds, frequency, channels = 1, rate = 22050) {
  const frames = Math.round(seconds * rate)
  const data = Buffer.alloc(frames * channels * 2)
  for (let i = 0; i < frames; i++)
    for (let c = 0; c < channels; c++)
      data.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * frequency * i) / rate)), (i * channels + c) * 2)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * channels * 2, 28)
  header.writeUInt16LE(channels * 2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

function media(formats, durations, chapters = [], revision = 'rev-1') {
  let startMs = 0
  const assets = formats.map((format, trackIndex) => {
    const asset = { format, durationMs: durations[trackIndex], trackIndex, startMs }
    startMs += durations[trackIndex]
    return asset
  })
  return { assets, chapters, revision, totalDurationMs: startMs }
}

function fileClient(user, files) {
  const requests = []
  return {
    user,
    requests,
    async request(path, range, signal) {
      requests.push({ path, range, signal })
      const body = files[path]
      return body ? new Response(body) : new Response(null, { status: 403 })
    },
  }
}

function hangingClient(user) {
  const signals = []
  return {
    user,
    signals,
    request(path, range, signal) {
      signals.push(signal)
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
    },
  }
}

async function workspace(t, options) {
  const dir = await mkdtemp(join(tmpdir(), 'enve-export-'))
  const exports = await audioExports(dir, { sweepMs: 10, ...options })
  t.after(async () => {
    await exports.close()
    await rm(dir, { recursive: true, force: true })
  })
  return { dir, exports }
}

async function settle(exports, client, book, manifest, id) {
  for (let i = 0; i < 600; i++) {
    const state = await exports.status(client, book, manifest, id)
    if (state.status !== 'preparing') return state
    await sleep(50)
  }
  throw new Error('Export did not settle')
}

async function collect(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return Buffer.concat(chunks)
}

const book = { id: 42, title: 'Tides: Book/One', authors: ['Ada Lee', 'Sam Roe'] }
const path = (track) => 'audiobooks/42/stream?bookType=AUDIOBOOK&trackIndex=' + track

test('is disabled without a directory', async () => {
  const exports = await audioExports()
  assert.equal(exports.enabled, false)
  await assert.rejects(exports.start(hangingClient(1), book, media(['mp3'], [1000])), { status: 503 })
  await exports.close()
})

test('rejects unsupported, playlist and oversized manifests before staging', async (t) => {
  const { dir, exports } = await workspace(t)
  const client = hangingClient(1)
  for (const format of ['m3u8', 'm3u', 'ffconcat', 'txt', 'constructor', undefined])
    await assert.rejects(exports.start(client, book, media([format], [1000])), { status: 415 })
  await assert.rejects(exports.start(client, book, media(['mp3'], [51 * 3600000])), { status: 413 })
  await assert.rejects(exports.start(client, book, media(Array(501).fill('mp3'), Array(501).fill(1000))), {
    status: 413,
  })
  await assert.rejects(exports.start(client, book, { ...media(['mp3'], [1000]), revision: '' }), { status: 400 })
  await assert.rejects(exports.start({ ...client, user: '1' }, book, media(['mp3'], [1000])), { status: 400 })
  assert.deepEqual(await readdir(dir), [])
  assert.equal(client.signals.length, 0)
})

test('scopes jobs to user, book and revision and keeps one global job', async (t) => {
  const { dir, exports } = await workspace(t)
  const owner = hangingClient(1)
  const manifest = media(['mp3', 'mp3'], [1000, 1000])
  const job = await exports.start(owner, book, manifest)
  assert.match(job.id, /^[0-9a-f-]{36}$/)
  assert.deepEqual(job, { id: job.id, status: 'preparing', progress: 0, filename: 'Tides Book One.m4b' })
  assert.equal((await exports.start(owner, book, manifest)).id, job.id)

  const stranger = hangingClient(2)
  for (const [client, target, revision] of [
    [stranger, book, manifest],
    [owner, { ...book, id: 43 }, manifest],
    [owner, book, { ...manifest, revision: 'rev-2' }],
  ]) {
    await assert.rejects(exports.status(client, target, revision, job.id), { status: 404 })
    await assert.rejects(exports.take(client, target, revision, job.id), { status: 404 })
    await assert.rejects(exports.cancel(client, target, revision, job.id), { status: 404 })
  }
  await assert.rejects(exports.status(owner, book, manifest, '../' + job.id), { status: 404 })
  await assert.rejects(exports.start(stranger, book, manifest), { status: 429 })
  await assert.rejects(exports.take(owner, book, manifest, job.id), { status: 409 })

  const revised = { ...manifest, revision: 'rev-2' }
  const replacement = await exports.start(owner, book, revised)
  assert.notEqual(replacement.id, job.id)
  assert.equal(owner.signals[0].aborted, true)
  await assert.rejects(exports.status(owner, book, manifest, job.id), { status: 404 })
  await exports.cancel(owner, book, revised, replacement.id)
  const next = await exports.start(stranger, book, manifest)
  assert.notEqual(next.id, job.id)
  await exports.cancel(stranger, book, manifest, next.id)
  await exports.close()
  assert.deepEqual(await readdir(dir), [])
})

test('fails past the hard deadline and expires abandoned jobs', async (t) => {
  const { dir, exports } = await workspace(t, { deadlineMs: 40, idleMs: 400 })
  const client = hangingClient(1)
  const manifest = media(['mp3'], [1000])
  const job = await exports.start(client, book, manifest)
  await sleep(120)
  assert.equal(client.signals[0].aborted, true)
  const failed = await exports.status(client, book, manifest, job.id)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error, 'Export took too long')
  await sleep(30)
  assert.deepEqual(await readdir(dir), [])

  const retry = await exports.start(client, book, manifest)
  assert.notEqual(retry.id, job.id)
  await exports.cancel(client, book, manifest, retry.id)

  const idle = await workspace(t, { idleMs: 40 })
  const quiet = hangingClient(3)
  const abandoned = await idle.exports.start(quiet, book, manifest)
  await sleep(120)
  assert.equal(quiet.signals[0].aborted, true)
  await assert.rejects(idle.exports.status(quiet, book, manifest, abandoned.id), { status: 404 })
  await sleep(30)
  assert.deepEqual(await readdir(idle.dir), [])
})

test('close aborts the active job and disables the worker', async (t) => {
  const { dir, exports } = await workspace(t)
  const client = hangingClient(1)
  const manifest = media(['mp3'], [1000])
  await exports.start(client, book, manifest)
  await exports.close()
  assert.equal(client.signals[0].aborted, true)
  assert.equal(exports.enabled, false)
  assert.deepEqual(await readdir(dir), [])
  await assert.rejects(exports.start(client, book, manifest), { status: 503 })
})

test('close during job setup removes the workspace before returning', async (t) => {
  const { dir, exports } = await workspace(t)
  const client = hangingClient(1)
  const pending = assert.rejects(exports.start(client, book, media(['mp3'], [1000])), { status: 503 })
  await exports.close()
  await pending
  assert.deepEqual(await readdir(dir), [])
  assert.equal(client.signals.length, 0)
})

test('reports upstream and size failures without internal details', async (t) => {
  const { dir, exports } = await workspace(t, { maxSourceBytes: 1000 })
  const manifest = media(['wav'], [1000])
  const denied = fileClient(1, {})
  const job = await exports.start(denied, book, manifest)
  const failed = await settle(exports, denied, book, manifest, job.id)
  assert.deepEqual(failed, { ...job, status: 'failed', error: 'Media unavailable' })

  const large = fileClient(1, { [path(0)]: wav(1, 440) })
  const big = await exports.start(large, book, manifest)
  const rejected = await settle(exports, large, book, manifest, big.id)
  assert.equal(rejected.error, 'Audiobook is too large to export')
  assert.ok(!JSON.stringify(rejected).includes(dir))
  await sleep(30)
  assert.deepEqual(await readdir(dir), [])
})

test('refuses playlists and garbage disguised as audio', { skip: !hasFFmpeg }, async (t) => {
  const { dir, exports } = await workspace(t)
  const manifest = media(['mp3'], [1000])
  const client = fileClient(1, { [path(0)]: Buffer.from('#EXTM3U\n#EXTINF:1,\nhttp://127.0.0.1:9/a.mp3\n') })
  const job = await exports.start(client, book, manifest)
  const failed = await settle(exports, client, book, manifest, job.id)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error, 'Audio could not be converted')
  await sleep(30)
  assert.deepEqual(await readdir(dir), [])
})

test('packages tracks in order as one chaptered M4B with a one-shot download', { skip: !hasFFmpeg }, async (t) => {
  const { dir, exports } = await workspace(t)
  const scratch = await mkdtemp(join(tmpdir(), 'enve-export-src-'))
  t.after(() => rm(scratch, { recursive: true, force: true }))
  await writeFile(join(scratch, 'middle.wav'), wav(2, 660))
  execFileSync('ffmpeg', ['-v', 'error', '-i', join(scratch, 'middle.wav'), '-b:a', '64k', join(scratch, 'middle.mp3')])
  const files = {
    [path(0)]: wav(1, 440),
    [path(1)]: await readFile(join(scratch, 'middle.mp3')),
    [path(2)]: wav(1.5, 880),
  }
  const manifest = media(['wav', 'mp3', 'wav'], [1000, 2000, 1500], [
    { title: 'Opening', startMs: 0 },
    { title: 'Second = part; #2', startMs: 1000 },
    { title: 'Inside', startMs: 2000 },
    { title: 'Finale', startMs: 3000 },
  ])
  const owner = fileClient(1, files)
  const job = await exports.start(owner, book, manifest)
  const ready = await settle(exports, owner, book, manifest, job.id)
  assert.deepEqual(ready, { id: job.id, status: 'ready', progress: 100, filename: 'Tides Book One.m4b' })
  assert.deepEqual(
    owner.requests.map((r) => r.path),
    [path(0), path(1), path(2)],
  )
  assert.ok(owner.requests.every((r) => r.range === undefined))

  const stranger = fileClient(2, files)
  await assert.rejects(exports.take(stranger, book, manifest, job.id), { status: 404 })
  const download = await exports.take(owner, book, manifest, job.id)
  await assert.rejects(exports.take(owner, book, manifest, job.id), { status: 404 })
  await assert.rejects(exports.status(owner, book, manifest, job.id), { status: 404 })
  assert.equal(download.filename, 'Tides Book One.m4b')
  const bytes = await collect(download.stream)
  assert.equal(bytes.length, download.size)
  assert.deepEqual(await readdir(dir), [])

  const output = join(scratch, 'out.m4b')
  await writeFile(output, bytes)
  const probe = JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-show_chapters', '-show_format', '-show_streams', '-of', 'json', output]),
  )
  assert.equal(probe.streams.filter((s) => s.codec_type === 'audio').length, 1)
  const audio = probe.streams.find((s) => s.codec_type === 'audio')
  assert.equal(audio.codec_name, 'aac')
  assert.equal(audio.channels, 1)
  assert.equal(audio.sample_rate, '44100')
  assert.equal(probe.format.tags.title, 'Tides: Book/One')
  assert.equal(probe.format.tags.artist, 'Ada Lee, Sam Roe')
  assert.ok(Math.abs(Number(probe.format.duration) - 4.5) < 0.2, probe.format.duration)
  assert.deepEqual(
    probe.chapters.map((c) => c.tags.title),
    ['Opening', 'Second = part; #2', 'Inside', 'Finale'],
  )
  const starts = probe.chapters.map((c) => Number(c.start_time))
  for (const [actual, expected] of starts.map((s, i) => [s, [0, 1, 2, 3][i]]))
    assert.ok(Math.abs(actual - expected) < 0.15, starts.join())

  const next = await exports.start(stranger, book, manifest)
  await exports.cancel(stranger, book, manifest, next.id)
})

test('preserves stereo and abandons an unread download stream', { skip: !hasFFmpeg }, async (t) => {
  const { dir, exports } = await workspace(t, { streamMs: 50 })
  const manifest = media(['wav'], [1000])
  const client = fileClient(5, { [path(0)]: wav(1, 440, 2) })
  const job = await exports.start(client, book, manifest)
  assert.equal((await settle(exports, client, book, manifest, job.id)).status, 'ready')
  const download = await exports.take(client, book, manifest, job.id)
  assert.deepEqual(await readdir(dir), [])
  await assert.rejects(exports.start(fileClient(6, {}), book, manifest), { status: 429 })
  await sleep(150)
  assert.equal(download.stream.destroyed, true)
  const other = fileClient(6, {})
  const next = await exports.start(other, book, manifest)
  await exports.cancel(other, book, manifest, next.id)

  const fresh = await exports.start(client, book, manifest)
  await settle(exports, client, book, manifest, fresh.id)
  const scratch = await mkdtemp(join(tmpdir(), 'enve-export-out-'))
  t.after(() => rm(scratch, { recursive: true, force: true }))
  const output = join(scratch, 'stereo.m4b')
  await writeFile(output, await collect((await exports.take(client, book, manifest, fresh.id)).stream))
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_chapters', '-of', 'json', output]))
  assert.equal(probe.streams[0].channels, 2)
  assert.deepEqual(probe.chapters, [])
})

async function staging(t) {
  const root = await mkdtemp(join(tmpdir(), 'enve-assemble-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const stage = join(root, 'stage')
  const out = join(root, 'out')
  await mkdir(stage, { mode: 0o700 })
  await mkdir(out, { mode: 0o700 })
  return { stage, out }
}

async function tone(stage, name, { seconds, frequency, channels = 1, tags = {}, args = [], chapters }) {
  const file = join(stage, name)
  const extra = []
  if (chapters) {
    const meta = join(stage, name + '.txt')
    await writeFile(
      meta,
      ';FFMETADATA1\n' +
        chapters
          .map((c, i) => `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${c.startMs}\nEND=${chapters[i + 1]?.startMs ?? seconds * 1000}\ntitle=${c.title}\n`)
          .join(''),
    )
    extra.push('-i', meta, '-map', '0', '-map_chapters', '1')
  }
  execFileSync('ffmpeg', [
    '-v', 'error',
    '-f', 'lavfi', '-i', `sine=frequency=${frequency}:duration=${seconds}`,
    ...extra,
    '-ac', String(channels),
    ...Object.entries(tags).flatMap(([key, value]) => ['-metadata', `${key}=${value}`]),
    ...args,
    file,
  ])
  return file
}

async function staged(path, format, title) {
  return { path, format, title, sizeBytes: (await stat(path)).size }
}

function inspect(file) {
  return JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-show_chapters', '-show_format', '-show_streams', '-of', 'json', file]),
  )
}

const near = (actual, expected, tolerance = 0.15) =>
  assert.ok(Math.abs(Number(actual) - expected) < tolerance, `${actual} vs ${expected}`)

test('assembles staged tracks of mixed formats into one chaptered M4B', { skip: !hasFFmpeg }, async (t) => {
  const { stage, out } = await staging(t)
  const tags = { album: 'Harbor Lights', artist: 'Ada Lee', album_artist: 'Ada Lee' }
  const specs = [
    ['01.mp3', 'mp3', 'Prologue', { args: ['-b:a', '64k'] }],
    ['02.m4a', 'm4a', 'Chapter = One; #1', { args: ['-c:a', 'aac'] }],
    ['03.flac', 'flac', 'Chapter Two', {}],
    ['04.opus', 'opus', 'Chapter Three', { args: ['-c:a', 'libopus'] }],
    ['05.ogg', 'ogg', 'Chapter Four', { args: ['-c:a', 'flac'] }],
    ['06.aac', 'aac', 'Chapter Five', { args: ['-c:a', 'aac', '-f', 'adts'] }],
    ['07.wav', 'wav', 'Epilogue', {}],
  ]
  const tracks = []
  for (const [i, [name, format, title, extra]] of specs.entries()) {
    const file = await tone(stage, name, { seconds: 1, frequency: 300 + 100 * i, tags, ...extra })
    tracks.push(await staged(file, format, title))
  }
  const before = await Promise.all(tracks.map((track) => readFile(track.path)))

  const output = await assembleDownloadedAudiobook({ directory: out, tracks, title: 'Fallback Title' })
  assert.equal(output, join(out, 'export.m4b'))
  assert.deepEqual(await readdir(out), ['export.m4b'])
  assert.deepEqual(await Promise.all(tracks.map((track) => readFile(track.path))), before)

  const probe = inspect(output)
  const audio = probe.streams.filter((s) => s.codec_type === 'audio')
  assert.equal(audio.length, 1)
  assert.equal(audio[0].codec_name, 'aac')
  assert.equal(audio[0].channels, 1)
  assert.equal(probe.format.tags.title, 'Harbor Lights')
  assert.equal(probe.format.tags.album, 'Harbor Lights')
  assert.equal(probe.format.tags.artist, 'Ada Lee')
  assert.equal(probe.format.tags.genre, 'Audiobook')
  near(probe.format.duration, 7, 0.3)
  assert.deepEqual(
    probe.chapters.map((c) => c.tags.title),
    specs.map(([, , title]) => title),
  )
  probe.chapters.forEach((c, i) => near(c.start_time, i))
})

test('keeps embedded chapters, mixes up to stereo and falls back to the given title', { skip: !hasFFmpeg }, async (t) => {
  const { stage, out } = await staging(t)
  const first = await tone(stage, 'a.m4b', {
    seconds: 2,
    frequency: 440,
    tags: { album: 'Part One', artist: 'Ada Lee' },
    args: ['-c:a', 'aac'],
    chapters: [{ title: 'Inner A', startMs: 0 }, { title: 'Inner B', startMs: 1000 }],
  })
  const second = await tone(stage, 'b.mp3', {
    seconds: 1.5,
    frequency: 660,
    channels: 2,
    tags: { album: 'Part Two', artist: 'Ada Lee' },
  })
  const output = await assembleDownloadedAudiobook({
    directory: out,
    title: 'The Whole Book',
    tracks: [await staged(first, 'm4b', 'Disc 1'), await staged(second, 'mp3', '')],
  })
  const probe = inspect(output)
  assert.equal(probe.streams.find((s) => s.codec_type === 'audio').channels, 2)
  assert.equal(probe.format.tags.title, 'The Whole Book')
  assert.equal(probe.format.tags.artist, 'Ada Lee')
  assert.deepEqual(
    probe.chapters.map((c) => c.tags.title),
    ['Inner A', 'Inner B', 'Part 2'],
  )
  probe.chapters.forEach((c, i) => near(c.start_time, [0, 1, 2][i]))
  near(probe.format.duration, 3.5, 0.3)
})

test('rejects unsafe or inconsistent staged input before writing output', { skip: !hasFFmpeg }, async (t) => {
  const { stage, out } = await staging(t)
  const good = await staged(await tone(stage, 'good.wav', { seconds: 0.5, frequency: 440 }), 'wav', 'Good')
  const playlist = join(stage, 'list.mp3')
  await writeFile(playlist, '#EXTM3U\n#EXTINF:1,\nhttp://127.0.0.1:9/a.mp3\n')
  const link = join(stage, 'link.wav')
  await symlink(good.path, link)
  const disguised = join(stage, 'wave.mp3')
  await writeFile(disguised, await readFile(good.path))
  const rejects = (options, status) =>
    assert.rejects(assembleDownloadedAudiobook({ directory: out, title: 'Book', ...options }), { status })

  await rejects({ tracks: [] }, 422)
  await rejects({ tracks: Array(501).fill(good) }, 413)
  for (const format of ['m3u8', 'mp4', 'ffconcat', 'constructor', undefined]) await rejects({ tracks: [{ ...good, format }] }, 415)
  await rejects({ tracks: [{ ...good, path: 'stage/good.wav' }] }, 400)
  await rejects({ tracks: [{ ...good, sizeBytes: 4 * 1024 ** 3 }] }, 413)
  await rejects({ tracks: [{ ...good, sizeBytes: good.sizeBytes + 1 }] }, 422)
  await rejects({ tracks: [await staged(playlist, 'mp3', 'Playlist')] }, 422)
  await rejects({ tracks: [await staged(disguised, 'mp3', 'Disguised')] }, 422)
  await rejects({ tracks: [{ ...good, path: link }] }, 422)
  await rejects({ directory: 'out', tracks: [good] }, 400)
  await rejects({ directory: join(out, 'missing'), tracks: [good] }, 400)
  assert.deepEqual(await readdir(out), [])

  await writeFile(join(out, 'export.m4b'), 'keep')
  await rejects({ tracks: [good] }, 409)
  assert.equal(await readFile(join(out, 'export.m4b'), 'utf8'), 'keep')
})

test('abort stops assembly and removes partial output', { skip: !hasFFmpeg }, async (t) => {
  const { stage, out } = await staging(t)
  const long = await staged(await tone(stage, 'long.flac', { seconds: 600, frequency: 220, channels: 2 }), 'flac', 'Long')
  const before = new AbortController()
  before.abort()
  await assert.rejects(assembleDownloadedAudiobook({ directory: out, tracks: [long], signal: before.signal }), {
    name: 'AbortError',
  })

  const controller = new AbortController()
  const pending = assembleDownloadedAudiobook({ directory: out, tracks: [long, long], title: 'Long', signal: controller.signal })
  const queued = assembleDownloadedAudiobook({ directory: out, tracks: [long], signal: AbortSignal.timeout(50) })
  await assert.rejects(queued, { name: 'TimeoutError' })
  setTimeout(() => controller.abort(), 200)
  await assert.rejects(pending, { name: 'AbortError' })
  assert.deepEqual(await readdir(out), [])

  const short = await staged(await tone(stage, 'short.wav', { seconds: 0.5, frequency: 440 }), 'wav', 'Short')
  const output = await assembleDownloadedAudiobook({ directory: out, tracks: [short], title: 'After Abort' })
  assert.equal(inspect(output).format.tags.title, 'After Abort')
  assert.deepEqual(inspect(output).chapters.map((c) => c.tags.title), ['Short'])
})

test('single-file exports tolerate KiB rounding and invalidate jobs after chapter edits', { skip: !hasFFmpeg }, async (t) => {
  const { exports } = await workspace(t)
  const manifest = media(['wav'], [1000])
  const source = wav(1, 440)
  const client = fileClient(1, { 'audiobooks/42/stream?bookType=AUDIOBOOK': source })
  delete manifest.assets[0].trackIndex
  manifest.assets[0].sizeBytes = Math.floor(source.length / 1024) * 1024
  manifest.chapterRevision = 'first'
  const job = await exports.start(client, book, manifest)
  assert.equal((await settle(exports, client, book, manifest, job.id)).status, 'ready')
  const changed = { ...manifest, chapterRevision: 'second' }
  await assert.rejects(exports.take(client, book, changed, job.id), { status: 404 })
  const next = await exports.start(client, book, changed)
  assert.notEqual(next.id, job.id)
  await exports.cancel(client, book, changed, next.id)
  manifest.assets[0].sizeBytes -= 1024
  const bad = await exports.start(client, book, manifest)
  assert.equal((await settle(exports, client, book, manifest, bad.id)).error, 'Audiobook is too large to export')
})

test('a reviewed title overrides an album tag while retaining the artist and track order', { skip: !hasFFmpeg }, async t => {
  const { stage, out } = await staging(t)
  const tracks = []
  for (const [index, name] of ['Opening', 'Crossing'].entries()) {
    const file = join(stage, name + '.flac')
    await writeFile(file, execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i',
      'sine=frequency=' + (300 + 100 * index) + ':duration=1', '-metadata', 'album=Collected works',
      '-metadata', 'artist=Ada Lee', '-f', 'flac', 'pipe:1']))
    tracks.push(await staged(file, 'flac', name))
  }
  const output = await assembleDownloadedAudiobook({ directory: out, tracks, title: 'Across the Bay', reviewed: true })
  const { format, chapters } = inspect(output)
  assert.equal(format.tags.title, 'Across the Bay')
  assert.equal(format.tags.album, 'Across the Bay')
  assert.equal(format.tags.artist, 'Ada Lee')
  assert.deepEqual(chapters.map(c => c.tags.title), ['Opening', 'Crossing'])
})
