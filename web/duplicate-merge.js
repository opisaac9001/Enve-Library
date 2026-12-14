const CLIP = 280
const LIST_LIMIT = 8
const UNDO_STATUS = {
  ready: 'Can be undone',
  locked: 'Locked',
  changed: 'Edited later',
  undone: 'Undone',
}
const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const norm = (value) => value.trim().toLocaleLowerCase()
const filled = (values) => (Array.isArray(values) ? values : []).map(String).filter((v) => v.trim())
const count = (n, one) => `${n.toLocaleString()} ${n === 1 ? one : one + 's'}`

export const readyFields = (fields) => fields.filter((field) => field.status === 'ready')
export const titleOf = (book) => book.title + ' (#' + book.id + ')'

export function mergeViews(el) {
  const hidden = (text) => el('span', { className: 'visually-hidden' }, text)

  function text(value) {
    const full = String(value)
    if (full.length <= CLIP) return el('span', { className: 'dupe-merge-text' }, full)
    return el('div', { className: 'dupe-merge-text dupe-merge-long' },
      el('span', { className: 'dupe-merge-clip' }, `${full.slice(0, CLIP).trimEnd()}…`),
      el('details', {}, el('summary', {}, `Show all ${full.length.toLocaleString()} characters`), full))
  }

  function entries(values, compareTo) {
    const known = compareTo === undefined ? null : new Set(filled(compareTo).map(norm))
    const rows = filled(values).map((v) => {
      const added = known != null && !known.has(norm(v))
      return el('li', { className: added ? 'is-added' : null }, v, added && hidden(' (added)'))
    })
    const head = el('ul', { className: 'dupe-merge-list' }, ...rows.slice(0, LIST_LIMIT))
    if (rows.length <= LIST_LIMIT) return head
    return el('div', { className: 'dupe-merge-more' }, head,
      el('details', {}, el('summary', {}, `Show ${rows.length - LIST_LIMIT} more`),
        el('ul', { className: 'dupe-merge-list' }, ...rows.slice(LIST_LIMIT))))
  }

  function value(v, compareTo) {
    const empty = Array.isArray(v) ? !filled(v).length : v == null || !String(v).trim()
    if (empty) return el('span', { className: 'dupe-merge-empty' }, 'Empty')
    return Array.isArray(v) ? entries(v, compareTo) : text(v)
  }

  function change(field, [before, after], id) {
    return el('div', { className: 'dupe-merge-change', id },
      el('div', {}, el('span', { className: 'dupe-merge-tag' }, before), value(field.before)),
      el('div', {}, el('span', { className: 'dupe-merge-tag' }, after), value(field.after, field.before ?? null)))
  }

  function pickRow(field, id, onChange) {
    const locked = field.status !== 'ready'
    const box = el('input', { type: 'checkbox', id, value: field.key, disabled: locked,
      'aria-describedby': locked ? `${id}-lock ${id}-values` : `${id}-values` })
    box.onchange = () => onChange(box.checked)
    return el('li', { className: locked ? 'dupe-merge-field is-locked' : 'dupe-merge-field' },
      el('label', { className: 'dupe-merge-pick', htmlFor: id }, box,
        el('span', { className: 'dupe-merge-label' }, field.label),
        locked && el('span', { className: 'dupe-merge-badge' }, 'Locked')),
      locked && el('p', { id: `${id}-lock`, className: 'dupe-meta' }, 'Locked on the main record, so this field can’t change here.'),
      change(field, ['Main record now', locked ? 'Preview only' : 'After copying'], `${id}-values`))
  }

  function historyItem(item, { id, confirming, ask, cancel, confirm }) {
    const ready = readyFields(item.fields)
    const source = titleOf(item.source)
    const target = titleOf(item.target)
    let footer
    if (confirming) {
      const back = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Keep changes')
      const go = el('button', { type: 'button', className: 'btn btn-primary btn-small' }, `Undo ${count(ready.length, 'field')}`)
      back.onclick = cancel
      go.onclick = confirm
      footer = el('div', { className: 'dupe-storage-confirm', role: 'group', 'aria-labelledby': `${id}-confirm` },
        el('h5', { id: `${id}-confirm`, tabIndex: -1 }, 'Undo this merge?'),
        el('p', { className: 'dupe-note' },
          `Restores ${ready.map((f) => f.label).join(', ')} on “${target}” to the values before the merge.`),
        el('p', { className: 'dupe-note' }, `Later edits and locked fields stay in place. “${source}” isn’t changed.`),
        el('div', { className: 'dupe-storage-actions' }, back, go))
    } else if (ready.length) {
      const undo = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Undo merge', hidden(` of “${source}” into “${target}”`))
      undo.onclick = ask
      footer = el('div', { className: 'dupe-history-actions' }, undo)
    } else {
      footer = el('p', { className: 'dupe-note' }, item.fields.every((f) => f.status === 'undone')
        ? 'This merge was undone.'
        : 'Nothing left to undo. Later edits and locked fields stay in place.')
    }
    return el('li', { className: 'dupe-history-item', 'data-merge': String(item.id) },
      el('h4', { className: 'dupe-history-title' }, `“${source}” into “${target}”`),
      el('p', { className: 'dupe-meta' }, [
        dates.format(new Date(item.createdAt)), item.library,
        ready.length ? `${ready.length} of ${count(item.fields.length, 'field')} can be undone` : null,
      ].filter(Boolean).join(' · ')),
      el('ul', { className: 'dupe-merge-fields', 'aria-label': 'Copied fields' }, ...item.fields.map((f) => el('li', { className: 'dupe-merge-field', 'data-status': f.status },
        el('div', { className: 'dupe-merge-pick' },
          el('span', { className: 'dupe-merge-label' }, f.label),
          el('span', { className: 'dupe-merge-badge' }, UNDO_STATUS[f.status] ?? f.status)),
        change(f, ['Before', 'After'])))),
      footer)
  }

  return { pickRow, historyItem }
}
