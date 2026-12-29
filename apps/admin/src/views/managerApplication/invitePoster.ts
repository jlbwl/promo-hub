/**
 * 渠道经理入驻邀请海报：暖米白视觉对齐用户端「好物推荐」海报（ProductDetailView），
 * 含入驻申请与经理端登录两个二维码，供管理端导出后转发给渠道经理。
 */
import QRCode from 'qrcode'

export interface ManagerInvitePosterOptions {
  /** 对外入驻申请表链接 */
  joinUrl: string
  /** 渠道经理端登录页链接 */
  loginUrl: string
}

export const POSTER_FILE_NAME = '渠道经理入驻邀请.png'

const POSTER_WIDTH = 750
const POSTER_HEIGHT = 1010
const POSTER_FONT = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'

/** 与用户端海报同一套暖米白配色，主题调整时两处一起改 */
const POSTER_COLORS = {
  bgFrom: '#F8F5EF',
  bgMid: '#F5EBD9',
  bgTo: '#EFE0C6',
  stripe: 'rgba(120, 92, 50, 0.05)',
  label: '#7A6852',
  accent: '#B4863F',
  title: '#241C14',
  body: '#4A4034',
  subtitle: '#6B5C49',
  card: '#FFFFFF',
  cardLine: 'rgba(180, 134, 63, 0.45)',
  footer: '#756A5B',
}

/** 入驻所需材料：海报与后台说明共用一份口径 */
export const INVITE_MATERIALS = [
  '营业执照（原件拍照或扫描件）',
  '法人身份证头像页（信息清晰可辨）',
  '法人实名手机号（用于接收验证码）',
] as const

/** 圆角矩形路径（不依赖较新的 CanvasRenderingContext2D.roundRect） */
const traceRoundedRect = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void => {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + w - r, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + r)
  ctx.lineTo(x + w, y + h - r)
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  ctx.lineTo(x + r, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}

/** 按宽度换行，超出最大行数时截断并补省略号 */
const wrapText = (
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] => {
  const chars = Array.from(text)
  const lines: string[] = []
  let current = ''
  let index = 0

  while (index < chars.length) {
    if (current && ctx.measureText(current + chars[index]).width > maxWidth) {
      lines.push(current)
      current = ''
      if (lines.length === maxLines - 1) {
        let rest = chars.slice(index).join('')
        while (rest && ctx.measureText(`${rest}…`).width > maxWidth) {
          rest = rest.slice(0, -1)
        }
        lines.push(rest ? `${rest}…` : '…')
        return lines
      }
    } else {
      current += chars[index]
      index += 1
    }
  }

  if (current) lines.push(current)
  return lines
}

/** dataURL → Image：canvas 内绘制二维码前必须等图片解码完成 */
const loadImage = (src: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('海报二维码加载失败'))
    image.src = src
  })

/** 绘制单个二维码卡片：白底实心保证扫码留白，卡片内下方标注用途 */
const drawQrCard = (
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  x: number,
  y: number,
  label: string
): void => {
  const size = 280
  const qrSize = 200

  traceRoundedRect(ctx, x, y, size, size, 24)
  ctx.fillStyle = POSTER_COLORS.card
  ctx.fill()
  ctx.lineWidth = 2
  ctx.strokeStyle = POSTER_COLORS.cardLine
  traceRoundedRect(ctx, x, y, size, size, 24)
  ctx.stroke()

  ctx.drawImage(image, x + (size - qrSize) / 2, y + 24, qrSize, qrSize)

  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'
  ctx.fillStyle = POSTER_COLORS.title
  ctx.font = `600 22px ${POSTER_FONT}`
  ctx.fillText(label, x + size / 2, y + 236)
}

/**
 * 生成入驻邀请海报（750×1010 PNG dataURL）：
 * 标题文案 + 入驻所需材料 + 「提交申请」「登录后台」双二维码，风格与用户端推广海报一致。
 */
