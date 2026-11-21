<template>
  <div class="daily-orders">
    <!-- 查询工具条：日期切换即重新取数 -->
    <div class="toolbar">
      <!-- 移动端：日期与导出同一行，统计说明折叠为浮层 -->
      <div
        v-if="isMobile"
        class="mobile-toolbar"
      >
        <button
          type="button"
          class="date-trigger"
          aria-label="选择日期"
          @click="openDateDrawer"
        >
          <el-icon class="date-trigger-icon">
            <Calendar />
          </el-icon>
          <span class="date-trigger-text">{{ date }}</span>
          <el-icon class="date-trigger-arrow">
            <ArrowDown />
          </el-icon>
        </button>

        <div class="mobile-toolbar-actions">
          <el-dropdown
            class="export-dropdown"
            trigger="click"
            :disabled="loading || !hasData"
            @command="handleExport"
          >
            <button
              type="button"
              class="export-btn mobile-export-btn"
              :disabled="loading || !hasData"
            >
              <el-icon><Download /></el-icon>
              <span>导出</span>
            </button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item
                  command="all"
                  :disabled="exporting"
                >
                  导出全部
                </el-dropdown-item>
                <el-dropdown-item
                  command="received"
                  :disabled="exporting"
                >
                  仅导出已收单
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>

          <el-popover
            placement="bottom-end"
            :width="280"
            trigger="click"
            :teleported="true"
            popper-class="daily-caliber-popover"
          >
            <template #reference>
              <button
                type="button"
                class="note-trigger"
                aria-label="统计说明"
              >
                <el-icon><InfoFilled /></el-icon>
                <span>统计说明</span>
              </button>
            </template>
            <p class="caliber-note mobile-caliber-note">
              统计口径：按<strong>做单时间（createdAt，北京时间自然日）</strong>统计；已排除已删除、已合并去重记录；驳回单金额按 0 计；顶部与分组中的金额为「应发预付款」，仅统计已收单且预付未作废、未冲正、未抵扣的流水。
            </p>
          </el-popover>
        </div>
      </div>

      <!-- 桌面端：保持原有布局 -->
      <template v-else>
        <div class="toolbar-main">
          <span class="toolbar-label">日期</span>
          <el-date-picker
            v-model="date"
            class="date-picker"
            type="date"
            value-format="YYYY-MM-DD"
            format="YYYY-MM-DD"
            :clearable="false"
            :editable="false"
            placeholder="选择日期"
            @change="handleDateChange"
          />
          <el-dropdown
            class="export-dropdown"
            trigger="click"
            :disabled="loading || !hasData"
            @command="handleExport"
          >
            <el-button
              class="export-btn"
              type="primary"
              :loading="exporting"
              :disabled="loading || !hasData"
            >
              导出 Excel
              <el-icon class="el-icon--right">
                <ArrowDown />
              </el-icon>
            </el-button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item
                  command="all"
                  :disabled="exporting"
                >
                  导出全部
                </el-dropdown-item>
                <el-dropdown-item
                  command="received"
                  :disabled="exporting"
                >
                  仅导出已收单
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
        <p class="caliber-note">
          统计口径：按<strong>做单时间（createdAt，北京时间自然日）</strong>统计；已排除已删除、已合并去重记录；驳回单金额按 0 计；顶部与分组中的金额为「应发预付款」，仅统计已收单且预付未作废、未冲正、未抵扣的流水。
        </p>
      </template>
    </div>

    <!-- 移动端日期选择：底部抽屉 + 月历，选中即重新取数 -->
    <el-drawer
      v-model="dateDrawerVisible"
      direction="btt"
      size="auto"
      :with-header="false"
      append-to-body
      class="date-picker-drawer"
    >
      <div class="date-drawer">
        <div class="date-drawer-head">
          <span>选择日期</span>
          <el-button
            link
            type="primary"
            @click="dateDrawerVisible = false"
          >
            取消
          </el-button>
        </div>
        <el-calendar
          v-model="calendarDate"
          class="date-calendar"
        >
          <template #date-cell="{ data: cell }">
            <button
              type="button"
              class="calendar-day"
              :class="{
                'is-active': cell.day === date,
                'is-other-month': cell.type !== 'current-month',
              }"
              @click="handleMobileDateSelect(cell.day)"
            >
              {{ Number(cell.day.slice(-2)) }}
            </button>
          </template>
        </el-calendar>
      </div>
    </el-drawer>

    <LoadFailed
      v-if="loadError"
      message="每日收单数据加载失败"
      :retrying="loading"
      @retry="fetchData"
    />
    <template v-else>
      <!-- 当日汇总 -->
      <div
        v-loading="loading"
        class="summary-card"
      >
        <div class="summary-item">
          <span class="summary-label">日期</span>
          <span class="summary-value">{{ data?.date || date }}</span>
        </div>
        <div class="summary-item">
          <span class="summary-label">总单数</span>
          <span class="summary-value">{{ data?.total.orderCount || 0 }} 单</span>
        </div>
        <div class="summary-item">
          <span class="summary-label">总预付款</span>
          <span class="summary-value amount">¥{{ formatCents(data?.total.prepayAmountCents || 0) }}</span>
        </div>
        <div class="summary-item">
          <span class="summary-label">已收单</span>
          <span class="summary-value received">{{ receivedTotal }} / {{ data?.total.orderCount || 0 }} 单</span>
        </div>
        <div class="summary-item">
          <span class="summary-label">渠道经理</span>
          <span class="summary-value">{{ groups.length }} 位</span>
        </div>
      </div>

      <el-empty
        v-if="!loading && !hasData"
        description="当日暂无做单数据"
      />

      <div
        v-else-if="hasData"
        class="manager-groups"
      >
        <!-- 桌面：渠道经理分组卡片 + 组内团队表格 -->
        <template v-if="!isMobile">
          <section
            v-for="group in groups"
            :key="groupKey(group)"
            class="manager-card"
          >
            <header class="manager-header">
              <div class="manager-title">
                <span class="manager-name">{{ group.managerName }}</span>
                <span
                  v-if="group.managerTeamName && group.managerTeamName !== group.managerName"
                  class="manager-team"
                >{{ group.managerTeamName }}</span>
              </div>
              <div class="manager-subtotal">
                <span>{{ group.orderCount }} 单</span>
                <span class="received-count">已收单 {{ group.receivedCount || 0 }}</span>
                <span class="amount">应发预付款 ¥{{ formatCents(group.prepayAmountCents) }}</span>
              </div>
            </header>

            <div
              v-for="team in group.teams"
              :key="team.teamName"
              class="team-block"
            >
              <div class="team-header">
                <span class="team-name">团队：{{ team.teamName }}</span>
                <span class="team-subtotal">
                  小计 {{ team.orderCount }} 单 · 已收单 {{ team.receivedCount || 0 }} 单 · 应发预付款 ¥{{ formatCents(team.prepayAmountCents) }}
                </span>
              </div>
              <el-table
                :data="team.orders"
                size="small"
                border
                class="order-table"
              >
                <el-table-column
                  prop="productName"
                  label="产品名称"
                  min-width="180"
                  show-overflow-tooltip
                >
                  <template #default="{ row }">
                    <span>{{ row.productName || '-' }}</span>
                    <el-tag
                      v-if="row.optionLabel"
                      size="small"
                      type="info"
                      style="margin-left: 6px;"
                    >
                      {{ row.optionLabel }}
                    </el-tag>
                  </template>
                </el-table-column>
                <el-table-column
                  prop="userName"
                  label="用户姓名"
                  width="110"
                  show-overflow-tooltip
                />
                <el-table-column
                  prop="userPhone"
                  label="手机号"
                  width="130"
                >
                  <template #default="{ row }">
                    {{ maskPhone(row.userPhone) }}
                  </template>
                </el-table-column>
                <el-table-column
                  prop="productPrice"
                  label="推广费"
                  width="100"
                  align="right"
                >
                  <template #default="{ row }">
                    <span style="font-weight: 500;">{{ displayProductPrice(row) }}</span>
                  </template>
                </el-table-column>
                <el-table-column
                  prop="status"
                  label="状态"
                  width="100"
                  align="center"
                >
                  <template #default="{ row }">
                    <el-tag :type="statusTagType(row.status)">
                      {{ statusText(row.status) }}
                    </el-tag>
                  </template>
                </el-table-column>
                <el-table-column
                  label="审核结果"
                  width="120"
                  show-overflow-tooltip
                >
                  <template #default="{ row }">
                    <span :style="row.status === 'rejected' ? 'color: #f56c6c;' : ''">{{ auditResultText(row) }}</span>
                  </template>
                </el-table-column>
                <el-table-column
                  label="已收单"
                  width="100"
                  align="center"
                >
                  <template #default="{ row }">
                    <el-tag
                      size="small"
                      :type="row.received ? 'success' : 'info'"
                      :effect="row.received ? 'dark' : 'plain'"
                    >
                      {{ row.received ? '已收单' : '未收单' }}
                    </el-tag>
                  </template>
                </el-table-column>
                <el-table-column
                  label="佣金阶段"
                  width="210"
                  align="center"
                >
                  <template #default="{ row }">
                    <div
                      v-if="row.commission && (row.commission.prepay || row.commission.tail)"
                      class="commission-cell"
                    >
                      <span
                        v-if="row.commission.prepay"
                        class="commission-line"
                      >
                        预付 ¥{{ formatCents(row.commission.prepay.amountCents) }}
                        <el-tag
                          size="small"
                          :type="commissionStageTagType(row.commission.prepay.status)"
                        >
                          {{ commissionStageText(row.commission.prepay.status) }}
                        </el-tag>
                      </span>
                      <span
                        v-if="row.commission.tail"
                        class="commission-line"
                      >
                        尾款 ¥{{ formatCents(row.commission.tail.amountCents) }}
                        <el-tag
                          size="small"
                          :type="commissionStageTagType(row.commission.tail.status)"
                        >
                          {{ commissionStageText(row.commission.tail.status) }}
                        </el-tag>
                      </span>
                    </div>
                    <span
                      v-else
                      class="commission-empty"
                    >--</span>
                  </template>
                </el-table-column>
                <el-table-column
                  label="操作"
                  width="190"
                  align="center"
                >
                  <template #default="{ row }">
                    <el-button
                      link
                      type="primary"
                      class="received-action"
                      :loading="togglingId === row.id"
                      @click="handleToggleReceived(row, team, group)"
                    >
                      {{ row.received ? '取消标记' : '标记已收单' }}
                    </el-button>
                    <el-button
                      link
                      type="success"
                      :loading="completingId === row.id"
                      :disabled="!canComplete(row)"
                      @click="handleComplete(row)"
                    >
                      {{ row.completedAt ? '已完成' : '确认完成' }}
                    </el-button>
                  </template>
                </el-table-column>
                <el-table-column
                  label="做单时间"
                  width="160"
                  align="center"
                >
                  <template #default="{ row }">
                    {{ formatTime(row.createdAt) }}
                  </template>
                </el-table-column>
                <el-table-column
                  label="完成时间"
                  width="160"
                  align="center"
                >
                  <template #default="{ row }">
                    {{ row.completedAt ? formatTime(row.completedAt) : '--' }}
                  </template>
                </el-table-column>
                <el-table-column
                  label="发放日期"
                  width="160"
                  align="center"
                >
                  <template #default="{ row }">
                    {{ row.settledAt ? formatTime(row.settledAt) : '--' }}
                  </template>
                </el-table-column>
              </el-table>
            </div>
          </section>
        </template>

        <!-- 移动端：渠道经理可折叠分组，组内按团队分段使用卡片，不出现宽表格 -->
        <template v-else>
          <section
            v-for="group in groups"
            :key="groupKey(group)"
            class="manager-collapse"
          >
            <button
              type="button"
              class="collapse-header"
              :aria-expanded="expandedManagerId === group.managerId"
              @click="toggleManager(group.managerId)"
            >
              <span class="collapse-main">
                <span class="manager-name">{{ group.managerName }}</span>
                <span class="collapse-meta">
                  {{ group.orderCount }} 单 · 已收单 {{ group.receivedCount || 0 }} 单 · 应发预付款 ¥{{ formatCents(group.prepayAmountCents) }}
                </span>
              </span>
              <el-icon
                class="collapse-arrow"
                :class="{ expanded: expandedManagerId === group.managerId }"
              >
                <ArrowDown />
              </el-icon>
            </button>

            <div
              v-if="expandedManagerId === group.managerId"
              class="collapse-body"
            >
              <div
                v-for="team in group.teams"
                :key="team.teamName"
                class="mobile-team"
              >
                <div class="mobile-team-header">
                  <span class="team-name">团队：{{ team.teamName }}</span>
                  <span class="team-subtotal">
                    小计 {{ team.orderCount }} 单 · 已收单 {{ team.receivedCount || 0 }} 单 · 应发预付款 ¥{{ formatCents(team.prepayAmountCents) }}
                  </span>
                </div>

                <!-- 移动端左滑标记：每条订单卡片一行，状态与桌面端一致 -->
                <SwipeActionCell
                  v-for="order in team.orders"
                  :key="order.id"
                  class="order-swipe"
                  :data-swipe-order="order.id"
                  :open="openOrderId === order.id"
                  @update:open="handleSwipeOpen(order.id, $event)"
                >
                  <article class="order-card">
                    <div class="card-top">
                      <span class="card-product">{{ order.productName || '-' }}</span>
                      <div class="card-tags">
                        <el-tag
                          size="small"
                          :type="order.received ? 'success' : 'info'"
                          :effect="order.received ? 'dark' : 'plain'"
                        >
                          {{ order.received ? '已收单' : '未收单' }}
                        </el-tag>
                        <el-tag
                          :type="statusTagType(order.status)"
                          size="small"
                        >
                          {{ statusText(order.status) }}
                        </el-tag>
                      </div>
                    </div>
                    <div class="card-row">
                      <span class="card-label">规格</span>
                      <span class="card-value">{{ order.optionLabel || '--' }}</span>
                    </div>
                    <div class="card-row">
                      <span class="card-label">客户</span>
                      <span class="card-value">{{ order.userName || '-' }} · {{ maskPhone(order.userPhone) }}</span>
                    </div>
                    <div class="card-row">
                      <span class="card-label">做单时间</span>
                      <span class="card-value">{{ formatTime(order.createdAt, '--') }}</span>
                    </div>
                    <div class="card-row">
                      <span class="card-label">审核结果</span>
                      <span
                        class="card-value"
                        :class="{ rejected: order.status === 'rejected' }"
                      >{{ auditResultText(order) }}</span>
                    </div>
                    <div class="card-row">
                      <span class="card-label">推广费</span>
                      <span class="card-value price">¥{{ displayProductPrice(order) }}</span>
                    </div>
                    <div class="card-row">
                      <span class="card-label">佣金阶段</span>
                      <span class="card-value commission-value">
                        <template v-if="order.commission && (order.commission.prepay || order.commission.tail)">
                          <span
                            v-if="order.commission.prepay"
                            class="commission-chip"
                          >
                            预付 ¥{{ formatCents(order.commission.prepay.amountCents) }} ·
                            {{ commissionStageText(order.commission.prepay.status) }}
                          </span>
                          <span
                            v-if="order.commission.tail"
                            class="commission-chip"
                          >
                            尾款 ¥{{ formatCents(order.commission.tail.amountCents) }} ·
                            {{ commissionStageText(order.commission.tail.status) }}
                          </span>
                        </template>
                        <template v-else>--</template>
                      </span>
                    </div>
                    <div class="card-row">
                      <span class="card-label">完成时间</span>
                      <span class="card-value">
                        {{ order.completedAt ? formatTime(order.completedAt) : '--' }}
                      </span>
                    </div>
                    <div
                      v-if="order.received && order.receivedByName"
                      class="card-row"
                    >
                      <span class="card-label">标记人</span>
                      <span class="card-value">{{ order.receivedByName }}</span>
                    </div>
                    <div class="card-actions">
                      <el-button
                        link
                        type="success"
                        size="small"
                        :loading="completingId === order.id"
                        :disabled="!canComplete(order)"
                        @click="handleComplete(order)"
                      >
                        {{ order.completedAt ? '已完成' : '确认完成' }}
                      </el-button>
                    </div>
                  </article>
                  <template #actions="{ open }">
                    <button
                      type="button"
                      class="swipe-action"
                      :class="order.received ? 'is-offline is-unmarked' : 'is-success is-received'"
                      :tabindex="open ? 0 : -1"
                      :data-order-id="order.id"
                      :disabled="togglingId === order.id"
                      @click="handleToggleReceived(order, team, group)"
                    >
                      {{ order.received ? '取消标记' : '标记已收单' }}
                    </button>
                  </template>
                </SwipeActionCell>
              </div>
            </div>
          </section>
        </template>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { ArrowDown, Calendar, Download, InfoFilled } from '@element-plus/icons-vue'
