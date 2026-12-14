import { backup, DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openLibraryDatabase, schemaVersion, supportedSchema } from '../lib/local-schema.mjs'

async function rehearse(directory) {
  const source = new DatabaseSync(join(directory, 'library-native.sqlite'), { readOnly: true })
  let temporary
  try {
    if (source.prepare('SELECT url FROM source WHERE id=1').get()?.url !== 'local')
      throw new Error('Select a standalone Enve Library data directory.')
    const version = supportedSchema(source)
    temporary = await mkdtemp(join(tmpdir(), 'enve-upgrade-'))
    const path = join(temporary, 'preview.sqlite')
    await backup(source, path)
    const preview = openLibraryDatabase(path)
    try {
      if (preview.prepare('PRAGMA integrity_check(1)').get().integrity_check !== 'ok' ||
        preview.prepare('PRAGMA foreign_key_check').get() || supportedSchema(preview) !== schemaVersion)
        throw new Error('Database integrity check failed.')
      const counts = preview.prepare(`SELECT (SELECT count(*) FROM local_books) books,
        (SELECT count(*) FROM local_accounts) accounts,(SELECT count(*) FROM clubs) clubs,
        (SELECT count(*) FROM picks) reads,(SELECT count(*) FROM posts) posts`).get()
      console.log('Schema', version, '→', schemaVersion, 'verified on a temporary copy.')
      console.log('Books', counts.books, '· Accounts', counts.accounts, '· Clubs', counts.clubs, '· Club reads', counts.reads, '· Posts', counts.posts)
      console.log('Original database unchanged. Keep a verified backup and the previous server image before starting the upgrade.')
    } finally {
      preview.close()
    }
  } finally {
    source.close()
    if (temporary) await rm(temporary, { recursive: true, force: true })
  }
}

if (process.argv.length !== 3) {
  console.error('Usage: node tools/upgrade.mjs <standalone-data-directory>')
  process.exitCode = 2
} else {
  process.umask(0o077)
  try {
    await rehearse(process.argv[2])
  } catch (error) {
    console.error('Upgrade check failed.', error.message)
    process.exitCode = 1
  }
}
