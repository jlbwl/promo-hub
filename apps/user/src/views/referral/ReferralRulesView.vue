<template>
  <div class="referral-rules-page">
    <van-nav-bar
      title="邀请奖励规则"
      left-arrow
      @click-left="router.back()"
    />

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
        <section class="rules-hero">
          <span class="hero-eyebrow">邀请奖励规则</span>
          <p class="hero-title">
            老工作室邀请新工作室入驻
          </p>
          <p class="hero-sub">
            好友完成实名认证与订单结算后，你可获得节点奖励与长期分成。
          </p>
          <div class="hero-meta">
            <div class="hero-meta-item">
              <span class="meta-label">当前等级</span>
              <strong class="meta-value">{{ levelName(overview.level.currentLevelCode) }}</strong>
            </div>
            <div class="hero-meta-item">
              <span class="meta-label">历史最高</span>
              <strong class="meta-value">{{ levelName(overview.level.maxLevelCode) }}</strong>
            </div>
            <div class="hero-meta-item">
              <span class="meta-label">锁定分成率</span>
              <strong class="meta-value">{{ formatRate(overview.level.commissionRateBps) }}</strong>
            </div>
          </div>
          <p
            v-if="!overview.features.bindEnabled"
            class="hero-notice"
          >
            邀请绑定暂未开放，已生成的邀请码仍会保留
          </p>
        </section>

        <section class="rule-card">
          <div class="rule-heading">
            <span class="rule-index">01</span>
            <h3 class="rule-title">
              参与方式
            </h3>
          </div>
          <ul class="rule-list">
            <li>
              通过邀请中心的专属链接、邀请海报或邀请码，邀请好友首次注册；好友完成注册后与你建立邀请关系。
            </li>
            <li>
              只有直接邀请的一级好友计入邀请人数、团队单量与分成；老账户补填邀请码不建立关系，每个账户只能绑定一位邀请人，绑定后不可更换。
            </li>
            <li>
              好友需完成实名认证；奖励与分成以订单审核、结算及风控结果为准。
            </li>
          </ul>
        </section>

        <section class="rule-card">
          <div class="rule-heading">
            <span class="rule-index">02</span>
            <h3 class="rule-title">
              奖励一览
            </h3>
          </div>

          <div class="reward-item">
            <div class="reward-head">
              <span class="reward-name">节点 1 · 实名奖励</span>
              <van-tag
                :type="overview.features.node1Enabled ? 'success' : undefined"
                round
              >
                {{ overview.features.node1Enabled ? '开放中' : '未开放' }}
              </van-tag>
            </div>
            <p class="reward-amount">
              ¥{{ centsToYuan(overview.rewards.node1Cents) }}
            </p>
            <p class="reward-desc">
              好友完成实名认证并通过审核后发放，直接计入可提现余额。
            </p>
          </div>

          <div class="reward-item">
            <div class="reward-head">
              <span class="reward-name">节点 2 · 单量达标奖励</span>
              <van-tag
                :type="overview.features.shareEnabled ? 'success' : undefined"
                round
              >
                {{ overview.features.shareEnabled ? '开放中' : '未开放' }}
              </van-tag>
            </div>
            <p class="reward-amount">
              ¥{{ centsToYuan(overview.rewards.node2Cents) }}
            </p>
            <p class="reward-desc">
              好友在节点 1 审核通过后 {{ overview.rewards.node2WindowDays }} 天内累计完成
              {{ overview.rewards.node2OrderTarget }} 笔已结算订单即可获得，发放后先计入待结算。
            </p>
          </div>

          <div class="reward-item">
            <div class="reward-head">
              <span class="reward-name">长期分成</span>
              <van-tag
                :type="overview.features.shareEnabled ? 'success' : undefined"
                round
              >
                {{ overview.features.shareEnabled ? '开放中' : '未开放' }}
              </van-tag>
            </div>
            <p class="reward-amount">
              {{ formatRate(overview.level.commissionRateBps) }}
              <small>每笔已结算订单</small>
            </p>
            <p class="reward-desc">
              好友每笔订单结算后，按订单商品金额 × 你的锁定分成率计算，发放后先计入待结算。
            </p>
          </div>
        </section>

        <section class="rule-card">
          <div class="rule-heading">
            <span class="rule-index">03</span>
            <h3 class="rule-title">
              有效邀请与观察期
            </h3>
          </div>
          <ul class="rule-list">
            <li>
              好友注册后 {{ overview.rewards.observationDays }} 天为观察期；观察期内产生至少
              1 笔审核通过的有效订单，才计入「有效邀请」并参与等级评定。
            </li>
            <li>
              观察期内未达标暂不计入；后续产生有效订单后，系统会自动补计，节点 1
              已发放的奖励不受影响。
            </li>
          </ul>
        </section>

        <section class="rule-card">
          <div class="rule-heading">
            <span class="rule-index">04</span>
            <h3 class="rule-title">
              等级与分成率
            </h3>
          </div>
          <ul class="rule-list">
            <li>
              等级每日根据「有效邀请人数 + 团队累计已结算单量」自动评定，等级越高，分成率越高。
            </li>
            <li>
              当前等级可升可降；锁定分成率取历史最高等级，只升不降，不会因当前等级下降而降低。
            </li>
            <li>
              如名下产品支持预付，等级会附带预付加成点数；点数跟随当前等级，等级下降或风控命中时可能减少或暂停，但不影响已锁定的分成率。
            </li>
          </ul>
          <p class="rule-callout">
            你当前为{{ levelName(overview.level.currentLevelCode) }}，历史最高{{
              levelName(overview.level.maxLevelCode)
            }}，锁定分成率 {{ formatRate(overview.level.commissionRateBps) }}。
          </p>
          <button
            type="button"
            class="level-compare-entry"
            @click="openLevelRules"
          >
            <span>查看等级对照表</span>
            <van-icon name="arrow" />
          </button>
        </section>

        <section class="rule-card">
          <div class="rule-heading">
            <span class="rule-index">05</span>
            <h3 class="rule-title">
              结算与提现
            </h3>
          </div>
          <ul class="rule-list">
            <li>
              节点 1 奖励审核通过后直接计入可提现；节点 2 与长期分成先计入待结算，{{ settleRule }}
            </li>
            <li>
              提现前需完成实名认证并通过审核，并在「收款信息」中填写支付宝账号与实名姓名；目前仅支持支付宝。
            </li>
            <li>{{ withdrawRule }}</li>
            <li>
              钱包分为可提现、待结算、冻结中、已提现四类余额，分别展示、分别对账。
            </li>
          </ul>
        </section>

        <section class="rule-card">
          <div class="rule-heading">
            <span class="rule-index">06</span>
            <h3 class="rule-title">
              冲正与风控
            </h3>
          </div>
          <ul class="rule-list">
            <li>
              订单结算后被驳回：待结算分成直接取消；已结算分成按原金额冲正，可提现余额可能为负，形成待抵扣欠款，后续收益优先抵扣，欠款结清前无法提现。
            </li>
            <li>
              自邀、同一证件重复注册、虚假或异常批量订单等情形，平台可判定邀请关系无效或冻结；无效关系不产生后续分成，冻结期间暂停新分成。
            </li>
            <li>
              观察期未达标不属于违规，节点 1 奖励不追回；违规产生的异常奖励，平台有权取消或追回。
            </li>
          </ul>
        </section>

        <section class="rule-card">
          <div class="rule-heading">
            <span class="rule-index">07</span>
            <h3 class="rule-title">
              其他说明
            </h3>
          </div>
          <ul class="rule-list">
            <li>
              奖励金额、观察期、单量目标、提现门槛与批次日均以页面实时展示为准，平台调整后按最新规则执行。
            </li>
            <li>
              拉新收益与订单佣金分别结算；奖励发放以订单审核、结算及风控结果为准。
            </li>
            <li>
              如有疑问，可通过「意见反馈」联系平台。
            </li>
          </ul>
        </section>
      </template>
    </van-pull-refresh>

    <LevelRulesSheet
      v-model:show="levelSheetShow"
      :levels="levelRules"
      :loading="levelRulesLoading"
      :error="levelRulesError"
      :current-level-code="currentLevelCode"
      :max-level-code="maxLevelCode"
      :current-level-name="currentLevelName"
      :max-level-name="maxLevelName"
      :commission-rate-bps="commissionRateBps"
      @retry="loadLevelRules"
    />
  </div>
