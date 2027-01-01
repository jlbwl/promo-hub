/**
 * 产品管理「新建产品」名额门禁：
 * 团队放单名额已满时按钮置灰并给出提示文案，是否已满完全以服务端 canCreate 为准；
 * 普通渠道经理不受影响（不请求名额接口，按钮可用）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, shallowMount } from '@vue/test-utils'

const { get, route, routerPush } = vi.hoisted(() => ({
  get: vi.fn(),
  route: { query: {} as Record<string, unknown>, fullPath: '/products' },
  routerPush: vi.fn(),
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: routerPush }),
  useRoute: () => route,
}))

vi.mock('@promo/shared/utils/request', () => ({ get, put: vi.fn(), del: vi.fn() }))

vi.mock('@promo/shared/utils/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

// managerId 统一走登录态；测试里固定为 m1，避免依赖快照格式
vi.mock('@promo/shared/utils/helpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@promo/shared/utils/helpers')>()
  return { ...actual, getManagerId: () => 'm1' }
})

vi.mock('@promo/shared/composables/useIsMobile', async () => {
  const { ref } = await import('vue')
  return { useIsMobile: () => ({ isMobile: ref(false) }) }
})

vi.mock('@promo/shared/composables/usePullToRefresh', () => ({
  usePullToRefresh: () => ({
    offset: 0,
    pulling: false,
    refreshing: false,
    hintText: '',
  }),
}))

vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
  ElMessageBox: { confirm: vi.fn() },
}))

vi.mock('@element-plus/icons-vue', () => ({
  // 图标只在被 stub 的表格/卡片里出现，给个最小可渲染组件即可
  Picture: { render: () => null },
}))

import ProductListView from '../ProductListView.vue'
import { PUBLISHER_QUOTA_FULL_HINT } from '../composables/usePublisherQuota'

const ButtonStub = defineComponent({
  name: 'ElButton',
  props: { disabled: { type: Boolean, default: false } },
  setup(props, { slots }) {
    return () => h('button', { disabled: props.disabled }, slots.default?.())
  },
})

const mountView = () =>
  shallowMount(ProductListView, {
    global: {
      mocks: { $router: { push: routerPush } },
      // v-loading 由 Element Plus 插件注册，单测里给个空指令即可
      directives: { loading: { mounted: () => undefined } },
      stubs: {
        'el-button': ButtonStub,
        'el-input': true,
        'el-select': true,
        'el-option': true,
        'el-table': true,
        'el-table-column': true,
        'el-pagination': true,
        'el-empty': true,
        'el-image': true,
        'el-tag': true,
        'el-icon': true,
        SkeletonList: true,
        PullRefreshHint: true,
        SwipeActionCell: true,
      },
    },
  })

const mockRequests = (canCreate: boolean) => {
  get.mockImplementation(async (url: string) => {
    if (url === '/categories') return { data: { list: [] } }
    if (url === '/products') return { data: { list: [], total: 0 } }
    if (url === '/publishers/me/quota') {
      return {
        data: {
          accountType: 'publisher',
          quota: 1,
          productCount: canCreate ? 0 : 1,
          remaining: canCreate ? 1 : 0,
          canCreate,
        },
      }
    }
    return { data: {} }
  })
}

const createButton = (wrapper: ReturnType<typeof mountView>) =>
  wrapper.findAll('button').find(node => node.text().includes('新建产品'))

const quotaCalls = () => get.mock.calls.filter(([url]) => url === '/publishers/me/quota').length

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  route.query = {}
  // 团队放单会话
  localStorage.setItem('manager_info', JSON.stringify({ id: 'm1', accountType: 'publisher' }))
})

describe('团队放单名额已满', () => {
  it('新建产品保留但置灰，并在按钮旁给出提示文案', async () => {
    mockRequests(false)

    const wrapper = mountView()
    await flushPromises()

    const button = createButton(wrapper)
    expect(button).toBeTruthy()
    expect(button?.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain(PUBLISHER_QUOTA_FULL_HINT)
    expect(PUBLISHER_QUOTA_FULL_HINT).toBe('名额已满，需先删除现有产品或申请换品')
    // 是否已满只认服务端 canCreate
    expect(quotaCalls()).toBe(1)
    wrapper.unmount()
  })

  it('名额未满（服务端 canCreate=true）：按钮可用且不显示提示', async () => {
    mockRequests(true)

    const wrapper = mountView()
    await flushPromises()

    const button = createButton(wrapper)
    expect(button).toBeTruthy()
    expect(button?.attributes('disabled')).toBeUndefined()
    expect(wrapper.text()).not.toContain(PUBLISHER_QUOTA_FULL_HINT)

    await button?.trigger('click')
    expect(routerPush).toHaveBeenCalledWith('/products/create')
    wrapper.unmount()
  })
})

describe('普通渠道经理不受名额限制', () => {
  it('不请求放单名额接口，新建产品始终可用', async () => {
    localStorage.setItem('manager_info', JSON.stringify({ id: 'm1', accountType: 'manager' }))
    mockRequests(false)

    const wrapper = mountView()
    await flushPromises()

    expect(quotaCalls()).toBe(0)
    const button = createButton(wrapper)
    expect(button).toBeTruthy()
    expect(button?.attributes('disabled')).toBeUndefined()
    expect(wrapper.text()).not.toContain(PUBLISHER_QUOTA_FULL_HINT)
    wrapper.unmount()
  })
})
