<template>
  <div class="join-page">
    <div class="join-card">
      <div class="join-header">
        <h2>渠道经理入驻申请</h2>
        <p>提交资料后由平台审核，审核通过即可用该手机号接收验证码登录渠道经理后台</p>
      </div>

      <template v-if="submitted">
        <el-result
          icon="success"
          title="申请已提交"
          :sub-title="`我们会尽快审核，通过后请使用 ${maskedPhone} 接收短信验证码登录渠道经理后台`"
        >
          <template #extra>
            <el-button
              type="primary"
              @click="goStatus"
            >
              查询入驻进度
            </el-button>
            <el-button @click="goLogin">
              前往登录
            </el-button>
          </template>
        </el-result>
      </template>

      <el-form
        v-else
        ref="formRef"
        :model="form"
        :rules="rules"
        label-position="top"
        class="join-form"
        @submit.prevent
      >
        <el-form-item
          label="法人实名手机号"
          prop="phone"
        >
          <el-input
            v-model="form.phone"
            placeholder="请输入法人实名认证的手机号"
            maxlength="11"
            size="large"
          />
        </el-form-item>

        <el-form-item
          label="渠道名称（选填）"
          prop="teamName"
        >
          <el-input
            v-model="form.teamName"
            placeholder="期望的渠道名称，审核通过后可在后台修改"
            maxlength="200"
            size="large"
          />
        </el-form-item>

        <el-form-item
          label="营业执照"
          required
        >
          <el-upload
            class="doc-uploader"
            drag
            :auto-upload="false"
            :show-file-list="false"
            accept="image/jpeg,image/png,image/webp"
            :disabled="submitting"
            :on-change="(file: UploadFile) => handlePick('license', file)"
          >
            <img
              v-if="previews.license"
              :src="previews.license"
              class="doc-preview"
              alt="营业执照预览"
            >
            <template v-else>
              <div class="doc-placeholder">
                <div class="doc-title">
                  {{ uploadTitle('营业执照') }}
                </div>
                <div class="doc-tip">
                  支持 JPG / PNG / WEBP，单张不超过 10MB
                </div>
              </div>
            </template>
          </el-upload>
        </el-form-item>

        <el-form-item
          label="法人身份证头像页"
          required
        >
          <el-upload
            class="doc-uploader"
            drag
            :auto-upload="false"
            :show-file-list="false"
            accept="image/jpeg,image/png,image/webp"
            :disabled="submitting"
            :on-change="(file: UploadFile) => handlePick('idCard', file)"
          >
            <img
              v-if="previews.idCard"
              :src="previews.idCard"
              class="doc-preview"
              alt="法人身份证头像页预览"
            >
            <template v-else>
              <div class="doc-placeholder">
                <div class="doc-title">
                  {{ uploadTitle('法人身份证头像页') }}
                </div>
                <div class="doc-tip">
                  支持 JPG / PNG / WEBP，单张不超过 10MB
                </div>
              </div>
            </template>
          </el-upload>
        </el-form-item>

        <div class="join-note">
          证照仅用于平台资质审核，存放于私有目录，仅审核人员可查看。
        </div>

        <el-button
          type="primary"
          size="large"
          class="submit-btn"
          :loading="submitting"
          :disabled="submitting"
          @click="handleSubmit"
        >
          {{ submitting ? '提交中...' : '提交申请' }}
        </el-button>
      </el-form>

      <p
        v-if="!submitted"
        class="join-query"
      >
        已提交过申请？
        <el-link
          type="primary"
          :underline="false"
          @click="goStatus"
        >
          查询入驻进度
        </el-link>
      </p>
    </div>

    <IcpFooter
      :icp-number="icpNumber"
      class="join-icp"
    />
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import { ElMessage, type FormInstance, type FormRules, type UploadFile } from 'element-plus'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { DEFAULT_ICP_NUMBER, PHONE_PATTERN } from '@promo/shared/utils/constants'
import { maskPhone } from '@promo/shared'
import IcpFooter from '@promo/shared/components/IcpFooter.vue'
import { submitJoinApplication } from './api'

const router = useRouter()
const { isMobile } = useIsMobile()
const icpNumber = import.meta.env.VITE_ICP_NUMBER || DEFAULT_ICP_NUMBER

const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const MAX_SIZE = 10 * 1024 * 1024

const formRef = ref<FormInstance>()
const form = reactive({ phone: '', teamName: '' })
const rules: FormRules = {
  phone: [
    { required: true, message: '请输入法人实名手机号', trigger: 'blur' },
    { pattern: PHONE_PATTERN, message: '请输入正确的手机号', trigger: 'blur' }
  ],
  teamName: [{ max: 200, message: '渠道名称最多 200 个字符', trigger: 'blur' }]
}

/** 移动端没有拖拽，文案只提示点击 */
const uploadTitle = (label: string): string => (isMobile.value ? `点击上传${label}` : `点击或拖拽上传${label}`)

