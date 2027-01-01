import 'reflect-metadata'
import 'dotenv/config'
import express, { type Request, type Response } from 'express'
import cors from 'cors'
import helmet from 'helmet'
import { existsSync, mkdirSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import multer from 'multer'
import { getErrorMessage, AppError, ErrorCode, HttpStatus } from '@promo/shared'
import logger from './utils/logger.js'
import cookieParser from 'cookie-parser'
import { attachUser, requireManager, requireAdmin } from './middleware/auth.js'
import { csrfGenerate, csrfVerify, getCsrfToken } from './middleware/csrf-v2.js'
import routes from './routes/index.js'
import internalRouter from './internal/routes/index.js'
import { loopbackOnly } from './internal/auth/loopbackGuard.js'
import { clearBusinessCache } from './controllers/cache.controller.js'
import { uploadCustomerQrcode } from './controllers/customer.controller.js'
import { errorHandler, notFoundHandler, sendError, sendUploadError } from './utils/response.js'
import { isPublicUploadPathAllowed } from './utils/uploadGuard.js'
import { classifyUploadError } from './utils/uploadError.js'
import { createQrcodeUpload, ensureQrcodeDir } from './utils/qrcodeStorage.js'
import { logRequest } from './utils/logger.js'
import { initializeCache, closeCache, getCacheService } from './services/index.js'
import { liveCheckHandler, readyCheckHandler } from './controllers/health.controller.js'
import { resolve } from './container.js'
import type { ConfigService } from './services/ConfigService.js'
import {
  processCoverImage,
  processContentImage,
  processPromoImage,
  validateImageFile,
  COVER_IMAGE_CONFIG,
  UPLOAD_DIR,
} from './utils/imageProcessor.js'
import { env, logEnvWarnings } from './config/env.js'
import { assertPersistentStorageReady } from './utils/persistentStorage.js'

// 确保数据目录存在（环境变量校验统一在 config/env.ts）
const __dirname = dirname(fileURLToPath(import.meta.url))
const DATA_DIR = env.dataDir || join(__dirname, '..', 'data')

logEnvWarnings()

// 敏感文件持久目录：生产环境缺变量/目录落在发布目录内直接启动失败（fail-fast）
assertPersistentStorageReady()

if (!existsSync(DATA_DIR)) {
  mkdirSync(DATA_DIR, { recursive: true })
}

const app = express()

// 只信任本机反向代理（nginx）这一跳：客户端自带的 X-Forwarded-For 一律视为不可信，
// 避免用数字 1 时被伪造头绕过按 IP 的限流与审计留痕
const TRUSTED_PROXIES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
app.set('trust proxy', (ip: string) => TRUSTED_PROXIES.has(ip))

// Helmet 安全头中间件（应放在其他中间件之前）
app.use(helmet())

// 中间件
const corsOptions: cors.CorsOptions = {
  origin: env.corsOrigins,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token', 'X-Refresh-Token', 'Idempotency-Key'],
}
app.use(cors(corsOptions))
// AI 获客系统内部接口（growth → promo）：必须挂在 express.json() 之前，
// 用 express.raw 保留原始字节以便 HMAC 验签；body 由路由层显式 JSON.parse。
// 不注册 /api/internal 别名 —— 公网 404 依赖"Nginx 无 location + 无别名 + 应用层 HMAC"三层。
// 仅回环直连守卫：必须先于 body 解析与 HMAC，覆盖整个 /internal 前缀。
// 只判 remoteAddress 不够（Nginx 反代时上游看到的也是 127.0.0.1），
// 还必须同时要求"不带任何反代头"，否则公网 /api/internal/... 会被 Nginx 剥前缀后打进来。
app.use('/internal', loopbackOnly)
app.use('/internal/v1', express.raw({ type: () => true, limit: '1mb' }), internalRouter)
// 客户档案批量导入是整表 JSON 提交，2000 行会超过 body-parser 默认 100kb；
// 这里在全局解析前单独放宽该路径的上限，其余接口维持默认值
app.use('/admin/customers/import', express.json({ limit: '5mb' }))
// 攻略正文是图文混排 HTML，100KB 在长文时会不够；只放宽宣传资料的写接口
app.use('/admin/promo-materials', express.json({ limit: '512kb' }))
app.use(express.json())
app.use(cookieParser())

// 动态接口禁用缓存：微信 X5/XWeb 等 WebView 对无 Cache-Control 的 GET 响应走启发式缓存，
// 会把偶发的错误/过期响应持久缓存导致个别用户持续复现「获取产品详情失败」等问题
app.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store')
  next()
})

