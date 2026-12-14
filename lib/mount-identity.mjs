import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { check } from './common.mjs'

export const mountError = 'Check the source mount and its .enve-mount file, then scan again.'
const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

async function matches(path, id, device) {
  const marker = join(path, '.enve-mount')
  const before = await lstat(marker, { bigint: true })
  if (!before.isFile() || before.dev !== device || before.size < 1 || before.size > 130) return false
  const file = await open(marker, flags)
  try {
    const stat = await file.stat({ bigint: true })
    if (!stat.isFile() || stat.dev !== device || stat.ino !== before.ino) return false
    const bytes = Buffer.alloc(Number(before.size) + 1)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    const after = await lstat(marker, { bigint: true })
    return offset === bytes.length - 1 && after.dev === device && after.ino === before.ino &&
      after.ctimeNs === before.ctimeNs && bytes.toString('utf8', 0, offset).replace(/\r?\n$/, '') === id
  } finally {
    await file.close()
  }
}

export async function verifyMount({ path, mountId }) {
  try {
    const root = await lstat(path, { bigint: true })
    if (root.isDirectory() && await realpath(path) === path &&
        (!mountId || await matches(path, mountId, root.dev))) return root.dev + '/' + root.ino
  } catch (error) {
    if (!error.code) throw error
  }
  check(false, 409, mountId ? mountError : 'Source folder unavailable')
}
