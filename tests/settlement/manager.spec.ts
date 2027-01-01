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
    // 待收款批次：经理本人创建、未登记付款 → 服务层给 canCancel=true，可撤销
    makeBatch({ id: 'b-pending', batchNo: 'JS20261115010', status: 'pending_funding', canCancel: true }),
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

    // 登记付款：金额锁定为应付总额；付款凭证在登记弹层内一并上传（80daffe4 起
    // 批次详情只在「待付款」阶段提供上传入口，登记后上传入口关闭）
    await page.getByRole('button', { name: '登记付款' }).click()
    const fundingDialog = page.locator('.el-dialog').filter({ hasText: '登记付款（经理 → 平台）' })
    await expect(fundingDialog).toBeVisible()
    await expect(fundingDialog.locator('.settle-amount')).toHaveText('¥200.00')
    await fundingDialog.getByPlaceholder('如：招商银行 6225****1234 / 微信转账 张经理').fill('招商银行 6225****1234')

    // 上传批次凭证（真实 multipart 请求被 mock 拦截）
    await fundingDialog.locator('input[type=file]').setInputFiles({
      name: 'pingan-transfer.png',
      mimeType: 'image/png',
      buffer: Buffer.from('fake-png'),
    })
    await expect(page.locator('.el-message').last()).toContainText('凭证上传成功')

    await fundingDialog.getByRole('button', { name: '提交登记' }).click()
    await expect(page.locator('.el-message').last()).toContainText('付款登记成功')
    await expect(page.locator('.detail-header .el-tag').first()).toHaveText('待复核')
    await expect(page.locator('.voucher-item').first()).toContainText('pingan-transfer.png')

    // 鉴权下载：走 blob + a[download]
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('.voucher-item').first().getByRole('button', { name: '下载' }).click(),
    ])
    expect(download.suggestedFilename()).toBe('pingan-transfer.png')
    expect(state.calls.some((call) => call.path.includes('/vouchers/') && call.path.includes('/download'))).toBe(true)
  })

  test('未收款批次：只有「登记付款 / 撤销批次」，逐单打款与取消入口都不在经理端', async ({ page }) => {
    await page.goto(`${MANAGER_BASE}/settlements/b-pending`)
    await expect(page.locator('.detail-header h3')).toHaveText('JS20261115010')

    // 80daffe4 起结算解耦：经理只向平台交款，给推广者打款由平台在管理端登记，
    // 经理端明细「仅用于对账」，不再出现逐单「登记打款」
    await expect(page.getByRole('button', { name: '登记打款' })).toHaveCount(0)
    await expect(page.locator('.section-tip').filter({ hasText: '明细仅用于对账' })).toBeVisible()

    // 撤销入口用的是「撤销批次」，且只对本人创建、未登记付款的批次开放（canCancel）
    await expect(page.getByRole('button', { name: '取消批次' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '撤销批次' })).toBeVisible()
    await expect(page.getByRole('button', { name: '登记付款' })).toBeVisible()

    // 登记付款后批次进入待复核，服务层不再给撤销入口（canCancel=false），撤销按钮消失
    await page.getByRole('button', { name: '登记付款' }).click()
    const fundingDialog = page.locator('.el-dialog').filter({ hasText: '登记付款（经理 → 平台）' })
    await fundingDialog
      .getByPlaceholder('如：招商银行 6225****1234 / 微信转账 张经理')
      .fill('招商银行 6225****1234')
    await fundingDialog.getByRole('button', { name: '提交登记' }).click()
    await expect(page.locator('.el-message').last()).toContainText('付款登记成功')
    await expect(page.locator('.detail-header .el-tag').first()).toHaveText('待复核')
    await expect(page.getByRole('button', { name: '撤销批次' })).toHaveCount(0)
  })

  // 逐单「登记打款 / 部分打款 / OVERPAY 中文提示」在 80daffe4 后只在管理端存在，
  // 原用例已等价迁移到 admin.spec.ts 的「部分打款累计展示，超额被拦截并给出中文提示」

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

      test('批次详情：底部操作区在 Tabbar 之上、无横向溢出、无逐单打款入口', async ({ page }) => {
        await page.goto(`${MANAGER_BASE}/settlements/b-pending`)
        await expect(page.locator('.detail-header h3')).toBeVisible()
        // 管理端才有的「取消批次」不在经理端；经理端撤销入口叫「撤销批次」
        await expect(page.getByRole('button', { name: '取消批次' })).toHaveCount(0)
        await expect(page.getByRole('button', { name: '登记打款' })).toHaveCount(0)

        // 详情页底部操作区与列表页同一个组件（MobileActionBar teleport 到 #mobile-action-host）
        const detailBar = page.locator('.mobile-action-bar')
        await expect(detailBar).toBeVisible()
        await expect(detailBar.getByRole('button', { name: '导出对账单' })).toBeVisible()
        await expect(detailBar.getByRole('button', { name: '登记付款' })).toBeVisible()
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
