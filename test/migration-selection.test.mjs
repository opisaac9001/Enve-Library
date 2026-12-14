import test from 'node:test'
import assert from 'node:assert/strict'
import { recoverSelection, selectReady } from '../web/admin-migration.js'

const view = { page: 3, pages: 12, total: 281, destination: { audienceRevision: 'first' } }
const item = (revision, status = 'ready') => ({ kind: 'ebook', itemId: revision, title: 'Sea', revision, status })

test('saved copies can shift across saved pages, the open page and both neighboring pages', async () => {
  const entries = ['A', 'B', 'C', 'D', 'E'].map((revision, i) => ({ revision, page: i === 1 ? 6 : 5 }))
  const pages = { 3: [item('C')], 4: [item('D')], 5: [item('B')], 6: [item('A'), item('E', 'review')] }
  const checked = []
  const result = await recoverSelection(entries, view, async page => {
    checked.push(page)
    return { ...view, page, items: pages[page] }
  })
  assert.deepEqual(checked, [5, 6, 3, 4])
  assert.equal(result.missing, 0)
  assert.equal(result.moved, 5)
  assert.equal(result.restored.get('ebook:B').page, 5)
  assert.equal(result.restored.get('ebook:E').page, 6)
  assert.equal(result.restored.size, 5)
})

test('resume limits requests and leaves changed, skipped or already copied editions unselected', async () => {
  const entries = [{ page: 0, revision: 'A' }, { page: 0, revision: 'B' }, { page: 99, revision: 'C' }]
  const checked = []
  const result = await recoverSelection(entries, view, async page => {
    checked.push(page)
    return { ...view, page, items: page === 0 ? [item('new'), item('B', 'skipped')] : page === 11 ? [item('C', 'copied')] : [] }
  })
  assert.deepEqual(checked, [0, 3, 1, 11])
  assert.equal(result.missing, 1)
  assert.equal(result.gone, 2)
  assert.equal(result.restored.size, 0)
})

test('resume stops when a second page reports a different audience or catalog size', async () => {
  for (const change of [{ destination: { audienceRevision: 'second' } }, { total: 282 }]) {
    await assert.rejects(recoverSelection([{ page: 0, revision: 'A' }], view, async page =>
      ({ ...view, page, items: [], ...(page === 3 && change) })), /changed/)
  }
})

test('continued recovery checks at most 20 new pages at a time and preserves earlier verified picks', async () => {
  const start = { ...view, pages: 48, total: 1200 }
  const entries = ['A', 'B', 'C', 'D'].map(revision => ({ page: 1, revision }))
  const pages = { 1: [item('A')], 17: [item('B')], 30: [item('C', 'copied')], 46: [item('D', 'review')] }
  const checked = new Set()
  const preview = async page => {
    assert.ok(!checked.has(page))
    checked.add(page)
    return { ...start, page, items: pages[page] ?? [] }
  }
  const near = await recoverSelection(entries, start, preview)
  assert.equal(near.restored.size, 1)
  assert.equal(near.continuation.remaining, 44)
  const first = await recoverSelection(entries, near.first, preview, near.continuation)
  assert.equal(checked.size, 24)
  assert.equal(first.restored.size, 2)
  assert.equal(first.first.page, 17)
  const second = await recoverSelection(entries, first.first, preview, first.continuation)
  assert.equal(checked.size, 44)
  assert.equal(second.gone, 1)
  assert.equal(second.missing, 1)
  const final = await recoverSelection(entries, second.first, preview, second.continuation)
  assert.equal(checked.size, 47)
  assert.equal(final.continuation, null)
  assert.equal(final.missing, 0)
  assert.equal(final.gone, 1)
  assert.equal(final.moved, 2)
  assert.deepEqual([...final.restored.keys()], ['ebook:A', 'ebook:B', 'ebook:D'])
})

