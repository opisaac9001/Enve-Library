import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile, appendFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { uploads } from '../lib/uploads.mjs'
import { acquisitionImporter } from '../lib/acquisition-import.mjs'
import { archive } from './epub-fixture.mjs'

const PREFIX = '/downloads/complete'

function bytes(head, size, seed = 1) {
  const body = Buffer.alloc(size)
  let state = seed
  for (let i = 0; i < size; i++) body[i] = (state = (state * 1103515245 + 12345) >>> 0) >>> 24
  Buffer.from(head, 'latin1').copy(body)
  return body
}
const epub = (size = 50000, seed) => bytes('PK\x03\x04mimetypeapplication/epub+zip', size, seed)
const m4b = (size = 40000) => bytes('\0\0\0\x20ftypM4B ', size, 7)

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'enve-acquire-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const put = async (relative, content) => {
    await mkdir(join(root, relative, '..'), { recursive: true })
    await writeFile(join(root, relative), content)
  }
  return { root, put, downloader: { pathPrefix: PREFIX, localRoot: root } }
}

function grimmory(options = {}) {
  const state = { uploads: [], requests: [], refreshed: [], books: options.books ?? [], files: options.files ?? {} }
  const client = {
    user: 3,
    async get(path) {
      if (path === 'users/me') return { id: 3, permissions: { canUpload: true, canManageLibrary: true } }
      if (path === 'app/users/me') return { maxFileUploadSizeMb: 5 }
      if (path === 'libraries') return [{ id: 7, paths: [{ id: 70 }], allowedFormats: [] }]
      if (path.startsWith('books/page?')) {
        const params = new URLSearchParams(path.slice(11))
        state.pages = [...(state.pages ?? []), params]
        const page = Number(params.get('page'))
        const size = Number(params.get('size'))
        return { page: { number: page, totalElements: state.books.length }, content: state.books.slice(page * size, page * size + size) }
      }
      if (/^books\/\d+$/.test(path)) return options.details?.[path]
      throw new Error('unexpected ' + path)
    },
    async put(path) {
      state.refreshed.push(path)
    },
    async upload(path, open) {
      const { body } = open()
      const chunks = []
      for await (const chunk of body) chunks.push(chunk)
      const sent = Buffer.concat(chunks)
      const start = sent.indexOf('\r\n\r\n') + 4
      state.uploads.push({ path, content: sent.subarray(start, sent.lastIndexOf('\r\n--')) })
      return options.reply ?? { status: 204, text: '' }
    },
    async request(path, range) {
      state.requests.push({ path, range })
      const content = state.files[path.replace(/\?.*$/, '')]
      if (options.ignoreRange || !range) return new Response(content, { status: 200 })
      const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(range)
      const end = Math.min(Number(b), content.length - 1)
      const total = options.total ?? content.length
      return new Response(content.subarray(Number(a), end + 1), {
        status: 206,
        headers: { 'content-range': `bytes ${a}-${end}/${total}`, 'content-length': String(end - Number(a) + 1) },
      })
    },
  }
  return { client, state }
}

function importer(options) {
  const { client, state } = grimmory(options)
  return { state, api: acquisitionImporter({ getClient: async () => client, uploads: uploads({ reserveBytes: 0 }) }) }
}

async function rejects(promise, code, root) {
  const error = await promise.then(() => assert.fail('expected rejection'), (error) => error)
  assert.equal(error.code, code, error.stack)
  if (root) assert.ok(!error.message.includes(root) && !error.message.includes(PREFIX), error.message)
  return error
}

const book = (id, size, extra = {}) => ({
  id, libraryId: 7, libraryPath: { id: 70 }, addedOn: '2026-12-12T10:00:00Z',
  primaryFile: { id: id * 10, bookType: 'EPUB', fileName: 'Book.epub', fileSizeKb: Math.floor(size / 1024) },
  ...extra,
})

