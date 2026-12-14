import { randomUUID } from 'node:crypto'
import { check, digest, transaction } from './common.mjs'

export function identityConnections(db, auth, provider) {
  db.exec('CREATE TABLE IF NOT EXISTS local_oidc_links(' +
    'account INTEGER PRIMARY KEY REFERENCES local_accounts(id) ON DELETE CASCADE,' +
    'issuer TEXT NOT NULL, subject TEXT NOT NULL, label TEXT NOT NULL, revision TEXT NOT NULL, UNIQUE(issuer,subject));' +
    'CREATE TABLE IF NOT EXISTS local_oidc_reviews(' +
    'session INTEGER PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, provider TEXT NOT NULL, state TEXT UNIQUE,' +
    'subject TEXT, label TEXT, revision TEXT NOT NULL, expires INTEGER NOT NULL)')
  const find = db.prepare('SELECT issuer,label,revision FROM local_oidc_links WHERE account=?')
  const linked = db.prepare('SELECT account FROM local_oidc_links WHERE issuer=? AND subject=?')
  const review = db.prepare('SELECT subject,label,revision FROM local_oidc_reviews WHERE session=? AND provider=? AND expires>?')
  const clear = db.prepare('DELETE FROM local_oidc_reviews WHERE session=?')
  const active = db.prepare('SELECT user FROM sessions WHERE id=? AND refresh IS NULL AND expires>?')

  function view(client) {
    const { browserSession, user } = client
    check(browserSession && active.get(browserSession, Date.now())?.user === user, 403, 'Use a signed-in browser to manage single sign-on')
    const connection = find.get(user)
    const pending = review.get(browserSession, provider.key, Date.now())
    return {
      issuer: connection?.issuer ?? provider.issuer,
      linked: Boolean(connection),
      revision: connection?.revision ?? provider.key,
      ...(connection && { label: connection.label, providerChanged: connection.issuer !== provider.issuer }),
      ...(!connection && pending?.subject && { pending: { label: pending.label, revision: pending.revision } }),
    }
  }

  async function confirmPassword(client, password) {
    check(typeof password === 'string' && password.length > 0 && Buffer.byteLength(password) <= 1024, 400, 'Enter your current library password')
    try {
      await auth.confirmScoped(client, password)
    } catch (error) {
      if (error.status !== 401) throw error
      check(false, 403, 'Check your current library password')
    }
  }

  async function manage(client, action, body, authorize) {
    const current = view(client)
    if (!action) return current
    const { browserSession, user } = client
    if (action === 'start' || action === 'remove') {
      check(current.revision === body?.revision, 409, 'Reopen single sign-on and try again')
      await confirmPassword(client, body.password)
      if (action === 'remove') {
        check(current.linked && view(client).revision === current.revision, 409)
        transaction(db, () => {
          db.prepare('DELETE FROM local_oidc_links WHERE account=?').run(user)
          db.prepare('DELETE FROM sessions WHERE user=? AND access IS NOT NULL').run(user)
        })
        return
      }
      check(!current.linked, 409, 'Disconnect the existing identity first')
      const { authorizationUrl, state, expires } = await authorize()
      check(!view(client).linked, 409)
      db.prepare('DELETE FROM local_oidc_reviews WHERE expires<=?').run(Date.now())
      db.prepare('INSERT OR REPLACE INTO local_oidc_reviews(session,provider,state,revision,expires) VALUES(?,?,?,?,?)')
        .run(browserSession, provider.key, digest(state), randomUUID(), expires)
      return { authorizationUrl }
    }
    const pending = review.get(browserSession, provider.key, Date.now())
    check(pending?.subject && body?.revision === pending.revision, 409, 'The request expired or changed. Start again.')
    if (action === 'confirm') {
      transaction(db, () => {
        check(!current.linked && !linked.get(provider.issuer, pending.subject), 409, 'That account is already connected')
        db.prepare('INSERT INTO local_oidc_links VALUES(?,?,?,?,?)')
          .run(user, provider.issuer, pending.subject, pending.label, randomUUID())
        clear.run(browserSession)
      })
    } else {
      check(action === 'cancel', 404)
      clear.run(browserSession)
    }
    return view(client)
  }

  function stage(state, { subject, label }) {
    const row = db.prepare('SELECT session FROM local_oidc_reviews WHERE state=? AND provider=? AND expires>?')
      .get(digest(state), provider.key, Date.now())
    const session = row && active.get(row.session, Date.now())
    const hash = digest(subject)
    check(session && !find.get(session.user) && !linked.get(provider.issuer, hash), 409)
    db.prepare('UPDATE local_oidc_reviews SET state=NULL,subject=?,label=?,revision=? WHERE session=?')
      .run(hash, label, randomUUID(), row.session)
  }

  function signIn(identity, browser, res) {
    const row = linked.get(provider.issuer, digest(identity.subject))
    check(row, 403, 'Connect single sign-on from your Enve Library account first')
    return auth.localSession(row.account, browser, res)
  }

  return { manage, stage, signIn }
}
