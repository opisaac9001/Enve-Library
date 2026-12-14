import { createCipheriv, createDecipheriv, hash, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createTransport } from 'nodemailer'
import { HTTPError } from '../vendor/club/http.mjs'
import { check, transaction } from './common.mjs'
import { mediaTypes } from './media.mjs'

const identity = ({ host, port, startTls, username }) => JSON.stringify([host, port, startTls, username])

function credentials(folder) {
  const path = join(folder, '.smtp-key')
  function read(create) {
    try {
      const key = readFileSync(path)
      check(key.length === 32, 503, 'Invalid SMTP storage key')
      return key
    } catch (error) {
      check(create && error.code === 'ENOENT', 503, 'SMTP storage key unavailable')
      const key = randomBytes(32)
      writeFileSync(path, key, { flag: 'wx', mode: 0o600 })
      return key
    }
  }

  return {
    encrypt(password, settings) {
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', read(true), nonce)
      cipher.setAAD(Buffer.from(identity(settings)))
      const data = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()])
      return Buffer.concat([nonce, cipher.getAuthTag(), data])
    },
    decrypt(bytes, settings) {
      try {
        const cipher = createDecipheriv('aes-256-gcm', read(false), bytes.subarray(0, 12))
        cipher.setAAD(Buffer.from(identity(settings)))
        cipher.setAuthTag(bytes.subarray(12, 28))
        return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8')
      } catch {
        throw new HTTPError(503, 'Re-enter the SMTP password in Book delivery')
      }
    },
  }
}

async function submit(provider, password, recipient, file, content) {
  const { host, port, startTls, username, fromAddress } = provider
  const transport = createTransport({
    host, port, secure: port === 465, requireTLS: startTls, ignoreTLS: !startTls && port !== 465,
    ...(provider.auth && { auth: { user: username, pass: password } }),
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 60000,
    disableFileAccess: true, disableUrlAccess: true,
  })
  const filename = file.filename.replace(/[\u0000-\u001f\u007f]/g, '')
  const from = fromAddress || username
  try {
    await transport.sendMail({
      envelope: { from, to: [recipient.email] }, from: { address: from, name: 'Enve Library' },
      to: { address: recipient.email, name: recipient.name },
      subject: filename, text: 'Your file from Enve Library is attached.',
      attachments: [{ filename, content, contentType: mediaTypes[file.format] }],
    })
  } catch (error) {
    if (error.code === 'EAUTH') throw new HTTPError(502, 'The mail server refused authentication', 'smtp_rejected')
    if (error.code === 'ETLS') throw new HTTPError(502, 'Could not establish a secure SMTP connection', 'smtp_rejected')
    if (error.responseCode >= 400 || error.code === 'EENVELOPE')
      throw new HTTPError(502, 'The mail server declined this delivery', 'smtp_rejected')
    if (error.code === 'EDNS' || error.errno === 'ECONNREFUSED' || error.syscall === 'connect')
      throw new HTTPError(502, 'Could not connect to the mail server', 'smtp_rejected')
    throw new HTTPError(502, 'Delivery status unknown. Check your inbox before retrying.', 'smtp_unknown')
  } finally {
    transport.close()
  }
}

