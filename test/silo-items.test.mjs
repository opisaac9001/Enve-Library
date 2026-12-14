import test from 'node:test'
import assert from 'node:assert/strict'
import { siloDetail } from '../lib/silo-items.mjs'

test('Silo splits chapters at track boundaries and invalidates downloads after replacement', () => {
  const row = { id: 2, type: 'AUDIOBOOK', metadata: '{"title":"Sea"}', added: '2026-12-01', hash: 'first' }
  const book = { id: 2, files: [{ folder: true }], authors: [], narrators: [] }
  const media = {
    revision: 'first', totalDurationMs: 9000,
    assets: [0, 1].map(sequence => ({
      sequence, assetId: 'track-' + sequence, startMs: sequence * 4500, format: 'mp3', sizeBytes: 50000, durationMs: 4500,
    })),
    chapters: [{ title: 'One', startMs: 0 }, { title: 'Two', startMs: 3500 }, { title: 'Three', startMs: 6000 }],
  }
  const { versions, playback_variants } = siloDetail(row, book, media)
  assert.deepEqual(versions.map(v => v.chapters), [
    [{ index: 0, title: 'One', start_seconds: 0, end_seconds: 3.5 }, { index: 1, title: 'Two', start_seconds: 3.5, end_seconds: 4.5 }],
    [{ index: 0, title: 'Two', start_seconds: 0, end_seconds: 1.5 }, { index: 1, title: 'Three', start_seconds: 1.5, end_seconds: 4.5 }],
  ])
  assert.deepEqual(playback_variants[0].parts.map(part => part.default_file_id), versions.map(v => v.file_id))
  assert.notEqual(versions[0].file_id, versions[1].file_id)
  assert.notEqual(versions[0].file_id, siloDetail({ ...row, hash: 'second' }, book, media).versions[0].file_id)
})
