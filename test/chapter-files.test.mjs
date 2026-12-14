import assert from 'node:assert/strict'
import test from 'node:test'
import { chapterFileJson, parseChapterFile } from '../web/chapter-files.js'

const totalMs = 120000
const secret = 'private-token-7f3a'
const abs = (chapters, extra = {}) => JSON.stringify({ title: 'Island', description: secret, ...extra, chapters })
const rejects = (text, total = totalMs) => {
  let error
  assert.throws(() => parseChapterFile(text, total), (e) => (error = e) instanceof Error)
  assert.ok(!error.message.includes(secret))
}
const cue = (...tracks) => ['TITLE "Island"', 'FILE "island.m4b" MP3', ...tracks].join('\n')

test('parses ABS metadata and raw arrays into ms chapters without extras', () => {
  const list = [{ id: 0, start: 0, end: 30, title: 'Opening' }, { id: 1, start: 30, end: 120, title: 'Close' }]
  const expected = [{ title: 'Opening', startMs: 0 }, { title: 'Close', startMs: 30000 }]
  for (const text of [abs(list, { token: secret }), JSON.stringify(list)]) {
    const parsed = parseChapterFile(text, totalMs)
    assert.deepEqual(Object.keys(parsed).sort(), ['chapters', 'format', 'runtimeMs'])
    assert.deepEqual(parsed.chapters, expected)
    assert.equal(parsed.runtimeMs, 120000)
    assert.equal(typeof parsed.format, 'string')
    assert.ok(!JSON.stringify(parsed).includes(secret))
  }
  assert.equal(parseChapterFile(JSON.stringify([{ start: 0, title: 'Only' }]), totalMs).runtimeMs, null)
})

test('parsing and export stay local', () => {
  const original = globalThis.fetch, calls = []
  globalThis.fetch = (...args) => { calls.push(args); throw new Error('network') }
  try {
    const parsed = parseChapterFile(abs([{ start: 0, end: 120, title: secret }]), totalMs)
    chapterFileJson(parsed.chapters, totalMs)
  } finally { globalThis.fetch = original }
  assert.equal(calls.length, 0)
})

test('surfaces duration mismatch without rescaling', () => {
  const parsed = parseChapterFile(abs([{ start: 0, end: 50, title: 'A' }, { start: 50, end: 150, title: 'B' }]), 200000)
  assert.equal(parsed.runtimeMs, 150000)
  assert.deepEqual(parsed.chapters.map((c) => c.startMs), [0, 50000])
})

test('rounds subsecond starts to integer ms and rejects collisions', () => {
  const parsed = parseChapterFile(abs([{ start: 0, title: 'A' }, { start: 1.0004, title: 'B' }, { start: 2.0006, title: 'C' }]), totalMs)
  assert.deepEqual(parsed.chapters.map((c) => c.startMs), [0, 1000, 2001])
  rejects(abs([{ start: 0, title: 'A' }, { start: 1.0001, title: 'B' }, { start: 1.0004, title: 'C' }]))
})

test('rejects malformed chapter files', () => {
  const ch = (start, title = 'T') => ({ start, title })
  for (const text of ['', 'not json ' + secret, '{}', '[]', abs([]), abs('x'), JSON.stringify({ chapters: {} }),
    abs([ch(5)]), abs([ch(0), ch(10), ch(10)]), abs([ch(0), ch(20), ch(10)]), abs([ch(-1), ch(10)]),
    abs([ch(0), ch('10')]), abs([ch(0), ch(Infinity)]), abs([ch(0), ch(120)]), abs([ch(0), ch(200)]),
    abs([ch(0, 'x'.repeat(301))]), abs(Array.from({ length: 2001 }, (_, i) => ch(i / 100)))]) rejects(text)
  assert.equal(parseChapterFile(abs([ch(0, 'x'.repeat(300))]), totalMs).chapters[0].title.length, 300)
  assert.equal(parseChapterFile(abs(Array.from({ length: 2000 }, (_, i) => ch(i / 100))), totalMs).chapters.length, 2000)
})

