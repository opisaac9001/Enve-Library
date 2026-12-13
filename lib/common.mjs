import { createHash } from 'node:crypto'
import { HTTPError } from '../vendor/club/http.mjs'

export function check(condition, status = 400, message = 'Invalid request') {
  if (!condition) throw new HTTPError(status, message)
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
