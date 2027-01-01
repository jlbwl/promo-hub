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

const MANAGER_BASE = 'http://localhost:3002/manager'

const now = '2026-11-15 10:00:00'

async function loginAsManager(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('manager_token', 'dev-preview-token')
    localStorage.setItem('manager_info', JSON.stringify({
      id: 'm-1',
      name: '张经理',
      phone: '13800000000',
      teamName: '一队',
    }))
  })
}

function seedBatches(state: MockState, status: 'pending_funding' | 'funded') {
  seedDetail(
    state,
    makeBatch({ id: 'b-pending', batchNo: 'JS20261115010', status: 'pending_funding' }),
    [
      makeItem({ id: 'i-1', batchId: 'b-pending', orderId: 'o-1' }),
      makeItem({ id: 'i-2', batchId: 'b-pending', orderId: 'o-2', payeeNameSnapshot: '王推广' }),
    ]
  )
  seedDetail(
    state,
    makeBatch({
      id: 'b-funded',
      batchNo: 'JS20261115011',
      status: 'funded',
      fundingAmountCents: 20000,
      fundingAccount: '招商银行 6225****1234',
      fundingVoucherNo: '202611150001',
      fundingRegisteredAt: now,
      fundingConfirmedAt: now,
    }),
    [
      makeItem({ id: 'i-11', batchId: 'b-funded', orderId: 'o-11' }),
      makeItem({ id: 'i-12', batchId: 'b-funded', orderId: 'o-12', payeeNameSnapshot: '王推广' }),
    ]
  )
  expect(status).toBeTruthy()
}

