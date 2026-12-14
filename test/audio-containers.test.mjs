import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { audioInfo } from '../lib/local-audio.mjs'
import { checkAudioContainer } from '../lib/audio-containers.mjs'

const audio = { skip: ['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0) }

test('FLAC, Ogg, Opus, MP4 and WAV require complete audio even when the probe reports a duration', audio, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'container-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const ext of ['flac', 'opus', 'ogg', 'm4b', 'wav']) {
    const path = join(dir, 'book.' + ext)
    const options = ext === 'm4b' ? ['-movflags', '+faststart'] : ext === 'wav' ? ['-rf64', 'always'] : []
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=8', ...options, path])
    const source = await readFile(path)
    assert.ok((await audioInfo(path)).info.durationMs >= 7900)
    for (const size of [Math.floor(source.length * 0.67), source.length - 20]) {
      await writeFile(path, source.subarray(0, size))
      await assert.rejects(audioInfo(path), { code: 'incomplete_audio', status: 422 }, ext + ' truncated to ' + size)
    }
  }
})

test('streamed WAV and FLAC without declared sizes still import', audio, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'streamed-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const ext of ['wav', 'flac']) {
    const bytes = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=0.4', '-f', ext, 'pipe:1'])
    const path = join(dir, 'book.' + ext)
    await writeFile(path, bytes)
    assert.ok((await audioInfo(path)).info.durationMs >= 390)
  }
})

test('MP4 box checks handle extended sizes and leave the file position unchanged', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'box-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'book.m4a')
  const data = Buffer.alloc(32)
  data.writeUInt32BE(16)
  data.write('ftyp', 4)
  data.writeUInt32BE(1, 16)
  data.write('mdat', 20)
  data.writeBigUInt64BE(0x100000100n, 24)
  await writeFile(path, data)
  const file = await open(path)
  try {
    await assert.rejects(checkAudioContainer(file, data.length, 'mov,mp4'), { code: 'incomplete_audio' })
    assert.deepEqual(await file.readFile(), data)
    await assert.rejects(checkAudioContainer(file, data.length, 'mov', AbortSignal.abort()), { name: 'AbortError' })
  } finally {
    await file.close()
  }
})
