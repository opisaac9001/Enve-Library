import { check, digest, groupLabel, integer, transaction } from './common.mjs'
import { creditFacets, creditRoles } from './comic-credits.mjs'

const fields = { author: 'authors', narrator: 'narrator', ...creditFacets }
export const contributorRoles = { author: 'Authors', narrator: 'Narrators',
  ...Object.fromEntries(Object.entries(creditFacets).map(([key, field]) => [key, creditRoles[field]])) }
export const normalize = text => text.normalize('NFKC').trim().replace(/\s+/gu, ' ')
export const fold = text => normalize(text).toLowerCase()
export const identity = (name, label) => digest(JSON.stringify([fold(name), fold(label)]))
const stale = 'These credits changed. Review the current page before assigning credits.'

function credits(raw) {
  const data = JSON.parse(raw)
  const rows = []
  for (const [role, field] of Object.entries(fields)) {
    const values = data[field]
    const seen = new Set()
    for (const value of Array.isArray(values) ? values : [values]) {
      if (typeof value !== 'string') continue
      const name = normalize(value)
      const key = fold(name)
      if (!key || seen.has(key)) continue
      seen.add(key)
      rows.push([role, key, name, identity(name, '')])
    }
  }
  return JSON.stringify(rows)
}

function indexCredits(db) {
  db.function('enve_credits', { deterministic: true }, credits)
  const populate = (id, source) => `INSERT INTO local_contributor_credits(book,role,folded,name,person)
    SELECT ${id},value->>0,value->>1,value->>2,value->>3 FROM ${source} WHERE true
    ON CONFLICT(book,role,folded) DO UPDATE SET name=excluded.name`
  transaction(db, () => {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='local_contributor_credits'").get()) {
      db.exec(`CREATE TABLE local_contributor_credits(
        book INTEGER NOT NULL REFERENCES local_books(id) ON DELETE CASCADE,
        role TEXT NOT NULL, folded TEXT NOT NULL, name TEXT NOT NULL, person TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '', PRIMARY KEY(book,role,folded)
      ) WITHOUT ROWID;
      CREATE INDEX local_contributor_works ON local_contributor_credits(person,book);
      CREATE INDEX local_contributor_roles ON local_contributor_credits(role,person);
      ${populate('b.id', 'local_books b, json_each(enve_credits(b.metadata))')};`)
    }
    // Update every metadata writer atomically, retaining assignments for unchanged names and roles.
    const insert = populate('NEW.id', 'json_each(enve_credits(NEW.metadata))')
    db.exec(`CREATE TEMP TRIGGER contributor_insert AFTER INSERT ON local_books BEGIN
        ${insert};
      END;
      CREATE TEMP TRIGGER contributor_edit AFTER UPDATE OF metadata ON local_books
      WHEN OLD.metadata <> NEW.metadata BEGIN
        DELETE FROM local_contributor_credits WHERE book=NEW.id AND (role,folded) NOT IN
          (SELECT value->>0,value->>1 FROM json_each(enve_credits(NEW.metadata)));
        ${insert};
      END;`)
  })
}

function pagination(total, input) {
  const size = integer(Number(input.size ?? 24), 1, 50)
  const pages = Math.max(1, Math.ceil(total / size))
  const page = Math.min(integer(Number(input.page ?? 0), 0), pages - 1)
  return { page, pages, total, size }
}

