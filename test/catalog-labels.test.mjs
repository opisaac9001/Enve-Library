import assert from 'node:assert/strict'
import test from 'node:test'
import { archive } from './epub-fixture.mjs'
import { fixture, managedEdition, password } from './standalone-fixture.mjs'

const admin = { username: 'admin', password }
const comic = archive([
  ['1.gif', Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')],
  ['ComicInfo.xml', '<ComicInfo><Title>Tide</Title><Writer>Robin West</Writer><Penciller>Robin West</Penciller>' +
    '<Colorist>Alex Park</Colorist></ComicInfo>'],
])
const pdf = name => Buffer.from('%PDF-1.5\n' + name + '\n%%EOF')
const pencils = { role: 'penciller', name: 'Robin West' }
const colors = { role: 'colorist', name: 'Alex Park' }
const byRole = (a, b) => a.role.localeCompare(b.role)
const label = value => typeof value === 'string' ? value : value?.label ?? ''

async function setup(t, seed = false) {
  const f = await fixture(t)
  await f.start(admin)
  const token = await f.login('admin')
  const api = (path, body, status = 200, as = token) => f.api(path, { method: body ? 'POST' : 'GET', body, token: as, status })
  const patch = (id, body) => f.api('books/' + id + '/metadata', { token, method: 'PATCH', body })
  async function attempt(path, body, as = token) {
    const response = await fetch(f.url() + path, { method: 'POST', body: JSON.stringify(body),
      headers: { Authorization: 'Bearer ' + as, 'Content-Type': 'application/json' } })
    return { status: response.status, body: response.status === 200 ? await response.json() : null }
  }

  if (seed) await managedEdition(f.url(), token, 'Seed.pdf', pdf('Seed'))
  const tide = await managedEdition(f.url(), token, 'Tide.cbz', comic)
  const night = await managedEdition(f.url(), token, 'Night.pdf', pdf('Night'))
  await patch(tide, { seriesName: 'Harbor', seriesNumber: 1 })
  await patch(night, { title: 'Night', authors: ['Robin West'], seriesName: 'Harbor', seriesNumber: 2 })

  const volumes = (query = '', status = 200) => api('books/series/volumes?series=Harbor' + query, undefined, status)
  const group = async (from, to) => {
    const query = from ? '&label=' + encodeURIComponent(from) : ''
    const page = await volumes(query)
    return api('books/series/assign?series=Harbor' + query, { bookIds: [tide], label: to, revision: page.revision })
  }
  const people = query => api('enve/contributors?' + query)
  const profile = (id, status = 200) => api('enve/contributors/' + id, undefined, status)
  const person = async (name, role) => (await people('q=' + encodeURIComponent(name))).items.find(row => row.roles.includes(role))
  async function credit({ role, name }, to) {
    const page = await profile((await person(name, role)).id)
    return api('enve/contributors/' + page.id + '/assign',
      { page: page.page, size: page.size, revision: page.revision, credits: [{ bookId: tide, role }], label: to })
  }
  async function exported(extra = {}) {
    const options = { source: { kind: 'all' }, ids: [tide, night], format: 'json', ...extra }
    const { revision } = await api('enve/catalog-export/preview', options)
    return api('enve/catalog-export/download', { ...options, revision })
  }
  const match = (document, as) => api('enve/metadata-import/match', { document, libraryId: 1 }, 200, as)
  async function review(document, mode, bookId = tide) {
    const { plan } = await match(document)
    const row = document.books.findIndex(book => book.id === bookId)
    return api('enve/metadata-import/review', { plan, choices: [{ row, bookId }], fields: ['catalogLabels'], mode })
  }
  const apply = (reviewed, extra = {}, status = 200) => api('enve/metadata-import/apply', { review: reviewed.review, ...extra }, status)
  const undoPreview = (run, status = 200, as = token) => api('enve/metadata-import/' + run + '/undo-preview', {}, status, as)
  const undo = (run, revision, status = 200, as = token) => api('enve/metadata-import/' + run + '/undo', { revision }, status, as)
  const lock = async (fields, id = tide) => patch(id, { locks: { revision: (await api('books/' + id)).metadataLocks.revision, fields } })

  const changeAccess = (account, library) => f.api('enve/admin/accounts/' + account.id,
    { method: 'PATCH', token, body: { revision: account.revision, libraryIds: [library] } })
  return { ...f, token, api, changeAccess, attempt, patch, tide, night, volumes, group, people, profile, person, credit,
    exported, match, review, apply, undoPreview, undo, lock }
}

function entries(reviewed) {
  assert.equal(reviewed.items.length, 1)
  const rows = reviewed.items[0].fields
  assert.ok(rows.length > 0)
  assert.ok(rows.every(row => row.key === 'catalogLabels'))
  const find = (...terms) => {
    const found = rows.filter(row => terms.every(term => row.subject.toLowerCase().includes(term.toLowerCase())))
    assert.equal(found.length, 1, 'Expected one review entry for ' + terms.join(' '))
    return found[0]
  }
  return { rows, series: name => find(name), credit: ({ role, name }) => find(role, name) }
}

function undoEntries(preview, bookId) {
  const item = preview.items.find(row => row.id === bookId)
  assert.ok(item.fields.every(row => row.key === 'catalogLabels'))
  return label => {
    const found = item.fields.filter(row => row.label === label)
    assert.equal(found.length, 1, 'Expected one undo entry for ' + label)
    return found[0]
  }
}

async function labeled(ctx) {
  await ctx.group('', 'Inland')
  await ctx.credit(pencils, 'Illustrator')
  await ctx.credit(colors, 'Painter')
}

test('JSON exports carry explicit series and credit labels only when requested', async t => {
  const ctx = await setup(t)
  const { exported, api, tide, night } = ctx
  await labeled(ctx)
  for (const extra of [{}, { includeLabels: false }]) {
    const plain = await exported(extra)
    assert.ok(plain.books.every(book => !Object.hasOwn(book, 'catalogLabels')))
  }
  await api('enve/catalog-export/preview', { source: { kind: 'all' }, format: 'csv', includeLabels: true }, 400)
  await api('enve/catalog-export/preview', { source: { kind: 'all' }, format: 'json', includeLabels: 'yes' }, 400)
  const { books } = await exported({ includeLabels: true })
  const row = books.find(book => book.id === tide)
  assert.deepEqual(row.catalogLabels.series, { name: 'Harbor', label: 'Inland' })
  assert.deepEqual([...row.catalogLabels.credits].sort(byRole),
    [{ ...colors, label: 'Painter' }, { ...pencils, label: 'Illustrator' }])
  const other = books.find(book => book.id === night)
  assert.ok(!other.catalogLabels?.series && !other.catalogLabels?.credits?.length)
  assert.equal(row.seriesName ?? row.series, 'Harbor')
  assert.deepEqual(row.pencillers, ['Robin West'])
})

test('an administrator restores labels through review and apply without touching credited names', async t => {
  const ctx = await setup(t)
  const { exported, match, review, apply, group, credit, volumes, people, profile, api, tide, night, person } = ctx
  await labeled(ctx)
  const document = await exported({ includeLabels: true })
  const before = await api('books/' + tide)
  await group('Inland', '')
  await credit({ ...pencils, name: 'Illustrator' }, '')
  await credit({ ...colors, name: 'Painter' }, '')
  assert.equal((await people('q=illustrator')).total, 0)

  const field = (await match(document)).fields.find(item => item.key === 'catalogLabels')
  assert.equal(field.optIn, true)
  const reviewed = await review(document, 'fill')
  assert.equal(reviewed.replaces, false)
  const view = entries(reviewed)
  assert.equal(view.rows.length, 3)
  for (const [entry, after] of [[view.series('Harbor'), 'Inland'], [view.credit(pencils), 'Illustrator'], [view.credit(colors), 'Painter']]) {
    assert.equal(entry.status, 'change')
    assert.equal(label(entry.before), '')
    assert.equal(label(entry.after), after)
  }
  const result = await apply(reviewed)
  assert.equal(result.items[0].status, 'updated')

  const inland = await volumes('&label=Inland')
  assert.deepEqual(inland.items.flatMap(item => item.editions.map(edition => edition.id)), [tide])
  assert.deepEqual((await volumes()).items.flatMap(item => item.editions.map(edition => edition.id)), [night])
  const artist = (await people('q=illustrator')).items
  assert.equal(artist.length, 1)
  assert.deepEqual(artist[0].roles, ['penciller'])
  assert.deepEqual((await profile(artist[0].id)).items.map(item => item.id), [tide])
  const writer = await person('Robin West', 'author')
  assert.deepEqual(writer.roles, ['author'])
  assert.deepEqual((await profile(writer.id)).items.map(item => item.id).sort(), [tide, night].sort())
  assert.deepEqual((await people('q=painter')).items.map(item => item.roles), [['colorist']])
  const after = await api('books/' + tide)
  for (const key of ['title', 'authors', 'pencillers', 'colorists', 'seriesName', 'seriesNumber']) assert.deepEqual(after[key], before[key])

  const again = entries(await review(document, 'fill'))
  assert.ok(again.rows.every(row => row.status === 'same'))
})

test('fill keeps different labels, replace needs confirmation and stale label edits are rejected', async t => {
  const ctx = await setup(t)
  const { exported, review, apply, group, credit, volumes, people } = ctx
  await labeled(ctx)
  const document = await exported({ includeLabels: true })
  await group('Inland', 'Coastal')
  await credit({ ...pencils, name: 'Illustrator' }, 'Artist')

  const filled = await review(document, 'fill')
  assert.equal(filled.replaces, false)
  const kept = entries(filled)
  assert.equal(kept.series('Harbor').status, 'kept')
  assert.equal(label(kept.series('Harbor').before), 'Coastal')
  assert.equal(label(kept.series('Harbor').after), 'Inland')
  assert.equal(kept.credit(pencils).status, 'kept')
  assert.equal(label(kept.credit(pencils).before), 'Artist')
  assert.equal(kept.credit(colors).status, 'same')
  assert.equal((await apply(filled)).items[0].status, 'skipped')
  assert.equal((await volumes('&label=Coastal')).summary.bookCount, 1)
  assert.equal((await people('q=artist')).total, 1)

  const replacing = await review(document, 'replace')
  assert.equal(replacing.replaces, true)
  assert.equal(entries(replacing).series('Harbor').status, 'change')
  assert.equal(entries(replacing).credit(pencils).status, 'change')
  await apply(replacing, {}, 400)
  await group('Coastal', 'Delta')
  await apply(replacing, { allowReplace: true }, 409)
  assert.equal((await volumes('&label=Delta')).summary.bookCount, 1)
  assert.equal((await people('q=artist')).total, 1)

  const creditChanged = await review(document, 'replace')
  await credit({ ...pencils, name: 'Artist' }, 'Sketcher')
  await apply(creditChanged, { allowReplace: true }, 409)
  assert.equal((await people('q=sketcher')).total, 1)

  const fresh = await review(document, 'replace')
  assert.equal((await apply(fresh, { allowReplace: true })).items[0].status, 'updated')
  assert.equal((await volumes('&label=Inland')).summary.bookCount, 1)
  await volumes('&label=Delta', 404)
  assert.deepEqual((await people('q=illustrator')).items.map(item => item.roles), [['penciller']])
  assert.equal((await people('q=sketcher')).total, 0)
})

test('labels apply only to the exact role and series credited on the matched edition', async t => {
  const ctx = await setup(t)
  const { exported, review, apply, people, person, volumes, tide, night } = ctx
  const document = await exported()
  const row = document.books.find(book => book.id === tide)
  row.catalogLabels = { series: { name: 'Elsewhere', label: 'Far' }, credits: [
    { role: 'author', name: 'Robin West', label: 'Writer' },
    { role: 'colorist', name: 'Robin West', label: 'Wrong role' },
  ] }
  document.books.find(book => book.id === night).catalogLabels = { credits: [{ ...pencils, label: 'Not credited' }] }
  const reviewed = await review(document, 'replace')
  const view = entries(reviewed)
  assert.equal(view.series('Elsewhere').status, 'unmatched')
  assert.equal(view.credit({ role: 'author', name: 'Robin West' }).status, 'change')
  assert.equal(view.credit({ role: 'colorist', name: 'Robin West' }).status, 'unmatched')
  assert.equal(reviewed.replaces, false)
  assert.equal((await apply(reviewed)).items[0].status, 'updated')
  assert.deepEqual((await people('q=writer')).items.map(item => item.roles), [['author']])
  const original = await person('Robin West', 'penciller')
  assert.ok(!original.label)
  const works = (await ctx.profile(original.id)).items
  assert.deepEqual(works.find(item => item.id === tide).roles, ['penciller'])
  assert.deepEqual(works.find(item => item.id === night).roles, ['author'])
  assert.equal((await people('q=wrong')).total, 0)
  await volumes('&label=Far', 404)
  assert.equal((await volumes()).summary.bookCount, 2)

  const unmatched = entries(await review(document, 'replace', night))
  assert.ok(unmatched.rows.every(entry => entry.status === 'unmatched'))
  assert.equal((await people('q=not+credited')).total, 0)
})

test('malformed labels never become importable and bulk editors may export visible labels but cannot import them', async t => {
  const ctx = await setup(t)
  const { exported, attempt, api, tide, people, volumes } = ctx
  await labeled(ctx)
  const base = await exported()
  const row = base.books.find(book => book.id === tide)
  const malformed = [
    [], 'Inland', { series: 'Harbor' }, { series: { name: 'Harbor', label: 'Two\nlines' } },
    { series: { name: 'Harbor', label: 'x'.repeat(61) } }, { series: { name: 'Harbor', label: '' } },
    { series: { name: 'Harbor' } }, { credits: { role: 'penciller' } },
    { credits: [{ role: 'constructor', name: 'Robin West', label: 'Builder' }] },
    { credits: [{ role: '__proto__', name: 'Robin West', label: 'Builder' }] },
    { credits: [{ ...pencils, label: 42 }] },
    { credits: [{ role: 'penciller', label: 'Nameless' }] },
    { credits: [{ ...pencils, label: 'One' }, { ...pencils, label: 'Two' }] },
    { credits: Array.from({ length: 1000 }, (_, n) => ({ ...pencils, name: 'Person ' + n, label: 'Label ' + n })) },
  ]
  for (const catalogLabels of malformed) {
    const document = { ...base, books: [{ ...row, catalogLabels }] }
    const { status } = await attempt('enve/metadata-import/match', { document, libraryId: 1 })
    assert.equal(status, 400, JSON.stringify(catalogLabels).slice(0, 80))
  }
  assert.equal((await people('q=builder')).total, 0)
  assert.equal((await people('q=illustrator')).total, 1)
  assert.equal((await volumes('&label=Inland')).summary.bookCount, 1)

  const labeledDocument = await exported({ includeLabels: true })
  const account = await api('enve/admin/accounts', { username: 'editor', password, email: 'editor@example.invalid',
    permissions: { canEditMetadata: true, canBulkEditMetadata: true }, libraryIds: [1] }, 201)
  const editor = await ctx.login('editor')
  const matched = await attempt('enve/metadata-import/match', { document: labeledDocument, libraryId: 1 }, editor)
  assert.equal(matched.status, 200)
  assert.ok(!matched.body.fields.some(field => field.key === 'catalogLabels'))
  const row0 = labeledDocument.books.findIndex(book => book.id === tide)
  const denied = await attempt('enve/metadata-import/review', { plan: matched.body.plan,
    choices: [{ row: row0, bookId: tide }], fields: ['catalogLabels'], mode: 'replace' }, editor)
  assert.ok([400, 403].includes(denied.status))
  const options = { source: { kind: 'all' }, ids: [tide], format: 'json', includeLabels: true }
  const preview = await attempt('enve/catalog-export/preview', options, editor)
  assert.equal(preview.status, 200)
  const download = await attempt('enve/catalog-export/download', { ...options, revision: preview.body.revision }, editor)
  assert.equal(download.status, 200)
  assert.deepEqual(download.body.books[0].catalogLabels, labeledDocument.books[row0].catalogLabels)
  const other = await api('enve/admin/libraries', { name: 'Other library' }, 201)
  await ctx.changeAccess(account, other.id)
  const revoked = await attempt('enve/catalog-export/download', { ...options, revision: preview.body.revision }, editor)
  assert.ok([403, 404, 409].includes(revoked.status))
})

test('two standalone servers remap labels by edition and reject a whole stale batch', async t => {
  const source = await setup(t)
  const destination = await setup(t, true)
  assert.notEqual(source.tide, destination.tide)
  await labeled(source)
  const document = await source.exported({ includeLabels: true })
  const second = document.books.find(book => book.id === source.night)
  second.catalogLabels = { credits: [{ role: 'author', name: 'Robin West', label: 'Novelist' }] }
  async function preview() {
    const { plan } = await destination.match(document)
    const choices = document.books.map(({ id }, row) => ({ row, bookId: id === source.tide ? destination.tide : destination.night }))
    const options = { plan, choices, mode: 'fill' }
    await destination.api('enve/metadata-import/review', { ...options, fields: ['catalogLabels', 'authors'] }, 400)
    return destination.api('enve/metadata-import/review', { ...options, fields: ['catalogLabels'] })
  }
  const stale = await preview()
  await destination.patch(destination.night, { publisher: 'New publisher' })
  await destination.apply(stale, {}, 409)
  assert.equal((await destination.people('q=illustrator')).total, 0)
  assert.equal((await destination.volumes()).summary.bookCount, 2)
  const ready = await preview()
  const report = await destination.apply(ready)
  assert.deepEqual(report.items.map(item => item.status), ['updated', 'updated'])
  assert.deepEqual(await destination.apply(ready), report)
  const copy = await destination.exported({ includeLabels: true })
  for (const row of document.books) {
    const matched = copy.books.find(book => book.title === row.title)
    assert.deepEqual(matched.catalogLabels, row.catalogLabels)
  }
})

test('undoing a label import restores earlier labels, cleared assignments and contributor identities', async t => {
  const ctx = await setup(t)
  const { exported, review, apply, group, credit, volumes, people, person, profile, api, tide, night, undoPreview, undo } = ctx
  await labeled(ctx)
  const document = await exported({ includeLabels: true })
  await group('Inland', 'Delta')
  await credit({ ...pencils, name: 'Illustrator' }, 'Artist')
  await credit({ ...colors, name: 'Painter' }, '')
  const artist = (await people('q=artist')).items[0].id
  const colorist = (await person('Alex Park', 'colorist')).id
  const writer = (await person('Robin West', 'author')).id
  const before = await api('books/' + tide)

  const reviewed = await review(document, 'replace')
  assert.equal(reviewed.replaces, true)
  const applied = await apply(reviewed, { allowReplace: true })
  const { run } = applied
  assert.equal(applied.items[0].status, 'updated')
  assert.equal(applied.canUndo, true)
  assert.equal((await api('enve/metadata-import/history')).items.find(item => item.run === run).canUndo, true)
  assert.equal((await people('q=artist')).total, 0)

  for (const [username, extra] of [['reader', { permissions: { canDownload: true } }],
    ['editor', { permissions: { canEditMetadata: true, canBulkEditMetadata: true } }], ['second', { admin: true }]]) {
    await api('enve/admin/accounts', { username, password, email: username + '@example.invalid', libraryIds: [1], ...extra }, 201)
  }
  const [reader, editor, second] = [await ctx.login('reader'), await ctx.login('editor'), await ctx.login('second')]
  await undoPreview(run, 403, reader)
  await undoPreview(run, 404, second)
  assert.ok([403, 404].includes((await ctx.attempt('enve/metadata-import/' + run + '/undo-preview', {}, editor)).status))

  const preview = await undoPreview(run)
  assert.match(preview.revision, /^[a-f0-9]{64}$/)
  assert.equal(preview.unavailable, 0)
  assert.deepEqual(preview.items.map(({ id, title }) => ({ id, title })), [{ id: tide, title: applied.items[0].title }])
  assert.equal(preview.items[0].fields.length, 3)
  const entry = undoEntries(preview, tide)
  for (const [label, current, original] of [['Series: Harbor', 'Inland', 'Delta'],
    ['Pencillers: Robin West', 'Illustrator', 'Artist'], ['Colorists: Alex Park', 'Painter', null]]) {
    assert.deepEqual(entry(label), { key: 'catalogLabels', label, before: current, after: original, status: 'restore' })
  }
  await undo(run, preview.revision, 403, reader)
  await undo(run, preview.revision, 404, second)
  assert.ok([403, 404].includes((await ctx.attempt('enve/metadata-import/' + run + '/undo', { revision: preview.revision }, editor)).status))
  await undo(run, 'f'.repeat(64), 409)
  assert.equal((await people('q=illustrator')).total, 1)

  assert.deepEqual(await undo(run, preview.revision), { run, restored: 3, kept: 0, unavailable: 0 })
  assert.equal((await volumes('&label=Delta')).summary.bookCount, 1)
  await volumes('&label=Inland', 404)
  assert.deepEqual((await volumes()).items.flatMap(item => item.editions.map(edition => edition.id)), [night])
  assert.deepEqual((await people('q=artist')).items.map(item => item.id), [artist])
  assert.equal((await people('q=illustrator')).total, 0)
  assert.equal((await people('q=painter')).total, 0)
  const plain = await person('Alex Park', 'colorist')
  assert.equal(plain.id, colorist)
  assert.ok(!plain.label)
  assert.deepEqual((await profile(colorist)).items.map(item => item.id), [tide])
  assert.equal((await person('Robin West', 'author')).id, writer)
  assert.deepEqual((await profile(writer)).items.map(item => item.id).sort(), [tide, night].sort())
  const after = await api('books/' + tide)
  for (const key of ['title', 'authors', 'pencillers', 'colorists', 'seriesName', 'seriesNumber']) assert.deepEqual(after[key], before[key])

  await undoPreview(run, 404)
  await undo(run, preview.revision, 404)
  const completed = (await api('enve/metadata-import/history')).items.find(item => item.run === run)
  assert.ok(!completed.canUndo)
  assert.deepEqual(completed.undo, { restored: 3, kept: 0, unavailable: 0 })
})

test('label undo keeps later edits, locked and uncredited subjects and rejects stale or empty undo', async t => {
  const ctx = await setup(t)
  const { exported, review, apply, group, credit, people, person, profile, patch, lock, api, tide, undoPreview, undo } = ctx
  await labeled(ctx)
  const document = await exported({ includeLabels: true })
  await group('Inland', '')
  await credit({ ...pencils, name: 'Illustrator' }, '')
  await credit({ ...colors, name: 'Painter' }, '')
  const unlabeled = (await person('Robin West', 'penciller')).id
  const { run, canUndo } = await apply(await review(document, 'fill'))
  assert.equal(canUndo, true)

  await group('Inland', 'Coastal')
  await lock({ pencillers: true })
  const first = await undoPreview(run)
  let entry = undoEntries(first, tide)
  assert.deepEqual(entry('Series: Harbor'), { key: 'catalogLabels', label: 'Series: Harbor', before: 'Coastal', after: null, status: 'changed' })
  assert.deepEqual(entry('Pencillers: Robin West'),
    { key: 'catalogLabels', label: 'Pencillers: Robin West', before: 'Illustrator', after: null, status: 'locked' })
  assert.deepEqual(entry('Colorists: Alex Park'),
    { key: 'catalogLabels', label: 'Colorists: Alex Park', before: 'Painter', after: null, status: 'restore' })

  await credit({ ...colors, name: 'Painter' }, 'Brush')
  await undo(run, first.revision, 409)
  assert.equal((await people('q=brush')).total, 1)

  await patch(tide, { seriesName: 'Port', colorists: [] })
  const blocked = await undoPreview(run)
  assert.notEqual(blocked.revision, first.revision)
  entry = undoEntries(blocked, tide)
  assert.deepEqual([entry('Series: Harbor').status, entry('Series: Harbor').before], ['changed', null])
  assert.deepEqual([entry('Colorists: Alex Park').status, entry('Colorists: Alex Park').before], ['changed', null])
  assert.equal(entry('Pencillers: Robin West').status, 'locked')
  await undo(run, blocked.revision, 409)
  assert.equal((await api('enve/metadata-import/history')).items.find(item => item.run === run).canUndo, true)
  assert.equal((await people('q=illustrator')).total, 1)

  await lock({ pencillers: false })
  const ready = await undoPreview(run)
  assert.equal(undoEntries(ready, tide)('Pencillers: Robin West').status, 'restore')
  assert.deepEqual(await undo(run, ready.revision), { run, restored: 1, kept: 2, unavailable: 0 })
  assert.equal((await people('q=illustrator')).total, 0)
  const restored = await person('Robin West', 'penciller')
  assert.equal(restored.id, unlabeled)
  assert.ok(!restored.label)
  assert.deepEqual((await profile(unlabeled)).items.find(item => item.id === tide).roles, ['author', 'penciller'])
  const book = await api('books/' + tide)
  assert.deepEqual([book.seriesName, book.pencillers, book.colorists ?? []], ['Port', ['Robin West'], []])
  assert.deepEqual((await api('enve/metadata-import/history')).items.find(item => item.run === run).undo,
    { restored: 1, kept: 2, unavailable: 0 })
})
