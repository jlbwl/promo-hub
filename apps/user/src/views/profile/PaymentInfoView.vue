<template>
  <div class="payment-page">
    <van-nav-bar
      title="收款信息"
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
        @click="loadCard"
      >
        重新加载
      </van-button>
    </div>

    <template v-else>
      <div class="team-bar">
        <div class="info-item">
          <span class="team-label">团队名称</span>
          <span class="team-value">{{ teamName || '未填写' }}</span>
        </div>
        <div class="info-item">
          <span class="team-label">收款人名字</span>
          <span class="team-value">{{ contactName || '未填写' }}</span>
        </div>
      </div>

      <van-cell-group
        inset
        class="form-group"
      >
        <van-field
          v-model="alipayAccount"
          label="支付宝号码"
          placeholder="未填写（手机号或邮箱）"
          maxlength="200"
          clearable
          input-align="right"
        />
      </van-cell-group>

      <div class="qr-section">
        <p class="section-title">
          收款码
        </p>
        <p class="section-tip">
          至少填写一项收款信息；上传后立即生效
        </p>

        <div class="qr-grid">
          <div class="qr-card">
            <p class="qr-label">
              支付宝
            </p>
            <div class="qr-body">
              <img
                v-if="alipayQr"
                :src="alipayQr.url"
                class="qr-image"
                alt="支付宝收款码"
                @click="preview(alipayQr.url)"
              >
              <van-uploader
                v-else
                v-model="alipayFiles"
                :after-read="(item) => handleUpload(item, 'alipay')"
                :max-count="1"
                :preview-image="false"
                accept="image/png,image/jpeg,image/webp"
                class="qr-uploader"
                :disabled="uploading !== null"
              >
                <div class="qr-placeholder">
                  <van-icon
                    name="photograph"
                    size="22"
                  />
                  <span>点击上传</span>
                </div>
              </van-uploader>
            </div>
            <div class="qr-actions">
              <van-uploader
                v-if="alipayQr"
                v-model="alipayFiles"
                :after-read="(item) => handleUpload(item, 'alipay')"
                :max-count="1"
                :preview-image="false"
                accept="image/png,image/jpeg,image/webp"
                :disabled="uploading !== null"
              >
                <span class="qr-action">{{ uploading === 'alipay' ? '上传中' : '更换' }}</span>
              </van-uploader>
              <button
                v-if="alipayQr"
                type="button"
                class="qr-action qr-action--danger"
                @click="handleRemove('alipay')"
              >
                删除
              </button>
            </div>
          </div>

          <div class="qr-card">
            <p class="qr-label">
              微信
            </p>
            <div class="qr-body">
              <img
                v-if="wechatQr"
                :src="wechatQr.url"
                class="qr-image"
                alt="微信收款码"
                @click="preview(wechatQr.url)"
              >
              <van-uploader
                v-else
                v-model="wechatFiles"
                :after-read="(item) => handleUpload(item, 'wechat')"
                :max-count="1"
                :preview-image="false"
                accept="image/png,image/jpeg,image/webp"
                class="qr-uploader"
                :disabled="uploading !== null"
              >
                <div class="qr-placeholder">
                  <van-icon
                    name="photograph"
                    size="22"
                  />
                  <span>点击上传</span>
                </div>
              </van-uploader>
            </div>
            <div class="qr-actions">
              <van-uploader
                v-if="wechatQr"
                v-model="wechatFiles"
                :after-read="(item) => handleUpload(item, 'wechat')"
                :max-count="1"
                :preview-image="false"
                accept="image/png,image/jpeg,image/webp"
                :disabled="uploading !== null"
              >
                <span class="qr-action">{{ uploading === 'wechat' ? '上传中' : '更换' }}</span>
              </van-uploader>
              <button
                v-if="wechatQr"
                type="button"
                class="qr-action qr-action--danger"
                @click="handleRemove('wechat')"
              >
                删除
              </button>
            </div>
          </div>
        </div>
      </div>

      <div class="footer">
        <van-button
          type="primary"
          block
          :loading="saving"
          :disabled="!dirty"
          @click="handleSave"
        >
          保存
        </van-button>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { showConfirmDialog, showImagePreview, showToast, type UploaderFileListItem } from 'vant'
