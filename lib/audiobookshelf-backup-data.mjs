import { DatabaseSync } from 'node:sqlite'
import { check } from './common.mjs'
import { sessionFilter, playlistDocument, collectBy, selectBatch, maxSourceBooks, maxBooks, maxCoverBooks, maxMarks, maxSessions, portableAudiobookshelf, sourceList, sourceText } from './audiobookshelf-source.mjs'

const maxPlaylistEntries = 5000
const maxPlaylistOccurrences = 20000
const storedCover = /(?:^|\/)items\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/(cover\.(?:jpe?g|png|webp))$/i

function onDiskBackup(db, { username, libraryName, coverQuery, batch, playlistName, sessionWindow, activityOnly = false }) {
  const tables = new Set(db.prepare('PRAGMA table_list').all()
    .filter(row => row.schema === 'main' && row.type === 'table').map(row => row.name))
  check(['books', 'libraryItems', 'libraries', 'bookAuthors', 'authors', 'bookSeries', 'series'].every(table => tables.has(table)),
    400, 'This Audiobookshelf backup schema is unsupported')
  const sourceLibrary = libraryName ? db.prepare("SELECT id FROM libraries WHERE name=? AND mediaType='book' LIMIT 2").all(libraryName) : []
  if (libraryName) check(sourceLibrary.length === 1, 404, 'Choose the exact name of one Audiobookshelf book library')
  const selectedId = sourceLibrary[0]?.id ?? null
  const includeCovers = coverQuery !== undefined
  check(!activityOnly || (username && !includeCovers), 400, 'Choose one Audiobookshelf account without covers to import activity only')
  const inWindow = sessionFilter(sessionWindow, username && !includeCovers && !playlistName)
  const skipSessions = sessionWindow === 'none'
  const missingSessions = Boolean(username && !skipSessions && !tables.has('playbackSessions'))
  if (inWindow && !skipSessions) db.function('enve_session_matches', { deterministic: true, directOnly: true },
    createdAt => Number(inWindow(createdAt)))
  const dateFilter = inWindow ? ' AND enve_session_matches(s.createdAt)' : ''
  let user
  if (username) {
    check(tables.has('users') && (playlistName || tables.has('mediaProgresses')), 400, 'This backup has no supported Audiobookshelf account data')
    const users = db.prepare(`SELECT id${playlistName ? '' : ',bookmarks'} FROM users WHERE username=? LIMIT 2`).all(username)
    check(users.length === 1, 404, 'Choose an Audiobookshelf username in the backup')
    user = users[0]
  }
  let playlistTotal
  let playlistItems
  if (playlistName) {
    check(tables.has('playlists') && tables.has('playlistMediaItems'), 404, 'No playlists in this backup')
    const groups = db.prepare(`SELECT p.id,p.libraryId FROM playlists p JOIN libraries l ON l.id=p.libraryId
      WHERE p.userId=? AND trim(p.name)=? COLLATE BINARY AND l.mediaType='book'
      AND (? IS NULL OR p.libraryId=?) LIMIT 2`).all(user.id, playlistName, selectedId, selectedId)
    check(groups.length, 404, 'No matching playlist')
    check(groups.length === 1, 409, 'Choose a library or give the playlist a unique name')
    const group = groups[0]
    playlistTotal = db.prepare('SELECT count(*) AS total FROM playlistMediaItems WHERE playlistId=?').get(group.id).total
    playlistItems = db.prepare(`SELECT li.id FROM playlistMediaItems pmi
      JOIN libraryItems li ON li.mediaId=pmi.mediaItemId AND li.mediaType='book' AND li.libraryId=?
      WHERE pmi.playlistId=? AND pmi.mediaItemType='book'
      ORDER BY pmi."order",pmi.id LIMIT ?`).all(group.libraryId, group.id, maxPlaylistEntries + 1).map(row => row.id)
    check(playlistItems.length <= maxPlaylistEntries, 413, 'Choose a playlist with up to 5,000 entries')
  }
  const coverColumn = includeCovers && db.prepare('PRAGMA table_info(books)').all().some(row => row.name === 'coverPath')
  const rowLimit = includeCovers ? maxCoverBooks : maxBooks
  db.function('enve_title_matches', { deterministic: true, directOnly: true },
    title => !coverQuery || sourceText(title, 400).toLowerCase().includes(coverQuery) ? 1 : 0)
  const activity = activityOnly ? `AND (b.id IN (SELECT p.mediaItemId FROM mediaProgresses p WHERE p.userId=$user
      AND p.mediaItemType='book' AND (p.isFinished=1 OR p.currentTime>0 OR p.ebookProgress>0))
    OR li.id IN (SELECT value FROM json_each($marked))
    ${missingSessions || skipSessions ? '' : `OR b.id IN (SELECT s.mediaItemId FROM playbackSessions s WHERE s.userId=$user
      AND s.mediaItemType='book' AND s.timeListening>0${dateFilter})`})` : ''
  const userMarks = user ? sourceList(user.bookmarks) : []
  const marked = activityOnly && [...new Set(userMarks.map(mark => mark?.libraryItemId)
    .filter(id => typeof id === 'string'))]
  const selection = `FROM libraryItems li JOIN books b ON b.id=li.mediaId JOIN libraries l ON l.id=li.libraryId
    WHERE li.mediaType='book' AND l.mediaType='book' AND ($library IS NULL OR l.id=$library) AND enve_title_matches(b.title)
    ${activity}`
  const args = { $library: selectedId, ...(activityOnly && { $user: user.id, $marked: JSON.stringify(marked) }) }
  let selected
  if (batch) {
    const matches = db.prepare(`SELECT substr(li.id,1,151) id ${selection} LIMIT $limit`)
      .all({ ...args, $limit: maxSourceBooks + 1 })
    selected = selectBatch(batch, matches.map(row => row.id), sessionWindow)
  }
  const picked = selected?.ids ?? (playlistItems && [...new Set(playlistItems)])
  const rows = db.prepare(`
    SELECT b.id, li.id AS itemId, b.title, b.subtitle, b.description, b.publisher, b.publishedDate, b.publishedYear,
      b.language,b.isbn,b.asin,b.tags,b.genres,b.narrators,b.audioFiles,b.ebookFile,
      ${coverColumn ? 'b.coverPath' : 'NULL AS coverPath'}
    ${selection} ${picked ? 'AND li.id IN (SELECT value FROM json_each($picked))' : ''}
    ORDER BY li.id LIMIT $limit`).all({ ...args, $limit: rowLimit + 1,
    ...(picked && { $picked: JSON.stringify(picked) }) })
  if (picked) check(rows.length === picked.length, 409, 'The selected books could not be matched')
  check(rows.length > 0, 404, activityOnly ?
    'This account has no book activity in the selected library' : 'This backup contains no books in the selected library')
  check(rows.length <= rowLimit, 413, includeCovers ?
    'Narrow the title filter to up to 50 Audiobookshelf books' : 'Choose an Audiobookshelf library with up to 5,000 books')

  const ids = JSON.stringify([...new Set(rows.map(row => row.id))])
  const authors = collectBy(db.prepare(`
    SELECT ba.bookId, a.name FROM json_each(?) pick JOIN bookAuthors ba ON ba.bookId=pick.value JOIN authors a ON a.id=ba.authorId
    ORDER BY ba.bookId,ba.createdAt,ba.id LIMIT 400001`).all(ids), 'bookId')
  const series = collectBy(db.prepare(`
    SELECT bs.bookId, bs.sequence, s.name FROM json_each(?) pick JOIN bookSeries bs ON bs.bookId=pick.value JOIN series s ON s.id=bs.seriesId
    ORDER BY bs.bookId,bs.createdAt,bs.id LIMIT 50001`).all(ids), 'bookId')
  if (playlistItems) return playlistDocument({ rows, authors, series }, libraryName, playlistName, playlistItems, playlistTotal)
  const memberships = new Map()
  let listCount = 0
  function addLists(groups, members, ordered) {
    check(groups.length <= 200, 413, 'Choose a source library with up to 200 collections and playlists')
    const labels = new Map()
    for (const { id, name } of groups) {
      const label = sourceText(name, 100)
      if (label) labels.set(id, { id: ++listCount, name: label })
    }
    check(listCount <= 200, 413, 'Choose a source library with up to 200 collections and playlists')
    check(members.length <= maxBooks * 100, 413, 'Choose a source library with up to 100 lists per book')
    const counts = new Map()
    const entries = new Map()
    for (const { bookId, listId } of members) {
      const label = labels.get(listId)
      if (!label) continue
      const position = (counts.get(listId) ?? 0) + 1
      if (ordered) check(position <= maxPlaylistEntries, 413, 'Choose source playlists with up to 5,000 books each')
      counts.set(listId, position)
      const key = listId + '\0' + bookId
      if (entries.has(key)) {
        entries.get(key).positions.push(position)
        continue
      }
      if (!memberships.has(bookId)) memberships.set(bookId, [])
      const list = memberships.get(bookId)
      check(list.length < 100, 413, 'Choose a source library with up to 100 lists per book')
      const entry = ordered ? { ...label, positions: [position] } : label
      if (ordered) entries.set(key, entry)
      list.push(entry)
    }
  }
  if (tables.has('collections') && tables.has('collectionBooks')) {
    addLists(db.prepare(`
      SELECT id,name FROM collections c WHERE EXISTS (
        SELECT 1 FROM collectionBooks cb JOIN json_each(?) pick ON cb.bookId=pick.value WHERE cb.collectionId=c.id
      ) ORDER BY id LIMIT 201`).all(ids), db.prepare(`
      SELECT DISTINCT cb.bookId, cb.collectionId AS listId FROM json_each(?) pick
      JOIN collectionBooks cb ON cb.bookId=pick.value ORDER BY cb.bookId,cb.collectionId LIMIT ?`).all(ids, maxBooks * 100 + 1))
  }

  let progress = new Map()
  let bookmarks = new Map()
  let sessions = new Map()
  if (user) {
    if (tables.has('playlists') && tables.has('playlistMediaItems')) {
      const picks = `FROM json_each(?) pick JOIN libraryItems li ON li.id=pick.value AND li.mediaType='book'
        JOIN playlistMediaItems pmi ON pmi.mediaItemId=li.mediaId AND pmi.mediaItemType='book'
        JOIN playlists p ON p.id=pmi.playlistId AND p.userId=? AND p.libraryId=li.libraryId`
      const items = JSON.stringify(rows.map(row => row.itemId))
      const occurrences = db.prepare(`SELECT li.mediaId AS bookId, p.id AS listId ${picks}
        ORDER BY p.id,pmi."order",pmi.id LIMIT ?`).all(items, user.id, maxPlaylistOccurrences + 1)
      check(occurrences.length <= maxPlaylistOccurrences, 413, 'Choose source playlists with up to 20,000 books in total')
      addLists(db.prepare(`SELECT DISTINCT p.id,p.name ${picks} ORDER BY p.id LIMIT 201`).all(items, user.id), occurrences, true)
    }
    progress = collectBy(db.prepare(`
      SELECT p.mediaItemId, p.isFinished, p.ebookProgress, p.currentTime,p.finishedAt,p.updatedAt
      FROM json_each(?) pick JOIN mediaProgresses p ON p.mediaItemId=pick.value
      WHERE p.userId=? AND p.mediaItemType='book' ORDER BY p.updatedAt DESC LIMIT 20001`).all(ids, user.id), 'mediaItemId')
    const selectedItems = new Set(rows.map(row => row.itemId))
    const marks = userMarks.filter(mark => selectedItems.has(mark?.libraryItemId))
    check(marks.length <= maxMarks, 413, 'Choose a source library with up to 10,000 bookmarks')
    bookmarks = collectBy(marks, 'libraryItemId')
    if (!missingSessions && !skipSessions) {
      const records = db.prepare(`
        SELECT s.mediaItemId,s.timeListening,s.startTime,s.currentTime,s.duration,s.createdAt,s.updatedAt
        FROM json_each(?) pick JOIN playbackSessions s ON s.mediaItemId=pick.value
        WHERE s.userId=? AND s.mediaItemType='book' AND s.timeListening>0${dateFilter} ORDER BY s.createdAt,s.id LIMIT ?`
      ).all(ids, user.id, maxSessions + 1)
      check(records.length <= maxSessions, 413, 'Choose a source library with up to 20,000 listening sessions')
      sessions = collectBy(records, 'mediaItemId')
    }
  }

  const coverTargets = includeCovers ? new Map() : undefined
  const converted = portableAudiobookshelf({ rows, coverTargets, authors, series, memberships, username, libraryName,
    progress, bookmarks, sessions, missingSessions })
  if (sessionWindow) converted.source.sessionWindow = sessionWindow
  if (selected) converted.source.batch = selected.summary
  if (activityOnly) converted.source.activityOnly = true
  if (!includeCovers) return converted
  const coverCandidates = rows.flatMap(row => {
    const { itemId, coverPath } = row
    const stored = typeof coverPath === 'string' && storedCover.exec(coverPath.replaceAll('\\', '/'))
    if (!stored || stored[1] !== itemId) return []
    return [{ targets: coverTargets.get(row), entry: 'metadata-items/' + itemId + '/' + stored[2] }]
  })
  check(new Set(coverCandidates.map(candidate => candidate.entry)).size === coverCandidates.length,
    400, 'The backup contains duplicate cover references')
  return { ...converted, coverCandidates }
}

export function readAudiobookshelfBackup(path, selection) {
  let db
  try {
    db = new DatabaseSync(path, { readOnly: true, allowExtension: false, timeout: 2000 })
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;')
    return onDiskBackup(db, selection)
  } catch (error) {
    if (error.status) throw error
    check(false, 400, 'Could not read the Audiobookshelf backup database')
  } finally {
    db?.close()
  }
}
