import { mergeViews, readyFields, titleOf } from './duplicate-merge.js'
import { el, fileRole, fileSize, recordHistoryItem } from './record-merges.js'

const PATH = '/enve/duplicates'
const CATEGORIES = [
  ['duplicates', 'Possible duplicates', 'Matching records that may describe the same edition.', 'No possible duplicates found.'],
  ['formats', 'Other formats', 'The same book in another format, such as an ebook and an audiobook.', 'No other formats found.'],
  ['editions', 'Other editions', 'Related books with differences in their edition details.', 'No other editions found.'],
  ['dismissed', 'Dismissed', 'Only you see these as dismissed. Restore a match to review it again.', 'You haven’t dismissed any matches in this scan.'],
]
const MODES = [
  ['strict', 'Strict', 'Matching ISBN or edition IDs only.'],
  ['balanced', 'Balanced', 'Also matching title and author.'],
  ['wide', 'Wide', 'Also similar file names. Expect more false matches.'],
]
const COMPARISON = {
  identical: () => 'Identical. The primary files match byte for byte.',
  different: () => 'Different. The primary files don’t match byte for byte. Re-tagged or re-encoded copies of one book differ too, so this alone doesn’t rule out a duplicate.',
  unavailable: (reason) => (reason ? `Couldn’t compare. ${reason}` : 'Couldn’t compare. A file isn’t available.'),
}
const STORAGE_SCOPE = [
  'Only the primary file of each book. Other files, covers and metadata aren’t touched.',
  'Both books stay in their libraries with their own records, file paths and formats.',
  'Everyone’s notes, highlights and reading progress stay with the book they belong to.',
  'If either file is edited later, the edit is stored separately and the other file doesn’t change.',
]
const RECORD_SCOPE = [
  'The catalog shows one listing for this book, under the main record.',
  'Both original files stay on disk unchanged and remain available from that listing.',
  'Everyone’s reading positions and shelves are preserved.',
  'No disk space is freed.',
]
function verifiedText({ method, pages } = {}) {
  if (method === 'epub-files') return 'Every file inside both EPUBs matched byte for byte.'
  if (method === 'audio-streams') return 'The audio in every track matched exactly. Tags and artwork were ignored.'
  if (!Number.isSafeInteger(pages) || pages < 1) return ''
  const count = label => pages === 1 ? 'The ' + label : 'All ' + plural(pages, label)
  if (method === 'pdf-pages') return count('PDF page') + ' matched in order. Enve checked page dimensions, rendered pages and extracted text.'
  if (method === 'comic-images') return count('comic image') + ' matched byte for byte in reading order. Other archive data was ignored.'
  return ''
}

function recordProblem(status, applying) {
  const kept = applying ? 'Nothing was combined.' : 'Nothing was changed.'
  switch (status) {
    case 408:
      return `The comparison ran out of time. ${kept} Try again when the server is less busy.`
    case 412:
      return `A file changed since it was checked. ${kept} Preview again to check the current files.`
    case 413:
      return `These copies are too large to compare. ${kept} Keep them as separate listings.`
    case 422:
      return `Enve couldn’t confirm that both copies have the same contents. ${kept} Keep them as separate listings.`
    case 503:
      return `The comparison tools are busy or unavailable. Try again later.`
    default:
      return ''
  }
}
const languageNames = new Intl.DisplayNames(undefined, { type: 'language' })
let instances = 0

