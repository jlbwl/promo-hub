import { randomInt } from 'node:crypto'

// 去掉 0/O/1/I 等易混字符，便于口头传播与手工输入
export const INVITE_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
export const INVITE_CODE_LENGTH = 8

const INVITE_CODE_PATTERN = /^[2-9A-HJ-NP-Z]{6,12}$/

export const normalizeInviteCode = (raw?: string | null): string => {
  if (!raw) return ''
  return String(raw)
    .trim()
    .toUpperCase()
    .replace(/[\s-]/g, '')
}

export const isValidInviteCode = (code: string): boolean =>
  INVITE_CODE_PATTERN.test(normalizeInviteCode(code))

export const generateInviteCode = (length: number = INVITE_CODE_LENGTH): string => {
  if (!Number.isInteger(length) || length < 6 || length > 12) {
    throw new RangeError('邀请码长度必须在 6 到 12 之间')
  }
  let code = ''
  for (let i = 0; i < length; i += 1) {
    code += INVITE_CODE_ALPHABET[randomInt(INVITE_CODE_ALPHABET.length)]
  }
  return code
}