import { useInfiniteQuery } from '@tanstack/react-query'
import { ArrowLeft, ExternalLink, Folder } from 'lucide-react'
import { useState } from 'react'
import { FileTypeIcon } from '@/components/file-type-icon'
import { FileTree, FileTreeFile } from '@/components/ai-elements/file-tree'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Link } from '@/lib/router'
import { folderPath, personalFiles, type Entry } from './api'

export function ConversationDirectory({ sessionId, workspace, canRead, preview }: {
  sessionId?: string
  workspace?: Entry | null
  canRead: boolean
  preview: (entry: Entry) => void
}) {
  const [folders, setFolders] = useState<Entry[]>([])
  const current = folders[folders.length - 1]
  const parent = current ?? (!sessionId ? workspace : undefined)
  const root = useInfiniteQuery({
    queryKey: ['personal-files', 'conversation', sessionId], enabled: Boolean(sessionId && canRead && !current),
    // Keep a pending read available when the user quickly closes and reopens the tab.
    queryFn: ({ pageParam }) => personalFiles.conversation(sessionId!, pageParam),
    initialPageParam: 0, getNextPageParam: (page) => page.next_offset ?? undefined,
    staleTime: 3000,
  })
  const children = useInfiniteQuery({
    queryKey: ['personal-files', 'conversation', sessionId, 'children', parent?.id],
    enabled: Boolean(parent && canRead),
    queryFn: ({ pageParam }) => personalFiles.list(parent!.id, '', 'name', false, pageParam),
    initialPageParam: 0, getNextPageParam: (page) => page.next_offset ?? undefined,
    staleTime: 3000,
  })

  if (!canRead) return <p className='text-sm text-muted-foreground'>当前角色无查看附件的权限。</p>
  if (!sessionId && !workspace) return <p className='text-sm text-muted-foreground'>默认工作区将在首次保存文件时创建。</p>
  const listing = parent ? children : root
  const directory = parent ?? root.data?.pages[0]?.folder
  const items = listing.data?.pages.flatMap((page) => page.items) ?? []

  return (
    <div className='space-y-2'>
      <div className='flex items-center gap-2'>
        {current && <Button variant='ghost' size='icon-sm' aria-label='上一层' onClick={() => setFolders((previous) => previous.slice(0, -1))}>
          <ArrowLeft />
        </Button>}
        {directory && <>
          <h3 className='min-w-0 flex-1 truncate text-sm font-medium' title={directory.name}>{directory.name}</h3>
          <Button asChild variant='ghost' size='icon-sm'><Link to={folderPath(directory.id)} title='在个人网盘中打开' aria-label='在个人网盘中打开'><ExternalLink /></Link></Button>
        </>}
      </div>
      {listing.isPending && <Skeleton className='h-12' />}
      {listing.isError && <Button variant='outline' size='sm' onClick={() => void listing.refetch({ cancelRefetch: false })}>重新加载目录</Button>}
      {listing.isSuccess && !items.length && <p className='text-sm text-muted-foreground'>暂无文件。</p>}
      {items.length > 0 && <FileTree className='rounded-none border-0 bg-transparent font-sans [&>div]:p-0' aria-label='工作区'
        onSelect={(id) => {
          const entry = items.find((item) => item.id === id)
          if (!entry) return
          if (entry.kind === 'folder') setFolders((previous) => [...previous, entry])
          else preview(entry)
        }}>
        {items.map((entry) => <FileTreeFile key={entry.id} path={entry.id} name={entry.name} title={entry.name}
          icon={entry.kind === 'folder' ? <Folder className='size-4 text-blue-500' /> : <FileTypeIcon file={entry} />} />)}
      </FileTree>}
      {listing.hasNextPage && <Button size='sm' variant='ghost' disabled={listing.isFetching}
        onClick={() => void listing.fetchNextPage({ cancelRefetch: false })}>加载更多</Button>}
    </div>
  )
}
