import { computed, ref } from 'vue'
import { get, put } from '@promo/shared/utils/request'
import { logger } from '@promo/shared/utils/logger'
import { getErrorMessage } from '@promo/shared/utils/errors'
import type { PriceVisibility } from '@promo/shared/types'

/**
 * 「隐藏价格 / 隐藏预付」偏好：按账号持久化在服务端（users.priceHidden / users.prepayHidden），
 * 客户端只持有本次会话的视图。
 *
 * - 跨设备一致：偏好不再写 localStorage，因此不存在「A 设备隐藏、B 设备仍显示」，
 *   也不存在共享设备上把隐藏状态带给下一个账号的问题（退出登录即无残留）。
 * - 两个开关各自独立：同一份响应里下发，写入时只提交本次切换的字段，互不影响。
 * - 价格状态机 pending → shown | hidden：pending（未取到服务端值）期间一律遮挡，fail-closed，
 *   避免先闪出真实价格再遮掉。取到值后同一会话内不再重复请求。
 * - 预付只有「隐藏 / 显示」两种呈现，默认显示；pending 与读取失败都保持显示，
 *   不让网络抖动把大厅卡片上的预付比例藏起来。
 * - 访客不走这里：访客由服务端脱敏（priceMasked），文案是「登录后查看」。
 * - 佣金页不跟随（只影响产品价格的展示，不影响收益金额）。
 */
export type PriceVisibilityState = 'pending' | 'shown' | 'hidden'

const state = ref<PriceVisibilityState>('pending')
const canToggle = ref(false)
/** 大厅卡片是否隐藏预付比例：与价格偏好同一次请求下发，默认显示 */
const prepayHidden = ref(false)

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
  !!localStorage.getItem('user_token')

/**
 * 偏好归属的用户标识，用作身份指纹。
 * 同一文档内不刷新切换账号时指纹变化，旧账号的可见性不会被沿用。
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
  // 只有明确返回 true 才隐藏；未设置（NULL）与异常值一律按显示处理
  prepayHidden.value = payload.prepayHidden === true
  canToggle.value = payload.canToggle === true
  loadedOwner = ownerKey()
}

/**
 * 拉取当前身份的偏好。
 * 同一归属主账户已确定值后重复调用直接跳过（force 可强制刷新）；访客不发请求。
 * 失败保持 pending（价格继续遮挡、预付保持显示）并放开下一次重试，
 * 避免一次网络抖动把价格暴露出来，也不会把预付比例凭空藏起。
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
 * 切换「隐藏预付」：与价格开关同一接口，只提交 prepayHidden 字段，
 * 因此不会改动服务端的 priceHidden（反之亦然）。
 * 返回是否成功，调用方据此提示；失败时状态保持不变。
 */
export const setPrepayHidden = async (hidden: boolean): Promise<boolean> => {
  try {
    const res = await put<PriceVisibility>('/users/me/price-visibility', { prepayHidden: hidden })
    applyPayload(res.data)
    return res.data?.prepayHidden === hidden
  } catch (error: unknown) {
    logger.warn('[价格可见性] 预付偏好保存失败', { error: getErrorMessage(error) })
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
  prepayHidden.value = false
  inflight = null
  loadedOwner = ''
}

/**
 * 组件内读取大厅展示偏好（大厅、详情、收藏共用同一份模块级状态）。
 */
export const usePriceVisibility = () => ({
  /** 是否需要遮挡价格：pending 与 hidden 都遮挡 */
  priceHidden: computed(() => state.value !== 'shown'),
  /** 大厅卡片是否需要隐藏预付比例 */
  prepayHidden,
  /**
   * 当前身份是否允许切换。
   * 取到服务端值之前恒为 false，因此未确定期间不会闪出开关。
   */
  canToggle,
  setHidden: setPriceHidden,
  setPrepayHidden,
  load: loadPriceVisibility,
})
