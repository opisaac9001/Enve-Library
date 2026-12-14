import { check, integer } from './common.mjs'
import { mayDeliver, recipientRequest } from './book-delivery.mjs'
import { ebookFormats } from './abs-items.mjs'

const personal = (account, recipients) => recipients.map(({ name, email }) => ({
  name, email, availabilityOption: 'specificUsers', users: [String(account.id)],
}))

export function absDevices(mail, deliverBooks, books) {
  function list(account) {
    return mayDeliver(account.permissions, true) ? personal(account, mail.directory(account).recipients) : []
  }

  function replace(account, body) {
    check(mayDeliver(account.permissions, true), 403)
    check(Array.isArray(body?.ereaderDevices) && Object.keys(body).length === 1)
    check(body.ereaderDevices.length <= 100, 400, 'Save up to 100 devices')
    const names = new Set()
    const addresses = new Set()
    const entries = body.ereaderDevices.map(device => {
      check(device?.availabilityOption === 'specificUsers' && Array.isArray(device.users) &&
        device.users.length === 1 && device.users[0] === String(account.id))
      const { name, email } = recipientRequest({ name: device.name, email: device.email }, null, [])
      check(!names.has(name) && !addresses.has(email.toLowerCase()), 400, 'Duplicate device name or address')
      names.add(name)
      addresses.add(email.toLowerCase())
      return { name, email }
    })
    return { ereaderDevices: personal(account, mail.replaceRecipients(account, entries)) }
  }

  async function send(client, account, body, verify) {
    check(mayDeliver(account.permissions, true), 403)
    check(typeof body?.deviceName === 'string' && body.deviceName.trim() && Object.keys(body).length === 2)
    check(typeof body.libraryItemId === 'string' && /^[1-9]\d{0,15}$/.test(body.libraryItemId))
    const bookId = integer(Number(body.libraryItemId))
    const { providers, recipients } = mail.directory(account)
    const matches = recipients.filter(row => row.name === body.deviceName)
    check(matches.length, 404, 'Unknown device')
    check(matches.length === 1, 409, 'Choose a unique name in Book delivery')
    const [recipient] = matches
    const provider = providers.find(row => row.defaultProvider)
    check(provider, 409, 'Configure an email provider in Book delivery')
    const book = await books.detail(client, bookId)
    const file = book.files[0]
    check(ebookFormats.has(file.format), 404, 'No ebook for this item')
    verify()
    await deliverBooks(client, 'POST', 'send', undefined, {
      bookId, bookFileId: file.id, fileVersion: file.version, providerId: provider.id,
      providerRevision: provider.revision, recipientId: recipient.id, recipientEmail: recipient.email,
    }, verify)
    return { success: true }
  }

  return { list, replace, send }
}
