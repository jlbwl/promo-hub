<template>
  <div class="dashboard-page">
    <!-- 统计卡片 -->
    <el-row
      :gutter="20"
      class="stat-cards"
    >
      <el-col
        :xs="12"
        :sm="12"
        :md="6"
      >
        <button
          type="button"
          class="stat-card"
          aria-label="查看产品总数明细"
          @click="goToStats('products')"
        >
          <div class="stat-content">
            <div class="stat-info">
              <span class="stat-label">产品总数</span>
              <el-statistic :value="stats.totalProducts" />
            </div>
            <el-icon
              class="stat-icon"
              style="color: #409eff; background: #ecf5ff;"
            >
              <Goods />
            </el-icon>
          </div>
        </button>
      </el-col>
      <el-col
        :xs="12"
        :sm="12"
        :md="6"
      >
        <button
          type="button"
          class="stat-card"
          aria-label="查看已发布产品明细"
          @click="goToStats('publishedProducts')"
        >
          <div class="stat-content">
            <div class="stat-info">
              <span class="stat-label">已发布产品</span>
              <el-statistic :value="stats.publishedProducts" />
            </div>
            <el-icon
              class="stat-icon"
              style="color: #67c23a; background: #f0f9eb;"
            >
              <CircleCheck />
            </el-icon>
          </div>
        </button>
      </el-col>
      <el-col
        :xs="12"
        :sm="12"
        :md="6"
      >
        <button
          type="button"
          class="stat-card is-amount"
          aria-label="查看待发放佣金明细"
          @click="goToStats('pendingCommissions')"
        >
          <div class="stat-content">
            <div class="stat-info">
              <span class="stat-label">待发放佣金</span>
              <el-statistic
                :value="stats.pendingCommissions"
                :precision="2"
              />
            </div>
            <el-icon
              class="stat-icon"
              style="color: #e6a23c; background: #fdf6ec;"
            >
              <Clock />
            </el-icon>
          </div>
        </button>
      </el-col>
      <el-col
        :xs="12"
        :sm="12"
        :md="6"
      >
        <button
          type="button"
          class="stat-card is-amount"
          aria-label="查看累计已结算佣金明细"
          @click="goToStats('totalCommissions')"
        >
          <div class="stat-content">
            <div class="stat-info">
              <span class="stat-label">累计已结算佣金</span>
              <el-statistic
                :value="stats.totalCommissions"
                :precision="2"
              />
            </div>
            <el-icon
              class="stat-icon"
              style="color: #f56c6c; background: #fef0f0;"
            >
              <Money />
            </el-icon>
          </div>
        </button>
      </el-col>
    </el-row>

    <!-- 快捷操作 -->
    <el-row
      :gutter="20"
      class="quick-actions"
    >
      <el-col :span="24">
        <el-card shadow="hover">
          <template #header>
            <span>快捷操作</span>
          </template>
          <div class="action-buttons">
            <el-button
              type="primary"
              @click="$router.push('/products/create')"
            >
              <el-icon><Plus /></el-icon>
              新建产品
            </el-button>
            <el-button
              type="success"
              @click="$router.push('/products')"
            >
              <el-icon><Goods /></el-icon>
              产品管理
            </el-button>
            <el-button
              type="warning"
              @click="$router.push('/commissions')"
            >
              <el-icon><Money /></el-icon>
              佣金管理
            </el-button>
          </div>
        </el-card>
      </el-col>
    </el-row>
  </div>
</template>

