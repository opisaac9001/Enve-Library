import { check, digest, integer, transaction } from './common.mjs'

const key = username => username.normalize('NFC').toLowerCase()
const invalid = 'Could not verify the source account list.'

export function sourceReaders(source, response, library) {
  const abs = source === 'audiobookshelf'
  const enve = source === 'enve'
  const rows = abs ? response.users : enve ? response.accounts : response
  check(Array.isArray(rows) && rows.length <= 10000, 502, invalid)
  const readers = []
  const ids = new Set()
  for (const row of rows) {
    check(typeof row?.username === 'string' && row.username.trim() && row.username.length <= 256 &&
      !/[\p{Cc}\p{Cf}]/u.test(row.username), 502, invalid)
    let limited = false
    if (abs) {
      const permissions = row.permissions
      check(typeof row.isActive === 'boolean' && typeof permissions?.accessAllLibraries === 'boolean', 502, invalid)
      if (!row.isActive || row.isLocked) continue
      if (!permissions.accessAllLibraries) {
        check(Array.isArray(row.librariesAccessible), 502, invalid)
        if (!row.librariesAccessible.includes(library)) continue
      }
      limited = row.type === 'guest' || permissions.accessAllTags !== true || permissions.accessExplicitContent !== true
    } else {
      const admin = enve ? row.admin : row.permissions?.admin
      const assigned = enve ? row.libraryIds : row.assignedLibraries
      check(typeof admin === 'boolean' && (admin || Array.isArray(assigned)), 502, invalid)
      if (!admin && !assigned.some(value => (enve ? value : value?.id) === Number(library))) continue
      limited = Boolean(row.permissions?.demoUser)
    }
    const stable = abs ? typeof row.id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.id)
      : Number.isSafeInteger(row.id) && row.id > 0
    const id = stable ? String(row.id) : null
    if (id) {
      check(!ids.has(id), 502, invalid)
      ids.add(id)
    }
    const download = abs ? row.permissions.download === true :
      (enve ? row.admin : row.permissions.admin) || row.permissions?.canDownload === true
    readers.push({ username: row.username, limited, id, download })
  }
  return readers.sort((a, b) => a.username.localeCompare(b.username) || (a.id ?? '').localeCompare(b.id ?? ''))
}

const changed = 'Reader accounts or links changed. Compare access again.'
const order = ['unavailable', 'stale', 'additional', 'ambiguous', 'limited', 'missing', 'blocked', 'matched', 'linked']

function accountPage(items, page, clamp = false) {
  const pages = Math.max(1, Math.ceil(items.length / 25))
  if (clamp) page = Math.min(page, pages - 1)
  check(page < pages, 409, changed)
  return { page, pages, total: items.length, items: items.slice(page * 25, page * 25 + 25) }
}

function report(source, accounts, grants, links, scope) {
  const locals = new Map(accounts.map(row => [row.id, row]))
  const groups = new Map()
  const items = []
  const revision = digest(JSON.stringify([scope, accounts, source, links]))
  const bySource = new Map(source.filter(row => row.id).map(row => [digest(scope + ':' + row.id), row]))
  const paired = new Set()
  for (const link of links) {
    const remote = bySource.get(link.source)
    const local = locals.get(link.account)
    locals.delete(link.account)
    const item = { linked: true, localUsername: local.username, sourceKey: link.source }
    if (!remote) {
      items.push({ ...item, status: 'unavailable', username: local.username })
      continue
    }
    paired.add(remote)
    const status = digest(remote.username) !== link.nameHash ? 'stale' : !grants.has(local.id) ? 'blocked'
      : remote.limited ? 'limited' : 'linked'
    const blocked = status === 'blocked' && !remote.limited
    const downloadConflict = blocked && !remote.download && JSON.parse(local.permissions).includes('canDownload')
    items.push({ ...item, status, sourceId: remote.id, username: remote.username, restricted: remote.limited,
      ...(blocked && !downloadConflict && { canGrant: true, accountId: local.id }),
      ...(downloadConflict && { grantReason: 'This Enve account allows downloads and the source does not confirm download access.' }) })
  }
  for (const [rows, side] of [[source, 'from'], [locals.values(), 'to']]) {
    for (const row of rows) {
      if (paired.has(row)) continue
      const name = key(row.username)
      if (!groups.has(name)) groups.set(name, { from: [], to: [] })
      groups.get(name)[side].push(row)
    }
  }
  for (const { from, to } of groups.values()) {
    const access = to.some(row => grants.has(row.id))
    if (!from.length && !access) continue
    const status = from.length > 1 || to.length > 1 ? 'ambiguous'
      : !from.length ? 'additional' : !to.length ? 'missing' : !access ? 'blocked'
        : from[0].limited ? 'limited' : 'matched'
    const item = { status, username: (from[0] ?? to[0]).username }
    if (from[0]?.id && status !== 'ambiguous') {
      item.sourceId = from[0].id
      item.sourceKey = digest(scope + ':' + from[0].id)
      item.restricted = from[0].limited
    }
    items.push(item)
  }
  const counts = { additional: 0, ambiguous: 0, limited: 0, missing: 0, blocked: 0, matched: 0 }
  for (const item of items) counts[item.status] = (counts[item.status] ?? 0) + 1
  items.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.username.localeCompare(b.username))
  return { counts, items, revision }
}

