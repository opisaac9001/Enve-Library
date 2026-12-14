import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { opendir } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { check, digest, integer, transaction } from './common.mjs'
import { verifyMount } from './mount-identity.mjs'

export const inside = (root, path) => path === root || path.startsWith(root + sep)
const overlaps = (a, b) => inside(a, b) || inside(b, a)

function canonicalRoot(path) {
  try {
    return realpathSync(path)
  } catch (error) {
    if (error.code !== 'ENOENT' || dirname(path) === path) throw error
    return join(canonicalRoot(dirname(path)), basename(path))
  }
}

export function sourceFolder(input, data, roots) {
  check(typeof input === 'string' && isAbsolute(input), 500, 'Source folders need absolute paths')
  const path = canonicalRoot(resolve(input))
  check(path !== '/' && !overlaps(path, data), 500, 'Keep source folders separate from Enve data')
  for (const folder of roots.values()) {
    check(!overlaps(folder.path, path), 500, 'Library folders must be distinct and separate')
  }
  return path
}

export function configuredFolders(inputs, directory) {
  check(Array.isArray(inputs) && inputs.length <= 128, 500, 'Configure up to 128 library folders')
  const roots = new Map()
  if (!inputs.length) return roots
  const data = realpathSync(directory)
  for (const input of inputs) {
    const id = integer(input?.libraryId)
    const path = sourceFolder(input.path, data, roots)
    const key = digest(JSON.stringify([id, path]))
    check(input.watch === undefined || typeof input.watch === 'boolean', 500, 'Use true or false for folder watching')
    const { mountId } = input
    check(mountId === undefined || (typeof mountId === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(mountId)),
      500, 'Use a mount ID of 1–128 letters, digits, dots, underscores or hyphens')
    roots.set(key, { id, key, path, watch: input.watch === true, mountId })
  }
  return roots
}

const pageSize = 50
const validName = name => name && !name.startsWith('.') && !/[\/\\\x00-\x1f\x7f]/.test(name) && !name.includes('\uFFFD')

export function bookdropRoots({ bookdropFolder, bookdropFolders = [], folders = [] }, directory) {
  check(Array.isArray(bookdropFolders) && bookdropFolders.length <= 128, 500, 'Configure up to 128 BookDrop folders')
  check(!bookdropFolder || !bookdropFolders.length, 500, 'Choose shared or per-library BookDrop folders')
  const roots = new Map()
  if (!bookdropFolder && !bookdropFolders.length) return roots
  const reserved = configuredFolders(folders, directory)
  const data = realpathSync(directory)
  for (const input of bookdropFolder ? [{ path: bookdropFolder }] : bookdropFolders) {
    const id = bookdropFolder ? 0 : integer(input?.libraryId)
    check(!roots.has(id), 500, 'Choose one BookDrop folder per library')
    const path = sourceFolder(input.path, data, reserved)
    const key = digest(id ? JSON.stringify([id, path]) : path)
    const root = { id, key, path }
    roots.set(id, root)
    reserved.set(key, root)
  }
  return roots
}

function mounts(inputs, directory, inboxes) {
  check(Array.isArray(inputs) && inputs.length <= 128, 500, 'Configure up to 128 media roots')
  const roots = new Map()
  if (!inputs.length) return roots
  const data = realpathSync(directory)
  const reserved = new Map(inboxes)
  const names = new Set()
  for (const input of inputs) {
    const name = input?.name
    check(typeof name === 'string' && name.trim() && name.length <= 100 && !/[\x00-\x1f]/.test(name),
      500, 'Each media root needs a name')
    const label = name.trim().toLowerCase()
    check(!names.has(label), 500, 'Use distinct names for media roots')
    names.add(label)
    const path = sourceFolder(input.path, data, reserved)
    const id = digest(path)
    reserved.set(id, { path })
    roots.set(id, { id, path, name: name.trim() })
  }
  return roots
}

function childPath(root, path) {
  check(typeof path === 'string' && path.length <= 4096 && (!path || path.split('/').every(validName)),
    400, 'Choose a folder inside the media root')
  return join(root.path, path)
}

async function available(folder) {
  return verifyMount(folder).then(() => true, () => false)
}

async function browse(path, prefix, after, signal) {
  check(!after || validName(after))
  const names = []
  let count = 0
  try {
    for await (const entry of await opendir(path)) {
      signal.throwIfAborted()
      check(++count <= 100000, 413, 'Too many entries. Choose a smaller media root.')
      if (!entry.isDirectory() || !validName(entry.name) || entry.name <= after) continue
      if (names.length > pageSize && entry.name >= names[pageSize]) continue
      names.push(entry.name)
      names.sort()
      if (names.length > pageSize + 1) names.pop()
    }
  } catch (error) {
    if (error.status || signal.aborted) throw error
    check(false, 409, 'Cannot read this folder. Check the mount and permissions.')
  }
  check(await available({ path }), 409, 'The folder changed. Reopen it.')
  const items = names.slice(0, pageSize).map(name => ({ name, path: prefix ? prefix + '/' + name : name }))
  return { items, next: names.length > pageSize ? items.at(-1).name : null }
}

