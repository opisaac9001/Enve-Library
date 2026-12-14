import { createHash } from 'node:crypto'
import { SaxesParser } from 'saxes'
import { check } from './common.mjs'

const invalid = 'This FictionBook could not be read'
const complex = 'This FictionBook is too complex'
const maxXmlNodes = 2_000_000
const maxXmlDepth = 128
const maxFiles = 4000
const maxImages = 4000
const maxTocNodes = 5000
const maxTocDepth = 16
const splitDepth = 3
const splitChars = 256 * 1024
const entities = { nbsp: ' ', shy: '­', ndash: '–', mdash: '—', laquo: '«', raquo: '»', hellip: '…', copy: '©' }
const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
const inlineNames = new Set(['strong', 'emphasis', 'style', 'a', 'strikethrough', 'sub', 'sup', 'code'])
const inlineTags = new Map([['strong', 'strong'], ['emphasis', 'em'], ['strikethrough', 's'], ['sub', 'sub'], ['sup', 'sup'], ['code', 'code']])
const paragraphs = new Map([['p', ''], ['subtitle', 'subtitle'], ['v', 'v'], ['text-author', 'text-author'], ['date', 'date']])
const wrappers = new Map([['poem', 'div'], ['stanza', 'div'], ['annotation', 'div'], ['section', 'div'], ['cite', 'blockquote'], ['epigraph', 'blockquote']])

const css = `body{margin:0 4%;line-height:1.5}
h1,h2,h3,h4,h5,h6{text-align:center;break-after:avoid;page-break-after:avoid}
p{margin:0;text-indent:1.5em}
.title,.subtitle,.date,.v,.note-title,.backlink{text-indent:0}
.title,.subtitle{text-align:center;font-weight:bold;margin:1em 0}
.text-author{text-indent:0;text-align:right;font-style:italic}
.empty-line{height:1em}
.epigraph{margin:1em 0 1em 30%;font-style:italic}
.cite{margin:1em 5%}
.poem{margin:1em 10%}
.stanza{margin:.75em 0}
.image,.cover{text-align:center;margin:1em 0}
img{max-width:100%;height:auto}
.cover img{max-height:95vh}
table{border-collapse:collapse;margin:1em auto}
td,th{border:1px solid;padding:.2em .4em}
aside{margin:1em 0}
`

const isElement = (node) => typeof node === 'object'
const localName = (name) => name.slice(name.indexOf(':') + 1)
const children = (node, name) => node?.children.filter((item) => isElement(item) && item.name === name) ?? []
const child = (node, name) => node?.children.find((item) => isElement(item) && item.name === name)
const esc = (value) => String(value).replace(/\0/g, '').replace(/[&<>"]/g, (c) => escapes[c])
const pad = (value) => String(value).padStart(4, '0')

function attr(node, name) {
  if (!node) return undefined
  if (Object.hasOwn(node.attributes, name)) return node.attributes[name]
  const key = Object.keys(node.attributes).find((candidate) => localName(candidate) === name)
  return key && node.attributes[key]
}

function textOf(node) {
  let text = ''
  const pending = node ? [node] : []
  while (pending.length) {
    const next = pending.pop()
    if (typeof next === 'string') text += next
    else for (let i = next.children.length - 1; i >= 0; i--) pending.push(next.children[i])
  }
  return text
}

function clean(value, max = 1000) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) || undefined : undefined
}

function decode(bytes) {
  let label = 'utf-8'
  if (bytes[0] === 0xff && bytes[1] === 0xfe) label = 'utf-16le'
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) label = 'utf-16be'
  else if (bytes[0] === 0x3c && bytes[1] === 0) label = 'utf-16le'
  else if (bytes[0] === 0 && bytes[1] === 0x3c) label = 'utf-16be'
  else if (!(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)) {
    const head = bytes.subarray(0, 256).toString('latin1')
    const declared = /^\s*<\?xml\s[^>]*?encoding\s*=\s*["']([\w.:-]{1,40})["']/.exec(head)?.[1]
    // An ASCII-compatible prolog cannot really be UTF-16, whatever it claims.
    if (declared && !/^utf-?16/i.test(declared)) label = declared
  }
  let decoder
  try {
    decoder = new TextDecoder(label, { fatal: true })
  } catch {
    check(false, 422, 'This FictionBook uses an unsupported text encoding')
  }
  try {
    return decoder.decode(bytes)
  } catch {
    check(false, 422, 'This FictionBook text does not match its declared encoding')
  }
}

