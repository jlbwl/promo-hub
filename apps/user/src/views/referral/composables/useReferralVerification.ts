import { logger } from '@promo/shared/utils/logger'
import { computed, onMounted, reactive, ref } from 'vue'
import { showToast } from 'vant'
import { get, post } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import type { VerificationView } from '../types'

const ID_CARD_PATTERN = /^\d{17}[\dXx]$/

export function useReferralVerification() {
  const view = ref<VerificationView | null>(null)
  const form = reactive({
    realName: '',
    idCard: '',
  })
  const loading = ref(false)
  const submitting = ref(false)
  const loadError = ref('')

  const status = computed(() => view.value?.status || 'none')
  const editable = computed(() => status.value === 'none' || status.value === 'rejected' || !view.value)
  const statusText = computed(() => {
    switch (status.value) {
      case 'pending':
        return '审核中'
      case 'approved':
        return '已通过'
      case 'rejected':
        return '已驳回'
      default:
        return '未认证'
    }
  })

  const load = async (): Promise<boolean> => {
    loading.value = true
    loadError.value = ''
    try {
      const res = await get<VerificationView>('/referral/verification')
      view.value = res.data || null
      return true
    } catch (error) {
      logger.error('获取实名状态失败:', error)
      loadError.value = getErrorMessage(error, '实名状态加载失败')
      return false
    } finally {
      loading.value = false
    }
  }

  const validate = (): string => {
    const realName = form.realName.trim()
    if (realName.length < 2 || realName.length > 20) return '请输入 2-20 个字的真实姓名'
    if (!ID_CARD_PATTERN.test(form.idCard.trim())) return '请输入正确的 18 位身份证号'
    return ''
  }

  const submit = async (): Promise<boolean> => {
    const message = validate()
    if (message) {
      showToast(message)
      return false
    }
    submitting.value = true
    try {
      const res = await post<VerificationView>('/referral/verification', {
        realName: form.realName.trim(),
        idCard: form.idCard.trim().toUpperCase(),
      })
      view.value = res.data || view.value
      form.realName = ''
      form.idCard = ''
      showToast('实名资料已提交')
      return true
    } catch (error) {
      logger.warn('提交实名资料失败:', error)
      showToast(getErrorMessage(error, '提交失败，请稍后重试'))
      return false
    } finally {
      submitting.value = false
    }
  }

  onMounted(load)

  return {
    view,
    form,
    loading,
    submitting,
    loadError,
    status,
    statusText,
    editable,
    load,
    submit,
  }
}