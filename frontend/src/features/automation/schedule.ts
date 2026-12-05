import type { Schedule, Task } from './api'

export const weekdayLabels = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
export const periodLabels = { day: '日', week: '周', month: '月', year: '年' }
export const unitLabels = { hour: '小时', minute: '分钟', second: '秒' }
export const frequencyLabels = { periodic: '周期', interval: '间隔', once: '单次定时' }

export function scheduleLabel(schedule: Schedule) {
  if (schedule.kind === 'once') return schedule.date.replace(/-/g, '/') + ' ' + schedule.time
  if (schedule.kind === 'interval') {
    const days = [...schedule.weekdays].sort((a, b) => a - b).map((day) => weekdayLabels[day - 1])
    return '每 ' + schedule.every + ' ' + unitLabels[schedule.unit] + (days.length ? ' · ' + days.join('、') : '')
  }
  if (schedule.period === 'week') return '每' + weekdayLabels[(schedule.weekday ?? 1) - 1] + ' ' + schedule.time
  if (schedule.period === 'year') return '每年 ' + schedule.month + ' 月 ' + schedule.day + ' 日 ' + schedule.time
  if (schedule.period === 'month') return '每月 ' + schedule.day + ' 日 ' + schedule.time
  return '每日 ' + schedule.time
}

export function taskStatus(task: Task) {
  if (task.running) return '运行中'
  if (task.queued) return '排队中'
  if (!task.enabled) return '已暂停'
  return task.next_run_at ? '已启用' : '定时已结束'
}

export function scheduleTime(value: string | null, timezone: string, seconds = false) {
  if (!value) return '—'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '—'
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date)
  const fields = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return fields.year + '/' + fields.month + '/' + fields.day + ' ' + fields.hour + ':' + fields.minute +
    (seconds ? ':' + fields.second : '')
}
