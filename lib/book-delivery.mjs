import { isIP } from 'node:net'
import { check, digest, integer, transaction } from './common.mjs'
import { HTTPError } from '../vendor/club/http.mjs'

const deliverableTypes = ['EPUB', 'PDF', 'CBX', 'FB2', 'MOBI', 'AZW3']
// 25 MB message ceiling after base64 expansion.
const maxAttachmentKb = 18 * 1024
const perHour = 10
const repeatMinutes = 10
const minute = 60_000
const hostname = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/
const address = /^[^\s@<>,;:"'()[\]\\]+@[^\s@<>,;:"'()[\]\\]+\.[^\s@<>,;:"'()[\]\\]+$/
const providerKeys = ['name', 'host', 'port', 'startTls', 'auth', 'username', 'password', 'fromAddress', 'shared']

function line(value, max, label) {
  check(typeof value === 'string' && !/[\u0000-\u001f\u007f]/.test(value), 400, 'Enter ' + label)
  const trimmed = value.normalize('NFC').trim()
  check(trimmed && [...trimmed].length <= max, 400, 'Enter ' + label)
  return trimmed
}

function email(value, label = 'an email address') {
  const trimmed = line(value, 255, label)
  check(address.test(trimmed), 400, 'Enter ' + label)
  return trimmed
}

function host(value) {
  const trimmed = line(value, 253, 'a mail server host name or IP address').toLowerCase()
  check(isIP(trimmed) || hostname.test(trimmed), 400, 'Enter a mail server host name or IP address')
  return trimmed
}

function secret(value) {
  check(typeof value === 'string' && value.length <= 1024 && !/[\u0000-\u001f\u007f]/.test(value), 400, 'Enter the password')
  return value
}

function security(provider) {
  if (provider.port === 465) return 'tls'
  return provider.startTls ? 'starttls' : 'none'
}

function providerView(provider, me) {
  const owned = provider.userId === me.id
  const view = { id: provider.id, name: provider.name, shared: !!provider.shared, owned, isDefault: !!provider.defaultProvider }
  if (provider.revision) view.revision = provider.revision
  if (!owned) return view
  return {
    ...view,
    host: provider.host,
    port: provider.port,
    security: security(provider),
    auth: !!provider.auth,
    username: provider.username ?? '',
    fromAddress: provider.fromAddress ?? '',
    plaintextCredentials: !!provider.auth && security(provider) === 'none',
  }
}

const recipientView = ({ id, name, email, defaultRecipient }) => ({ id, name, email, isDefault: !!defaultRecipient })

function providerRequest(body, current) {
  check(body && typeof body === 'object' && !Array.isArray(body))
  check(Object.keys(body).every((key) => providerKeys.includes(key)), 400, 'Unsupported provider setting')
  const pick = (key, read, fallback) => (body[key] === undefined ? fallback : read(body[key]))
  const flag = (value) => {
    check(typeof value === 'boolean')
    return value
  }
  const request = {
    name: pick('name', (value) => line(value, 100, 'a provider name'), current?.name),
    host: pick('host', host, current?.host),
    port: pick('port', (value) => integer(value, 1, 65535), current?.port),
    startTls: pick('startTls', flag, current?.startTls ?? true),
    auth: pick('auth', flag, current?.auth ?? true),
    username: pick('username', (value) => (value === '' ? '' : line(value, 255, 'a username')), current?.username ?? ''),
    fromAddress: pick('fromAddress', (value) => (value === '' ? '' : email(value, 'a from address')), current?.fromAddress ?? ''),
    shared: pick('shared', flag, current?.shared ?? false),
  }
  check(request.name, 400, 'Enter a provider name')
  check(request.host, 400, 'Enter a mail server host name or IP address')
  check(request.port, 400, 'Enter a port between 1 and 65535')
  check(!(request.port === 465 && request.startTls), 400, 'Port 465 uses TLS from the start. Turn off STARTTLS.')
  check(!request.auth || request.username, 400, 'Enter a username')
  check(address.test(request.fromAddress || request.username), 400, 'Enter a from address')
  if (body.password !== undefined) request.password = secret(body.password)
  else if (!current) request.password = ''
  check(!request.auth || (current ? request.password !== '' : request.password), 400, 'Enter the password')
  return request
}

