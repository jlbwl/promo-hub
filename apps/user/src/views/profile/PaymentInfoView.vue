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
      <!-- 三个单行卡片：团队名称只读，收款人名字与支付宝号码可编辑但点「保存」才生效 -->
      <div class="info-cards">
        <van-cell-group
          inset
          class="info-card"
        >
          <van-field
            label="团队名称"
            :model-value="teamName || '未填写'"
            readonly
          />
        </van-cell-group>
        <van-cell-group
          inset
          class="info-card"
        >
          <van-field
            v-model="form.contactName"
            label="收款人名字"
            placeholder="未填写"
            maxlength="200"
            clearable
            input-align="right"
          />
        </van-cell-group>
        <van-cell-group
          inset
          class="info-card"
        >
          <van-field
            v-model="form.alipayAccount"
            label="支付宝号码"
            placeholder="未填写（手机号或邮箱）"
            maxlength="200"
            clearable
            input-align="right"
          />
        </van-cell-group>
      </div>

      <div class="qr-section">
        <p class="section-title">
          收款码
        </p>
        <p class="section-tip">
          至少填写一项收款信息；修改与上传都需点「保存」后生效
        </p>

        <div class="qr-grid">
          <div
            v-for="item in qrCards"
            :key="item.type"
            class="qr-card"
          >
            <p class="qr-label">
              {{ item.label }}
            </p>
            <div class="qr-body">
              <img
                v-if="item.url"
                :src="item.url"
                class="qr-image"
                :alt="`${item.label}收款码`"
                @click="preview(item.url)"
              >
              <van-uploader
                v-else
                v-model="fileLists[item.type]"
                :after-read="(list) => handleSelect(list, item.type)"
                :max-count="1"
                :preview-image="false"
                accept="image/png,image/jpeg,image/webp"
                class="qr-uploader"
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
                v-if="item.url"
                v-model="fileLists[item.type]"
                :after-read="(list) => handleSelect(list, item.type)"
                :max-count="1"
                :preview-image="false"
                accept="image/png,image/jpeg,image/webp"
              >
                <span class="qr-action">更换</span>
              </van-uploader>
              <button
                v-if="item.url"
                type="button"
                class="qr-action qr-action--danger"
                @click="handleRemove(item.type)"
              >
                删除
              </button>
            </div>
          </div>
        </div>
      </div>

      <div
        class="footer"
        :style="{ bottom: `${keyboardOffset}px` }"
      >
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
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { onBeforeRouteLeave, useRouter } from 'vue-router'
import { showConfirmDialog, showImagePreview, showToast, type UploaderFileListItem } from 'vant'
import { get, post, put } from '@promo/shared/utils/request'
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

/** 仅存在内存里的待保存图片：保存前不写库，取消/离开直接丢弃 */
interface PendingQr {
  file: File
  previewUrl: string
}

const QR_TYPES: QrType[] = ['alipay', 'wechat']
const QR_LABELS: Record<QrType, string> = { alipay: '支付宝', wechat: '微信' }
const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const MAX_IMAGE_SIZE = 5 * 1024 * 1024
/** 键盘高度超过该阈值才认为弹出了原生键盘 */
const KEYBOARD_MIN_OFFSET = 80

const router = useRouter()

const loading = ref(true)
const loadError = ref('')
const saving = ref(false)
/** 原生键盘弹起时把固定底栏顶到可视区底部，避免保存按钮被遮住 */
const keyboardOffset = ref(0)

const teamName = ref('')
const form = reactive({ contactName: '', alipayAccount: '' })
/** 服务端最近一次落库的值：用于脏状态对比与保存后回显 */
const server = ref<PaymentCardView | null>(null)
const pending = reactive<Record<QrType, PendingQr | null>>({ alipay: null, wechat: null })
/** 待保存的删除标记：保存时把对应 fileId 置空 */
const removed = reactive<Record<QrType, boolean>>({ alipay: false, wechat: false })
// 上传组件自身的文件列表：每次选择后清空，否则 max-count=1 会挡住再次选择
const fileLists = reactive<Record<QrType, UploaderFileListItem[]>>({ alipay: [], wechat: [] })

/** 已落库的字段快照 */
const saved = computed(() => ({
  contactName: server.value?.contactName || '',
  alipayAccount: server.value?.alipayAccount || '',
}))

/** 字段修改、待上传图片、待删除标记都算未保存 */
const dirty = computed(() => {
  if (form.contactName.trim() !== saved.value.contactName) return true
  if (form.alipayAccount.trim() !== saved.value.alipayAccount) return true
  return QR_TYPES.some((type) => Boolean(pending[type]) || removed[type])
})

/** 展示用图片地址：本地暂存 > 已删除 > 服务端 */
const qrUrlOf = (type: QrType): string => {
  if (pending[type]) return pending[type]!.previewUrl
  if (removed[type]) return ''
  const view = type === 'alipay' ? server.value?.alipayQr : server.value?.wechatQr
  return view?.url || ''
}

const qrCards = computed(() =>
  QR_TYPES.map((type) => ({ type, label: QR_LABELS[type], url: qrUrlOf(type) }))
)

const clearPending = (type: QrType) => {
  const staged = pending[type]
  if (staged) URL.revokeObjectURL(staged.previewUrl)
  pending[type] = null
  fileLists[type] = []
}

