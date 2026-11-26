#!/usr/bin/env node
/**
 * 拉新激励体系 · 存量只读盘点（不写库）
 *
 *   node scripts/referral-inventory.mjs            # 中文报告
 *   node scripts/referral-inventory.mjs --json     # 机器可读
 *
 * 默认读取 apps/api/.env；也可用 DB_HOST / DB_PORT / DB_USER / DB_PASSWORD / DB_NAME 覆盖。
 * 仅执行 SELECT / SHOW，脚本本身不产生任何写操作。
 *
 * 输出：
 *   1. 迁移前置检查（所需列、新表是否已建）
 *   2. 存量规模（用户/员工/收款卡/订单/佣金）
 *   3. prepayRatio 分布、>85 产品清单与在途预付敞口
 *   4. 卡信息可提取率（数字提取、长度分布、跨团队重复、联系人重复）
 *   5. 等级/单量基线
 *   6. 近 30/90 天 GMV 与分成成本模拟
 *   7. 回填规模
 */
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const apiRequire = createRequire(new URL('../apps/api/package.json', import.meta.url))
const dotenv = apiRequire('dotenv')
const mysql = apiRequire('mysql2/promise')

const envPath = fileURLToPath(new URL('../apps/api/.env', import.meta.url))
if (existsSync(envPath)) {
  dotenv.config({ path: envPath, quiet: true })
}

const JSON_MODE = process.argv.includes('--json')
const READ_ONLY = /^\s*(SELECT|SHOW|DESCRIBE|DESC|EXPLAIN|WITH)\b/i

const NEW_TABLES = [
  'invite_level',
  'referral_settings',
  'invite_code',
  'invite_event',
  'invite_relation',
  'user_verification',
  'user_level',
  'user_wallet',
  'wallet_record',
  'withdraw_apply',
  'withdraw_batch',
  'job_runs',
]

const REQUIRED_COLUMNS = [
  ['products', 'prepayRatio'],
  ['products', 'status'],
  ['products', 'price'],
  ['commission_snapshots', 'prepayRatio'],
  ['commission_snapshots', 'prepayAmountCents'],
  ['commission_snapshots', 'tailAmountCents'],
  ['customers', 'teamUserId'],
  ['customers', 'cardNo'],
  ['customers', 'contactName'],
  ['customers', 'payMethod'],
  ['orders', 'deleted'],
  ['orders', 'status'],
  ['orders', 'settledAt'],
  ['orders', 'userId'],
  ['orders', 'productPrice'],
  ['users', 'status'],
  ['users', 'teamName'],
]

let conn
try {
  conn = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD ?? '',
    database: process.env.DB_NAME || 'promo_hub',
    charset: 'utf8mb4',
    supportBigNumbers: true,
    bigNumberStrings: true,
  })
} catch (error) {
  console.error(`连接数据库失败：${error.message}`)
  process.exit(1)
}

async function query(sql, params = []) {
  if (!READ_ONLY.test(sql)) {
    throw new Error(`只读脚本拒绝执行非查询语句：${sql.slice(0, 40)}`)
  }
  const [rows] = await conn.query(sql, params)
  return rows
}

const num = (value) => (value === null || value === undefined ? 0 : Number(value))
const fmtInt = (value) => num(value).toLocaleString('zh-CN')
const fmtYuan = (cents) =>
  `¥${(num(cents) / 100).toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`

async function section(fn) {
  try {
    return await fn()
  } catch (error) {
    return { error: error.message }
  }
}

const [metaRow] = await query('SELECT DATABASE() AS db, VERSION() AS version, NOW() AS now')
const meta = {
  generatedAt: String(metaRow.now),
  database: String(metaRow.db),
  host: process.env.DB_HOST || '127.0.0.1',
  version: String(metaRow.version),
}
const mysqlMajor = Number(meta.version.split('.')[0])

const report = { meta }