export function contributors(db, artwork, changed) {
  indexCredits(db)
  const example = db.prepare('SELECT id,metadata,info,type FROM visible_local_books WHERE id=?')
  const assign = db.prepare(`UPDATE local_contributor_credits SET person=?,label=?
    WHERE book=? AND role=? AND person=?`)

  function book(row) {
    const info = JSON.parse(row.info)
    return { id: row.id, title: JSON.parse(row.metadata).title, format: row.type,
      hasCover: Boolean(info?.coverPath || info?.coverPage || artwork.available(row.id)) }
  }

  function scope(account, input) {
    const libraries = account.assignedLibraries.map(({ id, name }) => ({ id, name }))
    const libraryId = input.libraryId ? integer(Number(input.libraryId)) : null
    check(!libraryId || libraries.some(row => row.id === libraryId), 404, 'Library unavailable.')
    const role = input.role || ''
    check(!role || typeof role === 'string' && Object.hasOwn(contributorRoles, role))
    const values = []
    let from = ' FROM local_contributor_credits c JOIN catalog_books b ON b.id=c.book WHERE 1=1'
    if (libraryId) {
      from += ' AND b.library=?'
      values.push(libraryId)
    } else if (!account.permissions.admin) {
      from += ' AND b.library IN (SELECT value FROM json_each(?))'
      values.push(JSON.stringify(libraries.map(row => row.id)))
    }
    if (role) {
      from += ' AND c.role=?'
      values.push(role)
    }
    return { libraries, from, values, role, libraryId }
  }

  function list(account, input) {
    let { libraries, from, values } = scope(account, input)
    if (input.bookId) {
      from += ' AND c.book=?'
      values.push(integer(Number(input.bookId)))
    }
    if (input.q) {
      check(input.q.length <= 200)
      from += " AND (instr(c.folded,?)>0 OR instr(enve_fold(c.label),?)>0)"
      values.push(fold(input.q), fold(input.q))
    }
    const total = db.prepare('SELECT count(DISTINCT c.person) AS n' + from).get(...values).n
    const paging = pagination(total, input)
    const rows = db.prepare(`SELECT c.person AS id,min(c.name) AS name,min(c.label) AS label,
      group_concat(DISTINCT c.role) AS credits,count(DISTINCT c.book) AS count,min(c.book) AS sample
      ${from} GROUP BY c.person ORDER BY c.folded,enve_fold(c.label),c.person LIMIT ? OFFSET ?`)
      .all(...values, paging.size, paging.size * paging.page)
    const items = rows.map(({ sample, credits, ...row }) =>
      ({ ...row, roles: credits.split(',').sort(), example: book(example.get(sample)) }))
    return { ...paging, roles: contributorRoles, libraries, items }
  }

  function detail(account, id, input) {
    const { from, values, libraryId, role, libraries } = scope(account, input)
    const where = from + ' AND c.person=?'
    const person = db.prepare('SELECT min(c.name) AS name,min(c.label) AS label,count(DISTINCT c.book) AS total' + where)
      .get(...values, id)
    check(person.total, 404, 'Contributor unavailable.')
    const paging = pagination(person.total, input)
    const rows = db.prepare(`SELECT b.id,b.type,b.info,b.metadata,b.hash,b.library,group_concat(c.role) AS credits
      ${where} GROUP BY b.id ORDER BY json_extract(b.metadata,'$.title') COLLATE NOCASE,b.id LIMIT ? OFFSET ?`)
      .all(...values, id, paging.size, paging.size * paging.page)
    const names = new Map(libraries.map(row => [row.id, row.name]))
    const items = rows.map(row => ({ ...book(row), libraryId: row.library, libraryName: names.get(row.library), roles: row.credits.split(',').sort() }))
    const canAssign = Boolean(account.permissions.admin && !account.permissions.demoUser)
    const revision = canAssign ? digest(JSON.stringify([account.id, id, person, libraryId, role, paging, items,
      rows.map(row => [row.hash, digest(row.metadata)])])) : undefined
    return { ...person, ...paging, id, items, roles: contributorRoles, canAssign, revision }
  }

  function separate(account, id, body) {
    check(account.permissions.admin && !account.permissions.demoUser, 403, 'Administrator access required.')
    const label = groupLabel(body.label)
    const { credits } = body
    check(Array.isArray(credits) && credits.length && credits.length <= 50 * Object.keys(contributorRoles).length)
    const libraries = new Set()
    const result = transaction(db, () => {
      const current = detail(account, id, body)
      check(current.revision === body.revision, 409, stale)
      const target = identity(current.name, label)
      check(target !== id, 400, 'Choose a different label.')
      for (const entry of credits) {
        const row = current.items.find(item => item.id === entry?.bookId)
        check(row && row.roles.includes(entry.role), 400, 'Select only credits shown on this page.')
        check(assign.run(target, label, row.id, entry.role, id).changes === 1, 400, 'Select each credit once.')
        libraries.add(row.libraryId)
      }
      return { id: target, name: current.name, label, updated: credits.length }
    })
    for (const library of libraries) changed(library)
    return result
  }

  return { list, detail, separate }
}
