import { check, integer } from './common.mjs'
import { stream } from './media.mjs'

export async function pagedBook(req, res, client, catalog, bookId, fileId, version, page) {
  const [{ book, file }] = await catalog.byFiles(client, [fileId])
  check(book.id === bookId && ['PDF', 'CBX'].includes(file.kind) && !file.folder, 404)
  check(book.files.filter((item) => item.kind === file.kind).length === 1, 409, 'Select a distinct edition')
  const kind = file.kind
  const query = '?bookType=' + kind
  if (!version) {
    if (file.comic && (client.ingest || client.apiKey)) {
      const { issues } = await client.get('cbx/' + bookId + '/issues')
      return { kind, version: file.version, ...file.comic, issues }
    }
    let count = null
    if (kind === 'CBX') {
      const pages = await client.get('cbx/' + bookId + '/pages' + query)
      check(Array.isArray(pages) && pages.length > 0 && pages.length <= 20000, 422)
      check(pages.every((number, index) => number === index + 1), 422)
      count = pages.length
    }
    return { kind, version: file.version, count }
  }
  check(version === file.version, 412, 'This edition has changed')
  if (kind === 'PDF') {
    check(page === 'document', 404)
    return stream(req, res, client, 'books/' + bookId + '/content' + query)
  }
  return stream(req, res, client, 'media/book/' + bookId + '/cbx/pages/' + integer(+page, 1, 20000) + query)
}