/* ------------------------------------------------------------------ */
/* 1. 迁移前置检查                                                      */
/* ------------------------------------------------------------------ */
report.preflight = await section(async () => {
  const columnRows = await query(
    `SELECT TABLE_NAME AS t, COLUMN_NAME AS c
       FROM information_schema.columns
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME IN ('products','commission_snapshots','customers','orders','users')`
  )
  const existing = new Set(columnRows.map((row) => `${row.t}:${row.c}`))
  const missing = REQUIRED_COLUMNS.filter(([t, c]) => !existing.has(`${t}:${c}`)).map(
    ([t, c]) => `${t}.${c}`
  )

  const tableRows = await query(
    `SELECT TABLE_NAME AS t
       FROM information_schema.tables
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME IN (${NEW_TABLES.map(() => '?').join(',')})`,
    NEW_TABLES
  )
  const createdTables = tableRows.map((row) => String(row.t))

  const extras = await query(
    `SELECT TABLE_NAME AS t
       FROM information_schema.tables
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME IN ('payment_qrcode_files')`
  )

  return {
    requiredColumnsMissing: missing,
    newTablesCreated: createdTables,
    newTablesPending: NEW_TABLES.filter((t) => !createdTables.includes(t)),
    hasPaymentQrFiles: extras.length > 0,
  }
})

/* ------------------------------------------------------------------ */
/* 2. 存量规模                                                          */
/* ------------------------------------------------------------------ */
report.users = await section(async () => {
  const [row] = await query(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(status = 'active'), 0) AS active,
            COALESCE(SUM(status = 'disabled'), 0) AS disabled,
            COALESCE(SUM(teamName IS NOT NULL AND TRIM(teamName) <> ''), 0) AS withTeamName,
            COALESCE(SUM(createdAt >= DATE_SUB(NOW(), INTERVAL 30 DAY)), 0) AS last30d,
            COALESCE(SUM(createdAt >= DATE_SUB(NOW(), INTERVAL 90 DAY)), 0) AS last90d
       FROM users`
  )
  const [employeeRow] = await query(
    `SELECT COUNT(*) AS total, COUNT(DISTINCT userId) AS teams FROM employees`
  )
  const [customerRow] = await query(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(teamUserId IS NOT NULL AND teamUserId <> ''), 0) AS bound,
            COALESCE(SUM(payMethod = 'alipay'), 0) AS alipay,
            COALESCE(SUM(payMethod <> 'alipay'), 0) AS otherPay
       FROM customers`
  )
  return { ...row, employees: employeeRow.total, employeeTeams: employeeRow.teams, customers: customerRow }
})

