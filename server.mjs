import { createServer } from 'node:http'
import { mkdirSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { openLibraryDatabase } from './lib/local-schema.mjs'
import { pipeline } from 'node:stream/promises'
import { check, integer } from './lib/common.mjs'
import { HTTPError } from './vendor/club/http.mjs'
import { sessions } from './lib/sessions.mjs'
import { adminActivity } from './lib/admin-activity.mjs'
import { localHealth } from './lib/local-health.mjs'
import { localBackups } from './lib/local-backups.mjs'
import { localAccounts } from './lib/local-accounts.mjs'
import { localMetadata } from './lib/local-metadata.mjs'
import { metadataReader } from './lib/metadata-sources.mjs'
import { localMetadataJobs } from './lib/local-metadata-jobs.mjs'
import { pdfTools } from './lib/pdf-fingerprint.mjs'
import { archiveReader } from './lib/comic-archive.mjs'
import { localCatalog } from './lib/local-catalog.mjs'
import { bookEditions } from './lib/editions.mjs'
import { seriesBrowser } from './lib/series.mjs'
import { catalog, catalogFields, facetConstraints } from './lib/catalog.mjs'
import { catalogLabels } from './lib/catalog-labels.mjs'
import { catalogExport } from './lib/catalog-export.mjs'
import { catalogImport } from './lib/catalog-import.mjs'
import { metadataImport } from './lib/metadata-import.mjs'
import { clubLists } from './lib/club-lists.mjs'
import { clubs } from './lib/clubs.mjs'
import { audio } from './lib/audio.mjs'
import { playerSessions } from './lib/player-sessions.mjs'
import { resetSiloProgress } from './lib/silo-snapshots.mjs'
import { siloClient } from './lib/silo-client.mjs'
import { absClient } from './lib/abs-client.mjs'
import { chapterLookup } from './lib/chapter-lookup.mjs'
import { audioExports } from './lib/audio-export.mjs'
import { adaptiveManifest, serveAdaptive } from './lib/audio-adaptive.mjs'
import { validateHls } from './lib/abs-hls.mjs'
import { absSegments } from './lib/abs-segments.mjs'
import { compatibleAudio } from './lib/audio-compatible.mjs'
import { scopes } from './lib/scopes.mjs'
import { readerState } from './lib/reader-state.mjs'
import { reading } from './lib/reading.mjs'
import { activity } from './lib/activity.mjs'
import { marks } from './lib/marks.mjs'
import { markTransfer } from './lib/mark-transfer.mjs'
import { annotationSync } from './lib/annotation-sync.mjs'
import { annotations } from './lib/annotations.mjs'
import { personal } from './lib/personal.mjs'
import { goals } from './lib/goals.mjs'
import { directory } from './lib/routes.mjs'
import { epubSpeech } from './lib/epub-speech.mjs'
import { serverVoices } from './lib/speech-audio.mjs'
import { epub } from './lib/epub.mjs'
import { pagedBook } from './lib/pages.mjs'
import { statistics } from './lib/statistics.mjs'
import { mayUsePodcasts, podcasts } from './lib/podcasts.mjs'
import { hostedFeeds } from './lib/hosted-feeds.mjs'
import { fileRelocation, mayRelocate, relocationAvailable } from './lib/file-relocation.mjs'
import { duplicateMerges } from './lib/duplicate-merge.mjs'
import { contributors } from './lib/contributors.mjs'
import { duplicateReviews, mayReviewDuplicates } from './lib/duplicates.mjs'
import { listeningHistory } from './lib/listening.mjs'
import { journal } from './lib/journal.mjs'
import { oidc } from './lib/oidc.mjs'
import { opds } from './lib/opds.mjs'
import { apiKeys } from './lib/api-keys.mjs'
import { deviceKeys } from './lib/device-keys.mjs'
import { editMetadata, libraryTasks, scanLibrary } from './lib/management.mjs'
import { bookdrop } from './lib/bookdrop.mjs'
import { bookdropRoots } from './lib/local-folders.mjs'
import { localBookdrop } from './lib/local-bookdrop.mjs'
import { filing } from './lib/filing.mjs'
import { localRelocation } from './lib/local-relocation.mjs'
import { audioTagging } from './lib/audio-tags.mjs'
import { localEmbedded } from './lib/local-embedded.mjs'
import { localSidecars } from './lib/local-sidecars.mjs'
import { localTasks } from './lib/local-tasks.mjs'
import { librariesAdmin } from './lib/libraries-admin.mjs'
import { accountsAdmin, selfPassword } from './lib/accounts-admin.mjs'
import { metadataEditor, canBulkEdit } from './lib/bulk-metadata.mjs'
import { metadataAdmin } from './lib/metadata-admin.mjs'
import { metadataJobs } from './lib/metadata-jobs.mjs'
import { metadataPersistence } from './lib/metadata-persistence.mjs'
import { providerPlugins } from './lib/provider-plugins.mjs'
import { configuredAcquisition } from './lib/acquisition-config.mjs'
import { bookDelivery, mayDeliver } from './lib/book-delivery.mjs'
import { localDelivery } from './lib/local-delivery.mjs'
import { liveUpdates } from './lib/live-updates.mjs'
import { collections } from './lib/collections.mjs'
import { collectionPlaylists } from './lib/collection-playlists.mjs'
import { canImportCovers, coverTransfer } from './lib/cover-transfer.mjs'
import { libraryHistory } from './lib/library-history.mjs'
import { migrationRollback } from './lib/migration-rollback.mjs'
import { migrationGrants } from './lib/migration-grants.mjs'
import { transferHistory } from './lib/transfer-history.mjs'
import { mediaMigration } from './lib/media-migration.mjs'
import { audiobookshelfLive } from './lib/audiobookshelf-live.mjs'
import { audiobookshelfBackups } from './lib/audiobookshelf-backup.mjs'
import { uploads } from './lib/uploads.mjs'
import { bookStatistics } from './lib/book-statistics.mjs'
import { koreader } from './lib/koreader.mjs'
import { koreaderCatalog } from './lib/koreader-catalog.mjs'
import { koreaderSessions } from './lib/koreader-sessions.mjs'
import { koreaderHighlights } from './lib/koreader-highlights.mjs'
import { koboDelivery } from './lib/kobo-delivery.mjs'
import { kobo } from './lib/kobo.mjs'
import { koboShelves } from './lib/kobo-shelves.mjs'
import { koboMarks } from './lib/kobo-marks.mjs'
import { koboReplacements } from './lib/kobo-replacements.mjs'
import { koboStore } from './lib/kobo-store.mjs'
import { koboEvents } from './lib/kobo-events.mjs'
import { koboProgress } from './lib/kobo-progress.mjs'
import { attachment, stream } from './lib/media.mjs'

const product = {
  product: 'Enve Library',
  apiVersion: 1,
  features: [
    'native-sessions',
    'player-api-v1',
    'audiobook-chapters-v1',
    'hearth-v1',
    'readium-locator-v1',
    'position-batch-v1',
    'clubs',
    'club-list-export-v1',
    'bookmark-notes-v1',
    'annotation-hub-v1', 'annotation-placement-v1', 'annotation-sync-v1',
    'smart-scopes',
    'yearly-reading-goals',
    'paged-reader-v1',
    'reading-statistics',
    'activity-insights-v1',
    'listening-history-v1',
    'podcasts-v1',
    'podcast-discovery-v1',
    'book-journal',
    'opds-feed-v1',
    'catalog-management-v1',
    'catalog-export-v1',
    'catalog-import-v1',
    'position-migration-v1',
    'mark-migration-v1',
    'collection-migration-v1',
    'file-relocation-v1',
    'catalog-facets-v1',
    'catalog-constraints-v1',
    'series-gaps-v1',
    'book-editions-v1',
    'duplicate-review-v1',
    'custom-fields-v1',
    'catalog-tasks-v1',
    'library-admin-v1',
    'account-admin-v1',
    'metadata-admin-v1',
    'bulk-metadata-v1',
    'metadata-import-v1',
    'bookdrop-review-v1',
    'library-metadata-policies-v1',
    'metadata-jobs-v1',
    'metadata-writeback-v1',
    'metadata-plugins-v1',
    'book-request-plugins-v1',
    'book-delivery-v1',
    'live-library-updates-v1',
    'collections-write-v1',
    'player-statistics-v1',
    'read-aloud-v1',
    'koreader-sync-v1',
    'koreader-positions-v1',
    'koreader-highlights-v1',
    'koreader-sessions-v1',
    'koreader-catalog-v1',
    'koreader-browse-v1',
    'koreader-discovery-v1',
  ],
}
const upstreamFeatures = new Set([
  'catalog-tasks-v1', 'bookdrop-review-v1',
  'metadata-writeback-v1',
])
const assets = new Map([
  ['/', 'text/html'],
  ['/index.html', 'text/html'],
  ['/app.js', 'text/javascript'],
  ['/club-lists.js', 'text/javascript'],
  ['/club-lists.css', 'text/css'],
  ['/club-room.js', 'text/javascript'],
  ['/club-room.css', 'text/css'],
  ['/club-controls.js', 'text/javascript'],
  ['/club-controls.css', 'text/css'],
  ['/generated/reader.js', 'text/javascript'],
  ['/paged-reader.js', 'text/javascript'],
  ['/journal.js', 'text/javascript'],
  ['/library-tools.js', 'text/javascript'],
  ['/bookdrop-review.js', 'text/javascript'],
  ['/bookdrop-review.css', 'text/css'],
  ['/personal-dashboard.js', 'text/javascript'],
  ['/activity-insights.js', 'text/javascript'],
  ['/activity-insights.css', 'text/css'],
  ['/listening-history.js', 'text/javascript'],
  ['/podcasts.js', 'text/javascript'],
  ['/podcast-directory.js', 'text/javascript'],
  ['/podcast-view.js', 'text/javascript'],
  ['/podcasts.css', 'text/css'],
  ['/hosted-feeds.js', 'text/javascript'],
  ['/hosted-feeds.css', 'text/css'],
  ['/filing.js', 'text/javascript'],
  ['/relocate-books.js', 'text/javascript'],
  ['/relocate-books.css', 'text/css'],
  ['/duplicate-review.js', 'text/javascript'],
  ['/duplicate-merge.js', 'text/javascript'],
  ['/record-merges.js', 'text/javascript'],
  ['/duplicate-review.css', 'text/css'],
  ['/kobo-delivery.js', 'text/javascript'],
  ['/kobo-pairing.js', 'text/javascript'],
  ['/kobo-delivery.css', 'text/css'],
  ['/listening-history.css', 'text/css'],
  ['/contributors.js', 'text/javascript'],
  ['/contributors.css', 'text/css'],
  ['/issue-rack.js', 'text/javascript'],
  ['/issue-rack.css', 'text/css'],
  ['/series.js', 'text/javascript'],
  ['/series.css', 'text/css'],
  ['/catalog-table.js', 'text/javascript'],
  ['/catalog-table.css', 'text/css'],
  ['/catalog-export.js', 'text/javascript'],
  ['/catalog-export.css', 'text/css'],
  ['/library-history.js', 'text/javascript'],
  ['/audiobookshelf-import.js', 'text/javascript'],
  ['/catalog-import.js', 'text/javascript'],
  ['/import-edition.js', 'text/javascript'],
  ['/catalog-import.css', 'text/css'],
  ['/abs-sidecar.js', 'text/javascript'],
  ['/metadata-import.js', 'text/javascript'],
  ['/metadata-import.css', 'text/css'],
  ['/bulk-metadata.js', 'text/javascript'],
  ['/bulk-metadata.css', 'text/css'],
  ['/custom-fields.js', 'text/javascript'],
  ['/custom-fields.css', 'text/css'],
  ['/editions.js', 'text/javascript'],
  ['/editions.css', 'text/css'],
  ['/cover-search.js', 'text/javascript'],
  ['/chapter-file-panel.js', 'text/javascript'],
  ['/chapter-files.js', 'text/javascript'],
  ['/chapter-editor.js', 'text/javascript'],
  ['/chapter-lookup.js', 'text/javascript'],
  ['/chapter-editor.css', 'text/css'],
  ['/audio-tools.js', 'text/javascript'],
  ['/audio-window.js', 'text/javascript'],
  ['/audio-export.js', 'text/javascript'],
  ['/audio-playlist.js', 'text/javascript'],
  ['/uploads.js', 'text/javascript'],
  ['/api-keys.js', 'text/javascript'],
  ['/player-sessions.js', 'text/javascript'],
  ['/api-keys.css', 'text/css'],
  ['/sign-in-connection.js', 'text/javascript'],
  ['/sign-in-connection.css', 'text/css'],
  ['/admin-migration.js', 'text/javascript'],
  ['/transfer-history.js', 'text/javascript'],
  ['/migration-grants.js', 'text/javascript'],
  ['/migration-report.js', 'text/javascript'],
  ['/migration-rollback.js', 'text/javascript'],
  ['/migration-rollback.css', 'text/css'],
  ['/admin-migration.css', 'text/css'],
  ['/admin-activity.js', 'text/javascript'],
  ['/admin-activity.css', 'text/css'],
  ['/admin-health.js', 'text/javascript'],
  ['/admin-health.css', 'text/css'],
  ['/admin-backups.js', 'text/javascript'],
  ['/admin-backups.css', 'text/css'],
  ['/admin.js', 'text/javascript'],
  ['/admin-folders.js', 'text/javascript'],
  ['/admin-accounts.js', 'text/javascript'],
  ['/admin-metadata.js', 'text/javascript'],
  ['/admin-metadata-jobs.js', 'text/javascript'],
  ['/admin-metadata-schedule.js', 'text/javascript'],
  ['/admin-metadata-writeback.js', 'text/javascript'],
  ['/admin-plugins.js', 'text/javascript'],
  ['/admin-requests.js', 'text/javascript'],
  ['/metadata-plugin-search.js', 'text/javascript'],
  ['/book-requests.js', 'text/javascript'],
  ['/acquisition.js', 'text/javascript'],
  ['/acquisition-controls.js', 'text/javascript'],
  ['/acquisition-tracks.js', 'text/javascript'],
  ['/provider-ratings.js', 'text/javascript'],
  ['/book-match.js', 'text/javascript'],
  ['/quick-match.js', 'text/javascript'],
  ['/book-match.css', 'text/css'],
  ['/embedded-metadata.js', 'text/javascript'],
  ['/embedded-metadata.css', 'text/css'],
  ['/book-delivery.js', 'text/javascript'],
  ['/library-updates.js', 'text/javascript'],
  ['/pending-writes.js', 'text/javascript'],
  ['/collections.js', 'text/javascript'],
  ['/playlist.js', 'text/javascript'],
  ['/playlist.css', 'text/css'],
  ['/generated/pdf/pdf.min.mjs', 'text/javascript'],
  ['/generated/enve.koplugin.zip', 'application/zip'],
  ['/generated/pdf/pdf.worker.min.mjs', 'text/javascript'],
  ['/shelves.js', 'text/javascript'],
  ['/highlights.js', 'text/javascript'],
  ['/highlight-placement.js', 'text/javascript'],
  ['/highlight-sync.js', 'text/javascript'],
  ['/highlights.css', 'text/css'],
  ['/comic-credits.js', 'text/javascript'],
  ['/comic-credits.css', 'text/css'],
  ['/smart-query.js', 'text/javascript'],
  ['/smart-shelves.js', 'text/javascript'],
  ['/smart-shelves.css', 'text/css'],
  ['/enve-library.svg', 'image/svg+xml'],
  ['/style.css', 'text/css'],
  ['/speech-controls.css', 'text/css'],
  ['/reader-marks.css', 'text/css'],
  ['/reader-marks.js', 'text/javascript'],
])

async function payload(req, limit = 262144, array = false) {
  check(req.headers['content-type']?.split(';')[0].toLowerCase() === 'application/json', 415)
  const chunks = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    check(length <= limit, 413)
    chunks.push(chunk)
  }
  let body
  try {
    body = JSON.parse(Buffer.concat(chunks).toString())
  } catch {
    check(false)
  }
  check(body && typeof body === 'object' && Array.isArray(body) === array)
  return body
}

