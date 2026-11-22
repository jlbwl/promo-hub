<template>
  <van-popup
    :show="show"
    position="center"
    :style="{ width: '92%', maxWidth: '460px', maxHeight: '84%', borderRadius: '16px', overflow: 'hidden' }"
    @update:show="emit('update:show', $event)"
  >
    <div class="batch-dialog">
      <div class="dialog-header">
        <div class="header-icon">
          <van-icon
            name="certificate"
            size="22"
          />
        </div>
        <div class="header-text">
          <h3>批量生成授权码</h3>
          <p>为多名员工各生成一个一次性授权码</p>
        </div>
        <van-icon
          name="cross"
          class="close-icon"
          @click="emit('update:show', false)"
        />
      </div>

      <div class="dialog-body">
        <!-- 选择员工 -->
        <div
          v-if="results.length === 0"
          class="select-area"
        >
          <div class="select-toolbar">
            <span class="selected-count">已选 {{ selected.length }} / {{ selectable.length }}</span>
            <button
              class="link-btn"
              type="button"
              @click="toggleAll"
            >
              {{ allSelected ? '取消全选' : '全选' }}
            </button>
          </div>

          <van-checkbox-group v-model="selected">
            <label
              v-for="emp in selectable"
              :key="emp.id"
              class="employee-row"
            >
              <van-checkbox :name="emp.id" />
              <div class="employee-meta">
                <div class="employee-name">{{ emp.nickname }}</div>
                <div class="employee-phone">{{ maskPhone(emp.phone) }}</div>
              </div>
            </label>
          </van-checkbox-group>

          <p
            v-if="selectable.length === 0"
            class="empty-tip"
          >
            暂无可用员工
          </p>

          <div class="action-row">
            <van-button
              type="primary"
              block
              :disabled="selected.length === 0"
              :loading="generating"
              @click="generate"
            >
              为 {{ selected.length }} 名员工生成授权码
            </van-button>
          </div>
        </div>

        <!-- 生成结果 -->
        <div
          v-else
          class="result-area"
        >
          <p class="result-summary">
            成功 {{ successItems.length }} 个，授权码 {{ ttlMinutes }} 分钟内有效、仅可使用一次。
          </p>
          <div
            v-for="item in successItems"
            :key="item.employeeId"
            class="result-item"
          >
            <div class="result-name">
              {{ item.employeeName || item.employeeId }}
            </div>
            <div class="result-code">{{ item.code }}</div>
            <van-button
              size="mini"
              type="primary"
              plain
              @click="copy(`${item.employeeName || ''} ${linkOf(item)}`)"
            >
              复制链接
            </van-button>
          </div>

          <div class="action-row">
            <van-button
              type="primary"
              plain
              block
              @click="copyAll"
            >
              复制全部授权码
            </van-button>
            <van-button
              type="default"
              block
              class="sec-btn"
              @click="backToSelect"
            >
              继续生成
            </van-button>
          </div>
        </div>
      </div>
    </div>
  </van-popup>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { showToast } from 'vant'
import { post } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { maskPhone } from '../utils'
import { toAbsoluteEmployeeLoginUrl } from '../../../utils/employeeLoginUrl'
import type { Employee } from '@promo/shared/types'

interface BatchItem {
  employeeId: string
  ok: boolean
  employeeName?: string
  code?: string
  link?: string
  message?: string
}

interface BatchResult {
  total: number
  successCount: number
  failedCount: number
  ttlMinutes: number
  items: BatchItem[]
}

const props = defineProps<{
  show: boolean
  employees: Employee[]
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  changed: []
}>()

const selected = ref<string[]>([])
const generating = ref(false)
const results = ref<BatchItem[]>([])
const ttlMinutes = ref(30)

// 只允许勾选启用中的员工
const selectable = computed(() => props.employees.filter((emp) => emp.status === 'active'))
const allSelected = computed(() => selectable.value.length > 0 && selected.value.length === selectable.value.length)
const successItems = computed(() => results.value.filter((item) => item.ok && item.code))