test('a whole selection can move and an interrupted or stale search commits no partial pages', async () => {
  const entries = ['A', 'B'].map(revision => ({ revision, page: 0 }))
  const preview = async page => ({ ...view, page, items: page === 2 ? [item('A')] : [] })
  const start = await recoverSelection(entries, view, preview)
  assert.equal(start.restored.size, 0)
  const prior = start.continuation
  const snapshot = structuredClone(prior)
  for (const change of [{ destination: { audienceRevision: 'other' } }, { total: 282 }, { page: 2 }, { pages: 9 }]) {
    await assert.rejects(recoverSelection(entries, start.first, async page =>
      ({ ...await preview(page), ...(page === 4 && change) }), prior), { status: 409 })
    assert.deepEqual(prior, snapshot)
  }
  await assert.rejects(recoverSelection(entries, start.first, async page => {
    if (page === 4) throw new DOMException('Stopped', 'AbortError')
    return preview(page)
  }, prior), { name: 'AbortError' })
  assert.deepEqual(prior, snapshot)
  const final = await recoverSelection(entries, start.first, preview, prior)
  assert.equal(final.restored.size, 1)
  assert.equal(final.missing, 1)
  assert.equal(final.continuation, null)
})

const many = { page: 2, pages: 40, total: 1000, destination: { audienceRevision: 'first' }, batch: { version: 'v1', entries: [{ page: 0, revision: 'S' }] } }
const edition = (id, kind = 'ebook', status = 'ready', revision = id + '-r') => ({ kind, itemId: id, title: id, revision, status })
const picks = (...entries) => new Map(entries.map(entry => [entry.kind + ':' + entry.itemId, entry]))
const sweep = (pages, start = many) => {
  const checked = []
  const preview = async page => {
    checked.push(page)
    return { ...start, page, items: pages[page] ?? [] }
  }
  return { checked, preview }
}

test('selects only ready editions of both kinds from the current page forward and keeps manual picks', async () => {
  const manual = { itemId: 'R', kind: 'audio', revision: 'R-r', page: 2, title: 'R', bytes: 1 }
  const picked = picks(manual)
  const before = structuredClone([...picked])
  const view = { ...many, pages: 5 }
  const { checked, preview } = sweep({
    1: [edition('earlier')],
    2: [edition('A'), edition('R', 'audio', 'review'), edition('B', 'audio'), edition('C', 'ebook', 'skipped')],
    3: [edition('D', 'ebook', 'unsupported'), edition('E', 'audio', 'copied'), edition('F', 'ebook', 'review')],
    4: [edition('G')],
  }, view)
  const result = await selectReady({ view, picked, kind: '', preview })
  assert.deepEqual(checked, [2, 3, 4])
  assert.deepEqual([...result.additions.keys()], ['ebook:A', 'audio:B', 'ebook:G'])
  assert.equal(result.additions.get('ebook:G').page, 4)
  assert.equal(result.additions.get('audio:B').revision, 'B-r')
  assert.deepEqual([result.already, result.skipped, result.filtered], [1, 4, 0])
  assert.deepEqual([result.stop, result.next, result.remaining, result.last.page], ['end', null, 0, 4])
  assert.deepEqual([...picked], before)
})

test('limits the sweep to ebooks or audiobooks', async () => {
  const view = { ...many, pages: 4 }
  const pages = { 2: [edition('A'), edition('B', 'audio'), edition('C', 'audio', 'review')], 3: [edition('D', 'audio')] }
  const ebooks = await selectReady({ view, picked: new Map(), kind: 'ebook', preview: sweep(pages, view).preview })
  assert.deepEqual([...ebooks.additions.keys()], ['ebook:A'])
  assert.deepEqual([ebooks.filtered, ebooks.skipped], [3, 0])
  const audio = await selectReady({ view, picked: new Map(), kind: 'audio', preview: sweep(pages, view).preview })
  assert.deepEqual([...audio.additions.keys()], ['audio:B', 'audio:D'])
  assert.deepEqual([audio.filtered, audio.skipped], [1, 1])
})

test('checks at most 20 pages and reports where to continue', async () => {
  const pages = Object.fromEntries(Array.from({ length: 40 }, (_, page) => [page, [edition('p' + page)]]))
  const { checked, preview } = sweep(pages)
  const result = await selectReady({ view: many, picked: new Map(), kind: '', preview })
  assert.equal(checked.length, 20)
  assert.deepEqual([checked[0], checked.at(-1)], [2, 21])
  assert.deepEqual([result.stop, result.next, result.remaining, result.checked, result.last.page], ['pages', 22, 18, 20, 21])
  assert.equal(result.additions.size, 20)
})

