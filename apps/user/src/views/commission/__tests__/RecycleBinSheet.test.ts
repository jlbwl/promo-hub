/**
 * RecycleBinSheet 永久删除按钮测试：可用性取自服务端判定，禁用必须给出原因
 */
/* eslint-disable vue/one-component-per-file */
import { describe, it, expect, afterEach } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import RecycleBinSheet from '../components/RecycleBinSheet.vue'
import type { Order } from '@promo/shared/types'

const VanActionSheetStub = defineComponent({
  setup(_, { slots }) {
    return () => h('div', slots.default?.())
  },
})

const VanSwipeCellStub = defineComponent({
  setup(_, { slots }) {
    return () => h('div', [slots.default?.(), h('div', { class: 'right-slot' }, slots.right?.())])
  },
})

const VanButtonStub = defineComponent({
  props: { text: { type: String, default: '' }, disabled: { type: Boolean, default: false } },
  emits: ['click'],
  setup(props, { emit, slots }) {
    return () =>
      h(
        'button',
        { disabled: props.disabled, onClick: () => emit('click') },
        slots.default?.() ?? props.text
      )
  },
})


const VanTagStub = defineComponent({
  setup(_, { slots }) {
    return () => h('span', slots.default?.())
  },
})

const createOrder = (overrides: Partial<Order> = {}): Order => ({
  id: 'o_1',
  productId: 'p_1',
  productName: '测试产品',
  productPrice: 100,
  status: 'pending',
  canPurge: true,
  purgeBlockers: [],
  createdAt: '',
  updatedAt: '',
  deletedAt: '',
  ...overrides,
} as unknown as Order)

const mountSheet = (order: Order) => mountSheetWith([order])

const mountSheetWith = (orders: Order[]) =>
  mount(RecycleBinSheet, {
    props: {
      show: true,
      orders,
    },
    global: {
      stubs: {
        'van-action-sheet': VanActionSheetStub,
        'van-swipe-cell': VanSwipeCellStub,
        'van-button': VanButtonStub,
        'van-tag': VanTagStub,
        'van-icon': true,
      },
    },
  })

// 操作区仍以左滑菜单为准：批量操作栏也有「永久删除」按钮，这里限定在右侧菜单内查找
const findPurgeButton = (wrapper: ReturnType<typeof mountSheet>) =>
  wrapper.find('.right-slot').findAll('button').find((btn) => btn.text().includes('删除'))

// 行勾选框：首个是批量栏的「全选」，其余按行顺序排列
const findRowChecks = (wrapper: ReturnType<typeof mountSheet>) =>
  wrapper.findAll('button.recycle-check')

