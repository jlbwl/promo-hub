<template>
  <!-- 关于我们弹层：与收款信息、修改密码共用同一个底部弹层 -->
  <BottomSheet
    :show="visible"
    title="关于我们"
    @update:show="visible = $event"
  >
    <div class="about-content">
      <p class="about-version">
        产品展示系统 v1.0.0
      </p>
      <p class="about-desc">
        产品展示与管理平台。我们致力于为用户提供优质的产品展示服务。
      </p>
    </div>

    <template #footer>
      <van-button
        type="primary"
        block
        @click="visible = false"
      >
        我知道了
      </van-button>
    </template>
  </BottomSheet>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import BottomSheet from '../../../components/BottomSheet.vue'

const visible = ref(false)

const open = () => {
  visible.value = true
}

defineExpose({ open })
</script>

<style scoped lang="scss">
.about-content {
  padding: 26px 20px 10px;
  text-align: center;
}

.about-version {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-1);
}

.about-desc {
  margin: 12px 0 0;
  font-size: 13px;
  line-height: 1.7;
  color: var(--text-2);
}
</style>
