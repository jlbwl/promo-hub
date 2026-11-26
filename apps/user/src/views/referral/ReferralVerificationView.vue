<template>
  <div class="verification-page">
    <van-nav-bar
      title="实名认证"
      left-arrow
      @click-left="router.back()"
    />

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
        @click="load"
      >
        重新加载
      </van-button>
    </div>

    <template v-else>
      <section
        class="status-card"
        :class="`status-${status}`"
      >
        <van-icon
          :name="statusIcon"
          size="28"
        />
        <div class="status-body">
          <p class="status-title">
            实名{{ statusText }}
          </p>
          <p
            v-if="status === 'pending'"
            class="status-desc"
          >
            资料审核中，通过后即可提现
          </p>
          <p
            v-else-if="status === 'rejected'"
            class="status-desc"
          >
            {{ view?.rejectReason || '资料未通过审核，请核对后重新提交' }}
          </p>
          <p
            v-else-if="status === 'approved'"
            class="status-desc"
          >
            审核已通过，提现时使用「收款信息」中的账户
          </p>
          <p
            v-else
            class="status-desc"
          >
            完成实名后才能申请提现
          </p>
        </div>
      </section>

      <section
        v-if="status === 'pending' || status === 'approved'"
        class="info-card"
      >
        <div class="info-row">
          <span class="info-label">真实姓名</span>
          <span class="info-value">{{ view?.realNameMasked || '—' }}</span>
        </div>
        <div class="info-row">
          <span class="info-label">身份证号</span>
          <span class="info-value">{{ view?.idCardMasked || '—' }}</span>
        </div>
      </section>

      <section
        v-if="editable"
        class="form-card"
      >
        <van-field
          v-model="form.realName"
          label="真实姓名"
          placeholder="请输入身份证上的姓名"
          maxlength="20"
          clearable
          input-align="right"
        />
        <van-field
          v-model="form.idCard"
          label="身份证号"
          placeholder="请输入 18 位身份证号"
          maxlength="18"
          clearable
          input-align="right"
        />
        <p class="privacy-tip">
          证件信息加密存储，仅用于实名审核；提现打款账户请在「收款信息」中维护支付宝账号与姓名。
        </p>
        <van-button
          block
          round
          type="primary"
          class="submit-btn"
          :loading="submitting"
          @click="submit"
        >
          提交认证
        </van-button>
      </section>

      <div
        v-if="status === 'approved'"
        class="payment-entry"
      >
        <van-cell
          title="维护收款信息"
          label="提现时按收款信息中的账户打款"
          is-link
          @click="router.push('/profile/payment')"
        />
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { useReferralVerification } from './composables/useReferralVerification'

const router = useRouter()
const { view, form, loading, submitting, loadError, status, statusText, editable, load, submit } =
  useReferralVerification()

const statusIcon = computed(() => {
  if (status.value === 'approved') return 'passed'
  if (status.value === 'pending') return 'clock-o'
  if (status.value === 'rejected') return 'warning-o'
  return 'idcard'
})
</script>

<style scoped lang="scss">
.verification-page {
  min-height: 100%;
  padding-bottom: calc(24px + env(safe-area-inset-bottom));
  background: var(--paper);
}

.state-block {
  display: grid;
  min-height: 50vh;
  color: var(--muted);
  place-content: center;
  justify-items: center;
  gap: 12px;
}

.state-text {
  margin: 0;
  font-size: 12px;
}

.status-card {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  margin: 14px;
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--surface);
  color: var(--brand);

  &.status-approved {
    color: var(--success);
  }

  &.status-rejected {
    color: var(--danger);
  }

  &.status-pending {
    color: var(--warn);
  }
}

.status-body {
  flex: 1;
  min-width: 0;
}

.status-title {
  margin: 2px 0 0;
  font-size: 14px;
  font-weight: 650;
  color: var(--ink);
}

.status-desc {
  margin: 5px 0 0;
  font-size: 10.5px;
  line-height: 1.6;
  color: var(--muted);
}

.info-card,
.form-card {
  margin: 0 14px;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--surface);
}

.info-card {
  padding: 4px 14px;
}

.info-row {
  display: flex;
  justify-content: space-between;
  padding: 12px 0;
  font-size: 12px;
  border-bottom: 1px solid var(--line-soft);

  &:last-child {
    border-bottom: 0;
  }
}

.info-label {
  color: var(--muted);
}

.info-value {
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}

.form-card {
  padding: 8px 0 0;

  :deep(.van-field) {
    font-size: 12px;
  }
}

.privacy-tip {
  margin: 12px 16px 0;
  font-size: 10px;
  line-height: 1.6;
  color: var(--faint);
}

.submit-btn {
  width: calc(100% - 32px);
  height: 42px;
  margin: 14px 16px 16px;
  font-size: 13px;
}

.payment-entry {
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
  .verification-page > :deep(.van-nav-bar),
  .verification-page > :deep(.status-card),
  .verification-page > :deep(.info-card),
  .verification-page > :deep(.form-card),
  .verification-page > :deep(.payment-entry) {
    max-width: 640px;
    margin-right: auto;
    margin-left: auto;
  }
}
</style>