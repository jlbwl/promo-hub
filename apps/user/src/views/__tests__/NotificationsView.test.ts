/**
 * 结算中心页：预付款/尾款结算按批次分组、未读视觉区分、单条与整批标记已读。
 */
/* eslint-disable vue/one-component-per-file */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  put: vi.fn(),
}))

vi.mock('vant', () => ({
  showToast: vi.fn(),
}))

import { get, put } from '@promo/shared/utils/request'
import NotificationsView from '../NotificationsView.vue'
import {
  resetNotificationState,
  useNotifications,
} from '../../composables/useNotifications'

enableAutoUnmount(afterEach)

const mockGet = vi.mocked(get)
const mockPut = vi.mocked(put)
const { notificationState } = useNotifications()

const PassthroughStub = defineComponent({ template: '<div><slot /></div>' })

const VanPullRefreshStub = defineComponent({
  name: 'VanPullRefresh',
  props: { modelValue: { type: Boolean, default: false } },
  emits: ['update:modelValue', 'refresh'],
  template: '<div class="pull-refresh-stub"><slot /></div>',
})

const stubs = {
  'van-pull-refresh': VanPullRefreshStub,
  'van-loading': PassthroughStub,
  'van-empty': defineComponent({
    props: { description: { type: String, default: '' } },
    template: '<div class="empty-stub">{{ description }}</div>',
  }),
  'van-button': PassthroughStub,
  'van-pagination': PassthroughStub,
}

const unreadItem = {
  id: 'ntf_1',
  type: 'prepayment',
  title: '预付款已打款',
  content: '张三（138****8000）的订单「产品A」的预付款¥30.00 已打款到账，请注意查收。',
  isRead: false,
  createdAt: '2026-12-20T02:30:00.000Z',
  batchType: 'prepay',
  batchNo: 'PAY20261220-BABCDEF',
  amountCents: 3000,
}

const readItem = {
  id: 'ntf_2',
  type: 'prepayment',
  title: '预付款已打款',
  content: '李四（139****9000）的订单「产品B」的预付款¥20.00 已打款到账，请注意查收。',
  isRead: true,
  createdAt: '2026-12-20T02:20:00.000Z',
  batchType: 'prepay',
  batchNo: 'PAY20261220-BABCDEF',
  amountCents: 2000,
}

const batch = {
  batchType: 'prepay',
  batchNo: 'PAY20261220-BABCDEF',
  count: 2,
  unreadCount: 1,
  amountCents: 5000,
  latestAt: '2026-12-20T02:30:00.000Z',
  list: [unreadItem, readItem],
}

beforeEach(() => {
  vi.clearAllMocks()
  resetNotificationState()
  // 有登录态才会真正请求未读接口（与线上行为一致）
  localStorage.setItem('user_token', 'test-token')
  unreadItem.isRead = false
  readItem.isRead = true
  batch.unreadCount = 1
  // 首次未读接口返回 1 个批次；标记已读后重取返回 0
  let unreadCalls = 0
  mockGet.mockImplementation((url: string) => {
    if (url === '/users/me/notifications/unread-count') {
      unreadCalls += 1
      return Promise.resolve({ code: 0, message: 'ok', data: { unreadCount: unreadCalls > 1 ? 0 : 1 } })
    }
    return Promise.resolve({
      code: 0,
      message: 'ok',
      data: {
        list: [batch],
        total: 1,
        page: 1,
        pageSize: 10,
        totalPages: 1,
        unreadCount: 1,
      },
    })
  })
  mockPut.mockImplementation((url: string) => {
    if (url === '/users/me/notifications/read') {
      return Promise.resolve({ code: 0, message: '已标记为已读', data: { updated: 1, unreadCount: 0 } })
    }
    return Promise.resolve({ code: 0, message: '已标记为已读', data: { id: 'ntf_1', isRead: true } })
  })
})

