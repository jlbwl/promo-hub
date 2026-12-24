<template>
  <!-- 收款信息弹层：与「修改密码 / 关于我们 / 联系客服」同一交互，不再单独占一个二级页面 -->
  <van-popup
    :show="visible"
    position="bottom"
    round
    teleport="body"
    class="payment-popup"
    :close-on-click-overlay="false"
    :style="popupStyle"
  >
    <div class="payment-dialog">
      <div class="dialog-header">
        <h3>收款信息</h3>
        <van-icon
          name="cross"
          class="dialog-close"
          @click="requestClose"
        />
      </div>

      <div class="dialog-body">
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
          <!-- 团队名称只读展示；收款人名字与支付宝号码可编辑但点「验证提交」才生效 -->
          <div class="info-cards">
            <van-cell-group
              inset
              class="info-card"
            >
              <div class="readonly-row">
                <span class="readonly-label">
                  团队名称
                  <em class="readonly-tag">只读</em>
                </span>
                <span class="readonly-value">{{ teamName || '未填写' }}</span>
              </div>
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
            <!-- 收款方式说明：仅展示，不参与任何校验 -->
            <p class="payment-tip">
              以下收款方式预留至少提交1个,建议优先顺序:支付宝号&gt;支付宝收款码&gt;微信收款码,最终结算路径以实际打款为准.
            </p>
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
                    :accept="PAYMENT_IMAGE_UPLOAD.accept"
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
                    :accept="PAYMENT_IMAGE_UPLOAD.accept"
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
        </template>
      </div>

      <div class="dialog-footer">
        <van-button
          type="primary"
          block
          :loading="saving"
          :disabled="!dirty"
          @click="openVerifyDialog"
        >
          验证提交
        </van-button>
      </div>
    </div>

    <!-- 短信验证：验证通过拿到一次性凭证后，才上传收款码并提交全部修改 -->
    <van-popup
      v-model:show="verifyVisible"
      position="bottom"
      round
      teleport="body"
      class="verify-popup"
      :close-on-click-overlay="false"
      :style="verifyPopupStyle"
    >
      <div class="verify-panel">
        <p class="verify-title">
          短信验证
        </p>
        <p class="verify-desc">
          验证码将发送至 {{ phoneMasked || '当前账号手机号' }}
        </p>
        <van-field
          v-model="smsCode"
          type="digit"
          maxlength="6"
          placeholder="请输入 6 位验证码"
          class="verify-code"
          :border="false"
        />
        <p
          v-if="verifyError"
          class="verify-error"
        >
          {{ verifyError }}
        </p>
        <div class="verify-actions">
          <van-button
            block
            plain
            :loading="sendingCode"
            :disabled="countdown > 0"
            @click="handleSendCode"
          >
            {{ countdown > 0 ? `${countdown}s 后重发` : '发送验证码' }}
          </van-button>
          <van-button
            block
            type="primary"
            :loading="verifying"
            :disabled="smsCode.length !== 6"
            @click="handleVerifiedSubmit"
          >
            验证并提交
          </van-button>
        </div>
        <button
          type="button"
          class="verify-cancel"
          @click="closeVerify"
        >
          取消
        </button>
      </div>
    </van-popup>
  </van-popup>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { showConfirmDialog, showImagePreview, showToast, type UploaderFileListItem } from 'vant'
import { get, post, put } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { logger } from '@promo/shared/utils/logger'
import { PAYMENT_IMAGE_UPLOAD } from '@promo/shared/utils/constants'

type QrType = 'alipay' | 'wechat'

interface PaymentQrView {
  fileId: string
  url: string
}

interface PaymentCardView {
  teamName: string
  contactName: string
  alipayAccount: string
  /** 历史遗留字段，服务端仍会下发；弹层已不展示也不提交，保持存量值不变 */
  cardNo: string
  /** 脱敏手机号：后端下发，前端不持有完整号码 */
  phoneMasked: string
  alipayQr: PaymentQrView | null
  wechatQr: PaymentQrView | null
}

/** 仅存在内存里的待保存图片：保存前不写库，关闭/取消直接丢弃 */
interface PendingQr {
  file: File
  previewUrl: string
}

