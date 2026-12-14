import { locator } from './reading.mjs'
import { verifiedChapter, quoteForSpan, spanForQuote } from './kepub.mjs'

const chapterTypes = new Set(['application/xhtml+xml', 'text/html'])
const spanId = /^kobo\.\d{1,9}\.\d{1,9}$/

function normalize(href) {
  if (typeof href !== 'string' || !href || href.length > 2048) return null
  try {
    return decodeURI(href.replace(/#.*$/, '').replace(/\\/g, '/')).replace(/^\/+/, '') || null
  } catch {
    return null
  }
}

function deliveredEpub(book, file) {
  return (
    file?.role === 'primary' &&
    file.kind === 'EPUB' &&
    ['epub', 'kepub'].includes(file.format) &&
    !file.folder &&
    book?.files?.filter((candidate) => candidate.kind === 'EPUB').length === 1 &&
    book.files.some((candidate) => candidate.id === file.id)
  )
}

async function chapter(client, book, href) {
  const wanted = normalize(href)
  if (!wanted) return null
  const info = await client.get('epub/' + book.id + '/info?bookType=EPUB')
  const matches = (info?.spine ?? []).filter(
    (item) => item.linear !== false && chapterTypes.has(item.mediaType) && normalize(item.href) === wanted,
  )
  return matches.length === 1 ? matches[0] : null
}

function percent(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value : null
}

function seconds(value) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(time) ? Math.floor(time / 1000) : null
}

export async function incomingKoboLocator(client, book, file, bookmark, lookup) {
  const { Type, Source, Value } = bookmark?.Location ?? {}
  const chapterPercent = percent(bookmark?.ContentSourceProgressPercent)
  if (Type !== 'KoboSpan' || typeof Value !== 'string' || !spanId.test(Value)) return null
  if (!deliveredEpub(book, file)) return null
  const item = await chapter(client, book, Source)
  if (!item) return null
  const original = await verifiedChapter(client, book, item.href, lookup).catch(() => null)
  const match = quoteForSpan(original, Value)
  if (!match && chapterPercent === null) return null
  const progression = match?.progression ?? chapterPercent / 100
  try {
    return locator({ href: item.href, type: item.mediaType, locations: { progression }, text: match?.quote }, file)
  } catch {
    return null
  }
}

export async function pushKoboPosition(client, book, file, text, upstreamReadingState, current, lookup) {
  const progression = text?.locator?.locations?.progression
  const percentage = percent(text?.percentage)
  const editedAt = seconds(text?.updatedAt)
  const hasProgression = Number.isFinite(progression) && progression >= 0 && progression <= 1
  if (!hasProgression && !text?.locator?.text?.highlight) return false
  if (text?.source === 'kobo' || percentage === null || editedAt === null || !deliveredEpub(book, file)) return false
  if (!Array.isArray(upstreamReadingState) || upstreamReadingState.length > 1) return false
  const [state] = upstreamReadingState
  if (upstreamReadingState.length && !state) return false
  if (state) {
    if (state.EntitlementId !== String(book.id)) return false
    const marked = state.CurrentBookmark && seconds(state.CurrentBookmark.LastModified)
    // Grimmory truncates response timestamps to whole seconds, so compare at that precision.
    if (state.CurrentBookmark && (marked === null || marked >= editedAt)) return false
  }
  const [settings, item] = await Promise.all([client.get('kobo-settings'), chapter(client, book, text.locator.href)])
  if (settings?.syncEnabled !== true || item?.href !== text.locator.href) return false
  const original = text.locator.text?.highlight
    ? await verifiedChapter(client, book, item.href, lookup).catch(() => null) : null
  const match = spanForQuote(original, text.locator.text)
  if (current && current()?.updatedAt !== text.updatedAt) return false
  if (match) {
    const modified = text.updatedAt.replace('Z', '0000Z')
    return {
      Created: modified, ...state, EntitlementId: String(book.id),
      LastModified: seconds(state?.LastModified) > editedAt ? state.LastModified : modified,
      CurrentBookmark: {
        LastModified: modified, ProgressPercent: Math.round(percentage),
        ContentSourceProgressPercent: Math.round(match.progression * 100),
        Location: { Type: 'KoboSpan', Source: item.href, Value: match.value },
      },
    }
  }
  if (!hasProgression) return false
  await client.post('books/progress', {
    bookId: book.id,
    fileProgress: {
      bookFileId: file.id,
      positionHref: item.href,
      progressPercent: percentage,
      contentSourceProgressPercent: progression * 100,
    },
  })
  return true
}
