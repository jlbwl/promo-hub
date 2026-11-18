import { describe, expect, it } from 'vitest'
import loginSource from '../LoginView.vue?raw'
import employeeLoginSource from '../EmployeeLoginView.vue?raw'

// 登录页是全屏布局：先保留 100vh 作为旧内核回退，再用 100dvh 跟随可视视口，
// 避免 iOS Safari / 微信地址栏收缩时底部按钮被裁切。
const dvhPair = /min-height:\s*100vh;[\s\S]{0,200}?min-height:\s*100dvh;/

describe('用户端登录页视口高度', () => {
  it('LoginView 同时提供 100vh 回退与 100dvh 兜底', () => {
    expect(loginSource).toMatch(dvhPair)
  })

  it('EmployeeLoginView 同时提供 100vh 回退与 100dvh 兜底', () => {
    expect(employeeLoginSource).toMatch(dvhPair)
  })
})
