/**
 * 旧版 .doc（OLE2/CFB）内嵌图片兜底提取
 *
 * 背景：券商资料里的二维码普遍是「链接图片」（Word 域 INCLUDEPICTURE 指向麦客的 PNG），
 * Word/WPS 保存时会把图片缓存写进 .doc 的 Data 流。LibreOffice 转 .docx 时，
 * 这类链接图会被导出成「外部引用」（r:link + TargetMode="External"），
 * word/media 里没有图片，二维码解码链路就会拿不到链接。
 *
 * 因此这里不依赖转换器：直接解析 OLE 容器，把 Data/WordDocument 流里的
 * PNG/JPEG 原图抠出来，用原始缓存图解码。只在转换后没解出链接时才走这条兜底路径。
 *
 * 只做「够用」的解析：FAT/DIFAT/MiniFAT + 目录项，不解析 Word 二进制格式。
 */
import { createHash } from 'node:crypto'

const CFB_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PNG_END = Buffer.from('IEND')
/** 结束标记：0xFFFFFFFA 及以上都是特殊值（FREESECT/ENDOFCHAIN/FATSECT/DIFSECT） */
const SPECIAL_SECTOR = 0xfffffffa
/** 单个流大小上限，避免异常文件把内存打满 */
const MAX_STREAM_BYTES = 32 * 1024 * 1024
/** 单次最多提取的图片数量 */
const MAX_IMAGES = 12

export function isCompoundFile(buffer: Buffer): boolean {
  return buffer.length >= 512 && buffer.subarray(0, 8).equals(CFB_MAGIC)
}

/** 读取 OLE 容器里的所有命名流（解析失败时返回空 Map，不抛错） */
export function readCompoundFileStreams(buffer: Buffer): Map<string, Buffer> {
  const streams = new Map<string, Buffer>()
  if (!isCompoundFile(buffer)) return streams

  const sectorSize = 1 << buffer.readUInt16LE(0x1e)
  const miniSectorSize = 1 << buffer.readUInt16LE(0x20)
  if (sectorSize < 128 || sectorSize > 65536 || miniSectorSize < 8 || miniSectorSize > sectorSize) {
    return streams
  }
  const numFatSectors = buffer.readUInt32LE(0x2c)
  const firstDirSector = buffer.readUInt32LE(0x30)
  const miniCutoff = buffer.readUInt32LE(0x38)
  const firstMiniFatSector = buffer.readUInt32LE(0x3c)
  const numMiniFatSectors = buffer.readUInt32LE(0x40)
  const firstDifatSector = buffer.readUInt32LE(0x44)

  const sectorOffset = (sid: number): number => (sid + 1) * sectorSize
  const readSector = (sid: number): Buffer => buffer.subarray(sectorOffset(sid), sectorOffset(sid) + sectorSize)

  // ---- 组装 FAT ----
  const fatSectorIds: number[] = []
  const wantFat = Math.min(numFatSectors, 4096)
  for (let index = 0; index < 109 && fatSectorIds.length < wantFat; index += 1) {
    const sid = buffer.readUInt32LE(0x4c + index * 4)
    if (sid >= SPECIAL_SECTOR) break
    fatSectorIds.push(sid)
  }
  let difatSector = firstDifatSector
  const visitedDifat = new Set<number>()
  while (difatSector < SPECIAL_SECTOR && fatSectorIds.length < wantFat && !visitedDifat.has(difatSector)) {
    visitedDifat.add(difatSector)
    const sector = readSector(difatSector)
    if (sector.length < sectorSize) break
    const entries = sectorSize / 4 - 1
    for (let index = 0; index < entries && fatSectorIds.length < wantFat; index += 1) {
      const sid = sector.readUInt32LE(index * 4)
      if (sid >= SPECIAL_SECTOR) continue
      fatSectorIds.push(sid)
    }
    difatSector = sector.readUInt32LE(entries * 4)
  }
  const fat: number[] = []
  for (const sid of fatSectorIds) {
    const sector = readSector(sid)
    for (let offset = 0; offset + 4 <= sector.length; offset += 4) fat.push(sector.readUInt32LE(offset))
  }

  const readFatChain = (start: number, size: number): Buffer => {
    if (start >= SPECIAL_SECTOR || size <= 0) return Buffer.alloc(0)
    const chunks: Buffer[] = []
    const visited = new Set<number>()
    let sid = start
    let remaining = size
    while (sid < SPECIAL_SECTOR && remaining > 0 && !visited.has(sid) && visited.size < 65536) {
      visited.add(sid)
      const chunk = readSector(sid)
      if (chunk.length === 0) break
      chunks.push(chunk)
      remaining -= chunk.length
      sid = fat[sid] ?? SPECIAL_SECTOR
    }
    return Buffer.concat(chunks).subarray(0, size)
  }

  // ---- 目录 ----
  const directory = readFatChain(firstDirSector, buffer.length)
  if (directory.length === 0) return streams

  interface DirEntry {
    name: string
    type: number
    start: number
    size: number
  }
  const entries: DirEntry[] = []
  for (let offset = 0; offset + 128 <= directory.length; offset += 128) {
    const type = directory.readUInt8(offset + 66)
    if (type === 0) continue
    const nameLength = directory.readUInt16LE(offset + 64)
    const name =
      nameLength >= 2
        ? directory.toString('utf16le', offset, offset + Math.max(0, nameLength - 2))
        : ''
    entries.push({
      name,
      type,
      start: directory.readUInt32LE(offset + 116),
      size: directory.readUInt32LE(offset + 120)
    })
  }
  const root = entries.find((entry) => entry.type === 5)

  // ---- MiniFAT（小于 miniCutoff 的流走这里）----
  const miniFatBytes =
    numMiniFatSectors > 0 ? readFatChain(firstMiniFatSector, numMiniFatSectors * sectorSize) : Buffer.alloc(0)
  const miniFat: number[] = []
  for (let offset = 0; offset + 4 <= miniFatBytes.length; offset += 4) {
    miniFat.push(miniFatBytes.readUInt32LE(offset))
  }
  const miniStream = root ? readFatChain(root.start, Math.min(root.size, MAX_STREAM_BYTES)) : Buffer.alloc(0)
  const readMiniChain = (start: number, size: number): Buffer => {
    if (start >= SPECIAL_SECTOR || size <= 0) return Buffer.alloc(0)
    const chunks: Buffer[] = []
    const visited = new Set<number>()
    let sid = start
    let remaining = size
    while (sid < SPECIAL_SECTOR && remaining > 0 && !visited.has(sid) && visited.size < 65536) {
      visited.add(sid)
      const from = sid * miniSectorSize
      const chunk = miniStream.subarray(from, from + miniSectorSize)
      if (chunk.length === 0) break
      chunks.push(chunk)
      remaining -= chunk.length
      sid = miniFat[sid] ?? SPECIAL_SECTOR
    }
    return Buffer.concat(chunks).subarray(0, size)
  }

  for (const entry of entries) {
    if (entry.type !== 2 || entry.size === 0 || entry.size > MAX_STREAM_BYTES) continue
    if (!entry.name) continue
    const data =
      entry.size < miniCutoff
        ? readMiniChain(entry.start, entry.size)
        : readFatChain(entry.start, entry.size)
    if (data.length > 0) streams.set(entry.name, data)
  }
  return streams
}

