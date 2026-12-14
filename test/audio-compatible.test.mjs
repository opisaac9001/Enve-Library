import assert from 'node:assert/strict'
import { once, EventEmitter } from 'node:events'
import { mkdtemp, mkdir, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { compatibleAudio } from '../lib/audio-compatible.mjs'

test('compatible audio prunes cold files and removes unfinished work after the browser stops polling', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'enve-compatible-audio-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const cold = 'a'.repeat(64) + '.mp3'
  const warm = 'b'.repeat(64) + '.mp3'
  const capacity = 2 * 1024 * 1024
  for (const name of [cold, warm]) await writeFile(join(root, name), Buffer.alloc(capacity * 0.6))
  await utimes(join(root, cold), 1, 1)
  await mkdir(join(root, '.preparing'))
  await writeFile(join(root, '.preparing', 'input'), 'Interrupted process')

  const cache = compatibleAudio(root, { capacity, abandonAfter: 150 })
  assert.deepEqual(await readdir(root), [warm])
  const transfer = new EventEmitter()
  const started = once(transfer, 'started', { signal: AbortSignal.timeout(3000) })
  const abort = once(transfer, 'aborted', { signal: AbortSignal.timeout(3000) })
  const client = {
    request(path, _range, signal) {
      assert.equal(path, 'audiobooks/3/stream?bookType=AUDIOBOOK&trackIndex=2')
      transfer.emit('started')
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => {
          transfer.emit('aborted')
          reject(signal.reason)
        }, { once: true })
      })
    },
  }
  const asset = { assetId: 'asset', durationMs: 10000, sizeBytes: 1024, fileId: 4, trackIndex: 2, format: 'm4b' }
  try {
    assert.deepEqual(cache.status(client, 3, asset, true), { state: 'preparing' })
    await started
    await abort
  } finally {
    await cache.close()
  }
  assert.deepEqual(await readdir(root), [warm])
})
