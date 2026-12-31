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
import { readFileSync } from 'node:fs'
import sheetWords from './fixtures/aiWorkbench/sheetWords.json'
import positionalSheetWords from './fixtures/aiWorkbench/positionalSheetWords.json'
import taggedSheetWords from './fixtures/aiWorkbench/taggedSheetWords.json'
import taggedSheetLowQualityWords from './fixtures/aiWorkbench/taggedSheetLowQualityWords.json'
import taggedSheetUpscaledWords from './fixtures/aiWorkbench/taggedSheetUpscaledWords.json'
import docxSample from './fixtures/aiWorkbench/docxSample.json'
import multicodeDoc from './fixtures/aiWorkbench/multicodeDoc.json'
import {
  AUTO_MATCH_MIN_SCORE,
  allocatePositionalTitle,
  buildMatchDicts,
  businessKeyOfText,
  classifyNoteText,
  composeDescription,
  decideItem,
  decidePositionalItem,
  extractQualifier,
  isPlatformBanNoticeParagraph,
  linksEqual,
  matchDocToRow,
  noteNameMatchesTitle,
  parseDocxTitle,
  parsePriceSheet,
  parseSheetText,
  planGroupOptions,
  planOptions,
  optionsEqual,
  positionalBusinessKey,
  positionalTitle,
  splitNoteNames,
  stripDuplicateSuffix,
  stripPlatformBanNotice,
  type DecisionInput,
  type LibraryProduct,
  type SheetOcrPayload
} from '../aiWorkbench/index.js'
import { extractLinkHints, extractParagraphs, readDocxContent } from '../docx.js'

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

  it('立返单：文件名「立返」段原样保留，不改成「数据」', () => {
    const parsed = parseDocxTitle('12.4-财通不限三任意卡-立返-12299.docx')
    expect(parsed.title).toBe('财通不限三任意卡-立返')
    expect(parsed.productName).toBe('财通不限三任意卡-立返')
    expect(parsed.optionLabel).toBe('财通不限三任意卡-立返-12299')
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

  it('单码资料零行为变化：link/linkHints/warnings 与改造前一致，qrEntries 只有 1 条', async () => {
    const zip = new JSZip()
    zip.file('word/document.xml', docxSample.documentXml)
    // 正文用 rId4 引用唯一一张二维码图（真实文件的 rels 关系）
    zip.file(
      'word/_rels/document.xml.rels',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>'
        + '</Relationships>'
    )
    zip.file('word/media/image1.png', Buffer.from(docxSample.qrPngBase64, 'base64'))
    const buffer = await zip.generateAsync({ type: 'nodebuffer' })

    const content = await readDocxContent(buffer)
    // 单码资料不进多码分支：这三个字段就是改造前的返回值
    expect({ link: content.link, linkHints: content.linkHints, warnings: content.warnings }).toEqual({
      link: QR_LINK,
      linkHints: [],
      warnings: []
    })
    expect(content.qrEntries).toHaveLength(1)
    expect(content.qrEntries[0]).toMatchObject({ mediaName: 'word/media/image1.png', kind: 'qr', url: QR_LINK })
  })
})

/** 用真实样本的正文/关系/两张码图拼出可解析的 .docx（其余图片不参与，解析结果不受影响） */
const buildMulticodeDocx = async (): Promise<Buffer> => {
  const zip = new JSZip()
  zip.file('word/document.xml', multicodeDoc.documentXml)
  zip.file('word/_rels/document.xml.rels', multicodeDoc.relsXml)
  for (const [name, base64] of Object.entries(multicodeDoc.media)) {
    zip.file(name, Buffer.from(base64, 'base64'))
  }
  return zip.generateAsync({ type: 'nodebuffer' })
}

describe('多码资料解析（真实样本 12.21华兴二类户-数据单）', () => {
  it('按文档顺序取码：先「下载幻影分身」外链码，后「去开户」微信小程序码', async () => {
    const content = await readDocxContent(await buildMulticodeDocx())
    expect(
      content.qrEntries.map(({ order, mediaName, kind, role, label, url }) => ({
        order,
        mediaName,
        kind,
        role,
        label,
        url
      }))
    ).toEqual([
      {
        order: 1,
        mediaName: 'word/media/image1.png',
        kind: 'qr',
        role: 'aux',
        label: '下载幻影分身',
        url: 'http://download.huanyings.com?userid=31305051'
      },
      {
        order: 2,
        mediaName: 'word/media/image5.png',
        kind: 'miniprogram',
        role: 'task',
        label: '去开户',
        url: ''
      }
    ])
  })

  it('辅助码不进做单链接：link 置空并提示小程序码，不把下载链接当开户链接', async () => {
    const content = await readDocxContent(await buildMulticodeDocx())
    expect(content.link).toBe('')
    expect(content.warnings).toContain('资料含微信小程序码（无法解出网址），按扫码入口处理')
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
    const duplicated = composeDescription({
      paragraphs: ['股市有风险，开户需谨慎', '股市有风险，开户需谨慎'],
      title: '12.24-财通不限三任意卡-数据-12299'
    })
    expect(duplicated).toBe('<p>股市有风险，开户需谨慎</p>')
    expect(html).not.toContain('<p>12.24-财通不限三任意卡-数据-12299</p>')
  })

  it('悬赏平台提示语不进详情页，其余正文保留', () => {
    expect(html).not.toContain('悬赏平台')
    expect(html).not.toContain('趣闲赚')
    expect(html).toContain('<p>股市有风险，开户需谨慎')
    expect(html).toContain('<p>5：开户码</p>')
  })

  it('空输入返回空串，HTML 特殊字符被转义', () => {
    expect(composeDescription({ paragraphs: [], title: '' })).toBe('')
    expect(composeDescription({ paragraphs: ['<script>x</script>'], title: '' })).toBe(
      '<p>&lt;script&gt;x&lt;/script&gt;</p>'
    )
  })

  it('要求列整段就是提示语时，不写空的「要求：」标签', () => {
    const noRequirement = composeDescription({
      requirement: BAN_NOTICE_STANDARD,
      settlement: '停单后7-30天',
      paragraphs: [],
      title: ''
    })
    expect(noRequirement).toBe('<p>结算方式：停单后7-30天</p>')
  })
})

