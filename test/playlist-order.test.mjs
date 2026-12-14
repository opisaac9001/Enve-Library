import test from 'node:test'
import assert from 'node:assert/strict'
import { playlistLimit, playlistOrder } from '../web/audio-playlist.js'

test('extended playlists use relative paths, normalized Unicode and exact document order', () => {
  const bytes = Buffer.from('\ufeff#EXTM3U\r\n#EXTINF:200,Chapter 1\r\n.\\Disc 2\\Café.MP3\r\nDisc 1/First.m4b\n')
  const names = ['Disc 1/First.m4b', 'Disc 2/Cafe\u0301.MP3']
  assert.deepEqual(playlistOrder(bytes, names), [{ index: 1, expectedDurationMs: 200000 }, { index: 0, expectedDurationMs: undefined }])
  assert.deepEqual(playlistOrder(Buffer.from('B.mp3\nA.mp3'), ['A.mp3', 'B.mp3']).map(row => row.index), [1, 0])
})

test('playlist ordering rejects unsafe paths, streams, incomplete lists and duplicate names', () => {
  for (const path of ['#EXT-X-KEY:METHOD=NONE\nA.mp3', '../A.mp3', '..\\A.mp3', '/A.mp3', 'C:\\A.mp3',
    'file:///A.mp3', 'https://example.invalid/A.mp3', 'A.mp3\nA.mp3', 'B.mp3', 'A\0.mp3', '#EXTM3U']) {
    assert.throws(() => playlistOrder(Buffer.from(path), ['A.mp3']), /playlist/i)
  }
  assert.throws(() => playlistOrder(Buffer.from('A.mp3'), ['A.mp3', 'B.mp3']), /every audio file/)
  assert.throws(() => playlistOrder(Buffer.from('é.mp3'), ['é.mp3', 'e\u0301.mp3']), /distinct/)
  assert.throws(() => playlistOrder(Buffer.from([0xff]), ['A.mp3']), /UTF-8/)
  assert.throws(() => playlistOrder(Buffer.alloc(playlistLimit + 1), []), /256 KiB/)
  const paths = Array.from({ length: 500 }, (_, i) => i + '.mp3')
  assert.equal(playlistOrder(Buffer.from(paths.join('\n')), paths).length, 500)
  assert.throws(() => playlistOrder(Buffer.from(''), [...paths, 'extra.mp3']), /500/)
})
