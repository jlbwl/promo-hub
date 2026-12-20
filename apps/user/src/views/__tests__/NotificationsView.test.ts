/**
 * 结算中心页：未读视觉区分 + 点击自动标记已读，并同步底部角标数据源。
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
  content: '订单「产品A」的预付款¥30.00 已打款到账，请注意查收。',
  isRead: false,
  createdAt: '2026-12-20T02:30:00.000Z',
}

const readItem = {
  id: 'ntf_2',
  type: 'settlement',
  title: '结算款已打款',
  content: '订单「产品B」的结算款（尾款）¥12.00 已打款到账，请注意查收。',
  isRead: true,
  createdAt: '2026-12-19T02:30:00.000Z',
}

beforeEach(() => {
  vi.clearAllMocks()
  resetNotificationState()
  // 有登录态才会真正请求未读接口（与线上行为一致）
  localStorage.setItem('user_token', 'test-token')
  // 组件内是深响应式副本，点击会改到同一份 fixture 对象，逐例复位避免串味
  unreadItem.isRead = false
  readItem.isRead = true
  // 首次未读接口返回 1 个批次；标记已读后重取返回 0（同批次无其他未读）
  let unreadCalls = 0
  mockGet.mockImplementation((url: string) => {
    if (url === '/users/me/notifications/unread-count') {
      unreadCalls += 1
      return Promise.resolve({ code: 0, message: 'ok', data: { unreadCount: unreadCalls > 1 ? 0 : 1 } })
    }
    return Promise.resolve({
      code: 0,
      message: 'ok',
      data: { list: [unreadItem, readItem], total: 2, page: 1, pageSize: 20, totalPages: 1, unreadCount: 1 },
    })
  })
  mockPut.mockResolvedValue({ code: 0, message: '已标记为已读', data: { id: 'ntf_1', isRead: true } })
})

describe('结算中心页', () => {
  it('未读消息有视觉区分，已读没有', async () => {
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    const items = wrapper.findAll('.notification-item')
    expect(items).toHaveLength(2)
    expect(wrapper.text()).toContain('结算中心')
    expect(items[0].classes()).toContain('notification-item--unread')
    expect(items[1].classes()).not.toContain('notification-item--unread')
    expect(items[0].text()).toContain('¥30.00')
    // 角标与页头都按「未读批次数」展示
    expect(wrapper.text()).toContain('有 1 个批次未读')
    expect(notificationState.unread).toBe(1)
  })

  it('点击未读消息调用标记已读接口，并同步未读数', async () => {
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    await wrapper.findAll('.notification-item')[0].trigger('click')
    await flushPromises()

    expect(mockPut).toHaveBeenCalledWith('/users/me/notifications/ntf_1/read')
    expect(wrapper.findAll('.notification-item')[0].classes()).not.toContain('notification-item--unread')
    expect(notificationState.unread).toBe(0)
  })

  it('同批次仍有其他未读时，角标保持服务端口径而不是本地 -1', async () => {
    // 服务端始终返回 1 个未读批次（该批次还有其他未读消息）
    mockGet.mockImplementation((url: string) => {
      if (url === '/users/me/notifications/unread-count') {
        return Promise.resolve({ code: 0, message: 'ok', data: { unreadCount: 1 } })
      }
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: { list: [unreadItem, readItem], total: 2, page: 1, pageSize: 20, totalPages: 1, unreadCount: 1 },
      })
    })
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    await wrapper.findAll('.notification-item')[0].trigger('click')
    await flushPromises()

    expect(mockPut).toHaveBeenCalled()
    expect(notificationState.unread).toBe(1)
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
})
