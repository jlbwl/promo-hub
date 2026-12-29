import { describe, expect, it } from 'vitest'
import useIsMobileSource from '@promo/shared/composables/useIsMobile.ts?raw'
import dashboardSource from '../../views/DashboardView.vue?raw'
import profileSource from '../../views/ProfileView.vue?raw'
import productListSource from '../../views/product/ProductListView.vue?raw'
import productEditSource from '../../views/product/ProductEditView.vue?raw'
import optionGroupSource from '../../views/product/components/OptionGroupEditor.vue?raw'
import posterBatchSource from '../../views/product/components/PosterBatchAddDialog.vue?raw'
import filterBarSource from '../../views/commission/components/FilterBar.vue?raw'
import statCardsSource from '../../views/commission/components/StatCards.vue?raw'
import mergedOrdersSource from '../../views/commission/components/MergedOrdersDialog.vue?raw'
import aiWorkbenchSource from '../../views/ai-workbench/AiWorkbenchView.vue?raw'
import settlementListSource from '../../views/settlement/SettlementListView.vue?raw'
import settlementDetailSource from '../../views/settlement/SettlementDetailView.vue?raw'
import receiptListSource from '../../views/settlement/components/ReceiptList.vue?raw'
import notificationsSource from '../../views/notifications/NotificationsView.vue?raw'
import loginSource from '../../views/LoginView.vue?raw'
import joinApplySource from '../../views/join/JoinApplyView.vue?raw'
import joinStatusSource from '../../views/join/JoinStatusView.vue?raw'
import inviteSource from '../../views/join/ManagerInviteView.vue?raw'

// 断点契约：isMobile 判定为 ≤768，页面内移动样式必须同样是 ≤768，
// 否则 768px 宽会出现「移动骨架 + 桌面样式」。
const mobileStyleFiles: Record<string, string> = {
  DashboardView: dashboardSource,
  ProfileView: profileSource,
  ProductListView: productListSource,
  ProductEditView: productEditSource,
  OptionGroupEditor: optionGroupSource,
  PosterBatchAddDialog: posterBatchSource,
  FilterBar: filterBarSource,
  AiWorkbenchView: aiWorkbenchSource,
  SettlementListView: settlementListSource,
  SettlementDetailView: settlementDetailSource,
  ReceiptList: receiptListSource,
  NotificationsView: notificationsSource,
  LoginView: loginSource,
  JoinApplyView: joinApplySource,
  JoinStatusView: joinStatusSource,
  ManagerInviteView: inviteSource,
}

// 移动端贴底操作栏必须挂在布局层，留在滚动容器内会被 iOS fixed 包含块裁切
const layoutActionBarFiles: Record<string, string> = {
  SettlementListView: settlementListSource,
  SettlementDetailView: settlementDetailSource,
  AiWorkbenchView: aiWorkbenchSource,
}

describe('manager 断点契约', () => {
  it('useIsMobile 判定为 768px', () => {
    expect(useIsMobileSource).toContain("'(max-width: 768px)'")
  })

  it.each(Object.entries(mobileStyleFiles))('%s 的移动样式使用 768px', (_name, source) => {
    expect(source).toContain('@media (max-width: 768px)')
    expect(source).not.toContain('max-width: 767px')
  })

  it('991px 平板断点保留并带说明注释', () => {
    expect(statCardsSource).toMatch(/平板过渡[\s\S]{0,160}@media \(max-width: 991px\)/)
  })

  it('合并订单弹窗使用 dvh 并扣掉底部安全区', () => {
    expect(mergedOrdersSource).toMatch(/max-height:\s*calc\(100dvh - 92px - env\(safe-area-inset-bottom, 0px\)\)/)
    // 保留 vh 作为旧内核回退
    expect(mergedOrdersSource).toMatch(/max-height:\s*calc\(100vh - 92px\);/)
  })

  it.each(Object.entries(layoutActionBarFiles))('%s 的移动底栏挂在布局层', (_name, source) => {
    expect(source).toContain('<MobileActionBar')
    // 底栏不允许再自己写 position: fixed（.mobile-*-bar 已移除）
    expect(source).not.toMatch(/\.mobile-(batch|detail)-bar\s*\{/)
  })

  it('弹窗不再引用未定义的死类名 mobile-fullscreen-dialog', () => {
    for (const source of [receiptListSource, posterBatchSource, mergedOrdersSource]) {
      expect(source).not.toContain('mobile-fullscreen-dialog')
    }
  })

  it('固定像素宽度的弹窗必须同时给出 isMobile 分支', () => {
    // el-dialog 的 width 一旦写死像素，窄屏必然溢出
    const fixedWidthDialog = /<el-dialog[\s\S]{0,600}?\swidth="\d+px"/
    for (const source of Object.values(mobileStyleFiles)) {
      expect(source).not.toMatch(fixedWidthDialog)
    }
  })
})
