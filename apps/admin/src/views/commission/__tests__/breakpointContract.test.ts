import { describe, expect, it } from 'vitest'
import useIsMobileSource from '@promo/shared/composables/useIsMobile.ts?raw'
import statCardsSource from '../components/StatCards.vue?raw'
import statDetailDialogSource from '../components/StatDetailDialog.vue?raw'
import statDetailCardListSource from '../components/StatDetailCardList.vue?raw'

// 断点契约：JS 判定（useIsMobile）与 CSS 媒体查询必须落在同一宽度，
// 避免恰好 768px 时「结构是移动、样式是桌面」。
describe('admin 断点契约', () => {
  it('useIsMobile 与移动样式都以 768px 为界', () => {
    expect(useIsMobileSource).toContain("'(max-width: 768px)'")
    expect(statCardsSource).toContain('@media (max-width: 768px)')
    expect(statCardsSource).not.toContain('max-width: 767px')
  })

  it('991px 平板断点保留并带说明注释', () => {
    expect(statCardsSource).toMatch(/平板过渡[\s\S]{0,160}@media \(max-width: 991px\)/)
  })

  it('统计明细弹窗移动端换卡片形态，日期筛选不落在 646px 区间面板上', () => {
    expect(statDetailDialogSource).toContain('<StatDetailCardList')
    expect(statDetailDialogSource).toContain('<MobileDateRangeField')
    // 桌面端保留 daterange，但必须由 !isMobile 分支兜住，移动端不渲染区间面板
    expect(statDetailDialogSource).toMatch(/v-if="!isMobile"[\s\S]{0,400}type="daterange"/)
    expect(statDetailCardListSource).toContain('@media (max-width: 768px)')
  })
})
