import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'

const state = vi.hoisted(() => ({ mobile: false }))

vi.mock('@promo/shared/composables/useIsMobile', () => ({
  useIsMobile: () => ({ isMobile: ref(state.mobile) }),
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))

vi.mock('@promo/shared/utils/request', () => ({
  post: vi.fn(),
  clearAuthStorage: vi.fn(),
}))

vi.mock('@promo/shared/utils/errors', () => ({
  getErrorMessage: (_error: unknown, fallback: string) => fallback,
}))

vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

import SettingsView from '../SettingsView.vue'

// 源码断言用：jsdom 不解析 SCSS，直接读取 SFC 样式块
import settingsSource from '../SettingsView.vue?raw'

const ElCardStub = defineComponent({
  name: 'ElCard',
  setup(_, { slots }) {
    return () =>
      h('div', { class: 'el-card-stub' }, [slots.header?.(), slots.default?.()])
  },
})

const ElFormStub = defineComponent({
  name: 'ElForm',
  props: {
    labelPosition: { type: String, default: 'right' },
    labelWidth: { type: [String, Number], default: '' },
  },
  setup(props, { slots }) {
    return () =>
      h(
        'form',
        {
          class: 'el-form-stub',
          'data-label-position': props.labelPosition,
          'data-label-width': String(props.labelWidth ?? ''),
        },
        slots.default?.()
      )
  },
})

const ElFormItemStub = defineComponent({
  name: 'ElFormItem',
  props: { label: { type: String, default: '' } },
  setup(props, { slots }) {
    return () =>
      h('div', { class: 'el-form-item-stub' }, [
        props.label
          ? h('label', { class: 'el-form-item-label-stub' }, props.label)
          : null,
        h('div', { class: 'el-form-item-content-stub' }, slots.default?.()),
      ])
  },
})

const ElInputStub = defineComponent({
  name: 'ElInput',
  props: {
    modelValue: { type: String, default: '' },
    placeholder: { type: String, default: '' },
  },
  setup(props, { slots }) {
    return () =>
      h('div', { class: 'el-input-stub' }, [
        h('input', {
          class: 'el-input-inner-stub',
          value: props.modelValue,
          placeholder: props.placeholder,
        }),
        h('div', { class: 'el-input-append-stub' }, slots.append?.()),
      ])
  },
})

const ElButtonStub = defineComponent({
  name: 'ElButton',
  props: { type: { type: String, default: '' } },
  setup(_, { slots }) {
    return () => h('button', { class: 'el-button-stub' }, slots.default?.())
  },
})

const ElDividerStub = defineComponent({
  name: 'ElDivider',
  setup: () => () => h('div', { class: 'el-divider-stub' }),
})

const mountView = () =>
  mount(SettingsView, {
    global: {
      stubs: {
        ElCard: ElCardStub,
        ElForm: ElFormStub,
        ElFormItem: ElFormItemStub,
        ElInput: ElInputStub,
        ElButton: ElButtonStub,
        ElDivider: ElDividerStub,
      },
    },
  })

const labelsOf = (wrapper: ReturnType<typeof mountView>) =>
  wrapper.findAll('.el-form-item-label-stub').map((node) => node.text())

describe('SettingsView 修改密码', () => {
  beforeEach(() => {
    state.mobile = false
    localStorage.setItem('admin_info', JSON.stringify({ phone: '13800000000' }))
  })

  it('移动端：手机号收成一行只读小字，表单项改为上标签', async () => {
    state.mobile = true
    const wrapper = mountView()
    await nextTick()

    expect(wrapper.find('.phone-hint').text()).toContain('13800000000')
    // 手机号不再占用表单行，也不再渲染分隔线
    expect(labelsOf(wrapper)).toEqual(['验证码', '新密码', '确认新密码'])
    expect(wrapper.find('.el-divider-stub').exists()).toBe(false)

    const form = wrapper.find('form')
    expect(form.attributes('data-label-position')).toBe('top')
    expect(form.attributes('data-label-width')).toBe('')
  })

  it('移动端：验证码为「输入框 + 获取验证码按钮」同一行', () => {
    state.mobile = true
    const wrapper = mountView()

    const codeItem = wrapper.findAll('.el-form-item-stub')[0]
    expect(codeItem.find('input').attributes('placeholder')).toBe('请输入验证码')
    expect(codeItem.find('.el-input-append-stub').text()).toContain('获取验证码')
  })

  it('移动端：占位文案与操作按钮保持原样', () => {
    state.mobile = true
    const wrapper = mountView()

    const html = wrapper.html()
    expect(html).toContain('请输入新密码（6-20位）')
    expect(html).toContain('请再次输入新密码')
    expect(wrapper.find('.form-actions .submit-btn').text()).toBe('修改密码')
    expect(wrapper.find('.form-actions .reset-btn').text()).toBe('重置')
  })

  it('桌面端：保留当前手机号表单行与右侧 140px 标签', () => {
    const wrapper = mountView()

    expect(wrapper.find('.phone-hint').exists()).toBe(false)
    expect(labelsOf(wrapper)).toEqual(['当前手机号', '验证码', '新密码', '确认新密码'])
    expect(wrapper.find('.el-divider-stub').exists()).toBe(true)

    const form = wrapper.find('form')
    expect(form.attributes('data-label-position')).toBe('right')
    expect(form.attributes('data-label-width')).toBe('140px')
  })

  it('样式断言：移动端在 768px 内约束高度与安全区，桌面规则在查询外', () => {
    const [desktopStyles, mobileStyles = ''] = settingsSource.split('@media (max-width: 768px)')

    expect(desktopStyles).toMatch(/\.code-input\s*{\s*width:\s*200px;/)
    expect(desktopStyles).not.toContain('height: 48px')

    expect(mobileStyles).toMatch(/min-height:\s*44px/)
    expect(mobileStyles).toMatch(/height:\s*44px/)
    expect(mobileStyles).toMatch(/height:\s*48px/)
    expect(mobileStyles).toMatch(/font-size:\s*13px/)
    expect(mobileStyles).toMatch(/\.submit-btn\s*{\s*width:\s*100%;/)
    expect(mobileStyles).toMatch(/padding-bottom:\s*calc\(24px \+ env\(safe-area-inset-bottom/)
  })
})
