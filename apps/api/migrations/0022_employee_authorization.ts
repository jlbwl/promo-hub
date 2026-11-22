import type { Knex } from 'knex'

/**
 * 员工子账号「主账户授权登录」基础设施（方案 A）。
 *
 * - employees 增加：
 *   - authVersion：会话版本号，主账户冻结/删除、重置密码、删除员工时递增，
 *     access 与 refresh 在下一次请求即失效；解绑单台设备不递增（仅该设备行失效）。
 *   - authorizedAt：首次完成授权的时刻；
 *   - requiresAuthorization：是否需要「已绑定设备」才能密码登录。
 *     新员工默认 true；存量员工同样回填 true（强制切换，不保留旧密码直登）。
 * - employee_authorizations：一次性授权码（只存 SHA-256 哈希，不落明文）。
 * - employee_devices：设备绑定（deviceId 同样只存哈希）。
 * - employee_auth_logs：生成 / 校验 / 绑定 / 撤销 审计留痕。
 *
 * 幂等：按列/表存在性检查，重复执行不报错。
 */

async function hasColumn(knex: Knex, table: string, column: string): Promise<boolean> {
  const rows = await knex('information_schema.columns')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, COLUMN_NAME: column })
    .limit(1)
  return rows.length > 0
}

async function hasTable(knex: Knex, table: string): Promise<boolean> {
  return knex.schema.hasTable(table)
}

export async function up(knex: Knex): Promise<void> {
  if (!(await hasColumn(knex, 'employees', 'authVersion'))) {
    await knex.schema.alterTable('employees', (table) => {
      table.integer('authVersion').notNullable().defaultTo(0)
    })
  }
  if (!(await hasColumn(knex, 'employees', 'authorizedAt'))) {
    await knex.schema.alterTable('employees', (table) => {
      table.datetime('authorizedAt').nullable()
    })
  }
  if (!(await hasColumn(knex, 'employees', 'requiresAuthorization'))) {
    await knex.schema.alterTable('employees', (table) => {
      table.boolean('requiresAuthorization').notNullable().defaultTo(true)
    })
    // 强制切换：存量员工一律要求授权登录，不再保留旧密码直登
    await knex('employees').update({ requiresAuthorization: true })
  }

  if (!(await hasTable(knex, 'employee_authorizations'))) {
    await knex.schema.createTable('employee_authorizations', (table) => {
      table.string('id', 100).primary()
      table.string('employeeId', 100).notNullable()
      table.string('userId', 100).notNullable()
      table.string('codeHash', 128).notNullable()
      table.string('status', 50).notNullable().defaultTo('active')
      table.datetime('expiresAt').notNullable()
      table.datetime('usedAt').nullable()
      table.string('usedIp', 100).defaultTo('')
      table.string('usedUserAgent', 500).defaultTo('')
      table.string('createdBy', 100).defaultTo('')
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())
      table.datetime('revokedAt').nullable()
      table.string('revokeReason', 500).defaultTo('')

      table.index(['codeHash'], 'idx_employee_auth_codeHash')
      table.index(['employeeId', 'status'], 'idx_employee_auth_employee_status')
      table.index(['expiresAt'], 'idx_employee_auth_expiresAt')
    })
  }

  if (!(await hasTable(knex, 'employee_devices'))) {
    await knex.schema.createTable('employee_devices', (table) => {
      table.string('id', 100).primary()
      table.string('employeeId', 100).notNullable()
      table.string('userId', 100).notNullable()
      table.string('deviceIdHash', 128).notNullable()
      table.string('deviceName', 200).defaultTo('')
      table.string('authorizationId', 100).defaultTo('')
      table.datetime('boundAt').notNullable().defaultTo(knex.fn.now())
      table.datetime('lastSeenAt').nullable()
      table.datetime('revokedAt').nullable()

      table.index(['employeeId', 'deviceIdHash'], 'idx_employee_device_employee_device')
      table.index(['employeeId'], 'idx_employee_device_employee')
    })
  }

  if (!(await hasTable(knex, 'employee_auth_logs'))) {
    await knex.schema.createTable('employee_auth_logs', (table) => {
      table.string('id', 100).primary()
      table.string('userId', 100).defaultTo('')
      table.string('employeeId', 100).defaultTo('')
      table.string('authorizationId', 100).defaultTo('')
      table.string('action', 50).notNullable()
      table.string('result', 50).notNullable().defaultTo('success')
      table.string('ip', 100).defaultTo('')
      table.string('userAgent', 500).defaultTo('')
      table.string('detail', 1000).defaultTo('')
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())

      table.index(['employeeId'], 'idx_employee_auth_log_employee')
      table.index(['userId'], 'idx_employee_auth_log_user')
      table.index(['createdAt'], 'idx_employee_auth_log_createdAt')
    })
  }

  console.log('[migration 0022] 员工授权登录表结构已就绪')
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('employee_auth_logs')
  await knex.schema.dropTableIfExists('employee_devices')
  await knex.schema.dropTableIfExists('employee_authorizations')

  if (await hasColumn(knex, 'employees', 'requiresAuthorization')) {
    await knex.schema.alterTable('employees', (table) => {
      table.dropColumn('requiresAuthorization')
    })
  }
  if (await hasColumn(knex, 'employees', 'authorizedAt')) {
    await knex.schema.alterTable('employees', (table) => {
      table.dropColumn('authorizedAt')
    })
  }
  if (await hasColumn(knex, 'employees', 'authVersion')) {
    await knex.schema.alterTable('employees', (table) => {
      table.dropColumn('authVersion')
    })
  }
}