export function migrationReaders(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS local_migration_readers (
    owner INTEGER NOT NULL REFERENCES local_accounts(id) ON DELETE CASCADE,
    library INTEGER NOT NULL REFERENCES local_libraries(id) ON DELETE CASCADE,
    scope TEXT NOT NULL, source TEXT NOT NULL, nameHash TEXT NOT NULL,
    account INTEGER NOT NULL REFERENCES local_accounts(id) ON DELETE CASCADE,
    PRIMARY KEY(owner,library,scope,source), UNIQUE(owner,library,scope,account)
  ) WITHOUT ROWID`)
  const read = db.prepare('SELECT source,nameHash,account FROM local_migration_readers WHERE owner=? AND library=? AND scope=? ORDER BY source')
  const remove = db.prepare('DELETE FROM local_migration_readers WHERE owner=? AND library=? AND scope=? AND source=?')
  const save = db.prepare(`INSERT INTO local_migration_readers(owner,library,scope,source,nameHash,account) VALUES(?,?,?,?,?,?)
    ON CONFLICT(owner,library,scope,source) DO UPDATE SET nameHash=excluded.nameHash,account=excluded.account`)
  const directory = db.prepare('SELECT id,username,admin,permissions FROM local_accounts ORDER BY username,id LIMIT 10001')

  function accounts() {
    const rows = directory.all()
    check(rows.length <= 10000, 413, 'Compare up to 10,000 accounts.')
    return rows
  }

  function options(body, destination) {
    const { query = '', page = 0 } = body
    check(typeof query === 'string' && query.length <= 256)
    const text = key(query.trim())
    const grants = new Set(destination.readers.map(row => row.id))
    const rows = accounts().filter(row => key(row.username).includes(text))
      .map(({ id, username, admin }) => ({ id, username, admin: Boolean(admin), access: grants.has(id) }))
    return accountPage(rows, integer(page, 0, 399))
  }

  function compare(scope, source, destination, body, editing) {
    const page = integer(body.page ?? 0, 0, 799)
    const grants = new Set(destination.readers.map(row => row.id))
    const local = accounts()
    const review = () => report(source, local, grants, read.all(...scope), JSON.stringify(scope))
    let data = review()
    if (editing) {
      const { revision, sourceKey, accountId } = body
      check(data.revision === revision, 409, changed)
      check(typeof sourceKey === 'string' && /^[a-f0-9]{64}$/.test(sourceKey))
      const item = data.items.find(row => row.sourceKey === sourceKey)
      check(item, 409, changed)
      transaction(db, () => {
        if (accountId === null) {
          check(item.linked, 409, changed)
          remove.run(...scope, sourceKey)
          return
        }
        integer(accountId)
        check(item.sourceId && local.some(account => account.id === accountId), 409, changed)
        const existing = read.all(...scope)
        check(item.linked || existing.length < 10000, 409, 'Remove an older reader link first.')
        check(!existing.some(row => row.source !== sourceKey && row.account === accountId),
          409, 'That local reader is already linked. Remove the previous link first.')
        save.run(...scope, sourceKey, digest(item.username), accountId)
      })
      data = review()
    }
    return { revision: data.revision, counts: data.counts, ...accountPage(data.items, page, editing) }
  }

  return { compare, options }
}