import { get, put } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import type { Order } from '@promo/shared/types'
import LoadFailed from '../../components/LoadFailed.vue'
import SwipeActionCell from '../../components/SwipeActionCell.vue'
import { useIsMobile } from '../../composables/useIsMobile'
import {
  auditResultText,
  commissionStageTagType,
  commissionStageText,
  displayProductPrice,
  formatCents,
  formatTime,
  maskPhone,
  statusTagType,
  statusText,
} from '../commission/utils'
import { downloadDailyOrdersExcel, todayDate } from './utils'
import type { DailyOrderExportScope } from './utils'
import type { DailyOrderManagerGroup, DailyOrderResult, DailyOrderTeamGroup } from './types'

const { isMobile } = useIsMobile()

const date = ref(todayDate())
const loading = ref(false)
const exporting = ref(false)
const loadError = ref(false)
const data = ref<DailyOrderResult | null>(null)
// 移动端同一时刻只展开一个渠道经理分组
const expandedManagerId = ref<string | null>(null)
// 移动端同一时刻只展开一条订单卡片的左滑菜单
const openOrderId = ref<string | null>(null)
// 正在提交标记的订单，防止重复点击
const togglingId = ref<string | null>(null)
// 正在提交「确认完成」的订单
const completingId = ref<string | null>(null)
// 移动端底部日期抽屉
const dateDrawerVisible = ref(false)
const calendarDate = ref(new Date(`${date.value}T00:00:00`))

