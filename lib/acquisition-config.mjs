import { isAbsolute, posix, resolve } from 'node:path'
import { assembleDownloadedAudiobook } from './audio-export.mjs'
import { acquisition } from './acquisition.mjs'
import { directDownloader, directId } from './acquisition-direct.mjs'
import { formats } from './local-formats.mjs'
import { opdsIndexer } from './acquisition-opds.mjs'
import { acquisitionImporter } from './acquisition-import.mjs'
import { indexer } from './acquisition-indexers.mjs'
import { downloader } from './acquisition-downloaders.mjs'
import { configuredDestinations } from './acquisition-destinations.mjs'
import { check, digest } from './common.mjs'

const id = /^[a-z][a-z0-9-]{1,39}$/

function entries(rows, value) {
  check(Array.isArray(rows) && rows.length <= 12)
  const configured = new Map()
  for (const row of rows) {
    check(row && typeof row.id === 'string' && id.test(row.id) && !configured.has(row.id))
    check(typeof row.name === 'string' && row.name.trim() && row.name.length <= 80)
    configured.set(row.id, value(row))
  }
  return configured
}

export function configuredAcquisition(db, raw, { auth, uploads, changed, audioDirectory, reviewDirectory, downloadDirectory, standalone }) {
  try {
    check(raw && typeof raw === 'object' && uploads)
    const credentials = raw.importAccount
    check(typeof credentials?.username === 'string' && credentials.username.trim() && credentials.username.length <= 100)
    check(typeof credentials.password === 'string' && credentials.password.length > 0 && credentials.password.length <= 8192)
    check(raw.requireApproval === undefined || typeof raw.requireApproval === 'boolean')
    const destinations = configuredDestinations(raw.destinations)
    const clients = entries(raw.downloaders ?? [], (row) => {
      check(row.id !== directId)
      check(typeof row.pathPrefix === 'string' && posix.isAbsolute(row.pathPrefix) && posix.normalize(row.pathPrefix) !== '/')
      check(typeof row.localRoot === 'string' && isAbsolute(row.localRoot) && resolve(row.localRoot) !== '/')
      const identity = digest(JSON.stringify([row.type, row.url, row.category, row.pathPrefix, row.localRoot]))
      return { client: downloader(row), identity }
    })
    let direct
    const sources = entries(raw.indexers, (row) => {
      if (row.type === 'opds2') {
        check(downloadDirectory && row.downloader === undefined)
        direct ??= directDownloader(downloadDirectory, raw.directMaxBytes)
        return {
          key: digest(JSON.stringify([row.id, row.type, row.url, row.mediaOrigins])),
          index: opdsIndexer(row, { localFormats: standalone ? formats : undefined }),
          download: direct.source,
        }
      }
      const target = clients.get(row.downloader)
      check(target)
      check(row.type === 'torznab' ? ['qbittorrent', 'transmission', 'deluge'].includes(target.client.type) :
        row.type === 'newznab' && ['sabnzbd', 'nzbget'].includes(target.client.type))
      return {
        key: digest(JSON.stringify([row.id, row.type, row.url, target.client.id, target.identity])),
        index: indexer(row),
        download: target.client,
      }
    })
    check(sources.size)
    const importer = acquisitionImporter({ getClient: auth.serviceAccount({
      username: credentials.username, password: credentials.password,
    }), uploads, audioDirectory, reviewDirectory, assemble: audioDirectory ? assembleDownloadedAudiobook : undefined })
    return acquisition(db, { sources, destinations, direct, requireApproval: raw.requireApproval !== false, importer, changed })
  } catch {
    throw new Error('Invalid Enve acquisition configuration. Check the indexers, download clients, import account and destinations.')
  }
}
