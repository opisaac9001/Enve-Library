const strings = ['title', 'subtitle', 'description', 'publisher', 'language', 'publishedYear', 'publishedDate', 'isbn', 'asin']
const lists = ['authors', 'narrators', 'series', 'genres', 'tags']
const object = value => value && typeof value === 'object' && !Array.isArray(value)

export function absSidecar(value) {
  if (!object(value) || (value.metadata != null && !object(value.metadata))) throw new Error('Expected a book metadata object.')
  const data = value.metadata ? { ...value, ...value.metadata } : value
  if ((data.mediaType && data.mediaType !== 'book') || ['feedURL', 'feedUrl', 'podcastType', 'itunesId', 'episodes'].some(key => Object.hasOwn(data, key))) {
    throw new Error('Choose book metadata, not podcast metadata.')
  }
  const book = {}
  for (const key of strings) {
    let text = data[key]
    if (text == null) continue
    if (key === 'publishedYear' && Number.isInteger(text)) text = String(text)
    if (typeof text !== 'string') throw new Error('Invalid ' + key + ' in book metadata.')
    if (text.trim()) book[key] = text.trim()
  }
  if (!book.title) throw new Error('Book metadata needs a title.')
  for (const key of lists) {
    let entries = data[key]
    if (entries == null) continue
    if (value.metadata && Array.isArray(entries) && (key === 'authors' || key === 'series')) {
      entries = entries.map(entry => {
        if (!object(entry) || typeof entry.name !== 'string') return entry
        const number = entry.sequence
        if (key === 'series' && (Number.isFinite(number) || (typeof number === 'string' && number.trim()))) {
          return entry.name.trim() + ' #' + String(number).trim()
        }
        return entry.name
      })
    }
    if (!Array.isArray(entries) || entries.some(name => typeof name !== 'string')) throw new Error('Invalid ' + key + ' in book metadata.')
    const names = entries.map(name => name.trim()).filter(Boolean)
    if (names.length) book[key] = names
  }
  return book
}
