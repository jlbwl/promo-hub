<template>
  <!-- 左侧常驻导航：< 1024px 完全不渲染（display:none），移动端形态零影响 -->
  <aside
    class="app-sidebar"
    aria-label="主导航"
  >
    <div class="app-sidebar__brand">
      <van-icon
        name="shop-o"
        class="app-sidebar__logo"
      />
      <span class="app-sidebar__brand-text">产品展示平台</span>
    </div>

    <nav class="app-sidebar__nav">
      <div
        v-for="group in groups"
        :key="group.title"
        class="app-sidebar__group"
      >
        <p class="app-sidebar__group-title">
          {{ group.title }}
        </p>
        <button
          v-for="item in group.items"
          :key="item.name"
          type="button"
          class="app-sidebar__item"
          :class="{
            'app-sidebar__item--active': activeName === item.name,
            'app-sidebar__item--parent-active': item.name === activeParent,
            'app-sidebar__item--child': item.parent,
          }"
          :aria-current="activeName === item.name ? 'page' : undefined"
          @click="emit('select', item)"
        >
          <van-icon
            :name="item.icon"
            class="app-sidebar__icon"
          />
          <span class="app-sidebar__label">{{ item.label }}</span>
          <span
            v-if="badgeText(item)"
            class="app-sidebar__badge"
          >{{ badgeText(item) }}</span>
        </button>
      </div>
    </nav>
  </aside>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import {
  resolveActiveParent,
  type NavBadge,
  type NavEntryName,
  type NavGroup,
  type NavItem
} from './userNav'

const props = defineProps<{
  groups: NavGroup[]
  activeName: NavEntryName | ''
  /** 角标数字：与底部 Tab 共用同一份数据源 */
  badges?: Partial<Record<NavBadge, number>>
}>()

const emit = defineEmits<{ select: [item: NavItem] }>()

const activeParent = computed(() => resolveActiveParent(props.groups, props.activeName))

// 0 不显示角标；超过 99 收敛为 99+，与底部 Tab 的口径一致
const badgeText = (item: NavItem): string => {
  if (!item.badge) return ''
  const count = props.badges?.[item.badge] ?? 0
  if (count <= 0) return ''
  return count > 99 ? '99+' : String(count)
}
</script>

<style scoped lang="scss">
.app-sidebar {
  display: none;
}

@include desktop-sidebar {
  .app-sidebar {
    display: flex;
    flex-direction: column;
    min-width: 0;
    height: 100%;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 18px 12px 24px;
    background: var(--surface);
    border-right: 1px solid var(--line);
  }

  .app-sidebar__brand {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 10px 18px;
    color: var(--brand-deep);
  }

  .app-sidebar__logo {
    font-size: 18px;
    filter: drop-shadow(0 0 6px var(--tabbar-glow));
  }

  .app-sidebar__brand-text {
    font-size: 13px;
    font-weight: 650;
    letter-spacing: 0.04em;
  }

  .app-sidebar__nav {
    display: flex;
    flex-direction: column;
    gap: 18px;
  }

  .app-sidebar__group {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .app-sidebar__group-title {
    padding: 0 10px 6px;
    font-size: 11px;
    letter-spacing: 0.1em;
    color: var(--faint);
  }

  .app-sidebar__item {
    display: flex;
    position: relative;
    align-items: center;
    gap: 10px;
    width: 100%;
    height: 40px;
    padding: 0 10px;
    border: none;
    border-radius: 10px;
    background: transparent;
    color: var(--ink-2);
    font: inherit;
    font-size: 14px;
    letter-spacing: 0.02em;
    text-align: left;
    cursor: pointer;
    transition: color 0.2s ease, background 0.2s ease;

    &:hover {
      background: var(--surface-2);
      color: var(--brand-deep);
    }

    &:focus-visible {
      outline: 2px solid var(--brand);
      outline-offset: 2px;
    }
  }

  .app-sidebar__icon {
    flex: 0 0 auto;
    font-size: 17px;
  }

  .app-sidebar__label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  // 二级项：缩进一级、字号略收，避免与一级项抢视觉
  .app-sidebar__item--child {
    height: 34px;
    padding-left: 36px;
    font-size: 13px;
    color: var(--muted);
  }

  .app-sidebar__item--active,
  .app-sidebar__item--parent-active {
    background: var(--surface-2);
    color: var(--brand-deep);
  }

  .app-sidebar__item--active {
    font-weight: 650;

    &::before {
      content: '';
      position: absolute;
      top: 10px;
      bottom: 10px;
      left: 0;
      width: 3px;
      border-radius: 0 3px 3px 0;
      background: var(--brand);
    }

    .app-sidebar__icon {
      filter: drop-shadow(0 0 6px var(--tabbar-glow));
    }
  }

  .app-sidebar__badge {
    flex: 0 0 auto;
    min-width: 17px;
    height: 17px;
    padding: 0 5px;
    border-radius: 999px;
    background: var(--brand);
    color: #fff8ed;
    font-size: 10.5px;
    font-weight: 650;
    line-height: 17px;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
}
</style>
