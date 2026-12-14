import { check } from './common.mjs'
import { locator } from './reading.mjs'
import { grimmoryInstant } from './grimmory-history.mjs'

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const located = value => typeof value === 'string' && value.length > 0

function only(book, kind) {
  const files = book.files.filter(file => file.kind === kind)
  return files.length === 1 ? files[0] : undefined
}

export function grimmoryProgress(raw, book) {
  check(raw?.id === book.id, 409, 'The source reading history changed. Preview again.')
  const paged = [['PDF', raw.pdfProgress], ['CBX', raw.cbxProgress]]
    .filter(([, progress]) => object(progress) && progress.page != null)
  const epub = object(raw.epubProgress) &&
    [raw.epubProgress.cfi, raw.epubProgress.href, raw.epubProgress.ttsPositionCfi].some(located)
  const listened = object(raw.audiobookProgress) && raw.audiobookProgress.positionMs != null ? raw.audiobookProgress : undefined
  const result = { positions: [], audio: null, skipped: paged.length + Number(epub) + Number(Boolean(listened)) }
  const capturedAt = grimmoryInstant(raw.lastReadTime)
  if (!capturedAt) return result
  // Device sync can update lastReadTime without moving web positions.
  const settled = percentage => [raw.koboProgress, raw.koreaderProgress].every(mirror =>
    !object(mirror) || mirror.percentage == null || Math.abs(mirror.percentage - percentage) <= 0.15)

  if (listened) {
    const file = only(book, 'AUDIOBOOK')
    const { positionMs, trackIndex, percentage } = listened
    if (file && Number.isSafeInteger(positionMs) && positionMs >= 0 && (trackIndex == null || trackIndex === 0) &&
        settled(percentage)) {
      result.audio = { fileId: file.id, globalPositionMs: positionMs, capturedAt }
      result.skipped--
    }
    return result
  }
  if (result.skipped !== 1) return result
  if (epub) {
    const file = only(book, 'EPUB')
    const { href, contentSourceProgressPercent, percentage, cfi } = raw.epubProgress
    if (!file || file.format !== 'epub' || cfi || !located(href) || !Number.isFinite(contentSourceProgressPercent) ||
        !Number.isFinite(percentage) || percentage < 0 || percentage > 100 || !settled(percentage)) return result
    try {
      const point = locator({ href: href.replace(/^\.\//, ''), type: 'application/xhtml+xml',
        locations: { progression: contentSourceProgressPercent / 100 } }, file)
      result.positions.push({ fileId: file.id, textUpdatedAt: capturedAt, percentage, locator: point, resolveChapter: true })
      result.skipped--
    } catch (error) {
      if (error.status !== 400) throw error
    }
    return result
  }
  const [[kind, { page, percentage }]] = paged
  const file = only(book, kind)
  if (file && Number.isSafeInteger(page) && page >= 1 && Number.isFinite(percentage) && percentage >= 0 &&
      percentage <= 100 && settled(percentage)) {
    result.positions.push({ fileId: file.id, textUpdatedAt: capturedAt, percentage, pageNumber: page })
    result.skipped--
  }
  return result
}