export function localDelivery(db, folder) {
  const secrets = credentials(folder)
  db.exec('CREATE TABLE IF NOT EXISTS local_mail_providers(' +
    'id INTEGER PRIMARY KEY AUTOINCREMENT, userId INTEGER NOT NULL REFERENCES local_accounts(id) ON DELETE CASCADE,' +
    'settings TEXT NOT NULL, secret BLOB);' +
    'CREATE TABLE IF NOT EXISTS local_mail_recipients(' +
    'id INTEGER PRIMARY KEY AUTOINCREMENT, userId INTEGER NOT NULL REFERENCES local_accounts(id) ON DELETE CASCADE,' +
    'name TEXT NOT NULL, email TEXT NOT NULL COLLATE NOCASE, defaultRecipient INTEGER NOT NULL, UNIQUE(userId,email));' +
    'CREATE UNIQUE INDEX IF NOT EXISTS local_mail_default ON local_mail_recipients(userId) WHERE defaultRecipient=1')
  const authorized = ' FROM local_mail_providers WHERE userId IN (SELECT id FROM local_accounts WHERE admin=1) AND '
  const providers = db.prepare('SELECT id,userId,settings' + authorized + '(userId=? OR ' +
    "(? AND json_extract(settings,'$.shared')=1)) ORDER BY id")
  const recipients = db.prepare('SELECT * FROM local_mail_recipients WHERE userId=? ORDER BY id')
  const saved = db.prepare('SELECT *' + authorized + 'id=?')
  const entry = db.prepare('SELECT * FROM local_mail_recipients WHERE id=? AND userId=?')
  const providerView = ({ id, userId, settings }, index) => ({ id, userId, ...JSON.parse(settings), defaultProvider: index === 0 })
  let sending = 0

  function directory(me) {
    return {
      providers: providers.all(me.id, Number(!me.admin)).map(providerView),
      recipients: recipients.all(me.id).map(row => ({ ...row, defaultRecipient: Boolean(row.defaultRecipient) })),
    }
  }

  function saveProvider(me, id, input) {
    const { password, ...settings } = input
    const previous = id && saved.get(id)
    check(!id || previous?.userId === me.id, 404)
    check(!settings.auth || settings.port === 465 || settings.startTls, 400, 'Use TLS when signing in to SMTP')
    let secret = null
    if (settings.auth) {
      if (password) secret = secrets.encrypt(password, settings)
      else {
        check(previous?.secret && identity(JSON.parse(previous.settings)) === identity(settings), 400,
          'Enter the password again for this SMTP connection')
        secret = previous.secret
      }
    }
    const json = JSON.stringify({ ...settings, revision: randomUUID() })
    if (id) db.prepare('UPDATE local_mail_providers SET settings=?,secret=? WHERE id=?').run(json, secret, id)
    else {
      check(providers.all(me.id, 0).length < 16, 409, 'Remove a provider before adding another')
      id = Number(db.prepare('INSERT INTO local_mail_providers(userId,settings,secret) VALUES(?,?,?)').run(me.id, json, secret).lastInsertRowid)
    }
    return directory(me).providers.find(row => row.id === id)
  }

  function removeProvider(me, id) {
    check(db.prepare('DELETE FROM local_mail_providers WHERE id=? AND userId=?').run(id, me.id).changes, 404)
  }

  function saveRecipient(me, id, input) {
    return transaction(db, () => {
      if (!input) {
        check(db.prepare('DELETE FROM local_mail_recipients WHERE id=? AND userId=? AND defaultRecipient=0').run(id, me.id).changes, 409)
        return
      }
      const { name, email, defaultRecipient } = input
      if (defaultRecipient) db.prepare('UPDATE local_mail_recipients SET defaultRecipient=0 WHERE userId=?').run(me.id)
      if (id) {
        check(db.prepare('UPDATE local_mail_recipients SET name=?,email=?,defaultRecipient=? WHERE id=? AND userId=?')
          .run(name, email, Number(defaultRecipient), id, me.id).changes, 404)
      } else {
        check(recipients.all(me.id).length < 100, 409, 'Remove a recipient before adding another')
        id = Number(db.prepare('INSERT INTO local_mail_recipients(userId,name,email,defaultRecipient) VALUES(?,?,?,?)')
          .run(me.id, name, email, Number(defaultRecipient)).lastInsertRowid)
      }
      return entry.get(id, me.id)
    })
  }

  function replaceRecipients(me, entries) {
    return transaction(db, () => {
      const existing = new Map(recipients.all(me.id).map(row => [row.email.toLowerCase(), row]))
      const keep = new Set(entries.map(({ email }) => email.toLowerCase()))
      const remove = db.prepare('DELETE FROM local_mail_recipients WHERE id=? AND userId=?')
      for (const [key, row] of existing) if (!keep.has(key)) remove.run(row.id, me.id)
      const rename = db.prepare('UPDATE local_mail_recipients SET name=?,email=? WHERE id=? AND userId=?')
      const insert = db.prepare('INSERT INTO local_mail_recipients(userId,name,email,defaultRecipient) VALUES(?,?,?,0)')
      for (const { name, email } of entries) {
        const row = existing.get(email.toLowerCase())
        if (row) rename.run(name, email, row.id, me.id)
        else insert.run(me.id, name, email)
      }
      if (entries.length && !db.prepare('SELECT 1 FROM local_mail_recipients WHERE userId=? AND defaultRecipient=1').get(me.id))
        db.prepare('UPDATE local_mail_recipients SET defaultRecipient=1 WHERE userId=? AND email=?').run(me.id, entries[0].email)
      return recipients.all(me.id)
    })
  }

  async function send(client, file, provider, recipient, limit, verify) {
    check(sending < 2, 429, 'Other files are being sent. Try again shortly.')
    sending++
    try {
      const path = 'books/' + file.id + '/content?bookType=' + file.kind
      const source = await client.request(path)
      const length = Number(source.headers.get('content-length'))
      if (!source.ok || !length || length > limit) {
        await source.body?.cancel()
        check(length <= limit, 413, 'This file is too large to send by email')
        throw new HTTPError(404, 'Edition unavailable')
      }
      const content = Buffer.from(await source.arrayBuffer())
      const checksum = hash('sha256', content)
      check(content.length === length && source.headers.get('etag') === '"' + checksum + '"', 412, 'The file changed. Rescan it first.')
      const me = await verify()
      const latest = db.prepare('SELECT hash,library FROM visible_local_books WHERE id=?').get(file.id)
      check(latest?.hash === checksum && me.assignedLibraries.some(library => library.id === latest.library), 404, 'Edition unavailable')
      const row = saved.get(provider.id)
      check(row && row.userId === provider.userId && (me.admin ? row.userId === me.id : JSON.parse(row.settings).shared), 403)
      const settings = JSON.parse(row.settings)
      check(Object.entries(settings).every(([key, value]) => provider[key] === value) &&
        entry.get(recipient.id, me.id)?.email === recipient.email, 409, 'Delivery settings changed. Review them again.')
      const password = settings.auth && secrets.decrypt(row.secret, settings)
      await submit(settings, password, recipient, file, content)
    } finally {
      sending--
    }
  }

  return { directory, saveProvider, removeProvider, saveRecipient, replaceRecipients, send }
}

