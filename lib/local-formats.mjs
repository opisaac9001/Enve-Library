import { conversion } from './ebook-conversion.mjs'
import { archiveReader } from './comic-archive.mjs'

export const grimmoryFormats = {
  pdf: 'PDF', epub: 'EPUB', cbz: 'CBX', cbr: 'CBX', cb7: 'CBX', mobi: 'MOBI', azw3: 'AZW3', azw: 'AZW3',
  fb2: 'FB2', m4b: 'AUDIOBOOK', m4a: 'AUDIOBOOK', mp3: 'AUDIOBOOK', opus: 'AUDIOBOOK',
}

export const formats = new Map([
  ...conversion.formats.map(ext => [ext, 'EPUB']),
  ['epub', 'EPUB'], ['pdf', 'PDF'], ['cbz', 'CBX'],
  ...(archiveReader ? [['cbr', 'CBX'], ['cb7', 'CBX']] : []),
  ['m4b', 'AUDIOBOOK'], ['m4a', 'AUDIOBOOK'], ['mp3', 'AUDIOBOOK'],
  ['opus', 'AUDIOBOOK'], ['flac', 'AUDIOBOOK'], ['ogg', 'AUDIOBOOK'], ['aac', 'AUDIOBOOK'], ['wav', 'AUDIOBOOK'],
])

export function unfinishedTrack(name) {
  const extension = /\.([a-z0-9]+)\.(?:part|partial|crdownload|download|tmp|!qb)$/i.exec(name)?.[1].toLowerCase()
  return extension !== 'm4b' && formats.get(extension) === 'AUDIOBOOK'
}

export const localKinds = [...new Set(formats.values())]

export function descriptorPath(file) {
  return (process.platform === 'linux' ? '/proc/self/fd/' : '/dev/fd/') + file.fd
}
