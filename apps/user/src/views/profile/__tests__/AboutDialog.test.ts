/**
 * 关于我们弹层：与收款信息、修改密码共用底部弹层，展示版本与简介，
 * 底部通栏按钮关闭。
 */
/* eslint-disable vue/one-component-per-file */
import { describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import AboutDialog from '../components/AboutDialog.vue'

const VanPopupStub = defineComponent({
  name: 'VanPopup',
  props: { show: { type: Boolean, default: false } },
  emits: ['update:show'],
  setup(props, { slots }) {
    return () => (props.show ? h('div', { class: 'van-popup-stub' }, slots.default?.()) : null)
  },
})

const VanButtonStub = defineComponent({
  name: 'VanButton',
  emits: ['click'],
  setup(_, { slots, emit }) {
    return () =>
      h('button', { class: 'van-button-stub', onClick: () => emit('click') }, slots.default?.())
  },
})

const mountDialog = () =>
  mount(AboutDialog, {
    global: {
      stubs: {
        'van-popup': VanPopupStub,
        'van-icon': true,
        'van-button': VanButtonStub,
      },
    },
  })

type DialogWrapper = ReturnType<typeof mountDialog>

const openDialog = async (wrapper: DialogWrapper) => {
  (wrapper.vm as unknown as { open: () => void }).open()
  await flushPromises()
}

describe('AboutDialog', () => {
  it('打开前不渲染，打开后展示版本号与简介', async () => {
    const wrapper = mountDialog()
    expect(wrapper.find('.app-sheet').exists()).toBe(false)

    await openDialog(wrapper)
    expect(wrapper.find('.app-sheet__title').text()).toBe('关于我们')
    expect(wrapper.find('.about-version').text()).toBe('产品展示系统 v1.0.0')
    expect(wrapper.find('.about-desc').text()).toContain('产品展示与管理平台')
  })

  it('底部「我知道了」关闭弹层', async () => {
    const wrapper = mountDialog()
    await openDialog(wrapper)

    const button = wrapper.findAll('button.van-button-stub')
      .find(node => node.text().trim() === '我知道了')
    expect(button).toBeTruthy()
    await button!.trigger('click')
    await flushPromises()

    expect(wrapper.find('.app-sheet').exists()).toBe(false)
  })
})