function mayExportAudio(account) {
  const permissions = account.permissions
  return Boolean(permissions && !permissions.demoUser && (permissions.admin || permissions.canDownload))
}

export function library({ upstream, database = ':memory:', localOptions, origin, authorizationEndpoint, exportDirectory, compatibleAudioDirectory, uploadDirectory, shutdownSignal, pluginOptions, acquisitionConfig, koboRequest, podcastOrigins, podcastOptions, audiobookshelfUrl, grimmoryImportUrl, libraryImportUrl, coverEncoder }) {
  const source = upstream ? new URL(upstream) : null
  check(source || uploadDirectory, 500, 'Set a data directory for Enve Library')
  if (source) check(
    ['http:', 'https:'].includes(source.protocol) &&
      !source.username &&
      !source.password &&
      !source.search &&
      !source.hash,
  )
  const db = openLibraryDatabase(database, source?.href)
  const updates = liveUpdates()
  const plugins = providerPlugins(db, pluginOptions)
  const covers = coverEncoder ? coverTransfer(coverEncoder) : null
  const fileUploads = uploadDirectory ? uploads({ directory: uploadDirectory, db: source ? undefined : db }) : null
  let native
  let initialize
  const revokeAccountSessions = (id, resetIdentity = false) => {
    db.prepare('DELETE FROM sessions WHERE user=?').run(id)
    native?.apiKeys.invalidate(id, true)
    if (resetIdentity && db.prepare("SELECT 1 FROM sqlite_schema WHERE name='local_oidc_links'").get())
      db.prepare('DELETE FROM local_oidc_links WHERE account=?').run(id)
  }
  if (!source) {
    const accounts = localAccounts(db, { ...localOptions, revokeSessions: revokeAccountSessions, reviewKeys: id => native.apiKeys.invalidate(id) })
    function changed(library) {
      native.sidecars.wake()
      const users = db.prepare(`SELECT id FROM local_accounts WHERE admin=1
        UNION SELECT account AS id FROM local_account_libraries WHERE library=?`).all(library)
      for (const user of users) updates.publish(user.id, 'book')
    }
    const googleKey = localOptions?.googleBooksKey
    if (googleKey !== undefined) check(typeof googleKey === 'string' && /^[A-Za-z0-9_-]{16,256}$/.test(googleKey),
      500, 'Invalid Google Books API key file')
    const readMetadata = metadataReader(localOptions?.metadataFetch, googleKey)
    const inboxes = bookdropRoots(localOptions ?? {}, uploadDirectory)
    const catalog = localCatalog(db, uploadDirectory, accounts, {
      allowCoverSearch: library => native.policies.allowCoverSearch(library), readMetadata, fetcher: localOptions?.metadataFetch,
      mediaRoots: localOptions?.mediaRoots, inboxes,
      filedMedia: (row, index, part) => native.filing?.media(row, index, part),
      encoder: covers, folders: localOptions?.folders, interval: localOptions?.scanMinutes, changed,
      added: (library, book) => native.jobs.added(library, book),
      scanned: book => native.sidecars.scanned(book),
    })
    const inbox = localBookdrop(db, inboxes, accounts, fileUploads)
    const tasks = localTasks(db, accounts, catalog.scans, inbox)
    const policies = localMetadata(db, plugins, accounts, Boolean(googleKey), Boolean(covers))
    const jobs = localMetadataJobs(db, policies, plugins, changed, readMetadata, catalog)
    initialize = accounts.initialize()
    initialize.catch(() => {})
    const transfers = transferHistory(db, uploadDirectory, policies.requireAdmin, changed)
    const grants = migrationGrants(db, accounts, policies.requireAdmin, user => updates.publish(user, 'book'))
    native = {
      transfers, grants,
      findChapters: chapterLookup(readMetadata, catalog.editableBook, policies),
      rollback: migrationRollback(db, accounts, transfers, policies.requireAdmin, user => native.migration?.busy(user), changed, updates.publish),
      contributors: contributors(db, catalog.artwork, changed),
      labels: { ...catalogLabels(db), requireAdmin: policies.requireAdmin, changed },
      series: catalog.series, issues: catalog.issues, records: catalog.records, selection: catalog.selection,
      merges: duplicateMerges(db, accounts, catalog.editableBook, changed),
      migration: mediaMigration(db, { audiobookshelf: audiobookshelfUrl, grimmory: grimmoryImportUrl, enve: libraryImportUrl },
        uploadDirectory, fileUploads, policies.requireAdmin, changed, transfers, grants, covers),
      apiKeys: apiKeys(db, accounts, catalog),
      backups: localBackups(db, uploadDirectory, localOptions ?? {}, policies.requireAdmin),
      account: accounts.get, setupRequired: accounts.setupRequired, enroll: accounts.enroll,
      authenticate: accounts.authenticate,
      ingest: catalog.ingest, importPage: catalog.importPage,
      applyMetadata: catalog.applyMetadata, artwork: catalog.artwork, manageCover: catalog.manageCover, searchCover: catalog.searchCover,
      scans: catalog.scans, policies, jobs, inbox, tasks,
      filing: filing(db, uploadDirectory, localOptions, acquisitionConfig?.downloaders, policies.requireAdmin),
      relocate: localRelocation(db, uploadDirectory, accounts, changed),
      embedded: localEmbedded(db, uploadDirectory, policies.requireAdmin, changed, covers),
      sidecars: localSidecars(db, uploadDirectory, policies.requireAdmin, catalog.sidecarCover),
      async handle(user, method, path, body, range, signal) {
        const account = accounts.get(user)
        check(account, 401, 'Sign in required')
        if (method === 'GET' && path === 'users/me') return Response.json(account)
        return await accounts.handle(user, method, path, body) ??
          await catalog.handle(account, method, path, body, range, signal) ?? new Response(null, { status: 404 })
      },
    }
  }
  const activityLog = native && adminActivity(db, native.policies.requireAdmin)
  const health = native && localHealth(db, native, uploadDirectory, localOptions?.backupDirectory, [
    { name: 'FFmpeg and FFprobe', available: Boolean(coverEncoder), purpose: 'Install both tools for audiobook analysis, conversion and covers.' },
    { name: 'PDF comparison', available: pdfTools, purpose: 'Install Poppler utilities to verify duplicate PDF pages.' },
    { name: 'Archive reader', available: Boolean(archiveReader), purpose: 'Build the archive reader for CBR and CB7 comics.' },
    { name: 'Server voices', available: serverVoices.length > 0, purpose: 'Install eSpeak NG for spoken EPUB passages.' },
  ])
  const auth = sessions(db, source?.href.replace(/\/$/, ''), origin?.startsWith('https://'), native)
  const bookStates = readerState(db)
  const books = catalog(db, bookStates)
  const speech = epubSpeech(db, books)
  const shelves = collections(books, db)
  const playlists = native && collectionPlaylists(db, native.account)
  const mail = native && localDelivery(db, uploadDirectory)
  const deliverBooks = bookDelivery(db, books, Date.now, mail)
  const manageLibraries = librariesAdmin()
  const drop = native ? native.inbox && bookdrop({ ...native.inbox, rescan: native.tasks.rescan }) : bookdrop()
  const manageTasks = native?.tasks.manage ?? libraryTasks
  const manageMetadata = native?.policies.manage ?? metadataAdmin()
  const edit = metadataEditor(editMetadata, covers)
  const importMetadata = metadataImport(db, { books, metadataPage: native?.scans.metadataPage,
    catalogChanged: native?.labels.changed, artwork: native?.artwork, labels: native?.labels, matchCopies: native?.migration?.matchCopies,
    editor: edit, covers, changed: user => updates.publish(user, 'book') })
  const manageMetadataPersistence = metadataPersistence()
  const refreshMetadata = native?.jobs.handle ?? metadataJobs(db, books, edit.single, async (client, id) =>
    (await manageMetadata(client, 'GET', 'library', undefined, id)).revision,
  )
  const relocate = fileRelocation(user => updates.publish(user, 'book'), native?.relocate)
  const historySource = native && (libraryImportUrl || grimmoryImportUrl)
    ? libraryHistory(libraryImportUrl, grimmoryImportUrl) : null
  const connectAbs = audiobookshelfUrl ? audiobookshelfLive(audiobookshelfUrl, fetch, covers, native?.migration?.references) : null
  const convertAbsBackup = uploadDirectory ? audiobookshelfBackups(uploadDirectory, covers) : null
  const fulfillment = acquisitionConfig && configuredAcquisition(db, acquisitionConfig, {
    auth, standalone: Boolean(native), uploads: fileUploads, changed: (user) => updates.publish(user, 'book'),
    audioDirectory: exportDirectory && uploadDirectory ? uploadDirectory + '/assembled-audiobooks' : undefined,
    reviewDirectory: uploadDirectory ? uploadDirectory + '/reviewed-downloads' : undefined,
    downloadDirectory: uploadDirectory ? uploadDirectory + '/direct-downloads' : undefined,
  })
  const player = audio(db)
  const exportJobs = exportDirectory ? audioExports(exportDirectory).catch((error) => {
    console.error('Could not initialize audiobook exports', error.code ?? error.name)
    return null
  }) : null
  let compatibility, segments
  if (compatibleAudioDirectory) {
    try {
      compatibility = compatibleAudio(compatibleAudioDirectory)
      if (native) segments = absSegments(compatibleAudioDirectory + '/hls')
    } catch (error) {
      console.error('Could not initialize compatible audio', error.code ?? error.name)
    }
  }
  const reader = reading(db, books, player)
  const club = clubs(db, books, Boolean(native))
  const lists = clubLists(db, books, Boolean(native))
  const accountData = personal(db, books, reader)
  const yearly = goals(db)
  const editions = bookEditions(db, books, reader)
  const duplicates = duplicateReviews(db, { catalog: books, editions, work: editions.work, merges: native?.merges, records: native?.records,
    changed: (user) => updates.publish(user, 'book'),
  })
  const smart = scopes(db, editions, native?.account)
  const mark = marks(db)
  const portableMarks = markTransfer(db)
  const highlights = annotations(db, books)
  const events = activity(db, books)
  const silo = native && localOptions?.siloClients ? siloClient(db, { native, auth, books, player, payload, events, updates, reader, mark, shelves, playlists, smart, segments }) : null
  const exportCatalog = catalogExport({ books, labels: native?.labels, editions, smart, shelves, playlists, reader, activity: events, goals: yearly, player, marks: portableMarks, covers })
  const importCatalog = catalogImport(db, { resetListening: user => resetSiloProgress(db, user), books, playlists, matchCopies: native?.migration?.matchCopies, readerState: bookStates, activity: events, reader, player, marks: portableMarks, shelves, changed(user) {
    updates.publish(user, 'book')
    updates.publish(user, 'activity')
    updates.publish(user, 'goals')
    updates.publish(user, 'reading')
    updates.publish(user, 'listening')
  } })
  const stats = statistics(db, books)
  const listening = listeningHistory(db, books)
  const podcast = podcasts(db, podcastOrigins, {
    ...podcastOptions, auth, directory: uploadDirectory && uploadDirectory + '/podcast-audio',
  })
  const hosted = origin ? hostedFeeds(db, { auth, books, shelves, player, podcast, origin }) : null
  const entries = journal(db, books)
  const identity = native && localOptions?.oidc
  const signOn = oidc({ db, origin, activityLog, authorizationEndpoint: source ? authorizationEndpoint : undefined,
    localOptions: identity, auth })
  const keys = deviceKeys(db, auth)
  const koboSources = koboShelves(db, editions, smart)
  const delivery = koboDelivery(db, books)
  const koboAnnotations = koboMarks(db, books, keys, delivery.retryPlain)
  const replacements = koboReplacements(db, books)
  const store = koboStore(db, koboRequest)
  const feed = opds(books, keys, origin)
  const advancedStats = bookStatistics(db, books)
  const ko = koreader(db, books, reader)
  const koCatalog = koreaderCatalog(db, books, smart, reader, ko)
  const koSessions = koreaderSessions(db, ko.resolve, events, updates)
  const exchangeHighlights = koreaderHighlights(db, ko.resolve, updates)
  const syncHighlight = annotationSync(db, books, highlights)
  async function saveReading(client, writes) {
    const result = await reader.save(client, writes)
    if (result.results.some(({ status }) => status === 'saved')) updates.publish(client.user, 'reading')
    return result
  }
  const progressSync = koboProgress(db, reader, bookStates, yearly, updates, delivery.retryPlain, books)
  const externalPlayer = native && localOptions?.absClients
    ? absClient(db, { mail, deliverBooks, segments, native, books, auth, events, player, reader, updates, payload, mark, shelves, playlists,
      setStatus: progressSync.setStatus }) : null
  const playerLogins = externalPlayer || silo ? playerSessions(db, { audiobookshelf: !!externalPlayer, silo: !!silo, native: true }) : null
  const koboGateway = origin && source ? kobo({
    catalog: books, keys, upstream: source.href, origin, store,
    delivery, statusSync: progressSync.statusSync, shelves: koboSources,
    marks: koboAnnotations,
    ingest: koboEvents(db, books, keys, bookStates, events),
    onReadingState: progressSync.receive,
    onReadingStateRead: progressSync.offer,
    sharing: progressSync.sharing,
  }) : null

  function signedIn(req) {
    const client = auth.authenticate(req)
    const claim = req.headers['x-enve-account-id']
    if (claim !== undefined) check(claim === String(client.user), 401)
    return client
  }

  async function handle(req, res, audit) {
    if (initialize) await initialize
    const { pathname, searchParams: query } = new URL(req.url, 'http://localhost')
    const method = req.method === 'HEAD' ? 'GET' : req.method
    if (pathname === '/oauth2-callback' && req.method === 'GET') {
      res.setHeader('Referrer-Policy', 'no-referrer')
      return signOn.finishBrowser(req, res, query)
    }
    const rss = /^\/rss\/([a-zA-Z0-9_-]{32})\/(?:feed\.xml|audio\/(\d+)\/(aud_[a-f0-9]{24}_\d+)|episode\/(\d+))$/.exec(pathname)
    if (rss) {
      check(hosted, 404)
      const target = rss[2] ? { kind: 'book', id: integer(+rss[2]), asset: rss[3] }
        : rss[4] ? { kind: 'episode', id: integer(+rss[4]) } : null
      return hosted.publicRead(req, res, rss[1], target)
    }
    if (pathname.startsWith('/api/kobo/')) {
      check(koboGateway, 404)
      await koboGateway.handle(req, res, pathname, query)
      return
    }
    if (pathname === '/api/v1/opds' || pathname.startsWith('/api/v1/opds/')) {
      await feed(req, res, pathname, query)
      return
    }
    const koRoute = /^\/api\/koreader\/(users\/auth|syncs\/progress(?:\/([0-9a-f]{32}))?|(?:annotations|sessions)\/([0-9a-f]{32})|catalog(?:\/(\d+)\/(\d+)\/([0-9a-f]{64}))?)$/.exec(pathname)
    const koCover = /^\/api\/koreader\/catalog\/(\d+)\/cover$/.exec(pathname)
    if (koRoute || koCover) {
      const remote = keys.authenticate(req, res, 'koreader')
      const account = await remote.get('users/me')
      check(account.id === remote.user && (account.permissions?.admin || account.permissions?.canSyncKoReader), 403)
      if (koCover) {
        check(method === 'GET', 405)
        return koCatalog(remote, account).cover(res, +koCover[1])
      }
      if (method === 'GET' && koRoute[1] === 'users/auth') return { username: 'enve' }
      if (method === 'POST' && koRoute[1] === 'catalog') return koCatalog(remote, account).query(await payload(req))
      if (method === 'GET' && koRoute[4])
        return koCatalog(remote, account).download(req, res, +koRoute[4], +koRoute[5], koRoute[6])
      if (method === 'POST' && koRoute[1].startsWith('sessions/')) return koSessions(remote, koRoute[3], await payload(req))
      if (method === 'POST' && koRoute[3]) return exchangeHighlights(remote, koRoute[3], await payload(req))
      if (method === 'GET' && koRoute[2]) return ko.get(remote, koRoute[2], res)
      if (method === 'PUT' && koRoute[1] === 'syncs/progress') {
        const result = await ko.put(remote, await payload(req), req.headers['if-match'])
        updates.publish(remote.user, 'reading')
        return result
      }
      check(false, 405)
    }
    if (method === 'GET' && assets.has(pathname)) {
      res.setHeader('Content-Type', assets.get(pathname) + '; charset=utf-8')
      res.end(readFileSync(new URL('./web' + (pathname === '/' ? '/index.html' : pathname), import.meta.url)))
      return
    }
    if (method === 'GET' && /^\/generated\/pdf\/(?:cmaps|standard_fonts|iccs|wasm)\/[\w.-]+\.(?:bcmap|pfb|ttf|icc|wasm|js)$/.test(pathname)) {
      const extension = pathname.split('.').at(-1)
      const types = { wasm: 'application/wasm', js: 'text/javascript', ttf: 'font/ttf' }
      let content
      try {
        content = readFileSync(new URL('./web' + pathname, import.meta.url))
      } catch (error) {
        if (error.code === 'ENOENT') check(false, 404)
        throw error
      }
      res.setHeader('Content-Type', types[extension] ?? 'application/octet-stream')
      res.end(content)
      return
    }
    if (silo && pathname.startsWith('/api/v2/')) {
      if (method !== 'GET' && req.headers.origin)
        check(req.headers.origin === (origin || 'http://' + req.headers.host), 403)
      if (method === 'POST' && pathname === '/api/v2/auth/login')
        return activityLog.signIn('player', () => silo(req, res, pathname.slice(7), query))
      return silo(req, res, pathname.slice(7), query)
    }
    if (externalPlayer && /^\/(?:status|ping|login|logout|auth\/refresh|hls\/.*|api\/(?:authorize|me|libraries|authors|series|playlists|items|session|emails)(?:\/.*)?)$/.test(pathname)) {
      if (method !== 'GET' && req.headers.origin)
        check(req.headers.origin === (origin || 'http://' + req.headers.host), 403)
      if (method === 'POST' && pathname === '/login')
        return activityLog.signIn('player', () => externalPlayer(req, res, pathname, query))
      return externalPlayer(req, res, pathname, query)
    }
    check(pathname.startsWith('/api/v1/'), 404)
    const path = pathname.slice(8)
    const route = method + ' ' + path
    if (route === 'GET enve') return { ...product, ...(native && { standalone: true, setupRequired: native.setupRequired() }), features: [
      ...(fileUploads?.albums ? ['audiobook-upload-v1'] : []),
      ...(native ? ['collection-import-create-v1', 'collection-playlists-v1', 'reader-invitations-v1', 'club-account-removal-v1', 'server-health-v1', 'server-activity-v1', 'audio-playlists-v1', 'scoped-api-keys-v1', 'server-backups-v1', 'comic-credits-v1', 'issue-rack-v1', 'book-credits-v1', 'provider-ratings-v1', 'metadata-locks-v1', 'metadata-sidecars-v1', 'calibre-opf-import-v1', 'calibre-catalog-v1', 'audiobookshelf-metadata-v1', 'embedded-metadata-v1', ...(covers ? ['embedded-cover-v1'] : []), ...(audioTagging ? ['audio-tags-v1', 'audio-chapter-write-v1'] : []), 'narrator-credits-v1', 'library-folders-v1', 'edition-changes-v1', 'edition-providers-v1', 'book-match-v1', 'quick-match-v1', 'metadata-import-undo-v1', 'metadata-import-art-undo-v1', 'metadata-recovery-v1', 'metadata-schedules-v1', 'cbz-reader-v1'] : []),
      ...(identity ? ['standalone-oidc-v1'] : []),
      'epub-speech-v1', ...(serverVoices.length ? ['speech-audio-v1'] : []),
      ...(native ? ['audiobook-chapter-lookup-v1', 'duplicate-comic-verification-v1'] : []),
      ...(native && pdfTools ? ['duplicate-pdf-verification-v1'] : []),
      ...(native && archiveReader ? ['cbr-reader-v1', 'cb7-reader-v1'] : []),
      ...(native && covers ? ['cover-edit-v1', 'cover-search-v1', 'cover-refresh-v1'] : []),
      ...(native ? ['audiobook-tag-order-v1'] : []),
      ...(native?.inbox ? ['bookdrop-review-v1', 'bookdrop-audiobooks-v1', 'bookdrop-track-order-v1'] : []),
      ...(native?.inbox?.scoped ? ['library-inboxes-v1'] : []),
      ...(native && (native.inbox || native.scans.ids.size) ? ['catalog-tasks-v1'] : []),
      ...(native?.scans.ids.size ? ['library-scans-v1', 'scanned-audio-append-v1', 'scan-exclusions-v1', 'scanned-metadata-v1'] : []),
      ...product.features.filter(feature => !native || !upstreamFeatures.has(feature)),
      ...(native ? ['ebook-conversion-v1'] : []), ...((await exportJobs) ? ['m4b-export'] : []), ...(fileUploads ? ['browser-uploads-v1', 'podcast-automation-v1'] : []),
      ...(compatibility ? ['audio-compatible-v1', 'audio-window-v1'] : []),
      ...(convertAbsBackup || connectAbs ? ['audiobookshelf-import-batches-v1', 'audiobookshelf-session-window-v1', 'audiobookshelf-playlist-import-v1'] : []),
      ...(convertAbsBackup ? ['audiobookshelf-backup-import-v1'] : []),
      ...(convertAbsBackup || connectAbs ? ['audiobookshelf-activity-filter-v1', 'audiobookshelf-paired-editions-v1'] : []),
      ...(native?.filing ? ['managed-filing-v1', 'filing-sources-v1'] : []),
      ...(native ? ['series-labels-v1', 'catalog-labels-v1', 'contributor-directory-v1', 'media-transfer-history-v1', 'migration-grant-history-v1', 'migration-rollback-v1', 'club-list-recovery-v1', 'club-list-import-v1', 'duplicate-metadata-merge-v1', 'duplicate-record-merge-v1'] : []),
      ...(historySource?.origins.library ? ['library-reading-import-v1'] : []),
      ...(historySource?.origins.grimmory ? ['grimmory-reading-import-v1'] : []),
      ...(native ? ['smart-queries-v1'] : []),
      ...(segments ? ['audio-adaptive-v1'] : []),
      ...(segments && externalPlayer ? ['audiobookshelf-hls-v1'] : []),
      ...(segments && silo ? ['silo-audio-hls-v3', 'silo-audio-adaptive-v3'] : []),
      ...(playerLogins ? ['player-sessions-v1'] : []),
      ...(silo ? ['silo-sessions-v2', 'silo-catalog-v2', 'silo-downloads-v2', 'silo-audio-playback-v3', 'silo-audio-progress-v2', 'silo-progress-snapshots-v2', 'silo-ebook-progress-v2', 'silo-annotations-v2', 'silo-collections-v2', 'silo-smart-shelves-v2', 'silo-smart-queries-v2'] : []),
      ...(externalPlayer ? ['audiobookshelf-clients-v1', 'audiobookshelf-ereaders-v1', 'audiobookshelf-sessions-v1', 'audiobookshelf-reading-visibility-v1', 'audiobookshelf-batch-progress-v1', 'audiobookshelf-account-pages-v1', 'audiobookshelf-comics-v1', 'audiobookshelf-directory-v1', 'audiobookshelf-history-v1', 'audiobookshelf-home-v1', 'audiobookshelf-playlists-v1', 'audiobookshelf-playlist-write-v1'] : []),
      ...(connectAbs ? ['audiobookshelf-live-import-v1'] : []),
      ...(native?.migration ? ['media-migration-batch-v1', 'media-migration-queue-v1', 'media-migration-report-v1', 'media-migration-integrity-v1', 'media-migration-comparison-v1', 'migration-readers-v1', 'migration-reader-links-v1', 'migration-reader-grants-v1'] : []),
      ...(native?.migration && audiobookshelfUrl ? ['audiobookshelf-media-import-v1', 'audiobookshelf-supplements-v1'] : []),
      ...(native?.migration && (grimmoryImportUrl || libraryImportUrl) ? ['library-media-import-v1'] : []),
      ...(covers ? ['cover-migration-v1'] : []),
      ...(fulfillment ? ['book-acquisition-v1', 'acquisition-destinations-v1', 'acquisition-release-choice-v1', 'acquisition-file-choice-v1',
        'acquisition-cancellation-v1', 'acquisition-import-recovery-v1', 'acquisition-replacement-v1', 'acquisition-history-v1',
        ...(exportDirectory && uploadDirectory ? ['acquisition-track-choice-v1'] : [])] : []),
      ...(hosted ? ['hosted-feeds-v1'] : []),
      ...(koboGateway ? ['kobo-sync-v1', 'kobo-store-sync-v1', 'kobo-pairing-v1', 'kobo-renewal-v1', 'kobo-status-v1', 'kobo-delivery-v1'] : []),
    ] }
    if (route === 'GET enve/endpoints') return directory
    if (route === 'GET auth/login-options') return signOn.options()
    if (route === 'GET auth/oidc/start' && req.method === 'GET') {
      res.setHeader('Referrer-Policy', 'no-referrer')
      return signOn.startBrowser(req, res)
    }
    if (method !== 'GET' && req.headers.origin)
      check(req.headers.origin === (origin || 'http://' + req.headers.host), 403)
    const keyClient = native?.apiKeys.authorize(req, route, query)
    const coverEdit = /^(?:PUT|DELETE) books\/(\d+)\/cover$/.exec(route)
    if (coverEdit && native && covers) {
      return native.manageCover(req, res, signedIn(req).user, integer(+coverEdit[1]))
    }
    const audioUpload = /^enve\/uploads\/audiobooks(?:\/([a-f0-9-]{36})(?:\/tracks\/(\d+)|\/(finish))?)?$/.exec(path)
    if (audioUpload) {
      const albums = fileUploads?.albums
      check(albums, 404)
      const client = signedIn(req)
      const verify = () => check(signedIn(req).user === client.user, 401)
      const [, id, track, finish] = audioUpload
      if (method === 'GET' && !track && !finish) return id ? albums.review(client, id) : albums.pending(client)
      if (!id && method === 'POST') {
        const result = await albums.begin(client, await payload(req, 512 * 1024))
        res.statusCode = 201
        return result
      }
      if (track && method === 'PUT') return albums.put(client, id, +track, req, verify)
      if (finish && method === 'POST') {
        await payload(req)
        res.setTimeout(30 * 60 * 1000)
        const controller = new AbortController()
        res.once('close', () => controller.abort())
        const result = await albums.finish(client, id, controller.signal, verify)
        updates.publish(client.user, 'book')
        res.statusCode = 201
        return result
      }
      if (id && !track && !finish && method === 'DELETE') {
        await albums.cancel(client, id)
        res.statusCode = 204
        return
      }
      check(false, 405, 'Method not allowed')
    }
    if (route === 'POST enve/uploads') {
      check(fileUploads, 404)
      const client = signedIn(req)
      const result = await fileUploads.put(client, req, query)
      if (result.bookId) updates.publish(client.user, 'book')
      res.statusCode = 201
      return result
    }
    if (route === 'POST enve/sources/audiobookshelf/backup') {
      check(convertAbsBackup, 404)
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      res.setHeader('Cache-Control', 'no-store')
      return convertAbsBackup(signedIn(req), req, controller.signal)
    }
    const isImportPreview = route === 'POST enve/catalog-import/preview' || route === 'POST enve/metadata-import/match'
    const listImport = route === 'POST enve/club-import/preview' || route === 'POST enve/club-import/apply'
    const importClient = isImportPreview || listImport ? signedIn(req) : undefined
    const payloadLimit = listImport ? 3 * 1024 ** 2 : isImportPreview ? 17 * 1024 * 1024 : /^PUT audiobooks\/\d+\/chapters$/.test(route) ? 4 * 1024 * 1024 : undefined
    const emptyQueueWrite =
      /^PUT enve\/queue\/\d+$/.test(route) &&
      !req.headers['transfer-encoding'] &&
      !Number(req.headers['content-length'])
    const emptyPost = /^POST (?:annotations\/\d+\/restore|audiobooks\/\d+\/assets\/[\w-]+\/compatible)$/.test(route) &&
      !req.headers['transfer-encoding'] && !Number(req.headers['content-length'])
    const body = !emptyQueueWrite && !emptyPost && ['POST', 'PUT', 'PATCH'].includes(method)
      ? await payload(req, payloadLimit) : {}
    if (route === 'POST auth/setup' || route === 'POST auth/join') {
      check(native, 404)
      const setup = route === 'POST auth/setup'
      return activityLog.signIn(setup ? 'setup' : 'join', async () => {
        const id = await native.enroll(body, setup)
        res.statusCode = 201
        return auth.localSession(id, true, res)
      })
    }
    if (route === 'POST auth/login') return activityLog
      ? activityLog.signIn('password', () => auth.login(body, res)) : auth.login(body, res)
    if (route === 'POST auth/refresh') return auth.refresh(body)
    if (route === 'POST auth/logout') return auth.logout(req, res, body, session => {
      historySource?.endSession(session)
      native?.migration?.endSession(session)
    })
    if (route === 'POST auth/oidc/enve/state') return signOn.nativeState(req, res)
    if (route === 'POST auth/oidc/callback') return activityLog
      ? activityLog.signIn('oidc', () => signOn.finishNative(req, res, body)) : signOn.finishNative(req, res, body)
    const client = keyClient ?? importClient ?? signedIn(req)
    audit.finish = activityLog?.watch(route, client.user)
    const playerSession = /^enve\/player-sessions(?:\/([^/]+))?$/.exec(path)
    if (playerSession) {
      check(playerLogins, 404)
      check(!keyClient && !importClient && client.sessionId && native.account(client.user), 403)
      if (method === 'GET' && !playerSession[1]) return playerLogins.list(client, query)
      if (method === 'DELETE' && playerSession[1]) return playerLogins.remove(client, playerSession[1])
      check(false, 405)
    }
    if (route === 'GET enve/admin/activity') {
      check(activityLog, 404)
      return activityLog.list(client.user, query)
    }
    if (route === 'GET auth/api-key') {
      check(keyClient, 403)
      return keyClient.apiKey
    }
    if (keyClient && method === 'POST') {
      check(Object.keys(body).every(key => ['query', 'q', 'tag', 'tags', 'format', 'facets', 'exclude', 'ranges',
        'sort', 'pagination', 'groupEditions', 'contributor', 'seriesGroup'].includes(key)) && !body.groupEditions, 400, 'Choose catalog filters only')
      return books.page(client, { ...body, query: body.query ?? body.q }, keyClient.apiKey.libraryId)
    }
    const manageKey = /^enve\/api-keys(?:\/([a-f0-9-]{36})(\/rotate)?)?$/.exec(path)
    if (manageKey) {
      check(native, 404)
      if (method === 'POST' && !manageKey[1]) res.statusCode = 201
      return native.apiKeys.manage(client, method, manageKey[1], manageKey[2], body,
        () => check(signedIn(req).user === client.user, 401))
    }
    const connection = /^auth\/oidc\/connection(?:\/(start|confirm|cancel|remove))?$/.exec(path)
    if (connection) {
      check(method === (connection[1] ? 'POST' : 'GET'), 405)
      const result = await signOn.connection(client, connection[1], body, res)
      if (connection[1] === 'remove') auth.logout(req, res, {})
      return result
    }
    const changes = /^enve\/admin\/libraries\/(\d+)\/sources\/changes$/.exec(path)
    if (native && changes) {
      const id = integer(+changes[1])
      const authorize = () => {
        check(signedIn(req).user === client.user, 401)
        native.policies.requireAdmin(client.user)
        check(native.scans.status(id).state === 'completed', 409, 'Finish a successful scan first.')
      }
      authorize()
      if (method === 'GET') return native.scans.changes.list(id, query)
      check(method === 'POST', 405)
      return native.scans.changes.review(id, body, authorize)
    }
    const folders = /^enve\/admin\/libraries\/(\d+)\/sources(?:\/(browse)|\/([a-f0-9]{64})(?:\/(remove))?)?$/.exec(path)
    if (native && folders) {
      const [, id, browse, key, remove] = folders
      check(browse ? method === 'GET' : remove ? method === 'POST' : key ? method === 'PATCH'
        : method === 'GET' || method === 'POST', 405)
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      return native.scans.manageFolders(integer(+id), method, browse || remove, key, query, body, controller.signal, () => {
        check(signedIn(req).user === client.user, 401)
        native.policies.requireAdmin(client.user)
      })
    }
    const matchBook = /^books\/(\d+)\/match(?:\/(search|review|apply)|\/cover\/([a-f0-9-]{36})|\/thumbnail\/([a-f0-9-]{36})\/(\d))?$/.exec(path)
    if (matchBook) {
      check(native, 404)
      const [, id, action, cover, search, index] = matchBook
      check(method === (action ? 'POST' : 'GET'), 405)
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      const result = await native.jobs.matcher(client, integer(+id), action, body, { cover, search, index }, controller.signal,
        () => check(signedIn(req).sessionId === client.sessionId, 401))
      if (!cover && !search) return result
      res.setHeader('Content-Type', 'image/jpeg')
      res.setHeader('Cache-Control', 'private, no-store')
      res.end(result)
      return
    }
    const embedded = /^(GET|POST) books\/(\d+)\/embedded-metadata$/.exec(route)
    if (embedded) {
      check(native, 404)
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      const bookId = integer(+embedded[2])
      return native.embedded(client.user, bookId, method === 'POST' ? body : undefined, controller.signal,
        () => check(signedIn(req).sessionId === client.sessionId, 401),
        async () => player.manifest(client, await books.detail(client, bookId)))
    }
    const coverLookup = /^POST books\/(\d+)\/cover\/(search|preview)$/.exec(route)
    if (coverLookup) {
      check(native?.searchCover, 404)
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      return native.searchCover(client.user, integer(+coverLookup[1]), coverLookup[2], body, controller.signal,
        () => check(signedIn(req).user === client.user, 401))
    }
    if (native && (path === 'auth/password' || /^enve\/admin\/(?:accounts|libraries)(?:\/|$)/.test(path))) {
      const result = await native.handle(client.user, method, path, body)
      check(result.ok, result.status)
      res.statusCode = path === 'auth/password' ? 204 : result.status
      return res.statusCode === 204 ? undefined : result.json()
    }
    if (native && route === 'GET enve/libraries/scans') return client.get(path)
    if (route === 'GET enve/updates') {
      check(req.method === 'GET', 405)
      const account = await client.get('users/me')
      check(account.id === client.user, 401)
      return updates.subscribe(req, res, client.user, () => server.listening && auth.authenticate(req).user === client.user)
    }
    if (
      /^(?:clubs|smart-scopes|dashboard\/|users\/me\/|user-statistics\/)/.test(path) ||
      route === 'GET enve/hearth' || route === 'GET enve/reading-statistics' || route === 'GET enve/activity-insights' ||
      route.startsWith('GET enve/listening-')
    ) {
      const account = await client.get('users/me')
      check(account.id === client.user, 401)
    }
    if (route === 'GET auth/me') {
      const user = await client.get('users/me')
      check(user.id === client.user, 401)
      return {
        id: user.id,
        username: user.username,
        ...(native && { standalone: true, canCreateApiKeys: Boolean(user.permissions?.canCreateApiKeys) }),
        ...(playerLogins && { canManagePlayerSessions: true }),
        ...(identity && { canConnectSignIn: true }),
        isSuperuser: false,
        permissions: [],
        canCreateFeed: Boolean(user.permissions?.admin || user.permissions?.canAccessOpds),
        canSyncKoReader: Boolean(user.permissions?.admin || user.permissions?.canSyncKoReader),
        canSyncKobo: Boolean(koboGateway && (user.permissions?.admin || user.permissions?.canSyncKobo)),
        canScanLibrary: Boolean((user.permissions?.admin || user.permissions?.canManageLibrary) &&
          (!native || user.assignedLibraries.some(({ id }) => native.scans.ids.has(id)))),
        canEditMetadata: Boolean(user.permissions?.admin || user.permissions?.canEditMetadata),
        canBulkEditMetadata: canBulkEdit(user.permissions),
        canImportScannedMetadata: Boolean(native?.scans.ids.size && user.permissions?.admin && !user.permissions.demoUser),
        canAccessBookdrop: native ? Boolean(native.inbox?.allowed(user)) : Boolean(user.permissions?.admin || user.permissions?.canAccessBookdrop),
        canRequestBooks: Boolean(user.permissions?.admin || user.permissions?.canAccessBookdrop),
        canManageTasks: native ? native.tasks.available(user) : Boolean(user.permissions?.admin || user.permissions?.canAccessTaskManager),
        canAdminister: Boolean(user.permissions?.admin && !user.permissions.demoUser),
        canTransferCovers: !!covers && canImportCovers(user),
        ...(native && user.permissions?.admin && (native.transfers.available(client.user) || native.grants.available()) && { canReviewTransfers: true }),
        ...(native?.migration && user.permissions?.admin && { canMigrateMedia: true }),
        ...(historySource && client.sessionId && !user.permissions?.demoUser && {
          readingImportOrigin: historySource.origins.library, grimmoryReadingImportOrigin: historySource.origins.grimmory,
        }),
        canImportAudiobookshelfLive: Boolean(connectAbs && !user.permissions?.demoUser),
        canImportAudiobookshelf: Boolean(convertAbsBackup && user.permissions?.admin && !user.permissions.demoUser),
        ...(native && { canBrowseContributors: true }),
        canReviewDuplicates: mayReviewDuplicates(user),
        canVerifyMedia: mayExportAudio(user),
        ...(native?.filing && user.permissions?.admin && !user.permissions.demoUser && { canFileBooks: true }),
        canRelocateBooks: mayRelocate(user) && (native ? user.assignedLibraries.length > 1 : await relocationAvailable(client)),
        canManageHostedFeeds: Boolean(hosted && user.permissions?.admin && !user.permissions.demoUser),
        canHostFeeds: Boolean(hosted && user.permissions?.admin && !user.permissions.demoUser && (user.provisioningMethod ?? 'LOCAL') === 'LOCAL'),
        canChangePassword: !user.permissions?.demoUser && (user.provisioningMethod ?? 'LOCAL') === 'LOCAL',
        canEmailBooks: mayDeliver(user.permissions, native),
        defaultPassword: user.defaultPassword === true,
        canUpload: Boolean(fileUploads && user.permissions && !user.permissions.demoUser && (user.permissions.admin || user.permissions.canUpload)),
        canUsePodcasts: mayUsePodcasts(user),
        canUseCompatibleAudio: Boolean(compatibility),
        canExportAudio: Boolean(mayExportAudio(user) && await exportJobs),
        settings: { yearlyReadingGoals: yearly.yearly(user.id) },
      }
    }
    if (route === 'PATCH users/me/settings') {
      const result = await yearly.update(client, body)
      updates.publish(client.user, 'goals')
      return result
    }
    if (route === 'GET dashboard/widgets/reading-goal') {
      const year = integer(+(query.get('year') ?? new Date().getUTCFullYear()), 1900, 9999)
      return yearly.widget(client.user, year)
    }
    if (path === 'enve/podcasts' || path.startsWith('enve/podcasts/'))
      return podcast.handle(client, method, path, query, body, req, res)
    if (route === 'GET enve/listening-week') return stats.week(client, query)
    if (route === 'GET enve/listening-history') return listening(client, query)
    if (route === 'GET enve/listening-history/export') return listening(client, query, res)
    if (route === 'GET enve/opds-keys') return keys.list(client)
    if (route === 'POST enve/opds-keys') return keys.create(client, body)
    if (/^DELETE enve\/opds-keys\/\d+$/.test(route)) return keys.revoke(client, +path.split('/')[2])
    if (route === 'GET enve/koreader-keys') return keys.list(client, 'koreader')
    if (route === 'POST enve/koreader-keys') return keys.create(client, body, 'koreader')
    if (/^DELETE enve\/koreader-keys\/\d+$/.test(route)) return keys.revoke(client, +path.split('/')[2], 'koreader')
    if (route === 'GET enve/kobo-delivery-settings' || route === 'PUT enve/kobo-delivery-settings') {
      check(koboGateway, 404)
      return delivery.configure(client, method === 'PUT' ? body : undefined)
    }
    if (route === 'GET enve/kobo-progress-settings' || route === 'PUT enve/kobo-progress-settings') {
      check(koboGateway, 404)
      return progressSync.configure(client, method === 'PUT' ? body : undefined)
    }
    if (route === 'GET enve/kobo-mark-settings' || route === 'PUT enve/kobo-mark-settings') {
      check(koboGateway, 404)
      return koboAnnotations.configure(client, method === 'PUT' ? body : undefined)
    }
    if (route === 'GET enve/kobo-shelves' || route === 'PUT enve/kobo-shelves') {
      check(koboGateway, 404)
      return koboSources.configure(client, method === 'PUT' ? body : undefined)
    }
    if (route === 'GET enve/kobo-replacements' || route === 'POST enve/kobo-replacements/confirm') {
      check(koboGateway, 404)
      return replacements(client, query, method === 'POST' ? body : undefined)
    }
    if (route === 'GET enve/kobo-activity') {
      check(koboGateway, 404)
      return keys.koboActivity(client, query)
    }
    if (route === 'GET enve/kobo-keys') return store.list(keys.list(client, 'kobo'))
    if (/^PUT enve\/kobo-keys\/\d+\/store$/.test(route)) {
      check(koboGateway, 404)
      return store.configure(client, +path.split('/')[2], body.enabled)
    }
    if (/^PATCH enve\/kobo-keys\/\d+$/.test(route)) return keys.renameKobo(client, +path.split('/')[2], body)
    if (/^POST enve\/kobo-keys\/\d+\/renew$/.test(route)) {
      check(koboGateway, 404)
      return keys.renewKobo(client, +path.split('/')[2], body)
    }
    if (route === 'POST enve/kobo-keys') {
      check(koboGateway, 404)
      return keys.create(client, body, 'kobo')
    }
    if (/^DELETE enve\/kobo-keys\/\d+$/.test(route)) return keys.revoke(client, +path.split('/')[2], 'kobo')
    const koLink = /^books\/(\d+)\/files\/(\d+)\/koreader(?:\/([a-f0-9]{32}))?$/.exec(path)
    if (koLink) {
      const account = await client.get('users/me')
      check(account.id === client.user && (account.permissions?.admin || account.permissions?.canSyncKoReader), 403)
      const [, book, file, id] = koLink
      if (method === 'DELETE' && id) return ko.unlink(client, +book, +file, id)
      if (method === 'PATCH' && id) return ko.share(client, +book, +file, id, body)
      if (method === 'GET' && !id) return ko.list(client, +book, +file)
      if (method === 'POST' && !id) return ko.link(client, +book, +file, body)
      check(false, 405)
    }
    if (/^POST enve\/libraries\/\d+\/scan$/.test(route)) return scanLibrary(client, +path.split('/')[2])
    if (route === 'POST books/metadata/bulk/preview') return edit.batch(client, body, false)
    if (route === 'PUT books/metadata/bulk') {
      const result = await edit.batch(client, body, true)
      if (result.items.some(item => item.status !== 'skipped')) updates.publish(client.user, 'book')
      return result
    }
    if (/^PATCH books\/\d+\/metadata$/.test(route)) return edit.single(client, books, +path.split('/')[1], body)
    if (path === 'enve/bookdrop' || path.startsWith('enve/bookdrop/')) check(drop, 404, 'BookDrop is not configured')
    if (route === 'GET enve/bookdrop') return drop.queue(client, query)
    if (route === 'POST enve/bookdrop/rescan') return drop.rescan(client, body)
    if (route === 'POST enve/bookdrop/preview') return drop.preview(client, body)
    if (route === 'POST enve/bookdrop/import') return drop.importFiles(client, body)
    if (route === 'POST auth/password') {
      const result = await selfPassword(client, body)
      revokeAccountSessions(result.id)
      return
    }
    if (route === 'GET enve/uploads/destinations') {
      check(fileUploads, 404)
      return fileUploads.destinations(client)
    }
    if (route === 'POST enve/catalog-export/preview' || route === 'POST enve/catalog-export/download') {
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      return exportCatalog(client, body, controller.signal, path.endsWith('/download') ? res : undefined)
    }
    if (route === 'GET enve/admin/migration/transfers' || route === 'POST enve/admin/migration/transfers/review' ||
        route === 'POST enve/admin/migration/transfers/apply') {
      check(native, 404)
      res.setHeader('Cache-Control', 'no-store')
      if (method === 'GET') return native.transfers.history(client.user, +(query.get('page') ?? 0))
      if (path.endsWith('/review')) return native.transfers.review(client.user, body.runId)
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      return native.transfers.apply(client.user, body, controller.signal,
        () => check(signedIn(req).sessionId === client.sessionId, 401))
    }
    if (route === 'GET enve/admin/migration/closed-lists') {
      check(native, 404)
      return native.rollback.recovery.list(client, +(query.get('page') ?? 0))
    }
    if (route === 'POST enve/admin/migration/closed-lists/restore' || route === 'POST enve/admin/migration/closed-lists/discard') {
      check(native, 404)
      return native.rollback.recovery.apply(client, body, path.endsWith('/restore'))
    }
    if (route === 'POST enve/admin/migration/rollback/review' || route === 'POST enve/admin/migration/rollback/apply') {
      check(native, 404)
      res.setHeader('Cache-Control', 'no-store')
      return path.endsWith('/review') ? native.rollback.review(client, body) : native.rollback.apply(client, body)
    }
    if (route === 'GET enve/admin/migration/reader-grants' || route === 'POST enve/admin/migration/reader-grants/undo') {
      check(native, 404)
      res.setHeader('Cache-Control', 'no-store')
      return method === 'GET' ? native.grants.history(client.user, +(query.get('page') ?? 0)) : native.grants.undo(client.user, body)
    }
    if (route === 'GET enve/admin/migration/sources') {
      res.setHeader('Cache-Control', 'no-store')
      if (!native?.migration && (native?.transfers.available(client.user) || native?.grants.available())) {
        native.policies.requireAdmin(client.user)
        return { sources: [] }
      }
      check(native?.migration, 404)
      return native.migration.list(client.user)
    }
    if (route === 'POST enve/admin/migration/connect') {
      check(native?.migration, 404)
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      return native.migration.connect(client, body, controller.signal,
        () => check(signedIn(req).user === client.user, 401))
    }
    if (route === 'POST enve/admin/migration/disconnect') {
      check(native?.migration, 404)
      return native.migration.disconnect(client, body)
    }
    const stopJob = /^POST enve\/admin\/migration\/jobs\/([a-f0-9-]{36})\/stop$/.exec(route)
    if (stopJob) {
      check(native?.migration, 404)
      return native.migration.stop(client.user, stopJob[1])
    }
    const migrationJob = /^GET enve\/admin\/migration\/jobs\/([a-f0-9-]{36})$/.exec(route)
    if (migrationJob) {
      check(native?.migration, 404)
      res.setHeader('Cache-Control', 'no-store')
      return native.migration.status(client.user, migrationJob[1])
    }
    if (['POST enve/admin/migration/preview', 'POST enve/admin/migration/batch', 'POST enve/admin/migration/decision',
      'POST enve/admin/migration/readers', 'POST enve/admin/migration/reader-options',
      'POST enve/admin/migration/reader-grant-preview', 'POST enve/admin/migration/reader-grant-apply',
      'POST enve/admin/migration/reader-link', 'POST enve/admin/migration/copy', 'POST enve/admin/migration/queue'].includes(route)) {
      res.setHeader('Cache-Control', 'no-store')
      check(native?.migration, 404, 'Configure a migration source on a standalone server')
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      if (path.endsWith('/copy') || path.endsWith('/queue')) res.statusCode = 202
      return native.migration.start(client, path.split('/').at(-1), body, controller.signal,
        () => check(signedIn(req).sessionId === client.sessionId, 401))
    }
    const historyRoute = /^POST enve\/sources\/(library|grimmory)\/live(?:\/(libraries|disconnect))?$/.exec(route)
    if (historyRoute) {
      check(historySource, 404)
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      res.setHeader('Cache-Control', 'no-store')
      return historySource.handle(client, historyRoute[1], historyRoute[2], body, controller.signal, importCatalog,
        () => check(signedIn(req).sessionId === client.sessionId, 401))
    }
    if (route === 'POST enve/sources/audiobookshelf/live' || route === 'POST enve/sources/audiobookshelf/live/libraries') {
      check(connectAbs, 404, 'Live Audiobookshelf import is not configured')
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      res.setHeader('Cache-Control', 'no-store')
      return connectAbs(client, path.endsWith('/libraries') ? 'libraries' : 'convert', body, controller.signal)
    }
    const metadataMigration = /^(?:POST enve\/metadata-import\/(match|review|apply)|GET enve\/metadata-import\/(history)|POST enve\/metadata-import\/([a-f0-9-]{36})\/(resume|undo-preview|undo))$/.exec(route)
    if (metadataMigration) {
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      const [, action, history, id, operation] = metadataMigration
      res.setHeader('Cache-Control', 'no-store')
      return importMetadata(client, action ?? history ?? operation, body, id, controller.signal)
    }
    const catalogMigration = /^(?:POST enve\/catalog-import\/(preview|apply)|GET enve\/catalog-import\/(history)|POST enve\/catalog-import\/([a-f0-9-]{36})\/(undo|collections\/retry))$/.exec(route)
    if (catalogMigration) {
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      const [, action, history, id, operation] = catalogMigration
      return importCatalog(client, action ?? history ?? (operation === 'undo' ? 'undo' : 'retry'), body, id, controller.signal)
    }
    const people = /^enve\/contributors(?:\/([a-f0-9]{64})(\/assign)?)?$/.exec(path)
    if (people) {
      check(native, 404)
      res.setHeader('Cache-Control', 'no-store')
      const [, id, assign] = people
      check(method === (assign ? 'POST' : 'GET'), 405)
      const account = keyClient ? await keyClient.get('users/me') : native.account(client.user)
      check(account, 401)
      if (assign) return native.contributors.separate(account, id, body)
      const filters = Object.fromEntries(query)
      return id ? native.contributors.detail(account, id, filters) : native.contributors.list(account, filters)
    }
    const duplicateRoute = /^(?:GET enve\/duplicates\/(libraries|merges|records)|POST enve\/duplicates\/(merges|records)\/undo|POST enve\/duplicates\/(scan)|GET enve\/duplicates\/([a-f0-9-]{36})|POST enve\/duplicates\/([a-f0-9-]{36})\/(review))$/.exec(route)
    if (duplicateRoute) {
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      res.setHeader('Cache-Control', 'no-store')
      const [, collection, history, scan, list, reviewId, review] = duplicateRoute
      const undo = history && (history === 'records' ? 'record-undo' : 'undo')
      return duplicates(client, { action: collection ?? undo ?? scan ?? review ?? 'list', id: list ?? reviewId },
        query, body, controller.signal, () => check(signedIn(req).sessionId === client.sessionId, 401))
    }
    if (/^POST enve\/admin\/filing\/(?:source-)?(?:preview|apply)$/.test(route)) {
      check(native?.filing, 404)
      res.setTimeout(30 * 60 * 1000)
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      res.setHeader('Cache-Control', 'no-store')
      return native.filing.request(client.user, path.split('/').at(-1), body, controller.signal,
        () => check(signedIn(req).sessionId === client.sessionId, 401))
    }
    const moveRoute = /^(?:GET enve\/file-moves\/(destinations)|POST enve\/file-moves\/(preview|apply))$/.exec(route)
    if (moveRoute) {
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      return relocate(client, moveRoute[1] ?? moveRoute[2], body, controller.signal)
    }
    if (route === 'GET enve/admin/health') {
      check(health, 404)
      return health(client, query, () => check(signedIn(req).user === client.user, 401))
    }
    const backupRoute = /^enve\/admin\/backups(?:\/(.+))?$/.exec(path)
    if (backupRoute) {
      check(native, 404)
      return native.backups.handle(client.user, method, backupRoute[1], body)
    }
    const hostedAdmin = /^enve\/admin\/hosted-feeds(?:\/(\d+))?$/.exec(path)
    if (hostedAdmin) {
      check(hosted, 404)
      const row = await hosted.manage(client, method, hostedAdmin[1] ? integer(+hostedAdmin[1]) : undefined, body)
      if (method === 'POST') res.statusCode = 201
      return row
    }
    if (route === 'GET enve/admin/libraries' || route === 'POST enve/admin/libraries') {
      const result = await manageLibraries(client, method, undefined, undefined, body)
      if (method === 'POST') res.statusCode = 201
      return result
    }
    const libraryAdminRoute = /^PATCH enve\/admin\/libraries\/(\d+)(?:\/(naming))?$/.exec(route)
    if (libraryAdminRoute) return manageLibraries(client, method, integer(+libraryAdminRoute[1]), libraryAdminRoute[2], body)
    const removeLibrary = /^POST enve\/admin\/libraries\/(\d+)\/remove$/.exec(route)
    if (removeLibrary) return manageLibraries(client, method, integer(+removeLibrary[1]), 'remove', body)
    if (route === 'GET enve/admin/accounts' || route === 'POST enve/admin/accounts') {
      const result = await accountsAdmin(client, method, undefined, undefined, body, revokeAccountSessions)
      if (method === 'POST') res.statusCode = 201
      return result
    }
    const accountAdminRoute = /^(?:PATCH enve\/admin\/accounts\/(\d+)|POST enve\/admin\/accounts\/(\d+)\/(password|remove))$/.exec(route)
    if (accountAdminRoute) {
      const [, patchId, actionId, action] = accountAdminRoute
      return accountsAdmin(client, method, integer(+(patchId ?? actionId)), action, body, revokeAccountSessions)
    }
    if (route === 'GET enve/admin/metadata') return manageMetadata(client, method)
    const metadataAdminRoute = /^PATCH enve\/admin\/metadata\/(providers|order)$/.exec(route)
    if (metadataAdminRoute) return manageMetadata(client, method, metadataAdminRoute[1], body)
    if (path === 'enve/admin/metadata/writeback') {
      check(method === 'GET' || method === 'PATCH', 405)
      if (native) return native.sidecars.manage(client.user, method, body)
      return manageMetadataPersistence(client, method, body)
    }
    if (route === 'POST enve/admin/metadata/writeback/run') {
      check(native, 404)
      return native.sidecars.manage(client.user, method, body)
    }
    const proposedCover = /^GET enve\/admin\/metadata\/jobs\/([a-f0-9-]+)\/covers\/(\d+)$/.exec(route)
    if (proposedCover) {
      check(native, 404)
      const jpeg = native.jobs.preview(client.user, proposedCover[1], integer(+proposedCover[2]))
      res.setHeader('Content-Type', 'image/jpeg')
      res.end(jpeg)
      return
    }
    const metadataJobRoute = /^enve\/admin\/metadata\/jobs(?:\/([a-f0-9-]+)(?:\/(cancel|review|retry))?)?$/.exec(path)
    if (metadataJobRoute) {
      const [, id, action] = metadataJobRoute
      check(native || action !== 'retry', 404)
      const result = await refreshMetadata(client, method, id, action, body, query)
      if (method === 'POST' && (!id || action === 'retry')) res.statusCode = 202
      return result
    }
    const scheduleRoute = /^enve\/admin\/metadata\/libraries\/(\d+)\/schedule$/.exec(path)
    if (scheduleRoute) {
      check(native, 404)
      const result = native.jobs.schedule(client.user, integer(+scheduleRoute[1]), method, body)
      if (method === 'POST') res.statusCode = 202
      return result
    }
    const policyRoute = /^enve\/admin\/metadata\/libraries\/(\d+)(\/reset)?$/.exec(path)
    if (policyRoute) {
      check(policyRoute[2] ? method === 'POST' : ['GET', 'PATCH'].includes(method), 405)
      return manageMetadata(client, policyRoute[2] ? 'DELETE' : method, 'library', body, integer(+policyRoute[1]))
    }
    const pluginAdminRoute = /^enve\/admin\/plugins(?:\/([a-z0-9-]+)(?:\/(test))?)?$/.exec(path)
    if (pluginAdminRoute) return plugins.manage(client, method, pluginAdminRoute[1], pluginAdminRoute[2], body)
    if (route === 'GET enve/admin/requests') return plugins.reviewRequests(client)
    if (route === 'GET enve/admin/acquisition') return fulfillment ? fulfillment.approvals(client) : { enabled: false }
    if (route === 'GET enve/admin/acquisition/destinations' && fulfillment) return fulfillment.destinationSettings(client)
    if (route === 'PUT enve/admin/acquisition/destinations' && fulfillment) return fulfillment.destinationSettings(client, body)
    const acquisitionHistory = /^GET enve\/admin\/acquisition\/([a-f0-9-]+)\/history$/.exec(route)
    if (acquisitionHistory && fulfillment) return fulfillment.history(client, acquisitionHistory[1], query.get('before'))
    const downloadReview = /^enve\/admin\/acquisition\/([a-f0-9-]+)\/files$/.exec(path)
    if (downloadReview && fulfillment) {
      check(method === 'GET' || method === 'POST', 405)
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      if (res.destroyed) controller.abort()
      return fulfillment.reviewDownload(client, downloadReview[1], method === 'POST' ? body : undefined, controller.signal)
    }
    const acquisitionReview = /^POST enve\/admin\/acquisition\/([a-f0-9-]+)\/(review|recheck|releases|replace|retry-import)$/.exec(route)
    if (acquisitionReview && fulfillment) {
      const [, id, action] = acquisitionReview
      if (action === 'releases') {
        const controller = new AbortController()
        res.once('close', () => controller.abort())
        if (res.destroyed) controller.abort()
        return fulfillment.searchApproval(client, id, body, controller.signal)
      }
      if (action === 'replace') return fulfillment.replace(client, id, body)
      if (action === 'retry-import') return fulfillment.retryImport(client, id)
      return action === 'recheck' ? fulfillment.recheck(client, id) : fulfillment.review(client, id, body)
    }
    const requestReviewRoute = /^POST enve\/admin\/requests\/(\d+)\/review$/.exec(route)
    if (requestReviewRoute) return plugins.reviewRequest(client, integer(+requestReviewRoute[1]), body)
    if (route === 'GET enve/plugins') return plugins.list(client)
    if (route === 'GET enve/requests') return plugins.requests(client)
    if (route === 'GET enve/acquisition') return fulfillment ? fulfillment.directory(client) : { enabled: false }
    if (route === 'POST enve/acquisition/search' && fulfillment) return fulfillment.search(client, body)
    if (route === 'POST enve/acquisition/requests' && fulfillment) return fulfillment.submit(client, body)
    const cancelRequest = /^POST enve\/acquisition\/requests\/([a-f0-9-]+)\/cancel$/.exec(route)
    if (cancelRequest && fulfillment) return fulfillment.cancel(client, cancelRequest[1])
    const requestRoute = /^POST enve\/requests\/([a-z0-9-]+)\/(search|submit)$/.exec(route)
    if (requestRoute) {
      const [, key, action] = requestRoute
      if (action === 'search') return plugins.searchRequests(client, key, body)
      check(Object.keys(body).length === 1 && Object.hasOwn(body, 'id'), 400, 'Choose a request result')
      return plugins.submitRequest(client, key, body.id)
    }
    const pluginBookRoute = /^POST books\/(\d+)\/metadata\/plugins\/(search|lookup)$/.exec(route)
    if (pluginBookRoute) {
      const book = await books.detail(client, integer(+pluginBookRoute[1]))
      if (pluginBookRoute[2] === 'lookup') return plugins.lookup(client, body.key, body.id)
      const query = typeof body.query === 'string' ? body.query.trim() : book.title
      return plugins.search(client, body.key, {
        query, ...(query === book.title && { author: book.authors[0] }),
      })
    }
    if (route === 'GET enve/delivery') return deliverBooks(client, method, 'directory')
    const deliveryRoute = /^enve\/delivery\/(providers|recipients|send)(?:\/(\d+))?$/.exec(path)
    if (deliveryRoute) {
      const result = await deliverBooks(client, method, deliveryRoute[1], deliveryRoute[2], body,
        () => check(signedIn(req).user === client.user, 401))
      if (deliveryRoute[1] === 'send') res.statusCode = 202
      return result
    }
    if (route === 'GET enve/tasks') return manageTasks(client, method)
    const taskRoute = /^(POST|PATCH) enve\/tasks\/([a-z-]+|bookdrop-scan-\d+)$/.exec(route)
    if (taskRoute) return manageTasks(client, method, taskRoute[2], body)
    if (route === 'GET enve/reading-statistics' || route === 'GET enve/activity-insights') {
      const result = await stats.overview(client, query, route === 'GET enve/activity-insights')
      check(signedIn(req).sessionId === client.sessionId, 401)
      return result
    }
    if (method === 'GET' && /^user-statistics\/[a-z-]+$/.test(path)) {
      const measurement = path.split('/')[1]
      if (['summary', 'progress-funnel', 'completion-latency', 'genre-reading-time'].includes(measurement)) {
        const result = await advancedStats.read(client, measurement, query)
        if (measurement === 'summary') return { ...result, meanProgressPercent: result.meanProgressPercent ?? 0 }
        if (measurement === 'progress-funnel') {
          const { previous, ...current } = result
          return { days: Number(query.get('days') ?? 30), current, previous: previous ?? null }
        }
        if (measurement === 'genre-reading-time') return result.genres
        const days = (seconds) => seconds == null ? null : seconds / 86400
        return {
          totalCompletions: result.finishEvents,
          medianDays: days(result.medianSeconds),
          percentile90Days: days(result.p90Seconds),
          buckets: result.histogram.map(({ minDays, maxDays, count }) => ({
            label: maxDays == null ? minDays + '+ days' : minDays + '–' + maxDays + ' days',
            count,
          })),
        }
      }
      const result = await stats.read(client, measurement, query)
      if (measurement === 'daily-reading' || measurement === 'reading-heatmap')
        return result.days.map(({ date, ...value }) => ({ day: date, ...value }))
      if (measurement === 'peak-hours') return result.hours
      if (measurement === 'favorite-days') return result.days
      return result
    }
    if (route === 'GET enve/notebook') return accountData.list(client, true, +(query.get('offset') ?? 0))
    if (route === 'GET enve/queue') return accountData.list(client, false)
    if (/^enve\/queue\/\d+(?:\/order)?$/.test(path)) {
      await accountData.move(client, integer(+path.split('/')[2]), path.endsWith('/order'), body, method)
      updates.publish(client.user, 'queue')
      return
    }
    if (/^books\/\d+\/personal-note$/.test(path))
      return accountData.note(client, integer(+path.split('/')[1]), method, body)
    const privateJournal = /^books\/(\d+)\/journal(?:\/([\w-]+)(?:\/(restore))?)?$/.exec(path)
    if (privateJournal)
      return entries.handle(client, +privateJournal[1], method, privateJournal.slice(2).filter(Boolean), query, body)
    if (route === 'GET libraries')
      return (await client.get('libraries')).map(({ id, name }) => ({
        id,
        name,
        folders: [],
        allowedFormats: [],
      }))
    const playlist = /^collections\/(\d+)\/playlist$/.exec(path)
    if (playlist) {
      check(playlists && client.ingest, 404)
      const id = integer(+playlist[1])
      res.setHeader('Cache-Control', 'no-store')
      if (method === 'GET') return playlists.page(client.user, id, +(query.get('page') ?? 0))
      check(method === 'PUT', 405)
      const result = playlists.change(client.user, id, body)
      updates.publish(client.user, 'book')
      return result
    }
    if (route === 'GET collections') {
      const ids = query.has('bookIds') ? query.get('bookIds').split(',').map((id) => integer(+id)) : undefined
      const rows = await shelves.list(client, ids)
      return ids ? rows.filter((row) => row.memberCount === new Set(ids).size) : rows
    }
    if (route === 'POST collections') {
      const result = await shelves.create(client, body)
      res.statusCode = 201
      return result
    }
    const shelfRoute = /^collections\/(\d+)(?:\/(books)(?:\/(query|\d+))?)?$/.exec(path)
    if (shelfRoute) {
      const id = integer(+shelfRoute[1])
      const [, , booksPath, action] = shelfRoute
      if (!booksPath) {
        if (method === 'GET') return shelves.detail(client, id)
        if (method === 'PATCH') return shelves.change(client, id, body)
        if (method === 'DELETE') return shelves.remove(client, id)
      } else if ((action === 'query' && method === 'POST') || (!action && method === 'GET')) {
        const collection = await shelves.detail(client, id)
        if (playlists && collection.isOwner && !collection.syncToKobo) collection.playlist = true
        const filters = method === 'POST' ? body : {
          query: query.get('q'), pagination: { page: +(query.get('page') ?? 0), size: +(query.get('size') ?? 100) },
        }
        const result = await editions.page(client, { ...filters, shelf: id })
        return { ...result, collection }
      } else if (action && action !== 'query' && ['PUT', 'DELETE'].includes(method)) {
        return shelves.membership(client, id, [integer(+action)], method === 'PUT' ? 'POST' : 'DELETE')
      }
      check(false, 405)
    }
    if (route === 'GET books/issues') {
      check(native, 404)
      res.setHeader('Cache-Control', 'no-store')
      const account = keyClient ? await keyClient.get('users/me') : native.account(client.user)
      check(account, 401)
      return native.issues(account, query, keyClient ? null : client.user)
    }
    if (route === 'GET books/series' || route === 'GET books/series/volumes' || route === 'POST books/series/assign') {
      const detail = path.endsWith('/volumes')
      if (!native) {
        check(method === 'GET', 404)
        return seriesBrowser(books, client, query, detail, () => res.destroyed)
      }
      res.setHeader('Cache-Control', 'no-store')
      const account = keyClient ? await keyClient.get('users/me') : native.account(client.user)
      check(account, 401)
      if (method === 'POST') return native.series.assign(account, query, body)
      return native.series.browse(account, query, detail)
    }
    const facetRoute = /^GET books\/facets\/([a-z]+)$/.exec(route)
    if (route === 'GET books/tags' || facetRoute) {
      const shelf = query.has('collection') ? integer(Number(query.get('collection'))) : undefined
      if (shelf) await shelves.detail(client, shelf)
      return books.values(
        client,
        facetRoute?.[1] ?? 'tag',
        {
          query: query.get('q'),
          search: query.get('search'),
          ...(query.has('seriesLabel') && { seriesGroup: {
            label: query.get('seriesLabel'),
            ...(query.has('seriesLibrary') && { libraryId: Number(query.get('seriesLibrary')) }),
          } }),
          ...(query.has('contributor') && { contributor: {
            id: query.get('contributor'),
            ...(query.has('creditRole') && { role: query.get('creditRole') }),
            ...(query.has('creditLibrary') && { libraryId: Number(query.get('creditLibrary')) }),
          } }),
          facets: Object.fromEntries(catalogFields.filter(key => query.has(key)).map(key => [key, query.get(key)])),
          tags: query.getAll('tags'),
          ...facetConstraints(query),
          format: query.get('format'),
          page: Number(query.get('page') ?? 0),
          shelf,
        },
        query.has('library') ? integer(Number(query.get('library'))) : undefined,
      )
    }
    if (route === 'GET smart-scopes') return smart.list(client)
    if (route === 'POST smart-scopes') return smart.create(client, body)
    const smartPath = /^smart-scopes\/(\d+)(\/books\/query)?$/.exec(path)
    if (smartPath) {
      const id = Number(smartPath[1])
      if (smartPath[2]) {
        if (method === 'POST') return smart.page(client, id, body)
      } else {
        if (method === 'GET') return smart.get(client, id)
        if (method === 'PATCH') return smart.edit(client, id, body)
        if (method === 'DELETE') return smart.remove(client, id)
      }
    }
    if (route === 'POST books/query') return editions.page(client, body)
    const customFieldRoute = /^books\/(\d+)\/custom-fields$/.exec(path)
    if (customFieldRoute) return editions.metadataFields(client, integer(+customFieldRoute[1]), method, body)
    const editionRoute = /^books\/(\d+)\/editions(\/search)?$/.exec(path)
    if (editionRoute) {
      const id = integer(+editionRoute[1])
      if (editionRoute[2]) {
        check(method === 'POST', 405)
        return editions.search(client, id, body)
      }
      if (method === 'GET') return editions.detail(client, id)
      check(method === 'PUT', 405)
      const result = await editions.change(client, id, body)
      updates.publish(client.user, 'book')
      return result
    }
    if (route === 'GET search' || route === 'GET books/search') {
      const q = query.get('q')?.trim() ?? ''
      const size = integer(+(query.get('limit') ?? 20), 1, 100)
      const { items, total } = await books.page(client, { query: q, pagination: { size } })
      if (path === 'books/search') return items
      return {
        books: {
          total,
          items: items.map((item) => {
            const tag = item.tags.find((t) => t.toLowerCase() === q.toLowerCase())
            return tag ? { item, matchedField: 'tag', matchedText: tag } : { item }
          }),
        },
      }
    }
    if (route === 'GET enve/hearth') {
      const [currentlyReading, agenda] = await Promise.all([reader.recent(client), club.agenda(client)])
      const widget = yearly.widget(client.user, new Date().getUTCFullYear())
      return { currentlyReading, agenda, readingGoal: widget }
    }
    if (route === 'POST enve/positions') return reader.positions(client, body.bookIds)
    if (route === 'GET reading-progress') return reader.list(client, query)
    if (route === 'PUT reading-progress') return saveReading(client, body.writes)
    if (/^DELETE reading-progress\/\d+$/.test(route)) {
      await reader.reset(client, +path.split('/')[1])
      updates.publish(client.user, 'reading')
      return
    }
    const readingList = /^GET clubs\/(\d+)\/reading-list$/.exec(route)
    if (readingList || listImport) {
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      res.setHeader('Cache-Control', 'no-store')
      const result = await lists(client, readingList ? integer(+readingList[1]) : null, body, path.endsWith('/apply'),
        controller.signal, () => check(signedIn(req).user === client.user, 401))
      if (listImport && path.endsWith('/apply')) updates.publish(client.user, 'clubs')
      return result
    }
    if (/^clubs(?:\/[^/]+){0,4}$/.test(path)) {
      const parts = path.split('/').slice(1)
      if (method === 'GET') return club.browse(client, parts, query)
      if (method === 'POST' && parts.length <= 2) {
        const result = await club.change(client, parts, body)
        updates.publish(client.user, 'clubs')
        return result
      }
    }
    const speechRoute = /^books\/(\d+)\/files\/(\d+)\/speech(?:\/(passages|audio))?$/.exec(path)
    if (speechRoute)
      return speech(req, res, client, method, +speechRoute[1], +speechRoute[2], speechRoute[3], body)
    const epubRoute = /^books\/(\d+)\/files\/(\d+)\/epub(?:\/([a-f0-9]{64})\/(.+))?$/.exec(path)
    if (method === 'GET' && epubRoute)
      return epub(req, res, client, books, +epubRoute[1], +epubRoute[2], epubRoute[3], epubRoute[4])
    const pages = /^books\/(\d+)\/files\/(\d+)\/pages(?:\/([a-f0-9]{64})\/(document|\d+))?$/.exec(path)
    if (method === 'GET' && pages)
      return pagedBook(req, res, client, books, +pages[1], +pages[2], pages[3], pages[4])
    const [, key, action, extra] = path.split('/')
    if (method === 'GET' && ['annotations', 'annotations/books', 'annotations/export'].includes(path))
      return highlights.list(client, query, path, res)
    if (/^GET annotations\/\d+$/.test(route)) return highlights.get(client, integer(+key))
    if (/^GET annotations\/\d+\/sync$/.test(route)) return syncHighlight(client, integer(+key))
    if (/^POST annotations\/\d+\/sync\/retry$/.test(route)) {
      check(body?.expectedUpdatedAt && body?.retryToken)
      return syncHighlight(client, integer(+key), body)
    }
    if (/^GET annotations\/\d+\/passages$/.test(route))
      return highlights.passages(client, integer(+key), query.get('cursor'))
    if (/^POST annotations\/\d+\/reattach$/.test(route)) {
      check(body?.expectedUpdatedAt)
      const updated = await highlights.passages(client, integer(+key), null, body)
      updates.publish(client.user, 'book')
      return updated
    }
    if (route === 'POST annotations/bulk') return highlights.mutate(client, body)
    if (/^POST annotations\/\d+\/restore$/.test(route) || /^DELETE annotations\/\d+$/.test(route))
      return highlights.mutate(client, { ids: [integer(+key)], action: method === 'POST' ? 'restore' : 'purge' }, true)
    if (/^POST books\/files\/\d+\/sessions$/.test(route)) {
      await events.log(client, +action, body)
      updates.publish(client.user, 'activity')
      return
    }
    if (/^GET books\/\d+\/sessions$/.test(route)) return events.history(client, +key, query)
    if (/^POST libraries\/\d+\/books$/.test(route)) return editions.page(client, body, integer(+key))
    if (/^GET books\/\d+\/cover$/.test(route)) {
      const root = 'media/book/' + key + '/'
      const audio = query.get('kind') === 'audio'
      res.setHeader('Cache-Control', 'private, no-cache')
      return stream(req, res, client, root + (audio ? 'audiobook-cover' : 'cover'), undefined, {
        fallback: root + (audio ? 'cover' : 'audiobook-cover'),
      })
    }
    if (/^GET books\/(?:files\/\d+\/download|\d+\/files\/\d+\/content)$/.test(route)) {
      const [{ file, book }] = await books.byFiles(client, [+(key === 'files' ? action : extra)], { download: true })
      check(key === 'files' || book.id === +key, 404)
      check(
        book.files.filter((f) => f.kind === file.kind).length === 1 && !file.folder,
        409,
        'Select an individual track',
      )
      const account = await client.get('users/me')
      check(
        account.id === client.user && (account.permissions?.admin || account.permissions?.canDownload),
        403,
        'Download permission required',
      )
      const from =
        file.kind === 'AUDIOBOOK' ? 'audiobooks/' + book.id + '/stream' : 'books/' + book.id + '/content'
      if (query.has('original')) {
        check(query.get('original') === 'true' && query.getAll('original').length === 1, 400)
        check(native && file.sourceFormat && file.sourceFilename, 404, 'No original ebook is available')
        return stream(req, res, client, from + '?original=true', file.sourceFilename)
      }
      return stream(req, res, client, from + '?bookType=' + encodeURIComponent(file.kind), file.filename)
    }
    if (/^(?:books\/\d+\/(?:annotations|bookmarks)|audiobooks\/\d+\/bookmarks)(?:\/[\w-]+)?$/.test(path))
      return mark(
        client,
        await books.detail(client, +key),
        path.startsWith('audio') ? 'audio' : action,
        extra,
        method,
        query,
        body,
        /^Bearer /i.test(req.headers.authorization ?? '') ? 'enve' : 'web',
      )
    if (/^PATCH books\/\d+\/(?:status|personal-rating)$/.test(route)) {
      const book = await books.detail(client, +key)
      if (action === 'status') progressSync.setStatus(client.user, book, body.status)
      else bookStates.setRating(client.user, book.id, body.rating)
      updates.publish(client.user, 'book')
      return
    }
    if (/^GET books\/\d+\/(?:comic|book)-credits$/.test(route)) {
      check(native, 404)
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      return client.get(path, controller.signal)
    }
    if (/^GET books\/\d+$/.test(route)) {
      const book = await books.detail(client, +key)
      const result = { ...book, authors: book.authors.map((name) => ({ name })) }
      if (book.files.some((f) => f.kind === 'AUDIOBOOK')) {
        try {
          const media = await player.manifest(client, book)
          if (native && !keyClient) {
            const permissions = native.account(client.user)?.permissions
            const region = native.policies.chapterRegion(book.libraryId)
            if (region && permissions?.canEditMetadata && !permissions.demoUser)
              result.chapterLookup = { region, asin: book.audibleId ?? '' }
          }
          result.audioMetadata = {
            durationSeconds: media.totalDurationMs / 1000,
            chapters: media.chapters,
            narrators: book.narrators.map((name) => ({ name })),
          }
        } catch (error) {
          if (![404, 422].includes(error.status)) throw error
        }
      }
      return result
    }
    if (/^POST audiobooks\/\d+\/chapters\/lookup$/.test(route)) {
      check(native, 404)
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      res.setHeader('Cache-Control', 'private, no-store')
      return native.findChapters(client.user, integer(+key), body, controller.signal,
        () => check(signedIn(req).sessionId === client.sessionId, 401),
        async () => player.manifest(client, await books.detail(client, +key)))
    }
    if (/^PUT audiobooks\/\d+\/chapters$/.test(route)) {
      const book = await books.detail(client, +key)
      return player.editChapters(client, book, body)
    }
    const exportRoute = /^audiobooks\/(\d+)\/export-m4b(?:\/([a-f0-9-]{36})(\/download)?)?$/.exec(path)
    if (exportRoute) {
      const jobs = await exportJobs
      check(jobs, 404)
      const [, bookId, jobId, download] = exportRoute
      check(jobId ? (download ? req.method === 'GET' : method === 'GET' || method === 'DELETE') : method === 'POST', 405)
      const account = await client.get('users/me')
      check(account.id === client.user && mayExportAudio(account), 403, 'Download permission required')
      const book = await books.detail(client, +bookId)
      const media = await player.manifest(client, book)
      if (!jobId) {
        const job = await jobs.start(client, book, media)
        res.statusCode = 202
        return job
      }
      if (method === 'DELETE') {
        await jobs.cancel(client, book, media, jobId)
        return
      }
      if (!download) return jobs.status(client, book, media, jobId)
      const file = await jobs.take(client, book, media, jobId)
      res.setHeader('Content-Type', 'audio/mp4')
      res.setHeader('Content-Length', file.size)
      res.setHeader('Content-Disposition', attachment(file.filename))
      await pipeline(file.stream, res)
      return
    }
    const adaptive = /^audiobooks\/\d+\/hls\/([a-f0-9]{64})\/(master\.m3u8|[1-9]\d{0,2}\/(?:index\.m3u8|\d{1,5}\.ts))$/.exec(path)
    if (adaptive) {
      check(segments && method === 'GET', 404)
      const load = async current => {
        const media = await player.manifest(current, await books.detail(current, +key))
        check(media.revision === adaptive[1], 409, 'Reload the audiobook manifest')
        return media
      }
      const media = await load(client)
      validateHls(media)
      return serveAdaptive(req, res, client, segments, +key, media, adaptive[2], async () => {
        const current = signedIn(req)
        check(current.sessionId === client.sessionId, 401)
        await load(current)
      })
    }
    const compatibleRoute = /^audiobooks\/\d+\/assets\/[\w-]+\/compatible(\/content|\/window)?$/.exec(path)
    if (compatibleRoute) {
      check(compatibility, 404)
      const part = compatibleRoute[1]
      check(part === '/window' ? method === 'POST' : method === 'GET' || (!part && method === 'POST'), 405)
      const book = await books.detail(client, +key)
      const media = await player.manifest(client, book)
      const asset = media.assets.find((item) => item.assetId === extra)
      check(asset, 404)
      if (part === '/window') {
        check(Object.keys(body).length === 1)
        const result = await compatibility.playbackWindow(book.id, asset, body.startMs)
        if (result.state === 'ready' || res.destroyed) return
        if (result.state === 'preparing') {
          res.statusCode = 202
          return result
        }
        const current = signedIn(req)
        check(current.sessionId === client.sessionId, 401)
        const latest = await player.manifest(current, await books.detail(current, book.id))
        check(latest.revision === media.revision, 409, 'The audio files changed')
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
        res.setHeader('Content-Type', 'audio/mpeg')
        res.setHeader('Content-Length', result.data.length)
        res.end(result.data)
        return
      }
      if (part === '/content') {
        await compatibility.serve(req, res, book.id, asset)
        return
      }
      const result = compatibility.status(client, book.id, asset, method === 'POST')
      if (result.state === 'preparing') res.statusCode = 202
      return result
    }
    if (/^audiobooks\/\d+\/(?:manifest|playback-state|assets\/[\w-]+\/content)$/.test(path)) {
      const book = await books.detail(client, +key)
      const media = await player.manifest(client, book)
      if (action === 'manifest' && method === 'GET')
        return segments && !keyClient ? adaptiveManifest(book, media) : media
      if (action === 'assets' && method === 'GET') {
        const asset = media.assets.find((a) => a.assetId === extra)
        check(asset, 404)
        const track = asset.trackIndex == null ? '' : '&trackIndex=' + asset.trackIndex
        return stream(req, res, client, 'audiobooks/' + key + '/stream?bookType=AUDIOBOOK' + track)
      }
      if (action === 'playback-state' && method === 'GET') {
        const state = player.read(client.user, book)
        if (state?.manifestRevision === media.revision) {
          if (!state.resetAt) return state
          res.setHeader('X-Enve-Playback-Reset-At', state.resetAt)
        }
        return
      }
      if (action === 'playback-state' && method === 'DELETE') {
        player.reset(client.user, book, media)
        updates.publish(client.user, 'listening')
        return
      }
      if (action === 'playback-state' && method === 'PUT') {
        const saved = player.save(client.user, book, media, body)
        if (saved.errorCode) res.statusCode = 409
        else updates.publish(client.user, 'listening')
        return saved
      }
    }
    check(false, 404, 'Route unavailable')
  }

  const timeouts = native ? { requestTimeout: 2 * 60 * 60 * 1000, headersTimeout: 60000 } : {}
  const server = createServer(timeouts, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Content-Type', 'application/json')
    const audit = {}
    try {
      const result = await handle(req, res, audit)
      audit.finish?.(res.statusCode < 400, result?.id)
      audit.finish = undefined
      if (res.headersSent || res.writableEnded) return
      if (result === undefined) res.writeHead(204)
      res.end(JSON.stringify(result))
    } catch (error) {
      audit.finish?.(false)
      if (res.headersSent || res.destroyed) return res.destroy()
      const expected = error instanceof HTTPError
      if (!expected) console.error('Request failed', error.name, error.code ?? '')
      res.writeHead(expected ? error.status : 500)
      res.end(JSON.stringify({ message: expected ? error.message : 'Request failed', ...(expected && error.code && { code: error.code }) }))
    }
  })
  if (native) server.setTimeout(120000)
  let migrationClosed, backupsClosed, podcastClosed, compatibilityClosed, scansClosed, metadataClosed, sidecarsClosed, tasksClosed, inboxClosed
  function closeJobs() {
    updates.close()
    migrationClosed = Promise.allSettled([native?.migration?.close(), historySource?.close()])
    backupsClosed = native?.backups.close()
    tasksClosed = native?.tasks.close()
    inboxClosed = native?.inbox?.close()
    scansClosed = native?.scans.close()
    metadataClosed = native?.jobs.close()
    sidecarsClosed = native?.sidecars.close()
    podcastClosed = podcast.close?.()
    compatibilityClosed = compatibility && Promise.all([compatibility.close(), segments?.close()])
    compatibilityClosed?.catch(() => {})
    exportJobs?.then((jobs) => jobs?.close()).catch((error) => {
      console.error('Could not close audiobook exports', error.code ?? error.name)
    })
  }
  shutdownSignal?.addEventListener('abort', closeJobs, { once: true })
  server.once('listening', () => {
    native?.sidecars.wake()
    native?.backups.listen()
    native?.jobs.listen()
    native?.scans.listen()
    native?.tasks.listen()
    fileUploads?.albums?.start()
    fulfillment?.start()
    podcast.start?.()
  })
  server.once('close', () => {
    shutdownSignal?.removeEventListener('abort', closeJobs)
    if (!shutdownSignal?.aborted) closeJobs()
    const closing = [migrationClosed, backupsClosed, podcastClosed, compatibilityClosed, scansClosed, metadataClosed, sidecarsClosed, tasksClosed, inboxClosed, fileUploads?.albums?.close(), fulfillment?.close()].filter(Boolean)
    if (!closing.length) db.close()
    else Promise.allSettled(closing).then((results) => {
      for (const result of results) if (result.status === 'rejected') console.error('Could not close background job')
      db.close()
    })
  })
  server.ready = initialize ?? Promise.resolve()
  return server
}