report.orders = await section(async () => {
  const statusRows = await query(
    `SELECT status, COUNT(*) AS cnt
       FROM orders
      WHERE deleted = 0
      GROUP BY status
      ORDER BY cnt DESC`
  )
  const settled = await query(
    `SELECT
       COALESCE(SUM(settledAt >= DATE_SUB(NOW(), INTERVAL 30 DAY)), 0) AS cnt30d,
       COALESCE(SUM(CASE WHEN settledAt >= DATE_SUB(NOW(), INTERVAL 30 DAY)
                         THEN COALESCE(productPriceCents, ROUND(productPrice * 100)) ELSE 0 END), 0) AS cents30d,
       COALESCE(SUM(settledAt >= DATE_SUB(NOW(), INTERVAL 90 DAY)), 0) AS cnt90d,
       COALESCE(SUM(CASE WHEN settledAt >= DATE_SUB(NOW(), INTERVAL 90 DAY)
                         THEN COALESCE(productPriceCents, ROUND(productPrice * 100)) ELSE 0 END), 0) AS cents90d
     FROM orders
    WHERE deleted = 0 AND status = 'settled'`
  )
  const commissionRows = await query(
    `SELECT status, COUNT(*) AS cnt,
            COALESCE(SUM(COALESCE(amountCents, ROUND(amount * 100))), 0) AS cents
       FROM commissions
      GROUP BY status`
  )
  const [snapshotRow] = await query(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(prepayAmountCents), 0) AS prepayCents,
            COALESCE(SUM(tailAmountCents), 0) AS tailCents
       FROM commission_snapshots`
  )
  return {
    byStatus: statusRows.map((row) => ({ status: String(row.status), count: num(row.cnt) })),
    settled: settled[0],
    commissions: commissionRows.map((row) => ({
      status: String(row.status),
      count: num(row.cnt),
      cents: num(row.cents),
    })),
    snapshots: snapshotRow,
  }
})

/* ------------------------------------------------------------------ */
/* 3. 预付比例盘点                                                      */
/* ------------------------------------------------------------------ */
report.prepay = await section(async () => {
  const [dist] = await query(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(prepayRatio IS NULL), 0) AS rNull,
            COALESCE(SUM(prepayRatio = 0), 0) AS rZero,
            COALESCE(SUM(prepayRatio > 0 AND prepayRatio <= 60), 0) AS r1to60,
            COALESCE(SUM(prepayRatio > 60 AND prepayRatio < 85), 0) AS r60to85,
            COALESCE(SUM(prepayRatio = 85), 0) AS r85,
            COALESCE(SUM(prepayRatio > 85 AND prepayRatio <= 100), 0) AS rGt85,
            COALESCE(SUM(prepayRatio > 100), 0) AS rGt100
       FROM products`
  )
  const over85 = await query(
    `SELECT id, title, status, managerId, prepayRatio, price
       FROM products
      WHERE prepayRatio > 85
      ORDER BY prepayRatio DESC, id
      LIMIT 50`
  )
  const [snapshotOver85] = await query(
    `SELECT COUNT(*) AS cnt, COALESCE(SUM(prepayAmountCents), 0) AS prepayCents
       FROM commission_snapshots
      WHERE prepayRatio > 85`
  )
  const exposure = await query(
    `SELECT o.status, COUNT(*) AS cnt, COALESCE(SUM(cs.prepayAmountCents), 0) AS prepayCents
       FROM commission_snapshots cs
       JOIN orders o ON o.id = cs.orderId
      WHERE cs.prepayRatio > 85
        AND o.deleted = 0
        AND o.status IN ('pending', 'approved', 'pending_payment')
      GROUP BY o.status`
  )
  return {
    distribution: dist,
    over85: over85.map((row) => ({
      id: String(row.id),
      title: String(row.title),
      status: String(row.status),
      managerId: String(row.managerId || ''),
      prepayRatio: String(row.prepayRatio),
      price: String(row.price),
    })),
    snapshotOver85,
    activeExposure: exposure.map((row) => ({
      status: String(row.status),
      count: num(row.cnt),
      prepayCents: num(row.prepayCents),
    })),
  }
})