test('never splits a page across the 500-edition cap or the 20-page saved span', async () => {
  const full = Array.from({ length: 490 }, (_, i) => ({ itemId: 'x' + i, kind: 'ebook', revision: 'x' + i, page: 0 }))
  const pages = { 2: [edition('A'), edition('B')], 3: Array.from({ length: 10 }, (_, i) => edition('q' + i)), 4: [edition('Z')] }
  const capped = await selectReady({ view: many, picked: picks(...full), kind: '', preview: sweep(pages).preview })
  assert.deepEqual([...capped.additions.keys()], ['ebook:A', 'ebook:B'])
  assert.deepEqual([capped.stop, capped.next, capped.left, capped.remaining, capped.last.page], ['limit', 3, 10, 37, 3])

  const spread = Array.from({ length: 20 }, (_, i) => ({ itemId: 's' + i, kind: 'audio', revision: 's' + i, page: i === 0 ? 3 : 20 + i }))
  const wide = { 2: [edition('none', 'ebook', 'copied')], 3: [edition('same')], 4: [edition('new')] }
  const spanned = await selectReady({ view: many, picked: picks(...spread), kind: '', preview: sweep(wide).preview })
  assert.deepEqual([...spanned.additions.keys()], ['ebook:same'])
  assert.deepEqual([spanned.stop, spanned.next, spanned.left, spanned.skipped], ['span', 4, 1, 1])
})

test('changed audience, catalog, saved batch or selected editions reject without touching picks', async () => {
  const manual = { itemId: 'R', kind: 'ebook', revision: 'R-r', page: 0, title: 'R' }
  const changes = [
    { destination: { audienceRevision: 'second' } }, { total: 1001 }, { pages: 41 }, { page: 9 },
    { source: { username: 'other' } }, { items: [edition('A2')] },
    { batch: { version: 'v2', entries: many.batch.entries } }, { batch: { version: 'v1', entries: [] } }, { batch: null },
    { items: [edition('R', 'ebook', 'ready', 'R-new')] }, { items: [edition('R', 'ebook', 'skipped')] },
  ]
  for (const change of changes) {
    const picked = picks(manual)
    const preview = async page => ({ ...many, page, items: [edition('A' + page)], ...(page === 4 && change) })
    await assert.rejects(selectReady({ view: many, picked, kind: '', preview }), { status: 409 })
    assert.deepEqual([...picked.keys()], ['ebook:R'])
  }
})

test('a cancelled or failed sweep rejects and adds nothing', async () => {
  for (const failure of [new DOMException('Stopped', 'AbortError'), Object.assign(new Error('Offline'), { status: 502 })]) {
    const picked = new Map()
    await assert.rejects(selectReady({ view: many, picked, kind: '', preview: async page => {
      if (page === 5) throw failure
      return { ...many, page, items: [edition('A' + page)] }
    } }), error => error === failure)
    assert.equal(picked.size, 0)
  }
})

test('supplements require explicit selection across pages and retain their own revisions on resume', async () => {
  const view = { ...many, pages: 4 }
  const supplement = { ...edition('A.s123'), supplementary: true }
  const pages = { 2: [edition('A'), edition('A', 'audio'), supplement],
    3: [{ ...edition('B.s456', 'ebook', 'review'), supplementary: true }] }
  for (const kind of ['', 'ebook', 'audio', 'supplement']) {
    const { preview } = sweep(pages, view)
    const result = await selectReady({ view, picked: new Map(), kind, preview })
    assert.equal(result.additions.has('ebook:A.s123'), kind === 'supplement')
    assert.equal(result.additions.has('ebook:A'), !kind || kind === 'ebook')
    assert.equal(result.additions.has('audio:A'), !kind || kind === 'audio')
    assert.ok(!result.additions.has('ebook:B.s456'))
  }
  const { restored } = await recoverSelection([{ revision: supplement.revision, page: 2 }], view, sweep(pages, view).preview)
  assert.equal(restored.get('ebook:A.s123').supplementary, true)
})
