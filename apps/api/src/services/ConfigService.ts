/**
 * ConfigService - 统一配置管理服务
 * 配置的唯一来源是 config/env.ts 校验后的结果，本服务只做类型化读取，不再自行回退。
 */
import { injectable } from 'tsyringe'
import { env } from '../config/env.js'

export interface AppConfig {
  port: number
  nodeEnv: string
  jwtSecret: string
  dataDir: string
}

@injectable()
export class ConfigService {
  private config: AppConfig

  constructor() {
    this.config = {
      port: env.port,
      nodeEnv: env.nodeEnv,
      jwtSecret: env.jwtSecret,
      dataDir: env.dataDir,
    }
  }

  /**
   * 获取完整配置
   */
  getConfig(): AppConfig {
    return { ...this.config }
  }

  /**
   * 获取单个配置值
   */
  get<K extends keyof AppConfig>(key: K): AppConfig[K] {
    return this.config[key]
  }

  /**
   * 判断是否为生产环境
   */
  isProduction(): boolean {
    return this.config.nodeEnv === 'production'
  }

  /**
   * 判断是否为开发环境
   */
  isDevelopment(): boolean {
    return this.config.nodeEnv === 'development'
  }
}
