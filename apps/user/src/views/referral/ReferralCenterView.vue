<template>
  <div class="referral-center-page">
    <van-nav-bar
      title="邀请中心"
      left-arrow
      @click-left="router.back()"
    />

    <p class="invite-remark">
      老工作室邀请新工作室入驻
    </p>

    <van-pull-refresh
      v-model="refreshing"
      @refresh="refresh"
    >
      <div
        v-if="loading"
        class="state-block"
      >
        <van-loading size="22" />
      </div>

      <div
        v-else-if="loadError"
        class="state-block"
      >
        <p class="state-text">
          {{ loadError }}
        </p>
        <van-button
          size="small"
          plain
          @click="retry"
        >
          重新加载
        </van-button>
      </div>

      <template v-else-if="overview">
        <!-- 邀请码与分享入口 -->
        <section class="invite-hero">
          <span class="hero-eyebrow">我的邀请码</span>
          <div class="invite-code">
            {{ overview.inviteCode }}
          </div>
          <p class="invite-link">
            {{ shareUrl }}
          </p>
          <div class="invite-actions">
            <van-button
              size="small"
              round
              plain
              @click="copyShareLink"
            >
              复制链接
            </van-button>
            <van-button
              size="small"
              round
              type="primary"
              :loading="posterLoading"
              @click="openPoster"
            >
              生成海报
            </van-button>
            <van-button
              v-if="overview.features.earningsVisible"
              size="small"
              round
              plain
              @click="router.push('/referral/earnings')"
            >
              我的收益
            </van-button>
          </div>
          <p
            v-if="!overview.features.bindEnabled"
            class="hero-notice"
          >
            邀请绑定暂未开放，已生成的邀请码仍会保留
          </p>
        </section>

        <!-- 邀请统计 -->
        <section class="stat-card">
          <div class="stat-item">
            <span class="stat-value">{{ overview.totalInviteCount }}</span>
            <span class="stat-label">已邀请</span>
          </div>
          <div class="stat-item">
            <span class="stat-value">{{ overview.validInviteCount }}</span>
            <span class="stat-label">有效邀请</span>
          </div>
          <div class="stat-item">
            <span class="stat-value">{{ overview.pendingInviteCount }}</span>
            <span class="stat-label">待实名</span>
          </div>
        </section>

        <!-- 等级与分成率 -->
        <section class="level-card">
          <div class="level-main">
            <span class="level-badge">{{ levelName(overview.level.currentLevelCode) }}</span>
            <div>
              <p class="level-title">
                当前等级
              </p>
              <p class="level-sub">
                最高 {{ levelName(overview.level.maxLevelCode) }}
              </p>
            </div>
          </div>
          <div class="level-rate">
            <span class="rate-value">{{ formatRate(overview.level.commissionRateBps) }}</span>
            <span class="rate-label">锁定分成率</span>
          </div>
        </section>

        <!-- 奖励规则 -->
        <section class="reward-card">
          <h3 class="section-title">
            邀请奖励
          </h3>
          <div class="reward-row">
            <div class="reward-dot" />
            <div class="reward-body">
              <p class="reward-title">
                节点 1
              </p>
              <p class="reward-desc">
                好友完成实名并通过审核，你得 ¥{{ centsToYuan(overview.rewards.node1Cents) }}
              </p>
            </div>
            <van-tag
              :type="overview.features.node1Enabled ? 'success' : undefined"
              round
            >
              {{ overview.features.node1Enabled ? '进行中' : '未开放' }}
            </van-tag>
          </div>
          <div class="reward-row">
            <div class="reward-dot" />
            <div class="reward-body">
              <p class="reward-title">
                节点 2
              </p>
              <p class="reward-desc">
                好友在节点 1 审核通过后 {{ overview.rewards.node2WindowDays }} 天内完成
                {{ overview.rewards.node2OrderTarget }} 笔已结算订单，你得
                ¥{{ centsToYuan(overview.rewards.node2Cents) }}
              </p>
            </div>
            <van-tag
              :type="overview.features.shareEnabled ? 'success' : undefined"
              round
            >
              {{ overview.features.shareEnabled ? '进行中' : '未开放' }}
            </van-tag>
          </div>
          <p class="reward-note">
            观察期 {{ overview.rewards.observationDays }} 天，无有效订单的邀请不计入有效人数。
          </p>
          <button
            type="button"
            class="reward-more"
            @click="router.push('/referral/rules')"
          >
            <span>查看完整邀请奖励规则</span>
            <van-icon name="arrow" />
          </button>
        </section>

        <!-- 我邀请的人 -->
        <section class="relation-section">
          <div class="relation-header">
            <h3 class="section-title">
              我邀请的人
            </h3>
            <span class="relation-total">共 {{ relationTotal }} 人</span>
          </div>

          <div
            v-if="relations.length === 0"
            class="relation-empty"
          >
            还没有邀请记录，把链接分享给好友吧
          </div>
          <div
            v-else
            class="relation-list"
          >
            <div
              v-for="item in relations"
              :key="item.id"
              class="relation-item"
            >
              <div class="relation-avatar">
                {{ item.inviteePhoneMasked.slice(-2) || '友' }}
              </div>
              <div class="relation-body">
                <p class="relation-phone">
                  {{ item.inviteePhoneMasked || '好友' }}
                </p>
                <p class="relation-time">
                  绑定于 {{ formatDate(item.boundAt, 'YYYY-MM-DD HH:mm') }}
                </p>
              </div>
              <div class="relation-status">
                <van-tag
                  :type="relationTagType(item)"
                  round
                >
                  {{ relationStatusText(item) }}
                </van-tag>
              </div>
            </div>
          </div>

          <div
            v-if="relationTotal > relationPageSize"
            class="relation-pager"
          >
            <van-pagination
              :model-value="relationPage"
              :total-items="relationTotal"
              :items-per-page="relationPageSize"
              :show-page-size="3"
              @change="changeRelationPage"
            />
          </div>
        </section>

        <div
          v-if="overview.features.earningsVisible"
          class="earnings-entry"
        >
          <van-cell
            title="我的收益"
            label="拉新奖励与提现记录"
            is-link
            @click="router.push('/referral/earnings')"
          />
        </div>
      </template>
    </van-pull-refresh>

    <InvitePosterSheet
      v-model:show="posterVisible"
      :image="posterImage"
      :loading="posterLoading"
      @retry="openPoster"
    />
  </div>
