import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { coverResponse, coverTransfer, coverValue, coversMatch } from '../lib/cover-transfer.mjs'
import { metadataEditor } from '../lib/bulk-metadata.mjs'

const ffmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0

function still(color) {
  const result = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=' + color + ':size=100x160',
    '-frames:v', '1', '-c:v', 'png', '-threads', '1', '-f', 'image2pipe', 'pipe:1'])
  assert.equal(result.status, 0, result.stderr.toString())
  return result.stdout
}

test('cover data is bounded and typed, and decoder rejects disguised nonimages', { skip: !ffmpeg }, async () => {
  const tools = coverTransfer()
  assert.equal(coverValue('cover', Buffer.from('<svg/>').toString('base64')), null)
  assert.equal(await tools.normalize(Buffer.from('<svg/>'), 'cover'), null)
  const jpeg = await tools.normalize(still('red'), 'audiobookCover')
  assert.ok(coverValue('audiobookCover', jpeg))
  assert.equal(coverValue('audiobookCover', jpeg + ' '), null)
  assert.equal(coverValue('audiobookCover', 'A'.repeat(440000)), null)
  assert.equal(await coverResponse(new Response(null, { status: 404 })), null)
  await assert.rejects(coverResponse(new Response(new Uint8Array(4 * 1024 * 1024 + 1)), true), { status: 413 })
})

test('cover writes recheck editing access, slot lock and bytes, and verify saved art after a lost response', { skip: !ffmpeg }, async () => {
  const service = coverTransfer()
  const input = await service.normalize(still('blue'), 'audiobookCover')
  const op = coverValue('audiobookCover', input)
  let stored = still('red')
  let locked = false
  let mayReplace = true
  let started = 0
  let uploaded = 0
  const client = {
    user: 6,
    async get(path) {
      if (path === 'users/me') return { id: this.user, permissions: { canBulkEditMetadata: true, canEditMetadata: mayReplace } }
      return { id: 10, libraryId: 2, primaryFile: { id: 30, bookType: 'EPUB' },
        alternativeFormats: [{ id: 31, bookType: 'AUDIOBOOK' }], metadata: { title: 'Atlas', audiobookCoverLocked: locked } }
    },
    async request(path) {
      assert.equal(path, 'media/book/10/audiobook-cover')
      return new Response(stored)
    },
    async upload(path, open) {
      assert.equal(path, 'books/10/metadata/audiobook-cover/upload')
      const { headers, body } = open()
      assert.match(headers['Content-Type'], /^multipart\/form-data; boundary=enve-cover-/)
      const chunks = []
      for await (const chunk of body) chunks.push(chunk)
      assert.match(chunks[0].toString(), /name="file"; filename="cover.jpg"\r\nContent-Type: image\/jpeg/)
      stored = chunks[1]
      uploaded++
      throw Object.assign(new Error('Lost upload response'), { status: 502 })
    },
  }
  const editor = metadataEditor(null, service)
  const selected = [op]
  const read = () => editor.readOverlay(client, 10, selected, 2)
  const keep = await editor.readOverlay(client, 10, [{ ...op, fill: true }], 2)
  assert.equal(keep.fields[0].status, 'preserved')
  assert.ok(!coversMatch(keep.fields[0].before, keep.fields[0].incoming))
  const before = await read()
  mayReplace = false
  const write = item => editor.writeOverlay(client, 2, item, selected, () => started++)
  await assert.rejects(write(before), { status: 403 })
  mayReplace = true
  locked = true
  assert.equal(await write(before), 'stale')
  locked = false
  assert.equal(started, 0)
  assert.equal(await write(before), 'updated')
  assert.equal(uploaded, 1)
  assert.equal(started, 1)
  assert.equal(await editor.readOverlayResult(client, 2, before, selected), 'updated')
  assert.equal(uploaded, 1)
  assert.equal((await read()).fields[0].status, 'unchanged')
})

test('an embedded GIF comic cover can be converted without changing editor upload types', { skip: !ffmpeg }, async () => {
  const tools = coverTransfer()
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
  assert.equal(await tools.artwork(gif, false), null)
  assert.equal((await tools.comicCover(gif)).readUInt16BE(), 0xffd8)
})
