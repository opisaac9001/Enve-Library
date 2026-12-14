import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { check, digest } from './common.mjs'
import { descriptorPath } from './local-formats.mjs'

const maxPages = 2000
const edge = 1280
const invalid = 'Unable to compare all pages of this PDF.'
const missing = 'Install Poppler utilities to compare PDF pages.'
export const pdfTools = ['pdfinfo', 'pdftotext', 'pdftoppm'].every(name =>
  spawnSync(name, ['-v'], { timeout: 3000, stdio: 'ignore' }).status === 0)

async function run(file, signal, name, args, limit, consume) {
  signal.throwIfAborted()
  const child = spawn(name, args, {
    signal, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe', file.fd],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, LC_ALL: 'C' },
  })
  let failure, size = 0
  const fail = error => {
    failure ??= error
    child.kill('SIGKILL')
  }
  child.stdout.on('error', fail)
  child.stderr.on('error', fail)
  child.stderr.on('data', () => fail(new Error(invalid)))
  child.stdout.on('data', chunk => {
    if (failure) return
    try {
      size += chunk.length
      check(size <= limit, 413, 'PDF output exceeds the comparison limit.')
      consume(chunk)
    } catch (error) {
      fail(error)
    }
  })
  child.once('error', error => { failure ??= error })
  const code = await new Promise(resolve => child.once('close', resolve))
  signal.throwIfAborted()
  if (failure?.status) throw failure
  check(failure?.code !== 'ENOENT', 503, missing)
  check(!failure && code === 0 && size, 422, invalid)
}

export async function pdfCover(file, signal) {
  const chunks = []
  await run(file, signal, 'pdftoppm', ['-f', '1', '-l', '1', '-singlefile', '-jpeg', '-scale-to', '640',
    descriptorPath({ fd: 3 })], 1024 * 1024, chunk => chunks.push(chunk))
  return Buffer.concat(chunks)
}

export async function pdfFingerprint(file, signal, verify) {
  check(pdfTools, 503, missing)
  const path = descriptorPath({ fd: 3 })
  const info = []
  verify()
  await run(file, signal, 'pdfinfo', ['-f', '1', '-l', String(maxPages + 1), '-box', path],
    1024 * 1024, chunk => info.push(chunk))
  const data = Buffer.concat(info).toString('utf8')
  const counts = [...data.matchAll(/^Pages: +(\d+)$/gm)]
  const pages = Number(counts[0]?.[1])
  const encryption = data.match(/^Encrypted: .*$/gm)
  check(counts.length === 1 && pages > 0 && encryption?.length === 1 && /^Encrypted: +no$/.test(encryption[0]), 422, invalid)
  check(pages <= maxPages, 413, 'Compare PDFs with at most 2,000 pages.')
  const boxes = data.match(/^Page +\d+ (?:size|rot|[A-Za-z]+Box): .*$/gm)
  check(boxes?.length === pages * 7, 422, invalid)
  const text = createHash('sha256')
  verify()
  await run(file, signal, 'pdftotext', ['-layout', '-enc', 'UTF-8', path, '-'], 32 * 1024 * 1024, chunk => text.update(chunk))

  // Poppler streams consecutive P6 images. Count complete frames even when a header crosses chunks.
  const pixels = createHash('sha256')
  let frames = 0, remaining = 0, header = ''
  const frameLimit = (edge + 1) ** 2 * 3 + 64
  await run(file, signal, 'pdftoppm', ['-cropbox', '-scale-to', String(edge), path], pages * frameLimit, chunk => {
    pixels.update(chunk)
    let offset = 0
    while (offset < chunk.length) {
      if (remaining) {
        const n = Math.min(remaining, chunk.length - offset)
        remaining -= n
        offset += n
        continue
      }
      header += String.fromCharCode(chunk[offset++])
      check(header.length <= 64, 422, invalid)
      if (!header.endsWith('\n255\n')) continue
      const dimensions = /^P6\n(\d+) (\d+)\n255\n$/.exec(header)
      check(dimensions && ++frames <= pages, 422, invalid)
      const [, width, height] = dimensions.map(Number)
      check(width > 0 && height > 0 && Math.max(width, height) <= edge + 1, 422, invalid)
      verify()
      remaining = width * height * 3
      header = ''
    }
  })
  check(frames === pages && !remaining && !header, 422, invalid)
  return { hash: digest(JSON.stringify([boxes, text.digest('hex'), pixels.digest('hex')])), pages }
}