export function recipientRequest(body, current, recipients) {
  check(body && typeof body === 'object' && !Array.isArray(body))
  check(Object.keys(body).every((key) => ['name', 'email', 'isDefault'].includes(key)), 400, 'Unsupported recipient setting')
  check(body.isDefault === undefined || typeof body.isDefault === 'boolean')
  const request = {
    name: body.name === undefined ? current?.name : line(body.name, 100, 'a recipient name'),
    email: body.email === undefined ? current?.email : email(body.email),
    defaultRecipient: body.isDefault ?? current?.defaultRecipient ?? false,
  }
  check(request.name, 400, 'Enter a recipient name')
  check(request.email, 400, 'Enter an email address')
  const taken = recipients.some((recipient) => recipient.id !== current?.id && recipient.email.toLowerCase() === request.email.toLowerCase())
  check(!taken, 409, 'That address is already saved')
  if (current?.defaultRecipient) check(request.defaultRecipient, 400, 'Choose another default recipient instead')
  if (!recipients.some((recipient) => recipient.defaultRecipient && recipient.id !== current?.id)) request.defaultRecipient = true
  return request
}

export function mayDeliver(permissions, standalone) {
  return Boolean(permissions && !permissions.demoUser &&
    (permissions.admin || (permissions.canEmailBook && (!standalone || permissions.canDownload))))
}

