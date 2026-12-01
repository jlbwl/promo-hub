/**
 * 手机号脱敏统一走 @promo/shared，避免 API 侧与三端出现多套语义。
 *
 * 该文件保留为兼容入口：历史代码仍从 '../utils/phone.js' 引入，
 * 实际实现与共享包完全一致（空值 '--'、短号 '***'、其余前 3 后 4）。
 */
export { maskPhone } from '@promo/shared'