test('a bundle review offers eligible loose files and extracts only the selected book from a ZIP', async (t) => {
  const { root, put, downloader } = await fixture(t)
  const { client, state } = grimmory()
  const reviewDirectory = join(root, 'stage')
  const api = acquisitionImporter({ getClient: async () => client, uploads: uploads(), reviewDirectory })
  const destination = { libraryId: 7, pathId: 70 }
  const archived = epub(12800, 3)
  const zipContents = archive([['First/Volume One.epub', epub(12600)], ['Second/Volume Two.epub', archived],
    ['Extras/Preview Sample.epub', epub(1000)], ['Subfolder/Other.zip', archive([['Nested.epub', epub(1050)]])]])
  await put('Completed/Print draft.epub', epub(14000))
  await put('Completed/Extras/Extras.7z', Buffer.alloc(100))
  await put('Completed/Extras/The collection.zip', zipContents)
  await put('Completed/Large.zip', archive(Array.from({ length: 201 }, (_, index) => [index + '.epub', epub(120)])))
  const status = { directory: PREFIX + '/Completed' }
  const { choices, unsupportedArchives } = await api.reviewFiles(downloader, status, 'ebook', destination)
  assert.deepEqual(choices.map(({ name, folder, archive }) => [name, folder, archive]), [
    ['Print draft.epub', '', undefined],
    ['Volume One.epub', 'First', 'Extras/The collection.zip'],
    ['Volume Two.epub', 'Second', 'Extras/The collection.zip'],
  ])
  assert.deepEqual(unsupportedArchives, [
    { name: 'Large.zip', format: 'zip', message: 'The ZIP has too many books to review with this download' },
    { name: 'Extras/Extras.7z', format: '7z' },
  ])

  const id = createHash('sha256').update('selected').digest('hex')
  const requestId = randomUUID()
  const selected = { ...choices[2], id }
  const stored = await api.prepareSelected(selected, { requestId })
  assert.equal(stored.filename, 'Volume Two.epub')
  assert.deepEqual(await readFile(stored.path), archived)
  assert.deepEqual(await readdir(join(reviewDirectory, requestId)), [id + '.epub'])
  await api.store(stored, destination)
  assert.deepEqual(state.uploads[0].content, archived)
  await api.tidy()
  assert.deepEqual(await readdir(reviewDirectory), [])
  assert.deepEqual(await readFile(join(root, 'Completed/Extras/The collection.zip')), zipContents)
  assert.ok((await readdir(join(root, 'Completed'))).includes('Print draft.epub'))
})

test('bundle review rejects unsafe ZIP entries and refuses a selection after the source changes', async (t) => {
  const { root, put, downloader } = await fixture(t)
  const { client } = grimmory()
  const reviewDirectory = join(root, 'stage')
  const api = acquisitionImporter({ getClient: async () => client, uploads: uploads(), reviewDirectory })
  const destination = { libraryId: 7, pathId: 70 }
  await put('Bundle/A.epub', epub())
  await put('Bundle/Bad.zip', archive([['Safe.epub', epub(2048)], ['../invalid.epub', epub(2048)]]))
  const damaged = archive([['Book.epub', epub(1024)]])
  damaged.writeUInt32LE(1234, damaged.indexOf(Buffer.from([0x50, 0x4b, 1, 2])) + 16)
  await put('Bundle/Corrupt.zip', damaged)
  const { choices, unsupportedArchives } = await api.reviewFiles(downloader, { directory: PREFIX + '/Bundle' }, 'ebook', destination)
  assert.equal(unsupportedArchives.length, 1)
  assert.equal(unsupportedArchives[0].name, 'Bad.zip')
  assert.ok(!unsupportedArchives[0].message.includes(root))
  const requestId = randomUUID()
  const [loose, corrupt] = choices.map(choice => ({ id: 'a'.repeat(64), ...choice }))
  await assert.rejects(api.prepareSelected(corrupt, { requestId }), /failed its integrity check/)
  assert.deepEqual(await readdir(reviewDirectory), [])
  await put('Bundle/A.epub', epub(50000, 2))
  await rejects(api.prepareSelected(loose, { requestId }), 'source_changed', root)
})

test('recovery checks the whole uploaded file and checks the original destination folder', async t => {
  const { root, put, downloader } = await fixture(t)
  const content = epub(55000)
  const similar = Buffer.from(content)
  similar[8000] ^= 1
  await put('Complete/Selected.epub', content)
  const { client, state } = grimmory({
    books: [book(11, content.length), book(12, content.length, { libraryPath: undefined }),
      book(13, content.length, { libraryPath: undefined })],
    details: { 'books/12': book(12, content.length, { libraryPath: { id: 71 } }), 'books/13': book(13, content.length) },
    files: { 'books/11/content': similar, 'books/12/content': content, 'books/13/content': content },
  })
  const api = acquisitionImporter({ getClient: async () => client, uploads: uploads({ directory: root, reserveBytes: 0 }) })
  const target = { libraryId: 7, pathId: 70 }
  const record = await api.prepare(downloader, { directory: PREFIX + '/Complete' }, 'ebook')
  await api.store(record, target, { beforeSend(sha256) {
    assert.equal(state.uploads.length, 0)
    record.sha256 = sha256
  } })
  assert.equal(record.sha256, createHash('sha256').update(content).digest('hex'))
  assert.equal(await api.find(record, target, undefined, { reconcile: true }), 13)
  assert.deepEqual(state.requests.filter(({ range }) => !range).map(({ path }) => path), [
    'books/11/content?bookType=EPUB', 'books/13/content?bookType=EPUB',
  ])
})

