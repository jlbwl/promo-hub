/**
 * 分类管理页共享纯函数：时间格式化、二维码图片处理、派单表构建与下载
 */
// O10：ExcelJS 改为导出时动态 import，避免约 973KB 库进入分类管理首屏包
import type ExcelJS from 'exceljs'
import { logger } from '@promo/shared/utils/logger'
import { formatDate } from '@promo/shared/utils/helpers'
import { ElMessage } from 'element-plus'
import type { Product, ProductCategory, ProductOption } from '@promo/shared/types'

// 二维码条目（/admin/qrcodes 返回结构）
export interface QrCodeItem {
  id: string
  url: string
  dataUrl: string
  isDefault: boolean
  createdAt: number
  centerText?: string
  topText?: string
}

// 格式化时间（shared 统一北京时区实现，秒级）
export const formatTime = (iso: string) => (iso ? formatDate(iso) : '--')

export type DispatchDateOption = 'today' | 'next'

// 派单日期统一按北京时间自然日计算（固定 UTC+8，避免浏览器/服务器时区差异）
export const getBeijingDateStr = (offsetDays = 0): string => {
  const beijingNow = new Date(Date.now() + 8 * 60 * 60 * 1000)
  beijingNow.setUTCDate(beijingNow.getUTCDate() + offsetDays)
  return `${beijingNow.getUTCFullYear()}-${String(beijingNow.getUTCMonth() + 1).padStart(2, '0')}-${String(beijingNow.getUTCDate()).padStart(2, '0')}`
}

// 派单日期：今天 / 明天（默认明天，与原有导出行为一致）
export const getDispatchDateStr = (option: DispatchDateOption = 'next'): string =>
  getBeijingDateStr(option === 'today' ? 0 : 1)

// 导出前清洗产品描述：去除所有 HTML 标签（含 img/br/p 等），只保留纯文字
export const stripHtmlTags = (html: string): string =>
  html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

// 在二维码图片上方/中心拼接文字后返回新的 dataUrl（无文字时原样返回）
export const addTextToQrCode = async (qrCodeDataUrl: string, topText: string, centerText: string): Promise<string> => {
  if (!topText && !centerText) {
    return qrCodeDataUrl
  }
  return new Promise((resolve) => {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      resolve(qrCodeDataUrl)
      return
    }

    const img = new Image()
    img.onload = () => {
      const padding = 30
      const textHeight = 30
      const totalHeight = img.height + (topText ? textHeight : 0) + padding * 2
      const totalWidth = Math.max(img.width, 260)

      canvas.width = totalWidth
      canvas.height = totalHeight

      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)

      let currentY = padding
      if (topText) {
        ctx.font = 'bold 16px Microsoft YaHei'
        ctx.fillStyle = '#000000'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(topText, canvas.width / 2, currentY + textHeight / 2)
        currentY += textHeight
      }

      const imgX = (canvas.width - img.width) / 2
      ctx.drawImage(img, imgX, currentY)

      if (centerText) {
        ctx.font = 'bold 14px Microsoft YaHei'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        const centerX = canvas.width / 2
        const centerY = currentY + img.height / 2

        const textWidth = ctx.measureText(centerText).width
        const bgPadding = 6
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(centerX - textWidth / 2 - bgPadding, centerY - 12, textWidth + bgPadding * 2, 24)

        ctx.fillStyle = '#000000'
        ctx.fillText(centerText, centerX, centerY)
      }

      resolve(canvas.toDataURL('image/png'))
    }
    img.onerror = () => {
      resolve(qrCodeDataUrl)
    }
    img.src = qrCodeDataUrl
  })
}

// 派单表列名：表格导出与图片导出同源同构（含「更新状态」）
export const DISPATCH_SHEET_HEADERS = ['产品分类', '产品名称', '推广', '更新状态', '产品描述'] as const

// 「产品描述」列单元格统一填充文案：表格导出与图片导出共用同一常量（同表头做法），
// 只改导出内容，产品实际描述（数据库、产品编辑页）不动；导出快照仍保存真实描述
export const DISPATCH_DESCRIPTION_TEXT = '按文件要求做单'

// 表格导出统一使用 Arial：Windows 与 macOS 均自带，中文由系统按脚本自动回退渲染；
// 不要使用 Microsoft YaHei / Calibri 等仅 Windows（或需装 Office）才有的字体，否则 Numbers 打开会提示替换字体
export const DISPATCH_FONT_NAME = 'Arial'

// 网格线弱化：ExcelJS 只写 style 时边框走默认纯黑，整表打印过于抢眼，统一改为浅灰
export const DISPATCH_GRID_COLOR = 'D9D9D9'

// 斑马纹：只给「正在上架」的数据行隔行填色，取下表头金色的极浅同色系，
// 与下架灰行（F7F7F7，整块灰底灰字）区分，避免两种底色混淆
export const DISPATCH_ZEBRA_FILL = 'FFF9E6'

/** 表体细网格线（浅灰）：每次返回新对象，避免同一引用被多个单元格样式复用 */
const gridBorder = (): Partial<ExcelJS.Borders> => ({
  top: { style: 'thin', color: { argb: `FF${DISPATCH_GRID_COLOR}` } },
  left: { style: 'thin', color: { argb: `FF${DISPATCH_GRID_COLOR}` } },
  bottom: { style: 'thin', color: { argb: `FF${DISPATCH_GRID_COLOR}` } },
  right: { style: 'thin', color: { argb: `FF${DISPATCH_GRID_COLOR}` } },
})

