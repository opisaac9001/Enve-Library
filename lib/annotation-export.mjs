import { check, csv } from './common.mjs'

const formats = new Map([['md', 'text/markdown'], ['csv', 'text/csv'], ['json', 'application/json']])
const fields = [
  'id', 'bookId', 'bookFileId', 'bookTitle', 'author', 'chapterTitle', 'pageno', 'text', 'note', 'color',
  'style', 'origin', 'createdAt', 'updatedAt', 'starredAt', 'deletedAt',
]

function markdown(value) {
  return String(value ?? '').replace(/[\\`*_{}[\]()#+!|<>~-]/g, '\\$&').replaceAll('\r', '')
}

function entry(row) {
  const heading = [row.bookTitle, row.author].filter(Boolean).map(markdown).join(' · ')
  const place = [row.chapterTitle, row.pageno != null ? 'Page ' + (row.pageno + 1) : null, row.origin, row.createdAt.slice(0, 10)]
  const lines = ['## ' + heading, place.filter(Boolean).map(markdown).join(' · ')]
  lines.push('> ' + markdown(row.text).replaceAll('\n', '\n> '))
  if (row.note) lines.push('**Note** ' + markdown(row.note))
  return lines.join('\n\n')
}

export function sendAnnotations(res, format, rows) {
  check(formats.has(format))
  const parts = []
  let size = 0
  let count = 0
  if (format === 'csv') parts.push(fields.join(','))
  if (format === 'md') parts.push('# Enve Library highlights')
  for (const row of rows) {
    const data = format === 'json' ? JSON.stringify(row)
      : format === 'csv' ? fields.map((key) => csv(row[key])).join(',') : entry(row)
    size += Buffer.byteLength(data) + 2
    check(++count <= 10000 && size <= 16 * 1024 * 1024, 413, 'Narrow the selection before exporting')
    parts.push(data)
  }
  const content = format === 'json' ? '[' + parts.join(',') + ']' : parts.join(format === 'csv' ? '\r\n' : '\n\n')
  res.setHeader('Content-Type', formats.get(format) + '; charset=utf-8')
  res.setHeader('Content-Disposition', 'attachment; filename="enve-highlights.' + format + '"')
  res.end(content + '\n')
}
