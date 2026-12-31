<template>
  <div class="publisher-page">
    <header class="publisher-header">
      <h1>我要放单</h1>
      <p>开通后可在放单工作台维护产品、查看佣金与结算。</p>
    </header>

    <!-- 已开通：工作台入口 -->
    <section
      v-if="status === 'active'"
      class="publisher-card"
    >
      <p class="publisher-card-label">
        我的产品
      </p>
      <h2 class="publisher-card-title">
        {{ self?.product?.title || '还没有产品' }}
      </h2>
      <p class="publisher-card-meta">
        <span v-if="self?.product">{{ productStatusText }}</span>
        <span>名额 {{ self?.productCount ?? 0 }}/{{ self?.quota ?? 1 }}</span>
      </p>
      <van-button
        block
        round
        type="primary"
        :loading="entering"
        @click="handleEnter"
      >
        进入放单工作台
      </van-button>
      <p class="publisher-card-tip">
        工作台与本账号绑定，无需再次登录；若提示登录失效，请回到本页重新进入。
      </p>
    </section>

    <!-- 未开通 / 已停用：说明页 -->
    <template v-else>
      <van-cell-group
        inset
        class="publisher-rules"
      >
        <van-cell
          title="1 个放单名额"
          label="同一时间只能有 1 个产品，下架仍占名额"
          icon="goods-collect-o"
        />
        <van-cell
          title="产品需平台审核"
          label="提交审核通过后才会上架"
          icon="shield-o"
        />
        <van-cell
          title="订单不支持预付款"
          label="放单订单只结算尾款，尾款需批次复核与交款确认"
          icon="balance-o"
        />
        <van-cell
          title="应缴需先结清"
          label="存在未结清应缴时不能新建或上架产品"
          icon="bill-o"
        />
      </van-cell-group>

      <div class="publisher-actions">
        <p
          v-if="status === 'disabled'"
          class="publisher-status is-disabled"
        >
          放单资格已停用，请联系运营
        </p>
        <template v-else>
          <p class="publisher-tip">
            开通需由运营在后台绑定你的用户账号（手机号需与当前账号一致），请联系运营申请。
          </p>
          <van-button
            block
            round
            plain
            type="primary"
            :loading="loading"
            @click="refresh"
          >
            刷新开通状态
          </van-button>
        </template>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { showToast } from 'vant'
import { usePublisherWorkbench } from './composables/usePublisherWorkbench'

const { loading, entering, self, status, loadStatus, enterWorkbench } = usePublisherWorkbench()

const PRODUCT_STATUS_TEXT: Record<string, string> = {
  published: '在售',
  draft: '待审核',
  offline: '已下架',
  admin_offline: '已被平台下架',
}

const productStatusText = computed(() => {
  const current = self.value?.product?.status
  return current ? PRODUCT_STATUS_TEXT[current] || current : ''
})

const refresh = () => {
  void loadStatus()
}

const handleEnter = async () => {
  try {
    await enterWorkbench()
  } catch (error) {
    showToast((error as Error).message)
  }
}

onMounted(() => {
  void loadStatus()
})
</script>

<style scoped lang="scss">
.publisher-page {
  min-height: 100%;
  padding-bottom: calc(24px + env(safe-area-inset-bottom));
  background-color: var(--paper);
}

.publisher-header {
  padding: 20px 16px 12px;

  h1 {
    margin: 0;
    font-size: 20px;
    font-weight: 700;
    color: var(--ink);
  }

  p {
    margin: 6px 0 0;
    font-size: 13px;
    line-height: 1.5;
    color: var(--ink-2);
  }
}

.publisher-card {
  margin: 8px 14px 0;
  padding: 18px 16px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--surface);
}

.publisher-card-label {
  margin: 0;
  font-size: 12px;
  color: var(--muted);
}

.publisher-card-title {
  margin: 6px 0 0;
  font-size: 17px;
  font-weight: 700;
  color: var(--ink);
  word-break: break-all;
}

.publisher-card-meta {
  display: flex;
  gap: 12px;
  margin: 8px 0 16px;
  font-size: 12px;
  color: var(--muted);
}

.publisher-card-tip {
  margin: 12px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--muted);
}

.publisher-rules {
  margin-top: 4px;

  :deep(.van-cell__left-icon) {
    color: var(--brand);
    font-size: 19px;
    margin-right: 8px;
  }

  :deep(.van-cell) {
    font-size: 13px;
    font-weight: 500;
  }
}

.publisher-actions {
  margin: 20px 14px 0;
}

.publisher-tip,
.publisher-status {
  margin: 0 0 12px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--ink-2);
  text-align: center;
}

.publisher-status.is-disabled {
  color: var(--danger);
}

@include desktop {
  .publisher-page {
    max-width: 640px;
    margin: 0 auto;
  }
}
</style>
