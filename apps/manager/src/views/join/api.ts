/**
 * 渠道经理入驻申请接口封装（公开，无登录态）
 */
import { get, post } from '@promo/shared/utils/request'

export interface JoinApplicationResult {
  id: string
  status: 'pending' | 'approved' | 'rejected'
}

/** 入驻进度：none 表示该手机号没有入驻申请记录 */
export type JoinApplicationProgressStatus = 'none' | 'pending' | 'approved' | 'rejected'

export interface JoinApplicationProgress {
  found: boolean
  phoneMasked: string
  status: JoinApplicationProgressStatus
  teamName: string
  rejectReason: string
  createdAt: string
  handledAt: string | null
}

/** 提交入驻申请：营业执照 + 法人身份证头像页 + 法人实名手机号 */
export async function submitJoinApplication(payload: {
  phone: string
  teamName: string
  license: File
  idCard: File
}): Promise<JoinApplicationResult> {
  const form = new FormData()
  form.append('phone', payload.phone)
  form.append('teamName', payload.teamName)
  form.append('license', payload.license)
  form.append('idCard', payload.idCard)

  const res = await post<JoinApplicationResult>('/manager-applications', form)
  return res.data
}

/** 查询入驻进度：按法人实名手机号返回当前状态与驳回原因 */
export async function fetchJoinApplicationProgress(phone: string): Promise<JoinApplicationProgress> {
  const res = await get<JoinApplicationProgress>('/manager-applications/status', { phone })
  return res.data
}