test.describe('经理端桌面 1440', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  let state: MockState

  test.beforeEach(async ({ page }) => {
    state = createState()
    seedBatches(state, 'pending_funding')
    await loginAsManager(page)
    await installSettlementMocks(page, state)
  })

  test('待结算订单 → 生成批次（幂等键复用）→ 登记付款 → 上传/下载凭证', async ({ page }) => {
    await page.goto(`${MANAGER_BASE}/settlements`)
    await expect(page.getByRole('heading', { name: '待结算订单' }).or(page.getByRole('tab', { name: '待结算订单' }))).toBeVisible()
    const rows = page.getByRole('tabpanel', { name: '待结算订单' }).locator('.el-table__body-wrapper tbody tr')
    await expect(rows).toHaveCount(2)

    await rows.nth(0).locator('.el-checkbox').click()
    await rows.nth(1).locator('.el-checkbox').click()
    await expect(page.locator('.candidate-footer-text')).toContainText('已选 2 笔')
    await expect(page.locator('.candidate-footer-text')).toContainText('¥188.50')

    // 第一次提交模拟 500，弹窗不关闭；第二次沿用同一个 Idempotency-Key 成功
    state.createMode = 'fail500'
    await page.getByRole('button', { name: '生成结算批次' }).click()
    const createDialog = page.locator('.el-dialog').filter({ hasText: '生成结算批次' })
    await expect(createDialog).toBeVisible()
    await createDialog.locator('textarea').fill('11 月上半月第一批')
    await createDialog.getByRole('button', { name: '确认生成' }).click()
    await expect(page.locator('.el-message').last()).toContainText('服务器开小差')
    await expect(createDialog).toBeVisible()

    state.createMode = 'ok'
    await createDialog.getByRole('button', { name: '确认生成' }).click()
    await expect(page).toHaveURL(/\/manager\/settlements\/b-created/)
    await expect(page.locator('.detail-header h3')).toHaveText('JS20261115002')
    await expect(page.locator('.detail-header .el-tag').first()).toHaveText('待付款')

    expect(state.createKeys).toHaveLength(2)
    expect(state.createKeys[0]).toBeTruthy()
    expect(state.createKeys[1]).toBe(state.createKeys[0])

    // 登记付款：金额锁定为应付总额
    await page.getByRole('button', { name: '登记付款' }).click()
    const fundingDialog = page.locator('.el-dialog').filter({ hasText: '登记付款（经理 → 平台）' })
    await expect(fundingDialog).toBeVisible()
    await expect(fundingDialog.locator('.settle-amount')).toHaveText('¥200.00')
    await fundingDialog.getByPlaceholder('如：招商银行 6225****1234 / 微信转账 张经理').fill('招商银行 6225****1234')
    await fundingDialog.getByRole('button', { name: '提交登记' }).click()
    await expect(page.locator('.el-message').last()).toContainText('付款登记成功')
    await expect(page.locator('.detail-header .el-tag').first()).toHaveText('待复核')

    // 上传批次凭证（真实 multipart 请求被 mock 拦截）
    const fileInput = page.locator('.voucher-upload input[type=file]')
    await fileInput.setInputFiles({
      name: 'pingan-transfer.png',
      mimeType: 'image/png',
      buffer: Buffer.from('fake-png'),
    })
    await expect(page.locator('.el-message').last()).toContainText('凭证上传成功')
    await expect(page.locator('.voucher-item').first()).toContainText('pingan-transfer.png')

    // 鉴权下载：走 blob + a[download]
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('.voucher-item').first().getByRole('button', { name: '下载' }).click(),
    ])
    expect(download.suggestedFilename()).toBe('pingan-transfer.png')
    expect(state.calls.some((call) => call.path.includes('/vouchers/') && call.path.includes('/download'))).toBe(true)
  })

  test('未收款时打款按钮禁用且有文案；批量详情不出现取消按钮', async ({ page }) => {
    await page.goto(`${MANAGER_BASE}/settlements/b-pending`)
    await expect(page.locator('.detail-header h3')).toHaveText('JS20261115010')
    await expect(page.getByRole('button', { name: '取消批次' })).toHaveCount(0)

    const payButton = page.getByRole('button', { name: '登记打款' }).first()
    await expect(payButton).toBeDisabled()
    await page.locator('.payout-tooltip-trigger').first().hover()
    await expect(page.getByText('待平台确认收款后可登记打款').first()).toBeVisible()
  })

  test('部分打款累计展示，超额被拦截并给出中文提示', async ({ page }) => {
    await page.goto(`${MANAGER_BASE}/settlements/b-funded`)
    await expect(page.locator('.detail-header .el-tag').first()).toHaveText('已收款')

    const firstRow = page.locator('.el-table__body-wrapper tbody tr').first()
    await firstRow.getByRole('button', { name: '登记打款' }).click()
    const payDialog = page.locator('.el-dialog').filter({ hasText: '登记打款（平台 → 推广者）' })
    const amountInput = payDialog.locator('input[type=number]')
    await expect(amountInput).toHaveValue('100.00')
    await amountInput.fill('30')
    await payDialog.getByRole('button', { name: '确认登记' }).click()
    await expect(page.locator('.el-message').last()).toContainText('打款登记成功')
    await expect(page.locator('.el-table__body-wrapper tbody tr').first()).toContainText('30.00')

    // OVERPAY：界面必须是中文映射，而不是原始 reason
    state.payMode = 'overpay'
    await page.locator('.el-table__body-wrapper tbody tr').first().getByRole('button', { name: '登记打款' }).click()
    await expect(amountInput).toHaveValue('70.00')
    await payDialog.getByRole('button', { name: '确认登记' }).click()
    await expect(page.locator('.el-message').last()).toContainText('打款金额超过该笔剩余应付金额')
    await expect(page.getByText('OVERPAY')).toHaveCount(0)
  })

  test('ORDER_ALREADY_IN_BATCH 提示为中文，不出现原始 reason', async ({ page }) => {
    state.createMode = 'conflict'
    await page.goto(`${MANAGER_BASE}/settlements`)
    const rows = page.getByRole('tabpanel', { name: '待结算订单' }).locator('.el-table__body-wrapper tbody tr')
    await rows.nth(0).locator('.el-checkbox').click()
    await page.getByRole('button', { name: '生成结算批次' }).click()
    await page.locator('.el-dialog').filter({ hasText: '生成结算批次' }).getByRole('button', { name: '确认生成' }).click()
    await expect(page.locator('.el-message').last()).toContainText('所选订单中有已被其他批次占用的')
    await expect(page.getByText('ORDER_ALREADY_IN_BATCH')).toHaveCount(0)
  })
})