test('prepare selects the one book file from an explicit file list', async (t) => {
  const { root, put, downloader } = await fixture(t)
  const content = epub()
  await put('job/The Book.epub', content)
  await put('job/cover.jpg', 'x')
  await put('job/metadata.opf', 'x')
  const { api } = importer()
  const record = await api.prepare(downloader, {
    files: [
      { path: PREFIX + '/job/The Book.epub', bytes: content.length },
      { path: PREFIX + '/job/cover.jpg' },
      { path: PREFIX + '/job/metadata.opf' },
      { path: PREFIX + '/job/The Book sample.epub' },
      { path: PREFIX + '/job/extras.zip' },
    ],
  }, 'ebook')
  assert.equal(record.path, root + '/job/The Book.epub')
  assert.equal(record.root, root)
  assert.equal(record.filename, 'The Book.epub')
  assert.equal(record.bytes, content.length)
  assert.equal(record.format, 'epub')
  assert.match(record.fingerprint, /^sha256:[0-9a-f]{64}$/)
  assert.equal((await api.prepare(downloader, { directory: PREFIX + '/job/The Book.epub' }, 'ebook')).fingerprint, record.fingerprint)
})

test('prepare scans a job directory within bounds and sanitizes the upload name', async (t) => {
  const { put, downloader } = await fixture(t)
  await put('job/nested/deeper/Na"me‮.m4b', m4b())
  await put('job/__MACOSX/._Name.m4b', 'junk')
  await put('job/.hidden/Other.m4b', m4b())
  await put('job/folder.jpg', 'x')
  await put('job/book.epub', epub())
  const { api } = importer()
  const record = await api.prepare(downloader, { directory: PREFIX + '/job/' }, 'audiobook')
  assert.equal(record.filename, 'Na_me_.m4b')
  assert.equal(record.format, 'm4b')
})

test('prepare rejects locations outside the mapped folder without exposing paths', async (t) => {
  const { root, downloader } = await fixture(t)
  const { api } = importer()
  for (const path of ['/downloads/completed/x.epub', '/elsewhere/x.epub', PREFIX, PREFIX + '/'])
    await rejects(api.prepare(downloader, { files: [{ path }] }, 'ebook'), 'outside_root', root)
  for (const path of [PREFIX + '/../x.epub', PREFIX + '//x.epub', PREFIX + '/./x.epub', 'relative/x.epub', PREFIX + '/a\0.epub'])
    await rejects(api.prepare(downloader, { files: [{ path }] }, 'ebook'), 'invalid_path', root)
  await rejects(api.prepare({ ...downloader, localRoot: 'relative' }, { directory: PREFIX + '/x' }, 'ebook'), 'invalid_path')
  await rejects(api.prepare(downloader, {}, 'ebook'), 'invalid_status')
  await rejects(api.prepare(downloader, { files: Array.from({ length: 1001 }, () => ({ path: PREFIX + '/a.txt' })) }, 'ebook'), 'invalid_status')
})

test('prepare refuses links at every level and special files', async (t) => {
  const { root, put, downloader } = await fixture(t)
  const outside = await realpath(await mkdtemp(join(tmpdir(), 'enve-outside-')))
  t.after(() => rm(outside, { recursive: true, force: true }))
  await writeFile(join(outside, 'secret.epub'), epub())
  await mkdir(join(root, 'linkfile'))
  await symlink(join(outside, 'secret.epub'), join(root, 'linkfile/book.epub'))
  await symlink(outside, join(root, 'linkdir'))
  await mkdir(join(root, 'nested'))
  await symlink(outside, join(root, 'nested/inner'))
  await put('fifo/cover.jpg', 'x')
  execFileSync('mkfifo', [join(root, 'fifo/book.epub')])
  const { api } = importer()

  await rejects(api.prepare(downloader, { files: [{ path: PREFIX + '/linkfile/book.epub' }] }, 'ebook'), 'unsafe_entry', root)
  await rejects(api.prepare(downloader, { files: [{ path: PREFIX + '/linkdir/secret.epub' }] }, 'ebook'), 'unsafe_entry', root)
  await rejects(api.prepare(downloader, { directory: PREFIX + '/linkdir' }, 'ebook'), 'unsafe_entry', root)
  await rejects(api.prepare(downloader, { directory: PREFIX + '/nested' }, 'ebook'), 'unsafe_entry', root)
  await rejects(api.prepare(downloader, { directory: PREFIX + '/fifo' }, 'ebook'), 'unsafe_entry', root)
  await rejects(api.prepare(downloader, { files: [{ path: PREFIX + '/fifo/book.epub' }] }, 'ebook'), 'unsafe_entry', root)
})

