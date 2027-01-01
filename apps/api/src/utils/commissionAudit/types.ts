/**
 * 佣金「AI 一键审单」类型定义
 *
 * 截图识别的每个字段都必须能追溯到截图原文；识别不出/格式不合法的字段
 * 进 lowConfidenceFields，由前端显式标黄，绝不静默猜测。
 */

/** 截图识别出的单行明细（仅来自截图，不含任何库内推断） */
export interface CommissionAuditRow {
  /** 批次内唯一行标识：`${imageIndex}-${rowIndex}` */
  rowKey: string
  /** 第几张截图（0 起） */
  imageIndex: number
  /** 表格内数据行号（0 起） */
  rowIndex: number
  /** 序号：仅用于展示与人工核对，OCR 常把序号与相邻列粘连，异常时进 warnings */
  seqNo: string
  /** 券商名称原样，如「国投证券股份有限公司」 */
  brokerName: string
  /** 归一化券商短名，如「国投证券」，用于与佣金记录的选项（optionLabel）比对 */
  brokerKey: string
  /** 券商营业部名称 */
  branchName: string
  /** 券商编号 */
  brokerCode: string
  /** 券商营业部编号 */
  branchCode: string
  /** 客户名称原样（截图为脱敏值，如「鲁*锋」） */
  customerName: string
  /** 银行卡号原样（截图为脱敏值，如「62170012900****3664」） */
  bankCardNo: string
  /** 保证金账号（业务上等同资金账号）原样（截图为脱敏值） */
  marginAccount: string
  /** 开户日期原样（YYYYMMDD） */
  openDate: string
  /** 营销人员编号 */
  salespersonCode: string
  /**
   * 手机号（渠道「合格数据清单」才有）：常为可见段形式（`137****0485`、`135-7621`），
   * 与库内明文手机号按可见段比对，是渠道清单场景下最可靠的区分键。
   */
  phone?: string
  /** 渠道清单的「数据反馈」列（合格 / 无数据…）：非「合格」的行不允许进入审核 */
  feedback?: string
  /** 渠道清单的「项目名称」列（如「中行三方一拖三数据单」）：库内无券商维度时用于按产品匹配 */
  projectName?: string
  /** 数据来源：截图识别 / 粘贴 / CSV 导入，仅用于预览标注，不参与匹配 */
  source?: 'image' | 'paste' | 'csv'
  /** 截图含金额列时才有值；本券商报表无金额列，此时为 null */
  amount: number | null
  /** 识别置信度偏低/格式不合法的字段中文名（空数组表示全部通过格式校验） */
  lowConfidenceFields: string[]
  /**
   * 经过「确定性还原」的字段中文名：值仍然来自截图，只是被 OCR 放进了相邻单元格
   * （如客户名称被并进「券商营业部名称」），还原后会显式标注来源供人工核对。
   */
  recoveredFields?: string[]
  /**
   * 列结构问题：续页（无表头）的列数与表头页不一致时给出具体差异，
   * 该页所有行都禁止自动勾选，必须人工核对。
   */
  structureIssue?: string
  /** 行级提醒（如序号粘连、字段缺失） */
  warnings: string[]
  /** 该行拼回的原文，供人工排查 */
  rawText: string
}

/**
 * 匹配结果状态：
 * - matched          唯一命中，可勾选审核
 * - suggested        唯一命中但用了兜底规则（金额/时间/账号），必须人工确认
 * - ambiguous        多条命中且库内缺卡号/资金账号，无法区分（信息不足，需人工核对）
 * - conflict         唯一候选但字段冲突（如库内资金账号与截图不一致）
 * - not_found        本渠道待审核记录里没有候选
 * - already_reviewed 命中的记录已审核/已发放/已驳回（常见于重复上传同一张截图）
 * - duplicate        同一佣金记录被本批多条截图数据命中，全部转人工
 * - reject           唯一命中且「数据反馈」为无数据：预置为驳回，确认后执行驳回
 */