/**
 * ExcelJS 写出时会把 0 号字体（默认样式）固定为 Calibri 且带 scheme=minor（引用主题 Calibri），
 * macOS 不自带 Calibri，Numbers 仍会因此弹出字体替换提示。
 * 这里包装一次 prepareModel，在样式生成后把 0 号字体改写为 Arial 并去掉主题引用。
 */
const applyCrossPlatformDefaultFont = (workbook: ExcelJS.Workbook) => {
  type StylesModel = { fonts?: string[] }
  type WorkbookModelWithStyles = { styles?: { model?: StylesModel } }
  type XlsxInternals = { prepareModel: (model: WorkbookModelWithStyles, options?: unknown) => void }

  const xlsx = workbook.xlsx as unknown as XlsxInternals
  const prepareModel = xlsx.prepareModel.bind(xlsx)
  xlsx.prepareModel = (model, options) => {
    prepareModel(model, options)
    const fonts = model.styles?.model?.fonts
    if (!fonts?.length) return
    fonts[0] = fonts[0]
      .replace(/<scheme val="minor"\/>/g, '')
      .replace(/<name val="Calibri"\/>/g, `<name val="${DISPATCH_FONT_NAME}"/>`)
  }
}

// 「更新状态」标记：相对上一次导出发生的变化
export const UPDATE_STATUS = {
  NEW: '上新',
  UP: '涨价',
  DOWN: '降价',
  FILE: '换文件',
  OFFLINE: '下架',
} as const

// 派单表声明文案：表格导出与图片导出共用，保证两份文件内容一致
export const DISPATCH_DECLARATION = '声明：填写人需承诺所填信息已获授权，不侵犯他人合法权益；您提交的个人信息仅用于本次收集审核，我们承诺会严格保护您的隐私，不得将信息用于审核以外的任何用途，审核完毕也会定时删除清理。提交数据即表示您已充分理解并同意本条款，请自觉履行公民隐私保护义务，共同维护良好网络生态。'

// 派单数据行：表格导出与图片导出共用同一口径（分类名映射、清洗描述、按分类排序）
export interface DispatchRow {
  productId: string
  categoryName: string
  title: string
  price: number
  description: string
  /** 单选框组完整内容，用于和上一次导出快照逐项比对 */
  options: DispatchSnapshotOption[]
}

/** 单选框组内的可编辑字段（与 ProductOption 对齐，统一归一为字符串） */
export interface DispatchSnapshotOption {
  label: string
  limit: string
  redirectUrl: string
}

/** 导出快照条目：与变化判定所需字段严格对齐 */
export interface DispatchSnapshotItem {
  id: string
  categoryName: string
  title: string
  price: number
  description: string
  options: DispatchSnapshotOption[]
}

/** 本次导出相对上一次导出的差异 */
export interface DispatchDiff {
  /** productId → 更新状态文案（空字符串表示无变化） */
  statusById: Map<string, string>
  /** 上一次导出有、本次没有的产品（表尾灰行） */
  offlineRows: DispatchSnapshotItem[]
}

/** 归一化单选框组：只保留可编辑字段，统一转字符串，保持原顺序 */
export const normalizeOptions = (options?: ProductOption[]): DispatchSnapshotOption[] =>
  (options || []).map(option => ({
    label: String(option.label ?? '').trim(),
    limit: String(option.limit ?? '').trim(),
    redirectUrl: String(option.redirectUrl ?? '').trim(),
  }))

/** 分类完全无法解析时的兜底文案（仅在 id / value / 快照都拿不到名称后使用） */
export const UNCATEGORIZED_CATEGORY_NAME = '未分类'

/**
 * 分类名解析，口径与用户端一致并额外利用外键：
 * 1. categoryId → 分类表 id（AI 工作台按 id 写入，历史产品 category 可能为空）；
 * 2. category（value）→ 分类表 value（经理端表单按 value 写入）；
 * 3. categoryNameSnapshot（分类名快照，分类被归档后仍能解析）。
 * 都不命中才返回空串，由调用方兜底；不把英文 value 当名称输出。
 */
export const resolveProductCategoryName = (product: Product, categories: ProductCategory[]): string => {
  if (product.categoryId) {
    const byId = categories.find(category => category.id === product.categoryId)
    if (byId?.name) return byId.name
  }
  if (product.category) {
    const byValue = categories.find(category => category.value === product.category)
    if (byValue?.name) return byValue.name
  }
  return (product.categoryNameSnapshot || '').trim()
}

/** 未能解析出分类名的产品标题：导出前提示管理员，避免「未分类」掩盖数据问题 */
export const listUnresolvedCategoryTitles = (products: Product[], categories: ProductCategory[]): string[] =>
  products
    .filter(product => !resolveProductCategoryName(product, categories))
    .map(product => product.title)

export const buildDispatchRows = (products: Product[], categories: ProductCategory[]): DispatchRow[] => {
  return products
    .map((product: Product) => ({
      productId: product.id,
      categoryName: resolveProductCategoryName(product, categories) || UNCATEGORIZED_CATEGORY_NAME,
      title: product.title,
      price: product.price,
      description: stripHtmlTags(product.description || ''),
      options: normalizeOptions(product.options),
    }))
    .sort((a, b) => a.categoryName.localeCompare(b.categoryName, 'zh-CN'))
}

