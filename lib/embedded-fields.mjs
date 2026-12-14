import { roleIndex } from './opf-credits.mjs'
import { SaxesParser } from 'saxes'
import { check } from './common.mjs'
import { comicRoles } from './comic-credits.mjs'

const labels = {
  title: 'Title', authors: 'Authors', publisher: 'Publisher', language: 'Language', description: 'Description',
  categories: 'Genres', tags: 'Tags', seriesName: 'Series', seriesNumber: 'Issue number', seriesTotal: 'Issue count',
  publishedDate: 'Publication date', ...comicRoles,
}
const comicTags = {
  title: 'Title', authors: 'Writer', publisher: 'Publisher', language: 'LanguageISO', description: 'Summary',
  categories: 'Genre', tags: 'Tags', seriesName: 'Series', seriesNumber: 'Number', seriesTotal: 'Count',
  pencillers: 'Penciller', inkers: 'Inker', colorists: 'Colorist', letterers: 'Letterer', coverArtists: 'CoverArtist',
  editors: 'Editor', translators: 'Translator',
}
const dcTags = {
  title: 'title', authors: 'creator', publisher: 'publisher', language: 'language', description: 'description', categories: 'subject',
}
const dc = 'http://purl.org/dc/elements/1.1/'
const normal = value => value == null || value === '' || (Array.isArray(value) && !value.length) ? null : value
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

export function embeddedChanges(format, before, after) {
  const fields = format === 'cbz' ? [...Object.keys(comicTags), 'publishedDate'] : Object.keys(dcTags)
  return fields.map(key => ({ key, label: labels[key], before: normal(before[key]), after: normal(after[key]) }))
    .filter(field => JSON.stringify(field.before) !== JSON.stringify(field.after))
}

// Keep the original XML outside the selected fields, including prefixes, page annotations and EPUB refinements.
function spans(xml, epub) {
  const parser = new SaxesParser()
  const depth = epub ? 2 : 1
  const children = []
  let parent, current, start, sortAttribute, level = 0, nodes = 0
  parser.on('doctype', () => check(false, 422, 'Documents with a DTD cannot be updated'))
  parser.on('opentagstart', () => { start = xml.lastIndexOf('<', parser.position - 1) })
  parser.on('attribute', ({ name }) => {
    if (!epub || (name !== 'opf:file-as' && name !== 'file-as')) return
    const end = parser.position
    const quote = xml.lastIndexOf(xml[end - 1], end - 2)
    sortAttribute = [xml.lastIndexOf(name, quote), end, '']
  })
  parser.on('opentag', ({ name, attributes, isSelfClosing }) => {
    level++
    check(level <= 64 && ++nodes <= 100000, 422)
    const tag = name.split(':').at(-1).toLowerCase()
    const node = { name, tag, attributes, start, sortAttribute, content: parser.position, empty: isSelfClosing, text: '' }
    sortAttribute = undefined
    if (level === depth && tag === (epub ? 'metadata' : 'comicinfo')) {
      check(!parent, 422, 'Multiple metadata sections cannot be edited')
      parent = node
    }
    if (parent && !parent.end && level === depth + 1) {
      current = node
      children.push(node)
    }
    if (current && level > depth + 1) current.nested = true
  })
  const text = value => { if (current) current.text += value }
  parser.on('text', text)
  parser.on('cdata', text)
  parser.on('closetag', () => {
    const node = level === depth ? parent : level === depth + 1 ? current : undefined
    if (node && !node.end) {
      node.end = parser.position
      node.close = node.empty ? node.end - 2 : xml.lastIndexOf('<', node.end - 1)
    }
    if (level === depth + 1) current = undefined
    level--
  })
  parser.write(xml).close()
  check(parent?.end, 422, 'Missing metadata section')
  return { parent, children }
}