const applyCard = (card: PaymentCardView) => {
  server.value = card
  teamName.value = card.teamName || ''
  form.contactName = card.contactName || ''
  form.alipayAccount = card.alipayAccount || ''
  QR_TYPES.forEach((type) => {
    clearPending(type)
    removed[type] = false
  })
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

/** 选图只做本地暂存，不发起请求；真正上传发生在保存时 */
const handleSelect = (
  item: UploaderFileListItem | UploaderFileListItem[],
  type: QrType
) => {
  const file = pickFile(item)
  fileLists[type] = []
  if (!file) return
  if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
    showToast('仅支持 JPG/PNG/WEBP 图片')
    return
  }
  if (file.size > MAX_IMAGE_SIZE) {
    showToast('图片不能超过 5MB')
    return
  }
  clearPending(type)
  removed[type] = false
  pending[type] = { file, previewUrl: URL.createObjectURL(file) }
  showToast('已选择，点「保存」后生效')
}

/** 删除同样只改本地状态，保存时才把 fileId 置空 */
const handleRemove = (type: QrType) => {
  if (pending[type]) {
    clearPending(type)
    showToast('已移除未保存的图片')
    return
  }
  if (removed[type]) return
  removed[type] = true
  showToast('已移除，点「保存」后生效')
}

/** 离开前确认：未保存的字段与图片都会丢失，不做任何自动保存 */
const confirmLeave = async (): Promise<boolean> => {
  if (!dirty.value) return true
  try {
    await showConfirmDialog({
      title: '放弃未保存的修改？',
      message: '字段修改与收款码变更尚未保存，离开后将丢失。',
      confirmButtonText: '离开',
      cancelButtonText: '继续编辑',
      confirmButtonColor: '#9C382D',
    })
    return true
  } catch {
    return false
  }
}

onBeforeRouteLeave(confirmLeave)

const handleBeforeUnload = (event: BeforeUnloadEvent) => {
  if (!dirty.value) return
  event.preventDefault()
  event.returnValue = ''
}

const syncKeyboardOffset = () => {
  const viewport = window.visualViewport
  if (!viewport) return
  const offset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
  keyboardOffset.value = offset > KEYBOARD_MIN_OFFSET ? offset : 0
}

/**
 * 保存：先把暂存的图片逐侧上传（上传接口返回 fileId），再用一次 PUT 提交字段与两张码；
 * 失败时保留本地输入与暂存，用户可直接重试。
 */
const handleSave = async () => {
  if (saving.value || !dirty.value) return
  saving.value = true
  try {
    let alipayFileId = removed.alipay ? '' : server.value?.alipayQr?.fileId || ''
    let wechatFileId = removed.wechat ? '' : server.value?.wechatQr?.fileId || ''

    for (const type of QR_TYPES) {
      const staged = pending[type]
      if (!staged) continue
      const payload = new FormData()
      payload.append('file', staged.file)
      const uploaded = await post<PaymentQrView>(
        `/users/me/payment-qrcode?type=${type}`,
        payload
      )
      if (!uploaded.data) throw new Error('收款码上传失败')
      if (type === 'alipay') alipayFileId = uploaded.data.fileId
      else wechatFileId = uploaded.data.fileId
      // 上传接口已把新图挂到卡片：清掉本地暂存，重试保存时不会重复上传
      clearPending(type)
      if (server.value) {
        server.value = type === 'alipay'
          ? { ...server.value, alipayQr: uploaded.data }
          : { ...server.value, wechatQr: uploaded.data }
      }
    }

    const res = await put<PaymentCardView>('/users/me/payment-card', {
      contactName: form.contactName.trim(),
      alipayAccount: form.alipayAccount.trim(),
      alipayQrFileId: alipayFileId,
      wechatQrFileId: wechatFileId,
    })
    if (res.data) applyCard(res.data)
    showToast('已保存')
  } catch (error) {
    logger.warn('收款信息保存失败', error)
    showToast(getErrorMessage(error, '保存失败，请重试'))
  } finally {
    saving.value = false
  }
}

onMounted(() => {
  void loadCard()
  window.addEventListener('beforeunload', handleBeforeUnload)
  window.visualViewport?.addEventListener('resize', syncKeyboardOffset)
  window.visualViewport?.addEventListener('scroll', syncKeyboardOffset)
})

onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', handleBeforeUnload)
  window.visualViewport?.removeEventListener('resize', syncKeyboardOffset)
  window.visualViewport?.removeEventListener('scroll', syncKeyboardOffset)
  QR_TYPES.forEach((type) => clearPending(type))
})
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

/* 三个单行卡片：团队名称只读，收款人名字/支付宝号码可编辑 */
.info-cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 10px 14px 0;
}

.info-card {
  margin: 0;
  border: 1px solid var(--line);

  :deep(.van-field) {
    min-height: 44px;
    background: var(--surface);
  }

  :deep(.van-field__label) {
    width: 84px;
    color: var(--text-2);
    font-size: 13px;
  }

  /* iOS 输入框字号低于 16px 会触发页面自动放大 */
  :deep(.van-field__control) {
    font-size: 16px;
    color: var(--text-1);
  }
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

  .info-cards,
  .qr-section {
    max-width: 640px;
    margin-right: auto;
    margin-left: auto;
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
