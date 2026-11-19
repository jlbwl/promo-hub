import type { Router } from 'vue-router'

/**
 * 经理端会话彻底失效时的引导。
 *
 * 走 router.replace 而不是 window.location：不整页刷新，保留 SPA 运行态与登录后的回跳语义。
 * redirect 使用 router 内部路径（不含 /manager 基路径），避免登录页二次拼接基路径。
 * expired=1 让登录页能显示会话过期提示（LoginView 读取该参数）。
 */
export function redirectToLoginOnSessionExpired(router: Router): void {
  const current = router.currentRoute.value
  if (current.path === '/login') return
  router.replace({
    path: '/login',
    query: { redirect: current.fullPath, expired: '1' },
  })
}
