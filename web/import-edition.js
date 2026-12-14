const PUBLICATION = ['year', 'publisher', 'language']
const FALLBACK = ['isbn', 'filename']
const NAMES = { year: 'year', publisher: 'publisher', language: 'language', formats: 'format', isbn: 'ISBN', filename: 'file name' }

export const TRUNCATED_NOTE = 'More editions match than are listed here. If yours is missing, skip this row.'

const key = (value) => String(value ?? '').trim().toLowerCase()
const listKey = (values) => (values ?? []).map(key).join('\u0000')
const formatText = (formats) => (formats ?? []).map((format) => String(format).toUpperCase()).join('/')

function value(candidate, field) {
  if (field === 'formats') return formatText(candidate.formats)
  return candidate[field] == null ? '' : String(candidate[field]).trim()
}

function shown(field, text) {
  if (field === 'isbn') return `ISBN ${text}`
  if (field === 'year') return `Published ${text}`
  if (field === 'filename') return `File ${text}`
  return text
}

const varies = (candidates, field) => new Set(candidates.map((candidate) => key(value(candidate, field)))).size > 1

function differing(candidates) {
  const primary = [...PUBLICATION, 'formats'].filter((field) => varies(candidates, field))
  if (primary.some((field) => field !== 'formats')) return primary
  return [...primary, ...FALLBACK.filter((field) => varies(candidates, field))]
}

function source(item, candidate) {
  return [
    key(candidate.title) !== key(item.title) && candidate.title,
    listKey(candidate.authors) !== listKey(item.authors) && (candidate.authors ?? []).join(', '),
  ].filter(Boolean)
}

export function editionLabels(item) {
  const { candidates } = item
  const varying = candidates.length > 1 && differing(candidates)
  const fields = varying?.length ? varying : [...PUBLICATION, 'formats']
  return candidates.map((candidate) => [
    ...source(item, candidate),
    ...fields.map((field) => {
      const text = value(candidate, field)
      return text && (field === 'year' ? text : shown(field, text))
    }),
    `#${candidate.id}`,
  ].filter(Boolean).join(' · '))
}

function editionDetail(item, candidate) {
  const publication = [...PUBLICATION, 'isbn'].filter((field) => value(candidate, field))
  return [
    ...source(item, candidate),
    value(candidate, 'formats'),
    ...(publication.length ? publication.map((field) => shown(field, value(candidate, field))) : ['No publication details recorded']),
    value(candidate, 'filename') && shown('filename', value(candidate, 'filename')),
    `#${candidate.id}`,
  ].filter(Boolean).join(' · ')
}

export function editionSummary(item, chosen) {
  if (chosen) return `Selected: ${editionDetail(item, chosen)}`
  const { candidates } = item
  if (candidates.length === 1) return `Suggested: ${editionDetail(item, candidates[0])}`
  const fields = differing(candidates)
  return fields.length
    ? `${candidates.length} editions differ by ${fields.map((field) => NAMES[field]).join(', ')}. Choose one to see its details.`
    : `${candidates.length} editions share the same recorded details. Compare their IDs, or skip this row.`
}
