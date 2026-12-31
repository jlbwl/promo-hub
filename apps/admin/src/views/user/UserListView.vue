<template>
  <div
    ref="pageRef"
    class="user-list"
  >
    <!-- 移动端下拉刷新指示器（桌面端隐藏） -->
    <div
      class="pull-refresh"
      :style="{ height: `${offset}px` }"
    >
      <span v-if="offset > 0">{{ hintText }}</span>
    </div>
    <!-- 搜索栏 -->
    <el-card
      shadow="never"
      class="search-card"
    >
      <!-- 桌面端：搜索框 + 搜索按钮，样式对齐渠道管理页（无添加按钮） -->
      <el-row
        v-if="!isMobile"
        :gutter="20"
        align="middle"
      >
        <el-col :span="8">
          <el-input
            v-model="searchKeyword"
            placeholder="搜索团队名称或手机号"
            prefix-icon="Search"
            clearable
            @clear="handleSearch"
            @keyup.enter="handleSearch"
          />
        </el-col>
        <el-col :span="4">
          <el-button
            type="primary"
            icon="Search"
            @click="handleSearch"
          >
            搜索
          </el-button>
        </el-col>
      </el-row>

      <!-- 移动端：搜索框 + 搜索按钮，2 列 1 行 -->
      <div
        v-else
        class="mobile-search-bar"
      >
        <el-input
          v-model="searchKeyword"
          placeholder="搜索团队名称或手机号"
          prefix-icon="Search"
          clearable
          @clear="handleSearch"
          @keyup.enter="handleSearch"
        />
        <el-button
          type="primary"
          icon="Search"
          @click="handleSearch"
        >
          搜索
        </el-button>
      </div>
    </el-card>

    <!-- 数据表格 -->
    <el-card
      shadow="never"
      style="margin-top: 16px;"
    >
      <LoadFailed
        v-if="loadError && tableData.length === 0"
        message="用户列表加载失败"
        :retrying="loading"
        @retry="loadData"
      />
      <template v-else>
        <LoadFailed
          v-if="loadError"
          compact
          message="刷新失败，当前显示的是上次数据"
          :retrying="loading"
          @retry="loadData"
        />
        <div
          v-if="!isMobile"
          class="table-scroll"
        >
          <el-table
            v-loading="loading"
            :data="tableData"
            stripe
            border
            style="width: 100%"
          >
            <el-table-column
              prop="teamName"
              label="团队名称"
              width="160"
              show-overflow-tooltip
            />
            <el-table-column
              prop="phone"
              label="手机号"
              width="140"
            />
            <el-table-column
              prop="status"
              label="状态"
              width="200"
              align="center"
            >
              <template #default="{ row }">
                <el-button-group>
                  <el-button
                    :type="row.status === 1 ? 'success' : ''"
                    size="small"
                    @click="handleToggleUserStatus(row, 1)"
                  >
                    启用
                  </el-button>
                  <el-button
                    :type="row.status === 0 ? 'danger' : ''"
                    size="small"
                    @click="handleToggleUserStatus(row, 0)"
                  >
                    禁用
                  </el-button>
                </el-button-group>
              </template>
            </el-table-column>
            <el-table-column
              label="注册时间"
              width="180"
            >
              <template #default="{ row }">
                {{ formatTime(row.createdAt) }}
              </template>
            </el-table-column>
            <el-table-column
              label="最近登录"
              width="180"
            >
              <template #default="{ row }">
                {{ formatTime(row.lastLoginAt, '从未登录') }}
              </template>
            </el-table-column>
            <el-table-column
              label="操作"
              min-width="260"
              fixed="right"
            >
              <template #default="{ row }">
                <el-button
                  v-if="row.status === 1"
                  type="primary"
                  text
                  size="small"
                  @click="handleOpenPublisher(row)"
                >
                  开通放单
                </el-button>
                <el-button
                  type="warning"
                  text
                  size="small"
                  @click="handleEditTeamName(row)"
                >
                  修改团队名称
                </el-button>
                <!-- 有有效业务数据时服务端会拒绝停用：桌面端与移动端一致，置灰并悬停说明原因 -->
                <el-tooltip
                  v-if="row.deleteBlocked"
                  :content="row.deleteBlockedReason"
                  placement="top"
                >
                  <span
                    class="blocked-deactivate"
                    tabindex="0"
                    :aria-label="row.deleteBlockedReason"
                  >
                    <el-button
                      type="danger"
                      text
                      size="small"
                      disabled
                    >
                      停用账号
                    </el-button>
                  </span>
                </el-tooltip>
                <el-button
                  v-else
                  type="danger"
                  text
                  size="small"
                  @click="handleDelete(row)"
                >
                  停用账号
                </el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>

        <!-- 移动端：左滑操作卡片 -->
        <TeamCardList
          v-else
          :data="tableData"
          :loading="loading"
          @toggle-status="handleToggleUserStatus"
          @delete="handleDelete"
          @payment-card="openPaymentCard"
          @open-publisher="handleOpenPublisher"
        />

        <!-- 分页 -->
        <div class="pagination-wrapper">
          <span
            v-if="isMobile"
            class="pagination-total"
          >共 {{ pagination.total }} 条</span>
          <el-pagination
            v-model:current-page="pagination.page"
            v-model:page-size="pagination.pageSize"
            :page-sizes="[10, 20, 50, 100]"
            :total="pagination.total"
            :layout="paginationLayout"
            :pager-count="isMobile ? 5 : 7"
            :size="isMobile ? 'small' : 'default'"
            @size-change="handleSearch"
            @current-change="loadData"
          />
        </div>
      </template>
    </el-card>

    <!-- 修改团队名称弹窗 -->
    <el-dialog
      v-model="teamNameDialogVisible"
      title="修改团队名称"
      width="400px"
      append-to-body
    >
      <!-- el-form 渲染为原生 form：回车必须落到「确定」，避免整页刷新 -->
      <el-form
        :model="teamNameForm"
        label-width="100px"
        @submit.prevent="handleSaveTeamName"
      >
        <el-form-item label="团队名称">
          <el-input
            v-model="teamNameForm.teamName"
            placeholder="请输入团队名称"
            :disabled="teamNameLoading"
            @keyup.enter="handleSaveTeamName"
          />
        </el-form-item>
        <el-form-item label="原团队名称">
          <el-input
            :value="editRow?.teamName || '--'"
            disabled
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="teamNameDialogVisible = false">
          取消
        </el-button>
        <el-button
          type="primary"
          :loading="teamNameLoading"
          @click="handleSaveTeamName"
        >
          确定
        </el-button>
      </template>
    </el-dialog>

    <!-- 移动端：只读查看该团队的收款方式 -->
    <TeamPaymentCardSheet
      v-model:visible="paymentSheetVisible"
      :loading="paymentLoading"
      :load-error="paymentLoadError"
      :team-name="paymentTeamName"
      :card="paymentCard"
      @retry="loadPaymentCard"
    />

    <!-- 停用账号确认弹窗 -->
    <el-dialog
      v-model="deleteSmsDialogVisible"
      title="停用账号验证"
      width="400px"
      append-to-body
    >
      <!-- el-form 渲染为原生 form：必须阻止默认提交，否则在验证码输入框按回车会整页重载 -->
      <el-form
        :model="{ smsCode: smsCode }"
        label-width="100px"
        @submit.prevent="confirmDelete"
      >
        <el-form-item label="短信验证码">
          <el-input
            v-model="smsCode"
            placeholder="请输入验证码"
            :disabled="smsLoading"
            maxlength="6"
            @keyup.enter="confirmDelete"
          />
        </el-form-item>
      </el-form>
      <p style="color: #999; font-size: 12px; margin-top: -10px; margin-bottom: 16px;">
        请输入管理员手机收到的验证码；验证通过后将停用该账号，订单与佣金记录不会被删除
      </p>
      <template #footer>
        <el-button @click="deleteSmsDialogVisible = false; smsCode = ''">
          取消
        </el-button>
        <el-button
          type="primary"
          :loading="smsLoading"
          @click="confirmDelete"
        >
          确认停用
        </el-button>
        <el-button
          type="success"
          :loading="smsLoading"
          :disabled="smsCooldown > 0"
          @click="sendSmsCode"
        >
          {{ smsCooldown > 0 ? `${smsCooldown}s` : '获取验证码' }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { formatTime as formatTimeBase } from '@promo/shared/utils/helpers'
import { get } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { useUserList, type UserItem } from '../../composables/useUserList'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import { usePullToRefresh } from '@promo/shared/composables/usePullToRefresh'
import type { CustomerItem } from '../customer/utils'
import TeamCardList from './components/TeamCardList.vue'
import TeamPaymentCardSheet from './components/TeamPaymentCardSheet.vue'

const { isMobile } = useIsMobile()
// 移动端隐藏每页条数与跳页，避免分页器超出视口
const paginationLayout = computed(() =>
  isMobile.value ? 'prev, pager, next' : 'total, sizes, prev, pager, next, jumper',
)

// 格式化时间（shared 统一北京时区实现；空值可自定义文案，如"从未登录"）
const formatTime = (iso?: string, emptyText = '--') => formatTimeBase(iso, emptyText)

const {
  searchKeyword,
  loading,
  loadError,
  tableData,
  pagination,
  teamNameDialogVisible,
  teamNameLoading,
  teamNameForm,
  editRow,
  deleteSmsDialogVisible,
  smsCode,
  smsLoading,
  smsCooldown,
  loadData,
  handleSearch,
  handleOpenPublisher,
  handleToggleUserStatus,
  handleEditTeamName,
  handleSaveTeamName,
  handleDelete,
  sendSmsCode,
  confirmDelete
} = useUserList()

// 移动端下拉刷新：复用 loadData（桌面端不注册手势）
const pageRef = ref<HTMLElement | null>(null)
const { offset, hintText } = usePullToRefresh(() => loadData(), pageRef)

// 收款方式抽屉：只读展示当前团队的那张收款卡
const paymentSheetVisible = ref(false)
const paymentLoading = ref(false)
const paymentLoadError = ref(false)
const paymentTeamName = ref('')
const paymentCard = ref<CustomerItem | null>(null)
const paymentUserId = ref('')

const loadPaymentCard = async () => {
  if (!paymentUserId.value) return
  paymentLoading.value = true
  paymentLoadError.value = false
  try {
    const res = await get<{ card: CustomerItem | null }>(
      `/admin/customers/by-team/${paymentUserId.value}`
    )
    paymentCard.value = res.data.card
  } catch (error) {
    paymentCard.value = null
    paymentLoadError.value = true
    ElMessage.error(getErrorMessage(error, '获取收款信息失败'))
  } finally {
    paymentLoading.value = false
  }
}

const openPaymentCard = (row: UserItem) => {
  paymentUserId.value = row.id
  paymentTeamName.value = row.teamName || ''
  paymentCard.value = null
  paymentLoadError.value = false
  paymentSheetVisible.value = true
  void loadPaymentCard()
}

onMounted(() => {
  loadData()
})
</script>

<style scoped lang="scss" src="./UserListView.scss"></style>
