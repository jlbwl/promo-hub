/**
 * 交单中心「已收单」按天折叠渲染：
 * - 组头显示 今天 / 昨天 / 具体日期 + 共 N 单（不展示合计金额，也不含佣金合计）；
 * - 已驳回订单展示驳回原因，原因缺失时不渲染占位文案；
 * - 默认全部展开，点击组头折叠 / 展开，全部收起时给出提示；
 * - 空态区分：无已收单 / 搜索无匹配 / 全部被折叠；
 * - 分页单位是天：total-items = 命中天数，items-per-page = 7。
 */
/* eslint-disable vue/one-component-per-file */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import SubmissionView from '../SubmissionView.vue'
import { get } from '@promo/shared/utils/request'
import { formatDate } from '@promo/shared/utils/helpers'
import { resetSubmissionSummary } from '../../composables/useSubmissionSummary'

enableAutoUnmount(afterEach)

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  del: vi.fn(),
}))

vi.mock('vant', () => ({
  showToast: vi.fn(),
  showConfirmDialog: vi.fn(),
}))

const mockGet = vi.mocked(get)

const TODAY = formatDate(new Date(), 'YYYY-MM-DD')
const YESTERDAY = formatDate(new Date(Date.now() - 24 * 60 * 60 * 1000), 'YYYY-MM-DD')
const OTHER_DAY = `${TODAY.slice(0, 4)}-01-05`

const makeOrder = (id: string, receivedAt: string) => ({
  id,
  productId: 'p_1',
  userId: 'u_1',
  productName: '测试产品',
  optionLabel: '选项A',
  userName: '张三',
  userPhone: '13800000000',
  productPrice: 100,
  status: 'approved',
  createdAt: '2026-12-18 10:00:00',
  submittedAt: '2026-12-18 11:00:00',
  receivedAt,
})

const CategoryListStub = defineComponent({
  name: 'CategoryList',
  emits: ['select'],
  template: `
    <div>
      <button class="select-unsubmitted" @click="$emit('select', 'unsubmitted')">待交单</button>
      <button class="select-pending" @click="$emit('select', 'pendingReceipt')">待收单</button>
      <button class="select-received" @click="$emit('select', 'received')">已收单</button>
    </div>
  `,
})

const PassthroughStub = defineComponent({
  template: '<div><slot /></div>',
})

const VanEmptyStub = defineComponent({
  props: { description: { type: String, default: '' } },
  template: '<div class="empty-stub">{{ description }}<slot /></div>',
})

const VanPaginationStub = defineComponent({
  name: 'VanPagination',
  props: {
    modelValue: { type: Number, default: 1 },
    totalItems: { type: Number, default: 0 },
    itemsPerPage: { type: Number, default: 10 },
  },
  template: '<div class="page-stub" :data-total="totalItems" :data-size="itemsPerPage" />',
})

const mountView = async (data: Record<string, unknown>, keyword = '') => {
  mockGet.mockImplementation((url: string) => {
    if (url === '/user/orders/submission-summary') {
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: { unsubmitted: 0, pendingReceipt: 0, received: Number(data.total) || 0 },
      })
    }
    return Promise.resolve({ code: 0, message: 'ok', data })
  })

  const wrapper = mount(SubmissionView, {
    global: {
      stubs: {
        UsageGuideButton: true,
        CategoryList: CategoryListStub,
        'van-pull-refresh': PassthroughStub,
        'van-swipe-cell': PassthroughStub,
        'van-calendar': true,
        'van-icon': true,
        'van-button': true,
        'van-field': true,
        'van-tag': true,
        'van-empty': VanEmptyStub,
        'van-loading': true,
        'van-pagination': VanPaginationStub,
        'van-search': true,
      },
    },
  })
  await flushPromises()
  await wrapper.find('.select-received').trigger('click')
  await flushPromises()
  if (keyword) {
    const search = wrapper.findComponent({ name: 'VanSearch' })
    if (search.exists()) {
      search.vm.$emit('update:model-value', keyword)
      await flushPromises()
    }
  }
  return wrapper
}

const dayMock = {
  list: [
    makeOrder('o_1', `${TODAY} 10:00:00`),
    makeOrder('o_2', `${TODAY} 12:00:00`),
    makeOrder('o_3', `${YESTERDAY} 09:00:00`),
    makeOrder('o_4', `${OTHER_DAY} 09:00:00`),
  ],
  total: 4,
  totalDays: 3,
  days: [
    {
      date: TODAY,
      count: 2,
      amount: 200,
      orders: [makeOrder('o_2', `${TODAY} 12:00:00`), makeOrder('o_1', `${TODAY} 10:00:00`)],
      hasMore: false,
    },
    {
      date: YESTERDAY,
      count: 1,
      amount: 100,
      orders: [makeOrder('o_3', `${YESTERDAY} 09:00:00`)],
      hasMore: false,
    },
    {
      date: OTHER_DAY,
      count: 1,
      amount: 100,
      orders: [makeOrder('o_4', `${OTHER_DAY} 09:00:00`)],
      hasMore: false,
    },
  ],
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem('user_token', 't')
  resetSubmissionSummary()
})

