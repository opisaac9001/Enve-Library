import { it, expect } from 'vitest'
import { anchorProgress } from './position'
it('uses the image box when a collapsed CFI has no text geometry', () => {
  const frame = document.createElement('iframe')
  document.body.append(frame)
  try {
    const doc = frame.contentDocument!
    const span = frame.contentWindow!.innerWidth
    Object.defineProperty(doc.scrollingElement ?? doc.documentElement, 'scrollWidth', { value: span * 4 })
    const img = doc.createElement('img')
    doc.body.append(img)
    img.getBoundingClientRect = () => new DOMRect(span + 10, 20, 120, 170)
    const range = doc.createRange()
    range.selectNodeContents(img)
    range.collapse(true)
    range.getClientRects = () => [] as unknown as DOMRectList
    expect(anchorProgress(doc, range)).toBeCloseTo(1 / 3)
  } finally {
    frame.remove()
  }
})
