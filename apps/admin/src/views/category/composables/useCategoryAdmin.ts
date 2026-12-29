import { logger } from '@promo/shared/utils/logger'
import { ref, onMounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { get, post, put } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import {
  appendQrCodeToWorkbook,
  buildDispatchRows,
  buildSnapshotItems,
  computeDispatchDiff,
  createDispatchImageDataUrl,
  createDispatchWorkbook,
  downloadWorkbook,
  getDispatchDateStr,
  listUnresolvedCategoryTitles,
} from '../utils'
import type { DispatchSnapshotItem, QrCodeItem } from '../utils'
import type { PaginatedResponse, Product, ProductCategory } from '@promo/shared/types'

/**
 * 分类管理页：分类列表加载、归档/启用切换与一键派单导出
 */
export function useCategoryAdmin() {
  // 加载状态
  const loading = ref(false)
  // 是否加载失败：失败时展示失败态与重试入口
  const loadError = ref(false)

  // 表格数据
  const tableData = ref<ProductCategory[]>([])

  // 加载数据
  const loadData = async () => {
    loading.value = true
    loadError.value = false
    try {
      const res = await get<{ list: ProductCategory[] }>('/categories', { includeArchived: 'true' })
      tableData.value = res.data?.list || []
    } catch (error) {
      loadError.value = true
      ElMessage.error(getErrorMessage(error, '获取数据失败'))
    } finally {
      loading.value = false
    }
  }

  // 切换状态
  const handleToggleStatus = async (row: ProductCategory) => {
    const newStatus = row.status === 'active' ? 'archived' : 'active'
    const action = newStatus === 'active' ? '启用' : '归档'
    try {
      await ElMessageBox.confirm(`确定要${action}分类「${row.name}」吗？`, '提示', {
        confirmButtonText: '确定',
        cancelButtonText: '取消',
        type: 'warning'
      })
      if (newStatus === 'archived') {
        await import('@promo/shared/utils/request').then(({ del }) => del(`/categories/${row.id}`))
      } else {
        await put(`/categories/${row.id}`, { status: newStatus })
      }
      ElMessage.success(`${action}成功`)
      loadData()
    } catch (error) {
      if (error !== 'cancel') {
        ElMessage.error(getErrorMessage(error, '操作失败'))
      }
    }
  }

  // 拉取全部已发布产品（后端单页上限为 100，循环分页，避免产品超过 100 时静默漏行）
  const fetchPublishedProducts = async (): Promise<{ products: Product[]; total: number }> => {
    const PAGE_SIZE = 100
    const products: Product[] = []
    let total = 0

    for (let page = 1; ; page++) {
      const res = await get<PaginatedResponse<Product>>('/products', {
        adminMode: 'true',
        status: 'published',
        page,
        pageSize: PAGE_SIZE,
      })
      const data = res.data
      const list = data?.list || []
      total = data?.total ?? products.length + list.length
      products.push(...list)

      const totalPages = data?.totalPages ?? Math.ceil(total / PAGE_SIZE)
      if (list.length === 0 || products.length >= total || page >= totalPages) break
    }

    return { products, total }
  }

  // 数据为空或不完整时终止导出并明示，禁止生成残缺派单表
  const ensureProductsComplete = (products: Product[], total: number): boolean => {
    if (products.length === 0) {
      ElMessage.info('暂无开放的产品')
      return false
    }
    if (products.length < total) {
      ElMessage.error(`产品数据未拉取完整（${products.length}/${total}），已取消导出，请重试`)
      return false
    }
    return true
  }

  // 导出前提示分类解析失败的产品：兜底「未分类」可用，但不能让数据问题静默发生
  const warnUnresolvedCategories = (products: Product[], categoryList: ProductCategory[]) => {
    const titles = listUnresolvedCategoryTitles(products, categoryList)
    if (titles.length === 0) return
    logger.warn('[派单导出] 以下产品未能解析分类，将按「未分类」导出:', titles)
    const preview = titles.slice(0, 3).join('、')
    ElMessage.warning(
      `${titles.length} 个产品未能匹配到分类（${preview}${titles.length > 3 ? ' 等' : ''}），已按「未分类」导出，请检查产品分类数据`
    )
  }

  // 一键派单导出Excel（fallbackQrDataUrl 为默认二维码获取失败时的回退图片；dateStr 为选定派单日期）
  const exportProducts = async (fallbackQrDataUrl: string, dateStr: string = getDispatchDateStr('next')) => {
    try {
      const { products, total } = await fetchPublishedProducts()
      if (!ensureProductsComplete(products, total)) return

      const categories = await get<{ list: ProductCategory[] }>('/categories')
      const categoryList = categories.data?.list || []
      warnUnresolvedCategories(products, categoryList)

      // 上一次导出的快照作为对比基线；读取失败不阻断导出，状态列留空且本次不推进基线
      let baselineItems: DispatchSnapshotItem[] = []
      let baselineLoaded = false
      try {
        const baselineRes = await get<{ items: DispatchSnapshotItem[] }>('/admin/dispatch-export/baseline')
        baselineItems = baselineRes.data?.items || []
        baselineLoaded = true
      } catch (error) {
        logger.error('读取派单导出基线失败:', error)
      }

      const rows = buildDispatchRows(products, categoryList)
      const diff = computeDispatchDiff(rows, baselineItems)

      const workbook = await createDispatchWorkbook(products, categoryList, diff, dateStr)

      let currentQrCodeDataUrl = fallbackQrDataUrl
      try {
        const qrRes = await get<QrCodeItem>('/admin/qrcodes/default')
        if (qrRes.data && qrRes.data.dataUrl) {
          currentQrCodeDataUrl = qrRes.data.dataUrl
        }
      } catch (error) {
        logger.error('获取默认二维码失败:', error)
      }

      appendQrCodeToWorkbook(workbook, currentQrCodeDataUrl)

      const fileName = `派单表_${dateStr}.xlsx`

      await downloadWorkbook(workbook, fileName)

      // 下载触发成功后再写快照；基线读取失败时不写，避免跳过对比后丢失变化
      let snapshotSaved = false
      if (baselineLoaded) {
        try {
          await post('/admin/dispatch-export/snapshots', { items: buildSnapshotItems(rows) })
          snapshotSaved = true
        } catch (error) {
          logger.error('保存派单导出快照失败:', error)
        }
      }

      if (!baselineLoaded) {
        ElMessage.warning('未能读取上次导出基线，本次「更新状态」列为空，未更新对比基线')
      } else if (!snapshotSaved) {
        ElMessage.warning('派单表已导出，但对比基线保存失败，下次导出可能重复标记')
      } else if (baselineItems.length === 0) {
        ElMessage.success('派单表导出成功，已建立对比基线')
      } else {
        ElMessage.success('派单表导出成功')
      }
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '导出失败'))
    }
  }

  // 导出图片：与表格导出同一批产品、同一套列（含更新状态与下架行）与同一二维码；
  // 只读取基线做对比，不写入快照（快照仅由表格导出推进），返回图片数据供页面按端下载或预览
  const exportProductsImage = async (
    fallbackQrDataUrl: string,
    dateStr: string = getDispatchDateStr('next')
  ): Promise<{ dataUrl: string; fileName: string } | null> => {
    try {
      const { products, total } = await fetchPublishedProducts()
      if (!ensureProductsComplete(products, total)) return null

      const categories = await get<{ list: ProductCategory[] }>('/categories')
      const categoryList = categories.data?.list || []
      warnUnresolvedCategories(products, categoryList)

      // 上一次导出的快照作为对比基线；读取失败时状态列留空，不影响图片导出
      let baselineItems: DispatchSnapshotItem[] = []
      try {
        const baselineRes = await get<{ items: DispatchSnapshotItem[] }>('/admin/dispatch-export/baseline')
        baselineItems = baselineRes.data?.items || []
      } catch (error) {
        logger.error('读取派单导出基线失败:', error)
      }

      const diff = computeDispatchDiff(buildDispatchRows(products, categoryList), baselineItems)

      let currentQrCodeDataUrl = fallbackQrDataUrl
      try {
        const qrRes = await get<QrCodeItem>('/admin/qrcodes/default')
        if (qrRes.data && qrRes.data.dataUrl) {
          currentQrCodeDataUrl = qrRes.data.dataUrl
        }
      } catch (error) {
        logger.error('获取默认二维码失败:', error)
      }

      const dataUrl = await createDispatchImageDataUrl(
        products,
        categoryList,
        currentQrCodeDataUrl,
        dateStr,
        diff
      )
      if (!dataUrl) {
        ElMessage.error('图片生成失败，请重试')
        return null
      }

      return { dataUrl, fileName: `派单表_${dateStr}.png` }
    } catch (error) {
      ElMessage.error(getErrorMessage(error, '导出失败'))
      return null
    }
  }

  onMounted(() => {
    loadData()
  })

  return {
    loading,
    loadError,
    tableData,
    loadData,
    handleToggleStatus,
    exportProducts,
    exportProductsImage,
  }
}