/** 价格折算为「分」，避免浮点误差；判定口径精确到分 */
const toCents = (price: number): number => Math.round(Number(price) * 100)

/** 单选框组逐项比对：新增/删除/修改任一可编辑字段均视为变化 */
const isOptionsChanged = (current: DispatchSnapshotOption[], previous: DispatchSnapshotOption[]): boolean => {
  if (current.length !== previous.length) return true
  return current.some((option, index) => {
    const prev = previous[index]
    return option.label !== prev.label
      || option.limit !== prev.limit
      || option.redirectUrl !== prev.redirectUrl
  })
}

/**
 * 计算本次导出相对上一次导出的差异。
 * 无基线（首次导出）时所有状态留空，且不产生下架行。
 */
export const computeDispatchDiff = (
  rows: DispatchRow[],
  baselineItems: DispatchSnapshotItem[] | null | undefined
): DispatchDiff => {
  const statusById = new Map<string, string>()
  if (!baselineItems || baselineItems.length === 0) {
    return { statusById, offlineRows: [] }
  }

  const baselineMap = new Map(baselineItems.map(item => [item.id, item]))
  const currentIds = new Set(rows.map(row => row.productId))

  rows.forEach((row) => {
    const baseline = baselineMap.get(row.productId)
    if (!baseline) {
      statusById.set(row.productId, UPDATE_STATUS.NEW)
      return
    }

    const marks: string[] = []
    const currentCents = toCents(row.price)
    const baselineCents = toCents(baseline.price)
    if (currentCents > baselineCents) marks.push(UPDATE_STATUS.UP)
    if (currentCents < baselineCents) marks.push(UPDATE_STATUS.DOWN)
    if (isOptionsChanged(row.options, baseline.options || [])) marks.push(UPDATE_STATUS.FILE)

    if (marks.length > 0) statusById.set(row.productId, marks.join('、'))
  })

  const offlineRows = baselineItems
    .filter(item => !currentIds.has(item.id))
    .sort((a, b) => a.categoryName.localeCompare(b.categoryName, 'zh-CN')
      || a.title.localeCompare(b.title, 'zh-CN'))

  return { statusById, offlineRows }
}

/** 由当前行构造本次导出快照条目 */
export const buildSnapshotItems = (rows: DispatchRow[]): DispatchSnapshotItem[] =>
  rows.map(row => ({
    id: row.productId,
    categoryName: row.categoryName,
    title: row.title,
    price: row.price,
    description: row.description,
    options: row.options,
  }))

/** 图片导出的行：在表格行基础上带上「更新状态」与是否为下架行 */
export interface DispatchImageRow extends DispatchRow {
  /** 「更新状态」列文案，空字符串表示无变化 */
  status: string
  /** 上次导出有、本次已下架的产品（表尾灰行） */
  offline: boolean
}

/** 图片导出与表格同一口径：当前行取差异标记，下架行追加到表尾 */
export const buildDispatchImageRows = (rows: DispatchRow[], diff?: DispatchDiff): DispatchImageRow[] => [
  ...rows.map(row => ({
    ...row,
    status: diff?.statusById.get(row.productId) || '',
    offline: false,
  })),
  ...(diff?.offlineRows || []).map(item => ({
    productId: item.id,
    categoryName: item.categoryName,
    title: item.title,
    price: item.price,
    description: item.description,
    options: item.options,
    status: UPDATE_STATUS.OFFLINE,
    offline: true,
  })),
]

