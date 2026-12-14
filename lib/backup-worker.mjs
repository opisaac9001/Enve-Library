import { parentPort, workerData } from 'node:worker_threads'
import { join } from 'node:path'
import { createSnapshot, recoverSnapshot } from './backup-files.mjs'

const stop = new AbortController()
parentPort.once('message', () => stop.abort())
let last = 0
function progress(stats) {
  if (Date.now() - last < 250) return
  last = Date.now()
  parentPort.postMessage({ progress: stats })
}

const { root, id, checksum } = workerData
const options = { ...workerData, signal: stop.signal, progress }
try {
  const result = checksum
    ? await recoverSnapshot(join(root, id), null, options)
    : await createSnapshot(options)
  parentPort.postMessage({ result })
} catch (error) {
  const code = error.code === 'ENOSPC' || error.errcode === 13 ? 'space' :
    error.code === 'MISSING_MEDIA' ? 'media' : 'failed'
  parentPort.postMessage({ error: stop.signal.aborted ? 'cancelled' : code })
} finally {
  parentPort.close()
}
