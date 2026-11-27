/**
 * 非临时收款卡：修改收款人姓名 + 支付宝号码。
 * 验证弹窗回填、保存只提交 id + 两个允许字段、空值拦截。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'

const { msgSuccess, msgError } = vi.hoisted(() => ({
  msgSuccess: vi.fn(),
  msgError: vi.fn(),
}))

vi.mock('element-plus', () => ({
  ElMessage: { success: msgSuccess, error: msgError },
}))

import CustomerPaymentInfoDialog from '../components/CustomerPaymentInfoDialog.vue'
import type { CustomerItem } from '../utils'

const DialogPassThrough = defineComponent({
  name: 'DialogPassThrough',
  setup(_, { slots }) {
    return () => h('div', [slots.default?.(), slots.footer?.()])
  },
})

const ElButtonStub = defineComponent({
  name: 'ElButton',
  emits: ['click'],
  setup(_, { slots, emit }) {
    return () => h('button', { class: 'button-stub', onClick: () => emit('click') }, slots.default?.())
  },
})

const FormItemStub = defineComponent({
  name: 'FormItemStub',
  props: { label: { type: String, default: '' } },
  setup(props, { slots }) {
    return () =>
      h('div', [h('span', { class: 'form-label' }, props.label), slots.default?.()])
  },
})

const ElInputStub = defineComponent({
  name: 'ElInput',
  props: { modelValue: { type: String, default: '' } },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () =>
      h('input', {
        class: 'input-stub',
        value: props.modelValue,
        onInput: (event: Event) =>
          emit('update:modelValue', (event.target as HTMLInputElement).value),
      })
  },
})

const makeCustomer = (patch: Partial<CustomerItem> = {}): CustomerItem => ({
  id: 'cust_1',
  groupName: '10302032云帆科技',
  contactName: '张三',
  payMethod: 'alipay',
  payMethodLabel: '支付宝',
  cardNo: '备注A',
  alipayAccount: 'zhangsan@alipay.com',
  hasQrCode: false,
  isTemporary: false,
  searchCount: 8,
  status: 'active',
  statusLabel: '启用',
  source: 'manual',
  ...patch,
})

type SaveFn = (
  id: string,
  payload: { contactName: string; alipayAccount: string }
) => Promise<void>

const mountDialog = (save: SaveFn) =>
  mount(CustomerPaymentInfoDialog, {
    props: { save },
    global: {
      stubs: {
        ElDialog: DialogPassThrough,
        ElForm: DialogPassThrough,
        ElFormItem: FormItemStub,
        ElSelect: DialogPassThrough,
        ElOption: DialogPassThrough,
        ElButton: ElButtonStub,
        ElInput: ElInputStub,
      },
    },
  })

const openDialog = async (
  wrapper: ReturnType<typeof mountDialog>,
  row: CustomerItem
) => {
  ;(wrapper.vm as unknown as { open: (row: CustomerItem) => void }).open(row)
  await flushPromises()
}

const clickSave = async (wrapper: ReturnType<typeof mountDialog>) => {
  const buttons = wrapper.findAll('.button-stub')
  await buttons[buttons.length - 1].trigger('click')
  await flushPromises()
}

beforeEach(() => {
  msgSuccess.mockReset()
  msgError.mockReset()
})

describe('CustomerPaymentInfoDialog', () => {
  it('打开时回填团队名（只读）、收款人姓名与支付宝号码', async () => {
    const wrapper = mountDialog(vi.fn().mockResolvedValue(undefined))

    await openDialog(wrapper, makeCustomer())

    expect(wrapper.text()).toContain('10302032云帆科技')
    expect(wrapper.text()).toContain('支付宝号码')
    const inputs = wrapper.findAll('input.input-stub')
    expect((inputs[0].element as HTMLInputElement).value).toBe('张三')
    expect((inputs[1].element as HTMLInputElement).value).toBe('zhangsan@alipay.com')
  })

  it('弹窗不展示收款方式选项', async () => {
    const wrapper = mountDialog(vi.fn().mockResolvedValue(undefined))

    await openDialog(wrapper, makeCustomer())

    const labels = wrapper.findAll('.form-label').map((label) => label.text())
    expect(labels).toEqual(['团队名称', '收款人名字', '支付宝号码'])
  })

  it('保存时只提交 id + 收款人姓名 + 支付宝号码', async () => {
    const save = vi.fn().mockResolvedValue(undefined)
    const wrapper = mountDialog(save)

    await openDialog(wrapper, makeCustomer())
    const inputs = wrapper.findAll('input.input-stub')
    await inputs[0].setValue('李四')
    await inputs[1].setValue('lisi@alipay.com')
    await clickSave(wrapper)

    expect(save).toHaveBeenCalledWith('cust_1', {
      contactName: '李四',
      alipayAccount: 'lisi@alipay.com',
    })
    expect(msgSuccess).toHaveBeenCalled()
  })

  it('收款人姓名为空时拦截，不发起请求', async () => {
    const save = vi.fn().mockResolvedValue(undefined)
    const wrapper = mountDialog(save)

    await openDialog(wrapper, makeCustomer())
    await wrapper.findAll('input.input-stub')[0].setValue('   ')
    await clickSave(wrapper)

    expect(save).not.toHaveBeenCalled()
    expect(msgError).toHaveBeenCalled()
  })

  it('支付宝号码为空时拦截，不发起请求', async () => {
    const save = vi.fn().mockResolvedValue(undefined)
    const wrapper = mountDialog(save)

    await openDialog(wrapper, makeCustomer())
    await wrapper.findAll('input.input-stub')[1].setValue('  ')
    await clickSave(wrapper)

    expect(save).not.toHaveBeenCalled()
    expect(msgError).toHaveBeenCalled()
  })

  it('保存失败时提示错误且不再抛异常', async () => {
    const save = vi.fn().mockRejectedValue(new Error('boom'))
    const wrapper = mountDialog(save)

    await openDialog(wrapper, makeCustomer())
    await clickSave(wrapper)

    expect(msgError).toHaveBeenCalled()
  })
})