/* ------------------------------------------------------------------ */
/* 4. 收款卡可提取率                                                    */
/* ------------------------------------------------------------------ */
report.cards = await section(async () => {
  const [base] = await query(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(cardNo IS NOT NULL AND TRIM(cardNo) <> ''), 0) AS cardNoFilled,
            COALESCE(SUM(contactName IS NOT NULL AND TRIM(contactName) <> ''), 0) AS contactNameFilled,
            COALESCE(SUM(alipayAccount IS NOT NULL AND TRIM(alipayAccount) <> ''), 0) AS alipayFilled,
            COALESCE(SUM(teamUserId IS NOT NULL AND teamUserId <> ''), 0) AS teamBound
       FROM customers`
  )

  const result = { base, digits: null, lengthDistribution: [], duplicateGroups: null, duplicateSample: [], duplicateContactNames: null, qrFiles: [] }

  if (mysqlMajor < 8) {
    result.digits = { skipped: true, reason: `MySQL ${meta.version} 不支持 REGEXP_REPLACE，跳过数字提取` }
  } else {
    const [digits] = await query(
      `SELECT
         COALESCE(SUM(CHAR_LENGTH(REGEXP_REPLACE(cardNo, '[^0-9]', '')) > 0), 0) AS digitsAny,
         COALESCE(SUM(CHAR_LENGTH(REGEXP_REPLACE(cardNo, '[^0-9]', '')) BETWEEN 12 AND 19), 0) AS digits12to19
       FROM customers
      WHERE cardNo IS NOT NULL AND TRIM(cardNo) <> ''`
    )
    result.digits = digits

    result.lengthDistribution = (
      await query(
        `SELECT CHAR_LENGTH(REGEXP_REPLACE(cardNo, '[^0-9]', '')) AS len, COUNT(*) AS cnt
           FROM customers
          WHERE cardNo IS NOT NULL AND TRIM(cardNo) <> ''
          GROUP BY len
          ORDER BY len`
      )
    ).map((row) => ({ length: num(row.len), count: num(row.cnt) }))

    const [dup] = await query(
      `SELECT COUNT(*) AS dupGroups, COALESCE(SUM(c - 1), 0) AS extra
         FROM (
           SELECT REGEXP_REPLACE(cardNo, '[^0-9]', '') AS digits, COUNT(*) AS c
             FROM customers
            WHERE cardNo IS NOT NULL
              AND CHAR_LENGTH(REGEXP_REPLACE(cardNo, '[^0-9]', '')) BETWEEN 12 AND 19
            GROUP BY digits
           HAVING c > 1
         ) t`
    )
    result.duplicateGroups = dup

    result.duplicateSample = (
      await query(
        `SELECT CONCAT(LEFT(digits, 4), '****', RIGHT(digits, 4)) AS masked, c
           FROM (
             SELECT REGEXP_REPLACE(cardNo, '[^0-9]', '') AS digits, COUNT(*) AS c
               FROM customers
              WHERE cardNo IS NOT NULL
                AND CHAR_LENGTH(REGEXP_REPLACE(cardNo, '[^0-9]', '')) BETWEEN 12 AND 19
              GROUP BY digits
             HAVING c > 1
           ) t
          ORDER BY c DESC
          LIMIT 20`
      )
    ).map((row) => ({ masked: String(row.masked), count: num(row.c) }))
  }

  const [dupName] = await query(
    `SELECT COUNT(*) AS dupGroups
       FROM (
         SELECT TRIM(contactName) AS name, COUNT(*) AS c
           FROM customers
          WHERE contactName IS NOT NULL AND TRIM(contactName) <> ''
          GROUP BY name
         HAVING c > 1
       ) t`
  )
  result.duplicateContactNames = dupName

  if (report.preflight.hasPaymentQrFiles) {
    result.qrFiles = (
      await query(
        `SELECT type, COUNT(*) AS cnt
           FROM payment_qrcode_files
          WHERE deletedAt IS NULL
          GROUP BY type`
      )
    ).map((row) => ({ type: String(row.type), count: num(row.cnt) }))
  }

  return result
})

/* ------------------------------------------------------------------ */
/* 5. 等级/单量基线                                                     */
/* ------------------------------------------------------------------ */
report.levelBaseline = await section(async () => {
  const [userCount] = await query(`SELECT COUNT(*) AS total FROM users`)
  const [settledUsers] = await query(
    `SELECT COUNT(DISTINCT userId) AS cnt FROM orders WHERE deleted = 0 AND status = 'settled'`
  )
  const buckets = await query(
    `SELECT bucket, COUNT(*) AS users
       FROM (
         SELECT CASE
                  WHEN c = 0 THEN '0'
                  WHEN c < 10 THEN '1-9'
                  WHEN c < 50 THEN '10-49'
                  WHEN c < 200 THEN '50-199'
                  ELSE '200+'
                END AS bucket
           FROM (
             SELECT userId, COUNT(*) AS c
               FROM orders
              WHERE deleted = 0 AND status = 'settled'
              GROUP BY userId
           ) t
       ) x
      GROUP BY bucket`
  )
  const bucketMap = new Map(buckets.map((row) => [String(row.bucket), num(row.users)]))
  const zeroUsers = num(userCount.total) - num(settledUsers.cnt)
  return {
    usersTotal: num(userCount.total),
    usersWithSettledOrders: num(settledUsers.cnt),
    buckets: {
      '0': Math.max(zeroUsers, 0),
      '1-9': bucketMap.get('1-9') || 0,
      '10-49': bucketMap.get('10-49') || 0,
      '50-199': bucketMap.get('50-199') || 0,
      '200+': bucketMap.get('200+') || 0,
    },
  }
})

/* ------------------------------------------------------------------ */
/* 6. 分成成本模拟                                                      */
/* ------------------------------------------------------------------ */
report.cost = await section(async () => {
  const [row] = await query(
    `SELECT
       COALESCE(SUM(CASE WHEN settledAt >= DATE_SUB(NOW(), INTERVAL 30 DAY)
                         THEN COALESCE(productPriceCents, ROUND(productPrice * 100)) ELSE 0 END), 0) AS cents30d,
       COALESCE(SUM(CASE WHEN settledAt >= DATE_SUB(NOW(), INTERVAL 90 DAY)
                         THEN COALESCE(productPriceCents, ROUND(productPrice * 100)) ELSE 0 END), 0) AS cents90d
     FROM orders
    WHERE deleted = 0 AND status = 'settled'`
  )
  const rates = [
    { level: '青铜 3%', bps: 300 },
    { level: '白银 6%', bps: 600 },
    { level: '黄金 8%', bps: 800 },
    { level: '钻石 10%', bps: 1000 },
  ]
  const simulate = (cents) =>
    rates.map((rate) => ({
      level: rate.level,
      cents: Math.round((num(cents) * rate.bps) / 10000),
    }))
  return {
    gmv30dCents: num(row.cents30d),
    gmv90dCents: num(row.cents90d),
    simulation30d: simulate(row.cents30d),
    simulation90d: simulate(row.cents90d),
  }
})

/* ------------------------------------------------------------------ */
/* 7. 回填规模                                                          */
/* ------------------------------------------------------------------ */
report.backfill = await section(async () => {
  const [users] = await query(`SELECT COUNT(*) AS total FROM users`)
  const [customers] = await query(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(teamUserId IS NOT NULL AND teamUserId <> ''), 0) AS bound
       FROM customers`
  )
  return {
    inviteCodesToGenerate: num(users.total),
    userLevelRowsToInit: num(users.total),
    userWalletRowsToInit: num(users.total),
    customersCardFingerprintBacklog: num(customers.total),
    customersCardFingerprintBound: num(customers.bound),
  }
})

