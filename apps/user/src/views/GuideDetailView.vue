<template>
  <div class="guide-page">
    <van-nav-bar
      title="攻略"
      left-arrow
      @click-left="goBack"
    />

    <div
      v-if="loading"
      class="state-block"
    >
      <van-loading size="22" />
    </div>

    <div
      v-else-if="loadError"
      class="state-block"
    >
      <p class="state-text">
        {{ loadError }}
      </p>
      <van-button
        size="small"
        plain
        @click="loadGuide"
      >
        重新加载
      </van-button>
    </div>

    <article
      v-else-if="guide"
      class="guide-article"
    >
      <h1 class="guide-title">
        {{ guide.title }}
      </h1>
      <p
        v-if="guide.summary"
        class="guide-summary"
      >
        {{ guide.summary }}
      </p>

      <!--
        正文在服务端入库前已做 sanitizeRichText（白名单标签/属性），
        前端只负责渲染，避免二次清洗导致样式与图片丢失；
        渲染前把文本里的裸网址转为可点击链接（详见 useAutoLink）。
      -->
      <div
        class="guide-content"
        v-html="renderedContent"
      />
    </article>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { get } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { logger } from '@promo/shared/utils/logger'
import { autoLinkHtml } from '../composables/useAutoLink'
import { sanitizeHtml } from '@promo/shared/components/rich-editor/sanitizeHtml'
import type { PromoMaterial } from '@promo/shared/types'

/**
 * 攻略详情：/guide/:id
 * 免登录可看（与首页轮播一致），只渲染已发布内容；未发布/已下线由接口返回 404。
 */
const route = useRoute()
const router = useRouter()

const guide = ref<PromoMaterial | null>(null)
const loading = ref(false)
const loadError = ref('')

/** 正文渲染前做裸网址可点击处理，正文其他结构原样保留 */
const renderedContent = computed(() => sanitizeHtml(autoLinkHtml(guide.value?.content || '')))

const goBack = () => {
  if (window.history.length > 1) {
    router.back()
    return
  }
  router.replace({ name: 'Home' })
}

const loadGuide = async () => {
  const id = String(route.params.id || '')
  if (!id) {
    loadError.value = '攻略不存在或已下线'
    return
  }

  loading.value = true
  loadError.value = ''
  try {
    const res = await get<PromoMaterial>(`/promo-materials/${id}`)
    guide.value = res.data
    if (res.data?.title) {
      document.title = `${res.data.title} - 攻略`
    }
  } catch (error) {
    guide.value = null
    loadError.value = getErrorMessage(error, '攻略不存在或已下线')
    logger.warn('[攻略详情] 加载失败', error)
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void loadGuide()
})
</script>

<style scoped lang="scss">
.guide-page {
  min-height: 100vh;
  background: var(--surface-2);
}

.state-block {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 56px 20px;
}

.state-text {
  margin: 0;
  font-size: 13px;
  color: var(--ink-2);
}

.guide-article {
  max-width: 720px;
  margin: 0 auto;
  padding: 16px 16px 40px;
  background: var(--surface);
}

.guide-title {
  margin: 0 0 6px;
  font-size: 20px;
  line-height: 28px;
  font-weight: 600;
  color: var(--ink);
}

.guide-summary {
  margin: 0 0 14px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--line);
  font-size: 13px;
  line-height: 20px;
  color: var(--ink-2);
}

// 富文本正文：统一移动端阅读节奏，图片自适应不溢出
.guide-content {
  font-size: 14px;
  line-height: 1.75;
  color: var(--ink-2);
  word-break: break-word;

  :deep(p) {
    margin: 0 0 12px;
  }

  :deep(h2),
  :deep(h3) {
    margin: 20px 0 8px;
    font-size: 15px;
    line-height: 22px;
    font-weight: 600;
    color: var(--ink);
  }

  :deep(img) {
    display: block;
    max-width: 100%;
    height: auto;
    margin: 12px auto;
    border-radius: 6px;
  }

  // 正文链接（含自动识别的裸网址）：可点击可识别，长链接可换行
  :deep(a) {
    color: var(--brand);
    text-decoration: underline;
    word-break: break-all;
  }

  :deep(ul),
  :deep(ol) {
    margin: 0 0 12px;
    padding-left: 20px;
  }

  :deep(li) {
    margin-bottom: 6px;
  }

  :deep(table) {
    width: 100%;
    margin: 12px 0;
    border-collapse: collapse;
    font-size: 13px;
  }

  :deep(th),
  :deep(td) {
    padding: 8px;
    border: 1px solid var(--line);
    text-align: left;
    vertical-align: top;
  }

  :deep(blockquote) {
    margin: 12px 0;
    padding: 8px 12px;
    border-left: 3px solid var(--brand);
    background: var(--surface-2);
    color: var(--ink-2);
  }
}

@include desktop {
  .guide-article {
    margin-top: 16px;
    border-radius: var(--r-md);
    padding: 24px 28px 44px;
  }
}
</style>