export function replaceEmbeddedFields(bytes, format, changes) {
  const epub = format === 'epub'
  const xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const { parent, children } = spans(xml, epub)
  const edits = []
  const additions = []
  const refinements = new Map()
  const roles = roleIndex()
  for (const node of children) {
    const { refines, property } = node.attributes
    if (node.tag === 'meta' && property === 'role') roles.add(refines, node.text)
    if (node.tag === 'meta' && refines && property) refinements.set(refines + ':' + property, node.text.trim())
  }
  const refined = (node, field) => node.attributes.id && refinements.get('#' + node.attributes.id + ':' + field)

  function replace(tag, values) {
    let matches = children.filter(node => node.tag === tag.toLowerCase())
    if (epub && tag === 'title') {
      const main = matches.find(node => refined(node, 'title-type') === 'main') ??
        matches.find(node => refined(node, 'title-type') !== 'subtitle')
      matches = main ? [main] : []
    } else if (epub && tag === 'creator') {
      check(!children.some(node => node.tag === 'contributor' &&
        roles.get(node.attributes.id, node.attributes['opf:role'] ?? node.attributes.role).has('aut')),
        422, 'An author is stored as a contributor. Leave authors unselected.')
      matches = matches.filter(node => {
        const names = roles.get(node.attributes.id, node.attributes['opf:role'] ?? node.attributes.role)
        check(!names.has('aut') || names.size === 1, 422, 'An author has multiple roles. Leave authors unselected.')
        return !names.size || names.has('aut')
      })
    } else if (epub && tag !== 'subject') matches = matches.slice(0, 1)
    for (const [index, node] of matches.entries()) {
      const value = values[index]
      check(!node.nested, 422, 'This field contains nested markup. Leave it unselected.')
      if (epub && value != null && String(value) !== node.text.trim()) {
        if (node.sortAttribute) edits.push(node.sortAttribute)
        if (node.attributes.id) {
          const target = '#' + node.attributes.id
          for (const meta of children) {
            if (meta.tag !== 'meta' || meta.attributes.refines !== target || meta.attributes.property !== 'file-as') continue
            check(!meta.attributes.id, 422, 'Cannot remove a referenced sort key')
            edits.push([meta.start, meta.end, ''])
          }
        }
      }
      if (value == null) {
        check(!epub || !node.attributes.id, 422, 'Cannot remove a referenced EPUB field')
        edits.push([node.start, node.end, ''])
      } else if (node.empty) {
        edits.push([node.close, node.end, '>' + escape(value) + '</' + node.name + '>'])
      } else edits.push([node.content, node.close, escape(value)])
    }
    for (const value of values.slice(matches.length)) {
      const name = epub ? 'dc:' + tag : tag
      additions.push('<' + name + (epub ? ' xmlns:dc="' + dc + '"' : '') + '>' + escape(value) + '</' + name + '>')
    }
  }

  for (const { key, after } of changes) {
    const values = after == null ? [] : Array.isArray(after) ? after : [after]
    if (epub) {
      check(key !== 'language' || values.length, 422, 'Keep a language in the EPUB')
      replace(dcTags[key], values)
    } else if (key === 'publishedDate') {
      const parts = after?.split('-') ?? []
      for (const [i, tag] of ['Year', 'Month', 'Day'].entries()) replace(tag, parts[i] ? [Number(parts[i])] : [])
    } else {
      check(!Array.isArray(after) || after.every(value => !/[,;]/.test(value)), 422, 'ComicInfo names cannot contain commas or semicolons')
      replace(comicTags[key], values.length ? [values.join(', ')] : [])
    }
  }
  if (additions.length) {
    const content = additions.join('')
    edits.push(parent.empty ? [parent.close, parent.end, '>' + content + '</' + parent.name + '>'] :
      [parent.close, parent.close, content])
  }
  const result = []
  let offset = 0
  for (const [start, end, value] of edits.sort((a, b) => a[0] - b[0])) {
    check(start >= offset, 422)
    result.push(xml.slice(offset, start), value)
    offset = end
  }
  result.push(xml.slice(offset))
  return Buffer.from(result.join(''))
}

