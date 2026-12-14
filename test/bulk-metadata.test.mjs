import { test } from 'node:test'
import assert from 'node:assert/strict'
import { metadataEditor } from '../lib/bulk-metadata.mjs'

const set = value => ({ action: 'set', value })
const add = (...value) => ({ action: 'add', value })
const remove = (...value) => ({ action: 'remove', value })
const clear = { action: 'clear' }

function setup() {
  const books = new Map()
  for (let id = 1; id <= 5; id++) {
    books.set(id, {
      id, libraryId: id, primaryFile: { id, fileName: '/private/secret.epub' },
      metadata: {
        title: 'Atlas ' + id, description: 'Hidden text',
        authors: ['First', 'Second'], authorsLocked: false, publisher: 'House', publisherLocked: false,
        tags: ['New', 'Read'], tagsLocked: false, categories: ['Maps'], categoriesLocked: false,
        moods: [], moodsLocked: false, language: 'en', languageLocked: false, ageRatingLocked: false,
        seriesNameLocked: false, seriesTotalLocked: false, contentRatingLocked: false, publishedDateLocked: false,
      },
    })
  }
  const writes = []
  const client = {
    user: 5, permissions: { canBulkEditMetadata: true },
    async get(path) {
      if (path === 'users/me') return { id: this.user, permissions: this.permissions }
      const book = books.get(Number(path.split('/')[1]))
      if (!book) throw Object.assign(new Error('unavailable'), { status: 403 })
      return structuredClone(book)
    },
    async put(path, request) {
      assert.equal(path, 'books/bulk-edit-metadata')
      writes.push(request)
      for (const id of request.bookIds) {
        const data = books.get(id).metadata
        for (const [key, value] of Object.entries(request)) {
          if (key === 'bookIds' || key.startsWith('merge')) continue
          const clear = key.startsWith('clear')
          const field = clear ? key[5].toLowerCase() + key.slice(6) : key
          const source = field === 'genres' ? 'categories' : field
          const merge = field === 'tags' ? request.mergeTags : field === 'moods' ? request.mergeMoods : request.mergeCategories
          if (clear) data[source] = Array.isArray(data[source]) ? [] : null
          else data[source] = merge && Array.isArray(value) ? [...data[source], ...value] : value
        }
      }
    },
  }
  const editor = metadataEditor(async () => 'single')
  const preview = (changes, bookIds = [1, 2]) => editor.batch(client, { bookIds, changes }, false)
  const apply = async (changes, bookIds = [1, 2], revision) => {
    revision ??= (await preview(changes, bookIds)).revision
    return editor.batch(client, { bookIds, changes, revision }, true)
  }
  return { client, books, writes, preview, apply, editor }
}

test('bulk changes exclude locked fields, preserve ordered authors and merge only additions', async () => {
  const { books, writes, preview, apply } = setup()
  books.get(1).metadata.categoriesLocked = true
  delete books.get(2).metadata.publisherLocked
  books.get(3).metadata.allMetadataLocked = true
  const changes = {
    tags: add('NEW', 'World'), authors: add('Last'), genres: add('History'),
    publisher: clear, language: set('en'), moods: add('Calm'),
  }
  const ids = [1, 2, 3]
  const before = await preview(changes, ids)
  assert.equal(writes.length, 0)
  assert.doesNotMatch(JSON.stringify(before), /secret|Hidden text|identity|primaryFile/)
  assert.deepEqual(before.items[0].fields.find(f => f.key === 'genres'),
    { key: 'genres', before: ['Maps'], after: ['Maps'], status: 'locked' })
  assert.equal(before.items[1].fields.find(f => f.key === 'publisher').status, 'locked')
  const report = await apply(changes, ids, before.revision)
  assert.deepEqual(report.items.map(i => i.status), ['updated', 'updated', 'skipped'])
  assert.deepEqual(writes[0], {
    bookIds: [1], mergeCategories: true, authors: ['Last'], clearPublisher: true,
    mergeMoods: true, moods: ['Calm'], mergeTags: true, tags: ['World'],
  })
  assert.deepEqual(books.get(2).metadata.authors, ['First', 'Second', 'Last'])
  assert.deepEqual(books.get(2).metadata.categories, ['Maps', 'History'])
  assert.equal(books.get(2).metadata.publisher, 'House')
  assert.equal(books.get(1).metadata.publisher, null)
  assert.deepEqual((await apply(changes, ids)).items.map(i => i.status), ['skipped', 'skipped', 'skipped'])
  assert.equal(writes.length, 2)
})

