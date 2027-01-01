import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import {
  createState,
  installSettlementMocks,
  makeBatch,
  makeItem,
  seedDetail,
  type MockState,
} from './mock'

const ADMIN_BASE = 'http://localhost:3001/admin'
const now = '2026-11-15 10:00:00'

async function loginAsAdmin(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('admin_token', 'dev-preview-token')
    localStorage.setItem('admin_info', JSON.stringify({
      id: 'a-1',
      name: '平台管理员',
      phone: '13700000000',
      role: 'admin',
    }))
  })
}

function seedAdmin(state: MockState) {
  seedDetail(
    state,
    makeBatch({
      id: 'b-review',
      batchNo: 'JS20261115021',
      status: 'funded_pending_review',
      fundingAmountCents: 20000,
      fundingAccount: '招商银行 6225****1234',
      fundingRegisteredAt: now,
    }),
    [makeItem({ id: 'i-21', batchId: 'b-review' }), makeItem({ id: 'i-22', batchId: 'b-review', orderId: 'o-2' })]
  )
  seedDetail(
    state,
    makeBatch({
      id: 'b-pay',
      batchNo: 'JS20261115022',
      status: 'funded',
      // 只有历史团队结算批次走「平台 → 推广者」逐单打款与到账确认
      settleMode: 'legacy_team_payout',
      fundingAmountCents: 20000,
      fundingAccount: '招商银行 6225****1234',
      fundingRegisteredAt: now,
      fundingConfirmedAt: now,
    }),
    [makeItem({ id: 'i-31', batchId: 'b-pay' }), makeItem({ id: 'i-32', batchId: 'b-pay', orderId: 'o-2' })]
  )
  seedDetail(
    state,
    makeBatch({
      id: 'b-paid',
      batchNo: 'JS20261115023',
      status: 'paying',
      settleMode: 'legacy_team_payout',
      fundingAmountCents: 20000,
      paidItemCount: 1,
      confirmedItemCount: 0,
    }),
    [
      makeItem({ id: 'i-41', batchId: 'b-paid', status: 'paid', paidAmountCents: 10000, paidAt: now, paymentMethod: '微信转账' }),
      makeItem({ id: 'i-42', batchId: 'b-paid', orderId: 'o-2' }),
    ]
  )
  seedDetail(
    state,
    makeBatch({ id: 'b-clean', batchNo: 'JS20261115024', status: 'pending_funding' }),
    [makeItem({ id: 'i-51', batchId: 'b-clean' }), makeItem({ id: 'i-52', batchId: 'b-clean', orderId: 'o-2' })]
  )
}

