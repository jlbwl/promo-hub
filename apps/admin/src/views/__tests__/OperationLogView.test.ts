/**
 * 操作日志页：移动端卡片流 / 桌面端表格分流，失败态与重试入口。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'

const state = vi.hoisted(() => ({
  mobile: true,
  reject: false,
  logs: [] as unknown[],
}))

vi.mock('@promo/shared/composables/useIsMobile', async () => {
  const { ref } = await import('vue')
  return { useIsMobile: () => ({ isMobile: ref(state.mobile) }) }
})

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))

vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}))

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(async (url: string) => {
    if (state.reject) throw new Error('network error')
    if (url.endsWith('/admins')) return { code: 0, data: [] }
    return { code: 0, data: { list: state.logs, total: state.logs.length } }
  }),
  getBlob: vi.fn(),
}))

const ElTableStub = defineComponent({
  name: 'ElTable',
  props: ['data'],
  setup(_, { slots }) {
    return () => h('div', { class: 'el-table-stub' }, slots.default?.())
  },
})

const LoadFailedStub = defineComponent({
  name: 'LoadFailed',
  props: ['message', 'retrying', 'compact'],
  emits: ['retry'],
  setup(props, { emit }) {
    return () =>
      h('div', { class: 'load-failed-stub' }, [
        h('span', props.message),
        h('button', { class: 'load-failed-retry', onClick: () => emit('retry') }, '重试'),
      ])
  },
})

const MobileFilterDrawerStub = defineComponent({
  name: 'MobileFilterDrawer',
  setup: () => () => h('div', { class: 'filter-drawer-stub' }),
})

const log = {
  id: 'log_1',
  createdAt: '2026-11-01T10:00:00Z',
  adminName: '管理员',
  adminPhone: '13800138000',
  operationType: 'update',
  targetType: 'order',
  targetId: 'ord_1',
  targetName: '订单A',
  detail: JSON.stringify({ summary: '更新订单状态' }),
}

const mountView = async () => {
  const { default: OperationLogView } = await import('../OperationLogView.vue')
  const wrapper = mount(OperationLogView, {
    global: {
      stubs: {
        ElTable: ElTableStub,
        ElTableColumn: true,
        LoadFailed: LoadFailedStub,
        MobileFilterDrawer: MobileFilterDrawerStub,
      },
    },
  })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  state.mobile = true
  state.reject = false
  state.logs = [log]
})

describe('OperationLogView 移动端适配', () => {
  it('移动端渲染卡片而非表格', async () => {
    const wrapper = await mountView()

    expect(wrapper.find('.log-card').exists()).toBe(true)
    expect(wrapper.find('.el-table-stub').exists()).toBe(false)
  })

  it('移动端展开卡片后可见详情与变更内容', async () => {
    state.logs = [
      {
        ...log,
        detail: JSON.stringify({
          summary: '更新订单状态',
          changes: [{ label: '状态', from: '待处理', to: '已完成' }],
          meta: { ip: '9.9.9.9' },
        }),
      },
    ]
    const wrapper = await mountView()

    expect(wrapper.find('.card-detail').exists()).toBe(false)
    await wrapper.find('.expand-toggle').trigger('click')

    const detail = wrapper.find('.card-detail')
    expect(detail.text()).toContain('更新订单状态')
    expect(detail.find('.change-item').text().replace(/\s/g, '')).toContain('状态待处理→已完成')
    expect(detail.text()).toContain('9.9.9.9')
  })

  it('移动端无数据展示空态', async () => {
    state.logs = []
    const wrapper = await mountView()

    expect(wrapper.find('.card-grid-empty').text()).toBe('暂无操作日志')
    expect(wrapper.find('.log-card').exists()).toBe(false)
  })

  it('加载失败展示失败态与重试入口', async () => {
    state.reject = true
    const wrapper = await mountView()

    const failed = wrapper.find('.load-failed-stub')
    expect(failed.exists()).toBe(true)
    expect(failed.text()).toContain('操作日志加载失败')
    expect(failed.find('.load-failed-retry').exists()).toBe(true)
  })

  it('桌面端仍渲染表格，不渲染卡片', async () => {
    state.mobile = false
    const wrapper = await mountView()

    expect(wrapper.find('.el-table-stub').exists()).toBe(true)
    expect(wrapper.find('.log-card').exists()).toBe(false)
  })
})
