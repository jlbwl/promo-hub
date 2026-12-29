/**
 * 派单变更标签判定：与派单表「更新状态」列同口径，
 * 覆盖四类映射、多状态优先级与「无变化不产出标签」。
 */
import { describe, expect, it } from 'vitest'
import { computeDispatchTagMap, type DispatchTagSnapshotItem } from '../dispatchTags.js'

const item = (id: string, overrides: Partial<DispatchTagSnapshotItem> = {}): DispatchTagSnapshotItem => ({
  id,
  price: 10,
  options: [{ label: '标准单', limit: '10', redirectUrl: 'https://a.example.com' }],
  ...overrides,
})

describe('computeDispatchTagMap - 状态映射', () => {
  it('最新快照有、上一份没有 → 上新', () => {
    const tags = computeDispatchTagMap([item('p1'), item('p2')], [item('p1')])
    expect(tags.get('p2')).toBe('new')
    expect(tags.has('p1')).toBe(false)
  })

  it('价格精确到分：10.00 → 10.01 涨价，10.00 → 9.99 降价', () => {
    const tags = computeDispatchTagMap(
      [item('p1', { price: 10.01 }), item('p2', { price: 9.99 })],
      [item('p1'), item('p2')]
    )
    expect(tags.get('p1')).toBe('price_up')
    expect(tags.get('p2')).toBe('price_down')
  })

  it('单选框组新增、删除、修改任一字段都判定为换文件', () => {
    const base = [item('p1', {
      options: [
        { label: '标准单', limit: '10', redirectUrl: 'https://a.example.com' },
        { label: '加急单', limit: '5', redirectUrl: 'https://b.example.com' },
      ],
    })]

    expect(computeDispatchTagMap([item('p1', {
      options: [
        { label: '标准单', limit: '10', redirectUrl: 'https://a.example.com' },
        { label: '加急单', limit: '5', redirectUrl: 'https://b.example.com' },
        { label: '新选项', limit: '', redirectUrl: '' },
      ],
    })], base).get('p1')).toBe('file')

    expect(computeDispatchTagMap([item('p1', {
      options: [{ label: '标准单', limit: '10', redirectUrl: 'https://a.example.com' }],
    })], base).get('p1')).toBe('file')

    expect(computeDispatchTagMap([item('p1', {
      options: [
        { label: '标准单', limit: '20', redirectUrl: 'https://a.example.com' },
        { label: '加急单', limit: '5', redirectUrl: 'https://b.example.com' },
      ],
    })], base).get('p1')).toBe('file')

    expect(computeDispatchTagMap([item('p1', {
      options: [
        { label: '标准单', limit: '10', redirectUrl: 'https://c.example.com' },
        { label: '加急单', limit: '5', redirectUrl: 'https://b.example.com' },
      ],
    })], base).get('p1')).toBe('file')

    // 小程序码图片换图同样算换文件（做单入口依赖它）
    expect(computeDispatchTagMap([item('p1', {
      options: [{
        label: '标准单',
        limit: '10',
        redirectUrl: 'https://a.example.com',
        scanImageUrl: '/uploads/docqrcodes/docqr_a.png',
      }],
    })], base).get('p1')).toBe('file')
  })

  it('描述等非判定字段不参与：价格与选项组不变时无标签', () => {
    const tags = computeDispatchTagMap([item('p1')], [item('p1')])
    expect(tags.size).toBe(0)
  })

  it('上一份有、最新没有（下架）不产出用户端标签', () => {
    const tags = computeDispatchTagMap([item('p1')], [item('p1'), item('p2')])
    expect(tags.size).toBe(0)
  })
})

describe('computeDispatchTagMap - 多状态优先级', () => {
  it('同时涨价与换文件时只保留「换文件」', () => {
    const tags = computeDispatchTagMap(
      [item('p1', {
        price: 12,
        options: [{ label: '改名单', limit: '10', redirectUrl: 'https://a.example.com' }],
      })],
      [item('p1')]
    )
    expect(tags.get('p1')).toBe('file')
  })

  it('同时降价与换文件时只保留「换文件」', () => {
    const tags = computeDispatchTagMap(
      [item('p1', {
        price: 8,
        options: [{ label: '标准单', limit: '10', redirectUrl: 'https://z.example.com' }],
      })],
      [item('p1')]
    )
    expect(tags.get('p1')).toBe('file')
  })
})

describe('computeDispatchTagMap - 无基线', () => {
  it('首次派单（无上一份快照）不产出任何标签', () => {
    expect(computeDispatchTagMap([item('p1')], []).size).toBe(0)
    expect(computeDispatchTagMap([item('p1')], null).size).toBe(0)
    expect(computeDispatchTagMap([], [item('p1')]).size).toBe(0)
  })
})
