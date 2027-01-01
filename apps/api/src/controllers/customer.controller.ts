import { Request, Response, NextFunction } from 'express'
import { parsePage, parsePageSize } from '../utils/pagination.js'
import { unlink } from 'fs/promises'
import { getErrorMessage } from '@promo/shared'
import { sendSuccess, sendError, AppError, ErrorCode, HttpStatus, asyncHandler } from '../utils/response.js'
import { validateImageFile } from '../utils/imageProcessor.js'
import logger from '../utils/logger.js'
import { logAdminOperation } from '../utils/auditLog.js'
import { buildAuditDetail } from '../utils/auditDetail.js'
import {
  readCustomersPaged,
  readCustomersForExport,
  readCustomerById,
  readCustomerByGroupName,
  readCustomerByGroupNameKey,
  readCustomerByTeamUserId,
  readCustomersByGroupNames,
  readUser,
  insertCustomer,
  updateCustomer,
  deleteCustomer,
  applyCustomerImport,
  readTeamNamesByIds,
  readPaymentQrFilesByIds,
  type PaymentQrFileRow,
  type CustomerListParams,
  type CustomerRecord,
} from '../data/index.js'
import {
  buildCustomerImportPlan,
  normalizePayMethod,
  parseSearchCount,
  MAX_IMPORT_ROWS,
  PAY_METHOD_LABELS,
  type ImportMode,
} from '../utils/customerImport.js'
import { teamNameKeyOf } from '../services/TeamNameService.js'
import { cleanupCustomerQrFiles } from '../services/CustomerQrCleanupService.js'

const CUSTOMER_STATUSES = new Set(['active', 'disabled'])
const STATUS_LABELS: Record<string, string> = { active: '启用', disabled: '停用' }

const toText = (value: unknown): string => (value === null || value === undefined ? '' : String(value).trim())
const payMethodLabel = (value?: string): string => PAY_METHOD_LABELS[value as keyof typeof PAY_METHOD_LABELS] || value || '-'
const statusLabel = (value?: string): string => STATUS_LABELS[value || ''] || value || '-'

function readFilters(req: Request): CustomerListParams {
  const keyword = toText(req.query.keyword)
  const payMethod = toText(req.query.payMethod)
  const status = toText(req.query.status)
  // 排序白名单：目前只开放使用次数；其余列保持默认排序
  const sortBy = toText(req.query.sortBy)
  const sortOrder = toText(req.query.sortOrder)
  return {
    keyword: keyword || undefined,
    payMethod: payMethod ? normalizePayMethod(payMethod) || undefined : undefined,
    status: CUSTOMER_STATUSES.has(status) ? status : undefined,
    sortBy: sortBy === 'searchCount' ? 'searchCount' : undefined,
    sortOrder: sortOrder === 'asc' ? 'asc' : sortOrder === 'desc' ? 'desc' : undefined,
  }
}

interface CustomerPayload {
  groupName: string
  contactName: string
  payMethod: string
  cardNo: string
  status: string
  searchCount: number
  alipayAccount: string
}