const groups = computed<DailyOrderManagerGroup[]>(() => data.value?.groups || [])
const hasData = computed(() => (data.value?.total.orderCount || 0) > 0)
const receivedTotal = computed(() => data.value?.total.receivedCount || 0)

const groupKey = (group: DailyOrderManagerGroup) => group.managerId || 'unassigned'

const fetchData = async () => {
  loading.value = true
  loadError.value = false
  try {
    const res = await get<DailyOrderResult>('/admin/daily-orders', { date: date.value })
    data.value = res.data || null
    // 桌面默认展开第一个分组；移动端保持折叠，避免首屏过长
    expandedManagerId.value = isMobile.value ? null : (data.value?.groups[0]?.managerId ?? null)
  } catch (error) {
    data.value = null
    loadError.value = true
    ElMessage.error(getErrorMessage(error, '获取每日收单数据失败'))
  } finally {
    loading.value = false
  }
}

const handleDateChange = (value?: string | null) => {
  if (!value) {
    date.value = todayDate()
  }
  fetchData()
}

// 移动端：打开底部日期抽屉时定位到当前选中日期
const openDateDrawer = () => {
  calendarDate.value = new Date(`${date.value}T00:00:00`)
  dateDrawerVisible.value = true
}

// 移动端：选中日期后收起抽屉并重新取数
const handleMobileDateSelect = (day?: string) => {
  if (!day) return
  date.value = day
  dateDrawerVisible.value = false
  handleDateChange(day)
}

