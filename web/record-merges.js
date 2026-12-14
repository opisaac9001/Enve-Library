const SIZE_UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte']
const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const same = (a, b) => String(a) === String(b)
const titleOf = (file) => file.title || 'Untitled book'

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue
    if (key in node && !key.includes('-')) node[key] = value
    else node.setAttribute(key, value === true ? '' : value)
  }
  node.append(...children.filter((child) => child != null && child !== false && child !== ''))
  return node
}

export function fileSize(bytes) {
  let value = bytes
  let unit = 0
  while (value >= 1000 && unit < SIZE_UNITS.length - 1) {
    value /= 1000
    unit++
  }
  return new Intl.NumberFormat(undefined, { style: 'unit', unit: SIZE_UNITS[unit], unitDisplay: 'short', maximumFractionDigits: unit ? 1 : 0 }).format(value)
}

const hidden = (text) => el('span', { className: 'visually-hidden' }, text)
const missing = (file) => !file.available && el('span', { className: 'record-missing' }, 'File not available')
const facts = (file) => el('span', { className: 'dupe-meta' }, [
  file.format && String(file.format).toUpperCase(),
  Number.isFinite(file.bytes) && file.bytes > 0 && fileSize(file.bytes),
  file.filename,
].filter(Boolean).join(' · '))

export function fileRole(label, file, note) {
  return el('div', { className: 'dupe-storage-role' },
    el('dt', {}, label),
    el('dd', {}, el('span', { className: 'dupe-main-title' }, titleOf(file)), facts(file), missing(file),
      note && el('span', { className: 'dupe-meta' }, note)))
}

export function recordHistoryItem(item, { id, confirming, ask, cancel, confirm }) {
  const copy = item.copy.filename
  const main = item.main.filename
  let footer
  if (confirming) {
    const back = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Keep combined')
    const go = el('button', { type: 'button', className: 'btn btn-primary btn-small' }, 'Separate listings')
    back.onclick = cancel
    go.onclick = confirm
    footer = el('div', { className: 'dupe-storage-confirm', role: 'group', 'aria-labelledby': `${id}-confirm` },
      el('h5', { id: `${id}-confirm`, tabIndex: -1 }, 'Undo this combination?'),
      el('p', { className: 'dupe-note' }, `“${copy}” gets its own catalog listing again. Both files stay where they are.`),
      el('div', { className: 'dupe-storage-actions' }, back, go))
  } else {
    const undo = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Undo', hidden(` combining “${copy}” into “${main}”`))
    undo.onclick = ask
    footer = el('div', { className: 'dupe-history-actions' }, undo)
  }
  return el('li', { className: 'dupe-history-item', 'data-record': String(item.id) },
    el('h4', { className: 'dupe-history-title' }, titleOf(item.main)),
    el('p', { className: 'dupe-meta' }, dates.format(new Date(item.createdAt))),
    el('dl', { className: 'dupe-storage-roles' }, fileRole('Main listing', item.main), fileRole('Copy', item.copy)),
    footer)
}

function copyRow(file, mainId, activeId) {
  const active = same(file.id, activeId)
  const title = active || !/^\d+$/.test(String(file.id))
    ? el('span', { className: 'record-copy-title' }, titleOf(file))
    : el('a', { className: 'record-copy-title', href: `#/book/${file.id}`, 'aria-label': `Open ${file.filename}` }, titleOf(file))
  return el('li', { className: active ? 'record-copy is-active' : 'record-copy', 'aria-current': active ? 'true' : null },
    el('div', { className: 'record-copy-head' }, title,
      same(file.id, mainId) && el('span', { className: 'record-badge' }, 'Main'),
      active && el('span', { className: 'record-badge is-active' }, 'This copy')),
    facts(file), missing(file))
}

export function showCopies(book) {
  const section = document.getElementById('book-copies')
  if (!section) return
  const merge = book?.recordMerge
  const items = Array.isArray(merge?.items) ? merge.items : []
  section.hidden = !items.length
  if (!items.length) return section.replaceChildren()
  section.replaceChildren(
    el('h3', { className: 'section-label' }, 'Copies'),
    el('p', { className: 'record-copies-note' }, 'These files share one catalog listing. Each keeps its original file, reading positions and shelves.'),
    el('ul', { className: 'record-copies' }, ...items.map((file) => copyRow(file, merge.mainId, book.id))))
}
