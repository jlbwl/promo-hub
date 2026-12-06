<template>
  <!-- 用户信息区域 -->
  <div class="user-header">
    <div class="user-info">
      <UserAvatar
        :src="userInfo.avatar"
        :name="userInfo.nickname"
        :fallback="userInfo.teamName"
      />
      <div class="user-detail">
        <h3 class="user-name">
          {{ userInfo.teamName || userInfo.nickname }}
        </h3>
        <p class="user-id">
          {{ maskPhone(userInfo.phone) }}
        </p>
      </div>
      <UsageGuideButton
        v-bind="PROFILE_USAGE_GUIDE"
        class="user-guide"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import UserAvatar from '@/components/UserAvatar.vue'
import UsageGuideButton from '@/components/UsageGuideButton.vue'
import { PROFILE_USAGE_GUIDE } from '@/components/usageGuides'
import { maskPhone } from '../utils'

defineProps<{
  userInfo: {
    id: string
    nickname: string
    avatar: string
    phone: string
    teamName: string
  }
}>()
</script>

<style scoped lang="scss">
// 用户信息头部
.user-header {
  position: relative;
  overflow: hidden;
  padding: 34px 18px 40px;
  background: var(--mast);
  border-bottom: 1px solid var(--mast-bottom);
  color: var(--mast-ink);

  &::after {
    content: '';
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: repeating-linear-gradient(
      96deg,
      var(--stripe) 0 1px,
      transparent 1px 7px
    );
  }
}

.user-info {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 14px;
}

.user-guide {
  flex: none;
  margin-left: auto;
}

.user-detail {
  min-width: 0;

  .user-name {
    font-size: 18px;
    font-weight: 650;
    color: var(--mast-ink);
    margin-bottom: 4px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .user-id {
    font-size: 10.5px;
    letter-spacing: 0.04em;
    color: var(--mast-muted);
  }
}
</style>
