import { randomUUID } from 'node:crypto'
import { check, integer } from './common.mjs'
import { protocol } from './abs-auth.mjs'
import { hlsTrack, needsTranscoding, validateHls } from './abs-hls.mjs'
import { absItem } from './abs-items.mjs'

export function absProgress(id, state, hidden) {
  const at = Date.parse(state.resetAt ?? state.updatedAt)
  return {
    id: String(id), libraryItemId: String(id), bookId: String(id), episodeId: null,
    duration: state.resetAt ? 0 : state.totalDurationMs / 1000, currentTime: state.resetAt ? 0 : state.globalPositionMs / 1000,
    progress: state.resetAt ? 0 : state.percentage / 100, isFinished: !!state.completed, hideFromContinueListening: hidden,
    lastUpdate: at, startedAt: at, finishedAt: state.completed ? at : null,
  }
}

export function absPlayback(db, player, events, updates, canTranscode) {
  db.exec(`CREATE TABLE IF NOT EXISTS abs_playback(
    id TEXT PRIMARY KEY, session INTEGER NOT NULL REFERENCES abs_sessions(session) ON DELETE CASCADE,
    book INTEGER NOT NULL REFERENCES local_books(id) ON DELETE CASCADE,
    manifest TEXT NOT NULL, position TEXT, player TEXT, started INTEGER, updated INTEGER,
    initial REAL, listened REAL, lastSync TEXT
  ); CREATE INDEX IF NOT EXISTS abs_current ON abs_playback(session,updated)`)
  db.exec('CREATE TABLE IF NOT EXISTS abs_transcodes(id TEXT PRIMARY KEY REFERENCES abs_playback(id) ON DELETE CASCADE)')
  const active = db.prepare(`SELECT p.*,t.id IS NOT NULL transcode FROM abs_playback p
    LEFT JOIN abs_transcodes t ON t.id=p.id WHERE p.session=? AND p.id=? AND p.updated>?`)
  const lifetime = 36 * 3600000
  const revision = state => state?.operationId ?? state?.resetAt ?? null

  function session(client, id) {
    const row = active.get(client.sessionId, id, Date.now() - lifetime)
    check(row, 404, 'Playback session unavailable')
    return row
  }

  function describe(client, edition, row) {
    const { book, media, progress } = edition
    const item = absItem(book, media, { ...edition, expanded: true })
    const start = new Date(row.started)
    return {
      id: row.id, userId: String(client.user), libraryId: item.libraryId,
      libraryItemId: item.id, bookId: item.id, episodeId: null, mediaType: 'book',
      mediaMetadata: item.media.metadata, chapters: item.media.chapters,
      displayTitle: book.title, displayAuthor: item.media.metadata.authorName,
      coverPath: item.media.coverPath, duration: item.media.duration,
      playMethod: row.transcode ? 2 : 0, mediaPlayer: row.player, deviceInfo: {}, serverVersion: protocol,
      date: start.toISOString().slice(0, 10), dayOfWeek: start.toLocaleString('en-US', { weekday: 'long', timeZone: 'UTC' }),
      timeListening: row.listened, startTime: row.initial, currentTime: progress?.currentTime ?? 0,
      startedAt: row.started, updatedAt: row.updated, libraryItem: item,
      audioTracks: row.transcode ? [hlsTrack(row.id, book.title, item.media.duration)] : item.media.tracks,
    }
  }

  function open(client, edition, body) {
    const { book, media, progress } = edition
    check(media, 422, 'No audio tracks')
    check(body && typeof body === 'object' && !Array.isArray(body))
    const transcode = needsTranscoding(media, body)
    if (transcode) {
      check(canTranscode, 415, 'Audio conversion unavailable. Choose direct play.')
      validateHls(media)
    }
    const now = Date.now()
    db.prepare('DELETE FROM abs_playback WHERE updated<=?').run(now - lifetime)
    const count = db.prepare('SELECT count(*) n FROM abs_playback WHERE session=?').get(client.sessionId)
    check(count.n < 100, 429, 'Close an open playback session first')
    const id = randomUUID()
    const name = typeof body.mediaPlayer === 'string' ? body.mediaPlayer.slice(0, 100) : 'unknown'
    db.prepare('INSERT INTO abs_playback VALUES(?,?,?,?,?,?,?,?,?,0,NULL)').run(
      id, client.sessionId, book.id, media.revision, revision(player.read(client.user, book)),
      name, now, now, progress?.currentTime ?? 0)
    if (transcode) db.prepare('INSERT INTO abs_transcodes VALUES(?)').run(id)
    return describe(client, edition, session(client, id))
  }

  function write(client, { book, media }, body, captured = body.lastUpdate) {
    check(media, 422, 'No audio tracks')
    const prior = player.read(client.user, book)
    const duration = media.totalDurationMs
    if (captured != null) {
      integer(captured, 1, Date.now())
      if (prior && Date.parse(prior.resetAt ?? prior.updatedAt) >= captured) return null
    }
    if (body.duration != null) check(Number.isFinite(body.duration) &&
      Math.abs(body.duration * 1000 - duration) <= 1000, 409, 'Recording length changed')
    if (body.currentTime != null) check(Number.isFinite(body.currentTime) && body.currentTime >= 0)
    if (body.progress != null) check(Number.isFinite(body.progress) && body.progress >= 0 && body.progress <= 1)
    check(body.ebookProgress == null && body.ebookLocation == null && !body.episodeId)
    let ms
    if (body.isFinished === true) ms = duration
    else if (Number.isFinite(body.currentTime)) ms = body.currentTime * 1000
    else if (Number.isFinite(body.progress)) ms = body.progress * duration
    else if (body.isFinished === false) {
      if (prior && !prior.completed) return prior
      ms = 0
    }
    else check(false, 400, 'Provide a playback position')
    const position = integer(Math.round(ms), 0, duration)
    const asset = media.assets.findLast(a => a.startMs <= position)
    if (prior?.manifestRevision === media.revision && prior.globalPositionMs === position) return prior
    const capturedAt = new Date(captured ?? Math.max(Date.now(), prior?.resetAt ? Date.parse(prior.resetAt) + 1 : 0)).toISOString()
    const state = player.save(client.user, book, media, {
      operationId: randomUUID(), assetId: asset.assetId, positionMs: position - asset.startMs,
      manifestRevision: media.revision, baseRevision: prior?.manifestRevision === media.revision ? prior.revision ?? 0 : 0,
      capturedAt,
    })
    check(!state.errorCode, 409)
    updates.publish(client.user, 'listening')
    return state
  }

  function sync(client, edition, row, action, body) {
    const { book, media } = edition
    const close = action === 'close'
    if (!close || Object.keys(body).length) check(row.manifest === media?.revision &&
      revision(player.read(client.user, book)) === row.position, 409, 'Playback changed. Reopen this book.')
    if (!action) return describe(client, edition, row)
    if (!close || Object.keys(body).length) {
      check(Number.isFinite(body.currentTime))
      const seconds = body.timeListened ?? 0
      check(Number.isFinite(seconds) && seconds >= 0 && seconds <= lifetime / 1000)
      const signature = JSON.stringify([body.currentTime, seconds, body.duration])
      if (row.lastSync !== signature) {
        const now = Date.now()
        const state = write(client, edition, { currentTime: body.currentTime, duration: body.duration })
        const listened = Math.min(row.listened + seconds, Math.max(0, (now - row.started) / 1000 + 2))
        if (Math.floor(listened) > Math.floor(row.listened)) {
          events.record(client, book, book.files[0], {
            sessionId: 'abs-' + row.id, sessionType: 'listen', source: 'Audiobookshelf client',
            startedAt: new Date(row.started).toISOString(), endedAt: new Date(now).toISOString(),
            durationSeconds: Math.floor(listened), endProgress: state.percentage,
          }, undefined, {
            transcode: !!row.transcode, startTime: row.initial, currentTime: state.globalPositionMs / 1000, duration: media.totalDurationMs / 1000,
          })
          updates.publish(client.user, 'activity')
        }
        db.prepare('UPDATE abs_playback SET updated=?,position=?,listened=?,lastSync=? WHERE id=?')
          .run(now, revision(state), listened, signature, row.id)
      }
    }
    if (close) db.prepare('DELETE FROM abs_playback WHERE id=?').run(row.id)
    return { success: true }
  }

  function offline(client, edition, body) {
    const { book, media } = edition
    const { id, startedAt, updatedAt, timeListening, currentTime, duration } = body
    check(media && typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id))
    check(!body.episodeId && (!body.userId || String(body.userId) === String(client.user)), 403)
    integer(startedAt)
    integer(updatedAt, startedAt, Date.now())
    check(Number.isFinite(timeListening) && timeListening >= 0 && timeListening <= (updatedAt - startedAt) / 1000 + 2)
    check(Number.isFinite(duration) && Math.abs(duration * 1000 - media.totalDurationMs) <= 1000, 409, 'Recording length changed')
    check(Number.isFinite(currentTime) && currentTime >= 0 && Math.round(currentTime * 1000) <= media.totalDurationMs)
    const startTime = body.startTime
    if (startTime != null) check(Number.isFinite(startTime) && startTime >= 0 && Math.round(startTime * 1000) <= media.totalDurationMs)
    if (timeListening >= 1) {
      events.record(client, book, book.files[0], {
        sessionId: 'abs-' + id, source: 'Audiobookshelf client', sessionType: 'listen',
        startedAt: new Date(startedAt).toISOString(), endedAt: new Date(updatedAt).toISOString(),
        durationSeconds: Math.floor(timeListening), endProgress: currentTime * 100000 / media.totalDurationMs,
      }, undefined, { offline: true, startTime, currentTime, duration: media.totalDurationMs / 1000 })
      updates.publish(client.user, 'activity')
    }
    const saved = write(client, edition, { currentTime, duration }, updatedAt)
    return { id, success: true, progressSynced: !!saved }
  }

  return { open, session, sync, write, offline }
}
