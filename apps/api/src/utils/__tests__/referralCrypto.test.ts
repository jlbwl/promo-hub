import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  assertBankCard,
  assertIdCard,
  assertRealName,
  decryptBankCard,
  decryptIdCard,
  decryptPayoutAccount,
  decryptRealName,
  encryptBankCard,
  encryptIdCard,
  encryptPayoutAccount,
  encryptRealName,
  fingerprintBankCard,
  hashIdCard,
  isValidBankCard,
  isValidIdCard,
  isValidRealName,
  maskAlipayAccount,
  maskBankCard,
  maskIdCard,
  maskRealName,
  normalizeBankCard,
  normalizeIdCard,
  normalizeRealName,
} from '../referralCrypto.js'

const VALID_ID_CARD = '11010519491231002X'
const VALID_BANK_CARD = '6222020200112345678'

let envBackup: Record<string, string | undefined>

beforeEach(() => {
  envBackup = {
    REFERRAL_ENC_KEY: process.env.REFERRAL_ENC_KEY,
    REFERRAL_HMAC_KEY: process.env.REFERRAL_HMAC_KEY,
    NODE_ENV: process.env.NODE_ENV,
  }
  process.env.REFERRAL_ENC_KEY = 'test-enc-key'
  process.env.REFERRAL_HMAC_KEY = 'test-hmac-key'
})

afterEach(() => {
  for (const [key, value] of Object.entries(envBackup)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

describe('归一化与校验', () => {
  it('姓名去空白，身份证去空白并转大写，银行卡去空格和横线', () => {
    expect(normalizeRealName(' 张 三 ')).toBe('张三')
    expect(normalizeIdCard(` ${VALID_ID_CARD.toLowerCase()} `)).toBe(VALID_ID_CARD)
    expect(normalizeBankCard('6222 0202 0011-2345 678')).toBe('6222020200112345678')
  })

  it('身份证校验生日合法性与校验位', () => {
    expect(isValidIdCard(VALID_ID_CARD)).toBe(true)
    expect(isValidIdCard('110105194912310021')).toBe(false)
    expect(isValidIdCard('11010519490231002X')).toBe(false)
    expect(isValidIdCard('11010519491231002')).toBe(false)
  })

  it('姓名与银行卡格式校验', () => {
    expect(isValidRealName('张三')).toBe(true)
    expect(isValidRealName('张')).toBe(false)
    expect(isValidRealName('张三123')).toBe(false)
    expect(isValidBankCard(VALID_BANK_CARD)).toBe(true)
    expect(isValidBankCard('12345678901')).toBe(false)
    expect(isValidBankCard('62220202001123456789012')).toBe(false)
  })

  it('assert 系列抛出面向用户的提示', () => {
    expect(() => assertRealName('张')).toThrow('请输入正确的真实姓名')
    expect(() => assertIdCard('110105194912310021')).toThrow('请输入正确的身份证号')
    expect(() => assertBankCard('abc')).toThrow('请输入正确的银行卡号')
    expect(assertRealName(' 李 四 ')).toBe('李四')
    expect(assertIdCard(VALID_ID_CARD.toLowerCase())).toBe(VALID_ID_CARD)
  })
})

describe('掩码', () => {
  it('姓名保留首字，身份证保留前 6 后 4，银行卡保留前 4 后 4', () => {
    expect(maskRealName('张三')).toBe('张*')
    expect(maskRealName('欧阳锋')).toBe('欧**')
    expect(maskIdCard(VALID_ID_CARD)).toBe('110105********002X')
    expect(maskBankCard(VALID_BANK_CARD)).toBe('6222 **** 5678')
  })

  it('空值与过短输入不生成可推断的掩码', () => {
    expect(maskRealName('')).toBe('')
    expect(maskIdCard('123')).toBe('')
    expect(maskBankCard('1234')).toBe('')
  })

  it('支付宝账号按手机号/邮箱分别掩码', () => {
    expect(maskAlipayAccount('15903634400')).toBe('159****4400')
    expect(maskAlipayAccount('zhangsan@example.com')).toBe('zh***@example.com')
    expect(maskAlipayAccount('a@example.com')).toBe('a***@example.com')
    expect(maskAlipayAccount('')).toBe('')
  })
})

describe('加密与摘要', () => {
  it('加解密可往返，且密文带版本前缀、不同次加密结果不同', () => {
    const first = encryptRealName('张三')
    const second = encryptRealName('张三')

    expect(first).toMatch(/^v1:/)
    expect(first).not.toBe(second)
    expect(decryptRealName(first)).toBe('张三')
    expect(decryptIdCard(encryptIdCard(VALID_ID_CARD))).toBe(VALID_ID_CARD)
    expect(decryptBankCard(encryptBankCard(VALID_BANK_CARD))).toBe(VALID_BANK_CARD)
    expect(decryptPayoutAccount(encryptPayoutAccount('15903634400'))).toBe('15903634400')
  })

  it('密文被篡改时解密失败而不是返回脏数据', () => {
    const encrypted = encryptIdCard(VALID_ID_CARD)
    const tampered = `${encrypted.slice(0, -4)}AAAA`

    expect(() => decryptIdCard(tampered)).toThrow('实名信息解密失败')
    expect(() => decryptIdCard('v2:whatever')).toThrow('实名信息解密失败')
  })

  it('身份证摘要与银行卡指纹域隔离且稳定', () => {
    const idHash = hashIdCard(VALID_ID_CARD)
    const bankPrint = fingerprintBankCard(VALID_BANK_CARD)

    expect(idHash).toBe(hashIdCard(VALID_ID_CARD))
    expect(bankPrint).toBe(fingerprintBankCard(VALID_BANK_CARD))
    expect(idHash).not.toBe(bankPrint)
    expect(hashIdCard(VALID_BANK_CARD)).not.toBe(bankPrint)
    expect(idHash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('换 HMAC 密钥后同一证件摘要随之变化', async () => {
    const before = hashIdCard(VALID_ID_CARD)
    process.env.REFERRAL_HMAC_KEY = 'another-hmac-key'
    const { hashIdCard: hashWithNewConfig } = await import('../referralCrypto.js')

    expect(hashWithNewConfig(VALID_ID_CARD)).not.toBe(before)
  })

  it('生产环境缺少密钥时加密直接失败', () => {
    process.env.NODE_ENV = 'production'
    delete process.env.REFERRAL_ENC_KEY

    expect(() => encryptRealName('张三')).toThrow('REFERRAL_ENC_KEY')
  })
})