export function bookDelivery(db, catalog, now = Date.now, local) {
  db.exec(`CREATE TABLE IF NOT EXISTS deliveries (
    id INTEGER PRIMARY KEY, user INTEGER, book INTEGER, file INTEGER, recipient INTEGER, at INTEGER, state TEXT
  )`)
  if (!db.prepare("SELECT 1 FROM pragma_table_info('deliveries') WHERE name='destination'").get())
    db.exec('ALTER TABLE deliveries ADD COLUMN destination TEXT')
  const prune = db.prepare('DELETE FROM deliveries WHERE at<?')
  const recent = db.prepare('SELECT COUNT(*) AS count FROM deliveries WHERE user=? AND at>=?')
  const repeat = db.prepare("SELECT 1 FROM deliveries WHERE user=? AND file=? AND (recipient=? OR destination=?) AND at>=? AND state<>'failed'")
  const reserve = db.prepare('INSERT INTO deliveries(user,book,file,recipient,destination,at,state) VALUES(?,?,?,?,?,?,?)')
  const settle = db.prepare('UPDATE deliveries SET state=? WHERE id=?')
  const release = db.prepare('DELETE FROM deliveries WHERE id=?')

  async function account(client) {
    const me = await client.get('users/me')
    const permissions = me.permissions ?? {}
    check(me.id === client.user && mayDeliver(permissions, local), 403)
    return { id: me.id, admin: !!permissions.admin, assignedLibraries: me.assignedLibraries }
  }

  async function directory(client, me) {
    if (local) return local.directory(me)
    const [providers, recipients] = await Promise.all([client.get('email/providers'), client.get('email/recipients')])
    return {
      providers: providers.filter((provider) => (me.admin ? provider.userId === me.id : provider.shared && provider.userId !== me.id)),
      recipients: recipients.filter((recipient) => recipient.userId === me.id),
    }
  }

  function view(me, { providers, recipients }) {
    return {
      providers: providers.map((provider) => providerView(provider, me)),
      recipients: recipients.map(recipientView),
      canManageProviders: me.admin,
      ...(local && { standalone: true }),
      limits: { maxAttachmentKb, perHour, repeatMinutes, formats: deliverableTypes },
    }
  }

  function claim(user, book, file, recipient, destination) {
    const at = now()
    return transaction(db, () => {
      prune.run(at - 24 * 60 * minute)
      check(!repeat.get(user, file, recipient, destination, at - repeatMinutes * minute), 429, 'This book was just sent to that recipient')
      check(recent.get(user, at - 60 * minute).count < perHour, 429, 'Delivery limit reached. Try again later.')
      return Number(reserve.run(user, book, file, recipient, destination, at, 'pending').lastInsertRowid)
    })
  }

  async function send(client, body, verify) {
    check(body && typeof body === 'object' && !Array.isArray(body))
    const keys = ['bookId', 'bookFileId', 'providerId', 'recipientId']
    check(Object.keys(body).every(key => keys.includes(key) || (local && ['recipientEmail', 'fileVersion', 'providerRevision'].includes(key))))
    const [bookId, bookFileId, providerId, recipientId] = keys.map((key) => integer(body[key]))
    const me = await account(client)
    const saved = local && local.directory(me)
    const target = saved?.recipients.find(row => row.id === recipientId)
    if (local) check(target, 404, 'Choose a saved recipient')
    const destination = target ? digest(JSON.stringify([client.user, target.email.toLowerCase()])) : null
    const slot = claim(client.user, bookId, bookFileId, recipientId, destination)
    let request
    let recipient
    try {
      const [book, raw, entries] = await Promise.all([
        catalog.detail(client, bookId),
        client.get('books/' + bookId),
        saved || directory(client, me),
      ])
      const edition = book.files.find(file => file.id === bookFileId)
      check(edition, 404, 'Edition unavailable')
      const file = [raw.primaryFile, ...(raw.alternativeFormats ?? [])].find((item) => item?.id === bookFileId)
      check(raw.id === bookId && file, 404, 'Edition unavailable')
      check(deliverableTypes.includes(file.bookType) && !file.folderBased, 400, 'This format cannot be sent by email')
      check(Number.isFinite(file.fileSizeKb) && (file.fileSizeKb > 0 || (local && file.fileSizeKb === 0)), 400, 'File size unknown. Rescan the library first.')
      check(file.fileSizeKb <= maxAttachmentKb, 413, 'This file is too large to send by email')
      const provider = entries.providers.find(({ id }) => id === providerId)
      check(provider, 404, 'Choose an available email provider')
      recipient = entries.recipients.find(({ id }) => id === recipientId)
      check(recipient, 404, 'Choose a saved recipient')
      if (local) {
        check((body.providerRevision === undefined || body.providerRevision === provider.revision) &&
          (body.recipientEmail === undefined || body.recipientEmail === recipient.email) &&
          (body.fileVersion === undefined || body.fileVersion === edition.version), 409, 'Delivery settings or file changed. Reopen Book delivery before sending.')
        await local.send(client, edition, provider, recipient, maxAttachmentKb * 1024, async () => {
          const current = await account(client)
          await verify()
          return current
        })
      } else {
        request = { bookId, bookFileId, providerId, recipientId }
        await client.post('email/book', request)
      }
    } catch (error) {
      if (local && ['smtp_rejected', 'smtp_unknown'].includes(error.code)) {
        settle.run(error.code === 'smtp_rejected' ? 'failed' : 'unknown', slot)
        throw error
      }
      const definite = !request || (error instanceof HTTPError && [400, 401, 403, 404, 409, 429].includes(error.status))
      if (definite) release.run(slot)
      else settle.run('unknown', slot)
      if (request && !definite) throw new HTTPError(502, 'Delivery status unknown. Check your inbox before retrying.')
      throw error
    }
    const status = local ? 'accepted' : 'queued'
    settle.run(status, slot)
    return { status, bookId, bookFileId, recipient: { id: recipient.id, name: recipient.name } }
  }

  async function providers(client, me, method, id, body) {
    check(me.admin, 403)
    const { providers: owned } = await directory(client, me)
    const current = id === undefined ? undefined : owned.find((provider) => provider.id === id)
    check(id === undefined || current, 404)
    if (method === 'DELETE') return local.removeProvider(me, id)
    const request = providerRequest(body, current)
    check(!owned.some((provider) => provider.id !== id && provider.name.toLowerCase() === request.name.toLowerCase()), 409, 'Choose a different provider name')
    if (local) return providerView(local.saveProvider(me, id, request), me)
    const saved = method === 'POST' ? await client.post('email/providers', request) : await client.put('email/providers/' + id, request)
    return providerView(saved, me)
  }

  async function recipients(client, me, method, id, body) {
    const { recipients: own } = await directory(client, me)
    const current = id === undefined ? undefined : own.find((recipient) => recipient.id === id)
    check(id === undefined || current, 404)
    if (method === 'DELETE') {
      check(!current.defaultRecipient, 409, 'Choose another default recipient before removing this one')
      if (local) return local.saveRecipient(me, id)
      const response = await client.request('email/recipients/' + id, undefined, undefined, 'DELETE')
      await response.body?.cancel()
      check(response.ok, [403, 404].includes(response.status) ? response.status : 502, 'Could not remove the recipient')
      return
    }
    const request = recipientRequest(body, current, own)
    if (local) return recipientView(local.saveRecipient(me, id, request))
    const saved = method === 'POST' ? await client.post('email/recipients', request) : await client.put('email/recipients/' + id, request)
    return recipientView(saved)
  }

  return async function deliver(client, method, group, id, body, verify) {
    const target = id === undefined || id === null ? undefined : integer(Number(id))
    if (group === 'send') {
      check(method === 'POST' && target === undefined, 405)
      return send(client, body, verify)
    }
    const me = await account(client)
    if (group === 'directory') {
      check(method === 'GET', 405)
      return view(me, await directory(client, me))
    }
    check(['providers', 'recipients'].includes(group), 404)
    const allowed = target === undefined ? ['POST'] : group === 'providers' && !local ? ['PATCH'] : ['PATCH', 'DELETE']
    check(allowed.includes(method), 405)
    return group === 'providers' ? providers(client, me, method, target, body) : recipients(client, me, method, target, body)
  }
}
