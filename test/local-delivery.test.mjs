import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { fixture, managedEdition, password, epub } from './standalone-fixture.mjs'
import { archiveReader } from '../lib/comic-archive.mjs'
import { rar } from './rar-fixture.mjs'

const base = 'enve/delivery'
const recipient = { name: 'Desk', email: 'reader@example.invalid' }

async function mailSink(t) {
  const sink = { commands: [], messages: [] }
  const server = createServer(socket => {
    socket.setEncoding('utf8')
    socket.on('error', () => socket.destroy())
    socket.write('220 test.invalid SMTP\r\n')
    let input = ''
    let lines
    socket.on('data', chunk => {
      input += chunk
      while (input.includes('\r\n')) {
        const end = input.indexOf('\r\n')
        const line = input.slice(0, end)
        input = input.slice(end + 2)
        if (lines) {
          if (line !== '.') {
            lines.push(line)
            continue
          }
          sink.messages.push(lines.join('\r\n'))
          lines = undefined
          if (sink.disconnect) return socket.destroy()
          socket.write('250 queued\r\n')
          continue
        }
        sink.commands.push(line)
        if (line.startsWith('EHLO')) socket.write('250-test.invalid\r\n250 8BITMIME\r\n')
        else if (line === 'QUIT') socket.end('221 Bye\r\n')
        else if (line === 'STARTTLS') socket.write('454 TLS unavailable\r\n')
        else if (line.startsWith('RCPT') && sink.reject) socket.write('550 do not leak the private relay diagnostic\r\n')
        else if (line === 'DATA') {
          lines = []
          socket.write('354 send body\r\n')
        } else socket.write('250 ok\r\n')
      }
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  sink.provider = { name: 'Local', host: '127.0.0.1', port: server.address().port, fromAddress: 'library@example.invalid',
    auth: false, startTls: false, shared: true }
  return sink
}

async function setup(t, absClients = false) {
  const env = await fixture(t)
  const sink = await mailSink(t)
  await env.start({ username: 'admin', password, folders: env.folders, absClients })
  const token = await env.login('admin')
  const call = (suffix = '', body, status = 200, bearer = token, method = body ? 'POST' : 'GET') =>
    env.api(base + suffix, { token: bearer, method, body, status })
  const provider = await call('/providers', sink.provider)
  const target = await call('/recipients', recipient)
  const send = (id, status = 202, bearer = token, fields = {}) => call('/send', {
    bookId: id, bookFileId: id, providerId: provider.id, recipientId: target.id, ...fields,
  }, status, bearer)
  return { ...env, sink, call, token, provider, target, send }
}

function attachment(message) {
  const match = /Content-Transfer-Encoding: base64\r\n(?:[^\r]+\r\n)*\r\n([a-zA-Z0-9+/=\r\n]+)\r\n--/i.exec(message)
  assert.ok(match, 'missing attachment')
  return Buffer.from(match[1], 'base64')
}

test('standalone delivery sends the selected EPUB once and retains the directory and repeat limit across restart', async t => {
  const { api, url, token, send, call, sink, start, stop, provider } = await setup(t)
  assert.ok((await api('enve')).features.includes('book-delivery-v1'))
  assert.ok((await api('auth/me', { token })).canEmailBooks)
  assert.ok((await call()).standalone)
  const id = await managedEdition(url(), token, 'Coast.epub', epub)
  await send(id, 409, token, { fileVersion: 'old' })
  await call('/providers/' + provider.id, { name: 'Updated relay' }, 200, token, 'PATCH')
  await send(id, 409, token, { providerRevision: provider.revision })
  await send(id, 409, token, { recipientEmail: 'previous@example.invalid' })
  await send(id, 400, token, { to: 'unknown@example.invalid' })
  const result = await send(id)
  assert.equal(result.status, 'accepted')
  assert.equal(result.recipient.name, recipient.name)
  assert.ok(sink.commands.includes('MAIL FROM:<library@example.invalid>'))
  assert.ok(sink.commands.includes('RCPT TO:<reader@example.invalid>'))
  assert.match(sink.messages[0], /application\/epub\+zip/)
  assert.match(sink.messages[0], /Coast\.epub/)
  assert.deepEqual(attachment(sink.messages[0]), epub)
  await stop()
  await start()
  assert.equal((await call()).providers[0].name, 'Updated relay')
  await send(id, 429)
  assert.equal(sink.messages.length, 1)
})

test('shared relays hide configuration, require both grants and only send to a personal recipient in scope', async t => {
  const { api, call, token, send, target, provider, login, url, sink } = await setup(t)
  const id = await managedEdition(url(), token, 'Coast.epub', epub)
  const user = await api('enve/admin/accounts', { method: 'POST', token, status: 201, body: {
    username: 'patron', password, email: 'patron@example.invalid', libraryIds: [1], permissions: { canEmailBook: true },
  } })
  const reader = await login('patron')
  assert.equal((await api('auth/me', { token: reader })).canEmailBooks, false)
  await call('', undefined, 403, reader)
  await send(id, 403, reader)
  const accountPath = 'enve/admin/accounts/' + user.id
  const updated = await api(accountPath, { method: 'PATCH', token, body: { revision: user.revision, permissions: { canDownload: true } } })
  const directory = await call('', undefined, 200, reader)
  assert.ok(provider.revision)
  assert.deepEqual(directory.providers, [{ revision: provider.revision, id: provider.id, owned: false, shared: true, isDefault: true, name: 'Local' }])
  assert.deepEqual(directory.recipients, [])
  const path = '/providers/' + provider.id
  await call(path, { shared: false }, 403, reader, 'PATCH')
  await call(path, undefined, 403, reader, 'DELETE')
  await call('/recipients/' + target.id, { name: 'foreign' }, 404, reader, 'PATCH')
  await send(id, 404, reader)
  const own = await call('/recipients', recipient, 200, reader)
  await call(path, { shared: false }, 200, token, 'PATCH')
  await send(id, 404, reader, { recipientId: own.id })
  await call(path, { shared: true }, 200, token, 'PATCH')
  const other = await api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Other' }, status: 201 })
  const unavailable = await managedEdition(url(), token, 'Private.epub', epub, other.id)
  await send(unavailable, 404, reader, { recipientId: own.id })
  assert.deepEqual(sink.commands, [])
  await send(id, 202, reader, { recipientId: own.id })
  await api(accountPath, { method: 'PATCH', token, body: { revision: updated.revision, permissions: { canEmailBook: false } } })
  await call('', undefined, 403, reader)
  await call(path, undefined, 204, token, 'DELETE')
  assert.equal((await call()).providers.length, 0)
  assert.equal(sink.messages.length, 1)
})

test('recipient defaults and duplicate checks are maintained on changes and deletion', async t => {
  const { call, token, target } = await setup(t)
  assert.ok(target.isDefault)
  const path = '/recipients/' + target.id
  await call(path, undefined, 409, token, 'DELETE')
  await call('/recipients', { name: 'Duplicate', email: recipient.email.toUpperCase() }, 409)
  const replacement = await call('/recipients', { name: 'Phone', email: 'other@example.invalid', isDefault: true })
  assert.equal((await call()).recipients.find(item => item.id === target.id).isDefault, false)
  await call(path, undefined, 204, token, 'DELETE')
  assert.deepEqual((await call()).recipients, [replacement])
})

test('authenticated SMTP requires encryption and a fresh password on endpoint changes, without disclosing it', async t => {
  const { data, call, url, token, sink, send, provider, stop, start } = await setup(t)
  const path = '/providers/' + provider.id
  const patch = (body, status = 200) => call(path, body, status, token, 'PATCH')
  const credentials = { auth: true, username: 'publisher', password: 'test-only-smtp-pass' }
  await patch(credentials, 400)
  const saved = await patch({ ...credentials, startTls: true })
  assert.ok(!JSON.stringify(saved).includes(credentials.password))
  assert.equal((await stat(join(data, '.smtp-key'))).mode & 0o777, 0o600)
  const db = new DatabaseSync(join(data, 'native.sqlite'))
  const before = db.prepare('SELECT * FROM local_mail_providers').get()
  assert.ok(!before.settings.includes(credentials.password))
  assert.ok(!Buffer.from(before.secret).includes(credentials.password))
  await patch({ host: 'different.example.invalid' }, 400)
  await patch({ username: 'another' }, 400)
  await patch({ name: 'Changed' })
  await stop()
  await start()
  assert.ok(!JSON.stringify(await call()).includes(credentials.password))
  const id = await managedEdition(url(), token, 'Coast.epub', epub)
  const rejected = await send(id, 502)
  assert.equal(rejected.code, 'smtp_rejected')
  assert.ok(sink.commands.includes('STARTTLS'))
  assert.ok(!sink.commands.some(cmd => cmd.startsWith('AUTH') || cmd.startsWith('MAIL')))
  await patch({ auth: false, startTls: false })
  assert.equal(db.prepare('SELECT secret FROM local_mail_providers').get().secret, null)
  db.close()
  await send(id)
})

test('a declined envelope allows corrections, but a lost acknowledgement never triggers a duplicate', async t => {
  const { send, sink, token, url } = await setup(t)
  const id = await managedEdition(url(), token, 'Coast.epub', epub)
  sink.reject = true
  const rejection = await send(id, 502)
  assert.equal(rejection.code, 'smtp_rejected')
  assert.ok(!rejection.message.includes('private relay diagnostic'))
  sink.reject = false
  sink.disconnect = true
  assert.equal((await send(id, 502)).code, 'smtp_unknown')
  await send(id, 429)
  assert.equal(sink.messages.length, 1)
})

test('standalone delivery preserves scanned CBR bytes and stops when the original changes', { skip: !archiveReader }, async t => {
  const { sink, send, media, rescan, token, query, target, call } = await setup(t)
  const image = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
  const bytes = rar([['01.gif', image]])
  const file = join(media, 'Watch.cbr')
  await writeFile(file, bytes)
  await rescan(token)
  const [comic] = (await query(token)).items
  await send(comic.id)
  assert.deepEqual(attachment(sink.messages[0]), await readFile(file))
  const second = await call('/recipients', { ...recipient, email: 'other@example.invalid' })
  assert.notEqual(second.id, target.id)
  await writeFile(file, Buffer.from('replacement'))
  await send(comic.id, 412, token, { recipientId: second.id })
  assert.equal(sink.messages.length, 1)
})


test('a delivery that the relay accepted still blocks duplicates if the final database update fails', async t => {
  const { data, send, token, url, sink } = await setup(t)
  const id = await managedEdition(url(), token, 'Coast.epub', epub)
  const db = new DatabaseSync(join(data, 'native.sqlite'))
  t.after(() => db.close())
  db.exec("CREATE TRIGGER interrupted AFTER UPDATE ON deliveries WHEN NEW.state='accepted' " +
    "BEGIN SELECT RAISE(ABORT, 'deliberate interruption'); END")
  const original = t.mock.method(console, 'error', () => {})
  await send(id, 500)
  assert.equal(original.mock.callCount(), 1)
  await send(id, 429)
  assert.equal(sink.messages.length, 1)
})

test('the attachment limit uses exact bytes even when the catalog rounds down to KiB', async t => {
  const { data, send, token, url, sink } = await setup(t)
  const id = await managedEdition(url(), token, 'Coast.epub', epub)
  const db = new DatabaseSync(join(data, 'native.sqlite'))
  t.after(() => db.close())
  db.prepare('UPDATE local_books SET bytes=? WHERE id=?').run(18 * 1024 * 1024 + 1, id)
  await send(id, 413)
  assert.deepEqual(sink.commands, [])
})

async function abs(env, path, { token, body, status = 200, method = body ? 'POST' : 'GET' } = {}) {
  const response = await fetch(new URL(path, env.url()), {
    method,
    headers: { ...(token && { authorization: 'Bearer ' + token }), ...(body && { 'content-type': 'application/json' }) },
    body: body && JSON.stringify(body),
  })
  assert.equal(response.status, status, method + ' ' + path)
  return response.json()
}

async function absSetup(t) {
  const env = await setup(t, true)
  const signIn = async username => {
    const session = await abs(env, '/login', { body: { username, password } })
    assert.ok(session.user.token)
    return session
  }
  const devices = (token, ereaderDevices, status = 200) =>
    abs(env, '/api/me/ereader-devices', { token, body: { ereaderDevices }, status })
  const deliver = (token, libraryItemId, deviceName, status = 200, fields = {}) =>
    abs(env, '/api/emails/send-ebook-to-device', { token, body: { libraryItemId, deviceName, ...fields }, status })
  return { ...env, signIn, devices, deliver }
}

test('audiobookshelf login lists personal native recipients as e-reader devices', async t => {
  const { signIn } = await absSetup(t)
  const session = await signIn('admin')
  assert.deepEqual(session.ereaderDevices, [{
    name: recipient.name, email: recipient.email, availabilityOption: 'specificUsers', users: [session.user.id],
  }])
})

test('audiobookshelf device replacement is atomic and scoped to the signed-in account', async t => {
  const { api, call, token, signIn, devices } = await absSetup(t)
  const { user } = await signIn('admin')
  const before = (await call()).recipients
  const phone = { name: 'Phone', email: 'phone@example.invalid', availabilityOption: 'specificUsers', users: [user.id] }
  await devices(user.token, [phone, { ...phone, name: 'Broken', email: 'not-an-address' }], 400)
  await devices(user.token, [phone, { ...phone, name: 'Copy', email: phone.email.toUpperCase() }], 400)
  await devices(user.token, [phone, { ...phone, name: phone.name, email: 'other@example.invalid' }], 400)
  await devices(user.token, [{ ...phone, availabilityOption: 'everyone', users: [] }], 400)
  await devices(user.token, [{ ...phone, users: [String(Number(user.id) + 1)] }], 400)
  assert.deepEqual((await call()).recipients, before)
  const saved = await devices(user.token, [phone])
  assert.deepEqual(saved.ereaderDevices, [phone])
  assert.deepEqual((await call()).recipients.map(({ name, email }) => ({ name, email })), [{ name: phone.name, email: phone.email }])
  assert.deepEqual((await signIn('admin')).ereaderDevices, [phone])
  await api('enve/admin/accounts', { method: 'POST', token, status: 201, body: {
    username: 'patron', password, email: 'patron@example.invalid', libraryIds: [1],
    permissions: { canEmailBook: true, canDownload: true },
  } })
  const patron = await signIn('patron')
  assert.deepEqual(patron.ereaderDevices, [])
  await devices(patron.user.token, [{ ...phone, users: [user.id] }], 400)
  await devices(patron.user.token, [])
  assert.deepEqual((await signIn('admin')).ereaderDevices, [phone])
})

test('audiobookshelf send-to-device mails the exact EPUB once across native and audiobookshelf requests', async t => {
  const { url, token, sink, send, signIn, deliver } = await absSetup(t)
  const id = await managedEdition(url(), token, 'Coast.epub', epub)
  const { user } = await signIn('admin')
  await deliver(user.token, id, recipient.name, 400)
  await deliver(user.token, String(id), '', 400)
  await deliver(user.token, String(id), undefined, 400)
  await deliver(user.token, 'missing', recipient.name, 400)
  await deliver(undefined, String(id), recipient.name, 401)
  assert.deepEqual(sink.commands, [])
  const result = await deliver(user.token, String(id), recipient.name)
  assert.equal(typeof result, 'object')
  assert.equal(result.success, true)
  assert.equal(sink.messages.length, 1)
  assert.ok(sink.commands.includes('RCPT TO:<reader@example.invalid>'))
  assert.match(sink.messages[0], /application\/epub\+zip/)
  assert.match(sink.messages[0], /Coast\.epub/)
  assert.deepEqual(attachment(sink.messages[0]), epub)
  await deliver(user.token, String(id), recipient.name, 429)
  await send(id, 429)
  assert.equal(sink.messages.length, 1)
})

test('a native delivery blocks the audiobookshelf repeat', async t => {
  const { url, token, sink, send, signIn, deliver, devices, call, target } = await absSetup(t)
  const id = await managedEdition(url(), token, 'Coast.epub', epub)
  await send(id)
  const { user, ereaderDevices } = await signIn('admin')
  await devices(user.token, [{ ...ereaderDevices[0], name: 'New name' }])
  const [saved] = (await call()).recipients
  assert.equal(saved.id, target.id)
  assert.ok(saved.isDefault)
  await deliver(user.token, String(id), 'New name', 429)
  await devices(user.token, [])
  assert.deepEqual((await call()).recipients, [])
  await devices(user.token, [{ ...ereaderDevices[0], email: recipient.email.toUpperCase() }])
  await deliver(user.token, String(id), recipient.name, 429)
  assert.equal(sink.messages.length, 1)
})

test('audiobookshelf send-to-device never mails foreign or unsaved addresses', async t => {
  const { api, url, token, sink, signIn, devices, deliver } = await absSetup(t)
  const id = await managedEdition(url(), token, 'Coast.epub', epub)
  await api('enve/admin/accounts', { method: 'POST', token, status: 201, body: {
    username: 'patron', password, email: 'patron@example.invalid', libraryIds: [1],
    permissions: { canEmailBook: true, canDownload: true },
  } })
  const patron = await signIn('patron')
  await deliver(patron.user.token, String(id), recipient.name, 404)
  await deliver(patron.user.token, String(id), recipient.email, 404)
  await deliver(patron.user.token, String(id), 'Ghost', 400, { email: 'ghost@example.invalid' })
  const admin = await signIn('admin')
  await deliver(admin.user.token, String(id), 'Ghost', 400, { email: 'ghost@example.invalid' })
  await devices(admin.user.token, [{
    name: 'Phone', email: 'phone@example.invalid', availabilityOption: 'specificUsers', users: [admin.user.id],
  }])
  await deliver(admin.user.token, String(id), recipient.name, 404)
  const other = await api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Other' }, status: 201 })
  const hidden = await managedEdition(url(), token, 'Private.epub', epub, other.id)
  await devices(patron.user.token, [{
    name: 'Desk', email: 'patron-desk@example.invalid', availabilityOption: 'specificUsers', users: [patron.user.id],
  }])
  await deliver(patron.user.token, String(hidden), 'Desk', 404)
  assert.deepEqual(sink.commands, [])
  assert.equal(sink.messages.length, 0)
})

test('Audiobookshelf delivery rechecks reader grants, shared relays and recipient ambiguity', async t => {
  const { api, call, token, url, sink, signIn, devices, deliver, provider } = await absSetup(t)
  const id = String(await managedEdition(url(), token, 'Coast.epub', epub))
  const account = await api('enve/admin/accounts', { method: 'POST', token, status: 201, body: {
    username: 'reader', password, email: 'reader@example.invalid', libraryIds: [1],
    permissions: { canDownload: true, canEmailBook: true },
  } })
  const { user } = await signIn('reader')
  const device = { name: 'Tablet', email: 'tablet@example.invalid', availabilityOption: 'specificUsers', users: [user.id] }
  await devices(user.token, [device])
  await call('/providers/' + provider.id, { shared: false }, 200, token, 'PATCH')
  await deliver(user.token, id, device.name, 409)
  await call('/providers/' + provider.id, { shared: true }, 200, token, 'PATCH')
  const admin = await signIn('admin')
  await call('/recipients', { name: recipient.name, email: 'second@example.invalid' })
  await deliver(admin.user.token, id, recipient.name, 409)
  assert.deepEqual(sink.commands, [])
  await deliver(user.token, id, device.name)
  assert.ok(sink.commands.includes('RCPT TO:<tablet@example.invalid>'))
  await api('enve/admin/accounts/' + account.id, { method: 'PATCH', token, body: {
    revision: account.revision, permissions: { canDownload: false },
  } })
  const unsigned = await signIn('reader')
  assert.deepEqual(unsigned.ereaderDevices, [])
  await devices(unsigned.user.token, [], 403)
  await deliver(unsigned.user.token, id, device.name, 403)
  assert.equal(sink.messages.length, 1)
})
