import test from 'node:test'
import assert from 'node:assert/strict'
import { applyDecision, checkLibrary, findReportRow } from '../web/migration-report.js'

const view = { reportScope: 'a', total: 26, pages: 2 }
const edition = (id, status) => ({ itemId: id + '.1', title: 'Coast', kind: 'ebook', status })
const first = Array.from({ length: 25 }, (_, i) => edition(i + 1, 'copied'))
const page = (n, last) => ({ ...view, page: n, items: n ? last : first })

test('multiple formats per source title keep independent report outcomes and source pages', async () => {
  const progress = []
  const last = [edition(26, 'review'), { ...edition(26, 'unsupported'), itemId: '26.2', kind: 'audio' }]
  const report = await checkLibrary(view, n => page(n, last), new AbortController().signal, (...args) => progress.push(args))
  assert.deepEqual(progress, [[1, 4], [2, 4], [3, 4], [4, 4]])
  assert.equal(report.titles, 26)
  assert.equal(report.editions, 27)
  assert.equal(report.totals.ebook.copied, 25)
  assert.equal(report.totals.ebook.review, 1)
  assert.equal(report.totals.audio.unsupported, 1)
  assert.equal(report.rows.at(-1).page, 1)
})

test('duplicate, missing, re-scoped or interrupted pages never produce a partial report', async () => {
  for (const patch of [{ items: [] }, { items: [edition(1, 'ready')] }, { reportScope: 'b' },
    { page: 0 }, { total: 27 }, { items: [edition(26, 'ready'), edition(26, 'ready')] }]) {
    const fetch = n => ({ ...page(n, [edition(26, 'ready')]), ...(n && patch) })
    await assert.rejects(checkLibrary(view, fetch, new AbortController().signal, () => {}), { status: 409 })
  }
  const stop = new AbortController()
  const calls = []
  await assert.rejects(checkLibrary(view, n => {
    calls.push(n)
    return page(n, [])
  }, stop.signal, () => stop.abort()), { name: 'AbortError' })
  assert.deepEqual(calls, [0])
})

test('a same-size catalog replacement or a changed edition during verification stops the report', async () => {
  for (const patch of [{ itemId: '27.1' }, { revision: 'changed' }, { status: 'review' }, { extraFiles: 1 }]) {
    let calls = 0
    const read = n => page(n, [{ ...edition(26, 'ready'), ...(calls++ >= 2 && patch) }])
    await assert.rejects(checkLibrary(view, read, new AbortController().signal, () => {}), { status: 409 })
  }
})

test('integrity checks require a result for every copied or hidden edition', async () => {
  const start = { ...view, total: 2, pages: 1 }
  for (const value of [undefined, 'unknown', 'verified']) {
    const read = (page, verify) => ({ ...start, page, items: [
      { ...edition(1, 'copied'), hidden: true, integrity: verify ? value : undefined },
      edition(2, 'ready'),
    ] })
    const run = checkLibrary(start, read, new AbortController().signal, () => {}, true)
    if (value !== 'verified') await assert.rejects(run, /did not return file verification/)
    else {
      const result = await run
      assert.equal(result.totals.ebook.hidden, 1)
      assert.equal(result.integrity.verified, 1)
      assert.equal(result.rows[1].integrity, undefined)
    }
  }
})

const rev = c => c.repeat(64)
const formats = [
  { itemId: 'abs-7f3a', kind: 'ebook', title: 'Coast', format: 'epub', status: 'review', revision: rev('a') },
  { itemId: 'abs-7f3a', kind: 'audio', title: 'Coast', format: 'm4b', status: 'review', revision: rev('b') },
  { itemId: 'abs-7f3a.pdf1', kind: 'ebook', title: 'Coast', format: 'pdf', status: 'review', revision: rev('c'), supplementary: true },
]
const single = { reportScope: 's', total: 1, pages: 1 }