const QR_TYPES: QrType[] = ['alipay', 'wechat']
const QR_LABELS: Record<QrType, string> = { alipay: '支付宝', wechat: '微信' }
const ALLOWED_IMAGE_TYPES: readonly string[] = PAYMENT_IMAGE_UPLOAD.mimeTypes
const MAX_IMAGE_SIZE = PAYMENT_IMAGE_UPLOAD.maxSize
/** 键盘高度超过该阈值才认为弹出了原生键盘 */
const KEYBOARD_MIN_OFFSET = 80

const visible = ref(false)
const loading = ref(true)
const loadError = ref('')
const saving = ref(false)
/** 原生键盘弹起时把弹层顶到可视区底部，避免底部提交按钮被遮住 */
const keyboardOffset = ref(0)

/** 脱敏手机号：由后端下发，前端不持有完整号码 */
const phoneMasked = ref('')

/** 短信验证弹窗状态 */
const verifyVisible = ref(false)
const smsCode = ref('')
const verifyError = ref('')
const sendingCode = ref(false)
const verifying = ref(false)
const countdown = ref(0)
const VERIFY_COUNTDOWN_SECONDS = 60
let countdownTimer: ReturnType<typeof setInterval> | null = null

const teamName = ref('')
const form = reactive({ contactName: '', alipayAccount: '' })
/** 服务端最近一次落库的值：用于脏状态对比与保存后回显 */
const server = ref<PaymentCardView | null>(null)
const pending = reactive<Record<QrType, PendingQr | null>>({ alipay: null, wechat: null })
/** 待保存的删除标记：保存时把对应 fileId 置空 */
const removed = reactive<Record<QrType, boolean>>({ alipay: false, wechat: false })
// 上传组件自身的文件列表：每次选择后清空，否则 max-count=1 会挡住再次选择
const fileLists = reactive<Record<QrType, UploaderFileListItem[]>>({ alipay: [], wechat: [] })

/** 弹层高度跟随键盘：键盘弹起时整体上移并压缩，底部按钮始终可见 */
const popupStyle = computed(() => ({
  bottom: `${keyboardOffset.value}px`,
  maxHeight: `calc(100dvh - ${keyboardOffset.value}px - 8px)`,
}))

/** 短信验证是独立弹层，同样跟随键盘 */
const verifyPopupStyle = computed(() =>
  keyboardOffset.value ? { bottom: `${keyboardOffset.value}px` } : undefined
)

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
  phoneMasked.value = card.phoneMasked || ''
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
  showToast('已选择，点「验证提交」后生效')
}

/** 删除同样只改本地状态，提交时才把 fileId 置空 */
const handleRemove = (type: QrType) => {
  if (pending[type]) {
    clearPending(type)
    showToast('已移除未保存的图片')
    return
  }
  if (removed[type]) return
  removed[type] = true
  showToast('已移除，点「验证提交」后生效')
}

/** 关闭前确认：未保存的字段与图片都会丢失，不做任何自动保存 */
const confirmDiscard = async (): Promise<boolean> => {
  if (!dirty.value) return true
  try {
    await showConfirmDialog({
      title: '放弃未保存的修改？',
      message: '字段修改与收款码变更尚未保存，关闭后将丢失。',
      confirmButtonText: '关闭',
      cancelButtonText: '继续编辑',
      confirmButtonColor: '#9C382D',
    })
    return true
  } catch {
    return false
  }
}

/** 关闭弹层：清掉短信验证与本地暂存的图片，下次打开重新拉取 */
const close = () => {
  visible.value = false
  verifyVisible.value = false
  verifyError.value = ''
  smsCode.value = ''
  stopCountdown()
  countdown.value = 0
  QR_TYPES.forEach(clearPending)
}

const requestClose = async () => {
  if (saving.value || verifying.value) return
  if (!(await confirmDiscard())) return
  close()
}

const syncKeyboardOffset = () => {
  const viewport = window.visualViewport
  if (!viewport) return
  const offset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
  keyboardOffset.value = offset > KEYBOARD_MIN_OFFSET ? offset : 0
}

