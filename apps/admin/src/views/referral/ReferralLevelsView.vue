<template>
  <div
    ref="pageRef"
    class="referral-page"
  >
    <!-- 移动端下拉刷新指示器（桌面端隐藏） -->
    <div
      class="pull-refresh"
      :style="{ height: `${offset}px` }"
    >
      <span v-if="offset > 0">{{ hintText }}</span>
    </div>
    <div class="page-head">
      <div>
        <h3>等级与参数</h3>
        <p>等级门槛、分成率与全局奖励参数；修改只影响后续快照，不追溯历史订单。</p>
      </div>
      <el-button
        class="desktop-only"
        :loading="loading"
        @click="loadAll"
      >
        刷新
      </el-button>
    </div>

    <el-tabs v-model="activeTab">
      <el-tab-pane
        label="等级配置"
        name="levels"
      >
        <el-alert
          type="info"
          :closable="false"
          show-icon
          title="分成率取历史最高且不会自动下降；下调等级只影响等级与预付加点。"
          class="notice"
        />
        <div class="table-scroll">
          <el-table
            v-loading="loading"
            :data="levels"
            row-key="levelCode"
            class="wide-table"
          >
            <el-table-column
              label="编码"
              width="100"
            >
              <template #default="{ row }">
                <el-tag
                  size="small"
                  type="info"
                >
                  {{ row.levelCode }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column
              prop="levelName"
              label="名称"
              width="120"
            />
            <el-table-column
              label="升级门槛"
              min-width="160"
            >
              <template #default="{ row }">
                邀请 {{ row.minInviteCount }} 人 / 结算 {{ row.minOrderCount }} 单
              </template>
            </el-table-column>
            <el-table-column
              label="分成率"
              width="100"
            >
              <template #default="{ row }">
                {{ formatBps(row.commissionRateBps) }}
              </template>
            </el-table-column>
            <el-table-column
              label="预付加点"
              width="100"
            >
              <template #default="{ row }">
                +{{ row.prepayBonusPoints }}
              </template>
            </el-table-column>
            <el-table-column
              label="状态"
              width="90"
            >
              <template #default="{ row }">
                <el-tag
                  size="small"
                  :type="row.enabled ? 'success' : 'info'"
                >
                  {{ row.enabled ? '启用' : '停用' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column
              prop="sortOrder"
              label="排序"
              width="80"
            />
            <el-table-column
              label="操作"
              width="90"
              fixed="right"
            >
              <template #default="{ row }">
                <el-button
                  link
                  type="primary"
                  @click="openLevelDialog(row)"
                >
                  编辑
                </el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </el-tab-pane>

      <el-tab-pane
        label="全局参数"
        name="settings"
      >
        <div
          v-loading="loading"
          class="settings-grid"
        >
          <el-card
            shadow="never"
            header="节点奖励"
          >
            <el-form
              label-width="130px"
              label-position="left"
            >
              <el-form-item label="节点 1 奖励（元）">
                <el-input-number
                  v-model="settingsForm.node1RewardYuan"
                  :min="0"
                  :max="1000000"
                  :precision="2"
                  :step="10"
                  controls-position="right"
                />
              </el-form-item>
              <el-form-item label="节点 2 奖励（元）">
                <el-input-number
                  v-model="settingsForm.node2RewardYuan"
                  :min="0"
                  :max="1000000"
                  :precision="2"
                  :step="10"
                  controls-position="right"
                />
              </el-form-item>
              <el-form-item label="节点 2 单量目标">
                <el-input-number
                  v-model="settingsForm.node2OrderTarget"
                  :min="1"
                  :max="1000"
                  controls-position="right"
                />
              </el-form-item>
              <el-form-item label="节点 2 窗口（天）">
                <el-input-number
                  v-model="settingsForm.node2WindowDays"
                  :min="1"
                  :max="365"
                  controls-position="right"
                />
              </el-form-item>
            </el-form>
          </el-card>

          <el-card
            shadow="never"
            header="观察与归因"
          >
            <el-form
              label-width="130px"
              label-position="left"
            >
              <el-form-item label="观察期（天）">
                <el-input-number
                  v-model="settingsForm.observationDays"
                  :min="0"
                  :max="90"
                  controls-position="right"
                />
              </el-form-item>
              <el-form-item label="归因窗口（天）">
                <el-input-number
                  v-model="settingsForm.attributionWindowDays"
                  :min="1"
                  :max="365"
                  controls-position="right"
                />
              </el-form-item>
            </el-form>
          </el-card>

          <el-card
            shadow="never"
            header="风控与预付"
          >
            <el-form
              label-width="130px"
              label-position="left"
            >
              <el-form-item label="合格率红线（%）">
                <el-input-number
                  v-model="settingsForm.passRateRedlinePercent"
                  :min="0"
                  :max="100"
                  :precision="2"
                  :step="1"
                  controls-position="right"
                />
              </el-form-item>
              <el-form-item label="风控最小单量">
                <el-input-number
                  v-model="settingsForm.fraudMinOrderCount"
                  :min="0"
                  :max="1000000"
                  controls-position="right"
                />
              </el-form-item>
              <el-form-item label="预付封顶（%）">
                <el-input-number
                  v-model="settingsForm.prepayCapPercent"
                  :min="0"
                  :max="85"
                  controls-position="right"
                />
              </el-form-item>
              <el-form-item label="风控自动冻结">
                <el-switch v-model="settingsForm.freezeEnabled" />
              </el-form-item>
            </el-form>
          </el-card>

          <el-card
            shadow="never"
            header="提现"
          >
            <el-form
              label-width="130px"
              label-position="left"
            >
              <el-form-item label="单笔起提（元）">
                <el-input-number
                  v-model="settingsForm.withdrawMinYuan"
                  :min="1"
                  :max="1000000"
                  :precision="2"
                  :step="10"
                  controls-position="right"
                />
              </el-form-item>
              <el-form-item label="提现批次日">
                <el-input
                  v-model="settingsForm.withdrawBatchDays"
                  placeholder="如 10,25"
                  class="batch-days-input"
                />
                <div class="field-tip">
                  1~31 的日期，逗号分隔；每月这些日期生成打款批次
                </div>
              </el-form-item>
            </el-form>
          </el-card>
        </div>

        <div class="settings-footer">
          <span class="muted">
            最近更新：{{ formatTime(settings?.updatedAt || '') }} {{ settings?.updatedBy || '' }}
          </span>
          <el-button
            type="primary"
            :loading="savingSettings"
            @click="handleSaveSettings"
          >
            保存全局参数
          </el-button>
        </div>
      </el-tab-pane>
    </el-tabs>

    <el-dialog
      v-model="levelDialogVisible"
      title="编辑等级"
      width="520px"
    >
      <el-form
        v-if="editingLevel"
        label-width="120px"
        label-position="left"
      >
        <el-form-item label="等级编码">
          <el-input
            :model-value="editingLevel.levelCode"
            disabled
          />
        </el-form-item>
        <el-form-item label="等级名称">
          <el-input
            v-model="editingLevel.levelName"
            maxlength="64"
          />
        </el-form-item>
        <el-form-item label="最低邀请数">
          <el-input-number
            v-model="editingLevel.minInviteCount"
            :min="0"
            :max="1000000"
            controls-position="right"
          />
        </el-form-item>
        <el-form-item label="最低结算单量">
          <el-input-number
            v-model="editingLevel.minOrderCount"
            :min="0"
            :max="10000000"
            controls-position="right"
          />
        </el-form-item>
        <el-form-item label="分成率（%）">
          <el-input-number
            v-model="editingLevelPercent"
            :min="0"
            :max="100"
            :precision="2"
            :step="0.5"
            controls-position="right"
          />
        </el-form-item>
        <el-form-item label="预付加点">
          <el-input-number
            v-model="editingLevel.prepayBonusPoints"
            :min="0"
            :max="85"
            controls-position="right"
          />
        </el-form-item>
        <el-form-item label="排序值">
          <el-input-number
            v-model="editingLevel.sortOrder"
            :min="0"
            :max="1000000"
            controls-position="right"
          />
        </el-form-item>
        <el-form-item label="启用">
          <el-switch v-model="editingLevel.enabled" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="levelDialogVisible = false">
          取消
        </el-button>
        <el-button
          type="primary"
          :loading="savingLevel"
          @click="handleSaveLevel"
        >
          保存
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { usePullToRefresh } from '@promo/shared/composables/usePullToRefresh'
import { ElMessage } from 'element-plus'
import { formatTime } from '@promo/shared/utils/helpers'
import { getErrorMessage } from '@promo/shared/utils/errors'
import {
  fetchLevels,
  fetchSettings,
  saveLevels,
  saveSettings,
  type ReferralLevel,
  type ReferralSettings,
} from './api'
import { formatBps, normalizeBatchDays } from './utils'

const activeTab = ref<'levels' | 'settings'>('levels')
const loading = ref(false)
const levels = ref<ReferralLevel[]>([])
const settings = ref<ReferralSettings | null>(null)

const levelDialogVisible = ref(false)
const savingLevel = ref(false)
const editingLevel = ref<ReferralLevel | null>(null)
const editingLevelPercent = ref(0)

const savingSettings = ref(false)
const settingsForm = ref({
  node1RewardYuan: 0,
  node2RewardYuan: 0,
  node2OrderTarget: 3,
  node2WindowDays: 90,
  observationDays: 7,
  attributionWindowDays: 30,
  passRateRedlinePercent: 10,
  fraudMinOrderCount: 20,
  prepayCapPercent: 85,
  withdrawMinYuan: 100,
  withdrawBatchDays: '10,25',
  freezeEnabled: true,
})

const fillSettingsForm = (data: ReferralSettings): void => {
  settingsForm.value = {
    node1RewardYuan: data.node1RewardCents / 100,
    node2RewardYuan: data.node2RewardCents / 100,
    node2OrderTarget: data.node2OrderTarget,
    node2WindowDays: data.node2WindowDays,
    observationDays: data.observationDays,
    attributionWindowDays: data.attributionWindowDays,
    passRateRedlinePercent: data.passRateRedlineBps / 100,
    fraudMinOrderCount: data.fraudMinOrderCount,
    prepayCapPercent: data.prepayCapPercent,
    withdrawMinYuan: data.withdrawMinCents / 100,
    withdrawBatchDays: data.withdrawBatchDays,
    freezeEnabled: data.freezeEnabled,
  }
}

const loadAll = async (): Promise<void> => {
  loading.value = true
  try {
    const [levelList, settingData] = await Promise.all([fetchLevels(), fetchSettings()])
    levels.value = levelList
    settings.value = settingData
    fillSettingsForm(settingData)
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '加载拉新配置失败'))
  } finally {
    loading.value = false
  }
}

const openLevelDialog = (row: ReferralLevel): void => {
  editingLevel.value = { ...row }
  editingLevelPercent.value = row.commissionRateBps / 100
  levelDialogVisible.value = true
}

const handleSaveLevel = async (): Promise<void> => {
  const target = editingLevel.value
  if (!target) return
  if (!target.levelName.trim()) {
    ElMessage.warning('请填写等级名称')
    return
  }
  savingLevel.value = true
  try {
    const payload = levels.value.map((row) =>
      row.levelCode === target.levelCode
        ? {
            ...target,
            levelName: target.levelName.trim(),
            commissionRateBps: Math.round(editingLevelPercent.value * 100),
          }
        : row
    )
    levels.value = await saveLevels(payload)
    ElMessage.success('等级配置已保存')
    levelDialogVisible.value = false
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '保存等级配置失败'))
  } finally {
    savingLevel.value = false
  }
}

