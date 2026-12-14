import { test } from 'node:test'
import assert from 'node:assert/strict'
import { incomingKoboLocator, pushKoboPosition } from '../lib/kobo-positions.mjs'

const epub = { id: 71, format: 'epub', kind: 'EPUB', role: 'primary', folder: false, version: 'v1' }
const book = { id: 9, files: [epub, { id: 72, format: 'pdf', kind: 'PDF', role: 'content' }] }

const info = {
  rootPath: 'OEBPS/',
  spine: [
    { href: 'OEBPS/Text/cover.xhtml', mediaType: 'application/xhtml+xml', linear: false },
    { href: 'OEBPS/Text/chapter 1.xhtml', mediaType: 'application/xhtml+xml', linear: true },
    { href: 'OEBPS/Text/chapter2.xhtml', mediaType: 'application/xhtml+xml', linear: true },
    { href: 'OEBPS/Images/plate.svg', mediaType: 'image/svg+xml', linear: true },
  ],
}

function client({ spine = info.spine, settings = { syncEnabled: true } } = {}) {
  const calls = []
  return {
    calls,
    async get(path) {
      calls.push(['GET', path])
      if (path === 'epub/9/info?bookType=EPUB') return { ...info, spine }
      if (path === 'kobo-settings') return settings
      throw new Error('unexpected ' + path)
    },
    async post(path, body) {
      calls.push(['POST', path, body])
    },
  }
}

const bookmark = (location, extra = {}) => ({
  LastModified: '2026-12-13T10:00:00.0000000Z',
  ProgressPercent: 41,
  ContentSourceProgressPercent: 37,
  Location: { Type: 'KoboSpan', Value: 'kobo.12.3', Source: 'OEBPS/Text/chapter2.xhtml', ...location },
  ...extra,
})

test('incoming KoboSpan bookmark maps to the exact original chapter and chapter progression', async () => {
  const fake = client()
  assert.deepEqual(await incomingKoboLocator(fake, book, epub, bookmark()), {
    href: 'OEBPS/Text/chapter2.xhtml',
    type: 'application/xhtml+xml',
    locations: { progression: 0.37 },
    title: undefined,
    text: undefined,
  })
  assert.deepEqual(fake.calls, [['GET', 'epub/9/info?bookType=EPUB']])
  const encoded = await incomingKoboLocator(client(), book, epub, bookmark({ Source: '/OEBPS/Text/chapter%201.xhtml#kobo.1.1' }))
  assert.equal(encoded.href, 'OEBPS/Text/chapter 1.xhtml')
  assert.equal(encoded.locations.progression, 0.37)
})

test('incoming bookmarks that cannot be placed exactly yield no locator', async () => {
  const cases = [
    bookmark({ Source: 'Text/chapter2.xhtml' }),
    bookmark({ Source: 'OEBPS/Text/missing.xhtml' }),
    bookmark({ Source: 'OEBPS/Text/cover.xhtml' }),
    bookmark({ Source: 'OEBPS/Images/plate.svg' }),
    bookmark({ Source: 'OEBPS/Text/%E0%A4%A.xhtml' }),
    bookmark({ Type: 'EpubCfi' }),
    bookmark({ Value: 'epubcfi(/6/4!/4/2)' }),
    bookmark({}, { ContentSourceProgressPercent: undefined }),
    bookmark({}, { ContentSourceProgressPercent: 140 }),
    bookmark({}, { Location: undefined }),
    null,
  ]
  for (const value of cases) assert.equal(await incomingKoboLocator(client(), book, epub, value), null)
  const duplicate = [...info.spine, { href: '/OEBPS/Text/chapter2.xhtml', mediaType: 'application/xhtml+xml' }]
  assert.equal(await incomingKoboLocator(client({ spine: duplicate }), book, epub, bookmark()), null)
})

