const counts = () => ({ copied: 0, hidden: 0, external: 0, ready: 0, review: 0, skipped: 0, unsupported: 0 })

const decisions = new Set(['review', 'skipped'])
// Keep source IDs and revision tokens out of the downloadable report.
const reports = new WeakMap()
const statusOf = item => item.hidden ? 'hidden' : item.external ? 'external' : item.status

function changed() {
  throw Object.assign(new Error('The source or destination changed during the check. Preview again.'), { status: 409 })
}

export async function checkLibrary(view, preview, signal, progress, verifyFiles = false) {
  const rows = []
  const index = new Map()
  const totals = { ebook: counts(), audio: counts() }
  const supplements = counts()
  let supplemented = 0
  const titles = new Set()
  let extraFiles = 0
  const signatures = []
  const integrity = { verified: 0, missing: 0, damaged: 0, changed: 0, unavailable: 0 }
  async function read(page, verify = false) {
    signal.throwIfAborted()
    const next = await preview(page, verify)
    signal.throwIfAborted()
    if (!view.reportScope || next.reportScope !== view.reportScope || next.page !== page ||
        next.total !== view.total || next.pages !== view.pages) changed()
    return next.items
  }
  const signature = items => JSON.stringify(items.map(item =>
    [item.itemId, item.kind, item.revision, item.status, item.hidden, item.external, item.extraFiles, item.supplementary === true]))
  for (let page = 0; page < view.pages; page++) {
    const items = await read(page)
    const pageTitles = new Set()
    const editions = new Set()
    for (const item of items) {
      // Library servers use book.file IDs, while Audiobookshelf formats and supplements share the item UUID.
      const titleId = item.itemId.split('.')[0]
      const key = item.kind + ':' + item.itemId
      if (titles.has(titleId) || editions.has(key)) changed()
      pageTitles.add(titleId)
      editions.add(key)
      const { title, kind, format, detail } = item
      const status = statusOf(item)
      if (!Object.hasOwn(totals, kind) || !Object.hasOwn(totals[kind], status)) changed()
      if (rows.length >= 100000) throw new Error('This report supports up to 100,000 editions. No partial report was saved.')
      totals[kind][status]++
      extraFiles += item.extraFiles ?? 0
      const supplementary = item.supplementary === true
      if (supplementary) {
        supplements[status]++
        supplemented++
      }
      const row = { title, kind, format, page, status, detail,
        extraFiles: item.extraFiles ?? 0, ...(supplementary && { supplementary }) }
      // Author search is local to the tab. Keep the downloaded inventory unchanged.
      if (item.authors?.length) Object.defineProperty(row, 'author', { value: item.authors.join(', ') })
      rows.push(row)
      index.set(key, { row, revision: item.revision })
    }
    for (const id of pageTitles) titles.add(id)
    signatures.push(signature(items))
    progress(page + 1, view.pages * 2)
  }
  signal.throwIfAborted()
  if (titles.size !== view.total) changed()
  let offset = 0
  for (let page = 0; page < view.pages; page++) {
    const items = await read(page, verifyFiles)
    if (signature(items) !== signatures[page]) changed()
    if (verifyFiles) {
      for (const item of items) {
        const row = rows[offset++]
        if (item.status !== 'copied' || item.external) continue
        if (!Object.hasOwn(integrity, item.integrity)) throw new Error('The server did not return file verification results.')
        row.integrity = item.integrity
        integrity[item.integrity]++
      }
    }
    progress(view.pages + page + 1, view.pages * 2)
  }
  signal.throwIfAborted()
  const report = { checkedAt: new Date().toISOString(), titles: titles.size, editions: rows.length, totals,
    ...(supplemented && { supplements }), extraFiles, ...(verifyFiles && { integrity }), rows }
  reports.set(report, { scope: view.reportScope, index })
  return report
}

export function findReportRow(report, preview, item) {
  const state = reports.get(report)
  const entry = state?.index.get(item.kind + ':' + item.itemId)
  if (!entry || typeof item.revision !== 'string' || item.revision !== entry.revision ||
      preview.reportScope !== state.scope || preview.page !== entry.row.page ||
      statusOf(item) !== entry.row.status ||
      (item.supplementary === true) !== Boolean(entry.row.supplementary)) return null
  return entry.row
}

export function applyDecision(report, preview, before, after) {
  const row = findReportRow(report, preview, before)
  if (!row || after.kind !== before.kind || after.itemId !== before.itemId || after.revision !== before.revision ||
      after.status === row.status || !decisions.has(row.status) || !decisions.has(after.status) || after.hidden || after.external ||
      (after.supplementary === true) !== (row.supplementary === true)) return false
  for (const group of [report.totals[row.kind], row.supplementary && report.supplements]) {
    if (!group) continue
    group[row.status]--
    group[after.status]++
  }
  row.status = after.status
  row.detail = after.detail
  return true
}
