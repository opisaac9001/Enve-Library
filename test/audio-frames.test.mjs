import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { incompleteFrames } from '../lib/audio-frames.mjs'

const requirements = { skip: !['ffmpeg', 'ffprobe'].every(tool => spawnSync(tool, ['-version']).status === 0) }

async function scratch(t) {
  const directory = await mkdtemp(join(tmpdir(), 'enve-frames-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  let count = 0
  const encode = async (args, extension, duration = 6) => {
    const file = join(directory, ++count + '.' + extension)
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=' + duration,
      '-metadata', 'title=Chapter', ...args, file])
    const probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'packet=pos,size', '-of', 'json', file])
    const packets = JSON.parse(probe).packets.map(({ pos, size }) => [Number(pos), Number(size)])
    return { bytes: await readFile(file), packets }
  }
  const detect = async (bytes, format, signal) => {
    const file = join(directory, ++count + '.bin')
    await writeFile(file, bytes)
    const handle = await open(file)
    try {
      return await incompleteFrames(handle, bytes.length, format, signal)
    } finally {
      await handle.close()
    }
  }
  return { encode, detect }
}

const ape = () => {
  const item = Buffer.concat([Buffer.alloc(8), Buffer.from('Album\0Coast')])
  item.writeUInt32LE(5, 0)
  const footer = Buffer.alloc(32)
  footer.write('APETAGEX', 0, 'latin1')
  footer.writeUInt32LE(2000, 8)
  footer.writeUInt32LE(item.length + 32, 12)
  footer.writeUInt32LE(1, 16)
  return Buffer.concat([item, footer])
}

const cases = [
  ['CBR MP3 with Info header', ['-c:a', 'libmp3lame', '-b:a', '128k'], 'mp3', true],
  ['VBR MP3 with Xing header', ['-c:a', 'libmp3lame', '-q:a', '5'], 'mp3', true],
  ['MPEG-2 mono MP3', ['-c:a', 'libmp3lame', '-ar', '22050', '-ac', '1', '-q:a', '7'], 'mp3', true],
  ['MP3 without Xing header', ['-c:a', 'libmp3lame', '-b:a', '96k', '-write_xing', '0'], 'mp3', false],
  ['ADTS AAC', ['-c:a', 'aac', '-b:a', '96k', '-f', 'adts'], 'aac', false],
  ['ADTS AAC with ID3v2', ['-c:a', 'aac', '-b:a', '64k', '-f', 'adts', '-write_id3v2', '1'], 'aac', false],
]

for (const [name, args, format, boundary] of cases) {
  test(name + ' is complete as written and incomplete once cut', requirements, async t => {
    const { encode, detect } = await scratch(t)
    const { bytes, packets } = await encode(args, format)
    const [pos, size] = packets.at(-1)
    assert.equal(pos + size, bytes.length)
    assert.equal(await detect(bytes, format), false)
    assert.equal(await detect(bytes.subarray(0, pos + 11), format), true)
    assert.equal(await detect(bytes.subarray(0, pos + Math.floor(size / 2)), format), true)
    assert.equal(await detect(bytes.subarray(0, packets.at(-40)[0]), format), boundary)
    assert.equal(await detect(Buffer.concat([bytes, ape()]), format), false)
    assert.equal(await detect(Buffer.concat([bytes, Buffer.alloc(4096)]), format), false)
  })
}

test('MP3 trailers are skipped before the final frame is inspected', requirements, async t => {
  const { encode, detect } = await scratch(t)
  const { bytes, packets } = await encode(['-c:a', 'libmp3lame', '-q:a', '4', '-write_id3v1', '1'], 'mp3')
  const end = packets.at(-1)[0] + packets.at(-1)[1]
  assert.equal(bytes.length, end + 128)
  const id3v1 = bytes.subarray(end)
  const lyrics = Buffer.from('LYRICSBEGININD00002' + '10' + 'LYR00005Coast' + '000034LYRICS200', 'latin1')
  assert.equal(await detect(bytes, 'mp3'), false)
  assert.equal(await detect(Buffer.concat([bytes.subarray(0, end), ape(), id3v1]), 'mp3'), false)
  assert.equal(await detect(Buffer.concat([bytes.subarray(0, end), lyrics, id3v1]), 'mp3'), false)
  assert.equal(await detect(Buffer.concat([bytes.subarray(0, end - 100), id3v1]), 'mp3'), true)
  assert.equal(await detect(Buffer.concat([bytes.subarray(0, packets.at(-5)[0]), ape(), id3v1]), 'mp3'), true)
})

test('a Xing byte count that includes the ID3v2 tag is accepted', requirements, async t => {
  const { encode, detect } = await scratch(t)
  const { bytes } = await encode(['-c:a', 'libmp3lame', '-b:a', '64k'], 'mp3')
  const start = 10 + (bytes[6] << 21 | bytes[7] << 14 | bytes[8] << 7 | bytes[9])
  const at = Math.max(bytes.indexOf('Info', start), bytes.indexOf('Xing', start))
  assert.ok(at > start && at < start + 40 && bytes.readUInt32BE(at + 4) & 2)
  const field = at + (bytes.readUInt32BE(at + 4) & 1 ? 12 : 8)
  assert.ok(start + bytes.readUInt32BE(field) <= bytes.length)
  const whole = Buffer.from(bytes)
  whole.writeUInt32BE(bytes.length, field)
  assert.equal(await detect(whole, 'mp3'), false)
})

test('short clips and unrelated bytes are not reported', requirements, async t => {
  const { encode, detect } = await scratch(t)
  for (const [args, format] of [[['-c:a', 'libmp3lame'], 'mp3'], [['-c:a', 'aac', '-f', 'adts'], 'aac']]) {
    const { bytes, packets } = await encode(args, format, 0.05)
    assert.ok(packets.length < 6)
    assert.equal(await detect(bytes, format), false)
    assert.equal(await detect(bytes.subarray(0, bytes.length - 20), format), false)
  }
  for (let round = 0; round < 40; round++) {
    const bytes = randomBytes(1 + round * 3000)
    assert.equal(await detect(bytes, 'mp3'), false)
    assert.equal(await detect(bytes, 'aac'), false)
  }
  assert.equal(await detect(Buffer.alloc(200000, 0xff), 'mp3'), false)
  assert.equal(await detect(Buffer.from('ID3\x04\0\0\x7f\x7f\x7f\x7f', 'latin1'), 'mp3'), false)
  assert.equal(await detect(Buffer.alloc(0), 'aac'), false)
})

test('cancellation is honoured', requirements, async t => {
  const { encode, detect } = await scratch(t)
  const { bytes } = await encode(['-c:a', 'libmp3lame'], 'mp3')
  await assert.rejects(detect(bytes, 'mp3', AbortSignal.abort()), { name: 'AbortError' })
})
