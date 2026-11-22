<template>
  <van-popup
    :show="show"
    position="center"
    :style="{ width: '92%', maxWidth: '440px', maxHeight: '82%', borderRadius: '16px', overflow: 'hidden' }"
    @update:show="emit('update:show', $event)"
  >
    <div class="auth-dialog">
      <div class="dialog-header">
        <div class="header-icon">
          <van-icon
            name="shield-o"
            size="22"
          />
        </div>
        <div class="header-text">
          <h3>员工授权登录</h3>
          <p v-if="employee">
            {{ employee.nickname }} · {{ maskPhone(employee.phone) }}
          </p>
        </div>
        <van-icon
          name="cross"
          class="close-icon"
          @click="emit('update:show', false)"
        />
      </div>

      <div class="dialog-body">
        <!-- 本次生成的一次性授权码 -->
        <div
          v-if="generated"
          class="generated-block"
        >
          <div class="block-title">
            授权码（仅显示这一次）
          </div>
          <div class="code-box">
            {{ generated.code }}
          </div>
          <div class="link-row">
            <span class="link-text">{{ absoluteLink }}</span>
            <van-button
              size="mini"
              type="primary"
              plain
              @click="copy(absoluteLink)"
            >
              复制链接
            </van-button>
          </div>
          <p class="expire-tip">
            {{ generated.ttlMinutes }} 分钟内有效，使用一次即失效；换设备需重新授权。
          </p>
        </div>

        <div class="action-row">
          <van-button
            type="primary"
            block
            :loading="generating"
            @click="generate"
          >
            {{ generated ? '重新生成授权码' : '生成授权码' }}
          </van-button>
        </div>

        <!-- 授权记录 -->
        <div class="section">
          <div class="section-title">
            授权记录
          </div>
          <p
            v-if="activeAuthorization"
            class="section-hint"
          >
            当前有可用授权，未使用前可撤销。
          </p>
          <van-button
            v-if="activeAuthorization"
            size="small"
            type="danger"
            plain
            :loading="revoking"
            @click="revokeAuthorization"
          >
            撤销当前未使用的授权码
          </van-button>
          <ul
            v-if="authorizations.length"
            class="record-list"
          >
            <li
              v-for="item in authorizations"
              :key="item.id"
              class="record-item"
            >
              <span class="record-status" :class="statusClass(item.status, item.expiresAt)">
                {{ statusText(item.status, item.expiresAt) }}
              </span>
              <span class="record-time">{{ formatTime(item.createdAt) }}</span>
            </li>
          </ul>
          <p
            v-else
            class="section-empty"
          >
            暂无授权记录
          </p>
        </div>

        <!-- 已绑定设备 -->
        <div class="section">
          <div class="section-title">
            已绑定设备
          </div>
          <div
            v-for="device in devices"
            :key="device.id"
            class="device-item"
          >
            <div class="device-info">
              <div class="device-name">
                {{ device.deviceName || '未命名设备' }}
              </div>
              <div class="device-time">
                绑定于 {{ formatTime(device.boundAt) }}
              </div>
            </div>
            <van-button
              size="mini"
              type="danger"
              plain
              @click="unbindDevice(device.id)"
            >
              解绑
            </van-button>
          </div>
          <p
            v-if="devices.length === 0"
            class="section-empty"
          >
            尚未绑定设备
          </p>
        </div>
      </div>
    </div>
  </van-popup>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { showConfirmDialog, showToast } from 'vant'
import { get, post, del } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { maskPhone } from '../utils'
import { toAbsoluteEmployeeLoginUrl } from '../../../utils/employeeLoginUrl'
import type { Employee } from '@promo/shared/types'

interface GeneratedAuthorization {
  authorizationId: string
  code: string
  link: string
  expiresAt: string
  ttlMinutes: number
}

interface AuthorizationItem {
  id: string
  status: string
  expiresAt: string
  usedAt: string | null
  revokedAt: string | null
  revokeReason: string
  createdAt: string
}

interface DeviceItem {
  id: string
  deviceName: string
  boundAt: string
  lastSeenAt: string | null
}

const props = defineProps<{
  show: boolean
  employee: Employee | null
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  // 授权/撤销/解绑后提示父级刷新列表
  changed: []
}>()

const generating = ref(false)
const revoking = ref(false)
const generated = ref<GeneratedAuthorization | null>(null)
const authorizations = ref<AuthorizationItem[]>([])
const devices = ref<DeviceItem[]>([])

const activeAuthorization = computed(() => {
  const now = Date.now()
  return authorizations.value.find((item) => item.status === 'active' && new Date(item.expiresAt).getTime() > now)
    || null
})

// 后端 link 为用户端 base 内的相对路径，展示与复制都必须补上 /user 前缀
const absoluteLink = computed(() => (
  generated.value ? toAbsoluteEmployeeLoginUrl(generated.value.link) : ''
))

function statusText(status: string, expiresAt: string): string {
  if (status === 'used') return '已使用'
  if (status === 'revoked') return '已撤销'
  if (new Date(expiresAt).getTime() <= Date.now()) return '已过期'
  return '待使用'
}

