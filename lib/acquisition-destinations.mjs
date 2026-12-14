import { check, digest, integer, transaction } from './common.mjs'

export const kinds = ['ebook', 'audiobook']

export function configuredDestinations(config) {
  const destinations = {}
  for (const kind of kinds) {
    if (config?.[kind] === undefined) continue
    const entries = [config[kind]].flat()
    check(entries.length > 0 && entries.length <= 32)
    const seen = new Set()
    destinations[kind] = entries.map(entry => {
      const libraryId = integer(entry?.libraryId)
      const pathId = integer(entry?.pathId)
      const key = libraryId + '/' + pathId
      check(!seen.has(key))
      seen.add(key)
      return { libraryId, pathId }
    })
  }
  check(Object.keys(destinations).length)
  return destinations
}

export function destinationName(visible, libraryId, pathId) {
  const library = visible.get(libraryId)
  const index = library?.paths?.findIndex(path => path.id === pathId) ?? -1
  if (index < 0) return
  return library.paths.length === 1 ? library.name : library.name + ' · Folder ' + (index + 1)
}

export function requestDestinations(db, config) {
  db.exec(`CREATE TABLE IF NOT EXISTS acquisition_destinations(
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, enabled INTEGER NOT NULL, preferred INTEGER NOT NULL
  )`)
  const preference = db.prepare('SELECT enabled,preferred FROM acquisition_destinations WHERE id=?')
  const save = db.prepare(`INSERT INTO acquisition_destinations(id,kind,enabled,preferred) VALUES(?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,preferred=excluded.preferred`)

  function configured(kind) {
    return [config[kind] ?? []].flat()
  }

  function pinned(row) {
    return configured(row.kind).find(item => item.libraryId === row.library && item.pathId === row.folder)
  }

  function options(visible, kind) {
    const items = []
    for (const { libraryId, pathId } of configured(kind)) {
      const name = destinationName(visible, libraryId, pathId)
      if (!name) continue
      const destinationId = digest(JSON.stringify([kind, libraryId, pathId]))
      const stored = preference.get(destinationId)
      items.push({ kind, libraryId, pathId, name, destinationId, enabled: stored?.enabled !== 0, preferred: stored?.preferred === 1 })
    }
    const first = items.find(item => item.enabled)
    if (first && !items.some(item => item.preferred)) first.preferred = true
    return items
  }

  function select(visible, kind, destinationId) {
    return options(visible, kind).find(item => item.enabled &&
      (destinationId === undefined ? item.preferred : item.destinationId === destinationId))
  }

  function list(visible, admin = false) {
    return kinds.flatMap(kind => options(visible, kind)).filter(item => admin || item.enabled)
      .map(({ pathId, enabled, ...item }) => admin ? { ...item, enabled } : item)
  }

  function settings(visible) {
    const destinations = list(visible, true)
    return { revision: digest(JSON.stringify(destinations)), destinations }
  }

  function update(visible, body) {
    return transaction(db, () => {
      const current = settings(visible)
      check(body?.revision === current.revision, 409, 'Request destinations changed. Reload before saving.')
      check(Array.isArray(body.destinations) && body.destinations.length === current.destinations.length)
      const changes = new Map(body.destinations.map(item => [item?.destinationId, item]))
      for (const kind of kinds) {
        const rows = current.destinations.filter(item => item.kind === kind).map(item => changes.get(item.destinationId))
        if (!rows.length) continue
        for (const row of rows) {
          check(typeof row?.enabled === 'boolean' && typeof row.preferred === 'boolean')
          check(row.enabled || !row.preferred, 400, 'A paused destination cannot be the default')
        }
        check(rows.filter(row => row.preferred).length === Number(rows.some(row => row.enabled)),
          400, 'Choose one default for each available format')
        if (rows.some(row => row.preferred)) db.prepare('UPDATE acquisition_destinations SET preferred=0 WHERE kind=?').run(kind)
        for (const row of rows) save.run(row.destinationId, kind, Number(row.enabled), Number(row.preferred))
      }
      return settings(visible)
    })
  }

  return { pinned, select, list, settings, update }
}

