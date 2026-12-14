import { chapterBytes } from './kepub.mjs'
import { locator } from './reading.mjs'
import { quoteForRange, quoteForXPointer, xpointerForQuote } from './koreader-xpointer.mjs'

const decoder = new TextDecoder('utf-8', { fatal: true })

async function chapter(client, book, file, { ordinal, href }, cache) {
  if (file.kind !== 'EPUB' || file.folder || !['epub', 'kepub'].includes(file.format) ||
      book.files.filter(item => item.kind === 'EPUB').length !== 1) return null
  const { spine } = cache?.info ?? await client.get('epub/' + book.id + '/info?bookType=EPUB')
  if (cache) cache.info = { spine }
  if (!Array.isArray(spine) || spine.length > 5000) return null
  // Keep the original spine numbering even when Readium skips non-linear chapters.
  const index = ordinal ? ordinal - 1 : spine.findIndex(item => item.href === href)
  const item = spine[index]
  if (!item?.href || item.linear === false || !['application/xhtml+xml', 'text/html'].includes(item.mediaType) ||
      spine.some((other, i) => i !== index && other.href === item.href)) return null
  if (cache?.last?.fragment === index + 1) return cache.last
  const bytes = await chapterBytes(client, book, item.href)
  if (!bytes) return null
  const result = { item, xml: decoder.decode(bytes), fragment: index + 1 }
  if (cache) cache.last = result
  return result
}

function ordinalOf(progress) {
  const prefix = /^\/body(?:\[1\])?\/DocFragment(?:\[([1-9]\d{0,3})\])?\/body(?:\[1\])?\//.exec(progress)
  return prefix && Number(prefix[1] ?? 1)
}

export async function incomingPosition(client, book, file, progress) {
  if (file.kind === 'PDF' && file.format === 'pdf' && /^[1-9]\d{0,5}$/.test(progress))
    return { page: Number(progress) }
  const ordinal = ordinalOf(progress)
  if (!ordinal) return null
  const original = await chapter(client, book, file, { ordinal })
  if (!original) return null
  const match = quoteForXPointer(original.xml, progress)
  if (!match) return null
  const { href, mediaType } = original.item
  return { locator: locator({
    href, type: mediaType, locations: { progression: match.progression }, text: match.quote,
  }, file) }
}

export function highlightPositions(client, book, file) {
  const cache = {}
  return {
    async incoming({ start, finish, text }) {
      const ordinal = ordinalOf(start)
      if (!ordinal || ordinal !== ordinalOf(finish)) return null
      const original = await chapter(client, book, file, { ordinal }, cache)
      if (!original) return null
      const match = quoteForRange(original.xml, start, finish, text)
      if (!match) return null
      const { href, mediaType } = original.item
      return locator({ href, type: mediaType, locations: { progression: match.progression }, text: match.quote }, file)
    },
    async outgoing(data) {
      const quote = data.locator?.text
      if (!quote?.highlight || quote.highlight.replace(/\s+/gu, ' ').trim().normalize('NFC') !==
          data.text.replace(/\s+/gu, ' ').trim().normalize('NFC')) return null
      const original = await chapter(client, book, file, { href: data.locator.href }, cache)
      return original && xpointerForQuote(original.xml, original.fragment, quote, true)
    },
  }
}

export async function outgoingPosition(client, book, file, text) {
  if (file.kind === 'PDF' && file.format === 'pdf' && text.page && text.page <= 999999)
    return String(text.page)
  if (!text.locator?.text?.highlight) return null
  const original = await chapter(client, book, file, { href: text.locator.href })
  if (!original) return null
  return xpointerForQuote(original.xml, original.fragment, text.locator.text)
}
