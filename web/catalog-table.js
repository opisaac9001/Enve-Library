import { quickMatchDialog } from './quick-match.js'
import { bulkMetadataDialog } from './bulk-metadata.js'
import { catalogExportDialog } from './catalog-export.js'
import { catalogImportDialog } from './catalog-import.js'
import { metadataImportDialog } from './metadata-import.js'

const columns = [
  ['title', 'Title'],
  ['authorName', 'Author', book => book.authors.join(', ')],
  ['formats', 'Format', book => book.formats.join(' · ').toUpperCase()],
  ['seriesName', 'Series', book => [book.seriesName, book.seriesIndex].filter(v => v != null).join(' · ')],
  ['publishedDate', 'Year', book => book.publishedYear],
  ['pageCount', 'Pages', book => book.pageCount],
  ['tags', 'Tags', book => book.tags.join(', ')],
  ['genres', 'Genres', book => book.genres.join(', ')],
  ['narrator', 'Narrator', book => book.narrators.join(', ')],
  ['publisher', 'Publisher', book => book.publisher],
  ['language', 'Language', book => book.language],
  ['library', 'Library', book => book.libraryName],
  ['addedOn', 'Added', book => book.addedAt?.slice(0, 10)],
]
const exportKeys = {
  authorName: ['authors'], seriesName: ['series', 'seriesIndex'], publishedDate: ['publishedYear'],
  narrator: ['narrators'], addedOn: ['addedAt'],
}
const sortable = new Set(['title', 'authorName', 'seriesName', 'publishedDate', 'pageCount', 'addedOn', 'narrator', 'publisher', 'language'])

function element(tag, props, ...children) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}

