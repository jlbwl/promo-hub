import { logger } from '@promo/shared/utils/logger'
import { computed, onMounted, ref } from 'vue'
import { showToast } from 'vant'
import { get } from '@promo/shared/utils/request'
import type { InviteeRelation, Paged, ReferralOverview } from '../types'

export function useReferralCenter() {
  const overview = ref<ReferralOverview | null>(null)
  const relations = ref<InviteeRelation[]>([])
  const relationPageSize = 10
  const relationPage = ref(1)
  const relationTotal = ref(0)
  const relationPages = computed(() => Math.max(1, Math.ceil(relationTotal.value / relationPageSize)))
  const loading = ref(false)
  const loadError = ref('')
  const refreshing = ref(false)

  const shareUrl = computed(() =>
    overview.value
      ? `${window.location.origin}${overview.value.invitePath}`
      : ''
  )

  const loadOverview = async (): Promise<boolean> => {
    try {
      const res = await get<ReferralOverview>('/referral/me')
      if (res.data) overview.value = res.data
      return true
    } catch (error) {
      logger.error('获取邀请中心失败:', error)
      return false
    }
  }

  const loadRelations = async (targetPage = relationPage.value): Promise<boolean> => {
    try {
      const res = await get<Paged<InviteeRelation>>('/referral/relations', {
        page: targetPage,
        pageSize: relationPageSize,
      })
      if (res.data) {
        relations.value = res.data.list || []
        relationTotal.value = res.data.total || 0
        relationPage.value = targetPage
      }
      return true
    } catch (error) {
      logger.error('获取邀请关系失败:', error)
      return false
    }
  }

  const init = async () => {
    loading.value = true
    loadError.value = ''
    const [overviewOk, relationsOk] = await Promise.all([loadOverview(), loadRelations(1)])
    if (!overviewOk && !relationsOk) {
      loadError.value = '邀请信息加载失败，请稍后重试'
    }
    loading.value = false
  }

  const refresh = async () => {
    const [overviewOk, relationsOk] = await Promise.all([loadOverview(), loadRelations(1)])
    if (!overviewOk || !relationsOk) {
      showToast('刷新失败，请稍后重试')
    }
    refreshing.value = false
  }

  const retry = async () => {
    await init()
  }

  const changeRelationPage = async (target: number) => {
    if (target === relationPage.value || target < 1 || target > relationPages.value) return
    await loadRelations(target)
  }

  const copyShareLink = async () => {
    if (!shareUrl.value) {
      showToast('邀请链接生成中，请稍候')
      return
    }
    try {
      await navigator.clipboard.writeText(shareUrl.value)
      showToast('邀请链接已复制')
    } catch (error) {
      logger.warn('复制邀请链接失败:', error)
      showToast('复制失败，请长按链接手动复制')
    }
  }

  onMounted(init)

  return {
    overview,
    relations,
    relationPage,
    relationPageSize,
    relationTotal,
    relationPages,
    loading,
    loadError,
    refreshing,
    shareUrl,
    init,
    refresh,
    retry,
    changeRelationPage,
    copyShareLink,
  }
}