/** 真实资料里最常见的原文形态 */
const BAN_NOTICE_STANDARD =
  '禁止发放在下面任何一个平台，发现之后不会再次合作，也不会结算，秒单，u米，趣闲赚，众人帮，赏帮赚，赚钱了等悬赏平台app'

describe('stripPlatformBanNotice 悬赏平台提示语清洗', () => {
  it('整段提示语删完返回空串（原文形态）', () => {
    expect(stripPlatformBanNotice(BAN_NOTICE_STANDARD)).toBe('')
  })

  it('兼容换行、空格、全角标点、名单顺序与数量不同、大写 APP、句末无标点', () => {
    const variant =
      '禁止发放在下面任何一个平台\n\n  发现之后不会再次合作，也不会结算： 秒单、众人帮、赚钱了等悬赏平台APP'
    expect(stripPlatformBanNotice(variant)).toBe('')
  })

  it('兼容「严禁/不得」等近义表述与全角字母数字', () => {
    expect(stripPlatformBanNotice('严禁发放到任何悬赏平台')).toBe('')
    expect(stripPlatformBanNotice('禁止发放在以下任何一个平台：ｕ米、秒单等悬赏类APP。')).toBe('')
  })

  it('只删这一段，前后正文按原顺序保留', () => {
    const text = `股市有风险，开户需谨慎。${BAN_NOTICE_STANDARD}。开户请添加企微。`
    expect(stripPlatformBanNotice(text)).toBe('股市有风险，开户需谨慎。开户请添加企微。')
  })

  it('不误伤正常风控/说明文案', () => {
    const normal = '禁止发放给未成年人，禁止虚假宣传，开户需添加企微'
    expect(stripPlatformBanNotice(normal)).toBe(normal)
    expect(stripPlatformBanNotice('悬赏平台类任务不在结算范围')).toBe('悬赏平台类任务不在结算范围')
  })

  it('多段提示语一次清空，清洗后为空不报错', () => {
    expect(stripPlatformBanNotice(`${BAN_NOTICE_STANDARD}\n${BAN_NOTICE_STANDARD}`)).toBe('')
    expect(stripPlatformBanNotice('')).toBe('')
    expect(stripPlatformBanNotice('   \n  ')).toBe('   \n  ')
  })

  it('兼容「积分墙」表述：「禁止/严禁上任何积分墙」「积分墙或悬赏平台」', () => {
    // 段内区间删除只覆盖提示语本体，剩下的尾句由段落级判定处理
    expect(stripPlatformBanNotice('严禁上任何积分墙')).toBe('')
    expect(stripPlatformBanNotice('禁止上任何积分墙，一经发现终止一切合作。')).toBe('一经发现终止一切合作。')
    expect(isPlatformBanNoticeParagraph('严禁上任何积分墙')).toBe(true)
    expect(isPlatformBanNoticeParagraph('禁止发放在任何积分墙或悬赏平台！发现一律不结算且终止合作！')).toBe(true)
    expect(isPlatformBanNoticeParagraph('所有项目禁止上任何积分墙，悬赏平台，一经发现终止一切合作。')).toBe(true)
    expect(isPlatformBanNoticeParagraph('合作注意事项：所有项目禁止上任何积分墙，悬赏平台，一经发现终止一切合作。')).toBe(
      true
    )
  })

  it('积分墙表述的空白与全半角变体同样命中', () => {
    expect(isPlatformBanNoticeParagraph('严禁 上 任何 积分墙 或 悬赏 平台')).toBe(true)
    expect(isPlatformBanNoticeParagraph('严禁上任何积分墙，或悬赏平台。')).toBe(true)
    expect(isPlatformBanNoticeParagraph('严禁上任何积分墙！')).toBe(true)
    expect(isPlatformBanNoticeParagraph('禁止做任何积分墙类任务')).toBe(true)
  })

  it('积分墙/悬赏关键词出现在正文里时不误判', () => {
    expect(isPlatformBanNoticeParagraph('股市有风险，开户需谨慎')).toBe(false)
    expect(isPlatformBanNoticeParagraph('悬赏平台类任务不在结算范围')).toBe(false)
    expect(stripPlatformBanNotice('开户前请确认已通过积分墙审核')).toBe('开户前请确认已通过积分墙审核')
  })
})

