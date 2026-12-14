import { check, integer } from './common.mjs'

const capability = 'files/relocation'
const requested = new Set(['ready', 'already-there', 'conflict', 'unavailable'])
const completed = new Set(['moved', 'moved-with-source', 'already-there', 'conflict', 'unavailable', 'failed'])
const actionable = ['moved', 'moved-with-source']

export function mayRelocate(account) {
  return Boolean(account.permissions && !account.permissions.demoUser &&
    (account.permissions.admin || account.permissions.canManageLibrary))
}

export async function relocationAvailable(client) {
  try {
    const response = await client.request(capability, undefined, AbortSignal.timeout(4000))
    if (!response.ok) {
      await response.body?.cancel()
      return false
    }
    return (await response.json()).guardedRelocationV1 === true
  } catch {
    return false
  }
}

function cleanItem(item, statuses) {
  check(item && Number.isSafeInteger(item.id) && statuses.has(item.status) &&
    Number.isSafeInteger(item.fileCount) && item.fileCount >= 0 && typeof item.title === 'string', 502)
  const { id, title, status, fileCount, destination, reason } = item
  check(destination == null || (typeof destination === 'string' && destination.length <= 256 &&
    !/[\\/\\\\\u0000-\u001f]/.test(destination)), 502)
  return {
    id, title: title.slice(0, 300), status, fileCount, destination: destination ?? undefined,
    ...(typeof reason === 'string' && { reason: reason.slice(0, 240) }),
  }
}

export function fileRelocation(changed, local) {
  let applying = false
  async function destinations(client) {
    const libraries = await client.get('libraries')
    check(Array.isArray(libraries), 502)
    return {
      items: libraries.map(library => ({
        id: library.id, name: library.name,
        folders: (library.paths ?? []).filter(path => Number.isSafeInteger(path.id)).map((path, index) => ({
          id: path.id, label: local ? 'Managed storage' : path.path?.replace(/[\\\\/]+$/, '').split(/[\\\\/]/).at(-1) || 'Folder ' + (index + 1),
        })),
      })).filter(library => Number.isSafeInteger(library.id) && library.folders.length),
    }
  }

  return async function handle(client, action, body, signal) {
    const account = await client.get('users/me')
    check(account.id === client.user && mayRelocate(account), 403)
    if (!local) check(await relocationAvailable(client), 503, 'Guarded file moves require the bundled Grimmory backend on local storage')
    if (action === 'destinations') return destinations(client)
    const ids = body.bookIds
    check(Array.isArray(ids) && ids.length && ids.length <= 20 && new Set(ids).size === ids.length, 400,
      'Select up to 20 distinct books')
    const request = { bookIds: ids.map(id => integer(id)), libraryId: integer(body.libraryId), folderId: integer(body.folderId) }
    const apply = action === 'apply'
    if (apply) {
      check(typeof body.revision === 'string' && /^[0-9a-f]{64}$/.test(body.revision), 400, 'Review the move before applying it')
      check(!applying, 409, 'Another file move is running')
      request.revision = body.revision
      applying = true
    }
    try {
      if (local) return await local(client.user, request, signal)
      const response = await client.request(capability + '/' + action, undefined,
        AbortSignal.timeout(apply ? 30 * 60000 : 30000), 'POST', request)
      if (!response.ok) {
        await response.body?.cancel()
        const messages = { 400: 'Invalid move request', 403: 'Not allowed to move these books',
          404: 'The destination no longer exists', 409: 'The move preview changed or the destination is busy. Review it again.' }
        check(false, messages[response.status] ? response.status : 502, messages[response.status] ?? 'The file move could not be confirmed')
      }
      const result = await response.json()
      check(result?.items?.length === ids.length && result.items.every((row, index) => row?.id === ids[index]), 502)
      const items = result.items.map(item => cleanItem(item, apply ? completed : requested))
      if (!apply) {
        check(typeof result.revision === 'string' && /^[0-9a-f]{64}$/.test(result.revision), 502)
        return { revision: result.revision, items }
      }
      if (items.some(item => actionable.includes(item.status))) changed(client.user)
      return { items }
    } finally {
      if (apply) applying = false
    }
  }
}