import { get, post, put, del } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { logger } from '@promo/shared/utils/logger'

type QrType = 'alipay' | 'wechat'

interface PaymentQrView {
  fileId: string
  url: string
}

interface PaymentCardView {
  teamName: string
  contactName: string
  alipayAccount: string
  alipayQr: PaymentQrView | null
  wechatQr: PaymentQrView | null
}

const router = useRouter()

const loading = ref(true)
const loadError = ref('')
const saving = ref(false)
const uploading = ref<QrType | null>(null)

const teamName = ref('')
// 收款人名字复用 customers.contactName，由团队/管理员维护，本页只读展示
const contactName = ref('')
const alipayAccount = ref('')
const savedAccount = ref('')
const alipayQr = ref<PaymentQrView | null>(null)
const wechatQr = ref<PaymentQrView | null>(null)
// 上传组件自身的文件列表：清空以便失败后重新选择（max-count=1 时不清理会挡住第二次选择）
const alipayFiles = ref<UploaderFileListItem[]>([])
const wechatFiles = ref<UploaderFileListItem[]>([])

const dirty = computed(() => alipayAccount.value.trim() !== savedAccount.value)

const applyCard = (card: PaymentCardView) => {
  teamName.value = card.teamName || ''
  contactName.value = card.contactName || ''
  alipayAccount.value = card.alipayAccount || ''
  savedAccount.value = card.alipayAccount || ''
  alipayQr.value = card.alipayQr
  wechatQr.value = card.wechatQr
}

const loadCard = async () => {
  loading.value = true
  loadError.value = ''
  try {
    const res = await get<PaymentCardView>('/users/me/payment-card')
    if (res.data) applyCard(res.data)
  } catch (error) {
    loadError.value = getErrorMessage(error, '收款信息加载失败')
  } finally {
    loading.value = false
  }
}

const preview = (url: string) => {
  showImagePreview([url])
}

const pickFile = (item: UploaderFileListItem | UploaderFileListItem[]): File | null => {
  const target = Array.isArray(item) ? item[0] : item
  return target?.file || null
}

const handleUpload = async (
  item: UploaderFileListItem | UploaderFileListItem[],
  type: QrType
) => {
  const file = pickFile(item)
  if (!file || uploading.value) return
  if (type === 'alipay') alipayFiles.value = []
  else wechatFiles.value = []

  const allowed = ['image/jpeg', 'image/png', 'image/webp']
  if (!allowed.includes(file.type)) {
    showToast('仅支持 JPG/PNG/WEBP 图片')
    return
  }
  if (file.size > 5 * 1024 * 1024) {
    showToast('图片不能超过 5MB')
    return
  }

  const form = new FormData()
  form.append('file', file)

  uploading.value = type
  try {
    const res = await post<PaymentQrView>(`/users/me/payment-qrcode?type=${type}`, form)
    if (res.data) {
      if (type === 'alipay') alipayQr.value = res.data
      else wechatQr.value = res.data
    }
    showToast('上传成功')
  } catch (error) {
    logger.warn('收款码上传失败', error)
    showToast(getErrorMessage(error, '上传失败，请重试'))
  } finally {
    uploading.value = null
  }
}

const handleRemove = async (type: QrType) => {
  try {
    await showConfirmDialog({
      title: '删除收款码',
      message: '删除后买家将无法看到该收款码，确定删除吗？',
      confirmButtonText: '删除',
      confirmButtonColor: '#9C382D',
    })
  } catch {
    return
  }

  try {
    const res = await del<PaymentCardView>(`/users/me/payment-qrcode/${type}`)
    if (res.data) applyCard(res.data)
    showToast('已删除')
  } catch (error) {
    showToast(getErrorMessage(error, '删除失败，请重试'))
  }
}

