import type { Order } from '@promo/shared'

// ============ 内存行类型（与 DB 版数据层结构保持一致） ============

// 文件存储中订单的 deleted 使用 0/1 标记，deletedAt 可能为 null
// employeeId 为订单表实际存在、但 shared Order 类型未覆盖的字段。
// sharerId 不是订单表字段：它只用于下单时的服务端归属裁决（访客分享归因），
// 不落库，也不参与订单读取；归属结果体现在 userId 上。
// （导出供 DB 版数据层 data/*.ts 复用，import type 不产生运行时耦合）
export type OrderRow = Omit<Order, 'deleted' | 'deletedAt'> & {
  employeeId?: string
  sharerId?: string
  deleted?: number | boolean
  deletedAt?: string | null
  /**
   * 下单时是否真实扣减过库存：1=扣减过，0=未扣减（不限量/合并单）。
   * NULL 表示迁移前的历史订单，驳回时按产品是否为限量做兼容判定。
   */
  stockDeducted?: number | boolean | null
  /**
   * 复合码订单落库幂等键（2.2）：普通订单为 NULL。
   * 唯一索引 uniq_orders_compound_dedupe_key 兜底并发重复点击。
   */
  compoundDedupeKey?: string | null
  /**
   * 下单时固化的渠道价（元）：渠道经理→平台结算基数。
   * 只在下单写入与结算读取时使用，不进任何对外订单响应（避免把平台毛利透给推广者）。
   */
  channelPrice?: number | null
}

export interface AdminRow {
  id: string
  phone: string
  password: string
  name: string
  status: string
  [key: string]: unknown
}

export interface OperationLogRow {
  id: string
  adminId: string
  adminPhone: string
  adminName: string
  operationType: string
  targetType: string
  targetId: string
  targetName: string
  reason?: string
  detail?: string
  createdAt: string
}
