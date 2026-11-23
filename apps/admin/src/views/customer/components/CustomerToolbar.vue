<template>
  <el-card
    shadow="never"
    class="customer-toolbar"
  >
    <div class="toolbar-row">
      <!-- 桌面端：搜索框 + 搜索按钮 -->
      <template v-if="!isMobile">
        <div class="filters">
          <el-input
            v-model="keyword"
            class="keyword-input"
            placeholder="搜索团队名称、收款人名字、卡号/备注"
            prefix-icon="Search"
            clearable
            @clear="emit('search')"
            @keyup.enter="emit('search')"
          />
          <el-button
            type="primary"
            icon="Search"
            @click="emit('search')"
          >
            搜索
          </el-button>
        </div>

        <div class="actions">
          <el-button
            type="primary"
            icon="Plus"
            @click="emit('add')"
          >
            新增客户
          </el-button>
          <el-button
            icon="Upload"
            @click="emit('import')"
          >
            批量导入
          </el-button>
          <el-button
            icon="PictureFilled"
            @click="emit('qrcode')"
          >
            批量上传收款码
          </el-button>
          <el-button
            icon="Download"
            @click="emit('export')"
          >
            导出
          </el-button>
          <el-button
            text
            type="primary"
            @click="emit('template')"
          >
            下载模板
          </el-button>
        </div>
      </template>

      <!-- 移动端：搜索框 + 搜索按钮，其余操作 3 列 2 行 -->
      <div
        v-else
        class="mobile-toolbar"
      >
        <div class="mobile-search-bar">
          <el-input
            v-model="keyword"
            placeholder="搜索团队名称、收款人名字、卡号/备注"
            prefix-icon="Search"
            clearable
            @clear="emit('search')"
            @keyup.enter="emit('search')"
          />
          <el-button
            type="primary"
            icon="Search"
            @click="emit('search')"
          >
            搜索
          </el-button>
        </div>

        <div class="mobile-actions">
          <el-button
            type="primary"
            icon="Plus"
            @click="emit('add')"
          >
            新增客户
          </el-button>
          <el-button
            icon="Upload"
            @click="emit('import')"
          >
            批量导入
          </el-button>
          <el-button
            icon="PictureFilled"
            @click="emit('qrcode')"
          >
            批量上传收款码
          </el-button>
          <el-button
            icon="Download"
            @click="emit('export')"
          >
            导出
          </el-button>
          <el-button
            text
            type="primary"
            @click="emit('template')"
          >
            下载模板
          </el-button>
        </div>
      </div>
    </div>
  </el-card>
</template>

<script setup lang="ts">
import { useIsMobile } from '@promo/shared/composables/useIsMobile'

const keyword = defineModel<string>('keyword', { default: '' })

const emit = defineEmits<{
  search: []
  add: []
  import: []
  qrcode: []
  export: []
  template: []
}>()

const { isMobile } = useIsMobile()
</script>

<style lang="scss" scoped>
.customer-toolbar {
  .toolbar-row {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: center;
    justify-content: space-between;
  }

  .filters {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
  }

  .keyword-input {
    width: 260px;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }
}

@media (max-width: 768px) {
  .customer-toolbar {
    .mobile-toolbar {
      width: 100%;
    }

    /* 搜索框 + 搜索按钮：2 列 1 行，触控热区不小于 44px */
    .mobile-search-bar {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 8px;
      align-items: center;

      :deep(.el-input__wrapper) {
        min-height: 44px;
      }

      :deep(.el-button) {
        height: 44px;
        padding: 0 10px;
        font-size: 13px;
      }
    }

    /* 其余 5 个操作按钮：3 列 2 行，第 6 格留空 */
    .mobile-actions {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 8px;
      margin-top: 10px;

      :deep(.el-button) {
        width: 100%;
        height: 44px;
        margin-left: 0;
        padding: 0 2px;
        font-size: 12px;
        white-space: normal;
      }

      /* 窄屏三列空间有限：去掉图标，优先保证文案完整不截断 */
      :deep(.el-button .el-icon) {
        display: none;
      }

      :deep(.el-button > span) {
        white-space: normal;
        line-height: 1.2;
      }
    }
  }
}
</style>
