<template>
  <el-dialog
    v-model="visible"
    title="渠道经理入驻海报"
    width="420px"
    append-to-body
  >
    <div
      v-loading="loading"
      class="poster-body"
    >
      <img
        v-if="posterUrl"
        :src="posterUrl"
        alt="渠道经理入驻邀请海报"
        class="poster-image"
      >
      <p class="poster-tip">
        海报含两个二维码：左侧扫码提交入驻申请，右侧供已入驻渠道经理登录后台，可直接转发给渠道经理。
      </p>
    </div>
    <template #footer>
      <el-button
        size="small"
        @click="copyText(joinUrl, '入驻申请链接已复制')"
      >
        复制申请链接
      </el-button>
      <el-button
        size="small"
        @click="copyText(inviteUrl, '邀请落地页链接已复制')"
      >
        复制落地页
      </el-button>
      <el-button
        size="small"
        type="primary"
        :disabled="!posterUrl"
        @click="downloadPoster"
      >
        下载海报
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import { logger } from '@promo/shared/utils/logger'
import { copyWithFallback } from './clipboard'
import { POSTER_FILE_NAME, buildManagerInvitePoster } from './invitePoster'

const props = defineProps<{
  joinUrl: string
  loginUrl: string
  inviteUrl: string
}>()

const visible = ref(false)
const loading = ref(false)
const posterUrl = ref('')

/** 打开弹窗并按当前链接生成海报（同一次会话内复用已生成的图） */
const open = async (): Promise<void> => {
  visible.value = true
  if (posterUrl.value || loading.value) return

  loading.value = true
  try {
    posterUrl.value = await buildManagerInvitePoster({
      joinUrl: props.joinUrl,
      loginUrl: props.loginUrl,
    })
  } catch (error) {
    logger.error('[入驻海报] 生成失败:', error)
    ElMessage.error('海报生成失败，请稍后重试')
  } finally {
    loading.value = false
  }
}

const copyText = async (text: string, tip: string): Promise<void> => {
  const copied = await copyWithFallback(text)
  ElMessage[copied ? 'success' : 'warning'](copied ? tip : '复制失败，请手动复制链接')
}

/** dataURL 直接触发下载，文件名带业务含义便于转发时识别 */
const downloadPoster = (): void => {
  if (!posterUrl.value) return
  const link = document.createElement('a')
  link.href = posterUrl.value
  link.download = POSTER_FILE_NAME
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
}

defineExpose({ open })
</script>

<style scoped>
.poster-body {
  display: flex;
  flex-direction: column;
  align-items: center;
  min-height: 200px;
}

.poster-image {
  display: block;
  width: auto;
  max-width: 100%;
  max-height: 56vh;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
}

.poster-tip {
  margin: 10px 0 0;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 18px;
}
</style>
