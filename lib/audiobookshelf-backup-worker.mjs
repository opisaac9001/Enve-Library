import { parentPort, workerData } from 'node:worker_threads'
import { readAudiobookshelfBackup } from './audiobookshelf-backup-data.mjs'

try {
  parentPort.postMessage({ result: readAudiobookshelfBackup(workerData.path, workerData.selection) })
} catch (error) {
  parentPort.postMessage({ status: error.status ?? 400, message: error.message })
}