function statusClass(status: string, expiresAt: string): string {
  if (status !== 'active') return 'is-muted'
  if (new Date(expiresAt).getTime() <= Date.now()) return 'is-muted'
  return 'is-active'
}

function formatTime(value: string | null): string {
  if (!value) return '-'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '-'
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getMonth() + 1}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

async function loadAuthorizations() {
  if (!props.employee) return
  try {
    const res = await get<AuthorizationItem[]>(`/employees/${props.employee.id}/authorizations`)
    authorizations.value = res.data || []
  } catch (err) {
    showToast(getErrorMessage(err, '获取授权记录失败'))
  }
}

async function loadDevices() {
  if (!props.employee) return
  try {
    const res = await get<DeviceItem[]>(`/employees/${props.employee.id}/devices`)
    devices.value = res.data || []
  } catch (err) {
    showToast(getErrorMessage(err, '获取设备失败'))
  }
}

async function refreshAll() {
  generated.value = null
  await Promise.all([loadAuthorizations(), loadDevices()])
}

watch(
  () => props.show,
  (visible) => {
    if (visible) {
      void refreshAll()
    }
  }
)

async function generate() {
  if (!props.employee) return
  generating.value = true
  try {
    const res = await post<GeneratedAuthorization>(`/employees/${props.employee.id}/authorizations`)
    generated.value = res.data
    emit('changed')
    await loadAuthorizations()
  } catch (err) {
    showToast(getErrorMessage(err, '生成授权失败'))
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

async function revokeAuthorization() {
  const target = activeAuthorization.value
  if (!target) return
  try {
    await showConfirmDialog({
      title: '撤销授权码',
      message: '撤销后该授权码立即失效，已绑定设备的登录不受影响。确定继续吗？',
      confirmButtonText: '撤销',
      confirmButtonColor: '#9C382D',
    })
  } catch {
    return
  }
  revoking.value = true
  try {
    await post(`/employees/authorizations/${target.id}/revoke`)
    showToast('授权已撤销')
    generated.value = null
    emit('changed')
    await refreshAll()
  } catch (err) {
    showToast(getErrorMessage(err, '撤销失败'))
  } finally {
    revoking.value = false
  }
}

async function unbindDevice(deviceId: string) {
  if (!props.employee) return
  try {
    await showConfirmDialog({
      title: '解绑设备',
      message: '解绑后该设备需重新授权才能登录，其它设备不受影响。确定继续吗？',
      confirmButtonText: '解绑',
      confirmButtonColor: '#9C382D',
    })
  } catch {
    return
  }
  try {
    await del(`/employees/${props.employee.id}/devices/${deviceId}`)
    showToast('设备已解绑')
    emit('changed')
    await loadDevices()
  } catch (err) {
    showToast(getErrorMessage(err, '解绑失败'))
  }
}
</script>

<style scoped lang="scss">
.auth-dialog {
  display: flex;
  flex-direction: column;
  max-height: 82vh;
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

.generated-block {
  border: 1px dashed var(--brand);
  border-radius: 12px;
  padding: 14px;
  background: var(--surface-2);
  margin-bottom: 14px;

  .block-title {
    font-size: 13px;
    font-weight: 650;
    color: var(--brand-deep);
    margin-bottom: 8px;
  }

  .code-box {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 15px;
    letter-spacing: 0.02em;
    word-break: break-all;
    color: var(--ink);
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 8px;
    padding: 10px 12px;
  }

  .link-row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 10px;

    .link-text {
      flex: 1;
      min-width: 0;
      font-size: 12px;
      color: var(--muted);
      word-break: break-all;
    }
  }

  .expire-tip {
    margin: 10px 0 0;
    font-size: 12px;
    color: var(--muted);
    line-height: 1.6;
  }
}

.action-row {
  margin-bottom: 6px;
}

.section {
  margin-top: 20px;

  .section-title {
    font-size: 14px;
    font-weight: 650;
    color: var(--ink);
    margin-bottom: 8px;
  }

  .section-hint {
    font-size: 12px;
    color: var(--muted);
    margin: 0 0 8px;
  }

  .section-empty {
    font-size: 12px;
    color: var(--faint);
    margin: 4px 0 0;
  }
}

.record-list {
  list-style: none;
  padding: 0;
  margin: 10px 0 0;

  .record-item {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 6px 0;
    border-bottom: 1px solid var(--line-soft);

    &:last-child {
      border-bottom: none;
    }
  }

  .record-status {
    font-size: 13px;

    &.is-active {
      color: var(--brand-deep);
      font-weight: 650;
    }

    &.is-muted {
      color: var(--muted);
    }
  }

  .record-time {
    font-size: 12px;
    color: var(--faint);
  }
}

.device-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 0;
  border-bottom: 1px solid var(--line-soft);

  &:last-child {
    border-bottom: none;
  }

  .device-info {
    flex: 1;
    min-width: 0;
  }

  .device-name {
    font-size: 14px;
    color: var(--ink);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .device-time {
    font-size: 12px;
    color: var(--faint);
    margin-top: 2px;
  }
}
</style>
