<template>
  <div class="team-scope-editor">
    <el-radio-group
      :model-value="modelValue.mode"
      :disabled="disabled"
      @update:model-value="handleModeChange"
    >
      <el-radio value="all">
        全部团队可见
      </el-radio>
      <el-radio value="specified">
        指定团队可见
      </el-radio>
    </el-radio-group>

    <div
      v-if="modelValue.mode === 'specified'"
      class="team-picker"
    >
      <el-input
        v-model="keyword"
        class="team-search"
        placeholder="搜索团队名称"
        clearable
        :disabled="disabled"
      />
      <div
        v-if="filteredTeams.length === 0"
        class="muted"
      >
        {{ teams.length === 0 ? '暂无可选团队（推广团队管理里给用户设置团队名称后出现）' : '没有匹配的团队' }}
      </div>
      <el-checkbox-group
        v-else
        :model-value="modelValue.teamNames"
        class="team-list"
        :disabled="disabled"
        @update:model-value="handleTeamsChange"
      >
        <el-checkbox
          v-for="team in filteredTeams"
          :key="team"
          :value="team"
          :label="team"
        />
      </el-checkbox-group>
      <div class="muted">
        已选 {{ modelValue.teamNames.length }} 个团队，未勾选的团队看不到该产品
      </div>
    </div>
    <div
      v-else
      class="muted"
    >
      默认全部团队可见；如需只对部分团队开放，选择「指定团队可见」。
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ProductTeamScopeMode, ProductTeamScopeValue } from '../api'

const props = defineProps<{
  modelValue: ProductTeamScopeValue
  teams: string[]
  disabled?: boolean
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: ProductTeamScopeValue): void
}>()

const keyword = ref('')

const filteredTeams = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  if (!kw) return props.teams
  return props.teams.filter((team) => team.toLowerCase().includes(kw))
})

const handleModeChange = (mode: string | number | boolean | undefined): void => {
  const next: ProductTeamScopeMode = mode === 'specified' ? 'specified' : 'all'
  if (next === props.modelValue.mode) return
  emit('update:modelValue', { ...props.modelValue, mode: next })
}

const handleTeamsChange = (value: unknown): void => {
  const teamNames = Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
  emit('update:modelValue', { ...props.modelValue, teamNames })
}
</script>

<style scoped>
.team-scope-editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.team-picker {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.team-search {
  width: 100%;
  max-width: 260px;
}

.team-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
  max-height: 180px;
  overflow-y: auto;
  padding: 8px 10px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
}

.team-list :deep(.el-checkbox) {
  margin-right: 0;
}

.muted {
  color: var(--el-text-color-placeholder);
  font-size: 12px;
  line-height: 18px;
}
</style>
