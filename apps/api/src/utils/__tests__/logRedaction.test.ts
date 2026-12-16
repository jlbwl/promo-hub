import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { logRequest } from '../logger.js'
import { redactIp, redactMeta, redactString } from '../logRedaction.js'

const readSource = (relativePath: string): string =>
  readFileSync(resolve(process.cwd(), 'apps/api/src', relativePath), 'utf8')

describe('日志敏感字段脱敏', () => {
  let infoSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
  })

  afterEach(() => {
    infoSpy.mockRestore()
  })

  it('请求日志中 query 的验证码/令牌/密码参数被脱敏', () => {
    logRequest(
      'DELETE',
      '/api/users/u_1?smsCode=123456&code=654321&token=abc123&password=pwd888&secret=shh999',
      '10.0.0.1',
      'admin_1'
    )

    const output = infoSpy.mock.calls.flat().join(' ')
    expect(output).not.toContain('123456')
    expect(output).not.toContain('654321')
    expect(output).not.toContain('abc123')
    expect(output).not.toContain('pwd888')
    expect(output).not.toContain('shh999')
    expect(output).toContain('smsCode=***')
  })

  it('非敏感 query 参数保持原样，便于排查问题', () => {
    logRequest('GET', '/api/users?page=2&keyword=abc', '10.0.0.1', 'admin_1')

    const output = infoSpy.mock.calls.flat().join(' ')
    expect(output).toContain('page=2')
    expect(output).toContain('keyword=abc')
  })

  it('源级守卫：日志点不得直接打印完整手机号（必须走 maskPhone）', () => {
    const files = [
      'controllers/user-sms.controller.ts',
      'controllers/admin.controller.ts',
      'controllers/manager.controller.ts',
      'controllers/user-login.controller.ts',
      'controllers/user-register.controller.ts',
      'services/UserService.ts',
    ]

    const offenders: string[] = []
    for (const file of files) {
      readSource(file)
        .split('\n')
        .forEach((line, index) => {
          if (!/logger\.(debug|info|warn|error)\(/.test(line)) return
          if (!/\bphone\b/.test(line)) return
          if (/maskPhone\(/.test(line)) return
          offenders.push(`${file}:${index + 1} ${line.trim()}`)
        })
    }

    expect(offenders).toEqual([])
  })

  it('源级守卫：验证码不得出现在 URL query 中', () => {
    const files = ['controllers/user-admin.controller.ts', 'controllers/manager.controller.ts']

    const offenders = files.filter(file => /req\.query\.smsCode|query\.smsCode/.test(readSource(file)))
    expect(offenders).toEqual([])
  })
})

/**
 * internal 链路会把手机号、回访密文、HMAC 签名、nonce、验证码带进日志上下文，
 * 这些一旦进采集系统就收不回来（不可逆），因此 meta 级脱敏单独覆盖 9 类。
 */
describe('日志元数据脱敏（redactMeta 9 类）', () => {
  it('1 手机号 → 掩码', () => {
    expect(redactString('联系电话 13800138000 已收到')).toBe('联系电话 138****8000 已收到')
  })

  it('2 回访密文 v1: → v1:***', () => {
    expect(redactString('phoneEnc=v1:AbCdEf0123456789+/=')).toBe('phoneEnc=v1:***')
  })

  it('3 64 位哈希 → 前 8 位', () => {
    expect(redactString('a'.repeat(64))).toBe('aaaaaaaa…')
  })

  it('4/5 签名与 nonce 键 → 截断', () => {
    const out = redactMeta({ signature: 'f'.repeat(64), nonce: 'abcdef123456' })!
    expect(out.signature).toBe('ffffff…')
    expect(out.nonce).toBe('abcdef…')
  })

  it('6 验证码键 → 全掩码', () => {
    const out = redactMeta({ code: '123456', smsCode: '654321' })!
    expect(out.code).toBe('***')
    expect(out.smsCode).toBe('***')
  })

  it('7 rawBody / body → 掩码，Buffer 只留长度', () => {
    const out = redactMeta({ rawBody: '{"phone":"13800138000"}', body: Buffer.from('secret') })!
    expect(out.rawBody).toBe('***')
    expect(out.body).toBe('<buffer 6 bytes>')
  })

  it('8 token/password/secret → 掩码', () => {
    const out = redactMeta({ token: 'abc', password: 'p', jwtSecret: 's', authorization: 'Bearer x' })!
    expect(out.token).toBe('***')
    expect(out.password).toBe('***')
    expect(out.jwtSecret).toBe('***')
    expect(out.authorization).toBe('***')
  })

  it('9 IP 只保留前三段', () => {
    expect(redactIp('来自 203.0.113.42 的请求')).toBe('来自 203.0.113.*** 的请求')
  })

  it('嵌套结构递归脱敏，超长字符串截断', () => {
    const out = redactMeta({
      ctx: { phone: '13800138000', phoneHash: 'b'.repeat(64) },
      long: 'x'.repeat(600),
      list: ['13800138000'],
    })!
    expect((out.ctx as Record<string, unknown>).phone).toBe('138****8000')
    expect(String((out.ctx as Record<string, unknown>).phoneHash)).toBe('bbbbbbbb…')
    expect(String(out.long)).toContain('redacted')
    expect((out.list as string[])[0]).toBe('138****8000')
  })
})
