/**
 * 结算中心页：预付款/尾款结算按批次分组、未读视觉区分、单条与整批标记已读、
 * 一键对账（角标按未对账批次数）。
 */
/* eslint-disable vue/one-component-per-file */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
}))

vi.mock('vant', () => ({
  showToast: vi.fn(),
  showConfirmDialog: vi.fn(),
}))

import { get, post, put } from '@promo/shared/utils/request'
import { showConfirmDialog, showToast } from 'vant'
import NotificationsView from '../NotificationsView.vue'
import {
  resetNotificationState,
  useNotifications,
} from '../../composables/useNotifications'

enableAutoUnmount(afterEach)

const mockGet = vi.mocked(get)
const mockPost = vi.mocked(post)
const mockPut = vi.mocked(put)
const mockConfirm = vi.mocked(showConfirmDialog)
const mockToast = vi.mocked(showToast)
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
  reconciled: false,
  list: [unreadItem, readItem],
}

/** 服务端返回的批次列表：默认一条未对账的预付批次 */
const batchListResponse = (overrides: Record<string, unknown> = {}) => ({
  code: 0,
  message: 'ok',
  data: {
    list: [batch],
    total: 1,
    page: 1,
    pageSize: 10,
    totalPages: 1,
    unreconciledCount: 1,
    ...overrides,
  },
})

beforeEach(() => {
  vi.clearAllMocks()
  resetNotificationState()
  // 有登录态才会真正请求未对账接口（与线上行为一致）
  localStorage.setItem('user_token', 'test-token')
  unreadItem.isRead = false
  readItem.isRead = true
  batch.unreadCount = 1
  batch.reconciled = false
  // 默认用户确认对账；取消场景在用例内单独覆盖
  mockConfirm.mockResolvedValue(undefined as never)
  // 未对账批次数由服务端给出：默认 1 个（标记已读不会改变它，只有对账才清零）
  mockGet.mockImplementation((url: string) => {
    if (url === '/users/me/notifications/unread-count') {
      return Promise.resolve({ code: 0, message: 'ok', data: { unreconciledCount: 1 } })
    }
    return Promise.resolve(batchListResponse())
  })
  mockPost.mockResolvedValue({
    code: 0,
    message: '对账成功',
    data: { reconciledBatches: 1, reconciledRows: 2, unreconciledCount: 0 },
  })
  mockPut.mockImplementation((url: string) => {
    if (url === '/users/me/notifications/read') {
      return Promise.resolve({
        code: 0,
        message: '已标记为已读',
        data: { updated: 1, unreconciledCount: 1 },
      })
    }
    return Promise.resolve({ code: 0, message: '已标记为已读', data: { id: 'ntf_1', isRead: true } })
  })
})

