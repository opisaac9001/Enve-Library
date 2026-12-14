import { Cron } from 'croner'
import { check } from './common.mjs'
import { mayUseInbox } from './local-bookdrop.mjs'

export function localTasks(db, accounts, scans, inbox) {
  const tasks = new Map()
  tasks.set('library-scan', {
    available: () => scans.ids.size > 0,
    name: 'Scan library folders', run: scans.scanAll,
    allowed: user => user.permissions.canManageLibrary && [...scans.ids].every(id => user.assignedLibraries.some(row => row.id === id)),
  })
  for (const queue of inbox?.queues.values() ?? []) {
    const id = queue.libraryId
    tasks.set(queue.taskId, {
      name: 'Check the BookDrop inbox', libraryId: id, run: queue.start,
      allowed: user => mayUseInbox(user) && (!id || user.assignedLibraries.some(row => row.id === id)),
    })
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_tasks(
      id TEXT PRIMARY KEY, owner INTEGER, enabled INTEGER NOT NULL DEFAULT 0,
      expression TEXT NOT NULL DEFAULT '', status TEXT, updated TEXT
    );
    UPDATE local_tasks SET status='INTERRUPTED' WHERE status='IN_PROGRESS';
  `)
  const get = db.prepare('SELECT * FROM local_tasks WHERE id=?')
  const configure = db.prepare('UPDATE local_tasks SET expression=?,enabled=?,owner=? WHERE id=?')
  const record = db.prepare('UPDATE local_tasks SET status=?,updated=? WHERE id=?')
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
  let closing = false
  for (const id of tasks.keys()) db.prepare('INSERT OR IGNORE INTO local_tasks(id) VALUES(?)').run(id)

  function allowed(user, task) {
    const permissions = user?.permissions
    return task.available?.() !== false && !!permissions && !permissions.demoUser && (permissions.admin || (permissions.canAccessTaskManager && task.allowed(user)))
  }

  function view(id) {
    const row = get.get(id)
    const task = tasks.get(id)
    const library = task.libraryId && db.prepare('SELECT name FROM local_libraries WHERE id=?').get(task.libraryId)
    return {
      id, name: library ? task.name + ' · ' + library.name : task.name, enabled: !!row.enabled, cronExpression: row.expression, timezone,
      nextRun: task.timer?.nextRun()?.toISOString() ?? null,
      ...(row.status && { last: { status: row.status, updatedAt: row.updated } }),
    }
  }

  function launch(id) {
    const task = tasks.get(id)
    check(!closing, 503)
    if (!task.running) {
      const work = task.run()
      record.run('IN_PROGRESS', new Date().toISOString(), id)
      task.running = work.catch(() => false).then(success => {
        record.run(closing ? 'INTERRUPTED' : success ? 'COMPLETED' : 'FAILED', new Date().toISOString(), id)
      }).finally(() => { task.running = null })
    }
    return { status: 'IN_PROGRESS' }
  }

  function schedule(id, expression, enabled, owner) {
    const task = tasks.get(id)
    let timer
    if (expression) {
      try {
        timer = new Cron(expression, { paused: true, unref: true }, () => {
          if (closing || task.available?.() === false) return
          if (!allowed(accounts.get(owner), task)) {
            timer.stop()
            task.timer = null
            configure.run(expression, 0, owner, id)
            record.run('INTERRUPTED', new Date().toISOString(), id)
            return
          }
          try {
            launch(id)
          } catch {
            record.run('FAILED', new Date().toISOString(), id)
          }
        })
        if (!timer.nextRun()) throw new Error()
      } catch {
        timer?.stop()
        check(false, 400, 'Choose a valid schedule with a future run')
      }
    }
    configure.run(expression, Number(enabled), owner, id)
    task.timer?.stop()
    task.timer = enabled ? timer : null
    if (enabled) timer.resume()
    else timer?.stop()
  }

  function manage(client, method, id, body) {
    const user = accounts.get(client.user)
    check(user && (user.permissions.admin || user.permissions.canAccessTaskManager), 403)
    if (!id) return [...tasks].filter(([, task]) => allowed(user, task)).map(([key]) => view(key))
    check(tasks.has(id) && tasks.get(id).available?.() !== false, 404)
    check(allowed(user, tasks.get(id)), 403)
    if (method === 'POST') return launch(id)
    check(typeof body.enabled === 'boolean' && (body.cronExpression == null || typeof body.cronExpression === 'string'))
    const expression = body.cronExpression?.trim().replace(/\s+/g, ' ') ?? ''
    check(expression.length <= 120 && (expression ? /^[\w*?/#,-]+(?: [\w*?/#,-]+){5}$/.test(expression) : !body.enabled),
      400, 'Enter a six-field schedule')
    schedule(id, expression, body.enabled, user.id)
    return view(id)
  }

  return {
    manage, available: user => [...tasks.values()].some(task => allowed(user, task)),
    rescan: queue => launch(queue.taskId),
    listen() {
      for (const id of tasks.keys()) {
        const { expression, enabled, owner } = get.get(id)
        if (!enabled) continue
        try {
          schedule(id, expression, true, owner)
        } catch (error) {
          if (error.status !== 400) throw error
          configure.run(expression, 0, owner, id)
          record.run('FAILED', new Date().toISOString(), id)
        }
      }
      for (const queue of inbox?.queues.values() ?? []) launch(queue.taskId)
    },
    async close() {
      closing = true
      for (const task of tasks.values()) task.timer?.stop()
      await Promise.allSettled([...tasks.values()].map(task => task.running))
    },
  }
}
