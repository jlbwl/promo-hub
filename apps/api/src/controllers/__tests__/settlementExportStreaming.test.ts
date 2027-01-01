import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

const serviceMocks = vi.hoisted(() => ({
  exportItemsCsv: vi.fn(),
  exportCsv: vi.fn(),
}))

vi.mock('../../services/SettlementService.js', () => ({
  settlementService: { exportItemsCsv: serviceMocks.exportItemsCsv },
}))

vi.mock('../../services/PlatformReceiptService.js', () => ({
  platformReceiptService: { exportCsv: serviceMocks.exportCsv },
}))

vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), logError: vi.fn() },
}))

import { exportSettlementItems } from '../settlement.controller.js'
import { exportPlatformReceiptsCsv } from '../platformReceipt.controller.js'

const makeReq = (): Request =>
  ({
    query: {},
    params: {},
    user: { id: 'a1', role: 'admin', nickname: '管理员A' },
  }) as unknown as Request

/** 极简响应替身：记录写出的分块，并按写入推进 headersSent */
const makeRes = (backpressure = false) => {
  const emitter = new EventEmitter()
  const chunks: string[] = []
  const headers: Record<string, string> = {}
  const json = vi.fn()
  const end = vi.fn()
  let headersSent = false
  const write = vi.fn((chunk: string) => {
    headersSent = true
    chunks.push(chunk)
    return !backpressure
  })
  const res = {
    destroyed: false,
    writableEnded: false,
    get headersSent() {
      return headersSent
    },
    setHeader: (key: string, value: string) => {
      headers[key] = value
    },
    write,
    once: emitter.once.bind(emitter),
    off: emitter.off.bind(emitter),
    end,
    status: vi.fn(() => res),
    json,
  } as unknown as Response
  const close = (): void => {
    res.destroyed = true
    emitter.emit('close')
  }
  return { res, chunks, headers, json, end, write, close }
}

async function* csvChunks(): AsyncIterable<string> {
  yield '﻿"批次号"\r\n'
  yield '"ST1","o1"\r\n'
}

describe('结算明细导出（流式写出）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('服务层返回分块时逐块写出并正常结束响应', async () => {
    serviceMocks.exportItemsCsv.mockResolvedValue(csvChunks())
    const { res, chunks, headers, json, end } = makeRes()

    await exportSettlementItems(makeReq(), res)

    expect(chunks).toHaveLength(2)
    expect(headers['Content-Type']).toBe('text/csv; charset=utf-8')
    expect(headers['Content-Disposition']).toBe('attachment; filename="settlement-items.csv"')
    expect(end).toHaveBeenCalledTimes(1)
    expect(json).not.toHaveBeenCalled()
  })

  it('尚未写响应体就失败时按 JSON 错误返回', async () => {
    serviceMocks.exportItemsCsv.mockRejectedValue(new Error('boom'))
    const { res, chunks, json } = makeRes()

    await exportSettlementItems(makeReq(), res)

    expect(chunks).toHaveLength(0)
    expect(json).toHaveBeenCalledTimes(1)
  })

  it('已开始写响应体后读取失败时追加显式中断标记', async () => {
    async function* brokenChunks(): AsyncIterable<string> {
      yield '﻿"批次号"\r\n'
      throw new Error('db down')
    }
    serviceMocks.exportItemsCsv.mockResolvedValue(brokenChunks())
    const { res, chunks, json, end } = makeRes()

    await exportSettlementItems(makeReq(), res)

    expect(json).not.toHaveBeenCalled()
    expect(chunks[chunks.length - 1]).toContain('#导出中断，数据不完整')
    expect(end).toHaveBeenCalledTimes(1)
  })

  it('背压等待时客户端关闭 -> 收尾生成器并停止读取后续分块', async () => {
    let yielded = 0
    let finalized = false
    async function* abortableChunks(): AsyncIterable<string> {
      try {
        yielded += 1
        yield 'first'
        yielded += 1
        yield 'second'
      } finally {
        finalized = true
      }
    }
    serviceMocks.exportItemsCsv.mockResolvedValue(abortableChunks())
    const { res, chunks, json, end, write, close } = makeRes(true)

    const pending = exportSettlementItems(makeReq(), res)
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1))
    close()
    await pending

    expect(yielded).toBe(1)
    expect(finalized).toBe(true)
    expect(chunks).toEqual(['first'])
    expect(end).toHaveBeenCalledTimes(1)
    expect(json).not.toHaveBeenCalled()
  })
})

describe('应收列表导出（流式写出）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('逐块写出并带 CSV 头，文件名含北京日期', async () => {
    serviceMocks.exportCsv.mockResolvedValue(csvChunks())
    const { res, chunks, headers, end } = makeRes()

    await exportPlatformReceiptsCsv(makeReq(), res)

    expect(chunks).toHaveLength(2)
    expect(headers['Content-Type']).toBe('text/csv; charset=utf-8')
    expect(headers['Content-Disposition']).toMatch(/^attachment; filename="platform-receipts-.+\.csv"$/)
    expect(end).toHaveBeenCalledTimes(1)
  })
})
