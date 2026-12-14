import { check, integer, transaction } from './common.mjs'

function line(value, max, optional = false) {
  check(typeof value === 'string' && !/[\p{Cc}\u2028\u2029]/u.test(value))
  const clean = value.normalize('NFC').trim()
  check(clean.length <= max && (optional || clean.length > 0))
  return clean
}

export const fieldKey = value => value.normalize('NFKC').toLowerCase()

export function fieldFilter(input) {
  check(input && ['exact', 'contains'].includes(input.match))
  return {
    name: line(input.name, 64),
    value: line(input.value, 500, input.match === 'contains'),
    match: input.match,
  }
}

export function customFields(db) {
  db.exec('CREATE TABLE IF NOT EXISTS custom_field_revisions(book INTEGER PRIMARY KEY, revision INTEGER NOT NULL)')
  db.exec('CREATE TABLE IF NOT EXISTS custom_fields(' +
    'book INTEGER NOT NULL, ordinal INTEGER NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL,' +
    'name_key TEXT NOT NULL, value_key TEXT NOT NULL, PRIMARY KEY(book,name_key))')
  const version = db.prepare('SELECT revision FROM custom_field_revisions WHERE book=?')
  const fields = db.prepare('SELECT name,value FROM custom_fields WHERE book=? ORDER BY ordinal')
  const advance = db.prepare('INSERT OR REPLACE INTO custom_field_revisions VALUES(?,?)')
  const clear = db.prepare('DELETE FROM custom_fields WHERE book=?')
  const insert = db.prepare('INSERT INTO custom_fields VALUES(?,?,?,?,?,?)')
  const matches = db.prepare('SELECT f.book FROM json_each(?) AS ids JOIN custom_fields f ON f.book=ids.value ' +
    'WHERE f.name_key=? AND (CASE WHEN ? THEN f.value_key=? ELSE instr(f.value_key,?)>0 END) ORDER BY ids.key')

  function filter(ids, rule) {
    const value = fieldKey(rule.value)
    return matches.all(JSON.stringify(ids), fieldKey(rule.name), Number(rule.match === 'exact'), value, value).map(row => row.book)
  }

  function read(id, canEdit) {
    return { fields: fields.all(id), revision: version.get(id)?.revision ?? 0, canEdit }
  }

  function replace(id, body) {
    const revision = integer(body.revision, 0)
    check(Array.isArray(body.fields) && body.fields.length <= 20)
    const names = new Set()
    const rows = body.fields.map((field, index) => {
      const name = line(field?.name, 64)
      const value = line(field.value, 500)
      const key = fieldKey(name)
      check(!names.has(key), 400, 'Choose a unique name for each field')
      names.add(key)
      return [id, index, name, value, key, fieldKey(value)]
    })
    return transaction(db, () => {
      check((version.get(id)?.revision ?? 0) === revision, 409, 'Custom fields changed. Reload them before editing.')
      clear.run(id)
      for (const row of rows) insert.run(...row)
      advance.run(id, revision + 1)
      return read(id, true)
    })
  }

  return { filter, read, replace }
}
