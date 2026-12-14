const idPattern = /^kobo\.\d{1,9}\.\d{1,9}$/
const limit = 4096
const radii = [32, 96, 256, 1024]
const pointLength = 32

const norm = (value) => value.replace(/\s+/g, ' ').trim()
const isString = (value, max = limit) => typeof value === 'string' && value.length <= max
const css = (id) => 'span#' + id.replaceAll('.', '\\.')

function sameFile(a, b) {
  try {
    return typeof a === 'string' && decodeURIComponent(a) === decodeURIComponent(b)
  } catch {
    return false
  }
}

function splits(text, i) {
  const low = text.charCodeAt(i)
  const high = text.charCodeAt(i - 1)
  return low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff
}

function unique(text, needle) {
  if (!needle.trim()) return -1
  const at = text.indexOf(needle)
  return at >= 0 && text.indexOf(needle, at + 1) < 0 ? at : -1
}

function chapterOk(chapter, href) {
  return typeof chapter?.text === 'string' && chapter.text && Array.isArray(chapter.spans) && isString(href, 2048) && href
}

// Accepts span#kobo\.1\.1 (file from chapterFilename) or href#kobo.1.1. A string range must name its file.
function parsePath(path, href, needFile) {
  if (!isString(path, 2200)) return null
  const hash = path.lastIndexOf('#')
  const head = path.slice(0, hash)
  if (hash < 0 || ((needFile || head !== 'span') && !sameFile(head, href))) return null
  const id = path.slice(hash + 1).replaceAll('\\.', '.')
  return idPattern.test(id) ? id : null
}

function locate(spans, id, char, end) {
  const index = id ? spans.findIndex(([value]) => value === id) : -1
  if (index < 0 || !Number.isInteger(char)) return null
  const [, left, right] = spans[index]
  const offset = left + char
  return (end ? char > 0 && offset <= right : char >= 0 && offset < right) ? { index, offset } : null
}

function quote(text, start, end) {
  for (const radius of radii) {
    let left = Math.max(0, start - radius)
    let right = Math.min(text.length, end + radius)
    if (splits(text, left)) left++
    if (splits(text, right)) right--
    if (unique(text, text.slice(left, right)) === left)
      return { before: text.slice(left, start), highlight: text.slice(start, end), after: text.slice(end, right) }
  }
  return null
}

export function fromKoboRange(chapter, href, span, highlightedText) {
  if (!chapterOk(chapter, href) || !isString(highlightedText)) return null
  const { text, spans } = chapter
  const bare = typeof span === 'string'
  if (!bare && (!span || typeof span !== 'object' || !sameFile(span.chapterFilename, href))) return null
  const start = locate(spans, parsePath(bare ? span : span.startPath, href, bare), bare ? 0 : span.startChar, false)
  if (!start || splits(text, start.offset)) return null
  let end
  if (!highlightedText) {
    end = Math.min(spans[start.index][2], start.offset + pointLength)
    if (splits(text, end)) end--
  } else {
    if (bare || !norm(highlightedText)) return null
    end = locate(spans, parsePath(span.endPath, href, false), span.endChar, true)?.offset
    if (
      !(end > start.offset) ||
      end - start.offset > limit ||
      splits(text, end) ||
      norm(text.slice(start.offset, end)) !== norm(highlightedText)
    )
      return null
  }
  const context = quote(text, start.offset, end)
  return context && { locations: { progression: start.offset / text.length }, text: context }
}

export function toKoboRange(chapter, href, locator, highlightedText, title) {
  if (
    !chapterOk(chapter, href) ||
    !isString(highlightedText) ||
    (title != null && !isString(title, 1000)) ||
    (locator?.href != null && !sameFile(locator.href, href))
  )
    return null
  const { text, spans } = chapter
  const { before = '', highlight = '', after = '' } = locator?.text ?? {}
  if (![before, highlight, after].every((value) => isString(value))) return null
  const point = !highlightedText
  if (!point && (!norm(highlight) || norm(highlight) !== norm(highlightedText))) return null
  const at = unique(text, before + highlight + after)
  if (at < 0) return null
  let start = at + before.length
  let end = start + highlight.length

  // Dropping visible characters between spans would change the selected passage.
  let first = spans.findIndex(([, left, right]) => left <= start && start < right)
  if (first < 0) {
    first = spans.findIndex(([, left]) => left > start)
    if (first < 0 || /\S/.test(text.slice(start, spans[first][1]))) return null
    start = spans[first][1]
  }
  let last = first
  if (point) end = start
  else {
    last = spans.findIndex(([, left, right]) => left < end && end <= right)
    if (last < 0) {
      last = spans.findLastIndex(([, , right]) => right < end)
      if (last < 0 || /\S/.test(text.slice(spans[last][2], end))) return null
      end = spans[last][2]
    }
    if (end <= start) return null
  }
  if (splits(text, start) || splits(text, end)) return null

  const [startId, startLeft] = spans[first]
  const [endId, endLeft] = spans[last]
  const dogear = `${href}#${startId}`
  return {
    chapterFilename: href,
    startPath: point ? dogear : css(startId),
    startChar: start - startLeft,
    endPath: point ? dogear : css(endId),
    endChar: end - endLeft,
    chapterProgress: start / text.length,
    ...(title ? { chapterTitle: title } : {}),
  }
}
