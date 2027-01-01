import { beforeEach, describe, expect, it } from 'vitest'
import {
  PUBLISHER_HIDDEN_PRODUCT_ACTIONS,
  PUBLISHER_LANDING_PATH,
  canPublisherVisit,
  isPublisherProductActionHidden,
  isPublisherSession,
  readManagerAccountType,
} from '../publisherSession'

/**
 * 团队放单前端收口口径：菜单只留产品/佣金/结算，路由兜底同一份白名单。
 * 这里只验证纯函数，渲染侧由 ManagerLayout / LoginView 单测覆盖。
 */

beforeEach(() => {
  localStorage.clear()
})

describe('readManagerAccountType', () => {
  it('快照缺 accountType 或 JSON 非法：一律按普通经理处理', () => {
    expect(readManagerAccountType()).toBe('manager')

    localStorage.setItem('manager_info', '{not-json')
    expect(readManagerAccountType()).toBe('manager')

    localStorage.setItem('manager_info', JSON.stringify({ id: 'm1' }))
    expect(readManagerAccountType()).toBe('manager')
  })

  it('accountType=publisher：识别为团队放单', () => {
    localStorage.setItem('manager_info', JSON.stringify({ id: 'm1', accountType: 'publisher' }))
    expect(readManagerAccountType()).toBe('publisher')
    expect(isPublisherSession()).toBe(true)
  })
})

describe('canPublisherVisit', () => {
  it('放行产品/佣金/结算（含子路由）与消息中心', () => {
    for (const path of [
      '/products',
      '/products/create',
      '/products/p1/edit',
      '/commissions',
      '/settlements',
      '/settlements/b1',
      '/notifications',
    ]) {
      expect(canPublisherVisit(path)).toBe(true)
    }
  })

  it('拦截仪表盘 / AI 工作台 / 个人中心', () => {
    for (const path of ['/dashboard', '/ai-workbench', '/profile']) {
      expect(canPublisherVisit(path)).toBe(false)
    }
  })

  it('默认落地页在产品管理', () => {
    expect(PUBLISHER_LANDING_PATH).toBe('/products')
  })
})

// 防止测试环境残留计时器影响其它用例
describe('模块无副作用', () => {
  it('调用识别函数不写 localStorage', () => {
    isPublisherSession()
    expect(localStorage.getItem('manager_info')).toBeNull()
  })
})

describe('按钮级收口清单', () => {
  it('收口清单固定为「一键下架 + 海报批量添加」，新增按钮必须先改清单', () => {
    expect([...PUBLISHER_HIDDEN_PRODUCT_ACTIONS]).toEqual(['batch-offline-all', 'poster-batch-add'])
  })

  it('团队放单：两个批量入口都不渲染；普通经理：全部保留', () => {
    localStorage.setItem('manager_info', JSON.stringify({ id: 'm1', accountType: 'publisher' }))
    expect(isPublisherProductActionHidden('batch-offline-all')).toBe(true)
    expect(isPublisherProductActionHidden('poster-batch-add')).toBe(true)

    localStorage.setItem('manager_info', JSON.stringify({ id: 'm1' }))
    expect(isPublisherProductActionHidden('batch-offline-all')).toBe(false)
    expect(isPublisherProductActionHidden('poster-batch-add')).toBe(false)
  })
})
