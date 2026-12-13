import { Locator } from '@readium/shared'

const maxQuoteBytes = 2048
const encoder = new TextEncoder()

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
  const safeId = id && /^[^()\s#]+$/.test(id) && encoder.encode(id).length <= 120
  const locations = current?.href === href ? { ...current.locations } : { progression: 0 }
  delete locations.cssSelector
  delete locations.fragments
  if (safeId) {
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
