import { check, integer } from './common.mjs'
import { stream } from './media.mjs'
import { partialDigest } from './koreader.mjs'
import { catalogFields } from './catalog.mjs'

const size = 24
const maxThumbnail = 1024 * 1024
const orders = new Set(['title', 'authorName', 'seriesName', 'seriesNumber', 'addedOn', 'publishedDate'])
const formats = new Set(['epub', 'kepub', 'pdf', 'cbz', 'cbr', 'djvu', 'fb2', 'mobi', 'azw', 'azw3', 'txt'])
const readable = file => !file.folder && file.kind !== 'AUDIOBOOK' && formats.has(file.format)
const unique = (book, file) => book.files.filter(item => item.kind === file.kind).length === 1

export function koreaderCatalog(db, books, smart, reader, ko) {
  const grant = db.prepare(`SELECT 1 FROM koreader_catalog c JOIN device_keys k ON k.id=c.device
    WHERE k.id=? AND k.user=? AND k.kind='koreader' AND k.expires>?`)

  function access(client, account) {
    const authorize = () => check(grant.get(client.syncKey, client.user, Date.now()), 403, 'Use a catalog key')
    authorize()
    const canDownload = !!(account.permissions?.admin || account.permissions?.canDownload)
    function describe(book, detail = false) {
      const files = book.files.filter(readable)
      const positions = files.map(file => reader.textPosition(client.user, file)).filter(p => p.updatedAt)
      positions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      return {
        id: book.id, title: book.title, authors: book.authors, series: book.seriesName || undefined,
        seriesIndex: book.seriesIndex ?? undefined,
        status: book.readStatus?.status,
        ...(detail && {
          genres: book.genres, library: book.libraryName, year: book.publishedYear,
          publisher: book.publisher, pages: book.pageCount,
        }),
        progress: positions[0]?.percentage ?? 0,
        description: detail ? book.description?.slice(0, 20000) : undefined,
        files: files.map(file => ({
          id: file.id, filename: file.filename, format: file.format, version: file.version,
          downloadable: canDownload && unique(book, file),
        })),
      }
    }

    async function discover(body, page) {
      check(canDownload, 403)
      const { files } = body
      check(Array.isArray(files) && files.length > 0 && files.length <= 1024)
      const signatures = new Map()
      const sizes = new Set()
      const buckets = new Set()
      for (const file of files) {
        check(typeof file?.document === 'string' && /^[a-f0-9]{32}$/.test(file.document))
        check(!signatures.has(file.document))
        const bytes = integer(file.bytes)
        signatures.set(file.document, bytes)
        sizes.add(bytes)
        buckets.add(Math.floor(bytes / 1024))
      }
      const offset = integer(body.offset ?? 0, 0, 10000)
      const { total, items } = await books.page(client, {
        pagination: { page, size: 100 }, sort: [{ field: 'title', dir: 'asc' }],
      })
      const candidates = []
      for (const book of items) {
        for (const file of book.files) {
          if (readable(file) && unique(book, file) && (file.sizeKiB == null || buckets.has(file.sizeKiB)))
            candidates.push({ book, file })
        }
      }
      const matches = []
      let skipped = 0
      const end = Math.min(candidates.length, offset + 4)
      for (const { book, file } of candidates.slice(offset, end)) {
        let match
        try {
          const path = 'books/' + book.id + '/content?bookType=' + encodeURIComponent(file.kind)
          match = await partialDigest(client, path, sizes, authorize)
        } catch (error) {
          if (![404, 416, 422].includes(error.status)) throw error
          skipped++
          continue
        }
        if (match && signatures.get(match.document) === match.bytes) matches.push({ ...match, book, file })
      }
      const results = []
      if (matches.length) {
        const visible = await books.batch(client, [...new Set(matches.map(({ book }) => book.id))])
        for (const { document, bytes, book, file } of matches) {
          const latest = visible.get(book.id)
          if (!latest?.files.some(f => f.version === file.version && f.id === file.id && unique(latest, f))) continue
          const item = describe(latest)
          item.files = item.files.filter(f => f.id === file.id)
          if (item.files.length) results.push({ document, bytes, book: item })
        }
      }
      authorize()
      const more = end < candidates.length
      const next = more ? { page, offset: end } : (page + 1) * 100 < total ? { page: page + 1, offset: 0 } : undefined
      return { items: results, total, processed: Math.min(total, page * 100 + (more ? 0 : items.length)), next, skipped }
    }

    async function query(body) {
      check(body && typeof body === 'object')
      const { section, id, library, collection, format, q } = body
      const page = integer(body.page ?? 0, 0, 40000)
      const next = total => (page + 1) * size < total ? page + 1 : undefined
      if (section === 'discover') return discover(body, page)
      if (section === 'link') {
        if (body.bytes != null) {
          check(body.method === 'binary')
          integer(body.bytes)
        }
        check(canDownload, 403)
        check(/^[a-f0-9]{32}$/.test(body.document) && /^[a-f0-9]{64}$/.test(body.version))
        return ko.link(client, integer(id), integer(body.fileId), { method: body.method },
          { version: body.version, document: body.document, authorize, bytes: body.bytes })
      }
      if (section === 'book') {
        const item = describe(await books.detail(client, integer(id)), true)
        check(item.files.length, 404)
        return item
      }
      if (section === 'facets') {
        const result = await books.values(client, body.field, { search: q, page })
        return {
          items: result.items.map(({ name, bookCount }) => ({ name, id: name, bookCount })),
          next: result.hasMore ? page + 1 : undefined,
        }
      }
      if (['libraries', 'collections', 'smart'].includes(section)) {
        const rows = section === 'smart' ? smart.list(client) : await client.get(section === 'libraries' ? 'libraries' : 'shelves')
        const items = rows.slice(page * size, (page + 1) * size).map(({ id, name }) => ({ id, name }))
        return { items, next: next(rows.length) }
      }
      if (section === 'continue') {
        const recent = await reader.recent(client)
        const ids = recent.books.filter(row => row.positions?.length).map(row => row.bookId)
        const available = await books.batch(client, ids)
        const items = ids.filter(id => available.has(id)).map(id => describe(available.get(id)))
          .filter(item => item.files.length && item.progress > 0 && item.progress < 100)
        return { items }
      }
      check(['title', 'recent'].includes(section))
      check([library, collection, body.smart, format, body.field].filter(v => v != null).length <= 1)
      if (body.field != null) {
        check((catalogFields.includes(body.field) || body.field === 'tag') && typeof body.value === 'string' && body.value.trim())
      }
      if (format != null) check(['EPUB', 'PDF', 'CBX'].includes(format))
      if (library != null) integer(library)
      if (collection != null) {
        integer(collection)
        check((await client.get('shelves')).some(row => row.id === collection), 404)
      }
      const order = body.order ?? (section === 'recent' ? 'addedOn' : body.field === 'series' ? 'seriesNumber' : 'title')
      check(orders.has(order))
      const filters = {
        query: q, format, shelf: collection, pagination: { page, size },
        sort: [{ field: order, dir: ['addedOn', 'publishedDate'].includes(order) ? 'desc' : 'asc' }],
      }
      if (body.field === 'tag') filters.tag = body.value
      else if (body.field) filters.facets = { [body.field]: body.value }
      const result = body.smart == null ? await books.page(client, filters, library)
        : await smart.page(client, integer(body.smart), filters)
      return { items: result.items.map(book => describe(book)).filter(item => item.files.length), next: next(result.total) }
    }

    async function cover(res, id) {
      const book = await books.detail(client, integer(id))
      check(book.files.some(readable), 404)
      const sources = ['thumbnail']
      if (book.files.some(file => file.kind === 'AUDIOBOOK')) sources.push('audiobook-thumbnail')
      for (const source of sources) {
        authorize()
        const response = await client.request('media/book/' + id + '/' + source)
        if (response.status !== 200 || Number(response.headers.get('content-length')) > maxThumbnail) {
          await response.body?.cancel()
          if (response.status === 404) continue
          check(false, [401, 403].includes(response.status) ? response.status : 502)
        }
        const chunks = []
        let length = 0
        for await (const chunk of response.body) {
          length += chunk.length
          check(length <= maxThumbnail, 502)
          chunks.push(chunk)
        }
        const bytes = Buffer.concat(chunks)
        const head = bytes.toString('latin1', 0, 12)
        const mime = head.startsWith('\xff\xd8\xff') ? 'image/jpeg'
          : head.startsWith('\x89PNG\r\n\x1a\n') ? 'image/png'
          : head.startsWith('RIFF') && head.endsWith('WEBP') ? 'image/webp' : null
        check(mime, 502)
        authorize()
        res.writeHead(200, { 'Content-Type': mime, 'Content-Length': length, 'Cache-Control': 'private, no-store' })
        res.end(bytes)
        return
      }
      check(false, 404)
    }

    async function download(req, res, id, fileId, version) {
      check(canDownload, 403)
      const book = await books.detail(client, integer(id))
      const file = book.files.find(item => item.id === fileId && readable(item))
      check(file, 404)
      check(file.version === version, 412)
      check(unique(book, file), 409)
      authorize()
      return stream(req, res, client, 'books/' + book.id + '/content?bookType=' + encodeURIComponent(file.kind), file.filename)
    }
    return { query, download, cover }
  }
  return access
}
