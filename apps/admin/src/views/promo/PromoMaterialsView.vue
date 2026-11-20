<template>
  <div class="promo-view">
    <el-tabs v-model="activeTab">
      <el-tab-pane
        label="攻略内容"
        name="materials"
      >
        <MaterialTab v-if="activeTab === 'materials'" />
      </el-tab-pane>
      <el-tab-pane
        label="首页轮播"
        name="banners"
      >
        <BannerTab v-if="activeTab === 'banners'" />
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import MaterialTab from './components/MaterialTab.vue'
import BannerTab from './components/BannerTab.vue'

/**
 * 宣传资料：攻略内容与首页轮播分两个页签。
 * 内容与展示分离，轮播只引用攻略，避免同一段文案维护两份。
 */
const activeTab = ref<'materials' | 'banners'>('materials')
</script>

<style scoped>
.promo-view {
  background: #fff;
  border-radius: 8px;
  padding: 8px 16px 20px;
}

/* 移动端：贴边利用宽度，页签与卡片区留出触屏边距 */
@media (max-width: 768px) {
  .promo-view {
    border-radius: 0;
    padding: 4px 10px 16px;
  }
}
</style>
