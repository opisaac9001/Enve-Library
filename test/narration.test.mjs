import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseClock,
  canonicalPath,
  resolveArchivePath,
  parseFragment,
  buildTimeline,
  restoreNarration,
  cueForLocation,
  narrationFor,
} from '../web/narration.js'

test('parses SMIL clock values', () => {
  assert.equal(parseClock('01:02:03.5'), 3723.5)
  assert.equal(parseClock('124:00:00'), 446400 > 360000 ? NaN : 446400)
  assert.equal(parseClock('00:00:07.250'), 7.25)
  assert.equal(parseClock('02:30'), 150)
  assert.equal(parseClock(' 4.5s '), 4.5)
  assert.equal(parseClock('12'), 12)
  assert.equal(parseClock('1.5min'), 90)
  assert.equal(parseClock('2h'), 7200)
  assert.equal(parseClock('250ms'), 0.25)
  for (const bad of ['', '1:60:00', '00:61', '1:2:3', '-1s', '1e3s', '5 s', 'npt=5', '0x10', null, 5, '01:00:00:00'])
    assert.ok(Number.isNaN(parseClock(bad)), String(bad))
  assert.ok(Number.isNaN(parseClock('101h')))
})

test('canonicalises archive paths', () => {
  assert.equal(canonicalPath('OEBPS/Text/ch 1.xhtml'), 'OEBPS/Text/ch%201.xhtml')
  assert.equal(canonicalPath('OEBPS/Text/ch%201.xhtml'), 'OEBPS/Text/ch%201.xhtml')
  for (const bad of ['', '/abs.xhtml', 'https://x.test/a', '//x.test/a', 'a/../b', 'a/./b', 'a//b', 'a\\b', 'a?b', 'a#b', 'a/%2e%2e/b', 'a%2Fb', '%zz', 'javascript:alert(1)', 'data:text/html,x'])
    assert.equal(canonicalPath(bad), null, bad)
})

test('resolves SMIL references inside the archive only', () => {
  const smil = 'OEBPS/Overlays/ch1.smil'
  assert.deepEqual(resolveArchivePath(smil, '../Text/ch1.xhtml#p1'), { href: 'OEBPS/Text/ch1.xhtml', fragment: 'p1' })
  assert.deepEqual(resolveArchivePath(smil, '../Audio/ch%201.mp3'), { href: 'OEBPS/Audio/ch%201.mp3', fragment: null })
  assert.deepEqual(resolveArchivePath(smil, './a.mp3'), { href: 'OEBPS/Overlays/a.mp3', fragment: null })
  assert.deepEqual(resolveArchivePath('ch.smil', 'ch.xhtml#s%C3%A9'), { href: 'ch.xhtml', fragment: 'sé' })
  for (const bad of [
    '../../../etc/passwd',
    '/OEBPS/Text/ch1.xhtml#p1',
    'http://evil.test/a.mp3',
    '//evil.test/a.mp3',
    'file:///etc/passwd',
    '../Text/ch1.xhtml#epubcfi(/6/4!/4/2)',
    '../Text/ch1.xhtml#',
    '../Text/ch1.xhtml#a b',
    '../Text/ch1.xhtml#1abc',
    '../Text/ch1.xhtml?x=1#p1',
    '..\\Text\\ch1.xhtml#p1',
    '../Text/%2e%2e/x.xhtml#p1',
    '',
    null,
  ])
    assert.equal(resolveArchivePath(smil, bad), null, String(bad))
  assert.deepEqual(resolveArchivePath(smil, '../a.mp3#t=5'), null)
})

test('accepts only plain XML ids as fragments', () => {
  assert.equal(parseFragment('para-12.a'), 'para-12.a')
  assert.equal(parseFragment('_x'), '_x')
  for (const bad of ['', 'epubcfi(/6/2)', 't=1,2', 'xpointer(id(1))', '9a', 'a"b', 'a<b', '%', 'a'.repeat(257)])
    assert.equal(parseFragment(bad), null, bad)
})

