import { constants } from 'node:fs'
import { access, stat, statfs } from 'node:fs/promises'
import { integer } from './common.mjs'
import { schemaVersion } from './local-schema.mjs'

const size = 25
const priority = { attention: 0, running: 1, idle: 2, completed: 3 }
const section = (target, label) => ({ type: 'section', target, label })

async function capacity(name, path) {
  try {
    if (!(await stat(path)).isDirectory()) throw new Error('Storage folder unavailable')
    await access(path, constants.W_OK | constants.X_OK)
    const { bsize, blocks, bavail } = await statfs(path)
    const totalBytes = bsize * blocks
    const availableBytes = bsize * Math.max(0, bavail)
    const low = availableBytes < Math.min(totalBytes * 0.05, 5 * 1024 ** 3)
    return { name, totalBytes, availableBytes, state: !availableBytes ? 'full' : low ? 'low' : 'ready' }
  } catch {
    return { name, totalBytes: null, availableBytes: null, state: 'unavailable' }
  }
}

function scanJobs(native, folders, jobs) {
  for (const { libraryId, name, unavailable } of folders) {
    const scan = native.scans.ids.has(libraryId) ? native.scans.status(libraryId) : null
    const title = 'Library scan · ' + name
    const updatedAt = scan?.finishedAt ?? scan?.startedAt ?? null
    if (unavailable || !scan) {
      jobs.push({ title, state: 'attention', updatedAt,
        detail: 'A source folder is unavailable. Check its mount and permissions before scanning again.',
        action: section('libraries', 'Check folders') })
      continue
    }
    const issue = scan.errors || scan.missing || scan.watchUnavailable || ['failed', 'interrupted'].includes(scan.state)
    const state = scan.state === 'running' ? 'running' : issue ? 'attention' : scan.state
    const detail = [scan.message, scan.missing && `${scan.missing} missing.`,
      scan.errors && `${scan.errors} unreadable.`, scan.watchUnavailable && 'Folder watching is unavailable.',
      scan.state === 'idle' ? 'No scan recorded.' : `${scan.visited} checked. ${scan.added} added.`].filter(Boolean).join(' ')
    jobs.push({ title, state, detail, updatedAt,
      ...(state !== 'running' && { action: { type: 'scan', target: libraryId, label: 'Scan library' } }) })
  }
}

function providerJobs(db, jobs) {
  const hints = {
    mismatch: 'The provider identity changed. Verify its address.',
    unreachable: 'The last check could not reach the provider. Check connectivity and test again.',
    invalid: 'The last provider check failed. Check settings and test again.',
    ok: 'The last connection check succeeded.',
    unchecked: 'Test the connection after changing settings.',
  }
  const plugins = db.prepare('SELECT name,status,checked,checked_http FROM provider_plugins WHERE enabled=1 ORDER BY name,key')
  for (const provider of plugins.all()) {
    const denied = provider.status === 'invalid' && [401, 403].includes(provider.checked_http)
    jobs.push({ title: 'Provider · ' + provider.name, updatedAt: provider.checked,
      state: provider.status === 'ok' ? 'completed' : provider.status === 'unchecked' ? 'idle' : 'attention',
      detail: denied ? 'The provider refused access. Check credentials and permissions, then test again.' : hints[provider.status],
      action: section('plugins', 'Review plugins') })
  }
  const { unknown, pending } = db.prepare(`SELECT count(*) FILTER (WHERE status='unknown') unknown,
    count(*) FILTER (WHERE status='awaiting_approval') pending FROM provider_requests`).get()
  if (pending) jobs.push({ title: 'Plugin requests', state: 'attention', updatedAt: null,
    detail: `Waiting for approval · ${pending}.`, action: section('requests', 'Review requests') })
  if (unknown) jobs.push({ title: 'Unconfirmed requests', state: 'attention', updatedAt: null,
    detail: `Unconfirmed submissions · ${unknown}. Check the provider before submitting again.`,
    action: section('plugins', 'Check providers') })
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='acquisition_jobs'").get()) return
  const counts = db.prepare(`SELECT state,count(*) n FROM acquisition_jobs
    WHERE state NOT IN ('imported','cancelled','rejected') GROUP BY state`).all()
  for (const { state, n } of counts) {
    const review = ['attention', 'awaiting_approval'].includes(state)
    jobs.push({ title: 'Book requests · ' + state.replaceAll('_', ' '), updatedAt: null,
      state: review ? 'attention' : 'running', detail: `${n} in this stage. Check transfer history before retrying.`,
      action: section('requests', 'Review requests') })
  }
}

