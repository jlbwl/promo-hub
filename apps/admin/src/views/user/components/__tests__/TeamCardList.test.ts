/**
 * 移动端团队卡片左滑菜单：收款方式入口是否渲染、顺序是否正确、点击后只发出查看事件。
 */
import { describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import TeamCardList from '../TeamCardList.vue'
import type { UserItem } from '../../../../composables/useUserList'

const SwipeActionCellStub = defineComponent({
  name: 'SwipeActionCell',
  props: ['open'],
  emits: ['update:open'],
  setup(_, { slots }) {
    return () =>
      h('div', { class: 'swipe-cell-stub' }, [
        slots.default?.(),
        h('div', { class: 'actions' }, slots.actions?.({ open: true })),
      ])
  },
})

const ElTagStub = defineComponent({
  name: 'ElTag',
  props: ['type', 'size'],
  setup(_, { slots }) {
    return () => h('span', { class: 'tag-stub' }, slots.default?.())
  },
})

const makeUser = (patch: Partial<UserItem> = {}): UserItem => ({
  id: 'u1',
  name: '张三',
  phone: '13800138000',
  teamName: '团队A',
  status: 1,
  createdAt: '2026-01-01T00:00:00Z',
  ...patch,
})

const mountList = (data: UserItem[]) =>
  mount(TeamCardList, {
    props: { data, loading: false },
    global: {
      directives: { loading: {} },
      stubs: {
        SwipeActionCell: SwipeActionCellStub,
        ElTag: ElTagStub,
      },
    },
  })

const actionTexts = (data: UserItem[]): string[] =>
  mountList(data).findAll('.actions button').map((button) => button.text())

describe('TeamCardList 左滑菜单', () => {
  it('启用中的团队：收款方式、开通放单、禁用、停用账号，顺序固定在最前', () => {
    expect(actionTexts([makeUser({ status: 1 })])).toEqual([
      '收款方式', '开通放单', '禁用', '停用账号',
    ])
  })

  it('禁用中的团队：收款方式、启用、停用账号，不展示开通放单', () => {
    expect(actionTexts([makeUser({ status: 0 })])).toEqual(['收款方式', '启用', '停用账号'])
  })

  it('点击开通放单：只发出开通事件，不触发启停与停用', async () => {
    const row = makeUser({ id: 'u9' })
    const wrapper = mountList([row])

    await wrapper.findAll('.actions button')[1].trigger('click')

    expect(wrapper.emitted('open-publisher')).toHaveLength(1)
    expect(wrapper.emitted('open-publisher')?.[0]).toEqual([row])
    expect(wrapper.emitted('toggle-status')).toBeUndefined()
    expect(wrapper.emitted('delete')).toBeUndefined()
  })

  it('点击收款方式：只发出查看事件，不影响启停与停用逻辑', async () => {
    const row = makeUser({ id: 'u9' })
    const wrapper = mountList([row])

    await wrapper.findAll('.actions button')[0].trigger('click')

    expect(wrapper.emitted('payment-card')).toHaveLength(1)
    expect(wrapper.emitted('payment-card')?.[0]).toEqual([row])
    expect(wrapper.emitted('toggle-status')).toBeUndefined()
    expect(wrapper.emitted('delete')).toBeUndefined()
  })
})
