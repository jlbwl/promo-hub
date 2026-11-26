/**
 * 影子期逐单核验：按流水快照重算应发金额，与实际写入金额比对。
 * 只核对有明确计算口径的分成与节点 2 奖励，冲正流水不参与。
 */
export interface ShadowRecordLike {
  id: string
  userId: string
  type: string
  amountCents: number | string
  orderId: string
  calcSnapshot: unknown
}

export interface ShadowMismatch {
  recordId: string
  userId: string
  type: string
  orderId: string
  amountCents: number
  expectedCents: number | null
  diffCents: number | null
  reason: string
}

const toInt = (value: unknown): number => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : 0
}

function parseSnapshot(raw: unknown): Record<string, unknown> | null {
  if (!raw) return null
  if (typeof raw === 'object') return raw as Record<string, unknown>
  if (typeof raw !== 'string') return null
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export function expectedShadowCents(record: ShadowRecordLike): {
  expectedCents: number | null
  reason: string
} {
  const snapshot = parseSnapshot(record.calcSnapshot)
  if (!snapshot) return { expectedCents: null, reason: '快照缺失或无法解析' }
  if (snapshot.mode !== 'shadow') {
    return { expectedCents: null, reason: '快照模式不是 shadow' }
  }

  if (record.type === 'referral_share') {
    const priceCents = toInt(snapshot.orderPriceCents)
    const rateBps = toInt(snapshot.rateBps)
    if (priceCents <= 0 || rateBps <= 0) {
      return { expectedCents: null, reason: '快照缺少订单金额或分成率' }
    }
    return {
      expectedCents: Math.round((priceCents * rateBps) / 10000),
      reason: '',
    }
  }

  if (record.type === 'invite_node2') {
    const rewardCents = toInt(snapshot.rewardCents)
    if (rewardCents <= 0) return { expectedCents: null, reason: '快照缺少节点奖励金额' }
    return { expectedCents: rewardCents, reason: '' }
  }

  return { expectedCents: null, reason: '不支持的流水类型' }
}

export function checkShadowRecords(records: ShadowRecordLike[]): {
  checked: number
  mismatches: ShadowMismatch[]
} {
  const mismatches: ShadowMismatch[] = []
  let checked = 0
  for (const record of records) {
    if (record.type !== 'referral_share' && record.type !== 'invite_node2') continue
    checked += 1
    const actualCents = toInt(record.amountCents)
    const { expectedCents, reason } = expectedShadowCents(record)
    if (expectedCents !== null && expectedCents === actualCents && !reason) continue
    mismatches.push({
      recordId: record.id,
      userId: record.userId,
      type: record.type,
      orderId: record.orderId,
      amountCents: actualCents,
      expectedCents,
      diffCents: expectedCents === null ? null : actualCents - expectedCents,
      reason: reason || '金额与快照重算不一致',
    })
  }
  return { checked, mismatches }
}