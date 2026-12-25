/**
 * AI 工作台纯函数回归测试
 *
 * 夹具来自真实样本：
 * - sheetWords.json：1609x662 价格表截图经 tesseract 识别后的词与包围盒（283 词）；
 * - docxSample.json：真实资料文件 12.24-财通不限三任意卡-数据-12299.docx 的正文 XML
 *   与内嵌二维码 PNG（base64）。
 */
import { describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import sheetWords from './fixtures/aiWorkbench/sheetWords.json'
import docxSample from './fixtures/aiWorkbench/docxSample.json'
import {
  classifyNoteText,
  composeDescription,
  decideItem,
  linksEqual,
  noteNameMatchesTitle,
  parseDocxTitle,
  parsePriceSheet,
  planOptions,
  splitNoteNames,
  stripDuplicateSuffix,
  type DecisionInput,
  type LibraryProduct,
  type SheetOcrPayload
} from '../aiWorkbench/index.js'
import { extractParagraphs, readDocxContent } from '../docx.js'

const QR_LINK = 'https://www.haikebiaodan.com/?id=994301511910998016'

describe('parseDocxTitle 文件名解析', () => {
  it('解析真实文件名：标题去日期/编号保留「数据」，选项拼上编号', () => {
    const parsed = parseDocxTitle('12.24-财通不限三任意卡-数据-12299.docx')
    expect(parsed.baseName).toBe('12.24-财通不限三任意卡-数据-12299')
    expect(parsed.title).toBe('财通不限三任意卡-数据')
    expect(parsed.optionLabel).toBe('财通不限三任意卡-12299')
    expect(parsed.orderNo).toBe('12299')
    expect(parsed.datePrefix).toBe('12.24')
    expect(parsed.productName).toBe('财通不限三任意卡')
  })

  it('按截图口径：12.4-财通不限三任意卡-数据-12299 → 标题/选项', () => {
    const parsed = parseDocxTitle('12.4-财通不限三任意卡-数据-12299')
    expect(parsed.title).toBe('财通不限三任意卡-数据')
    expect(parsed.optionLabel).toBe('财通不限三任意卡-12299')
  })

  it('编号位置不同（数据前/粘连/无日期）同样能拆出标题与选项', () => {
    const beforeData = parseDocxTitle('12.4-国金不限三建行卡-12299-数据.docx')
    expect(beforeData.title).toBe('国金不限三建行卡-数据')
    expect(beforeData.optionLabel).toBe('国金不限三建行卡-12299')
    expect(beforeData.productName).toBe('国金不限三建行卡')

    const glued = parseDocxTitle('12.4-国金不限三建行卡-数据12299.docx')
    expect(glued.title).toBe('国金不限三建行卡-数据')
    expect(glued.optionLabel).toBe('国金不限三建行卡-12299')

    const noDate = parseDocxTitle('国金不限三建行卡-数据-12302.docx')
    expect(noDate.datePrefix).toBe('')
    expect(noDate.title).toBe('国金不限三建行卡-数据')
    expect(noDate.optionLabel).toBe('国金不限三建行卡-12302')
  })

  it('无「数据」段时标题只留产品名，选项仍带编号', () => {
    const parsed = parseDocxTitle('12.4-华泰不限三任意卡-12277.docx')
    expect(parsed.title).toBe('华泰不限三任意卡')
    expect(parsed.optionLabel).toBe('华泰不限三任意卡-12277')
  })

  it('保留原始字符串，仅归一化空白与全角连字符', () => {
    const parsed = parseDocxTitle('  12.24 — 财通不限三任意卡 － 数据 － 12299 .docx ')
    expect(parsed.baseName).toBe('12.24-财通不限三任意卡-数据-12299')
    expect(parsed.title).toBe('财通不限三任意卡-数据')
    expect(parsed.optionLabel).toBe('财通不限三任意卡-12299')
    expect(parsed.orderNo).toBe('12299')
  })

  it('无编号时不臆造编号，选项退化为产品名', () => {
    const parsed = parseDocxTitle('财通不限三任意卡-数据.docx')
    expect(parsed.orderNo).toBe('')
    expect(parsed.title).toBe('财通不限三任意卡-数据')
    expect(parsed.optionLabel).toBe('财通不限三任意卡')
  })

  it('年份日期前缀不会被当成编号', () => {
    const parsed = parseDocxTitle('2026.12.4-中泰限三任意卡-数据-12277.docx')
    expect(parsed.datePrefix).toBe('12.4')
    expect(parsed.orderNo).toBe('12277')
    expect(parsed.title).toBe('中泰限三任意卡-数据')
    expect(parsed.optionLabel).toBe('中泰限三任意卡-12277')
  })

  it('带微信「(数字)」重名后缀：清洗后再取编号，产品名不被污染', () => {
    const spaced = parseDocxTitle('12.24-财通不限三任意卡-数据-12299 (1).docx')
    expect(spaced.baseName).toBe('12.24-财通不限三任意卡-数据-12299')
    expect(spaced.orderNo).toBe('12299')
    expect(spaced.productName).toBe('财通不限三任意卡')
    expect(spaced.title).toBe('财通不限三任意卡-数据')
    expect(spaced.optionLabel).toBe('财通不限三任意卡-12299')

    const plural = parseDocxTitle('12.19-招商限三预指定招商卡-数据-12302(3)(1).docx')
    expect(plural.orderNo).toBe('12302')
    expect(plural.productName).toBe('招商限三预指定招商卡')
    expect(plural.title).toBe('招商限三预指定招商卡-数据')
  })
})

describe('stripDuplicateSuffix 文件名清洗', () => {
  it('剔除扩展名前的「(数字)」后缀，扩展名保持不变', () => {
    expect(stripDuplicateSuffix('12.24-财通不限三任意卡-数据-12299(1).docx')).toBe(
      '12.24-财通不限三任意卡-数据-12299.docx'
    )
    expect(stripDuplicateSuffix('12.19-招商限三预指定招商卡-数据-12302 (5).docx')).toBe(
      '12.19-招商限三预指定招商卡-数据-12302.docx'
    )
    expect(stripDuplicateSuffix('12.4-财通不限三任意卡-数据-12299(2).doc')).toBe(
      '12.4-财通不限三任意卡-数据-12299.doc'
    )
  })

  it('多组括号一次清干净', () => {
    expect(stripDuplicateSuffix('12.24-华泰不限三建行卡-数据-12277 (1)(2).docx')).toBe(
      '12.24-华泰不限三建行卡-数据-12277.docx'
    )
  })

  it('正常文件名与非文件名不受影响', () => {
    expect(stripDuplicateSuffix('12.24-财通不限三任意卡-数据-12299.docx')).toBe(
      '12.24-财通不限三任意卡-数据-12299.docx'
    )
    // 名称中间的括号不是重名后缀
    expect(stripDuplicateSuffix('财通(不限三)任意卡.docx')).toBe('财通(不限三)任意卡.docx')
    // 没有扩展名的标题/选项标签原样返回
    expect(stripDuplicateSuffix('财通不限三任意卡-12299(1)')).toBe('财通不限三任意卡-12299(1)')
  })
})

describe('parsePriceSheet 价格表解析（真实 OCR 词）', () => {
  const sheet = parsePriceSheet(sheetWords as SheetOcrPayload)

  it('识别到表头与 7 行数据', () => {
    expect(sheet.headerFound).toBe(true)
    expect(sheet.rows).toHaveLength(7)
  })

  it('每行编号与单价精确匹配真实价格表', () => {
    const mapping = Object.fromEntries(sheet.rows.map((row) => [row.orderNo, row.price]))
    expect(mapping).toEqual({
      12277: 22,
      12130: 22,
      12265: 18,
      12302: 13,
      12233: 12,
      12184: 16,
      12299: 12
    })
  })

  it('产品名去掉日期与编号，「数据」段不参与比对', () => {
    const names = sheet.rows.map((row) => row.productName)
    expect(names).toEqual([
      '中泰限三任意卡',
      '招商限三预指定招商卡',
      '华泰不限三建行卡',
      '国金不限三建行卡',
      '华泰不限三任意卡',
      '中泰基金户任意卡',
      '财通不限三任意卡'
    ])
  })

  it('要求/结算方式按列归属，换行不漏字', () => {
    const row = sheet.rows.find((item) => item.orderNo === '12277')
    expect(row?.requirement).toContain('限三任意卡')
    expect(row?.requirement).toContain('手动下载')
    expect(row?.settlement).toContain('停单后7-30天')

    const row12130 = sheet.rows.find((item) => item.orderNo === '12130')
    expect(row12130?.requirement).toContain('添加企微开户')
    expect(row12130?.requirement).toContain('修改联系地址')
  })

  it('备注分类与订单归属：换资料 → 12277/12184，新增 → 12302/12299', () => {
    const replaceNote = sheet.notes.find((note) => note.type === 'file_replace')
    expect(replaceNote?.orderNos.sort()).toEqual(['12184', '12277'])

    const newNote = sheet.notes.find((note) => note.type === 'new')
    expect(newNote?.orderNos.sort()).toEqual(['12299', '12302'])

    const priceNote = sheet.notes.find((note) => note.type === 'price_change')
    expect(priceNote?.appliesToAll).toBe(true)

    // 停单备注未列明产品：不做全表推断，交由人工确认
    const offlineNote = sheet.notes.find((note) => note.type === 'offline')
    expect(offlineNote?.orderNos).toEqual([])
    expect(offlineNote?.appliesToAll).toBe(false)

    expect(sheet.notes.some((note) => note.type === 'remark')).toBe(true)
  })

  it('空输入不抛错', () => {
    const empty = parsePriceSheet({ words: [] })
    expect(empty.rows).toEqual([])
    expect(empty.headerFound).toBe(false)
  })

  it('停单备注「停单项：产品名」能剥出产品名（含「项」与冒号）', () => {
    const note = classifyNoteText('停单项：华泰不限三任意卡')
    expect(note?.type).toBe('offline')
    expect(note?.content).toBe('华泰不限三任意卡')
    expect(splitNoteNames(note?.content ?? '')).toEqual(['华泰不限三任意卡'])
    // 价格变动项为空时不应产生名称
    expect(classifyNoteText('价格变动项：')?.content).toBe('')
  })
})

describe('docx 解析（真实正文与二维码）', () => {
  it('提取段落文本（含重复段与标题段）', () => {
    const paragraphs = extractParagraphs(docxSample.documentXml)
    expect(paragraphs[0]).toContain('禁止发放在下面任何一个平台')
    expect(paragraphs[2]).toBe('12.24-财通不限三任意卡-数据-12299')
    expect(paragraphs.some((item) => item.includes('限制首开'))).toBe(true)
    // 真实样本首段重复出现两次，解析阶段保留（去重发生在描述合成阶段）
    expect(paragraphs.filter((item) => item.includes('禁止发放在下面任何一个平台'))).toHaveLength(2)
  })

  it('从内嵌 PNG 解码二维码链接', async () => {
    const zip = new JSZip()
    zip.file('word/document.xml', docxSample.documentXml)
    zip.file('word/media/image1.png', Buffer.from(docxSample.qrPngBase64, 'base64'))
    const buffer = await zip.generateAsync({ type: 'nodebuffer' })

    const content = await readDocxContent(buffer)
    expect(content.link).toBe(QR_LINK)
    expect(content.paragraphs.length).toBeGreaterThan(3)
  })

  it('非 docx 文件明确报错', async () => {
    await expect(readDocxContent(Buffer.from('not a zip'))).rejects.toThrow('有效的 .docx')
  })
})

describe('composeDescription 描述合成', () => {
  const paragraphs = extractParagraphs(docxSample.documentXml)
  const html = composeDescription({
    requirement: '不限三任意卡+添加企微开户',
    settlement: '停单后7-30天',
    paragraphs,
    title: '12.24-财通不限三任意卡-数据-12299'
  })

  it('包含要求与结算方式', () => {
    expect(html).toContain('<p>要求：不限三任意卡+添加企微开户</p>')
    expect(html).toContain('<p>结算方式：停单后7-30天</p>')
  })

  it('重复段落只保留一次，标题段不写入描述', () => {
    const duplicated = html.split('禁止发放在下面任何一个平台')
    expect(duplicated).toHaveLength(2)
    expect(html).not.toContain('<p>12.24-财通不限三任意卡-数据-12299</p>')
  })

  it('空输入返回空串，HTML 特殊字符被转义', () => {
    expect(composeDescription({ paragraphs: [], title: '' })).toBe('')
    expect(composeDescription({ paragraphs: ['<script>x</script>'], title: '' })).toBe(
      '<p>&lt;script&gt;x&lt;/script&gt;</p>'
    )
  })
})

/** 决策矩阵测试用到的库内产品 */
function library(overrides: Partial<LibraryProduct> = {}): LibraryProduct {
  return {
    id: 'p_1',
    title: '12.19-财通不限三任意卡-数据-12299',
    status: 'published',
    price: 12,
    options: [{ label: '12.19-财通不限三任意卡-数据-12299', redirectUrl: 'https://old.example.com/?id=1' }],
    ...overrides
  }
}

function decisionInput(overrides: Partial<DecisionInput> = {}): DecisionInput {
  return {
    baseName: '12.24-财通不限三任意卡-数据-12299',
    parsedTitle: '财通不限三任意卡-数据',
    orderNo: '12299',
    productName: '财通不限三任意卡',
    link: QR_LINK,
    sheetRow: {
      orderNo: '12299',
      productName: '财通不限三任意卡',
      rawName: '12.24-财通不限三任意卡-12299',
      price: 12,
      requirement: '不限三任意卡',
      settlement: '停单后7-30天',
      y: 456
    },
    noteTypes: [],
    library: null,
    titleTaken: false,
    priceDeductionCents: 0,
    ...overrides
  }
}

describe('decideItem 三方信号决策矩阵', () => {
  it('库内无同编号产品 → 新建草稿，标题取解析值', () => {
    const result = decideItem(decisionInput())
    expect(result.action).toBe('create')
    expect(result.price).toBe(12)
    expect(result.finalTitle).toBe('财通不限三任意卡-数据')
    expect(result.titleSource).toBe('parsed')
  })

  it('库内已有同编号产品 → 沿用库内标题；仅日期/编号差异不告警', () => {
    const result = decideItem(decisionInput({ library: library({ price: 10, options: [{ label: '12.19-财通不限三任意卡-数据-12299', redirectUrl: QR_LINK }] }) }))
    expect(result.finalTitle).toBe('12.19-财通不限三任意卡-数据-12299')
    expect(result.titleSource).toBe('library')
    expect(result.action).toBe('update_price')
    expect(result.warnings.some((item) => item.includes('库内标题与文件名不一致'))).toBe(false)
  })

  it('库内产品名与文件名不一致 → 提示核对', () => {
    const result = decideItem(
      decisionInput({ library: library({ title: '华泰不限三建行卡-数据' }) })
    )
    expect(result.warnings.some((item) => item.includes('库内标题与文件名不一致'))).toBe(true)
  })

  it('库内链接与资料不一致 → 同时更新价格与资料', () => {
    const result = decideItem(decisionInput({ library: library({ price: 10 }) }))
    expect(result.action).toBe('update_price_file')
    expect(result.fileChanged).toBe(true)
  })

  it('价格表缺失该编号 → 人工', () => {
    const result = decideItem(decisionInput({ sheetRow: null }))
    expect(result.action).toBe('manual')
    expect(result.code).toBe('MANUAL_NO_SHEET_ROW')
  })

  it('单价未识别 → 人工', () => {
    const result = decideItem(
      decisionInput({
        sheetRow: {
          orderNo: '12299',
          productName: '财通不限三任意卡',
          rawName: '12.24-财通不限三任意卡-12299',
          price: null,
          requirement: '',
          settlement: '',
          y: 456
        }
      })
    )
    expect(result.code).toBe('MANUAL_PRICE_INVALID')
  })

  it('上架产品改价 → 需二次确认；变动超 50% 标记 danger', () => {
    const normal = decideItem(decisionInput({ library: library({ price: 10 }) }))
    expect(normal.requiresPublishedConfirm).toBe(true)
    expect(normal.priceChangeLevel).toBe('warn')
    expect(normal.priceChangePercent).toBeCloseTo(20)

    const danger = decideItem(decisionInput({ library: library({ price: 30 }) }))
    expect(danger.price).toBe(12)
    expect(danger.priceChangeLevel).toBe('danger')
    expect(danger.priceChangePercent).toBeCloseTo(-60)
    expect(danger.warnings.some((item) => item.includes('超过 50%'))).toBe(true)
  })

  it('降幅超过 50% 同样高亮，跌幅未过半只提示', () => {
    expect(decideItem(decisionInput({ library: library({ price: 40 }) })).priceChangeLevel).toBe('danger')
    expect(decideItem(decisionInput({ library: library({ price: 20 }) })).priceChangeLevel).toBe('warn')
  })

  it('价格与文件均无变化 → 跳过', () => {
    const result = decideItem(
      decisionInput({
        library: library({
          price: 12,
          options: [{ label: '12.24-财通不限三任意卡-数据-12299', redirectUrl: QR_LINK }]
        })
      })
    )
    expect(result.action).toBe('skip')
    expect(result.code).toBe('SKIP_NOCHANGE')
  })

  it('历史选项名不带编号但链接一致 → 仍算无变化，不改写选项', () => {
    const result = decideItem(
      decisionInput({
        library: library({ price: 12, options: [{ label: '不限三', redirectUrl: QR_LINK }] })
      })
    )
    expect(result.action).toBe('skip')
    expect(result.code).toBe('SKIP_NOCHANGE')
    expect(result.fileChanged).toBe(false)
  })

  it('停单备注名称与库内标题按产品名精确匹配', () => {
    expect(noteNameMatchesTitle('华泰不限三任意卡', '华泰不限三任意卡-数据')).toBe(true)
    expect(noteNameMatchesTitle(' 华泰不限三任意卡 ', '12.19-华泰不限三任意卡-数据-12233')).toBe(true)
    // 不同卡种不能误命中
    expect(noteNameMatchesTitle('华泰不限三任意卡', '华泰不限三建行卡-数据')).toBe(false)
  })

  it('做单链接等价：协议/www/参数顺序/跟踪参数差异不算变化', () => {
    expect(linksEqual(QR_LINK, 'http://haikebiaodan.com/?id=994301511910998016')).toBe(true)
    expect(linksEqual(QR_LINK, 'https://www.haikebiaodan.com/?utm_source=wx&id=994301511910998016')).toBe(true)
    expect(linksEqual(QR_LINK, 'https://www.haikebiaodan.com/?id=994301511910998017')).toBe(false)
  })

  it('编号+链接+价格都不变 → 跳过且不改写选项', () => {
    const result = decideItem(
      decisionInput({
        library: library({
          price: 12,
          options: [{ label: '财通不限三任意卡-12299', redirectUrl: QR_LINK }]
        })
      })
    )
    expect(result.action).toBe('skip')
    expect(result.code).toBe('SKIP_NOCHANGE')
    expect(result.reasons).toEqual(['价格与资料文件均无变化'])
  })

  it('做单链接变化 → 更新资料，并按涨价/降价标出价格变动', () => {
    const changed = decideItem(
      decisionInput({
        library: library({
          price: 10,
          options: [{ label: '财通不限三任意卡-12299', redirectUrl: 'https://www.haikebiaodan.com/?id=1' }]
        })
      })
    )
    expect(changed.action).toBe('update_price_file')
    expect(changed.reasons.some((reason) => reason.includes('做单链接变化'))).toBe(true)
    expect(changed.reasons.some((reason) => reason.includes('涨价'))).toBe(true)

    const cheaper = decideItem(
      decisionInput({
        library: library({
          price: 20,
          options: [{ label: '财通不限三任意卡-12299', redirectUrl: 'https://www.haikebiaodan.com/?id=1' }]
        })
      })
    )
    expect(cheaper.reasons.some((reason) => reason.includes('降价'))).toBe(true)
  })

  it('编号变化（产品名与链接一致）→ 按新编号更新资料', () => {
    const result = decideItem(
      decisionInput({
        orderNo: '13001',
        library: library({
          price: 12,
          options: [{ label: '财通不限三任意卡-12299', redirectUrl: QR_LINK }]
        })
      })
    )
    expect(result.action).toBe('update_file')
    expect(result.fileChanged).toBe(true)
    expect(result.reasons.some((reason) => reason.includes('编号变化'))).toBe(true)

    // 库内历史产品没有编号时不做编号比较，仍按链接判定为无变化
    const legacy = decideItem(
      decisionInput({
        orderNo: '13001',
        library: library({
          title: '财通不限三任意卡-数据',
          price: 12,
          options: [{ label: '不限三', redirectUrl: QR_LINK }]
        })
      })
    )
    expect(legacy.action).toBe('skip')
  })

  it('价格表标记换资料 → 替换资料文件（下架态允许，无确认要求）', () => {
    const result = decideItem(
      decisionInput({
        library: library({ status: 'offline', price: 12, options: [{ label: '旧文件', redirectUrl: 'https://old' }] }),
        noteTypes: ['file_replace']
      })
    )
    expect(result.action).toBe('update_file')
    expect(result.fileChanged).toBe(true)
    expect(result.requiresPublishedConfirm).toBe(false)
    expect(result.republish).toBe(true)
    expect(result.warnings.some((item) => item.includes('本次更新后将重新上架'))).toBe(true)
  })

  it('下架产品改价 → 更新并重新上架', () => {
    const result = decideItem(
      decisionInput({
        library: library({ status: 'offline', price: 10, options: [{ label: '旧文件', redirectUrl: QR_LINK }] })
      })
    )
    expect(result.action).toBe('update_price')
    expect(result.price).toBe(12)
    expect(result.republish).toBe(true)
    expect(result.reasons.some((item) => item.includes('重新上架'))).toBe(true)
    expect(result.requiresPublishedConfirm).toBe(false)
  })

  it('备注新增 + 库内已有同编号产品 → 按换子产品更新并重新上架', () => {
    const result = decideItem(
      decisionInput({
        library: library({
          status: 'offline',
          price: 12,
          options: [{ label: '12.24-财通不限三任意卡-数据-12299', redirectUrl: QR_LINK }]
        }),
        noteTypes: ['new']
      })
    )
    expect(result.action).toBe('update_file')
    expect(result.fileChanged).toBe(true)
    expect(result.republish).toBe(true)
    expect(result.reasons.some((item) => item.includes('按换子产品更新'))).toBe(true)
  })

  it('下架但价格与资料都未变化 → 跳过，不触发重新上架', () => {
    const result = decideItem(
      decisionInput({
        library: library({
          status: 'offline',
          price: 12,
          options: [{ label: '12.24-财通不限三任意卡-数据-12299', redirectUrl: QR_LINK }]
        })
      })
    )
    expect(result.action).toBe('skip')
    expect(result.republish).toBe(false)
  })

  it('管理员下架的更新仍转人工，不会自动重新上架', () => {
    const result = decideItem(
      decisionInput({
        library: library({ status: 'admin_offline', price: 10, options: [{ label: '旧文件', redirectUrl: 'https://old' }] })
      })
    )
    expect(result.action).toBe('manual')
    expect(result.code).toBe('MANUAL_ADMIN_OFFLINE')
    expect(result.republish).toBe(false)
  })

  it('已上架产品变更不标记重新上架，仍需二次确认', () => {
    const result = decideItem(decisionInput({ library: library({ price: 10 }) }))
    expect(result.republish).toBe(false)
    expect(result.requiresPublishedConfirm).toBe(true)
  })

  it('停单：上架 → 下架；非上架 → 跳过；管理员下架 → 人工', () => {
    expect(decideItem(decisionInput({ library: library(), noteTypes: ['offline'] })).action).toBe('offline')
    expect(
      decideItem(decisionInput({ library: library({ status: 'offline' }), noteTypes: ['offline'] })).code
    ).toBe('SKIP_ALREADY_OFFLINE')
    expect(
      decideItem(decisionInput({ library: library({ status: 'admin_offline' }), noteTypes: ['offline'] })).code
    ).toBe('SKIP_ALREADY_OFFLINE')
    expect(
      decideItem(decisionInput({ library: library({ status: 'admin_offline' }) })).code
    ).toBe('MANUAL_ADMIN_OFFLINE')
  })

  it('库内无该编号且备注停单 → 跳过（无需停单）', () => {
    const result = decideItem(decisionInput({ noteTypes: ['offline'] }))
    expect(result.code).toBe('SKIP_NO_PRODUCT')
  })

  it('标题被其它产品占用 → 人工，避免创建冲突', () => {
    const result = decideItem(decisionInput({ titleTaken: true }))
    expect(result.code).toBe('MANUAL_TITLE_CONFLICT')
  })

  it('单价统一扣减：原始 12 元、扣减 2 元 → 入库 10 元', () => {
    const result = decideItem(decisionInput({ priceDeductionCents: 200 }))
    expect(result.action).toBe('create')
    expect(result.price).toBe(10)
    expect(result.reasons).toContain('推广费 10（原始 12 − 扣减 2）')
  })

  it('扣减按分计算，不受浮点误差影响', () => {
    const result = decideItem(
      decisionInput({
        priceDeductionCents: 200,
        sheetRow: {
          orderNo: '12299',
          productName: '财通不限三任意卡',
          rawName: '12.24-财通不限三任意卡-12299',
          price: 10.01,
          requirement: '',
          settlement: '',
          y: 456
        }
      })
    )
    expect(result.price).toBe(8.01)
  })

  it('扣减后单价 <= 0 → 转人工，提示检查扣减配置', () => {
    const result = decideItem(
      decisionInput({
        priceDeductionCents: 200,
        sheetRow: {
          orderNo: '12299',
          productName: '财通不限三任意卡',
          rawName: '12.24-财通不限三任意卡-12299',
          price: 2,
          requirement: '',
          settlement: '',
          y: 456
        }
      })
    )
    expect(result.action).toBe('manual')
    expect(result.code).toBe('MANUAL_PRICE_DEDUCTION_INVALID')
    expect(result.price).toBeNull()
    expect(result.reasons[0]).toContain('任务 12299 扣减后单价为负数')
    expect(result.reasons[0]).toContain('请检查扣减配置')
  })

  it('库内价格与扣减后价格一致 → 跳过，不因原始价差误判改价', () => {
    const result = decideItem(
      decisionInput({
        priceDeductionCents: 200,
        library: library({
          price: 10,
          options: [{ label: '财通不限三任意卡-12299', redirectUrl: QR_LINK }]
        })
      })
    )
    expect(result.action).toBe('skip')
    expect(result.code).toBe('SKIP_NOCHANGE')
  })
})

describe('planOptions 换文件原地替换', () => {
  it('同 label 只改链接', () => {
    const options = planOptions(
      [{ label: '12.24-财通不限三任意卡-数据-12299', redirectUrl: 'https://old', limit: '5' }],
      '12.24-财通不限三任意卡-数据-12299',
      QR_LINK
    )
    expect(options).toHaveLength(1)
    expect(options[0]).toEqual({ label: '12.24-财通不限三任意卡-数据-12299', redirectUrl: QR_LINK, limit: '5' })
  })

  it('日期变化但产品名一致 → 替换 label 与链接，不新增选项', () => {
    const options = planOptions(
      [{ label: '12.19-财通不限三任意卡-数据-12299', redirectUrl: 'https://old' }],
      '12.24-财通不限三任意卡-数据-12299',
      QR_LINK
    )
    expect(options).toEqual([
      { label: '12.24-财通不限三任意卡-数据-12299', redirectUrl: QR_LINK }
    ])
  })

  it('无匹配且仅一个选项 → 覆盖该选项；多选项 → 追加', () => {
    const single = planOptions([{ label: '旧资料', redirectUrl: 'https://old' }], '新资料', QR_LINK)
    expect(single).toEqual([{ label: '新资料', redirectUrl: QR_LINK }])

    const multiple = planOptions(
      [
        { label: '卡A', redirectUrl: 'https://a' },
        { label: '卡B', redirectUrl: 'https://b' }
      ],
      '新资料',
      QR_LINK
    )
    expect(multiple).toHaveLength(3)
  })

  it('多选项产品：只把命中的那个选项改成「产品名-编号」，其余选项保持原样', () => {
    const options = planOptions(
      [
        { label: '12.20-华泰不限三建行卡-数据-12277', redirectUrl: 'https://old-12277' },
        { label: '12.20-华泰不限三建行卡-数据-12302', redirectUrl: 'https://old-12302' }
      ],
      '华泰不限三建行卡-12302',
      QR_LINK
    )
    expect(options).toEqual([
      { label: '12.20-华泰不限三建行卡-数据-12277', redirectUrl: 'https://old-12277' },
      { label: '华泰不限三建行卡-12302', redirectUrl: QR_LINK }
    ])
  })

  it('已是新格式选项：同 label 只替换链接', () => {
    const options = planOptions(
      [{ label: '财通不限三任意卡-12299', redirectUrl: 'https://old', limit: '5' }],
      '财通不限三任意卡-12299',
      QR_LINK
    )
    expect(options).toEqual([{ label: '财通不限三任意卡-12299', redirectUrl: QR_LINK, limit: '5' }])
  })

  it('未识别到链接时保持原 options', () => {
    const existing = [{ label: '旧资料', redirectUrl: 'https://old' }]
    expect(planOptions(existing, '新资料', '')).toEqual(existing)
  })
})
