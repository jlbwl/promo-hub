/**
 * 合并前原始记录弹层：主记录与被合并记录都要列出，
 * 并明确标注「保留 / 已合并」，避免用户误以为只合并了 1 条
 */
/* eslint-disable vue/one-component-per-file */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import MergedOrdersSheet from '../components/MergedOrdersSheet.vue'
import { get } from '@promo/shared/utils/request'
import { MERGED_ORDER_ONLY_MASTER_TEXT } from '@promo/shared/utils/constants'
import type { MergedOrderDetail, MergedOrderDetailResult, Order } from '@promo/shared/types'

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
}))

const VanActionSheetStub = defineComponent({
  props: { show: { type: Boolean, default: false } },
  setup(_props, { slots }) {
    return () => h('div', slots.default?.())
  },
})

const VanTagStub = defineComponent({
  setup(_props, { slots }) {
    return () => h('span', slots.default?.())
  },
})

const VanButtonStub = defineComponent({
  setup(_props, { slots }) {
    return () => h('button', slots.default?.())
  },
})

const VanEmptyStub = defineComponent({
  props: { description: { type: String, default: '' } },
  setup(props) {
    return () => h('p', { class: 'empty-text' }, props.description)
  },
})

const order = {
  id: 'o_master',
  productName: '平安不限三任意卡-数据',
} as unknown as Order

const createDetail = (id: string, role: MergedOrderDetail['role']): MergedOrderDetail => ({
  id,
  role,
  createdAt: '2026-09-22T10:56:00.000Z',
  source: 'user',
  originalStatus: 'pending',
  productName: '平安不限三任意卡-数据',
  optionLabel: '平安不限三任意卡-09114',
  userName: '贺梦云',
  userPhone: '15100006592',
  commissionAmount: null,
  mergedAt: role === 'merged' ? '2026-11-14T22:10:00.000Z' : undefined,
})

const mountSheet = async (list: MergedOrderDetail[]) => {
  const data: MergedOrderDetailResult = {
    masterOrderId: 'o_master',
    mergedCount: Math.max(list.length - 1, 0),
    totalCount: list.length,
    list,
  }
  vi.mocked(get).mockResolvedValue({ code: 0, message: 'ok', data } as never)

  const wrapper = mount(MergedOrdersSheet, {
    props: { show: true, order },
    global: {
      stubs: {
        'van-action-sheet': VanActionSheetStub,
        'van-tag': VanTagStub,
        'van-button': VanButtonStub,
        'van-empty': VanEmptyStub,
        'van-loading': true,
      },
    },
  })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('MergedOrdersSheet 合并底账', () => {
  it('2 条重复合并：主记录与 1 条被合并记录都列出，角色与汇总文案清晰', async () => {
    const wrapper = await mountSheet([
      createDetail('o_master', 'master'),
      createDetail('o_dup_1', 'merged'),
    ])

    const items = wrapper.findAll('.merged-item')
    expect(items).toHaveLength(2)
    expect(items[0].classes()).toContain('is-master')
    expect(items[0].text()).toContain('保留')
    expect(items[1].text()).toContain('已合并')
    expect(wrapper.text()).toContain('原始提交 2 条 → 合并为 1 条（保留 1 条，已合并 1 条）')
    expect(wrapper.text()).not.toContain('共合并')

    // 主记录未发生合并，显示「未合并」而不是空值
    expect(items[0].text()).toContain('未合并')
    // 用户端仍按现有规则脱敏，不放开手机号
    expect(wrapper.text()).toContain('151****6592')
    expect(wrapper.text()).not.toContain('15100006592')

    wrapper.unmount()
  })

  it('3 条重复合并：列出 3 条并标明 1 条保留、2 条已合并', async () => {
    const wrapper = await mountSheet([
      createDetail('o_master', 'master'),
      createDetail('o_dup_1', 'merged'),
      createDetail('o_dup_2', 'merged'),
    ])

    expect(wrapper.findAll('.merged-item')).toHaveLength(3)
    expect(wrapper.findAll('.merged-item.is-master')).toHaveLength(1)
    expect(wrapper.text()).toContain('原始提交 3 条 → 合并为 1 条（保留 1 条，已合并 2 条）')

    wrapper.unmount()
  })

  it('仅主记录无重复合并时展示说明文案，而不是空态', async () => {
    const wrapper = await mountSheet([createDetail('o_master', 'master')])

    expect(wrapper.findAll('.merged-item')).toHaveLength(1)
    expect(wrapper.text()).toContain(MERGED_ORDER_ONLY_MASTER_TEXT)
    expect(wrapper.find('.empty-text').exists()).toBe(false)

    wrapper.unmount()
  })

  it('员工价格脱敏时不渲染佣金金额', async () => {
    const wrapper = await mountSheet([
      { ...createDetail('o_master', 'master'), commissionAmount: 5000, priceMasked: true },
    ])

    expect(wrapper.text()).not.toContain('佣金')
    expect(wrapper.text()).not.toContain('¥50.00')
    expect(wrapper.text()).toContain('平安不限三任意卡-数据')

    wrapper.unmount()
  })
})
