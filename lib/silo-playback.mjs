import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { check, digest, integer } from './common.mjs'
import { stream } from './media.mjs'
import { siloFileId } from './silo-items.mjs'
import { serveAdaptive } from './audio-adaptive.mjs'
import { validateHls } from './abs-hls.mjs'
import { siloPlan } from './silo-plan.mjs'

const lifetime = 36 * 3600000
const revision = state => state?.operationId ?? state?.resetAt ?? null
const identifier = value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value)

export function siloPlayback(db, { installation, auth, player, events, updates, progress, segments }) {
  const capabilities = { state: 'available', allowed: true, installation_id: installation, protocol_versions: [3] }
  const key = randomBytes(32)
  const sign = id => createHmac('sha256', key).update(id).digest('base64url')
  db.exec('CREATE TEMP TABLE silo_playback(id TEXT PRIMARY KEY, owner INTEGER, attempt TEXT, expires INTEGER, data TEXT, UNIQUE(owner,attempt))')
  const load = db.prepare('SELECT owner,data FROM silo_playback JOIN silo_sessions ON owner=session WHERE id=? AND silo_playback.expires>?')
  const prior = db.prepare('SELECT id,data FROM silo_playback WHERE owner=? AND attempt=?')
  const insert = db.prepare('INSERT INTO silo_playback VALUES(?,?,?,?,?)')
  const save = db.prepare('UPDATE silo_playback SET data=? WHERE id=?')
  const prune = db.prepare('DELETE FROM silo_playback WHERE expires<=? OR owner NOT IN (SELECT session FROM silo_sessions)')

  function get(id, owner) {
    const row = load.get(id, Date.now())
    check(row && row.owner === owner, 404, 'Playback session unavailable')
    return JSON.parse(row.data)
  }

  function authorize(id, token) {
    const supplied = Buffer.from(token)
    const expected = Buffer.from(sign(id))
    check(supplied.length === expected.length && timingSafeEqual(supplied, expected), 401)
    const row = load.get(id, Date.now())
    check(row && !JSON.parse(row.data).stop, 404, 'Playback session unavailable')
    return auth.scopedClient(row.owner)
  }

  function track({ book, media, hash }, row) {
    const asset = media.assets[row.index]
    check(asset && siloFileId(book, asset, hash) === row.file, 409, 'Recording changed')
    return asset
  }

  async function start(client, body, resolve) {
    check(body.protocol_version === 3 && identifier(body.playback_attempt_id))
    check(body.profile_id === String(client.user), 403)
    const persistence = body.progress_persistence ?? 'server'
    check(['server', 'client'].includes(persistence))
    const match = typeof body.file_id === 'string' && /^(\d+)-[a-f0-9]{32}$/.exec(body.file_id)
    check(match, 404)
    const edition = await resolve(+match[1])
    const { book, media, hash } = edition
    const asset = media.assets.find(part => siloFileId(book, part, hash) === body.file_id)
    check(asset, 404)
    const now = Date.now()
    prune.run(now)
    const previous = prior.get(client.sessionId, body.playback_attempt_id)
    const signature = digest(JSON.stringify(body))
    if (previous) {
      const row = JSON.parse(previous.data)
      check(row.signature === signature && !row.stop, 409, 'Playback attempt already used')
      return row.response
    }

    const state = player.read(client.user, book)
    const resume = persistence === 'server' && state?.assetId === asset.assetId && !state.completed
      ? state.positionMs / 1000 : 0
    const startSeconds = body.start_position ?? resume
    check(Number.isFinite(startSeconds) && startSeconds >= 0 && startSeconds <= asset.durationMs / 1000)
    const id = randomUUID()
    const streamUrl = '/api/v2/playback/media/' + id + '/' + sign(id)
    const response = siloPlan({
      body, sessionId: id, streamUrl, hlsUrl: segments && streamUrl + '/output.m3u8',
      asset, codec: edition.info.trackCodecs?.[asset.sequence] ?? edition.info.audioCodec,
      startSeconds, expiresAt: new Date(now + lifetime).toISOString(),
    })
    if (response.outcome === 'playable') {
      const transcode = response.playback_plan.delivery === 'server_transcode_hls'
      if (transcode) validateHls({ assets: [asset] })
      insert.run(id, client.sessionId, body.playback_attempt_id, now + lifetime, JSON.stringify({
        signature, response, transcode, file: body.file_id, book: book.id, index: asset.sequence, persistence,
        revision: revision(state), started: now, updated: now, listened: 0, initial: asset.startMs / 1000 + startSeconds,
      }))
    }
    return response
  }

  async function serve(req, res, client, id, resolve, part) {
    const row = get(id, client.sessionId)
    const edition = await resolve(row.book)
    const asset = track(edition, row)
    res.setHeader('Referrer-Policy', 'no-referrer')
    check(!!row.transcode === !!part, 404)
    if (part) {
      const rates = row.response.playback_plan.available_qualities.map(option => option.bitrate_kbps)
      const media = { assets: [{ ...asset, startMs: 0 }] }
      return serveAdaptive(req, res, client, segments, row.book, media, part, edition.verify, rates)
    }
    const suffix = asset.trackIndex == null ? '' : '&trackIndex=' + asset.trackIndex
    return stream(req, res, client, 'audiobooks/' + row.book + '/stream?bookType=AUDIOBOOK' + suffix,
      undefined, { verify: edition.verify })
  }

  async function mutate(client, id, body, stop, resolve) {
    const edition = await resolve(get(id, client.sessionId).book)
    const row = get(id, client.sessionId)
    const { book, media } = edition
    const asset = track(edition, row)
    const stopKey = stop && digest(JSON.stringify([body.stop_id, body.sequence, body.position]))
    if (stop) check(identifier(body.stop_id))
    if (row.stop) {
      check(stop, 410, 'Playback ended')
      check(row.stop === stopKey, 409, 'Playback already stopped')
      return { outcome: 'replayed', stop_id: body.stop_id, accepted: row.accepted }
    }

    function finish(outcome) {
      if (stop) row.stop = stopKey
      if (stop || outcome === 'applied') save.run(JSON.stringify(row), id)
      return { outcome, accepted: row.accepted, ...(stop && { stop_id: body.stop_id }) }
    }

    if (!stop || body.sequence !== undefined || body.position !== undefined) {
      const sequence = integer(body.sequence)
      check(Number.isFinite(body.position) && body.position >= 0 && body.position * 1000 <= asset.durationMs + 500)
      check(stop || typeof body.is_paused === 'boolean')
      const accepted = { sequence, position: Math.min(body.position, asset.durationMs / 1000), is_paused: stop || body.is_paused }
      if (row.accepted?.sequence >= sequence) {
        const same = JSON.stringify(accepted) === JSON.stringify(row.accepted)
        return finish(same ? 'replayed' : 'stale_sample')
      }
      if (row.persistence === 'server') {
        if (revision(player.read(client.user, book)) !== row.revision)
          return finish('stale_sample')
        const position = asset.startMs + Math.round(accepted.position * 1000)
        const state = progress.write(client, edition, position)
        check(state, 409, 'Playback changed')
        row.revision = revision(state)
        const now = Date.now()
        const before = Math.floor(row.listened / 1000)
        if (row.accepted && !row.accepted.is_paused)
          row.listened += Math.max(0, Math.min(now - row.updated, 60000, (accepted.position - row.accepted.position) * 1000))
        const seconds = Math.floor(row.listened / 1000)
        if (seconds > before) {
          events.record(client, book, book.files[0], {
            sessionId: 'silo-' + id, sessionType: 'listen', source: 'Silo client', durationSeconds: seconds,
            startedAt: new Date(row.started).toISOString(), endedAt: new Date(now).toISOString(), endProgress: state.percentage,
          }, undefined, { transcode: row.transcode, startTime: row.initial, currentTime: position / 1000, duration: media.totalDurationMs / 1000 })
          updates.publish(client.user, 'activity')
        }
        row.updated = now
      }
      row.accepted = accepted
    }
    return finish('applied')
  }

  return { capabilities, authorize, start, serve, mutate }
}
