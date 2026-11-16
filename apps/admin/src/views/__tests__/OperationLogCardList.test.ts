/**
 * 移动端操作日志卡片：字段渲染、详情展开/收起、来源 IP 兜底、空态。
 */
import { describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import OperationLogCardList from '../OperationLogCardList.vue'
import type { OperationLogRow } from '../operationLogDetail'

const ElTagStub = defineComponent({
  name: 'ElTag',
  props: ['type', 'size'],
  setup(_, { slots }) {
    return () => h('span', { class: 'tag-stub' }, slots.default?.())
  },
})

const ElButtonStub = defineComponent({
  name: 'ElButton',
  emits: ['click'],
  setup(_, { slots, emit }) {
    return () => h('button', { class: 'button-stub', onClick: () => emit('click') }, slots.default?.())
  },
})

const ElCollapseStub = defineComponent({
  name: 'ElCollapse',
  setup(_, { slots }) {
    return () => h('div', { class: 'collapse-stub' }, slots.default?.())
  },
})

const ElCollapseItemStub = defineComponent({
  name: 'ElCollapseItem',
  props: ['title', 'name'],
  setup(_, { slots }) {
    return () => h('div', { class: 'collapse-item-stub' }, slots.default?.())
  },
})

const SkeletonListStub = defineComponent({
  name: 'SkeletonList',
  setup: () => () => h('div', { class: 'skeleton-stub' }),
})

const makeLog = (patch: Partial<OperationLogRow> = {}): OperationLogRow => ({
  id: 'log_1',
  createdAt: '2026-11-01T10:00:00Z',
  adminName: '管理员',
  adminPhone: '13800138000',
  operationType: 'delete',
  targetType: 'order',
  targetId: 'ord_1',
  targetName: '订单A',
  reason: '客户取消',
  detail: JSON.stringify({
    summary: '删除订单：订单A',
    changes: [{ label: '状态', from: '待处理', to: '已删除' }],
    meta: { ip: '1.2.3.4', source: 'admin' },
  }),
  ...patch,
})

const mountList = (logs: OperationLogRow[], loading = false) =>
  mount(OperationLogCardList, {
    props: { logs, loading },
    global: {
      stubs: {
        ElTag: ElTagStub,
        ElButton: ElButtonStub,
        ElCollapse: ElCollapseStub,
        ElCollapseItem: ElCollapseItemStub,
        SkeletonList: SkeletonListStub,
      },
    },
  })

describe('OperationLogCardList', () => {
  it('卡片标题为操作动作，并展示操作人、对象、来源 IP 与时间', () => {
    const wrapper = mountList([makeLog()])

    expect(wrapper.find('.action-title').text()).toBe('删除订单')
    expect(wrapper.find('.tag-stub').text()).toBe('删除')

    const rows = wrapper.findAll('.info-row').map((row) => row.text().replace(/\s+/g, ' '))
    expect(rows[0]).toContain('操作人')
    expect(rows[0]).toContain('管理员')
    expect(rows[0]).toContain('138****8000')
    expect(rows[1]).toContain('操作对象')
    expect(rows[1].replace(/\s/g, '')).toContain('订单「订单A」')
    expect(rows[2]).toContain('来源 IP')
    expect(rows[2]).toContain('1.2.3.4')
    expect(rows[3]).toContain('操作时间')
    expect(rows[4]).toContain('客户取消')
  })

  it('默认不渲染详情；展开后展示摘要、变更内容与 meta，且可收起', async () => {
    const wrapper = mountList([makeLog()])

    expect(wrapper.find('.card-detail').exists()).toBe(false)

    await wrapper.find('.expand-toggle').trigger('click')
    const detail = wrapper.find('.card-detail')
    expect(detail.exists()).toBe(true)
    expect(detail.find('.detail-summary').text()).toBe('删除订单：订单A')
    expect(detail.find('.change-item').text().replace(/\s/g, '')).toContain('状态待处理→已删除')
    expect(detail.find('.meta-list').text()).toContain('ip')
    expect(detail.find('.meta-list').text()).toContain('1.2.3.4')
    expect(wrapper.find('.expand-toggle').text()).toBe('收起详情')

    await wrapper.find('.expand-toggle').trigger('click')
    expect(wrapper.find('.card-detail').exists()).toBe(false)
  })

  it('无来源 IP 时显示占位，不出现空白项', () => {
    const wrapper = mountList([
      makeLog({ detail: JSON.stringify({ summary: '更新订单', changes: [] }) }),
    ])
    const ipRow = wrapper.findAll('.info-row')[2]
    expect(ipRow.text()).toContain('来源 IP')
    expect(ipRow.text()).toContain('—')
  })

  it('空列表显示明确空态', () => {
    const wrapper = mountList([])
    expect(wrapper.find('.card-grid-empty').text()).toBe('暂无操作日志')
    expect(wrapper.find('.log-card').exists()).toBe(false)
  })
})
