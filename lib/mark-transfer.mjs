import { check, digest } from './common.mjs'
import { markIdentity } from './marks.mjs'
import { locator } from './reading.mjs'
import { text } from '../vendor/club/http.mjs'

const kinds = new Set(['annotations', 'bookmarks', 'audio'])
const styles = new Set(['highlight', 'underline', 'strikethrough', 'squiggly', 'invert'])
const hexColor = /^#[0-9a-f]{6}$/i
const formatPattern = /^[a-z0-9]{2,12}$/
const location = value => Number.isSafeInteger(value) && value >= 0
const epub = value => value === 'epub' || value === 'kepub'

function pdfGeometry(value) {
  const { rects, strokes, width } = value
  const batch = list => Array.isArray(list) && list.length > 0 && list.length <= 256
  const tuple = (row, size) => Array.isArray(row) && row.length === size &&
    row.every(n => Number.isFinite(n) && n >= 0 && n <= 100000)
  if (batch(rects) && strokes === undefined && rects.every(r => tuple(r, 4) && r[2] > 0 && r[3] > 0))
    return { rects }
  if (!batch(strokes) || rects !== undefined || !Number.isFinite(width) || width < 0.1 || width > 50) return null
  let points = 0
  for (const stroke of strokes) {
    if (!Array.isArray(stroke) || stroke.length < 2) return null
    points += stroke.length
    if (points > 4096 || !stroke.every(p => tuple(p, 2))) return null
  }
  return { strokes, width }
}

function date(value) {
  if (typeof value !== 'string' || value.length > 40 || !/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/.test(value))
    return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) && ms <= Date.now() + 300000 ? new Date(ms).toISOString() : null
}

export function readPortableMarks(input) {
  if (!Array.isArray(input)) return { items: [], rejected: 0 }
  check(input.length <= 10000, 413, 'Choose an export with up to 10,000 marks')
  const items = []
  for (const mark of input) {
    if (!kinds.has(mark?.kind) || mark.deletedAt || !location(mark.fileId) || !mark.fileId ||
        typeof mark.format !== 'string' || !formatPattern.test(mark.format)) continue
    try {
      const detail = mark.kind === 'annotations' ? {
        text: text(mark.text, 16000), style: styles.has(mark.style) ? mark.style : 'highlight',
        color: typeof mark.color === 'string' && hexColor.test(mark.color) ? mark.color : '#F5921A',
        chapterTitle: text(mark.chapterTitle, 500, false), starredAt: date(mark.starredAt) ?? undefined,
      } : { title: text(mark.title, 300) }
      const anchor = mark.kind === 'audio' ?
        (location(mark.positionMs) ? { positionMs: mark.positionMs } : null) :
        (location(mark.page) ? { page: mark.page } : objectLocator(mark.locator, mark.format))
      if (!anchor && mark.kind !== 'annotations') continue
      if (mark.geometry != null) {
        if (mark.kind !== 'annotations' || mark.format !== 'pdf' || !location(mark.page)) continue
        detail.geometry = pdfGeometry(mark.geometry)
        if (!detail.geometry) continue
      }
      items.push({
        kind: mark.kind, fileId: mark.fileId, format: mark.format, ...detail,
        note: text(mark.note, 4000, false), createdAt: date(mark.createdAt) ?? undefined, ...anchor,
      })
    } catch (error) {
      if (error.status !== 400) throw error
    }
  }
  return { items, rejected: input.length - items.length }
}

function objectLocator(value, format) {
  if (!value) return null
  try {
    return { locator: locator(value, { format }) }
  } catch (error) {
    if (error.status === 400) return null
    throw error
  }
}

