/**
 * 产品编辑页：分类字典加载失败时的可见提示与重试入口
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, reactive, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'

const fetchCategories = vi.fn()
const categoriesError = ref(true)
const categoriesLoading = ref(false)

vi.mock('../composables/useProductEdit', () => ({
  useProductEdit: () => ({
    formRef: ref(),
    form: reactive({
      title: '',
      description: '',
      category: '',
      channelPrice: 0,
      stock: -1,
      cover: '',
      options: [],
      requireName: false,
      requirePhone: false,
    }),
    formRules: {},
    channelPriceDiff: ref(2),
    userPrice: ref(0),
    priceEdited: ref(false),
    currentPrice: ref(null),
    categories: ref([]),
    categoriesLoading,
    categoriesError,
    fetchCategories,
    isEdit: ref(false),
    saving: ref(false),
    addOption: vi.fn(),
    updateOptionField: vi.fn(),
    handleQrUpload: vi.fn(),
    copyOption: vi.fn(),
    deleteOption: vi.fn(),
    clearOptions: vi.fn(),
    pushOptionLabels: vi.fn(),
    handleSave: vi.fn(),
  }),
}))

vi.mock('@promo/shared/composables/useIsMobile', () => ({
  useIsMobile: () => ({ isMobile: ref(false) }),
}))

import ProductEditView from '../ProductEditView.vue'

const PassthroughStub = defineComponent({
  setup(_, { slots }) {
    return () => h('div', slots.default?.())
  },
})

const SelectStub = defineComponent({
  name: 'ElSelect',
  props: { modelValue: { type: String, default: '' }, noDataText: { type: String, default: '' } },
  emits: ['update:modelValue'],
  setup(props, { slots }) {
    return () => h('div', { class: 'el-select-stub', 'data-no-data-text': props.noDataText }, slots.default?.())
  },
})

const ButtonStub = defineComponent({
  name: 'ElButton',
  props: { loading: Boolean, disabled: Boolean },
  emits: ['click'],
  setup(props, { emit, slots }) {
    return () => h('button', { disabled: props.disabled, onClick: () => emit('click') }, slots.default?.())
  },
})

const mountView = async () => {
  const wrapper = mount(ProductEditView, {
    global: {
      stubs: {
        'el-card': PassthroughStub,
        'el-form': PassthroughStub,
        'el-form-item': PassthroughStub,
        'el-row': PassthroughStub,
        'el-col': PassthroughStub,
        'el-icon': PassthroughStub,
        'el-input': true,
        'el-input-number': true,
        'el-option': true,
        'el-select': SelectStub,
        'el-button': ButtonStub,
        RichTextEditor: true,
        OptionGroupEditor: true,
        AutoCoverPreview: true,
      },
      mocks: { $router: { back: vi.fn() } },
    },
  })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  vi.clearAllMocks()
  categoriesError.value = true
  categoriesLoading.value = false
})

describe('分类字典加载失败提示', () => {
  it('失败时在分类表单项下展示提示与重试入口', async () => {
    const wrapper = await mountView()

    const errorRow = wrapper.find('.category-load-error')
    expect(errorRow.exists()).toBe(true)
    expect(errorRow.text()).toContain('分类加载失败，请重试')
    expect(wrapper.findComponent(SelectStub).attributes('data-no-data-text')).toBe('分类加载失败')
  })

  it('点击「重新加载」会重新拉取分类', async () => {
    const wrapper = await mountView()

    const retryButton = wrapper.findAll('button').find((btn) => btn.text() === '重新加载')
    expect(retryButton).toBeTruthy()

    await retryButton!.trigger('click')

    expect(fetchCategories).toHaveBeenCalledTimes(1)
  })

  it('加载成功后不展示错误提示', async () => {
    categoriesError.value = false
    const wrapper = await mountView()

    expect(wrapper.find('.category-load-error').exists()).toBe(false)
  })
})