// CSRF token 中间件（生成 + 验证）
app.use(csrfGenerate)

// 提供 CSRF token 获取接口（O14：Nginx 会剥掉 /api 前缀，不能再写 /api）
app.get('/csrf-token', getCsrfToken)

// CSRF 验证中间件（验证非 GET 请求的 CSRF token）
app.use(csrfVerify)

// 可选鉴权：全局解析请求身份（Bearer JWT / Refresh Token），失败不阻断
// 公开路由（如 POST /orders）借此识别已登录用户，避免订单误归因为访客
app.use(attachUser)

// 请求日志中间件
app.use((req, _res, next) => {
  logRequest(
    req.method,
    req.originalUrl,
    req.ip,
    req.user?.id
  )
  next()
})

// 封面图片临时上传存储
// H13：临时文件扩展名只取自白名单 MIME，绝不使用 originalname，防止上传 .html 被静态目录当页面执行
const ALLOWED_IMAGE_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

const imageFileFilter: multer.Options['fileFilter'] = (_req, file, cb) => {
  if (!ALLOWED_IMAGE_MIME[file.mimetype]) {
    cb(new AppError('仅支持 JPG/PNG/WEBP 格式图片', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST))
    return
  }
  cb(null, true)
}

const tempCoverStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const ext = ALLOWED_IMAGE_MIME[file.mimetype] || 'bin'
    cb(null, `temp_cover_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`)
  },
})

// H13：无论校验失败还是处理异常，都要清理临时文件
async function removeTempUpload(filePath?: string): Promise<void> {
  if (!filePath) return
  try {
    const { promises } = await import('fs')
    await promises.unlink(filePath)
  } catch (err) {
    logger.warn('[API] 删除临时上传文件失败', { path: filePath, error: getErrorMessage(err) })
  }
}

const coverUpload = multer({
  storage: tempCoverStorage,
  limits: { fileSize: COVER_IMAGE_CONFIG.maxFileSize },
  fileFilter: imageFileFilter,
})

// 封面图片上传接口 - 带压缩和尺寸统一（仅经理和管理员可上传）
app.post(
  '/upload/cover',
  requireManager,
  coverUpload.single('cover'),
  async (req, res) => {
    try {
      if (!req.file) {
        sendError(res, '请选择封面图片', 400, 400, { reason: 'NO_FILE' })
        return
      }

      // 验证文件
      const validation = validateImageFile(req.file)
      if (!validation.valid) {
        await removeTempUpload(req.file.path)
        sendError(res, validation.error as string, 400, 400, { reason: validation.reason })
        return
      }

      // 生成输出文件名
      const outputFilename = `cover_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`

      // 处理图片
      const result = await processCoverImage(req.file.path, outputFilename)

      // 删除临时文件
      await removeTempUpload(req.file.path)

      logger.info('[API] 封面图片上传成功', { filename: outputFilename })

      res.json({
        code: 0,
        message: '上传成功',
        data: {
          url: result.url,
          filename: result.filename,
          width: result.width,
          height: result.height,
          size: result.size,
        },
      })
    } catch (error) {
      logger.error('[API] 封面图片上传失败', { error: getErrorMessage(error) })
      await removeTempUpload(req.file?.path)
      sendUploadError(res, error)
    }
  }
)

// 通用图片上传接口（富文本编辑器使用）- 带压缩处理
const generalUpload = multer({
  storage: tempCoverStorage,
  limits: { fileSize: COVER_IMAGE_CONFIG.maxFileSize },
  fileFilter: imageFileFilter,
})

// 客户收款码上传：保留原图，不走封面裁剪压缩（裁剪会破坏二维码）
ensureQrcodeDir()

// 管理端换码、用户端收款信息共用同一套落盘规则
const qrcodeSingleFile = createQrcodeUpload().single('file')

/**
 * multer 与落盘阶段的异常统一在这里转成可定位的业务提示：
 * 格式不支持 / 超过 5MB / 存储目录不可用，而不是一律「服务器内部错误」。
 * 存储类 5xx 使用固定安全文案并显式放行脱敏，原始异常只写日志。
 */