test('prepare sends ambiguous or unusable downloads to manual review', async (t) => {
  const { root, put, downloader } = await fixture(t)
  await put('two/a.epub', epub())
  await put('two/b.pdf', bytes('%PDF-1.7', 3000))
  await put('tracks/01.mp3', bytes('ID3', 3000))
  await put('tracks/02.mp3', bytes('ID3', 3000))
  await put('packed/book.rar', 'Rar!')
  await put('packed/book.r00', 'x')
  await put('fake/book.epub', bytes('not a zip', 3000))
  await put('tiny/book.pdf', '%PDF-1.4')
  await put('deep/1/2/3/4/5/book.epub', epub())
  const { api } = importer()
  const cases = [
    [{ directory: PREFIX + '/two' }, 'ebook', 'multiple_files'],
    [{ directory: PREFIX + '/tracks' }, 'audiobook', 'multiple_files'],
    [{ directory: PREFIX + '/packed' }, 'ebook', 'archive_only'],
    [{ directory: PREFIX + '/tracks' }, 'ebook', 'no_supported_file'],
    [{ directory: PREFIX + '/fake' }, 'ebook', 'signature_mismatch'],
    [{ directory: PREFIX + '/tiny' }, 'ebook', 'invalid_file'],
    [{ directory: PREFIX + '/deep' }, 'ebook', 'too_many_entries'],
  ]
  for (const [status, kind, code] of cases) {
    const error = await rejects(api.prepare(downloader, status, kind), code, root)
    assert.equal(error.terminal, true)
  }
  const incomplete = await rejects(api.prepare(downloader, { files: [{ path: PREFIX + '/two/a.epub', bytes: 1 }] }, 'ebook'), 'source_incomplete', root)
  assert.equal(incomplete.terminal, false)
  const missing = await rejects(api.prepare(downloader, { directory: PREFIX + '/gone' }, 'ebook'), 'source_missing', root)
  assert.equal(missing.terminal, false)
})

test('store streams the verified file through the upload service', async (t) => {
  const { root, put, downloader } = await fixture(t)
  const content = epub(300000)
  await put('job/Book.epub', content)
  const { api, state } = importer()
  const record = await api.prepare(downloader, { directory: PREFIX + '/job' }, 'ebook')
  const result = await api.store(record, { libraryId: 7, pathId: 70 })
  assert.deepEqual(result, { uploaded: true, filename: 'Book.epub', scanRequired: true })
  assert.equal(state.uploads[0].path, 'files/upload?libraryId=7&pathId=70')
  assert.ok(state.uploads[0].content.equals(content))
  assert.ok(!JSON.stringify(result).includes(root))
})

test('store refuses a file that changed after preparation', async (t) => {
  const { root, put, downloader } = await fixture(t)
  await put('job/Book.epub', epub())
  const { api, state } = importer()
  const record = await api.prepare(downloader, { directory: PREFIX + '/job' }, 'ebook')
  await appendFile(join(root, 'job/Book.epub'), 'more')
  await rejects(api.store(record, { libraryId: 7, pathId: 70 }), 'source_changed', root)
  await put('job/Book.epub', epub(50000, 2))
  await rejects(api.store(record, { libraryId: 7, pathId: 70 }), 'source_changed', root)
  await rm(join(root, 'job/Book.epub'))
  await symlink(join(root, 'job'), join(root, 'job/Book.epub'))
  await rejects(api.store(record, { libraryId: 7, pathId: 70 }), 'unsafe_entry', root)
  await assert.rejects(api.store({ ...record, path: '/etc/passwd.epub' }, { libraryId: 7, pathId: 70 }), { status: 400 })
  assert.equal(state.uploads.length, 0)
})

test('store reports duplicate and uncertain uploads for verification', async (t) => {
  const { put, downloader } = await fixture(t)
  await put('job/Book.epub', epub())
  for (const [reply, recover] of [[{ status: 409, text: '{}' }, 'duplicate'], [{ status: 500, text: '{}' }, 'uncertain']]) {
    const { api } = importer({ reply })
    const record = await api.prepare(downloader, { directory: PREFIX + '/job' }, 'ebook')
    assert.deepEqual(await api.store(record, { libraryId: 7, pathId: 70 }), { uploaded: false, recover })
  }
  const { api } = importer({ reply: { status: 403, text: '{}' } })
  const record = await api.prepare(downloader, { directory: PREFIX + '/job' }, 'ebook')
  await assert.rejects(api.store(record, { libraryId: 7, pathId: 70 }), { status: 403 })
})

