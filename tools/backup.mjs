import { recoverSnapshot } from '../lib/backup-files.mjs'

const [, , action, snapshot, target, ...extra] = process.argv
if (!snapshot || extra.length || !(action === 'verify' && !target || action === 'restore' && target)) {
  console.error('Usage: node tools/backup.mjs verify <snapshot-directory>')
  console.error('       node tools/backup.mjs restore <snapshot-directory> <new-data-directory>')
  process.exitCode = 2
} else {
  process.umask(0o077)
  try {
    const { books, external, bytes, files } = await recoverSnapshot(snapshot, target)
    console.log(target ? 'Restored and verified.' : 'Verified.', books, 'books,', files, 'managed files,', bytes, 'bytes.')
    if (external) console.log(external, 'external books need their original library mounts and a rescan.')
    if (target) console.log('Use the new directory as DATA_DIR. Sign in again and reconnect external clients.')
  } catch (error) {
    console.error(error.code === 'EEXIST' ? 'Choose a destination that does not exist.' :
      'Recovery failed. Check snapshot integrity, permissions and free space.', error.code ?? '')
    process.exitCode = 1
  }
}
