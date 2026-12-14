import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HTTPError } from '../vendor/club/http.mjs'
import { collections } from '../lib/collections.mjs'

function grimmory() {
  const admins = new Set([1])
  const access = { 1: [1, 2], 2: [1] }
  const books = [
    { id: 10, libraryId: 1 },
    { id: 11, libraryId: 1 },
    { id: 20, libraryId: 2 },
  ]
  let next = 6
  const shelves = [
    { id: 1, name: 'Alice private', userId: 1, publicShelf: false, icon: 'lock', iconType: 'LUCIDE' },
    { id: 2, name: 'Staff picks', userId: 1, publicShelf: true, icon: 'star', iconType: 'CUSTOM_SVG' },
    { id: 3, name: 'Bob reads', userId: 2, publicShelf: false },
    { id: 4, name: 'Kobo', userId: 2, publicShelf: false, icon: 'tablet', iconType: 'LUCIDE' },
    { id: 5, name: 'Alice extras', userId: 1, publicShelf: false },
  ]
  const members = new Map([
    [1, new Set([10])],
    [2, new Set([10, 20])],
    [3, new Set([11, 20])],
    [4, new Set()],
    [5, new Set()],
  ])
  const calls = []

  const readable = (user, shelf) => shelf.publicShelf || shelf.userId === user
  const visible = (user, book) => access[user].includes(book.libraryId)
  const dto = (shelf) => ({ ...shelf, sort: null, bookCount: members.get(shelf.id).size })
  const card = (user, book) => ({
    ...book,
    shelves: shelves.filter((s) => readable(user, s) && members.get(s.id).has(book.id)).map(dto),
  })

  function handle(user, method, path, body) {
    const url = new URL(path, 'http://grimmory/')
    const route = method + ' ' + url.pathname.slice(1)
    const id = Number(url.pathname.split('/')[2])
    const shelf = shelves.find((s) => s.id === id)
    const owner = shelf?.userId === user
    if (route === 'GET users/me') return [200, { id: user, permissions: { admin: admins.has(user) } }]
    if (route === 'GET shelves') return [200, shelves.filter((s) => readable(user, s)).map(dto)]
    if (route === 'POST shelves') {
      if (shelves.some((s) => s.userId === user && s.name.toLowerCase() === body.name.toLowerCase())) return [409]
      if (body.publicShelf && !admins.has(user)) return [403]
      const created = { id: next++, name: body.name, icon: body.icon, iconType: body.iconType, userId: user, publicShelf: body.publicShelf }
      shelves.push(created)
      members.set(created.id, new Set())
      return [201, dto(created)]
    }
    if (/^GET shelves\/\d+$/.test(route)) return shelf && readable(user, shelf) ? [200, dto(shelf)] : [403]
    if (/^PUT shelves\/\d+$/.test(route)) {
      if (!owner) return [403]
      if (body.publicShelf && !admins.has(user)) return [403]
      if (shelf.name === 'Kobo' && body.name !== 'Kobo') return [403]
      Object.assign(shelf, { name: body.name, icon: body.icon, iconType: body.iconType, publicShelf: body.publicShelf })
      return [200, dto(shelf)]
    }
    if (/^DELETE shelves\/\d+$/.test(route)) {
      if (!owner) return [403]
      shelves.splice(shelves.indexOf(shelf), 1)
      return [204]
    }
    if (route === 'POST books/shelves') {
      const own = (ids) => ids.every((sid) => shelves.find((s) => s.id === sid)?.userId === user)
      if (!own(body.shelvesToAssign) || !own(body.shelvesToUnassign)) return [401]
      for (const bookId of body.bookIds)
        for (const [sid, set] of members) {
          if (body.shelvesToUnassign.includes(sid)) set.delete(bookId)
          if (body.shelvesToAssign.includes(sid)) set.add(bookId)
        }
      return [200, books.filter((b) => body.bookIds.includes(b.id)).map((b) => card(user, b))]
    }
    if (route === 'GET books/batch') {
      const ids = url.searchParams.get('ids').split(',').map(Number)
      return [200, books.filter((b) => ids.includes(b.id) && visible(user, b)).map((b) => card(user, b))]
    }
    if (route === 'GET books/facets/shelf') {
      const links = shelves
        .filter((s) => readable(user, s))
        .map((s) => ({ value: String(s.id), properties: { numberOfItems: books.filter((b) => visible(user, b) && members.get(s.id).has(b.id)).length } }))
        .filter((link) => link.properties.numberOfItems)
      return [200, { facets: [{ metadata: { key: 'shelf' }, links: [...links, { value: 'magic:1', properties: { numberOfItems: 9 } }] }] }]
    }
    return [404]
  }

  function client(user) {
    async function request(path, range, signal, method = 'GET', body) {
      calls.push({ user, method, path, body })
      const [status, value] = handle(user, method, path, body)
      return new Response(value === undefined ? null : JSON.stringify(value), { status })
    }
    return {
      user,
      request,
      async get(path) {
        const response = await request(path)
        if (!response.ok) throw new HTTPError(response.status, 'Grimmory declined the request')
        return response.json()
      },
    }
  }

  const catalog = {
    async batch(c, ids) {
      return new Map(books.filter((b) => ids.includes(b.id) && visible(c.user, b)).map((b) => [b.id, b]))
    },
    async page(c, input) {
      return { total: books.filter((b) => visible(c.user, b) && members.get(input.shelf).has(b.id)).length }
    },
  }

  return { alice: client(1), bob: client(2), shelves, members, calls, api: collections(catalog) }
}

