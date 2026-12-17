/**
 * 大厅展示偏好接口：价格与预付两个开关按账号存服务端，本人读写、互不影响
 *
 * 关注点：仅用户本人可读写、hidden / prepayHidden 参数校验、两个开关独立写入。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

const mocks = vi.hoisted(() => ({
  readUserPriceHidden: vi.fn(),
  updateUserPriceHidden: vi.fn(),
  readUserPrepayHidden: vi.fn(),
  updateUserPrepayHidden: vi.fn(),
}))

vi.mock('../../data/index.js', () => ({
  readUserPriceHidden: mocks.readUserPriceHidden,
  updateUserPriceHidden: mocks.updateUserPriceHidden,
  readUserPrepayHidden: mocks.readUserPrepayHidden,
  updateUserPrepayHidden: mocks.updateUserPrepayHidden,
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
    data?: { priceHidden?: boolean; prepayHidden?: boolean; canToggle?: boolean }
  }

const statusOf = (res: Response) =>
  (res.status as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as number | undefined

const mainAccount = { id: 'u_main', role: 'user' }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.readUserPriceHidden.mockResolvedValue(false)
  mocks.updateUserPriceHidden.mockResolvedValue(undefined)
  mocks.readUserPrepayHidden.mockResolvedValue(false)
  mocks.updateUserPrepayHidden.mockResolvedValue(undefined)
})

describe('GET /users/me/price-visibility', () => {
  it('主账户读本人偏好，并允许切换', async () => {
    mocks.readUserPriceHidden.mockResolvedValue(true)
    mocks.readUserPrepayHidden.mockResolvedValue(true)
    const res = createRes()

    await getMyPriceVisibility({ user: mainAccount } as unknown as Request, res)

    expect(mocks.readUserPriceHidden).toHaveBeenCalledWith('u_main')
    expect(mocks.readUserPrepayHidden).toHaveBeenCalledWith('u_main')
    expect(bodyOf(res).data).toEqual({ priceHidden: true, prepayHidden: true, canToggle: true })
  })

  it('未登录 401，经理/管理员 403', async () => {
    const anonymous = createRes()
    await getMyPriceVisibility({ user: undefined } as unknown as Request, anonymous)
    expect(statusOf(anonymous)).toBe(401)

    const manager = createRes()
    await getMyPriceVisibility({ user: { id: 'm1', role: 'manager' } } as unknown as Request, manager)
    expect(statusOf(manager)).toBe(403)
    expect(mocks.readUserPriceHidden).not.toHaveBeenCalled()
    expect(mocks.readUserPrepayHidden).not.toHaveBeenCalled()
  })

  it('历史行为 NULL 时按显示价格、显示预付返回', async () => {
    mocks.readUserPriceHidden.mockResolvedValue(false)
    mocks.readUserPrepayHidden.mockResolvedValue(false)
    const res = createRes()

    await getMyPriceVisibility({ user: mainAccount } as unknown as Request, res)

    expect(bodyOf(res).data?.priceHidden).toBe(false)
    expect(bodyOf(res).data?.prepayHidden).toBe(false)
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
    // 只提交价格字段时不得顺带改写预付偏好
    expect(mocks.updateUserPrepayHidden).not.toHaveBeenCalled()
    expect(bodyOf(res).data).toEqual({ priceHidden: true, prepayHidden: false, canToggle: true })
    expect(bodyOf(res).message).toBe('价格已隐藏')
  })

  it('只提交 prepayHidden 时只改写预付偏好，价格按服务端现值回显', async () => {
    mocks.readUserPriceHidden.mockResolvedValue(true)
    const res = createRes()

    await updateMyPriceVisibility(
      { user: mainAccount, body: { prepayHidden: true } } as unknown as Request,
      res
    )

    expect(mocks.updateUserPrepayHidden).toHaveBeenCalledWith('u_main', true)
    expect(mocks.updateUserPriceHidden).not.toHaveBeenCalled()
    expect(bodyOf(res).data).toEqual({ priceHidden: true, prepayHidden: true, canToggle: true })
    expect(bodyOf(res).message).toBe('预付已隐藏')
  })

  it('hidden 非布尔值时拒绝写入', async () => {
    const res = createRes()

    await updateMyPriceVisibility(
      { user: mainAccount, body: { hidden: '1' } } as unknown as Request,
      res
    )

    expect(statusOf(res)).toBe(400)
    expect(mocks.updateUserPriceHidden).not.toHaveBeenCalled()
    expect(mocks.updateUserPrepayHidden).not.toHaveBeenCalled()
  })

  it('prepayHidden 非布尔值时拒绝写入，且不误改价格偏好', async () => {
    const res = createRes()

    await updateMyPriceVisibility(
      { user: mainAccount, body: { prepayHidden: '1' } } as unknown as Request,
      res
    )

    expect(statusOf(res)).toBe(400)
    expect(mocks.updateUserPriceHidden).not.toHaveBeenCalled()
    expect(mocks.updateUserPrepayHidden).not.toHaveBeenCalled()
  })

  it('两个字段都不传时拒绝写入', async () => {
    const res = createRes()

    await updateMyPriceVisibility(
      { user: mainAccount, body: {} } as unknown as Request,
      res
    )

    expect(statusOf(res)).toBe(400)
    expect(mocks.updateUserPriceHidden).not.toHaveBeenCalled()
    expect(mocks.updateUserPrepayHidden).not.toHaveBeenCalled()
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

  it('prepayHidden=false 回显为显示预付', async () => {
    const res = createRes()

    await updateMyPriceVisibility(
      { user: mainAccount, body: { prepayHidden: false } } as unknown as Request,
      res
    )

    expect(mocks.updateUserPrepayHidden).toHaveBeenCalledWith('u_main', false)
    expect(bodyOf(res).message).toBe('预付已显示')
  })

  it('经理/管理员 403，不写任何偏好', async () => {
    const res = createRes()

    await updateMyPriceVisibility(
      { user: { id: 'm1', role: 'manager' }, body: { prepayHidden: true } } as unknown as Request,
      res
    )

    expect(statusOf(res)).toBe(403)
    expect(mocks.updateUserPriceHidden).not.toHaveBeenCalled()
    expect(mocks.updateUserPrepayHidden).not.toHaveBeenCalled()
  })
})
