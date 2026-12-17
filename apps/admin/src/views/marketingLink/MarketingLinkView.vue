<template>
  <div class="marketing-links">
    <el-card
      shadow="never"
      class="summary-card"
    >
      <div class="summary-row">
        <div class="summary-main">
          <div class="summary-title">
            AI 获客推广链接
            <el-tag
              size="small"
              type="info"
            >
              {{ items.length }} 条
            </el-tag>
          </div>
          <div class="summary-hint">
            签名在服务端生成，密钥不下发前端、不写日志；复制链接或下载二维码即可直接投放。
            落地页路径：<span class="mono">/growth-api/p/{活动编号}?ch=…&amp;sig=…</span>
          </div>
        </div>
        <div class="summary-actions">
          <el-button
            :loading="loading"
            @click="load"
          >
            刷新
          </el-button>
          <el-button
            :loading="exporting"
            @click="handleExport"
          >
            导出 CSV
          </el-button>
          <el-button
            type="primary"
            @click="openCreate"
          >
            新建链接
          </el-button>
        </div>
      </div>
    </el-card>

    <el-alert
      v-if="riskCount > 0"
      class="risk-alert"
      type="warning"
      :closable="false"
      :title="`有 ${riskCount} 条链接已过期或即将过期，投放前请先签发新链接`"
    />

    <div class="link-list">
      <div
        v-for="item in items"
        :key="item.id"
        class="link-card"
      >
        <div class="link-head">
          <el-tag size="small">
            {{ item.channelLabel }}
          </el-tag>
          <span class="campaign">{{ item.campaignId }}</span>
          <el-tag
            size="small"
            :type="expiryTagType(item.status)"
          >
            {{ expiryText(item) }}
          </el-tag>
        </div>
        <div class="link-path">
          /growth-api/p/{{ item.slug }}
        </div>
        <div class="link-url">
          {{ item.link }}
        </div>
        <div class="link-meta">
          签名到期：{{ item.expiresAt || '长期有效' }}
          <span class="dot">·</span>
          创建：{{ item.createdAt || '-' }}
          <template v-if="item.createdBy">
            <span class="dot">·</span>
            由 {{ item.createdBy }} 创建
          </template>
        </div>
        <div class="link-actions">
          <el-button
            size="small"
            @click="copyLink(item)"
          >
            复制链接
          </el-button>
          <el-button
            size="small"
            @click="openQr(item)"
          >
            二维码
          </el-button>
        </div>
      </div>
      <div
        v-if="!loading && items.length === 0"
        class="empty"
      >
        暂无链接
      </div>
    </div>

    <el-dialog
      v-model="createVisible"
      title="新建推广链接"
      width="440px"
    >
      <el-form label-width="90px">
        <el-form-item label="渠道">
          <el-select
            v-model="form.channel"
            class="full"
          >
            <el-option
              v-for="option in LEAD_LINK_CHANNELS"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="活动编号">
          <el-input
            v-model="form.campaignId"
            placeholder="如 recruit-2026-12（3-32 位小写字母/数字/下划线/中划线）"
          />
        </el-form-item>
        <el-form-item label="有效期">
          <el-select
            v-model="form.validDays"
            class="full"
          >
            <el-option
              v-for="option in LEAD_LINK_VALID_DAYS"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
        </el-form-item>
      </el-form>
      <div class="dialog-hint">
        提交后由服务端现签，活动编号同时是落地页路径段，创建后不建议再改。
      </div>
      <template #footer>
        <el-button @click="createVisible = false">
          取消
        </el-button>
        <el-button
          type="primary"
          :loading="creating"
          @click="submitCreate"
        >
          生成链接
        </el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="qrVisible"
      title="扫码直达落地页"
      width="360px"
    >
      <div class="qr-body">
        <img
          v-if="qrDataUrl"
          class="qr-image"
          :src="qrDataUrl"
          alt="推广链接二维码"
        >
        <div class="qr-link">
          {{ qrItem?.link }}
        </div>
      </div>
      <template #footer>
        <el-button @click="qrVisible = false">
          关闭
        </el-button>
        <el-button
          type="primary"
          @click="downloadQr"
        >
          下载二维码
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import QRCode from 'qrcode'
import { getErrorMessage } from '@promo/shared/utils/errors'
import {
  LEAD_LINK_CHANNELS,
  LEAD_LINK_VALID_DAYS,
  createMarketingLink,
  exportMarketingLinksCsv,
  fetchMarketingLinks,
  type LeadLinkExpiryStatus,
  type MarketingLinkItem,
} from './api'

/** 与 growth 契约一致的活动编号规则（前端先拦一次，服务端仍会复核） */
const CAMPAIGN_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{2,31}$/

const items = ref<MarketingLinkItem[]>([])
const loading = ref(false)
const exporting = ref(false)
const creating = ref(false)

const createVisible = ref(false)
const form = reactive({
  channel: LEAD_LINK_CHANNELS[0].value,
  campaignId: '',
  validDays: 0,
})

const qrVisible = ref(false)
const qrItem = ref<MarketingLinkItem | null>(null)
const qrDataUrl = ref('')

const riskCount = computed(
  () => items.value.filter((item) => item.status === 'expired' || item.status === 'expiring').length
)

