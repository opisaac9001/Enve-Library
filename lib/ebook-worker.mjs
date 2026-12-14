import { readFile } from 'node:fs/promises'
import { parentPort, workerData } from 'node:worker_threads'
import { createHash } from 'node:crypto'
import yazl from 'yazl'

const maxContent = 128 * 1024 * 1024
const input = Buffer.from(workerData.input)
const sourceHash = createHash('sha256').update(input).digest('hex')

async function kindle() {
  const files = []
  let total = 0
  const module = await WebAssembly.compile(await readFile(new URL('../vendor/libmobi/kindle.wasm', import.meta.url)))
  // fmemopen needs no descriptors. Return WASI EBADF for every filesystem request.
  const closed = () => 8
  const instance = await WebAssembly.instantiate(module, {
    wasi_snapshot_preview1: {
      fd_close: closed, fd_fdstat_get: closed, fd_prestat_get: closed, fd_prestat_dir_name: closed,
      fd_seek: closed, fd_write: closed, proc_exit() { throw new Error() },
    },
    enve: {
      entry(ptr, length, start, size) {
        total += size
        if (total > maxContent || files.length >= 9997 || length > 64 || size <= 0) throw new Error()
        const buffer = instance.exports.memory.buffer
        const name = Buffer.from(buffer, ptr, length).toString()
        if (!/^(?:content\.opf|(?:part|flow|resource)\d{5,10}\.[a-z0-9]+)$/.test(name)) throw new Error()
        files.push({ name: 'OEBPS/' + name, data: Buffer.from(new Uint8Array(buffer, start, size)) })
      },
    },
  })
  const { _initialize, malloc, memory, convert } = instance.exports
  _initialize()
  const address = malloc(input.length)
  if (!address) throw new Error()
  new Uint8Array(memory.buffer, address, input.length).set(input)
  const status = convert(address, input.length)
  if (status === 2) return { error: 'drm' }
  if (status === 3) return { error: 'replica' }
  if (status === 4) return (await import('./kindle-markup.mjs')).legacyKindle(files)
  if (status !== 0) throw new Error()
  return files
}

async function packageBook(files) {
  const archive = new yazl.ZipFile()
  const names = new Set()
  let total = 0
  function add(name, bytes, compress = true) {
    const data = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
    total += data.length
    if (total > maxContent || names.has(name) || names.size >= 10000) throw new Error()
    names.add(name)
    archive.addBuffer(data, name, { compress, mtime: new Date(2000, 0, 1), forceDosTimestamp: true })
  }
  add('mimetype', 'application/epub+zip', false)
  add('META-INF/container.xml', '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
  add('META-INF/source.sha256', sourceHash)
  for (const { name, data } of files) add(name, data)
  if (!names.has('OEBPS/content.opf')) throw new Error()
  archive.end()
  const chunks = []
  for await (const chunk of archive.outputStream) chunks.push(chunk)
  return Buffer.concat(chunks)
}

try {
  const files = workerData.format === 'fb2' ? (await import('./fictionbook.mjs')).fictionBook(input) : await kindle()
  if (files.error) parentPort.postMessage(files)
  else {
    const result = await packageBook(files)
    const bytes = result.byteLength === result.buffer.byteLength ? result : new Uint8Array(result)
    parentPort.postMessage({ result: bytes, sourceHash }, [bytes.buffer])
  }
} catch {
  parentPort.postMessage({ error: 'invalid' })
}