<script setup lang="ts">
import { logger } from '@promo/shared/utils/logger'
import { reactive, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { Goods, CircleCheck, Clock, Money, Plus } from '@element-plus/icons-vue'
import { get } from '@promo/shared/utils/request'

const router = useRouter()

// 四个统计项对应的明细页与筛选条件：落地后由列表页按 query 应用
const STAT_TARGETS = {
  products: { path: '/products', query: {} },
  publishedProducts: { path: '/products', query: { status: 'published' } },
  pendingCommissions: { path: '/commissions', query: { status: 'pending_payment' } },
  totalCommissions: { path: '/commissions', query: { status: 'settled' } },
} as const

type StatKey = keyof typeof STAT_TARGETS

// 点击统计卡片跳转到对应列表并套用筛选
const goToStats = (key: StatKey) => {
  const target = STAT_TARGETS[key]
  router.push({ path: target.path, query: { ...target.query } })
}

// 获取当前经理 ID
const getManagerId = () => {
  try {
    const info = JSON.parse(localStorage.getItem('manager_info') || '{}')
    return info.id || ''
  } catch { return '' }
}

// 统计数据
const stats = reactive({
  totalProducts: 0,
  publishedProducts: 0,
  pendingCommissions: 0,
  totalCommissions: 0
})

// 仪表盘统计数据结构
interface DashboardStatsData {
  totalProducts?: number
  publishedProducts?: number
  pendingCommissions?: number
  totalCommissions?: number
}

// 获取统计数据
const fetchStats = async () => {
  try {
    const res = await get<DashboardStatsData>('/stats/dashboard', {
      managerId: getManagerId() || undefined,
    })
    if (res.data) {
      stats.totalProducts = res.data.totalProducts || 0
      stats.publishedProducts = res.data.publishedProducts || 0
      stats.pendingCommissions = res.data.pendingCommissions || 0
      stats.totalCommissions = res.data.totalCommissions || 0
    }
  } catch (error) {
    logger.error('获取统计数据失败:', error)
  }
}

onMounted(() => {
  fetchStats()
})
</script>

<style lang="scss" scoped>
.dashboard-page {
  .stat-cards {
    margin-bottom: 20px;
  }

  /* 统计项改为按钮：保留原卡片视觉，整卡可点，hover/focus 可见 */
  .stat-card {
    display: block;
    box-sizing: border-box;
    width: 100%;
    margin-bottom: 16px;
    padding: 20px;
    border: 1px solid var(--el-border-color-light, #e4e7ed);
    border-radius: 4px;
    background-color: #fff;
    font: inherit;
    color: inherit;
    text-align: left;
    cursor: pointer;
    transition: box-shadow 0.2s, border-color 0.2s;

    &:hover {
      border-color: var(--el-border-color-lighter, #ebeef5);
      box-shadow: 0 2px 12px rgba(0, 0, 0, 0.1);
    }

    &:active {
      box-shadow: 0 1px 6px rgba(0, 0, 0, 0.08);
    }

    &:focus-visible {
      outline: 2px solid #409eff;
      outline-offset: 2px;
    }

    .stat-content {
      display: flex;
      align-items: center;
      justify-content: space-between;

      .stat-info {
        .stat-label {
          display: block;
          font-size: 14px;
          color: #909399;
          margin-bottom: 8px;
        }
      }

      .stat-icon {
        width: 56px;
        height: 56px;
        border-radius: 12px;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 28px;
      }
    }
  }

  .quick-actions {
    .action-buttons {
      display: flex;
      gap: 12px;
      flex-wrap: wrap;
    }
  }
}

// 手机：四张统计卡片两列紧凑展示，避免首屏只有卡片
@media (max-width: 768px) {
  .dashboard-page {
    .stat-cards {
      margin-bottom: 8px;
    }

    .stat-card {
      margin-bottom: 10px;
      padding: 12px;

      .stat-content {
        .stat-info {
          min-width: 0;

          .stat-label {
            margin-bottom: 4px;
            font-size: 12px;
          }
        }

        :deep(.el-statistic__content) {
          font-size: 20px;
        }

        .stat-icon {
          flex: none;
          width: 40px;
          height: 40px;
          border-radius: 10px;
          font-size: 20px;
        }
      }

      /* 金额保留两位小数后字符更长，窄屏按可用宽度缩小字号避免溢出卡片 */
      &.is-amount .stat-content :deep(.el-statistic__content) {
        font-size: 15px;
        font-variant-numeric: tabular-nums;
      }
    }

    .quick-actions .action-buttons {
      gap: 10px;

      .el-button {
        flex: 1 1 calc(50% - 5px);
        min-width: 0;
        margin-left: 0;
      }
    }
  }
}
</style>