const toggleManager = (managerId: string) => {
  expandedManagerId.value = expandedManagerId.value === managerId ? null : managerId
}

const handleSwipeOpen = (orderId: string, open: boolean) => {
  if (open) {
    openOrderId.value = orderId
  } else if (openOrderId.value === orderId) {
    openOrderId.value = null
  }
}

// 点击左滑菜单以外的区域时收起菜单
const handleDocumentPointerDown = (event: PointerEvent) => {
  if (!openOrderId.value) return
  const target = event.target as HTMLElement | null
  if (target?.closest('[data-swipe-order]')) return
  openOrderId.value = null
}

/**
 * 标记/取消标记「已收单」：服务端持久化后即时更新本地状态与已收单计数，
 * 金额口径不变（仅 receivedCount 增减）。
 */
const handleToggleReceived = async (
  order: Order,
  team: DailyOrderTeamGroup,
  group: DailyOrderManagerGroup
) => {
  if (togglingId.value) return
  const nextReceived = !order.received
  togglingId.value = order.id
  try {
    const res = await put<{
      orderId: string
      received: boolean
      receivedAt?: string | null
      receivedByName?: string
    }>(`/admin/daily-orders/${order.id}/received`, { received: nextReceived })

    const delta = nextReceived ? 1 : -1
    order.received = nextReceived
    order.receivedAt = res.data?.receivedAt || undefined
    order.receivedByName = res.data?.receivedByName || ''
    team.receivedCount = Math.max(0, (team.receivedCount || 0) + delta)
    group.receivedCount = Math.max(0, (group.receivedCount || 0) + delta)
    if (data.value) {
      data.value.total.receivedCount = Math.max(0, (data.value.total.receivedCount || 0) + delta)
    }

    ElMessage.success(nextReceived ? '已标记为已收单' : '已取消已收单标记')
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '操作失败，请重试'))
  } finally {
    togglingId.value = null
    openOrderId.value = null
  }
}

