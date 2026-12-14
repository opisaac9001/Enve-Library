import { Worker } from 'node:worker_threads'
import { check, digest } from './common.mjs'

const mib = 1024 * 1024

function convert(source, hyphenate, signal) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./kepub-worker.mjs', import.meta.url), {
      workerData: { source, hyphenate },
      execArgv: [],
    })
    const stop = () => worker.terminate()
    signal.addEventListener('abort', stop, { once: true })
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', () => {
      signal.removeEventListener('abort', stop)
      resolve()
    })
  })
}

function fileResponse(bytes, kepub, range, ifRange) {
  const size = bytes.length
  const headers = {
    'Content-Disposition': 'attachment; filename="book.' + (kepub ? 'kepub.epub' : 'epub') + '"',
    'Content-Type': 'application/epub+zip',
    'Accept-Ranges': 'bytes',
    ETag: '"' + digest(bytes) + '"',
  }
  if (range && (!ifRange || ifRange === headers.ETag)) {
    const [start, end] = range.slice(6).split('-')
    const from = start ? Number(start) : Math.max(0, size - Number(end))
    const to = start && end ? Math.min(size - 1, Number(end)) : size - 1
    if (from > to) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } })
    headers['Content-Range'] = 'bytes ' + from + '-' + to + '/' + size
    bytes = bytes.subarray(from, to + 1)
  } else range = undefined
  headers['Content-Length'] = String(bytes.length)
  return new Response(bytes, { status: range ? 206 : 200, headers })
}

export function koboConversion() {
  const cache = new Map()
  let total = 0
  const active = new Set()

  async function prepare(client, edition, source, hyphenate, signal) {
    const key = [client.user, edition.version, hyphenate, digest(source)].join(':')
    const saved = cache.get(key)
    if (saved) {
      cache.delete(key)
      cache.set(key, saved)
      return saved
    }
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(45000)])
    const bytes = await convert(source, hyphenate, timeout).catch(() => null)
    signal.throwIfAborted()
    if (!bytes?.length || bytes.length > 128 * mib) return
    if (bytes.length <= 64 * mib) {
      while (cache.size >= 128 || total + bytes.length > 64 * mib) {
        const oldest = cache.keys().next().value
        total -= cache.get(oldest).length
        cache.delete(oldest)
      }
      cache.set(key, bytes)
      total += bytes.length
    }
    return bytes
  }

  return async function download(client, book, edition, prefs, range, signal, ifRange) {
    check(book.files.filter(f => f.kind === 'EPUB').length === 1, 409, 'Choose a unique EPUB edition')
    const path = 'books/' + book.id + '/content?bookType=EPUB'
    const original = async (partial = true) => {
      const response = await client.request(path, partial && !ifRange ? range : undefined, signal)
      return new Response(response.body, {
        status: response.status,
        headers: { ...Object.fromEntries(response.headers), 'Content-Disposition': 'attachment; filename="book.epub"' },
      })
    }
    if (prefs.mode !== 'kepub') return original()
    check(active.size < 2 && !active.has(client.user), 503, 'Kobo conversion busy. Retry the download.')
    active.add(client.user)
    try {
      const info = await client.get('epub/' + book.id + '/info?bookType=EPUB').catch(() => null)
      if (!info) return original(false)
      if (info.metadata?.['rendition:layout'] === 'pre-paginated') return original()
      const limit = prefs.limitMiB * mib
      const response = await client.request(path, undefined, signal)
      if (response.status !== 200 || !response.body) return response
      if (Number(response.headers.get('content-length')) > limit) {
        await response.body.cancel()
        return original()
      }
      const chunks = []
      let size = 0
      for await (const chunk of response.body) {
        size += chunk.length
        if (size > limit) return original()
        chunks.push(chunk)
      }
      signal.throwIfAborted()
      const source = Buffer.concat(chunks)
      const bytes = await prepare(client, edition, source, prefs.hyphenate, signal)
      return fileResponse(bytes ?? source, !!bytes, bytes ? range : undefined, ifRange)
    } finally {
      active.delete(client.user)
    }
  }
}

