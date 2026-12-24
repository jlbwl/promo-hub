/**
 * 修改密码弹层：居中弹窗改为底部弹层后，字段区、主按钮与「稍后设置」文字链行为不变。
 */
/* eslint-disable vue/one-component-per-file */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { showToast } from 'vant'
import PasswordDialog from '../components/PasswordDialog.vue'
import { post } from '@promo/shared/utils/request'

vi.mock('vant', () => ({ showToast: vi.fn() }))

vi.mock('@promo/shared/utils/request', () => ({ post: vi.fn() }))

const mockPost = vi.mocked(post)
const mockToast = vi.mocked(showToast)

const VanPopupStub = defineComponent({
  name: 'VanPopup',
  props: { show: { type: Boolean, default: false } },
  emits: ['update:show'],
  setup(props, { slots }) {
    return () => (props.show ? h('div', { class: 'van-popup-stub' }, slots.default?.()) : null)
  },
})

const PassthroughStub = defineComponent({
  template: '<div><slot /></div>',
})

const VanCellStub = defineComponent({
  name: 'VanCell',
  props: {
    title: { type: String, default: '' },
    value: { type: String, default: '' },
  },
  template: '<div class="van-cell">{{ title }} {{ value }}</div>',
})

const VanFieldStub = defineComponent({
  name: 'VanField',
  props: {
    modelValue: { type: String, default: '' },
    label: { type: String, default: '' },
    placeholder: { type: String, default: '' },
  },
  emits: ['update:modelValue'],
  setup(props, { emit, slots }) {
    return () =>
      h('div', { class: 'van-field-stub' }, [
        h('input', {
          value: props.modelValue,
          placeholder: props.placeholder,
          'data-label': props.label,
          onInput: (event: Event) =>
            emit('update:modelValue', (event.target as HTMLInputElement).value),
        }),
        slots.button?.(),
      ])
  },
})

const VanButtonStub = defineComponent({
  name: 'VanButton',
  props: {
    disabled: { type: Boolean, default: false },
    text: { type: String, default: '' },
  },
  emits: ['click'],
  setup(props, { slots, emit }) {
    return () =>
      h(
        'button',
        {
          class: 'van-button-stub',
          disabled: props.disabled,
          onClick: () => emit('click'),
        },
        slots.default?.() ?? props.text ?? ''
      )
  },
})

const mountDialog = () =>
  mount(PasswordDialog, {
    props: { phone: '13800001234' },
    global: {
      stubs: {
        'van-popup': VanPopupStub,
        'van-icon': true,
        'van-cell-group': PassthroughStub,
        'van-cell': VanCellStub,
        'van-field': VanFieldStub,
        'van-button': VanButtonStub,
      },
    },
  })

type DialogWrapper = ReturnType<typeof mountDialog>

const openDialog = async (wrapper: DialogWrapper) => {
  (wrapper.vm as unknown as { open: () => void }).open()
  await flushPromises()
}

const fieldOf = (wrapper: DialogWrapper, label: string) =>
  wrapper.find(`input[data-label="${label}"]`)

const mainButton = (wrapper: DialogWrapper) =>
  wrapper.findAll('button.van-button-stub')
    .find(node => node.text().trim() === '确认设置')

beforeEach(() => {
  vi.resetAllMocks()
})

describe('PasswordDialog', () => {
  it('打开后展示当前手机号与三个输入框', async () => {
    const wrapper = mountDialog()
    expect(wrapper.find('.app-sheet').exists()).toBe(false)

    await openDialog(wrapper)
    expect(wrapper.find('.app-sheet__title').text()).toBe('设置登录密码')
    expect(wrapper.text()).toContain('当前手机号')
    expect(wrapper.text()).toContain('13800001234')

    const labels = wrapper.findAll('input[data-label]').map(node => node.attributes('data-label'))
    expect(labels).toEqual(['验证码', '新密码', '确认密码'])
  })

  it('「稍后设置」为文字链，点击直接关闭弹层', async () => {
    const wrapper = mountDialog()
    await openDialog(wrapper)

    const later = wrapper.find('.sheet-text-action')
    expect(later.text()).toBe('稍后设置')
    await later.trigger('click')

    expect(wrapper.find('.app-sheet').exists()).toBe(false)
  })

  it('校验通过后提交并关闭', async () => {
    mockPost.mockResolvedValue({ code: 0 } as never)
    const wrapper = mountDialog()
    await openDialog(wrapper)

    await fieldOf(wrapper, '验证码').setValue('123456')
    await fieldOf(wrapper, '新密码').setValue('abcdef')
    await fieldOf(wrapper, '确认密码').setValue('abcdef')
    await mainButton(wrapper)!.trigger('click')
    await flushPromises()

    expect(mockPost).toHaveBeenCalledWith('/users/password/set', {
      phone: '13800001234',
      code: '123456',
      password: 'abcdef',
    })
    expect(mockToast).toHaveBeenLastCalledWith('密码设置成功')
    expect(wrapper.find('.app-sheet').exists()).toBe(false)
  })

  it('新密码不足 6 位时本地拦截，不发请求', async () => {
    const wrapper = mountDialog()
    await openDialog(wrapper)

    await fieldOf(wrapper, '验证码').setValue('123456')
    await fieldOf(wrapper, '新密码').setValue('12345')
    await fieldOf(wrapper, '确认密码').setValue('12345')
    await mainButton(wrapper)!.trigger('click')
    await flushPromises()

    expect(mockPost).not.toHaveBeenCalled()
    expect(mockToast).toHaveBeenLastCalledWith('密码长度至少6位')
    expect(wrapper.find('.app-sheet').exists()).toBe(true)
  })
})