test('scan refreshes the destination library', async () => {
  const { api, state } = importer()
  assert.deepEqual(await api.scan({ libraryId: 7, pathId: 70 }), { scanned: true })
  assert.deepEqual(state.refreshed, ['libraries/7/refresh'])
  await assert.rejects(api.scan({ libraryId: 9, pathId: 70 }), { status: 404 })
})

test('managed imports are already indexed and need no source folder scan', async () => {
  const api = acquisitionImporter({ getClient: async () => ({ ingest() {} }) })
  assert.deepEqual(await api.scan({ libraryId: 7, pathId: 70 }), { scanned: false })
})

test('find confirms the uploaded book by exact size and sampled bytes', async (t) => {
  const { put, downloader } = await fixture(t)
  const content = epub(70000)
  await put('job/Book.epub', content)
  const lookalike = epub(70000, 9)
  const books = [
    book(1, 70000),
    book(2, 70000, { libraryPath: { id: 71 } }),
    book(3, 70000, { alternativeFormats: [{ id: 31, bookType: 'EPUB', fileName: 'x.epub', fileSizeKb: 68 }] }),
    book(4, 90000),
    book(5, 70000),
    book(6, 70000, { addedOn: '2026-12-01T00:00:00Z' }),
  ]
  const { api, state } = importer({ books, files: { 'books/1/content': lookalike, 'books/5/content': content, 'books/6/content': content } })
  const record = await api.prepare(downloader, { directory: PREFIX + '/job' }, 'ebook')
  assert.equal(await api.find(record, { libraryId: 7, pathId: 70 }, '2026-12-12T09:59:00Z'), 5)
  const params = state.pages[0]
  assert.deepEqual(params.getAll('facet'), ['library:7', 'file_type:EPUB'])
  assert.equal(params.get('sort'), '-addedOn')
  assert.deepEqual([...new Set(state.requests.map(({ path }) => path))], ['books/1/content?bookType=EPUB', 'books/5/content?bookType=EPUB'])
  assert.deepEqual(state.requests.filter(({ path }) => path.startsWith('books/5')).map(({ range }) => range), [
    'bytes=0-4095', 'bytes=32952-37047', 'bytes=65904-69999',
  ])
})

test('find stops at the start time and returns null without exact evidence', async (t) => {
  const { put, downloader } = await fixture(t)
  const content = epub(70000)
  await put('job/Book.epub', content)
  const record = await (importer().api).prepare(downloader, { directory: PREFIX + '/job' }, 'ebook')
  const old = [book(6, 70000, { addedOn: '2026-12-01T00:00:00Z' })]

  const bounded = importer({ books: old, files: { 'books/6/content': content } })
  assert.equal(await bounded.api.find(record, { libraryId: 7, pathId: 70 }, '2026-12-12T09:59:00Z'), null)
  assert.equal(bounded.state.requests.length, 0)
  assert.equal(await bounded.api.find(record, { libraryId: 7, pathId: 70 }), 6)

  for (const options of [{ ignoreRange: true }, { total: 70001 }]) {
    const { api } = importer({ books: old, files: { 'books/6/content': content }, ...options })
    assert.equal(await api.find(record, { libraryId: 7, pathId: 70 }), null)
  }
  const many = Array.from({ length: 400 }, (_, i) => book(100 + i, 70000))
  const capped = importer({ books: many, files: Object.fromEntries(many.map(({ id }) => ['books/' + id + '/content', epub(70000, 3)])) })
  assert.equal(await capped.api.find(record, { libraryId: 7, pathId: 70 }), null)
  assert.equal(new Set(capped.state.requests.map(({ path }) => path)).size, 8)
  assert.equal(capped.state.pages.length, 1)
})

test('find verifies a single-file audiobook through the stream endpoint', async (t) => {
  const { put, downloader } = await fixture(t)
  const content = m4b(5000)
  await put('job/Book.m4b', content)
  const audio = (id, extra) => book(id, 5000, {
    primaryFile: { id: 1, bookType: 'AUDIOBOOK', fileName: 'Book.m4b', fileSizeKb: 4, ...extra },
  })
  const { api, state } = importer({
    books: [audio(8, { folderBased: true }), audio(9)],
    files: { 'audiobooks/9/stream': content },
  })
  const record = await api.prepare(downloader, { directory: PREFIX + '/job' }, 'audiobook')
  assert.equal(await api.find(record, { libraryId: 7, pathId: 70 }), 9)
  assert.deepEqual(state.pages[0].getAll('facet'), ['library:7', 'file_type:AUDIOBOOK'])
  assert.deepEqual(state.requests.map(({ path, range }) => path + ' ' + range), [
    'audiobooks/9/stream?bookType=AUDIOBOOK bytes=0-4095', 'audiobooks/9/stream?bookType=AUDIOBOOK bytes=452-4547',
    'audiobooks/9/stream?bookType=AUDIOBOOK bytes=904-4999',
  ])
})

