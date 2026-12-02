import { Search } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from '@/lib/router'
import { ModuleIcon } from '@/components/module-icon'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import type { WorkspaceModule } from '@/state/queries'

export function SearchDialog({ modules }: { modules: WorkspaceModule[] }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')

  useEffect(() => {
    function onKeydown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setQuery('')
        setOpen(true)
      }
    }
    window.addEventListener('keydown', onKeydown)
    return () => window.removeEventListener('keydown', onKeydown)
  }, [])

  const keyword = query.trim().toLowerCase()
  const hits = modules.filter((item) =>
    [item.title, ...item.entries].join(' ').toLowerCase().includes(keyword)
  )

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant='outline'
          size='sm'
          aria-label='搜索全部模块'
          className='gap-2 bg-card text-muted-foreground'
        >
          <Search aria-hidden='true' />
          <span className='hidden sm:inline'>搜索模块</span>
          <kbd className='ml-2 hidden rounded border bg-muted px-1.5 text-[11px] lg:inline'>Ctrl K</kbd>
        </Button>
      </DialogTrigger>
      <DialogContent className='top-[12vh] w-[92vw] translate-y-0 gap-0 rounded-xl p-0 sm:max-w-xl'>
        <DialogTitle className='sr-only'>搜索模块</DialogTitle>
        <DialogDescription className='sr-only'>按模块名称或能力查找入口</DialogDescription>
        <div className='flex items-center gap-2 border-b p-3 pr-12'>
          <Search className='size-5 shrink-0 text-muted-foreground' aria-hidden='true' />
          <Input
            id='global-search'
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            type='search'
            aria-label='搜索模块或能力'
            placeholder='搜索模块或能力'
            className='border-0 shadow-none'
          />
        </div>
        <ScrollArea className='h-[52vh] max-h-[52vh] p-2'>
          {hits.map((item) => (
            <Link
              key={item.id}
              to={'/' + item.id}
              onClick={() => setOpen(false)}
              className='flex items-center gap-3 rounded-md px-3 py-2.5 hover:bg-accent focus-visible:bg-accent'
            >
              <ModuleIcon id={item.id} className='size-4 text-primary' />
              <span>{item.title}</span>
              <span className='ms-auto text-xs text-muted-foreground'>{item.group}</span>
            </Link>
          ))}
          {!hits.length && <p className='p-5 text-center text-muted-foreground'>无匹配模块</p>}
        </ScrollArea>
      </DialogContent>
    </Dialog>
  )
}