describe('结算中心页', () => {
  it('按批次展示预付款/尾款结算分组，未读明细与未对账批次各有视觉区分', async () => {
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    expect(wrapper.text()).toContain('结算中心')
    expect(wrapper.text()).toContain('预付款')
    expect(wrapper.text()).toContain('尾款结算')
    expect(wrapper.find('.batch-card').classes()).toContain('batch-card--unread')
    // 未对账批次：暖色竖条 + 标题右侧可点击的「一键对账」
    expect(wrapper.find('.batch-card').classes()).toContain('batch-card--unreconciled')
    expect(wrapper.find('.batch-card__reconcile-btn').text()).toBe('一键对账')
    expect(wrapper.text()).toContain('PAY20261220-BABCDEF')
    expect(wrapper.text()).toContain('2 条')
    expect(wrapper.text()).toContain('合计 ¥50.00')
    expect(wrapper.text()).toContain('1 条未读')
    // 页头与角标都按「未对账批次数」展示
    expect(wrapper.text()).toContain('有 1 个批次未对账')
    expect(notificationState.unreconciled).toBe(1)
    // 页签下的全局对账横条已移除
    expect(wrapper.find('.reconcile-bar').exists()).toBe(false)
    expect(wrapper.findAll('.notification-item')[0].classes()).toContain('notification-item--unread')
    expect(wrapper.findAll('.notification-item')[1].classes()).not.toContain('notification-item--unread')
  })

  it('已对账批次在同一位置显示只读「已对账」，不再给按钮；未读明细保持未读样式', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/users/me/notifications/unread-count') {
        return Promise.resolve({ code: 0, message: 'ok', data: { unreconciledCount: 0 } })
      }
      return Promise.resolve(
        batchListResponse({
          list: [{ ...batch, reconciled: true }],
          unreconciledCount: 0,
        })
      )
    })
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    expect(wrapper.find('.batch-card__reconciled').text()).toBe('已对账')
    expect(wrapper.find('.batch-card__reconcile-btn').exists()).toBe(false)
    expect(wrapper.find('.batch-card').classes()).not.toContain('batch-card--unreconciled')
    // 对账不强制改已读：未读明细仍是未读样式
    expect(wrapper.findAll('.notification-item')[0].classes()).toContain('notification-item--unread')
    expect(wrapper.text()).not.toContain('个批次未对账')
  })

  it('批次对账：标题右侧按钮二次确认后只提交本批次，成功后立即切换为已对账', async () => {
    let batchLoads = 0
    mockGet.mockImplementation((url: string) => {
      if (url === '/users/me/notifications/unread-count') {
        return Promise.resolve({ code: 0, message: 'ok', data: { unreconciledCount: 0 } })
      }
      batchLoads += 1
      const reconciled = batchLoads > 1
      return Promise.resolve(
        batchListResponse({
          list: [{ ...batch, reconciled }],
          unreconciledCount: reconciled ? 0 : 1,
        })
      )
    })
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    expect(wrapper.find('.batch-card__reconcile-btn').text()).toBe('一键对账')

    await wrapper.find('.batch-card__reconcile-btn').trigger('click')
    await flushPromises()

    expect(mockConfirm).toHaveBeenCalledTimes(1)
    // 只对账当前批次：请求带上该批次号，而不是整个分类
    expect(mockPost).toHaveBeenCalledWith('/users/me/notifications/reconcile', {
      type: 'prepay',
      batchNo: 'PAY20261220-BABCDEF',
    })
    expect(notificationState.unreconciled).toBe(0)
    expect(mockToast).toHaveBeenCalledWith('「PAY20261220-BABCDEF」已对账')
    // 成功后回服务端重取，该批次切换为已对账
    expect(wrapper.find('.batch-card__reconciled').text()).toBe('已对账')
    expect(wrapper.find('.batch-card__reconcile-btn').exists()).toBe(false)
  })

  it('只对账当前批次：同类其他未对账批次保持原状', async () => {
    const another = {
      ...batch,
      batchNo: 'PAY20261221-CCCCCCC',
      list: [{ ...unreadItem, id: 'ntf_3', batchNo: 'PAY20261221-CCCCCCC' }],
    }
    let batchLoads = 0
    mockGet.mockImplementation((url: string) => {
      if (url === '/users/me/notifications/unread-count') {
        return Promise.resolve({ code: 0, message: 'ok', data: { unreconciledCount: 1 } })
      }
      batchLoads += 1
      return Promise.resolve(
        batchListResponse({
          list: [
            { ...batch, reconciled: batchLoads > 1 },
            { ...another, reconciled: false },
          ],
          unreconciledCount: 1,
        })
      )
    })
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    expect(wrapper.findAll('.batch-card__reconcile-btn')).toHaveLength(2)

    await wrapper.findAll('.batch-card__reconcile-btn')[0].trigger('click')
    await flushPromises()

    expect(mockPost).toHaveBeenCalledWith('/users/me/notifications/reconcile', {
      type: 'prepay',
      batchNo: 'PAY20261220-BABCDEF',
    })
    // 只有被点的那一批变成已对账，另一批仍可对账
    expect(wrapper.findAll('.batch-card__reconciled')).toHaveLength(1)
    expect(wrapper.findAll('.batch-card__reconcile-btn')).toHaveLength(1)
    expect(wrapper.findAll('.batch-card__no')[1].text()).toBe('PAY20261221-CCCCCCC')
  })

  it('取消二次确认不对账', async () => {
    mockConfirm.mockRejectedValue(new Error('cancel'))
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    await wrapper.find('.batch-card__reconcile-btn').trigger('click')
    await flushPromises()

    expect(mockPost).not.toHaveBeenCalled()
  })

  it('其他通知页签不参与对账：既无对账按钮也无对账标识', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/users/me/notifications/unread-count') {
        return Promise.resolve({ code: 0, message: 'ok', data: { unreconciledCount: 1 } })
      }
      return Promise.resolve(
        batchListResponse({
          list: [
            {
              batchType: 'system',
              batchNo: '',
              count: 1,
              unreadCount: 1,
              amountCents: 0,
              latestAt: '2026-12-21T02:00:00.000Z',
              reconciled: true,
              list: [{ ...unreadItem, batchType: 'system', batchNo: null, type: 'system' }],
            },
          ],
        })
      )
    })
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    await wrapper.findAll('.batch-tabs__item')[2].trigger('click')
    await flushPromises()

    expect(wrapper.find('.batch-card__reconcile-btn').exists()).toBe(false)
    expect(wrapper.find('.batch-card__reconciled').exists()).toBe(false)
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

  it('点击单条未读只标记已读，不改变未对账角标', async () => {
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    await wrapper.findAll('.notification-item')[0].trigger('click')
    await flushPromises()

    expect(mockPut).toHaveBeenCalledWith('/users/me/notifications/ntf_1/read')
    // 已读 ≠ 已对账：角标保持服务端未对账口径
    expect(notificationState.unreconciled).toBe(1)
  })

  it('同批次仍有其他未读时，角标保持服务端口径而不是本地 -1', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/users/me/notifications/unread-count') {
        return Promise.resolve({ code: 0, message: 'ok', data: { unreconciledCount: 1 } })
      }
      return Promise.resolve(batchListResponse())
    })
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    await wrapper.findAll('.notification-item')[0].trigger('click')
    await flushPromises()

    expect(mockPut).toHaveBeenCalled()
    expect(notificationState.unreconciled).toBe(1)
  })

  it('整批已读一次提交本批未读 ID，角标仍按未对账批次数统计', async () => {
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    await wrapper.find('.batch-card__read-all').trigger('click')
    await flushPromises()

    expect(mockPut).toHaveBeenCalledWith('/users/me/notifications/read', { ids: ['ntf_1'] })
    expect(notificationState.unreconciled).toBe(1)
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
    expect(notificationState.unreconciled).toBe(1)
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

  it('点击标题右侧折叠指示同样能收起/展开，与标题按钮同效', async () => {
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    const toggle = wrapper.find('.batch-card__toggle')
    const caret = wrapper.find('.batch-card__caret')

    await caret.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('false')

    await caret.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('true')
  })

  it('折叠批次不改变未读数与角标口径', async () => {
    const wrapper = mount(NotificationsView, { global: { stubs } })
    await flushPromises()

    await wrapper.find('.batch-card__toggle').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('1 条未读')
    expect(wrapper.text()).toContain('有 1 个批次未对账')
    expect(notificationState.unreconciled).toBe(1)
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
