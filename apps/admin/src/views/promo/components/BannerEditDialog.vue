<template>
  <el-dialog
    :model-value="modelValue"
    :title="isEdit ? '编辑轮播' : '新建轮播'"
    width="640px"
    destroy-on-close
    @update:model-value="handleVisibleChange"
  >
    <el-form
      ref="formRef"
      :model="form"
      :rules="rules"
      label-width="92px"
    >
      <el-form-item
        label="轮播图"
        prop="imageUrl"
      >
        <div class="banner-field">
          <div
            v-if="form.imageUrl"
            class="banner-preview"
            :style="{ backgroundImage: `url(${form.imageUrl})` }"
          />
          <div
            v-else
            class="banner-placeholder"
          >
            2:1 背景图
          </div>
          <div class="banner-actions">
            <el-upload
              :show-file-list="false"
              :http-request="handleImageUpload"
              accept="image/jpeg,image/png,image/webp"
            >
              <el-button
                size="small"
                :loading="uploading"
              >
                {{ form.imageUrl ? '更换图片' : '上传图片' }}
              </el-button>
            </el-upload>
            <span class="tip">自动裁成 1200×600；图上不要写文案，标题由前端叠加</span>
          </div>
        </div>
      </el-form-item>

      <el-form-item
        label="备注"
        prop="title"
      >
        <el-input
          v-model="form.title"
          maxlength="200"
          placeholder="便于后台识别，如：立减金攻略 2026-11"
        />
        <!-- 反馈类型没有关联攻略，首页标题直接取这里的备注 -->
        <div
          v-if="form.linkType === 'feedback'"
          class="tip"
        >
          意见反馈轮播的首页标题会直接使用这里填写的文案，请写成可对外展示的句子
        </div>
      </el-form-item>

      <el-form-item label="点击跳转">
        <el-radio-group v-model="form.linkType">
          <el-radio value="material">
            攻略
          </el-radio>
          <el-radio value="none">
            不可点击
          </el-radio>
          <el-radio value="url">
            外链
          </el-radio>
          <el-radio value="feedback">
            意见反馈
          </el-radio>
        </el-radio-group>
      </el-form-item>

      <el-form-item
        v-if="form.linkType === 'material'"
        label="关联攻略"
        prop="materialId"
      >
        <el-select
          v-model="form.materialId"
          placeholder="只列出已发布的攻略"
          style="width: 100%"
        >
          <el-option
            v-for="item in publishedMaterials"
            :key="item.id"
            :label="item.title"
            :value="item.id"
          />
        </el-select>
      </el-form-item>

      <el-form-item
        v-if="form.linkType === 'url'"
        label="外链地址"
        prop="linkUrl"
      >
        <el-input
          v-model="form.linkUrl"
          placeholder="https://"
        />
      </el-form-item>

      <el-form-item label="排序">
        <el-input-number
          v-model="form.sort"
          :min="0"
          :max="9999"
          controls-position="right"
        />
        <span class="tip inline">数字越小越靠前；新轮播排在既有 3 张静态图之后</span>
      </el-form-item>

      <el-form-item label="状态">
        <el-radio-group v-model="form.status">
          <el-radio value="draft">
            保存为草稿
          </el-radio>
          <el-radio value="published">
            立即上线
          </el-radio>
        </el-radio-group>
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
import type { PromoBannerLinkType, PromoStatus } from '@promo/shared/types'
import {
  createBanner,
  fetchMaterials,
  updateBanner,
  uploadPromoCover,
  type AdminPromoBanner,
  type AdminPromoMaterial,
  type PromoBannerPayload,
} from '../api'

const props = defineProps<{
  modelValue: boolean
  banner: AdminPromoBanner | null
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'saved'): void
}>()

const formRef = ref<FormInstance>()
const saving = ref(false)
const uploading = ref(false)
const publishedMaterials = ref<AdminPromoMaterial[]>([])

const form = reactive<{
  title: string
  imageUrl: string
  linkType: PromoBannerLinkType
  materialId: string | null
  linkUrl: string
  sort: number
  status: PromoStatus
}>({
  title: '',
  imageUrl: '',
  linkType: 'material',
  materialId: null,
  linkUrl: '',
  sort: 0,
  status: 'draft',
})

const isEdit = computed(() => Boolean(props.banner?.id))

const rules: FormRules = {
  imageUrl: [{ required: true, message: '请上传轮播图', trigger: 'change' }],
  materialId: [{ required: true, message: '请选择关联攻略', trigger: 'change' }],
  linkUrl: [{ required: true, message: '请填写外链地址', trigger: 'blur' }],
}

/** 只允许关联已发布攻略；草稿攻略挂上去也没有可看的详情页 */
const loadPublishedMaterials = async () => {
  try {
    const result = await fetchMaterials({ status: 'published', page: 1, pageSize: 100 })
    publishedMaterials.value = result.list
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '加载攻略列表失败'))
  }
}

const fillForm = () => {
  const banner = props.banner
  if (!banner) {
    form.title = ''
    form.imageUrl = ''
    form.linkType = 'material'
    form.materialId = null
    form.linkUrl = ''
    form.sort = 0
    form.status = 'draft'
    formRef.value?.clearValidate()
    return
  }
  form.title = banner.title
  form.imageUrl = banner.imageUrl
  form.linkType = banner.linkType
  form.materialId = banner.materialId
  form.linkUrl = banner.linkUrl
  form.sort = banner.sort
  form.status = banner.status === 'archived' ? 'draft' : banner.status
}

watch(
  () => props.modelValue,
  async (visible) => {
    if (!visible) return
    fillForm()
    await loadPublishedMaterials()
  }
)

const handleVisibleChange = (visible: boolean) => {
  emit('update:modelValue', visible)
}

const handleImageUpload = async (options: UploadRequestOptions) => {
  uploading.value = true
  try {
    const result = await uploadPromoCover(options.file)
    form.imageUrl = result.url
    ElMessage.success('轮播图已上传')
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '上传失败'))
  } finally {
    uploading.value = false
  }
}

const handleSubmit = async () => {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return

  saving.value = true
  try {
    const payload: PromoBannerPayload = {
      title: form.title.trim(),
      imageUrl: form.imageUrl,
      linkType: form.linkType,
      materialId: form.linkType === 'material' ? form.materialId : null,
      linkUrl: form.linkType === 'url' ? form.linkUrl.trim() : '',
      sort: form.sort,
      status: form.status,
    }
    if (props.banner?.id) {
      await updateBanner(props.banner.id, payload)
    } else {
      await createBanner(payload)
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
.banner-field {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}

.banner-preview,
.banner-placeholder {
  width: 200px;
  height: 100px;
  border-radius: 6px;
  background-size: cover;
  background-position: center;
  flex: none;
}

.banner-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px dashed var(--el-border-color);
  color: var(--el-text-color-placeholder);
  font-size: 13px;
}

.banner-actions {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.tip {
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 18px;
}

.tip.inline {
  margin-left: 8px;
}
</style>
