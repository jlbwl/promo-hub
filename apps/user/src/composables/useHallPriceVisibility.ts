import { computed, ref } from 'vue'
import { useLocalStorage } from './useLocalStorage'

/**
 * 产品大厅「隐藏价格」的设备级本地偏好。
 * - 只影响产品大厅列表（含分类/搜索结果），不跟随详情、收藏、佣金页
 * - 访客由服务端脱敏，不使用该偏好
 * - 退出登录时清除，避免共享设备上把隐藏状态带给下一个账号
 */
export const HALL_PRICE_HIDDEN_KEY = 'user_hall_price_hidden'

/**
 * 读取/切换大厅价格隐藏状态（组件内使用）
 */
export const useHallPriceVisibility = () => {
  const storage = useLocalStorage<boolean>(HALL_PRICE_HIDDEN_KEY, false)
  const hidden = ref(storage.get() === true)

  const setHidden = (value: boolean) => {
    hidden.value = value
    storage.set(value)
  }

  const toggle = () => setHidden(!hidden.value)

  return {
    priceHidden: computed(() => hidden.value),
    setHidden,
    toggle,
  }
}

/**
 * 退出登录时清除隐藏偏好（不依赖组件实例）
 */
export const clearHallPriceVisibility = () => {
  useLocalStorage<boolean>(HALL_PRICE_HIDDEN_KEY, false).remove()
}
