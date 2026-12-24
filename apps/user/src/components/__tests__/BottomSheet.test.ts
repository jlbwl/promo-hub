/**
 * 通用底部弹层：标题栏 + 独立滚动内容区 + 固定操作区；
 * 关闭统一发出 update:show=false，由调用方决定是否真的关闭（如未保存内容确认）。
 */
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import BottomSheet from '../BottomSheet.vue'

const VanPopupStub = defineComponent({
  name: 'VanPopup',
  props: {
    show: { type: Boolean, default: false },
    overlayClass: { type: String, default: '' },
    position: { type: String, default: '' },
    round: { type: Boolean, default: false },
  },
  emits: ['update:show'],
  setup(props, { slots }) {
    return () => (props.show ? h('div', { class: 'van-popup-stub' }, slots.default?.()) : null)
  },
})

const mountSheet = (show = true) =>
  mount(BottomSheet, {
    props: { show, title: '示例弹层' },
    slots: {
      default: '<p class="sheet-content">内容区</p>',
      footer: '<button class="sheet-footer-btn">主按钮</button>',
    },
    global: { stubs: { 'van-popup': VanPopupStub, 'van-icon': true } },
  })

describe('BottomSheet', () => {
  it('展示标题、内容区与底部操作区；隐藏时不渲染', () => {
    const hidden = mountSheet(false)
    expect(hidden.find('.app-sheet').exists()).toBe(false)

    const wrapper = mountSheet()
    expect(wrapper.find('.app-sheet__title').text()).toBe('示例弹层')
    expect(wrapper.find('.sheet-content').text()).toBe('内容区')
    expect(wrapper.find('.sheet-footer-btn').text()).toBe('主按钮')
  })

  it('使用底部弹出 + 半透明模糊遮罩 + 16px 顶部圆角', () => {
    const wrapper = mountSheet()
    const popup = wrapper.findComponent(VanPopupStub)
    expect(popup.props('position')).toBe('bottom')
    expect(popup.props('overlayClass')).toBe('app-sheet-overlay')
    // 遮罩样式（模糊）在组件的非 scoped 样式里定义，这里只校验样式类落到遮罩上
    expect(wrapper.find('.app-sheet-popup').exists()).toBe(true)
  })

  it('右上角 X 发出关闭请求，不自行改 show', async () => {
    const wrapper = mountSheet()
    await wrapper.find('.app-sheet__close').trigger('click')
    expect(wrapper.emitted('update:show')).toEqual([[false]])
    // 受控组件：未收到新的 show 之前内容仍在
    expect(wrapper.find('.app-sheet').exists()).toBe(true)
  })

  it('点遮罩（van-popup 的 update:show）同样只发出关闭请求', () => {
    const wrapper = mountSheet()
    wrapper.findComponent(VanPopupStub).vm.$emit('update:show', false)
    expect(wrapper.emitted('update:show')).toEqual([[false]])
  })

  it('标题栏下滑超过阈值关闭，小幅下滑回弹不关闭', async () => {
    const wrapper = mountSheet()
    const header = wrapper.find('.app-sheet__header')

    await header.trigger('touchstart', { touches: [{ clientY: 100 }] })
    await header.trigger('touchmove', { touches: [{ clientY: 160 }] })
    await header.trigger('touchend')
    expect(wrapper.emitted('update:show')).toBeUndefined()

    await header.trigger('touchstart', { touches: [{ clientY: 100 }] })
    await header.trigger('touchmove', { touches: [{ clientY: 260 }] })
    await header.trigger('touchend')
    expect(wrapper.emitted('update:show')).toEqual([[false]])
  })

  it('键盘弹起时整层上移，输入区不被遮挡', async () => {
    const listeners: Record<string, () => void> = {}
    vi.stubGlobal('visualViewport', {
      height: 500,
      offsetTop: 0,
      addEventListener: (type: string, handler: () => void) => {
        listeners[type] = handler
      },
      removeEventListener: vi.fn(),
    })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })

    const wrapper = mountSheet()
    listeners.resize()
    await nextTick()

    // 800 - 500 - 0 = 300，弹层整体上移 300px
    expect(wrapper.findComponent(VanPopupStub).attributes('style')).toContain('bottom: 300px')
    wrapper.unmount()
    vi.unstubAllGlobals()
  })
})