function validatePayload(body: Record<string, unknown>): CustomerPayload {
  const groupName = toText(body.groupName)
  const contactName = toText(body.contactName)
  const cardNo = toText(body.cardNo)
  const status = toText(body.status) || 'active'

  if (!groupName) {
    throw new AppError('群号简称不能为空', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
  }
  if (groupName.length > 200) {
    throw new AppError('群号简称最多 200 字', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
  }
  if (!contactName) {
    throw new AppError('对接人不能为空', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
  }
  if (contactName.length > 200) {
    throw new AppError('对接人最多 200 字', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
  }
  if (cardNo.length > 500) {
    throw new AppError('卡号/备注最多 500 字', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
  }
  const payMethod = normalizePayMethod(body.payMethod)
  if (!payMethod) {
    throw new AppError('收款方式仅支持支付宝/微信/USDT', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
  }
  if (!CUSTOMER_STATUSES.has(status)) {
    throw new AppError('客户状态不合法', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
  }
  const searchCount = parseSearchCount(body.searchCount)
  if (searchCount === undefined) {
    throw new AppError('使用次数必须是非负整数', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
  }

  const alipayAccount = toText(body.alipayAccount)
  if (alipayAccount.length > 100) {
    throw new AppError('支付宝号码最多 100 字', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
  }

  return {
    groupName,
    contactName,
    payMethod,
    cardNo,
    status,
    searchCount: searchCount ?? 0,
    alipayAccount,
  }
}

/**
 * 「临时数据」判定：卡片未绑定团队用户、绑定的用户已不存在，
 * 或用户当前团队名与卡片团队名不一致（按团队名比较键归一化），都视为对不上团队名单。
 */
function isTemporaryCard(customer: CustomerRecord, teamName?: string): boolean {
  if (!customer.teamUserId) return true
  if (teamName === undefined) return true
  return teamNameKeyOf(teamName) !== teamNameKeyOf(customer.groupName)
}

/** 收款码文件在公开目录下的访问地址；文件记录缺失时返回空串 */
function qrFileUrl(fileId: string | null | undefined, files: Map<string, PaymentQrFileRow>): string {
  const file = fileId ? files.get(fileId) : undefined
  return file ? `/uploads/qrcodes/${file.fileName}` : ''
}

function toListItem(
  customer: CustomerRecord,
  isTemporary: boolean,
  qrFiles: Map<string, PaymentQrFileRow>
) {
  const alipayQrUrl = qrFileUrl(customer.alipayQrFileId, qrFiles)
  const wechatQrUrl = qrFileUrl(customer.wechatQrFileId, qrFiles)
  return {
    id: customer.id,
    groupName: customer.groupName,
    contactName: customer.contactName,
    payMethod: customer.payMethod,
    payMethodLabel: payMethodLabel(customer.payMethod),
    cardNo: customer.cardNo,
    // 用户端填写的支付宝号码，管理端卡片直接展示
    alipayAccount: customer.alipayAccount || '',
    // 旧字段：历史导入/管理端换码写入的单个收款码
    qrCodeUrl: customer.qrCodeUrl || '',
    // 团队在用户端自行上传的两个收款码
    alipayQrUrl,
    wechatQrUrl,
    hasQrCode: !!(customer.qrCodeUrl || alipayQrUrl || wechatQrUrl),
    isTemporary,
    searchCount: customer.searchCount,
    status: customer.status,
    statusLabel: statusLabel(customer.status),
    source: customer.source,
    createdAt: customer.createdAt,
    updatedAt: customer.updatedAt,
  }
}

// ============================================
// 客户档案管理（仅管理端）
// ============================================

export const getCustomers = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const page = parsePage(req.query.page)
    const pageSize = parsePageSize(req.query.pageSize, 10)
    const result = await readCustomersPaged({ ...readFilters(req), page, pageSize })
    // 一次批量读取本页卡片绑定的团队用户，避免逐卡查询
    const teamNames = await readTeamNamesByIds(
      result.list.map((customer) => customer.teamUserId || '')
    )
    // 同样批量取回收款码文件名，拼出用户端上传的图片地址
    const qrFileList = await readPaymentQrFilesByIds(
      result.list.flatMap((customer) => [customer.alipayQrFileId, customer.wechatQrFileId]).filter(
        (fileId): fileId is string => !!fileId
      )
    )
    const qrFiles = new Map(qrFileList.map((file) => [file.id, file]))

    sendSuccess(
      res,
      {
        list: result.list.map((customer) =>
          toListItem(
            customer,
            isTemporaryCard(
              customer,
              customer.teamUserId ? teamNames.get(customer.teamUserId) : undefined
            ),
            qrFiles
          )
        ),
        total: result.total,
        page,
        pageSize,
      },
      '获取成功'
    )
  }
)

/**
 * 按团队读取收款卡（只读）。
 * 优先按 teamUserId 绑定关系查；未绑定的历史卡再按团队名比较键兜底。
 * 只返回该团队对应的一张卡，不涉及其他团队数据。
 */
export const getCustomerByTeam = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const userId = toText(req.params.userId)
    if (!userId) {
      throw new AppError('团队 ID 不能为空', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
    }

    const user = await readUser(userId)
    if (!user) {
      throw new AppError('团队不存在', ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND)
    }
    const teamName = toText(user.teamName)

    const customer =
      (await readCustomerByTeamUserId(userId)) ||
      (teamName ? await readCustomerByGroupNameKey(teamNameKeyOf(teamName)) : null)

    if (!customer) {
      sendSuccess(res, { card: null }, '该团队尚未创建收款信息')
      return
    }

    const qrFileList = await readPaymentQrFilesByIds(
      [customer.alipayQrFileId, customer.wechatQrFileId].filter(
        (fileId): fileId is string => !!fileId
      )
    )
    const qrFiles = new Map(qrFileList.map((file) => [file.id, file]))

    sendSuccess(
      res,
      { card: toListItem(customer, isTemporaryCard(customer, teamName), qrFiles) },
      '获取成功'
    )
  }
)

export const createCustomer = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const payload = validatePayload((req.body || {}) as Record<string, unknown>)

    const existing = await readCustomerByGroupName(payload.groupName)
    if (existing) {
      throw new AppError('该群号简称已存在', ErrorCode.CONFLICT, HttpStatus.CONFLICT)
    }

    const id = await insertCustomer({
      ...payload,
      source: 'manual',
      createdBy: req.user?.id || '',
    })

    await logAdminOperation(req, {
      operationType: 'create',
      targetType: 'customer',
      targetId: id,
      targetName: payload.groupName,
      detail: buildAuditDetail({
        summary: '新增客户档案',
        meta: {
          对接人: payload.contactName,
          收款方式: payMethodLabel(payload.payMethod),
          使用次数: payload.searchCount,
        },
      }),
    })

    sendSuccess(res, { id }, '新增成功')
  }
)

export const updateCustomerById = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const id = req.params.id as string
    const current = await readCustomerById(id)
    if (!current) {
      throw new AppError('客户不存在', ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND)
    }

    const body = (req.body || {}) as Record<string, unknown>
    // 更新允许只传变更字段；缺省字段沿用库中原值后再统一校验
    const payload = validatePayload({
      groupName: body.groupName ?? current.groupName,
      contactName: body.contactName ?? current.contactName,
      payMethod: body.payMethod ?? current.payMethod,
      cardNo: body.cardNo ?? current.cardNo,
      status: body.status ?? current.status,
      searchCount: body.searchCount ?? current.searchCount,
      alipayAccount: body.alipayAccount ?? current.alipayAccount ?? '',
    })

    if (payload.groupName !== current.groupName) {
      const conflict = await readCustomerByGroupName(payload.groupName)
      if (conflict && conflict.id !== id) {
        throw new AppError('该群号简称已存在', ErrorCode.CONFLICT, HttpStatus.CONFLICT)
      }
    }

    // 已绑定团队的收款卡：管理端只允许纠正收款人姓名与支付宝号码，其余字段由团队自行维护
    const teamNames = await readTeamNamesByIds([current.teamUserId || ''])
    const temporary = isTemporaryCard(
      current,
      current.teamUserId ? teamNames.get(current.teamUserId) : undefined
    )
    if (!temporary) {
      const changedOtherFields =
        payload.groupName !== current.groupName ||
        payload.payMethod !== current.payMethod ||
        payload.cardNo !== current.cardNo ||
        payload.status !== current.status ||
        payload.searchCount !== current.searchCount
      if (changedOtherFields) {
        throw new AppError(
          '已绑定团队的收款卡仅支持修改收款人姓名与支付宝号码',
          ErrorCode.FORBIDDEN,
          HttpStatus.FORBIDDEN
        )
      }
    }

    await updateCustomer(id, {
      groupName: payload.groupName,
      contactName: payload.contactName,
      payMethod: payload.payMethod,
      cardNo: payload.cardNo,
      status: payload.status,
      searchCount: payload.searchCount,
      alipayAccount: payload.alipayAccount,
    })

    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'customer',
      targetId: id,
      targetName: payload.groupName,
      detail: buildAuditDetail({
        summary: '编辑客户档案',
        changes: [
          { field: 'groupName', label: '群号简称', from: current.groupName, to: payload.groupName },
          { field: 'contactName', label: '对接人', from: current.contactName, to: payload.contactName },
          {
            field: 'payMethod',
            label: '收款方式',
            from: payMethodLabel(current.payMethod),
            to: payMethodLabel(payload.payMethod),
          },
          { field: 'cardNo', label: '卡号/备注', from: current.cardNo || '-', to: payload.cardNo || '-' },
          {
            field: 'alipayAccount',
            label: '支付宝号码',
            from: current.alipayAccount || '-',
            to: payload.alipayAccount || '-',
          },
          { field: 'searchCount', label: '使用次数', from: current.searchCount, to: payload.searchCount },
          { field: 'status', label: '状态', from: statusLabel(current.status), to: statusLabel(payload.status) },
        ],
      }),
    })

    sendSuccess(res, null, '更新成功')
  }
)