test('prepare assembles numbered discs once, uploads one file and cleans only private staging', async (t) => {
  const { root, put, downloader } = await fixture(t)
  const first = bytes('ID3', 1000, 2)
  const second = bytes('ID3', 1000, 3)
  const third = bytes('ID3', 1000, 4)
  await put('job/CD 1/01 - Arrival.mp3', first)
  await put('job/CD 1/02 - Crossing.mp3', second)
  await put('job/CD 2/01 - Return.mp3', third)
  await put('job/cover.jpg', 'fixture')
  const { client, state } = grimmory()
  const audioDirectory = join(root, 'processed')
  const completed = m4b()
  let assemblies = 0
  const api = acquisitionImporter({
    getClient: async () => client,
    uploads: uploads({ reserveBytes: 0 }),
    audioDirectory,
    async assemble({ directory, title, tracks }) {
      assemblies++
      assert.equal(title, 'A Requested Audiobook')
      assert.deepEqual(tracks.map((track) => track.title), ['Arrival', 'Crossing', 'Return'])
      assert.equal(tracks.every((track) => track.path.startsWith(directory + '/track-') && track.sizeBytes === 1000), true)
      const output = join(directory, 'export.m4b')
      await writeFile(output, completed)
      return output
    },
  })
  const status = { directory: PREFIX + '/job' }
  const request = { requestId: 'a1111111-1111-4111-8111-111111111111', title: 'A Requested Audiobook' }
  const record = await api.prepare(downloader, status, 'audiobook', request)
  assert.equal(record.filename, 'A Requested Audiobook.m4b')
  assert.deepEqual(await api.prepare(downloader, status, 'audiobook', request), record)
  assert.equal(assemblies, 1)
  await api.tidy(id => id === request.requestId)
  await api.store(record, { libraryId: 7, pathId: 70 })
  assert.deepEqual(state.uploads[0].content, completed)
  await api.tidy()
  await rejects(api.store(record, { libraryId: 7, pathId: 70 }), 'source_missing')
  const source = await api.prepare(downloader, { files: [{ path: PREFIX + '/job/CD 2/01 - Return.mp3' }] }, 'audiobook')
  assert.equal(source.bytes, third.length)
})

test('unlabelled, gapped or duplicate audiobook tracks are held for manual review', async (t) => {
  const { root, put, downloader } = await fixture(t)
  for (const name of ['01 - Start.mp3', '03 - Finish.mp3', 'Chapter 01 - Duplicate.mp3', 'Unknown.mp3'])
    await put(name, bytes('ID3', 1000))
  const api = acquisitionImporter({
    audioDirectory: join(root, 'processed'),
    assemble: async () => assert.fail('ambiguous tracks should not be assembled'),
  })
  const request = { requestId: 'a1111111-1111-4111-8111-111111111111' }
  for (const name of ['03 - Finish.mp3', 'Chapter 01 - Duplicate.mp3', 'Unknown.mp3']) {
    const status = { files: ['01 - Start.mp3', name].map((name) => ({ path: PREFIX + '/' + name })) }
    await rejects(api.prepare(downloader, status, 'audiobook', request), 'audio_order', root)
  }
})

