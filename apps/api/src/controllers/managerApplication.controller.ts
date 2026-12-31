import type { Request, Response } from 'express'
import { createReadStream, existsSync } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { basename } from 'node:path'
import { AppError, getErrorMessage } from '@promo/shared'
import { sendError, sendPagination, sendSuccess, sendServerError } from '../utils/response.js'
import { decodeMultipartFileName } from '../utils/uploadFileName.js'
import { resolveManagerApplicationDocPath } from '../utils/managerApplicationStorage.js'
import {
  managerApplicationService,
  type ManagerApplicationDocKind,
  type UploadedApplicationDoc,
} from '../services/ManagerApplicationService.js'
import { logAdminOperation } from '../utils/auditLog.js'
import { buildAuditDetail } from '../utils/auditDetail.js'
import logger from '../utils/logger.js'

/** 当前管理员显示名，用于审核留痕 */
const adminName = (req: Request): string => req.user?.nickname || req.user?.phone || '未知管理员'

/** multer 磁盘暂存文件（只依赖本功能用到的字段） */
interface UploadedDocFile {
  originalname: string
  filename: string
  path: string
  mimetype: string
  size: number
}

const uploadedFiles = (req: Request): Record<string, UploadedDocFile[] | undefined> =>
  (req.files ?? {}) as unknown as Record<string, UploadedDocFile[] | undefined>

function firstFile(req: Request, field: string): UploadedDocFile | undefined {
  return uploadedFiles(req)[field]?.[0]
}

/** 落盘文件 → 服务层入参（只暴露元信息，不暴露磁盘路径） */
function toDoc(file: UploadedDocFile): UploadedApplicationDoc {
  return {
    storageKey: basename(file.filename),
    fileName: decodeMultipartFileName(file.originalname) || basename(file.filename),
    mime: file.mimetype,
    size: file.size,
  }
}

async function removeFilesQuietly(files: Array<UploadedDocFile | undefined>): Promise<void> {
  for (const file of files) {
    if (!file?.path) continue
    try {
      await unlink(file.path)
    } catch {
      // 清理失败不影响主流程
    }
  }
}

/**
 * POST /manager-applications（公开）
 * 申请人提交营业执照、法人身份证头像页与法人实名手机号。
 */
export async function submitManagerApplication(req: Request, res: Response): Promise<void> {
  const licenseFile = firstFile(req, 'license')
  const idCardFile = firstFile(req, 'idCard')
  const body = req.body as { phone?: unknown; teamName?: unknown; accountType?: unknown }

  try {
    const result = await managerApplicationService.submit({
      phone: typeof body.phone === 'string' ? body.phone : '',
      teamName: typeof body.teamName === 'string' ? body.teamName : '',
      // 放单者开通复用同一入驻表单，仅用类型字段区分（缺省=渠道经理入驻）
      accountType: typeof body.accountType === 'string' ? body.accountType : '',
      license: licenseFile ? toDoc(licenseFile) : undefined,
      idCard: idCardFile ? toDoc(idCardFile) : undefined,
    })
    sendSuccess(res, result, '入驻申请已提交，请等待审核')
  } catch (error) {
    // 校验/重复提交失败不保留已落盘的证照，避免私有目录堆积无效文件
    await removeFilesQuietly([licenseFile, idCardFile])
    if (error instanceof AppError) {
      sendError(res, error.message, error.code, error.statusCode)
      return
    }
    sendServerError(res, error, '提交入驻申请失败')
  }
}

/**
 * GET /manager-applications/status?phone=...（公开）
 * 入驻进度查询：申请人凭法人实名手机号查看当前状态与驳回原因，出参不含证照信息。
 */
export async function publicManagerApplicationStatus(req: Request, res: Response): Promise<void> {
  try {
    const result = await managerApplicationService.progress(
      typeof req.query.phone === 'string' ? req.query.phone : ''
    )
    sendSuccess(res, result)
  } catch (error) {
    if (error instanceof AppError) {
      sendError(res, error.message, error.code, error.statusCode)
      return
    }
    sendServerError(res, error, '查询入驻进度失败')
  }
}

function readPageParams(req: Request): { page: number; pageSize: number } {
  const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1)
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(String(req.query.pageSize ?? '20'), 10) || 20))
  return { page, pageSize }
}