export const deleteCustomerById = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const id = req.params.id as string
    const current = await readCustomerById(id)
    if (!current) {
      throw new AppError('客户不存在', ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND)
    }

    await deleteCustomer(id)

    // 收款码资源清理尽力而为：失败只记日志，不影响删卡结果
    try {
      await cleanupCustomerQrFiles(current)
    } catch (error) {
      logger.warn('[API] 删除客户后清理收款码失败', {
        customerId: id,
        error: getErrorMessage(error),
      })
    }

    await logAdminOperation(req, {
      operationType: 'delete',
      targetType: 'customer',
      targetId: id,
      targetName: current.groupName,
      detail: buildAuditDetail({
        summary: '删除客户档案',
        meta: { 对接人: current.contactName, 使用次数: current.searchCount },
      }),
    })

    sendSuccess(res, null, '删除成功')
  }
)

/** 允许写入的收款码地址：仅本服务收款码上传目录产出的相对路径 */
const QRCODE_URL_PATTERN = /^\/uploads\/qrcodes\/[A-Za-z0-9_-]+\.(?:png|jpe?g|webp)$/i

export const updateCustomerQrcode = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const id = req.params.id as string
    const current = await readCustomerById(id)
    if (!current) {
      throw new AppError('客户不存在', ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND)
    }

    const url = toText((req.body as { url?: unknown } | undefined)?.url)
    if (!url) {
      throw new AppError('收款码地址不能为空', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
    }
    if (url.length > 1000 || !QRCODE_URL_PATTERN.test(url)) {
      throw new AppError('收款码地址不合法', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
    }

    await updateCustomer(id, { qrCodeUrl: url })

    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'customer',
      targetId: id,
      targetName: current.groupName,
      detail: buildAuditDetail({
        summary: '更新客户收款码',
        meta: { 收款码: url, 原收款码: current.qrCodeUrl || '无' },
      }),
    })

    sendSuccess(res, { url }, '收款码已更新')
  }
)