test('author and genre changes with different merge requirements use each exact final list', async () => {
  const { books, writes, apply } = setup()
  books.get(2).metadata.tags = ['Read']
  const report = await apply({
    authors: remove('first'), genres: add('History'), tags: remove('read'), publishedDate: set('2024-02-29'),
    seriesTotal: set(4), ageRating: set(0), contentRating: set('General'),
  })
  assert.deepEqual(report.items.map(i => i.status), ['updated', 'updated'])
  assert.equal(writes[0].mergeCategories, undefined)
  assert.deepEqual(writes[0].authors, ['Second'])
  assert.deepEqual(writes[0].genres, ['History', 'Maps'])
  assert.deepEqual(writes[0].tags, ['New'])
  assert.equal(writes[1].clearTags, true)
  assert.equal(writes[0].ageRating, 0)
})

test('a preview is tied to the account, edits, membership, book identity, values and locks', async () => {
  const { client, books, preview, apply, writes } = setup()
  const changes = { tags: add('Sea') }
  const ids = [1, 2]
  const { revision } = await preview(changes)
  await assert.rejects(apply({ tags: clear }, ids, revision), { status: 409 })
  await assert.rejects(apply(changes, [1], revision), { status: 409 })
  client.user++
  await assert.rejects(apply(changes, ids, revision), { status: 409 })
  client.user--
  const book = books.get(1)
  for (const [object, key, value] of [
    [book.metadata, 'tagsLocked', true], [book.metadata, 'tags', ['Different']], [book.primaryFile, 'id', 4],
    [book, 'libraryId', 4], [book.metadata, 'language', 'fr'],
  ]) {
    const original = object[key]
    object[key] = value
    await assert.rejects(apply(changes, ids, revision), { status: 409 })
    object[key] = original
  }
  books.delete(2)
  await assert.rejects(apply(changes, ids, revision), { status: 403 })
  assert.equal(writes.length, 0)
})

test('invalid fields, unsafe input and unauthorized or demo accounts cannot preview or write', async () => {
  const { client, preview, apply, writes } = setup()
  const changes = { tags: add('Sea') }
  const { revision } = await preview(changes)
  for (const permissions of [{}, { admin: true, demoUser: true }, { canEditMetadata: true }]) {
    client.permissions = permissions
    await assert.rejects(preview(changes), { status: 403 })
    await assert.rejects(apply(changes, [1, 2], revision), { status: 403 })
  }
  client.permissions = { admin: true }
  for (const ids of [[], [1, 1], ['1'], [0], Array.from({ length: 51 }, (_, i) => i + 1)])
    await assert.rejects(preview(changes, ids), { status: 400 })
  for (const invalid of [
    {}, null, { title: set('X') }, { language: set('x'.repeat(11)) }, { publisher: set('<script>') },
    { contentRating: set('x'.repeat(21)) }, { author: add('X') }, { seriesTotal: set(0) },
    { tags: add('a,b') }, { tags: add('A', ' a ') }, { tags: add() }, { authors: set('Not a list') },
    { ageRating: set(256) }, { seriesName: add('Wrong') }, { publisher: { ...clear, value: 'Incorrect' } },
    { publishedDate: set('2023-02-29') }, { tags: { ...add('Sea'), lock: false } }, { bookIds: clear },
  ]) await assert.rejects(preview(invalid), { status: 400 })
  assert.equal(writes.length, 0)
})

test('read-back reports partial, ignored, mismatched and unavailable updates independently', async () => {
  const { client, books, apply, writes } = setup()
  const save = client.put
  client.put = async (path, body) => {
    await save(path, body)
    books.get(2).metadata.publisher = 'House'
    Object.assign(books.get(3).metadata, { publisher: 'House', language: 'en' })
    books.get(4).metadata.tags = []
    books.delete(5)
  }
  const result = await apply({ publisher: set('Press'), language: set('fr') }, [1, 2, 3, 4, 5])
  assert.equal(writes.length, 1)
  assert.deepEqual(result.items.map(i => i.status), ['updated', 'partial', 'failed', 'unverified', 'unverified'])
})

test('an interrupted write is never replayed and later groups are not attempted', async () => {
  const { client, books, apply, writes } = setup()
  books.get(2).metadata.tags = ['Read']
  const save = client.put
  client.put = async (...args) => {
    await save(...args)
    throw new Error('upstream timeout')
  }
  const report = await apply({ tags: remove('read') })
  assert.deepEqual(report.items.map(i => i.status), ['unverified', 'notAttempted'])
  assert.equal(writes.length, 1)
})

test('overlapping Enve single and batch edits are refused until the active write ends', async () => {
  const { client, apply, editor, preview } = setup()
  const entered = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const write = client.put
  client.put = async (...args) => {
    entered.resolve()
    await resume.promise
    return write(...args)
  }
  const changes = { tags: add('Sea') }
  const { revision } = await preview(changes)
  const pending = apply(changes, [1, 2], revision)
  await entered.promise
  await assert.rejects(apply(changes, [1, 2], revision), { status: 409 })
  await assert.rejects(editor.single(client, {}, 2, {}), { status: 409 })
  assert.equal(await editor.single(client, {}, 3, {}), 'single')
  resume.resolve()
  await pending
  assert.equal(await editor.single(client, {}, 2, {}), 'single')
})
