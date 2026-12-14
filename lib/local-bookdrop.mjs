import { lstat, opendir, realpath } from 'node:fs/promises'
import { basename, dirname, extname, join, sep } from 'node:path'
import { check, digest, integer, transaction } from './common.mjs'
import { formats, unfinishedTrack } from './local-formats.mjs'
import { audioTagReader, openSource, stamp } from './local-scans.mjs'
import { inboxAudio, verifyEntries } from './inbox-audio.mjs'
import { checkTrackTotals } from './local-audio.mjs'
import { inspect } from './local-catalog.mjs'
import { excludedSource, ignoredDirectory, ignoredName } from './scan-exclusions.mjs'

const fields = ['title', 'authors', 'seriesName', 'seriesNumber', 'publisher', 'language', 'tags']

function queueFile(row) {
  const { album, totals, playlistSources, ...originalMetadata } = JSON.parse(row.metadata)
  return {
    id: row.id, fileName: album?.fileName ?? basename(row.path), fileSize: row.bytes, status: 'PENDING', originalMetadata,
    ...(row.groupId && { audioGroup: { id: row.groupId, name: row.groupName, count: row.groupCount } }),
    ...(album && { tracks: album.tracks.map(({ path, disc, track }) => ({ fileName: basename(path), disc, track })) }),
  }
}

export function mayUseInbox(account) {
  const permissions = account?.permissions
  return !!permissions && !permissions.demoUser && (permissions.admin ||
    (permissions.canAccessBookdrop && permissions.canUpload && account.assignedLibraries.length > 0))
}

