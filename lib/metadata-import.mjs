import { randomUUID } from 'node:crypto'
import { metadataImportUndo } from './metadata-import-undo.mjs'
import { parseCatalogLabels } from './catalog-labels.mjs'
import { absSidecar } from '../web/abs-sidecar.js'
import { isbn } from './duplicate-matches.mjs'
import { calibreRows } from './calibre-opf.mjs'
import { creditRoles, rolesFor } from './comic-credits.mjs'
import { check, integer, transaction } from './common.mjs'
import { authorizeBulkEdit, importMetadataValue } from './bulk-metadata.mjs'
import { catalogRowIdentity, catalogRows, matchImport, targetStamp } from './catalog-import-matches.mjs'
import { canImportCovers, coverKeys, coverValue } from './cover-transfer.mjs'
import { canChoose, destinationLibrary, importSelections, scanDestination } from './catalog-migration-targets.mjs'

const fields = [
  ['publisher', 'Publisher'],
  ['authors', 'Authors'],
  ['genres', 'Genres'],
  ['tags', 'Tags'],
  ['moods', 'Moods'],
  ['seriesName', 'Series', 'series'],
  ['seriesTotal', 'Books in series'],
  ['language', 'Language'],
  ['publishedDate', 'Published date'],
  ['ageRating', 'Age rating'],
  ['contentRating', 'Content rating'],
]
const nativeFields = [
  ...Object.entries(creditRoles),
  ['title', 'Title'], ['subtitle', 'Subtitle'], ['description', 'Description'], ['pageCount', 'Page count'],
  ['seriesNumber', 'Series number', 'seriesIndex'], ['narrator', 'Narrators', 'narrators'],
  ['googleId', 'Google Books ID'], ['audibleId', 'Audible ASIN'],
  ['isbn10', 'ISBN-10'], ['isbn13', 'ISBN-13'], ['openlibraryId', 'Open Library ID'], ['applebooksId', 'Apple Books ID'],
]
const coverLabels = [['cover', 'Book cover'], ['audiobookCover', 'Audiobook cover']]
const previewCover = value => value?.jpeg ? 'data:image/jpeg;base64,' + value.jpeg : null
const planTtl = 30 * 60 * 1000
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const linked = new Set(['queued', 'sending'])
const publicStatus = { queued: 'notAttempted', sending: 'unverified' }
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const populated = value => value != null && value !== '' && (!Array.isArray(value) || value.length > 0)

function sidecarRow({ version, generatedBy, metadata, edition }) {
  check(version === '1.0' && ['Enve Library', 'grimmory'].includes(generatedBy) &&
    metadata && typeof metadata === 'object' && !Array.isArray(metadata), 400, 'Choose a version 1.0 metadata sidecar')
  const fingerprint = generatedBy === 'Enve Library' ? edition?.fingerprint : null
  if (generatedBy === 'Enve Library') check(typeof fingerprint === 'string' && /^[a-f0-9]{64}$/.test(fingerprint),
    400, 'The sidecar is missing its file fingerprint')
  const { series, categories, identifiers, narrator } = metadata
  return { fingerprint, row: { ...metadata, genres: categories, series: series?.name, seriesIndex: series?.number,
    seriesTotal: series?.total, externalIds: identifiers, narrators: metadata.narrators ?? (narrator ? [narrator] : []), formats: [edition?.format] } }
}

function audiobookshelfRows(files) {
  check(Array.isArray(files) && files.length, 400, 'Choose Audiobookshelf metadata files')
  check(files.length <= 250, 413, 'Choose up to 250 Audiobookshelf metadata files')
  return files.map((file, index) => {
    const label = 'Audiobookshelf metadata file ' + (index + 1)
    check(Buffer.byteLength(JSON.stringify(file)) <= 2 * 1024 ** 2, 413, label + ' exceeds 2 MiB')
    let book
    try {
      book = absSidecar(file)
    } catch (error) {
      check(false, 400, label + ' — ' + error.message)
    }
    const series = book.series?.[0]
    const sequence = / #([^\s#]+)$/.exec(series)
    const code = book.isbn?.replace(/[\s-]+/g, '').toUpperCase()
    const year = book.publishedYear || book.publishedDate?.slice(0, 4)
    const asin = /^[A-Z0-9]{10}$/i.test(book.asin) ? book.asin.toUpperCase() : undefined
    return { ...book, series: sequence ? series.slice(0, sequence.index) : series,
      seriesIndex: sequence && /^\d+(?:\.\d+)?$/.test(sequence[1]) ? Number(sequence[1]) : undefined,
      publishedYear: /^\d{4}$/.test(year) ? Number(year) : undefined,
      publishedDate: book.publishedDate?.split('T')[0], externalIds: { asin, audibleId: asin },
      ...(isbn(code) && { ['isbn' + code.length]: code }) }
  })
}