</template>

<script setup lang="ts">
import { logger } from '@promo/shared/utils/logger'
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { showToast } from 'vant'
import { get } from '@promo/shared/utils/request'
import LevelRulesSheet from './components/LevelRulesSheet.vue'
import {
  formatBatchDays,
  formatRate,
  type ReferralLevelRule,
  type ReferralOverview,
  type WalletOverview,
} from './types'

const router = useRouter()
const overview = ref<ReferralOverview | null>(null)
const wallet = ref<WalletOverview | null>(null)
const loading = ref(true)
const loadError = ref('')
const refreshing = ref(false)
const levelSheetShow = ref(false)
const levelRules = ref<ReferralLevelRule[]>([])
const levelRulesLoading = ref(false)
const levelRulesLoaded = ref(false)
const levelRulesError = ref('')

const LEVEL_NAMES: Record<string, string> = {
  bronze: '青铜',
  silver: '白银',
  gold: '黄金',
  diamond: '钻石',
  black: '黑卡',
}

const levelName = (code: string) => LEVEL_NAMES[code] || code || '青铜'

const currentLevelCode = computed(() => overview.value?.level.currentLevelCode || 'bronze')
const maxLevelCode = computed(() => overview.value?.level.maxLevelCode || 'bronze')
const commissionRateBps = computed(() => overview.value?.level.commissionRateBps || 0)

