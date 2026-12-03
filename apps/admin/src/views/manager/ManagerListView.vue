<template>
  <div
    ref="pageRef"
    class="manager-list"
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
      <!-- 桌面端：内联搜索，保持原样 -->
      <el-row
        v-if="!isMobile"
        :gutter="20"
        align="middle"
      >
        <el-col :span="8">
          <el-input
            v-model="searchKeyword"
            placeholder="搜索渠道名称或手机号"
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
        <el-col
          :span="12"
          style="text-align: right;"
        >
          <el-button
            type="primary"
            icon="Plus"
            @click="showAddDialog"
          >
            添加渠道
          </el-button>
        </el-col>
      </el-row>

      <!-- 移动端：搜索框、搜索按钮、添加渠道 3 列 1 行 -->
      <div
        v-else
        class="mobile-search-bar"
      >
        <el-input
          v-model="searchKeyword"
          placeholder="搜索渠道名称或手机号"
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
        <el-button
          type="primary"
          icon="Plus"
          @click="showAddDialog"
        >
          添加渠道
        </el-button>
      </div>
    </el-card>

    <!-- 数据表格 -->
    <el-card
      shadow="never"
      style="margin-top: 16px;"
    >
      <LoadFailed
        v-if="loadError && filteredData.length === 0"
        message="渠道列表加载失败"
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
            :data="filteredData"
            stripe
            border
            style="width: 100%"
          >
            <el-table-column
              prop="teamName"
              label="渠道名称"
              width="140"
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
                    :type="row.status === 'active' ? 'success' : ''"
                    size="small"
                    @click="handleToggleManagerStatus(row, 'active')"
                  >
                    启用
                  </el-button>
                  <el-button
                    :type="row.status === 'inactive' ? 'danger' : ''"
                    size="small"
                    @click="handleToggleManagerStatus(row, 'inactive')"
                  >
                    禁用
                  </el-button>
                </el-button-group>
              </template>
            </el-table-column>
            <el-table-column
              label="创建时间"
              width="180"
            >
              <template #default="{ row }">
                {{ formatTime(row.createdAt) }}
              </template>
            </el-table-column>
            <el-table-column
              label="操作"
              min-width="360"
              fixed="right"
            >
              <template #default="{ row }">
                <el-button
                  type="primary"
                  text
                  size="small"
                  @click="handleImpersonate(row)"
                >
                  进入后台
                </el-button>
                <el-button
                  type="warning"
                  text
                  size="small"
                  @click="handleEditTeamName(row)"
                >
                  修改渠道名称
                </el-button>
                <el-button
                  type="warning"
                  text
                  size="small"
                  @click="handleEditPhone(row)"
                >
                  修改渠道手机号
                </el-button>
                <el-button
                  type="danger"
                  text
                  size="small"
                  @click="handleDelete(row)"
                >
                  删除
                </el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>

        <!-- 移动端：左滑操作卡片 -->
        <ManagerCardList
          v-else
          :data="filteredData"
          :loading="loading"
          @edit-name="handleEditTeamName"
          @edit-phone="handleEditPhone"
          @impersonate="handleImpersonate"
          @toggle-status="handleToggleManagerStatus"
          @delete="handleDelete"
        />
      </template>
    </el-card>

    <!-- 添加经理弹窗 -->
    <el-dialog
      v-model="addDialogVisible"
      title="添加渠道"
      width="450px"
      append-to-body
      @close="resetAddForm"
    >
      <el-form
        ref="addFormRef"
        :model="addForm"
        :rules="addFormRules"
        label-width="80px"
        @submit.prevent="handleAdd"
      >
        <el-form-item
          label="渠道名称"
          prop="teamName"
        >
          <el-input
            v-model="addForm.teamName"
            placeholder="渠道名称"
            @keyup.enter="handleAdd"
          />
        </el-form-item>
        <el-form-item
          label="密码"
          prop="password"
        >
          <el-input
            v-model="addForm.password"
            type="password"
            placeholder="登录密码"
            show-password
            @keyup.enter="handleAdd"
          />
        </el-form-item>
        <el-form-item
          label="手机号"
          prop="phone"
          required
        >
          <el-input
            v-model="addForm.phone"
            placeholder="手机号"
            @keyup.enter="handleAdd"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="addDialogVisible = false">
          取消
        </el-button>
        <el-button
          type="primary"
          :loading="addLoading"
          @click="handleAdd"
        >
          添加
        </el-button>
      </template>
    </el-dialog>

    <!-- 修改渠道名称弹窗 -->
    <el-dialog
      v-model="teamNameDialogVisible"
      title="修改渠道名称"
      width="400px"
      append-to-body
    >
      <el-form
        :model="teamNameForm"
        label-width="100px"
        @submit.prevent="handleSaveTeamName"
      >
        <el-form-item label="渠道名称">
          <el-input
            v-model="teamNameForm.teamName"
            placeholder="请输入渠道名称"
            maxlength="200"
            show-word-limit
            :disabled="teamNameLoading"
            @keyup.enter="handleSaveTeamName"
          />
        </el-form-item>
        <el-form-item label="原渠道名称">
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

    <!-- 修改渠道手机号弹窗 -->
    <el-dialog
      v-model="phoneDialogVisible"
      title="修改渠道手机号"
      width="400px"
      append-to-body
    >
      <el-form
        :model="phoneForm"
        label-width="100px"
        @submit.prevent="handleSavePhone"
      >
        <el-form-item label="手机号">
          <el-input
            v-model="phoneForm.phone"
            placeholder="请输入手机号"
            maxlength="11"
            :disabled="phoneLoading"
            @keyup.enter="handleSavePhone"
          />
        </el-form-item>
        <el-form-item label="原手机号">
          <el-input
            :value="phoneEditRow?.phone || '--'"
            disabled
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="phoneDialogVisible = false">
          取消
        </el-button>
        <el-button
          type="primary"
          :loading="phoneLoading"
          @click="handleSavePhone"
        >
          确定
        </el-button>
      </template>
    </el-dialog>

    <!-- 代维护：进入渠道经理后台 -->
    <el-dialog
      v-model="impersonateDialogVisible"
      title="进入渠道经理后台"
      width="420px"
      append-to-body
      @closed="impersonatePassword = ''"
    >
      <p class="impersonate-tip">
        将以渠道「{{ impersonateRow?.teamName || '--' }}」的身份进入经理后台进行代维护，请先输入该渠道经理的登录密码。
      </p>
      <el-input
        v-model="impersonatePassword"
        type="password"
        placeholder="请输入渠道经理登录密码"
        show-password
        :disabled="impersonateLoading"
        @keyup.enter="handleImpersonateSubmit"
      />
      <template #footer>
        <el-button
          :disabled="impersonateLoading"
          @click="impersonateDialogVisible = false"
        >
          取消
        </el-button>
        <el-button
          type="primary"
          :loading="impersonateLoading"
          @click="handleImpersonateSubmit"
        >
          验证并进入
        </el-button>
      </template>
    </el-dialog>

    <!-- 删除确认弹窗 -->
    <el-dialog
      v-model="deleteSmsDialogVisible"
      title="安全验证"
      width="400px"
      append-to-body
    >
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
        请输入管理员手机收到的验证码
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
          确认删除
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
import { onMounted, ref } from 'vue'
import { formatTime as formatTimeBase } from '@promo/shared/utils/helpers'
import { useManagerList } from '../../composables/useManagerList'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import { usePullToRefresh } from '@promo/shared/composables/usePullToRefresh'
import ManagerCardList from './components/ManagerCardList.vue'

