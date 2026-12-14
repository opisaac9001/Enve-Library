const months = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ')
const named = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)'
const period = named + '(?:\\s*[-–&]\\s*' + named + ')?'
const monthFirst = new RegExp('\\b' + period + '[ .-]+(\\d{4})$', 'i')
const yearFirst = new RegExp('\\b(\\d{4})[ .-]+' + period + '$', 'i')
const month = text => months.indexOf(text.slice(0, 3).toLowerCase()) + 1
const stamp = (year, m) => year + '-' + String(m).padStart(2, '0')

export function parseIssue(filename) {
  if (filename.length > 512) return
  const pdf = /\.pdf$/i.test(filename)
  let stem = filename.normalize('NFKC').split(/[\\/]/).at(-1).replace(/\.(pdf|cbz|cbr|cb7)$/i, '').replaceAll('_', ' ')
    .replace(/[(\[](digital|retail|web|scan|c2c|webrip|repack|ocr|true ?pdf)[)\]]/gi, '')
    .replace(/\s+/g, ' ').trim()
  const result = {}
  function strip(match) {
    stem = stem.slice(0, match.index).replace(/[\s.,:–—-]+$/, '')
  }
  const vintage = /\s\(((?:18|19|20)\d\d)\)$/.exec(stem)
  if (vintage && !pdf) {
    result.date = vintage[1]
    strip(vintage)
  }
  stem = stem.replace(/[()[\]]/g, ' ').replace(/\s+/g, ' ').trim()
  const iso = /\b([12]\d{3})[-. ](0[1-9]|1[0-2])(?:[-. ]([0-3]\d))?$/.exec(stem)
  const namedDate = monthFirst.exec(stem) || yearFirst.exec(stem)
  if (iso) {
    const date = iso[0].replace(/[. ]/g, '-')
    if (iso[3] && (!Number.isFinite(Date.parse(date)) || !new Date(date).toISOString().startsWith(date))) return
    result.date = date
    strip(iso)
  } else if (namedDate) {
    const [start, end, year] = /^\d/.test(namedDate[1]) ? [namedDate[2], namedDate[3], namedDate[1]] : namedDate.slice(1)
    result.date = stamp(year, month(start))
    if (end) result.through = stamp(+year + Number(month(end) < month(start)), month(end))
    strip(namedDate)
  }
  const issue = /(?:#|\b(?:issue|iss|no|nr)\.?\s*#?)\s*(\d{1,5}(?:\.\d+)?)(?:\s*[-–&+]\s*#?(\d{1,5}))?$/i.exec(stem) ||
    ((!pdf || /\bv(?:ol(?:ume)?)?\.?\s*\d{1,4}\s/i.test(stem)) && /\s(\d{1,3}(?:\.\d+)?)(?:\s*[-–]\s*(\d{1,3}))?$/.exec(stem))
  if (issue) {
    result.number = Number(issue[1])
    if (issue[2] && +issue[2] > result.number) result.end = Number(issue[2])
    strip(issue)
  }
  const special = /\b(Annual|Special|One[- ]Shot)(?:\s+(\d{4}))?$/i.exec(stem)
  if (special) {
    result.special = special[1]
    if (special[2]) result.date ??= special[2]
    strip(special)
  }
  const volume = /\bv(?:ol(?:ume)?)?\.?\s*(\d{1,4})$/i.exec(stem)
  if (volume) {
    result.volume = String(+volume[1])
    strip(volume)
  }
  if (stem && (result.number != null || result.date || result.special)) return { name: stem, ...result }
}