// 构建派单表工作簿：声明行、标题行、按分类分组的表头与数据行、列宽
export const createDispatchWorkbook = async (
  products: Product[],
  categories: ProductCategory[],
  diff?: DispatchDiff,
  dateStr: string = getDispatchDateStr('next')
): Promise<ExcelJS.Workbook> => {
  const exceljsModule = await import('exceljs')

  const mappedProducts = buildDispatchRows(products, categories)

  const groupedProducts = mappedProducts.reduce((acc, product) => {
    if (!acc[product.categoryName]) {
      acc[product.categoryName] = []
    }
    acc[product.categoryName].push(product)
    return acc
  }, {} as Record<string, typeof mappedProducts>)

  // 版式基线：A4 纵向、一页宽；正文 12pt，避免 22pt 导致整表超出可打印宽度
  const FONT_NAME = DISPATCH_FONT_NAME
  const BODY_SIZE = 12
  const HEADER_SIZE = 13
  const TITLE_SIZE = 18
  const DECLARATION_SIZE = 10

  const workbook = new exceljsModule.Workbook()
  applyCrossPlatformDefaultFont(workbook)
  const worksheet = workbook.addWorksheet('派单表', {
    pageSetup: {
      paperSize: 9, // A4
      orientation: 'portrait',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 }
    }
  })

  // 「更新备注」列在产品数据模型中没有来源（Product 无备注字段），已移除；
  // 本次在「推广」与「产品描述」之间插入「更新状态」列（图片导出仍用 4 列常量）
  const headers = DISPATCH_SHEET_HEADERS

  const declaration = DISPATCH_DECLARATION
  const declarationRow = worksheet.addRow([declaration])
  worksheet.mergeCells('A1:E1')
  declarationRow.eachCell((cell) => {
    cell.font = {
      name: FONT_NAME,
      color: { argb: 'FFFF0000' },
      size: DECLARATION_SIZE
    }
    cell.alignment = {
      horizontal: 'left',
      vertical: 'middle',
      wrapText: true
    }
  })
  declarationRow.height = 46

  // 标题日期取用户选定值（今天/明天），其余版式文字保持不变
  const titleRow = worksheet.addRow([`金卢比网络产品表（${dateStr}）`])
  worksheet.mergeCells('A2:E2')
  titleRow.eachCell((cell) => {
    cell.font = {
      name: FONT_NAME,
      bold: true,
      size: TITLE_SIZE
    }
    cell.alignment = {
      horizontal: 'center',
      vertical: 'middle'
    }
  })
  titleRow.height = 30

  worksheet.headerFooter.oddFooter = `&L导出时间：${formatTime(new Date().toISOString())}&C第 &P 页 / 共 &N 页&R金卢比网络`

  const applyHeaderStyle = (row: ExcelJS.Row) => {
    row.eachCell((cell) => {
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFD700' }
      }
      cell.font = {
        name: FONT_NAME,
        bold: true,
        color: { argb: 'FF000000' },
        size: HEADER_SIZE
      }
      cell.alignment = {
        horizontal: 'center',
        vertical: 'middle',
        wrapText: true
      }
      cell.border = gridBorder()
    })
  }

  // 整表只保留一行表头，避免每个分类重复一次（打印时用 printTitlesRow 重复前 3 行）
  const headerRow = worksheet.addRow(headers)
  applyHeaderStyle(headerRow)
  headerRow.height = 24

  // 记录真正的数据行，列宽只按这些行统计（声明/标题等合并行的文本不应参与）
  const dataRows: ExcelJS.Row[] = []

  // 斑马纹只作用于「正在上架」的行：跨分类全局隔行计数（分类是合并列，不参与填色，
  // 否则合并块只能跟随首行底色，出现按分类跳变的色带）
  let onlineRowIndex = 0

  Object.keys(groupedProducts).forEach((categoryName) => {
    const groupProducts = groupedProducts[categoryName]
    const firstRowNumber = worksheet.rowCount + 1

    groupProducts.forEach((product, index) => {
      const striped = onlineRowIndex % 2 === 1
      onlineRowIndex += 1
      const dataRow = worksheet.addRow([
        index === 0 ? categoryName : null,
        product.title,
        product.price,
        diff?.statusById.get(product.productId) || '',
        DISPATCH_DESCRIPTION_TEXT
      ])
      // 数据行固定行高 25 磅，配合不换行的单行文本，避免行高随内容跳动
      dataRow.height = 25
      dataRows.push(dataRow)
      dataRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        cell.font = {
          name: FONT_NAME,
          size: BODY_SIZE
        }
        cell.alignment = {
          vertical: 'middle',
          horizontal: colNumber === 3 || colNumber === 4 || colNumber === 1 ? 'center' : 'left',
          // 固定行高下内容不换行，列宽由下方自适应逻辑保证能完整容纳
          wrapText: false
        }
        cell.border = gridBorder()
        // 分类列为纵向合并的维度列，保持白底；斑马纹铺在 B-E 数据列上
        if (striped && colNumber > 1) {
          cell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: `FF${DISPATCH_ZEBRA_FILL}` }
          }
        }
        if (colNumber === 3) {
          cell.numFmt = '¥#,##0.00'
        }
      })
    })

    // 仅当分组内多于一条产品时才合并分类列，避免 A10:A10 这类单格合并
    if (groupProducts.length > 1) {
      worksheet.mergeCells(`A${firstRowNumber}:A${worksheet.rowCount}`)
    }
  })

  // 下架行：表尾单独一块，按原分类排序；数据完全来自上次导出快照，整行灰字 + 极浅灰底
  const offlineRows = diff?.offlineRows || []
  if (offlineRows.length > 0) {
    const offlineGroups = offlineRows.reduce((acc, item) => {
      if (!acc[item.categoryName]) acc[item.categoryName] = []
      acc[item.categoryName].push(item)
      return acc
    }, {} as Record<string, DispatchSnapshotItem[]>)

    Object.keys(offlineGroups).forEach((categoryName) => {
      const groupItems = offlineGroups[categoryName]
      const firstRowNumber = worksheet.rowCount + 1

      groupItems.forEach((item, index) => {
        const dataRow = worksheet.addRow([
          index === 0 ? categoryName : null,
          item.title,
          item.price,
          UPDATE_STATUS.OFFLINE,
          DISPATCH_DESCRIPTION_TEXT
        ])
        dataRow.height = 25
        dataRows.push(dataRow)
        dataRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
          cell.font = {
            name: FONT_NAME,
            size: BODY_SIZE,
            color: { argb: 'FFA6A6A6' }
          }
          cell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFF7F7F7' }
          }
          cell.alignment = {
            vertical: 'middle',
            horizontal: colNumber === 3 || colNumber === 4 || colNumber === 1 ? 'center' : 'left',
            wrapText: false
          }
          cell.border = gridBorder()
          if (colNumber === 3) {
            cell.numFmt = '¥#,##0.00'
          }
        })
      })

      if (groupItems.length > 1) {
        worksheet.mergeCells(`A${firstRowNumber}:A${worksheet.rowCount}`)
      }
    })
  }

  // 12pt Microsoft YaHei 的实际显示宽度（96dpi）：中文全角 16px、半角字母/数字 9px
  const textPxWidth = (value: string): number =>
    Array.from(value).reduce((px, ch) => px + (ch.charCodeAt(0) > 127 ? 16 : 9), 0)

  const maxTextPx: number[] = [0, 0, 0, 0, 0]
  dataRows.forEach((row) => {
    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      if (colNumber > headers.length) return
      const text = cell.value == null ? '' : String(cell.value)
      maxTextPx[colNumber - 1] = Math.max(maxTextPx[colNumber - 1], textPxWidth(text))
    })
  })

  headers.forEach((header, index) => {
    maxTextPx[index] = Math.max(maxTextPx[index], textPxWidth(header))
  })

  // 列宽单位换算差异是「内容显示不全」的根因：Excel 按默认字体 Calibri 11 记 7px/单位，
  // WPS 实测约 6.5px/单位（同一 width 值渲染更窄）。按更保守的 6.5 反算并多留 1 个单位，
  // 保证两个阅读器都不裁剪；Excel 下会略宽一点。
  const WPS_PX_PER_UNIT = 6.5
  const columnMinWidths: number[] = [8, 24, 12, 12, 40]
  worksheet.columns.forEach((col, index) => {
    const min = columnMinWidths[index] || 20
    col.width = Math.max(Math.ceil(maxTextPx[index] / WPS_PX_PER_UNIT) + 1, min)
  })

  return workbook
}