const TAG_TYPE: Record<LeadLinkExpiryStatus, 'info' | 'success' | 'warning' | 'danger'> = {
  never: 'info',
  active: 'success',
  expiring: 'warning',
  expired: 'danger',
}

function expiryTagType(status: LeadLinkExpiryStatus) {
  return TAG_TYPE[status] || 'info'
}

function expiryText(item: MarketingLinkItem): string {
  if (item.status === 'never') return '长期有效'
  if (item.status === 'expired') return '已过期'
  if (item.status === 'expiring') return `即将过期（剩余 ${item.daysLeft} 天）`
  return '有效'
}

function timestamp(): string {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`
}

async function load(): Promise<void> {
  loading.value = true
  try {
    const data = await fetchMarketingLinks()
    items.value = data?.list || []
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '加载推广链接失败'))
  } finally {
    loading.value = false
  }
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 非安全上下文/权限被拒时退回 execCommand
  }

  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    const copied = document.execCommand ? document.execCommand('copy') : false
    document.body.removeChild(textarea)
    return copied
  } catch {
    return false
  }
}

async function copyLink(item: MarketingLinkItem): Promise<void> {
  const copied = await copyText(item.link)
  if (copied) ElMessage.success('链接已复制')
  else ElMessage.error('复制失败，请手动选择链接复制')
}

async function showQr(item: MarketingLinkItem): Promise<void> {
  qrItem.value = item
  // 二维码内容与列表里的链接严格一致：不额外拼接任何参数
  qrDataUrl.value = await QRCode.toDataURL(item.link, { width: 320, margin: 2 })
  qrVisible.value = true
}

async function openQr(item: MarketingLinkItem): Promise<void> {
  try {
    await showQr(item)
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '二维码生成失败'))
  }
}

function downloadQr(): void {
  if (!qrItem.value || !qrDataUrl.value) return
  const anchor = document.createElement('a')
  anchor.href = qrDataUrl.value
  anchor.download = `推广链接_${qrItem.value.channel}_${qrItem.value.campaignId}.png`
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
}

function openCreate(): void {
  form.channel = LEAD_LINK_CHANNELS[0].value
  form.campaignId = ''
  form.validDays = 0
  createVisible.value = true
}

async function submitCreate(): Promise<void> {
  const campaignId = form.campaignId.trim().toLowerCase()
  if (!CAMPAIGN_ID_PATTERN.test(campaignId)) {
    ElMessage.error('活动编号需为 3-32 位小写字母/数字/下划线/中划线，且以字母或数字开头')
    return
  }

  creating.value = true
  try {
    await createMarketingLink({
      channel: form.channel,
      campaignId,
      validDays: form.validDays,
    })
    ElMessage.success('已生成签名链接，可直接复制或下载二维码')
    createVisible.value = false
    await load()
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '生成链接失败'))
  } finally {
    creating.value = false
  }
}

async function handleExport(): Promise<void> {
  if (exporting.value) return
  exporting.value = true
  try {
    const blob = await exportMarketingLinksCsv()
    if (!blob || blob.size === 0) {
      ElMessage.warning('没有可导出的链接')
      return
    }
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `AI获客推广链接_${timestamp()}.csv`
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    setTimeout(() => URL.revokeObjectURL(url), 0)
    ElMessage.success('导出已开始')
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '导出失败'))
  } finally {
    exporting.value = false
  }
}

onMounted(async () => {
  await load()
})
</script>

<style scoped lang="scss">
.marketing-links {
  .summary-card {
    margin-bottom: 16px;
  }

  .summary-row {
    display: flex;
    gap: 16px;
    justify-content: space-between;
    align-items: flex-start;
  }

  .summary-title {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 16px;
    font-weight: 600;
    color: #303133;
  }

  .summary-hint {
    margin-top: 8px;
    font-size: 12px;
    line-height: 20px;
    color: #909399;
  }

  .summary-actions {
    display: flex;
    gap: 8px;
    flex-shrink: 0;
  }

  .risk-alert {
    margin-bottom: 12px;
  }

  .link-list {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .link-card {
    padding: 14px 16px;
    background: #fff;
    border: 1px solid #ebeef5;
    border-radius: 8px;
  }

  .link-head {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .campaign {
    font-size: 15px;
    font-weight: 600;
    color: #303133;
  }

  .link-path {
    margin-top: 8px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    color: #909399;
  }

  .link-url {
    margin-top: 4px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    line-height: 18px;
    color: #409eff;
    word-break: break-all;
  }

  .link-meta {
    margin-top: 8px;
    font-size: 12px;
    color: #909399;
  }

  .link-actions {
    display: flex;
    gap: 8px;
    margin-top: 10px;
  }

  .dot {
    margin: 0 6px;
  }

  .empty {
    padding: 32px 0;
    text-align: center;
    color: #909399;
  }

  .full {
    width: 100%;
  }

  .dialog-hint {
    font-size: 12px;
    line-height: 18px;
    color: #909399;
  }

  .qr-body {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
  }

  .qr-image {
    width: 240px;
    height: 240px;
  }

  .qr-link {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    line-height: 18px;
    color: #606266;
    word-break: break-all;
  }

  .mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }
}

@media (max-width: 768px) {
  .marketing-links {
    .summary-row {
      flex-direction: column;
    }

    .summary-actions {
      width: 100%;
    }

    .link-actions {
      flex-wrap: wrap;
    }
  }
}
</style>
