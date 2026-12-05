/**
 * 价格可见性偏好接口：按账号存服务端，本人读写
 *
 * 关注点：仅用户本人可读写、hidden 参数校验。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

const mocks = vi.hoisted(() => ({
  readUserPriceHidden: vi.fn(),
  updateUserPriceHidden: vi.fn(),
}))

vi.mock('../../data/index.js', () => ({
  readUserPriceHidden: mocks.readUserPriceHidden,
  updateUserPriceHidden: mocks.updateUserPriceHidden,
}))

import {
  getMyPriceVisibility,
  updateMyPriceVisibility,
} from '../user-price-visibility.controller.js'

const createRes = () => {
  const res = { json: vi.fn(), status: vi.fn() } as unknown as Response
  ;(res.status as unknown as ReturnType<typeof vi.fn>).mockReturnValue(res)
  return res
}

const bodyOf = (res: Response) =>
  (res.json as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as {
    code: number
    message: string
    data?: { priceHidden?: boolean; canToggle?: boolean }
  }

const statusOf = (res: Response) =>
  (res.status as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as number | undefined

const mainAccount = { id: 'u_main', role: 'user' }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.readUserPriceHidden.mockResolvedValue(false)
  mocks.updateUserPriceHidden.mockResolvedValue(undefined)
})

describe('GET /users/me/price-visibility', () => {
  it('主账户读本人偏好，并允许切换', async () => {
    mocks.readUserPriceHidden.mockResolvedValue(true)
    const res = createRes()

    await getMyPriceVisibility({ user: mainAccount } as unknown as Request, res)

    expect(mocks.readUserPriceHidden).toHaveBeenCalledWith('u_main')
    expect(bodyOf(res).data).toEqual({ priceHidden: true, canToggle: true })
  })

  it('未登录 401，经理/管理员 403', async () => {
    const anonymous = createRes()
    await getMyPriceVisibility({ user: undefined } as unknown as Request, anonymous)
    expect(statusOf(anonymous)).toBe(401)

    const manager = createRes()
    await getMyPriceVisibility({ user: { id: 'm1', role: 'manager' } } as unknown as Request, manager)
    expect(statusOf(manager)).toBe(403)
    expect(mocks.readUserPriceHidden).not.toHaveBeenCalled()
  })

  it('历史行为 NULL 时按显示价格返回', async () => {
    mocks.readUserPriceHidden.mockResolvedValue(false)
    const res = createRes()

    await getMyPriceVisibility({ user: mainAccount } as unknown as Request, res)

    expect(bodyOf(res).data?.priceHidden).toBe(false)
  })
})

describe('PUT /users/me/price-visibility', () => {
  it('主账户写入成功并回显新状态', async () => {
    const res = createRes()

    await updateMyPriceVisibility(
      { user: mainAccount, body: { hidden: true } } as unknown as Request,
      res
    )

    expect(mocks.updateUserPriceHidden).toHaveBeenCalledWith('u_main', true)
    expect(bodyOf(res).data).toEqual({ priceHidden: true, canToggle: true })
    expect(bodyOf(res).message).toBe('价格已隐藏')
  })

  it('hidden 非布尔值时拒绝写入', async () => {
    const res = createRes()

    await updateMyPriceVisibility(
      { user: mainAccount, body: { hidden: '1' } } as unknown as Request,
      res
    )

    expect(statusOf(res)).toBe(400)
    expect(mocks.updateUserPriceHidden).not.toHaveBeenCalled()
  })

  it('hidden=false 也按显示价格回显', async () => {
    const res = createRes()

    await updateMyPriceVisibility(
      { user: mainAccount, body: { hidden: false } } as unknown as Request,
      res
    )

    expect(mocks.updateUserPriceHidden).toHaveBeenCalledWith('u_main', false)
    expect(bodyOf(res).message).toBe('价格已显示')
  })
})
