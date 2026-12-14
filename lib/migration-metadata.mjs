import { importMetadataValue } from './bulk-metadata.mjs'

function text(value, limit) {
  if (typeof value !== 'string' || value.length > limit) return ''
  return value.replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu, ' ').trim().toWellFormed().normalize('NFC')
}

function list(key, rows) {
  if (!Array.isArray(rows)) return []
  const values = new Map()
  for (const row of rows.slice(0, 400)) {
    const name = text(row?.name ?? row, 120)
    const folded = name.toLowerCase()
    if (!name || values.has(folded) || !importMetadataValue(key, [name])) continue
    values.set(folded, name)
    if (values.size === 80) break
  }
  return [...values.values()]
}

function published(date, year) {
  const raw = text(date, 40)
  const day = /^\d{4}-\d\d-\d\d(?:$|T)/.test(raw) && importMetadataValue('publishedDate', raw.slice(0, 10))
  if (day) return day.value
  if (/^(?!0000)\d{4}(?:-(?:0[1-9]|1[0-2]))?$/.test(raw)) return raw
  const fallback = Number.isInteger(year) ? String(year) : text(year, 4)
  if (/^(?!0000)\d{4}$/.test(fallback)) return fallback
}

export function migrationMetadata(data, { seriesName, sequence, genres, tags }) {
  const result = {}
  for (const [key, limit] of [['subtitle', 300], ['description', 10000], ['language', 10]]) {
    const field = importMetadataValue(key, text(data[key], limit))
    if (field) result[key] = field.value
  }
  const date = published(data.publishedDate, data.publishedYear)
  if (date) result.publishedDate = date
  const series = importMetadataValue('seriesName', text(seriesName, 240))
  if (series) {
    result.seriesName = series.value
    const value = typeof sequence === 'number' ? sequence : text(sequence, 24)
    if (typeof value === 'number' || /^\d+(?:\.\d+)?$/.test(value)) {
      const number = importMetadataValue('seriesNumber', Number(value))
      if (number) result.seriesNumber = number.value
    }
  }
  const categories = list('genres', genres)
  const labels = list('tags', tags)
  if (categories.length) result.categories = categories
  if (labels.length) result.tags = labels
  return result
}