await conn.end()

/* ------------------------------------------------------------------ */
/* 输出                                                                 */
/* ------------------------------------------------------------------ */
if (JSON_MODE) {
  console.log(JSON.stringify(report, null, 2))
  process.exit(0)
}

const line = (text = '') => console.log(text)
const kv = (label, value) => console.log(`  ${label.padEnd(30, ' ')} ${value}`)
const warn = (text) => console.log(`  ⚠️  ${text}`)
const ok = (text) => console.log(`  ✅ ${text}`)

line('='.repeat(78))
line('拉新激励体系 · 存量只读盘点')
line(`库：${meta.database} @ ${meta.host}   MySQL ${meta.version}   时间：${meta.generatedAt}`)
line('='.repeat(78))

line('\n[1] 迁移前置检查')
if (report.preflight.error) {
  warn(report.preflight.error)
} else {
  const p = report.preflight
  if (p.requiredColumnsMissing.length === 0) {
    ok('所需存量列全部存在')
  } else {
    p.requiredColumnsMissing.forEach((col) => warn(`缺少列：${col}`))
  }
  if (p.newTablesCreated.length === 0) {
    ok(`12 张新表均未建立（预期，等待迁移）`)
  } else {
    warn(`已存在的拉新表：${p.newTablesCreated.join(', ')}`)
    if (p.newTablesPending.length > 0) {
      warn(`尚未建立：${p.newTablesPending.join(', ')}`)
    }
  }
  kv('payment_qrcode_files', p.hasPaymentQrFiles ? '存在' : '不存在')
}

