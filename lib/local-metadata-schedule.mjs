import { randomUUID } from 'node:crypto'
import { localKinds } from './local-formats.mjs'
import { check, digest, integer, transaction } from './common.mjs'
import { sourcesFor } from './metadata-sources.mjs'

const day = 86400000
const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/

function nextRun(time) {
  const now = Date.now()
  const start = Date.parse(new Date(now).toISOString().slice(0, 10) + 'T' + time + ':00Z')
  return start > now ? start : start + day
}

export function localMetadataSchedule(db, policies, create, wake) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_refresh_schedules (
      library INTEGER PRIMARY KEY REFERENCES local_libraries(id) ON DELETE CASCADE,
      owner INTEGER NOT NULL, policy TEXT NOT NULL, time TEXT NOT NULL, batch INTEGER NOT NULL,
      cursor INTEGER NOT NULL DEFAULT 0, due INTEGER, last_run TEXT, message TEXT
    );
    CREATE INDEX IF NOT EXISTS local_refresh_due ON local_refresh_schedules(due) WHERE due IS NOT NULL;
    CREATE INDEX IF NOT EXISTS local_refresh_book_review ON local_refresh_items(book,job) WHERE proposal IS NOT NULL;
    CREATE INDEX IF NOT EXISTS local_refresh_book_failure ON local_refresh_failures(book,job);
  `)
  const read = db.prepare('SELECT * FROM local_refresh_schedules WHERE library=?')
  const due = db.prepare('SELECT * FROM local_refresh_schedules WHERE due<=? ORDER BY due,library LIMIT 20')
  const pause = db.prepare('UPDATE local_refresh_schedules SET due=NULL,message=? WHERE library=?')
  const advance = db.prepare('UPDATE local_refresh_schedules SET due=?,message=? WHERE library=?')
  const running = db.prepare("SELECT 1 FROM local_refresh_jobs WHERE library=? AND status IN ('running','queued')")
  const queue = db.prepare(`INSERT INTO local_refresh_items(job,book)
    SELECT ?,b.id FROM visible_local_books b
    WHERE b.library=? AND b.id>? AND b.type IN (SELECT value FROM json_each(?))
      AND NOT EXISTS (SELECT 1 FROM local_refresh_items i JOIN local_refresh_jobs j ON j.id=i.job
        WHERE i.book=b.id AND i.proposal IS NOT NULL AND j.owner=? AND j.revision=?)
      AND NOT EXISTS (SELECT 1 FROM local_refresh_failures f JOIN local_refresh_jobs j ON j.id=f.job
        WHERE f.book=b.id AND j.owner=? AND j.revision=?)
    ORDER BY b.id LIMIT ?`)
  let timer

  function view(user, policy, row) {
    const changed = row?.due != null && row.policy !== policy.revision
    return {
      revision: digest(JSON.stringify([policy.library.id, row?.owner, row?.policy, row?.time, row?.batch, row?.due, row?.last_run])),
      policyRevision: policy.revision,
      owned: !row || row.owner === user, available: sourcesFor(policy.settings, policy.providers, false).length > 0,
      enabled: row?.due != null && !changed, time: row?.time ?? '03:00', batchSize: row?.batch ?? 50,
      nextRun: row?.due != null && !changed ? new Date(row.due).toISOString() : null, lastRun: row?.last_run ?? null,
      message: changed ? 'Settings changed. Save the schedule again to resume.' : row?.message ?? null,
    }
  }

  function launch(row, policy, manual) {
    const { library, owner, time, batch, cursor } = row
    const id = randomUUID()
    const date = new Date().toISOString()
    const types = JSON.stringify(localKinds.filter(type =>
      sourcesFor(policy.settings, policy.providers, false, type).length))
    const select = after => queue.run(id, library, after, types, owner, policy.revision, owner, policy.revision, batch).changes
    const next = manual ? row.due : nextRun(time)
    const queued = transaction(db, () => {
      if (running.get(library)) {
        check(!manual, 409, 'A refresh is already running for this library.')
        advance.run(next, 'Skipped the last run because a refresh was in progress.', library)
        return false
      }
      create.run(id, owner, library, null, 0, policy.revision, 1, date, date)
      const total = select(cursor) || (cursor && select(0))
      if (!total) {
        check(!manual, 409, 'No eligible books. Check pending reviews and failed lookups.')
        db.prepare('DELETE FROM local_refresh_jobs WHERE id=?').run(id)
        advance.run(next, 'No eligible books at the last scheduled time.', library)
        return false
      }
      db.prepare('UPDATE local_refresh_jobs SET total=?,scheduled=1 WHERE id=?').run(total, id)
      db.prepare('UPDATE local_refresh_schedules SET due=?,last_run=?,message=NULL WHERE library=?').run(next, date, library)
      return true
    })
    if (queued) {
      wake()
      return id
    }
  }

  function tick() {
    for (const row of due.all(Date.now())) {
      try {
        policies.requireAdmin(row.owner)
        const policy = policies.policy(row.library)
        check(policy.revision === row.policy && timePattern.test(row.time), 409)
        integer(row.batch, 1, 500)
        launch(row, policy, false)
      } catch (error) {
        if (!error.status) console.error('Scheduled metadata refresh failed', error.code ?? error.name)
        pause.run('Schedule paused. Check access and library settings before saving again.', row.library)
      }
    }
  }

  function manage(user, library, method, body) {
    policies.requireAdmin(user)
    const policy = policies.policy(library)
    const row = read.get(library)
    const saved = view(user, policy, row)
    if (method === 'GET') return saved
    check(['POST', 'PATCH'].includes(method), 405)
    check(body.revision === saved.revision && body.policyRevision === policy.revision, 409, 'Reload the library settings and schedule.')
    if (method === 'POST') {
      check(Object.keys(body).every(key => ['revision', 'policyRevision'].includes(key)))
      check(saved.owned && saved.enabled, 409, 'Save an active schedule under your account first.')
      return launch(row, policy, true)
    }
    check(Object.keys(body).every(key => ['revision', 'policyRevision', 'time', 'batchSize', 'enabled'].includes(key)))
    const { time, batchSize, enabled } = body
    check(typeof time === 'string' && timePattern.test(time) && typeof enabled === 'boolean', 400, 'Choose a daily time in UTC.')
    integer(batchSize, 1, 500)
    check(!enabled || saved.available, 400, 'Choose an enabled library-wide metadata provider first.')
    db.prepare(`INSERT INTO local_refresh_schedules(library,owner,policy,time,batch,due) VALUES(?,?,?,?,?,?)
      ON CONFLICT(library) DO UPDATE SET owner=excluded.owner,policy=excluded.policy,time=excluded.time,
      batch=excluded.batch,due=excluded.due,message=NULL,
      cursor=CASE WHEN owner=excluded.owner AND policy=excluded.policy THEN cursor ELSE 0 END`)
      .run(library, user, policy.revision, time, batchSize, enabled ? nextRun(time) : null)
    return view(user, policy, read.get(library))
  }

  return { manage,
    listen() {
      tick()
      timer = setInterval(tick, 30000).unref()
    },
    close() { clearInterval(timer) },
  }
}
