import { randomUUID } from 'node:crypto'
import { mediaFingerprint } from './media-fingerprint.mjs'
import { assess, findPairs, fingerprint, reviewStamp, supportedModes } from './duplicate-matches.mjs'
import { check, digest, integer } from './common.mjs'

const categories = ['duplicates', 'formats', 'editions', 'dismissed']
const scanLimit = 5000
const pageSize = 12
const scanTtl = 30 * 60000
const byteLimit = 128 * 1024 ** 2
const storageCapability = 'files/exact-duplicates'
const validRevision = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)

export function mayReviewDuplicates(account) {
  const permissions = account.permissions
  return Boolean(permissions && !permissions.demoUser &&
    (permissions.admin || permissions.canManageLibrary || permissions.canEditMetadata))
}

function mayConsolidate(permission) {
  return permission.admin || (permission.canManageLibrary && permission.canDownload)
}

async function storageAvailable(client, permission) {
  if (!mayConsolidate(permission)) return false
  try {
    const response = await client.request(storageCapability, undefined, AbortSignal.timeout(4000))
    if (response.ok) return (await response.json()).copyOnWriteV1 === true
    await response.body?.cancel()
  } catch {
    return false
  }
  return false
}

function present(pair, visible) {
  return {
    ids: pair.ids, category: pair.category, reasons: pair.reasons,
    books: pair.ids.map(id => {
      const book = visible.get(id)
      const { title, authors, formats, libraryName, publisher, publishedYear, language, narrators } = book
      return { id, title, authors, formats, libraryName, publisher, publishedYear, language, narrators,
        filename: book.files[0]?.filename, isbn: fingerprint(book).isbn || undefined }
    }),
  }
}

async function bytes(client, book, file, signal) {
  const resource = file.kind === 'AUDIOBOOK' ? 'audiobooks/' + book.id + '/stream' : 'books/' + book.id + '/content'
  const identity = await mediaFingerprint(client, resource + '?bookType=' + encodeURIComponent(file.kind), signal, byteLimit)
  return identity?.sha256
}