/** 文件已落盘但校验不通过时清理，避免留下半成品文件 */
const removeUploadedFile = async (filePath?: string): Promise<void> => {
  if (!filePath) return
  try {
    await unlink(filePath)
  } catch (error) {
    logger.warn('[API] 删除收款码临时文件失败', { path: filePath, error: getErrorMessage(error) })
  }
}

/**
 * 收款码图片上传：保留原图（不走封面裁剪，裁剪会破坏二维码）。
 * 校验失败返回可定位的 reason，成功返回可直接回写的 /uploads 地址。
 */
export const uploadCustomerQrcode = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const file = req.file
    if (!file) {
      sendError(res, '请选择收款码图片', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST, { reason: 'NO_FILE' })
      return
    }

    const validation = validateImageFile(file)
    if (!validation.valid) {
      await removeUploadedFile(file.path)
      sendError(res, validation.error as string, ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST, {
        reason: validation.reason,
      })
      return
    }

    sendSuccess(res, { url: `/uploads/qrcodes/${file.filename}` }, '上传成功')
  }
)

/**
 * 批量导入：dryRun=true 只返回预览统计，不落库。
 * 增量合并，不清空既有数据；按群号简称判重。
 */
export const importCustomers = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const body = (req.body || {}) as {
      rows?: unknown
      mode?: unknown
      dryRun?: unknown
    }
    const rows = body.rows

    if (!Array.isArray(rows)) {
      throw new AppError('导入数据格式错误：rows 必须是数组', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
    }
    if (rows.length === 0) {
      throw new AppError('没有可导入的数据', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
    }
    if (rows.length > MAX_IMPORT_ROWS) {
      throw new AppError(`单次最多导入 ${MAX_IMPORT_ROWS} 行，请拆分文件后重试`, ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
    }

    const mode: ImportMode = body.mode === 'skip' ? 'skip' : 'overwrite'
    const dryRun = body.dryRun === true

    const groupNames = rows
      .map((row) => toText((row as { groupName?: unknown } | null)?.groupName))
      .filter(Boolean)
    const existing = await readCustomersByGroupNames(groupNames)
    const plan = buildCustomerImportPlan(rows, existing, mode)

    if (!dryRun) {
      await applyCustomerImport(
        {
          toCreate: plan.toCreate.map((row) => ({
            groupName: row.groupName,
            contactName: row.contactName,
            payMethod: row.payMethod,
            cardNo: row.cardNo,
            searchCount: row.searchCount ?? 0,
            source: 'import',
          })),
          toUpdate: plan.toUpdate.map((row) => ({
            id: row.id,
            contactName: row.contactName,
            payMethod: row.payMethod,
            cardNo: row.cardNo,
            searchCount: row.effectiveSearchCount,
          })),
        },
        req.user?.id || ''
      )

      await logAdminOperation(req, {
        operationType: 'create',
        targetType: 'customer',
        targetId: '',
        targetName: '客户档案批量导入',
        detail: buildAuditDetail({
          summary: `导入完成（${mode === 'skip' ? '跳过同名' : '覆盖同名'}）`,
          meta: {
            新增: plan.toCreate.length,
            更新: plan.toUpdate.length,
            跳过: plan.skipped.length,
            错误: plan.errors.length,
          },
        }),
      })
    }

    sendSuccess(
      res,
      {
        dryRun,
        mode,
        totalRows: plan.totalRows,
        created: plan.toCreate.length,
        updated: plan.toUpdate.length,
        skipped: plan.skipped.length,
        errors: plan.errors.length,
        errorRows: plan.errors,
        skippedRows: plan.skipped,
      },
      dryRun ? '预览完成' : '导入完成'
    )
  }
)

/** 导出：返回与列表同一套筛选条件下的全量数据（上限 10000 行），由前端生成 Excel */
export const exportCustomers = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const result = await readCustomersForExport(readFilters(req))
    sendSuccess(
      res,
      {
        list: result.list.map((customer) => ({
          id: customer.id,
          groupName: customer.groupName,
          contactName: customer.contactName,
          payMethod: customer.payMethod,
          payMethodLabel: payMethodLabel(customer.payMethod),
          cardNo: customer.cardNo,
          hasQrCode: !!(customer.qrCodeUrl || customer.alipayQrFileId || customer.wechatQrFileId),
          searchCount: customer.searchCount,
        })),
        total: result.total,
        truncated: result.truncated,
      },
      '获取成功'
    )
  }
)
