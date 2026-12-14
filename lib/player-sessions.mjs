import { check, integer } from './common.mjs'

export const playerAccessLifetime = 3600000

export function playerSessions(db, { audiobookshelf, silo, native = false }) {
  const sources = []
  if (audiobookshelf) sources.push(`SELECT session,publicId id,createdAt,expires,userAgent,
    'audiobookshelf' protocol,NULL devicePlatform,NULL lastSeenAt FROM abs_sessions`)
  if (silo) sources.push(`SELECT session,publicId id,createdAt,expires,userAgent,
    'silo' protocol,devicePlatform,lastSeenAt FROM silo_sessions`)
  const active = ' FROM (' + sources.join(' UNION ALL ') + ') a JOIN sessions s ON a.session=s.id WHERE s.user=? AND s.renewBy>?'
  const count = db.prepare('SELECT count(*) total' + active)
  const order = native ? 'a.session DESC' : 'a.expires DESC,a.session DESC'
  const pageOf = db.prepare(`SELECT a.session,a.id,a.createdAt,a.expires-${playerAccessLifetime} updatedAt,a.userAgent,
      a.protocol,a.devicePlatform,a.lastSeenAt` + active + ' ORDER BY ' + order + ' LIMIT ? OFFSET ?')
  const revoke = db.prepare('DELETE FROM sessions WHERE id=(SELECT a.session' + active + ' AND a.id=?)')

  function list(client, query) {
    const itemsPerPage = integer(+(query.get('itemsPerPage') ?? 10), 1, 200)
    const page = integer(+(query.get('page') ?? 0), 0, Math.floor(Number.MAX_SAFE_INTEGER / itemsPerPage))
    const now = Date.now()
    const { total } = count.get(client.user, now)
    const sessions = pageOf.all(client.user, now, itemsPerPage, page * itemsPerPage)
      .map(({ session, protocol, devicePlatform, lastSeenAt, ...info }) => ({
        ...info, current: session === client.sessionId, ipAddress: null, deviceInfo: null,
        ...(native && { protocol, devicePlatform, lastSeenAt }),
      }))
    return { sessions, total, page, itemsPerPage, numPages: Math.ceil(total / itemsPerPage) }
  }

  function remove(client, id) {
    check(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))
    check(revoke.run(client.user, Date.now(), id.toLowerCase()).changes, 404, 'Sign-in not found')
    return { success: true }
  }

  return { list, remove }
}