/**
 * 从一段字节里找出完整的 PNG / JPEG。
 * 只认「签名 + 结束标记」都在同一段字节里的图，避免把截断数据当图片（后续 sharp 解码会再校验一次）。
 */
export function findRasterImages(data: Buffer): Buffer[] {
  const images: Buffer[] = []
  const seen = new Set<string>()
  const push = (blob: Buffer): void => {
    if (blob.length < 128) return
    const digest = createHash('sha1').update(blob).digest('hex')
    if (seen.has(digest)) return
    seen.add(digest)
    images.push(blob)
  }

  let from = 0
  while (images.length < MAX_IMAGES) {
    const start = data.indexOf(PNG_SIGNATURE, from)
    if (start < 0) break
    const endAt = data.indexOf(PNG_END, start)
    from = start + PNG_SIGNATURE.length
    if (endAt < 0) continue
    // IEND 块：4 字节长度 + "IEND" + 4 字节 CRC
    push(data.subarray(start, Math.min(endAt + 8, data.length)))
  }

  from = 0
  while (images.length < MAX_IMAGES) {
    const start = data.indexOf(Buffer.from([0xff, 0xd8, 0xff]), from)
    if (start < 0) break
    const endAt = data.indexOf(Buffer.from([0xff, 0xd9]), start + 3)
    from = start + 3
    if (endAt < 0) continue
    push(data.subarray(start, endAt + 2))
  }

  return images
}

/**
 * 从旧版 .doc 中提取内嵌图片（按 Data / WordDocument 优先）。
 * 非 OLE 文件返回空数组。
 */
export function extractLegacyDocImages(buffer: Buffer): Buffer[] {
  const streams = readCompoundFileStreams(buffer)
  if (streams.size === 0) return []
  const preferred = ['Data', 'WordDocument', '1Table', '0Table']
  const ordered = [
    ...preferred.filter((name) => streams.has(name)),
    ...[...streams.keys()].filter((name) => !preferred.includes(name))
  ]
  const images: Buffer[] = []
  for (const name of ordered) {
    const data = streams.get(name)
    if (!data) continue
    images.push(...findRasterImages(data))
    if (images.length >= MAX_IMAGES) break
  }
  return images.slice(0, MAX_IMAGES)
}
