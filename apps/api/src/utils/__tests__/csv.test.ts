import { EventEmitter } from 'node:events'
import type { Writable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { writeCsvChunk } from '../csv.js'

function makeBackpressureTarget() {
  const emitter = new EventEmitter()
  const target = Object.assign(emitter, {
    write: vi.fn(() => false),
    destroyed: false,
    writableEnded: false,
  })
  return target
}

function asWritable(target: EventEmitter): Writable {
  return target as unknown as Writable
}

describe('writeCsvChunk 背压与中断', () => {
  it('缓冲已满时等待 drain，完成后清理全部监听器', async () => {
    const target = makeBackpressureTarget()
    const pending = writeCsvChunk(asWritable(target), 'chunk')

    target.emit('drain')

    await expect(pending).resolves.toBeUndefined()
    expect(target.listenerCount('drain')).toBe(0)
    expect(target.listenerCount('error')).toBe(0)
    expect(target.listenerCount('close')).toBe(0)
  })

  it('等待 drain 时流报错则 reject，并清理全部监听器', async () => {
    const target = makeBackpressureTarget()
    const failure = new Error('write failed')
    const pending = writeCsvChunk(asWritable(target), 'chunk')
    const assertion = expect(pending).rejects.toBe(failure)

    target.emit('error', failure)

    await assertion
    expect(target.listenerCount('drain')).toBe(0)
    expect(target.listenerCount('error')).toBe(0)
    expect(target.listenerCount('close')).toBe(0)
  })

  it('等待 drain 时客户端关闭则 reject，不再悬置', async () => {
    const target = makeBackpressureTarget()
    const pending = writeCsvChunk(asWritable(target), 'chunk')
    const assertion = expect(pending).rejects.toThrow('CSV 输出流已关闭')

    target.destroyed = true
    target.emit('close')

    await assertion
    expect(target.listenerCount('drain')).toBe(0)
    expect(target.listenerCount('error')).toBe(0)
    expect(target.listenerCount('close')).toBe(0)
  })

  it('流已经关闭时不继续写入', async () => {
    const target = makeBackpressureTarget()
    target.destroyed = true

    await expect(writeCsvChunk(asWritable(target), 'chunk')).rejects.toThrow('CSV 输出流已关闭')
    expect(target.write).not.toHaveBeenCalled()
  })
})
