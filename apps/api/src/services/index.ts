/**
 * Services - 业务逻辑层
 * 统一导出所有Service模块
 */
export { productService, initializeCache, closeCache, type ProductService, ProductServiceImpl } from './ProductService.js'
export {
  productListingRequestService,
  ProductListingRequestService,
  type ProductListingReviewAction,
} from './ProductListingRequestService.js'
export { orderService, type OrderService, OrderServiceImpl } from './OrderService.js'
export {
  productTeamScopeService,
  ProductTeamScopeService,
  normalizeProductTeamScopeInput,
  isProductVisibleToTeam,
  shouldApplyTeamScope,
  type ProductTeamScopeInput,
  type NormalizedProductTeamScope,
} from './ProductTeamScopeService.js'
export { userService, type UserService } from './UserService.js'
export { managerService, type ManagerService } from './ManagerService.js'
export { CacheService, CacheKeys, CacheTTL, getCacheService, initCacheService, closeCacheService } from './cache/index.js'
export { ConfigService, type AppConfig } from './ConfigService.js'
export { DatabaseService } from './DatabaseService.js'
export { SettlementService, settlementService } from './SettlementService.js'
export {
  CommissionSettlementService,
  commissionSettlementService,
  type CommissionActor,
  type CommissionSettlementView,
  type MarkReceivedResponse,
  type OrderCommissionState,
} from './CommissionSettlementService.js'

// 注意：DI 相关工具（resolve, initContainer）请从 ./container.js 导入
