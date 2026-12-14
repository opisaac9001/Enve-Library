import { check, integer, transaction } from './common.mjs'

const hour = 3600000
const intervals = [0, 1, 3, 6, 12, 24, 48, 168]
const retryDelay = (attempts, interval) => Math.min(900000 * (2 ** Math.min(attempts, 5)), interval)

export function podcastSchedule(db, { auth, cache, refresh, openMedia, access, mayUsePodcasts, now = Date.now, tickMs = 30000 }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS podcast_schedule (
      show INTEGER PRIMARY KEY REFERENCES podcasts(id) ON DELETE CASCADE,
      session INTEGER REFERENCES sessions(id) ON DELETE SET NULL,
      intervalHours INTEGER NOT NULL, maxNew INTEGER NOT NULL, keep INTEGER NOT NULL,
      nextCheck INTEGER, status TEXT, cursor INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS podcast_due ON podcast_schedule(nextCheck) WHERE nextCheck IS NOT NULL;
    CREATE TABLE IF NOT EXISTS podcast_pending (
      episode INTEGER PRIMARY KEY REFERENCES podcast_episodes(id) ON DELETE CASCADE,
      show INTEGER NOT NULL REFERENCES podcast_schedule(show) ON DELETE CASCADE,
      retryAt INTEGER NOT NULL, firstFailure INTEGER, attempts INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS podcast_pending_due ON podcast_pending(show,retryAt);
  `)
  const next = `CASE WHEN a.nextCheck IS NOT NULL THEN MIN(a.nextCheck,COALESCE(
    (SELECT MIN(retryAt) FROM podcast_pending WHERE show=a.show),a.nextCheck)) END`
  const summary = db.prepare(`SELECT a.intervalHours,a.maxNew,a.keep,s.renewBy expires,
    a.nextCheck,${next} nextRun,a.status
    FROM podcast_schedule a LEFT JOIN sessions s ON s.id=a.session WHERE a.show=?`)
  const config = db.prepare('SELECT * FROM podcast_schedule WHERE show=?')
  const removeGrant = db.prepare('DELETE FROM sessions WHERE id=?')
  const end = db.prepare('UPDATE podcast_schedule SET nextCheck=?,status=? WHERE show=? AND version=?')
  const advance = db.prepare('UPDATE podcast_schedule SET nextCheck=?,cursor=? WHERE show=? AND version=?')
  const currentEpisode = db.prepare('SELECT url FROM podcast_episodes WHERE id=? AND show=?')
  const latest = db.prepare('SELECT COALESCE(MAX(id),0) id FROM podcast_episodes WHERE show=?')
  const queue = db.prepare(`INSERT OR IGNORE INTO podcast_pending(episode,show,retryAt)
    SELECT e.id,e.show,? FROM podcast_episodes e WHERE e.show=? AND e.id>?
    ORDER BY e.publishedAt DESC,e.id DESC LIMIT ?`)
  const pending = db.prepare(`SELECT e.id,q.show,e.url,p.url feed,q.retryAt,q.firstFailure,q.attempts
    FROM podcast_pending q JOIN podcast_episodes e ON e.id=q.episode JOIN podcasts p ON p.id=q.show
    WHERE q.show=? ORDER BY e.publishedAt DESC,e.id DESC`)
  const done = db.prepare('DELETE FROM podcast_pending WHERE episode=?')
  const postpone = db.prepare(`UPDATE podcast_pending SET retryAt=?,firstFailure=COALESCE(firstFailure,?),attempts=attempts+1
    WHERE episode=?`)
  const due = db.prepare(`SELECT p.*,a.show,a.session,a.intervalHours,a.maxNew,a.keep,a.nextCheck,a.cursor,a.version,${next} nextRun
    FROM podcast_schedule a JOIN podcasts p ON p.id=a.show WHERE nextRun<=?
    ORDER BY nextRun,a.show LIMIT 1`)
  const upsert = db.prepare(`INSERT INTO podcast_schedule(show,session,intervalHours,maxNew,keep,nextCheck,cursor)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(show) DO UPDATE SET session=excluded.session,intervalHours=excluded.intervalHours,
      maxNew=excluded.maxNew,keep=excluded.keep,nextCheck=excluded.nextCheck,cursor=excluded.cursor,status=NULL,
      version=podcast_schedule.version+1`)
  let timer, running, active, stopped = false
  const checking = (id) => active?.show === id && !active.controller.signal.aborted

  function describe(show) {
    const settings = summary.get(show.id) ?? {
      intervalHours: 0, maxNew: 2, keep: 10, expires: null, nextCheck: null, nextRun: null, status: null,
    }
    if (settings.intervalHours && (settings.expires ?? 0) <= now()) {
      settings.status = 'authorization-expired'
      settings.nextCheck = settings.nextRun = null
    }
    return { ...show, automation: settings }
  }

  function interrupt(id) {
    if (checking(id)) active.controller.abort()
  }

  async function configure(client, show, body) {
    const { intervalHours, maxNew, keep, password } = body
    check(intervals.includes(intervalHours), 400, 'Select a supported schedule')
    integer(maxNew, 0, 10)
    integer(keep, 1, 30)
    check(password === undefined || (typeof password === 'string' && password.length <= 4096))
    const previous = config.get(show.id)
    const settings = describe(show).automation
    const renew = intervalHours && Boolean(password)
    check(!intervalHours || renew || (settings.expires > now() && !['authorization-expired', 'permission-revoked'].includes(settings.status)),
      403, 'Enter your library password to authorize automatic podcast downloads')
    let login
    if (renew) {
      try {
        login = await auth.confirmScoped(client, password)
        check(mayUsePodcasts(login.user), 403)
      } catch (error) {
        check(error.status !== 401, 403, 'Check your library password')
        throw error
      }
    }
    const id = show.id
    await access(client)
    check(db.prepare('SELECT 1 FROM podcasts WHERE id=? AND user=?').get(id, client.user), 404)
    check(config.get(id)?.version === previous?.version, 409, 'Podcast settings changed. Reload and try again.')
    interrupt(id)
    transaction(db, () => {
      const session = login ? auth.storeScoped(login).session : intervalHours ? previous?.session : null
      const cursor = previous?.intervalHours ? previous.cursor : latest.get(id).id
      upsert.run(id, session ?? null, intervalHours, maxNew, keep, intervalHours ? now() + intervalHours * hour : null, cursor)
      for (const item of pending.all(id).slice(intervalHours ? Math.min(maxNew, keep) : 0)) done.run(item.id)
      if (previous?.session && previous.session !== session) removeGrant.run(previous.session)
    })
    if (intervalHours) cache.trim(id, keep)
  }

  function remove(show, removeSubscription) {
    interrupt(show.id)
    cache.trim(show.id, 0)
    transaction(db, () => {
      const session = config.get(show.id)?.session
      removeSubscription()
      if (session) removeGrant.run(session)
    })
  }

  async function run(show, signal) {
    const interval = show.intervalHours * hour
    const count = Math.min(show.maxNew, show.keep)
    let next = show.nextCheck
    let status = 'no-new-episodes'
    let client
    let authorizationError
    async function verify() {
      signal.throwIfAborted()
      try {
        client ??= auth.scopedClient(show.session)
        await access(client)
        check(config.get(show.id)?.session === show.session, 401)
      } catch (error) {
        authorizationError = error
        throw error
      }
      signal.throwIfAborted()
    }
    try {
      await verify()
      if (next <= now()) {
        next = now() + interval
        let checked = false
        try {
          await refresh(client, show.url, show, { signal, verify })
          checked = true
        } catch (error) {
          if (authorizationError || signal.aborted) throw error
          status = error.code === 'podcast_episode_limit' ? 'episode-limit' : 'check-failed'
          next = now() + (error.status === 429 ? 60000 : retryDelay(1, interval))
        }
        if (checked) {
          const newest = latest.get(show.id).id
          if (newest > show.cursor) status = 'updated'
          transaction(db, () => {
            if (count) queue.run(now(), show.id, show.cursor, count)
            for (const item of pending.all(show.id).slice(count)) done.run(item.id)
            advance.run(next, newest, show.id, show.version)
          })
        }
      }
      const items = pending.all(show.id).filter(item => item.retryAt <= now())
      for (const item of items) {
        if (cache.type(item.id)) {
          done.run(item.id)
          if (status === 'no-new-episodes') status = 'updated'
          continue
        }
        try {
          await verify()
          const saved = await cache.store({ item, user: show.user, keep: show.keep, openMedia, signal, verify: async () => {
            await verify()
            check(currentEpisode.get(item.id, show.id)?.url === item.url, 409, 'Podcast audio changed')
          } })
          if (saved && status === 'no-new-episodes') status = 'updated'
          done.run(item.id)
        } catch (error) {
          if (authorizationError || signal.aborted) throw error
          const storage = error.status === 507 || error.code === 'ENOSPC'
          if ([413, 415].includes(error.status) || (!storage && item.firstFailure !== null &&
              now() - item.firstFailure >= 48 * hour)) {
            done.run(item.id)
            status = 'download-skipped'
          } else {
            postpone.run(now() + retryDelay(item.attempts, interval), now(), item.id)
            status = storage ? 'storage-full' : 'download-failed'
          }
        }
      }
    } catch (error) {
      if (signal.aborted) return
      if (authorizationError && [401, 403, 404].includes(authorizationError.status)) {
        status = authorizationError.status === 401 ? 'authorization-expired' : 'permission-revoked'
        next = null
      } else {
        status = 'check-failed'
        next = now() + retryDelay(1, interval)
        for (const item of pending.all(show.id)) {
          if (item.retryAt <= now()) postpone.run(next, now(), item.id)
        }
      }
    }
    if (!signal.aborted) end.run(next, status, show.id, show.version)
  }

  function tick() {
    if (stopped || running) return
    const show = due.get(now())
    if (!show) return
    const controller = new AbortController()
    active = { show: show.id, controller }
    running = run(show, controller.signal).catch(error => {
      console.error('Could not update podcasts', error.code ?? error.name)
    }).finally(() => { running = undefined; active = undefined })
  }

  return {
    configure, describe, checking, remove,
    start() {
      timer ??= setInterval(tick, tickMs).unref()
      tick()
    },
    close() {
      stopped = true
      clearInterval(timer)
      active?.controller.abort()
      return running
    },
  }
}

