import { injectable } from 'tsyringe'
import type { Product, Employee, Commission, Manager } from '@promo/shared'
import type { OrderRow } from '../data-memory.js'
import { readUsers, readProducts, readEmployees, readOrders, readCommissions, readManagers, type UserRow } from '../data/index.js'

/**
 * 只读数据访问门面（DI 容器注册）。
 * 历史遗留的全量覆写写方法（writeUsers/writeProducts 等：逐行 SELECT 再 UPDATE、
 * 无事务）已删除——唯一的消费者 ProductService 早已用 no-op stub 替代，
 * 保留写方法只会留下误调用路径。文件存储（data-memory）的写函数不受本类影响。
 */
@injectable()
export class DatabaseService {
  async readUsers(): Promise<UserRow[]> {
    return await readUsers()
  }

  async readProducts(): Promise<Product[]> {
    return await readProducts()
  }

  async readEmployees(): Promise<Array<Omit<Employee, 'expiresAt'> & { expiresAt: string | null }>> {
    return await readEmployees()
  }

  async readOrders(): Promise<OrderRow[]> {
    return await readOrders()
  }

  async readCommissions(): Promise<Commission[]> {
    return await readCommissions()
  }

  async readManagers(): Promise<Manager[]> {
    return await readManagers()
  }
}
