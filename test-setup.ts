import 'reflect-metadata'

// 单测环境固定基线：不读取开发者本机 apps/api/.env，避免本地配置让测试结果漂移。
process.env.NODE_ENV = 'test'

// 固定测试密钥（>=32 字符），不依赖本机 .env
process.env.JWT_SECRET = 'test_jwt_secret_0123456789_0123456789'
process.env.SESSION_SECRET = 'test_session_secret_0123456789_0123456789'

// 清理数据库连接变量：真实库用例只允许通过 TEST_DB_* 显式指向测试库
delete process.env.DB_HOST
delete process.env.DB_PORT
delete process.env.DB_USER
delete process.env.DB_PASSWORD
delete process.env.DB_NAME

// 清理 Redis 变量：单测默认使用内存缓存
delete process.env.REDIS_HOST
delete process.env.REDIS_PORT
delete process.env.REDIS_PASSWORD
delete process.env.REDIS_DB
