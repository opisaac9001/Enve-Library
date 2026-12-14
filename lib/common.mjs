import { createHash } from 'node:crypto'
import { HTTPError } from '../vendor/club/http.mjs'

export function check(condition, status = 400, message = 'Invalid request') {
  if (!condition) throw new HTTPError(status, message)
}

export function groupLabel(value) {
  check(typeof value === 'string' && value.length <= 60 && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(value))
  const label = value.normalize('NFKC').trim().replace(/\s+/gu, ' ')
  check(label.length <= 60)
  return label
}

export function integer(value, min = 1, max = Number.MAX_SAFE_INTEGER) {
  check(Number.isSafeInteger(value) && value >= min && value <= max)
  return value
}

export function timestamp(value) {
  check(
    typeof value === 'string' &&
      /^\d{4}-\d\d-\d\dT.+(Z|[+-]\d\d:\d\d)$/.test(value) &&
      Number.isFinite(Date.parse(value)),
  )
  return new Date(value).toISOString()
}

export const digest = (value) => createHash('sha256').update(value).digest('hex')

export function transaction(db, run) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = run()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function csv(value) {
  const raw = String(value ?? '')
  const safe = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(raw) ? "'" + raw : raw
  return '"' + safe.replaceAll('"', '""') + '"'
}