function handleQrcodeUploadError(res: Response, error: unknown): void {
  const failure = classifyUploadError(error)
  logger.error('[API] 收款码上传失败', {
    reason: failure.reason,
    error: getErrorMessage(error),
    stack: error instanceof Error ? error.stack : undefined,
  })
  sendError(
    res,
    failure.message,
    failure.code,
    failure.status,
    { reason: failure.reason },
    failure.reason === 'STORAGE_FAILED'
  )
}

app.post(
  '/admin/customers/qrcode/upload',
  requireAdmin,
  (req, res, next) => {
    qrcodeSingleFile(req, res, (error: unknown) => {
      if (!error) {
        next()
        return
      }
      handleQrcodeUploadError(res, error)
    })
  },
  uploadCustomerQrcode
)

app.post(
  '/upload',
  requireManager,
  generalUpload.single('file'),
  async (req, res) => {
    try {
      if (!req.file) {
        sendError(res, '请选择图片', 400, 400, { reason: 'NO_FILE' })
        return
      }

      // 验证文件
      const validation = validateImageFile(req.file)
      if (!validation.valid) {
        await removeTempUpload(req.file.path)
        sendError(res, validation.error as string, 400, 400, { reason: validation.reason })
        return
      }

      // 生成输出文件名
      const outputFilename = `img_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`

      // 处理图片：等比缩放保留完整长图，不能复用封面 800×400 裁剪
      const result = await processContentImage(req.file.path, outputFilename)

      // 删除临时文件
      await removeTempUpload(req.file.path)

      logger.info('[API] 通用图片上传成功', { filename: outputFilename })

      res.json({
        code: 0,
        message: '上传成功',
        data: {
          url: result.url,
          filename: result.filename,
          width: result.width,
          height: result.height,
          size: result.size,
        },
      })
    } catch (error) {
      logger.error('[API] 通用图片上传失败', { error: getErrorMessage(error) })
      await removeTempUpload(req.file?.path)
      sendUploadError(res, error)
    }
  }
)

/**
 * 宣传资料图片上传：与产品封面分开，避免被强制裁成 800×400。
 * - banner：轮播/攻略封面，1200×600 居中裁切（2:1）；
 * - content：攻略正文图，最大宽 1200，保持比例不裁剪，竖图长图不变形。
 * 仅管理员可用；落盘 data/uploads/promo，对外走同域 /uploads/promo/*。
 */
function createPromoUploadHandler(kind: 'banner' | 'content') {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      if (!req.file) {
        sendError(res, '请选择图片', 400, 400, { reason: 'NO_FILE' })
        return
      }

      const validation = validateImageFile(req.file)
      if (!validation.valid) {
        await removeTempUpload(req.file.path)
        sendError(res, validation.error as string, 400, 400, { reason: validation.reason })
        return
      }

      const prefix = kind === 'banner' ? 'banner' : 'content'
      const outputFilename = `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`
      const result = await processPromoImage(kind, req.file.path, outputFilename)
      await removeTempUpload(req.file.path)

      logger.info('[API] 宣传图片上传成功', { kind, filename: outputFilename })

      res.json({
        code: 0,
        message: '上传成功',
        data: {
          url: result.url,
          filename: result.filename,
          width: result.width,
          height: result.height,
          size: result.size,
        },
      })
    } catch (error) {
      logger.error('[API] 宣传图片上传失败', { kind, error: getErrorMessage(error) })
      await removeTempUpload(req.file?.path)
      sendUploadError(res, error)
    }
  }
}

app.post('/upload/promo-cover', requireAdmin, generalUpload.single('file'), createPromoUploadHandler('banner'))
app.post('/upload/promo-image', requireAdmin, generalUpload.single('file'), createPromoUploadHandler('content'))

// 静态文件服务
// O4：上传图片文件名唯一且内容不变，覆盖全局 no-store，允许长期缓存（与 Nginx 30 天缓存对齐）
app.use('/uploads', (_req, res, next) => {
  res.setHeader('Cache-Control', 'public, max-age=2592000, immutable')
  next()
})
// H13 / P3-7：上传目录只对外暴露图片，其他扩展名一律按不存在处理，
// 避免文档/可执行文件被误放进 UPLOAD_DIR 后通过 /uploads 公开下载
app.use('/uploads', (req, res, next) => {
  if (!isPublicUploadPathAllowed(req.path)) {
    res.status(404).json({ code: 404, message: '文件不存在', data: null })
    return
  }
  next()
})
// COVER_DIR 是 UPLOAD_DIR/covers 的子目录，/uploads 静态挂载已覆盖封面路径
app.use('/uploads', express.static(UPLOAD_DIR))

