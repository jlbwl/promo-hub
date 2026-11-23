import type { Plugin } from 'vite'
import type { IncomingMessage, ServerResponse } from 'node:http'

/**
 * 经理端本地预览用的 dev-only mock 接口。
 * - 仅在 vite dev server 生效（apply: 'serve'），构建产物不包含此文件
 * - 全部数据保存在内存中，不连接任何数据库
 * - 用于打通「新建产品 → 自动生成封面 → 列表/编辑可见」链路
 */

interface MockCategory {
  id: string
  name: string
  value: string
  sort: number
  status: 'active'
  createdAt: string
  updatedAt: string
}

interface MockProduct {
  id: string
  title: string
  description: string
  category: string
  categoryNameSnapshot: string
  price: number
  stock: number
  coverImage: string
  options: unknown[]
  status: string
  managerId: string
  publishedBy: string
  createdAt: string
  publishedAt: string | null
  updatedAt: string
  commission: number
}

const nowIso = () => new Date().toISOString()

const categories: MockCategory[] = [
  { id: 'cat_1', name: '综合-立返', value: 'comprehensive-instant', sort: 1, status: 'active', createdAt: '', updatedAt: '' },
  { id: 'cat_2', name: '综合-数据', value: 'comprehensive-data', sort: 2, status: 'active', createdAt: '', updatedAt: '' },
  { id: 'cat_3', name: '个养和加挂', value: 'personal-insurance', sort: 3, status: 'active', createdAt: '', updatedAt: '' },
  { id: 'cat_4', name: '限三-立返', value: 'limit3-instant', sort: 4, status: 'active', createdAt: '', updatedAt: '' },
  { id: 'cat_5', name: '限三-数据', value: 'limit3-data', sort: 5, status: 'active', createdAt: '', updatedAt: '' },
  { id: 'cat_6', name: '不限三-立返', value: 'unlimit3-instant', sort: 6, status: 'active', createdAt: '', updatedAt: '' },
  { id: 'cat_7', name: '不限三-数据', value: 'unlimit3-data', sort: 7, status: 'active', createdAt: '', updatedAt: '' },
  { id: 'cat_8', name: '三方-立返', value: 'third-party-instant', sort: 8, status: 'active', createdAt: '', updatedAt: '' },
  { id: 'cat_9', name: '三方-数据', value: 'third-party-data', sort: 9, status: 'active', createdAt: '', updatedAt: '' },
  { id: 'cat_10', name: '其它', value: 'other', sort: 10, status: 'active', createdAt: '', updatedAt: '' },
]

const products: MockProduct[] = []
const coverFiles = new Map<string, { data: Buffer; contentType: string }>()
let productSeq = 0
let coverSeq = 0

const sendJson = (res: ServerResponse, status: number, body: unknown) => {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(body))
}

const ok = (res: ServerResponse, data: unknown) => sendJson(res, 200, { code: 0, message: 'ok', data })

const readBody = async (req: IncomingMessage): Promise<Buffer> => {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

const readJson = (body: Buffer): Record<string, unknown> => {
  try {
    return JSON.parse(body.toString('utf8')) as Record<string, unknown>
  } catch {
    return {}
  }
}

/** 从 multipart 请求体中取出指定字段的文件（不依赖第三方解析库） */
const parseMultipartFile = (
  body: Buffer,
  contentType: string,
  fieldName: string
): { data: Buffer; contentType: string } | null => {
  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i)
  const boundary = boundaryMatch?.[1] || boundaryMatch?.[2]
  if (!boundary) return null

  const delimiter = Buffer.from(`--${boundary}`)
  const headerSeparator = Buffer.from('\r\n\r\n')
  let cursor = body.indexOf(delimiter)

  while (cursor !== -1) {
    const headerStart = cursor + delimiter.length
    const headerEnd = body.indexOf(headerSeparator, headerStart)
    if (headerEnd === -1) break

    const headerText = body.slice(headerStart, headerEnd).toString('utf8')
    const nextCursor = body.indexOf(delimiter, headerEnd + headerSeparator.length)
    const dataEnd = nextCursor === -1 ? body.length : nextCursor - 2 // 去掉分隔符前的 \r\n
    const fileData = body.slice(headerEnd + headerSeparator.length, Math.max(headerEnd + headerSeparator.length, dataEnd))

    if (headerText.includes(`name="${fieldName}"`)) {
      const fileType = headerText.match(/content-type:\s*([^\r\n]+)/i)?.[1]?.trim() || 'image/png'
      return { data: fileData, contentType: fileType }
    }

    if (nextCursor === -1) break
    cursor = nextCursor
  }

  return null
}

/** 读取 PNG 的 IHDR 尺寸；非 PNG 时回退到封面规格 800×400 */
const readImageSize = (data: Buffer, contentType: string): { width: number; height: number } => {
  if (contentType.includes('png') && data.length >= 24 && data.toString('ascii', 12, 16) === 'IHDR') {
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) }
  }
  return { width: 800, height: 400 }
}