interface CompleteOrderApiResult {
  orderId: string
  completedAt: string
  tail?: {
    settlementId: string
    amountCents: number
    status: 'pending' | 'paid' | 'canceled'
    idempotencyKey: string
    createdAt: string
  } | null
  tailSkipReason?: string
  settled?: boolean
}

// 已完成、已驳回、已结算的订单不再允许确认完成
const canComplete = (order: Order): boolean => {
  return !order.completedAt && order.status !== 'rejected' && order.status !== 'settled'
}

/**
 * 确认订单完成：服务端写 completedAt 并生成尾款流水；
 * 若预付与尾款都已打款，订单会同步置为 settled。
 */
const handleComplete = async (order: Order) => {
  if (!canComplete(order) || completingId.value) return
  completingId.value = order.id
  try {
    const res = await put<CompleteOrderApiResult>(`/admin/daily-orders/${order.id}/complete`)
    const result = res.data
    order.completedAt = result?.completedAt || order.completedAt
    if (result?.tail) {
      order.commission = {
        prepay: order.commission?.prepay ?? null,
        tail: {
          settlementId: result.tail.settlementId,
          amountCents: result.tail.amountCents,
          status: result.tail.status,
        },
        settled: !!result.settled,
      }
    } else if (order.commission) {
      order.commission.settled = !!result?.settled
    }
    if (result?.settled) {
      order.status = 'settled'
    }

    ElMessage.success(
      result?.tail
        ? `已确认完成，尾款 ¥${formatCents(result.tail.amountCents)}`
        : '已确认订单完成'
    )
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '确认完成失败，请重试'))
  } finally {
    completingId.value = null
    openOrderId.value = null
  }
}