export function catalogTable({ $, api, apiJson, jsonBody, state, loadLibrary, mountCover, openRelocation, openFiling, openJob }) {
  const quick = quickMatchDialog({ $, apiJson, jsonBody, openJob })
  const quickButton = $('#catalog-quick')
  const dialog = bulkMetadataDialog({ apiJson, jsonBody, state })
  const exportDialog = catalogExportDialog({ api, apiJson, jsonBody })
  const exportButton = $('#catalog-export')
  const importButton = $('#catalog-import')
  const importDialog = catalogImportDialog({ api, apiJson, jsonBody, state })
  const metadataImportButton = $('#catalog-metadata-import')
  const metadataImport = metadataImportDialog({ apiJson, jsonBody, state })
  const grid = $('#library-grid')
  const covers = $('#layout-covers')
  const table = $('#layout-table')
  const menu = $('#catalog-columns')
  const toolbar = $('#catalog-selection')
  const count = $('#catalog-selected-count')
  const edit = $('#catalog-edit')
  const move = $('#catalog-move')
  const fileCopy = $('#catalog-file-copy')
  const selected = new Map()
  const defaults = columns.slice(0, 7).map(([key]) => key)
  const visible = new Set(defaults)
  let context
  let exportView
  let pageBooks = []
  let tableMode = false
  let focusSort

  for (const [key, label] of columns.slice(1)) {
    const input = element('input', { type: 'checkbox', value: key, checked: visible.has(key) })
    input.onchange = () => {
      if (input.checked) visible.add(key)
      else visible.delete(key)
      if (pageBooks.length) render(pageBooks)
    }
    $('#catalog-column-list').append(element('label', {}, input, label))
  }
  document.addEventListener('pointerdown', event => {
    if (!menu.contains(event.target)) menu.open = false
  })
  menu.onkeydown = event => {
    if (event.key === 'Escape') {
      menu.open = false
      menu.querySelector('summary').focus()
    }
  }

  function updateSelection() {
    const boxes = [...grid.querySelectorAll('tbody input[type=checkbox]')]
    let checked = 0
    for (const box of boxes) {
      box.checked = selected.has(Number(box.value))
      box.disabled = !box.checked && selected.size >= 50
      box.closest('tr').classList.toggle('picked', box.checked)
      if (box.checked) checked++
    }
    const all = grid.querySelector('thead input')
    if (all) {
      all.checked = boxes.length === checked
      all.indeterminate = checked > 0 && checked < boxes.length
      all.disabled = !all.checked && selected.size + boxes.length - checked > 50
    }
    quickButton.hidden = !state.user?.standalone || !state.user?.canAdminister
    edit.hidden = !state.user?.canBulkEditMetadata
    move.hidden = !state.user?.canRelocateBooks
    fileCopy.hidden = !state.user?.canFileBooks
    move.disabled = fileCopy.disabled = selected.size > 20
    toolbar.hidden = !tableMode || !selected.size
    exportButton.disabled = !pageBooks.length
    count.textContent = selected.size + ' of 50 selected'
  }

  function setLayout(next) {
    if (tableMode === next) return
    tableMode = next
    state.library.page = 0
    selected.clear()
    loadLibrary()
  }
  covers.onclick = () => setLayout(false)
  table.onclick = () => setLayout(true)
  quickButton.onclick = () => {
    if (selected.size && state.user?.standalone && state.user.canAdminister) quick.open([...selected.values()])
  }
  edit.onclick = () => {
    if (!selected.size || !state.user?.canBulkEditMetadata) return
    dialog.open([...selected.values()], result => {
      for (const row of result.items)
        if (row.status === 'updated' || row.status === 'skipped') selected.delete(row.id)
      loadLibrary()
    })
  }
  fileCopy.onclick = () => {
    if (state.user?.canFileBooks && selected.size && selected.size <= 20) openFiling([...selected.keys()])
  }
  move.onclick = () => {
    if (state.user?.canRelocateBooks && selected.size && selected.size <= 20) openRelocation([...selected.keys()])
  }
  function openExport(useSelection) {
    if (!exportView || (!pageBooks.length && !selected.size)) return
    exportDialog.open({ ...exportView, selected: useSelection ? [...selected.values()] : [],
      columns: columns.filter(([key]) => visible.has(key)).flatMap(([key]) => exportKeys[key] ?? [key]),
      title: $('#library-heading').textContent, total: state.library.total, canVerifyMedia: state.user?.canVerifyMedia === true,
      canTransferCovers: state.user?.canTransferCovers === true,
    })
  }
  exportButton.onclick = () => openExport(false)
  importButton.onclick = () => importDialog.open()
  metadataImportButton.onclick = () => {
    if (!tableMode || !state.user?.canBulkEditMetadata) return
    metadataImport.open({ onClose: changed => { if (changed) loadLibrary() } })
  }
  $('#catalog-export-selected').onclick = () => openExport(true)
  $('#catalog-clear').onclick = () => {
    selected.clear()
    updateSelection()
    grid.querySelector('thead input')?.focus()
  }

  function prepare(request, view) {
    const { query, tags, facets, exclude, ranges, customField, format } = state.library
    const filter = JSON.stringify([request, query, tags, facets, exclude, ranges, customField, format])
    if (filter !== context) selected.clear()
    context = filter
    exportView = view
    pageBooks = []
    updateSelection()
    covers.setAttribute('aria-pressed', !tableMode)
    table.setAttribute('aria-pressed', tableMode)
    menu.hidden = exportButton.hidden = importButton.hidden = !tableMode
    metadataImportButton.hidden = !tableMode || !state.user?.canBulkEditMetadata
    grid.classList.toggle('card-grid', !tableMode)
    grid.classList.toggle('table-view', tableMode)
    return tableMode
  }

  function header(key, label) {
    const th = element('th', { scope: 'col' })
    if (!sortable.has(key)) {
      th.textContent = label
      return th
    }
    const order = state.library.order || (state.library.facets.series ? 'seriesNumber' : '-addedOn')
    const asc = order === key
    const desc = order === '-' + key
    const button = element('button', { type: 'button', value: key, textContent: label })
    if (asc || desc) th.setAttribute('aria-sort', asc ? 'ascending' : 'descending')
    button.onclick = () => {
      state.library.order = asc ? '-' + key : key
      state.library.page = 0
      focusSort = key
      loadLibrary()
    }
    th.append(button)
    return th
  }

  function render(items) {
    pageBooks = items
    const active = columns.filter(([key]) => visible.has(key))
    const heading = element('tr', {})
    const all = element('input', { type: 'checkbox' })
    all.setAttribute('aria-label', 'Select this page')
    all.onchange = () => {
      for (const book of items) {
        if (all.checked) selected.set(book.id, book)
        else selected.delete(book.id)
      }
      updateSelection()
    }
    heading.append(element('th', { scope: 'col' }, all))
    heading.append(...active.map(([key, label]) => header(key, label)))
    const body = element('tbody', {})
    for (const book of items) {
      const row = element('tr', {})
      const box = element('input', { type: 'checkbox', value: book.id })
      box.setAttribute('aria-label', 'Select ' + book.title + ' · ' + book.libraryName + ' · ' + book.id)
      box.onchange = () => {
        if (box.checked) selected.set(book.id, book)
        else selected.delete(book.id)
        updateSelection()
      }
      row.append(element('td', {}, box))
      const art = $('#tpl-book-card').content.querySelector('.cover').cloneNode(true)
      mountCover(art, book.id, book.title, false, book.hasCover)
      const link = element('a', { href: '#/book/' + book.id }, art, element('span', {}, book.title))
      row.append(element('th', { scope: 'row' }, link))
      for (const [key, , read] of active.slice(1)) {
        const value = read(book)
        row.append(element('td', { className: 'col-' + key, textContent: value || '—' }))
      }
      body.append(row)
    }
    const list = element('table', {}, element('thead', {}, heading), body)
    list.setAttribute('aria-label', 'Catalog editions')
    grid.replaceChildren(list)
    updateSelection()
    if (focusSort) grid.querySelector('thead button[value="' + focusSort + '"]')?.focus()
    focusSort = null
  }

  function close(logout = false) {
    quick.close()
    dialog.close()
    exportDialog.close()
    importDialog.close()
    metadataImport.close()
    metadataImportButton.hidden = true
    exportView = null
    selected.clear()
    pageBooks = []
    context = null
    focusSort = null
    menu.open = false
    toolbar.hidden = true
    if (logout) {
      tableMode = false
      visible.clear()
      for (const key of defaults) visible.add(key)
      for (const input of menu.querySelectorAll('input')) input.checked = visible.has(input.value)
    }
  }
  function refreshMoved() {
    selected.clear()
    loadLibrary()
  }

  return { prepare, render, close, refreshMoved }
}
