import { calibreCatalog } from '../lib/calibre-catalog.mjs'
import { HTTPError } from '../vendor/club/http.mjs'
import { save, snapshot } from './calibre-backup.mjs'

const [, , catalog, directory, ...extra] = process.argv
if (!catalog || !directory || extra.length) {
  console.error('Usage: node tools/calibre-catalog.mjs <metadata.db> <new-directory>')
  process.exitCode = 2
} else {
  process.umask(0o077)
  let db
  try {
    db = snapshot(catalog)
    const skipped = { titles: 0 }
    const { files, total } = save(calibreCatalog(db, skipped), directory, 'calibre')
    console.log('Books', total, '· JSON files', files)
    if (skipped.titles) console.log('Invalid titles skipped', skipped.titles)
    console.log('Review each file under Discover → Table → Import catalog metadata → Calibre catalog (JSON).')
  } catch (error) {
    console.error(error instanceof HTTPError ? error.message : error.code === 'EEXIST' ?
      'Choose a new output directory.' : 'Conversion failed. Check the Calibre backup, permissions and free space.')
    process.exitCode = 1
  } finally {
    db?.close()
  }
}