test('reviewed audio combines loose and ZIP tracks in the chosen order without changing the source', async t => {
  const { root, put, downloader } = await fixture(t)
  const { client } = grimmory()
  const first = bytes('ID3', 2000, 2)
  const last = bytes('fLaC', 1900, 4)
  const middle = bytes('OggS', 1800, 3)
  const bundle = archive([['Part 10/End.flac', last], ['Part 2/Middle.ogg', middle], ['Bonus/Sample.mp3', first]])
  await put('job/Set.zip', bundle)
  await put('job/Start.mp3', first)
  await put('job/Outtake.mp3', bytes('ID3', 3000))
  const assembly = []
  const audioDirectory = join(root, 'processed')
  const options = {
    getClient: async () => client, uploads: uploads(), audioDirectory, reviewDirectory: join(root, 'review'),
    async assemble({ tracks, directory, title, reviewed }) {
      assert.equal(reviewed, true)
      assert.equal(title, 'Chosen title')
      assembly.push({ names: tracks.map(t => t.title), contents: await Promise.all(tracks.map(t => readFile(t.path))) })
      const output = join(directory, 'export.m4b')
      await writeFile(output, m4b())
      return output
    },
  }
  const api = acquisitionImporter(options)
  const status = { directory: PREFIX + '/job' }
  const request = { requestId: randomUUID() }
  const destination = { libraryId: 7, pathId: 70 }
  await rejects(api.prepare(downloader, status, 'audiobook', request), 'archive_only')
  const { choices, canAssemble } = await api.reviewFiles(downloader, status, 'audiobook', destination)
  assert.ok(canAssemble)
  assert.deepEqual(choices.map(f => f.name), ['Outtake.mp3', 'Start.mp3', 'Middle.ogg', 'End.flac'])
  assert.deepEqual(choices.filter(f => f.trackOnly).map(f => f.name), ['Middle.ogg', 'End.flac'])
  const selection = { id: 'a'.repeat(64), title: 'Chosen title', tracks: choices.slice(1) }
  const saved = await api.prepareSelected(selection, request)
  assert.equal(saved.filename, 'Chosen title.m4b')
  assert.deepEqual(await acquisitionImporter(options).prepareSelected(selection, request), saved)
  assert.deepEqual(assembly, [{ names: ['Start', 'Middle', 'End'], contents: [first, middle, last] }])
  const reordered = { ...selection, id: 'b'.repeat(64), tracks: [...selection.tracks].reverse() }
  assert.notEqual((await api.prepareSelected(reordered, request)).path, saved.path)
  assert.deepEqual(assembly[1].contents, [last, middle, first])
  assert.deepEqual(await readFile(join(root, 'job/Set.zip')), bundle)
  await api.tidy()
  assert.deepEqual(await readdir(audioDirectory), [])
  await put('job/Set.zip', archive([['Part 10/End.flac', first]]))
  await rejects(api.prepareSelected(selection, request), 'source_changed', root)
  assert.deepEqual(await readdir(audioDirectory), [])
  assert.equal(assembly.length, 2)
  const noEncoder = acquisitionImporter({ ...options, assemble: undefined })
  const review = await noEncoder.reviewFiles(downloader, status, 'audiobook', destination)
  assert.equal(review.canAssemble, false)
  assert.deepEqual(review.choices.map(f => f.name), ['Outtake.mp3', 'Start.mp3'])
})

test('a damaged member prevents the entire reviewed audiobook from reaching the encoder', async t => {
  const { root, put, downloader } = await fixture(t)
  const { client } = grimmory()
  const tracks = [bytes('ID3', 800, 2), bytes('ID3', 800, 3)]
  const damaged = archive([['One.mp3', tracks[0]], ['Two.mp3', tracks[1]]])
  const at = damaged.indexOf(tracks[1])
  assert.ok(at > 0)
  damaged[at + 100] ^= 1
  await put('job/Two.zip', damaged)
  const audioDirectory = join(root, 'assembly')
  const api = acquisitionImporter({
    getClient: async () => client, uploads: uploads(), reviewDirectory: join(root, 'review'), audioDirectory,
    assemble: async () => assert.fail('corrupt tracks must not be assembled'),
  })
  const { choices } = await api.reviewFiles(downloader, { directory: PREFIX + '/job' }, 'audiobook', { libraryId: 7, pathId: 70 })
  const selection = { id: 'd'.repeat(64), title: 'Two', tracks: choices }
  await assert.rejects(api.prepareSelected(selection, { requestId: randomUUID() }), /integrity check/)
  assert.deepEqual(await readdir(audioDirectory), [])
})

const audio = { skip: ['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0) }

async function sound(root, relative, n, tags) {
  const path = join(root, relative)
  await mkdir(join(path, '..'), { recursive: true })
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=' + n * 150 + ':duration=1',
    ...['artist=Robin West', 'title=Wave ' + n, ...tags].flatMap(tag => ['-metadata', tag]), path])
  return readFile(path)
}

function taggedImporter(root) {
  const assembled = []
  const audioDirectory = join(root, 'processed')
  const api = acquisitionImporter({
    getClient: async () => grimmory().client,
    uploads: uploads({ reserveBytes: 0 }),
    audioDirectory,
    async assemble({ directory, tracks, reviewed }) {
      assert.equal(reviewed, false)
      assert.ok(tracks.every(track => track.path.startsWith(directory + '/') && track.format === 'mp3'))
      assembled.push(await Promise.all(tracks.map(track => readFile(track.path))))
      const output = join(directory, 'export.m4b')
      await writeFile(output, m4b())
      return output
    },
  })
  return { api, audioDirectory, assembled }
}