</template>

<script setup lang="ts">
import { logger } from '@promo/shared/utils/logger'
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { showToast } from 'vant'
import QRCode from 'qrcode'
import { formatDate } from '@promo/shared/utils/helpers'
import { useReferralCenter } from './composables/useReferralCenter'
import InvitePosterSheet from './components/InvitePosterSheet.vue'
import { buildReferralPoster } from '@/utils/referralPoster'
import {
  NODE2_STATUS_LABELS,
  RELATION_STATUS_LABELS,
  formatRate,
  type InviteeRelation,
} from './types'

const router = useRouter()
const {
  overview,
  relations,
  relationPage,
  relationPageSize,
  relationTotal,
  loading,
  loadError,
  refreshing,
  shareUrl,
  refresh,
  retry,
  changeRelationPage,
  copyShareLink,
} = useReferralCenter()

const LEVEL_NAMES: Record<string, string> = {
  bronze: '青铜',
  silver: '白银',
  gold: '黄金',
  diamond: '钻石',
  black: '黑卡',
}

const levelName = (code: string) => LEVEL_NAMES[code] || code || '青铜'

const centsToYuan = (cents: number) => (Number(cents || 0) / 100).toFixed(2)

const relationStatusText = (item: InviteeRelation): string => {
  if (item.status === 'invalid' || item.status === 'frozen') {
    return RELATION_STATUS_LABELS[item.status] || item.status
  }
  if (item.status === 'pending_verify') return RELATION_STATUS_LABELS.pending_verify
  return NODE2_STATUS_LABELS[item.node2Status] || RELATION_STATUS_LABELS[item.status] || '已生效'
}

const relationTagType = (item: InviteeRelation): 'success' | 'primary' | 'warning' | 'danger' => {
  if (item.status === 'invalid') return 'danger'
  if (item.status === 'frozen') return 'warning'
  if (item.status === 'pending_verify') return 'primary'
  if (item.node2Status === 'granted') return 'success'
  return 'primary'
}

const posterVisible = ref(false)
const posterImage = ref('')
const posterLoading = ref(false)
let qrCache = ''

const ensureQrCode = async (): Promise<string> => {
  if (qrCache) return qrCache
  qrCache = await QRCode.toDataURL(shareUrl.value, { width: 300, margin: 2 })
  return qrCache
}

const openPoster = async () => {
  if (!overview.value || posterLoading.value) return
  posterVisible.value = true
  if (posterImage.value) return
  posterLoading.value = true
  try {
    const qrDataUrl = await ensureQrCode()
    posterImage.value = await buildReferralPoster({
      qrDataUrl,
      inviteCode: overview.value.inviteCode,
      subtitle: `好友实名通过得 ¥${centsToYuan(overview.value.rewards.node1Cents)}，累计 ${
        overview.value.rewards.node2OrderTarget
      } 单再得 ¥${centsToYuan(overview.value.rewards.node2Cents)}`,
    })
  } catch (error) {
    logger.error('生成邀请海报失败:', error)
    showToast('海报生成失败，请稍后重试')
    posterImage.value = ''
  } finally {
    posterLoading.value = false
  }
}
</script>

<style scoped lang="scss">
.referral-center-page {
  min-height: 100%;
  padding-bottom: calc(24px + env(safe-area-inset-bottom));
  background: var(--paper);
}

.state-block {
  display: grid;
  min-height: 40vh;
  color: var(--muted);
  place-content: center;
  justify-items: center;
  gap: 12px;
}

.state-text {
  margin: 0;
  font-size: 12px;
}

.invite-remark {
  margin: 10px 14px 0;
  padding: 8px 12px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--brand-deep);
  text-align: center;
  background: var(--gold-soft);
  border-radius: var(--r-md);
}

