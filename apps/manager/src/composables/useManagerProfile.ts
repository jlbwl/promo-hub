/**
 * 经理资料共享状态：顶栏、个人中心等处的渠道名称统一读这里，
 * 由布局层的轮询把管理端改名同步过来，避免各页面各自持有旧快照
 */
import { reactive } from 'vue'
import type { Manager } from '@promo/shared/types'

export interface ManagerProfileState {
  id: string
  name: string
  teamName: string
  phone: string
}

export const managerProfile = reactive<ManagerProfileState>({
  id: '',
  name: '',
  teamName: '',
  phone: '',
})

type ManagerProfileInput = Partial<Manager>

/**
 * 用快照或接口数据更新共享资料；空值不覆盖已有值，
 * 仅 teamName 允许显式置空（管理端清空渠道名时同步生效）
 */
export function applyManagerProfile(info: ManagerProfileInput | null | undefined): void {
  if (!info) return
  if (typeof info.id === 'string' && info.id) managerProfile.id = info.id
  if (typeof info.name === 'string' && info.name) managerProfile.name = info.name
  if (typeof info.teamName === 'string') managerProfile.teamName = info.teamName
  if (typeof info.phone === 'string' && info.phone) managerProfile.phone = info.phone
}

/** 登出/切换账号时清空，避免把上一个经理的名称带到下一个会话 */
export function resetManagerProfile(): void {
  managerProfile.id = ''
  managerProfile.name = ''
  managerProfile.teamName = ''
  managerProfile.phone = ''
}