export type CommissionAuditMatchStatus =
  | 'matched'
  | 'suggested'
  | 'ambiguous'
  | 'conflict'
  | 'not_found'
  | 'already_reviewed'
  | 'duplicate'
  | 'reject'

/** 候选佣金记录摘要（用于人工挑选与结果核对） */
export interface CommissionAuditCandidate {
  orderId: string
  productName: string
  optionLabel: string
  userName: string
  /** 库内资金账号（多数历史订单为空，空串表示无法用于比对） */
  fundAccount: string
  amount: number
  status: string
  createdAt: string
}

/** 单行匹配结果 */
export interface CommissionAuditMatch {
  status: CommissionAuditMatchStatus
  /** matched/suggested 时的命中订单；其余状态为 null */
  orderId: string | null
  /** 命中的字段中文名，如 ['券商名称','客户名称'] */
  matchedFields: string[]
  /** 结果说明（前端直接展示） */
  reason: string
  /** 候选订单（最多 5 条），供人工挑选 */
  candidates: CommissionAuditCandidate[]
  /** 是否使用了兜底规则（兜底命中的行默认不勾选） */
  fallback: boolean
  /** status='reject' 时的驳回原因（来自截图「数据反馈」，如「无数据」） */
  rejectReason?: string
}

/** 预览行 = 识别明细 + 匹配结果 */
export interface CommissionAuditPreviewRow extends CommissionAuditRow, CommissionAuditMatch {}

export interface CommissionAuditSummary {
  total: number
  matched: number
  suggested: number
  ambiguous: number
  conflict: number
  notFound: number
  alreadyReviewed: number
  duplicate: number
  /** 待驳回（数据反馈=无数据且唯一命中） */
  reject: number
}

/** 单张截图的识别概况 */
export interface CommissionAuditImage {
  fileName: string
  width: number
  height: number
  /** 是否识别到表格结构 */
  tableFound: boolean
  rowCount: number
  /** 私有存储文件名（不含目录），仅服务端使用 */
  storageKey: string
  /** 内容指纹，用于重复上传检测 */
  fileHash: string
}

/** 匹配池覆盖范围（历史订单可能不在池内，必须显式告知） */
export interface CommissionAuditPoolInfo {
  /** 匹配池上限（最近 N 单） */
  limit: number
  /** 该渠道经理名下参与匹配的订单总数 */
  total: number
  /** 是否有更早的订单未进入匹配池 */
  poolTruncated: boolean
  /** 本次按截图关键字段从池外精确补查补回的订单数 */
  supplemented: number
  /** 池外补查自身是否触顶（条件过宽，补查结果被截断） */
  supplementTruncated: boolean
}

export interface CommissionAuditAnalyzeResult {
  batchToken: string
  expiresAt: number
  summary: CommissionAuditSummary
  rows: CommissionAuditPreviewRow[]
  images: CommissionAuditImage[]
  /** 实际使用的表头来源（0 起，多图续页共用这套列映射）；未识别到表头为 null */
  headerImageIndex: number | null
  /** 批次级提醒：识别质量、重复上传、忽略的重复图片等 */
  warnings: string[]
  /** 匹配池是否被上限截断：前端需显著提示「匹配范围受限」 */
  poolTruncated: boolean
  /** 匹配池覆盖范围明细（上限/总数/补查数） */
  pool: CommissionAuditPoolInfo
}

/** 提交审核的单行入参：由操作者在预览里确认的「截图行 → 佣金记录」 */
export interface CommissionAuditCommitRowInput {
  rowKey: string
  orderId: string
}

export interface CommissionAuditCommitRowResult {
  rowKey: string
  orderId: string
  ok: boolean
  /** 结果码：OK / FAIL_*  */
  code: string
  message: string
  /** 成功时的订单摘要（客户 · 产品 · 金额），供操作日志使用 */
  orderSummary?: string
  /** 本行的执行动作：通过 / 驳回 */
  action?: 'approve' | 'reject'
}

export interface CommissionAuditCommitResult {
  results: CommissionAuditCommitRowResult[]
  summary: { success: number; failed: number }
}
