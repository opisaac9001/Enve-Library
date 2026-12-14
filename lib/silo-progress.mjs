import { randomUUID } from 'node:crypto'
import { STATUS_CODES } from 'node:http'
import { HTTPError } from '../vendor/club/http.mjs'
import { check, digest, integer, timestamp } from './common.mjs'
import { decode, encode, siloScope } from './silo-catalog.mjs'

const accepted = new Set(['library_id', 'status', 'limit', 'cursor'])
const itemKeys = new Set(['media_item_id', 'position_ms', 'duration_ms', 'updated_at', 'client_ref', 'force_overwrite'])
const statuses = {
  in_progress: "json_extract(p.state,'$.completed')=0 AND json_extract(p.state,'$.globalPositionMs')>0",
  completed: "json_extract(p.state,'$.completed')=1",
}
const touched = `((${statuses.in_progress}) OR ${statuses.completed})`
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)

export function siloProgress(db, { player, updates }) {
  function progressQuery(account, given, status) {
    const { args, bind, where } = siloScope(account, given)
    where.push(`p.user=${bind(account.id)}`, "b.type='AUDIOBOOK'", "json_extract(p.state,'$.resetAt') IS NULL",
      status ? statuses[status] : touched,
      'p.version=silo_version(b.id,b.type,b.name,coalesce(o.bytes,b.bytes),b.added)')
    const filter = where.join(' AND ')
    const sql = `SELECT b.id,p.state,p.updated,p.version FROM playback p JOIN catalog_books b ON b.id=p.book
      LEFT JOIN local_file_originals o ON o.book=b.id WHERE ${filter}`
    return { args, bind, filter, sql }
  }

  function entry(row) {
    const state = JSON.parse(row.state)
    return {
      media_item_id: 'audiobook:' + row.id, position_seconds: state.globalPositionMs / 1000,
      duration_seconds: state.totalDurationMs / 1000, completed: !!state.completed, updated_at: state.updatedAt,
    }
  }

  function* capture(account) {
    const { sql, args } = progressQuery(account, () => undefined)
    for (const row of db.prepare(sql + ' ORDER BY p.updated DESC,b.id DESC').iterate(args))
      yield { id: row.id, version: row.version, item: entry(row) }
  }

  function list(account, query) {
    const params = Object.fromEntries(query)
    for (const [key, value] of Object.entries(params))
      check(value == null || accepted.has(key), 400, 'Unsupported progress parameter: ' + key)
    const given = key => params[key] ?? undefined
    const status = given('status')
    check(status === undefined || Object.hasOwn(statuses, status), 400, 'Unsupported progress status')
    const raw = given('limit') ?? 50
    const limit = integer(typeof raw === 'string' && /^\d{1,4}$/.test(raw) ? Number(raw) : raw, 1, 200)

    const { args, bind, filter, sql } = progressQuery(account, given, status)
    const fingerprint = digest(JSON.stringify([account.id, filter, args])).slice(0, 24)

    let seek = ''
    const cursor = given('cursor')
    if (cursor !== undefined) {
      const state = decode(cursor)
      const [updated, id] = Array.isArray(state.at) && state.at.length === 2 ? state.at : []
      check(state.f === fingerprint && typeof updated === 'string' && Number.isSafeInteger(id), 400, 'Cursor does not match this query')
      const [u, i] = [bind(updated), bind(id)]
      seek = ` AND (p.updated<${u} OR (p.updated=${u} AND b.id<${i}))`
    }
    const rows = db.prepare(`${sql}${seek}
      ORDER BY p.updated DESC,b.id DESC LIMIT ${bind(limit + 1)}`).all(args)

    const more = rows.length > limit
    const shown = rows.slice(0, limit)
    const last = shown.at(-1)
    return {
      items: shown.map(entry),
      page: more ? { has_more: true, next_cursor: encode({ f: fingerprint, at: [last.updated, last.id] }) } : { has_more: false },
    }
  }

  function apply(client, { book, media }, globalMs, capturedMs) {
    check(media && book.files[0].kind === 'AUDIOBOOK', 422, 'No audio tracks')
    const prior = player.read(client.user, book)
    if (capturedMs != null) {
      integer(capturedMs, 1, Date.now())
      if (prior && Date.parse(prior.resetAt ?? prior.updatedAt) >= capturedMs) return [null, false]
    }
    const position = integer(Math.round(globalMs), 0, media.totalDurationMs)
    const current = prior?.manifestRevision === media.revision
    if (current && !prior.resetAt && prior.globalPositionMs === position) return [prior, false]
    const floor = prior ? Date.parse(prior.resetAt ?? prior.capturedAt ?? prior.updatedAt) + (prior.resetAt ? 1 : 0) : 0
    const asset = media.assets.findLast(a => a.startMs <= position)
    const state = player.save(client.user, book, media, {
      operationId: randomUUID(), assetId: asset.assetId, positionMs: position - asset.startMs,
      manifestRevision: media.revision, baseRevision: current ? prior.revision ?? 0 : 0,
      capturedAt: new Date(capturedMs ?? Math.max(Date.now(), floor)).toISOString(),
    })
    check(!state.errorCode, 409, 'Playback was reset')
    return [state, true]
  }

  function write(client, edition, globalMs, capturedMs) {
    const [state, changed] = apply(client, edition, globalMs, capturedMs)
    if (changed) updates.publish(client.user, 'listening')
    return state
  }

  async function sync(client, body, resolve) {
    check(plain(body) && Object.keys(body).every(key => key === 'items') && Array.isArray(body.items), 400, 'Invalid progress sync')
    check(body.items.length <= 100, 400, 'Too many progress items')
    const seen = new Set()
    for (const item of body.items) {
      check(plain(item) && Object.keys(item).every(key => itemKeys.has(key)) &&
        typeof item.media_item_id === 'string' && item.media_item_id.length >= 1 && item.media_item_id.length <= 256 &&
        Number.isSafeInteger(item.position_ms) && item.position_ms >= 0 &&
        Number.isSafeInteger(item.duration_ms) && item.duration_ms >= 0 &&
        (item.updated_at === undefined || typeof item.updated_at === 'string') &&
        (item.force_overwrite === undefined || typeof item.force_overwrite === 'boolean') &&
        (item.client_ref === undefined || (typeof item.client_ref === 'string' && item.client_ref.length >= 1 && item.client_ref.length <= 128)),
      400, 'Invalid progress item')
      check(!seen.has(item.media_item_id), 400, 'Duplicate progress item: ' + item.media_item_id)
      seen.add(item.media_item_id)
    }

    const items = []
    let changed = false
    for (const [index, item] of body.items.entries()) {
      const result = { index, media_item_id: item.media_item_id, ...(item.client_ref && { client_ref: item.client_ref }) }
      try {
        const match = /^audiobook:([1-9]\d{0,14})$/.exec(item.media_item_id)
        check(match, 404, 'Item unavailable')
        check(item.force_overwrite !== true, 400, 'Forced overwrites are not supported')
        const captured = item.updated_at === undefined ? undefined : Date.parse(timestamp(item.updated_at))
        const edition = await resolve(Number(match[1]))
        check(edition.media && edition.book.files[0].kind === 'AUDIOBOOK', 404, 'Item unavailable')
        check(item.duration_ms === 0 || Math.abs(item.duration_ms - edition.media.totalDurationMs) <= 1000, 409, 'Recording length changed')
        const duration = edition.media.totalDurationMs
        check(!item.duration_ms || item.position_ms <= item.duration_ms, 400, 'Position exceeds recording length')
        let position = item.position_ms
        if (item.duration_ms > 0) {
          position = item.duration_ms === position ? duration : Math.min(position, duration - 1)
        }
        changed = apply(client, edition, position, captured)[1] || changed
        items.push({ ...result, status: 'success' })
      } catch (error) {
        if (!(error instanceof HTTPError)) throw error
        items.push({ ...result, status: 'failure',
          failure: { type: 'about:blank', title: STATUS_CODES[error.status] ?? 'Error', status: error.status, detail: error.message } })
      }
    }
    if (changed) updates.publish(client.user, 'listening')
    return { items }
  }

  return { list, sync, write, capture }
}