async function rejects(promise, status, message) {
  await assert.rejects(promise, (error) => error.status === status && (!message || message.test(error.message)))
}

const mutations = (calls) => calls.filter((call) => call.method !== 'GET')

test('lists readable collections with visible counts and no owner identifiers', async () => {
  const { bob, api } = grimmory()
  const list = await api.list(bob)
  assert.deepEqual(
    list.map(({ id, displayOrder, bookCount, isOwner, public: shared, syncToKobo }) => [id, displayOrder, bookCount, isOwner, shared, syncToKobo]),
    [
      [2, 0, 1, false, true, false],
      [3, 1, 1, true, false, false],
      [4, 2, 0, true, false, true],
    ],
  )
  assert.deepEqual(Object.keys(list[0]).sort(), ['bookCount', 'displayOrder', 'icon', 'iconType', 'id', 'isOwner', 'name', 'public', 'syncToKobo'])
  assert.ok(list.every((item) => !('userId' in item) && !('memberCount' in item)))
})

test('discovers membership for visible books across every listable collection', async () => {
  const { alice, bob, api } = grimmory()
  const bobs = await api.list(bob, [10])
  assert.deepEqual(bobs.map(({ id, memberCount }) => [id, memberCount]), [[2, 1], [3, 0], [4, 0]])
  const alices = await api.list(alice, [10, 20])
  assert.deepEqual(alices.map(({ id, memberCount }) => [id, memberCount]), [[1, 1], [2, 2], [5, 0]])
  await rejects(api.list(bob, [10, 20]), 404, /Book unavailable/)
  await rejects(api.list(bob, []), 400)
  await rejects(api.list(bob, Array.from({ length: 51 }, (_, i) => i + 1)), 400)
})

test('reads only collections Grimmory lets the account read', async () => {
  const { alice, bob, api } = grimmory()
  await rejects(api.detail(bob, 1), 404, /Collection unavailable/)
  await rejects(api.detail(bob, 99), 404)
  const shared = await api.detail(bob, 2)
  assert.equal(shared.isOwner, false)
  assert.equal(shared.bookCount, 1)
  assert.equal((await api.detail(alice, 2)).bookCount, 2)
})

test('rejects edits, deletion and membership changes from non-owners before any mutation', async () => {
  const { bob, calls, api, shelves } = grimmory()
  await rejects(api.change(bob, 2, { name: 'Mine now' }), 403)
  await rejects(api.remove(bob, 2), 403)
  await rejects(api.membership(bob, 2, [10], 'POST'), 403)
  await rejects(api.membership(bob, 1, [10], 'POST'), 404)
  assert.deepEqual(mutations(calls), [])
  assert.equal(shelves.find((s) => s.id === 2).name, 'Staff picks')
})