// 将二维码追加到派单表末尾：最后一行合并 A-E 列，图片在合并单元格内水平/垂直居中
// （插入失败仅警告，不中断导出）
export const appendQrCodeToWorkbook = (workbook: ExcelJS.Workbook, qrCodeDataUrl: string) => {
  const worksheet = workbook.getWorksheet('派单表')
  if (!worksheet || !qrCodeDataUrl) return

  const qrCodeRow = worksheet.addRow([null, null, null, null, null])

  // 先给整行加样式和边框，再合并，保证合并区域四周都有与表体一致的细边框
  qrCodeRow.eachCell({ includeEmpty: true }, (cell) => {
    cell.alignment = {
      horizontal: 'center',
      vertical: 'middle'
    }
    cell.border = gridBorder()
  })

  try {
    const base64Data = qrCodeDataUrl.split(',')[1]
    const qrCodeImage = workbook.addImage({
      base64: base64Data,
      extension: 'png'
    })

    // 从 PNG 头同步读取原始宽高，保证二维码等比缩放不变形
    let naturalWidth = 0
    let naturalHeight = 0
    try {
      const binary = atob(base64Data.slice(0, 64))
      naturalWidth = ((binary.charCodeAt(16) << 24) | (binary.charCodeAt(17) << 16) | (binary.charCodeAt(18) << 8) | binary.charCodeAt(19)) >>> 0
      naturalHeight = ((binary.charCodeAt(20) << 24) | (binary.charCodeAt(21) << 16) | (binary.charCodeAt(22) << 8) | binary.charCodeAt(23)) >>> 0
    } catch {
      naturalWidth = 0
      naturalHeight = 0
    }

    // 目标宽度 240px（原 200px 在打印缩放后偏小），按原始比例换算高度
    const imgWidthPx = 240
    const imgHeightPx = naturalWidth > 0 && naturalHeight > 0
      ? Math.round(imgWidthPx * naturalHeight / naturalWidth)
      : imgWidthPx
    const paddingPx = 12

    // 行高 = 图片高 + 上下留白（磅 = 像素 * 0.75），保证图片完整落在最后一行内
    qrCodeRow.height = (imgHeightPx + paddingPx * 2) * 0.75
    worksheet.mergeCells(`A${qrCodeRow.number}:E${qrCodeRow.number}`)

    // 估算 A-E 合并区域的像素宽度（Excel 列宽单位 ≈ 7px，与默认字体 Calibri 11 一致）
    const colWidthToPx = (width?: number) => (width ? Math.round(width * 7) + 5 : 64)
    const mergedWidthPx = [1, 2, 3, 4, 5].reduce(
      (sum, col) => sum + colWidthToPx(worksheet.getColumn(col).width),
      0
    )
    const offsetXPx = Math.max((mergedWidthPx - imgWidthPx) / 2, 0)
    const pxToEmu = (px: number) => Math.round(px * 9525)

    // 关键修正：oneCellAnchor 的 colOff 必须落在起始列自身宽度内。
    // 线上文件写的是 col=0 + 397px，远超 A 列宽度，WPS 保存后把图片位置归一到 A 列右边缘（约 77px），
    // 二维码因此贴左、不是整表居中。这里把偏移拆成「列 + 列内剩余偏移」，保证 colOff 永远小于该列宽度。
    let anchorCol = 1
    let anchorColOffPx = offsetXPx
    while (anchorCol < 5) {
      const colPx = colWidthToPx(worksheet.getColumn(anchorCol).width)
      if (anchorColOffPx < colPx) break
      anchorColOffPx -= colPx
      anchorCol += 1
    }

    // 注意：ExcelJS 只认 nativeColOff/nativeRowOff，tl.colOff/rowOff 会被静默归零
    worksheet.addImage(qrCodeImage, {
      tl: {
        nativeCol: anchorCol - 1,
        nativeRow: qrCodeRow.number - 1,
        nativeColOff: pxToEmu(anchorColOffPx),
        nativeRowOff: pxToEmu(paddingPx)
      },
      ext: { width: imgWidthPx, height: imgHeightPx }
    } as unknown as Parameters<ExcelJS.Worksheet['addImage']>[1]) // 类型声明未覆盖 native 偏移，运行时支持
  } catch (error) {
    logger.error('Failed to add QR code to Excel:', error)
    ElMessage.warning('二维码插入失败')
  }

  // 二维码说明行（含用途与导出时间），避免渠道方拿到图后不知道用途/版本
  const captionRow = worksheet.addRow([`扫码开户 · 导出时间：${formatTime(new Date().toISOString())}`])
  captionRow.height = 18
  worksheet.mergeCells(`A${captionRow.number}:E${captionRow.number}`)
  captionRow.eachCell((cell) => {
    cell.font = {
      name: DISPATCH_FONT_NAME,
      size: 9,
      color: { argb: 'FF808080' }
    }
    cell.alignment = {
      horizontal: 'center',
      vertical: 'middle'
    }
  })

  // 打印区域覆盖到最后的说明行；第 2-3 行（标题/表头）作为重复表头，不重复声明行
  worksheet.pageSetup.printArea = `A1:E${captionRow.number}`
  worksheet.pageSetup.printTitlesRow = '2:3'
}

