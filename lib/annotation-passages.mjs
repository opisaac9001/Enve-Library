import { check, digest, integer } from './common.mjs'
import { chapterBytes } from './kepub.mjs'
import { findPassages } from './koreader-xpointer.mjs'
import { locator } from './reading.mjs'

const decoder = new TextDecoder('utf-8', { fatal: true })
const pageSize = 10
const changed = 'The passage changed. Find it again before attaching.'

function titles(root) {
  const result = new Map()
  const pending = [root]
  for (let i = 0; i < 5000 && pending.length; i++) {
    const node = pending.pop()
    if (!node) continue
    const href = node.href?.split('#')[0]
    if (href && node.label && !result.has(href)) result.set(href, node.label.trim().slice(0, 500))
    if (Array.isArray(node.children)) pending.push(...node.children.slice(0, 5000 - pending.length).reverse())
  }
  return result
}

async function readChapter(client, book, item) {
  try {
    const bytes = await chapterBytes(client, book, item.href)
    return bytes && decoder.decode(bytes)
  } catch (error) {
    if (error.status === 401 || error.status === 403) throw error
    return null
  }
}

export async function annotationPassages(client, book, file, mark, cursor, selection) {
  check(file.kind === 'EPUB' && !file.folder && ['epub', 'kepub'].includes(file.format) &&
    book.files.filter(f => f.kind === 'EPUB').length === 1, 422, 'Choose a single EPUB edition')
  check(mark.text?.trim() && mark.text.length <= 4096, 422, 'This quote cannot be matched')
  let chapter = 1, start = 0
  if (selection) {
    chapter = integer(selection.chapter, 1, 5000)
    start = integer(selection.start, 0, 2 ** 21)
    check(typeof selection.match === 'string' && /^[a-f0-9]{64}$/.test(selection.match))
  } else if (cursor != null) {
    check(/^[1-9]\d{0,3}:\d{1,7}$/.test(cursor))
    const [ordinal, offset] = cursor.split(':')
    chapter = integer(+ordinal, 1, 5000)
    start = integer(+offset, 0, 2 ** 21)
  }

  const { spine, toc, metadata } = await client.get('epub/' + book.id + '/info?bookType=EPUB')
  check(metadata?.['rendition:layout'] !== 'pre-paginated' && Array.isArray(spine) &&
    spine.length && spine.length <= 5000, 422, 'This edition needs a reflowable EPUB')
  check(chapter <= spine.length, 409, changed)
  const labels = titles(toc)
  const duplicates = new Set()
  const paths = new Set()
  for (const entry of spine) {
    if (paths.has(entry.href)) duplicates.add(entry.href)
    paths.add(entry.href)
  }

  const page = { items: [], updatedAt: mark.updatedAt, skipped: 0, ambiguous: 0,
    chapterCount: spine.length, scannedThrough: chapter - 1, nextCursor: null }
  const end = Math.min(spine.length, chapter + (selection ? 0 : 5))
  for (; chapter <= end; chapter++, start = 0) {
    const item = spine[chapter - 1]
    const { href, mediaType: type } = item
    const eligible = href && !duplicates.has(href) && item.linear !== false &&
      ['application/xhtml+xml', 'text/html'].includes(type)
    const xml = eligible && await readChapter(client, book, item)
    const found = xml && findPassages(xml, mark.text, start, selection ? 1 : pageSize - page.items.length)
    page.scannedThrough = chapter
    if (!found) {
      page.skipped++
      continue
    }
    page.ambiguous += found.ambiguous
    const chapterTitle = labels.get(href) || 'Chapter ' + chapter
    const hash = found.items.length && digest(xml)
    for (const candidate of found.items) {
      const { progression, quote, start: offset } = candidate
      const match = digest(JSON.stringify([file.version, mark.id, mark.updatedAt, chapter, href, type, hash, offset]))
      if (selection) {
        check(offset === selection.start && match === selection.match, 409, changed)
        return { chapterTitle, locator: locator({ href, type, locations: { progression }, text: quote }, file) }
      }
      page.items.push({ chapter, chapterTitle, progression, ...quote, start: offset, match })
    }
    if (found.next != null) {
      page.nextCursor = chapter + ':' + found.next
      return page
    }
    if (page.items.length === pageSize) break
  }
  check(!selection, 409, changed)
  if (page.scannedThrough < spine.length) page.nextCursor = (page.scannedThrough + 1) + ':0'
  return page
}
