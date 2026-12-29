<template>
  <div class="product-edit-page">
    <el-card shadow="hover">
      <template #header>
        <div class="flex-between">
          <span>{{ isEdit ? '编辑产品' : '新建产品' }}</span>
          <el-button
            text
            @click="$router.back()"
          >
            <el-icon><ArrowLeft /></el-icon>
            返回
          </el-button>
        </div>
      </template>

      <el-form
        ref="formRef"
        class="product-form"
        :model="form"
        :rules="formRules"
        :label-width="isMobile ? 'auto' : '140px'"
        :label-position="isMobile ? 'top' : 'right'"
      >
        <div class="form-grid">
          <!-- 产品标题 -->
          <el-form-item
            class="grid-title"
            label="产品标题"
            prop="title"
          >
            <el-input
              v-model="form.title"
              placeholder="请输入产品标题"
              maxlength="100"
              show-word-limit
            />
          </el-form-item>

          <!-- 产品分类 -->
          <el-form-item
            class="grid-category"
            label="产品分类"
            prop="category"
          >
            <el-select
              v-model="form.category"
              placeholder="请选择分类"
              style="width: 100%;"
              :loading="categoriesLoading"
              :no-data-text="categoriesError ? '分类加载失败' : '暂无分类'"
            >
              <el-option
                v-for="category in categories"
                :key="category.id"
                :label="category.name"
                :value="category.value"
              />
            </el-select>
            <div
              v-if="categoriesError"
              class="category-load-error"
            >
              <span>分类加载失败，请重试</span>
              <el-button
                link
                type="primary"
                size="small"
                :loading="categoriesLoading"
                @click="fetchCategories"
              >
                重新加载
              </el-button>
            </div>
          </el-form-item>

          <!-- 产品描述 -->
          <el-form-item
            class="grid-description"
            label="产品描述"
            prop="description"
          >
            <RichTextEditor
              ref="richTextRef"
              v-model="form.description"
              placeholder="请输入产品描述，支持图文混排"
              :max-length="5000"
            />
          </el-form-item>

          <!-- 价格与库存 -->
          <el-form-item
            class="grid-price"
            label="渠道价"
            prop="channelPrice"
          >
            <el-input-number
              v-model="form.channelPrice"
              :min="0"
              :precision="2"
              :step="0.01"
              controls-position="right"
              style="width: 100%;"
            />
            <div class="form-tip">
              <template v-if="isEdit && !priceEdited">
                当前用户端推广费 ¥{{ (currentPrice ?? 0).toFixed(2) }}；留空或保持原值即不改价，不会写入渠道价
              </template>
              <template v-else-if="userPrice !== null">
                用户端推广费 ¥{{ (userPrice ?? 0).toFixed(2) }}（渠道价 − {{ channelPriceDiff }} 元，保存后自动计算）
              </template>
              <template v-else>
                用户端推广费 = 渠道价 − {{ channelPriceDiff }} 元，填写后自动计算
              </template>
            </div>
          </el-form-item>
          <el-form-item
            class="grid-stock"
            label="库存（-1 不限量）"
            prop="stock"
          >
            <el-input-number
              v-model="form.stock"
              :min="-1"
              :step="1"
              controls-position="right"
              style="width: 100%;"
              placeholder="-1 表示不限量，0 表示售罄"
            />
          </el-form-item>

          <!-- 单选框组 -->
          <el-form-item
            class="grid-options"
            label="单选框组"
          >
            <OptionGroupEditor
              :options="form.options"
              @add="addOption"
              @copy="copyOption"
              @remove="deleteOption"
              @clear="clearOptions"
              @batch-add="pushOptionLabels"
              @update-field="updateOptionField"
              @qr-upload="handleQrUpload"
            />
          </el-form-item>

          <!-- 封面：统一由系统按标题与分类生成，不提供手动上传入口 -->
          <el-form-item
            class="grid-cover"
            label="封面"
          >
            <AutoCoverPreview
              :cover="form.cover"
              :title="form.title"
              :category="form.category"
              :categories="categories"
            />
          </el-form-item>

          <!-- 用户信息收集：业务规则已改为做单一律必须填写姓名和手机号，无需配置 -->
          <el-form-item
            class="grid-user"
            label="用户信息"
          >
            <div style="width: 100%;">
              <div style="font-size: 12px; color: #909399;">
                用户做单前必须填写姓名和手机号（系统统一要求，无需配置）
              </div>
            </div>
          </el-form-item>

          <!-- 操作按钮 -->
          <el-form-item class="form-actions grid-actions">
            <el-button
              type="primary"
              :loading="saving"
              @click="handleSave"
            >
              {{ saving ? '保存中...' : '保存' }}
            </el-button>
            <el-button @click="$router.back()">
              取消
            </el-button>
          </el-form-item>
        </div>
      </el-form>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { ArrowLeft } from '@element-plus/icons-vue'