function parse(text) {
  const parser = new SaxesParser()
  Object.assign(parser.ENTITIES, entities)
  const root = { name: '', attributes: {}, children: [] }
  const stack = [root]
  let nodes = 0
  const append = (value) => {
    if (stack.length < 2) return
    check(++nodes <= maxXmlNodes, 422, complex)
    stack.at(-1).children.push(value)
  }
  parser.on('doctype', (doctype) => check(!doctype.includes('['), 422, 'FictionBook DTD subsets are unsupported'))
  parser.on('opentag', ({ name, attributes }) => {
    check(stack.length <= maxXmlDepth && ++nodes <= maxXmlNodes, 422, complex)
    const element = { name: localName(name), attributes, children: [] }
    stack.at(-1).children.push(element)
    stack.push(element)
  })
  parser.on('closetag', () => stack.pop())
  parser.on('text', append)
  parser.on('cdata', append)
  try {
    parser.write(text.replace(/^﻿?\s*<\?xml[^>]*\?>/, '')).close()
  } catch (error) {
    if (error.status) throw error
    check(false, 422, invalid)
  }
  return root.children.find(isElement)
}

function sniff(data) {
  if (data.length < 12) return null
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return { type: 'image/jpeg', ext: 'jpg' }
  if (data.readUInt32BE(0) === 0x89504e47 && data.readUInt32BE(4) === 0x0d0a1a0a) return { type: 'image/png', ext: 'png' }
  const head = data.toString('latin1', 0, 12)
  if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return { type: 'image/gif', ext: 'gif' }
  if (head.startsWith('RIFF') && head.endsWith('WEBP')) return { type: 'image/webp', ext: 'webp' }
  return null
}

function person(node) {
  const part = (name) => clean(textOf(child(node, name)), 200)
  const [first, middle, last] = ['first-name', 'middle-name', 'last-name'].map(part)
  const name = clean([first, middle, last].filter(Boolean).join(' '), 500) ?? part('nickname')
  const given = [first, middle].filter(Boolean).join(' ')
  return name && { name, fileAs: last && (given ? `${last}, ${given}` : last) }
}

function readMetadata(description, bytes) {
  const info = child(description, 'title-info')
  const publish = child(description, 'publish-info')
  const document = child(description, 'document-info')
  const text = (node, max) => clean(textOf(node), max)
  const lang = text(child(info, 'lang'), 35)
  const sequence = [...children(info, 'sequence'), ...children(publish, 'sequence')].find((node) => clean(attr(node, 'name')))
  const number = attr(sequence, 'number')?.trim()
  const date = [text(child(publish, 'year'), 20), attr(child(info, 'date'), 'value'), text(child(info, 'date'), 20)]
    .find((value) => /^\d{4}(?:-\d\d){0,2}$/.test(value ?? ''))
  const isbn = text(child(publish, 'isbn'), 40)?.replace(/[^0-9Xx]/g, '').toUpperCase()
  const modified = attr(child(document, 'date'), 'value')?.trim()
  const keywords = textOf(child(info, 'keywords')).split(/[,;]/).map((value) => clean(value, 200))
  const hash = createHash('sha256').update(bytes).digest('hex')
  return {
    title: text(child(info, 'book-title')) ?? text(child(publish, 'book-name')) ?? 'Untitled',
    authors: children(info, 'author').map(person).filter(Boolean).slice(0, 50),
    translators: children(info, 'translator').map(person).filter(Boolean).slice(0, 50),
    lang: /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(lang ?? '') ? lang : 'und',
    subjects: [...new Set([...children(info, 'genre').map((node) => text(node, 200)), ...keywords].filter(Boolean))].slice(0, 100),
    description: child(info, 'annotation')?.children.map((item) => clean(textOf(item), 65536)).filter(Boolean)
      .join('\n\n').slice(0, 65536) || undefined,
    publisher: text(child(publish, 'publisher'), 500),
    date,
    isbn: isbn && /^(?:\d{9}[\dX]|\d{13})$/.test(isbn) ? isbn : undefined,
    series: sequence && {
      name: clean(attr(sequence, 'name'), 500),
      number: /^\d{1,6}(?:\.\d{1,3})?$/.test(number ?? '') ? String(Number(number)) : undefined,
    },
    identifier: text(child(document, 'id'), 200) ??
      `urn:uuid:${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-${(8 | (parseInt(hash[16], 16) & 3)).toString(16)}${hash.slice(17, 20)}-${hash.slice(20, 32)}`,
    modified: /^\d{4}-\d\d-\d\d$/.test(modified ?? '') && Number.isFinite(Date.parse(modified)) ? `${modified}T00:00:00Z` : '2000-01-01T00:00:00Z',
    cover: attr(child(child(info, 'coverpage'), 'image'), 'href'),
  }
}

