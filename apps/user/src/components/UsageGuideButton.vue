<template>
  <!-- 使用说明入口：标题栏右上角的「i」圆形图标，点击打开底部说明弹层 -->
  <div class="usage-guide">
    <button
      type="button"
      class="usage-guide__btn"
      :aria-label="`${title}使用说明`"
      aria-haspopup="dialog"
      @click.stop="visible = true"
    >
      <span
        class="usage-guide__icon"
        aria-hidden="true"
      >i</span>
    </button>

    <van-action-sheet
      v-model:show="visible"
      :title="title"
      cancel-text="关闭"
      class="usage-guide-sheet"
      teleport="body"
      :z-index="3000"
      safe-area-inset-bottom
      overlay-class="usage-guide-overlay"
    >
      <div class="usage-guide__content">
        <p
          v-if="intro"
          class="usage-guide__intro"
        >
          {{ intro }}
        </p>
        <section
          v-for="section in sections"
          :key="section.heading"
          class="usage-guide__section"
        >
          <h3 class="usage-guide__heading">
            {{ section.heading }}
          </h3>
          <ul class="usage-guide__list">
            <li
              v-for="(item, index) in section.items"
              :key="index"
              class="usage-guide__item"
            >
              {{ item }}
            </li>
          </ul>
        </section>
      </div>
    </van-action-sheet>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'

interface UsageGuideSection {
  heading: string
  items: string[]
}

defineProps<{
  title: string
  intro?: string
  sections: UsageGuideSection[]
}>()

// 弹层开关：只有点击图标时打开，不响应页面其他点击
const visible = ref(false)
</script>

<style scoped lang="scss">
.usage-guide {
  display: inline-flex;
  flex: none;
  align-items: center;
}

// 棕色细描边空心圆 + 衬线体小写 i；视觉尺寸克制，热区外扩到约 40px
.usage-guide__btn {
  position: relative;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid var(--brand);
  border-radius: 50%;
  background: transparent;
  color: var(--brand);
  cursor: pointer;

  &::after {
    content: '';
    position: absolute;
    inset: -9px;
  }

  &:active {
    background: rgba(138, 82, 34, 0.08);
  }

  &:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: 2px;
  }
}

.usage-guide__icon {
  font-family: Georgia, 'Times New Roman', 'Songti SC', serif;
  font-size: 12px;
  font-style: normal;
  line-height: 1;
  transform: translateY(-1px);
}

// 弹层内容：沿用现有弹层的字号与间距，保证移动端可读
.usage-guide__content {
  padding: 4px 18px 20px;
}

.usage-guide__intro {
  margin: 0 0 4px;
  font-size: 13px;
  line-height: 1.7;
  color: var(--ink-2);
}

.usage-guide__section {
  margin-top: 16px;
}

.usage-guide__heading {
  margin: 0 0 6px;
  padding-left: 8px;
  border-left: 3px solid var(--gold);
  font-size: 14px;
  font-weight: 650;
  line-height: 1.5;
  color: var(--ink);
}

.usage-guide__list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.usage-guide__item {
  position: relative;
  padding-left: 14px;
  font-size: 13px;
  line-height: 1.7;
  color: var(--ink-2);

  & + & {
    margin-top: 4px;
  }

  &::before {
    content: '';
    position: absolute;
    top: 9px;
    left: 2px;
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background: var(--gold);
  }
}

// 弹层挂载到 body：固定定位并压过页面标题栏、底部菜单；
// 限制最大高度，内容区内部滚动，关闭按钮不随内容滚走
:global(.usage-guide-sheet.van-action-sheet) {
  --van-action-sheet-max-height: 86dvh;
  max-height: 86dvh;
}

:global(.usage-guide-sheet .van-action-sheet__content) {
  -webkit-overflow-scrolling: auto;
  overscroll-behavior: contain;
}
</style>
