import { chapterList } from '../web/chapter-files.js'
import { randomUUID } from 'node:crypto'
import { check, digest, integer, timestamp, transaction } from './common.mjs'

export async function sourceManifest(client, book) {
  const file = book.files.find((f) => f.kind === 'AUDIOBOOK')
  check(file, 404, 'No audiobook')
  const info = await client.get('audiobooks/' + book.id + '/info?bookType=AUDIOBOOK')
  check(info.bookFileId === file.id && info.bookId === book.id, 412, 'Audio edition changed')
  return manifestFor(file, info)
}

function manifestFor(file, info) {
  const tracks = info.folderBased
    ? info.tracks
    : [
        {
          index: 0,
          fileName: file.filename,
          durationMs: info.durationMs,
          fileSizeBytes: info.totalSizeBytes,
        },
      ]
  check(tracks?.length && tracks.every((track) => track.durationMs > 0), 422, 'Audio durations unavailable')
  // Tag edits change byte counts without changing the recording or its timeline.
  const identity = info.originalSizes
    ? tracks.map((track, i) => ({ ...track, fileSizeBytes: info.originalSizes[i] })) : tracks
  const revision = digest(JSON.stringify([file.version, identity]))
  let totalDurationMs = 0
  const assets = tracks.map((track, sequence) => {
    const startMs = totalDurationMs
    totalDurationMs += track.durationMs
    return {
      assetId: 'aud_' + revision.slice(0, 24) + '_' + sequence,
      sequence,
      fileId: file.id,
      startMs,
      durationMs: track.durationMs,
      sizeBytes: track.fileSizeBytes,
      trackIndex: info.folderBased ? track.index : undefined,
      format: track.fileName?.split('.').pop().toLowerCase() ?? file.format,
    }
  })
  const chapters = (info.chapters ?? []).map((c, i) => ({
    title: c.title || 'Chapter ' + (i + 1),
    startMs: c.startTimeMs,
  }))
  return { assets, chapters, revision, totalDurationMs }
}

export function sourceChapters(rows, start) {
  if (rows == null || (Array.isArray(rows) && !rows.length)) return undefined
  return chapterList(rows, Number.MAX_SAFE_INTEGER, start)
}

export function importChapters(db, book, info, chapters) {
  const media = manifestFor(book.files[0], info)
  if (chapters.at(-1).startMs >= media.totalDurationMs) return 0
  if (JSON.stringify(chapters) !== JSON.stringify(media.chapters))
    db.prepare('INSERT INTO audio_chapters VALUES(?,?,1,?)').run(book.id, media.revision, JSON.stringify(chapters))
  return chapters.length
}

function playbackState(asset, media, positionMs, capturedAt, revision, operationId) {
  const globalPositionMs = asset.startMs + positionMs
  const percentage = (100 * globalPositionMs) / media.totalDurationMs
  return {
    assetId: asset.assetId, operationId, positionMs, percentage, revision, manifestRevision: media.revision,
    capturedAt, completed: percentage >= 100, globalPositionMs, totalDurationMs: media.totalDurationMs,
    currentFileId: asset.fileId, positionSeconds: positionMs / 1000, updatedAt: capturedAt,
  }
}

