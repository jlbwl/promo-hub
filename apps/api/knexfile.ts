import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import dotenv from 'dotenv'

const __dirname = dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: join(__dirname, '.env') })

export default {
  development: {
    client: 'mysql2',
    connection: {
      host: process.env.DB_HOST || 'localhost',
      port: parseInt(process.env.DB_PORT || '3306', 10),
      user: process.env.DB_USER || 'root',
      password: process.env.DB_PASSWORD || '',
      database: process.env.DB_NAME || 'promo_db',
      // knex 会把 charset/collate 写进建表 DDL，显式固定避免新库继承服务器默认的 0900_ai_ci
      charset: 'utf8mb4',
      collate: 'utf8mb4_unicode_ci',
      // mysql2 3.26+ 默认禁止非 TLS 连接自动获取服务器 RSA 公钥，显式打开以保持升级前的认证行为
      allowPublicKeyRetrieval: true,
    },
    pool: {
      min: 2,
      max: 10,
    },
    migrations: {
      tableName: 'knex_migrations',
      directory: join(__dirname, 'migrations'),
      extension: 'ts',
      loadExtensions: ['.ts'],
    },
    seeds: {
      directory: join(__dirname, 'seeds'),
      extension: 'ts',
    },
  },
  production: {
    client: 'mysql2',
    connection: {
      host: process.env.DB_HOST || 'localhost',
      port: parseInt(process.env.DB_PORT || '3306', 10),
      user: process.env.DB_USER || 'root',
      password: process.env.DB_PASSWORD || '',
      database: process.env.DB_NAME || 'promo_db',
      // knex 会把 charset/collate 写进建表 DDL，显式固定避免新库继承服务器默认的 0900_ai_ci
      charset: 'utf8mb4',
      collate: 'utf8mb4_unicode_ci',
      // mysql2 3.26+ 默认禁止非 TLS 连接自动获取服务器 RSA 公钥，显式打开以保持升级前的认证行为
      allowPublicKeyRetrieval: true,
    },
    pool: {
      min: 2,
      max: 20,
    },
    migrations: {
      tableName: 'knex_migrations',
      directory: join(__dirname, 'migrations'),
      extension: 'ts',
      loadExtensions: ['.ts'],
    },
    seeds: {
      directory: join(__dirname, 'seeds'),
      extension: 'ts',
    },
  },
}