function sourceRows(rows, native, canCovers, canLabel) {
  return rows.map((row, index) => {
    const raw = row ?? {}
    const operations = fields.map(([key, , column = key]) => importMetadataValue(key, raw[column])).filter(Boolean)
    if (native) {
      const ids = raw.externalIds ?? {}
      const values = { ...raw, openlibraryId: ids.openlibraryId, applebooksId: ids.applebooksId,
        googleId: ids.googleId, audibleId: ids.audibleId ?? ids.asin }
      for (const [key, , column = key] of nativeFields) {
        const value = importMetadataValue(key, values[column])
        if (value) operations.push(value)
      }
    }
    if (canLabel) {
      const value = parseCatalogLabels(raw.catalogLabels)
      if (value) operations.push({ key: 'catalogLabels', value })
    }
    if (canCovers) for (const key of coverKeys) {
      const value = coverValue(key, raw.covers?.[key])
      if (value) operations.push(value)
    }
    return { ...catalogRowIdentity(raw, index), operations }
  })
}

function reviewFields(value, available) {
  check(Array.isArray(value) && value.length && new Set(value).size === value.length &&
    value.every(key => available.some(([field]) => field === key)), 400, 'Choose the metadata fields to import')
  return new Set(value)
}

export function metadataImport(db, { books, metadataPage, catalogChanged, artwork, labels, matchCopies, editor, covers, changed }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS metadata_imports (
      id TEXT PRIMARY KEY, owner INTEGER NOT NULL, library INTEGER NOT NULL, libraryName TEXT NOT NULL, createdAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS metadata_imports_owner ON metadata_imports(owner,createdAt DESC);
    CREATE TABLE IF NOT EXISTS metadata_import_rows (
      run TEXT NOT NULL REFERENCES metadata_imports(id) ON DELETE CASCADE, book INTEGER NOT NULL, title TEXT NOT NULL,
      snapshot TEXT NOT NULL, operations TEXT NOT NULL, status TEXT NOT NULL, PRIMARY KEY(run,book)
    );
  `)
  const recovery = catalogChanged && metadataImportUndo(db, new Map([...fields, ...nativeFields]), catalogChanged, artwork, labels)
  const insert = db.prepare('INSERT INTO metadata_imports VALUES(?,?,?,?,?)')
  function create(id, owner, library) {
    insert.run(id, owner, library.id, library.name, new Date().toISOString())
    recovery?.prune(owner)
  }
  const store = db.prepare('INSERT INTO metadata_import_rows VALUES(?,?,?,?,?,?)')
  const update = db.prepare(`UPDATE metadata_import_rows SET status=$status,
    snapshot=CASE WHEN $status='sending' THEN snapshot ELSE '{}' END,
    operations=CASE WHEN $status='sending' THEN operations ELSE '[]' END WHERE run=$run AND book=$book`)
  const find = db.prepare('SELECT * FROM metadata_imports WHERE owner=? AND id=?')
  const history = db.prepare('SELECT * FROM metadata_imports WHERE owner=? ORDER BY createdAt DESC,id DESC LIMIT 30')
  const summaries = db.prepare('SELECT book AS id,title,status FROM metadata_import_rows WHERE run=? ORDER BY rowid')
  const unfinished = db.prepare("SELECT * FROM metadata_import_rows WHERE run=? AND status IN ('queued','sending') ORDER BY rowid")
  const plans = new Map()
  const busy = new Set()

  function report(run) {
    const items = summaries.all(run.id)
    const pending = items.some(item => linked.has(item.status))
    const undo = recovery?.result(run.id)
    return { run: run.id, libraryName: run.libraryName, createdAt: run.createdAt, pending,
      ...(undo ? { undo } : !pending && recovery?.available(run.id) && { canUndo: true }),
      items: items.map(({ id, title, status }) => ({ id, title, status: publicStatus[status] ?? status })) }
  }

  async function match(client, body, signal, canCovers, canLabel, admin) {
    for (const [owner, plan] of plans) if (plan.expires < Date.now()) plans.delete(owner)
    check(plans.has(client.user) || plans.size < 12, 429, 'Too many metadata imports in review')
    const library = await destinationLibrary(client, integer(body.libraryId))
    const native = Boolean(client.applyMetadata)
    const sidecar = native && body.document?.generatedBy && !body.document.schema ? sidecarRow(body.document) : null
    const calibre = native && body.document?.schema === 'calibre-opf-v1'
    const abs = native && body.document?.schema === 'audiobookshelf-metadata-v1'
    if (calibre || abs) {
      check(Object.keys(body.document).every(key => key === 'schema' || key === 'files'))
      check(Buffer.byteLength(JSON.stringify(body)) <= 16 * 1024 ** 2, 413, abs ? 'Choose a smaller Audiobookshelf batch' : 'Choose a smaller Calibre batch')
    }
    let folder
    if (body.document?.schema === 'scanned-metadata-v1') {
      check(native && metadataPage && admin, 403, 'Only administrators can read server metadata files')
      check(Object.keys(body).every(key => key === 'libraryId' || key === 'document'))
      folder = await metadataPage(library.id, body.document, signal, text => {
        const rows = body.document.format === 'abs' ? audiobookshelfRows([JSON.parse(text)]) : calibreRows([text])
        return sourceRows(rows, true, false, false)[0]
      })
      check((await authorizeBulkEdit(client)).permissions.admin, 403)
    }
    const database = body.document?.source === 'calibre'
    if (database) check(native && body.document.schema === 'enve-catalog-v1', 400, 'Choose a converted Calibre catalog on a standalone server')
    const optIn = Boolean(folder || sidecar || calibre || database || abs)
    const rows = folder ? []
      : abs ? audiobookshelfRows(body.document.files)
      : calibre ? calibreRows(body.document.files)
      : sidecar ? [sidecar.row] : catalogRows(body.document)
    const source = folder?.rows ?? sourceRows(rows, native, canCovers && !optIn, canLabel && !optIn)
    const available = [...fields, ...nativeFields, ...coverLabels, ['catalogLabels', 'Series and contributor labels']].filter(([key]) =>
      (!optIn && fields.some(([name]) => name === key)) || source.some(row => row.operations.some(op => op.key === key)))
    if (!optIn) matchCopies?.(library.id, body.document, source)
    let catalog
    if (folder) {
      catalog = await books.duplicateBatch(client, folder.ids)
      check(folder.ids.every(id => catalog.get(id)?.libraryId === library.id), 409, 'Scanned editions changed. Check folders again.')
      source.forEach((row, index) => {
        row.row = index
        row.folderBookId = folder.ids[index]
      })
    } else if (sidecar?.fingerprint) {
      const target = db.prepare('SELECT f.id FROM local_book_fingerprints f JOIN visible_local_books b ON b.id=f.id ' +
        'WHERE f.library=? AND f.hash=?').get(library.id, sidecar.fingerprint)
      source[0].matchedBookId = target?.id ?? null
      catalog = target ? await books.duplicateBatch(client, [target.id]) : new Map()
    } else catalog = await scanDestination(books, client, library.id, signal, source)
    const { items, counts } = matchImport(source, catalog.values(), 'metadata')
    const targets = new Map()
    for (const item of items) {
      for (const { id } of item.target ? [item.target] : item.candidates ?? []) targets.set(id, targetStamp(catalog.get(id)))
    }
    const plan = { id: randomUUID(), library, verifySource: folder?.verify, source, items, targets, available, expires: Date.now() + planTtl }
    plans.set(client.user, plan)
    return { plan: plan.id, ...(folder && { folderPage: folder.folderPage }), library: { id: library.id, name: library.name }, items, counts,
      fields: available.map(([key, label]) => ({ key, label,
        ...((optIn || key === 'catalogLabels' || nativeFields.some(([name]) => name === key)) && { optIn: true }) })) }
  }

  async function readItems(client, library, jobs, signal) {
    const items = []
    for (let at = 0; at < jobs.length; at += 5) {
      check(!signal.aborted, 408, 'The metadata review timed out')
      const group = jobs.slice(at, at + 5)
      items.push(...await Promise.all(group.map(({ id, operations }) => editor.readOverlay(client, id, operations, library, signal))))
    }
    return items
  }

  async function review(client, body, signal, canCovers) {
    const plan = plans.get(client.user)
    check(plan && plan.id === body.plan && plan.expires > Date.now(), 404, 'Match the export again')
    const picks = importSelections(body.choices, 50)
    const selected = reviewFields(body.fields, plan.available)
    const labelsOnly = selected.has('catalogLabels')
    if (labelsOnly) {
      labels.requireAdmin(client.user)
      check(selected.size === 1, 400, 'Review series and contributor labels separately from metadata.')
    }
    check(canCovers || !coverKeys.some(key => selected.has(key)), 403, 'Cover editing permission changed')
    check(body.mode === 'fill' || body.mode === 'replace', 400, 'Choose how existing metadata should be handled')
    check(picks.every(({ row, bookId }) => canChoose(plan.items[row], bookId)), 400, 'Choose only suggested editions')
    const library = await destinationLibrary(client, plan.library.id)
    const visible = await books.duplicateBatch(client, picks.map(({ bookId }) => bookId))
    check(picks.every(({ bookId }) => {
      const book = visible.get(bookId)
      return book && book.libraryId === library.id && targetStamp(book) === plan.targets.get(bookId)
    }), 409, 'A matched edition changed. Match this export again.')
    if (plan.verifySource) await plan.verifySource(picks.map(pick => pick.bookId), signal)
    const jobs = picks.map(({ row, bookId }) => {
      const files = visible.get(bookId).files
      const roles = rolesFor(files[0]?.kind)
      const audio = files.some(file => file.kind === 'AUDIOBOOK')
      const operations = plan.source[row].operations
        .filter(({ key }) => selected.has(key) && (!Object.hasOwn(creditRoles, key) || Object.hasOwn(roles, key)) && key !== (audio ? 'googleId' : 'audibleId'))
        .map(op => ({ ...op, fill: body.mode === 'fill' }))
      return { id: bookId, operations }
    })
    check(jobs.reduce((count, job) => count + job.operations.filter(op => coverKeys.includes(op.key)).length, 0) <= 50,
      413, 'Choose up to 50 covers per review')
    const items = labelsOnly ? readLabels(jobs, library.id) : await readItems(client, library.id, jobs, signal)
    const replaces = items.some(item => item.fields.some(field => field.status === 'change' && populated(field.before)))
    const reviewed = { id: randomUUID(), jobs, items, replaces, labelsOnly }
    plan.reviewed = reviewed
    return { review: reviewed.id, items: items.map(({ id, title, fields: changes }) => ({
      id, title, fields: changes.map(field => coverKeys.includes(field.key) ?
        { key: field.key, status: field.status, before: previewCover(field.before),
          after: previewCover(field.incoming ?? field.after) } : field),
    })), replaces }
  }

  function readLabels(jobs, library) {
    return jobs.map(({ id, operations }) => {
      const op = operations[0]
      return labels.read(id, library, op?.value ?? {}, op?.fill ?? true)
    })
  }

  async function resume(client, run, signal) {
    await destinationLibrary(client, run.library)
    const capture = recovery && history.all(client.user).some(item => item.id === run.id)
      ? recovery.capture.bind(null, run) : undefined
    let touched = false
    try {
      for (const row of unfinished.all(run.id)) {
        if (signal.aborted) break
        const item = JSON.parse(row.snapshot)
        const operations = JSON.parse(row.operations)
        if (row.status === 'sending') {
          await authorizeBulkEdit(client)
          const status = await editor.readOverlayResult(client, run.library, item, operations, signal)
          if (status !== 'sending') update.run({ $status: status, $run: run.id, $book: row.book })
          touched ||= ['updated', 'partial', 'unverified'].includes(status)
          continue
        }
        try {
          const status = await editor.writeOverlay(client, run.library, item, operations, () => {
            update.run({ $status: 'sending', $run: run.id, $book: row.book })
            touched = true
          }, signal, capture)
          update.run({ $status: status, $run: run.id, $book: row.book })
        } catch (error) {
          if (error.status === 409) break
          if (error.status !== 404) throw error
          update.run({ $status: 'stale', $run: run.id, $book: row.book })
        }
      }
    } finally {
      if (touched) changed(client.user)
    }
    return report(run)
  }

  async function apply(client, body, signal) {
    check(typeof body.review === 'string' && idPattern.test(body.review))
    const existing = find.get(client.user, body.review)
    if (existing) {
      await destinationLibrary(client, existing.library)
      return report(existing)
    }
    const plan = plans.get(client.user)
    check(plan?.reviewed?.id === body.review && plan.expires > Date.now(), 404, 'Review the metadata again')
    const { id, items, jobs, replaces } = plan.reviewed
    check(!replaces || body.allowReplace === true, 400, 'Confirm replacement of existing metadata')
    const library = await destinationLibrary(client, plan.library.id)
    if (plan.reviewed.labelsOnly) {
      check(!signal.aborted, 408, 'The request ended before saving')
      transaction(db, () => {
        labels.requireAdmin(client.user)
        check(same(items, readLabels(jobs, library.id)), 409, 'Labels or credits changed. Review the current values again.')
        create(id, client.user, library)
        for (const item of items) {
          const update = item.fields.some(field => field.status === 'change')
          if (update) {
            recovery.captureLabels(id, client.user, item)
            labels.apply(item)
          }
          store.run(id, item.id, item.title, '{}', '[]', update ? 'updated' : 'skipped')
        }
      })
      labels.changed(library.id)
      return report(find.get(client.user, id))
    }
    if (plan.verifySource) await plan.verifySource(jobs.map(job => job.id), signal)
    const current = await readItems(client, library.id, jobs, signal)
    check(same(items, current), 409, 'Metadata changed. Review the current values again.')
    check(!signal.aborted, 408, 'The request ended before saving')
    const account = await authorizeBulkEdit(client)
    if (plan.verifySource) check(account.permissions.admin, 403)
    transaction(db, () => {
      create(id, client.user, library)
      for (const [index, item] of items.entries()) {
        const status = item.fields.some(field => field.status === 'change') ? 'queued' : 'skipped'
        store.run(id, item.id, item.title, status === 'queued' ? JSON.stringify(item) : '{}',
          status === 'queued' ? JSON.stringify(jobs[index].operations) : '[]', status)
      }
    })
    return resume(client, find.get(client.user, id), signal)
  }

  return async (client, action, body, id, requestSignal) => {
    check(!busy.has(client.user) && busy.size < 3, 429, 'Another metadata import is running')
    busy.add(client.user)
    const deadline = AbortSignal.timeout(90000)
    const signal = requestSignal ? AbortSignal.any([requestSignal, deadline]) : deadline
    const scoped = {
      ...client, get: path => client.get(path, signal),
      request: (path, range, local, ...rest) => client.request(path, range, local ?? signal, ...rest),
    }
    try {
      const account = await authorizeBulkEdit(scoped)
      const canCovers = !!covers && canImportCovers(account)
      if (action === 'history') {
        const libraries = await scoped.get('libraries')
        check(Array.isArray(libraries), 502)
        const visible = new Set(libraries.map(library => library.id))
        return { items: history.all(scoped.user).filter(run => visible.has(run.library)).map(report) }
      }
      const admin = account.permissions.admin
      if (action === 'match') return await match(scoped, body, signal, canCovers, labels && admin, admin)
      if (plans.get(scoped.user)?.verifySource && (action === 'review' || action === 'apply')) check(admin, 403)
      if (action === 'review') return await review(scoped, body, signal, canCovers)
      if (action === 'apply') return await apply(scoped, body, signal)
      const run = find.get(scoped.user, id)
      check(run, 404, 'Metadata import unavailable')
      if (action === 'undo-preview' || action === 'undo') {
        check(recovery && recovery.available(id), 404, 'Undo unavailable')
        check(!unfinished.get(id), 409, 'Finish the import before undoing it')
        await destinationLibrary(scoped, run.library)
        const current = await authorizeBulkEdit(scoped)
        if (action === 'undo') check(typeof body?.revision === 'string' && /^[a-f0-9]{64}$/.test(body.revision))
        return recovery.undo(run, current, action === 'undo' ? body.revision : undefined)
      }
      return await resume(scoped, run, signal)
    } finally {
      busy.delete(client.user)
    }
  }
}
