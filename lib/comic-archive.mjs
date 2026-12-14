import { spawn, spawnSync } from 'node:child_process'
import { open } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { crc32 } from 'node:zlib'
import { HTTPError } from '../vendor/club/http.mjs'
import { check } from './common.mjs'

const worker = fileURLToPath(new URL('../tools/generated/comic-archive', import.meta.url))
const env = { LC_ALL: process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8' }
export const archiveReader = spawnSync(worker, ['--probe'], { env, timeout: 3000, stdio: 'ignore' }).status === 0
const maxDirectory = 4 * 1024 * 1024
const waiting = []
let active = 0

async function run(file, extension, requested, signal, visit) {
  signal?.throwIfAborted()
  const items = requested?.toSorted((a, b) => a.ordinal - b.ordinal)
  const targets = items ? items.map(entry => entry.ordinal).join(',') : '0'
  let index = 0, offset = 0
  let output = Buffer.alloc(items?.[0].uncompressedSize ?? maxDirectory)
  const child = spawn(worker, [extension, targets], {
    stdio: [file.fd, 'pipe', 'ignore'], env, timeout: 20000, killSignal: 'SIGKILL', signal,
  })
  await new Promise((resolve, reject) => {
    let failure
    const fail = error => {
      failure ??= error
      child.kill('SIGKILL')
    }
    child.once('error', error => { failure ??= error })
    child.stdout.on('error', fail)
    child.stdout.on('data', chunk => {
      if (failure) return
      try {
        while (chunk.length) {
          check(output && offset < output.length, 422, 'Comic archive response exceeded its limit')
          const count = Math.min(chunk.length, output.length - offset)
          output.set(chunk.subarray(0, count), offset)
          offset += count
          chunk = chunk.subarray(count)
          if (!items || offset !== output.length) continue
          const entry = items[index++]
          if (entry.crc >= 0) check(crc32(output) === entry.crc, 422, 'This comic contains damaged data')
          visit(entry, output)
          output = index < items.length ? Buffer.alloc(items[index].uncompressedSize) : null
          offset = 0
        }
      } catch (error) {
        fail(error)
      }
    })
    child.once('close', (code, killedBy) => {
      if (failure) reject(failure)
      else if (killedBy === 'SIGXCPU' || killedBy === 'SIGKILL')
        reject(new HTTPError(408, 'The archive reader exceeded its time limit.'))
      else if (code === 0 && (!items || index === items.length)) resolve()
      else reject(new Error('Comic archive read failed'))
    })
  })
  if (!items) return output.subarray(0, offset)
}

async function* entries(file, extension, signal) {
  const directory = await run(file, extension, null, signal)
  const records = new TextDecoder('utf8', { fatal: true }).decode(directory).split('\0')
  check(records.pop() === '', 422)
  let ordinal = 0
  for (const record of records) {
    const tab = record.indexOf('\t')
    const uncompressedSize = Number(record.slice(0, tab))
    const end = record.indexOf('\t', tab + 1)
    const crc = Number(record.slice(tab + 1, end))
    const fileName = record.slice(end + 1).replaceAll('\\', '/')
    check(tab > 0 && end > tab && Number.isSafeInteger(crc) && Number.isSafeInteger(uncompressedSize) &&
      uncompressedSize >= 0 && !/^[A-Za-z]:|^\/|[\x00-\x1f]/.test(fileName) && !fileName.split('/').includes('..'),
      422, 'Invalid comic archive entry')
    yield { fileName, uncompressedSize, crc, ordinal: ++ordinal }
  }
}

export async function withArchive(path, extension, signal, use) {
  check(archiveReader, 503, 'This server needs the comic archive reader')
  check(waiting.length < 32, 503, 'Comic archive reader is busy')
  if (active >= 2) {
    await new Promise((resolve, reject) => {
      const ready = () => {
        signal?.removeEventListener('abort', abort)
        resolve()
      }
      function abort() {
        waiting.splice(waiting.indexOf(ready), 1)
        reject(signal.reason)
      }
      signal?.addEventListener('abort', abort, { once: true })
      waiting.push(ready)
    })
  } else active++
  let file
  try {
    signal?.throwIfAborted()
    file = typeof path === 'string' ? await open(path, 'r') : path
    // A solid RAR or 7z archive should only be decompressed once for all selected pages.
    const visit = (items, callback) => run(file, extension, items, signal, callback)
    return await use(entries(file, extension, signal), async entry => {
      let result
      await visit([entry], (_, bytes) => { result = bytes })
      return result
    }, visit)
  } finally {
    if (waiting.length) waiting.shift()()
    else active--
    if (file !== path) await file?.close()
  }
}