test('parses single-file CUE at 75 frames per second', () => {
  const parsed = parseChapterFile(cue(
    '  TRACK 01 AUDIO', '    TITLE "Opening"', '    INDEX 01 00:00:00',
    '  TRACK 02 AUDIO', '    INDEX 01 01:02:37',
    '  TRACK 03 AUDIO', '    TITLE "Close"', '    INDEX 01 10:00:74'), totalMs * 10)
  assert.deepEqual(parsed.chapters, [
    { title: 'Opening', startMs: 0 }, { title: 'Track 2', startMs: 62493 }, { title: 'Close', startMs: 600987 }])
  assert.equal(parsed.runtimeMs, null)
  assert.equal(typeof parsed.format, 'string')
})

test('rejects invalid CUE sheets', () => {
  const t = (n, index, type = 'AUDIO') => [`  TRACK ${n} ${type}`, `    INDEX 01 ${index}`]
  for (const text of [
    cue(...t('01', '00:00:00'), 'FILE "second.m4b" MP3', ...t('02', '00:10:00')),
    cue(...t('01', '00:00:00'), ...t('03', '00:10:00')),
    cue(...t('02', '00:00:00')),
    cue(...t('01', '00:00:00'), ...t('02', '00:10:00', 'MODE1/2352')),
    cue(...t('01', '00:00:00'), ...t('02', '00:10:75')),
    cue(...t('01', '00:05:00')),
    cue(...t('01', '00:00:00'), ...t('02', '00:10:00'), ...t('03', '00:05:00')),
    cue(...t('01', '00:00:00'), ...t('02', '02:00:00')),
    cue('  TRACK 01 AUDIO', '    TITLE "No index"'),
    'TITLE "Island"\n  TRACK 01 AUDIO\n    INDEX 01 00:00:00',
  ]) rejects(text)
})

test('exports ABS-compatible JSON that round-trips', () => {
  const chapters = [{ title: 'Opening', startMs: 0 }, { title: 'Middle', startMs: 45250 }, { title: 'Close', startMs: 90001 }]
  const json = chapterFileJson(chapters.map((c) => ({ ...c, bookId: secret })), totalMs)
  assert.ok(json.includes('\n'))
  assert.ok(!json.includes(secret))
  const out = JSON.parse(json).chapters
  assert.deepEqual(out.map(({ start, end }) => [start, end]), [[0, 45.25], [45.25, 90.001], [90.001, 120]])
  for (const c of out) assert.deepEqual(Object.keys(c).sort(), ['end', 'id', 'start', 'title'])
  const back = parseChapterFile(json, totalMs)
  assert.deepEqual(back.chapters, chapters)
  assert.equal(back.runtimeMs, totalMs)
})

test('keeps a UTF-8 CUE title and ignores pregap indexes and comments', () => {
  const text = ['\uFEFFREM GENRE Adventure', 'FILE "Sea Book.wav" WAVE', 'TRACK 01 AUDIO', 'INDEX 01 00:00:00',
    'TRACK 02 AUDIO', 'TITLE "Marée"', 'INDEX 00 00:14:74', 'INDEX 01 00:15:00'].join('\r\n')
  assert.deepEqual(parseChapterFile(text, totalMs).chapters[1], { title: 'Marée', startMs: 15000 })
})

test('rejects invalid chapter ends, duplicate track starts and unsafe export data', () => {
  for (const end of [-1, 0, 12, '10']) rejects(abs([{ title: 'A', start: 0, end }, { title: 'B', start: 10 }]))
  rejects(cue('TRACK 01 AUDIO', 'INDEX 01 00:00:00', 'INDEX 01 00:10:00'))
  assert.throws(() => chapterFileJson([{ title: 'Invalid\u0000title', startMs: 0 }], totalMs))
})
