import { createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { addAbortSignal, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { Worker } from 'node:worker_threads'
import { openPromise } from 'yauzl'
import { check } from './common.mjs'
import { maxCoverBytes } from './cover-transfer.mjs'
import { applySourceCover, checkAudiobookshelfDocument, importBatch, playlistSelection } from './audiobookshelf-source.mjs'

const maxUpload = 512 * 1024 * 1024
const maxDatabase = 384 * 1024 * 1024
const prefix = 'backup-'
const databaseName = 'absdatabase.sqlite'

function selectionValue(header) {
  if (header == null || header === '') return undefined
  check(typeof header === 'string' && header.length <= 2048)
  let value
  try { value = decodeURIComponent(header).trim() } catch { check(false, 400, 'Invalid Audiobookshelf selection') }
  check(value.length > 0 && value.length <= 150 && !/[\p{Cc}]/u.test(value), 400, 'Invalid Audiobookshelf selection')
  return value
}

async function receiveBackup(req, path, length, signal) {
  let received = 0
  const idle = new AbortController()
  const timeout = setTimeout(() => idle.abort(), 30000)
  try {
    const meter = new Transform({
      transform(chunk, _, done) {
        received += chunk.length
        timeout.refresh()
        done(received > length ? new Error('Length exceeded') : null, chunk)
      },
    })
    await pipeline(req, meter, createWriteStream(path, { flags: 'wx', mode: 0o600 }), {
      signal: AbortSignal.any([signal, idle.signal]),
    })
    check(received === length, 400, 'Audiobookshelf backup upload was interrupted')
  } catch {
    check(!idle.signal.aborted && !signal.aborted, 408, 'Audiobookshelf backup upload timed out')
    check(false, 400, 'Audiobookshelf backup upload was interrupted')
  } finally {
    clearTimeout(timeout)
  }
}

async function extractDatabase(archive, destination, signal) {
  let zip
  try {
    zip = await openPromise(archive, { strictFileNames: true })
    check(zip.entryCount <= 50000, 413, 'Audiobookshelf backup contains too many entries')
    let found = false
    for await (const entry of zip.eachEntry()) {
      check(!signal.aborted, 408, 'Audiobookshelf backup inspection timed out')
      if (entry.fileName !== databaseName) continue
      check(!found && !entry.isEncrypted() && entry.uncompressedSize > 0, 400, 'Invalid Audiobookshelf backup database')
      check(entry.uncompressedSize <= maxDatabase, 413, 'The Audiobookshelf database exceeds 384 MiB')
      found = true
      await pipeline(await zip.openReadStreamPromise(entry), createWriteStream(destination, { flags: 'wx', mode: 0o600 }), { signal })
    }
    check(found, 400, 'The backup does not contain an Audiobookshelf SQLite database')
  } catch (error) {
    if (error.status) throw error
    check(!signal.aborted, 408, 'Audiobookshelf backup inspection timed out')
    check(false, 400, 'Choose an Audiobookshelf .audiobookshelf backup')
  } finally {
    zip?.close()
  }
}

async function readCoverAssets(archive, result, candidates, covers, signal) {
  const wanted = new Map(candidates.map(candidate => [candidate.entry, candidate]))
  const seen = new Set()
  let count = 0
  if (wanted.size) {
    const zip = await openPromise(archive, { strictFileNames: true })
    try {
      for await (const entry of zip.eachEntry()) {
        check(!signal.aborted, 408, 'Audiobookshelf cover inspection timed out')
        const cover = wanted.get(entry.fileName)
        if (!cover) continue
        check(!seen.has(entry.fileName), 400, 'The Audiobookshelf backup contains duplicate cover entries')
        seen.add(entry.fileName)
        if (entry.isEncrypted() || entry.uncompressedSize < 1 || entry.uncompressedSize > maxCoverBytes) continue
        const chunks = []
        let bytes = 0
        const stream = addAbortSignal(signal, await zip.openReadStreamPromise(entry))
        for await (const chunk of stream) {
          bytes += chunk.length
          if (bytes > maxCoverBytes) break
          chunks.push(chunk)
        }
        if (bytes !== entry.uncompressedSize || bytes > maxCoverBytes) continue
        count += await applySourceCover(result.document.books, cover.targets, Buffer.concat(chunks, bytes), covers, signal)
      }
    } catch (error) {
      check(!signal.aborted, 408, 'Audiobookshelf cover inspection timed out')
      if (error.status) throw error
      check(false, 400, 'Could not read cover art from the Audiobookshelf backup')
    } finally {
      zip.close()
    }
  }
  check(!signal.aborted, 408, 'Audiobookshelf cover inspection timed out')
  checkAudiobookshelfDocument(result.document)
  result.source.coverCount = count
  result.source.missingCovers = result.document.books.length - count
}

async function convertInWorker(path, selection, signal) {
  check(!signal.aborted, 408, 'Audiobookshelf backup inspection timed out')
  const worker = new Worker(new URL('./audiobookshelf-backup-worker.mjs', import.meta.url), { workerData: { path, selection } })
  let onAbort
  try {
    const response = await new Promise((resolve, reject) => {
      onAbort = () => resolve({ status: 408, message: 'Audiobookshelf backup conversion timed out' })
      signal.addEventListener('abort', onAbort, { once: true })
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', () => resolve({ status: 400, message: 'Could not convert the Audiobookshelf database' }))
    })
    check(response.result, response.status, response.message)
    return response.result
  } finally {
    signal.removeEventListener('abort', onAbort)
    await worker.terminate()
  }
}

export function audiobookshelfBackups(dataDirectory, covers) {
  const root = join(dataDirectory, 'audiobookshelf-backups')
  let busy = false
  let prepared = false

  return async (client, req, requestSignal) => {
    const user = await client.get('users/me')
    check(user.id === client.user, 401)
    check(user.permissions?.admin && !user.permissions.demoUser, 403, 'An administrator must open an Audiobookshelf backup')
    check(req.headers['content-type'] === 'application/octet-stream', 415, 'Send the backup as a file')
    check(!req.headers['transfer-encoding'] && /^\d+$/.test(req.headers['content-length'] ?? ''), 411, 'Send the file with its exact length')
    const length = Number(req.headers['content-length'])
    check(length > 0, 400, 'Choose a nonempty Audiobookshelf backup')
    check(length <= maxUpload, 413, 'The Audiobookshelf backup exceeds 512 MiB')
    const username = selectionValue(req.headers['x-enve-source-user'])
    const libraryName = selectionValue(req.headers['x-enve-source-library'])
    const activityOnly = req.headers['x-enve-activity-only']
    const includeCovers = req.headers['x-enve-include-covers']
    check(activityOnly === undefined || (activityOnly === '1' && username && !includeCovers), 400,
      'Choose a reader without covers to filter by activity')
    check(includeCovers === undefined || includeCovers === '1')
    check(!includeCovers || covers, 400, 'Audiobookshelf backup cover import is unavailable')
    const coverQuery = includeCovers ? (selectionValue(req.headers['x-enve-cover-query']) ?? '').toLowerCase() : undefined
    const size = req.headers['x-enve-batch-size']
    const number = req.headers['x-enve-batch-number']
    const revision = req.headers['x-enve-batch-revision']
    let batch
    if (size !== undefined || number !== undefined || revision !== undefined) {
      check(/^[1-9]\d{0,4}$/.test(size) && /^[1-9]\d{0,4}$/.test(number), 400, 'Choose a batch size and number')
      batch = importBatch({ size: Number(size), number: Number(number), revision }, includeCovers)
    }
    const header = req.headers['x-enve-playlist-name']
    const playlistName = playlistSelection(header === '' ? '' : selectionValue(header), username, batch || activityOnly || includeCovers)
    const sessionWindow = req.headers['x-enve-session-window']
    if (sessionWindow !== undefined) check(username && !includeCovers && !playlistName && sessionWindow.length <= 21)
    check(!busy, 429, 'An Audiobookshelf backup is already being processed')
    busy = true
    let work
    try {
      if (!prepared) {
        await mkdir(root, { recursive: true, mode: 0o700 })
        for (const name of await readdir(root)) if (name.startsWith(prefix)) await rm(join(root, name), { recursive: true, force: true })
        prepared = true
      }
      const { bavail, bsize } = await statfs(root)
      check(bavail * bsize >= length + maxDatabase, 507, 'The server has insufficient space to inspect the backup')
      work = await mkdtemp(join(root, prefix))
      const file = join(work, 'source.zip')
      const database = join(work, databaseName)
      const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(120000)])
      await receiveBackup(req, file, length, signal)
      await extractDatabase(file, database, signal)
      if (!includeCovers) await rm(file)
      const { coverCandidates = [], ...result } = await convertInWorker(database, { username, libraryName, coverQuery, batch, playlistName, sessionWindow, activityOnly: activityOnly === '1' }, signal)
      if (includeCovers) await readCoverAssets(file, result, coverCandidates, covers, signal)
      const current = await client.get('users/me')
      check(current.id === client.user && current.permissions?.admin && !current.permissions.demoUser, 403, 'Backup access changed')
      return result
    } finally {
      try {
        if (work) await rm(work, { recursive: true, force: true })
      } finally {
        busy = false
      }
    }
  }
}
