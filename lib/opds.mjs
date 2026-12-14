import { check, integer } from './common.mjs'
import { mediaTypes, stream } from './media.mjs'

const root = '/api/v1/opds'
const atom = 'application/atom+xml; profile=opds-catalog; kind=acquisition'
const mime = { ...mediaTypes, kepub: mediaTypes.epub }
const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }
const xml = (value) => String(value ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f￾￿]/g, '').replace(/[&<>"']/g, (char) => escapes[char])
const link = (rel, href, type) => '<link rel="' + xml(rel) + '" href="' + xml(href) + '" type="' + xml(type) + '"/>'

export function opds(catalog, deviceKeys, origin) {
  const base = origin ? new URL(origin) : null
  const href = (path) => base ? new URL(path, base).href : path
  const date = (value) => Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : '1970-01-01T00:00:00Z'

  function available(book) {
    return book.files.filter((file) => Object.hasOwn(mime, file.format) && !file.folder &&
      book.files.filter((other) => other.kind === file.kind).length === 1)
  }

  function entry(book) {
    const files = available(book)
    if (!files.length) return ''
    const path = root + '/books/' + book.id
    return '<entry><id>urn:enve:book:' + book.id + '</id><title>' + xml(book.title) + '</title>' +
      '<updated>' + date(book.addedAt) + '</updated>' +
      book.authors.map((author) => '<author><name>' + xml(author) + '</name></author>').join('') +
      link('http://opds-spec.org/image', href(path + '/cover'), 'image/jpeg') +
      files.map((file) => link('http://opds-spec.org/acquisition', href(path + '/files/' + file.id), mime[file.format])).join('') +
      '</entry>'
  }

  return async (req, res, pathname, query) => {
    if (pathname !== root && !pathname.startsWith(root + '/')) return false
    check(req.method === 'GET' || req.method === 'HEAD', 405)
    const client = deviceKeys.authenticate(req, res)
    const account = await client.get('users/me')
    const permissions = account.permissions ?? {}
    check(account.id === client.user && (permissions.admin || permissions.canAccessOpds), 403)
    if (pathname === root + '/search.opds') {
      const type = 'application/opensearchdescription+xml'
      const template = xml(href(root) + '?q={searchTerms}')
      const description = '<?xml version="1.0" encoding="UTF-8"?>' +
        '<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">' +
        '<ShortName>Enve Library</ShortName><Description>Search this library</Description>' +
        '<Url type="' + xml(atom) + '" template="' + template + '"/></OpenSearchDescription>'
      res.setHeader('Content-Type', type + '; charset=utf-8')
      res.end(req.method === 'HEAD' ? undefined : description)
      return true
    }
    const resource = /^\/api\/v1\/opds\/books\/(\d+)\/(cover|files\/(\d+))$/.exec(pathname)
    if (resource) {
      const bookId = integer(+resource[1])
      if (resource[2] === 'cover') {
        await catalog.detail(client, bookId)
        await stream(req, res, client, 'media/book/' + bookId + '/cover')
        return true
      }
      check(permissions.admin || permissions.canDownload, 403, 'Download permission required')
      const [{ book, file }] = await catalog.byFiles(client, [integer(+resource[3])])
      check(book.id === bookId && available(book).some((item) => item.id === file.id), 404)
      const from = file.kind === 'AUDIOBOOK' ? 'audiobooks/' + book.id + '/stream' : 'books/' + book.id + '/content'
      await stream(req, res, client, from + '?bookType=' + encodeURIComponent(file.kind), file.filename)
      return true
    }
    check(pathname === root, 404)
    const page = integer(Number(query.get('page') ?? 0), 0, 20000)
    const search = (query.get('q') ?? '').trim()
    check(search.length <= 200)
    const size = 50
    const books = await catalog.page(client, { query: search, pagination: { page, size } })
    const pageLink = (name, index) => {
      const params = new URLSearchParams({ page: index })
      if (search) params.set('q', search)
      return link(name, href(root + '?' + params), atom)
    }
    const data = '<?xml version="1.0" encoding="UTF-8"?>' +
      '<feed xmlns="http://www.w3.org/2005/Atom"><id>urn:enve:catalog</id>' +
      '<title>Enve Library</title><updated>' + new Date().toISOString() + '</updated>' +
      link('search', href(root + '/search.opds'), 'application/opensearchdescription+xml') +
      pageLink('self', page) + (page > 0 ? pageLink('previous', page - 1) : '') +
      ((page + 1) * size < books.total && page < 20000 ? pageLink('next', page + 1) : '') +
      books.items.map(entry).join('') + '</feed>'
    res.setHeader('Content-Type', atom + '; charset=utf-8')
    res.end(req.method === 'HEAD' ? undefined : data)
    return true
  }
}