const handleSaveSettings = async (): Promise<void> => {
  const form = settingsForm.value
  const batchDays = normalizeBatchDays(form.withdrawBatchDays)
  if (!batchDays) {
    ElMessage.warning('提现批次日需为 1~31，逗号分隔')
    return
  }
  savingSettings.value = true
  try {
    const data = await saveSettings({
      node1RewardCents: Math.round(form.node1RewardYuan * 100),
      node2RewardCents: Math.round(form.node2RewardYuan * 100),
      node2OrderTarget: form.node2OrderTarget,
      node2WindowDays: form.node2WindowDays,
      observationDays: form.observationDays,
      attributionWindowDays: form.attributionWindowDays,
      passRateRedlineBps: Math.round(form.passRateRedlinePercent * 100),
      fraudMinOrderCount: form.fraudMinOrderCount,
      prepayCapPercent: form.prepayCapPercent,
      withdrawMinCents: Math.round(form.withdrawMinYuan * 100),
      withdrawBatchDays: batchDays,
      freezeEnabled: form.freezeEnabled,
    })
    settings.value = data
    fillSettingsForm(data)
    ElMessage.success('全局参数已保存')
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '保存全局参数失败'))
  } finally {
    savingSettings.value = false
  }
}

// 移动端下拉刷新：复用 loadAll（桌面端不注册手势）
const pageRef = ref<HTMLElement | null>(null)
const { offset, hintText } = usePullToRefresh(loadAll, pageRef)

onMounted(() => {
  void loadAll()
})
</script>

<style scoped>
.referral-page {
  padding: 4px;
}

/* 移动端下拉刷新指示器（桌面端隐藏） */
.pull-refresh {
  display: none;
}

.page-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.page-head h3 {
  margin: 0;
  color: var(--el-text-color-primary);
}

.page-head p {
  margin: 4px 0 0;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.notice {
  margin-bottom: 12px;
}

.table-scroll {
  overflow-x: auto;
}

.wide-table {
  min-width: 760px;
}

.settings-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.settings-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 12px;
  padding: 12px;
  background: #fff;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
}

.muted {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.batch-days-input {
  width: 160px;
}

.field-tip {
  color: var(--el-text-color-placeholder);
  font-size: 12px;
  line-height: 18px;
}

@media (max-width: 768px) {
  .desktop-only {
    display: none;
  }

  .pull-refresh {
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    transition: height 0.2s ease;
  }

  .settings-grid {
    grid-template-columns: 1fr;
  }

  .settings-footer {
    flex-direction: column;
    align-items: stretch;
  }

  .batch-days-input {
    width: 100%;
  }
}
</style>