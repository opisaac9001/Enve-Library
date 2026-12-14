import { check, integer } from './common.mjs'
import { parseIssue } from './issue-name.mjs'

const monthId = date => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1
const monthName = n => Math.floor(n / 12) + '-' + String(n % 12 + 1).padStart(2, '0')

function classify(filename, type, metadata, info) {
  const data = JSON.parse(metadata)
  const comic = type === 'CBX' ? JSON.parse(info || '{}') : {}
  const parsed = parseIssue(filename)
  const name = data.seriesName || parsed?.name || data.title
  const number = data.seriesNumber ?? comic.issueRange?.[0] ?? parsed?.number
  const end = number === comic.issueRange?.[0] ? comic.issueRange?.[1] : number === parsed?.number ? parsed?.end : undefined
  const magazine = /^magazine$/i.test(comic.issueFormat) || type === 'PDF' || (!data.seriesName && parsed?.date?.length >= 7 && number == null)
  if (!name || (type === 'PDF' && !parsed && !(data.seriesName && (number != null || data.publishedDate)))) return null
  const special = /^(annual|special|one[- ]?shot|omnibus|extra)$/i.test(comic.issueFormat) ? comic.issueFormat : parsed?.special
  const date = parsed?.date?.length >= 7 ? parsed.date : data.publishedDate || parsed?.date
  return JSON.stringify({ name, number, end, volume: comic.volume || parsed?.volume || '', date,
    through: parsed?.through, special, kind: magazine ? 'magazines' : 'comics' })
}

function gaps(rows, monthly) {
  const spans = []
  for (const row of rows) {
    if (row.special) continue
    if (monthly && row.date?.length >= 7) spans.push([monthId(row.date), monthId(row.through || row.date)])
    if (!monthly && Number.isInteger(row.number)) spans.push([row.number, row.end ?? row.number])
  }
  spans.sort((a, b) => a[0] - b[0])
  const result = []
  const label = monthly ? monthName : String
  let last
  for (const [start, end] of spans) {
    if (start > last + 1) result.push(label(last + 1) + (start > last + 2 ? '–' + label(start - 1) : ''))
    last = Math.max(last ?? end, end)
  }
  return result.slice(0, 24)
}

function describe(rows) {
  const { name, libraryName, label, volume, kind } = rows[0]
  const monthly = kind === 'magazines'
  const byNumber = (a, b) => (a.number ?? Infinity) - (b.number ?? Infinity)
  const byDate = (a, b) => (b.date || '').localeCompare(a.date || '')
  rows.sort((a, b) => (monthly ? byDate(a, b) || -byNumber(a, b) :
    Number(!!a.special) - Number(!!b.special) || byNumber(a, b) || -byDate(a, b)) || a.id - b.id)
  const cover = rows[0]
  return { key: cover.id, coverId: cover.id, name, libraryName, label, volume, kind,
    count: rows.length, latest: rows.reduce((d, row) => row.date > d ? row.date : d, ''),
    gaps: gaps(rows, false), months: monthly && !rows.some(r => r.number != null) ? gaps(rows, true) : [] }
}

export function issueRack(db, selection) {
  db.function('enve_issue', { deterministic: true }, classify)
  const insert = ref => `INSERT OR REPLACE INTO issue_index(book,issue)
    SELECT ${ref}.id,enve_issue(${ref}.name,${ref}.type,${ref}.metadata,${ref}.info)`
  db.exec(`CREATE TEMP TABLE issue_index(book INTEGER PRIMARY KEY, issue TEXT);
    ${insert('b')} FROM local_books b WHERE b.type IN ('PDF','CBX');
    CREATE TEMP TRIGGER issue_new AFTER INSERT ON local_books WHEN NEW.type IN ('PDF','CBX')
      BEGIN ${insert('NEW')}; END;
    CREATE TEMP TRIGGER issue_change AFTER UPDATE OF name,type,metadata,info ON local_books
      WHEN OLD.type IN ('PDF','CBX') OR NEW.type IN ('PDF','CBX')
      BEGIN DELETE FROM issue_index WHERE book=NEW.id;
      ${insert('NEW')} WHERE NEW.type IN ('PDF','CBX'); END;
    CREATE TEMP TRIGGER issue_delete AFTER DELETE ON local_books
      BEGIN DELETE FROM issue_index WHERE book=OLD.id; END;`)

  return (account, query, user) => {
    for (const field of query.keys())
      check(['key', 'kind', 'q', 'page'].includes(field) && query.getAll(field).length === 1)
    const page = integer(Number(query.get('page')), 0, 100000)
    const key = query.has('key') ? integer(Number(query.get('key'))) : null
    const kind = query.get('kind') || 'all'
    const q = query.get('q')?.trim() || ''
    check(q.length <= 200 && ['all', 'comics', 'magazines'].includes(kind))
    const { where, values } = selection(account, new URLSearchParams())
    const scoped = `WITH scoped AS (
      SELECT b.id, b.library, i.issue, coalesce(s.label,'') label,
        json_array(b.library,i.issue->>'kind',enve_fold(i.issue->>'name'),enve_fold(i.issue->>'volume'),enve_fold(s.label)) AS run
      FROM issue_index i JOIN catalog_books b ON b.id=i.book LEFT JOIN local_series_labels s ON s.book=b.id
      ${where || 'WHERE 1=1'} AND i.issue IS NOT NULL)`
    const groups = db.prepare(scoped + `
      SELECT run FROM scoped
      WHERE ${key ? 'run=(SELECT run FROM scoped WHERE id=?)' :
        "(?='all' OR issue->>'kind'=?) AND instr(enve_fold((issue->>'name')||' '||label),enve_fold(?))"}
      GROUP BY run ORDER BY enve_fold(min(issue->>'name')), run LIMIT 13 OFFSET ?`)
      .all(...values, ...(key ? [key] : [kind, kind, q]), key ? 0 : page * 12)
    if (key) check(groups.length, 404, 'Publication unavailable')
    const more = groups.length > 12
    if (more) groups.pop()
    const members = groups.map(() => [])
    if (groups.length) {
      const rows = db.prepare(scoped + `
        SELECT g.key, x.id, x.issue, x.label, l.name libraryName, b.extension format, b.metadata->>'title' title
        FROM scoped x JOIN json_each(?) g ON g.value=x.run
        JOIN local_libraries l ON l.id=x.library JOIN local_books b ON b.id=x.id`)
      for (const { key: i, issue, ...item } of rows.iterate(...values, JSON.stringify(groups.map(group => group.run)))) {
        check(members[i].length < 10000, 413, 'Split this publication into volumes using series labels.')
        members[i].push({ ...item, ...JSON.parse(issue) })
      }
    }
    const items = members.map(describe)
    if (!key) return { items, hasMore: more, page }
    const editions = members[0].slice(page * 24, page * 24 + 24)
    if (user) {
      const progress = db.prepare(`SELECT p.data->>'$.text.percentage' AS percentage FROM local_books b
        LEFT JOIN local_file_originals o ON o.book=b.id
        JOIN progress p ON p.user=? AND p.version=silo_version(b.id,b.type,b.name,coalesce(o.bytes,b.bytes),b.added)
        WHERE b.id=?`)
      for (const item of editions) {
        const percentage = progress.get(user, item.id)?.percentage
        if (Number.isFinite(percentage)) item.percentage = percentage
      }
    }
    return { publication: items[0], items: editions, hasMore: members[0].length > (page + 1) * 24, page }
  }
}
