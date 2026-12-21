/**
 * ProductCard 组件测试：渲染、访客/登录态收藏按钮、事件
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import Vant from 'vant'
import type { Product } from '@promo/shared/types'
import ProductCard from '../ProductCard.vue'

vi.mock('vue-router', () => ({
  useRoute: () => ({ path: '/' }),
}))

const product: Product & { inCart?: boolean } = {
  id: 'p_1',
  title: '测试产品',
  description: '',
  coverImage: 'https://x/a.png',
  price: 99,
  category: 'test',
  status: 'published',
  createdAt: '2026-01-01 00:00:00',
}

// 生产环境由 unplugin-vue-components 自动导入，测试需显式注册 Vant 与 v-lazy 指令
const mountCard = (props: Record<string, unknown> = {}) =>
  mount(ProductCard, {
    props: { product, ...props },
    global: { plugins: [Vant], directives: { lazy: {} } },
  })

beforeEach(() => {
  localStorage.clear()
})

describe('ProductCard', () => {
  it('渲染标题与价格', () => {
    const w = mountCard()
    expect(w.find('.product-title').text()).toBe('测试产品')
    expect(w.find('.product-price').text()).toBe('¥99')
  })

  it('价格按实际值去尾零显示，不做四舍五入', () => {
    expect(mountCard({ product: { ...product, price: 8 } }).find('.product-price').text()).toBe('¥8')
    expect(mountCard({ product: { ...product, price: 8.5 } }).find('.product-price').text()).toBe('¥8.5')
    expect(mountCard({ product: { ...product, price: 8.88 } }).find('.product-price').text()).toBe('¥8.88')
    // 接口返回字符串小数时同样去掉末尾的 0
    expect(mountCard({ product: { ...product, price: '8.00' } }).find('.product-price').text()).toBe('¥8')
    expect(mountCard({ product: { ...product, price: '8.50' } }).find('.product-price').text()).toBe('¥8.5')
  })

  it('手动隐藏价格时不渲染价格元素，也不留空行', () => {
    const w = mountCard({ maskPrice: true })
    expect(w.find('.product-price').exists()).toBe(false)
    expect(w.find('.product-bottom').exists()).toBe(false)
  })

  it('访客脱敏（price=null + priceMasked）时显示登录后查看', () => {
    const w = mountCard({ product: { ...product, price: null, priceMasked: true } })
    expect(w.find('.product-price').text()).toBe('登录后查看')
    expect(w.find('.product-price').attributes('aria-label')).toBe('登录后查看价格')
  })

  it('访客（无 token）不显示收藏按钮', () => {
    expect(mountCard().find('.product-actions').exists()).toBe(false)
  })

  it('登录用户显示收藏按钮，点击发出 toggle-favorite', async () => {
    localStorage.setItem('user_token', 't')
    const w = mountCard()
    expect(w.find('.product-actions').exists()).toBe(true)
    await w.find('.product-actions button').trigger('click')
    expect(w.emitted('toggle-favorite')?.[0]?.[0]).toMatchObject({ id: 'p_1' })
  })

  it('已收藏（inCart=true）时按钮仍可点击，再次点击发出 toggle-favorite', async () => {
    localStorage.setItem('user_token', 't')
    const w = mountCard({ product: { ...product, inCart: true } })
    const btn = w.find('.product-actions button')
    expect(btn.attributes('disabled')).toBeUndefined()
    await btn.trigger('click')
    expect(w.emitted('toggle-favorite')?.[0]?.[0]).toMatchObject({ id: 'p_1', inCart: true })
  })

  it('showActions=false 时登录也不显示', () => {
    localStorage.setItem('user_token', 't')
    expect(mountCard({ showActions: false }).find('.product-actions').exists()).toBe(false)
  })

  it('点击卡片发出 click 事件并携带产品', async () => {
    const w = mountCard()
    await w.find('.product-card').trigger('click')
    expect(w.emitted('click')?.[0]?.[0]).toMatchObject({ id: 'p_1' })
  })

  it('categoryName 存在时渲染分类标签', () => {
    expect(mountCard({ categoryName: '美妆' }).find('.category-tag').text()).toBe('美妆')
  })

  it('未配置预付比例（null/undefined）时不渲染预付胶囊', () => {
    expect(mountCard().find('.prepay-tag').exists()).toBe(false)
    expect(mountCard({ product: { ...product, prepayRatio: null } }).find('.prepay-tag').exists()).toBe(false)
  })

  it('预付比例为 0（明确不预付）时不渲染预付胶囊', () => {
    expect(mountCard({ product: { ...product, prepayRatio: 0 } }).find('.prepay-tag').exists()).toBe(false)
  })

  it('开启预付比例时渲染胶囊并沿用经理端口径', () => {
    const w30 = mountCard({ product: { ...product, prepayRatio: 30 } })
    expect(w30.find('.product-image .prepay-tag').text()).toBe('预付 30%')

    const w3333 = mountCard({ product: { ...product, prepayRatio: 33.33 } })
    expect(w3333.find('.prepay-tag').text()).toBe('预付 33.33%')

    const w100 = mountCard({ product: { ...product, prepayRatio: 100 } })
    expect(w100.find('.prepay-tag').text()).toBe('预付 100%')
  })

  it('分类标签与预付胶囊同属右上角胶囊组，分类在前、预付紧随其下', () => {
    const w = mountCard({ categoryName: '美妆', product: { ...product, prepayRatio: 30 } })
    const tags = w.find('.image-tags').findAll('.category-tag, .prepay-tag')
    expect(tags.map((el) => el.classes()[0])).toEqual(['category-tag', 'prepay-tag'])
  })

  it('maskPrepay=true 时只隐藏预付胶囊，价格/名称/分类照常渲染', () => {
    localStorage.setItem('user_token', 't')
    const w = mountCard({
      maskPrepay: true,
      categoryName: '美妆',
      product: { ...product, prepayRatio: 30 },
    })

    expect(w.find('.prepay-tag').exists()).toBe(false)
    expect(w.find('.product-title').text()).toBe('测试产品')
    expect(w.find('.product-price').text()).toBe('¥99')
    expect(w.find('.category-tag').text()).toBe('美妆')
  })
})

describe('ProductCard 派单变更角标', () => {
  it('无变更标签时不渲染角标，保持卡片原样', () => {
    expect(mountCard().find('.change-badge').exists()).toBe(false)
  })

  it.each([
    ['new', '上新'],
    ['price_up', '涨价'],
    ['price_down', '降价'],
    ['file', '换文件'],
  ] as const)('标签 %s 渲染为「%s」角标', (dispatchTag, text) => {
    const w = mountCard({ product: { ...product, dispatchTag } })
    const badge = w.find('.change-badge')
    expect(badge.exists()).toBe(true)
    expect(badge.text()).toBe(text)
    expect(badge.attributes('aria-label')).toBe(text)
  })

  it('角标没有独立点击处理，点击事件仍冒泡到卡片', async () => {
    const w = mountCard({ product: { ...product, dispatchTag: 'price_up' } })
    await w.find('.change-badge').trigger('click')
    expect(w.emitted('click')?.[0]?.[0]).toMatchObject({ id: 'p_1' })
  })
})
