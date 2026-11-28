<template>
  <div class="filter-bar-wrapper">
    <!-- 桌面端：内联筛选，保持原样 -->
    <div
      v-if="!isMobile"
      class="search-bar"
    >
      <el-input
        :model-value="keyword"
        placeholder="搜索产品名称、用户姓名、手机号"
        prefix-icon="Search"
        clearable
        style="width: 300px;"
        @update:model-value="emit('update:keyword', $event)"
        @clear="emit('change')"
        @keyup.enter="emit('change')"
      />
      <el-select
        :model-value="status"
        placeholder="订单状态"
        clearable
        style="width: 140px; margin-left: 12px;"
        @update:model-value="emit('update:status', $event)"
        @change="emit('change')"
      >
        <el-option
          label="全部"
          value=""
        />
        <el-option
          label="待审核"
          value="pending"
        />
        <el-option
          label="已通过"
          value="approved"
        />
        <el-option
          label="待发放"
          value="pending_payment"
        />
        <el-option
          label="已发放"
          value="settled"
        />
      </el-select>
      <el-select
        :model-value="manager"
        placeholder="筛选经理"
        clearable
        style="width: 160px; margin-left: 12px;"
        @update:model-value="emit('update:manager', $event)"
        @change="emit('change')"
      >
        <el-option
          label="全部经理"
          value=""
        />
        <el-option
          v-for="m in managers"
          :key="m.id"
          :label="m.name"
          :value="m.id"
        />
      </el-select>
      <el-select
        :model-value="team"
        placeholder="筛选团队"
        clearable
        filterable
        style="width: 200px; margin-left: 12px;"
        @update:model-value="emit('update:team', $event)"
        @change="emit('change')"
      >
        <el-option
          label="全部团队"
          value=""
        />
        <el-option
          v-for="o in teamOptions"
          :key="o.key"
          :label="o.label"
          :value="o.key"
        />
      </el-select>
      <el-date-picker
        :model-value="reviewDate"
        type="daterange"
        value-format="YYYY-MM-DD"
        range-separator="至"
        start-placeholder="审核开始日期"
        end-placeholder="审核结束日期"
        style="width: 250px; margin-left: 12px;"
        @update:model-value="emit('update:reviewDate', $event)"
        @change="emit('change')"
      />
      <el-button
        icon="Refresh"
        style="margin-left: 12px;"
        @click="emit('reset')"
      >
        重置
      </el-button>
      <el-button
        type="primary"
        plain
        icon="Download"
        :loading="exporting"
        style="margin-left: 12px;"
        @click="emit('export')"
      >
        一键导出
      </el-button>
    </div>

    <!-- 移动端：筛选收进抽屉，条件变更统一由「确定」触发 -->
    <template v-else>
      <div class="mobile-filter-bar">
        <el-button
          icon="Filter"
          class="mobile-filter-btn"
          @click="openDrawer"
        >
          筛选
        </el-button>
        <el-button
          type="primary"
          plain
          icon="Download"
          class="mobile-filter-btn"
          :loading="exporting"
          @click="emit('export')"
        >
          一键导出
        </el-button>
      </div>
      <MobileFilterDrawer
        ref="filterDrawer"
        @confirm="handleConfirm"
        @reset="handleReset"
      >
        <el-input
          :model-value="keyword"
          placeholder="搜索产品名称、用户姓名、手机号"
          prefix-icon="Search"
          clearable
          @update:model-value="emit('update:keyword', $event)"
        />
        <el-select
          :model-value="status"
          placeholder="订单状态"
          clearable
          @update:model-value="emit('update:status', $event)"
        >
          <el-option
            label="全部"
            value=""
          />
          <el-option
            label="待审核"
            value="pending"
          />
          <el-option
            label="已通过"
            value="approved"
          />
          <el-option
            label="待发放"
            value="pending_payment"
          />
          <el-option
            label="已发放"
            value="settled"
          />
        </el-select>
        <el-select
          :model-value="manager"
          placeholder="筛选经理"
          clearable
          @update:model-value="emit('update:manager', $event)"
        >
          <el-option
            label="全部经理"
            value=""
          />
          <el-option
            v-for="m in managers"
            :key="m.id"
            :label="m.name"
            :value="m.id"
          />
        </el-select>
        <el-select
          :model-value="team"
          placeholder="筛选团队"
          clearable
          filterable
          @update:model-value="emit('update:team', $event)"
        >
          <el-option
            label="全部团队"
            value=""
          />
          <el-option
            v-for="o in teamOptions"
            :key="o.key"
            :label="o.label"
            :value="o.key"
          />
        </el-select>
        <el-date-picker
          v-model="drawerStartDate"
          type="date"
          value-format="YYYY-MM-DD"
          placeholder="审核开始日期"
          :editable="false"
          popper-class="admin-date-popper"
          clearable
        />
        <el-date-picker
          v-model="drawerEndDate"
          type="date"
          value-format="YYYY-MM-DD"
          placeholder="审核结束日期"
          :editable="false"
          popper-class="admin-date-popper"
          clearable
        />
      </MobileFilterDrawer>
    </template>
  </div>
