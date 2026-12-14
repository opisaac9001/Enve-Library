import { check, integer } from './common.mjs'
import { destinationLibrary } from './catalog-migration-targets.mjs'
import { librarySource } from './library-migration-source.mjs'

export function libraryHistory(url, grimmoryUrl) {
  const sources = {}
  if (url) sources.library = librarySource('enve', url, true)
  if (grimmoryUrl) sources.grimmory = librarySource('grimmory', grimmoryUrl, true)
  const origins = Object.fromEntries(Object.entries(sources).map(([key, source]) => [key, source.origin]))
  const active = new Set()
  const shutdown = new AbortController()

  async function handle(client, kind, action, body, signal, importCatalog, verify) {
    const source = sources[kind]
    check(source, 404)
    check(client.sessionId && !(await client.get('users/me')).permissions?.demoUser, 403)
    check(body && typeof body === 'object' && !Array.isArray(body))
    const { connection, destinationId } = body
    if (action === 'disconnect') {
      await source.disconnect(client, connection)
      return
    }
    check(!active.has(client.user) && active.size < 3, 429, 'Another reading import is running.')
    active.add(client.user)
    const stop = AbortSignal.any([signal, shutdown.signal])
    try {
      if (action === 'libraries') {
        check(Object.keys(body).every(key => ['username', 'password'].includes(key)))
        return await source.connect(client, body, stop, verify)
      }
      let remote
      try {
        check(Object.keys(body).every(key => ['connection', 'libraryId', 'destinationId'].includes(key) ||
          (kind === 'grimmory' && ['includeSessions', 'includeMarks', 'includePositions'].includes(key) && typeof body[key] === 'boolean')))
        await destinationLibrary(client, integer(destinationId))
        remote = source.open(client, body, stop)
        const { username, name } = await remote.identity()
        const document = await remote.readingDocument(body, verify)
        await remote.identity()
        verify()
        check(!stop.aborted, 408)
        const plan = await importCatalog(client, 'preview', { libraryId: destinationId, document }, undefined, stop)
        verify()
        return { ...plan, source: { username, name, ...(kind === 'grimmory' && { skipped: document.skipped }) } }
      } finally {
        await remote?.release()
        await source.disconnect(client, connection)
      }
    } finally {
      active.delete(client.user)
    }
  }

  function close() {
    shutdown.abort()
    return Promise.all(Object.values(sources).map(source => source.close()))
  }

  function endSession(session) {
    for (const source of Object.values(sources)) source.endSession(session)
  }

  return { origins, handle, close, endSession }
}
