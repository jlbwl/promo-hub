/**
 * 渠道经理入驻申请接口封装（公开，无登录态）
 */
import { post } from '@promo/shared/utils/request'

export interface JoinApplicationResult {
  id: string
  status: 'pending' | 'approved' | 'rejected'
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