const stopCountdown = () => {
  if (countdownTimer) {
    clearInterval(countdownTimer)
    countdownTimer = null
  }
}

const startCountdown = () => {
  stopCountdown()
  countdown.value = VERIFY_COUNTDOWN_SECONDS
  countdownTimer = setInterval(() => {
    countdown.value -= 1
    if (countdown.value <= 0) stopCountdown()
  }, 1000)
}

/** 打开短信验证：弹层里的未提交改动原样保留，取消后仍可继续编辑 */
const openVerifyDialog = () => {
  if (saving.value || !dirty.value) return
  verifyError.value = ''
  smsCode.value = ''
  verifyVisible.value = true
}

/** 取消验证只关闭弹窗，不改动本地暂存 */
const closeVerify = () => {
  if (verifying.value) return
  verifyVisible.value = false
  verifyError.value = ''
  stopCountdown()
  countdown.value = 0
}

/** 发送验证码：手机号由后端从登录态取，前端只展示脱敏号码 */
const handleSendCode = async () => {
  if (sendingCode.value || countdown.value > 0) return
  sendingCode.value = true
  verifyError.value = ''
  try {
    await post('/users/me/payment-sms/send', {})
    startCountdown()
    showToast('验证码已发送')
  } catch (error) {
    logger.warn('收款信息验证码发送失败', error)
    verifyError.value = getErrorMessage(error, '验证码发送失败，请稍后重试')
  } finally {
    sendingCode.value = false
  }
}

/**
 * 校验验证码换取一次性凭证，再提交全部修改（字段 + 两张码）。
 * 失败留在弹窗内并保留输入；取消则一切未提交内容都不落库。
 */
const handleVerifiedSubmit = async () => {
  if (verifying.value || smsCode.value.length !== 6) return
  verifying.value = true
  saving.value = true
  verifyError.value = ''
  try {
    const verifyRes = await post<{ verifyToken: string }>('/users/me/payment-verify', {
      code: smsCode.value,
    })
    const verifyToken = verifyRes.data?.verifyToken
    if (!verifyToken) throw new Error('验证失败，请重新获取验证码')
    smsCode.value = ''
    await submitChanges(verifyToken)
    verifyVisible.value = false
    stopCountdown()
    countdown.value = 0
    showToast('已提交')
  } catch (error) {
    logger.warn('收款信息验证提交失败', error)
    verifyError.value = getErrorMessage(error, '提交失败，请稍后重试')
    stopCountdown()
    countdown.value = 0
  } finally {
    verifying.value = false
    saving.value = false
  }
}

/**
 * 提交：先把暂存的图片逐侧上传（上传时携带同一验证凭证），再用一次 PUT 提交字段与两张码；
 * 服务端校验失败会原样返回原因，本地输入与暂存保持不变。
 */
const submitChanges = async (verifyToken: string) => {
  let alipayFileId = removed.alipay ? '' : server.value?.alipayQr?.fileId || ''
  let wechatFileId = removed.wechat ? '' : server.value?.wechatQr?.fileId || ''

  for (const type of QR_TYPES) {
    const staged = pending[type]
    if (!staged) continue
    const payload = new FormData()
    payload.append('file', staged.file)
    payload.append('verifyToken', verifyToken)
    const uploaded = await post<PaymentQrView>(
      `/users/me/payment-qrcode?type=${type}`,
      payload
    )
    if (!uploaded.data) throw new Error('收款码上传失败')
    if (type === 'alipay') alipayFileId = uploaded.data.fileId
    else wechatFileId = uploaded.data.fileId
    // 上传接口已把新图挂到卡片：清掉本地暂存，重试提交时不会重复上传
    clearPending(type)
    if (server.value) {
      server.value = type === 'alipay'
        ? { ...server.value, alipayQr: uploaded.data }
        : { ...server.value, wechatQr: uploaded.data }
    }
  }

  // 不提交 cardNo：该字段已从前端移除，服务端按「未传即保留原值」处理，避免清空存量数据
  const res = await put<PaymentCardView>('/users/me/payment-card', {
    contactName: form.contactName.trim(),
    alipayAccount: form.alipayAccount.trim(),
    alipayQrFileId: alipayFileId,
    wechatQrFileId: wechatFileId,
    verifyToken,
  })
  if (res.data) applyCard(res.data)
}

