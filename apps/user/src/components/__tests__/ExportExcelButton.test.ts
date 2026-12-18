/**
 * 导出 Excel 按钮：交单中心与佣金信息共用，尺寸/文案/加载与禁用行为需一致。
 */
import { describe, it, expect } from 'vitest'
import { defineComponent } from 'vue'
import { mount } from '@vue/test-utils'
import ExportExcelButton from '../ExportExcelButton.vue'

const VanButtonStub = defineComponent({
  name: 'VanButton',
  props: {
    size: { type: String, default: '' },
    plain: { type: Boolean, default: false },
    type: { type: String, default: '' },
    icon: { type: String, default: '' },
    loading: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false },
  },
  emits: ['click'],
  template:
    '<button class="van-button-stub" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
})

const mountButton = (props: { loading?: boolean; disabled?: boolean } = {}) =>
  mount(ExportExcelButton, {
    props,
    global: { stubs: { 'van-button': VanButtonStub } },
  })

describe('ExportExcelButton', () => {
  it('使用交单中心同款文案与主色朴素小按钮参数', () => {
    const wrapper = mountButton()
    const button = wrapper.findComponent({ name: 'VanButton' })

    expect(wrapper.text()).toBe('导出 Excel')
    expect(button.props()).toMatchObject({
      size: 'mini',
      plain: true,
      type: 'primary',
      icon: 'down',
      loading: false,
      disabled: false,
    })
  })

  it('点击时向父组件抛出 click 事件', async () => {
    const wrapper = mountButton()

    await wrapper.find('button').trigger('click')

    expect(wrapper.emitted('click')).toHaveLength(1)
  })

  it('禁用 / 加载态透传给按钮', () => {
    const disabled = mountButton({ disabled: true })
    expect(disabled.findComponent({ name: 'VanButton' }).props('disabled')).toBe(true)

    const loading = mountButton({ loading: true })
    expect(loading.findComponent({ name: 'VanButton' }).props('loading')).toBe(true)
  })
})
