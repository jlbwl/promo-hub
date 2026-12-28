/**
 * 渠道经理端站内消息路由。
 *
 * 全部接口要求经理登录态，且只返回/修改当前登录经理本人的消息。
 * 注册顺序与用户端 /users/me/notifications 保持一致：
 * unread-count / read 必须先于 :id 相关路由注册，避免被参数路由吞掉。
 */
import { Router } from 'express'
import { requireManager } from '../middleware/auth.js'
import {
  getMyManagerUnreadCount,
  listMyManagerNotifications,
  markMyManagerNotificationRead,
  markMyManagerNotificationsRead,
} from '../controllers/managerNotification.controller.js'

const router: Router = Router()

router.get('/managers/me/notifications/unread-count', requireManager, getMyManagerUnreadCount)
router.put('/managers/me/notifications/read', requireManager, markMyManagerNotificationsRead)
router.get('/managers/me/notifications', requireManager, listMyManagerNotifications)
router.put('/managers/me/notifications/:id/read', requireManager, markMyManagerNotificationRead)

export default router
