import { check, digest, integer } from './common.mjs'

const pageSize = 30
const patterns = new Map([
  ['title-author', ['title', 'authors']],
  ['author-title', ['authors', 'title']],
  ['series-number-title', ['seriesName', 'seriesNumber', 'title']],
])
const strings = { title: 300, seriesName: 240, publisher: 240, language: 32 }
const lists = { authors: 120, tags: 100 }

function line(value, max, required = false) {
  check(typeof value === 'string' && value.trim().length <= max && !/[\p{Cc}\u2028\u2029]/u.test(value))
  const trimmed = value.trim()
  check(trimmed || !required)
  return trimmed || null
}

function volume(value) {
  check(value === null || (Number.isFinite(value) && value >= 0 && value <= 100000))
  return value
}

function editFields(input) {
  check(input && typeof input === 'object' && !Array.isArray(input))
  const result = {}
  for (const [key, value] of Object.entries(input)) {
    if (Object.hasOwn(strings, key)) {
      result[key] = value === null && key !== 'title' ? null : line(value, strings[key], key === 'title')
    } else if (Object.hasOwn(lists, key)) {
      check(Array.isArray(value) && value.length <= 80)
      const items = value.map(entry => line(entry, lists[key], true))
      check(new Set(items.map(entry => entry.toLowerCase())).size === items.length)
      if (key === 'tags') check(items.every(entry => !entry.includes(',')))
      result[key] = items
    } else if (key === 'seriesNumber') {
      result[key] = volume(value)
    } else {
      check(false)
    }
  }
  return result
}

function fromFilename(name, pattern) {
  const pieces = name.replace(/\.[^.]+$/, '').split(' - ').map(part => part.trim())
  if (pieces.length !== pattern.length || pieces.some(part => !part)) return null
  const fields = {}
  for (let i = 0; i < pattern.length; i++) {
    const key = pattern[i]
    const value = pieces[i]
    if (key === 'seriesNumber') {
      if (!/^\d+(?:\.\d+)?$/.test(value) || Number(value) > 100000) return null
      fields[key] = Number(value)
    } else {
      if (value.length > (strings[key] ?? lists[key]) || /[\p{Cc}\u2028\u2029]/u.test(value)) return null
      fields[key] = key === 'authors' ? [value] : value
    }
  }
  return fields
}

