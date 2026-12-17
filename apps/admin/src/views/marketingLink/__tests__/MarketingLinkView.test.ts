/* eslint-disable vue/one-component-per-file -- 测试内联 Element Plus 桩组件，不是真实页面组件 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'

/**
 * 推广链接页：列表来自服务端、复制与二维码内容必须与列表链接完全一致。
 * 契约要点：页面不接触签名密钥，只消费服务端返回的完整链接。
 */

vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

vi.mock('@promo/shared/utils/errors', () => ({
  getErrorMessage: (error: unknown, fallback: string) =>
    (error as Error)?.message || fallback,
}))

vi.mock('qrcode', () => ({
  default: {
    toDataURL: vi.fn(async (text: string) => `data:image/png;base64,QR(${text})`),
  },
}))

vi.mock('../api', () => ({
  LEAD_LINK_CHANNELS: [
    { value: 'douyin', label: '抖音' },
    { value: 'xiaohongshu', label: '小红书' },
    { value: 'tieba', label: '贴吧' },
    { value: 'wecom', label: '微信' },
    { value: 'referral', label: '转介绍' },
    { value: 'other', label: '其他' },
  ],
  LEAD_LINK_VALID_DAYS: [
    { value: 0, label: '长期有效' },
    { value: 30, label: '30 天' },
  ],
  fetchMarketingLinks: vi.fn(),
  createMarketingLink: vi.fn(),
  exportMarketingLinksCsv: vi.fn(),
}))

import QRCode from 'qrcode'
import { ElMessage } from 'element-plus'
import {
  createMarketingLink,
  fetchMarketingLinks,
  type MarketingLinkItem,
} from '../api'
import MarketingLinkView from '../MarketingLinkView.vue'

const CHANNELS = ['douyin', 'xiaohongshu', 'tieba']
const CAMPAIGNS = ['recruit-2026-12', 'submit-2026-12', 'settle-2026-12']

function makeItems(): MarketingLinkItem[] {
  return CAMPAIGNS.flatMap((campaignId) =>
    CHANNELS.map((channel, index) => {
      const expired = campaignId === 'settle-2026-12' && index === 0
      return {
        id: `mkl_${campaignId}_${channel}`,
        channel,
        channelLabel: channel === 'douyin' ? '抖音' : channel === 'xiaohongshu' ? '小红书' : '贴吧',
        campaignId,
        slug: campaignId,
        link: `https://www.jlbtg.cn/growth-api/p/${campaignId}?sig=sig_${campaignId}_${channel}&ch=${channel}`,
        exp: expired ? 1790000000 : 0,
        expiresAt: expired ? '2026-09-23 10:13:20' : '',
        status: expired ? 'expired' : 'never',
        daysLeft: expired ? 0 : null,
        createdBy: 'system',
        createdAt: '2026-12-17 10:00:00',
      } satisfies MarketingLinkItem
    })
  )
}

const ElButtonStub = defineComponent({
  props: { type: { type: String, default: '' }, loading: { type: Boolean, default: false } },
  setup(_, { slots }) {
    return () => h('button', { class: 'el-button-stub' }, slots.default?.())
  },
})

const ElDialogStub = defineComponent({
  props: { modelValue: { type: Boolean, default: false }, title: { type: String, default: '' } },
  setup(props, { slots }) {
    return () =>
      props.modelValue
        ? h('div', { class: 'el-dialog-stub' }, [
            h('div', { class: 'el-dialog-title' }, props.title),
            slots.default?.(),
            h('div', { class: 'el-dialog-footer' }, slots.footer?.()),
          ])
        : null
  },
})

const ElInputStub = defineComponent({
  props: { modelValue: { type: String, default: '' }, placeholder: { type: String, default: '' } },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () =>
      h('input', {
        class: 'el-input-stub',
        value: props.modelValue,
        placeholder: props.placeholder,
        onInput: (event: Event) => emit('update:modelValue', (event.target as HTMLInputElement).value),
      })
  },
})

const ElTagStub = defineComponent({
  setup(_, { slots }) {
    return () => h('span', { class: 'el-tag-stub' }, slots.default?.())
  },
})