const { isMobile } = useIsMobile()

// 格式化时间（shared 统一北京时区实现）
const formatTime = (iso: string) => formatTimeBase(iso, '--')

const {
  searchKeyword,
  loading,
  loadError,
  filteredData,
  addDialogVisible,
  addLoading,
  addFormRef,
  addForm,
  addFormRules,
  teamNameDialogVisible,
  teamNameLoading,
  teamNameForm,
  editRow,
  phoneDialogVisible,
  phoneLoading,
  phoneForm,
  phoneEditRow,
  deleteSmsDialogVisible,
  smsCode,
  smsLoading,
  smsCooldown,
  impersonateDialogVisible,
  impersonateLoading,
  impersonatePassword,
  impersonateRow,
  loadData,
  handleSearch,
  showAddDialog,
  resetAddForm,
  handleAdd,
  handleToggleManagerStatus,
  handleDelete,
  sendSmsCode,
  confirmDelete,
  handleEditTeamName,
  handleSaveTeamName,
  handleEditPhone,
  handleSavePhone,
  handleImpersonate,
  handleImpersonateSubmit
} = useManagerList()

// 移动端下拉刷新：复用 loadData（桌面端不注册手势）
const pageRef = ref<HTMLElement | null>(null)
const { offset, hintText } = usePullToRefresh(() => loadData(), pageRef)

onMounted(() => {
  loadData()
})
</script>

<style scoped lang="scss" src="./ManagerListView.scss"></style>