// 生成 xlsx 并触发浏览器下载
export const downloadWorkbook = async (workbook: ExcelJS.Workbook, fileName: string) => {
  const buffer = await workbook.xlsx.writeBuffer()
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  // Safari 在点击后立即释放 blob URL 可能中断下载，延迟释放
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// 触发文件下载（图片导出用）：优先转成 Blob URL，Safari 等对 data: URL 下载支持较差
export const downloadDataUrl = (dataUrl: string, fileName: string) => {
  let objectUrl = ''
  try {
    const [meta, base64] = dataUrl.split(',')
    if (base64) {
      const mime = /data:([^;]+)/.exec(meta)?.[1] || 'image/png'
      const binary = atob(base64)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
      objectUrl = URL.createObjectURL(new Blob([bytes], { type: mime }))
    }
  } catch {
    objectUrl = ''
  }

  const a = document.createElement('a')
  a.href = objectUrl || dataUrl
  a.download = fileName
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)

  if (objectUrl) {
    // 延迟释放，避免部分浏览器下载尚未读取完就被回收
    setTimeout(() => URL.revokeObjectURL(objectUrl), 10000)
  }
}

// 图片导出用：加载图片，失败返回 null（不阻塞导出）
const loadImage = (src: string): Promise<HTMLImageElement | null> =>
  new Promise((resolve) => {
    if (!src) {
      resolve(null)
      return
    }
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = src
  })

/**
 * 生成派单表图片（PNG dataUrl）：内容与表格导出同源同构——
 * 声明、标题、5 列表头、全部数据行（长文本自动换行、不截断）、下架灰行、二维码与扫码说明、导出时间；
 * 列名取自 DISPATCH_SHEET_HEADERS，列宽按列名映射取值，两者数量天然一致；分类列仅在该分类首行显示
 */
