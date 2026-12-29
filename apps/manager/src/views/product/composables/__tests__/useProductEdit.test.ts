/**
 * useProductEdit 单元测试：编辑模式判定、选项行操作与描述校验规则
 * 路由与 element-plus 弹层 mock 掉，仅测纯交互逻辑
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import type { FormItemRule } from 'element-plus'
import { ElMessage } from 'element-plus'
import { get, post, put } from '@promo/shared/utils/request'
import { useProductEdit } from '../useProductEdit'

const routeState = vi.hoisted(() => ({ params: {} as Record<string, string> }))

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: routeState.params }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))

vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
  ElMessageBox: { confirm: vi.fn(), prompt: vi.fn() },
}))

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  clearAuthStorage: vi.fn(),
}))

type DescValidator = (rule: unknown, value: string, callback: (error?: string | Error) => void) => void

beforeEach(() => {
  routeState.params = {}
  vi.clearAllMocks()
  // 屏蔽 bare 调用 composable 时 Vue 对 onMounted 无实例的告警
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('isEdit 与选项行操作', () => {
  it('无路由 id 时为新建模式，选项行增删改复制清空正确', () => {
    const api = useProductEdit()
    expect(api.isEdit.value).toBe(false)

    api.addOption()
    api.updateOptionField(0, 'label', '套餐A')
    api.updateOptionField(0, 'limit', '限量100')
    expect(api.form.options[0]).toEqual({ label: '套餐A', limit: '限量100', redirectUrl: '', compoundCode: false })

    api.copyOption(0)
    expect(api.form.options).toHaveLength(2)
    expect(api.form.options[1]).toEqual({ label: '套餐A', limit: '限量100', redirectUrl: '', compoundCode: false })

    api.deleteOption(0)
    expect(api.form.options.map((o) => o.label)).toEqual(['套餐A'])

    api.clearOptions()
    expect(api.form.options).toHaveLength(0)

    api.pushOptionLabels([
      { label: 'a', redirectUrl: 'https://example.com/a' },
      { label: 'b' }
    ])
    expect(api.form.options).toHaveLength(2)
    expect(api.form.options[0]).toEqual({ label: 'a', limit: '', redirectUrl: 'https://example.com/a', compoundCode: false })
    expect(api.form.options[1]).toEqual({ label: 'b', limit: '', redirectUrl: '', compoundCode: false })
  })

  it('路由带 id 时为编辑模式', () => {
    routeState.params = { id: '9' }
    const api = useProductEdit()
    expect(api.isEdit.value).toBe(true)
  })
})

describe('描述校验规则', () => {
  it('去除 HTML 标签后按 2~5000 字校验', async () => {
    const { formRules } = useProductEdit()
    const validator = (formRules.description as FormItemRule[])[1]?.validator as DescValidator | undefined
    if (!validator) throw new Error('描述校验规则缺失')

    const run = (value: string) => new Promise<string | Error | undefined>((resolve) => {
      validator({}, value, (error) => resolve(error))
    })

    const tooShort = await run('<p>a</p>')
    expect(tooShort).toBeInstanceOf(Error)
    expect((tooShort as Error).message).toBe('描述至少需要2个字符')

    const tooLong = await run('x'.repeat(5001))
    expect((tooLong as Error).message).toBe('描述不能超过5000个字符')

    expect(await run('<p>hello</p>')).toBeUndefined()
  })
})

describe('保存产品的发布人', () => {
  it('publishedBy 只写经理 ID，不把 token 回退写入', async () => {
    localStorage.setItem('manager_info', JSON.stringify({ id: 'mgr1', name: '经理A' }))
    localStorage.setItem('manager_token', 'secret-token')
    vi.mocked(post).mockResolvedValueOnce({ code: 0, data: {} } as never)

    const api = useProductEdit()
    api.formRef.value = { validate: vi.fn().mockResolvedValue(true) } as never
    api.form.title = '测试产品'
    api.form.description = '<p>hello</p>'
    api.form.channelPrice = 10
    api.form.stock = 1

    await api.handleSave()

    expect(post).toHaveBeenCalledTimes(1)
    const payload = vi.mocked(post).mock.calls[0][1] as Record<string, unknown>
    expect(payload.publishedBy).toBe('mgr1')
    expect(JSON.stringify(payload)).not.toContain('secret-token')
  })
})

describe('复合码标记保存', () => {
  it('保存 payload 保留选项的 compoundCode', async () => {
    localStorage.setItem('manager_info', JSON.stringify({ id: 'mgr1', name: '经理A' }))
    vi.mocked(post).mockResolvedValueOnce({ code: 0, data: {} } as never)

    const api = useProductEdit()
    api.formRef.value = { validate: vi.fn().mockResolvedValue(true) } as never
    api.form.title = '测试产品'
    api.form.description = '<p>hello</p>'
    api.form.channelPrice = 10
    api.form.stock = 1
    api.addOption()
    api.updateOptionField(0, 'label', '中行三方一拖三数据单')
    api.updateOptionField(0, 'compoundCode', true)

    await api.handleSave()

    const payload = vi.mocked(post).mock.calls[0][1] as { options: Array<Record<string, unknown>> }
    expect(payload.options[0]).toEqual({
      label: '中行三方一拖三数据单',
      limit: '',
      redirectUrl: '',
      compoundCode: true,
    })
  })
})

describe('小程序码图保留', () => {
  it('保存 payload 保留选项的 scanImageUrl，没有的选项不多出空字段', async () => {
    localStorage.setItem('manager_info', JSON.stringify({ id: 'mgr1', name: '经理A' }))
    vi.mocked(post).mockResolvedValueOnce({ code: 0, data: {} } as never)

    const api = useProductEdit()
    api.formRef.value = { validate: vi.fn().mockResolvedValue(true) } as never
    api.form.title = '测试产品'
    api.form.description = '<p>hello</p>'
    api.form.channelPrice = 10
    api.form.stock = 1
    api.form.options = [
      { label: '华兴二类户', limit: '', redirectUrl: '', scanImageUrl: '/uploads/docqrcodes/a.png', compoundCode: false },
      { label: '普通单', limit: '', redirectUrl: 'https://example.com/x', compoundCode: false },
    ]

    await api.handleSave()

    const payload = vi.mocked(post).mock.calls[0][1] as { options: Array<Record<string, unknown>> }
    expect(payload.options[0]).toEqual({
      label: '华兴二类户',
      limit: '',
      redirectUrl: '',
      scanImageUrl: '/uploads/docqrcodes/a.png',
      compoundCode: false,
    })
    expect(payload.options[1]).not.toHaveProperty('scanImageUrl')
  })
})

describe('渠道价写入口径', () => {
  const prepare = () => {
    routeState.params = { id: 'p1' }
    localStorage.setItem('manager_info', JSON.stringify({ id: 'mgr1', name: '经理A' }))
    const api = useProductEdit()
    api.formRef.value = { validate: vi.fn().mockResolvedValue(true) } as never
    api.form.title = '旧产品'
    api.form.description = '<p>hello</p>'
    return api
  }

  it('编辑旧产品不改价时 payload 不带渠道价与价格，保持 channelPrice 为 NULL', async () => {
    vi.mocked(put).mockResolvedValueOnce({ code: 0, data: {} } as never)
    const api = prepare()
    // 旧产品打开后渠道价留空 = 未改价
    expect(api.form.channelPrice).toBeUndefined()

    await api.handleSave()

    const payload = vi.mocked(put).mock.calls[0][1] as Record<string, unknown>
    expect(payload).not.toHaveProperty('channelPrice')
    expect(payload).not.toHaveProperty('price')
    expect(api.priceEdited.value).toBe(false)
  })

  it('编辑时明确填了渠道价才提交渠道价，且不提交放单价', async () => {
    vi.mocked(put).mockResolvedValueOnce({ code: 0, data: {} } as never)
    const api = prepare()
    api.channelPriceDiff.value = 2
    api.form.channelPrice = 12
    expect(api.userPrice.value).toBe(10)

    await api.handleSave()

    const payload = vi.mocked(put).mock.calls[0][1] as Record<string, unknown>
    expect(payload.channelPrice).toBe(12)
    expect(payload).not.toHaveProperty('price')
  })
})

describe('分类字典加载', () => {
  it('接口失败时给出可见提示并标记错误态，重试成功后恢复', async () => {
    vi.mocked(get).mockRejectedValueOnce({})

    const api = useProductEdit()
    await api.fetchCategories()

    expect(api.categoriesError.value).toBe(true)
    expect(api.categories.value).toEqual([])
    expect(api.categoriesLoading.value).toBe(false)
    expect(ElMessage.error).toHaveBeenCalledWith('分类加载失败，请重试')

    vi.mocked(get).mockResolvedValueOnce({
      data: { list: [{ id: 'c1', name: '综合-立返', value: 'rebate' }] },
    } as never)

    await api.fetchCategories()

    expect(api.categoriesError.value).toBe(false)
    expect(api.categories.value).toHaveLength(1)
    expect(api.categories.value[0]).toMatchObject({ id: 'c1', value: 'rebate' })
  })
})
