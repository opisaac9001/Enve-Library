import { check, timestamp } from './common.mjs'

const fields = ['file_id', 'location', 'progress', 'updated_at']
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const fixed = percentage => (percentage / 100).toFixed(6)

function location(text) {
  if (text.locator) return JSON.stringify(text.locator)
  if (text.page) return 'page:' + text.page
  return 'fraction:' + fixed(text.percentage)
}

function parse(value, file) {
  check(typeof value === 'string' && value.length >= 1 && value.length <= 32768, 400, 'Invalid location')
  const fraction = /^fraction:(0(?:\.\d{1,12})?|1(?:\.0{1,12})?)$/.exec(value)
  if (fraction) return { fraction: Number(fraction[1]) }
  const page = /^page:([1-9]\d{0,8})$/.exec(value)
  if (page) {
    check(file.kind === 'PDF', 422, 'Page locations need a paged file')
    return { text: { page: Number(page[1]) } }
  }
  check(file.kind === 'EPUB' && value.startsWith('{'), 422, 'Unsupported location')
  let parsed
  try {
    parsed = JSON.parse(value)
  } catch {
    check(false, 400, 'Invalid locator')
  }
  check(plain(parsed), 400, 'Invalid locator')
  return { text: { locator: parsed } }
}

export async function siloReading({ reader, updates, client, book, fileId, verify }, body) {
  const file = book.files[0]
  const envelope = text => ({
    progress: text?.updatedAt ? {
      content_id: 'ebook:' + book.id, file_id: fileId, location: location(text),
      progress: text.percentage / 100, updated_at: text.updatedAt,
    } : null,
  })
  if (body === undefined) return envelope(reader.textPosition(client.user, file))

  check(plain(body) && Object.keys(body).every(key => fields.includes(key)) && fields.every(key => key in body),
    400, 'Invalid progress')
  check(typeof body.file_id === 'string' && body.file_id.length >= 1, 400, 'Invalid file')
  check(body.file_id === fileId, 409, 'This edition has changed')
  check(Number.isFinite(body.progress) && body.progress >= 0 && body.progress <= 1, 400, 'Invalid progress')
  const editedAt = timestamp(body.updated_at)
  check(Date.parse(editedAt) <= Date.now() + 300000, 400, 'Future progress time')

  const parsed = parse(body.location, file)
  if (parsed.fraction !== undefined)
    check(Math.abs(parsed.fraction - body.progress) <= 0.000001, 400, 'Location and progress disagree')
  const previous = reader.textPosition(client.user, file)
  let text = parsed.text
  if (parsed.fraction !== undefined && previous.updatedAt && fixed(previous.percentage) === parsed.fraction.toFixed(6))
    text = previous.locator ? { locator: previous.locator } : previous.page ? { page: previous.page } : undefined
  const kept = text && parsed.fraction !== undefined
  const snapshot = JSON.stringify(previous)

  const { results: [result] } = await reader.save(client, [{
    fileId: file.id, kind: 'text', percentage: body.progress * 100, editedAt, ...(text && { text }),
  }], {
    source: 'silo',
    allow: current => {
      verify()
      check(current.version === file.version, 409, 'Edition changed')
      return !kept || JSON.stringify(reader.textPosition(client.user, file)) === snapshot
    },
  })
  if (result.status !== 'saved') return envelope(reader.textPosition(client.user, file))
  updates.publish(client.user, 'reading')
  return envelope(result.progress.text)
}
