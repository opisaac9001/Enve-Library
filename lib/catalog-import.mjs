import { randomUUID } from 'node:crypto'
import { check, digest, integer, transaction } from './common.mjs'
import { mediaFingerprint } from './local-audio.mjs'
import { importRows, matchImport, standaloneReadingDocument, targetStamp } from './catalog-import-matches.mjs'
import { canChoose, destinationLibrary, importSelections, scanDestination } from './catalog-migration-targets.mjs'
import { collectionMigration } from './collection-migration.mjs'
import { mayVerifyPositions, positionFingerprintBudget, positionProbeBudget, verifyPositionTransfer } from './position-transfer.mjs'

const planTtl = 30 * 60 * 1000
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

export function catalogImport(db, { resetListening, books, playlists, matchCopies, readerState, activity, reader, player, marks, shelves, changed }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS catalog_imports (
      id TEXT PRIMARY KEY, owner INTEGER NOT NULL, library INTEGER NOT NULL, libraryName TEXT NOT NULL,
      createdAt TEXT NOT NULL, selection TEXT NOT NULL, counts TEXT NOT NULL, changes TEXT NOT NULL,
      unchanged INTEGER NOT NULL, undoneAt TEXT, undoCounts TEXT
    );
    CREATE INDEX IF NOT EXISTS catalog_import_owner ON catalog_imports(owner,createdAt DESC)
  `)
  const collectionWork = collectionMigration(db, shelves, playlists)
  const run = db.prepare('SELECT * FROM catalog_imports WHERE owner=? AND id=?')
  const recent = db.prepare(`SELECT id,createdAt,libraryName,counts,undoneAt,unchanged,
    (SELECT json_group_array(json_extract(value,'$.book')) FROM json_each(changes)) AS localBooks
    FROM catalog_imports WHERE owner=? ORDER BY createdAt DESC,id DESC LIMIT 30`)
  const save = db.prepare(`INSERT INTO catalog_imports
    (id,owner,library,libraryName,createdAt,selection,counts,changes,unchanged) VALUES(?,?,?,?,?,?,?,?,?)`)
  const undone = db.prepare('UPDATE catalog_imports SET undoneAt=?,undoCounts=? WHERE owner=? AND id=? AND undoneAt IS NULL')
  const state = db.prepare('SELECT status,statusUpdatedAt,rating,ratedAt FROM reader_state WHERE user=? AND book=?')
  const clearState = db.prepare('DELETE FROM reader_state WHERE user=? AND book=?')
  const restoreState = db.prepare('UPDATE reader_state SET status=?,statusUpdatedAt=?,rating=?,ratedAt=? WHERE user=? AND book=?')
  const knownDates = db.prepare('SELECT finishedAt FROM book_finishes WHERE user=? AND book=?')
  const finish = db.prepare('INSERT INTO book_finishes(user,book,finishedAt) VALUES(?,?,?)')
  const dropFinish = db.prepare('DELETE FROM book_finishes WHERE user=? AND book=? AND id=? AND finishedAt=?')
  const sessionsAt = db.prepare('SELECT data FROM activity WHERE user=? AND book=? AND started=?')
  const savedSession = db.prepare('SELECT id,data FROM activity WHERE user=? AND session=?')
  const dropSession = db.prepare('DELETE FROM activity WHERE user=? AND book=? AND id=? AND data=?')

  const plans = new Map()
  const busy = new Set()

  async function latest(client, ids, libraryId, signal) {
    const visible = new Map()
    for (let start = 0; start < ids.length; start += 50) {
      check(!signal.aborted, 408, 'The catalog check timed out')
      const batch = await books.exportBatch(client, ids.slice(start, start + 50))
      for (const [id, book] of batch) if (book.libraryId === libraryId) visible.set(id, book)
    }
    return visible
  }

  async function matchingCatalog(client, library, source, signal) {
    if (client.ingest && source.some(row => row.positions.reading.length || row.positions.audio) && await mayVerifyPositions(client)) {
      const target = db.prepare('SELECT f.id FROM local_book_fingerprints f JOIN visible_local_books b ON b.id=f.id ' +
        'WHERE f.library=? AND f.hash=?')
      for (const row of source) {
        const { reading, audio } = row.positions
        if (audio?.evidence || (audio && reading.length) || reading.length > 1) continue
        const hash = audio ? mediaFingerprint(audio.tracks.map(track => ({ hash: track.sha256 }))) : reading[0]?.sha256
        if (hash) row.matchedBookId = target.get(library, hash)?.id
      }
      if (source.every(row => row.matchedBookId)) {
        const ids = [...new Set(source.map(row => row.matchedBookId))]
        return latest(client, ids, library, signal)
      }
    } else {
      check(!source.some(row => row.matchedBookId), 403, 'File verification permission changed. Preview again.')
    }
    return scanDestination(books, client, library, signal, source)
  }

  async function preview(client, body, signal) {
    const document = client.ingest ? standaloneReadingDocument(body.document) : body.document
    const source = importRows(document)
    const destination = await destinationLibrary(client, integer(body.libraryId))
    matchCopies?.(destination.id, document, source)
    const catalog = await matchingCatalog(client, destination.id, source, signal)
    const matches = matchImport(source, catalog.values())
    const now = Date.now()
    for (const [owner, entry] of plans) if (entry.expires < now) plans.delete(owner)
    check(plans.has(client.user) || plans.size < 12, 429, 'Too many import previews are open')
    const sources = new Map()
    for (const row of source) {
      const item = matches.items[row.row]
      if (!['matched', 'review'].includes(item.status)) continue
      for (const { id, name, positions } of row.collections) {
        if (!sources.has(id)) sources.set(id, { id, name, books: 0 })
        sources.get(id).books++
        if (positions) sources.get(id).playlist = true
      }
    }
    const destinations = sources.size ? await shelves.migrationTargets(client) : []
    const plan = randomUUID()
    const targets = new Map()
    for (const item of matches.items) {
      for (const target of item.target ? [item.target] : item.candidates ?? [])
        targets.set(target.id, targetStamp(matches.targets.get(target.id).book))
    }
    plans.set(client.user, { id: plan, source, items: matches.items, targets, destination, sources, destinations, expires: now + planTtl })
    return { plan, library: { id: destination.id, name: destination.name }, items: matches.items, counts: matches.counts,
      ...(sources.size && { collectionSources: [...sources.values()], collectionDestinations: destinations, ...(client.ingest && { canCreateCollections: true }) }) }
  }

  function collectionMappings(value = []) {
    check(Array.isArray(value) && value.length <= 200, 400, 'Choose up to 200 collection mappings')
    const seen = new Set()
    return value.map(item => {
      check(item && typeof item === 'object')
      const sourceId = integer(item.sourceId)
      check(!seen.has(sourceId), 400, 'Choose one destination per source collection')
      seen.add(sourceId)
      if (item.createName !== undefined) {
        check(item.destinationId === undefined && typeof item.createName === 'string', 400, 'Choose one collection destination')
        const createName = item.createName.trim()
        check(createName && createName.length <= 100 && !/[\p{Cc}]/u.test(createName), 400, 'Name the collection in up to 100 characters')
        return { sourceId, createName }
      }
      return { sourceId, destinationId: integer(item.destinationId) }
    }).sort((a, b) => a.sourceId - b.sourceId)
  }

  function mappedCollections(plan, chosen, mappings) {
    if (!mappings.length) return []
    const destinations = new Map(plan.destinations.map(item => [item.id, item.name]))
    const bySource = new Map()
    for (const { sourceId, destinationId, createName } of mappings) {
      if (createName) {
        check(plan.sources.has(sourceId), 400, 'Choose a collection from the preview')
        bySource.set(sourceId, createName)
        continue
      }
      check(plan.sources.has(sourceId) && destinations.has(destinationId), 400, 'Choose a private collection from the preview')
      bySource.set(sourceId, destinationId)
    }
    const assignments = new Map()
    const sequences = new Map()
    for (const { row, bookId } of chosen) {
      for (const source of plan.source[row].collections) {
        const target = bySource.get(source.id)
        if (!target) continue
        if (!assignments.has(target)) assignments.set(target, new Set())
        assignments.get(target).add(bookId)
        if (typeof target === 'string' && source.positions) {
          if (!sequences.has(target)) sequences.set(target, [])
          for (const position of source.positions) sequences.get(target).push({ position, bookId })
        }
      }
    }
    check([...assignments.values()].reduce((total, ids) => total + ids.size, 0) <= 5000,
      413, 'Choose up to 5,000 book-to-collection assignments')
    return [...assignments].map(([target, ids]) => ({
      ...(typeof target === 'string' ? { create: true, name: target } : { target, name: destinations.get(target) }),
      sequence: sequences.get(target)?.sort((a, b) => a.position - b.position).map(item => item.bookId),
      books: [...ids].map(id => ({ id, stamp: plan.targets.get(id) })),
    }))
  }

  function result(row, localBooks) {
    const summary = collectionWork.summary(row.id)
    const counts = JSON.parse(row.counts)
    const total = counts.books + row.unchanged
    const unique = new Set(localBooks ?? JSON.parse(row.changes).map(item => item.book))
    for (const id of summary.books) unique.add(id)
    return {
      run: row.id, counts: { ...counts, ...summary.counts, books: unique.size }, unchanged: total - unique.size,
      ...(summary.pending && !summary.undoing && { collectionsPending: true }),
    }
  }

  async function collect(client, row, signal, visible, fresh = false) {
    check(row && !row.undoneAt, 404, 'Import unavailable')
    const previous = collectionWork.summary(row.id)
    const membership = collectionWork.pendingBooks(row.id)
    if (membership.length && previous.pending) {
      if (!visible) {
        await destinationLibrary(client, row.library)
        visible = await latest(client, membership, row.library, signal)
      }
      await collectionWork.apply(client, row.id, item => {
        const book = visible.get(item.id)
        return book && item.stamp === targetStamp(book)
      }, signal)
    }
    const outcome = result(row)
    if ((fresh && outcome.counts.books) ||
        (outcome.counts.collectionMemberships ?? 0) > (previous.counts.collectionMemberships ?? 0) ||
        (outcome.counts.unconfirmedMemberships ?? 0) > (previous.counts.unconfirmedMemberships ?? 0)) changed(client.user)
    return outcome
  }

  function addSession(client, book, source) {
    const files = book.files.filter(file => (file.format === source.format ||
      (source.format === 'audiobook' && file.kind === 'AUDIOBOOK')) &&
      (file.kind === 'AUDIOBOOK') === (source.sessionType === 'listen'))
    if (files.length !== 1) return null
    const [file] = files
    const prior = sessionsAt.all(client.user, book.id, source.startedAt)
    if (prior.some(({ data }) => {
      const entry = JSON.parse(data)
      return entry.bookFileId === file.id && entry.sessionType === source.sessionType && entry.source === source.source
    })) return null
    const sessionId = 'migration-' + digest(JSON.stringify([book.id, file.id, source.startedAt, source.sessionType, source.source]))
    if (savedSession.get(client.user, sessionId)) return null
    activity.record(client, book, file, { ...source, sessionId }, undefined, source.playback)
    return savedSession.get(client.user, sessionId)
  }

  async function verifyPositions(client, chosen, plan, visible, signal) {
    const wanted = chosen.filter(({ row }) => {
      const position = plan.source[row].positions
      return position.reading.length || position.audio || position.unverified
    })
    const proof = new Map()
    if (!wanted.length) return proof
    const permitted = wanted.some(({ row }) => plan.source[row].positions.reading.length || plan.source[row].positions.audio) &&
      await mayVerifyPositions(client)
    const hash = permitted ? positionFingerprintBudget(client, signal) : null
    const probe = permitted ? positionProbeBudget(client, signal) : null
    for (const { row, bookId } of wanted) {
      const entry = plan.source[row].positions
      const checked = hash && (entry.reading.length || entry.audio) ? await verifyPositionTransfer(client, visible.get(bookId), entry, player, hash, probe)
        : { reading: [], rejected: entry.proven + entry.unverified }
      proof.set(bookId, checked)
    }
    if (hash) check(await mayVerifyPositions(client), 403, 'Download access changed')
    return proof
  }

  function restorePositions(user, book, proof, log, counts) {
    if (!proof) return
    let rejected = proof.rejected
    const positions = []
    for (const { file, writes } of proof.reading) {
      if (!writes.length) continue
      const eligible = writes.filter(write => !book.existingProgress?.[file.kind]?.[write.kind])
      const saved = reader.importPositions(user, book, file, eligible)
      if (saved.text) counts.textPositions = (counts.textPositions ?? 0) + 1
      if (saved.narration) counts.narrationPositions = (counts.narrationPositions ?? 0) + 1
      const recorded = Object.keys(saved).length
      rejected += writes.length - recorded
      if (recorded) positions.push({ fileId: file.id, version: file.version, saved })
    }
    if (positions.length) log.readingPositions = positions
    if (proof.audio?.sequence != null) {
      const position = !book.existingProgress?.AUDIOBOOK && player.importPosition(user, book, proof.audio)
      if (position) {
        counts.audioPositions = (counts.audioPositions ?? 0) + 1
        log.audioPosition = position
      } else rejected++
    }
    if (rejected) counts.rejectedPositions = (counts.rejectedPositions ?? 0) + rejected
  }

  function importMarks(user, book, source, proof, log, counts) {
    const changeNames = { annotations: 'highlights', bookmarks: 'bookmarks', audio: 'audioBookmarks',
      unplaced: 'unplacedHighlights', skipped: 'skippedMarks', duplicate: 'skippedMarks' }
    const records = []
    for (const mark of source.items) {
      const result = marks.restore(user, book, mark, proof)
      const field = changeNames[result.status]
      counts[field] = (counts[field] ?? 0) + 1
      if (result.record) records.push(result.record)
    }
    if (source.rejected) counts.skippedMarks = (counts.skippedMarks ?? 0) + source.rejected
    if (records.length) log.marks = records
  }

  function applyRows(client, choices, source, visible, positionProof) {
    const counts = { books: 0, statuses: 0, ratings: 0, finishes: 0, sessions: 0 }
    const changes = []
    for (const { row, bookId } of choices) {
      const entry = source[row]
      const book = visible.get(bookId)
      const before = state.get(client.user, bookId) ?? null
      const log = { book: bookId, stamp: targetStamp(book), dates: [], sessions: [] }
      if (entry.status && !before?.status && !before?.statusUpdatedAt &&
          (!book.readStatus || book.readStatus.status === 'unread')) {
        readerState.setStatus(client.user, bookId, entry.status.status,
          entry.status.updatedAt ?? (entry.status.status === 'read' ? entry.finishes.at(-1) : undefined))
        counts.statuses++
      }
      if (entry.rating !== null && !before?.ratedAt && book.rating == null) {
        readerState.setRating(client.user, bookId, entry.rating)
        counts.ratings++
      }
      const after = state.get(client.user, bookId) ?? null
      if (!same(before, after)) log.state = { before, after }
      const dates = new Set(knownDates.all(client.user, bookId).map(row => row.finishedAt))
      if (book.dateFinished && Number.isFinite(Date.parse(book.dateFinished)))
        dates.add(new Date(book.dateFinished).toISOString())
      for (const date of entry.finishes) {
        if (dates.has(date)) continue
        const id = Number(finish.run(client.user, bookId, date).lastInsertRowid)
        log.dates.push({ id, date })
        counts.finishes++
      }
      for (const session of entry.sessions) {
        const added = addSession(client, book, session)
        if (added) {
          log.sessions.push(added)
          counts.sessions++
        }
      }
      const verified = positionProof.get(bookId)
      restorePositions(client.user, book, verified, log, counts)
      importMarks(client.user, book, entry.marks, verified, log, counts)
      if (log.state || log.dates.length || log.sessions.length || log.readingPositions || log.audioPosition || log.marks) {
        counts.books++
        changes.push(log)
      }
    }
    return { counts, changes, unchanged: choices.length - counts.books }
  }

  async function apply(client, body, signal) {
    check(typeof body.plan === 'string' && idPattern.test(body.plan), 400, 'Preview this import first')
    const chosen = importSelections(body.choices)
    const mappings = collectionMappings(body.collectionMappings)
    const names = mappings.filter(item => item.createName).map(item => item.createName)
    if (names.length) {
      check(client.ingest, 400, 'Choose an existing private collection')
      check(new Set(names).size === names.length, 400, 'Use a different name for each new collection')
    }
    const selection = digest(JSON.stringify(mappings.length ? [chosen, mappings] : chosen))
    const existing = run.get(client.user, body.plan)
    if (existing) {
      check(existing.selection === selection && !existing.undoneAt, 409, 'This import has already been used')
      return collect(client, existing, signal)
    }
    const plan = plans.get(client.user)
    check(plan?.id === body.plan && plan.expires > Date.now(), 404, 'This preview expired. Preview again.')
    check(chosen.every(({ row, bookId }) => canChoose(plan.items[row], bookId)), 400, 'Choose only destinations listed in the preview')
    const collectionPlan = mappedCollections(plan, chosen, mappings)
    const destination = await destinationLibrary(client, plan.destination.id)
    const catalog = await matchingCatalog(client, destination.id, plan.source, signal)
    const current = matchImport(plan.source, catalog.values())
    check(chosen.every(({ row, bookId }) => same(plan.items[row], current.items[row]) &&
      plan.targets.get(bookId) === targetStamp(catalog.get(bookId))),
      409, 'A destination edition changed. Preview again.')
    const ids = chosen.map(item => item.bookId)
    const fetchCurrent = async () => {
      const rows = await latest(client, ids, destination.id, signal)
      check(chosen.every(({ bookId }) => rows.has(bookId) && plan.targets.get(bookId) === targetStamp(rows.get(bookId))),
        409, 'A destination edition changed. Preview again.')
      return rows
    }
    let visible = await fetchCurrent()
    const positions = await verifyPositions(client, chosen, plan, visible, signal)
    if ([...positions.values()].some(position => position.reading.length || position.audio)) visible = await fetchCurrent()
    check(!signal.aborted, 408, 'The import did not finish')
    transaction(db, () => {
      const saved = applyRows(client, chosen, plan.source, visible, positions)
      if (saved.counts.audioPositions) resetListening(client.user)
      save.run(plan.id, client.user, destination.id, destination.name, new Date().toISOString(), selection,
        JSON.stringify(saved.counts), JSON.stringify(saved.changes), saved.unchanged)
      collectionWork.prepare(plan.id, collectionPlan, client)
    })
    plans.delete(client.user)
    return collect(client, run.get(client.user, plan.id), signal, visible, true)
  }

  function stateFields(imported) {
    return imported ? [['status', 'statusUpdatedAt'], ['rating', 'ratedAt']]
      .filter(pair => pair.some(key => (imported.before?.[key] ?? null) !== imported.after[key])) : []
  }

  function undoState(user, book, imported, pairs) {
    if (!pairs.length) return 0
    const current = state.get(user, book)
    if (!current) return 0
    let restored = 0
    for (const pair of pairs) {
      if (!pair.every(key => current[key] === imported.after[key])) continue
      for (const key of pair) current[key] = imported.before?.[key] ?? null
      restored++
    }
    if (!restored) return 0
    if (Object.values(current).every(value => value === null)) clearState.run(user, book)
    else restoreState.run(current.status, current.statusUpdatedAt, current.rating, current.ratedAt, user, book)
    return restored
  }

  async function undo(client, id, signal) {
    const existing = run.get(client.user, id)
    check(existing, 404, 'Import unavailable')
    if (existing.undoneAt) return JSON.parse(existing.undoCounts)
    await destinationLibrary(client, existing.library)
    const changes = JSON.parse(existing.changes)
    const ids = [...new Set([...changes.map(item => item.book), ...collectionWork.pendingBooks(id)])]
    const visible = await latest(client, ids, existing.library, signal)
    check(!signal.aborted, 408, 'Undo did not finish')
    const membership = await collectionWork.undo(client, id, item => {
      const book = visible.get(item.id)
      return book && item.stamp === targetStamp(book)
    }, signal)
    const result = transaction(db, () => {
      let audioRemoved = 0
      let restored = membership.restored
      let skipped = membership.skipped
      for (const { book, stamp, state: imported, dates, sessions, readingPositions = [], audioPosition, marks: savedMarks = [] } of changes) {
        const fields = stateFields(imported)
        const positions = readingPositions.reduce((total, item) => total + Object.keys(item.saved).length, 0)
        const count = fields.length + dates.length + sessions.length + positions + Number(!!audioPosition) + savedMarks.length
        const target = visible.get(book)
        if (!target || targetStamp(target) !== stamp) {
          skipped += count
          continue
        }
        let removed = undoState(client.user, book, imported, fields)
        for (const { id, date } of dates) removed += Number(dropFinish.run(client.user, book, id, date).changes)
        for (const { id, data } of sessions) removed += Number(dropSession.run(client.user, book, id, data).changes)
        for (const position of readingPositions) removed += reader.undoPositions(client.user, target, position)
        if (audioPosition && player.undoPosition(client.user, target, audioPosition)) {
          audioRemoved++
          removed++
        }
        for (const mark of savedMarks) removed += marks.undo(client.user, target, mark)
        restored += removed
        skipped += count - removed
      }
      if (audioRemoved) resetListening(client.user)
      undone.run(new Date().toISOString(), JSON.stringify({ restored, skipped }), client.user, id)
      return { restored, skipped }
    })
    if (result.restored) changed(client.user)
    return result
  }

  return async (client, action, body, id, signal) => {
    if (action === 'history') return { items: recent.all(client.user).map(row => {
      const { counts, collectionsPending } = result(row, JSON.parse(row.localBooks))
      return { id: row.id, createdAt: row.createdAt, libraryName: row.libraryName, counts,
        undoneAt: row.undoneAt, ...(collectionsPending && { collectionsPending: true }) }
    }) }
    check(!busy.has(client.user) && busy.size < 3, 429, 'Another catalog import is running')
    busy.add(client.user)
    const timeout = AbortSignal.timeout(action === 'apply' || action === 'retry' ? 120000 : 60000)
    const stop = signal ? AbortSignal.any([signal, timeout]) : timeout
    const scoped = {
      ...client,
      get: path => client.get(path, stop),
      request: (path, range, local, ...rest) =>
        client.request(path, range, local && local !== stop ? AbortSignal.any([stop, local]) : stop, ...rest),
    }
    try {
      if (action === 'preview') return await preview(scoped, body, stop)
      if (action === 'undo') return await undo(scoped, id, stop)
      if (action === 'retry') return await collect(scoped, run.get(client.user, id), stop)
      return await apply(scoped, body, stop)
    } catch (error) {
      check(!timeout.aborted, 408, 'The request took too long. Try a smaller library or export.')
      throw error
    } finally {
      busy.delete(client.user)
    }
  }
}