export function localBookdrop(db, roots, accounts, uploads) {
  if (!roots.size) return null
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_inbox(
      id INTEGER PRIMARY KEY AUTOINCREMENT, root TEXT NOT NULL, path TEXT NOT NULL,
      stamp TEXT NOT NULL, bytes INTEGER NOT NULL, metadata TEXT NOT NULL, imported INTEGER NOT NULL DEFAULT 0,
      UNIQUE(root,path)
    );
    CREATE INDEX IF NOT EXISTS local_inbox_pending ON local_inbox(root,imported,id);
    CREATE TEMP TABLE inbox_scan(path TEXT PRIMARY KEY,stamp TEXT,bytes INTEGER,metadata TEXT);
    CREATE TEMP TABLE inbox_suggestions(
      root TEXT,groupId TEXT,name TEXT,count INTEGER,directories TEXT,PRIMARY KEY(root,groupId)
    );
    CREATE TEMP TABLE inbox_members(
      root TEXT,path TEXT,groupId TEXT,position INTEGER,disc INTEGER,PRIMARY KEY(root,path),
      FOREIGN KEY(root,groupId) REFERENCES inbox_suggestions(root,groupId) ON DELETE CASCADE
    );
    CREATE INDEX inbox_member_order ON inbox_members(root,groupId,position);
    CREATE TEMP TABLE inbox_held(root TEXT,path TEXT,PRIMARY KEY(root,path));
    CREATE TEMP VIEW pending_inbox AS SELECT * FROM local_inbox WHERE imported=0 AND NOT EXISTS
      (SELECT 1 FROM inbox_held h WHERE h.root=local_inbox.root AND h.path=local_inbox.path);
  `)
  const queues = new Map()
  const scoped = !roots.has(0)
  // Scans share one temporary staging table and run one at a time.
  let tail = Promise.resolve()
  function enqueue(scan) {
    const job = tail.then(scan)
    tail = job.catch(() => {})
    return job
  }

  for (const root of roots.values()) {
    if (root.id) check(db.prepare('SELECT 1 FROM local_libraries WHERE id=?').get(root.id), 500, 'Unknown BookDrop library')
    queues.set(root.id, inboxQueue(db, root, accounts, uploads, enqueue))
  }

  function allowed(account) {
    return mayUseInbox(account) && (!scoped || account.assignedLibraries.some(row => queues.has(row.id)))
  }

  function select(account, requested) {
    check(allowed(account), 403, 'BookDrop and upload access required')
    if (!scoped) return queues.get(0)
    const libraries = account.assignedLibraries.filter(row => queues.has(row.id))
    const id = requested === undefined ? libraries[0].id : integer(requested)
    check(libraries.some(row => row.id === id), 404, 'Inbox unavailable')
    return queues.get(id)
  }

  return {
    queues, scoped, allowed, select,
    close: () => Promise.all([...queues.values()].map(queue => queue.close())),
  }
}

function inboxQueue(db, root, accounts, uploads, enqueue) {
  const orderByTags = audioTagReader()
  const stop = new AbortController()
  let summary = { state: 'idle', excludedFolders: 0, visited: 0, skipped: 0, errors: 0, issues: [] }
  let scanning, importing
  const previous = db.prepare('SELECT stamp,metadata,imported FROM local_inbox WHERE root=? AND path=?')
  const staged = db.prepare('INSERT INTO inbox_scan VALUES(?,?,?,?)')
  const selected = db.prepare('SELECT * FROM pending_inbox WHERE root=? AND id=?')
  const accepted = db.prepare('UPDATE local_inbox SET imported=1 WHERE root=? AND id=? AND imported=0')
  const pending = db.prepare('SELECT count(*) AS total FROM pending_inbox WHERE root=?')
  const page = db.prepare(`SELECT p.*,s.groupId,s.name AS groupName,s.count AS groupCount FROM pending_inbox p
    LEFT JOIN inbox_members m ON m.root=p.root AND m.path=p.path
    LEFT JOIN inbox_suggestions s ON s.root=m.root AND s.groupId=m.groupId
    WHERE p.root=? ORDER BY p.id LIMIT ? OFFSET ?`)
  const remember = db.prepare('INSERT INTO inbox_suggestions VALUES(?,?,?,?,?)')
  const member = db.prepare('INSERT INTO inbox_members VALUES(?,?,?,?,?)')
  const suggestion = db.prepare('SELECT * FROM inbox_suggestions WHERE root=? AND groupId=?')
  const members = db.prepare(`SELECT p.id,p.path,p.bytes,p.stamp,p.metadata,m.disc FROM inbox_members m
    JOIN pending_inbox p ON p.root=m.root AND p.path=m.path
    WHERE m.root=? AND m.groupId=? ORDER BY m.position`)
  const clearGroup = db.prepare(`DELETE FROM inbox_suggestions WHERE root=?
    AND groupId=(SELECT groupId FROM inbox_members WHERE root=? AND path=?)`)
  const hold = db.prepare('INSERT OR IGNORE INTO inbox_held VALUES(?,?)')
  const remove = db.prepare(`DELETE FROM local_inbox WHERE root=? AND NOT EXISTS
    (SELECT 1 FROM inbox_held h WHERE h.root=local_inbox.root AND h.path=local_inbox.path) AND NOT EXISTS
    (SELECT 1 FROM inbox_scan s WHERE s.path=local_inbox.path AND s.stamp=local_inbox.stamp)`)
  const insert = db.prepare(`INSERT INTO local_inbox(root,path,stamp,bytes,metadata)
    SELECT ?,path,stamp,bytes,metadata FROM inbox_scan WHERE true ORDER BY path
    ON CONFLICT(root,path) DO UPDATE SET metadata=excluded.metadata`)

  async function stage(name, type, extension, proposal, playlistSources) {
    const source = await openSource(root.path, name)
    try {
      check(source.bytes <= 8192 * 1024 * 1024, 413, 'Larger than 8 GiB')
      const old = previous.get(root.key, name)
      const nestedAudio = type === 'AUDIOBOOK' && extension !== 'm4b' && name.includes(sep)
      let metadata = old?.stamp === source.stamp && JSON.parse(old.metadata)
      if (!metadata || (nestedAudio && !metadata.totals)) {
        const item = await inspect(source, { name, type, extension }, stop.signal, false)
        metadata = Object.fromEntries(fields.filter(key => item.metadata[key] != null).map(key => [key, item.metadata[key]]))
        if (nestedAudio) metadata.totals = { trackTotal: item.trackTotal, discTotal: item.discTotal }
        check(stamp(await lstat(source.path, { bigint: true })) === source.stamp, 409)
      }
      if (nestedAudio) checkTrackTotals(metadata.totals, proposal?.members.length ?? 1, proposal?.members.at(-1).disc ?? 1)
      metadata.playlistSources = playlistSources
      staged.run(name, source.stamp, source.bytes, JSON.stringify(metadata))
      return { stamp: source.stamp, bytes: source.bytes }
    } finally {
      await source.file.close()
    }
  }

  async function scan() {
    stop.signal.throwIfAborted()
    const audio = inboxAudio(orderByTags)
    const held = []
    const proposals = []
    function report(name, error) {
      stop.signal.throwIfAborted()
      if (error.code?.startsWith('ERR_SQLITE') || error instanceof TypeError) throw error
      summary.errors++
      if (summary.issues.length < 10) summary.issues.push({ name: basename(name),
        reason: [413, 422].includes(error.status) ? error.message : 'Could not read this file' })
    }
    const queue = ['']
    let count = 0
    try {
      while (queue.length) {
        const relative = queue.pop()
        const folder = join(root.path, relative)
        check(await realpath(folder) === folder, 409)
        if (relative && await ignoredDirectory(folder)) {
          summary.excludedFolders++
          audio.exclude(relative)
          continue
        }
        if (relative) audio.directory(relative, await lstat(folder, { bigint: true }))
        for await (const entry of await opendir(folder)) {
          stop.signal.throwIfAborted()
          check(++count <= 100000, 413)
          if (entry.name.startsWith('.') || entry.isSymbolicLink() || /[\\\p{Cc}]/u.test(entry.name)) continue
          const name = join(relative, entry.name)
          if (entry.isDirectory()) {
            if (ignoredName(entry.name)) summary.excludedFolders++
            else queue.push(name)
            continue
          }
          const extension = extname(name).slice(1).toLowerCase()
          const type = formats.get(extension)
          if (relative && entry.isFile() && (extension === 'm3u' || extension === 'm3u8')) {
            audio.add(name)
            continue
          }
          if (!entry.isFile() || !type) {
            if (relative && entry.isFile() && unfinishedTrack(entry.name)) audio.add(name, true)
            summary.skipped++
            continue
          }
          check(++summary.visited <= 30000, 413)
          if (relative && type === 'AUDIOBOOK') {
            audio.add(name)
            continue
          }
          try {
            await stage(name, type, extension)
          } catch (error) {
            report(name, error)
          }
        }
      }
      for (const [folder, group] of audio.albums) {
        if (group.playlists.length) group.files.push(...group.separate)
        else for (const file of group.separate) {
          try {
            await stage(file.path, 'AUDIOBOOK', 'm4b')
          } catch (error) {
            report(file.path, error)
          }
        }
        if (!group.files.length && !group.unfinished && !group.playlists.length) continue
        const path = folder + sep
        const old = previous.get(root.key, path)
        try {
          check(!group.unfinished, 422, 'Missing audiobook tracks. Finish the pending download and rescan.')
          check(!group.excluded, 422, 'A disc is excluded. Include every disc or exclude the entire audiobook folder.')
          const legacy = !old && group.files.some(file => previous.get(root.key, file.path)?.imported)
          check(!legacy || !group.playlists.length, 422, 'Move previously imported tracks out of this playlist folder.')
          const book = !legacy && await audio.stage(root.path, folder, group, old, stop.signal)
          if (book && !book.suggestion && !book.single) {
            staged.run(path, book.version, book.bytes, book.metadata)
            continue
          }
          const proposal = book?.suggestion
          let size = 0
          let complete = true
          for (const file of proposal?.members ?? group.files) {
            stop.signal.throwIfAborted()
            try {
              const stagedFile = await stage(file.path, 'AUDIOBOOK', extname(file.path).slice(1).toLowerCase(), proposal, book?.single)
              file.stamp = stagedFile.stamp
              size += stagedFile.bytes
            } catch (error) {
              complete = false
              report(file.path, error)
            }
          }
          if (proposal && complete && size <= 8192 * 1024 * 1024) {
            await verifyEntries(root.path, proposal.directories)
            proposals.push(proposal)
          }
        } catch (error) {
          if (old) held.push(path)
          for (const file of group.files) if (previous.get(root.key, file.path)) held.push(file.path)
          report(folder, error)
        }
      }
      stop.signal.throwIfAborted()
      check(await realpath(root.path) === root.path, 409)
      transaction(db, () => {
        db.prepare('DELETE FROM inbox_held WHERE root=?').run(root.key)
        for (const path of held) hold.run(root.key, path)
        remove.run(root.key)
        insert.run(root.key)
        db.prepare('DELETE FROM inbox_suggestions WHERE root=?').run(root.key)
        for (const { name, directories, members } of proposals) {
          const id = digest(JSON.stringify([root.key, members]))
          remember.run(root.key, id, name, members.length, JSON.stringify(directories))
          for (const [index, file] of members.entries()) member.run(root.key, file.path, id, index, file.disc)
        }
      })
      summary.state = 'completed'
    } catch (error) {
      summary.state = 'failed'
      summary.message = error.status === 413 ? 'Use up to 100,000 entries and 30,000 books.'
        : 'Check the BookDrop folder and its read permissions. The previous queue was kept.'
    } finally {
      summary.finishedAt = new Date().toISOString()
      db.exec('DELETE FROM inbox_scan')
    }
    return summary.state === 'completed'
  }

  function start() {
    check(!stop.signal.aborted && !importing, 409, 'BookDrop is importing files')
    if (!scanning) {
      summary = { state: 'running', excludedFolders: 0, visited: 0, skipped: 0, errors: 0, issues: [] }
      scanning = enqueue(scan).finally(() => { scanning = null })
    }
    return scanning
  }

  function list(index, size) {
    const { total } = pending.get(root.key)
    const content = page.all(root.key, size, index * size).map(queueFile)
    return { content, total, last: (index + 1) * size >= total, scan: summary }
  }

  function combine(id, groupId) {
    const group = suggestion.get(root.key, groupId)
    check(group, 409, 'Refresh the audiobook folder')
    const rows = members.all(root.key, groupId)
    check(rows.length === group.count && rows.some(file => file.id === id), 409, 'Refresh the audiobook folder')
    const tracks = rows.map(({ id, path, bytes, stamp, disc }) => ({ id, path, bytes, stamp, disc, track: null }))
    const album = { fileName: group.name + extname(tracks[0].path), directories: JSON.parse(group.directories), tracks }
    const metadata = { ...JSON.parse(rows[0].metadata), title: group.name, album }
    return { id, path: rows[0].path, bytes: tracks.reduce((sum, file) => sum + file.bytes, 0), metadata: JSON.stringify(metadata) }
  }

  function checkAccess(user, libraryId) {
    const account = accounts.get(user)
    check(mayUseInbox(account), 403, 'BookDrop access changed')
    check((!root.id || libraryId === root.id) && account.assignedLibraries.some(item => item.id === libraryId), 404, 'Destination unavailable')
  }

  function ready() {
    check(!scanning && !importing && !stop.signal.aborted && summary.state === 'completed', 409, 'Wait for a successful scan')
  }

  async function unchanged(row) {
    const { album, playlistSources } = JSON.parse(row.metadata)
    await verifyEntries(root.path, album ? [...album.directories, ...album.tracks] : [row, ...(playlistSources ?? [])])
    const folders = new Map((album?.tracks ?? [row]).map(file => [dirname(file.path), file.path]))
    for (const path of folders.values()) {
      const excluded = await excludedSource(root.path, path).catch(() => check(false, 409, 'Could not verify the source folder. Rescan BookDrop.'))
      check(!excluded, 409, 'This folder is excluded from BookDrop. Rescan BookDrop.')
    }
  }

  async function verify(user, ids, libraryId, groupId) {
    ready()
    checkAccess(user, libraryId)
    const scan = summary
    const combined = groupId && combine(ids[0], groupId)
    for (const id of ids) {
      const row = combined || selected.get(root.key, id)
      check(row, 409, 'Rescan BookDrop before importing')
      await unchanged(row)
    }
    ready()
    checkAccess(user, libraryId)
    check(summary === scan && ids.every(id => selected.get(root.key, id)), 409, 'Refresh the import queue')
    if (combined) {
      check(suggestion.get(root.key, groupId), 409, 'Refresh the audiobook folder')
      return queueFile(combined)
    }
  }

  async function save(client, files, revision) {
    const result = { imported: 0, duplicates: 0, failed: 0, issues: [] }
    for (const { fileId, libraryId, pathId, metadata, groupId, order } of files) {
      const file = groupId ? combine(fileId, groupId) : selected.get(root.key, fileId)
      check(file, 409, 'Refresh the import queue')
      const { album } = JSON.parse(file.metadata)
      const ordered = order ? order.map(index => album.tracks[index]) : album?.tracks
      const fileName = album ? basename(album.fileName, extname(album.fileName)) + extname(ordered[0].path) : basename(file.path)
      let source
      try {
        stop.signal.throwIfAborted()
        checkAccess(client.user, libraryId)
        const tracks = ordered?.map(track => ({
          fileName: basename(track.path), bytes: track.bytes,
          open() {
            checkAccess(client.user, libraryId)
            return openSource(root.path, track.path, track.stamp)
          },
        }))
        if (!tracks) source = await openSource(root.path, file.path, file.stamp)
        stop.signal.throwIfAborted()
        const stream = source?.file.createReadStream({ signal: stop.signal, end: source.bytes - 1 })
        const saved = await uploads.importFile(client, stream, {
          libraryId, pathId, fileName, length: file.bytes, tracks,
          inbox: { metadata, revision, signal: stop.signal, verify: () => unchanged(file), accept() {
            stop.signal.throwIfAborted()
            checkAccess(client.user, libraryId)
            const ids = groupId ? ordered.map(track => track.id) : [fileId]
            for (const id of ids) check(accepted.run(root.key, id).changes === 1, 409)
            clearGroup.run(root.key, root.key, file.path)
          } },
        })
        if (saved.duplicate) result.duplicates++
        else result.imported++
      } catch (error) {
        stop.signal.throwIfAborted()
        if (error.code?.startsWith('ERR_SQLITE') || error instanceof TypeError) throw error
        result.failed++
        const reason = error.status === 507 ? 'Insufficient storage' : error.status === 429 ? 'Another upload is running'
          : [401, 403, 404].includes(error.status) ? 'Access or destination changed'
            : error.status === 409 || error.status === 412 ? 'Check the filename and rescan the inbox' : 'Could not import this file'
        result.issues.push({ name: fileName, reason })
      } finally {
        await source?.file.close()
      }
    }
    return result
  }

  return {
    libraryId: root.id, taskId: root.id ? 'bookdrop-scan-' + root.id : 'bookdrop-scan',
    start, list, verify,
    importFiles(client, files, revision) {
      ready()
      importing = save(client, files, revision).finally(() => { importing = null })
      return importing
    },
    async close() {
      stop.abort()
      await Promise.allSettled([scanning, importing])
    },
  }
}