const handleExport = async (scope: DailyOrderExportScope) => {
  if (!data.value || !hasData.value) {
    ElMessage.info('当日暂无做单数据')
    return
  }
  if (scope === 'received' && receivedTotal.value === 0) {
    ElMessage.info('当日暂无已收单数据，无法按已收单导出')
    return
  }

  exporting.value = true
  try {
    await downloadDailyOrdersExcel(data.value, { scope })
    ElMessage.success(scope === 'received' ? '已导出仅已收单数据' : '已导出全部数据')
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '导出失败'))
  } finally {
    exporting.value = false
  }
}

onMounted(() => {
  fetchData()
  document.addEventListener('pointerdown', handleDocumentPointerDown)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handleDocumentPointerDown)
})
</script>

<style lang="scss" scoped>
.daily-orders {
  min-width: 0;
}

.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
  padding: 16px;
  background: #fff;
  border-radius: 8px;
}

.toolbar-main {
  display: flex;
  flex: 1 1 auto;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
  min-width: 0;
}

.toolbar-label {
  font-size: 14px;
  color: #606266;
}

.date-picker {
  width: 180px;

  :deep(.el-input__wrapper) {
    min-height: 44px;
  }
}

.export-btn {
  min-height: 44px;
}

.caliber-note {
  width: 100%;
  margin: 0;
  overflow-wrap: anywhere;
  font-size: 12px;
  line-height: 1.6;
  color: #909399;

  strong {
    color: #606266;
  }
}