async function checked() {
  let calls = 0
  const report = await checkLibrary(single, page => {
    calls++
    return { ...single, page, items: formats }
  }, new AbortController().signal, () => {})
  return { report, calls: () => calls }
}

test('a decision updates one verified row and its supplemental counts without another scan', async () => {
  const { report, calls } = await checked()
  const fresh = { reportScope: 's', page: 0 }
  const skipped = { ...formats[2], status: 'skipped' }
  assert.equal(applyDecision(report, fresh, formats[2], skipped), true)
  assert.equal(calls(), 2)
  assert.equal(report.rows[2].status, 'skipped')
  assert.equal(report.rows[0].status, 'review')
  assert.deepEqual([report.totals.ebook.review, report.totals.ebook.skipped], [1, 1])
  assert.deepEqual([report.supplements.review, report.supplements.skipped], [0, 1])
  assert.equal(report.totals.audio.review, 1)
  assert.equal(applyDecision(report, fresh, formats[2], skipped), false)
  assert.equal(report.totals.ebook.skipped, 1)
  assert.equal(applyDecision(report, fresh, skipped, formats[2]), true)
  assert.deepEqual([report.totals.ebook.review, report.supplements.review, report.supplements.skipped], [2, 1, 0])
  const json = JSON.stringify(report)
  for (const secret of ['abs-7f3a', rev('a'), rev('b'), rev('c'), 'revision', 'itemId']) assert.equal(json.includes(secret), false)
})

test('stale, re-scoped, moved or other-format matches never touch the report', async () => {
  const { report } = await checked()
  const fresh = { reportScope: 's', page: 0 }
  assert.equal(findReportRow(report, fresh, formats[1]).format, 'm4b')
  assert.equal(findReportRow(report, fresh, { ...formats[0], kind: 'audio' }), null)
  assert.equal(findReportRow(report, fresh, { ...formats[0], revision: rev('d') }), null)
  assert.equal(findReportRow(report, fresh, { ...formats[0], revision: undefined }), null)
  assert.equal(findReportRow(report, { ...fresh, reportScope: 'other' }, formats[0]), null)
  assert.equal(findReportRow(report, { ...fresh, page: 1 }, formats[0]), null)
  assert.equal(findReportRow(JSON.parse(JSON.stringify(report)), fresh, formats[0]), null)
  const before = structuredClone(report)
  for (const after of [
    { ...formats[0], status: 'skipped', revision: rev('d') },
    { ...formats[0], status: 'skipped', kind: 'audio' },
    { ...formats[0], status: 'copied' },
    { ...formats[0], status: 'skipped', supplementary: true },
    { ...formats[0], status: 'skipped', hidden: true },
  ]) assert.equal(applyDecision(report, fresh, formats[0], after), false)
  assert.equal(applyDecision(report, fresh, { ...formats[0], status: 'skipped' }, formats[0]), false)
  assert.deepEqual(report, before)
})

test('the last edition in a full report remains individually reviewable and overflow fails closed', async () => {
  const start = { reportScope: 'large', total: 100000, pages: 4000 }
  const read = page => ({ ...start, page, items: Array.from({ length: 25 }, (_, index) => {
    const id = page * 25 + index
    return { ...edition(id, 'review'), revision: id.toString(16).padStart(64, '0'), authors: ['Lane', String(id)] }
  }) })
  const run = () => checkLibrary(start, read, new AbortController().signal, () => {})
  const report = await run()
  const last = read(3999)
  const item = last.items.at(-1)
  assert.equal(findReportRow(report, last, item).author, 'Lane, 99999')
  assert.equal(applyDecision(report, last, item, { ...item, status: 'skipped' }), true)
  assert.equal(report.totals.ebook.review, 99999)
  assert.equal(report.rows.at(-1).status, 'skipped')
  start.pages++
  start.total += 25
  await assert.rejects(run(), /100,000 editions/)
})