export async function buildManagerInvitePoster(
  options: ManagerInvitePosterOptions
): Promise<string> {
  const canvas = document.createElement('canvas')
  canvas.width = POSTER_WIDTH
  canvas.height = POSTER_HEIGHT
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('当前环境不支持海报绘制')

  const qrOptions = {
    width: 400,
    margin: 1,
    errorCorrectionLevel: 'M' as const,
    color: { dark: POSTER_COLORS.title, light: '#FFFFFF' },
  }
  const [joinQr, loginQr] = await Promise.all([
    QRCode.toDataURL(options.joinUrl, qrOptions),
    QRCode.toDataURL(options.loginUrl, qrOptions),
  ])
  const [joinImage, loginImage] = await Promise.all([loadImage(joinQr), loadImage(loginQr)])

  // 背景渐变与斜向细纹，与用户端海报同源
  const bg = ctx.createLinearGradient(0, 0, POSTER_WIDTH, POSTER_HEIGHT)
  bg.addColorStop(0, POSTER_COLORS.bgFrom)
  bg.addColorStop(0.55, POSTER_COLORS.bgMid)
  bg.addColorStop(1, POSTER_COLORS.bgTo)
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, POSTER_WIDTH, POSTER_HEIGHT)

  ctx.strokeStyle = POSTER_COLORS.stripe
  ctx.lineWidth = 2
  for (let x = -160; x < POSTER_WIDTH; x += 14) {
    ctx.beginPath()
    ctx.moveTo(x, 0)
    ctx.lineTo(x + 140, POSTER_HEIGHT)
    ctx.stroke()
  }

  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'

  // 顶部标签与短线
  ctx.fillStyle = POSTER_COLORS.label
  ctx.font = `500 24px ${POSTER_FONT}`
  ctx.fillText('渠道经理招募', 60, 66)
  ctx.fillStyle = POSTER_COLORS.accent
  ctx.fillRect(60, 106, 76, 4)

  // 主标题
  ctx.fillStyle = POSTER_COLORS.title
  ctx.font = `650 52px ${POSTER_FONT}`
  ctx.fillText('渠道经理入驻邀请', 60, 142)

  // 副标题（最多 2 行）
  ctx.fillStyle = POSTER_COLORS.subtitle
  ctx.font = `400 26px ${POSTER_FONT}`
  const subtitleLines = wrapText(
    ctx,
    '提交资料通过审核后，用法人实名手机号登录后台接单',
    POSTER_WIDTH - 120,
    2
  )
  subtitleLines.forEach((line, index) => {
    ctx.fillText(line, 60, 222 + index * 40)
  })

  // 入驻所需材料卡片
  const cardY = 316
  traceRoundedRect(ctx, 60, cardY, 630, 248, 24)
  ctx.fillStyle = POSTER_COLORS.card
  ctx.fill()
  ctx.lineWidth = 2
  ctx.strokeStyle = POSTER_COLORS.cardLine
  traceRoundedRect(ctx, 60, cardY, 630, 248, 24)
  ctx.stroke()

  ctx.fillStyle = POSTER_COLORS.title
  ctx.font = `600 28px ${POSTER_FONT}`
  ctx.fillText('入驻所需材料', 92, cardY + 32)

  INVITE_MATERIALS.forEach((material, index) => {
    const itemY = cardY + 86 + index * 50
    ctx.beginPath()
    ctx.arc(100, itemY + 12, 5, 0, Math.PI * 2)
    ctx.fillStyle = POSTER_COLORS.accent
    ctx.fill()

    ctx.fillStyle = POSTER_COLORS.body
    ctx.font = `400 24px ${POSTER_FONT}`
    ctx.fillText(material, 120, itemY)
  })

  // 双二维码卡片：左侧提交申请，右侧已入驻登录
  const qrY = 620
  drawQrCard(ctx, joinImage, 75, qrY, '扫码提交入驻申请')
  drawQrCard(ctx, loginImage, 395, qrY, '已入驻 · 扫码登录')

  // 底部说明
  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'
  ctx.fillStyle = POSTER_COLORS.footer
  ctx.font = `400 22px ${POSTER_FONT}`
  ctx.fillText('审核通过后，用申请手机号接收短信验证码登录', POSTER_WIDTH / 2, 946)

  return canvas.toDataURL('image/png')
}