</template>

<script setup lang="ts">
// 筛选栏：关键词、订单状态、经理、团队（团队选项值格式为 teamName）、审核日期范围
// 桌面端内联展示；移动端收进由「筛选」按钮触发的抽屉
import { ref } from 'vue'
import type { Manager } from '@promo/shared/types'
import MobileFilterDrawer from '../../../components/MobileFilterDrawer.vue'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'

const props = defineProps<{
  keyword: string
  status: string
  manager: string
  team: string
  reviewDate: string[] | null
  managers: Manager[]
  teamOptions: { key: string; label: string }[]
  exporting: boolean
}>()

const emit = defineEmits<{
  'update:keyword': [value: string]
  'update:status': [value: string]
  'update:manager': [value: string]
  'update:team': [value: string]
  'update:reviewDate': [value: string[] | null]
  change: []
  reset: []
  export: []
}>()

const { isMobile } = useIsMobile()
const filterDrawer = ref<InstanceType<typeof MobileFilterDrawer> | null>(null)

// 移动端日期拆成起止两个单日选择，避免范围面板在窄屏被裁切
const drawerStartDate = ref('')
const drawerEndDate = ref('')

const openDrawer = () => {
  drawerStartDate.value = props.reviewDate?.[0] || ''
  drawerEndDate.value = props.reviewDate?.[1] || ''
  filterDrawer.value?.open()
}

const handleConfirm = () => {
  const start = drawerStartDate.value
  const end = drawerEndDate.value
  // 审核日期仅在起止都选择时生效，与列表接口的闭区间约定一致
  emit('update:reviewDate', start && end ? [start, end] : null)
  emit('change')
}

const handleReset = () => {
  drawerStartDate.value = ''
  drawerEndDate.value = ''
  emit('reset')
  filterDrawer.value?.close()
}
</script>

<style lang="scss" scoped>
.search-bar { margin-bottom: 16px; }

// 移动端「筛选 / 一键导出」并排等宽
.mobile-filter-bar {
  display: flex;
  gap: 12px;

  .el-button {
    flex: 1;
    margin-left: 0;
  }
}

@media (max-width: 768px) {
  .filter-bar-wrapper {
    margin-bottom: 16px;
  }

  .search-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: flex-start;

    :deep(.el-input) {
      width: 100%;
      max-width: none;
    }

    :deep(.el-select) {
      width: 100%;
      max-width: none;
      margin-left: 0 !important;
    }

    :deep(.el-date-editor) {
      width: 100%;
      max-width: none;
      margin-left: 0 !important;
    }

    :deep(.el-button) {
      margin-left: 0 !important;
    }
  }
}
</style>
