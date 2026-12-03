import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

export function TableFilter({ label, allLabel, options, value, onChange }: {
  label: string
  allLabel: string
  options: Readonly<Record<string, string>>
  value: string
  onChange: (value: string) => void
}) {
  return <Select value={value} onValueChange={onChange}>
    <SelectTrigger size='sm' aria-label={label}><SelectValue /></SelectTrigger>
    <SelectContent>
      <SelectItem value='all'>{allLabel}</SelectItem>
      {Object.entries(options).map(([value, text]) => <SelectItem key={value} value={value}>{text}</SelectItem>)}
    </SelectContent>
  </Select>
}

export function TableRefresh({ refresh, busy = false }: { refresh: () => void; busy?: boolean }) {
  return <Button type='button' size='sm' variant='outline' disabled={busy} onClick={refresh} aria-label='刷新列表'>
    <RefreshCw className={busy ? 'animate-spin' : undefined} aria-hidden='true' />刷新
  </Button>
}