export function audio(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS playback (
    user INTEGER, book INTEGER, version TEXT, state TEXT, updated TEXT, PRIMARY KEY(user,book)
  );
  CREATE INDEX IF NOT EXISTS playback_edition ON playback(book,version);
  CREATE INDEX IF NOT EXISTS playback_recent ON playback(user,updated DESC);
  CREATE TABLE IF NOT EXISTS operations (
    user INTEGER, operation TEXT, signature TEXT, state TEXT, created INTEGER, PRIMARY KEY(user,operation)
  );
  CREATE INDEX IF NOT EXISTS operations_age ON operations(created)`)
  db.exec(`CREATE TABLE IF NOT EXISTS audio_chapters(
    book INTEGER PRIMARY KEY, media TEXT NOT NULL, generation INTEGER NOT NULL, chapters TEXT
  )`)
  const saved = db.prepare('SELECT * FROM audio_chapters WHERE book=?')
  function applyChapters(id, media) {
    const row = saved.get(id)
    const chaptersEdited = row?.media === media.revision && row.chapters != null
    const chapterRevision = digest(JSON.stringify([id, media.revision, media.chapters, row?.generation]))
    return { ...media, chapters: chaptersEdited ? JSON.parse(row.chapters) : media.chapters, chapterRevision, chaptersEdited }
  }

  async function manifest(client, book) {
    return applyChapters(book.id, await sourceManifest(client, book))
  }

  async function editChapters(client, book, body) {
    const account = await client.get('users/me')
    check(account.id === client.user, 401)
    const permissions = account.permissions ?? {}
    check(!permissions.demoUser && (permissions.admin || permissions.canEditMetadata), 403)
    const media = await sourceManifest(client, book)
    let edited = null
    if (body.chapters !== null) {
      edited = chapterList(body.chapters, media.totalDurationMs)
      check(edited)
    }
    return transaction(db, () => {
      check(applyChapters(book.id, media).chapterRevision === body.chapterRevision, 409, 'Reload the chapter list')
      db.prepare(`INSERT INTO audio_chapters VALUES(?,?,1,?)
        ON CONFLICT(book) DO UPDATE SET media=excluded.media,generation=generation+1,chapters=excluded.chapters`)
        .run(book.id, media.revision, edited && JSON.stringify(edited))
      return applyChapters(book.id, media)
    })
  }

  const playback = db.prepare('SELECT state,version FROM playback WHERE user=? AND book=?')
  const put = db.prepare('INSERT OR REPLACE INTO playback VALUES(?,?,?,?,?)')
  const remove = db.prepare('DELETE FROM playback WHERE user=? AND book=? AND version=? AND state=?')

  function read(user, book) {
    const row = playback.get(user, book.id)
    if (row && book.files.some((f) => f.version === row.version)) return JSON.parse(row.state)
  }

  function reset(user, book, media) {
    const file = book.files.find((f) => f.id === media.assets[0].fileId)
    const resetAt = new Date().toISOString()
    const state = { resetAt, currentFileId: file.id, manifestRevision: media.revision }
    put.run(user, book.id, file.version, JSON.stringify(state), resetAt)
  }

  function importPosition(user, book, { media, sequence, positionMs, capturedAt }) {
    if (playback.get(user, book.id)) return null
    const asset = media.assets[sequence]
    const file = book.files.find(candidate => candidate.id === asset?.fileId)
    if (!file || positionMs > asset.durationMs) return null
    let asOf
    try {
      asOf = timestamp(capturedAt)
    } catch (error) {
      if (error.status !== 400) throw error
      return null
    }
    if (Date.parse(asOf) > Date.now() + 300000) return null
    const state = JSON.stringify(playbackState(asset, media, positionMs, asOf, 1, randomUUID()))
    put.run(user, book.id, file.version, state, asOf)
    return { version: file.version, state }
  }

  function undoPosition(user, book, { version, state }) {
    return Number(remove.run(user, book.id, version, state).changes)
  }

  function save(user, book, media, body) {
    const { operationId, assetId, positionMs, manifestRevision, baseRevision } = body
    check(
      typeof operationId === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(operationId),
    )
    check(manifestRevision === media.revision, 412, 'Audio tracks changed')
    const asset = media.assets.find((a) => a.assetId === assetId)
    check(asset)
    integer(positionMs, 0, asset.durationMs)
    integer(baseRevision, 0)
    const capturedAt = timestamp(body.capturedAt)
    check(Date.parse(capturedAt) <= Date.now() + 300000)
    const signature = digest(
      JSON.stringify([book.id, assetId, positionMs, manifestRevision, baseRevision, capturedAt]),
    )
    return transaction(db, () => {
      const old = read(user, book)
      if (old?.resetAt && old.manifestRevision === manifestRevision && capturedAt <= old.resetAt)
        return { errorCode: 'PLAYBACK_RESET', errorMeta: { resetAt: old.resetAt } }
      const prior = db.prepare('SELECT * FROM operations WHERE user=? AND operation=?').get(user, operationId)
      if (prior) {
        check(prior.signature === signature, 409, 'Operation already used')
        return JSON.parse(prior.state)
      }
      const same = !old?.resetAt && old?.manifestRevision === manifestRevision
      check(
        (same ? old.revision : 0) === baseRevision && (!same || old.capturedAt <= capturedAt),
        409,
        'Reload playback position',
      )
      const state = playbackState(asset, media, positionMs, capturedAt, baseRevision + 1, operationId)
      const version = book.files.find((file) => file.id === asset.fileId).version
      put.run(user, book.id, version, JSON.stringify(state), capturedAt)
      db.prepare('INSERT INTO operations VALUES(?,?,?,?,?)').run(
        user,
        operationId,
        signature,
        JSON.stringify(state),
        Date.now(),
      )
      db.prepare('DELETE FROM operations WHERE created<?').run(Date.now() - 7 * 86400000)
      return state
    })
  }
  return { read, save, reset, manifest, editChapters, importPosition, undoPosition }
}

export function extendRecording(db, before, after) {
  const id = before.file.id
  const old = manifestFor(before.file, before.info)
  const next = manifestFor(after.file, after.info)
  if (next.assets.length <= old.assets.length ||
    old.assets.some((asset, i) => next.assets[i].durationMs !== asset.durationMs || next.assets[i].format !== asset.format))
    return false

  const rows = db.prepare('SELECT user,state FROM playback WHERE book=? AND version=?').all(id, before.file.version)
  const update = db.prepare('UPDATE playback SET version=?,state=? WHERE user=? AND book=?')
  for (const row of rows) {
    const state = JSON.parse(row.state)
    if (state.manifestRevision !== old.revision) continue
    if (state.resetAt) state.manifestRevision = next.revision
    else {
      const track = old.assets.find(asset => asset.assetId === state.assetId)
      if (!track || !Number.isSafeInteger(state.positionMs) || state.positionMs < 0 || state.positionMs > track.durationMs) continue
      const position = track.startMs + state.positionMs
      if (state.globalPositionMs != null && state.globalPositionMs !== position) continue
      const finished = position === old.totalDurationMs
      const asset = next.assets[finished ? old.assets.length : track.sequence]
      const moved = playbackState(asset, next, finished ? 0 : state.positionMs,
        state.capturedAt ?? state.updatedAt, (state.revision ?? 0) + 1, state.operationId)
      Object.assign(state, moved, { updatedAt: state.updatedAt ?? moved.updatedAt })
    }
    update.run(after.file.version, JSON.stringify(state), row.user, id)
  }

  const saved = db.prepare('SELECT chapters FROM audio_chapters WHERE book=? AND media=?').get(id, old.revision)
  if (saved?.chapters) {
    const chapters = JSON.parse(saved.chapters)
    const appended = next.chapters.filter(chapter => chapter.startMs >= old.totalDurationMs)
    chapters.push(...appended.slice(0, 2000 - chapters.length))
    db.prepare('UPDATE audio_chapters SET media=?,generation=generation+1,chapters=? WHERE book=?')
      .run(next.revision, JSON.stringify(chapters), id)
  }
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='abs_hidden_items'").get())
    db.prepare('UPDATE abs_hidden_items SET manifest=? WHERE book=? AND manifest=?').run(next.revision, id, old.revision)
  return true
}