line('\n[2] 存量规模')
if (report.users.error) {
  warn(report.users.error)
} else {
  const u = report.users
  kv('用户总数', `${fmtInt(u.total)}（active ${fmtInt(u.active)} / disabled ${fmtInt(u.disabled)}）`)
  kv('有团队名的用户', fmtInt(u.withTeamName))
  kv('近 30 / 90 天新用户', `${fmtInt(u.last30d)} / ${fmtInt(u.last90d)}`)
  kv('员工账号', `${fmtInt(u.employees)}（覆盖 ${fmtInt(u.employeeTeams)} 个团队）`)
  kv('收款卡记录', `${fmtInt(u.customers.total)}（已绑定团队 ${fmtInt(u.customers.bound)}）`)
  kv('收款方式', `alipay ${fmtInt(u.customers.alipay)} / 其他 ${fmtInt(u.customers.otherPay)}`)
}
if (report.orders.error) {
  warn(report.orders.error)
} else {
  const o = report.orders
  kv('订单状态分布', o.byStatus.map((x) => `${x.status}=${fmtInt(x.count)}`).join('  '))
  kv('近 30 天已结算', `${fmtInt(o.settled.cnt30d)} 单 / ${fmtYuan(o.settled.cents30d)}`)
  kv('近 90 天已结算', `${fmtInt(o.settled.cnt90d)} 单 / ${fmtYuan(o.settled.cents90d)}`)
  kv(
    '佣金记录',
    o.commissions.map((x) => `${x.status}=${fmtInt(x.count)}(${fmtYuan(x.cents)})`).join('  ') || '无'
  )
  kv(
    '佣金快照',
    `${fmtInt(o.snapshots.total)} 条（预付 ${fmtYuan(o.snapshots.prepayCents)} / 尾款 ${fmtYuan(o.snapshots.tailCents)}）`
  )
}

line('\n[3] 预付比例盘点')
if (report.prepay.error) {
  warn(report.prepay.error)
} else {
  const p = report.prepay
  const d = p.distribution
  kv('产品总数', fmtInt(d.total))
  kv('NULL / 0 / 1-60 / 60-85 / 85 / >85', `${fmtInt(d.rNull)} / ${fmtInt(d.rZero)} / ${fmtInt(d.r1to60)} / ${fmtInt(d.r60to85)} / ${fmtInt(d.r85)} / ${fmtInt(d.rGt85)}`)
  if (num(d.rGt100) > 0) warn(`存在 ${fmtInt(d.rGt100)} 个产品预付比例 > 100，请人工核查`)
  if (p.over85.length > 0) {
    warn(`存量预付 > 85 的产品 ${p.over85.length} 个（R1：保持原比例，不加成）`)
    p.over85.forEach((row) => {
      console.log(
        `     ${row.id} | ${row.title} | 状态 ${row.status} | 比例 ${row.prepayRatio}% | 单价 ${row.price} | 渠道 ${row.managerId || '-'}`
      )
    })
  } else {
    ok('无预付比例 > 85 的产品')
  }
  kv('历史快照中 >85 的行', `${fmtInt(p.snapshotOver85.cnt)} 条 / 预付 ${fmtYuan(p.snapshotOver85.prepayCents)}`)
  if (p.activeExposure.length > 0) {
    kv(
      '在途 >85 订单敞口',
      p.activeExposure.map((x) => `${x.status}=${fmtInt(x.count)}(${fmtYuan(x.prepayCents)})`).join('  ')
    )
  } else {
    kv('在途 >85 订单敞口', '无')
  }
}