describe('SubmissionView 已收单按天折叠', () => {
  it('组头显示 今天 / 昨天 / 具体日期 + 共 N 单，不再展示合计金额', async () => {
    const wrapper = await mountView(dayMock)

    const headers = wrapper.findAll('.day-header')
    expect(headers).toHaveLength(3)

    expect(headers[0].find('.day-title').text()).toBe('今天')
    expect(headers[0].find('.day-count').text()).toBe('共 2 单')
    // 合计金额统计已移除：组头既无金额节点，也不出现货币符号
    expect(headers[0].find('.day-amount').exists()).toBe(false)
    expect(headers[0].text()).not.toContain('¥')

    expect(headers[1].find('.day-title').text()).toBe('昨天')
    expect(headers[1].find('.day-count').text()).toBe('共 1 单')
    expect(headers[1].find('.day-amount').exists()).toBe(false)

    expect(headers[2].find('.day-title').text()).toBe('1月5日')
    // 组头不带佣金口径，只展示单量
    expect(headers[2].text()).not.toContain('佣金')
  })

  it('已驳回订单展示驳回原因，原因缺失时不渲染空占位', async () => {
    const wrapper = await mountView({
      list: [
        makeOrder('o_rejected', `${TODAY} 10:00:00`),
        makeOrder('o_rejected_blank', `${TODAY} 09:00:00`),
        makeOrder('o_approved', `${TODAY} 08:00:00`),
      ],
      total: 3,
      totalDays: 1,
      days: [
        {
          date: TODAY,
          count: 3,
          amount: 300,
          orders: [
            { ...makeOrder('o_rejected', `${TODAY} 10:00:00`), status: 'rejected', rejectReason: '  资料不完整，请补充截图  ' },
            { ...makeOrder('o_rejected_blank', `${TODAY} 09:00:00`), status: 'rejected', rejectReason: '   ' },
            makeOrder('o_approved', `${TODAY} 08:00:00`),
          ],
          hasMore: false,
        },
      ],
    })

    const reasons = wrapper.findAll('.card-reject-reason')
    expect(reasons).toHaveLength(1)
    expect(reasons[0].text()).toBe('驳回原因：资料不完整，请补充截图')

    // 原因落在卡片主区，右侧价格与状态标签所在区域保持不变
    const card = wrapper.findAll('.order-card')[0]
    expect(card.find('.card-main .card-reject-reason').exists()).toBe(true)
    expect(card.find('.card-side').exists()).toBe(true)
    expect(wrapper.findAll('.order-card')[1].find('.card-reject-reason').exists()).toBe(false)
    expect(wrapper.findAll('.order-card')[2].find('.card-reject-reason').exists()).toBe(false)
  })

  it('默认全部展开，点击组头折叠后再点展开', async () => {
    const wrapper = await mountView(dayMock)

    expect(wrapper.findAll('.day-detail')).toHaveLength(3)
    expect(wrapper.findAll('.order-card')).toHaveLength(4)

    const firstHeader = wrapper.findAll('.day-header')[0]
    expect(firstHeader.attributes('aria-expanded')).toBe('true')

    await firstHeader.trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.day-detail')).toHaveLength(2)
    expect(wrapper.findAll('.day-header')[0].attributes('aria-expanded')).toBe('false')
    expect(wrapper.findAll('.order-card')).toHaveLength(2)

    await wrapper.findAll('.day-header')[0].trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.day-detail')).toHaveLength(3)
  })

  it('全部收起时提示数据仍在，而不是空态', async () => {
    const wrapper = await mountView(dayMock)

    for (const header of wrapper.findAll('.day-header')) {
      await header.trigger('click')
      await flushPromises()
    }

    expect(wrapper.find('.collapsed-hint').exists()).toBe(true)
    expect(wrapper.find('.collapsed-hint').text()).toContain('共 4 单')
    expect(wrapper.find('.empty-stub').exists()).toBe(false)
  })

  it('无已收单数据时展示空态文案', async () => {
    const wrapper = await mountView({ list: [], total: 0, totalDays: 0, days: [] })

    expect(wrapper.find('.empty-stub').text()).toContain('暂无已收单的订单')
    expect(wrapper.find('.day-header').exists()).toBe(false)
  })

  it('搜索无匹配时使用搜索空态文案', async () => {
    const wrapper = await mountView({ list: [], total: 0, totalDays: 0, days: [] }, '不存在')

    expect(wrapper.find('.empty-stub').text()).toContain('未找到匹配的已收单记录')
  })

  it('分页单位是天：total-items 为命中天数，每页 7 天', async () => {
    // 命中 9 天 > 每页 7 天，分页器才出现（天数不足一页时不渲染）
    const wrapper = await mountView({ ...dayMock, totalDays: 9 })

    const pager = wrapper.find('.page-stub')
    expect(pager.exists()).toBe(true)
    expect(pager.attributes('data-total')).toBe('9')
    expect(pager.attributes('data-size')).toBe('7')
  })

  it('命中天数不超过一页时不渲染分页器', async () => {
    const wrapper = await mountView(dayMock)

    expect(wrapper.find('.page-stub').exists()).toBe(false)
  })

  it('天内明细保留收单时间与交单时间，卡片结构不变', async () => {
    const wrapper = await mountView(dayMock)

    const card = wrapper.findAll('.order-card')[0]
    expect(card.find('.card-title').text()).toContain('测试产品')
    expect(card.text()).toContain('收单时间')
    expect(card.text()).toContain('张三')
  })
})
