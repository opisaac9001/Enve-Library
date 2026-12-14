import assert from 'node:assert/strict'
import { test } from 'node:test'
import { taggedTracks } from '../lib/tagged-tracks.mjs'

const entry = (trackNumber, extra = {}) => ({ album: 'The Long Road', authors: ['Ada Byrne'], trackNumber, ...extra })
const order = result => result.map(({ index, disc, track }) => [index, disc, track])
const incomplete = { status: 422, code: 'incomplete_audio' }

test('orders a single disc by track tags with normalized albums and compatible authors', () => {
  const entries = [entry(3), entry(1, { album: '  the LONG  road ', authors: [] }), entry(2, { authors: ['ada byrne', 'Cal Reyes'] })]
  assert.deepEqual(order(taggedTracks(entries)), [[1, 1, 1], [2, 1, 2], [0, 1, 3]])
  assert.deepEqual(order(taggedTracks([entry(1), entry(0)])), [[1, 1, 0], [0, 1, 1]])
  assert.deepEqual(order(taggedTracks([entry(2, { discNumber: 1 }), entry(1)])), [[1, 1, 1], [0, 1, 2]])
})

test('accepts restarted and continuous disc numbering with per-disc or whole-album totals', () => {
  const restarted = [entry(2, { folderDisc: 2, trackTotal: 2 }), entry(1, { folderDisc: 1, discNumber: 1, trackTotal: 2 }),
    entry(1, { folderDisc: 2, discTotal: 2 }), entry(2, { folderDisc: 1, trackTotal: 4 })]
  assert.deepEqual(order(taggedTracks(restarted)), [[1, 1, 1], [3, 1, 2], [2, 2, 1], [0, 2, 2]])
  const continuous = [entry(3, { discNumber: 2, trackTotal: 4 }), entry(1, { discNumber: 1 }),
    entry(4, { discNumber: 2, trackTotal: 2 }), entry(2, { discNumber: 1, discTotal: 2 })]
  assert.deepEqual(order(taggedTracks(continuous)), [[1, 1, 1], [3, 1, 2], [0, 2, 3], [2, 2, 4]])
  const singles = [entry(1, { discNumber: 2, trackTotal: 1 }), entry(1, { discNumber: 1, trackTotal: 1 })]
  assert.deepEqual(order(taggedTracks(singles)), [[1, 1, 1], [0, 2, 1]])
})

test('keeps previous behavior when the group is not confidently one album', () => {
  const cases = [
    [entry(1)],
    Array.from({ length: 501 }, (_, i) => entry(i + 1)),
    [entry(1, { album: '' }), entry(2, { album: '' })],
    [entry(1, { album: undefined }), entry(2)],
    [entry(1), entry(2, { album: 'Another Road' })],
    [entry(1), entry(2, { authors: ['Someone Else'] })],
    [entry(1), entry(undefined)],
    [entry(1, { trackTotal: 1 }), entry(1, { trackTotal: 1 })],
    [entry(1), entry(1), entry(2)],
    [entry(1, { folderDisc: 1, discNumber: 2 }), entry(2, { folderDisc: 1 })],
    [entry(1, { folderDisc: 1 }), entry(2)],
    [entry(1, { discNumber: 2 }), entry(2)],
    [entry(1, { discNumber: 1 }), entry(2, { discNumber: 1 }), entry(3, { discNumber: 1 }), entry(2, { discNumber: 2 })],
    [entry(1, { discNumber: 1, discTotal: 1 }), entry(1, { discNumber: 2 })],
    [entry(1, { trackTotal: 1 }), entry(2), entry(3)],
  ]
  for (const entries of cases) assert.equal(taggedTracks(entries), null)
})

test('holds incomplete albums for rescan', () => {
  const cases = [
    [entry(1), entry(3)],
    [entry(2), entry(3)],
    [entry(1, { trackTotal: 3 }), entry(2)],
    [entry(1, { discNumber: 1 }), entry(1, { discNumber: 3 })],
    [entry(1, { folderDisc: 2 }), entry(2, { folderDisc: 2 })],
    [entry(1, { discNumber: 1, discTotal: 3 }), entry(1, { discNumber: 2 })],
    [entry(1, { discNumber: 1 }), entry(2, { discNumber: 1 }), entry(4, { discNumber: 2 })],
    [entry(1, { folderDisc: 1 }), entry(1, { folderDisc: 2 }), entry(3, { folderDisc: 2 })],
  ]
  for (const entries of cases) assert.throws(() => taggedTracks(entries), incomplete)
})
