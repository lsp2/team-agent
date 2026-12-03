const twoDigits = (value: number) => String(value).padStart(2, '0')

export function formatTableDate(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const day = [String(date.getFullYear()).padStart(4, '0'), twoDigits(date.getMonth() + 1), twoDigits(date.getDate())]
  const time = [twoDigits(date.getHours()), twoDigits(date.getMinutes())]
  return day.join('/') + ' ' + time.join(':')
}
