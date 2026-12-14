import { test } from 'node:test'
import assert from 'node:assert/strict'
import { seriesBrowser } from '../lib/series.mjs'

function library(indices, totals = []) {
  const rows = indices.map((seriesIndex, i) => ({
    id: i + 1, libraryId: 7, seriesName: 'Tide', seriesIndex, title: 'Book ' + i,
    authors: ['Lee'], formats: ['epub'], libraryName: 'Home',
  }))
  const requests = []
  const client = {
    async get(path) {
      requests.push(path)
      const item = rows[Number(path.slice(6)) - 1]
      return { id: item.id, libraryId: 7, metadata: {
        seriesName: item.seriesName, seriesNumber: item.seriesIndex, seriesTotal: totals[item.id - 1],
      } }
    },
  }
  const books = {
    async seriesPage(c, names, format, folder, page) {
      assert.equal(c, client)
      assert.deepEqual(names, ['Tide'])
      return { total: rows.length, items: rows.slice(page * 100, page * 100 + 100) }
    },
  }
  const detail = (page = 0, cancelled) =>
    seriesBrowser(books, client, new URLSearchParams({ series: 'Tide', page }), true, cancelled)
  return { detail, rows, client, books, requests }
}

test('a consistent total fills the leading and trailing gaps without double-counting editions', async () => {
  const { summary, items } = await library([2, 2, 4], [null, 6, 6]).detail()
  assert.deepEqual(summary, {
    name: 'Tide', owned: 2, bookCount: 3, total: 6, missing: [1, 3, 5, 6], uncertain: false, coverId: 1,
  })
  assert.deepEqual(items.map(slot => slot.editions.length), [0, 2, 0, 1, 0, 0])
  assert.deepEqual((await library([6]).detail()).summary.missing, [])
})

test('extras, missing numbers and conflicting or excessive totals restrict estimates to observed gaps', async () => {
  for (const [indices, totals] of [
    [[3, 5], [9, 10]], [[3, 5], [2]], [[3, 5], [1e9]], [[3, 5, 0], [8]],
    [[3, 5, 3.5], [8]], [[3, 5, undefined], [8]], [[3, 5, 1e9], [8]],
  ]) {
    const { summary, items } = await library(indices, totals).detail()
    assert.equal(summary.uncertain, true)
    assert.equal(summary.total, null)
    assert.deepEqual(summary.missing, [4])
    assert.equal(items.flatMap(slot => slot.editions).length, indices.length)
  }
  const unnumbered = await library([undefined, undefined, 0.5], [8]).detail()
  assert.deepEqual(unnumbered.items.map(slot => slot.number), [0.5, null])
  assert.deepEqual(unnumbered.summary.missing, [])
})

test('the volume page is sliced after resolving gaps and merging editions across upstream pages', async () => {
  const indices = Array.from({ length: 101 }, (_, i) => i === 100 ? 100 : i + 1)
  const { detail } = library(indices, [102])
  const first = await detail(3)
  const last = await detail(4)
  assert.equal(first.hasMore, true)
  assert.equal(first.items[24].editions.length, 2)
  assert.deepEqual(last.summary, first.summary)
  assert.deepEqual(last.items, [{ number: 101, editions: [] }, { number: 102, editions: [] }])
  assert.equal(last.hasMore, false)
})

test('large series use paged numbers without requesting thousands of detail records', async () => {
  const { detail, requests } = library(Array.from({ length: 1200 }, (_, i) => i < 500 ? i + 1 : i + 2))
  const { summary } = await detail()
  assert.equal(summary.owned, 1200)
  assert.deepEqual(summary.missing, [501])
  assert.equal(requests.length, 0)
  await assert.rejects(library(Array(5001).fill(1)).detail(), { status: 413 })
})

test('editions that move, repeat or disappear during pagination cannot create false gaps', async () => {
  const repeated = library(Array(101).fill(1))
  repeated.rows[100].id = 1
  await assert.rejects(repeated.detail(), { status: 409 })
  const moved = library([1])
  moved.client.get = async () => ({ id: 1, libraryId: 2, metadata: { seriesName: 'Tide', seriesNumber: 1 } })
  await assert.rejects(moved.detail(), { status: 409 })
  const shortened = library([1])
  shortened.books.seriesPage = async () => ({ total: 2, items: shortened.rows })
  await assert.rejects(shortened.detail(), { status: 409 })
  const interrupted = library(Array(50).fill(1))
  await assert.rejects(interrupted.detail(0, () => interrupted.requests.length > 0), { status: 409 })
  assert.equal(interrupted.requests.length, 5)
  await assert.rejects(library([]).detail(), { status: 404 })
})