import RichTextEditor from '@promo/shared/components/RichTextEditor.vue'
import OptionGroupEditor from './components/OptionGroupEditor.vue'
import AutoCoverPreview from './components/AutoCoverPreview.vue'
import { useProductEdit } from './composables/useProductEdit'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'

const { isMobile } = useIsMobile()

// 富文本编辑器引用
const richTextRef = ref<InstanceType<typeof RichTextEditor>>()

const {
  formRef,
  form,
  formRules,
  channelPriceDiff,
  userPrice,
  priceEdited,
  currentPrice,
  categories,
  categoriesLoading,
  categoriesError,
  fetchCategories,
  isEdit,
  saving,
  addOption,
  updateOptionField,
  handleQrUpload,
  copyOption,
  deleteOption,
  clearOptions,
  pushOptionLabels,
  handleSave,
} = useProductEdit()
</script>

<style lang="scss" scoped>
.product-edit-page {
  // 桌面常规宽度保持原样，宽屏在下方断点内拉宽
  .product-form {
    max-width: 700px;
  }

  .form-tip {
    font-size: 12px;
    color: #909399;
    line-height: 1.4;
    margin-top: 4px;
  }

  // 分类字典加载失败：与下拉框同宽，明确给出重试入口
  .category-load-error {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    margin-top: 4px;
    font-size: 12px;
    line-height: 1.4;
    color: var(--el-color-danger);
  }
}

// 手机：表单项标签置顶，卡片内边距收紧
@media (max-width: 768px) {
  .product-edit-page {
    :deep(.el-card__header) {
      padding: 12px;
    }

    :deep(.el-card__body) {
      padding: 12px;
    }

    :deep(.el-form-item) {
      margin-bottom: 18px;
    }

    :deep(.el-form-item__label) {
      padding-bottom: 6px;
      line-height: 20px;
    }

    // 保存/取消按钮铺满宽度，便于单手操作
    :deep(.form-actions .el-form-item__content) {
      display: flex;
      gap: 10px;

      .el-button {
        flex: 1;
        margin-left: 0;
      }
    }
  }
}

// 宽屏：拉宽表单并用 12 列网格重新分配，避免单列字段被过度拉伸
@media (min-width: 1200px) {
  .product-edit-page {
    .product-form {
      max-width: 1080px;
    }

    .form-grid {
      display: grid;
      grid-template-columns: repeat(12, minmax(0, 1fr));
      column-gap: 20px;
    }

    .form-grid > .el-form-item {
      min-width: 0;
    }

    .grid-title {
      grid-column: span 7;
    }

    .grid-category {
      grid-column: span 5;
    }

    .grid-description,
    .grid-options,
    .grid-actions {
      grid-column: 1 / -1;
    }

    .grid-price,
    .grid-stock {
      grid-column: span 6;
    }

    .grid-cover,
    .grid-user {
      grid-column: span 6;
    }
  }
}
</style>