const licenseFile = ref<File | null>(null)
const idCardFile = ref<File | null>(null)
const previews = reactive<{ license: string; idCard: string }>({ license: '', idCard: '' })

const submitting = ref(false)
const submitted = ref(false)
const maskedPhone = ref('')
/** 保留提交时的手机号，用于跳转进度查询时预填 */
const submittedPhone = ref('')

/** 释放预览图的 ObjectURL，避免反复换图造成内存泄漏 */
const setPreview = (kind: 'license' | 'idCard', url: string): void => {
  if (previews[kind]) URL.revokeObjectURL(previews[kind])
  previews[kind] = url
}

const handlePick = (kind: 'license' | 'idCard', uploadFile: UploadFile): void => {
  const raw = uploadFile.raw
  if (!raw) return
  const label = kind === 'license' ? '营业执照' : '法人身份证头像页'

  if (!ALLOWED_TYPES.includes(raw.type)) {
    ElMessage.warning(`${label}仅支持 JPG / PNG / WEBP 图片`)
    return
  }
  if (raw.size > MAX_SIZE) {
    ElMessage.warning(`${label}大小不能超过 10MB，请压缩后重试`)
    return
  }

  if (kind === 'license') licenseFile.value = raw
  else idCardFile.value = raw
  setPreview(kind, URL.createObjectURL(raw))
}

const handleSubmit = async (): Promise<void> => {
  // 防重复提交：提交中直接忽略后续点击（服务端另有 pending 唯一索引兜底）
  if (submitting.value) return
  if (!formRef.value) return

  try {
    await formRef.value.validate()
  } catch {
    return
  }

  if (!licenseFile.value) {
    ElMessage.warning('请上传营业执照')
    return
  }
  if (!idCardFile.value) {
    ElMessage.warning('请上传法人身份证头像页')
    return
  }

  submitting.value = true
  try {
    const phone = form.phone.trim()
    await submitJoinApplication({
      phone,
      teamName: form.teamName.trim(),
      license: licenseFile.value,
      idCard: idCardFile.value,
    })
    maskedPhone.value = maskPhone(phone)
    submittedPhone.value = phone
    submitted.value = true
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '提交失败，请稍后重试'))
  } finally {
    submitting.value = false
  }
}

const goLogin = (): void => {
  void router.push('/login')
}

/** 入驻进度查询：带上当前手机号（提交成功页用提交值，表单页用已填值） */
const goStatus = (): void => {
  const target = submittedPhone.value || form.phone.trim()
  void router.push({ path: '/join/status', query: target ? { phone: target } : undefined })
}

onBeforeUnmount(() => {
  if (previews.license) URL.revokeObjectURL(previews.license)
  if (previews.idCard) URL.revokeObjectURL(previews.idCard)
})
</script>

<style lang="scss" scoped>
.join-page {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: 100vh;
  min-height: 100dvh;
  padding: 16px 0 calc(16px + env(safe-area-inset-bottom));
  box-sizing: border-box;
  background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
}

.join-card {
  width: min(520px, calc(100% - 32px));
  margin: auto;
  padding: 32px 36px;
  background: #fff;
  border-radius: 12px;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.3);
}

.join-header {
  margin-bottom: 20px;
  text-align: center;

  h2 {
    margin-bottom: 8px;
    color: #303133;
    font-size: 22px;
  }

  p {
    color: #909399;
    font-size: 13px;
    line-height: 20px;
  }
}

.join-form {
  :deep(.el-form-item__label) {
    font-weight: 600;
  }
}

.doc-uploader {
  width: 100%;

  :deep(.el-upload) {
    width: 100%;
  }

  :deep(.el-upload-dragger) {
    width: 100%;
    padding: 12px;
  }
}

.doc-placeholder {
  padding: 12px 0;
}

.doc-title {
  color: #606266;
  font-size: 14px;
}

.doc-tip {
  margin-top: 4px;
  color: #a8abb2;
  font-size: 12px;
}

.doc-preview {
  display: block;
  width: 100%;
  max-height: 180px;
  object-fit: contain;
  border-radius: 6px;
}

.join-note {
  margin: 4px 0 16px;
  color: #909399;
  font-size: 12px;
  line-height: 18px;
}

.join-query {
  margin: 14px 0 0;
  color: #909399;
  font-size: 12px;
  text-align: center;
}

.submit-btn {
  width: 100%;
}

.join-icp {
  flex: none;
  width: 100%;
  margin-top: 16px;
}

@media (max-width: 768px) {
  .join-card {
    padding: 24px 20px;
  }

  /* 表单较长，提交按钮贴住视口底部，滚到任意位置都能提交 */
  .submit-btn {
    position: sticky;
    bottom: 12px;
    z-index: 2;
    width: 100%;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.12);
  }
}
</style>
