import { check, digest, groupLabel, transaction } from './common.mjs'
import { describeSeries, maxBooks, seriesQuery, volumePage } from './series.mjs'

const listSize = 8
const canAssign = account => Boolean(account.permissions.admin && !account.permissions.demoUser)

export function localSeries(db, selection, changed) {
  db.exec(`CREATE TABLE IF NOT EXISTS local_series_labels(
      book INTEGER PRIMARY KEY REFERENCES local_books(id) ON DELETE CASCADE,
      label TEXT NOT NULL
    );
    CREATE TEMP TRIGGER clear_series_label AFTER UPDATE OF metadata ON local_books
      WHEN enve_fold(OLD.metadata->>'$.seriesName') <> enve_fold(NEW.metadata->>'$.seriesName')
      BEGIN DELETE FROM local_series_labels WHERE book=NEW.id; END;`)
  const save = db.prepare(`INSERT INTO local_series_labels(book,label) VALUES(?,?)
    ON CONFLICT(book) DO UPDATE SET label=excluded.label`)
  const remove = db.prepare('DELETE FROM local_series_labels WHERE book=?')

  function browse(account, query, detail) {
    const filters = new URLSearchParams(query)
    const label = detail ? groupLabel(filters.get('label') ?? '') : ''
    if (detail) {
      check(filters.getAll('label').length <= 1)
      filters.delete('label')
    }
    const { page, library, format, name, search } = seriesQuery(filters, detail)
    const params = new URLSearchParams()
    if (library) params.append('facet', 'library:' + library)
    if (format) params.append('facet', 'file_type:' + format)
    if (detail) {
      params.append('facet', 'series:' + name)
      params.set('seriesLabel', label)
    }
    const { where, values } = selection(account, params)
    // Page the distinct groups before loading editions so a split never changes the page size.
    const groups = db.prepare(`WITH scoped AS (
      SELECT b.id, b.metadata->>'$.seriesName' AS name, coalesce(s.label,'') AS label
      FROM catalog_books b LEFT JOIN local_series_labels s ON s.book=b.id
      ${where || ' WHERE 1=1'} AND length(b.metadata->>'$.seriesName') BETWEEN 1 AND 512
    ) SELECT min(name) AS name,min(label) AS label,count(*) AS n,
      CASE WHEN count(*) <= ${maxBooks} THEN json_group_array(id) END AS ids
      FROM scoped ${search ? 'WHERE instr(enve_fold(name),enve_fold(?)) OR instr(enve_fold(label),enve_fold(?))' : ''}
      GROUP BY enve_fold(name),enve_fold(label) ORDER BY enve_fold(name),enve_fold(label) LIMIT ? OFFSET ?`)
      .all(...values, ...(search ? [search, search] : []), listSize + 1, detail ? 0 : page * listSize)
    const hasMore = groups.length > listSize
    if (hasMore) groups.pop()
    check(groups.reduce((n, group) => n + group.n, 0) <= maxBooks, 413, 'Narrow the series search or choose a library or format.')
    if (!groups.length) {
      check(!detail, 404, 'Series unavailable')
      return { page, hasMore, items: [] }
    }
    const rows = db.prepare(`SELECT g.key, b.id, b.library, b.hash, l.name AS libraryName, b.extension, b.metadata
      FROM json_each(?) g JOIN json_each(g.value) member
      JOIN visible_local_books b ON b.id=member.value JOIN local_libraries l ON l.id=b.library
      ORDER BY b.metadata->>'$.seriesNumber', b.metadata->>'$.title' COLLATE NOCASE, b.id`)
      .all(JSON.stringify(groups.map(group => group.ids)))
    const members = groups.map(() => [])
    for (const row of rows) {
      const data = JSON.parse(row.metadata)
      members[row.key].push({ id: row.id, libraryName: row.libraryName, formats: [row.extension.toLowerCase()],
        title: data.title, authors: data.authors ?? [], seriesIndex: data.seriesNumber, seriesTotal: data.seriesTotal })
    }
    const series = groups.map((group, i) => {
      const result = describeSeries(group.name, members[i])
      if (group.label) result.summary.label = group.label
      return result
    })
    if (!detail) {
      const items = series.map(item => item.summary).filter(item => !query.has('gaps') || item.missing.length)
      return { page, hasMore, items }
    }
    const result = volumePage(series[0], page)
    if (canAssign(account)) {
      result.canAssign = true
      result.revision = digest(JSON.stringify([account.id, library, format, result,
        rows.map(row => [row.id, row.library, row.hash, digest(row.metadata)])]))
    }
    return result
  }

  function assign(account, query, { revision, bookIds, label }) {
    check(canAssign(account), 403, 'Administrator access required.')
    label = groupLabel(label)
    check(Array.isArray(bookIds) && bookIds.length && bookIds.length <= 50 && new Set(bookIds).size === bookIds.length)
    const libraries = new Set()
    const result = transaction(db, () => {
      const current = browse(account, query, true)
      check(current.revision === revision, 409, 'The series changed. Review the current volumes.')
      check(label.toLowerCase() !== (current.summary.label ?? '').toLowerCase(), 400, 'Choose a different label.')
      const shown = new Set(current.items.flatMap(slot => slot.editions.map(book => book.id)))
      const book = db.prepare('SELECT library FROM local_books WHERE id=?')
      for (const id of bookIds) {
        check(shown.has(id), 400, 'Select only editions shown on this page.')
        if (label) save.run(id, label)
        else remove.run(id)
        libraries.add(book.get(id).library)
      }
      return { name: current.summary.name, label, updated: bookIds.length }
    })
    for (const library of libraries) changed(library)
    return result
  }

  return { browse, assign }
}
