<template>
  <div class="kb-manage">
    <el-card
      shadow="never"
      class="summary-card"
    >
      <div class="summary-row">
        <div class="summary-main">
          <div class="summary-title">
            AI 答疑知识库
            <el-tag
              v-if="data?.dirty"
              type="warning"
              size="small"
            >
              有未发布修改
            </el-tag>
            <el-tag
              v-else
              type="success"
              size="small"
            >
              与线上一致
            </el-tag>
          </div>
          <div class="summary-meta">
            <span>线上版本：<b>{{ data?.published?.version || '—' }}</b></span>
            <span>条目数：{{ data?.entries.length || 0 }}</span>
            <span>发布时间：{{ data?.published?.publishedAt || '—' }}</span>
            <span>发布人：{{ data?.published?.publishedBy || '—' }}</span>
          </div>
          <div class="summary-hint">
            保存只改草稿；点「发布」才生效（生成 kb-YYYY-MM-DD.N 快照，不重启、不发版）。
            佣金、结算周期、产能承诺等越界内容会被服务端硬拦。
          </div>
        </div>
        <div class="summary-actions">
          <el-button
            :loading="loading"
            @click="loadAll"
          >
            刷新
          </el-button>
          <el-button
            type="primary"
            :disabled="!data?.dirty"
            @click="openPublish"
          >
            发布当前草稿
          </el-button>
        </div>
      </div>
    </el-card>

    <el-tabs
      v-model="activeTab"
      class="kb-tabs"
      @tab-change="onTabChange"
    >
      <el-tab-pane
        label="知识条目"
        name="entries"
      >
        <el-card shadow="never">
          <div class="toolbar">
            <el-input
              v-model="keyword"
              class="search-input"
              placeholder="搜索 id / 标题 / 正文 / 关键词"
              clearable
            />
          </div>

          <el-table
            v-loading="loading"
            :data="filteredEntries"
            border
            row-key="id"
            empty-text="暂无数据"
          >
            <el-table-column
              prop="id"
              label="ID"
              width="150"
            />
            <el-table-column
              prop="title"
              label="标题"
              min-width="160"
            />
            <el-table-column
              label="领域"
              width="140"
            >
              <template #default="{ row }">
                <el-tag
                  v-for="domain in row.domains"
                  :key="domain"
                  size="small"
                  class="tag-item"
                >
                  {{ domain }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column
              label="正文"
              min-width="280"
              show-overflow-tooltip
            >
              <template #default="{ row }">
                {{ row.body }}
              </template>
            </el-table-column>
            <el-table-column
              label="启用"
              width="90"
              align="center"
            >
              <template #default="{ row }">
                <el-switch
                  :model-value="row.enabled"
                  :loading="togglingId === row.id"
                  @change="toggleEnabled(row, $event === true)"
                />
              </template>
            </el-table-column>
            <el-table-column
              prop="updatedAt"
              label="更新时间"
              width="170"
            />
            <el-table-column
              label="操作"
              width="90"
              fixed="right"
            >
              <template #default="{ row }">
                <el-button
                  link
                  type="primary"
                  @click="openEdit(row)"
                >
                  编辑
                </el-button>
              </template>
            </el-table-column>
          </el-table>
        </el-card>
      </el-tab-pane>

      <el-tab-pane
        label="版本历史"
        name="versions"
      >
        <el-card shadow="never">
          <el-table
            v-loading="versionLoading"
            :data="versions"
            border
            empty-text="暂无版本"
          >
            <el-table-column
              prop="version"
              label="版本"
              width="170"
            />
            <el-table-column
              prop="publishedAt"
              label="发布时间"
              width="180"
            />
            <el-table-column
              prop="publishedBy"
              label="发布人"
              width="140"
            />
            <el-table-column
              prop="entryCount"
              label="条目数"
              width="90"
            />
            <el-table-column
              prop="note"
              label="发布说明"
              min-width="220"
            />
            <el-table-column
              label="操作"
              width="90"
            >
              <template #default="{ row }">
                <el-button
                  link
                  type="primary"
                  @click="openVersion(row.version)"
                >
                  查看
                </el-button>
              </template>
            </el-table-column>
          </el-table>
        </el-card>
      </el-tab-pane>
    </el-tabs>

    <el-dialog
      v-model="editVisible"
      title="编辑知识条目"
      width="680px"
      destroy-on-close
    >
      <el-form
        v-if="editing"
        label-width="86px"
      >
        <el-form-item label="ID">
          <span class="readonly-id">{{ editing.id }}</span>
        </el-form-item>
        <el-form-item label="标题">
          <el-input
            v-model="form.title"
            maxlength="80"
            show-word-limit
          />
        </el-form-item>
        <el-form-item label="正文">
          <el-input
            v-model="form.body"
            type="textarea"
            :rows="5"
            maxlength="300"
            show-word-limit
          />
        </el-form-item>
        <el-form-item label="领域">
          <el-input
            v-model="form.domainsText"
            placeholder="逗号分隔，如 submit,audit"
          />
        </el-form-item>
        <el-form-item label="关键词">
          <el-input
            v-model="form.keywordsText"
            placeholder="逗号分隔，如 交单,撤回"
          />
        </el-form-item>
        <el-form-item label="来源">
          <el-input v-model="form.source" />
        </el-form-item>
        <el-form-item label="启用">
          <el-switch v-model="form.enabled" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editVisible = false">
          取消
        </el-button>
        <el-button
          type="primary"
          :loading="saving"
          @click="saveEdit"
        >
          保存草稿
        </el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="publishVisible"
      title="发布知识库"
      width="460px"
    >
      <p class="publish-hint">
        发布后将立即影响落地页 AI 答疑，并生成不可变版本快照。
      </p>
      <el-input
        v-model="publishNote"
        type="textarea"
        :rows="3"
        maxlength="255"
        show-word-limit
        placeholder="发布说明（可选），如：补充交单时限口径"
      />
      <template #footer>
        <el-button @click="publishVisible = false">
          取消
        </el-button>
        <el-button
          type="primary"
          :loading="publishing"
          @click="doPublish"
        >
          确认发布
        </el-button>
      </template>
    </el-dialog>

    <el-drawer
      v-model="versionVisible"
      :title="`版本快照 ${versionDetail?.version || ''}`"
      size="60%"
    >
      <div
        v-if="versionDetail"
        class="version-detail"
      >
        <div class="version-meta">
          <span>发布时间：{{ versionDetail.publishedAt }}</span>
          <span>发布人：{{ versionDetail.publishedBy }}</span>
          <span>条目数：{{ versionDetail.entryCount }}</span>
          <span>说明：{{ versionDetail.note || '—' }}</span>
        </div>
        <el-table
          :data="versionDetail.entries"
          border
          size="small"
        >
          <el-table-column
            prop="id"
            label="ID"
            width="150"
          />
          <el-table-column
            prop="title"
            label="标题"
            width="160"
          />
          <el-table-column
            prop="body"
            label="正文"
            min-width="280"
          />
          <el-table-column
            label="启用"
            width="80"
          >
            <template #default="{ row }">
              {{ row.enabled ? '是' : '否' }}
            </template>
          </el-table-column>
        </el-table>
      </div>
    </el-drawer>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import {
  fetchKbEntries,
  fetchKbVersion,
  fetchKbVersions,
  publishKb,
  updateKbEntry,
  type KbEntriesResult,
  type KbEntry,
  type KbVersionDetail,
  type KbVersionMeta,
} from './api'

const loading = ref(false)
const versionLoading = ref(false)
const saving = ref(false)
const publishing = ref(false)
const togglingId = ref('')

const activeTab = ref<'entries' | 'versions'>('entries')
const keyword = ref('')
const data = ref<KbEntriesResult | null>(null)
const versions = ref<KbVersionMeta[]>([])

const editVisible = ref(false)
const editing = ref<KbEntry | null>(null)
const form = reactive({
  title: '',
  body: '',
  domainsText: '',
  keywordsText: '',
  source: '',
  enabled: true,
})

const publishVisible = ref(false)
const publishNote = ref('')
const versionVisible = ref(false)
const versionDetail = ref<KbVersionDetail | null>(null)

const filteredEntries = computed(() => {
  const items = data.value?.entries || []
  const text = keyword.value.trim().toLowerCase()
  if (!text) return items
  return items.filter((item) =>
    [item.id, item.title, item.body, item.keywords.join(' '), item.domains.join(' ')]
      .join(' ')
      .toLowerCase()
      .includes(text)
  )
})

function splitList(text: string): string[] {
  return text
    .split(/[,，\s]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

async function loadAll(): Promise<void> {
  loading.value = true
  try {
    data.value = await fetchKbEntries()
  } catch (error) {
    ElMessage.error((error as Error).message || '加载知识库失败')
  } finally {
    loading.value = false
  }
}

async function loadVersions(): Promise<void> {
  versionLoading.value = true
  try {
    versions.value = await fetchKbVersions()
  } catch (error) {
    ElMessage.error((error as Error).message || '加载版本历史失败')
  } finally {
    versionLoading.value = false
  }
}

function onTabChange(name: string | number): void {
  if (name === 'versions') void loadVersions()
}

function openEdit(row: KbEntry): void {
  editing.value = row
  form.title = row.title
  form.body = row.body
  form.domainsText = row.domains.join(',')
  form.keywordsText = row.keywords.join(',')
  form.source = row.source
  form.enabled = row.enabled
  editVisible.value = true
}

async function saveEdit(): Promise<void> {
  if (!editing.value) return
  saving.value = true
  try {
    await updateKbEntry(editing.value.id, {
      title: form.title,
      body: form.body,
      domains: splitList(form.domainsText),
      keywords: splitList(form.keywordsText),
      source: form.source,
      enabled: form.enabled,
    })
    ElMessage.success('已保存草稿（发布后生效）')
    editVisible.value = false
    await loadAll()
  } catch (error) {
    ElMessage.error((error as Error).message || '保存失败')
  } finally {
    saving.value = false
  }
}

async function toggleEnabled(row: KbEntry, value: boolean): Promise<void> {
  togglingId.value = row.id
  try {
    await updateKbEntry(row.id, { enabled: value })
    row.enabled = value
    if (data.value) data.value.dirty = true
    ElMessage.success(value ? '已启用（发布后生效）' : '已停用（发布后生效）')
  } catch (error) {
    ElMessage.error((error as Error).message || '操作失败')
  } finally {
    togglingId.value = ''
  }
}

function openPublish(): void {
  publishNote.value = ''
  publishVisible.value = true
}

async function doPublish(): Promise<void> {
  publishing.value = true
  try {
    const result = await publishKb(publishNote.value.trim())
    ElMessage.success(`已发布 ${result.version}，线上立即生效`)
    publishVisible.value = false
    await loadAll()
    if (activeTab.value === 'versions') await loadVersions()
  } catch (error) {
    ElMessage.error((error as Error).message || '发布失败')
  } finally {
    publishing.value = false
  }
}

async function openVersion(version: string): Promise<void> {
  try {
    versionDetail.value = await fetchKbVersion(version)
    versionVisible.value = true
  } catch (error) {
    ElMessage.error((error as Error).message || '加载版本详情失败')
  }
}

onMounted(async () => {
  await loadAll()
})
</script>

<style scoped lang="scss">
.kb-manage {
  .summary-card {
    margin-bottom: 16px;
  }

  .summary-row {
    display: flex;
    gap: 16px;
    justify-content: space-between;
    align-items: flex-start;
  }

  .summary-title {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 16px;
    font-weight: 600;
    color: #303133;
  }

  .summary-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 18px;
    margin-top: 10px;
    font-size: 13px;
    color: #606266;
  }

  .summary-hint {
    margin-top: 8px;
    font-size: 12px;
    line-height: 20px;
    color: #909399;
  }

  .summary-actions {
    display: flex;
    gap: 8px;
    flex-shrink: 0;
  }

  .toolbar {
    display: flex;
    gap: 12px;
    margin-bottom: 12px;
  }

  .search-input {
    max-width: 320px;
  }

  .tag-item {
    margin-right: 4px;
  }

  .readonly-id {
    color: #909399;
  }

  .publish-hint {
    margin: 0 0 12px;
    font-size: 13px;
    line-height: 20px;
    color: #606266;
  }

  .version-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 20px;
    margin-bottom: 12px;
    font-size: 13px;
    color: #606266;
  }
}

@media (max-width: 768px) {
  .kb-manage {
    .summary-row {
      flex-direction: column;
    }

    .summary-actions {
      width: 100%;
    }
  }
}
</style>
