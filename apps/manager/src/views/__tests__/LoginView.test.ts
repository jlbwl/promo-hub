/**
 * 经理端登录：密码/短信两个分支在未拿到真实 token 时都必须按登录失败处理，
 * 禁止写入伪 token 'logged_in'
 */
/* eslint-disable vue/one-component-per-file */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import LoginView from '../LoginView.vue'
import { post } from '@promo/shared/utils/request'

const { msgSuccess, msgError, msgWarning, push, replace, queryState } = vi.hoisted(() => ({
  msgSuccess: vi.fn(),
  msgError: vi.fn(),
  msgWarning: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  queryState: { query: {} as Record<string, string> },
}))

vi.mock('@promo/shared/utils/request', () => ({
  post: vi.fn(),
  get: vi.fn(),
}))

vi.mock('@promo/shared/utils/errors', () => ({
  getErrorMessage: (error: unknown, fallback: string) =>
    (error as Error | undefined)?.message || fallback,
}))

vi.mock('element-plus', () => ({
  ElMessage: { success: msgSuccess, error: msgError, warning: msgWarning },
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push, replace }),
  useRoute: () => ({ query: queryState.query }),
}))

// el-form 需要暴露 validate；el-input 需要支持 v-model 写入
const ElFormStub = defineComponent({
  name: 'ElForm',
  setup(_props, { slots, expose }) {
    expose({ validate: () => Promise.resolve(true) })
    return () => h('div', slots.default?.())
  },
})

const ElInputStub = defineComponent({
  name: 'ElInput',
  props: { modelValue: { type: String, default: '' } },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () =>
      h('input', {
        value: props.modelValue,
        onInput: (event: Event) =>
          emit('update:modelValue', (event.target as HTMLInputElement).value),
      })
  },
})

const mountLogin = () =>
  mount(LoginView, {
    global: {
      stubs: {
        'el-form': ElFormStub,
        'el-input': ElInputStub,
      },
    },
  })

// 点击第 index 个「登 录」按钮（0 = 密码登录，1 = 短信登录）
const clickLoginButton = async (wrapper: ReturnType<typeof mountLogin>, index: number) => {
  const loginButtons = wrapper
    .findAll('el-button')
    .filter(button => button.text().includes('登 录'))
  await loginButtons[index].trigger('click')
  await flushPromises()
}

const submitPasswordLogin = async (wrapper: ReturnType<typeof mountLogin>) => {
  const inputs = wrapper.findAll('input')
  await inputs[0].setValue('13911112222')
  await inputs[1].setValue('abc12345')
  await clickLoginButton(wrapper, 0)
}

const submitSmsLogin = async (wrapper: ReturnType<typeof mountLogin>) => {
  const inputs = wrapper.findAll('input')
  await inputs[2].setValue('13900000000')
  await inputs[3].setValue('123456')
  await clickLoginButton(wrapper, 1)
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  queryState.query = {}
})

describe('会话过期提示', () => {
  it('带 expired=1 进入登录页时显示过期提示', () => {
    queryState.query = { expired: '1' }

    mountLogin()

    expect(msgWarning).toHaveBeenCalledWith('账号已被删除或禁用，请重新登录')
  })

  it('无 expired 参数时不显示过期提示', () => {
    mountLogin()

    expect(msgWarning).not.toHaveBeenCalled()
  })
})

describe('经理端密码登录', () => {
  it('接口未返回 token 时不写伪 token，按登录失败提示且不跳转', async () => {
    vi.mocked(post).mockResolvedValue({
      code: 0,
      message: 'ok',
      data: { manager: { id: 'm1', name: '李经理', phone: '13911112222' } },
    } as never)

    const wrapper = mountLogin()
    await submitPasswordLogin(wrapper)

    expect(post).toHaveBeenCalledWith('/managers/login', {
      phone: '13911112222',
      password: 'abc12345',
    })
    expect(localStorage.getItem('manager_token')).toBeNull()
    expect(localStorage.getItem('manager_info')).toBeNull()
    expect(msgSuccess).not.toHaveBeenCalled()
    expect(msgError).toHaveBeenCalledTimes(1)
    expect(String(msgError.mock.calls[0][0])).toContain('登录凭证')
    expect(push).not.toHaveBeenCalled()
  })

  it('接口返回真实 token 时正常写入并跳转', async () => {
    vi.mocked(post).mockResolvedValue({
      code: 0,
      message: 'ok',
      data: {
        manager: { id: 'm1', name: '李经理', phone: '13911112222' },
        token: 'real-token',
        refreshToken: 'real-refresh',
      },
    } as never)

    const wrapper = mountLogin()
    await submitPasswordLogin(wrapper)

    expect(localStorage.getItem('manager_token')).toBe('real-token')
    expect(localStorage.getItem('manager_refresh_token')).toBe('real-refresh')
    expect(msgSuccess).toHaveBeenCalled()
    expect(push).toHaveBeenCalledWith('/dashboard')
  })
})