const ruleLevelName = (code: string) =>
  levelRules.value.find((level) => level.levelCode === code)?.levelName || levelName(code)

const currentLevelName = computed(() => ruleLevelName(currentLevelCode.value))
const maxLevelName = computed(() => ruleLevelName(maxLevelCode.value))

const loadLevelRules = async () => {
  levelRulesLoading.value = true
  levelRulesError.value = ''
  try {
    const result = await get<ReferralLevelRule[]>('/referral/levels')
    levelRules.value = result.data || []
    levelRulesLoaded.value = true
  } catch (error) {
    logger.error('获取等级规则失败:', error)
    levelRulesError.value = '等级规则加载失败，请稍后重试'
  } finally {
    levelRulesLoading.value = false
  }
}

const openLevelRules = () => {
  levelSheetShow.value = true
  if (!levelRulesLoaded.value && !levelRulesLoading.value) {
    void loadLevelRules()
  }
}

const centsToYuan = (cents: number) => (Number(cents || 0) / 100).toFixed(2)

const batchDaysText = computed(() => formatBatchDays(wallet.value?.withdraw.batchDays || ''))

const settleRule = computed(() => {
  const days = batchDaysText.value
  return days
    ? `在最近的提现批次日（每月 ${days}）统一结算为可提现；结算前会复检关联订单，已被驳回的订单对应奖励将取消。`
    : '在最近的提现批次日统一结算为可提现；结算前会复检关联订单，已被驳回的订单对应奖励将取消。'
})

const withdrawRule = computed(() => {
  const settings = wallet.value?.withdraw
  if (!settings) {
    return '提现门槛与批次以「我的收益」页实时展示为准；审核通过后按批次人工转账。'
  }
  const days = batchDaysText.value
  const batch = days ? `每月 ${days}` : '平台指定批次日'
  return `单笔满 ¥${settings.minYuan} 可申请提现；${batch}集中处理提现批次，审核通过后人工转账，具体到账时间以支付宝为准。`
})

