import { parentPort, workerData } from 'node:worker_threads'
import { convert, AlreadyKepubError } from 'kepubify'
import { fromBufferPromise } from 'yauzl'

async function convertBook() {
  const { source, hyphenate } = workerData
  const zip = await fromBufferPromise(Buffer.from(source.buffer, source.byteOffset, source.byteLength), { strictFileNames: true })
  let expanded = 0
  try {
    if (zip.entryCount > 10000) return
    for await (const entry of zip.eachEntry()) {
      expanded += entry.uncompressedSize
      if (expanded > 256 * 1024 * 1024 || entry.isEncrypted()) return
      if (/\.(x?html?|opf|xml|ncx)$/i.test(entry.fileName) && entry.uncompressedSize > 8 * 1024 * 1024) return
    }
  } finally {
    zip.close()
  }
  try {
    return await convert(source, hyphenate ? { hyphenate: true } : {})
  } catch (error) {
    if (error instanceof AlreadyKepubError) return new Uint8Array(source)
    throw error
  }
}

const bytes = await convertBook()
parentPort.postMessage(bytes, bytes ? [bytes.buffer] : [])

