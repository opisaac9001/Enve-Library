import { calibreHistory } from '../lib/calibre-history.mjs'
import { HTTPError } from '../vendor/club/http.mjs'
import { save, snapshot } from './calibre-backup.mjs'

function read(appPath, catalogPath, username) {
  const app = snapshot(appPath, ['user', 'shelf', 'book_shelf_link', 'book_read_link'])
  let catalog
  try {
    catalog = snapshot(catalogPath)
    return calibreHistory(app, catalog, username)
  } finally {
    catalog?.close()
    app.close()
  }
}

const [, , app, catalog, username, directory, ...extra] = process.argv
if (!app || !catalog || !username || !directory || extra.length) {
  console.error('Usage: node tools/calibre-history.mjs <app.db> <metadata.db> <username> <new-directory>')
  process.exitCode = 2
} else {
  process.umask(0o077)
  try {
    const { books, skipped } = read(app, catalog, username)
    const { files: count } = save(books, directory, 'calibre-web-automated')
    const shelves = new Set(books.flatMap(book => book.collections?.map(row => row.id) ?? []))
    console.log('Books', books.length, '· Approximate EPUB positions', books.filter(book => book.ebookPosition).length,
      '· Private shelves', shelves.size, '· JSON files', count)
    const labels = { books: 'Missing catalog entries', titles: 'Invalid titles', statuses: 'Conflicting or invalid statuses',
      shelves: 'Invalid private shelves', sharedShelves: 'Public or Kobo shelves' }
    for (const [kind, value] of Object.entries(skipped)) if (value) console.log(labels[kind], 'skipped', value)
    console.log('Review each JSON file under Discover → Table → Import reading data in the destination reader account.')
    if (count > 1) console.log('For later files, map repeated shelves to the private collections created earlier.')
  } catch (error) {
    console.error(error instanceof HTTPError ? error.message : error.code === 'EEXIST' ?
      'Choose a new output directory.' : 'Conversion failed. Check both backups, permissions and free space.')
    process.exitCode = 1
  }
}
