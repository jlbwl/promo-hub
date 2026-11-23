<template>
  <el-dialog
    :model-value="modelValue"
    :title="isEdit ? '编辑攻略' : '新建攻略'"
    width="720px"
    top="6vh"
    destroy-on-close
    @update:model-value="handleVisibleChange"
  >
    <el-form
      ref="formRef"
      :model="form"
      :rules="rules"
      label-width="88px"
    >
      <el-form-item
        label="标题"
        prop="title"
      >
        <el-input
          v-model="form.title"
          maxlength="200"
          show-word-limit
          placeholder="如：立减金攻略（该标题会直接叠加在首页轮播上）"
        />
      </el-form-item>

      <el-form-item
        label="摘要"
        prop="summary"
      >
        <el-input
          v-model="form.summary"
          type="textarea"
          :rows="2"
          maxlength="500"
          show-word-limit
          placeholder="选填，用于列表与分享，不参与轮播展示"
        />
      </el-form-item>

      <el-form-item
        label="封面"
        prop="coverImage"
      >
        <div class="cover-field">
          <div
            v-if="form.coverImage"
            class="cover-preview"
            :style="{ backgroundImage: `url(${form.coverImage})` }"
          />
          <div
            v-else
            class="cover-placeholder"
          >
            2:1
          </div>
          <div class="cover-actions">
            <el-upload
              :show-file-list="false"
              :http-request="handleCoverUpload"
              accept="image/jpeg,image/png,image/webp"
            >
              <el-button
                size="small"
                :loading="uploading"
              >
                {{ form.coverImage ? '更换封面' : '上传封面' }}
              </el-button>
            </el-upload>
            <span class="cover-tip">上传后自动裁成 1200×600，图上不要带文字</span>
          </div>
        </div>
      </el-form-item>

      <el-form-item
        label="正文"
        prop="content"
      >
        <RichTextEditor
          v-model="form.content"
          :max-length="20000"
          placeholder="按《立减金攻略》文案填写：是什么、怎么理解、什么情况下能用"
        />
      </el-form-item>

      <el-form-item label="排序">
        <el-input-number
          v-model="form.sort"
          :min="0"
          :max="9999"
          controls-position="right"
        />
        <span class="field-tip">数字越小越靠前</span>
      </el-form-item>

      <el-form-item label="状态">
        <el-radio-group v-model="form.status">
          <el-radio value="draft">
            保存为草稿
          </el-radio>
          <el-radio value="published">
            立即发布
          </el-radio>
        </el-radio-group>
        <div class="field-tip block">
          草稿在用户端不可见；发布后轮播才能引用它。带「待补」占位的内容请勿发布。
        </div>
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button @click="handleVisibleChange(false)">
        取消
      </el-button>
      <el-button
        type="primary"
        :loading="saving"
        @click="handleSubmit"
      >
        保存
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import type { FormInstance, FormRules, UploadRequestOptions } from 'element-plus'
import { getErrorMessage } from '@promo/shared/utils/errors'
import RichTextEditor from '@promo/shared/components/RichTextEditor.vue'
import {
  createMaterial,
  fetchMaterial,
  updateMaterial,
  uploadPromoCover,
  type AdminPromoMaterial,
  type PromoMaterialPayload,
} from '../api'

const props = defineProps<{
  modelValue: boolean
  material: AdminPromoMaterial | null
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'saved'): void
}>()

const formRef = ref<FormInstance>()
const saving = ref(false)
const uploading = ref(false)
const loadingDetail = ref(false)

const form = reactive<PromoMaterialPayload>({
  title: '',
  summary: '',
  coverImage: '',
  content: '',
  sort: 0,
  status: 'draft',
})

const isEdit = computed(() => Boolean(props.material?.id))

const rules: FormRules = {
  title: [{ required: true, message: '请填写标题', trigger: 'blur' }],
}

/** 发布必须齐三样，避免把空攻略挂到轮播上 */
const validatePublishable = (): boolean => {
  if (form.status !== 'published') return true
  if (!form.coverImage) {
    ElMessage.warning('发布前请上传封面')
    return false
  }
  const hasText = form.content.replace(/<[^>]*>/g, '').trim().length > 0
  const hasImage = /<img\s/i.test(form.content)
  if (!hasText && !hasImage) {
    ElMessage.warning('发布前请填写正文')
    return false
  }
  return true
}

const resetForm = () => {
  form.title = ''
  form.summary = ''
  form.coverImage = ''
  form.content = ''
  form.sort = 0
  form.status = 'draft'
  formRef.value?.clearValidate()
}

/** 编辑时重新拉详情，避免列表里没有正文 */
const loadDetail = async (id: string) => {
  loadingDetail.value = true
  try {
    const detail = await fetchMaterial(id)
    form.title = detail.title
    form.summary = detail.summary
    form.coverImage = detail.coverImage
    form.content = detail.content || ''
    form.sort = detail.sort
    form.status = detail.status === 'archived' ? 'draft' : detail.status
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '加载攻略详情失败'))
  } finally {
    loadingDetail.value = false
  }
}

watch(
  () => props.modelValue,
  (visible) => {
    if (!visible) return
    if (props.material?.id) {
      void loadDetail(props.material.id)
    } else {
      resetForm()
    }
  }
)

const handleVisibleChange = (visible: boolean) => {
  emit('update:modelValue', visible)
}

const handleCoverUpload = async (options: UploadRequestOptions) => {
  uploading.value = true
  try {
    const result = await uploadPromoCover(options.file)
    form.coverImage = result.url
    ElMessage.success('封面已上传')
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '封面上传失败'))
  } finally {
    uploading.value = false
  }
}

const handleSubmit = async () => {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  if (!validatePublishable()) return

  saving.value = true
  try {
    const payload: PromoMaterialPayload = { ...form, title: form.title.trim() }
    if (props.material?.id) {
      await updateMaterial(props.material.id, payload)
    } else {
      await createMaterial(payload)
    }
    ElMessage.success('已保存')
    emit('saved')
    emit('update:modelValue', false)
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '保存失败'))
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.cover-field {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}

.cover-preview,
.cover-placeholder {
  width: 160px;
  height: 80px;
  border-radius: 6px;
  background-size: cover;
  background-position: center;
  flex: none;
}

.cover-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px dashed var(--el-border-color);
  color: var(--el-text-color-placeholder);
  font-size: 13px;
}

.cover-actions {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.cover-tip,
.field-tip {
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 18px;
}

.field-tip {
  margin-left: 8px;
}

.field-tip.block {
  margin-left: 0;
  margin-top: 6px;
  width: 100%;
}
</style>
