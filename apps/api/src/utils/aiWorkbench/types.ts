/**
 * AI 工作台类型定义（前后端共用的请求/响应结构 + 纯函数入参/出参）
 *
 * 设计约束：
 * - 不新增数据表/字段，全部复用 products 的既有字段（标题/描述/价格/状态/options）；
 * - 价格表 OCR 结果统一抽象为「带包围盒的词」列表，服务端阿里云与前端 tesseract
 *   都产出同一结构，解析逻辑只依赖这一份数据，便于单测与回归。
 */
import type { ProductOption } from '@promo/shared'

/** OCR 识别出的单个词/短语及其包围盒（像素坐标，左上原点） */
export interface OcrWord {
  text: string
  x0: number
  y0: number
  x1: number
  y1: number
  /** 置信度 0-100，缺省视为未知 */
  confidence?: number
}

/** 价格表 OCR 结果（前端本地识别或服务端阿里云识别） */
export interface SheetOcrPayload {
  width?: number
  height?: number
  words: OcrWord[]
}

/** 价格表中的一行订单 */
export interface SheetRow {
  /** 5-6 位订单编号，未识别到为空串 */
  orderNo: string
  /** 去掉日期/编号后的产品名称，如「财通不限三任意卡」 */
  productName: string
  /** 订单名称列原文，如「12.24-财通不限三任意卡-12299」 */
  rawName: string
  /** 单价，无法解析为 null */
  price: number | null
  /** 要求列文本 */
  requirement: string
  /** 结算方式列文本 */
  settlement: string
  /** 行中心 y 坐标，用于排序/排错 */
  y: number
  /** 券商（无表头位置布局才有），如「中泰证券」 */
  broker?: string
  /** 户类型/户数限制（无表头位置布局才有），如「限制3户」 */
  limitType?: string
  /** 卡种（无表头位置布局才有），如「任意卡」 */
  cardType?: string
  /**
   * 限定语：名称里的括号内容与高危尾缀（订阅版/开通otc/基金户/农行…）。
   * 同一「券商+户类型+卡种」下靠它区分不同产品（中泰不限三任意卡（订阅版）vs（开通otc））。
   */
  qualifier?: string
  /** 业务键「券商|户类型|卡种」或「券商|户类型|卡种|限定语」，无编号渠道的身份键 */
  businessKey?: string
  /** OCR 不可靠（名称疑似乱码/单元格置信度低）：该行禁止用于写库，只能转人工 */
  unreliable?: boolean
  /** 不可靠的具体原因，直接展示给渠道经理 */
  unreliableReason?: string
}

export type SheetNoteType = 'price_change' | 'offline' | 'file_replace' | 'new' | 'remark'

/**
 * 价格表版式：
 * - standard：带表头（订单名称/单价/要求/结算方式），行内有订单编号；
 * - positional：无表头，靠列位置与留白切列（序号/券商/户类型/卡种/单价/要求），行内无编号；
 * - tagged：带表头但列名是「项目名称/单价/交单格式/备注」，无编号，靠券商+限定语匹配。
 */
export type SheetFormat = 'standard' | 'positional' | 'tagged'

/**
 * 分组横幅（立返证券 / 数据证券 / 限三数据 / 建行数据 …）。
 * 只作区块标记：不产出行，也不报警告，仅用于预览展示与排错。
 */
export interface SheetSection {
  text: string
  /** 横幅中心 y 坐标，用于保持原文顺序 */
  y: number
}

/** 价格表底部备注（换资料/停单/新增/价格变动等） */
export interface SheetNote {
  type: SheetNoteType
  /** 备注原文 */
  text: string
  /** 备注中列出的产品名称（未匹配上表格行的也会保留） */
  names: string[]
  /** 匹配到的表格行编号 */
  orderNos: string[]
  /** 备注未列明具体产品（如「价格变动项，」） */
  appliesToAll: boolean
}

export interface SheetParseResult {
  /** 是否识别到表头（订单名称/单价/要求/结算方式） */
  headerFound: boolean
  rows: SheetRow[]
  notes: SheetNote[]
  warnings: string[]
  /** 价格表版式：standard=带表头标准格式，positional=无表头、有券商的六列格式，tagged=项目名称/交单格式/备注版式 */
  format?: SheetFormat
  /** 标题带里的排单日期，如「12.26-12.27」；无则缺省 */
  dateHint?: string
  /** 分组横幅（区块标记）：不产出行、不报警告 */
  sections?: SheetSection[]
  /** 整表 OCR 质量：low=词级置信度过低，本表数据整体不可信 */
  ocrQuality?: 'ok' | 'low'
}

