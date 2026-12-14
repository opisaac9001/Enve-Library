import { creditFacets } from './comic-credits.mjs'
import { check, digest, groupLabel } from './common.mjs'
import { contributorRoles, fold, identity, normalize } from './contributors.mjs'

const maxCredits = 200
const maxName = 512
const unsafe = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u
const lockFields = { author: 'authors', narrator: 'narrator', ...creditFacets }
const subject = (target, name) => (target.kind === 'series' ? 'Series' : contributorRoles[target.role]) + ': ' + name

function subjectName(value) {
  if (typeof value !== 'string' || value.length > maxName * 4 || unsafe.test(value)) return null
  const name = normalize(value)
  return name && name.length <= maxName ? name : null
}

function shape(value, keys) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)))
}

function assignment(value, keys) {
  shape(value, keys)
  const name = subjectName(value.name)
  const label = groupLabel(value.label)
  check(name && label)
  return { name, label }
}

export function parseCatalogLabels(value) {
  if (value == null) return null
  check(typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => key === 'series' || key === 'credits'))
  const result = {}
  if (value.series !== undefined) result.series = assignment(value.series, ['name', 'label'])
  if (value.credits !== undefined) {
    check(Array.isArray(value.credits) && value.credits.length && value.credits.length <= maxCredits)
    const seen = new Set()
    result.credits = value.credits.map(credit => {
      const { name, label } = assignment(credit, ['role', 'name', 'label'])
      check(typeof credit.role === 'string' && Object.hasOwn(contributorRoles, credit.role))
      const key = credit.role + '\0' + fold(name)
      check(!seen.has(key))
      seen.add(key)
      return { role: credit.role, name, label }
    })
  }
  return result.series || result.credits ? result : null
}

export function catalogLabels(db) {
  const seriesLabel = db.prepare(`SELECT b.metadata->>'$.seriesName' AS name, s.label FROM visible_local_books b
    JOIN local_series_labels s ON s.book=b.id WHERE b.id=? AND s.label<>''`)
  const labeledCredits = db.prepare(`SELECT c.role, c.name, c.label FROM local_contributor_credits c
    JOIN visible_local_books b ON b.id=c.book WHERE c.book=? AND c.label<>'' ORDER BY c.role, c.folded LIMIT ?`)
  const visible = db.prepare('SELECT metadata,hash FROM visible_local_books WHERE id=? AND library=?')
  const currentSeries = db.prepare('SELECT label FROM local_series_labels WHERE book=?')
  const credit = db.prepare('SELECT name, label, person FROM local_contributor_credits WHERE book=? AND role=? AND folded=?')
  const saveSeries = db.prepare(`INSERT INTO local_series_labels(book,label) VALUES(?,?)
    ON CONFLICT(book) DO UPDATE SET label=excluded.label`)
  const clearSeries = db.prepare('DELETE FROM local_series_labels WHERE book=?')
  const saveCredit = db.prepare('UPDATE local_contributor_credits SET person=?, label=? WHERE book=? AND role=? AND folded=?')

  function exported(bookId) {
    const result = {}
    const series = seriesLabel.get(bookId)
    const seriesName = subjectName(series?.name)
    check(!series || seriesName, 422, 'The series name cannot be exported with its label.')
    if (seriesName) result.series = { name: seriesName, label: series.label }
    const credits = labeledCredits.all(bookId, maxCredits + 1).map(({ role, name, label }) => {
      const subject = subjectName(name)
      check(subject, 422, 'A contributor name cannot be exported with its label.')
      return { role, name: subject, label }
    })
    check(credits.length <= maxCredits, 413, 'Export up to 200 labeled credits per book.')
    if (credits.length) result.credits = credits
    return result
  }

  function field(target, name, before, after, fill, matched) {
    const status = !matched ? 'unmatched' : before && fold(before) === fold(after) ? 'same' : fill && before ? 'kept' : 'change'
    return { key: 'catalogLabels', before: matched ? before : null, after, status, subject: subject(target, name) }
  }

  function read(bookId, libraryId, value, fill) {
    const book = visible.get(bookId, libraryId)
    check(book, 404, 'Book unavailable.')
    const metadata = JSON.parse(book.metadata)
    const fields = []
    const targets = []
    if (value.series) {
      const { name, label } = value.series
      const matched = typeof metadata.seriesName === 'string' && fold(metadata.seriesName) === fold(name)
      fields.push(field({ kind: 'series' }, name, currentSeries.get(bookId)?.label || null, label, fill, matched))
      targets.push(matched ? { kind: 'series' } : null)
    }
    for (const { role, name, label } of value.credits ?? []) {
      const folded = fold(name)
      const row = credit.get(bookId, role, folded)
      fields.push(field({ kind: 'credit', role }, name, row?.label || null, label, fill, Boolean(row)))
      targets.push(row ? { kind: 'credit', role, folded, name: row.name } : null)
    }
    return { id: bookId, libraryId, title: metadata.title, revision: digest(book.hash + book.metadata), fields, targets }
  }

  function apply(item) {
    for (const [index, { status, after }] of item.fields.entries()) {
      if (status !== 'change') continue
      const target = item.targets[index]
      if (target.kind === 'series') saveSeries.run(item.id, after)
      else saveCredit.run(identity(target.name, after), after, item.id, target.role, target.folded)
    }
  }

  function snapshot(item) {
    const book = visible.get(item.id, item.libraryId)
    const metadata = JSON.parse(book.metadata)
    const fields = []
    for (const [index, { status, after }] of item.fields.entries()) {
      if (status !== 'change') continue
      const { kind, role, folded } = item.targets[index]
      if (kind === 'series') {
        fields.push({ key: 'catalogLabels', target: { kind }, name: normalize(metadata.seriesName),
          original: currentSeries.get(item.id)?.label || null, imported: after })
        continue
      }
      const row = credit.get(item.id, role, folded)
      fields.push({ key: 'catalogLabels', target: { kind, role, folded }, name: row.name,
        original: row.label || null, person: row.person, imported: after })
    }
    return { hash: book.hash, fields }
  }

  function previewUndo(bookId, metadata, { target, name, original, imported }) {
    const series = target.kind === 'series'
    const current = !series ? credit.get(bookId, target.role, target.folded)
      : typeof metadata.seriesName === 'string' && fold(metadata.seriesName) === fold(name) ? currentSeries.get(bookId) ?? {} : null
    const before = current?.label || null
    const status = metadata.allMetadataLocked || metadata[(series ? 'seriesName' : lockFields[target.role]) + 'Locked'] ? 'locked'
      : current && before === imported ? 'restore' : 'changed'
    return { key: 'catalogLabels', label: subject(target, name), before, after: original, status }
  }

  function restore(bookId, { target, original, person }) {
    if (target.kind === 'credit') saveCredit.run(person, original ?? '', bookId, target.role, target.folded)
    else if (original) saveSeries.run(bookId, original)
    else clearSeries.run(bookId)
  }

  return { exported, read, apply, snapshot, previewUndo, restore }
}