if (import.meta.main) {
  process.umask(0o077)
  const folder = process.env.DATA_DIR || './data'
  mkdirSync(folder, { recursive: true })
  const encoderAvailable = ['ffmpeg', 'ffprobe'].every((tool) =>
    spawnSync(tool, ['-version'], { stdio: 'ignore', timeout: 5000 }).status === 0,
  )
  const shutdown = new AbortController()
  let acquisitionConfig
  if (process.env.ENVE_ACQUISITION_CONFIG) {
    try {
      const content = readFileSync(process.env.ENVE_ACQUISITION_CONFIG)
      if (content.length > 65536) throw new Error()
      acquisitionConfig = JSON.parse(content)
      if (!acquisitionConfig) throw new Error()
    } catch {
      throw new Error('Unable to read the Enve acquisition configuration file')
    }
  }
  const server = library({
    upstream: process.env.GRIMMORY_URL,
    database: folder + (process.env.GRIMMORY_URL ? '/library.sqlite' : '/library-native.sqlite'),
    localOptions: {
      googleBooksKey: !process.env.GRIMMORY_URL && process.env.ENVE_GOOGLE_BOOKS_KEY_FILE
        ? readFileSync(process.env.ENVE_GOOGLE_BOOKS_KEY_FILE, 'utf8').trim() : undefined,
      oidc: !process.env.GRIMMORY_URL && (process.env.ENVE_OIDC_ISSUER || process.env.ENVE_OIDC_CLIENT_ID || process.env.ENVE_OIDC_CLIENT_SECRET_FILE)
        ? { issuer: process.env.ENVE_OIDC_ISSUER, clientId: process.env.ENVE_OIDC_CLIENT_ID,
            secret: process.env.ENVE_OIDC_CLIENT_SECRET_FILE
              ? readFileSync(process.env.ENVE_OIDC_CLIENT_SECRET_FILE, 'utf8').trim() : undefined }
        : undefined,
      siloClients: process.env.ENVE_SILO_CLIENTS === '1',
      absClients: process.env.ENVE_ABS_CLIENTS === '1',
      backupDirectory: process.env.ENVE_BACKUP_DIR,
      filingDirectory: process.env.ENVE_FILING_DIR,
      mediaRoots: JSON.parse(process.env.ENVE_MEDIA_ROOTS || '[]'),
      folders: JSON.parse(process.env.ENVE_LIBRARY_FOLDERS || '[]'),
      scanMinutes: Number(process.env.ENVE_SCAN_MINUTES || 0),
      bookdropFolder: process.env.ENVE_BOOKDROP_FOLDER,
      bookdropFolders: JSON.parse(process.env.ENVE_BOOKDROP_FOLDERS || '[]'),
      setupDirectory: folder,
      username: process.env.ENVE_ADMIN_USERNAME || undefined,
      password: process.env.ENVE_ADMIN_PASSWORD_FILE
        ? readFileSync(process.env.ENVE_ADMIN_PASSWORD_FILE, 'utf8').replace(/\r?\n$/, '') : process.env.ENVE_ADMIN_PASSWORD || undefined,
    },
    origin: process.env.PUBLIC_ORIGIN,
    podcastOrigins: process.env.ENVE_PODCAST_ORIGINS,
    audiobookshelfUrl: process.env.ENVE_AUDIOBOOKSHELF_URL,
    grimmoryImportUrl: process.env.ENVE_GRIMMORY_IMPORT_URL,
    libraryImportUrl: process.env.ENVE_LIBRARY_IMPORT_URL,
    authorizationEndpoint: process.env.ENVE_OIDC_AUTHORIZATION_ENDPOINT,
    exportDirectory: encoderAvailable ? folder + '/audio-exports' : undefined,
    compatibleAudioDirectory: encoderAvailable ? folder + '/compatible-audio' : undefined,
    coverEncoder: encoderAvailable ? 'ffmpeg' : undefined,
    uploadDirectory: folder,
    shutdownSignal: shutdown.signal,
    pluginOptions: { origins: process.env.ENVE_PLUGIN_ORIGINS, secret: process.env.ENVE_PLUGIN_SECRET },
    acquisitionConfig,
  })
  await server.ready
  server.listen({ port: Number(process.env.PORT || 8090), host: process.env.HOST || '127.0.0.1', signal: shutdown.signal })
  for (const event of ['SIGINT', 'SIGTERM']) process.once(event, () => shutdown.abort())
}