/** GET /admin/manager-applications：分页 + 状态/关键词筛选（手机号出参已脱敏） */
export async function adminListManagerApplications(req: Request, res: Response): Promise<void> {
  const { page, pageSize } = readPageParams(req)
  const { list, total } = await managerApplicationService.list({
    status: typeof req.query.status === 'string' ? req.query.status : undefined,
    keyword: typeof req.query.keyword === 'string' ? req.query.keyword : undefined,
    page,
    pageSize,
  })
  sendPagination(res, list, total, page, pageSize)
}

/** GET /admin/manager-applications/pending-count：菜单待审核角标 */
export async function adminManagerApplicationPendingCount(
  _req: Request,
  res: Response
): Promise<void> {
  const count = await managerApplicationService.countPending()
  sendSuccess(res, { count })
}

/**
 * PUT /admin/manager-applications/:id/review
 * approve：创建启用态渠道账号（手机号即可接收短信验证码登录）；reject：必须填原因。
 */
export async function adminReviewManagerApplication(req: Request, res: Response): Promise<void> {
  const id = req.params.id as string
  const body = req.body as { action?: unknown; reason?: unknown; teamName?: unknown }

  try {
    const result = await managerApplicationService.review({
      id,
      action: typeof body.action === 'string' ? body.action : '',
      rejectReason: typeof body.reason === 'string' ? body.reason : '',
      teamName: typeof body.teamName === 'string' ? body.teamName : '',
      handledBy: adminName(req),
    })

    const approved = result.application.status === 'approved'
    await logAdminOperation(req, {
      operationType: approved ? 'create' : 'update',
      targetType: 'managerApplication',
      targetId: result.application.id,
      targetName: result.teamName || result.application.phoneMasked,
      reason: result.application.rejectReason,
      detail: buildAuditDetail({
        summary: approved
          ? `审核通过渠道经理入驻申请，已创建渠道「${result.teamName}」`
          : '驳回渠道经理入驻申请',
        meta: {
          申请ID: result.application.id,
          申请手机号: result.application.phoneMasked,
          审核结果: approved ? '通过' : '驳回',
          渠道名称: result.teamName || result.application.teamName || '未填写',
          新建渠道ID: result.managerId || '无',
          驳回原因: result.application.rejectReason || '无',
        },
      }),
    })

    sendSuccess(res, result, approved ? '审核通过，该手机号可用短信验证码登录' : '已驳回入驻申请')
  } catch (error) {
    if (error instanceof AppError) {
      sendError(res, error.message, error.code, error.statusCode)
      return
    }
    sendServerError(res, error, '审核入驻申请失败')
  }
}

/**
 * GET /admin/manager-applications/:id/documents/:kind/download（仅管理员）
 * 证照走鉴权下载，不暴露任何静态 URL 与存储路径。
 */
export async function adminDownloadManagerApplicationDocument(
  req: Request,
  res: Response
): Promise<void> {
  const id = req.params.id as string
  const kind = req.params.kind as ManagerApplicationDocKind

  try {
    if (kind !== 'license' && kind !== 'idcard') {
      sendError(res, '证照类型不正确', 400)
      return
    }

    const doc = await managerApplicationService.getDocument(id, kind)
    const filePath = resolveManagerApplicationDocPath(doc.storageKey)
    if (!filePath || !existsSync(filePath)) {
      sendError(res, '证照文件不存在', 404)
      return
    }

    const fileName = basename(doc.fileName || doc.storageKey)
    res.setHeader('Content-Type', doc.mime || 'application/octet-stream')
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`
    )

    const stream = createReadStream(filePath)
    stream.on('error', (error) => {
      logger.error('[manager-application] 证照读取失败', {
        applicationId: id,
        kind,
        error: getErrorMessage(error),
      })
      if (!res.headersSent) {
        sendError(res, '证照文件读取失败', 500)
      } else {
        res.end()
      }
    })
    stream.pipe(res)
  } catch (error) {
    if (error instanceof AppError) {
      sendError(res, error.message, error.code, error.statusCode)
      return
    }
    sendServerError(res, error, '下载证照失败')
  }
}