/** 从文件名解析出的标题信息 */
export interface DocxTitleParts {
  /** 文件名（不含扩展名），已清洗 Mac 微信「(数字)」重名后缀，仅做空白与连字符归一化 */
  baseName: string
  /** 产品标题：去掉日期前缀与编号，保留「数据」段（立返单保留「立返」段）：12.4-财通…-数据-12299 → 财通…-数据 */
  title: string
  /** 5-6 位订单编号 */
  orderNo: string
  /** 去掉日期前缀、编号、「数据」段后的产品名称（立返段保留，数据单/立返单不合并） */
  productName: string
  /** 文件名日期前缀，如 12.24；无则为空串 */
  datePrefix: string
  /** 产品选项：产品名 + 编号（财通不限三任意卡-12299）；无编号时为产品名 */
  optionLabel: string
}

export type AiWorkbenchAction =
  | 'create'
  | 'update_price'
  | 'update_file'
  | 'update_price_file'
  /** 经理自己下架的产品被本次价格单/资料命中：只做重新上架（价格与资料可能都没变） */
  | 'republish'
  | 'offline'
  | 'skip'
  | 'manual'

/** 跳过类结果码（预览与提交共用） */
export type SkipCode = 'SKIP_USER' | 'SKIP_NOCHANGE' | 'SKIP_ALREADY_OFFLINE' | 'SKIP_NO_PRODUCT'

/** 需人工处理的结果码 */
export type ManualCode =
  | 'MANUAL_NO_SHEET_ROW'
  | 'MANUAL_PRICE_INVALID'
  | 'MANUAL_PRICE_DEDUCTION_INVALID'
  | 'MANUAL_ADMIN_OFFLINE'
  | 'MANUAL_TITLE_CONFLICT'
  | 'MANUAL_DOCX_INVALID'
  /** 无编号渠道：文档无法唯一匹配到价格单行（多个候选打平） */
  | 'MANUAL_AMBIGUOUS_ROW'
  /** 无编号渠道：文档完全没有匹配到价格单行 */
  | 'MANUAL_NO_MATCHED_ROW'
  /** 价格表该行 OCR 不可靠（名称疑似乱码/单元格置信度低），禁止用错字名称或价格写库 */
  | 'MANUAL_OCR_ROW_UNRELIABLE'
  /** 整张价格表截图识别质量过低（未解析出任何可信数据行） */
  | 'MANUAL_OCR_LOW_QUALITY'
  /** 分类关键词同时命中互斥分组（限三 / 不限三），需人工确认 */
  | 'MANUAL_CATEGORY_AMBIGUOUS'
  /** 服务器缺少 .doc 转换组件（LibreOffice），需另存为 .docx */
  | 'MANUAL_DOC_CONVERT_UNAVAILABLE'
  /** .doc 转换失败或文件损坏 */
  | 'MANUAL_DOC_CONVERT_FAILED'

/** 库内同编号产品（仅本服务消费的字段） */
export interface LibraryProduct {
  id: string
  title: string
  status: string
  price: number
  options: ProductOption[]
}

export interface DecisionInput {
  baseName: string
  /** 解析出的标题（未命中库内产品时使用） */
  parsedTitle: string
  orderNo: string
  productName: string
  /** 二维码解码链接，空串表示未识别 */
  link: string
  sheetRow: SheetRow | null
  noteTypes: SheetNoteType[]
  library: LibraryProduct | null
  /** 库内是否已有其它产品占用解析标题（创建前冲突预判） */
  titleTaken: boolean
  /** 全局单价扣减金额（分）；原始单价 − 该值后 <= 0 转人工 */
  priceDeductionCents: number
}

/** 无编号渠道：一个价格单行 + 挂在其下的多份资料 */
export interface PositionalDecisionInput {
  /** 业务键「券商|户类型|卡种」 */
  businessKey: string
  /** 未命中库内产品时使用的标题（券商-户类型简称-卡种） */
  title: string
  /** 价格单原始单价 */
  sheetPrice: number | null
  /** 同一业务键在价格表里出现多行且单价不一致 */
  priceConflict: boolean
  library: LibraryProduct | null
  /** 本次资料二维码链接（可能为空串） */
  links: string[]
  /** 本次资料份数 */
  docCount: number
  titleTaken: boolean
  priceDeductionCents: number
}

export interface DecisionResult {
  action: AiWorkbenchAction
  /** 跳过/人工处理的具体原因码；正常执行时为 null */
  code: SkipCode | ManualCode | null
  reasons: string[]
  warnings: string[]
  price: number | null
  priceChangePercent: number | null
  /** danger=变动超过 50%，需二次确认并高亮 */
  priceChangeLevel: 'none' | 'warn' | 'danger'
  finalTitle: string
  titleSource: 'library' | 'parsed'
  fileChanged: boolean
  /** 库内产品当前为下架态且本次有变更 → 更新后重新上架（管理员下架不在此列） */
  republish: boolean
  /** 库内产品已上架且本次有变更 → 提交时必须显式确认 */
  requiresPublishedConfirm: boolean
}
