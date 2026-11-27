import { formatBeijingDateTime, beijingDateKey, beijingCompactStamp } from '../../timezone.js'
import { formatMySQLDateTime } from '../../../data/utils.js'
import { isoWeekKey, nextWithdrawBatchDateKey } from '../../referralTime.js'

const INSTANTS = [
  '2026-11-27T13:30:00.000Z', // 北京 21:30
  '2026-11-27T15:59:59.000Z', // 北京 23:59:59
  '2026-11-27T16:00:00.000Z', // 北京次日 00:00:00
  '2026-12-31T16:30:00.000Z', // 北京跨年 2027-01-01 00:30
]

const result = INSTANTS.map(iso => {
  const date = new Date(iso)
  return {
    instant: iso,
    dateTime: formatBeijingDateTime(date),
    dateKey: beijingDateKey(date),
    compact: beijingCompactStamp(date),
    mysql: formatMySQLDateTime(date),
    weekKey: isoWeekKey(date),
    nextBatch: nextWithdrawBatchDateKey('10,25', date),
  }
})

process.stdout.write(`${JSON.stringify(result)}\n`)