const load = async () => {
  const [overviewResult, walletResult] = await Promise.allSettled([
    get<ReferralOverview>('/referral/me'),
    get<WalletOverview>('/referral/wallet'),
  ])

  if (overviewResult.status === 'fulfilled' && overviewResult.value.data) {
    overview.value = overviewResult.value.data
    loadError.value = ''
  } else {
    if (overviewResult.status === 'rejected') {
      logger.error('获取邀请规则失败:', overviewResult.reason)
    }
    loadError.value = '奖励规则加载失败，请稍后重试'
  }

  if (walletResult.status === 'fulfilled' && walletResult.value.data) {
    wallet.value = walletResult.value.data
  } else if (walletResult.status === 'rejected') {
    logger.warn('获取提现配置失败，规则页使用通用文案:', walletResult.reason)
  }
}

const init = async () => {
  loading.value = true
  await load()
  loading.value = false
}

const refresh = async () => {
  await load()
  if (loadError.value) {
    showToast('刷新失败，请稍后重试')
  }
  refreshing.value = false
}

const retry = async () => {
  await init()
}

onMounted(init)
</script>

<style scoped lang="scss">
.referral-rules-page {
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

.rules-hero {
  margin: 14px;
  padding: 18px;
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

.hero-title {
  margin: 8px 0 0;
  font-size: 18px;
  font-weight: 700;
  color: var(--amount);
}

.hero-sub {
  margin: 8px 0 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--mast-muted);
}

.hero-meta {
  display: flex;
  gap: 8px;
  margin-top: 14px;
}

.hero-meta-item {
  flex: 1;
  min-width: 0;
  padding: 10px;
  background: rgba(255, 255, 255, 0.06);
  border-radius: 10px;
}

.meta-label {
  display: block;
  font-size: 9.5px;
  color: var(--mast-muted);
}

.meta-value {
  display: block;
  margin-top: 4px;
  font-size: 14px;
  font-weight: 700;
  color: var(--amount);
  font-variant-numeric: tabular-nums;
}

.hero-notice {
  margin: 10px 0 0;
  font-size: 10.5px;
  color: var(--warn);
}

.rule-card {
  margin: 12px 14px 0;
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--surface);
}

.rule-heading {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.rule-index {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: var(--gold);
}

.rule-title {
  margin: 0;
  font-size: 13px;
  font-weight: 650;
  color: var(--ink);
}

.reward-item {
  padding: 12px 0;
  border-bottom: 1px solid var(--line-soft);

  &:last-child {
    padding-bottom: 0;
    border-bottom: 0;
  }
}

.reward-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.reward-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--ink);
}

.reward-amount {
  margin: 6px 0 0;
  font-size: 20px;
  font-weight: 700;
  color: var(--profit);
  font-variant-numeric: tabular-nums;

  small {
    margin-left: 4px;
    font-size: 10.5px;
    font-weight: 500;
    color: var(--muted);
  }
}

.reward-desc {
  margin: 4px 0 0;
  font-size: 10.5px;
  line-height: 1.6;
  color: var(--muted);
}

.rule-list {
  margin: 10px 0 0;
  padding: 0;
  list-style: none;

  li {
    position: relative;
    margin-top: 8px;
    padding-left: 14px;
    font-size: 11px;
    line-height: 1.7;
    color: var(--muted);

    &::before {
      position: absolute;
      top: 0.68em;
      left: 0;
      width: 4px;
      height: 4px;
      content: '';
      background: var(--gold);
      border-radius: 50%;
    }
  }
}

.rule-callout {
  margin: 12px 0 0;
  padding: 10px 12px;
  font-size: 10.5px;
  line-height: 1.6;
  color: var(--brand-deep);
  background: var(--gold-soft);
  border-radius: 10px;
}

.level-compare-entry {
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

@include desktop {
  .referral-rules-page {
    :deep(.van-nav-bar),
    > :deep(.van-pull-refresh) {
      max-width: 720px;
      margin-right: auto;
      margin-left: auto;
    }
  }
}
</style>