/* 移动端筛选区：日期 + 导出同一行，统计说明折叠为浮层 */
.mobile-toolbar {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-width: 0;
}

.mobile-toolbar-actions {
  display: flex;
  flex-shrink: 0;
  gap: 8px;
  align-items: center;
}

/*
 * 视觉高度 38px；::after 相对 padding box 上下各扩 4px（叠加 1px 边框后
 * 实际覆盖 44px），保证可点区域不低于 44px，且不撑高筛选区。
 */
.date-trigger,
.mobile-export-btn,
.note-trigger {
  position: relative;
  display: inline-flex;
  gap: 4px;
  align-items: center;
  justify-content: center;
  height: 38px;
  min-height: 38px;
  padding: 0 8px;
  font: inherit;
  font-size: 12px;
  color: #303133;
  cursor: pointer;
  background: #f5f7fa;
  border: 1px solid #dcdfe6;
  border-radius: 8px;

  &::after {
    position: absolute;
    top: -4px;
    right: 0;
    bottom: -4px;
    left: 0;
    content: '';
  }

  &:disabled {
    cursor: not-allowed;
    opacity: 0.6;
  }
}

.date-trigger {
  flex: 1 1 auto;
  justify-content: flex-start;
  min-width: 0;
  max-width: 180px;
  background: #fff;
}

.date-trigger-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.date-trigger-icon {
  flex-shrink: 0;
  color: #409eff;
}

.date-trigger-arrow {
  flex-shrink: 0;
  font-size: 12px;
  color: #909399;
}

.mobile-export-btn {
  color: #fff;
  background: #409eff;
  border-color: #409eff;
}

.note-trigger {
  padding: 0 6px;
  color: #606266;
  background: #fff;
}

.mobile-caliber-note {
  margin: 0;
  color: #606266;
}

/* 浮层挂到 body，避免被筛选区/安全区裁切 */
:global(.daily-caliber-popover) {
  max-width: calc(100vw - 24px);
}

/* 底部日期抽屉 */
.date-drawer {
  padding: 4px 8px calc(12px + env(safe-area-inset-bottom));
}

.date-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 8px 4px;
  font-size: 14px;
  font-weight: 600;
  color: #303133;
}

.date-calendar {
  :deep(.el-calendar__header) {
    padding: 4px 8px 0;
  }

  :deep(.el-calendar__body) {
    padding: 4px 0 0;
  }

  :deep(.el-calendar-table td) {
    border: 0;
  }

  :deep(.el-calendar-table .el-calendar-day) {
    height: 44px;
    padding: 0;
  }

  :deep(.el-calendar-table .el-calendar-day:hover) {
    background: transparent;
  }
}

.calendar-day {
  width: 100%;
  height: 44px;
  padding: 0;
  font: inherit;
  font-size: 14px;
  color: #303133;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 50%;

  &:hover {
    background: #ecf5ff;
  }

  &.is-other-month {
    color: #c0c4cc;
  }

  &.is-active {
    color: #fff;
    background: #409eff;
  }
}

.summary-card {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 12px;
  margin-top: 16px;
  padding: 16px;
  background: #fff;
  border-radius: 8px;
}

.summary-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.summary-label {
  font-size: 12px;
  color: #909399;
}

.summary-value {
  overflow-wrap: anywhere;
  font-size: 18px;
  font-weight: 600;
  color: #303133;

  &.amount {
    color: #f56c6c;
  }

  &.received {
    color: #67c23a;
  }
}

.manager-groups {
  display: flex;
  flex-direction: column;
  gap: 16px;
  margin-top: 16px;
  min-width: 0;
}

.manager-card {
  overflow: hidden;
  background: #fff;
  border: 1px solid #ebeef5;
  border-radius: 8px;
}

.manager-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  background: #f5f7fa;
}

.manager-title {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  gap: 8px;
  align-items: baseline;
  min-width: 0;
}

.manager-name {
  overflow-wrap: anywhere;
  font-size: 15px;
  font-weight: 600;
  color: #303133;
}

