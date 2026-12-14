import { check, integer, transaction } from './common.mjs'

const retentionDays = 90
const maxEntries = 20000
const maxFailures = 2000
const cutoff = () => new Date(Date.now() - retentionDays * 86400000).toISOString()
const events = [
  ['sign-in', 'password', 'Password sign-in'],
  ['sign-in', 'oidc', 'Single sign-on'],
  ['sign-in', 'player', 'Audiobookshelf client sign-in'],
  ['sign-in', 'setup', 'Administrator enrollment'],
  ['sign-in', 'join', 'Invitation enrollment'],
  ['accounts', 'account-create', 'Create account', /^POST enve\/admin\/accounts$/],
  ['accounts', 'account-edit', 'Change account or permissions', /^PATCH enve\/admin\/accounts\/(\d+)$/],
  ['accounts', 'account-reset', 'Reset account password', /^POST enve\/admin\/accounts\/(\d+)\/password$/],
  ['accounts', 'account-remove', 'Remove account', /^POST enve\/admin\/accounts\/(\d+)\/remove$/],
  ['accounts', 'invite', 'Create invitation', /^POST enve\/admin\/accounts\/invitations$/],
  ['accounts', 'revoke-invite', 'Revoke invitation', /^POST enve\/admin\/accounts\/invitations\/\d+\/revoke$/],
  ['libraries', 'library-create', 'Create library', /^POST enve\/admin\/libraries$/],
  ['libraries', 'library-edit', 'Change library', /^PATCH enve\/admin\/libraries\/(\d+)$/],
  ['libraries', 'library-remove', 'Remove library', /^POST enve\/admin\/libraries\/(\d+)\/remove$/],
  ['libraries', 'folder-add', 'Connect source folder', /^POST enve\/admin\/libraries\/(\d+)\/sources$/],
  ['libraries', 'folder-edit', 'Change folder monitoring', /^PATCH enve\/admin\/libraries\/(\d+)\/sources\/[a-f0-9]{64}$/],
  ['libraries', 'folder-remove', 'Disconnect source folder', /^POST enve\/admin\/libraries\/(\d+)\/sources\/[a-f0-9]{64}\/remove$/],
  ['libraries', 'grants', 'Apply migration permissions', /^POST enve\/admin\/migration\/reader-grant-apply$/],
  ['libraries', 'undo-grants', 'Undo migration permissions', /^POST enve\/admin\/migration\/reader-grants\/undo$/],
  ['libraries', 'club-recover', 'Recover private club list', /^POST enve\/admin\/migration\/closed-lists\/restore$/],
  ['libraries', 'club-discard', 'Discard saved club list', /^POST enve\/admin\/migration\/closed-lists\/discard$/],
  ['libraries', 'rollback', 'Apply migration rollback', /^POST enve\/admin\/migration\/rollback\/apply$/],
  ['backups', 'backup-start', 'Start backup', /^POST enve\/admin\/backups$/],
  ['backups', 'backup-schedule', 'Change backup schedule', /^PUT enve\/admin\/backups\/schedule$/],
  ['backups', 'backup-verify', 'Start backup verification', /^POST enve\/admin\/backups\/[a-f0-9-]{36}\/verify$/],
  ['backups', 'backup-cancel', 'Request backup cancellation', /^POST enve\/admin\/backups\/[a-f0-9-]{36}\/cancel$/],
  ['access', 'password-change', 'Change own password', /^POST auth\/password$/],
  ['access', 'oidc-connect', 'Link single sign-on', /^POST auth\/oidc\/connection\/confirm$/],
  ['access', 'oidc-remove', 'Unlink single sign-on', /^POST auth\/oidc\/connection\/remove$/],
  ['access', 'key-create', 'Create API key', /^POST enve\/api-keys$/],
  ['access', 'key-rotate', 'Rotate API key', /^POST enve\/api-keys\/[a-f0-9-]{36}\/rotate$/],
  ['access', 'key-edit', 'Change API key', /^PATCH enve\/api-keys\/[a-f0-9-]{36}$/],
  ['access', 'key-revoke', 'Revoke API key', /^DELETE enve\/api-keys\/[a-f0-9-]{36}$/],
  ['access', 'reader-create', 'Create reader key', /^POST enve\/(?:opds|koreader)-keys$/],
  ['access', 'reader-revoke', 'Revoke reader key', /^DELETE enve\/(?:opds|koreader)-keys\/\d+$/],
  ['settings', 'metadata', 'Change metadata settings', /^PATCH enve\/admin\/metadata\/(?:providers|order|writeback)$/],
  ['settings', 'library-metadata', 'Change library metadata settings', /^PATCH enve\/admin\/metadata\/libraries\/(\d+)$/],
  ['settings', 'metadata-reset', 'Reset library metadata settings', /^POST enve\/admin\/metadata\/libraries\/(\d+)\/reset$/],
  ['settings', 'metadata-schedule', 'Change metadata schedule', /^PUT enve\/admin\/metadata\/libraries\/(\d+)\/schedule$/],
  ['settings', 'plugin-add', 'Add plugin', /^POST enve\/admin\/plugins$/],
  ['settings', 'plugin-change', 'Change plugin', /^PATCH enve\/admin\/plugins\/[a-z0-9-]+$/],
  ['settings', 'plugin-remove', 'Remove plugin', /^DELETE enve\/admin\/plugins\/[a-z0-9-]+$/],
  ['settings', 'destinations', 'Change download destinations', /^PUT enve\/admin\/acquisition\/destinations$/],
]
const labels = new Map(events.map(([category, action, label]) => [action, { category, label }]))
const categories = new Set(events.map(([category]) => category))
const positive = id => Number.isSafeInteger(id) && id > 0 ? id : null