test.describe('管理端 1440', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  let state: MockState

  test.beforeEach(async ({ page }) => {
    state = createState()
    seedAdmin(state)
    await loginAsAdmin(page)
    await installSettlementMocks(page, state)
  })

  test('批次列表/筛选与复核通过', async ({ page }) => {
    await page.goto(`${ADMIN_BASE}/settlements`)
    await expect(page.getByRole('heading', { name: '线下结算' })).toBeVisible()
    await expect(page.locator('.el-table__body-wrapper tbody tr')).toHaveCount(4)

    await page.locator('.filter-bar .el-select').first().click()
    await page.getByRole('option', { name: '一队' }).click()
    await expect.poll(() => state.calls.some((call) => call.path.includes('managerId=m-1'))).toBe(true)

    await page.goto(`${ADMIN_BASE}/settlements/b-review`)
    await expect(page.locator('.detail-header h3')).toHaveText('JS20261115021')
    await page.getByRole('button', { name: '复核通过' }).click()
    const messageBox = page.locator('.el-message-box')
    await expect(messageBox).toContainText('¥200.00')
    await messageBox.getByRole('button', { name: '确认收款' }).click()
    await expect(page.locator('.el-message').last()).toContainText('已确认收款')
    // b-review 是默认的 manager_only 批次：经理向平台交款复核通过即批次完成，
    // 不再推进订单/佣金发放；推广者是否拿到钱由团队尾款打款闭环决定，不在本用例断言。
    await expect(page.locator('.detail-header .el-tag').first()).toHaveText('已完成')
    expect(state.calls.some((call) => call.path.endsWith('/funding/confirm'))).toBe(true)
  })

  test('历史团队结算批次复核通过后仍停在「已收款」，待平台逐单打款', async ({ page }) => {
    // legacy_team_payout 是历史批次：复核只确认收到经理款项，必须再逐单打款给推广者，
    // 因此状态停在 funded（已收款），不会直接变成已完成。
    seedDetail(
      state,
      makeBatch({
        id: 'b-legacy-review',
        batchNo: 'JS20261115025',
        status: 'funded_pending_review',
        settleMode: 'legacy_team_payout',
        fundingAmountCents: 20000,
        fundingAccount: '招商银行 6225****1234',
        fundingRegisteredAt: now,
      }),
      [
        makeItem({ id: 'i-61', batchId: 'b-legacy-review' }),
        makeItem({ id: 'i-62', batchId: 'b-legacy-review', orderId: 'o-2' }),
      ]
    )
    await page.goto(`${ADMIN_BASE}/settlements/b-legacy-review`)
    await expect(page.locator('.detail-header .el-tag').first()).toHaveText('待复核')
    await page.getByRole('button', { name: '复核通过' }).click()
    const messageBox = page.locator('.el-message-box')
    await expect(messageBox).toContainText('¥200.00')
    await messageBox.getByRole('button', { name: '确认收款' }).click()
    await expect(page.locator('.el-message').last()).toContainText('已确认收款')
    await expect(page.locator('.detail-header .el-tag').first()).toHaveText('已收款')
    expect(state.calls.some((call) => call.path.endsWith('/funding/confirm'))).toBe(true)
    // 逐单打款入口仍在：明细行可以登记打款（manager_only 批次不提供该入口）
    const itemsSection = page
      .locator('section.detail-card')
      .filter({ has: page.getByRole('heading', { level: 4, name: /^明细（/ }) })
    await expect(
      itemsSection.locator('.el-table__body-wrapper tbody tr').first().getByRole('button', { name: '登记打款' })
    ).toBeVisible()
  })

  test('驳回付款必须填写原因并在详情回显', async ({ page }) => {
    await page.goto(`${ADMIN_BASE}/settlements/b-review`)
    await page.getByRole('button', { name: '驳回付款' }).click()
    const messageBox = page.locator('.el-message-box')
    await messageBox.locator('input').fill('金额不符')
    await messageBox.getByRole('button', { name: '确认驳回' }).click()
    await expect(page.locator('.el-message').last()).toContainText('已驳回')
    await expect(page.locator('.detail-header .el-tag').first()).toHaveText('待付款')
    await expect(page.getByText('上次复核被驳回：金额不符')).toBeVisible()
  })

  test('登记打款 → 到账确认 → 代传凭证', async ({ page }) => {
    await page.goto(`${ADMIN_BASE}/settlements/b-pay`)
    const firstRow = page.locator('.el-table__body-wrapper tbody tr').first()
    await firstRow.getByRole('button', { name: '登记打款' }).click()
    const dialog = page.locator('.el-dialog').filter({ hasText: '登记打款（平台 → 推广者）' })
    await expect(dialog.locator('input[type=number]')).toHaveValue('100.00')
    await dialog.getByRole('button', { name: '确认登记' }).click()
    await expect(page.locator('.el-message').last()).toContainText('打款登记成功')

    const paidRow = page.locator('.el-table__body-wrapper tbody tr').first()
    await expect(paidRow).toContainText('已打款')
    await paidRow.getByRole('button', { name: '确认到账' }).click()
    await page.locator('.el-message-box').getByRole('button', { name: '确认到账' }).click()
    await expect(page.locator('.el-message').last()).toContainText('到账确认成功')
    await expect(page.locator('.el-table__body-wrapper tbody tr').first()).toContainText('已到账')

    await page.locator('.voucher-upload input[type=file]').setInputFiles({
      name: 'admin-upload.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('fake-pdf'),
    })
    await expect(page.locator('.el-message').last()).toContainText('凭证上传成功')
    await expect(page.locator('.voucher-item').filter({ hasText: 'admin-upload.pdf' })).toBeVisible()
  })

  test('部分打款累计展示，超额被拦截并给出中文提示', async ({ page }) => {
    // 平台 → 推广者的打款登记在 80daffe4 后只保留在管理端，本用例承接经理端原断言
    await page.goto(`${ADMIN_BASE}/settlements/b-pay`)
    await expect(page.locator('.detail-header .el-tag').first()).toHaveText('已收款')

    const itemsSection = page
      .locator('section.detail-card')
      .filter({ has: page.getByRole('heading', { level: 4, name: /^明细（/ }) })
    const firstRow = itemsSection.locator('.el-table__body-wrapper tbody tr').first()
    await firstRow.getByRole('button', { name: '登记打款' }).click()
    const payDialog = page.locator('.el-dialog').filter({ hasText: '登记打款（平台 → 推广者）' })
    const amountInput = payDialog.locator('input[type=number]')
    await expect(amountInput).toHaveValue('100.00')
    await amountInput.fill('30')
    await payDialog.getByRole('button', { name: '确认登记' }).click()
    await expect(page.locator('.el-message').last()).toContainText('打款登记成功')
    // 累计展示：应付 / 已付 / 剩余 = 100.00 / 30.00 / 70.00
    await expect(itemsSection.locator('.el-table__body-wrapper tbody tr').first()).toContainText('30.00')

    // OVERPAY：界面必须是中文映射，而不是原始 reason
    state.payMode = 'overpay'
    await itemsSection
      .locator('.el-table__body-wrapper tbody tr')
      .first()
      .getByRole('button', { name: '登记打款' })
      .click()
    await expect(amountInput).toHaveValue('70.00')
    // 填 30 元（未超剩余）以通过前端校验，让服务端 409 OVERPAY 真正走到文案映射
    await amountInput.fill('30')
    await payDialog.getByRole('button', { name: '确认登记' }).click()
    await expect(page.locator('.el-message').last()).toContainText('打款金额超过该笔剩余应付金额')
    await expect(page.getByText('OVERPAY')).toHaveCount(0)
  })

  test('批次导出：对账单 / 明细 / 对账汇总', async ({ page }) => {
    // 管理端「取消批次」入口已在 80daffe4 移除（撤销改为经理本人操作、服务层仅允许 manager），
    // 该用例保留仍然有效的导出与对账断言，取消相关步骤随功能下线一并移除
    await page.goto(`${ADMIN_BASE}/settlements/b-clean`)
    await expect(page.locator('.detail-header h3')).toHaveText('JS20261115024')

    const [batchCsv] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: '导出对账单' }).click(),
    ])
    expect(batchCsv.suggestedFilename()).toContain('对账单.csv')

    await page.goto(`${ADMIN_BASE}/settlements`)
    const [itemsCsv] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: '导出明细' }).click(),
    ])
    expect(itemsCsv.suggestedFilename()).toContain('结算明细')

    await page.getByRole('button', { name: '对账汇总' }).click()
    const reconDialog = page.locator('.el-dialog').filter({ hasText: '对账汇总' })
    await expect(reconDialog.locator('.recon-item').first()).toContainText('批次数')
    await expect(reconDialog.locator('.el-table__body-wrapper tbody tr')).toHaveCount(1)
    const [reconCsv] = await Promise.all([
      page.waitForEvent('download'),
      reconDialog.getByRole('button', { name: '导出对账汇总' }).click(),
    ])
    expect(reconCsv.suggestedFilename()).toContain('结算对账汇总')
  })
})
