// EmbedPDF PdfAnnotationSubtype values, which follow PDFium.
const kinds = new Map([
  [9, { label: 'Highlight', style: 'highlight', markup: true }],
  [10, { label: 'Underline', style: 'underline', markup: true }],
  [11, { label: 'Squiggly underline', style: 'squiggly', markup: true }],
  [12, { label: 'Strikethrough', style: 'strikethrough', markup: true }],
  [15, { label: 'Ink drawing', ink: true }],
  [1, { label: 'Note' }],
  [3, { label: 'Text box' }],
])
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const box = value => object(value) && object(value.origin) && object(value.size) ?
  [value.origin.x, value.origin.y, value.size.width, value.size.height] : null
const point = value => object(value) ? [value.x, value.y] : null

export function grimmoryPdfMarks(data, fileId) {
  if (!data) return { marks: [], skipped: 0 }
  let stored
  try {
    stored = JSON.parse(data)
  } catch {
    return { marks: [], skipped: 1 }
  }
  // Legacy pdf.js editor arrays carry viewer-specific coordinates Grimmory itself only converts lossily.
  if (Array.isArray(stored)) return { marks: [], skipped: stored.length }
  if (!object(stored) || stored.format !== 'embedpdf' || stored.version !== 1 || !Array.isArray(stored.annotations))
    return { marks: [], skipped: 1 }
  const marks = []
  for (const item of stored.annotations) {
    const mark = object(item) ? convert(item.annotation, fileId) : null
    if (mark) marks.push(mark)
  }
  return { marks, skipped: stored.annotations.length - marks.length }
}

function convert(annotation, fileId) {
  if (!object(annotation)) return null
  const kind = kinds.get(annotation.type)
  const page = annotation.pageIndex
  if (kind && !kind.markup && !kind.ink && !(typeof annotation.contents === 'string' && annotation.contents.trim())) return null
  if (!kind || !Number.isSafeInteger(page) || page < 0) return null
  const geometry = kind.ink ? strokes(annotation) : rects(annotation, kind.markup)
  if (geometry === null) return null
  return {
    kind: 'annotations', fileId, format: 'pdf', page, text: `${kind.label} on page ${page + 1}`,
    note: annotation.contents, style: kind.style, color: annotation.color ?? annotation.strokeColor,
    createdAt: annotation.created, ...(geometry && { geometry }),
  }
}

function rects(annotation, markup) {
  const segments = markup && Array.isArray(annotation.segmentRects) && annotation.segmentRects.length ?
    annotation.segmentRects : null
  if (!segments && !markup && annotation.rect == null) return undefined
  const list = (segments ?? [annotation.rect]).map(box)
  return list.includes(null) ? null : { rects: list }
}

function strokes(annotation) {
  if (!Array.isArray(annotation.inkList) || !annotation.inkList.length) return null
  const list = annotation.inkList.map(stroke => object(stroke) && Array.isArray(stroke.points) ? stroke.points.map(point) : null)
  return list.some(stroke => !stroke || stroke.includes(null)) ? null : { strokes: list, width: annotation.strokeWidth }
}
