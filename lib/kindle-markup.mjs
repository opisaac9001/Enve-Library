import { parse } from 'parse5'

const blocks = new Set('a abbr address b blockquote br caption cite code dd del div dl dt em h1 h2 h3 h4 h5 h6 hr i img ins kbd li ol p pre q rp rt ruby s samp small span strong sub sup table tbody td tfoot th thead tr u ul var'.split(' '))
const omit = new Set(['script', 'style', 'head', 'object', 'iframe', 'metadata', 'guide', 'template'])
const empty = new Set(['br', 'hr', 'img'])

function xml(text) {
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

function chapter(html, filename, anchors) {
  const result = []
  function write(node, depth) {
    if (depth > 256) throw new Error()
    if (node.nodeName === '#text') return result.push(xml(node.value))
    if (omit.has(node.tagName)) return
    const tag = node.tagName === 'center' ? 'div' : node.tagName === 'font' ? 'span' : node.tagName
    const supported = blocks.has(tag)
    if (supported) {
      const attrs = Object.fromEntries(node.attrs.map(({ name, value }) => [name, value]))
      const id = attrs.id || (tag === 'a' && attrs.name)
      result.push('<' + tag)
      if (id) {
        anchors.set(xml(id), filename)
        result.push(' id="' + xml(id) + '"')
      }
      if (tag === 'a' && /^(?:#|part00000\.html#|https?:\/\/)/i.test(attrs.href)) {
        result.push(' href="' + xml(attrs.href) + '"')
      }
      if (tag === 'img' && /^resource\d+\.(?:png|gif|jpe?g|webp)$/i.test(attrs.src)) {
        result.push(' src="' + attrs.src + '" alt="' + xml(attrs.alt || '') + '"')
      }
      const align = node.tagName === 'center' ? 'center' : attrs.align
      if (/^(left|right|center|justify)$/.test(align)) result.push(' style="text-align:' + align + '"')
      if (empty.has(tag)) return result.push('/>')
      result.push('>')
    }
    for (const child of node.childNodes ?? []) write(child, depth + 1)
    if (supported) result.push('</' + tag + '>')
  }
  write(parse(html), 0)
  return '<html xmlns="http://www.w3.org/1999/xhtml"><head><title></title></head><body>' +
    result.join('') + '</body></html>'
}

// MOBI6 stores a single HTML stream with non-XML page breaks and file-position anchors.
export function legacyKindle(files) {
  const original = files.find(file => file.name === 'OEBPS/part00000.html')
  const opf = files.find(file => file.name === 'OEBPS/content.opf')
  const pieces = original.data.toString().split(/<mbp:pagebreak\b[^>]*>/gi)
  const stride = Math.ceil(pieces.length / 1000)
  const anchors = new Map()
  const chapters = []
  for (let i = 0; i < pieces.length; i += stride) {
    const id = chapters.length ? 'section' + chapters.length : 'part00000'
    const name = id + '.html'
    const content = chapter(pieces.slice(i, i + stride).join('<hr>'), name, anchors)
    if (content.includes('<body></body>')) continue
    chapters.push({ id, name, content })
  }
  if (!chapters.length) throw new Error()
  const result = files.filter(file => file !== original)
  function link(match, attribute, anchor) {
    const name = anchors.get(anchor)
    return name ? attribute + '="' + name + '#' + anchor + '"' : match
  }
  const references = /\b(href|src)="(?:part00000\.html)?#([^"]+)"/g
  for (const item of result) {
    if (item.name.endsWith('.ncx')) item.data = Buffer.from(item.data.toString().replace(references, link))
  }
  const extra = chapters.slice(1)
  opf.data = Buffer.from(opf.data.toString()
    .replace('</manifest>', extra.map(({ id, name }) =>
      '<item id="' + id + '" href="' + name + '" media-type="application/xhtml+xml"/>').join('') + '</manifest>')
    .replace('</spine>', extra.map(({ id }) => '<itemref idref="' + id + '"/>').join('') + '</spine>'))
  for (const { name, content } of chapters) {
    result.push({ name: 'OEBPS/' + name, data: Buffer.from(content.replace(references, link)) })
  }
  return result
}
