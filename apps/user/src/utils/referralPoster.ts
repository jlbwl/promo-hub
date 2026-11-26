const POSTER_FONT = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'

const COLORS = {
  bgFrom: '#F8F5EF',
  bgMid: '#F5EBD9',
  bgTo: '#EFE0C6',
  stripe: 'rgba(120, 92, 50, 0.05)',
  label: '#7A6852',
  accent: '#B4863F',
  title: '#241C14',
  card: '#FFFFFF',
  cardLine: 'rgba(180, 134, 63, 0.45)',
  footer: '#756A5B',
  code: '#722312',
}

export interface ReferralPosterInput {
  qrDataUrl: string
  inviteCode: string
  subtitle?: string
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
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

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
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

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('二维码加载失败'))
    image.src = src
  })
}

/** 生成 750×1100 的邀请海报，返回 PNG dataURL；由页面展示后长按保存 */
export async function buildReferralPoster(input: ReferralPosterInput): Promise<string> {
  const W = 750
  const H = 1100
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('当前环境不支持海报绘制')

  const bg = ctx.createLinearGradient(0, 0, W, H)
  bg.addColorStop(0, COLORS.bgFrom)
  bg.addColorStop(0.55, COLORS.bgMid)
  bg.addColorStop(1, COLORS.bgTo)
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, W, H)

  ctx.strokeStyle = COLORS.stripe
  ctx.lineWidth = 2
  for (let x = -160; x < W; x += 14) {
    ctx.beginPath()
    ctx.moveTo(x, 0)
    ctx.lineTo(x + 140, H)
    ctx.stroke()
  }

  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.fillStyle = COLORS.label
  ctx.font = `500 24px ${POSTER_FONT}`
  ctx.fillText('邀请有礼', 60, 76)
  ctx.fillStyle = COLORS.accent
  ctx.fillRect(60, 116, 76, 4)

  ctx.fillStyle = COLORS.title
  ctx.font = `650 54px ${POSTER_FONT}`
  ctx.fillText('邀请你加入', 60, 164)

  const subtitle = input.subtitle || '注册完成实名，解锁专属邀请奖励'
  ctx.fillStyle = COLORS.label
  ctx.font = `400 26px ${POSTER_FONT}`
  wrapText(ctx, subtitle, W - 120, 2).forEach((line, index) => {
    ctx.fillText(line, 60, 250 + index * 40)
  })

  const cardY = H - 540
  traceRoundedRect(ctx, (W - 420) / 2, cardY, 420, 420, 28)
  ctx.fillStyle = COLORS.card
  ctx.fill()
  ctx.lineWidth = 2
  ctx.strokeStyle = COLORS.cardLine
  traceRoundedRect(ctx, (W - 420) / 2, cardY, 420, 420, 28)
  ctx.stroke()

  const qrImage = await loadImage(input.qrDataUrl)
  ctx.drawImage(qrImage, (W - 300) / 2, cardY + 30, 300, 300)

  ctx.textAlign = 'center'
  ctx.fillStyle = COLORS.code
  ctx.font = `600 28px ${POSTER_FONT}`
  ctx.fillText(`邀请码 ${input.inviteCode}`, W / 2, cardY + 356)

  ctx.fillStyle = COLORS.footer
  ctx.font = `400 24px ${POSTER_FONT}`
  ctx.fillText('微信扫码 · 打开邀请页', W / 2, H - 70)

  return canvas.toDataURL('image/png')
}