// 模拟浏览器 matchMedia：true=宽屏 + 鼠标，false=移动端/触屏
const originalMatchMedia = window.matchMedia
const setDesktopPointer = (matches: boolean): void => {
  window.matchMedia = ((query: string) => ({
    matches,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}

afterEach(() => {
  window.matchMedia = originalMatchMedia
})

describe('RecycleBinSheet 永久删除', () => {
  it('服务端判定可删时按钮可用且无提示', () => {
    const wrapper = mountSheet(createOrder({ status: 'pending', canPurge: true }))
    const btn = findPurgeButton(wrapper)
    expect(btn?.text()).toBe('永久删除')
    expect(btn?.attributes('disabled')).toBeUndefined()
    expect(wrapper.text()).not.toContain('不可永久删除')
  })

  it('服务端下发原因时禁用按钮并展示原因', () => {
    const wrapper = mountSheet(
      createOrder({ status: 'rejected', canPurge: false, purgeBlockers: [{ label: '已审核驳回', count: 0 }] })
    )
    const btn = findPurgeButton(wrapper)
    expect(btn?.text()).toBe('不可删除')
    expect(btn?.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('已审核驳回，不可永久删除')
  })

  it('判定缺失时按不可删处理', () => {
    const wrapper = mountSheet(createOrder({ canPurge: undefined, purgeBlockers: undefined }))
    const btn = findPurgeButton(wrapper)
    expect(btn?.text()).toBe('不可删除')
    expect(wrapper.text()).toContain('订单状态已变化，不可永久删除')
  })

  it('禁用状态点击不会触发 purge 事件', async () => {
    const wrapper = mountSheet(createOrder({ canPurge: false, purgeBlockers: [{ label: '已进入结算流程', count: 0 }] }))
    await findPurgeButton(wrapper)?.trigger('click')
    expect(wrapper.emitted('purge')).toBeUndefined()
  })

  it('关联数据类阻断在提示中带出条数', () => {
    const wrapper = mountSheet(createOrder({ canPurge: false, purgeBlockers: [{ label: '收单记录', count: 2 }] }))
    expect(wrapper.text()).toContain('收单记录 2 条，不可永久删除')
  })
})

describe('RecycleBinSheet 批量永久删除', () => {
  it('只能勾选服务端判定可删的行', () => {
    const wrapper = mountSheetWith([
      createOrder({ id: 'o_1', canPurge: true }),
      createOrder({ id: 'o_2', canPurge: false, purgeBlockers: [{ label: '已审核', count: 0 }] }),
    ])
    const [, first, second] = findRowChecks(wrapper)
    expect(first.attributes('disabled')).toBeUndefined()
    expect(second.attributes('disabled')).toBeDefined()
  })

  it('勾选后批量删除只提交可删订单', async () => {
    const wrapper = mountSheetWith([
      createOrder({ id: 'o_1', canPurge: true }),
      createOrder({ id: 'o_2', canPurge: false, purgeBlockers: [{ label: '已审核', count: 0 }] }),
    ])

    // 点击第一行的勾选，再点批量栏的「永久删除」
    await findRowChecks(wrapper)[1].trigger('click')
    const batchButton = wrapper.find('.recycle-toolbar').findAll('button')[1]
    await batchButton.trigger('click')

    const emitted = wrapper.emitted('batch-purge')
    expect(emitted).toBeTruthy()
    expect((emitted?.[0][0] as Order[]).map(order => order.id)).toEqual(['o_1'])
  })

  it('全选只覆盖可删订单', async () => {
    const wrapper = mountSheetWith([
      createOrder({ id: 'o_1', canPurge: true }),
      createOrder({ id: 'o_2', canPurge: true }),
      createOrder({ id: 'o_3', canPurge: false }),
    ])

    await findRowChecks(wrapper)[0].trigger('click')
    const batchButton = wrapper.find('.recycle-toolbar').findAll('button')[1]
    await batchButton.trigger('click')

    const emitted = wrapper.emitted('batch-purge')
    expect((emitted?.[0][0] as Order[]).map(order => order.id)).toEqual(['o_1', 'o_2'])
  })
})

describe('RecycleBinSheet 桌面端操作', () => {
  it('宽屏 + 鼠标时在行内给同一组操作按钮，不再渲染左滑菜单', async () => {
    setDesktopPointer(true)
    const wrapper = mountSheet(createOrder({ canPurge: true }))
    // 桌面判定在 onMounted 内写入 ref，等待一次渲染刷新
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.row-actions-desktop').exists()).toBe(true)
    expect(wrapper.find('.row-actions-desktop').text()).toContain('恢复')
    expect(wrapper.find('.row-actions-desktop').text()).toContain('永久删除')
    // 左滑菜单不再挂载，避免桌面端出现两份操作入口
    expect(wrapper.find('.right-slot').findAll('button')).toHaveLength(0)
  })

  it('移动端不渲染行内操作，保留左滑菜单', () => {
    setDesktopPointer(false)
    const wrapper = mountSheet(createOrder({ canPurge: true }))

    expect(wrapper.find('.row-actions-desktop').exists()).toBe(false)
    expect(findPurgeButton(wrapper)?.text()).toBe('永久删除')
  })
})