describe('composeDescription 提示语段落整段丢弃', () => {
  it('积分墙提示语段落被丢弃，其余段落保留', () => {
    const html = composeDescription({
      requirement: '按文件交单',
      paragraphs: [
        '特别提示:',
        '禁止发放在任何积分墙或悬赏平台！发现一律不结算且终止合作！',
        '开户需谨慎'
      ],
      title: ''
    })
    expect(html).toBe('<p>要求：按文件交单</p>\n<p>特别提示:</p>\n<p>开户需谨慎</p>')
  })

  it('正文在前、提示语在后时，只删提示语，正文保留', () => {
    const html = composeDescription({
      paragraphs: [`股市有风险，开户需谨慎。${BAN_NOTICE_STANDARD}`],
      title: ''
    })
    expect(html).toBe('<p>股市有风险，开户需谨慎。</p>')
  })

  it('「所有项目禁止上…」这类以短语开头的提示语整段丢弃', () => {
    const html = composeDescription({
      paragraphs: ['所有项目禁止上任何积分墙，悬赏平台，一经发现终止一切合作。', '开户需扫码'],
      title: ''
    })
    expect(html).toBe('<p>开户需扫码</p>')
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

  it('下架（经理自己下架）但价格与资料都未变化 → 重新上架，不按无变化跳过', () => {
    const result = decideItem(
      decisionInput({
        library: library({
          status: 'offline',
          price: 12,
          options: [{ label: '12.24-财通不限三任意卡-数据-12299', redirectUrl: QR_LINK }]
        })
      })
    )
    expect(result.action).toBe('republish')
    expect(result.republish).toBe(true)
    expect(result.price).toBe(12)
    expect(result.reasons.some((item) => item.includes('重新上架'))).toBe(true)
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

  it('小程序码资料：入口换成扫码图并清掉旧外链；换回外链资料时清掉旧扫码图', () => {
    expect(
      planOptions([{ label: '旧资料', redirectUrl: 'https://old' }], '旧资料', '', '/uploads/docqrcodes/a.png')
    ).toEqual([{ label: '旧资料', scanImageUrl: '/uploads/docqrcodes/a.png' }])

    expect(
      planOptions([{ label: '旧资料', scanImageUrl: '/uploads/docqrcodes/a.png' }], '旧资料', QR_LINK)
    ).toEqual([{ label: '旧资料', redirectUrl: QR_LINK }])

    const existing = [{ label: '旧资料', redirectUrl: 'https://old' }]
    expect(planOptions(existing, '新资料', '', '')).toEqual(existing)
  })

  it('optionsEqual 把扫码图纳入变更判定：换图算变化，缺字段与空串等价', () => {
    expect(
      optionsEqual(
        [{ label: 'A', redirectUrl: '', scanImageUrl: '/uploads/docqrcodes/a.png' }],
        [{ label: 'A', redirectUrl: '', scanImageUrl: '/uploads/docqrcodes/a.png' }]
      )
    ).toBe(true)
    expect(optionsEqual([{ label: 'A', redirectUrl: '' }], [{ label: 'A', redirectUrl: '', scanImageUrl: '' }])).toBe(true)
    expect(
      optionsEqual(
        [{ label: 'A', redirectUrl: '', scanImageUrl: '/uploads/docqrcodes/a.png' }],
        [{ label: 'A', redirectUrl: '' }]
      )
    ).toBe(false)
  })
})

// ===== 第二组真样本：无表头、无订单编号的券商渠道 =====

/** 价格单行（无编号版式） */
function positionalRows() {
  return parsePriceSheet(positionalSheetWords as SheetOcrPayload).rows
}

describe('parsePriceSheet 无表头版式（12.26-12.27 排单计划真实截图）', () => {
  const sheet = parsePriceSheet(positionalSheetWords as SheetOcrPayload)

  it('识别为 positional 版式：无表头、7 个产品行（序号 7 是空行已跳过）', () => {
    expect(sheet.format).toBe('positional')
    expect(sheet.headerFound).toBe(false)
    // 序号 1-8，但序号 7 整行空白，没有可建品的行，故只有 7 行
    expect(sheet.rows).toHaveLength(7)
    expect(sheet.rows.map((row) => row.orderNo)).toEqual(['', '', '', '', '', '', ''])
  })

  it('六列语义按内容签名还原：券商 / 户类型 / 卡种 / 单价 / 要求', () => {
    expect(sheet.rows.map((row) => row.broker)).toEqual([
      '中泰证券',
      '中信建投',
      '中信建投',
      '华泰证券',
      '华泰证券',
      '西南证状',
      '招商信用卡'
    ])
    expect(sheet.rows.map((row) => row.limitType)).toEqual([
      '限制3户',
      '不限制3户',
      '不限制3户',
      '基金户',
      '基金户',
      '限制3户',
      '面签版本'
    ])
    expect(sheet.rows.map((row) => row.cardType)).toEqual(['任意卡', '任意卡', '中信卡', '任意卡', '建行卡', '任意卡', ''])
  })

  it('单价列带箭头也能取准（↑ 被 OCR 成「1」时不能取成 1 元）', () => {
    expect(sheet.rows.map((row) => row.price)).toEqual([18, 15, 50, 15, 15, 20, 100])
  })

  it('产品标题按「券商+户类型+卡种-数据」，业务键跨批次稳定', () => {
    expect(sheet.rows.map((row) => row.productName)).toEqual([
      '中泰限制3户任意卡-数据',
      '中信建投不限制3户任意卡-数据',
      '中信建投不限制3户中信卡-数据',
      '华泰基金户任意卡-数据',
      '华泰基金户建行卡-数据',
      '西南证状限制3户任意卡-数据',
      '招商信用卡面签-数据'
    ])
    expect(sheet.rows[0].businessKey).toBe('中泰|限制3户|任意卡')
    expect(sheet.rows[6].businessKey).toBe('招商信用卡|面签|')
  })

  it('要求列换行不漏字，标题带的排单日期被取到', () => {
    expect(sheet.rows[0].requirement).toBe('可搭配三方，必须签约投顾')
    expect(sheet.rows[1].requirement).toBe('基金户任意卡可搭配三方需要登录')
    expect(sheet.dateHint).toBe('12.26-12.27')
  })

  it('底部四个空备注标签被分类但不点名任何产品（不会误停单/误改全表）', () => {
    expect(sheet.notes.map((note) => note.type)).toEqual([
      'offline',
      'file_replace',
      'new',
      'price_change'
    ])
    expect(sheet.notes.every((note) => note.names.length === 0 && note.orderNos.length === 0)).toBe(true)
    expect(sheet.notes.find((note) => note.type === 'offline')?.appliesToAll).toBe(false)
  })
})

describe('matchDocToRow 无编号匹配（真实文件名 + 真实价格单）', () => {
  const rows = positionalRows()

  it('中泰资料 → 第 1 行（券商+卡种+户类型+要求均命中）', () => {
    const match = matchDocToRow(
      '11.26中泰限三任意卡-手填可搭配三方 中泰限三任意卡-数据',
      rows
    )
    expect(match.ambiguous).toBe(false)
    expect(match.rowIndex).toBe(0)
    expect(rows[match.rowIndex as number].productName).toBe('中泰限制3户任意卡-数据')
    expect(match.score).toBeGreaterThanOrEqual(AUTO_MATCH_MIN_SCORE)
  })

  it('中信建投资料 → 第 2 行（「中信卡」行被卡种冲突排除）', () => {
    const match = matchDocToRow('12.1中信建投证券--基金户任意卡 中信建投 基金户 任意卡', rows)
    expect(match.ambiguous).toBe(false)
    expect(match.rowIndex).toBe(1)
    expect(rows[match.rowIndex as number].cardType).toBe('任意卡')
    expect(match.candidates.some((item) => item.rowIndex === 2)).toBe(false)
  })

  it('两份真资料命中 2 行，其余 5 行进入「价格表无资料」', () => {
    const matched = new Set<number>()
    for (const text of [
      '11.26中泰限三任意卡-手填可搭配三方 中泰限三任意卡-数据',
      '12.1中信建投证券--基金户任意卡 中信建投 基金户 任意卡'
    ]) {
      const match = matchDocToRow(text, rows)
      if (match.rowIndex !== null) matched.add(match.rowIndex)
    }
    expect([...matched].sort()).toEqual([0, 1])
    expect(rows.length - matched.size).toBe(5)
  })

  it('识别不出券商 → 不匹配并给出可读原因', () => {
    const match = matchDocToRow('某某资料-数据', rows)
    expect(match.rowIndex).toBeNull()
    expect(match.reason).toContain('券商')
  })

  it('卡种写错导致同券商两行打平 → 转人工而不是猜', () => {
    const duplicated = [
      { ...rows[0], businessKey: '中泰|限制3户|任意卡' },
      { ...rows[0], broker: '中泰证券', cardType: '任意卡', requirement: '', businessKey: '中泰|限制3户|任意卡#2' }
    ]
    const match = matchDocToRow('中泰证券任意卡-数据', duplicated)
    expect(match.ambiguous).toBe(true)
    expect(match.rowIndex).toBeNull()
    expect(match.reason).toContain('同时匹配多行')
  })
})

describe('无编号渠道的标题/业务键归一化', () => {
  it('户类型同义写法归一（限三 ↔ 限制3户，不限三第一优先）', () => {
    const row = { broker: '中泰证券', limitType: '限制3户', cardType: '任意卡' }
    expect(positionalTitle(row)).toBe('中泰限制3户任意卡-数据')
    expect(positionalBusinessKey(row)).toBe('中泰|限制3户|任意卡')
    expect(positionalBusinessKey({ broker: '中泰', limitType: '限三', cardType: '任意' })).toBe(
      '中泰|限制3户|任意卡'
    )
    expect(positionalBusinessKey({ broker: '华泰证券', limitType: '不限三', cardType: '建行卡' })).toBe(
      '华泰|不限制3户|建行卡'
    )
  })

  it('文件名中间残留的 .docx 被清掉，不再污染标题与产品名', () => {
    const parsed = parseDocxTitle('11.26中泰限三任意卡-手填可搭配三方.docx---签约投顾(19).docx')
    expect(parsed.baseName).toBe('11.26中泰限三任意卡-手填可搭配三方-签约投顾')
    expect(parsed.title).toBe('中泰限三任意卡-手填可搭配三方-签约投顾')
    expect(parsed.orderNo).toBe('')
  })

  it('两括号后缀 (43)(20) 被整体清掉，且不会把 43/20 当编号', () => {
    const parsed = parseDocxTitle('12.1中信建投证券--基金户任意卡(43)(20).doc')
    expect(parsed.baseName).toBe('12.1中信建投证券-基金户任意卡')
    expect(parsed.orderNo).toBe('')
  })

  it('库内标题按业务键反查：券商/卡种只认本轮价格表出现过的写法', () => {
    const dicts = buildMatchDicts(positionalRows())
    expect(businessKeyOfText('中泰证券-限三任意卡', dicts)).toBe('中泰|限制3户|任意卡')
    expect(businessKeyOfText('中泰限制3户任意卡-数据', dicts)).toBe('中泰|限制3户|任意卡')
    expect(businessKeyOfText('中信建投-不限三任意卡', dicts)).toBe('中信建投|不限制3户|任意卡')
    // 老渠道标题里的券商不在本轮价格表里 → 不产生业务键，两边互不干扰
    expect(businessKeyOfText('财通不限三任意卡-数据', dicts)).toBe('')
  })

  it('全局重名规避：按 ~ ! # 依次换标识符，用完再追加序号，仍冲突返回 null', () => {
    const base = '中泰限制3户任意卡-数据'
    expect(allocatePositionalTitle(base, () => false)).toBe(base)
    expect(allocatePositionalTitle(base, (title) => title === base)).toBe('中泰限制3户任意卡~数据')
    expect(
      allocatePositionalTitle(base, (title) => title === base || title === '中泰限制3户任意卡~数据')
    ).toBe('中泰限制3户任意卡!数据')
    expect(
      allocatePositionalTitle(base, (title) => title === base || /[~!]/.test(title))
    ).toBe('中泰限制3户任意卡#数据')
    const taken = new Set([base, '中泰限制3户任意卡~数据', '中泰限制3户任意卡!数据', '中泰限制3户任意卡#数据'])
    expect(allocatePositionalTitle(base, (title) => taken.has(title))).toBe('中泰限制3户任意卡~2数据')
    expect(allocatePositionalTitle(base, () => true)).toBeNull()
  })

  it('普通数据单：价格单没有「立返」→ 标题仍加「数据」后缀', () => {
    expect(positionalTitle({ broker: '中泰证券', limitType: '限制3户', cardType: '任意卡' })).toBe(
      '中泰限制3户任意卡-数据'
    )
    expect(
      positionalTitle({ broker: '中泰证券', limitType: '限制3户', cardType: '任意卡', settlement: '出数据结算' })
    ).toBe('中泰限制3户任意卡-数据')
  })

  it('立返单：价格单或资料文件名含「立返」→ 后缀改「立返」', () => {
    // 价格单行（结算方式）标记立返
    expect(
      positionalTitle({ broker: '中泰证券', limitType: '限制3户', cardType: '任意卡', settlement: '立返' })
    ).toBe('中泰限制3户任意卡-立返')
    // 价格单没写、资料文件名写了立返
    expect(
      positionalTitle({ broker: '中泰证券', limitType: '限制3户', cardType: '任意卡' }, '中泰限三任意卡-立返.docx')
    ).toBe('中泰限制3户任意卡-立返')
    // 重名规避沿用立返后缀，不退回「~数据」
    const base = '中泰限制3户任意卡-立返'
    expect(allocatePositionalTitle(base, (title) => title === base)).toBe('中泰限制3户任意卡~立返')
  })
})

describe('decidePositionalItem 无编号决策', () => {
  const base = {
    businessKey: '中泰|限制3户|任意卡',
    title: '中泰证券-限三任意卡',
    sheetPrice: 18,
    priceConflict: false,
    library: null,
    links: ['https://a'],
    docCount: 1,
    titleTaken: false,
    priceDeductionCents: 200
  }

  it('库内无同产品 → 新建草稿，单价按全局扣减', () => {
    const decision = decidePositionalItem(base)
    expect(decision.action).toBe('create')
    expect(decision.price).toBe(16)
  })

  it('同业务键多行且单价不一致 → 整组转人工', () => {
    const decision = decidePositionalItem({ ...base, priceConflict: true })
    expect(decision.action).toBe('manual')
    expect(decision.code).toBe('MANUAL_AMBIGUOUS_ROW')
  })

  it('库内已上架同产品：链接变化 → 换资料并要求二次确认', () => {
    const decision = decidePositionalItem({
      ...base,
      library: {
        id: 'p_1',
        title: '中泰证券-限三任意卡',
        status: 'published',
        price: 16,
        options: [{ label: '中泰限三任意卡', redirectUrl: 'https://old' }]
      }
    })
    expect(decision.action).toBe('update_file')
    expect(decision.requiresPublishedConfirm).toBe(true)
    expect(decision.republish).toBe(false)
  })

  it('库内同产品为经理自己下架：价格与链接都没变也重新上架', () => {
    const decision = decidePositionalItem({
      ...base,
      library: {
        id: 'p_1',
        title: '中泰证券-限三任意卡',
        status: 'offline',
        price: 16,
        options: [{ label: '中泰限三任意卡', redirectUrl: 'https://a' }]
      }
    })
    expect(decision.action).toBe('republish')
    expect(decision.republish).toBe(true)
    expect(decision.price).toBe(16)
    expect(decision.requiresPublishedConfirm).toBe(false)
    expect(decision.reasons.some((item) => item.includes('重新上架'))).toBe(true)
  })

  it('库内同产品为管理员下架：仍转人工，不自动上架', () => {
    const decision = decidePositionalItem({
      ...base,
      library: {
        id: 'p_1',
        title: '中泰证券-限三任意卡',
        status: 'admin_offline',
        price: 16,
        options: [{ label: '中泰限三任意卡', redirectUrl: 'https://a' }]
      }
    })
    expect(decision.action).toBe('manual')
    expect(decision.code).toBe('MANUAL_ADMIN_OFFLINE')
  })
})

describe('planGroupOptions 一行多资料', () => {
  it('新建：每份资料一个选项', () => {
    expect(
      planGroupOptions(undefined, [
        { label: '中泰限三任意卡-数据', link: 'https://a' },
        { label: '中泰限三任意卡-签约投顾', link: 'https://b' }
      ])
    ).toEqual([
      { label: '中泰限三任意卡-数据', redirectUrl: 'https://a' },
      { label: '中泰限三任意卡-签约投顾', redirectUrl: 'https://b' }
    ])
  })

  it('已有产品：份数一致时原地替换链接，不新增选项', () => {
    expect(
      planGroupOptions([{ label: '旧资料', redirectUrl: 'https://old' }], [
        { label: '中泰限三任意卡-数据', link: 'https://new' }
      ])
    ).toEqual([{ label: '中泰限三任意卡-数据', redirectUrl: 'https://new' }])
  })

  it('已有产品：份数变多时追加，不删除其它资料', () => {
    const options = planGroupOptions([{ label: '数据', redirectUrl: 'https://a' }], [
      { label: '数据', link: 'https://a' },
      { label: '签约投顾', link: 'https://b' }
    ])
    expect(options).toHaveLength(2)
    expect(options[0].redirectUrl).toBe('https://a')
    expect(options[1].redirectUrl).toBe('https://b')
  })
})

describe('docx 正文里的疑似二维码图片地址', () => {
  it('INCLUDEPICTURE 域代码里的 URL 被提取为提示，不会当成做单链接', () => {
    const xml =
      '<w:p><w:r><w:instrText>INCLUDEPICTURE \\d "https://cn.mikecrm.com/ugc_6_a/form/qr/ahPLQp0.png?v=x" \\* MERGEFORMATINET</w:instrText></w:r></w:p>'
    expect(extractLinkHints(xml)).toEqual(['https://cn.mikecrm.com/ugc_6_a/form/qr/ahPLQp0.png?v=x'])
  })

  it('普通段落里的 URL 同样提取，命名空间地址不误报', () => {
    const xml =
      '<w:p><w:r><w:t>开户链接：https://jiudingkeji.mikecrm.com/CgqK4YT</w:t></w:r></w:p>'
    expect(extractLinkHints(xml)).toEqual(['https://jiudingkeji.mikecrm.com/CgqK4YT'])
  })
})

describe('parsePriceSheet 第三种版式（项目名称/单价/交单格式/备注 + 分组横幅）', () => {
  const sheet = parsePriceSheet(taggedSheetWords as SheetOcrPayload)

  it('识别为 tagged 版式：17 行数据、3 处重复表头不重复出行', () => {
    expect(sheet.headerFound).toBe(true)
    expect(sheet.format).toBe('tagged')
    expect(sheet.rows).toHaveLength(17)
    expect(sheet.rows.every((row) => row.orderNo === '')).toBe(true)
    expect(sheet.ocrQuality).toBeUndefined()
  })

  it('交单格式进要求列、备注列进结算列（语义对齐老版式，列名不同也能取到）', () => {
    expect(sheet.rows[0].requirement).toBe('按文件交单')
    expect(sheet.rows[0].settlement).toBe('出数据结算')
    expect(sheet.rows[1].requirement).toBe('下号短信')
    expect(sheet.rows[1].settlement).toBe('立返')
    // 单价含小数，不被箭头/单位干扰
    expect(sheet.rows[4].price).toBe(5.5)
    expect(sheet.rows.map((row) => row.price)).toEqual([16, 20, 20, 13, 5.5, 13, 17, 20, 16, 14, 19, 10, 12, 10, 16, 11, 18])
  })

  it('左侧标签列（私聊/换/新增）不混进项目名称', () => {
    expect(sheet.rows.map((row) => row.rawName)).not.toContain('私聊')
    expect(sheet.rows.every((row) => !/^私聊|^换|^新增/.test(row.rawName))).toBe(true)
  })

  it('项目名称切成券商/户类型/卡种/限定语，四段业务键两两不同', () => {
    expect(sheet.rows[1].broker).toBe('中泰')
    expect(sheet.rows[1].limitType).toBe('限制3户')
    expect(sheet.rows[1].qualifier).toBe('农行订阅版')
    expect(sheet.rows[13].qualifier).toBe('开通otc')
    const keys = sheet.rows.map((row) => row.businessKey)
    expect(new Set(keys).size).toBe(17)
    // 老的三段键写法在无限定语时保持原样
    expect(sheet.rows[6].businessKey).toBe('中泰|限制3户|任意卡')
    expect(sheet.rows[13].businessKey).toBe('中泰|不限制3户|任意卡|开通otc')
  })

  it('分组横幅记为区块标记：既不产出行，也不产生警告', () => {
    expect(sheet.sections?.map((section) => section.text)).toEqual([
      '立返证券',
      '数据证券',
      '限三数据',
      '数据不限三任意卡',
      '建行数据'
    ])
    expect(sheet.rows.some((row) => sheet.sections?.some((section) => section.text === row.rawName))).toBe(false)
    expect(sheet.warnings).toEqual([])
  })

  it('表内整行注释（在倒数第二行之前）被捕获为备注，不是被丢掉', () => {
    expect(sheet.notes).toHaveLength(1)
    expect(sheet.notes[0].type).toBe('remark')
    expect(sheet.notes[0].text).toBe('养老金开户加挂（养老金开户需有五大行一类卡）')
    expect(sheet.notes[0].appliesToAll).toBe(false)
  })

  it('标题按「券商+户类型+卡种（限定语）-数据」，17 个标题唯一、无需 ~数据 改名', () => {
    expect(sheet.rows[10].productName).toBe('兴业不限制3户任意卡（限制苹果手机）-数据')
    const taken = new Set<string>()
    let renamed = 0
    for (const row of sheet.rows) {
      const base = positionalTitle(row)
      const allocated = allocatePositionalTitle(base, (candidate) => taken.has(candidate))
      expect(allocated).not.toBeNull()
      if (allocated !== base) renamed += 1
      taken.add(allocated as string)
    }
    expect(renamed).toBe(0)
    expect(taken.size).toBe(17)
  })
})

describe('三种版式互不干扰', () => {
  it('标准版式仍是 standard、编号与列语义不变', () => {
    const sheet = parsePriceSheet(sheetWords as SheetOcrPayload)
    expect(sheet.format).toBe('standard')
    expect(sheet.headerFound).toBe(true)
    expect(sheet.rows.every((row) => row.orderNo.length > 0)).toBe(true)
    expect(sheet.sections).toBeUndefined()
  })

  it('无表头版式仍是 positional、业务键仍是三段', () => {
    const sheet = parsePriceSheet(positionalSheetWords as SheetOcrPayload)
    expect(sheet.format).toBe('positional')
    expect(sheet.headerFound).toBe(false)
    expect(sheet.rows[0].businessKey).toBe('中泰|限制3户|任意卡')
    expect(sheet.rows[0].qualifier).toBeUndefined()
    expect(sheet.rows[0].broker).toBe('中泰证券')
  })

  it('同一份词表不会同时被判成两种版式', () => {
    expect(parsePriceSheet(sheetWords as SheetOcrPayload).format).toBe('standard')
    expect(parsePriceSheet(positionalSheetWords as SheetOcrPayload).format).toBe('positional')
    expect(parsePriceSheet(taggedSheetWords as SheetOcrPayload).format).toBe('tagged')
  })
})

describe('parseSheetText 文本价格表（markdown/CSV 直入，不经过 OCR）', () => {
  const text = readFileSync('apps/api/src/utils/__tests__/fixtures/aiWorkbench/taggedSheetText.md', 'utf8')
  const sheet = parseSheetText(text)

  it('17 行数据、无警告、版式仍是 tagged（与截图通道共用无编号链路）', () => {
    expect(sheet.headerFound).toBe(true)
    expect(sheet.format).toBe('tagged')
    expect(sheet.rows).toHaveLength(17)
    expect(sheet.warnings).toEqual([])
    // 文本通道没有 OCR 概念，不该出现不可靠行
    expect(sheet.rows.every((row) => !row.unreliable)).toBe(true)
  })

  it('单价（含 5.5）与交单格式→要求、备注→结算 全部逐行对齐', () => {
    expect(sheet.rows.map((row) => row.price)).toEqual([
      16, 20, 20, 13, 5.5, 13, 17, 20, 16, 14, 19, 10, 12, 10, 16, 11, 18
    ])
    expect(sheet.rows.map((row) => row.requirement)).toEqual([
      '按文件交单', '下号短信', '下号短信', '下号短信', '下号短信', '按文件交单', '按文件交单', '按文件交单',
      '按文件交单', '按文件交单', '按文件交单', '按文件交单', '按文件交单', '按文件交单', '按文件交单', '按文件交单', '按文件交单'
    ])
    expect(sheet.rows[0].settlement).toBe('出数据结果')
    expect(sheet.rows[4].settlement).toBe('立返')
  })

  it('多出来的标签列（私聊/换/新增）被识别并丢弃，名称不被污染', () => {
    expect(sheet.rows[1].rawName).toBe('中泰限三农行（订阅版）')
    expect(sheet.rows[3].rawName).toBe('中泰不限三任意卡（订阅版）')
    expect(sheet.rows[6].rawName).toBe('中泰限三任意卡')
    expect(sheet.rows[13].rawName).toBe('中泰不限三任意卡（开通otc）')
    expect(sheet.rows.some((row) => /^(私聊|换|新增)/.test(row.rawName))).toBe(false)
  })

  it('券商/户类型/卡种/限定语与四段业务键全部拆对且唯一', () => {
    expect(sheet.rows[0].broker).toBe('华兴')
    expect(sheet.rows[1].qualifier).toBe('农行订阅版')
    expect(sheet.rows[14].broker).toBe('中信建投')
    expect(sheet.rows[15].qualifier).toBe('建行基金户')
    expect(sheet.rows.map((row) => row.businessKey)).toContain('中泰|限制3户|任意卡')
    expect(sheet.rows.map((row) => row.businessKey)).toContain('中泰|不限制3户|任意卡|开通otc')
    expect(new Set(sheet.rows.map((row) => row.businessKey)).size).toBe(17)
  })

  it('5 个分组横幅被识别为区块标记，表头前的文档标题不计入', () => {
    expect(sheet.sections?.map((section) => section.text)).toEqual([
      '立返证券', '数据证券', '限三数据', '数据不限三任意卡', '建行数据'
    ])
  })

  it('跨列注释（### 养老金开户加挂…）进备注，且不作用于全表', () => {
    expect(sheet.notes).toHaveLength(1)
    expect(sheet.notes[0].type).toBe('remark')
    expect(sheet.notes[0].text).toBe('养老金开户加挂（养老金开户需有五大行一类卡）')
    expect(sheet.notes[0].appliesToAll).toBe(false)
  })

  it('17 个标题唯一、无需 ~数据 改名，且与截图通道同名', () => {
    expect(sheet.rows[10].productName).toBe('兴业不限制3户任意卡（限制苹果手机）-数据')
    const taken = new Set<string>()
    for (const row of sheet.rows) {
      const allocated = allocatePositionalTitle(positionalTitle(row), (candidate) => taken.has(candidate))
      expect(allocated).toBe(positionalTitle(row))
      taken.add(allocated as string)
    }
    expect(taken.size).toBe(17)
  })

  it('备注列写「立返」的行按立返单命名，其余仍是数据单', () => {
    // 第 1-4 行（立返证券区块）与最后一行（工行养老金）备注列都是「立返」
    expect(sheet.rows[1].productName).toBe('中泰限制3户（农行订阅版）-立返')
    expect(sheet.rows[4].productName).toBe('工行（一拖N）-立返')
    expect(sheet.rows[16].productName).toBe('工行（养老金）-立返')
    expect(sheet.rows[0].productName).toBe('华兴（二类户）-数据')
    expect(sheet.rows[6].productName).toBe('中泰限制3户任意卡-数据')
  })

  it('真实文件名逐条定向命中，不产生歧义', () => {
    const cases: Array<[string, string]> = [
      ['6.23 兴业不限三任意卡传截图（限苹果手机）(23).docx', '兴业不限三任意卡（限制苹果手机）传图'],
      ['12.14中泰不限三任意卡（订阅版）-立返（11）.docx', '中泰不限三任意卡（订阅版）'],
      ['12.19 华泰不限三建行基金户（8）.doc', '华泰不限三建行基金户']
    ]
    for (const [fileName, expected] of cases) {
      const parsed = parseDocxTitle(fileName)
      const match = matchDocToRow([parsed.productName, parsed.baseName].join(' '), sheet.rows, {
        qualifier: extractQualifier(parsed.productName)
      })
      expect(match.rowIndex).not.toBeNull()
      expect(sheet.rows[match.rowIndex as number].rawName).toBe(expected)
      expect(match.ambiguous).toBe(false)
    }
  })

  it('全角竖线/全角空格/CRLF/BOM 归一化后结果一致', () => {
    const messy = `\uFEFF${text.replace(/\|/g, '｜').replace(/ {2}/g, '\u3000')}`
    const normalized = parseSheetText(messy)
    expect(normalized.rows).toHaveLength(17)
    expect(normalized.rows.map((row) => row.price)).toEqual(sheet.rows.map((row) => row.price))
  })

  it('CSV（逗号分隔）与 TSV 同样可解析', () => {
    const csv = '项目名称,单价,交单格式,备注\n兴业不限三任意卡（限制苹果手机）传图,19,按文件交单,出数据结算\n'
    const fromCsv = parseSheetText(csv)
    expect(fromCsv.rows).toHaveLength(1)
    expect(fromCsv.rows[0].rawName).toBe('兴业不限三任意卡（限制苹果手机）传图')
    expect(fromCsv.rows[0].price).toBe(19)

    const tsv = '项目名称\t单价\t交单格式\t备注\n华泰不限三任意卡\t10\t按文件交单\t出数据结算\n'
    const fromTsv = parseSheetText(tsv)
    expect(fromTsv.rows[0].productName).toBe('华泰不限制3户任意卡-数据')
  })

  it('没有表头时明确报错，不猜字段', () => {
    const broken = parseSheetText('华兴二类户入金 16\n中泰限三农行 20')
    expect(broken.headerFound).toBe(false)
    expect(broken.rows).toHaveLength(0)
    expect(broken.warnings[0]).toContain('未能从文本中识别到价格表表头')
  })

  it('列数与表头不一致的行被跳过并给出第几行，不写入半截数据', () => {
    const text2 = '项目名称|单价|交单格式|备注\n华泰不限三任意卡|10|按文件交单|出数据结算|多一列|再多一列\n中泰限三任意卡|17|按文件交单|出数据结算\n'
    const parsed = parseSheetText(text2)
    expect(parsed.rows).toHaveLength(1)
    expect(parsed.rows[0].rawName).toBe('中泰限三任意卡')
    expect(parsed.warnings.some((warning) => warning.includes('第 2 行列数与表头不一致'))).toBe(true)
  })
})

describe('matchDocToRow 限定语（真实文件名 + 真实价格单）', () => {
  const rows = parsePriceSheet(taggedSheetWords as SheetOcrPayload).rows
  const matchByFileName = (fileName: string) => {
    const parsed = parseDocxTitle(fileName)
    return matchDocToRow([parsed.productName, parsed.baseName].join(' '), rows, {
      qualifier: extractQualifier(parsed.productName)
    })
  }

  it('兴业资料 → 兴业（限制苹果手机）传图（限苹果手机 ↔ 限制苹果手机 视为同一限定语）', () => {
    const match = matchByFileName('6.23 兴业不限三任意卡传截图（限苹果手机）(23).docx')
    expect(match.rowIndex).not.toBeNull()
    expect(rows[match.rowIndex as number].rawName).toBe('兴业不限三任意卡（限制苹果手机）传图')
    expect(match.ambiguous).toBe(false)
  })

  it('中泰（新开OTC）→ 开通otc 行，不会被订阅版行抢走', () => {
    const match = matchByFileName('12.29 中泰不限三任意卡（新开OTC）.doc')
    expect(match.rowIndex).not.toBeNull()
    expect(rows[match.rowIndex as number].qualifier).toBe('开通otc')
  })

  it('限定语冲突的行被直接排除，不参与打分', () => {
    const conflict = matchDocToRow('12.29 中泰不限三任意卡（手填）', rows, { qualifier: '手填' })
    const labels = conflict.candidates.map((candidate) => candidate.label)
    expect(labels.some((label) => label.includes('订阅版'))).toBe(false)
    expect(labels.some((label) => label.includes('开通otc'))).toBe(false)
    // 不写限定语的同组行仍可作候选，避免价格单没写括号时把真资料误杀
    expect(labels.some((label) => label.includes('任意卡-数据'))).toBe(true)
  })

  it('华泰建行基金户不再与华泰任意卡打平', () => {
    const match = matchByFileName('12.19 华泰不限三建行基金户.docx')
    expect(match.rowIndex).not.toBeNull()
    expect(rows[match.rowIndex as number].rawName).toBe('华泰不限三建行基金户')
    expect(match.ambiguous).toBe(false)
  })
})

describe('matchDocToRow 限定语三档 + 名称核心词（本轮三条真实报错样本）', () => {
  const rows = parseSheetText(
    readFileSync('apps/api/src/utils/__tests__/fixtures/aiWorkbench/taggedSheetText.md', 'utf8')
  ).rows
  const matchByFileName = (fileName: string) => {
    const parsed = parseDocxTitle(fileName)
    return matchDocToRow([parsed.productName, parsed.baseName].join(' '), rows, {
      qualifier: extractQualifier(parsed.productName)
    })
  }

  it('括号里是交单方式（下号短信）时不再当限定语：工行三方一拖N → 工行一拖N', () => {
    const parsed = parseDocxTitle('12.29 工行三方一拖N-立返（下号短信）(23).docx')
    expect(extractQualifier(parsed.productName)).toBe('一拖N')
    const match = matchByFileName('12.29 工行三方一拖N-立返（下号短信）(23).docx')
    expect(match.rowIndex).not.toBeNull()
    expect(rows[match.rowIndex as number].rawName).toBe('工行一拖N')
  })

  it('括号里是数值说明（入金0.01）时忽略，不算限定语', () => {
    const parsed = parseDocxTitle('12.29 华兴二类户（入金0.01）-数据单(23).docx')
    expect(extractQualifier(parsed.productName)).toBe('二类户')
    const match = matchByFileName('12.29 华兴二类户（入金0.01）-数据单(23).docx')
    expect(match.rowIndex).not.toBeNull()
    expect(rows[match.rowIndex as number].rawName).toBe('华兴二类户入金')
  })

  it('「添加企微」与「企微」是同一限定语（互相包含不判冲突）', () => {
    const match = matchByFileName('12.29 西南限三任意卡（添加企微）(23).docx')
    expect(match.rowIndex).not.toBeNull()
    expect(rows[match.rowIndex as number].rawName).toBe('西南限三任意卡（企微）')
  })

  it('限定语互斥仍然硬过滤（订阅版 vs 开通otc）', () => {
    const match = matchDocToRow('12.29 中泰不限三任意卡（订阅版）', rows, { qualifier: '订阅版' })
    expect(match.rowIndex).not.toBeNull()
    const labels = match.candidates.map((candidate) => candidate.label)
    expect(labels.some((label) => label.includes('开通otc'))).toBe(false)
  })

  it('守卫：名称核心词不得把并列歧义变成自动匹配（中泰不限三任意卡 无限定语）', () => {
    const match = matchByFileName('12.29 中泰不限三任意卡.doc')
    expect(match.rowIndex).toBeNull()
    expect(match.ambiguous).toBe(true)
    expect(match.reason).toContain('同时匹配多行')
    // 并列的三行分数必须仍然相同，说明核心词没有偷偷给某一行加分
    const tied = match.candidates.filter((candidate) => candidate.score === match.score)
    expect(tied.length).toBeGreaterThanOrEqual(3)
  })

  it('守卫：限定语一致时才能定向命中，不会被并列拖走', () => {
    const match = matchByFileName('12.29 中泰不限三任意卡（新开OTC）.doc')
    expect(match.rowIndex).not.toBeNull()
    expect(rows[match.rowIndex as number].qualifier).toBe('开通otc')
  })

  it('失败时给出子原因与最接近的 1-3 行，供「指定为…」兜底', () => {
    // 兴业只有一行且限定语互斥 → 候选被踢光，但仍要给出最接近行，供经理一键指定
    const match = matchByFileName('12.29 兴业不限三任意卡（订阅版）.doc')
    expect(match.rowIndex).toBeNull()
    expect(match.reason).toContain('互斥')
    expect(match.nearMisses?.length).toBeGreaterThan(0)
    expect(match.nearMisses?.length).toBeLessThanOrEqual(3)
    expect(match.nearMisses?.every((item) => Number.isInteger(item.rowIndex))).toBe(true)
    expect(rows[match.nearMisses?.[0].rowIndex as number].rawName).toBe('兴业不限三任意卡（限制苹果手机）传图')
  })

  it('未识别出券商时明确归因，不伪造候选', () => {
    const match = matchDocToRow('某某渠道资料', rows, { qualifier: '' })
    expect(match.rowIndex).toBeNull()
    expect(match.reason).toContain('未能从文件名/正文识别出券商')
    expect(match.candidates).toHaveLength(0)
  })
})

describe('低质量 OCR 不产出错误数据', () => {
  it('本地 tesseract 原图词表：整表为 0 行，并标记 ocrQuality=low', () => {
    const sheet = parsePriceSheet(taggedSheetLowQualityWords as SheetOcrPayload)
    expect(sheet.rows).toHaveLength(0)
    expect(sheet.headerFound).toBe(false)
    expect(sheet.ocrQuality).toBe('low')
    expect(sheet.warnings).toEqual(['未识别到价格表表头与数据行'])
  })

  it('放大后 tesseract 词表：结构能识别，但每一行都被判不可靠并给出可读原因', () => {
    const sheet = parsePriceSheet(taggedSheetUpscaledWords as SheetOcrPayload)
    expect(sheet.format).toBe('tagged')
    expect(sheet.rows.length).toBeGreaterThan(0)
    expect(sheet.rows.every((row) => row.unreliable === true)).toBe(true)
    expect(sheet.rows.every((row) => Boolean(row.unreliableReason))).toBe(true)
    // 服务层据此转人工；整表警告里说明有多少行被拦下
    expect(sheet.warnings.some((warning) => warning.includes('识别不可靠'))).toBe(true)
  })

  it('名称被读错（中信建投…作意卡…）时即使置信度不低也判不可靠', () => {
    const sheet = parsePriceSheet(taggedSheetUpscaledWords as SheetOcrPayload)
    const broken = sheet.rows.find((row) => row.rawName.includes('作意卡'))
    expect(broken).toBeDefined()
    expect(broken?.unreliable).toBe(true)
    expect(broken?.unreliableReason).toContain('无法识别的内容')
  })
})
