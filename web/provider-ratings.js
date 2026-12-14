export const ratingLabels = {
  googleBooksRating: 'Google Books', applebooksRating: 'Apple Books',
  audibleRating: 'Audible', openlibraryRating: 'Open Library',
}
export const ratingKeys = Object.keys(ratingLabels)
export const ratingFields = Object.fromEntries(ratingKeys.map(key => [key, ratingLabels[key] + ' rating']))

const stars = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })
export function ratingText(key, rating) {
  if (!Number.isFinite(rating?.average)) return ''
  const noun = key === 'audibleRating' ? 'review' : 'rating'
  const count = rating.count == null ? '' : ` · ${rating.count.toLocaleString()} ${noun}${rating.count === 1 ? '' : 's'}`
  return `${stars.format(rating.average)}/5${count} · ${rating.sourceId}`
}

export function ratingLines(source) {
  return ratingKeys.filter(key => source[key]).map(key => ratingLabels[key] + ' · ' + ratingText(key, source[key]))
}