function convert(root, bodies, meta) {
  const binaries = new Map()
  for (const node of children(root, 'binary')) {
    const id = attr(node, 'id')
    if (id && !binaries.has(id)) binaries.set(id, node)
  }

  // Source IDs are arbitrary strings; map them to safe unique XHTML IDs. Leaf sections of later bodies are notes.
  const ids = new Map()
  const notes = new Set()
  bodies.forEach((body, index) => {
    const pending = [body]
    while (pending.length) {
      const node = pending.pop()
      const raw = attr(node, 'id')
      if (raw && raw.length <= 256 && !ids.has(raw)) {
        ids.set(raw, `f${ids.size + 1}`)
        if (index && node.name === 'section' && !child(node, 'section')) notes.add(ids.get(raw))
      }
      for (let i = node.children.length - 1; i >= 0; i--) if (isElement(node.children[i])) pending.push(node.children[i])
    }
  })

  const files = []
  const idFile = new Map()
  const links = []
  const backlinks = new Map()
  const images = new Map()
  const imageList = []
  const toc = []
  let cur
  let generated = 0
  let refs = 0
  let tocNodes = 0

  const emit = (value) => {
    cur.parts.push(value)
    cur.size += value.length
  }
  const startFile = () => {
    if (cur && (cur.size === 0 || files.length >= maxFiles)) return
    cur = { name: `c${pad(files.length + 1)}.xhtml`, parts: [], size: 0 }
    files.push(cur)
  }
  const split = () => {
    if (cur.size > splitChars) startFile()
  }

  function anchor(node) {
    const safe = ids.get(attr(node, 'id'))
    if (!safe || idFile.has(safe)) return null
    idFile.set(safe, cur.name)
    return safe
  }
  const idAttr = (node) => {
    const safe = anchor(node)
    return safe ? ` id="${safe}"` : ''
  }

  function image(href) {
    const key = typeof href === 'string' && href.startsWith('#') ? href.slice(1) : null
    if (!key) return null
    if (images.has(key)) return images.get(key)
    let found = null
    const node = binaries.get(key)
    if (node && imageList.length < maxImages) {
      const data = Buffer.from(textOf(node), 'base64')
      const kind = sniff(data)
      if (kind) {
        const n = imageList.length + 1
        found = { id: `img${n}`, href: `img/${pad(n)}.${kind.ext}`, type: kind.type, data }
        imageList.push(found)
      }
    }
    images.set(key, found)
    return found
  }

  function imageTag(node) {
    const found = image(attr(node, 'href'))
    return found ? `<img src="${found.href}" alt="${esc(clean(attr(node, 'alt') ?? attr(node, 'title'), 500) ?? '')}"/>` : ''
  }

  function link(node) {
    const href = attr(node, 'href')
    const body = inline(node, true)
    if (href?.startsWith('#')) {
      const target = ids.get(href.slice(1))
      if (!target) return body
      let ref = null
      if (notes.has(target)) {
        ref = `r${++refs}`
        if (!backlinks.has(target)) backlinks.set(target, { file: cur.name, ref })
      }
      links.push({ target, ref })
      return `\0A${links.length - 1}\0${body}</a>`
    }
    if (typeof href === 'string' && href.length <= 2048 && /^(?:https?:\/\/|mailto:)/i.test(href)) return `<a href="${esc(href)}">${body}</a>`
    return body
  }

  function inline(node, inLink = false) {
    let out = ''
    for (const item of node.children) {
      if (typeof item === 'string') out += esc(item)
      else if (item.name === 'a' && !inLink) out += link(item)
      else if (item.name === 'image') out += imageTag(item)
      else if (inlineTags.has(item.name)) {
        const tag = inlineTags.get(item.name)
        out += `<${tag}${idAttr(item)}>${inline(item, inLink)}</${tag}>`
      } else out += inline(item, inLink)
    }
    return out
  }

  function lines(node) {
    const out = []
    for (const item of node.children) {
      if (typeof item === 'string') {
        if (item.trim()) out.push(esc(item.trim()))
      } else out.push(item.name === 'empty-line' ? '' : inline(item))
    }
    return out.join('<br/>')
  }

  const titleText = (node) => clean(node.children.map(textOf).join(' '), 500)

  function table(node) {
    const span = (cell, name) => {
      const value = attr(cell, name)?.trim()
      return /^[1-9]\d{0,2}$/.test(value ?? '') ? ` ${name}="${value}"` : ''
    }
    emit(`<table${idAttr(node)}>`)
    for (const row of children(node, 'tr')) {
      const cells = row.children.filter((cell) => isElement(cell) && (cell.name === 'td' || cell.name === 'th'))
        .map((cell) => `<${cell.name}${span(cell, 'colspan')}${span(cell, 'rowspan')}>${inline(cell)}</${cell.name}>`)
      if (cells.length) emit(`<tr>${cells.join('')}</tr>`)
    }
    emit('</table>')
  }

  function block(node) {
    const { name } = node
    if (paragraphs.has(name)) {
      const style = paragraphs.get(name)
      emit(`<p${style ? ` class="${style}"` : ''}${idAttr(node)}>${inline(node)}</p>`)
    } else if (name === 'empty-line') emit('<div class="empty-line"></div>')
    else if (name === 'image') {
      const tag = imageTag(node)
      if (tag) emit(`<div class="image"${idAttr(node)}>${tag}</div>`)
    } else if (name === 'title') emit(`<div class="title"${idAttr(node)}>${lines(node)}</div>`)
    else if (name === 'table') table(node)
    else if (wrappers.has(name)) {
      const tag = wrappers.get(name)
      emit(`<${tag} class="${name}"${idAttr(node)}>`)
      blocks(node)
      emit(`</${tag}>`)
    } else blocks(node)
  }

  function blocks(node, { skip, section, splitting } = {}) {
    let run = ''
    const flush = () => {
      if (run.trim()) emit(`<p>${run}</p>`)
      run = ''
    }
    for (const item of node.children) {
      if (typeof item === 'string') run += esc(item)
      else if (item.name === skip) continue
      else if (inlineNames.has(item.name)) run += inline({ children: [item] })
      else {
        flush()
        if (item.name === 'section' && section) section(item)
        else block(item)
        if (splitting) split()
      }
    }
    flush()
  }

  function heading(node, title, depth) {
    const level = Math.min(depth, 6)
    const sid = anchor(node) ?? `s${++generated}`
    emit(`<h${level} id="${sid}">${lines(title)}</h${level}>`)
    return sid
  }

  function addToc(list, label, href) {
    if (!label || tocNodes >= maxTocNodes) return null
    tocNodes++
    const entry = { label, href, children: [] }
    list.push(entry)
    return entry
  }

  function section(node, depth, list, tocDepth) {
    if (depth <= splitDepth) startFile()
    const fresh = cur.size === 0
    const title = child(node, 'title')
    let entries = list
    if (title) {
      const sid = heading(node, title, depth)
      const entry = tocDepth < maxTocDepth && addToc(list, titleText(title), fresh ? cur.name : `${cur.name}#${sid}`)
      if (entry) {
        entries = entry.children
        tocDepth++
      }
    } else {
      const id = idAttr(node)
      if (id) emit(`<div${id}></div>`)
    }
    blocks(node, { skip: 'title', section: (item) => section(item, depth + 1, entries, tocDepth), splitting: true })
  }

  function noteSection(node, depth) {
    const safe = ids.get(attr(node, 'id'))
    const title = child(node, 'title')
    if (safe && notes.has(safe) && !idFile.has(safe)) {
      idFile.set(safe, cur.name)
      emit(`<aside epub:type="footnote" role="doc-footnote" id="${safe}">`)
      if (title) emit(`<p class="note-title"><strong>${lines(title)}</strong></p>`)
      blocks(node, { skip: 'title' })
      emit(`\0B${safe}\0</aside>`)
    } else {
      if (title) heading(node, title, depth)
      else {
        const id = idAttr(node)
        if (id) emit(`<div${id}></div>`)
      }
      blocks(node, { skip: 'title', section: (item) => noteSection(item, depth + 1), splitting: true })
    }
    split()
  }

  startFile()
  blocks(bodies[0], { section: (item) => section(item, 1, toc, 0), splitting: true })
  check(files.some(file => file.size), 422, invalid)

  for (const body of bodies.slice(1)) {
    startFile()
    const fresh = cur.size === 0
    const title = child(body, 'title')
    const label = (title && titleText(title)) ?? (attr(body, 'name') === 'comments' ? 'Comments' : 'Notes')
    const sid = `s${++generated}`
    emit(`<h1 id="${sid}">${title ? lines(title) : esc(label)}</h1>`)
    addToc(toc, label, fresh ? cur.name : `${cur.name}#${sid}`)
    blocks(body, { skip: 'title', section: (item) => noteSection(item, 2), splitting: true })
  }

  const kept = files.filter((file) => file.size)
  if (!toc.length) toc.push({ label: meta.title, href: kept[0].name, children: [] })

  const resolve = (file) => file.parts.join('\n').replace(/\0([AB])([a-z0-9]+)\0/g, (_, kind, key) => {
    if (kind === 'B') {
      const back = backlinks.get(key)
      return back ? `<p class="backlink"><a role="doc-backlink" href="${back.file === file.name ? '' : back.file}#${back.ref}">↩︎</a></p>` : ''
    }
    const { target, ref } = links[Number(key)]
    const home = idFile.get(target)
    if (!home) return '<a>'
    const href = `${home === file.name ? '' : home}#${target}`
    return ref ? `<a id="${ref}" epub:type="noteref" role="doc-noteref" href="${href}">` : `<a href="${href}">`
  })

  return {
    documents: kept.map((file) => ({ name: file.name, body: resolve(file) })),
    toc,
    cover: meta.cover ? image(meta.cover) : null,
    images: imageList,
  }
}