describe('结算中心页', () => {
  it('按批次展示预付款/尾款结算分组，未读批次与未读消息有视觉区分', async () => {
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    expect(wrapper.text()).toContain('结算中心')
    expect(wrapper.text()).toContain('预付款')
    expect(wrapper.text()).toContain('尾款结算')
    expect(wrapper.find('.batch-card').classes()).toContain('batch-card--unread')
    expect(wrapper.text()).toContain('PAY20261220-BABCDEF')
    expect(wrapper.text()).toContain('2 条')
    expect(wrapper.text()).toContain('合计 ¥50.00')
    expect(wrapper.text()).toContain('1 条未读')
    // 页头与角标都按「未读批次数」展示
    expect(wrapper.text()).toContain('有 1 个批次未读')
    expect(notificationState.unread).toBe(1)
    expect(wrapper.findAll('.notification-item')[0].classes()).toContain('notification-item--unread')
    expect(wrapper.findAll('.notification-item')[1].classes()).not.toContain('notification-item--unread')
  })

  it('切换页签按类型重新请求批次', async () => {
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    await wrapper.findAll('.batch-tabs__item')[1].trigger('click')
    await flushPromises()

    expect(mockGet).toHaveBeenCalledWith('/users/me/notifications/batches', {
      page: 1,
      pageSize: 10,
      type: 'settlement',
    })
  })

  it('点击单条未读调用标记已读接口，并同步角标', async () => {
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    await wrapper.findAll('.notification-item')[0].trigger('click')
    await flushPromises()

    expect(mockPut).toHaveBeenCalledWith('/users/me/notifications/ntf_1/read')
    expect(notificationState.unread).toBe(0)
  })

  it('同批次仍有其他未读时，角标保持服务端口径而不是本地 -1', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/users/me/notifications/unread-count') {
        return Promise.resolve({ code: 0, message: 'ok', data: { unreadCount: 1 } })
      }
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: { list: [batch], total: 1, page: 1, pageSize: 10, totalPages: 1, unreadCount: 1 },
      })
    })
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    await wrapper.findAll('.notification-item')[0].trigger('click')
    await flushPromises()

    expect(mockPut).toHaveBeenCalled()
    expect(notificationState.unread).toBe(1)
  })

  it('整批已读一次提交本批未读 ID，并同步角标', async () => {
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    await wrapper.find('.batch-card__read-all').trigger('click')
    await flushPromises()

    expect(mockPut).toHaveBeenCalledWith('/users/me/notifications/read', { ids: ['ntf_1'] })
    expect(notificationState.unread).toBe(0)
  })

  it('点击已读消息不重复请求接口', async () => {
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    await wrapper.findAll('.notification-item')[1].trigger('click')
    await flushPromises()

    expect(mockPut).not.toHaveBeenCalled()
  })

  it('标记已读失败时回滚本地状态并提示', async () => {
    mockPut.mockRejectedValue(new Error('网络错误'))
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    await wrapper.findAll('.notification-item')[0].trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.notification-item')[0].classes()).toContain('notification-item--unread')
    expect(notificationState.unread).toBe(1)
  })

  it('批次默认全部展开，批次头为 button 且 aria-controls 指向明细列表', async () => {
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    const toggle = wrapper.find('.batch-card__toggle')
    expect(toggle.element.tagName).toBe('BUTTON')
    expect(toggle.attributes('type')).toBe('button')
    expect(toggle.attributes('aria-expanded')).toBe('true')

    const controls = toggle.attributes('aria-controls')
    expect(controls).toBeTruthy()
    const items = wrapper.find(`#${controls}`)
    expect(items.exists()).toBe(true)
    expect(items.attributes('style') || '').not.toContain('display: none')
    expect(wrapper.findAll('.notification-item')).toHaveLength(2)
  })

  it('点击批次头收起/展开明细，aria-expanded 同步变化', async () => {
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    const toggle = wrapper.find('.batch-card__toggle')
    const controls = toggle.attributes('aria-controls') as string

    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find(`#${controls}`).attributes('style') || '').toContain('display: none')

    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(wrapper.find(`#${controls}`).attributes('style') || '').not.toContain('display: none')
  })

  it('折叠批次不改变未读数与角标口径', async () => {
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    await wrapper.find('.batch-card__toggle').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('1 条未读')
    expect(wrapper.text()).toContain('有 1 个批次未读')
    expect(notificationState.unread).toBe(1)
    expect(wrapper.find('.batch-card').classes()).toContain('batch-card--unread')
  })

  it('收起后再展开，点击明细仍能标记已读', async () => {
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    const toggle = wrapper.find('.batch-card__toggle')
    await toggle.trigger('click')
    await toggle.trigger('click')
    await wrapper.findAll('.notification-item')[0].trigger('click')
    await flushPromises()

    expect(mockPut).toHaveBeenCalledWith('/users/me/notifications/ntf_1/read')
  })

  it('切换页签后批次恢复默认展开', async () => {
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    await wrapper.find('.batch-card__toggle').trigger('click')
    await wrapper.findAll('.batch-tabs__item')[1].trigger('click')
    await flushPromises()

    expect(wrapper.find('.batch-card__toggle').attributes('aria-expanded')).toBe('true')
  })
})
