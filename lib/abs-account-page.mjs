import { integer } from './common.mjs'

export function accountPage(db, account, query, defaultLimit, source, order, field, convert) {
  const paged = query?.has('page') || query?.has('limit')
  const limit = paged ? integer(+(query.get('limit') ?? Math.min(200, defaultLimit)), 1, 200) : defaultLimit
  const page = paged ? integer(+(query.get('page') ?? 0), 0, Math.floor(Number.MAX_SAFE_INTEGER / limit)) : 0
  const offset = page * limit
  const args = { $user: account.id, $libraries: JSON.stringify(account.assignedLibraries.map(row => row.id)) }
  const rows = db.prepare(`SELECT * FROM (${source}) ORDER BY ${order} LIMIT $limit OFFSET $offset`)
    .all({ ...args, $limit: limit + 1, $offset: offset })
  const more = rows.length > limit
  if (more) rows.pop()
  const result = { [field]: rows.map(convert) }
  if (!paged && !more) return result
  const total = more || (offset > 0 && !rows.length)
    ? db.prepare(`SELECT count(*) total FROM (${source})`).get(args).total
    : offset + rows.length
  return { ...result, page, limit, total }
}
