import { describe, it, expect } from 'vitest'
import { parseEnv } from '../env.js'

const baseEnv: Record<string, string | undefined> = {
  NODE_ENV: 'test',
  JWT_SECRET: 'test_jwt_secret_0123456789_0123456789',
}

describe('parseEnv', () => {
  it('生产环境缺少 JWT_SECRET 时直接失败', () => {
    expect(() => parseEnv({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET 未设置/)
  })

  it('开发环境缺少 JWT_SECRET 时使用固定占位密钥并告警', () => {
    const { env, warnings } = parseEnv({ NODE_ENV: 'development' })
    expect(env.jwtSecret).toBe('dev-only-jwt-secret-please-set-JWT_SECRET-in-.env')
    expect(warnings.join('')).toContain('JWT_SECRET 未设置')
  })

  it('JWT_SECRET 长度不足时给出告警但不阻断', () => {
    const { env, warnings } = parseEnv({ ...baseEnv, JWT_SECRET: 'short' })
    expect(env.jwtSecret).toBe('short')
    expect(warnings.join('')).toContain('长度不足')
  })

  it('SESSION_SECRET 作为历史回退来源生效', () => {
    const { env } = parseEnv({
      NODE_ENV: 'production',
      SESSION_SECRET: 'legacy_session_secret_0123456789_012345',
    })
    expect(env.jwtSecret).toBe('legacy_session_secret_0123456789_012345')
  })

  it('PORT 非法时聚合报错', () => {
    expect(() => parseEnv({ ...baseEnv, PORT: '70000' })).toThrow(/PORT 必须是/)
  })

  it('CORS_ORIGIN 拆分并去空白，缺省回退到调试来源', () => {
    const { env } = parseEnv({
      ...baseEnv,
      CORS_ORIGIN: ' https://a.example.com , https://b.example.com ',
    })
    expect(env.corsOrigins).toEqual(['https://a.example.com', 'https://b.example.com'])

    const fallback = parseEnv(baseEnv)
    expect(fallback.env.corsOrigins).toEqual(['http://localhost:5173', 'http://localhost:5174'])
  })

  it('Redis 配置使用默认值并允许覆盖', () => {
    expect(parseEnv(baseEnv).env.redis).toEqual({
      host: 'localhost',
      port: 6379,
      password: undefined,
      db: 0,
    })

    const custom = parseEnv({ ...baseEnv, REDIS_HOST: 'redis', REDIS_PORT: '6380', REDIS_DB: '2' })
    expect(custom.env.redis).toMatchObject({ host: 'redis', port: 6380, db: 2 })
  })

  it('AI 工作台单价扣减默认 2 元，按分存储', () => {
    expect(parseEnv(baseEnv).env.aiWorkbench).toEqual({ priceDeductionCents: 200 })
  })

  it('AI 工作台单价扣减支持两位小数并校验范围', () => {
    expect(
      parseEnv({ ...baseEnv, AI_WORKBENCH_PRICE_DEDUCTION: '2.5' }).env.aiWorkbench.priceDeductionCents
    ).toBe(250)
    expect(
      parseEnv({ ...baseEnv, AI_WORKBENCH_PRICE_DEDUCTION: '0' }).env.aiWorkbench.priceDeductionCents
    ).toBe(0)

    expect(() => parseEnv({ ...baseEnv, AI_WORKBENCH_PRICE_DEDUCTION: '1.234' })).toThrow(
      /AI_WORKBENCH_PRICE_DEDUCTION 必须是最多两位小数/
    )
    expect(() => parseEnv({ ...baseEnv, AI_WORKBENCH_PRICE_DEDUCTION: '-1' })).toThrow(
      /AI_WORKBENCH_PRICE_DEDUCTION 必须是最多两位小数/
    )
    expect(() => parseEnv({ ...baseEnv, AI_WORKBENCH_PRICE_DEDUCTION: '10001' })).toThrow(
      /AI_WORKBENCH_PRICE_DEDUCTION 必须在/
    )
  })
})
