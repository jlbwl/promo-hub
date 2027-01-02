import { Router } from 'express'
import {
  getQueue,
  addQueueItem,
  deleteQueueItem,
  markQueueItemDone,
  reorderQueueItems,
} from '../controllers/queue.controller.js'
import { requireUser } from '../middleware/auth.js'

const router: Router = Router()

/**
 * 产品大厅「我的排单」队列：全部接口只作用于当前登录用户自己的队列。
 * requireUser 与仓库现有约定一致（管理员/普通用户；渠道经理与团队放单不参与排单）。
 */
router.get('/queue', requireUser, getQueue)
router.post('/queue', requireUser, addQueueItem)
// 固定路径必须放在 /queue/:id 之前，否则 reorder 会被当成排单 id
router.put('/queue/reorder', requireUser, reorderQueueItems)
router.patch('/queue/:id/done', requireUser, markQueueItemDone)
router.delete('/queue/:id', requireUser, deleteQueueItem)

export default router
