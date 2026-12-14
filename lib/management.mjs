import { ratingKeys } from './provider-ratings.mjs'
import { rolesFor } from './comic-credits.mjs'
import { check, integer } from './common.mjs'
import { text } from '../vendor/club/http.mjs'

const scanTasks = {
  'library-scan': { type: 'SYNC_LIBRARY_FILES', name: 'Scan library folders' },
  'bookdrop-scan': { type: 'BOOKDROP_PERIODIC_SCANNING', name: 'Check the BookDrop inbox' },
}

async function requirePermission(client, permission) {
  const account = await client.get('users/me')
  check(account.id === client.user, 401)
  check(account.permissions?.admin || account.permissions?.[permission], 403)
}

export async function scanLibrary(client, id) {
  await requirePermission(client, 'canManageLibrary')
  const libraries = await client.get('libraries')
  check(libraries.some((library) => library.id === id), 404)
  return client.put('libraries/' + integer(id) + '/refresh')
}

export async function libraryTasks(client, method, key, body) {
  await requirePermission(client, 'canAccessTaskManager')
  if (!key) {
    const [available, latest] = await Promise.all([client.get('tasks'), client.get('tasks/last')])
    return Object.entries(scanTasks).flatMap(([id, { type, name }]) => {
      const task = available.find(({ taskType }) => taskType === type)
      if (!task) return []
      const last = latest.taskHistories?.find((row) => row.type === type)
      return [{ id, name, ...taskSchedule(task.cronConfig), last: last?.status ? {
        status: last.status, updatedAt: last.completedAt ?? last.updatedAt ?? last.createdAt,
      } : undefined }]
    })
  }
  check(Object.hasOwn(scanTasks, key), 404)
  const { type } = scanTasks[key]
  if (method === 'POST') {
    const result = await client.post('tasks/start', { taskType: type, options: null })
    return { status: result.status }
  }
  check(typeof body.enabled === 'boolean' && (body.cronExpression == null || typeof body.cronExpression === 'string'))
  const cronExpression = body.cronExpression?.trim().replace(/\s+/g, ' ') ?? ''
  check(cronExpression.length <= 120 && (cronExpression
    ? /^[\w*?/#,-]+(?: [\w*?/#,-]+){5}$/.test(cronExpression)
    : !body.enabled), 400, 'Enter a six-field schedule')
  return taskSchedule(await client.patch('tasks/' + type + '/cron', {
    enabled: body.enabled, ...(cronExpression && { cronExpression }),
  }))
}

function taskSchedule(config) {
  return { enabled: config?.enabled === true, cronExpression: config?.cronExpression ?? '' }
}

export async function editMetadata(client, catalog, id, body) {
  await requirePermission(client, 'canEditMetadata')
  const book = await catalog.detail(client, id)
  const strings = { title: 300, description: 10000, subtitle: 300, publisher: 240, seriesName: 240 }
  const lists = { authors: 'authors', tags: 'tags', genres: 'categories' }
  if (client.applyMetadata && (book.files.some(file => file.kind === 'AUDIOBOOK') || book.narrators.length))
    lists.narrators = 'narrator'
  if (client.applyMetadata)
    for (const key of Object.keys(rolesFor(book.files[0]?.kind))) lists[key] = key
  const { locks, ...values } = body
  if (locks !== undefined) check(client.applyMetadata && book.metadataLocks, 400, 'Metadata locks unavailable')
  const entries = Object.entries(values)
  const removable = key => client.applyMetadata && ratingKeys.includes(key) && values[key] === null && locks !== undefined
  check((entries.length || locks !== undefined) && entries.every(([key]) =>
    removable(key) || Object.hasOwn(strings, key) || Object.hasOwn(lists, key) || key === 'seriesNumber' || key === 'seriesTotal'))
  const metadata = {}
  const clearFlags = {}
  for (const [key, value] of entries) {
    if (Object.hasOwn(lists, key)) {
      check(Array.isArray(value) && value.length <= 80)
      const items = value.map((item) => text(item, 120))
      check(items.every((item) => !/[\r\n\t]/.test(item)))
      if (key === 'tags') check(items.every((item) => (item.length <= 100 && !item.includes(',')) || book.tags.includes(item)),
        400, 'Use up to 100 characters and avoid commas in new tags')
      check(new Set(items.map((item) => item.toLowerCase())).size === items.length, 400, 'Enter each value once')
      const upstream = lists[key]
      if (items.length) metadata[upstream] = items
      else clearFlags[upstream] = true
    } else if (value === null && key !== 'title') {
      clearFlags[key] = true
    } else if (key === 'seriesNumber') {
      check(Number.isFinite(value) && value >= 0 && value <= 100000)
      metadata[key] = value
    } else if (key === 'seriesTotal') {
      metadata[key] = integer(value, 1, 1000000)
    } else {
      const plain = text(value, strings[key]).replace(/<[^>]*>/g, '').trim()
      check(plain)
      metadata[key] = plain
    }
  }
  await client.put('books/' + integer(id) + '/metadata?replaceMode=REPLACE_WHEN_PROVIDED', { metadata, clearFlags, ...(locks !== undefined && { locks }) })
  return catalog.detail(client, id)
}

