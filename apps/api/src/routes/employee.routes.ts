import { Router } from 'express'
import { loginLimiter } from '../middleware/rateLimit.js'
import { requireUser, requireAuth } from '../middleware/auth.js'
import {
  createEmployee,
  getEmployees,
  getEmployeeById,
  deleteEmployeeById,
  updateEmployeeById,
  employeeLogin,
  validateEmployee,
  createEmployeeAuthorization,
  listEmployeeAuthorizations,
  revokeEmployeeAuthorization,
  listEmployeeDevices,
  revokeEmployeeDevice,
  exchangeEmployeeAuthorization,
  batchCreateEmployeeAuthorizations,
} from '../controllers/employee.controller.js'

const router: Router = Router()

// 授权码核销（公开 + 登录限流）：员工首次登录并绑定设备
router.post('/employees/authorizations/exchange', loginLimiter, exchangeEmployeeAuthorization)
router.post('/employees/authorizations/batch', requireUser, batchCreateEmployeeAuthorizations)
router.post('/employees/authorizations/:authorizationId/revoke', requireUser, revokeEmployeeAuthorization)

// 员工子账户管理：仅主账户（user）或管理员可操作
router.post('/employees', requireUser, createEmployee)
router.get('/employees', requireUser, getEmployees)
router.post('/employees/:id/authorizations', requireUser, createEmployeeAuthorization)
router.get('/employees/:id/authorizations', requireUser, listEmployeeAuthorizations)
router.get('/employees/:id/devices', requireUser, listEmployeeDevices)
router.delete('/employees/:id/devices/:deviceId', requireUser, revokeEmployeeDevice)
router.get('/employees/:id', requireUser, getEmployeeById)
router.put('/employees/:id', requireUser, updateEmployeeById)
router.delete('/employees/:id', requireUser, deleteEmployeeById)

// 员工登录验证
router.post('/employees/login', loginLimiter, employeeLogin)
router.post('/employees/validate', requireAuth, validateEmployee)

export default router
