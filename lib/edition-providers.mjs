import { providerRating } from './provider-ratings.mjs'
import { check } from './common.mjs'
import { isbn } from './duplicate-matches.mjs'
import { providerImage } from './provider-artwork.mjs'
import { bibliographic } from './provider-plugins.mjs'

export const audibleDomains = ['com', 'co.uk', 'de', 'fr', 'it', 'es', 'ca', 'com.au', 'co.jp', 'in']
const languages = new Map(Object.entries({
  english: 'en', spanish: 'es', german: 'de', french: 'fr', italian: 'it', japanese: 'ja', hindi: 'hi',
  portuguese: 'pt', dutch: 'nl', polish: 'pl', danish: 'da', norwegian: 'no', swedish: 'sv', chinese: 'zh',
  russian: 'ru', korean: 'ko', arabic: 'ar', tamil: 'ta', finnish: 'fi',
}))
const array = value => Array.isArray(value) ? value : []
const names = people => array(people).map(person => person?.name)

function audibleProduct(product) {
  if (product?.content_type !== 'Product' || typeof product.asin !== 'string' || !/^[A-Z0-9]{10}$/.test(product.asin)) return
  const series = array(product.series)[0]
  const language = typeof product.language === 'string' ? product.language.toLowerCase() : ''
  const match = bibliographic({
    id: product.asin, title: product.title, subtitle: product.subtitle, authors: names(product.authors),
    narrator: names(product.narrators), publisher: product.publisher_name, publishedDate: product.release_date,
    description: product.publisher_summary || product.merchandising_summary, language: languages.get(language) ?? language,
    seriesName: series?.title, seriesNumber: /^\d+(\.\d+)?$/.test(series?.sequence) ? Number(series.sequence) : null,
    categories: array(product.category_ladders).filter(item => item?.root === 'Genres').flatMap(item => names(item.ladder)),
  })
  if (!match) return
  const minutes = product.runtime_length_min
  const coverImage = providerImage('Audible', product.product_images?.['1000'])
  const rating = providerRating('audibleRating', product.asin, product.rating?.overall_distribution?.average_rating, product.rating?.num_reviews)
  return { ...match, ...rating, ...(coverImage && { coverImage }), audibleId: product.asin, minutes: Number.isSafeInteger(minutes) && minutes > 0 ? minutes : null }
}

export function audibleLookup(domain, terms, metadata) {
  check(audibleDomains.includes(domain), 400, 'Unknown Audible region')
  const asin = metadata.audibleId ?? metadata.asin
  if (asin) check(typeof asin === 'string' && /^[A-Z0-9]{10}$/.test(asin))
  const url = new URL('https://api.audible.' + domain + '/1.0/catalog/products' + (asin ? '/' + asin : ''))
  if (!asin) {
    url.searchParams.set('keywords', [terms.query, terms.author].filter(Boolean).join(' '))
    url.searchParams.set('num_results', '10')
    url.searchParams.set('products_sort_by', 'Relevance')
  }
  url.searchParams.set('response_groups', 'contributors,product_desc,product_attrs,product_extended_attrs,series,category_ladders,media,rating')
  url.searchParams.set('image_sizes', '1000')
  return { url, parse(data) {
    check(asin ? data?.product?.asin === asin : Array.isArray(data?.products), 502)
    return (asin ? [data.product] : data.products.slice(0, 10)).map(audibleProduct).filter(Boolean)
  } }
}

function googleVolume(volume) {
  const id = volume?.id
  const info = volume?.volumeInfo
  if (typeof id !== 'string' || !/^[\w-]{1,80}$/.test(id) || !info || info.printType === 'MAGAZINE') return
  const ids = array(info.industryIdentifiers)
  const identifier = type => ids.find(row => row?.type === type)?.identifier
  const match = bibliographic({
    id: 'volume-' + id, title: info.title, subtitle: info.subtitle, authors: info.authors, language: info.language,
    description: info.description, publishedDate: info.publishedDate, publisher: info.publisher, pageCount: info.pageCount,
    isbn13: identifier('ISBN_13'), isbn10: identifier('ISBN_10'), categories: info.categories,
  })
  if (!match || (match.isbn13 && match.isbn10 && isbn(match.isbn10) !== isbn(match.isbn13))) return
  const coverImage = ['extraLarge', 'large', 'medium', 'small', 'thumbnail', 'smallThumbnail']
    .map(key => providerImage('GoogleBooks', info.imageLinks?.[key], id)).find(Boolean)
  return { ...match, ...providerRating('googleBooksRating', id, info.averageRating, info.ratingsCount), googleId: id, ...(coverImage && { coverImage }) }
}

export function googleLookup(terms, volume) {
  if (volume) check(typeof volume === 'string' && /^[\w-]{1,80}$/.test(volume))
  const url = new URL('https://www.googleapis.com/books/v1/volumes' + (volume ? '/' + volume : ''))
  if (!volume) {
    const quote = value => '"' + value.replace(/["\\]/g, ' ') + '"'
    const query = terms.isbn ? 'isbn:' + terms.isbn
      : 'intitle:' + quote(terms.query) + (terms.author ? ' inauthor:' + quote(terms.author) : '')
    url.searchParams.set('q', query)
    url.searchParams.set('printType', 'books')
    url.searchParams.set('maxResults', '10')
  }
  return { url, parse(data) {
    if (!volume && data?.totalItems === 0) return []
    check(volume ? data?.id === volume : Array.isArray(data?.items), 502)
    return (volume ? [data] : data.items.slice(0, 10)).map(googleVolume).filter(Boolean)
  } }
}
