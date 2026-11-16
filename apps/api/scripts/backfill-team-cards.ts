#!/usr/bin/env tsx
/**
 * 历史用户补建团队收款卡（阶段 2）。
 *
 * 默认 **dry-run 只读**：只输出盘点与补建计划，不写库。
 * 显式追加 --apply 才逐条建卡（幂等，可重复执行）。
 *
 * 用法：
 *   pnpm --filter @promo/api exec tsx scripts/backfill-team-cards.ts
 *   pnpm --filter @promo/api exec tsx scripts/backfill-team-cards.ts --apply
 */
import { getErrorMessage } from '@promo/shared'
import pool, { query } from '../src/db.js'
import { maskPhone } from '../src/utils/phone.js'
import { normalizeTeamName } from '../src/services/TeamNameService.js'
import {
  createCardForExistingUser,
  listDefaultTeamNameCandidates,
} from '../src/services/PaymentCardService.js'

const APPLY = process.argv.includes('--apply')

interface CandidateRow {
  id: string
  phone: string | null
  nickname: string | null
  teamName: string | null
  cardId: string | null
  nameCardId: string | null
  nameCardTeamUserId: string | null
}

type Action = 'skip-has-card' | 'bind-legacy-card' | 'create-card' | 'create-with-default-name' | 'conflict'

interface PlanItem {
  action: Action
  userId: string
  phone: string
  phoneRaw: string
  teamName: string
  contactName: string
  cardId?: string
  reason?: string
}

const ACTION_LABEL: Record<Action, string> = {
  'skip-has-card': '已有卡（跳过）',
  'bind-legacy-card': '绑定历史卡',
  'create-card': '按团队名补建',
  'create-with-default-name': '用手机号默认名补建',
  conflict: '名称冲突（跳过）',
}

function buildPlan(rows: CandidateRow[]): PlanItem[] {
  return rows.map((row) => {
    const teamName = normalizeTeamName(row.teamName)
    const contactName = row.nickname || row.phone || ''
    const base = {
      userId: row.id,
      phone: maskPhone(row.phone || ''),
      phoneRaw: row.phone || '',
      teamName,
      contactName,
    }

    if (row.cardId) return { ...base, action: 'skip-has-card' as Action }
    if (row.nameCardId) {
      if (row.nameCardTeamUserId && row.nameCardTeamUserId !== row.id) {
        return {
          ...base,
          action: 'conflict' as Action,
          reason: `名称「${teamName}」的卡片已绑定其他团队 ${row.nameCardTeamUserId}`,
        }
      }
      return {
        ...base,
        action: 'bind-legacy-card' as Action,
        cardId: row.nameCardId,
        reason: `历史卡 ${row.nameCardId}`,
      }
    }
    if (!teamName) return { ...base, action: 'create-with-default-name' as Action }
    return { ...base, action: 'create-card' as Action }
  })
}

function printReport(plan: PlanItem[]): void {
  const counts = new Map<Action, number>()
  for (const item of plan) counts.set(item.action, (counts.get(item.action) || 0) + 1)

  console.log(`\n补建计划（共 ${plan.length} 位用户，模式：${APPLY ? 'APPLY 写库' : 'DRY-RUN 只读'}）`)
  for (const [action, label] of Object.entries(ACTION_LABEL)) {
    console.log(`- ${label}: ${counts.get(action as Action) || 0}`)
  }

  const pending = plan.filter((item) => item.action !== 'skip-has-card')
  if (pending.length > 0) {
    console.log('\n明细：')
    for (const item of pending) {
      const name = item.teamName || '（空，将用手机号默认名）'
      console.log(
        `  [${ACTION_LABEL[item.action]}] userId=${item.userId} phone=${item.phone} team=${name}` +
          (item.reason ? ` | ${item.reason}` : '')
      )
    }
  }
}

async function applyPlan(plan: PlanItem[]): Promise<void> {
  let succeeded = 0
  let failed = 0

  for (const item of plan) {
    if (item.action === 'skip-has-card') continue

    if (item.action === 'conflict') {
      console.warn(`跳过 ${item.userId}：${item.reason || '名称冲突'}`)
      failed += 1
      continue
    }

    if (item.action === 'bind-legacy-card') {
      const cardId = item.cardId || ''
      await query(
        'UPDATE customers SET teamUserId = ?, updatedAt = NOW() WHERE id = ? AND (teamUserId IS NULL OR teamUserId = ?)',
        [item.userId, cardId, item.userId]
      )
      console.log(`已绑定历史卡 ${cardId} → ${item.userId}`)
      succeeded += 1
      continue
    }

    const names =
      item.action === 'create-with-default-name' && item.phoneRaw
        ? listDefaultTeamNameCandidates(item.phoneRaw)
        : [item.teamName]

    let created = false
    for (const name of names) {
      try {
        await createCardForExistingUser(item.userId, name, item.contactName || item.phone)
        console.log(`已补建 ${item.userId} → 团队名「${name}」`)
        succeeded += 1
        created = true
        break
      } catch (error) {
        if (item.action === 'create-with-default-name') continue
        console.warn(`补建失败 ${item.userId}：${getErrorMessage(error)}`)
        failed += 1
        break
      }
    }
    if (!created && item.action === 'create-with-default-name') {
      console.warn(`补建失败 ${item.userId}：20 个默认名候选均被占用`)
      failed += 1
    }
  }

  console.log(`\n完成：成功 ${succeeded}，失败/跳过 ${failed}`)
}

async function main(): Promise<void> {
  const rows = (await query(
    `SELECT u.id, u.phone, u.nickname, u.teamName,
            c.id AS cardId,
            c2.id AS nameCardId, c2.teamUserId AS nameCardTeamUserId
       FROM users u
       LEFT JOIN customers c
              ON c.teamUserId COLLATE utf8mb4_unicode_ci = u.id COLLATE utf8mb4_unicode_ci
       LEFT JOIN customers c2
              ON c2.groupName COLLATE utf8mb4_general_ci = u.teamName COLLATE utf8mb4_general_ci
             AND TRIM(u.teamName) <> ''
      ORDER BY u.createdAt ASC`
  )) as CandidateRow[]

  const plan = buildPlan(rows)
  printReport(plan)

  if (!APPLY) {
    console.log('\n当前为 dry-run，未写入任何数据。确认无误后追加 --apply 执行。')
    return
  }
  await applyPlan(plan)
}

main()
  .catch((error) => {
    console.error('补建脚本执行失败：', getErrorMessage(error))
    process.exitCode = 1
  })
  .finally(async () => {
    await pool.end()
  })