const createProduct = (payload: Record<string, unknown>): MockProduct => {
  productSeq += 1
  const timestamp = nowIso()
  const categoryValue = String(payload.category || '')
  const product: MockProduct = {
    id: `dev-product-${productSeq}`,
    title: String(payload.title || ''),
    description: String(payload.description || ''),
    category: categoryValue,
    categoryNameSnapshot: categories.find((item) => item.value === categoryValue)?.name || '',
    price: Number(payload.price || 0),
    stock: Number(payload.stock || 0),
    coverImage: String(payload.coverImage || ''),
    options: Array.isArray(payload.options) ? payload.options : [],
    status: String(payload.status || 'draft'),
    managerId: String(payload.managerId || ''),
    publishedBy: String(payload.publishedBy || ''),
    createdAt: timestamp,
    publishedAt: payload.status === 'published' ? timestamp : null,
    updatedAt: timestamp,
    commission: 0,
  }
  products.unshift(product)
  return product
}

const handleApi = async (
  req: IncomingMessage,
  res: ServerResponse,
  route: string,
  searchParams: URLSearchParams
): Promise<boolean> => {
  const method = (req.method || 'GET').toUpperCase()

  if (method === 'GET' && route === '/categories') {
    ok(res, { list: categories })
    return true
  }

  if (method === 'GET' && route === '/stats/dashboard') {
    const publishedCount = products.filter((item) => item.status === 'published').length
    ok(res, {
      totalProducts: products.length,
      publishedProducts: publishedCount,
      pendingCommissions: 0,
      totalCommissions: 0,
    })
    return true
  }

  if (method === 'POST' && route === '/upload/cover') {
    const body = await readBody(req)
    const file = parseMultipartFile(body, String(req.headers['content-type'] || ''), 'cover')
    if (!file) {
      sendJson(res, 400, { code: 400, message: '未接收到封面文件', data: null })
      return true
    }
    coverSeq += 1
    const coverId = `dev-cover-${coverSeq}-${Date.now()}`
    coverFiles.set(coverId, file)
    const size = readImageSize(file.data, file.contentType)
    ok(res, {
      url: `/dev-mock/covers/${coverId}.png`,
      width: size.width,
      height: size.height,
      size: file.data.length,
    })
    return true
  }

  if (method === 'POST' && route === '/products') {
    const body = readJson(await readBody(req))
    ok(res, createProduct(body))
    return true
  }

  if (method === 'GET' && route === '/products') {
    const status = searchParams.get('status') || ''
    const managerId = searchParams.get('managerId') || ''
    const keyword = searchParams.get('keyword') || ''
    const page = Math.max(1, Number(searchParams.get('page') || 1))
    const pageSize = Math.max(1, Number(searchParams.get('pageSize') || 10))

    const filtered = products.filter((item) => {
      if (status && item.status !== status) return false
      if (managerId && item.managerId !== managerId) return false
      if (keyword && !item.title.includes(keyword)) return false
      return true
    })
    const start = (page - 1) * pageSize
    ok(res, { list: filtered.slice(start, start + pageSize), total: filtered.length })
    return true
  }

  const detailMatch = route.match(/^\/products\/([^/]+)$/)
  if (detailMatch) {
    const id = decodeURIComponent(detailMatch[1])
    const index = products.findIndex((item) => item.id === id)
    if (index === -1) {
      sendJson(res, 404, { code: 404, message: '产品不存在', data: null })
      return true
    }
    if (method === 'GET') {
      ok(res, products[index])
      return true
    }
    if (method === 'PUT') {
      const payload = readJson(await readBody(req))
      const current = products[index]
      const categoryValue = String(payload.category ?? current.category)
      products[index] = {
        ...current,
        title: String(payload.title ?? current.title),
        description: String(payload.description ?? current.description),
        category: categoryValue,
        categoryNameSnapshot: categories.find((item) => item.value === categoryValue)?.name || '',
        price: Number(payload.price ?? current.price),
        stock: Number(payload.stock ?? current.stock),
        coverImage: String(payload.coverImage ?? current.coverImage),
        options: Array.isArray(payload.options) ? payload.options : current.options,
        status: String(payload.status ?? current.status),
        publishedAt: payload.status === 'published' ? (current.publishedAt || nowIso()) : current.publishedAt,
        updatedAt: nowIso(),
      }
      ok(res, products[index])
      return true
    }
  }

  return false
}

export const devMockApiPlugin = (): Plugin => ({
  name: 'dev-mock-api',
  apply: 'serve',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const requestUrl = new URL(req.url || '/', 'http://localhost')
      const pathname = requestUrl.pathname

      // 自动封面图片（内存存储，直接回显生成结果）
      const coverMatch = pathname.match(/^\/dev-mock\/covers\/([^/]+)\.png$/)
      if (coverMatch) {
        const cover = coverFiles.get(decodeURIComponent(coverMatch[1]))
        if (!cover) {
          res.statusCode = 404
          res.end('Not Found')
          return
        }
        res.setHeader('Content-Type', cover.contentType)
        res.setHeader('Content-Length', String(cover.data.length))
        res.end(cover.data)
        return
      }

      if (!pathname.startsWith('/api/')) {
        next()
        return
      }

      const route = pathname.slice(4) // 去掉 /api 前缀，与生产 Nginx 行为一致
      Promise.resolve()
        .then(() => handleApi(req, res, route, requestUrl.searchParams))
        .then((handled) => {
          if (!handled) next()
        })
        .catch((error: unknown) => {
          sendJson(res, 500, {
            code: 500,
            message: `[dev mock] ${error instanceof Error ? error.message : String(error)}`,
            data: null,
          })
        })
    })
  },
})