export function adminActivity(db, requireAdmin) {
  db.exec('CREATE TABLE IF NOT EXISTS admin_activity(' +
    'id INTEGER PRIMARY KEY AUTOINCREMENT,at TEXT NOT NULL,category TEXT NOT NULL,action TEXT NOT NULL,' +
    'outcome TEXT NOT NULL,actorId INTEGER,targetId INTEGER);' +
    'CREATE INDEX IF NOT EXISTS admin_activity_time ON admin_activity(at)')
  const expire = db.prepare('DELETE FROM admin_activity WHERE at<?')
  db.exec("CREATE INDEX IF NOT EXISTS admin_activity_failures ON admin_activity(id) WHERE outcome='failure'")
  const trimFailures = db.prepare(`DELETE FROM admin_activity WHERE outcome='failure' AND id<=(
    SELECT id FROM admin_activity WHERE outcome='failure' ORDER BY id DESC LIMIT 1 OFFSET ?)`)
  const trim = db.prepare('DELETE FROM admin_activity WHERE id<=(SELECT id FROM admin_activity ORDER BY id DESC LIMIT 1 OFFSET ?)')
  const insert = db.prepare('INSERT INTO admin_activity(at,category,action,outcome,actorId,targetId) VALUES(?,?,?,?,?,?)')
  expire.run(cutoff())

  function record(action, actor, ok, target) {
    try {
      transaction(db, () => {
        const { category } = labels.get(action)
        const { lastInsertRowid } = insert.run(new Date().toISOString(), category, action,
          ok ? 'success' : 'failure', positive(actor), positive(target))
        expire.run(cutoff())
        if (!ok && lastInsertRowid > maxFailures) trimFailures.run(maxFailures)
        if (lastInsertRowid > maxEntries) trim.run(maxEntries)
      })
    } catch (error) {
      console.error('Could not save administrator activity', error.code ?? error.name)
    }
  }

  async function signIn(action, perform) {
    try {
      const result = await perform()
      record(action, Number(result?.user?.id), true)
      return result
    } catch (error) {
      record(action, null, false)
      throw error
    }
  }

  function watch(route, actor) {
    if (route.startsWith('GET ')) return
    for (const [, action, , pattern] of events) {
      const match = pattern?.exec(route)
      if (!match) continue
      const create = action === 'account-create' || action === 'library-create'
      return (ok, id) => record(action, actor, ok, create && ok ? id : Number(match[1]))
    }
  }

  function list(user, query) {
    requireAdmin(user)
    const limit = integer(+(query.get('limit') ?? 25), 1, 100)
    const before = integer(+(query.get('before') ?? Number.MAX_SAFE_INTEGER))
    const category = query.get('category')
    const outcome = query.get('outcome')
    check(category === null || categories.has(category))
    check(outcome === null || ['success', 'failure'].includes(outcome))
    const rows = db.prepare('SELECT a.*,u.username actor FROM admin_activity a LEFT JOIN local_accounts u ON u.id=a.actorId ' +
      'WHERE a.id<? AND a.at>=? AND (? IS NULL OR a.category=?) AND (? IS NULL OR a.outcome=?) ORDER BY a.id DESC LIMIT ?')
      .all(before, cutoff(), category, category, outcome, outcome, limit + 1)
    const items = rows.slice(0, limit).map(row => ({ ...row, label: labels.get(row.action)?.label ?? 'Administrative action' }))
    return { items, nextBefore: rows.length > limit ? items.at(-1).id : null, retentionDays, maxEntries }
  }

  return { watch, signIn, list }
}
