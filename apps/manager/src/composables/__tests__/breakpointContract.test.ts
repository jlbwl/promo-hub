import { describe, expect, it } from 'vitest'
import useIsMobileSource from '@promo/shared/composables/useIsMobile.ts?raw'
import dashboardSource from '../../views/DashboardView.vue?raw'
import profileSource from '../../views/ProfileView.vue?raw'
import productListSource from '../../views/product/ProductListView.vue?raw'
import productEditSource from '../../views/product/ProductEditView.vue?raw'
import optionGroupSource from '../../views/product/components/OptionGroupEditor.vue?raw'
import filterBarSource from '../../views/commission/components/FilterBar.vue?raw'
import statCardsSource from '../../views/commission/components/StatCards.vue?raw'
import mergedOrdersSource from '../../views/commission/components/MergedOrdersDialog.vue?raw'

// 断点契约：isMobile 判定为 ≤768，页面内移动样式必须同样是 ≤768，
// 否则 768px 宽会出现「移动骨架 + 桌面样式」。
const mobileStyleFiles: Record<string, string> = {
  DashboardView: dashboardSource,
  ProfileView: profileSource,
  ProductListView: productListSource,
  ProductEditView: productEditSource,
  OptionGroupEditor: optionGroupSource,
  FilterBar: filterBarSource,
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
})
