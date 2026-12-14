import { crc32 } from 'node:zlib'

function block(type, flags, fields) {
  const head = Buffer.alloc(7 + fields.length)
  head.writeUInt8(type, 2)
  head.writeUInt16LE(flags, 3)
  head.writeUInt16LE(head.length, 5)
  fields.copy(head, 7)
  head.writeUInt16LE(crc32(head.subarray(2)) & 0xffff)
  return head
}

export function rar(files) {
  const chunks = [Buffer.from('526172211a0700', 'hex'), block(0x73, 0, Buffer.alloc(6))]
  for (const [path, bytes] of files) {
    const name = Buffer.from(path)
    const data = Buffer.from(bytes)
    const fields = Buffer.alloc(25 + name.length)
    fields.writeUInt32LE(data.length, 0)
    fields.writeUInt32LE(data.length, 4)
    fields.writeUInt8(3, 8)
    fields.writeUInt32LE(crc32(data), 9)
    fields.writeUInt32LE(0x58210000, 13)
    fields.writeUInt8(20, 17)
    fields.writeUInt8(0x30, 18)
    fields.writeUInt16LE(name.length, 19)
    fields.writeUInt32LE(0o100644, 21)
    name.copy(fields, 25)
    // LHD_UNICODE without a NUL-separated tail marks the name as UTF-8
    chunks.push(block(0x74, 0x8000 | (name.some(byte => byte > 0x7f) ? 0x200 : 0), fields), data)
  }
  chunks.push(block(0x7b, 0x4000, Buffer.alloc(0)))
  return Buffer.concat(chunks)
}
