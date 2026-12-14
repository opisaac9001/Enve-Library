export const ratingFields = {
  GoogleBooks: 'googleBooksRating', AppleBooks: 'applebooksRating',
  Audible: 'audibleRating', OpenLibrary: 'openlibraryRating',
}
export const ratingKeys = Object.values(ratingFields)

const identifiers = {
  googleBooksRating: /^[\w-]{1,80}$/, applebooksRating: /^[1-9]\d{0,17}$/,
  audibleRating: /^[A-Z0-9]{10}$/, openlibraryRating: /^OL\d+W$/,
}

export function providerRating(key, sourceId, average, count) {
  if (typeof sourceId !== 'string' || !identifiers[key].test(sourceId)) return {}
  if (key === 'audibleRating' && typeof average === 'string' && /^\d(\.\d+)?$/.test(average)) average = Number(average)
  if (!Number.isFinite(average) || average <= 0 || average > 5) return {}
  if (count != null && (!Number.isSafeInteger(count) || count < 0 || (!count && key !== 'audibleRating'))) return {}
  return { [key]: { average, ...(count != null && { count }), sourceId } }
}

export function catalogRatings(metadata) {
  const ratings = {}
  for (const key of ratingKeys) {
    const value = metadata[key]
    if (value) Object.assign(ratings, providerRating(key, value.sourceId, value.average, value.count))
  }
  return ratings
}