line('\n[4] 收款卡信息可提取率')
if (report.cards.error) {
  warn(report.cards.error)
} else {
  const c = report.cards
  const b = c.base
  const pct = (n) => (num(b.total) === 0 ? '0.0%' : `${((num(n) / num(b.total)) * 100).toFixed(1)}%`)
  kv('收款卡记录', fmtInt(b.total))
  kv('cardNo 非空', `${fmtInt(b.cardNoFilled)}（${pct(b.cardNoFilled)}）`)
  kv('contactName 非空', `${fmtInt(b.contactNameFilled)}（${pct(b.contactNameFilled)}）`)
  kv('alipayAccount 非空', `${fmtInt(b.alipayFilled)}（${pct(b.alipayFilled)}）`)
  kv('已绑定 teamUserId', `${fmtInt(b.teamBound)}（${pct(b.teamBound)}）`)
  if (c.digits && !c.digits.skipped) {
    kv('可提取到数字', `${fmtInt(c.digits.digitsAny)}（${pct(c.digits.digitsAny)}）`)
    kv('数字长度 12-19（疑似卡号）', `${fmtInt(c.digits.digits12to19)}（${pct(c.digits.digits12to19)}）`)
    if (c.lengthDistribution.length > 0) {
      kv(
        '数字长度分布',
        c.lengthDistribution.map((x) => `${x.length}=${fmtInt(x.count)}`).join('  ')
      )
    }
    kv(
      '跨团队重复卡（去重后）',
      `${fmtInt(c.duplicateGroups.dupGroups)} 组，多出 ${fmtInt(c.duplicateGroups.extra)} 行`
    )
    c.duplicateSample.forEach((x) => console.log(`     ${x.masked} × ${fmtInt(x.count)}`))
  } else if (c.digits?.skipped) {
    warn(c.digits.reason)
  }
  kv('联系人姓名重复组', fmtInt(c.duplicateContactNames.dupGroups))
  kv(
    '收款二维码文件',
    c.qrFiles.length > 0 ? c.qrFiles.map((x) => `${x.type}=${fmtInt(x.count)}`).join('  ') : '无'
  )
}

line('\n[5] 等级/单量基线')
if (report.levelBaseline.error) {
  warn(report.levelBaseline.error)
} else {
  const l = report.levelBaseline
  kv('用户总数', fmtInt(l.usersTotal))
  kv('有已结算订单的主账户', fmtInt(l.usersWithSettledOrders))
  kv(
    '按主账户 settled 单量分桶',
    Object.entries(l.buckets)
      .map(([k, v]) => `${k}=${fmtInt(v)}`)
      .join('  ')
  )
  line('  说明：等级门槛中的「团队累计单量」统计的是被邀请人团队，不是本人单量；此处分桶仅用于了解存量结构。')
}

line('\n[6] 分成成本模拟（按近 30/90 天已结算 GMV）')
if (report.cost.error) {
  warn(report.cost.error)
} else {
  const c = report.cost
  kv('近 30 天 GMV', fmtYuan(c.gmv30dCents))
  c.simulation30d.forEach((x) => console.log(`     若全部按 ${x.level}：${fmtYuan(x.cents)}`))
  kv('近 90 天 GMV', fmtYuan(c.gmv90dCents))
  c.simulation90d.forEach((x) => console.log(`     若全部按 ${x.level}：${fmtYuan(x.cents)}`))
  line('  注意：分成按被邀请人订单逐单计算，实际成本通常远低于「全部 GMV」上限；此处仅作量级参考。')
}

line('\n[7] 回填规模')
if (report.backfill.error) {
  warn(report.backfill.error)
} else {
  const b = report.backfill
  kv('需生成邀请码', `${fmtInt(b.inviteCodesToGenerate)} 个用户`)
  kv('需初始化 user_level', `${fmtInt(b.userLevelRowsToInit)} 行`)
  kv('需初始化 user_wallet', `${fmtInt(b.userWalletRowsToInit)} 行`)
  kv('收款卡指纹待处理', `${fmtInt(b.customersCardFingerprintBacklog)} 行（已绑定 ${fmtInt(b.customersCardFingerprintBound)}）`)
}

line('\n' + '='.repeat(78))
line('盘点完成。本脚本只读，未修改任何数据。')
line('后续动作：确认 R1~R6 与上方 >85 产品清单，再进入阶段 1 数据层。')
line('='.repeat(78))