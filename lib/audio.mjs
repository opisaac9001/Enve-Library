import { check, digest, integer, timestamp, transaction } from './common.mjs'

export async function manifest(client, book) {
  const file = book.files.find((f) => f.kind === 'AUDIOBOOK')
  check(file, 404, 'No audiobook')
  const info = await client.get('audiobooks/' + book.id + '/info?bookType=AUDIOBOOK')
  check(info.bookFileId === file.id && info.bookId === book.id, 412, 'Audio edition changed')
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
  const revision = digest(JSON.stringify([file.version, tracks]))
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

export function audio(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS playback (
    user INTEGER, book INTEGER, version TEXT, state TEXT, updated TEXT, PRIMARY KEY(user,book)
  );
  CREATE INDEX IF NOT EXISTS playback_recent ON playback(user,updated DESC);
  CREATE TABLE IF NOT EXISTS operations (
    user INTEGER, operation TEXT, signature TEXT, state TEXT, created INTEGER, PRIMARY KEY(user,operation)
  );
  CREATE INDEX IF NOT EXISTS operations_age ON operations(created)`)
  function read(user, book) {
    const row = db.prepare('SELECT state,version FROM playback WHERE user=? AND book=?').get(user, book.id)
    if (row && book.files.some((f) => f.version === row.version)) return JSON.parse(row.state)
  }

  function reset(user, book, media) {
    const file = book.files.find((f) => f.id === media.assets[0].fileId)
    const resetAt = new Date().toISOString()
    const state = { resetAt, currentFileId: file.id, manifestRevision: media.revision }
    db.prepare('INSERT OR REPLACE INTO playback VALUES(?,?,?,?,?)').run(
      user,
      book.id,
      file.version,
      JSON.stringify(state),
      resetAt,
    )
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
      const globalPositionMs = asset.startMs + positionMs
      const percentage = (100 * globalPositionMs) / media.totalDurationMs
      const state = {
        assetId,
        operationId,
        positionMs,
        percentage,
        revision: baseRevision + 1,
        manifestRevision,
        capturedAt,
        completed: percentage >= 100,
        globalPositionMs,
        totalDurationMs: media.totalDurationMs,
        currentFileId: asset.fileId,
        positionSeconds: positionMs / 1000,
        updatedAt: capturedAt,
      }
      const version = book.files.find((file) => file.id === asset.fileId).version
      db.prepare('INSERT OR REPLACE INTO playback VALUES(?,?,?,?,?)').run(
        user,
        book.id,
        version,
        JSON.stringify(state),
        capturedAt,
      )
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
  return { read, save, reset }
}