export function markTransfer(db) {
  const source = db.prepare(`
    SELECT kind,edition,data FROM marks
    WHERE user=? AND book=? AND edition IN (SELECT value FROM json_each(?))
      AND kind IN ('annotations','bookmarks','audio') AND data->>'deletedAt' IS NULL ORDER BY id LIMIT ?`)
  const lookup = db.prepare(`
    SELECT identity,data FROM marks WHERE user=? AND book=? AND kind=? AND edition=?
      AND (identity=? OR data->>'migrationKey'=? OR identity IS NULL
           OR (? IS NOT NULL AND data->>'positionMs'=?))`)
  const insert = db.prepare('INSERT OR IGNORE INTO marks(user,book,kind,edition,identity,data) VALUES(?,?,?,?,?,?)')
  const remove = db.prepare('DELETE FROM marks WHERE user=? AND book=? AND id=? AND data=?')

  function exported(user, book, limit) {
    const files = new Map(book.files.map(file => [file.version, file]))
    return source.all(user, book.id, JSON.stringify([...files.keys()]), limit).flatMap(({ kind, edition, data }) => {
      const file = files.get(edition)
      const mark = JSON.parse(data)
      if (mark.bookFileId !== file.id || !kinds.has(kind)) return []
      const { title, text, note, style, color, chapterTitle, locator, page, positionMs, createdAt, starredAt, geometry } = mark
      return [{ kind, fileId: file.id, format: file.format, title, text, note, style, color, chapterTitle,
        locator, page, positionMs, createdAt, starredAt, geometry }]
    })
  }

  function destination(book, mark, proof) {
    if (mark.kind === 'audio') {
      const media = proof?.audio?.sourceId === mark.fileId ? proof.audio.media : null
      const file = book.files.find(candidate => candidate.id === media?.assets[0]?.fileId)
      return file && mark.positionMs <= media.totalDurationMs ? { file, anchor: { positionMs: mark.positionMs } } : null
    }
    const exact = proof?.reading.find(position => position.sourceId === mark.fileId && position.file.format === mark.format)?.file
    if (exact) {
      const anchor = mark.page != null && (exact.format === 'pdf' || exact.kind === 'CBX') &&
        (!exact.comic || mark.page < exact.comic.count) ? { page: mark.page, pageno: mark.page } :
        objectLocator(mark.locator, exact.format)
      if (anchor && mark.geometry) anchor.geometry = mark.geometry
      if (anchor) return { file: exact, anchor }
    }
    if (mark.kind !== 'annotations' || mark.geometry) return null
    const eligible = book.files.filter(file => file.kind !== 'AUDIOBOOK' && !file.folder &&
      ((epub(mark.format) && epub(file.format)) || (mark.format === 'pdf' && file.format === 'pdf')))
    const file = exact ?? (eligible.length === 1 ? eligible[0] : null)
    return file ? { file, anchor: null } : null
  }

  function restore(user, book, mark, proof) {
    const placement = destination(book, mark, proof)
    if (!placement) return { status: 'skipped' }
    const { file, anchor } = placement
    const now = new Date().toISOString()
    const { kind, note, title, text, style, color, chapterTitle, starredAt, createdAt } = mark
    const path = [mark.format, mark.locator, mark.page, mark.positionMs]
    if (mark.geometry) path.push(mark.geometry)
    const migrationKey = digest(JSON.stringify([kind, path, title, text, note, chapterTitle]))
    const data = {
      bookId: book.id, bookFileId: file.id, createdAt: createdAt ?? now, updatedAt: now, note, migrationKey, ...anchor,
      ...(kind === 'annotations' ? { text, style, color, chapterTitle, starredAt, origin: 'imported' } : { title }),
    }
    const identity = kind === 'audio' ? 'migration_' + digest(String(data.positionMs)) :
      anchor ? markIdentity(data) : digest(JSON.stringify(['unplaced', text, note, chapterTitle]))
    const ms = kind === 'audio' ? data.positionMs : null
    for (const row of lookup.iterate(user, book.id, kind, file.version, identity, migrationKey, ms, ms)) {
      const old = JSON.parse(row.data)
      if (row.identity === identity || old.migrationKey === migrationKey ||
          (anchor && kind !== 'audio' && markIdentity(old) === identity) ||
          (!anchor && old.deletedAt && old.text === text && old.note === note && old.chapterTitle === chapterTitle) ||
          (kind === 'audio' && old.positionMs === ms)) return { status: 'duplicate' }
    }
    const serialized = JSON.stringify(data)
    const result = insert.run(user, book.id, kind, file.version, identity, serialized)
    if (!result.changes) return { status: 'duplicate' }
    return { status: anchor ? kind : 'unplaced', record: { id: Number(result.lastInsertRowid), data: serialized } }
  }

  function undo(user, book, record) {
    return Number(remove.run(user, book.id, record.id, record.data).changes)
  }

  return { exported, restore, undo }
}

