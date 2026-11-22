import { describe, expect, it } from 'vitest'
import { toAbsoluteEmployeeLoginUrl } from '../employeeLoginUrl'

describe('toAbsoluteEmployeeLoginUrl', () => {
  it('补上用户端 base 与员工登录路径', () => {
    const url = toAbsoluteEmployeeLoginUrl('/employee/login?code=abc', 'https://www.jlbtg.cn', '/user/')
    expect(url).toBe('https://www.jlbtg.cn/user/employee/login?code=abc')
    expect(url).toContain('/user/employee/login')
  })

  it('base 缺少尾部斜杠时也能正确拼接', () => {
    const url = toAbsoluteEmployeeLoginUrl('/employee/login?code=abc', 'https://www.jlbtg.cn', '/user')
    expect(url).toBe('https://www.jlbtg.cn/user/employee/login?code=abc')
  })

  it('开发环境 base 为 / 时不重复加前缀', () => {
    const url = toAbsoluteEmployeeLoginUrl('/employee/login?code=abc', 'https://localhost:5173', '/')
    expect(url).toBe('https://localhost:5173/employee/login?code=abc')
  })

  it('已是绝对地址时原样返回', () => {
    const link = 'https://www.jlbtg.cn/user/employee/login?code=abc'
    expect(toAbsoluteEmployeeLoginUrl(link, 'https://other.test', '/user/')).toBe(link)
  })

  it('保留后端已编码的特殊字符，解析后不丢字符', () => {
    const code = 'YpMVHbYLWNcSnO1AGB-oYO_yq4dNAOnd:1'
    const link = `/employee/login?code=${encodeURIComponent(code)}`
    const url = toAbsoluteEmployeeLoginUrl(link, 'https://www.jlbtg.cn', '/user/')

    expect(url).toContain('/user/employee/login?code=')
    expect(url).toContain('%3A')
    expect(new URL(url).searchParams.get('code')).toBe(code)
  })

  it('空链接返回空字符串', () => {
    expect(toAbsoluteEmployeeLoginUrl('', 'https://www.jlbtg.cn', '/user/')).toBe('')
  })
})