export function localHealth(db, native, directory, backups, tools) {
  return async (client, query, verify) => {
    native.policies.requireAdmin(client.user)
    const page = integer(Number(query.get('page') ?? 0), 0, 10000)
    const [storage, folders] = await Promise.all([
      Promise.all([capacity('Library data', directory), ...(backups ? [capacity('Backups', backups)] : [])]),
      native.scans.folderHealth(),
    ])
    verify()
    native.policies.requireAdmin(client.user)
    const jobs = []
    scanJobs(native, folders, jobs)
    for (const task of native.tasks.manage(client, 'GET')) {
      const last = task.last?.status
      const state = !last ? 'idle' : last === 'IN_PROGRESS' ? 'running' : last === 'COMPLETED' ? 'completed' : 'attention'
      if (task.id === 'library-scan' && !task.enabled && !last) continue
      jobs.push({ title: task.name, state, updatedAt: task.last?.updatedAt ?? null,
        detail: [last === 'INTERRUPTED' ? 'Interrupted. Check schedule permissions.' :
          state === 'attention' ? 'Scan failed. Check the source and retry.' : '',
          task.enabled ? 'Schedule enabled.' : 'Schedule off.'].filter(Boolean).join(' '),
        ...(state !== 'running' && { action: { type: 'task', target: task.id, label: 'Run scan' } }) })
    }
    const backup = native.backups.handle(client.user, 'GET')
    const job = backup.job
    jobs.push({ title: 'Backups', updatedAt: job?.finished ?? job?.started ?? backup.items[0]?.verified ?? null,
      state: job?.state === 'failed' ? 'attention' : ['running', 'completed'].includes(job?.state) ? job.state : 'idle',
      detail: !backup.configured ? 'No backup destination configured.' :
        job?.message || (job?.state === 'running' ? 'Backup work in progress.' :
          !backup.items.length ? 'No snapshots recorded.' : backup.items[0].verified ? 'Latest snapshot verified.' :
            'Verify the latest snapshot before restoring.'),
      action: section('backups', 'Open backups') })
    const sidecars = native.sidecars.manage(client.user, 'GET')
    const { pending, failed, written, lastWrittenAt } = sidecars.status
    if (sidecars.settings.sidecar.enabled || failed) jobs.push({ title: 'Metadata sidecars',
      state: failed ? 'attention' : pending ? 'running' : 'completed', updatedAt: lastWrittenAt,
      detail: `${written} written. ${pending} pending. ${failed} failed. Retry only failed writes from Metadata.`,
      action: section('metadata', 'Review metadata') })
    const refreshes = native.jobs.handle(client, 'GET', undefined, undefined, undefined, new URLSearchParams())
    for (const item of refreshes.items) {
      const progress = item.progress
      if (!['running', 'queued', 'failed'].includes(item.status) && !progress.failed && !item.waiting) continue
      jobs.push({ title: 'Metadata · Library ' + item.target.libraryId,
        state: ['running', 'queued'].includes(item.status) ? 'running' : 'attention',
        detail: `${progress.completed} of ${progress.total} checked. ${progress.failed} failed. ${item.waiting} awaiting review.`,
        updatedAt: item.updatedAt, action: section('metadata', 'Review refreshes') })
    }
    providerJobs(db, jobs)
    jobs.sort((a, b) => priority[a.state] - priority[b.state] || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') ||
      a.title.localeCompare(b.title))
    return { checkedAt: new Date().toISOString(), schemaVersion, storage, tools, page, total: jobs.length,
      more: jobs.length > (page + 1) * size, jobs: jobs.slice(page * size, (page + 1) * size),
      attention: jobs.filter(job => job.state === 'attention').length, running: jobs.filter(job => job.state === 'running').length }
  }
}