/** 打开弹层：每次打开重新拉取，保持与服务端一致 */
const open = () => {
  verifyVisible.value = false
  verifyError.value = ''
  smsCode.value = ''
  stopCountdown()
  countdown.value = 0
  visible.value = true
  void loadCard()
}

defineExpose({ open })

onMounted(() => {
  window.visualViewport?.addEventListener('resize', syncKeyboardOffset)
  window.visualViewport?.addEventListener('scroll', syncKeyboardOffset)
})

onBeforeUnmount(() => {
  window.visualViewport?.removeEventListener('resize', syncKeyboardOffset)
  window.visualViewport?.removeEventListener('scroll', syncKeyboardOffset)
  stopCountdown()
  QR_TYPES.forEach((type) => clearPending(type))
})
</script>

<style scoped lang="scss">
.payment-popup {
  overflow: hidden;
}

.payment-dialog {
  display: flex;
  flex-direction: column;
  max-height: inherit;
  background: var(--surface);
}

.dialog-header {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  padding: 18px 20px;
  background: var(--mast);

  h3 {
    margin: 0;
    font-size: 17px;
    font-weight: 650;
    color: var(--mast-ink);
  }

  :deep(.van-icon) {
    padding: 4px;
    font-size: 20px;
    color: var(--mast-muted);
    cursor: pointer;
    transition: all 0.2s;

    &:hover {
      color: var(--mast-ink);
      transform: rotate(90deg);
    }
  }
}

.dialog-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-bottom: calc(16px + env(safe-area-inset-bottom));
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

/* 团队名称只读展示，收款人名字/支付宝号码可编辑 */
.info-cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 14px 14px 0;
}

.payment-tip {
  margin: 0 2px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--muted);
  overflow-wrap: anywhere;
}

/* 团队名称是只读信息：纯文本排版，不使用输入框外观 */
.readonly-row {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-height: 44px;
  padding: 12px 16px;
  box-sizing: border-box;
}

.readonly-label {
  display: inline-flex;
  flex: 0 0 auto;
  min-width: 84px;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  line-height: 20px;
  color: var(--text-2);
}

.readonly-tag {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--paper);
  color: var(--muted);
  font-size: 10px;
  font-style: normal;
  line-height: 1.4;
  white-space: nowrap;
}

.readonly-value {
  flex: 1;
  min-width: 0;
  font-size: 16px;
  line-height: 20px;
  color: var(--text-1);
  text-align: right;
  overflow-wrap: anywhere;
  word-break: break-word;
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
  margin: 0 0 10px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-1);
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

.dialog-footer {
  flex: 0 0 auto;
  padding: 10px 14px calc(10px + env(safe-area-inset-bottom));
  border-top: 1px solid var(--line);
  background: var(--surface);

  :deep(.van-button) {
    height: 44px;
    font-size: 14px;
  }
}

.verify-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 18px 16px calc(16px + env(safe-area-inset-bottom));
}

.verify-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-1);
}

.verify-desc {
  margin: 0;
  font-size: 12px;
  color: var(--text-2);
}

.verify-code {
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: var(--paper);

  :deep(.van-field__control) {
    min-height: 44px;
    font-size: 16px;
  }
}

.verify-error {
  margin: 0;
  font-size: 12px;
  color: var(--danger);
}

.verify-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;

  :deep(.van-button) {
    height: 44px;
    font-size: 14px;
  }
}

.verify-cancel {
  min-height: 44px;
  border: none;
  background: transparent;
  font-size: 13px;
  color: var(--text-2);
  cursor: pointer;
}

@include desktop {
  .info-cards,
  .qr-section {
    max-width: 640px;
    margin-right: auto;
    margin-left: auto;
  }

  .dialog-body {
    padding-bottom: 16px;
  }

  .dialog-footer {
    padding-bottom: 10px;
  }
}
</style>