const ElAlertStub = defineComponent({
  props: { title: { type: String, default: '' } },
  setup(props) {
    return () => h('div', { class: 'el-alert-stub' }, props.title)
  },
})

/** 余下组件只为消除未解析告警，行为与原生容器一致 */
const passthrough = (name: string) =>
  defineComponent({
    name,
    setup(_, { slots }) {
      return () => h('div', { class: `${name}-stub` }, slots.default?.())
    },
  })

const mountView = () =>
  mount(MarketingLinkView, {
    global: {
      components: {
        ElButton: ElButtonStub,
        ElDialog: ElDialogStub,
        ElInput: ElInputStub,
        ElTag: ElTagStub,
        ElAlert: ElAlertStub,
        ElCard: passthrough('ElCard'),
        ElForm: passthrough('ElForm'),
        ElFormItem: passthrough('ElFormItem'),
        ElSelect: passthrough('ElSelect'),
        ElOption: passthrough('ElOption'),
      },
    },
  })

const buttonByText = (wrapper: ReturnType<typeof mountView>, text: string) => {
  const button = wrapper.findAll('button').find((node) => node.text().includes(text))
  if (!button) throw new Error(`按钮不存在：${text}`)
  return button
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(fetchMarketingLinks).mockResolvedValue({ list: makeItems(), total: 9 })
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
  })
})

describe('MarketingLinkView', () => {
  it('加载后列出服务端返回的全部链接，并提示已过期条目', async () => {
    const wrapper = mountView()
    await flushPromises()

    expect(fetchMarketingLinks).toHaveBeenCalledTimes(1)
    expect(wrapper.findAll('.link-card')).toHaveLength(9)
    expect(wrapper.text()).toContain('9 条')
    expect(wrapper.find('.el-alert-stub').text()).toContain('1 条链接已过期')
    expect(wrapper.text()).toContain('长期有效')
  })

  it('复制链接写入剪贴板的内容与列表链接完全一致', async () => {
    const wrapper = mountView()
    await flushPromises()

    const first = makeItems()[0]
    await wrapper.findAll('.link-card')[0].findAll('button')[0].trigger('click')
    await flushPromises()

    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(first.link)
    expect(ElMessage.success).toHaveBeenCalled()
  })

  it('二维码内容与链接一致（不额外拼参数）', async () => {
    const wrapper = mountView()
    await flushPromises()

    const first = makeItems()[0]
    await wrapper.findAll('.link-card')[0].findAll('button')[1].trigger('click')
    await flushPromises()

    expect(vi.mocked(QRCode.toDataURL)).toHaveBeenCalledWith(first.link, expect.any(Object))
    const image = wrapper.find('.qr-image')
    expect(image.attributes('src')).toBe(`data:image/png;base64,QR(${first.link})`)
    expect(wrapper.find('.qr-link').text()).toBe(first.link)
  })

  it('新建链接：前端按服务端口径提交渠道 + 活动 + 有效期', async () => {
    vi.mocked(createMarketingLink).mockResolvedValue(makeItems()[0])

    const wrapper = mountView()
    await flushPromises()

    await buttonByText(wrapper, '新建链接').trigger('click')
    await nextTick()

    const input = wrapper.find('.el-input-stub')
    await input.setValue(' Recruit-2026-12 ')
    await buttonByText(wrapper, '生成链接').trigger('click')
    await flushPromises()

    expect(createMarketingLink).toHaveBeenCalledWith({
      channel: 'douyin',
      campaignId: 'recruit-2026-12',
      validDays: 0,
    })
    expect(fetchMarketingLinks).toHaveBeenCalledTimes(2)
  })

  it('活动编号不合规时不请求服务端', async () => {
    const wrapper = mountView()
    await flushPromises()

    await buttonByText(wrapper, '新建链接').trigger('click')
    await nextTick()
    await wrapper.find('.el-input-stub').setValue('AB')
    await buttonByText(wrapper, '生成链接').trigger('click')
    await flushPromises()

    expect(createMarketingLink).not.toHaveBeenCalled()
    expect(ElMessage.error).toHaveBeenCalled()
  })
})