const merge = mergeViews(el)
const same = (a, b) => String(a) === String(b)
const plural = (n, one, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`
const list = (items) => (Array.isArray(items) ? items : [])
const names = (values) => list(values).filter(Boolean).join(', ')
const norm = (value) => String(value ?? '').trim().toLocaleLowerCase()
const formatsOf = (book) => list(book.formats).map((f) => String(f).toUpperCase()).sort().join(', ')
const hidden = (text) => el('span', { className: 'visually-hidden' }, text)
const category = (key) => CATEGORIES.find(([k]) => k === key)
const pairKey = (item) => item.ids.join('-')
const idleStorage = () => ({ phase: 'idle', preview: null })
const idleMerge = () => ({ phase: 'idle', preview: null, selected: new Set() })
const idleRecord = () => ({ phase: 'idle', preview: null })
const idleHistory = () => ({ open: false, loading: false, failed: false, page: 0, pages: 0, total: 0, items: [], confirmId: null })
const libraryLabel = (book) => book.libraryName || 'Library not named'

function languageName(code) {
  if (!code) return ''
  try {
    return languageNames.of(code) ?? code
  } catch {
    return code
  }
}

function sharesFormat(a, b) {
  const left = new Set(list(a.formats).map(norm))
  return list(b.formats).some((f) => left.has(norm(f)))
}

const FACTS = [
  ['Authors', (b) => names(b.authors)],
  ['Narrators', (b) => names(b.narrators)],
  ['Formats', formatsOf],
  ['Publisher', (b) => b.publisher ?? ''],
  ['Published', (b) => (b.publishedYear ? String(b.publishedYear) : '')],
  ['ISBN', (b) => b.isbn ?? ''],
  ['Language', (b) => languageName(b.language)],
  ['Library', (b) => b.libraryName ?? ''],
]

function problem(status) {
  switch (status) {
    case 403:
      return 'Your account can’t change these books.'
    case 400:
      return 'Check the selected books and scan settings.'
    case 422:
      return 'Choose a library or title search with up to 5,000 records.'
    case 429:
      return 'A scan or file comparison is running. Try again shortly.'
    default:
      return 'Could not reach the library. Try again.'
  }
}

export function duplicateReview({ apiJson, jsonBody, state, toast, mountCover, onGrouped }) {
  const uid = `dupes-${++instances}`
  let ui = null
  let session = null
  let opener = null

  const live = (s) => s === session && state.user === s.account && ui.dialog.open
  const reviewPath = (s) => `${PATH}/${encodeURIComponent(s.scan)}/review`
  const post = (s, body, signal = s.controller.signal) => apiJson(reviewPath(s), { method: 'POST', signal, ...jsonBody(body) })

  function build() {
    const heading = el('h2', { id: `${uid}-title`, tabIndex: -1 }, 'Find duplicates')
    const intro = el('p', { id: `${uid}-intro`, className: 'dupe-intro' },
      'Compare possible matches and group related books. Each book keeps its files, notes, and reading positions.')
    const shut = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Close')
    const status = el('p', { className: 'dupe-status', role: 'status', tabIndex: -1 })
    const recoverText = el('p', { id: `${uid}-recover` })
    const rescan = el('button', { type: 'button', className: 'btn btn-primary btn-small' }, 'Scan again')
    const recovery = el('div', { className: 'dupe-recovery', role: 'group', tabIndex: -1, hidden: true, 'aria-labelledby': recoverText.id },
      recoverText, rescan)

    const library = el('select', { id: `${uid}-library` })
    const query = el('input', { id: `${uid}-query`, type: 'search', autocomplete: 'off', maxLength: 160, placeholder: 'Title or author' })
    const modes = el('fieldset', { className: 'dupe-modes' }, el('legend', {}, 'How closely to match'),
      ...MODES.map(([value, label, note]) => el('label', { className: 'dupe-mode' },
        el('input', { type: 'radio', name: `${uid}-mode`, value }),
        el('span', { className: 'dupe-mode-name' }, label),
        el('span', { className: 'dupe-mode-note' }, note))))
    const setupFields = el('fieldset', { className: 'dupe-setup-fields' },
      el('legend', { className: 'visually-hidden' }, 'Scan settings'),
      el('label', { htmlFor: library.id }, 'Library'), library,
      el('label', { htmlFor: query.id }, 'Only books matching (optional)'), query,
      modes)
    const cancel = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Cancel')
    const scanButton = el('button', { type: 'submit', className: 'btn btn-primary btn-small' }, 'Scan')

    const historyHeading = el('h3', { id: `${uid}-history-title`, className: 'dupe-step-title', tabIndex: -1 }, 'Metadata merges')
    const historyToggle = el('button', { type: 'button', className: 'btn btn-ghost btn-small',
      'aria-expanded': 'false', 'aria-controls': `${uid}-history` }, 'Show history')
    const historyStatus = el('p', { className: 'dupe-merge-status', role: 'status', tabIndex: -1 })
    const historyList = el('ul', { className: 'dupe-history-list' })
    const historyRetry = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Try again')
    const historyPrev = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Newer')
    const historyNext = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Older')
    const historyPage = el('span')
    const historyPager = el('nav', { className: 'dupe-pager', 'aria-label': 'Merge history pages' }, historyPrev, historyPage, historyNext)
    const historyBody = el('fieldset', { id: `${uid}-history`, className: 'dupe-work', hidden: true },
      el('legend', { className: 'visually-hidden' }, 'Merge history'), historyStatus, historyList, historyRetry, historyPager)
    const history = el('section', { className: 'dupe-history', hidden: true, 'aria-labelledby': historyHeading.id },
      el('div', { className: 'dupe-step-head' },
        el('div', {}, historyHeading,
          el('p', { className: 'dupe-summary' }, 'Details copied between books, newest first. Undo restores fields nobody has changed since.')),
        historyToggle),
      historyBody)

    const recordsHeading = el('h3', { id: `${uid}-records-title`, className: 'dupe-step-title', tabIndex: -1 }, 'Combined copies')
    const recordsToggle = el('button', { type: 'button', className: 'btn btn-ghost btn-small',
      'aria-expanded': 'false', 'aria-controls': `${uid}-records` }, 'Show copies')
    const recordsStatus = el('p', { className: 'dupe-merge-status', role: 'status', tabIndex: -1 })
    const recordsList = el('ul', { className: 'dupe-history-list' })
    const recordsRetry = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Try again')
    const recordsPrev = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Newer')
    const recordsNext = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Older')
    const recordsPage = el('span')
    const recordsPager = el('nav', { className: 'dupe-pager', 'aria-label': 'Combined copies pages' }, recordsPrev, recordsPage, recordsNext)
    const recordsBody = el('fieldset', { id: `${uid}-records`, className: 'dupe-work', hidden: true },
      el('legend', { className: 'visually-hidden' }, 'Combined copies'), recordsStatus, recordsList, recordsRetry, recordsPager)
    const records = el('section', { className: 'dupe-history', hidden: true, 'aria-labelledby': recordsHeading.id },
      el('div', { className: 'dupe-step-head' },
        el('div', {}, recordsHeading,
          el('p', { className: 'dupe-summary' }, 'Records shown as one listing, newest first. Undo gives the copy its own listing again.')),
        recordsToggle),
      recordsBody)

    const setup = el('form', { className: 'dupe-step', noValidate: true }, setupFields,
      el('p', { className: 'dupe-note' }, 'A scan only reads the catalog. You decide what happens to each match.'),
      history, records,
      el('div', { className: 'dupe-actions' }, cancel, scanButton))

    const resultsHeading = el('h3', { id: `${uid}-results`, className: 'dupe-step-title', tabIndex: -1 }, 'Matches')
    const summary = el('p', { className: 'dupe-summary' })
    const change = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Change scan')
    const truncated = el('p', { className: 'dupe-truncated', hidden: true },
      'This scan reached its limit, so some matches aren’t listed. Choose one library or narrow the search to see the rest.')
    const tabButtons = new Map(CATEGORIES.map(([key, label]) => [key, el('button', {
      type: 'button', role: 'tab', id: `${uid}-tab-${key}`, className: 'dupe-tab', tabIndex: -1,
      'aria-controls': `${uid}-panel`, 'aria-selected': 'false', 'data-key': key,
    }, el('span', {}, label), el('span', { className: 'dupe-count' }, '0'))]))
    const tabs = el('div', { className: 'dupe-tabs', role: 'tablist', 'aria-label': 'Match types' }, ...tabButtons.values())
    const panelNote = el('p', { className: 'dupe-note' })
    const pairs = el('ul', { className: 'dupe-pairs' })
    const empty = el('p', { className: 'dupe-empty', hidden: true })
    const retry = el('button', { type: 'button', className: 'btn btn-ghost btn-small', hidden: true }, 'Try again')
    const prev = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Previous')
    const next = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Next')
    const pageLabel = el('span')
    const pager = el('nav', { className: 'dupe-pager', 'aria-label': 'Match pages' }, prev, pageLabel, next)
    const panel = el('div', { id: `${uid}-panel`, role: 'tabpanel', className: 'dupe-panel', tabIndex: -1 },
      panelNote, pairs, empty, retry, pager)
    const resultsWork = el('fieldset', { className: 'dupe-work' }, tabs, panel)
    const results = el('section', { className: 'dupe-step', hidden: true, 'aria-labelledby': resultsHeading.id },
      el('div', { className: 'dupe-step-head' }, el('div', {}, resultsHeading, summary), change),
      truncated, resultsWork)

    const back = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Back to matches')
    const reviewHeading = el('h3', { id: `${uid}-review`, className: 'dupe-step-title', tabIndex: -1 }, 'Compare')
    const reviewKind = el('p', { className: 'dupe-summary' })
    const books = el('div', { className: 'dupe-compare' })
    const evidence = el('ul', { className: 'dupe-reasons' })
    const evidenceSection = el('section', { className: 'dupe-section' }, el('h4', {}, 'Shared evidence'), evidence)
    const groupsNote = el('p', { className: 'dupe-note' })
    const groupsList = el('ul', { className: 'dupe-groups' })
    const groupsSection = el('section', { className: 'dupe-section' }, el('h4', {}, 'Already grouped'), groupsNote, groupsList)
    const fileNote = el('p', { className: 'dupe-note' })
    const fileCheck = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Compare files')
    const fileResult = el('p', { className: 'dupe-file-result', role: 'status', tabIndex: -1 })
    const filesSection = el('section', { className: 'dupe-section' }, el('h4', {}, 'Files'), fileNote, fileCheck, fileResult)
    const mainChoices = el('div', { className: 'dupe-main-choices' })
    const mainFields = el('fieldset', { className: 'dupe-main' }, el('legend', {}, 'Choose the main record'), mainChoices)
    const mainSection = el('section', { className: 'dupe-section' }, el('h4', {}, 'Main record'), mainFields)
    const groupNote = el('p', { className: 'dupe-note' },
      'Grouping links these records as editions of one book for everyone with access, with the main record as the main edition. Files stay where they are, and each person’s progress stays with the edition they used.')
    const groupBlocked = el('p', { className: 'dupe-note' }, 'Your account can’t group these books.')
    const groupSection = el('section', { className: 'dupe-section' }, el('h4', {}, 'Group as editions'), groupNote, groupBlocked)

    const storageNote = el('p', { className: 'dupe-note' },
      'The filesystem can store the identical data once and give both books their own files.')
    const storageNeedsMain = el('p', { className: 'dupe-note' }, 'Choose the main record to use as the source.')
    const storagePreview = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Preview shared storage')
    const storageStatus = el('p', { className: 'dupe-storage-status', role: 'status', tabIndex: -1 })
    const storageConfirmTitle = el('h5', { id: `${uid}-storage-confirm`, tabIndex: -1 }, 'Confirm shared storage')
    const storageRoles = el('dl', { className: 'dupe-storage-roles' })
    const storageSize = el('p', { className: 'dupe-note' })
    const storageCancel = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Cancel')
    const storageApply = el('button', { type: 'button', className: 'btn btn-primary btn-small' }, 'Share file storage')
    const storageConfirm = el('div', { className: 'dupe-storage-confirm', role: 'group', hidden: true, 'aria-labelledby': storageConfirmTitle.id },
      storageConfirmTitle, storageRoles,
      el('ul', { className: 'dupe-storage-scope', 'aria-label': 'What changes' }, ...STORAGE_SCOPE.map((line) => el('li', {}, line))),
      storageSize,
      el('div', { className: 'dupe-storage-actions' }, storageCancel, storageApply))
    const storageSection = el('section', { className: 'dupe-section', hidden: true }, el('h4', {}, 'Share file storage'),
      storageNote, storageNeedsMain, storagePreview, storageStatus, storageConfirm)

    const mergeNote = el('p', { className: 'dupe-note' },
      'Fill empty fields and add missing list entries on the main record. Each book keeps its own files, notes and reading progress.')
    const mergeNeedsMain = el('p', { className: 'dupe-note' }, 'Choose the main record to receive the details.')
    const mergePreview = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Preview metadata')
    const mergeStatus = el('p', { className: 'dupe-merge-status', role: 'status', tabIndex: -1 })
    const mergeTitle = el('h5', { id: `${uid}-merge-confirm`, tabIndex: -1 }, 'Choose details to copy')
    const mergeRoles = el('p', { className: 'dupe-note' })
    const mergeFields = el('ul', { className: 'dupe-merge-fields', 'aria-labelledby': mergeTitle.id })
    const mergeCancel = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Cancel')
    const mergeApply = el('button', { type: 'button', className: 'btn btn-primary btn-small' }, 'Copy selected fields')
    const mergeConfirm = el('div', { className: 'dupe-storage-confirm', role: 'group', hidden: true, 'aria-labelledby': mergeTitle.id },
      mergeTitle, mergeRoles, mergeFields,
      el('div', { className: 'dupe-storage-actions' }, mergeCancel, mergeApply))
    const mergeSection = el('section', { className: 'dupe-section', hidden: true }, el('h4', {}, 'Merge metadata'),
      mergeNote, mergeNeedsMain, mergePreview, mergeStatus, mergeConfirm)

    const recordNote = el('p', { className: 'dupe-note' },
      'Show both records as one catalog listing under the main record. Each keeps its original file.')
    const recordBlocked = el('p', { className: 'dupe-note' })
    const recordNeedsMain = el('p', { className: 'dupe-note' }, 'Choose the main record to keep as the listing.')
    const recordPreview = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Preview combined listing')
    const recordStatus = el('p', { className: 'dupe-merge-status', role: 'status', tabIndex: -1 })
    const recordTitle = el('h5', { id: `${uid}-record-confirm`, tabIndex: -1 }, 'Combine into one listing?')
    const recordRoles = el('dl', { className: 'dupe-storage-roles' })
    const recordVerified = el('p', { className: 'dupe-note' })
    const recordCancel = el('button', { type: 'button', className: 'btn btn-ghost btn-small' }, 'Cancel')
    const recordApply = el('button', { type: 'button', className: 'btn btn-primary btn-small' }, 'Combine copies')
    const recordConfirm = el('div', { className: 'dupe-storage-confirm', role: 'group', hidden: true, 'aria-labelledby': recordTitle.id },
      recordTitle, recordRoles, recordVerified,
      el('ul', { className: 'dupe-storage-scope', 'aria-label': 'What changes' }, ...RECORD_SCOPE.map((line) => el('li', {}, line))),
      el('div', { className: 'dupe-storage-actions' }, recordCancel, recordApply))
    const recordSection = el('section', { className: 'dupe-section', hidden: true }, el('h4', {}, 'Combine copies'),
      recordNote, recordBlocked, recordNeedsMain, recordPreview, recordStatus, recordConfirm)

    const dismiss = el('button', { type: 'button', className: 'btn btn-ghost btn-small' })
    const groupButton = el('button', { type: 'button', className: 'btn btn-primary btn-small' }, 'Group as editions')
    const reviewWork = el('fieldset', { className: 'dupe-work' },
      books, evidenceSection, groupsSection, filesSection, mainSection, groupSection, storageSection, mergeSection, recordSection,
      el('div', { className: 'dupe-actions' }, dismiss, groupButton))
    const review = el('section', { className: 'dupe-step', hidden: true, 'aria-labelledby': reviewHeading.id },
      el('div', { className: 'dupe-step-head' }, el('div', {}, reviewHeading, reviewKind), back), reviewWork)

    const dialog = el('dialog', { className: 'dupe-dialog', 'aria-labelledby': heading.id, 'aria-describedby': intro.id },
      el('header', { className: 'dupe-head' }, el('div', {}, heading, intro), shut),
      el('div', { className: 'dupe-body' }, status, recovery, setup, results, review))
    document.body.append(dialog)

    shut.onclick = () => dialog.close()
    cancel.onclick = () => {
      const s = session
      if (s?.scan && !s.stale) showResults(s)
      else dialog.close()
    }
    setup.onsubmit = (event) => {
      event.preventDefault()
      if (session && !session.busy) runScan(session, readParams())
    }
    change.onclick = () => {
      if (!session || session.busy) return
      show(session, 'setup')
      library.focus()
    }
    rescan.onclick = () => session && !session.busy && runScan(session, session.params)
    for (const [key, tab] of tabButtons) tab.onclick = () => session && loadPage(session, key, 0)
    tabs.addEventListener('keydown', (event) => {
      const keys = [...tabButtons.keys()]
      const at = keys.indexOf(event.target.dataset.key)
      const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: keys.length - 1 }[event.key]
      if (at < 0 || to == null || !session) return
      event.preventDefault()
      const key = keys[(to + keys.length) % keys.length]
      tabButtons.get(key).focus()
      loadPage(session, key, 0)
    })
    prev.onclick = () => session && loadPage(session, session.category, session.page - 1, true)
    next.onclick = () => session && loadPage(session, session.category, session.page + 1, true)
    retry.onclick = () => session && loadPage(session, session.category, session.page, true)
    back.onclick = () => session && !session.busy && showResults(session)
    fileCheck.onclick = () => session?.review && compareFiles(session)
    dismiss.onclick = () => session?.review && toggleDismiss(session, session.review.item)
    groupButton.onclick = () => session?.review && group(session)
    storagePreview.onclick = () => session?.review && previewStorage(session)
    storageApply.onclick = () => session?.review && applyStorage(session)
    storageCancel.onclick = () => {
      if (!session?.review || session.busy) return
      resetStorage(session, session.review)
      storagePreview.focus()
    }
    mergePreview.onclick = () => session?.review && previewMerge(session)
    mergeApply.onclick = () => session?.review && applyMerge(session)
    mergeCancel.onclick = () => {
      if (!session?.review || session.busy) return
      resetMerge(session, session.review)
      mergePreview.focus()
    }
    historyToggle.onclick = () => {
      const s = session
      if (!s || s.busy) return
      if (!s.history.open) return loadHistory(s, s.history.page)
      s.historyController?.abort()
      Object.assign(s.history, { open: false, loading: false, confirmId: null })
      syncHistory(s)
    }
    historyPrev.onclick = () => session && loadHistory(session, session.history.page - 1, { focus: true })
    historyNext.onclick = () => session && loadHistory(session, session.history.page + 1, { focus: true })
    historyRetry.onclick = () => session && loadHistory(session, session.history.page, { focus: true })
    recordPreview.onclick = () => session?.review && previewRecord(session)
    recordApply.onclick = () => session?.review && applyRecord(session)
    recordCancel.onclick = () => {
      if (!session?.review || session.busy) return
      resetRecord(session, session.review)
      recordPreview.focus()
    }
    recordsToggle.onclick = () => {
      const s = session
      if (!s || s.busy) return
      if (!s.records.open) return loadRecords(s, s.records.page)
      s.recordsController?.abort()
      Object.assign(s.records, { open: false, loading: false, confirmId: null })
      syncRecords(s)
    }
    recordsPrev.onclick = () => session && loadRecords(session, session.records.page - 1, { focus: true })
    recordsNext.onclick = () => session && loadRecords(session, session.records.page + 1, { focus: true })
    recordsRetry.onclick = () => session && loadRecords(session, session.records.page, { focus: true })
    dialog.addEventListener('click', (event) => {
      if (!event.target.closest('a.dupe-book-link')) return
      if (session?.committing) event.preventDefault()
      else dialog.close()
    })
    dialog.addEventListener('cancel', (event) => {
      if (session?.committing) event.preventDefault()
    })
    dialog.addEventListener('close', () => {
      if (dialog.open) return
      end()
      for (const node of [pairs, books, evidence, groupsList, mainChoices, storageRoles, mergeFields, historyList, recordRoles, recordsList]) node.replaceChildren()
      fileResult.textContent = storageStatus.textContent = mergeStatus.textContent = historyStatus.textContent = mergeRoles.textContent = ''
      recordStatus.textContent = recordsStatus.textContent = recordVerified.textContent = ''
      say('')
      const returnTo = opener?.isConnected ? opener : null
      opener = null
      returnTo?.focus()
    })
    return {
      dialog, heading, shut, status, recovery, recoverText, rescan, setup, setupFields, library, query, cancel, scanButton,
      results, resultsHeading, summary, change, truncated, tabButtons, panel, panelNote, pairs, empty, retry, pager, prev, next, pageLabel, resultsWork,
      review, reviewHeading, reviewKind, back, books, evidence, evidenceSection, groupsNote, groupsList, groupsSection,
      fileNote, fileCheck, fileResult, mainChoices, mainSection, groupNote, groupBlocked, groupSection, dismiss, groupButton, reviewWork,
      storageSection, storageNeedsMain, storagePreview, storageStatus, storageConfirm, storageConfirmTitle, storageRoles, storageSize,
      mergeSection, mergeNeedsMain, mergePreview, mergeStatus, mergeConfirm, mergeTitle, mergeRoles, mergeFields, mergeApply,
      history, historyHeading, historyToggle, historyBody, historyStatus, historyList, historyRetry, historyPager, historyPrev, historyNext, historyPage,
      recordSection, recordNote, recordBlocked, recordNeedsMain, recordPreview, recordStatus, recordConfirm, recordTitle, recordRoles, recordVerified,
      records, recordsHeading, recordsToggle, recordsBody, recordsStatus, recordsList, recordsRetry, recordsPager, recordsPrev, recordsNext, recordsPage,
    }
  }

  function end() {
    if (!session) return
    session.controller.abort()
    session.listController?.abort()
    session.compareController?.abort()
    session.storageController?.abort()
    session.mergeController?.abort()
    session.historyController?.abort()
    session.recordController?.abort()
    session.recordsController?.abort()
    session = null
  }

  function say(text, tone = '') {
    ui.status.textContent = text
    ui.status.dataset.tone = tone
  }

  function show(s, step) {
    s.step = step
    ui.setup.hidden = step !== 'setup'
    ui.results.hidden = step !== 'results'
    ui.review.hidden = step !== 'review'
    ui.cancel.textContent = s.scan && !s.stale ? 'Back to matches' : 'Cancel'
  }

  function setBusy(s, busy) {
    s.busy = busy
    ui.dialog.setAttribute('aria-busy', String(busy))
    ui.setupFields.disabled = ui.scanButton.disabled = busy
    ui.resultsWork.disabled = ui.reviewWork.disabled = busy || s.stale
    ui.change.disabled = ui.back.disabled = ui.rescan.disabled = busy
    ui.shut.disabled = s.committing
    syncReview(s)
    syncHistory(s)
    syncRecords(s)
  }

  function syncReview(s) {
    const r = s.review
    ui.groupButton.disabled = s.busy || s.stale || !r?.canGroup || r.mainId == null
    if (!r) return
    const storable = !r.dismissed && r.canConsolidate && r.comparison === 'identical'
    const mergeable = !r.dismissed && r.canMergeMetadata
    const combinable = !r.dismissed && r.canMergeRecords
    const confirming = r.storage.preview != null
    const picking = r.merge.preview != null
    const combining = r.record.preview != null
    ui.mainSection.hidden = !((r.canGroup && !r.dismissed) || storable || mergeable || combinable)
    ui.recordSection.hidden = r.dismissed || !(r.canMergeRecords || r.recordReason)
    ui.recordNote.hidden = !combinable
    ui.recordBlocked.hidden = combinable
    const wrongMain = r.requiredMainId && r.mainId != null && !same(r.mainId, r.requiredMainId)
    ui.recordNeedsMain.hidden = !combinable || (r.mainId != null && !wrongMain)
    ui.recordNeedsMain.textContent = r.requiredMainId ? `Choose record ${r.requiredMainId} to keep its existing copies together.`
      : 'Choose the main record to keep as the listing.'
    ui.recordPreview.hidden = !combinable || combining
    ui.recordPreview.disabled = s.busy || s.stale || wrongMain || r.mainId == null || r.record.phase === 'previewing'
    ui.recordConfirm.hidden = !combining
    ui.storageSection.hidden = !storable
    ui.storageNeedsMain.hidden = r.mainId != null
    ui.storagePreview.hidden = confirming || r.storage.phase === 'done'
    ui.storagePreview.disabled = s.busy || s.stale || r.mainId == null || r.storage.phase === 'previewing'
    ui.storageConfirm.hidden = !confirming
    ui.mergeSection.hidden = !mergeable
    ui.mergeNeedsMain.hidden = r.mainId != null
    ui.mergePreview.hidden = picking
    ui.mergePreview.disabled = s.busy || s.stale || r.mainId == null || r.merge.phase === 'previewing'
    ui.mergeConfirm.hidden = !picking
    ui.mergeApply.disabled = s.busy || s.stale || !r.merge.selected.size
    ui.mergeApply.textContent = r.merge.selected.size ? `Copy ${plural(r.merge.selected.size, 'field')}` : 'Copy selected fields'
    ui.groupButton.hidden = r.dismissed || !r.canGroup
    ui.dismiss.parentElement.hidden = confirming || picking || combining
  }

  function syncRecords(s) {
    const h = s.records
    ui.records.hidden = !s.canMergeRecords
    ui.recordsToggle.disabled = s.busy
    ui.recordsToggle.textContent = h.open ? 'Hide copies' : 'Show copies'
    ui.recordsToggle.setAttribute('aria-expanded', String(h.open))
    ui.recordsBody.hidden = !h.open
    ui.recordsBody.disabled = s.busy || h.loading
    ui.recordsList.setAttribute('aria-busy', String(h.loading))
    ui.recordsRetry.hidden = !h.failed
    ui.recordsPager.hidden = h.pages <= 1
    ui.recordsPrev.disabled = h.loading || h.page <= 0
    ui.recordsNext.disabled = h.loading || h.page >= h.pages - 1
    ui.recordsPage.textContent = `Page ${h.page + 1} of ${Math.max(1, h.pages)}`
  }

  function recordSay(text, tone = '') {
    ui.recordStatus.textContent = text
    ui.recordStatus.dataset.tone = tone
  }

  function recordsSay(text, tone = '') {
    ui.recordsStatus.textContent = text
    ui.recordsStatus.dataset.tone = tone
  }

  function resetRecord(s, r, notice = '') {
    s.recordController?.abort()
    r.record = idleRecord()
    ui.recordRoles.replaceChildren()
    ui.recordVerified.textContent = ''
    recordSay(notice)
    syncReview(s)
  }

  function syncHistory(s) {
    const h = s.history
    ui.history.hidden = !s.canMergeMetadata
    ui.historyToggle.disabled = s.busy
    ui.historyToggle.textContent = h.open ? 'Hide history' : 'Show history'
    ui.historyToggle.setAttribute('aria-expanded', String(h.open))
    ui.historyBody.hidden = !h.open
    ui.historyBody.disabled = s.busy || h.loading
    ui.historyList.setAttribute('aria-busy', String(h.loading))
    ui.historyRetry.hidden = !h.failed
    ui.historyPager.hidden = h.pages <= 1
    ui.historyPrev.disabled = h.loading || h.page <= 0
    ui.historyNext.disabled = h.loading || h.page >= h.pages - 1
    ui.historyPage.textContent = `Page ${h.page + 1} of ${Math.max(1, h.pages)}`
  }

  function mergeSay(text, tone = '') {
    ui.mergeStatus.textContent = text
    ui.mergeStatus.dataset.tone = tone
  }

  function historySay(text, tone = '') {
    ui.historyStatus.textContent = text
    ui.historyStatus.dataset.tone = tone
  }

  function resetMerge(s, r, notice = '') {
    s.mergeController?.abort()
    r.merge = idleMerge()
    ui.mergeFields.replaceChildren()
    mergeSay(notice)
    syncReview(s)
  }

  function storageSay(text, tone = '') {
    ui.storageStatus.textContent = text
    ui.storageStatus.dataset.tone = tone
  }

  function resetStorage(s, r, notice = '') {
    s.storageController?.abort()
    r.storage = idleStorage()
    ui.storageRoles.replaceChildren()
    storageSay(notice)
    syncReview(s)
  }

  function recover(s, status) {
    s.stale = true
    s.listController?.abort()
    s.compareController?.abort()
    s.storageController?.abort()
    s.mergeController?.abort()
    s.recordController?.abort()
    if (s.review) Object.assign(s.review, { storage: idleStorage(), merge: idleMerge(), record: idleRecord() })
    ui.mergeFields.replaceChildren()
    ui.recordRoles.replaceChildren()
    ui.recordVerified.textContent = ''
    storageSay('')
    mergeSay('')
    recordSay('')
    ui.recoverText.textContent = status === 409
      ? 'The library changed since this scan, so these matches may be out of date. Scan again to review the latest.'
      : 'This scan has expired. Scan again to keep reviewing.'
    ui.recovery.hidden = false
    say('')
    setBusy(s, s.busy)
    show(s, s.step)
    ui.recovery.focus()
  }

  function readParams() {
    const params = { query: ui.query.value.trim(), mode: ui.setup.querySelector('input[type="radio"]:checked').value }
    if (ui.library.value) params.libraryId = Number(ui.library.value)
    return params
  }

  async function loadLibraries(s, preferred) {
    setBusy(s, true)
    say('Loading libraries…')
    const all = el('option', { value: '' }, 'All libraries')
    try {
      const result = await apiJson(`${PATH}/libraries`, { signal: s.controller.signal })
      if (!live(s)) return
      s.libraries = list(result.items)
      s.canMergeMetadata = result.canMergeMetadata === true
      s.canMergeRecords = result.canMergeRecords === true
      ui.library.replaceChildren(all, ...s.libraries.map((lib) => el('option', { value: String(lib.id) }, lib.name)))
      const pick = s.libraries.find((lib) => same(lib.id, preferred))
      ui.library.value = pick ? String(pick.id) : ''
      say('')
    } catch {
      if (!live(s)) return
      s.libraries = []
      ui.library.replaceChildren(all, preferred != null && el('option', { value: String(preferred) }, 'This library'))
      ui.library.value = preferred != null ? String(preferred) : ''
      say('Could not load library names.', 'error')
    } finally {
      if (live(s)) setBusy(s, false)
    }
  }

  async function runScan(s, params) {
    s.params = params
    s.listController?.abort()
    s.compareController?.abort()
    s.stale = false
    ui.recovery.hidden = true
    setBusy(s, true)
    say('Scanning the catalog…')
    try {
      const result = await apiJson(`${PATH}/scan`, { method: 'POST', signal: s.controller.signal, ...jsonBody(params) })
      if (!live(s)) return
      Object.assign(s, { scan: result.scan, scanned: result.scanned, counts: result.counts, truncated: Boolean(result.truncated), review: null })
      renderSummary(s)
      setBusy(s, false)
      say('')
      show(s, 'results')
      ui.resultsHeading.focus()
      const first = CATEGORIES.find(([key]) => key !== 'dismissed' && s.counts[key] > 0)?.[0] ?? 'duplicates'
      loadPage(s, first, 0)
    } catch (error) {
      if (!live(s)) return
      setBusy(s, false)
      say(problem(error.status), 'error')
      ui.status.focus()
    }
  }

  function renderSummary(s) {
    const { libraryId, query, mode } = s.params
    const lib = libraryId == null ? 'All libraries' : s.libraries.find((l) => same(l.id, libraryId))?.name
    ui.summary.textContent = [
      `Scanned ${plural(s.scanned, 'book')}`, lib, query && `“${query}”`, `${MODES.find(([key]) => key === mode)[1]} matching`,
    ].filter(Boolean).join(' · ')
    ui.truncated.hidden = !s.truncated
    renderTabs(s)
  }

  function renderTabs(s) {
    for (const [key, tab] of ui.tabButtons) {
      const selected = key === s.category
      tab.setAttribute('aria-selected', String(selected))
      tab.tabIndex = selected ? 0 : -1
      tab.querySelector('.dupe-count').textContent = (s.counts[key] ?? 0).toLocaleString()
    }
    ui.panel.setAttribute('aria-labelledby', ui.tabButtons.get(s.category).id)
  }

  async function loadPage(s, key, page, focusPanel = false) {
    s.listController?.abort()
    const controller = (s.listController = new AbortController())
    const current = () => live(s) && controller === s.listController
    s.category = key
    renderTabs(s)
    ui.panelNote.textContent = category(key)[2]
    ui.pairs.setAttribute('aria-busy', 'true')
    ui.pairs.replaceChildren()
    ui.empty.hidden = false
    ui.empty.textContent = 'Loading matches…'
    ui.pager.hidden = true
    ui.prev.disabled = ui.next.disabled = true
    ui.retry.hidden = true
    try {
      const result = await apiJson(`${PATH}/${encodeURIComponent(s.scan)}?category=${encodeURIComponent(key)}&page=${Math.max(0, page)}`,
        { signal: AbortSignal.any([s.controller.signal, controller.signal]) })
      if (!current()) return
      if (!result.items.length && result.page > 0) return loadPage(s, key, result.page - 1, focusPanel)
      Object.assign(s, { page: result.page, hasMore: Boolean(result.hasMore), items: result.items, counts: result.counts })
      renderTabs(s)
      renderPairs(s)
      if (focusPanel) ui.panel.focus()
    } catch (error) {
      if (!current()) return
      ui.pairs.removeAttribute('aria-busy')
      if (error.status === 404 || error.status === 409) return recover(s, error.status)
      s.items = []
      renderPairs(s)
      ui.empty.textContent = 'Could not load these matches.'
      ui.retry.hidden = false
    }
  }

  function renderPairs(s) {
    ui.pairs.removeAttribute('aria-busy')
    ui.pairs.replaceChildren(...s.items.map((item) => pairRow(s, item)))
    ui.empty.hidden = s.items.length > 0
    ui.empty.textContent = category(s.category)[3]
    ui.pager.hidden = s.page === 0 && !s.hasMore
    ui.prev.disabled = s.page <= 0
    ui.next.disabled = !s.hasMore
    ui.pageLabel.textContent = `Page ${s.page + 1}`
  }

  function pairRow(s, item) {
    const [a, b] = item.books
    const which = ` “${a.title}” and “${b.title}”`
    const open = el('button', { type: 'button', className: 'btn btn-primary btn-small' }, 'Review', hidden(which))
    open.onclick = () => startReview(s, item)
    const toggle = el('button', { type: 'button', className: 'btn btn-ghost btn-small' },
      s.category === 'dismissed' ? 'Restore' : 'Dismiss', hidden(which))
    toggle.onclick = () => toggleDismiss(s, item)
    return el('li', { className: 'dupe-pair', 'data-pair': pairKey(item) },
      el('div', { className: 'dupe-pair-books' },
        bookSummary(a), el('span', { className: 'dupe-vs', 'aria-hidden': 'true' }, '&'), bookSummary(b)),
      reasonList(item.reasons),
      el('div', { className: 'dupe-pair-actions' }, toggle, open))
  }

  function cover(book) {
    const node = el('div', { className: 'cover', 'aria-hidden': 'true' }, el('img', { alt: '' }), el('span', { className: 'cover-fallback' }))
    mountCover(node, book.id, book.title)
    return node
  }

  const bookLink = (book) => el('a', { className: 'dupe-book-link', href: `/#/book/${encodeURIComponent(book.id)}` }, book.title || 'Untitled book')

  function bookSummary(book) {
    return el('div', { className: 'dupe-book' }, cover(book),
      el('div', { className: 'dupe-book-text' }, bookLink(book),
        el('p', { className: 'dupe-meta' }, [names(book.authors), formatsOf(book), book.libraryName].filter(Boolean).join(' · '))))
  }

  function reasonList(reasons) {
    if (!list(reasons).length) return null
    return el('ul', { className: 'dupe-reasons', 'aria-label': 'Shared evidence' }, ...reasons.map((r) => el('li', {}, r)))
  }

  async function startReview(s, item) {
    if (s.busy) return
    s.compareController?.abort()
    s.storageController?.abort()
    s.mergeController?.abort()
    s.recordController?.abort()
    setBusy(s, true)
    say('Loading comparison…')
    try {
      const result = await post(s, { ids: item.ids, action: 'review' })
      if (!live(s)) return
      s.review = { item: result.item, canGroup: Boolean(result.canGroup), canConsolidate: Boolean(result.canConsolidate),
        canMergeMetadata: result.canMergeMetadata === true, revision: result.revision, groups: list(result.groups),
        canMergeRecords: result.canMergeRecords === true, recordReason: result.recordReason || '', requiredMainId: result.requiredMainId,
        dismissed: s.category === 'dismissed', mainId: null, comparison: null, storage: idleStorage(), merge: idleMerge(), record: idleRecord() }
      renderReview(s)
      say('')
      show(s, 'review')
      ui.reviewHeading.focus()
    } catch (error) {
      if (!live(s)) return
      if (error.status === 404 || error.status === 409) return recover(s, error.status)
      say(problem(error.status), 'error')
      ui.status.focus()
    } finally {
      if (live(s)) setBusy(s, false)
    }
  }

  function renderReview(s) {
    const { item, groups, canGroup, dismissed } = s.review
    const [a, b] = item.books
    ui.reviewKind.textContent = [category(item.category)?.[1], dismissed && 'Dismissed by you'].filter(Boolean).join(' · ')

    const facts = FACTS
      .map(([label, read]) => ({ label, read, differs: norm(read(a)) !== norm(read(b)) }))
      .filter((fact) => fact.read(a) || fact.read(b))
    const titleDiffers = norm(a.title) !== norm(b.title)
    ui.books.replaceChildren(...[a, b].map((book) => compareCard(book, facts, titleDiffers)))

    ui.evidence.replaceChildren(...list(item.reasons).map((r) => el('li', {}, r)))
    ui.evidenceSection.hidden = !list(item.reasons).length

    ui.groupsSection.hidden = !groups.length
    ui.groupsNote.textContent = groups.length === 1
      ? 'One of these books is already grouped with other editions. Grouping brings that whole group along.'
      : 'Both books are already in groups. Grouping joins them, along with every edition below.'
    ui.groupsList.replaceChildren(...groups.map((g) => el('li', {}, plural(g.titles.length, 'edition'), ': ', g.titles.join(' · '))))

    const comparable = sharesFormat(a, b)
    ui.fileNote.textContent = comparable
      ? 'Check whether the primary files are byte-for-byte identical. Large files can take a while.'
      : 'Byte comparison requires matching primary file formats.'
    ui.fileCheck.hidden = !comparable
    ui.fileCheck.disabled = false
    ui.fileResult.textContent = ''
    ui.fileResult.dataset.tone = ''

    ui.groupSection.hidden = dismissed
    ui.groupNote.hidden = !canGroup
    ui.groupBlocked.hidden = canGroup
    ui.mainChoices.replaceChildren(...[a, b].map((book) => {
      const input = el('input', { type: 'radio', name: `${uid}-main`, value: String(book.id) })
      input.onchange = () => changeMain(s, book.id)
      return el('label', { className: 'dupe-main-choice' }, input,
        el('span', {}, el('span', { className: 'dupe-main-title' }, book.title),
          el('span', { className: 'dupe-meta' }, [formatsOf(book), book.filename, book.publishedYear, book.libraryName, 'Record ' + book.id].filter(Boolean).join(' · '))))
    }))
    ui.dismiss.textContent = dismissed ? 'Restore' : 'Dismiss'
    ui.recordBlocked.textContent = s.review.recordReason
    ui.storageRoles.replaceChildren()
    ui.mergeFields.replaceChildren()
    ui.recordRoles.replaceChildren()
    ui.recordVerified.textContent = ''
    storageSay('')
    mergeSay('')
    recordSay('')
    syncReview(s)
  }

  function changeMain(s, id) {
    const r = s.review
    r.mainId = id
    if (r.storage.phase === 'previewing' || r.storage.preview) {
      resetStorage(s, r, 'The main record changed, so that preview no longer applies. Preview again to check the new arrangement.')
    }
    if (r.merge.phase === 'previewing' || r.merge.preview) {
      resetMerge(s, r, 'The main record changed, so that preview no longer applies. Preview again to see what would be copied.')
    }
    if (r.record.phase === 'previewing' || r.record.preview) {
      resetRecord(s, r, 'The main record changed, so that preview no longer applies. Preview again to check the combined listing.')
    }
    syncReview(s)
  }

  function compareCard(book, facts, titleDiffers) {
    const titleId = `${uid}-card-${book.id}`
    const card = el('article', { className: 'dupe-card', 'aria-labelledby': titleId },
      el('div', { className: 'dupe-card-head' }, cover(book),
        el('h4', { id: titleId, className: titleDiffers ? 'dupe-card-title is-different' : 'dupe-card-title' },
          bookLink(book), titleDiffers && hidden(' (title differs)'))),
      el('dl', { className: 'dupe-facts' }, ...facts.map((fact) => el('div', { className: fact.differs ? 'is-different' : '' },
        el('dt', {}, fact.label),
        el('dd', {}, fact.read(book) || '—', fact.differs && hidden(' (differs)'))))))
    card.style.setProperty('--rows', String(facts.length + 1))
    return card
  }

  function showResults(s, notice) {
    const key = s.review && pairKey(s.review.item)
    s.compareController?.abort()
    s.storageController?.abort()
    s.mergeController?.abort()
    s.recordController?.abort()
    s.review = null
    show(s, 'results')
    if (notice) {
      say(notice)
      return ui.status.focus()
    }
    const row = key && [...ui.pairs.children].find((li) => li.dataset.pair === key)
    ;(row?.querySelector('.btn-primary') ?? ui.resultsHeading).focus()
  }

  async function compareFiles(s) {
    const r = s.review
    s.compareController?.abort()
    const controller = (s.compareController = new AbortController())
    const current = () => live(s) && s.review === r && controller === s.compareController
    r.comparison = null
    resetStorage(s, r)
    ui.fileCheck.disabled = true
    ui.fileResult.dataset.tone = ''
    ui.fileResult.textContent = 'Comparing primary files…'
    try {
      const result = await post(s, { ids: r.item.ids, action: 'compare' }, AbortSignal.any([s.controller.signal, controller.signal]))
      if (!current()) return
      r.comparison = result.comparison
      ui.fileResult.textContent = COMPARISON[result.comparison](result.reason)
      ui.fileResult.dataset.tone = result.comparison
      syncReview(s)
    } catch (error) {
      if (!current()) return
      if (error.status === 404 || error.status === 409) return recover(s, error.status)
      ui.fileResult.textContent = 'Could not compare the files. Try again.'
      ui.fileResult.dataset.tone = 'error'
    } finally {
      if (current()) ui.fileCheck.disabled = false
    }
  }

  function rolesFor(r, mainId) {
    const [a, b] = r.item.books
    return same(a.id, mainId) ? [a, b] : [b, a]
  }

  function storageRole(label, book, note) {
    return el('div', { className: 'dupe-storage-role' },
      el('dt', {}, label),
      el('dd', {}, el('span', { className: 'dupe-main-title' }, book.title || 'Untitled book'),
        el('span', { className: 'dupe-meta' }, [libraryLabel(book), formatsOf(book)].filter(Boolean).join(' · ')),
        el('span', { className: 'dupe-meta' }, note)))
  }

  async function previewStorage(s) {
    const r = s.review
    if (s.busy || s.stale || !r.canConsolidate || r.comparison !== 'identical' || r.mainId == null) return
    s.storageController?.abort()
    const controller = (s.storageController = new AbortController())
    const mainId = r.mainId
    const current = () => live(s) && s.review === r && controller === s.storageController && same(r.mainId, mainId)
    r.storage = { phase: 'previewing', preview: null }
    storageSay('Checking whether these files can share storage…')
    ui.storageStatus.focus()
    syncReview(s)
    try {
      const result = await post(s, { ids: r.item.ids, mainId, action: 'storage-preview' }, AbortSignal.any([s.controller.signal, controller.signal]))
      if (!current()) return
      if (result.status !== 'ready' || !result.revision) {
        r.storage = idleStorage()
        storageSay(`Storage can’t be consolidated. ${result.reason || 'The server’s filesystem doesn’t support copy-on-write for these files.'} Nothing was changed.`, 'error')
        return syncReview(s)
      }
      r.storage = { phase: 'confirm', preview: { mainId, revision: result.revision } }
      const [main, copy] = rolesFor(r, mainId)
      ui.storageRoles.replaceChildren(
        storageRole('Source file', main, 'Both files will use this copy’s data blocks.'),
        storageRole('File to share storage', copy, 'Keeps its own path and uses the source file’s data blocks.'))
      ui.storageSize.textContent = Number.isFinite(result.bytes) && result.bytes > 0
        ? `Each file is ${fileSize(result.bytes)}. Any space recovered depends on the filesystem and its snapshots.`
        : 'How much space this frees depends on the filesystem, and it may be none.'
      storageSay('')
      syncReview(s)
      ui.storageConfirm.scrollIntoView({ block: 'nearest' })
      ui.storageConfirmTitle.focus({ preventScroll: true })
    } catch (error) {
      if (!current()) return
      if (error.status === 404 || error.status === 409) return recover(s, error.status)
      r.storage = idleStorage()
      storageSay(error.status ? problem(error.status) : 'Could not check storage. Try again.', 'error')
      syncReview(s)
    }
  }

  async function applyStorage(s) {
    const r = s.review
    const preview = r.storage.preview
    if (s.busy || s.stale || !preview) return
    if (!same(r.mainId, preview.mainId)) {
      resetStorage(s, r, 'The main record changed, so that preview no longer applies. Preview again to check the new arrangement.')
      return ui.storagePreview.focus()
    }
    const [main, copy] = rolesFor(r, preview.mainId)
    r.storage.phase = 'applying'
    s.committing = true
    storageSay('Consolidating storage… Keep this window open.')
    ui.storageStatus.focus()
    setBusy(s, true)
    let result
    let failure
    try {
      result = await apiJson(reviewPath(s), { method: 'POST',
        ...jsonBody({ ids: r.item.ids, mainId: preview.mainId, revision: preview.revision, action: 'storage-apply' }) })
    } catch (error) {
      failure = error
    }
    s.committing = false
    const uncertain = failure && (!failure.status || failure.status >= 500)
    const done = `“${copy.title}” in ${libraryLabel(copy)} now shares file storage with the source in ${libraryLabel(main)}.`
    const unknown = 'Couldn’t confirm the storage change. Check the library server log before retrying.'
    if (!live(s) || s.review !== r) {
      if (state.user === s.account && (result?.status === 'consolidated' || result?.status === 'review' || uncertain))
        toast(result?.status === 'consolidated' ? done : result?.reason || unknown)
      return
    }
    r.storage = idleStorage()
    ui.storageRoles.replaceChildren()
    setBusy(s, false)
    if (failure) {
      if (failure.status === 404 || failure.status === 409) return recover(s, failure.status)
      storageSay(uncertain ? unknown : problem(failure.status), 'error')
      return ui.storageStatus.focus()
    }
    if (result.status === 'review') {
      r.storage.phase = 'done'
      storageSay(result.reason || unknown, 'error')
      syncReview(s)
      return ui.storageStatus.focus()
    }
    if (result.status === 'consolidated') {
      r.storage.phase = 'done'
      storageSay(done, 'done')
      syncReview(s)
    } else if (result.status === 'unavailable') {
      storageSay(`Storage wasn’t consolidated. ${result.reason || 'The server’s filesystem doesn’t support copy-on-write for these files.'} Both books are unchanged.`, 'error')
    } else storageSay(unknown, 'error')
    ui.storageStatus.focus()
  }

  async function previewMerge(s, notice = '') {
    const r = s.review
    if (s.busy || s.stale || !r.canMergeMetadata || r.mainId == null) return
    s.mergeController?.abort()
    const controller = (s.mergeController = new AbortController())
    const mainId = r.mainId
    const current = () => live(s) && s.review === r && controller === s.mergeController && !controller.signal.aborted && same(r.mainId, mainId)
    r.merge = { ...idleMerge(), phase: 'previewing' }
    ui.mergeFields.replaceChildren()
    mergeSay('Checking which details can be copied…')
    ui.mergeStatus.focus()
    syncReview(s)
    try {
      const result = await post(s, { ids: r.item.ids, action: 'metadata-preview', mainId }, AbortSignal.any([s.controller.signal, controller.signal]))
      if (!current()) return
      const fields = list(result.fields)
      if (!fields.length) {
        r.merge = idleMerge()
        mergeSay('No missing details or new list entries can be copied in this direction.')
        return syncReview(s)
      }
      r.merge = { phase: 'confirm', preview: { ...result, mainId, fields }, selected: new Set() }
      ui.mergeRoles.textContent = readyFields(fields).length
        ? `From “${titleOf(result.source)}” into the main record, “${titleOf(result.target)}”.`
        : `Every field “${titleOf(result.source)}” could fill is locked on “${titleOf(result.target)}”, so nothing can be copied.`
      ui.mergeFields.replaceChildren(...fields.map((field, i) => merge.pickRow(field, `${uid}-pick-${i}`, (checked) => {
        if (checked) r.merge.selected.add(field.key)
        else r.merge.selected.delete(field.key)
        syncReview(s)
      })))
      mergeSay(notice, notice && 'error')
      syncReview(s)
      ui.mergeConfirm.scrollIntoView({ block: 'nearest' })
      ui.mergeTitle.focus({ preventScroll: true })
    } catch (error) {
      if (!current()) return
      if (error.status === 404 || error.status === 409) return recover(s, error.status)
      r.merge = idleMerge()
      mergeSay(error.status ? problem(error.status) : 'Could not preview the metadata. Try again.', 'error')
      syncReview(s)
    }
  }

  async function applyMerge(s) {
    const r = s.review
    const { preview, selected } = r.merge
    if (s.busy || s.stale || !preview || !selected.size) return
    const fields = readyFields(preview.fields).filter((f) => selected.has(f.key)).map((f) => f.key)
    const ids = r.item.ids
    r.merge.phase = 'applying'
    s.committing = true
    mergeSay('Copying details… Keep this window open.')
    ui.mergeStatus.focus()
    setBusy(s, true)
    let result
    let failure
    try {
      result = await apiJson(reviewPath(s), { method: 'POST',
        ...jsonBody({ ids, action: 'metadata-apply', mainId: preview.mainId, revision: preview.revision, fields }) })
    } catch (error) {
      failure = error
    }
    s.committing = false
    const uncertain = failure && (!failure.status || failure.status >= 500)
    const done = `Copied ${plural(fields.length, 'field')} from “${titleOf(preview.source)}” into “${titleOf(preview.target)}”.`
    if ((result || uncertain) && state.user === s.account) onGrouped({ mainId: preview.target.id, ids })
    if (!live(s) || s.review !== r) {
      if (state.user === s.account && (result || uncertain)) toast(result ? done : 'Couldn’t confirm the metadata merge. Check the merge history before retrying.')
      return
    }
    setBusy(s, false)
    if (result) return toHistory(s, `${done} Scan again to see matches with the updated details.`, 'done')
    if (uncertain) return toHistory(s, 'Couldn’t confirm whether the details were copied. Check the latest merge below before trying again.', 'error')
    if (failure.status === 404) return recover(s, 404)
    if (failure.status === 409) return previewMerge(s, 'These books changed since the preview, so nothing was copied. Check the latest values and choose again.')
    r.merge.phase = 'confirm'
    mergeSay(problem(failure.status), 'error')
    syncReview(s)
    ui.mergeStatus.focus()
  }

  function invalidate(s) {
    s.stale = true
    s.listController?.abort()
    s.compareController?.abort()
    s.storageController?.abort()
    s.mergeController?.abort()
    s.recordController?.abort()
    s.review = null
    ui.recovery.hidden = true
    ui.mergeFields.replaceChildren()
    ui.recordRoles.replaceChildren()
    ui.recordVerified.textContent = ''
  }

  function toHistory(s, notice, tone) {
    invalidate(s)
    show(s, 'setup')
    say('')
    loadHistory(s, 0, { notice, tone })
    ui.history.scrollIntoView({ block: 'start' })
    ui.historyHeading.focus({ preventScroll: true })
  }

  async function loadHistory(s, page, { focus = false, notice = '', tone = '' } = {}) {
    s.historyController?.abort()
    const controller = (s.historyController = new AbortController())
    const current = () => live(s) && controller === s.historyController && !controller.signal.aborted
    const h = s.history
    Object.assign(h, { open: true, loading: true, failed: false, confirmId: null })
    historySay('Loading merge history…')
    syncHistory(s)
    try {
      const result = await apiJson(`${PATH}/merges?page=${Math.max(0, page)}`, { signal: AbortSignal.any([s.controller.signal, controller.signal]) })
      if (!current()) return
      if (!list(result.items).length && result.page > 0) return loadHistory(s, result.page - 1, { focus, notice, tone })
      Object.assign(h, { loading: false, page: result.page, pages: result.pages, total: result.total, items: list(result.items) })
      renderHistory(s)
      if (notice) {
        historySay(notice, tone)
        ui.historyStatus.focus()
      } else {
        historySay(h.total ? '' : 'No metadata merges yet.')
        if (focus) ui.historyHeading.focus()
      }
    } catch {
      if (!current()) return
      Object.assign(h, { loading: false, failed: true, items: [] })
      renderHistory(s)
      historySay([notice, 'Could not load merge history.'].filter(Boolean).join(' '), 'error')
      if (focus || notice) ui.historyStatus.focus()
    }
  }

  const historyRow = (id) => [...ui.historyList.children].find((li) => li.dataset.merge === String(id))

  function renderHistory(s) {
    const h = s.history
    ui.historyList.replaceChildren(...h.items.map((item, i) => merge.historyItem(item, {
      id: `${uid}-past-${i}`,
      confirming: h.confirmId != null && same(h.confirmId, item.id),
      ask: () => askUndo(s, item.id),
      cancel: () => askUndo(s, null, item.id),
      confirm: () => undo(s, item),
    })))
    syncHistory(s)
  }

  function askUndo(s, id, from = id) {
    if (!live(s) || s.busy) return
    s.history.confirmId = id
    renderHistory(s)
    const row = historyRow(from)
    ;(id == null ? row?.querySelector('.dupe-history-actions .btn') : row?.querySelector('h5'))?.focus()
  }

  async function undo(s, item) {
    const h = s.history
    const ready = readyFields(item.fields)
    if (!live(s) || s.busy || !ready.length) return
    s.committing = true
    setBusy(s, true)
    historySay('Undoing the merge… Keep this window open.')
    ui.historyStatus.focus()
    let result
    let failure
    try {
      result = await apiJson(`${PATH}/merges/undo`, { method: 'POST', ...jsonBody({ id: item.id, revision: item.revision }) })
    } catch (error) {
      failure = error
    }
    s.committing = false
    const restored = result ? ready.filter((f) => list(result.fields).some((g) => g.key === f.key && g.status === 'undone')).length : 0
    const done = restored
      ? `Restored ${plural(restored, 'field')} on “${titleOf(item.target)}”.`
      : 'Nothing was restored. Those fields were edited or locked since.'
    if (restored && state.user === s.account) onGrouped({ mainId: item.target.id, ids: [item.source.id, item.target.id] })
    if (!live(s)) {
      if (result && state.user === s.account) toast(done)
      return
    }
    h.confirmId = null
    setBusy(s, false)
    if (failure) {
      const uncertain = !failure.status || failure.status >= 500
      if (uncertain || failure.status === 404 || failure.status === 409) {
        return loadHistory(s, h.page, { tone: 'error', notice: uncertain
          ? 'Couldn’t confirm the undo. Check the refreshed history before trying again.'
          : 'This merge changed since the history loaded, so nothing was undone. Check the updated fields.' })
      }
      renderHistory(s)
      historySay(problem(failure.status), 'error')
      return ui.historyStatus.focus()
    }
    h.items = h.items.map((entry) => (same(entry.id, result.id) ? result : entry))
    const hadScan = restored && s.scan && !s.stale
    if (hadScan) {
      invalidate(s)
      show(s, 'setup')
    }
    renderHistory(s)
    historySay(hadScan ? `${done} Scan again to see the latest matches.` : done, restored ? 'done' : 'error')
    ui.historyStatus.focus()
  }

  async function previewRecord(s, notice = '') {
    const r = s.review
    if (s.busy || s.stale || r.dismissed || !r.canMergeRecords || r.mainId == null) return
    s.recordController?.abort()
    const controller = (s.recordController = new AbortController())
    const mainId = r.mainId
    const current = () => live(s) && s.review === r && controller === s.recordController && !controller.signal.aborted && same(r.mainId, mainId)
    r.record = { phase: 'previewing', preview: null }
    ui.recordRoles.replaceChildren()
    ui.recordVerified.textContent = ''
    recordSay('Comparing the contents of both copies… Larger books and audiobooks may take a minute.')
    ui.recordStatus.focus()
    syncReview(s)
    try {
      const result = await post(s, { ids: r.item.ids, mainId, action: 'record-preview' }, AbortSignal.any([s.controller.signal, controller.signal]))
      if (!current()) return
      const verified = verifiedText(result.verification)
      if (!verified) {
        r.record = idleRecord()
        recordSay(recordProblem(422, false), 'error')
        return syncReview(s)
      }
      r.record = { phase: 'confirm', preview: { mainId, revision: result.revision, main: result.main, copy: result.copy } }
      ui.recordRoles.replaceChildren(
        fileRole('Main listing', result.main, 'The catalog lists the book under this record.'),
        fileRole('Copy', result.copy, 'Joins the main listing as another file.'))
      ui.recordVerified.textContent = verified
      recordSay(notice, notice && 'error')
      syncReview(s)
      ui.recordConfirm.scrollIntoView({ block: 'nearest' })
      ui.recordTitle.focus({ preventScroll: true })
    } catch (error) {
      if (!current()) return
      if (error.status === 404 || error.status === 409) return recover(s, error.status)
      r.record = idleRecord()
      recordSay(recordProblem(error.status, false) || (error.status ? problem(error.status) : 'Could not compare the copies. Try again.'), 'error')
      syncReview(s)
    }
  }

  async function applyRecord(s) {
    const r = s.review
    const preview = r.record.preview
    if (s.busy || s.stale || !preview) return
    if (!same(r.mainId, preview.mainId)) {
      resetRecord(s, r, 'The main record changed, so that preview no longer applies. Preview again to check the combined listing.')
      return ui.recordPreview.focus()
    }
    const ids = r.item.ids
    r.record.phase = 'applying'
    s.committing = true
    recordSay('Checking both copies again, then combining… Keep this window open.')
    ui.recordStatus.focus()
    setBusy(s, true)
    let result
    let failure
    try {
      result = await apiJson(reviewPath(s), { method: 'POST',
        ...jsonBody({ ids, mainId: preview.mainId, revision: preview.revision, action: 'record-apply' }) })
    } catch (error) {
      failure = error
    }
    s.committing = false
    const uncertain = failure && (!failure.status || failure.status >= 500)
    const done = `“${preview.copy.filename}” is now listed under “${titleOf(preview.main)}”. Both files are kept.`
    const unknown = 'Couldn’t confirm whether the copies were combined. Check combined copies before trying again.'
    if ((result || uncertain) && state.user === s.account) onGrouped({ mainId: preview.mainId, ids })
    if (!live(s) || s.review !== r) {
      if (state.user === s.account && (result || uncertain)) toast(result ? done : unknown)
      return
    }
    setBusy(s, false)
    if (result) return toRecords(s, `${done} Scan again to see the latest matches.`, 'done')
    if (uncertain) return toRecords(s, unknown, 'error')
    if (failure.status === 404) return recover(s, 404)
    if (failure.status === 409) return previewRecord(s, 'These books changed since the preview, so nothing was combined. Check the updated preview.')
    const rejected = recordProblem(failure.status, true)
    if (rejected) {
      resetRecord(s, r, rejected)
      ui.recordStatus.dataset.tone = 'error'
      return ui.recordStatus.focus()
    }
    r.record.phase = 'confirm'
    recordSay(problem(failure.status), 'error')
    syncReview(s)
    ui.recordStatus.focus()
  }

  function toRecords(s, notice, tone) {
    invalidate(s)
    s.canMergeRecords = true
    show(s, 'setup')
    say('')
    loadRecords(s, 0, { notice, tone })
    ui.records.scrollIntoView({ block: 'start' })
    ui.recordsHeading.focus({ preventScroll: true })
  }

  async function loadRecords(s, page, { focus = false, notice = '', tone = '' } = {}) {
    s.recordsController?.abort()
    const controller = (s.recordsController = new AbortController())
    const current = () => live(s) && controller === s.recordsController && !controller.signal.aborted
    const h = s.records
    Object.assign(h, { open: true, loading: true, failed: false, confirmId: null })
    recordsSay('Loading combined copies…')
    syncRecords(s)
    try {
      const result = await apiJson(`${PATH}/records?page=${Math.max(0, page)}`, { signal: AbortSignal.any([s.controller.signal, controller.signal]) })
      if (!current()) return
      if (!list(result.items).length && result.page > 0) return loadRecords(s, result.page - 1, { focus, notice, tone })
      Object.assign(h, { loading: false, page: result.page, pages: result.pages, total: result.total, items: list(result.items) })
      renderRecords(s)
      if (notice) {
        recordsSay(notice, tone)
        ui.recordsStatus.focus()
      } else {
        recordsSay(h.total ? '' : 'No combined copies.')
        if (focus) ui.recordsHeading.focus()
      }
    } catch {
      if (!current()) return
      Object.assign(h, { loading: false, failed: true, items: [] })
      renderRecords(s)
      recordsSay([notice, 'Could not load combined copies.'].filter(Boolean).join(' '), 'error')
      if (focus || notice) ui.recordsStatus.focus()
    }
  }

  function renderRecords(s) {
    const h = s.records
    ui.recordsList.replaceChildren(...h.items.map((item, i) => recordHistoryItem(item, {
      id: `${uid}-combined-${i}`,
      confirming: h.confirmId != null && same(h.confirmId, item.id),
      ask: () => askSeparate(s, item.id),
      cancel: () => askSeparate(s, null, item.id),
      confirm: () => separate(s, item),
    })))
    syncRecords(s)
  }

  function askSeparate(s, id, from = id) {
    if (!live(s) || s.busy || s.records.loading) return
    s.records.confirmId = id
    renderRecords(s)
    const row = [...ui.recordsList.children].find((li) => li.dataset.record === String(from))
    ;(id == null ? row?.querySelector('.dupe-history-actions .btn') : row?.querySelector('h5'))?.focus()
  }

  async function separate(s, item) {
    const h = s.records
    if (!live(s) || s.busy || h.loading) return
    s.committing = true
    setBusy(s, true)
    recordsSay('Separating the listings… Keep this window open.')
    ui.recordsStatus.focus()
    let failure
    try {
      await apiJson(`${PATH}/records/undo`, { method: 'POST', ...jsonBody({ id: item.id, revision: item.revision }) })
    } catch (error) {
      failure = error
    }
    s.committing = false
    const uncertain = failure && (!failure.status || failure.status >= 500)
    const done = `“${item.copy.filename}” has its own listing again.`
    if ((!failure || uncertain) && state.user === s.account) onGrouped({ mainId: item.main.id, ids: [item.main.id, item.copy.id] })
    if (!live(s)) {
      if (!failure && state.user === s.account) toast(done)
      return
    }
    h.confirmId = null
    setBusy(s, false)
    if (failure && !uncertain && failure.status !== 404 && failure.status !== 409) {
      renderRecords(s)
      recordsSay(problem(failure.status), 'error')
      return ui.recordsStatus.focus()
    }
    const hadScan = (!failure || uncertain) && s.scan && !s.stale
    if (hadScan) {
      invalidate(s)
      show(s, 'setup')
    }
    if (failure) {
      return loadRecords(s, h.page, { tone: 'error', notice: uncertain
        ? 'Couldn’t confirm the undo. Check the refreshed list before trying again.'
        : 'This combination changed since the list loaded, so nothing was undone. Check the refreshed list.' })
    }
    loadRecords(s, h.page, { tone: 'done', notice: hadScan ? `${done} Scan again to see the latest matches.` : done })
  }

  async function toggleDismiss(s, item) {
    if (s.busy) return
    const restore = s.category === 'dismissed'
    const [a, b] = item.books
    setBusy(s, true)
    say(restore ? 'Restoring…' : 'Dismissing…')
    try {
      const result = await post(s, { ids: item.ids, action: restore ? 'restore' : 'dismiss' })
      if (!live(s)) return
      s.counts = result.counts
      setBusy(s, false)
      showResults(s, restore
        ? `Restored “${a.title}” and “${b.title}”.`
        : `Dismissed “${a.title}” and “${b.title}” for you. Restore them from Dismissed at any time.`)
      loadPage(s, s.category, s.page)
    } catch (error) {
      if (!live(s)) return
      setBusy(s, false)
      if (error.status === 404 || error.status === 409) return recover(s, error.status)
      say(problem(error.status), 'error')
      ui.status.focus()
    }
  }

  async function group(s) {
    const r = s.review
    if (s.busy || !r.canGroup || r.mainId == null) return
    const { ids, books } = r.item
    const main = books.find((book) => same(book.id, r.mainId))
    s.committing = true
    setBusy(s, true)
    say('Grouping…')
    let result
    let failure
    try {
      result = await apiJson(reviewPath(s), { method: 'POST', ...jsonBody({ ids, action: 'group', revision: r.revision, mainId: r.mainId }) })
    } catch (error) {
      failure = error
    }
    s.committing = false
    const done = `Grouped with “${main.title}” as the main edition.`
    if (result && state.user === s.account) onGrouped({ mainId: result.mainId, ids })
    if (!live(s)) {
      if (result) toast(done)
      return
    }
    setBusy(s, false)
    if (failure) {
      if (failure.status === 404 || failure.status === 409) return recover(s, failure.status)
      say(problem(failure.status), 'error')
      return ui.status.focus()
    }
    s.counts = result.counts
    showResults(s, done)
    loadPage(s, s.category, s.page)
  }

  function open(libraryId) {
    if (!state.user) return
    ui ??= build()
    if (ui.dialog.open) ui.dialog.close()
    end()
    opener = document.activeElement
    session = {
      account: state.user, controller: new AbortController(), libraries: [], params: null, scan: null, scanned: 0,
      counts: {}, truncated: false, category: 'duplicates', page: 0, hasMore: false, items: [], review: null,
      busy: false, committing: false, stale: false, step: 'setup', listController: null, compareController: null, storageController: null,
      canMergeMetadata: false, history: idleHistory(), mergeController: null, historyController: null,
      canMergeRecords: false, records: idleHistory(), recordController: null, recordsController: null,
    }
    ui.historyList.replaceChildren()
    ui.recordsList.replaceChildren()
    historySay('')
    recordsSay('')
    ui.query.value = ''
    ui.setup.querySelector('input[value="balanced"]').checked = true
    ui.library.replaceChildren(el('option', { value: '' }, 'All libraries'))
    ui.recovery.hidden = true
    show(session, 'setup')
    ui.dialog.showModal()
    ui.heading.focus()
    loadLibraries(session, libraryId)
  }

  function close() {
    if (ui?.dialog.open) ui.dialog.close()
    else end()
  }

  return { open, close }
}
