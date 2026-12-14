import { Worker } from 'node:worker_threads'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, rm, writeFile } from 'node:fs/promises'
import { join, basename, extname } from 'node:path'
import { inspectEpub } from './local-epub.mjs'
import { check } from './common.mjs'
import { HTTPError } from '../vendor/club/http.mjs'

export const conversion = { formats: ['mobi', 'azw', 'azw3', 'fb2'], maxBytes: 64 * 1024 * 1024 }
const messages = {
  invalid: 'Could not convert this ebook. Check the file or upload an EPUB.',
  drm: 'This ebook is encrypted. Choose a DRM-free edition.',
  replica: 'Print Replica is unsupported. Choose an EPUB or PDF.',
  timeout: 'Ebook conversion took too long. Try a smaller edition.',
}
const waiting = []
let active = 0

async function convert(input, format, signal) {
  const worker = new Worker(new URL('./ebook-worker.mjs', import.meta.url), {
    workerData: { input, format }, transferList: [input], execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 256 },
  })
  let timer
  const abort = () => worker.terminate()
  try {
    return await new Promise((resolve, reject) => {
      function failed(reason) {
        reject(signal?.reason ?? new HTTPError(422, messages[reason] ?? messages.invalid, 'ebook_conversion'))
      }
      timer = setTimeout(() => failed('timeout'), 30000)
      signal?.addEventListener('abort', abort, { once: true })
      worker.once('message', message => message.result ? resolve(message) : failed(message.error))
      worker.once('error', () => failed('invalid'))
      worker.once('exit', () => failed('invalid'))
    })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    await worker.terminate()
  }
}

export async function convertEbook(path, format, bytes, signal) {
  check(conversion.formats.includes(format), 415)
  check(bytes > 0 && bytes <= conversion.maxBytes, 413, 'Choose an ebook up to 64 MiB for conversion')
  signal?.throwIfAborted()
  check(waiting.length < 8, 429, 'Ebook conversion is busy. Try again shortly.')
  if (active >= 2) await new Promise(resolve => waiting.push(resolve))
  else active++
  try {
    signal?.throwIfAborted()
    const handle = typeof path === 'string' ? await open(path, 'r') : path
    const input = new ArrayBuffer(bytes)
    try {
      const buffer = new Uint8Array(input)
      for (let offset = 0; offset < bytes;) {
        const { bytesRead } = await handle.read(buffer, offset, bytes - offset, offset)
        check(bytesRead, 409, 'The source changed during conversion')
        offset += bytesRead
      }
    } finally {
      if (handle !== path) await handle.close()
    }
    signal?.throwIfAborted()
    const { result, sourceHash } = await convert(input, format, signal)
    signal?.throwIfAborted()
    const data = Buffer.from(result.buffer, result.byteOffset, result.byteLength)
    return { data, sourceHash, hash: createHash('sha256').update(data).digest('hex') }
  } finally {
    if (waiting.length) waiting.shift()()
    else active--
  }
}

export async function stageEbook(file, name, bytes, expectedHash, directory, signal, consume) {
  const format = extname(name).slice(1).toLowerCase()
  const { data, hash, sourceHash } = await convertEbook(file, format, bytes, signal)
  check(!expectedHash || sourceHash === expectedHash, 409, 'The ebook changed during conversion')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const staged = join(directory, '.' + randomUUID())
  try {
    await writeFile(staged, data, { flag: 'wx', mode: 0o600, signal })
    const publication = await inspectEpub(staged)
    signal?.throwIfAborted()
    return await consume({
      ...publication, name: basename(name, extname(name)) + ' (' + format.toUpperCase() + ').epub', extension: 'epub', type: 'EPUB',
      source: { hash: sourceHash, name: basename(name), bytes, format },
      rendition: { hash, bytes: data.length, staged },
    })
  } finally {
    await rm(staged, { force: true })
  }
}
