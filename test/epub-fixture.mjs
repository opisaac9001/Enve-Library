import { crc32 } from 'node:zlib'

export function chapterArchive(href, xml) {
  return archive([[href, xml]])
}

export function archive(files) {
  const chunks = []
  const tables = []
  let offset = 0
  for (const [href, xml] of files) {
    const name = Buffer.from(href)
    const data = Buffer.from(xml)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc32(data), 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    const table = Buffer.alloc(46)
    table.writeUInt32LE(0x02014b50)
    local.copy(table, 6, 4)
    table.writeUInt32LE(offset, 42)
    chunks.push(local, name, data)
    tables.push(table, name)
    offset += local.length + name.length + data.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  const directory = Buffer.concat(tables)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...chunks, directory, end])
}
