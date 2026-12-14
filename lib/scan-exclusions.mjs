import { lstat } from 'node:fs/promises'
import { join, sep } from 'node:path'

export const ignoredName = name => name === '@eaDir' || name === '#recycle'

export async function ignoredDirectory(path) {
  try {
    return (await lstat(join(path, '.ignore'))).isFile()
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return false
  }
}

export async function excludedSource(root, relativeName) {
  let directory = root
  for (const name of relativeName.split(sep).slice(0, -1)) {
    if (ignoredName(name)) return true
    directory = join(directory, name)
    if (!(await lstat(directory)).isDirectory() || await ignoredDirectory(directory)) return true
  }
  return false
}
