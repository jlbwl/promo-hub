/**
 * 移动端渠道卡片：左滑菜单需覆盖改名，且不再静默丢弃操作。
 */
import { describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import ManagerCardList from '../ManagerCardList.vue'
import type { ManagerItem } from '../../../../composables/useManagerList'

// 原组件用 ResizeObserver 测量操作区，测试里直接把 actions 插槽渲染出来
const SwipeActionCellStub = defineComponent({
  name: 'SwipeActionCell',
  props: { open: { type: Boolean, default: false } },
  setup(_props, { slots }) {
    return () =>
      h('div', { class: 'swipe-cell-stub' }, [
        slots.default?.(),
        h('div', { class: 'actions-stub' }, slots.actions?.({ open: true })),
      ])
  },
})

const makeManager = (overrides: Partial<ManagerItem> = {}): ManagerItem => ({
  id: 'm1',
  name: '渠道A',
  phone: '13800138000',
  status: 'active',
  teamName: '渠道A',
  createdAt: '2026-01-01T00:00:00Z',
  ...overrides,
} as unknown as ManagerItem)

const mountList = (data: ManagerItem[]) =>
  mount(ManagerCardList, {
    props: { data, loading: false },
    global: {
      directives: { loading: {} },
      stubs: {
        SwipeActionCell: SwipeActionCellStub,
        SkeletonList: true,
        ElTag: true,
      },
    },
  })

const findAction = (wrapper: ReturnType<typeof mountList>, label: string) =>
  wrapper.findAll('.swipe-action').find((button) => button.text() === label)

describe('ManagerCardList 左滑操作', () => {
  it('启用中的渠道卡片提供「改名」入口，点击后抛给父级处理', async () => {
    const row = makeManager({ id: 'm1', teamName: '渠道A', status: 'active' })
    const wrapper = mountList([row])

    const renameButton = findAction(wrapper, '改名')
    expect(renameButton).toBeTruthy()
    await renameButton!.trigger('click')

    expect(wrapper.emitted('edit-name')?.[0]).toEqual([row])
  })

  it('渠道卡片提供「改手机号」入口，点击后抛给父级处理', async () => {
    const row = makeManager({ id: 'm1', phone: '13800138000', status: 'active' })
    const wrapper = mountList([row])

    const editPhoneButton = findAction(wrapper, '改手机号')
    expect(editPhoneButton).toBeTruthy()
    await editPhoneButton!.trigger('click')

    expect(wrapper.emitted('edit-phone')?.[0]).toEqual([row])
  })

  it('禁用中的渠道同样可改名，且启停/删除事件不受影响', async () => {
    const row = makeManager({ id: 'm2', teamName: '渠道B', status: 'inactive' })
    const wrapper = mountList([row])

    await findAction(wrapper, '改名')!.trigger('click')
    expect(wrapper.emitted('edit-name')?.[0]).toEqual([row])

    await findAction(wrapper, '启用')!.trigger('click')
    expect(wrapper.emitted('toggle-status')?.[0]).toEqual([row, 'active'])

    await findAction(wrapper, '删除')!.trigger('click')
    expect(wrapper.emitted('delete')?.[0]).toEqual([row])
  })

  it('存在关联业务数据时点击删除只提示原因，不抛删除事件', async () => {
    const row = makeManager({
      id: 'm3',
      status: 'active',
      deleteBlocked: true,
      deleteBlockedReason: '存在 2 条关联订单',
    })
    const wrapper = mountList([row])

    await findAction(wrapper, '删除')!.trigger('click')

    expect(wrapper.emitted('delete')).toBeUndefined()
  })
})