export function bookdrop(local) {
  let importing = false

  function inbox(client, page, source) {
    if (source) return source.list(page, pageSize)
    return client.get('bookdrop/files?status=pending&page=' + page + '&size=' + pageSize)
  }

  async function access(client, write, libraryId) {
    const account = await client.get('users/me')
    check(account.id === client.user, 401)
    if (local) return local.select(account, libraryId)
    const permissions = account.permissions
    check(permissions && (permissions.admin || permissions.canAccessBookdrop) && (!write || !permissions.demoUser), 403)
  }

  async function queue(client, query) {
    const source = await access(client, false, query.has('libraryId') ? Number(query.get('libraryId')) : undefined)
    const page = integer(Number(query.get('page') ?? 0), 0, 1000)
    const [data, all] = await Promise.all([inbox(client, page, source), client.get('libraries')])
    const libraries = local?.scoped ? all.filter(row => local.queues.has(row.id)) : all
    if (local?.scoped) await access(client, false, source.libraryId)
    return {
      ...(local && { scan: data.scan, total: data.total }),
      ...(local?.scoped && { inboxLibraryId: source.libraryId }),
      rows: (data.content ?? []).map(({ id, fileName, fileSize, status, fetchedMetadata, originalMetadata, tracks, audioGroup }) => ({
        ...(local && audioGroup && { audioGroup }),
        ...(local && tracks && { trackCount: tracks.length }),
        id, fileName, fileSize, status, title: fetchedMetadata?.title ?? originalMetadata?.title,
      })),
      more: data.last === false || page + 1 < (data.page?.totalPages ?? data.totalPages ?? 0),
      libraries: libraries.map(({ id, name, paths }) => ({
        id, name, paths: (paths ?? []).map(({ id }, index) => ({ id, label: local ? 'Managed storage' : 'Folder ' + (index + 1) })),
      })),
    }
  }

  async function rescan(client, body) {
    const source = await access(client, true, body?.libraryId)
    if (local) return local.rescan(source)
    return client.post('bookdrop/rescan')
  }

  async function review(client, body, source) {
    check(Array.isArray(body.fileIds) && body.fileIds.length >= 1 && body.fileIds.length <= pageSize)
    const ids = body.fileIds.map(id => integer(id))
    check(new Set(ids).size === ids.length)
    const { groupId } = body
    if (groupId !== undefined) {
      check(source && ids.length === 1 && typeof groupId === 'string' && /^[0-9a-f]{64}$/.test(groupId),
        400, 'Choose one audiobook folder')
    }
    const libraryId = integer(body.libraryId)
    const pathId = integer(body.pathId)
    const page = integer(body.page ?? 0, 0, 1000)
    const pattern = body.pattern === undefined ? null : patterns.get(body.pattern)
    check(pattern !== undefined, 400, 'Choose a filename pattern')
    const [libraries, { content }] = await Promise.all([client.get('libraries'), inbox(client, page, source)])
    const library = libraries.find(({ id }) => id === libraryId)
    const target = library?.paths?.find(({ id }) => id === pathId)
    check(target, 404, 'Library folder unavailable')
    const lookup = new Map(content.map(file => [file.id, file]))
    check(ids.every(id => lookup.has(id)), 409, 'Refresh the import queue')
    if (groupId) check(lookup.get(ids[0]).audioGroup?.id === groupId, 409, 'Refresh the audiobook folder')
    const combined = await source?.verify(client.user, ids, libraryId, groupId)
    const files = combined ? [combined] : ids.map(id => lookup.get(id))
    const revision = digest(JSON.stringify([client.user, page, libraryId, target, library.fileNamingPattern,
      library.allowedFormats, library.organizationMode, body.pattern, files, ...(local ? [library.revision, groupId] : [])]))
    const items = files.map(file => {
      const { id, fileName, originalMetadata, fetchedMetadata } = file
      const extracted = pattern && fromFilename(fileName, pattern)
      const metadata = { ...originalMetadata, ...fetchedMetadata, ...extracted }
      metadata.title ||= fileName.replace(/\.[^.]+$/, '') || fileName
      return {
        id, fileName, metadata, matched: pattern ? Boolean(extracted) : null,
        ...(local && file.tracks && { tracks: file.tracks, canReorder: true, requiresOrder: Boolean(combined) }),
      }
    })
    return { revision, items, libraryId, pathId, libraryRevision: library.revision }
  }

  async function preview(client, body) {
    const source = await access(client, true, body.libraryId)
    check(body.orders === undefined, 400, 'Choose the order after previewing the tracks')
    const { revision, items } = await review(client, body, source)
    return {
      revision,
      items: items.map(({ metadata, ...item }) => ({
        ...item,
        metadata: {
          title: metadata.title,
          authors: metadata.authors ?? [],
          seriesName: metadata.seriesName ?? null,
          seriesNumber: metadata.seriesNumber ?? null,
          publisher: metadata.publisher ?? null,
          language: metadata.language ?? null,
          tags: metadata.tags ?? [],
        },
      })),
    }
  }

  async function importFiles(client, body) {
    const source = await access(client, true, body.libraryId)
    check(!importing, 409, 'Another BookDrop import is in progress')
    importing = true
    try {
      const { revision, items, libraryId, pathId, libraryRevision } = await review(client, body, source)
      const edits = new Map()
      if (local || body.edits !== undefined || body.pattern !== undefined || body.revision !== undefined) {
        check(body.revision === revision, 409, 'Review the current files before importing')
        const changes = local && body.edits === undefined ? [] : body.edits
        check(Array.isArray(changes) && changes.length <= items.length)
        for (const row of changes) {
          check(row && items.some(({ id }) => id === row.id) && !edits.has(row.id))
          const original = items.find(({ id }) => id === row.id).metadata
          check(row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata))
          const changed = Object.fromEntries(Object.entries(row.metadata).filter(([key, value]) => {
            check(key === 'seriesNumber' || Object.hasOwn(strings, key) || Object.hasOwn(lists, key))
            return JSON.stringify(value) !== JSON.stringify(original[key] ?? (Object.hasOwn(lists, key) ? [] : null))
          }))
          edits.set(row.id, editFields(changed))
        }
      }
      const orders = new Map()
      if (body.orders !== undefined) {
        check(source && Array.isArray(body.orders) && body.orders.length <= items.length)
        for (const change of body.orders) {
          const item = items.find(row => row.id === change?.id)
          check(item?.canReorder && !orders.has(item.id), 400, 'Unknown or repeated audiobook')
          const { order } = change
          const count = item.tracks.length
          check(Array.isArray(order) && order.length === count && new Set(order).size === count &&
            order.every(index => Number.isSafeInteger(index) && index >= 0 && index < count),
            400, 'Include each track exactly once')
          orders.set(item.id, order)
        }
      }
      const files = items.map(({ id, metadata, requiresOrder }) => {
        check(!requiresOrder || orders.has(id), 400, 'Confirm the playback order before importing')
        return {
          fileId: id, libraryId, pathId, metadata: { ...metadata, ...edits.get(id) },
          ...(orders.has(id) && { groupId: body.groupId, order: orders.get(id) }),
        }
      })
      if (source) return await source.importFiles(client, files, libraryRevision)
      const result = await client.post('bookdrop/imports/finalize', { selectAll: false, files })
      return { imported: result.successfullyImported, failed: result.failed }
    } finally {
      importing = false
    }
  }

  return { queue, rescan, preview, importFiles }
}