export function localFolders(db, { folders, directory, mediaRoots = [], inboxes, status, canChange, reconfigure }) {
  const roots = configuredFolders(folders, directory)
  const approved = mounts(mediaRoots, directory, inboxes)
  const choices = [...approved.values()].map(({ name, id }) => ({ name, id }))
  db.exec(`CREATE TABLE IF NOT EXISTS local_folder_links (
    key TEXT PRIMARY KEY,
    library INTEGER NOT NULL REFERENCES local_libraries(id) ON DELETE CASCADE,
    mount TEXT NOT NULL,
    label TEXT NOT NULL,
    relative TEXT NOT NULL,
    watch INTEGER NOT NULL,
    revision TEXT NOT NULL
  )`)
  const links = db.prepare('SELECT * FROM local_folder_links ORDER BY key')
  const library = db.prepare('SELECT name FROM local_libraries WHERE id=?')
  const count = db.prepare('SELECT count(*) AS total FROM local_sources WHERE root=? AND available=1')
  const register = db.prepare('INSERT INTO configured_roots VALUES(?)')
  const fixed = new Set(roots.keys())
  const blocked = path => [...roots.values()].some(folder => overlaps(folder.path, path))

  for (const link of links.all()) {
    const mount = approved.get(link.mount)
    if (!mount) continue
    const path = childPath(mount, link.relative)
    check(digest(JSON.stringify([link.library, path])) === link.key, 500, 'Folder assignment changed')
    if (!blocked(path)) roots.set(link.key, { id: link.library, path, key: link.key, watch: !!link.watch })
  }
  for (const key of roots.keys()) register.run(key)

  function revision(id) {
    const row = library.get(id)
    check(row, 404, 'Library unavailable')
    return digest(JSON.stringify([id, row.name, choices, [...fixed], links.all()]))
  }

  async function view(id) {
    const version = revision(id)
    const folders = []
    for (const key of fixed) {
      const folder = roots.get(key)
      if (folder.id !== id) continue
      folders.push({ key, name: basename(folder.path), path: '', fixed: true, watch: folder.watch })
    }
    for (const link of links.all()) {
      if (link.library !== id || fixed.has(link.key)) continue
      folders.push({ key: link.key, name: approved.get(link.mount)?.name ?? link.label,
        path: link.relative, fixed: false, watch: !!link.watch })
    }
    for (const folder of folders) {
      const active = roots.get(folder.key)
      folder.available = !!active && await available(active)
      folder.bookCount = active ? count.get(folder.key).total : 0
    }
    check(version === revision(id), 409, 'Folders changed. Reload the library.')
    return { libraryId: id, revision: version, roots: choices, folders,
      scan: folders.some(folder => roots.has(folder.key)) ? status(id) : null }
  }

  async function handle(id, method, action, key, query, body, signal, authorize) {
    authorize()
    const version = revision(id)
    const validate = () => {
      signal.throwIfAborted()
      authorize()
      check(revision(id) === version, 409, 'Folders changed. Reload the library.')
    }
    if (method === 'GET' && action === 'browse') {
      const root = approved.get(query.get('root'))
      check(root, 404, 'Media root unavailable')
      const prefix = query.get('path') ?? ''
      const path = childPath(root, prefix)
      check(await available({ path }), 404, 'Folder unavailable. Check its mount and permissions.')
      const result = await browse(path, prefix, query.get('after') ?? '', signal)
      validate()
      const reason = blocked(path) ? 'This folder overlaps a connected folder.' : ''
      return { ...result, canConnect: !reason, reason }
    }
    if (method !== 'GET') {
      check(body?.revision === version, 409, 'Folders changed. Reload the library.')
      const adding = !key
      const removing = action === 'remove'
      const allowed = adding ? ['revision', 'root', 'path', 'watch'] : removing ? ['revision'] : ['revision', 'watch']
      check(Object.keys(body).every(k => allowed.includes(k)))
      check(removing || typeof body.watch === 'boolean')
      let folder, mount
      if (adding) {
        mount = approved.get(body.root)
        check(mount, 404, 'Media root unavailable')
        const path = childPath(mount, body.path)
        check(await available({ path }), 404, 'Folder unavailable. Check its mount and permissions.')
        validate()
        check(!blocked(path), 409, 'This folder overlaps a connected folder.')
        check(fixed.size + links.all().length < 128, 409, 'Up to 128 folders can be connected')
        key = digest(JSON.stringify([id, path]))
        folder = { id, key, path, watch: body.watch }
      } else {
        check(!fixed.has(key), 409, 'This folder is managed by the server operator.')
        check(links.all().some(row => row.key === key && row.library === id), 404, 'Unknown folder')
        const active = roots.get(key)
        check(removing || active, 409, 'The media root is no longer available.')
        folder = active && { ...active, watch: body.watch }
      }
      canChange(id, removing)
      transaction(db, () => {
        if (adding) {
          db.prepare('INSERT INTO local_folder_links VALUES(?,?,?,?,?,?,?)')
            .run(key, id, mount.id, mount.name, body.path, Number(body.watch), randomUUID())
          register.run(key)
        } else if (removing) {
          db.prepare('DELETE FROM local_folder_links WHERE key=?').run(key)
          db.prepare('DELETE FROM configured_roots WHERE key=?').run(key)
          db.prepare('UPDATE local_sources SET available=0 WHERE root=?').run(key)
        } else {
          db.prepare('UPDATE local_folder_links SET watch=?,revision=? WHERE key=?').run(Number(body.watch), randomUUID(), key)
        }
      })
      if (removing) roots.delete(key)
      else roots.set(key, folder)
      reconfigure(id)
    }
    const result = await view(id)
    authorize()
    return result
  }

  async function health() {
    const grouped = new Map()
    const record = (id, available) => {
      if (!grouped.has(id)) grouped.set(id, { libraryId: id, name: library.get(id)?.name, unavailable: 0 })
      if (!available) grouped.get(id).unavailable++
    }
    const folders = [...roots.values()]
    const states = await Promise.all(folders.map(available))
    folders.forEach((folder, index) => {
      if (roots.get(folder.key) === folder) record(folder.id, states[index])
    })
    for (const link of links.all()) if (!roots.has(link.key)) record(link.library, false)
    return [...grouped.values()]
  }

  return { roots, handle, health }
}
