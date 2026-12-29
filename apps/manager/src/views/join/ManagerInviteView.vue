<template>
  <div class="invite-page">
    <section class="invite-card">
      <p class="invite-eyebrow">
        渠道经理招募
      </p>
      <h1 class="invite-title">
        渠道经理入驻邀请
      </h1>
      <p class="invite-subtitle">
        提交资料通过审核后，用法人实名手机号接收短信验证码，即可登录渠道经理后台放单。
      </p>

      <div class="invite-block">
        <h2 class="block-title">
          入驻所需材料
        </h2>
        <ul class="material-list">
          <li
            v-for="material in materials"
            :key="material"
            class="material-item"
          >
            <span class="material-dot" />
            {{ material }}
          </li>
        </ul>
      </div>

      <div class="invite-block">
        <h2 class="block-title">
          入驻流程
        </h2>
        <ol class="step-list">
          <li
            v-for="(step, index) in steps"
            :key="step"
            class="step-item"
          >
            <span class="step-index">{{ index + 1 }}</span>
            {{ step }}
          </li>
        </ol>
      </div>

      <div class="invite-actions">
        <el-button
          type="primary"
          size="large"
          color="#B4863F"
          @click="goJoin"
        >
          填写入驻申请
        </el-button>
        <el-button
          size="large"
          @click="goLogin"
        >
          已入驻，去登录
        </el-button>
      </div>

      <p class="invite-query">
        已提交申请？
        <el-link
          type="primary"
          :underline="false"
          @click="goStatus"
        >
          查询入驻进度
        </el-link>
      </p>

      <p class="invite-note">
        证照仅用于平台资质审核，存放于私有目录，仅审核人员可查看。
      </p>
    </section>

    <IcpFooter
      :icp-number="icpNumber"
      plain
      class="invite-icp"
    />
  </div>
</template>

<script setup lang="ts">
import { useRouter } from 'vue-router'
import { DEFAULT_ICP_NUMBER } from '@promo/shared/utils/constants'
import IcpFooter from '@promo/shared/components/IcpFooter.vue'

const router = useRouter()
const icpNumber = import.meta.env.VITE_ICP_NUMBER || DEFAULT_ICP_NUMBER

/** 与入驻海报同一材料口径，扫码或打开本页看到的要求保持一致 */
const materials = [
  '营业执照（原件拍照或扫描件）',
  '法人身份证头像页（信息清晰可辨）',
  '法人实名手机号（用于接收验证码）',
]

const steps = [
  '填写并提交入驻申请，上传营业执照与法人身份证头像页',
  '平台审核资料，结果可在入驻申请表页查看',
  '审核通过后用法人实名手机号验证码登录经理后台',
]

const goJoin = (): void => {
  void router.push('/join')
}

const goLogin = (): void => {
  void router.push('/login')
}

const goStatus = (): void => {
  void router.push('/join/status')
}
</script>

<style lang="scss" scoped>
.invite-page {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  min-height: 100vh;
  min-height: 100dvh;
  padding: 24px 16px calc(8px + env(safe-area-inset-bottom));
  box-sizing: border-box;
  background: linear-gradient(160deg, #f8f5ef 0%, #f5ebd9 55%, #efe0c6 100%);
}

.invite-card {
  width: 560px;
  max-width: 100%;
  margin: auto;
  padding: 26px 28px 22px;
  border: 1px solid rgba(180, 134, 63, 0.18);
  border-radius: 16px;
  background: #fff;
  box-shadow: 0 12px 40px rgba(120, 92, 50, 0.12);
}

.invite-eyebrow {
  margin: 0;
  color: #7a6852;
  font-size: 12px;
  letter-spacing: 2px;
}

.invite-title {
  margin: 8px 0;
  color: #241c14;
  font-size: 24px;
}

.invite-subtitle {
  margin: 0;
  color: #6b5c49;
  font-size: 14px;
  line-height: 22px;
}

.invite-block {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px dashed rgba(180, 134, 63, 0.35);
}

.block-title {
  margin: 0 0 10px;
  color: #241c14;
  font-size: 15px;
}

.material-list,
.step-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.material-item,
.step-item {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  color: #4a4034;
  font-size: 14px;
  line-height: 20px;
}

.material-dot {
  flex: none;
  width: 6px;
  height: 6px;
  margin-top: 7px;
  border-radius: 50%;
  background: #b4863f;
}

.step-index {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: rgba(180, 134, 63, 0.14);
  color: #8a6524;
  font-size: 12px;
  font-weight: 600;
}

.invite-actions {
  display: flex;
  gap: 10px;
  margin-top: 22px;

  :deep(.el-button) {
    flex: 1 1 0;
    margin-left: 0;
  }
}

.invite-query {
  margin: 12px 0 0;
  color: #909399;
  font-size: 12px;
  text-align: center;

  :deep(.el-link) {
    color: #8a6524;
    font-size: 12px;
  }
}

.invite-note {
  margin: 14px 0 0;
  color: #909399;
  font-size: 12px;
  line-height: 18px;
}

.invite-icp {
  flex: none;
  width: 100%;
  margin-top: 16px;
}

@media (max-width: 768px) {
  .invite-card {
    padding: 22px 18px 18px;
  }

  .invite-actions {
    flex-direction: column;
  }
}
</style>
