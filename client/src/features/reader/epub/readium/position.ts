export function viewport(doc: Document) {
  const root = doc.scrollingElement ?? doc.documentElement
  const wnd = doc.defaultView!
  const vertical = root.scrollHeight > root.clientHeight + 2 && root.scrollWidth <= root.clientWidth + 2
  const length = vertical ? root.scrollHeight : root.scrollWidth
  const span = vertical ? wnd.innerHeight : wnd.innerWidth
  const offset = Math.abs(vertical ? root.scrollTop : root.scrollLeft)
  const rtl = !vertical && wnd.getComputedStyle(doc.documentElement).direction === 'rtl'
  const start = (rect: DOMRect) => (vertical ? rect.top : rtl ? span - rect.right : rect.left)
  const end = (rect: DOMRect) => (vertical ? rect.bottom : rtl ? span - rect.left : rect.right)
  return { length, span, offset, vertical, start, end }
}

export function anchorProgress(doc: Document, anchor: Range | Element) {
  const { length, span, offset, vertical, start } = viewport(doc)
  if (length <= span) return 0
  // A collapsed CFI inside an image has no range box. Locate its element instead.
  const element = 'startContainer' in anchor && anchor.startContainer.nodeType === Node.ELEMENT_NODE ? (anchor.startContainer as Element) : null
  const rect = anchor.getClientRects()[0] ?? element?.getBoundingClientRect() ?? anchor.getBoundingClientRect()
  const distance = offset + start(rect)
  return Math.min(1, Math.max(0, (vertical ? distance : Math.floor(distance / span) * span) / (length - span)))
}

export function visibleStart(doc: Document) {
  const { span, start, end } = viewport(doc)
  const range = doc.createRange()
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as Element
        if (['script', 'style'].includes(el.localName)) return NodeFilter.FILTER_REJECT
        const rect = el.getBoundingClientRect()
        if (rect.width && rect.height && (end(rect) <= 0 || start(rect) >= span)) return NodeFilter.FILTER_REJECT
        return el.localName === 'img' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
      }
      if (!node.textContent?.trim()) return NodeFilter.FILTER_SKIP
      range.selectNodeContents(node)
      const rect = range.getBoundingClientRect()
      return end(rect) > 0 && start(rect) < span ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
    },
  })
  const first = walker.nextNode() ?? doc.body
  range.selectNodeContents(first)
  if (first.nodeType === Node.TEXT_NODE) {
    let low = 0,
      high = first.textContent!.length
    while (low < high) {
      const mid = Math.floor((low + high) / 2)
      range.setStart(first, mid)
      range.setEnd(first, mid + 1)
      const rect = range.getBoundingClientRect()
      if (end(rect) <= 0) low = mid + 1
      else high = mid
    }
    range.setStart(first, low)
  }
  range.collapse(true)
  return range
}