test('incoming bookmarks only apply to the single primary EPUB Grimmory delivers to Kobo', async () => {
  const fake = client()
  const twoEpubs = { ...book, files: [epub, { ...epub, id: 73, role: 'content' }] }
  assert.equal(await incomingKoboLocator(fake, twoEpubs, epub, bookmark()), null)
  assert.equal(await incomingKoboLocator(fake, book, { ...epub, role: 'content' }, bookmark()), null)
  assert.equal(await incomingKoboLocator(fake, book, book.files[1], bookmark()), null)
  assert.equal(await incomingKoboLocator(fake, book, { ...epub, id: 99 }, bookmark()), null)
  assert.deepEqual(fake.calls, [])
})

const text = {
  locator: { href: 'OEBPS/Text/chapter2.xhtml', type: 'application/xhtml+xml', locations: { progression: 0.625 } },
  percentage: 58.5,
  updatedAt: '2026-12-13T10:00:05.250Z',
}
const state = (lastModified) => [
  { EntitlementId: '9', CurrentBookmark: lastModified ? { LastModified: lastModified, ProgressPercent: 41 } : undefined },
]

test('a newer Enve text locator is pushed through Grimmory books/progress', async () => {
  const fake = client()
  assert.equal(await pushKoboPosition(fake, book, epub, text, state('2026-12-13T10:00:04.0000000Z')), true)
  assert.deepEqual(fake.calls.at(-1), [
    'POST',
    'books/progress',
    {
      bookId: 9,
      fileProgress: {
        bookFileId: 71,
        positionHref: 'OEBPS/Text/chapter2.xhtml',
        progressPercent: 58.5,
        contentSourceProgressPercent: 62.5,
      },
    },
  ])
  for (const upstream of [[], state(null), state(undefined)]) assert.equal(await pushKoboPosition(client(), book, epub, text, upstream), true)
})

test('pushes are refused unless downstream is strictly older at Grimmory second precision', async () => {
  const fake = client()
  for (const upstream of [
    state('2026-12-13T10:00:05.0000000Z'),
    state('2026-12-13T10:00:06.0000000Z'),
    state('not a time'),
    [{ EntitlementId: '10', CurrentBookmark: { LastModified: '2026-12-13T09:00:00Z' } }],
    [...state('2026-12-13T09:00:00Z'), ...state('2026-12-13T09:00:00Z')],
    undefined,
    { ReadingStates: [] },
  ])
    assert.equal(await pushKoboPosition(fake, book, epub, text, upstream), false)
  assert.deepEqual(fake.calls, [])
})

test('percentage-only, invalid or unmatched Enve positions are never pushed', async () => {
  const older = state('2026-12-13T09:00:00Z')
  const fake = client()
  for (const value of [
    { percentage: 58.5, updatedAt: text.updatedAt },
    { ...text, locator: { ...text.locator, locations: { totalProgression: 0.5 } } },
    { ...text, locator: { ...text.locator, locations: { progression: 1.5 } } },
    { ...text, percentage: undefined },
    { ...text, updatedAt: undefined },
  ])
    assert.equal(await pushKoboPosition(fake, book, epub, value, older), false)
  assert.equal(await pushKoboPosition(fake, book, { ...epub, kind: 'PDF', format: 'pdf' }, text, older), false)
  assert.deepEqual(fake.calls, [])

  const other = { ...text, locator: { ...text.locator, href: 'OEBPS/Text/cover.xhtml' } }
  const missing = client()
  assert.equal(await pushKoboPosition(missing, book, epub, other, older), false)
  assert.ok(missing.calls.every(([method]) => method === 'GET'))

  const disabled = client({ settings: { syncEnabled: false } })
  assert.equal(await pushKoboPosition(disabled, book, epub, text, older), false)
  assert.ok(disabled.calls.every(([method]) => method === 'GET'))
})

test('a bookmark Enve learned from Kobo is not echoed back despite sub-second timestamps', async () => {
  const fake = client()
  const fromKobo = { ...text, updatedAt: '2026-12-13T10:00:05.900Z' }
  assert.equal(await pushKoboPosition(fake, book, epub, fromKobo, state('2026-12-13T10:00:05.0000000Z')), false)
  assert.deepEqual(fake.calls, [])
})