test.describe('经理端移动端 375 / 320', () => {
  for (const viewport of [
    { width: 375, height: 667 },
    { width: 320, height: 568 },
  ]) {
    test.describe(`${viewport.width}px`, () => {
      test.use({ viewport })

      let state: MockState

      test.beforeEach(async ({ page }) => {
        state = createState()
        seedBatches(state, 'pending_funding')
        await loginAsManager(page)
        await installSettlementMocks(page, state)
      })

      test('卡片勾选 + 底部操作区不被 Tabbar 遮挡 + 无横向溢出 + 分页单行', async ({ page }) => {
        await page.goto(`${MANAGER_BASE}/settlements?tab=candidates`)
        const cards = page.locator('.candidate-card')
        await expect(cards.first()).toBeVisible()
        await cards.first().click()
        // 底部操作区由布局层的 MobileActionBar 承载（teleport 到 #mobile-action-host），
        // 类名是 .mobile-action-bar；内容仍是「已选 N 笔 + 清空 + 生成批次」
        const bar = page.locator('.mobile-action-bar')
        await expect(bar).toBeVisible()
        await expect(bar).toContainText('已选 1 笔')

        const tabbar = page.locator('.mobile-tabbar')
        const barBox = await bar.boundingBox()
        const tabbarBox = await tabbar.boundingBox()
        expect(barBox && tabbarBox).toBeTruthy()
        expect(barBox!.y + barBox!.height).toBeLessThanOrEqual(tabbarBox!.y + 1)

        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth
        )
        expect(overflow).toBeLessThanOrEqual(0)

        await page.getByRole('tab', { name: '结算批次' }).click()
        const pagination = page
          .getByRole('tabpanel', { name: '结算批次' })
          .locator('.pagination-container--mobile .el-pagination')
          .first()
        await expect(pagination).toBeVisible()
        const pagerMetrics = await pagination.evaluate((el) => ({
          height: el.getBoundingClientRect().height,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
        }))
        expect(pagerMetrics.height).toBeLessThan(48)
        expect(pagerMetrics.scrollWidth).toBeLessThanOrEqual(pagerMetrics.clientWidth + 1)
        const overflow2 = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth
        )
        expect(overflow2).toBeLessThanOrEqual(0)
      })

      test('生成批次弹层内部可滚动、按钮可见可点', async ({ page }) => {
        await page.goto(`${MANAGER_BASE}/settlements?tab=candidates`)
        await page.locator('.candidate-card').first().click()
        const bar = page.locator('.mobile-action-bar')
        await bar.getByRole('button', { name: '生成批次' }).click()
        const dialog = page.locator('.el-dialog').filter({ hasText: '生成结算批次' })
        await expect(dialog).toBeVisible()
        const body = dialog.locator('.el-dialog__body')
        const bodyMetrics = await body.evaluate((el) => ({
          overflowY: getComputedStyle(el).overflowY,
          maxHeight: getComputedStyle(el).maxHeight,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
        }))
        expect(['auto', 'scroll']).toContain(bodyMetrics.overflowY)
        expect(bodyMetrics.maxHeight).not.toBe('none')
        const viewport = page.viewportSize()
        expect(viewport).toBeTruthy()
        expect(bodyMetrics.clientHeight).toBeLessThanOrEqual(Math.ceil(viewport!.height * 0.66) + 2)
        // 内容超出时确实可以滚动
        if (bodyMetrics.scrollHeight > bodyMetrics.clientHeight + 1) {
          const scrolled = await body.evaluate((el) => {
            el.scrollTop = el.scrollHeight
            return el.scrollTop
          })
          expect(scrolled).toBeGreaterThan(0)
        }
        const confirmButton = dialog.getByRole('button', { name: '确认生成' })
        const buttonBox = await confirmButton.boundingBox()
        expect(buttonBox).toBeTruthy()
        expect(buttonBox!.y + buttonBox!.height).toBeLessThanOrEqual(viewport!.height + 1)
        await expect(confirmButton).toBeEnabled()
        await confirmButton.click()
        await expect(page).toHaveURL(/\/manager\/settlements\/b-created/)
      })

      test('批次详情：无取消按钮、底部操作区在 Tabbar 之上、无横向溢出', async ({ page }) => {
        await page.goto(`${MANAGER_BASE}/settlements/b-pending`)
        await expect(page.locator('.detail-header h3')).toBeVisible()
        await expect(page.getByRole('button', { name: '取消批次' })).toHaveCount(0)
        await expect(page.getByText('待平台确认收款后可登记打款').first()).toBeVisible()

        const detailBar = page.locator('.mobile-detail-bar')
        await expect(detailBar).toBeVisible()
        const detailBox = await detailBar.boundingBox()
        const tabbarBox = await page.locator('.mobile-tabbar').boundingBox()
        expect(detailBox && tabbarBox).toBeTruthy()
        expect(detailBox!.y + detailBox!.height).toBeLessThanOrEqual(tabbarBox!.y + 1)

        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth
        )
        expect(overflow).toBeLessThanOrEqual(0)
      })
    })
  }
})
