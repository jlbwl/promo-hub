import { computed, ref } from 'vue'
import { get, put } from '@promo/shared/utils/request'
import { logger } from '@promo/shared/utils/logger'
import { getErrorMessage } from '@promo/shared/utils/errors'
import type { PriceVisibility } from '@promo/shared/types'

/**
 * 「隐藏价格」偏好：按账号持久化在服务端（users.priceHidden），客户端只持有本次会话的视图。
 *
 * - 团队主账户可切换；员工子账户实时继承所属主账户的值，服务端返回 canToggle=false，
 *   员工端不渲染开关，只能被动继承。
 * - 跨设备一致：偏好不再写 localStorage，因此不存在「A 设备隐藏、B 设备仍显示」，
 *   也不存在共享设备上把隐藏状态带给下一个账号的问题（退出登录即无残留）。
 * - 状态机 pending → shown | hidden：pending（未取到服务端值）期间一律遮挡，fail-closed，
 *   避免先闪出真实价格再遮掉。取到值后同一会话内不再重复请求。
 * - 访客不走这里：访客由服务端脱敏（priceMasked），文案是「登录后查看」。
 * - 佣金页不跟随（只影响产品价格的展示，不影响收益金额）。
 */
export type PriceVisibilityState = 'pending' | 'shown' | 'hidden'

const state = ref<PriceVisibilityState>('pending')
const canToggle = ref(false)

/** 并发去重：同一次启动里多个页面同时挂载只发一次请求 */
let inflight: Promise<void> | null = null
/** 已成功取到偏好时对应的归属主账户标识 */
let loadedOwner = ''
/**
 * 身份代次：退出登录/切换账号时递增。
 * 让登出前已经发出的偏好请求作废，避免它的响应把上一个账号的可见性写回新会话。
 */
let generation = 0

const isLoggedIn = (): boolean =>
  !!localStorage.getItem('user_token') || !!localStorage.getItem('employee_token')

/**
 * 偏好归属的主账户标识，用作身份指纹。
 * 主账户登录缓存本人、员工登录缓存所属主账户，两端都写在 user_info.id，
 * 因此同一文档内不刷新切换账号时指纹变化，旧账号的可见性不会被沿用。
 */
const ownerKey = (): string => {
  try {
    const raw = localStorage.getItem('user_info')
    if (!raw) return ''
    const parsed = JSON.parse(raw) as { id?: unknown }
    return typeof parsed.id === 'string' ? parsed.id : ''
  } catch {
    return ''
  }
}

const applyPayload = (payload: PriceVisibility | undefined | null) => {
  if (!payload || typeof payload.priceHidden !== 'boolean') return
  state.value = payload.priceHidden ? 'hidden' : 'shown'
  canToggle.value = payload.canToggle === true
  loadedOwner = ownerKey()
}

/**
 * 拉取当前身份的偏好。
 * 同一归属主账户已确定值后重复调用直接跳过（force 可强制刷新）；访客不发请求。
 * 失败保持 pending（继续遮挡）并放开下一次重试，避免一次网络抖动把价格暴露出来。
 */
export const loadPriceVisibility = (options: { force?: boolean } = {}): Promise<void> => {
  if (!isLoggedIn()) return Promise.resolve()
  const owner = ownerKey()
  if (!options.force && state.value !== 'pending' && loadedOwner === owner) return Promise.resolve()
  if (inflight) return inflight

  const gen = generation
  inflight = get<PriceVisibility>('/users/me/price-visibility')
    .then((res) => {
      // 响应期间发生过退出登录/切换账号 → 丢弃，不得写回新会话
      if (gen !== generation) return
      applyPayload(res.data)
    })
    .catch((error: unknown) => {
      logger.warn('[价格可见性] 偏好读取失败，按隐藏处理', { error: getErrorMessage(error) })
    })
    .finally(() => {
      inflight = null
    })
  return inflight
}

/**
 * 切换偏好：以服务端回显为准，成功后才改本地状态。
 * 返回是否成功，调用方据此提示；失败时状态保持不变（不出现「按钮说已隐藏但价格还在」）。
 */
export const setPriceHidden = async (hidden: boolean): Promise<boolean> => {
  try {
    const res = await put<PriceVisibility>('/users/me/price-visibility', { hidden })
    applyPayload(res.data)
    return res.data?.priceHidden === hidden
  } catch (error: unknown) {
    logger.warn('[价格可见性] 偏好保存失败', { error: getErrorMessage(error) })
    return false
  }
}

/**
 * 退出登录 / 切换账号时收敛：回到 pending，设备上不保留上一个账号的偏好。
 */
export const resetPriceVisibility = () => {
  generation += 1
  state.value = 'pending'
  canToggle.value = false
  inflight = null
  loadedOwner = ''
}

/**
 * 组件内读取价格可见性（大厅、详情、收藏共用同一份模块级状态）。
 */
export const usePriceVisibility = () => ({
  /** 是否需要遮挡价格：pending 与 hidden 都遮挡 */
  priceHidden: computed(() => state.value !== 'shown'),
  /**
   * 当前身份是否允许切换（仅团队主账户）。
   * 取到服务端值之前恒为 false，因此员工端与未确定期间都不会闪出开关。
   */
  canToggle,
  setHidden: setPriceHidden,
  load: loadPriceVisibility,
})