.manager-team {
  overflow-wrap: anywhere;
  font-size: 12px;
  color: #909399;
}

.manager-subtotal {
  display: flex;
  flex-shrink: 0;
  gap: 12px;
  font-size: 13px;
  color: #606266;
  white-space: nowrap;

  .amount {
    font-weight: 600;
    color: #f56c6c;
  }

  .received-count {
    color: #67c23a;
  }
}

.team-block {
  padding: 12px 16px 16px;

  & + .team-block {
    border-top: 1px dashed #ebeef5;
  }
}

.team-header {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
  font-size: 13px;
}

.team-name {
  overflow-wrap: anywhere;
  font-weight: 600;
  color: #606266;
}

.team-subtotal {
  flex-shrink: 0;
  color: #909399;
  white-space: nowrap;
}

.manager-collapse {
  overflow: hidden;
  background: #fff;
  border: 1px solid #ebeef5;
  border-radius: 12px;
}

.collapse-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  min-height: 44px;
  padding: 12px 15px;
  font: inherit;
  text-align: left;
  cursor: pointer;
  background: #f5f7fa;
  border: 0;
}

.collapse-main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.collapse-meta {
  overflow-wrap: anywhere;
  font-size: 12px;
  color: #909399;
}

.collapse-arrow {
  flex-shrink: 0;
  color: #909399;
  transition: transform 0.2s ease;

  &.expanded {
    transform: rotate(180deg);
  }
}

.collapse-body {
  padding: 4px 12px 12px;
}

.mobile-team {
  & + .mobile-team {
    padding-top: 12px;
    margin-top: 12px;
    border-top: 1px dashed #ebeef5;
  }
}

.mobile-team-header {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 8px;
  font-size: 13px;
}

.order-swipe {
  border: 1px solid #ebeef5;
  border-radius: 10px;

  & + .order-swipe {
    margin-top: 8px;
  }
}

.order-card {
  padding: 12px;
}

.card-top {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  justify-content: space-between;
}

.card-tags {
  display: flex;
  flex-shrink: 0;
  flex-wrap: wrap;
  gap: 6px;
  justify-content: flex-end;
}

.card-product {
  overflow-wrap: anywhere;
  font-size: 14px;
  font-weight: 600;
  color: #303133;
}

.card-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin-top: 6px;
  font-size: 12px;
}

.card-label {
  flex-shrink: 0;
  color: #909399;
}

.card-value {
  min-width: 0;
  overflow-wrap: anywhere;
  color: #606266;
  text-align: right;

  &.rejected {
    color: #f56c6c;
  }

  &.price {
    font-weight: 600;
    color: #f56c6c;
  }

  &.commission-value {
    display: flex;
    flex-direction: column;
    gap: 2px;
    align-items: flex-end;
  }
}

.commission-chip {
  font-size: 12px;
  line-height: 1.4;
  color: #606266;
}

.card-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 8px;
}

/* 桌面表格：佣金阶段两行紧凑展示 */
.commission-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  align-items: center;
}

.commission-line {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  font-size: 12px;
  color: #606266;
  white-space: nowrap;
}

.commission-empty {
  font-size: 12px;
  color: #c0c4cc;
}

@media (max-width: 768px) {
  .toolbar {
    /* 8 + 38 + 8 = 54px，符合 50~60px 的筛选区高度 */
    padding: 8px 12px;
  }

  .summary-card {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    /* 与筛选区保持 12px 间距 */
    margin-top: 12px;
    padding: 12px;
  }

  .summary-value {
    font-size: 16px;
  }

  .manager-subtotal {
    flex-wrap: wrap;
    gap: 8px;
    justify-content: flex-end;
    white-space: normal;
  }

  .export-dropdown {
    flex: 0 0 auto;
  }
}

/* 320 级窄屏：压缩间距与内边距，保证日期完整展示且不横向溢出 */
@media (max-width: 360px) {
  .mobile-toolbar,
  .mobile-toolbar-actions {
    gap: 6px;
  }

  .date-trigger {
    padding: 0 6px;
  }

  .mobile-export-btn {
    padding: 0 6px;
  }

  .note-trigger {
    padding: 0 4px;
  }
}
</style>
