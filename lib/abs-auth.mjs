import { randomBytes, randomUUID } from 'node:crypto'
import { check, digest, transaction } from './common.mjs'
import { playerAccessLifetime, playerSessions } from './player-sessions.mjs'

export const protocol = '2.36.0'
const settings = {
  id: 'enve', version: protocol, language: 'en-us', authActiveAuthMethods: ['local'],
  homeBookshelfView: 0, bookshelfView: 0, sortingIgnorePrefix: false, sortingPrefixes: [],
  dateFormat: 'yyyy-MM-dd', timeFormat: 'HH:mm', chromecastEnabled: false,
  scannerFindCovers: false, scannerCoverProvider: '', scannerParseSubtitle: false,
  scannerPreferMatchedMetadata: false, scannerDisableWatcher: true,
  storeCoverWithItem: false, storeMetadataWithItem: false, metadataFileFormat: 'json',
  rateLimitLoginRequests: 0, rateLimitLoginWindow: 0, backupSchedule: false,
  backupsToKeep: 0, maxBackupSize: 0, loggerDailyLogsToKeep: 0, loggerScannerLogsToKeep: 0, logLevel: 2,
}

export function absAuth(db, auth, native) {
  db.exec('CREATE TABLE IF NOT EXISTS abs_sessions(' +
    'session INTEGER PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,' +
    'access TEXT UNIQUE NOT NULL, refresh TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS abs_stream_tokens(access TEXT PRIMARY KEY, ' +
    'session INTEGER NOT NULL REFERENCES abs_sessions(session) ON DELETE CASCADE,expires INTEGER NOT NULL)')
  if (!db.prepare("SELECT 1 FROM pragma_table_info('abs_sessions') WHERE name='publicId'").get()) {
    transaction(db, () => {
      db.exec(`ALTER TABLE abs_sessions ADD COLUMN publicId TEXT;
        ALTER TABLE abs_sessions ADD COLUMN createdAt INTEGER;
        ALTER TABLE abs_sessions ADD COLUMN userAgent TEXT;
        CREATE UNIQUE INDEX abs_session_public_id ON abs_sessions(publicId)`)
      const assign = db.prepare('UPDATE abs_sessions SET publicId=? WHERE session=?')
      for (const { session } of db.prepare('SELECT session FROM abs_sessions').all()) assign.run(randomUUID(), session)
    })
  }
  const streamToken = db.prepare('SELECT session FROM abs_stream_tokens WHERE access=? AND expires>?')
  const find = db.prepare('SELECT session FROM abs_sessions WHERE access=? AND expires>?')
  const byRefresh = db.prepare('SELECT session FROM abs_sessions WHERE refresh=?')
  const issue = db.prepare('INSERT INTO abs_sessions(session,access,refresh,expires,publicId,createdAt,userAgent) VALUES(?,?,?,?,?,?,?) ON CONFLICT(session) DO UPDATE SET ' +
    'access=excluded.access,refresh=excluded.refresh,expires=excluded.expires')
  const end = db.prepare('DELETE FROM sessions WHERE id=?')

  function identify(req, mediaToken) {
    const bearer = req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1]
    const credential = req.headers.authorization ? bearer : mediaToken
    const lookup = !req.headers.authorization && mediaToken ? streamToken : find
    const row = credential && lookup.get(digest(credential), Date.now())
    check(row, 401, 'Sign in required')
    return auth.scopedClient(row.session)
  }

  function grant(session, agent) {
    const accessToken = randomBytes(32).toString('base64url')
    const refreshToken = randomBytes(32).toString('base64url')
    const now = Date.now()
    issue.run(session, digest(accessToken), digest(refreshToken), now + playerAccessLifetime, randomUUID(), now, agent ?? null)
    db.prepare('DELETE FROM abs_stream_tokens WHERE expires<=?').run(Date.now())
    db.prepare('INSERT INTO abs_stream_tokens VALUES(?,?,?)').run(digest(accessToken), session, Date.now() + 36 * 3600000)
    return { client: auth.scopedClient(session), tokens: { accessToken, refreshToken, token: accessToken } }
  }

  async function login({ username, password }, agent) {
    const user = await native.authenticate(username, password)
    return transaction(db, () => grant(auth.storeScoped({ user, pair: {} }).session, agent?.slice(0, 256)))
  }

  function refresh(req) {
    const secret = req.headers['x-refresh-token']
    return transaction(db, () => {
      const row = secret && byRefresh.get(digest(secret))
      check(row, 401, 'Sign in required')
      return grant(row.session)
    })
  }

  function logout(req) {
    const secret = req.headers['x-refresh-token']
    const session = secret ? byRefresh.get(digest(secret))?.session : identify(req).sessionId
    if (session) end.run(session)
    return { success: true }
  }

  return { identify, login, refresh, logout, ...playerSessions(db, { audiobookshelf: true }) }
}

export function absIdentity(account, progress, marks, seriesHideFromContinueListening, tokens, ereaderDevices) {
  const librariesAccessible = account.assignedLibraries.map(library => String(library.id))
  return {
    user: {
      id: String(account.id), username: account.username, type: 'user', ...tokens,
      isActive: true, isLocked: false, createdAt: 0, mediaProgress: progress.mediaProgress, bookmarks: marks.bookmarks,
      ...(progress.total && { mediaProgressTotal: progress.total }),
      ...(marks.total && { bookmarksTotal: marks.total }),
      seriesHideFromContinueListening, librariesAccessible, itemTagsSelected: [],
      permissions: {
        download: account.permissions.canDownload, update: false, delete: false, upload: false,
        accessAllLibraries: false, accessAllTags: true, accessExplicitContent: true,
      },
    },
    userDefaultLibraryId: librariesAccessible[0] ?? null,
    serverSettings: settings, ereaderDevices, Source: 'Enve Library',
  }
}