const handleSave = async () => {
  if (saving.value || !dirty.value) return
  saving.value = true
  try {
    const res = await put<PaymentCardView>('/users/me/payment-card', {
      alipayAccount: alipayAccount.value.trim(),
      alipayQrFileId: alipayQr.value?.fileId || '',
      wechatQrFileId: wechatQr.value?.fileId || '',
    })
    if (res.data) applyCard(res.data)
    showToast('已保存')
  } catch (error) {
    showToast(getErrorMessage(error, '保存失败，请重试'))
  } finally {
    saving.value = false
  }
}

onMounted(loadCard)
</script>

<style scoped lang="scss">
.payment-page {
  min-height: 100%;
  background-color: var(--paper);
  padding-bottom: calc(88px + env(safe-area-inset-bottom));
}

.state-block {
  display: flex;
  flex-direction: column;
  gap: 12px;
  align-items: center;
  justify-content: center;
  padding: 64px 24px;
}

.state-text {
  margin: 0;
  font-size: 13px;
  color: var(--text-2);
  text-align: center;
}

/* 团队名称与收款人名字：均由团队管理维护，本页只读展示 */
.team-bar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 10px 14px 0;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--surface);
  font-size: 13px;
}

.info-item {
  display: flex;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
}

.team-label {
  color: var(--text-2);
}

.team-value {
  overflow: hidden;
  font-weight: 600;
  color: var(--text-1);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.form-group {
  margin-top: 10px;
  border: 1px solid var(--line);
}

.qr-section {
  margin: 14px 14px 0;
}

.section-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-1);
}

.section-tip {
  margin: 4px 0 10px;
  font-size: 12px;
  color: var(--text-3);
}

.qr-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.qr-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--surface);
}

.qr-label {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-2);
}

.qr-body {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  aspect-ratio: 1 / 1;
  overflow: hidden;
  border-radius: var(--r-sm);
  background: var(--paper);
}

.qr-image {
  width: 100%;
  height: 100%;
  object-fit: contain;
  cursor: zoom-in;
}

.qr-uploader,
.qr-uploader :deep(.van-uploader__input-wrapper) {
  width: 100%;
  height: 100%;
}

.qr-placeholder {
  display: flex;
  flex-direction: column;
  gap: 4px;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  min-height: 96px;
  border: 1px dashed var(--line);
  border-radius: var(--r-sm);
  font-size: 12px;
  color: var(--text-3);
}

.qr-actions {
  display: flex;
  gap: 8px;
  align-items: center;
  min-height: 28px;

  .van-uploader__input-wrapper {
    display: inline-flex;
    align-items: center;
  }
}

.qr-action {
  display: inline-flex;
  align-items: center;
  min-height: 28px;
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: transparent;
  font-size: 12px;
  color: var(--text-1);
  cursor: pointer;
}

.qr-action--danger {
  color: var(--danger);
}

.footer {
  position: fixed;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 10;
  padding: 10px 14px calc(10px + env(safe-area-inset-bottom));
  border-top: 1px solid var(--line);
  background: var(--surface);

  :deep(.van-button) {
    height: 44px;
    font-size: 14px;
  }
}

@include desktop {
  .payment-page {
    padding-bottom: 88px;
  }

  .team-bar,
  .form-group,
  .qr-section {
    max-width: 640px;
    margin-right: auto;
    margin-left: auto;
  }

  .form-group {
    margin-top: 10px;
  }

  .footer {
    left: 50%;
    width: 640px;
    transform: translateX(-50%);
    border: 1px solid var(--line);
    border-bottom: none;
    border-radius: var(--r-md) var(--r-md) 0 0;
  }
}
</style>