test('creates private collections and lets only administrators publish', async () => {
  const { alice, bob, calls, api } = grimmory()
  const created = await api.create(bob, { name: '  Summer  ', icon: 'sun', syncToKobo: false, description: '' })
  assert.deepEqual(created, {
    id: 6,
    name: 'Summer',
    icon: 'sun',
    iconType: 'LUCIDE',
    displayOrder: 3,
    bookCount: 0,
    syncToKobo: false,
    isOwner: true,
    public: false,
  })
  assert.deepEqual(mutations(calls).at(-1).body, { name: 'Summer', icon: 'sun', iconType: 'LUCIDE', publicShelf: false })
  const before = mutations(calls).length
  await rejects(api.create(bob, { name: 'Everyone', public: true }), 403, /administrators/)
  await rejects(api.change(bob, 3, { public: true }), 403, /administrators/)
  assert.equal(mutations(calls).length, before)
  assert.equal((await api.create(alice, { name: 'Club pick', public: true })).public, true)
  await rejects(api.create(bob, { name: 'summer' }), 409)
  await rejects(api.create(bob, { name: 'Notes', description: 'Kept elsewhere' }), 400)
  await rejects(api.create(bob, { name: 'Notes', owner: 1 }), 400)
  await rejects(api.create(bob, { name: '   ' }), 400)
})

test('guards the Grimmory Kobo collection while allowing membership changes', async () => {
  const { bob, api, shelves, members } = grimmory()
  await rejects(api.change(bob, 4, { name: 'Reader' }), 403, /renamed/)
  await rejects(api.remove(bob, 4), 403, /Kobo/)
  await rejects(api.create(bob, { name: 'kobo' }), 409, /reserved/)
  await rejects(api.change(bob, 3, { name: 'KOBO' }), 409, /reserved/)
  await rejects(api.change(bob, 3, { syncToKobo: true }), 409)
  const iconOnly = await api.change(bob, 4, { icon: 'book', syncToKobo: true })
  assert.equal(iconOnly.name, 'Kobo')
  assert.equal(iconOnly.syncToKobo, true)
  const added = await api.membership(bob, 4, [10, 11], 'POST')
  assert.equal(added.bookCount, 2)
  assert.deepEqual([...members.get(4)], [10, 11])
  assert.ok(shelves.some((s) => s.id === 4 && s.name === 'Kobo'))
})

test('partial changes preserve icon, icon type and visibility', async () => {
  const { alice, calls, api } = grimmory()
  const changed = await api.change(alice, 2, { name: 'Staff favorites' })
  assert.deepEqual(mutations(calls).at(-1).body, { name: 'Staff favorites', icon: 'star', iconType: 'CUSTOM_SVG', publicShelf: true })
  assert.deepEqual([changed.name, changed.icon, changed.iconType, changed.public, changed.displayOrder], ['Staff favorites', 'star', 'CUSTOM_SVG', true, 1])
  await api.change(alice, 2, { icon: 'heart' })
  assert.deepEqual(mutations(calls).at(-1).body, { name: 'Staff favorites', icon: 'heart', iconType: 'LUCIDE', publicShelf: true })
  await api.change(alice, 2, { icon: null, public: false })
  assert.deepEqual(mutations(calls).at(-1).body, { name: 'Staff favorites', icon: null, iconType: null, publicShelf: false })
  await rejects(api.change(alice, 5, { name: 'alice PRIVATE' }), 409)
  await rejects(api.change(alice, 5, { iconType: 'LUCIDE' }), 400)
})

test('assigns and unassigns idempotently and never touches books the account cannot see', async () => {
  const { bob, calls, api, members } = grimmory()
  for (let i = 0; i < 2; i++) assert.equal((await api.membership(bob, 3, [10, 10], 'POST')).bookCount, 2)
  assert.deepEqual([...members.get(3)].sort(), [10, 11, 20])
  assert.deepEqual(mutations(calls).at(-1).body, { bookIds: [10], shelvesToAssign: [3], shelvesToUnassign: [] })
  for (let i = 0; i < 2; i++) assert.equal((await api.membership(bob, 3, [10], 'DELETE')).bookCount, 1)
  assert.deepEqual(mutations(calls).at(-1).body, { bookIds: [10], shelvesToAssign: [], shelvesToUnassign: [3] })
  const before = mutations(calls).length
  await rejects(api.membership(bob, 3, [20], 'DELETE'), 404, /Book unavailable/)
  await rejects(api.membership(bob, 3, [11, 20], 'POST'), 404)
  await rejects(api.membership(bob, 3, [11], 'PUT'), 405)
  assert.equal(mutations(calls).length, before)
  assert.ok(members.get(3).has(20))
})

test('removes owned collections through Grimmory', async () => {
  const { alice, api, shelves, calls } = grimmory()
  assert.deepEqual(await api.remove(alice, 5), { id: 5 })
  assert.ok(!shelves.some((s) => s.id === 5))
  assert.deepEqual(mutations(calls).at(-1), { user: 1, method: 'DELETE', path: 'shelves/5', body: undefined })
  await rejects(api.detail(alice, 5), 404)
})