.invite-hero {
  margin: 14px;
  padding: 20px 18px;
  overflow: hidden;
  border: 1px solid var(--mast-line);
  border-radius: 16px;
  background: var(--mast);
}

.hero-eyebrow {
  display: block;
  font-size: 10px;
  letter-spacing: 0.16em;
  color: var(--mast-muted);
}

.invite-code {
  margin-top: 6px;
  font-size: 34px;
  font-weight: 750;
  letter-spacing: 0.18em;
  color: var(--amount);
  font-variant-numeric: tabular-nums;
}

.invite-link {
  margin: 8px 0 0;
  font-size: 10.5px;
  line-height: 1.5;
  color: var(--mast-muted);
  word-break: break-all;
}

.invite-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 14px;

  :deep(.van-button) {
    height: 30px;
    padding: 0 14px;
    font-size: 11px;
  }
}

.hero-notice {
  margin: 10px 0 0;
  font-size: 10.5px;
  color: var(--warn);
}

.stat-card {
  display: flex;
  margin: 0 14px;
  padding: 14px 0;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--surface);
}

.stat-item {
  flex: 1;
  text-align: center;

  & + & {
    border-left: 1px solid var(--line-soft);
  }
}

.stat-value {
  display: block;
  font-size: 20px;
  font-weight: 700;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}

.stat-label {
  display: block;
  margin-top: 4px;
  font-size: 10px;
  color: var(--muted);
}

.level-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 12px 14px 0;
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--surface);
}

.level-main {
  display: flex;
  align-items: center;
  gap: 10px;
}

.level-badge {
  display: grid;
  width: 42px;
  height: 42px;
  font-size: 11px;
  font-weight: 650;
  color: var(--brand-deep);
  background: var(--gold-soft);
  border-radius: 50%;
  place-items: center;
}

.level-title,
.level-sub {
  margin: 0;
}

.level-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--ink);
}

.level-sub {
  margin-top: 3px;
  font-size: 10px;
  color: var(--muted);
}

.level-rate {
  text-align: right;
}

.rate-value {
  display: block;
  font-size: 18px;
  font-weight: 700;
  color: var(--profit);
}

.rate-label {
  font-size: 10px;
  color: var(--muted);
}

.reward-card,
.relation-section {
  margin: 12px 14px 0;
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--surface);
}

.section-title {
  margin: 0;
  font-size: 13px;
  font-weight: 650;
  color: var(--ink);
}

.reward-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 0;
  border-bottom: 1px solid var(--line-soft);

  &:last-of-type {
    border-bottom: 0;
  }
}

.reward-dot {
  flex: none;
  width: 6px;
  height: 6px;
  margin-top: 5px;
  background: var(--gold);
  border-radius: 50%;
}

.reward-body {
  flex: 1;
  min-width: 0;
}

.reward-title,
.reward-desc {
  margin: 0;
}

.reward-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--ink);
}

.reward-desc {
  margin-top: 3px;
  font-size: 10.5px;
  line-height: 1.5;
  color: var(--muted);
}

.reward-note {
  margin: 8px 0 0;
  font-size: 10px;
  line-height: 1.5;
  color: var(--faint);
}

.reward-more {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: 100%;
  margin-top: 10px;
  padding: 9px 12px;
  font-family: inherit;
  font-size: 10.5px;
  color: var(--brand-deep);
  background: var(--gold-soft);
  border: 0;
  border-radius: var(--r-md);
  cursor: pointer;

  &:active {
    opacity: 0.8;
  }
}

.relation-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.relation-total {
  font-size: 10.5px;
  color: var(--muted);
}

.relation-empty {
  padding: 24px 0 12px;
  text-align: center;
  font-size: 11px;
  color: var(--faint);
}

.relation-list {
  margin-top: 8px;
}

.relation-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 0;
  border-bottom: 1px solid var(--line-soft);

  &:last-child {
    border-bottom: 0;
  }
}

.relation-avatar {
  display: grid;
  flex: none;
  width: 34px;
  height: 34px;
  font-size: 11px;
  color: var(--brand-deep);
  background: var(--surface-2);
  border-radius: 50%;
  place-items: center;
}

.relation-body {
  flex: 1;
  min-width: 0;
}

.relation-phone,
.relation-time {
  margin: 0;
}

.relation-phone {
  font-size: 12px;
  font-weight: 600;
  color: var(--ink);
}

.relation-time {
  margin-top: 3px;
  font-size: 10px;
  color: var(--muted);
}

.relation-pager {
  margin-top: 12px;

  :deep(.van-pagination) {
    padding: 0;
  }
}

.earnings-entry {
  margin: 12px 14px 0;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--surface);

  :deep(.van-cell) {
    font-size: 13px;
  }
}

@include desktop {
  .invite-remark {
    max-width: 720px;
    margin-right: auto;
    margin-left: auto;
  }

  .referral-center-page :deep(.van-nav-bar),
  .referral-center-page > :deep(.van-pull-refresh) {
    max-width: 720px;
    margin-right: auto;
    margin-left: auto;
  }
}
</style>