// 健康检查：生产 Nginx 的 /api/ 代理会剥离前缀（/api/health -> /health），因此两个路径都要注册
// 分档：live 只判进程；/health 与 /api/health 为 ready（DB 硬失败 503，Redis 软失败 200+degraded）
app.get('/health/live', liveCheckHandler)
app.get('/api/health/live', liveCheckHandler)
app.get('/health', readyCheckHandler)
app.get('/api/health', readyCheckHandler)

// 缓存清理接口（仅管理员；O14：路径不写 /api 前缀，Nginx 转发前已剥离）
// 只清理产品域缓存，禁止使用 flush()（Redis FLUSHDB 会清空令牌键空间）
app.post('/cache/clear', requireAdmin, clearBusinessCache)

// 主路由（不添加 /api 前缀，已由 Nginx 代理处理）
app.use('/', routes)

// P3-8：未匹配路由统一返回 JSON 404（必须在路由之后、错误处理之前）
app.use(notFoundHandler)

// 全局错误处理 - 必须在路由之后注册
app.use(errorHandler)

async function start() {
  const configService = resolve<ConfigService>('ConfigService')
  
  const PORT = configService.get('port')

  if (process.env.DB_HOST && process.env.DB_NAME) {
    try {
      const dbModule = await import('./db.js')
      const timezone = await dbModule.getSessionTimezoneDiagnostics()
      logger.info('[DB] MySQL connection established, timezone verified', { ...timezone })
      if (!timezone.ok) {
        logger.error('[DB] 数据库会话时区未固定为 +08:00，拒绝启动', { ...timezone })
        process.exit(1)
      }
      if (!timezone.serverAligned) {
        logger.warn(
          '[DB] 服务器进程时区与北京时间不一致，业务代码中的本地时间取值可能与 DB 相差 8 小时',
          { ...timezone }
        )
      }
      if (!timezone.clockAligned) {
        logger.warn('[DB] 数据库与服务器时钟偏差超过 120 秒，请检查 NTP', { ...timezone })
      }
    } catch (err) {
      logger.error('[DB] MySQL connection failed', { error: err })
      process.exit(1)
    }
  } else {
    logger.warn('[DB] No database configuration found, API may not work properly')
  }

  try {
    await initializeCache()
    logger.info('[Cache] Redis缓存服务初始化完成')
    // 启动即验证计数写路径（Lua）：限流依赖它，失败必须立刻可见，而不是等线上被刷才发现
    const counterOk = await getCacheService().counterWriteCheck()
    if (counterOk) {
      logger.info('[Cache] 计数写路径自检通过（Lua: INCR + 首次 PEXPIRE）')
    } else {
      logger.error(
        '[Cache] 计数写路径自检失败：限流/短信频控已降级为进程内计数（/api/health 将报 degraded），请立即检查 Redis 与版本兼容性'
      )
    }
  } catch (err) {
    logger.warn('[Cache] Redis连接失败，将使用内存缓存模式', { error: err })
  }

  app.listen(PORT, () => {
    logger.info(`API server running on port ${PORT}`)
  })
}

// 优雅关闭
process.on('SIGTERM', async () => {
  logger.info('收到SIGTERM信号，开始关闭服务...')
  await closeCache()
  process.exit(0)
})

process.on('SIGINT', async () => {
  logger.info('收到SIGINT信号，开始关闭服务...')
  await closeCache()
  process.exit(0)
})

// M20：进程级兜底。记录完整日志后退出，由 pm2 拉起，避免静默崩溃/悬挂
process.on('unhandledRejection', (reason) => {
  logger.error('未处理的 Promise 拒绝，进程退出', { error: getErrorMessage(reason) })
  process.exit(1)
})

process.on('uncaughtException', (error) => {
  logger.error('未捕获异常，进程退出', {
    error: getErrorMessage(error),
    stack: (error as Error)?.stack,
  })
  process.exit(1)
})

start().catch(err => {
  logger.error('Failed to start server:', { error: getErrorMessage(err) })
  process.exit(1)
})