describe('经理端短信登录', () => {  it('接口未返回 token 时不写伪 token，按登录失败提示且不跳转', async () => {
    vi.mocked(post).mockResolvedValue({
      code: 0,
      message: 'ok',
      data: { manager: { id: 'm1', name: '李经理', phone: '13900000000' } },
    } as never)

    const wrapper = mountLogin()
    await submitSmsLogin(wrapper)

    expect(localStorage.getItem('manager_token')).toBeNull()
    expect(localStorage.getItem('manager_info')).toBeNull()
    expect(msgSuccess).not.toHaveBeenCalled()
    expect(msgError).toHaveBeenCalledTimes(1)
    expect(String(msgError.mock.calls[0][0])).toContain('登录凭证')
    expect(push).not.toHaveBeenCalled()
  })

  it('接口返回真实 token 时正常写入并跳转', async () => {
    vi.mocked(post).mockResolvedValue({
      code: 0,
      message: 'ok',
      data: {
        manager: { id: 'm1', name: '李经理', phone: '13900000000' },
        token: 'real-token',
        refreshToken: 'real-refresh',
      },
    } as never)

    const wrapper = mountLogin()
    await submitSmsLogin(wrapper)

    expect(localStorage.getItem('manager_token')).toBe('real-token')
    expect(localStorage.getItem('manager_refresh_token')).toBe('real-refresh')
    expect(msgSuccess).toHaveBeenCalled()
    expect(msgError).not.toHaveBeenCalled()
    expect(push).toHaveBeenCalledWith('/dashboard')
  })
})

describe('用户端「我要放单」工作台入口', () => {
  it('携带 publisherTicket：换取登录态并直接落地产品管理（团队放单无仪表盘权限）', async () => {
    queryState.query = { publisherTicket: 'pub-ticket' }
    vi.mocked(post).mockResolvedValue({
      code: 0,
      message: 'ok',
      data: {
        manager: { id: 'm1', name: '团队放单', phone: '13911112222', accountType: 'publisher' },
        token: 'pub-token',
        refreshToken: 'pub-refresh',
      },
    } as never)

    mountLogin()
    await flushPromises()

    expect(post).toHaveBeenCalledWith('/managers/impersonate/exchange', { ticket: 'pub-ticket' })
    expect(localStorage.getItem('manager_token')).toBe('pub-token')
    expect(localStorage.getItem('manager_refresh_token')).toBe('pub-refresh')
    expect(msgSuccess).toHaveBeenCalledWith('已进入放单工作台')
    expect(replace).toHaveBeenCalledWith('/products')
  })

  it('票据已失效或资格已停用：提示错误、不写登录态并停留登录页', async () => {
    queryState.query = { publisherTicket: 'expired-ticket' }
    vi.mocked(post).mockRejectedValue(new Error('放单资格已停用或不存在，无法进入工作台'))

    mountLogin()
    await flushPromises()

    expect(localStorage.getItem('manager_token')).toBeNull()
    expect(localStorage.getItem('manager_info')).toBeNull()
    expect(msgError).toHaveBeenCalled()
    expect(replace).toHaveBeenCalledWith({ path: '/login' })
  })

  it('同时带两个票据参数时优先消费 publisherTicket', async () => {
    queryState.query = { impersonate: 'imp-ticket', publisherTicket: 'pub-ticket' }
    vi.mocked(post).mockResolvedValue({
      code: 0,
      message: 'ok',
      data: {
        manager: { id: 'm1', name: '团队放单', phone: '13911112222', accountType: 'publisher' },
        token: 'pub-token',
      },
    } as never)

    mountLogin()
    await flushPromises()

    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith('/managers/impersonate/exchange', { ticket: 'pub-ticket' })
  })
})

describe('团队放单短信/密码登录', () => {
  it('团队放单短信登录成功：落地产品管理而不是仪表盘', async () => {
    vi.mocked(post).mockResolvedValue({
      code: 0,
      message: 'ok',
      data: {
        manager: { id: 'm1', name: '团队放单', phone: '13900000000', accountType: 'publisher' },
        token: 'pub-token',
      },
    } as never)

    const wrapper = mountLogin()
    await submitSmsLogin(wrapper)

    expect(push).toHaveBeenCalledWith('/products')
  })
})

describe('管理后台代维护入口', () => {
  it('携带一次性票据进入：自动换取登录态并跳转仪表盘', async () => {
    queryState.query = { impersonate: 'tk-abc' }
    vi.mocked(post).mockResolvedValue({
      code: 0,
      message: 'ok',
      data: {
        manager: { id: 'm1', name: '李经理', phone: '13911112222' },
        token: 'imp-token',
        refreshToken: 'imp-refresh',
      },
    } as never)

    mountLogin()
    await flushPromises()

    expect(post).toHaveBeenCalledWith('/managers/impersonate/exchange', { ticket: 'tk-abc' })
    expect(localStorage.getItem('manager_token')).toBe('imp-token')
    expect(localStorage.getItem('manager_refresh_token')).toBe('imp-refresh')
    expect(msgSuccess).toHaveBeenCalled()
    expect(replace).toHaveBeenCalledWith('/dashboard')
  })

  it('票据无效：提示错误、不写登录态并停留登录页', async () => {
    queryState.query = { impersonate: 'bad-ticket' }
    vi.mocked(post).mockRejectedValue(new Error('代维护凭证无效或已过期，请重新从管理后台进入'))

    mountLogin()
    await flushPromises()

    expect(localStorage.getItem('manager_token')).toBeNull()
    expect(msgError).toHaveBeenCalled()
    expect(replace).toHaveBeenCalledWith({ path: '/login' })
  })
})