export function duplicateReviews(db, { catalog, editions, work, changed, merges, records }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS duplicate_decisions (
      owner INTEGER NOT NULL, first INTEGER NOT NULL, second INTEGER NOT NULL, stamp TEXT NOT NULL,
      PRIMARY KEY(owner, first, second)
    );
  `)
  const dismiss = db.prepare('INSERT OR REPLACE INTO duplicate_decisions VALUES(?,?,?,?)')
  const restore = db.prepare('DELETE FROM duplicate_decisions WHERE owner=? AND first=? AND second=? AND stamp=?')
  const known = db.prepare('SELECT stamp FROM duplicate_decisions WHERE owner=? AND first=? AND second=?')
  const scans = new Map()
  const busy = new Set()
  const comparing = new Set()
  let applyingStorage = false

  async function context(client) {
    const account = await client.get('users/me')
    check(account.id === client.user && mayReviewDuplicates(account), 403, 'Catalog management permission required')
    const libraries = await client.get('libraries')
    check(Array.isArray(libraries), 502)
    const items = libraries.filter(row => Number.isSafeInteger(row.id) && typeof row.name === 'string')
      .map(({ id, name }) => ({ id, name }))
    return { account, items, scope: items.map(row => row.id).sort((a, b) => a - b).join(',') }
  }

  function partition(scan, user) {
    const result = Object.fromEntries(categories.map(category => [category, []]))
    const currentGroups = new Map()
    for (const pair of scan.pairs) {
      for (const id of pair.ids) if (!currentGroups.has(id)) currentGroups.set(id, work(id))
      if (currentGroups.get(pair.ids[0]) === currentGroups.get(pair.ids[1])) continue
      const category = known.get(user, ...pair.ids)?.stamp === pair.stamp ? 'dismissed' : pair.category
      result[category].push(pair)
    }
    return result
  }

  const totals = (sections) => Object.fromEntries(categories.map(category => [category, sections[category].length]))

  async function scan(client, body, contextAtStart, signal) {
    const { mode, query } = body
    check(supportedModes.has(mode) && typeof query === 'string' && query.length <= 160, 400, 'Choose valid scan criteria')
    const library = body.libraryId == null ? undefined : integer(body.libraryId)
    if (library) check(contextAtStart.items.some(({ id }) => id === library), 404, 'Library unavailable')
    check(!busy.has(client.user) && busy.size < 3, 429, 'A duplicate scan is already running')
    busy.add(client.user)
    try {
      let total
      const books = new Map()
      for (let page = 0; total === undefined || page * 100 < total; page++) {
        if (signal?.aborted) return
        const result = await catalog.duplicatePage(client, { query: query.trim(), library, page, signal })
        check(result.total <= scanLimit, 422, 'Choose a library or search to scan up to 5,000 records')
        check((total === undefined || result.total === total) &&
          result.items.length === Math.min(100, result.total - page * 100), 409, 'The catalog changed. Scan again.')
        total = result.total
        for (const book of result.items) {
          check(!books.has(book.id), 409, 'The catalog changed. Scan again.')
          books.set(book.id, book)
        }
      }
      const { scope } = await context(client)
      if (signal?.aborted) return
      check(contextAtStart.scope === scope, 409, 'Library access changed. Scan again.')
      const match = findPairs(books.values(), mode, work)
      const result = { ...match, id: randomUUID(), expires: Date.now() + scanTtl, scope, mode }
      for (const [user, previous] of scans) if (previous.expires <= Date.now()) scans.delete(user)
      scans.delete(client.user)
      if (scans.size >= 24) scans.delete(scans.keys().next().value)
      scans.set(client.user, result)
      return { scan: result.id, scanned: books.size, counts: totals(partition(result, client.user)), truncated: result.truncated }
    } finally {
      busy.delete(client.user)
    }
  }

  async function matchingPair(client, pair, mode) {
    const visible = await catalog.duplicateBatch(client, pair.ids)
    check(pair.ids.every(id => visible.has(id)), 404, 'A book is no longer available')
    const [a, b] = pair.ids.map(id => fingerprint(visible.get(id)))
    const fresh = assess(a, b, mode)
    check(fresh && pair.stamp === reviewStamp(a, b) && work(pair.ids[0]) !== work(pair.ids[1]), 409, 'The records changed. Scan again.')
    return visible
  }

  async function compare(client, pair, visible, permission, mode, signal) {
    if (!permission.admin && !permission.canDownload)
      return { comparison: 'unavailable', reason: 'Download permission is needed to compare the originals.' }
    const books = pair.ids.map(id => visible.get(id))
    const primary = books.map(book => book.files.find(file => file.role === 'primary'))
    const unavailable = { comparison: 'unavailable', reason: 'Choose matching single-file formats up to 128 MiB each.' }
    if (primary.some(file => !file || file.folder) || primary[0].format !== primary[1].format ||
        primary[0].kind !== primary[1].kind ||
        books.some((book, index) => book.files.filter(file => file.kind === primary[index].kind).length !== 1)) return unavailable
    check(!comparing.has(client.user) && comparing.size < 2, 429, 'Another file comparison is running')
    comparing.add(client.user)
    const stop = new AbortController()
    try {
      const deadline = AbortSignal.timeout(25000)
      const requestSignal = AbortSignal.any([stop.signal, deadline, ...(signal ? [signal] : [])])
      const hashes = await Promise.all(books.map((book, index) => bytes(client, book, primary[index], requestSignal)))
      if (hashes.some(hash => !hash)) return unavailable
      const latest = await context(client)
      check(latest.account.permissions.admin || latest.account.permissions.canDownload, 403)
      await matchingPair(client, pair, mode)
      return { comparison: hashes[0] === hashes[1] ? 'identical' : 'different' }
    } catch (error) {
      if ([401, 403, 404, 409].includes(error.status)) throw error
      return { comparison: 'unavailable', reason: 'The original files could not be verified.' }
    } finally {
      stop.abort()
      comparing.delete(client.user)
    }
  }

  async function consolidate(client, pair, body, account) {
    check(mayConsolidate(account.permissions), 403, 'Library management and download permission required')
    check(known.get(client.user, ...pair.ids)?.stamp !== pair.stamp, 409, 'Restore this pair before sharing storage')
    check(pair.ids.includes(body.mainId), 400, 'Choose the source copy from this pair')
    const apply = body.action === 'storage-apply'
    const request = { sourceId: body.mainId, targetId: pair.ids.find(id => id !== body.mainId) }
    if (apply) {
      check(validRevision(body.revision), 400, 'Preview the storage change before applying it')
      request.revision = body.revision
    }
    check(await storageAvailable(client, account.permissions), 503, 'Copy-on-write storage is unavailable on this server')
    if (apply) {
      check(!applyingStorage, 409, 'Another storage change is running')
      applyingStorage = true
    }
    try {
      const response = await client.request(storageCapability + (apply ? '/apply' : '/preview'), undefined,
        AbortSignal.timeout(apply ? 120000 : 30000), 'POST', request)
      if (!response.ok) {
        await response.body?.cancel()
        const messages = { 400: 'Invalid storage request', 403: 'Not allowed to share storage for these books',
          404: 'A copy is no longer available', 409: 'The copies changed or a library is busy. Review them again.' }
        check(false, messages[response.status] ? response.status : 502, messages[response.status] ?? 'The storage change could not be verified')
      }
      const result = await response.json()
      if (result?.status === 'unavailable' || (apply && result?.status === 'review')) {
        check(typeof result.reason === 'string' && result.reason.length <= 240, 502)
        return { status: result.status, reason: result.reason }
      }
      check(result?.status === (apply ? 'consolidated' : 'ready') &&
        Number.isSafeInteger(result.bytes) && result.bytes > 0 && result.bytes <= byteLimit, 502)
      if (apply) return { status: result.status, bytes: result.bytes }
      check(validRevision(result.revision), 502)
      return { status: result.status, revision: result.revision, bytes: result.bytes }
    } finally {
      if (apply) applyingStorage = false
    }
  }

  async function review(client, scan, body, account, signal, verify) {
    check(Array.isArray(body.ids) && body.ids.length === 2, 400, 'Choose a pair from this scan')
    const ids = body.ids.map(id => integer(id)).sort((a, b) => a - b)
    const pair = scan.pairs.find(row => row.ids[0] === ids[0] && row.ids[1] === ids[1])
    check(pair, 404, 'The pair is no longer available')
    const visible = await matchingPair(client, pair, scan.mode)
    const editor = merges?.permitted(client.user)
    const canMergeMetadata = editor && pair.category === 'duplicates' && pair.weight > 1 &&
      visible.get(ids[0]).libraryId === visible.get(ids[1]).libraryId && known.get(client.user, ...ids)?.stamp !== pair.stamp
    if (body.action === 'record-preview' || body.action === 'record-apply') {
      check(records, 404)
      check(records.permitted(client.user), 403)
      const current = () => {
        signal?.throwIfAborted()
        verify()
        check(canMergeMetadata && scans.get(client.user) === scan && scan.expires > Date.now() &&
          known.get(client.user, ...ids)?.stamp !== pair.stamp, 409, 'Choose a current duplicate pair within one library.')
      }
      current()
      const result = await records.review(client.user, pair, body, signal, current)
      if (body.action === 'record-apply') scans.delete(client.user)
      return result
    }
    if (body.action === 'metadata-preview' || body.action === 'metadata-apply') {
      check(merges, 404)
      check(editor, 403)
      check(canMergeMetadata && scans.get(client.user) === scan && work(ids[0]) !== work(ids[1]),
        409, 'Choose a current duplicate pair within one library.')
      signal?.throwIfAborted()
      verify()
      if (body.action === 'metadata-preview') return merges.preview(client.user, pair, body.mainId)
      const item = merges.apply(client.user, pair, body)
      scans.delete(client.user)
      return item
    }
    if (body.action === 'compare') return compare(client, pair, visible, account.permissions, scan.mode, signal)
    if (['storage-preview', 'storage-apply'].includes(body.action)) return consolidate(client, pair, body, account)

    if (body.action === 'dismiss' || body.action === 'restore') {
      if (body.action === 'dismiss') dismiss.run(client.user, ...ids, pair.stamp)
      else restore.run(client.user, ...ids, pair.stamp)
      return { counts: totals(partition(scan, client.user)) }
    }

    check(body.action === 'review' || body.action === 'group', 400, 'Choose a review action')
    const groups = await Promise.all(ids.map(id => editions.detail(client, id)))
    await matchingPair(client, pair, scan.mode)
    const canGroup = groups.every(group => group.canEdit) &&
      groups.reduce((count, group) => count + group.items.length, 0) <= 10
    const revision = canGroup ? digest(JSON.stringify([pair.stamp, ...groups.map(group => group.revision)])) : null
    if (body.action === 'review') return {
      item: present(pair, visible), canGroup, revision, ...(canMergeMetadata && { canMergeMetadata }),
      ...(canMergeMetadata && records?.permitted(client.user) && records.offer(client.user, pair)),
      canConsolidate: await storageAvailable(client, account.permissions),
      groups: groups.filter(group => group.items.length > 1)
        .map(group => ({ mainId: group.mainId, titles: group.items.map(item => item.title) })),
    }

    check(known.get(client.user, ...ids)?.stamp !== pair.stamp, 409, 'Restore this pair before grouping')
    check(canGroup, 403, 'You need edit access to every edition in the group')
    check(body.revision === revision, 409, 'The editions changed. Review them again.')
    check(ids.includes(body.mainId), 400, 'Choose the main book from this pair')
    const main = ids.indexOf(body.mainId)
    const group = await editions.change(client, ids[main], {
      action: 'add', revision: groups[main].revision, mainId: ids[main],
      picks: [{ id: ids[1 - main], revision: groups[1 - main].revision }],
    })
    changed(client.user)
    return { mainId: group.mainId, counts: totals(partition(scan, client.user)) }
  }

  return async (client, request, query, body, signal, verify) => {
    const current = await context(client)
    if (request.action === 'libraries') return { items: current.items,
      ...(merges?.permitted(client.user) && { canMergeMetadata: true }),
      ...(records?.permitted(client.user) && { canMergeRecords: true }) }
    if (['merges', 'undo', 'records', 'record-undo'].includes(request.action)) {
      const service = request.action.startsWith('record') ? records : merges
      check(service, 404)
      signal?.throwIfAborted()
      verify()
      if (!request.action.endsWith('undo')) return service.history(client.user, +(query.get('page') ?? 0))
      const item = service.undo(client.user, body)
      scans.delete(client.user)
      return item
    }
    if (request.action === 'scan') return scan(client, body, current, signal)
    const active = scans.get(client.user)
    check(active?.id === request.id && active.expires > Date.now() && active.scope === current.scope, 404, 'This scan expired. Scan again.')
    if (request.action === 'review') return review(client, active, body, current.account, signal, verify)
    const category = query.get('category') ?? 'duplicates'
    check(categories.includes(category))
    const page = integer(Number(query.get('page') ?? 0), 0, 500)
    const sections = partition(active, client.user)
    const selected = sections[category].slice(page * pageSize, (page + 1) * pageSize)
    const ids = [...new Set(selected.flatMap(pair => pair.ids))]
    const visible = await catalog.duplicateBatch(client, ids)
    const unchanged = selected.every(pair => {
      if (!pair.ids.every(id => visible.has(id))) return false
      const [a, b] = pair.ids.map(id => fingerprint(visible.get(id)))
      return pair.stamp === reviewStamp(a, b) && work(pair.ids[0]) !== work(pair.ids[1])
    })
    check(unchanged, 409, 'The records changed. Scan again.')
    const items = selected.map(pair => present(pair, visible))
    return { items, page, hasMore: (page + 1) * pageSize < sections[category].length, counts: totals(sections) }
  }
}

