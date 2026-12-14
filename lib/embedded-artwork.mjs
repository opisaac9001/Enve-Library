import { SaxesParser } from 'saxes'
import { check } from './common.mjs'
import { comicDirectory, imageType, maxComicPage } from './local-comic.mjs'

const ambiguous = 'The cover is ambiguous. Keep the catalog image or correct the source file first.'
const unsupported = 'This cover cannot be replaced safely. Use a static JPEG, PNG or WebP cover.'
const preview = bytes => 'data:image/jpeg;base64,' + bytes.toString('base64')

function scan(xml, open, close) {
  const parser = new SaxesParser()
  const stack = []
  let nodes = 0, dimensions = []
  parser.on('doctype', () => check(false, 422, ambiguous))
  parser.on('attribute', ({ name }) => {
    if (!/^Image(Width|Height|Size)$/i.test(name)) return
    const end = parser.position
    const quote = xml.lastIndexOf(xml[end - 1], end - 2)
    dimensions.push([xml.lastIndexOf(name, quote), end])
  })
  parser.on('opentag', node => {
    check(stack.length < 64 && ++nodes <= 100000, 422, ambiguous)
    const tag = node.name.split(':').at(-1).toLowerCase()
    open(tag, node.attributes, stack, dimensions)
    dimensions = []
    stack.push(tag)
  })
  parser.on('closetag', node => {
    const tag = stack.pop()
    if (close && stack.length === 1 && ['metadata', 'manifest'].includes(tag)) {
      check(!node.isSelfClosing, 422, ambiguous)
      close(tag, node.name.slice(0, node.name.lastIndexOf(':') + 1), xml.lastIndexOf('<', parser.position - 1))
    }
  })
  parser.write(xml).close()
}

function epubTarget(original, info, entries) {
  const xml = new TextDecoder('utf8', { fatal: true }).decode(original)
  const ids = new Set(), ends = new Map(), covers = new Set()
  let version, guide = false, items = 0
  scan(xml, (tag, attrs, stack) => {
    if (!stack.length) version = attrs.version
    if (attrs.id) {
      check(!ids.has(attrs.id), 422, ambiguous)
      ids.add(attrs.id)
    }
    if (tag === 'item' && stack.at(-1) === 'manifest') {
      items++
      if (attrs.properties?.split(/\s+/).includes('cover-image')) covers.add(attrs.id)
    }
    if (tag === 'meta' && attrs.name?.toLowerCase() === 'cover') covers.add(attrs.content)
    if (tag === 'reference' && attrs.type?.toLowerCase() === 'cover') guide = true
  }, (tag, prefix, position) => {
    check(!ends.has(tag), 422, ambiguous)
    ends.set(tag, { prefix, position })
  })
  check(items === info.manifest.length && ends.size === 2, 422, ambiguous)
  if (info.coverPath || covers.size) {
    const item = info.manifest.find(entry => entry.href === info.coverPath)
    check(item && covers.size === 1 && covers.has(item.id), 422, ambiguous)
    return { name: item.href, type: item.mediaType }
  }
  check(!guide && /^[23]\.\d+$/.test(version), 422, ambiguous)
  const paths = new Set([...entries.keys()].map(path => path.toLowerCase()))
  let id = 'enve-cover'
  for (let i = 1; ids.has(id) || paths.has((info.rootPath + id + '.jpg').toLowerCase()); i++) id = 'enve-cover-' + i
  const manifest = ends.get('manifest'), metadata = ends.get('metadata')
  const property = version.startsWith('3.') ? ' properties="cover-image"' : ''
  const item = '<' + manifest.prefix + 'item id="' + id + '" href="' + id + '.jpg" media-type="image/jpeg"' + property + '/>'
  const meta = '<' + metadata.prefix + 'meta name="cover" content="' + id + '"/>'
  check(metadata.position < manifest.position, 422, ambiguous)
  const document = Buffer.from(xml.slice(0, metadata.position) + meta +
    xml.slice(metadata.position, manifest.position) + item + xml.slice(manifest.position))
  return { name: info.rootPath + id + '.jpg', type: 'image/jpeg', document, added: true }
}

async function comicTarget(original, info, entries) {
  const { pages } = await comicDirectory(entries.values())
  const page = info.coverPage
  let declared = false, seen = false, document
  if (original) {
    const xml = new TextDecoder('utf8', { fatal: true }).decode(original)
    const remove = []
    scan(xml, (tag, attrs, stack, dimensions) => {
      if (tag !== 'page') return
      const front = attrs.Type?.toLowerCase().includes('frontcover')
      const index = /^\d+$/.test(attrs.Image) ? Number(attrs.Image) : -1
      if (front) {
        check(!declared && attrs.Type === 'FrontCover' && index === page - 1 && stack.at(-1) === 'pages', 422, ambiguous)
        declared = true
      }
      if (index !== page - 1) return
      check(!seen && !/^(true|1)$/i.test(attrs.DoublePage), 422, ambiguous)
      seen = true
      remove.push(...dimensions)
    })
    if (remove.length) {
      let next = xml
      for (const [start, end] of remove.reverse()) next = next.slice(0, start) + next.slice(end)
      document = Buffer.from(next)
    }
  }
  return { name: pages[page - 1].fileName, page, fallback: !declared, document }
}

export async function archiveArtwork({ entries, original, read }, format, info, jpeg, encoder, signal) {
  const target = format === 'epub' ? epubTarget(original, info, entries) : await comicTarget(original, info, entries)
  const { name, page, fallback, added } = target
  const entry = entries.get(name)
  let previous
  if (!added) {
    check(entry?.uncompressedSize <= maxComicPage, 422, unsupported)
    previous = await read(entry)
    const type = imageType(previous)
    const ext = name.split('.').at(-1).toLowerCase()
    check((!target.type || target.type === type) && type === 'image/' + (ext === 'jpg' ? 'jpeg' : ext), 422, unsupported)
    check(type !== 'image/gif' && !(type === 'image/png' && previous.includes('acTL')) &&
      !(type === 'image/webp' && previous.includes('ANIM')), 422, unsupported)
    target.type = type
  }
  const bytes = await encoder.archiveImage(jpeg, target.type, signal)
  signal.throwIfAborted()
  check(bytes && imageType(bytes) === target.type, 422, 'This server cannot encode the cover in its original format.')
  if (previous?.equals(bytes)) return {}
  const before = previous && await encoder.comicCover(previous, signal, 420)
  const after = await encoder.comicCover(bytes, signal, 420)
  signal.throwIfAborted()
  check((!previous || before) && after, 422, 'The artwork could not be previewed. The file cover will stay unchanged.')
  const change = { key: 'cover', label: 'Cover art', before: added ? 'No declared cover' : page ? 'Page ' + page : 'Embedded cover',
    after: 'Catalog cover', beforeImage: before && preview(before), afterImage: preview(after), page, fallback, added }
  return { change, replacement: { name, bytes, added, document: target.document } }
}
