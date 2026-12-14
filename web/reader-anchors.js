import { Locator } from '@readium/shared'

const blockSelector = 'p, li, blockquote, dd, dt, figcaption, td, th, pre, h1, h2, h3, h4, h5, h6'
const maxQuoteBytes = 2048
const minPageQuote = 32
const maxPageQuote = 80
const contextLength = 256
const encoder = new TextEncoder()

const safeId = (id) => !!id && /^[^()\s#]+$/.test(id) && encoder.encode(id).length <= 120

function collect(doc, node, offset, forward, limit) {
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
  walker.currentNode = node
  let text = forward ? node.data.slice(offset) : node.data.slice(0, offset)
  while (text.length < limit) {
    const next = forward ? walker.nextNode() : walker.previousNode()
    if (!next) break
    text = forward ? text + next.data : next.data + text
  }
  return forward ? text.slice(0, limit) : text.slice(-limit)
}

// Readium matches text quotes against raw DOM text, including whitespace between elements.
export function pageQuote(frame, rtl) {
  const doc = frame.document
  if (!doc?.body || frame.getComputedStyle(doc.documentElement).writingMode.startsWith('vertical')) return null
  const width = frame.innerWidth
  const height = frame.innerHeight
  const visible = (rect) => rect.right > 0 && rect.left < width && rect.bottom > 0 && rect.top < height
  const before = (rect) => (rtl ? rect.left >= width : rect.right <= 0)
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.nodeType === Node.TEXT_NODE
        ? /\S/.test(node.data) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
        : visible(node.getBoundingClientRect()) ? NodeFilter.FILTER_SKIP : NodeFilter.FILTER_REJECT,
  })
  const range = doc.createRange()
  const rectFrom = (node, index) => {
    const limit = Math.min(index + 256, node.length)
    for (; index < limit; index++) {
      range.setStart(node, index)
      range.setEnd(node, index + 1)
      const rect = range.getClientRects()[0]
      if (rect && (rect.width || rect.height)) return [index, rect]
    }
    return [index, null]
  }

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    let low = 0
    let high = node.length
    while (low < high) {
      const middle = (low + high) >> 1
      const [, rect] = rectFrom(node, middle)
      if (rect && before(rect)) low = middle + 1
      else high = middle
    }
    let [start, rect] = rectFrom(node, low)
    if (!rect) continue
    if (!visible(rect)) return null
    const word = node.data.slice(Math.max(0, start - 32), start).match(/\S+$/)?.[0]
    if (word && word.length < 32) start -= word.length

    const ahead = collect(doc, node, start, true, maxPageQuote + contextLength)
    const text = ahead.trimStart()
    const lead = ahead.slice(0, ahead.length - text.length)
    const space = text.slice(minPageQuote).search(/\s/)
    const length =
      space < 0 || minPageQuote + space > maxPageQuote
        ? Math.min(text.length, maxPageQuote)
        : minPageQuote + space
    const highlight = text.slice(0, length)
    if (!highlight) return null
    const prefix = (collect(doc, node, start, false, contextLength) + lead).slice(-contextLength)
    const suffix = text.slice(length, length + contextLength)
    const id = node.parentElement?.closest(blockSelector)?.id
    return {
      text: { highlight, ...(prefix && { before: prefix }), ...(suffix && { after: suffix }) },
      ...(safeId(id) && { fragment: id }),
    }
  }
  return null
}

export function selectionLocator(frame, current, href, type) {
  const selection = frame.getSelection()
  if (!selection || selection.isCollapsed || !selection.rangeCount || !href) return null
  const range = selection.getRangeAt(0)
  const highlight = range.toString().trim()
  if (!highlight || encoder.encode(highlight).length > maxQuoteBytes) return null

  const ancestor = range.commonAncestorContainer
  const element = ancestor.nodeType === 1 ? ancestor : ancestor.parentElement
  const block =
    element?.closest('p, li, blockquote, section, article, div, h1, h2, h3') ?? frame.document.body
  const beforeRange = range.cloneRange()
  beforeRange.setStart(block, 0)
  beforeRange.setEnd(range.startContainer, range.startOffset)
  const afterRange = range.cloneRange()
  afterRange.setStart(range.endContainer, range.endOffset)
  afterRange.setEnd(block, block.childNodes.length)

  const id = block.closest('[id]')?.id
  const locations = current?.href === href ? { ...current.locations } : { progression: 0 }
  delete locations.cssSelector
  delete locations.fragments
  if (safeId(id)) {
    locations.fragments = [id]
    locations.cssSelector = '#' + CSS.escape(id)
  }
  return {
    href,
    type,
    locations,
    text: {
      highlight,
      ...(beforeRange.toString() && { before: beforeRange.toString().slice(-100) }),
      ...(afterRange.toString() && { after: afterRange.toString().slice(0, 100) }),
    },
  }
}

export function readiumMark(item, href) {
  if (!item.locator || !href) return
  return Locator.deserialize({
    ...item.locator,
    href,
    text:
      item.locator.text?.highlight || !item.text
        ? item.locator.text
        : { ...item.locator.text, highlight: item.text },
  })
}

export function decoration(item, locator) {
  const color = /^#(?:[a-f\d]{3}|[a-f\d]{6}|[a-f\d]{8})$/i.test(item.color) ? item.color : '#F5921A'
  return {
    id: String(item.id),
    locator,
    style: { type: item.style === 'underline' ? 'underline' : 'highlight', tint: color },
  }
}