export const createDispatchImageDataUrl = async (
  products: Product[],
  categories: ProductCategory[],
  qrCodeDataUrl = '',
  dateStr: string = getDispatchDateStr('next'),
  diff?: DispatchDiff
): Promise<string> => {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''

  const rows = buildDispatchImageRows(buildDispatchRows(products, categories), diff)

  // 2 倍分辨率导出，保证图片在手机和高分屏上清晰（超长内容时自动降倍率，保证内容不丢）
  const WIDTH = 1200
  const PADDING = 40
  // 列宽（单位 px，合计 1120 = 1200 - 两侧留白）：新增「更新状态」后压缩分类/描述列，保证 5 列都可读
  const COLUMN_WIDTHS: Record<(typeof DISPATCH_SHEET_HEADERS)[number], number> = {
    产品分类: 130,
    产品名称: 260,
    推广: 130,
    更新状态: 140,
    产品描述: 460,
  }
  const columns = DISPATCH_SHEET_HEADERS.map(header => ({ header, width: COLUMN_WIDTHS[header] }))
  const COL_WIDTHS = columns.map(column => column.width)
  const TABLE_WIDTH = COL_WIDTHS.reduce((sum, width) => sum + width, 0)
  const FONT_FAMILY = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif'
  const BODY_FONT = `18px ${FONT_FAMILY}`
  const HEADER_FONT = `bold 20px ${FONT_FAMILY}`
  const TITLE_FONT = `bold 30px ${FONT_FAMILY}`
  const CAPTION_FONT = `14px ${FONT_FAMILY}`
  const DECLARATION_FONT = `14px ${FONT_FAMILY}`
  const LINE_HEIGHT = 26
  const DECLARATION_LINE_HEIGHT = 22
  const CELL_PADDING_X = 12
  const CELL_PADDING_Y = 10
  const HEADER_HEIGHT = 48
  const TITLE_HEIGHT = 84
  const CAPTION_HEIGHT = 56
  const QR_WIDTH = 240
  const QR_BLOCK_GAP = 24
  const QR_CAPTION_HEIGHT = 28

  // 按字符累加测量，中文按全角宽度自然换行
  const wrapText = (text: string, maxWidth: number, maxLines: number = Number.POSITIVE_INFINITY): string[] => {
    const chars = Array.from(text)
    const lines: string[] = []
    let line = ''
    for (let i = 0; i < chars.length; i += 1) {
      const next = line + chars[i]
      if (ctx.measureText(next).width <= maxWidth) {
        line = next
        continue
      }
      if (line) lines.push(line)
      line = chars[i]
      if (lines.length === maxLines) {
        let last = lines[maxLines - 1]
        while (last && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1)
        lines[maxLines - 1] = `${last}…`
        return lines
      }
    }
    if (line) lines.push(line)
    return lines.length ? lines : ['']
  }

  // 声明：与表格导出同一文案，整表宽度内换行，不截断
  ctx.font = DECLARATION_FONT
  const declarationLines = wrapText(DISPATCH_DECLARATION, TABLE_WIDTH)
  const declarationHeight = declarationLines.length * DECLARATION_LINE_HEIGHT + 16

  // 价格与表格「¥#,##0.00」保持一致：千分位 + 两位小数
  const formatPrice = (price: number): string =>
    `¥${(Number(price) || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

  // 数据行：所有列都完整换行显示（不再按行数省略），行高随内容增长；下架块单独成块，块首重新显示分类名
  ctx.font = BODY_FONT
  let previousCategory = ''
  let offlineBlockStarted = false
  // 斑马纹与表格导出口径一致：只给「正在上架」的行跨分类全局隔行计数，下架块不参与
  let onlineRowIndex = 0
  const layout = rows.map((row) => {
    if (row.offline && !offlineBlockStarted) {
      offlineBlockStarted = true
      previousCategory = ''
    }
    const showCategory = row.categoryName !== previousCategory
    previousCategory = row.categoryName
    const striped = row.offline ? false : onlineRowIndex % 2 === 1
    if (!row.offline) onlineRowIndex += 1

    const texts = [
      row.categoryName,
      row.title,
      formatPrice(row.price),
      row.status,
      DISPATCH_DESCRIPTION_TEXT,
    ]
    const cellLines = texts.map((text, index) =>
      wrapText(text, COL_WIDTHS[index] - CELL_PADDING_X * 2)
    )
    const lineCount = Math.max(...cellLines.map((lines) => lines.length), 1)
    return {
      texts,
      cellLines,
      showCategory,
      offline: row.offline,
      striped,
      height: Math.max(44, lineCount * LINE_HEIGHT + CELL_PADDING_Y * 2),
    }
  })

  const dataHeight = layout.reduce((sum, row) => sum + row.height, 0)
  const tableHeight = HEADER_HEIGHT + dataHeight

  // 二维码区块：与表格导出一致，居中放置二维码并附「扫码开户」说明
  const qrImage = await loadImage(qrCodeDataUrl)
  const qrHeight = qrImage ? Math.round(QR_WIDTH * qrImage.height / qrImage.width) : 0
  const qrBlockHeight = qrImage ? QR_BLOCK_GAP + qrHeight + QR_CAPTION_HEIGHT : 0

  const height = PADDING + declarationHeight + TITLE_HEIGHT + tableHeight + qrBlockHeight + CAPTION_HEIGHT + PADDING

  // 浏览器 canvas 有单边与总面积上限（iOS 约 16.7M 像素）：内容过长时降低倍率而不是截断内容
  const MAX_CANVAS_PX = 32000
  const MAX_CANVAS_AREA = 16000000
  const scale = Math.min(2, MAX_CANVAS_PX / height, Math.sqrt(MAX_CANVAS_AREA / (WIDTH * height)))
  canvas.width = Math.round(WIDTH * scale)
  canvas.height = Math.round(height * scale)
  ctx.scale(scale, scale)
  ctx.textBaseline = 'middle'

  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, WIDTH, height)

  // 声明（红色，左对齐，与表格首行一致）
  ctx.fillStyle = '#FF0000'
  ctx.font = DECLARATION_FONT
  ctx.textAlign = 'left'
  declarationLines.forEach((line, index) => {
    ctx.fillText(line, PADDING, PADDING + 8 + index * DECLARATION_LINE_HEIGHT + DECLARATION_LINE_HEIGHT / 2)
  })

  // 标题
  ctx.fillStyle = '#000000'
  ctx.font = TITLE_FONT
  ctx.textAlign = 'center'
  ctx.fillText(
    `金卢比网络产品表（${dateStr}）`,
    WIDTH / 2,
    PADDING + declarationHeight + TITLE_HEIGHT / 2
  )

  const tableLeft = PADDING
  const tableTop = PADDING + declarationHeight + TITLE_HEIGHT

  // 表头
  ctx.fillStyle = '#FFD700'
  ctx.fillRect(tableLeft, tableTop, TABLE_WIDTH, HEADER_HEIGHT)
  ctx.fillStyle = '#000000'
  ctx.font = HEADER_FONT
  ctx.textAlign = 'center'
  let headerX = tableLeft
  columns.forEach((column) => {
    ctx.fillText(column.header, headerX + column.width / 2, tableTop + HEADER_HEIGHT / 2)
    headerX += column.width
  })

  // 数据行：分类列按分类纵向合并（文字居中于该分类所有行），名称/描述左对齐并按实际换行行数垂直居中，
  // 长描述撑高整行且完整显示；分类/费用/更新状态居中；下架行整行「极浅灰底 + 灰字」
  let rowTop = tableTop + HEADER_HEIGHT
  const rowTops = layout.map((row) => {
    const top = rowTop
    rowTop += row.height
    return top
  })
  ctx.font = BODY_FONT
  layout.forEach((row, rowIndex) => {
    const top = rowTops[rowIndex]
    if (row.offline) {
      ctx.fillStyle = '#F7F7F7'
      ctx.fillRect(tableLeft, top, TABLE_WIDTH, row.height)
    } else if (row.striped) {
      // 与表格导出一致：斑马纹只铺数据列（B-E），分类合并列保持白底
      ctx.fillStyle = `#${DISPATCH_ZEBRA_FILL}`
      ctx.fillRect(tableLeft + COL_WIDTHS[0], top, TABLE_WIDTH - COL_WIDTHS[0], row.height)
    }
    let cellLeft = tableLeft
    row.cellLines.forEach((lines, index) => {
      // 分类列在下方按合并块统一绘制
      if (index === 0) {
        cellLeft += COL_WIDTHS[index]
        return
      }
      ctx.fillStyle = row.offline ? '#A6A6A6' : '#000000'
      if (index === 2 || index === 3) {
        ctx.textAlign = 'center'
        lines.forEach((line, lineIndex) => {
          const offset = (lineIndex - (lines.length - 1) / 2) * LINE_HEIGHT
          ctx.fillText(line, cellLeft + COL_WIDTHS[index] / 2, top + row.height / 2 + offset)
        })
      } else {
        // 名称/描述：整块按行数垂直居中，行高随内容增长，不截断任何一行
        ctx.textAlign = 'left'
        const blockTop = top + (row.height - lines.length * LINE_HEIGHT) / 2
        lines.forEach((line, lineIndex) => {
          ctx.fillText(line, cellLeft + CELL_PADDING_X, blockTop + LINE_HEIGHT / 2 + lineIndex * LINE_HEIGHT)
        })
      }
      cellLeft += COL_WIDTHS[index]
    })
  })

  // 分类合并单元格：同一分类（含下架块内）只绘制一次，垂直居中于该分类的所有行
  ctx.font = BODY_FONT
  ctx.textAlign = 'center'
  for (let start = 0; start < layout.length;) {
    let end = start
    while (end + 1 < layout.length && !layout[end + 1].showCategory) end++
    const groupTop = rowTops[start]
    const groupBottom = rowTops[end] + layout[end].height
    ctx.fillStyle = layout[start].offline ? '#A6A6A6' : '#000000'
    ctx.fillText(layout[start].texts[0], tableLeft + COL_WIDTHS[0] / 2, (groupTop + groupBottom) / 2)
    start = end + 1
  }

  const tableBottom = tableTop + tableHeight
  const blockBottom = tableBottom + qrBlockHeight

  // 二维码区块内容（边框在下方统一绘制）
  if (qrImage) {
    const qrTop = tableBottom + QR_BLOCK_GAP
    ctx.drawImage(qrImage, (WIDTH - QR_WIDTH) / 2, qrTop, QR_WIDTH, qrHeight)
    ctx.fillStyle = '#808080'
    ctx.font = CAPTION_FONT
    ctx.textAlign = 'center'
    ctx.fillText('扫码开户', WIDTH / 2, qrTop + qrHeight + QR_CAPTION_HEIGHT / 2)
  }

  // 表格线：先画外框与所有行/列分隔线（浅灰，与表格导出的弱化网格线一致）
  ctx.strokeStyle = `#${DISPATCH_GRID_COLOR}`
  ctx.lineWidth = 1
  ctx.beginPath()
  let lineX = tableLeft
  ctx.moveTo(lineX + 0.5, tableTop)
  ctx.lineTo(lineX + 0.5, blockBottom)
  COL_WIDTHS.forEach((width) => {
    lineX += width
    ctx.moveTo(lineX + 0.5, tableTop)
    ctx.lineTo(lineX + 0.5, tableBottom)
  })
  ctx.moveTo(tableLeft, tableTop + 0.5)
  ctx.lineTo(tableLeft + TABLE_WIDTH, tableTop + 0.5)
  let lineY = tableTop + HEADER_HEIGHT
  ctx.moveTo(tableLeft, lineY + 0.5)
  ctx.lineTo(tableLeft + TABLE_WIDTH, lineY + 0.5)
  layout.forEach((row, rowIndex) => {
    lineY += row.height
    // 同一分类内部不画横线，模拟纵向合并单元格；分类块之间与表格末尾照常画满整行
    const nextRow = layout[rowIndex + 1]
    const mergedWithNext = nextRow !== undefined && !nextRow.showCategory
    ctx.moveTo(mergedWithNext ? tableLeft + COL_WIDTHS[0] : tableLeft, lineY + 0.5)
    ctx.lineTo(tableLeft + TABLE_WIDTH, lineY + 0.5)
  })
  // 二维码区块与表格同宽，补右边框与底边框
  ctx.moveTo(tableLeft + TABLE_WIDTH - 0.5, tableTop)
  ctx.lineTo(tableLeft + TABLE_WIDTH - 0.5, blockBottom)
  ctx.moveTo(tableLeft, blockBottom - 0.5)
  ctx.lineTo(tableLeft + TABLE_WIDTH, blockBottom - 0.5)
  ctx.stroke()

  // 导出时间
  ctx.fillStyle = '#808080'
  ctx.font = CAPTION_FONT
  ctx.textAlign = 'center'
  ctx.fillText(`导出时间：${formatTime(new Date().toISOString())}`, WIDTH / 2, blockBottom + CAPTION_HEIGHT / 2)

  return canvas.toDataURL('image/png')
}
