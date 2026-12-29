<template>
  <!-- 预览行的「说明」明细：桌面表格单元格与移动端卡片展开区共用 -->
  <div class="row-detail">
    <div
      v-for="(reason, index) in row.reasons"
      :key="`r-${index}`"
      class="reason-text"
    >
      {{ reason }}
    </div>
    <div
      v-if="row.code"
      class="sub-text"
    >
      {{ codeLabel(row.code) }}
    </div>
    <div
      v-if="row.action === 'manual' && row.nearMisses && row.nearMisses.length > 0"
      class="near-miss"
    >
      <span class="sub-text">最接近：</span>
      <el-button
        v-for="candidate in row.nearMisses"
        :key="`nm-${candidate.rowIndex}`"
        link
        type="primary"
        size="small"
        @click="emit('assign', row.docFileNames?.[0] ?? '', candidate.rowIndex)"
      >
        指定为 {{ candidate.label }}（{{ candidate.score }} 分）
      </el-button>
    </div>
    <div
      v-for="(warning, index) in row.warnings"
      :key="`w-${index}`"
      class="warning-text"
    >
      {{ warning }}
    </div>
    <a
      v-if="row.link && !(row.linkItems && row.linkItems.length > 0)"
      :href="row.link"
      target="_blank"
      rel="noopener noreferrer"
      class="link-text"
    >
      资料链接
    </a>
    <!-- 多码资料：按文档顺序列出每个码，并标出主做单入口 -->
    <div
      v-if="row.linkItems && row.linkItems.length > 0"
      class="link-items"
    >
      <div
        v-for="entry in row.linkItems"
        :key="`li-${entry.order}`"
        class="link-item"
      >
        <el-tag
          size="small"
          :type="linkRoleTagType(entry.role)"
        >
          {{ linkRoleLabel(entry.role) }}
        </el-tag>
        <span class="link-item-label">{{ entry.order }}. {{ entry.label }}</span>
        <a
          v-if="entry.url"
          :href="entry.url"
          target="_blank"
          rel="noopener noreferrer"
          class="link-text"
        >{{ entry.url }}</a>
        <span
          v-else
          class="sub-text"
        >{{ entry.source }}（无网址，做单提交后展示图片）</span>
      </div>
    </div>
    <!-- 小程序码原图：确认是不是要展示给用户的那一张 -->
    <img
      v-if="row.scanImageUrl"
      :src="row.scanImageUrl"
      alt="开户小程序码"
      class="scan-image"
    >
  </div>
</template>

<script setup lang="ts">
import { codeLabel, type AiLinkItem, type AiPreviewItem } from './useAiWorkbench'

defineProps<{
  row: AiPreviewItem
}>()

const emit = defineEmits<{
  /** 人工把该行指定为价格表中的某一行（rowIndex 为价格表行号） */
  assign: [docFileName: string, rowIndex: number]
}>()

/** 多码资料的码用途：task 才是用户做单入口，aux 只是前置步骤 */
const linkRoleLabel = (role: AiLinkItem['role']): string => {
  if (role === 'task') return '主做单入口'
  if (role === 'aux') return '辅助步骤'
  return '待确认'
}

const linkRoleTagType = (role: AiLinkItem['role']): 'success' | 'info' | 'warning' => {
  if (role === 'task') return 'success'
  if (role === 'aux') return 'info'
  return 'warning'
}
</script>

<style scoped>
.reason-text {
  font-size: 12px;
  line-height: 1.5;
}

.warning-text {
  font-size: 12px;
  line-height: 1.5;
  color: var(--el-color-warning);
}

.sub-text {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-top: 2px;
  word-break: break-all;
}

.link-text {
  font-size: 12px;
  color: var(--el-color-primary);
  word-break: break-all;
}

.link-items {
  margin-top: 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.link-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}

.link-item-label {
  color: var(--el-text-color-regular);
  white-space: nowrap;
}

.scan-image {
  display: block;
  width: 96px;
  height: 96px;
  object-fit: contain;
  margin-top: 6px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 4px;
  background: #fff;
}

.near-miss {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  margin-top: 4px;
}
</style>