test('automatic assembly orders unnumbered MP3 downloads by album, disc and track tags', audio, async t => {
  const { root, downloader } = await fixture(t)
  const single = {
    Closing: await sound(root, 'Harbor/Closing.mp3', 1, ['album=Harbor Lights', 'track=1/3']),
    Opening: await sound(root, 'Harbor/Opening.mp3', 2, ['album= HARBOR lights', 'track=2/3']),
    Anchor: await sound(root, 'Harbor/Anchor.mp3', 3, ['album=harbor lights', 'track=3/3']),
  }
  const discs = {
    Lantern: await sound(root, 'Glass/Lantern.mp3', 4, ['album=Sea Glass', 'track=1/2', 'disc=1/2']),
    Harbor: await sound(root, 'Glass/Harbor.mp3', 5, ['album=SEA GLASS', 'track=2/2', 'disc=1/2']),
    Anchor: await sound(root, 'Glass/Anchor.mp3', 6, ['album=Sea Glass', 'track=1/1', 'disc=2/2']),
  }
  await writeFile(join(root, 'Harbor/cover.jpg'), 'fixture')
  const { api, assembled } = taggedImporter(root)

  const harbor = { requestId: randomUUID(), title: 'Harbor Lights' }
  const record = await api.prepare(downloader, { directory: PREFIX + '/Harbor' }, 'audiobook', harbor)
  assert.equal(record.filename, 'Harbor Lights.m4b')
  assert.equal(record.format, 'm4b')
  assert.deepEqual(assembled[0], [single.Closing, single.Opening, single.Anchor])
  assert.deepEqual(await api.prepare(downloader, { directory: PREFIX + '/Harbor' }, 'audiobook', harbor), record)
  assert.equal(assembled.length, 1)

  const listed = ['Anchor', 'Harbor', 'Lantern'].map(name => ({ path: PREFIX + '/Glass/' + name + '.mp3' }))
  await api.prepare(downloader, { files: listed }, 'audiobook', { requestId: randomUUID(), title: 'Sea Glass' })
  assert.deepEqual(assembled[1], [discs.Lantern, discs.Harbor, discs.Anchor])

  for (const [name, content] of Object.entries(single)) assert.deepEqual(await readFile(join(root, 'Harbor', name + '.mp3')), content)
  for (const [name, content] of Object.entries(discs)) assert.deepEqual(await readFile(join(root, 'Glass', name + '.mp3')), content)
})

test('automatic assembly rejects incomplete, mixed or untagged unnumbered MP3 downloads without encoding', audio, async t => {
  const { root, downloader } = await fixture(t)
  const sets = {
    Short: [['Ebb', 'album=Tide', 'track=1/3'], ['Flow', 'album=Tide', 'track=2/3']],
    Gap: [['Ebb', 'album=Tide', 'track=1'], ['Flow', 'album=Tide', 'track=3']],
    Discs: [['Ebb', 'album=Tide', 'track=1/2', 'disc=1/2'], ['Flow', 'album=Tide', 'track=2/2', 'disc=1/2']],
    Mixed: [['Ebb', 'album=Reef', 'track=1'], ['Flow', 'album=Shoal', 'track=2']],
    Partial: [['Ebb', 'album=Reef', 'track=1'], ['Flow', 'track=2']],
    Blank: [['Ebb', 'track=1'], ['Flow', 'track=2']],
    Duplicate: [['Ebb', 'album=Reef', 'track=1'], ['Flow', 'album=Reef', 'track=1']],
    Authors: [['Ebb', 'album=Lagoon', 'track=1'], ['Flow', 'album=Lagoon', 'track=2', 'artist=Dana Moss']],
  }
  let n = 0
  for (const [folder, tracks] of Object.entries(sets))
    for (const [name, ...tags] of tracks) await sound(root, folder + '/' + name + '.mp3', ++n, tags)
  const { api, audioDirectory, assembled } = taggedImporter(root)
  for (const folder of Object.keys(sets)) {
    const request = { requestId: randomUUID(), title: folder }
    const error = await api.prepare(downloader, { directory: PREFIX + '/' + folder }, 'audiobook', request)
      .then(() => assert.fail(folder + ' should not assemble'), error => error)
    assert.equal(error.status, 422, folder + ': ' + error.stack)
    assert.ok(!error.message.includes(root) && !error.message.includes(PREFIX), error.message)
  }
  assert.equal(assembled.length, 0)
  assert.deepEqual(await readdir(audioDirectory).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error)), [])
})

test('an unfinished track delays automatic assembly even after the downloader reports completion', async t => {
  const { root, put, downloader } = await fixture(t)
  await put('Partial/01.mp3', bytes('ID3', 3000))
  await put('Partial/02.mp3.crdownload', bytes('ID3', 3000))
  const { api, assembled } = taggedImporter(root)
  await assert.rejects(api.prepare(downloader, { directory: PREFIX + '/Partial' }, 'audiobook',
    { requestId: randomUUID(), title: 'Partial' }), { code: 'source_incomplete', terminal: false })
  assert.equal(assembled.length, 0)
})