watch(
  () => props.show,
  (visible) => {
    if (visible) {
      selected.value = []
      results.value = []
    }
  }
)

function toggleAll() {
  selected.value = allSelected.value ? [] : selectable.value.map((emp) => emp.id)
}

function linkOf(item: BatchItem): string {
  // 后端 link 为用户端 base 内的相对路径，需补 /user 前缀后再复制
  return toAbsoluteEmployeeLoginUrl(item.link || '')
}

async function generate() {
  if (selected.value.length === 0) {
    showToast('请先选择员工')
    return
  }
  generating.value = true
  try {
    const res = await post<BatchResult>('/employees/authorizations/batch', {
      employeeIds: selected.value,
    })
    results.value = res.data.items || []
    ttlMinutes.value = res.data.ttlMinutes || 30
    emit('changed')
    const failed = results.value.filter((item) => !item.ok)
    if (failed.length > 0) {
      showToast(`有 ${failed.length} 名员工生成失败`)
    }
  } catch (err) {
    showToast(getErrorMessage(err, '批量生成授权失败'))
  } finally {
    generating.value = false
  }
}

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    showToast('已复制')
  } catch {
    showToast(text)
  }
}

async function copyAll() {
  const text = successItems.value
    .map((item) => `${item.employeeName || item.employeeId}\t${item.code}\t${linkOf(item)}`)
    .join('\n')
  await copy(text)
}

function backToSelect() {
  results.value = []
  selected.value = []
}
</script>

<style scoped lang="scss">
.batch-dialog {
  display: flex;
  flex-direction: column;
  max-height: 84vh;
  background: var(--surface);
}

.dialog-header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 18px 20px;
  background: var(--mast);
  flex-shrink: 0;

  .header-icon {
    width: 38px;
    height: 38px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(138, 82, 34, 0.08);
    border-radius: 50%;
    color: var(--brand);
    flex-shrink: 0;
  }

  .header-text {
    flex: 1;
    min-width: 0;

    h3 {
      margin: 0;
      font-size: 17px;
      font-weight: 650;
      color: var(--mast-ink);
    }

    p {
      margin: 2px 0 0;
      font-size: 12px;
      color: var(--mast-muted);
    }
  }

  .close-icon {
    font-size: 20px;
    color: var(--mast-muted);
    cursor: pointer;
    padding: 4px;
  }
}

.dialog-body {
  padding: 16px 18px 22px;
  overflow-y: auto;
}

.select-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;

  .selected-count {
    font-size: 13px;
    color: var(--muted);
  }

  .link-btn {
    background: none;
    border: none;
    color: var(--brand-deep);
    font-size: 13px;
    cursor: pointer;
    padding: 4px;
  }
}

.employee-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 2px;
  border-bottom: 1px solid var(--line-soft);
  cursor: pointer;

  &:last-child {
    border-bottom: none;
  }

  .employee-meta {
    flex: 1;
    min-width: 0;
  }

  .employee-name {
    font-size: 14px;
    color: var(--ink);
  }

  .employee-phone {
    font-size: 12px;
    color: var(--faint);
    margin-top: 2px;
  }
}

.empty-tip {
  text-align: center;
  font-size: 12px;
  color: var(--faint);
  margin: 16px 0;
}

.action-row {
  margin-top: 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;

  .sec-btn {
    margin-top: 2px;
  }
}

.result-summary {
  font-size: 13px;
  color: var(--muted);
  line-height: 1.6;
  margin: 0 0 12px;
}

.result-item {
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 10px 12px;
  margin-bottom: 10px;
  background: var(--surface-2);

  .result-name {
    font-size: 13px;
    font-weight: 650;
    color: var(--ink);
  }

  .result-code {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 14px;
    word-break: break-all;
    color: var(--ink);
    margin: 6px 0 8px;
  }
}
</style>