const chapters = new Map([
  ['OEBPS/front.xhtml', { type: 'application/xhtml+xml' }],
  ['OEBPS/one.xhtml', { type: 'application/xhtml+xml' }],
  ['OEBPS/two.xhtml', { type: 'application/xhtml+xml' }],
])
const clip = (href, fragment, begin, end, audio = 'OEBPS/a.mp3') => ({ href, fragment, audio, begin, end })
const timeline = buildTimeline(
  [
    [clip('OEBPS/two.xhtml', 's1', 0, 4, 'OEBPS/b.mp3'), clip('OEBPS/two.xhtml', 's2', 4, 10, 'OEBPS/b.mp3')],
    [clip('OEBPS/one.xhtml', 'p1', 1, 3), clip('OEBPS/one.xhtml', 'p2', 3, 6), clip('OEBPS/one.xhtml', 'p3', 6, 8)],
    [],
  ],
  chapters,
)

test('orders documents by reading order and builds a spoken timeline', () => {
  assert.deepEqual(
    timeline.cues.map((c) => [c.fragment, c.sectionIndex, c.spokenStart]),
    [['p1', 1, 0], ['p2', 1, 2], ['p3', 1, 5], ['s1', 2, 7], ['s2', 2, 11]],
  )
  assert.equal(timeline.total, 17)
  assert.ok(Object.isFrozen(timeline.cues[0]))
})

test('writes narration in the shared progress shape', () => {
  assert.deepEqual(narrationFor(timeline, timeline.cues[4], 1.5), {
    seconds: 12.5,
    fragment: 'OEBPS/two.xhtml#s2',
    sectionIndex: 2,
    percentage: (12.5 / 17) * 100,
  })
  assert.equal(narrationFor(timeline, timeline.cues[0], 99).seconds, 2)
})

test('restores saved narration by fragment, then seconds, then percentage', () => {
  assert.deepEqual(restoreNarration(timeline, { fragment: 'OEBPS/two.xhtml#s2', sectionIndex: 2, seconds: 12.5 }), { index: 4, offset: 1.5 })
  assert.deepEqual(restoreNarration(timeline, { fragment: 's2', sectionIndex: 2, seconds: 5 }), { index: 4, offset: 1 })
  assert.deepEqual(restoreNarration(timeline, { fragment: 'p2', sectionIndex: 1 }), { index: 1, offset: 0 })
  assert.deepEqual(restoreNarration(timeline, { fragment: 'p2' }), { index: 1, offset: 0 })
  assert.deepEqual(restoreNarration(timeline, { seconds: 6 }), { index: 2, offset: 1 })
  assert.deepEqual(restoreNarration(timeline, { seconds: 999 }), { index: 4, offset: 6 })
  assert.deepEqual(restoreNarration(timeline, { percentage: 50 }), { index: 3, offset: 1.5 })
  assert.deepEqual(restoreNarration(timeline, { fragment: 'OEBPS/two.xhtml#epubcfi(/6/4)', seconds: 3 }), { index: 1, offset: 1 })
  assert.equal(restoreNarration(timeline, { fragment: 'missing', sectionIndex: 1 }), null)
  assert.equal(restoreNarration(timeline, {}), null)
  assert.equal(restoreNarration(timeline, null), null)
})

test('maps a Readium locator to a cue without CFI', () => {
  assert.equal(cueForLocation(timeline, { href: 'OEBPS/one.xhtml', locations: { fragments: ['p3'] } }), 2)
  assert.equal(cueForLocation(timeline, { href: 'OEBPS/two.xhtml#s2', locations: {} }), 4)
  assert.equal(cueForLocation(timeline, { href: 'OEBPS/one.xhtml', locations: { progression: 0.5 } }), 1)
  assert.equal(cueForLocation(timeline, { href: 'OEBPS/one.xhtml', locations: { progression: 1 } }), 2)
  assert.equal(cueForLocation(timeline, { href: 'OEBPS/front.xhtml', locations: {} }), 0)
  assert.equal(cueForLocation(timeline, { href: 'OEBPS/one.xhtml', locations: { fragments: ['epubcfi(/6/4)'] } }), 0)
  assert.equal(cueForLocation(timeline, { href: 'https://evil.test/x' }), 0)
  assert.equal(cueForLocation(timeline, undefined), 0)
  assert.equal(cueForLocation(buildTimeline([], chapters), {}), null)
})