function page(title, lang, body) {
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${lang}" xml:lang="${lang}">
<head>
<meta charset="utf-8"/>
<title>${esc(title)}</title>
<link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
${body}
</body>
</html>
`
}

function navigation(meta, toc) {
  const list = (items) => `<ol>${items.map((item) =>
    `<li><a href="${esc(item.href)}">${esc(item.label)}</a>${item.children.length ? list(item.children) : ''}</li>`).join('')}</ol>`
  return page(meta.title, meta.lang, `<nav epub:type="toc" id="toc" role="doc-toc">\n<h1>Contents</h1>\n${list(toc)}\n</nav>`)
}

function packageDocument(meta, manifest, spine, coverId) {
  const lines = [
    `<dc:identifier id="book-id">${esc(meta.identifier)}</dc:identifier>`,
    meta.isbn && `<dc:identifier>urn:isbn:${meta.isbn}</dc:identifier>`,
    `<dc:title>${esc(meta.title)}</dc:title>`,
    `<dc:language>${meta.lang}</dc:language>`,
  ]
  const people = (list, element, prefix, role) => list.forEach((entry, index) => {
    const id = `${prefix}${index + 1}`
    lines.push(`<dc:${element} id="${id}">${esc(entry.name)}</dc:${element}>`,
      `<meta refines="#${id}" property="role" scheme="marc:relators">${role}</meta>`,
      entry.fileAs && `<meta refines="#${id}" property="file-as">${esc(entry.fileAs)}</meta>`)
  })
  people(meta.authors, 'creator', 'creator', 'aut')
  people(meta.translators, 'contributor', 'contributor', 'trl')
  for (const subject of meta.subjects) lines.push(`<dc:subject>${esc(subject)}</dc:subject>`)
  if (meta.description) lines.push(`<dc:description>${esc(meta.description)}</dc:description>`)
  if (meta.publisher) lines.push(`<dc:publisher>${esc(meta.publisher)}</dc:publisher>`)
  if (meta.date) lines.push(`<dc:date>${meta.date}</dc:date>`)
  if (meta.series?.name) {
    lines.push(`<meta property="belongs-to-collection" id="series">${esc(meta.series.name)}</meta>`,
      '<meta refines="#series" property="collection-type">series</meta>',
      meta.series.number && `<meta refines="#series" property="group-position">${meta.series.number}</meta>`,
      `<meta name="calibre:series" content="${esc(meta.series.name)}"/>`,
      meta.series.number && `<meta name="calibre:series_index" content="${meta.series.number}"/>`)
  }
  if (coverId) lines.push(`<meta name="cover" content="${coverId}"/>`)
  lines.push(`<meta property="dcterms:modified">${meta.modified}</meta>`)
  const items = manifest.map((item) =>
    `<item id="${item.id}" href="${item.href}" media-type="${item.type}"${item.properties ? ` properties="${item.properties}"` : ''}/>`)
  return `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="${meta.lang}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
${lines.filter(Boolean).join('\n')}
</metadata>
<manifest>
${items.join('\n')}
</manifest>
<spine>
${spine.map((id) => `<itemref idref="${id}"/>`).join('\n')}
</spine>
</package>
`
}

export function fictionBook(bytes) {
  check(Buffer.isBuffer(bytes) && bytes.length > 0, 422, invalid)
  check(!(bytes[0] === 0x50 && bytes[1] === 0x4b), 422, 'Extract zipped FictionBook files before importing them')
  const root = parse(decode(bytes))
  check(root?.name === 'FictionBook', 422, invalid)
  const bodies = children(root, 'body')
  check(bodies.length, 422, 'This FictionBook has no body')
  const meta = readMetadata(child(root, 'description'), bytes)
  const { documents, toc, cover, images } = convert(root, bodies, meta)

  const manifest = [
    { id: 'nav', href: 'nav.xhtml', type: 'application/xhtml+xml', properties: 'nav' },
    { id: 'style', href: 'style.css', type: 'text/css' },
  ]
  const spine = []
  const entries = [
    { name: 'OEBPS/nav.xhtml', data: navigation(meta, toc) },
    { name: 'OEBPS/style.css', data: css },
  ]
  if (cover) {
    manifest.push({ id: 'cover', href: 'cover.xhtml', type: 'application/xhtml+xml' })
    spine.push('cover')
    entries.push({
      name: 'OEBPS/cover.xhtml',
      data: page(meta.title, meta.lang, `<div class="cover"><img src="${cover.href}" alt="${esc(meta.title)}"/></div>`),
    })
  }
  documents.forEach((document, index) => {
    const id = `text${index + 1}`
    manifest.push({ id, href: document.name, type: 'application/xhtml+xml' })
    spine.push(id)
    entries.push({ name: `OEBPS/${document.name}`, data: page(meta.title, meta.lang, document.body) })
  })
  for (const image of images) {
    manifest.push({ id: image.id, href: image.href, type: image.type, properties: image === cover ? 'cover-image' : undefined })
    entries.push({ name: `OEBPS/${image.href}`, data: image.data })
  }
  return [{ name: 'OEBPS/content.opf', data: packageDocument(meta, manifest, spine, cover?.id) }, ...entries]
}
