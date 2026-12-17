/**
 * 企业微信客服：链接配置与打开方式判定
 * - 链接集中在此维护，环境变量 VITE_CUSTOMER_SERVICE_URL 优先，便于按环境切换客服账号
 * - 微信内可直接跳到企业微信客服会话；其余环境（iOS Safari / Android / 桌面）降级为扫码
 */

/** 企业微信客服接入链接（未配置 VITE_CUSTOMER_SERVICE_URL 时的兜底值） */
export const DEFAULT_CUSTOMER_SERVICE_URL = 'https://work.weixin.qq.com/kfid/kfc88c77b127f98e761'

/** 客服打开通道：wechat=微信内直接跳转；qr=展示二维码 */
export type CustomerServiceChannel = 'wechat' | 'qr'

/** 是否微信内置浏览器 */
export const isWeChatBrowser = (userAgent: string = navigator.userAgent): boolean =>
  /MicroMessenger/i.test(userAgent)

/** 解析客服链接：环境变量优先，避免链接散落在页面里 */
export const getCustomerServiceUrl = (): string =>
  import.meta.env.VITE_CUSTOMER_SERVICE_URL || DEFAULT_CUSTOMER_SERVICE_URL

/** 按运行环境选择打开方式 */
export const resolveCustomerServiceChannel = (
  userAgent: string = navigator.userAgent
): CustomerServiceChannel => (isWeChatBrowser(userAgent) ? 'wechat' : 'qr')

/** 跳到企业微信客服会话（微信内可直接唤起） */
export const jumpToCustomerService = (url: string = getCustomerServiceUrl()): void => {
  window.location.href = url
}
