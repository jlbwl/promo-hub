/**
 * 用户端消息通知路由。
 *
 * 全部接口要求登录态，且只返回/修改当前登录用户本人的通知。
 * 角标接口独立于列表接口：导航栏轮询时只取未读数，不拉整页内容。
 */
import { Router } from 'express'
import { requireAuth } from '../middleware/auth.js'
import {
  getMyUnreadNotificationCount,
  listMyNotificationBatches,
  listMyNotifications,
  markMyNotificationRead,
  markMyNotificationsRead,
  reconcileMyNotifications,
} from '../controllers/notification.controller.js'

const router: Router = Router()

// unread-count / batches / read / reconcile 必须先于 :id 相关路由注册，避免被参数路由吞掉
router.get('/users/me/notifications/unread-count', requireAuth, getMyUnreadNotificationCount)
router.get('/users/me/notifications/batches', requireAuth, listMyNotificationBatches)
router.put('/users/me/notifications/read', requireAuth, markMyNotificationsRead)
router.post('/users/me/notifications/reconcile', requireAuth, reconcileMyNotifications)
router.get('/users/me/notifications', requireAuth, listMyNotifications)
router.put('/users/me/notifications/:id/read', requireAuth, markMyNotificationRead)

export default router
