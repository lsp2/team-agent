import { Badge } from '@/components/ui/badge'

const scopes = {
  private: { label: '个人', color: 'border-violet-200 bg-violet-50 text-violet-800 dark:border-violet-800 dark:bg-violet-950 dark:text-violet-200' },
  team: { label: '团队', color: 'border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-200' },
} as const

export function ScopeBadge({ scope }: { scope: keyof typeof scopes }) {
  const { label, color } = scopes[scope]
  return <Badge variant='outline' className={color}>{label}</Badge>
}
