import { useQuery } from '@tanstack/react-query'
import { ChevronDown, ChevronLeft, ChevronRight, FileText, Search } from 'lucide-react'
import { useId, useState, type FormEvent } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Item, ItemContent, ItemMedia, ItemTitle } from '@/components/ui/item'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import { EmptyView } from '@/components/empty-view'
import { searchLibraries, type SearchHit } from './api'
import { DocumentActions, previewSearchHit } from './document-actions'

const pageSize = 4

export function DocumentSearch({ scope, libraryId, folderId, documentId, selection, onPreview }: {
  scope: string
  libraryId: string
  folderId?: string
  documentId?: string
  selection: string
  onPreview: (hit: SearchHit) => void
}) {
  const globalId = useId()
  const [query, setQuery] = useState('')
  const [submitted, setSubmitted] = useState('')
  const [global, setGlobal] = useState(false)
  const localScope = documentId ? { libraryId, documentId } : { libraryId, folderId }
  const filters = global ? {} : localScope
  const result = useQuery({
    queryKey: ['knowledge-document-search', scope, filters, submitted],
    enabled: Boolean(submitted),
    queryFn: ({ signal }) => searchLibraries(submitted, filters, signal),
    gcTime: 0,
    retry: false,
  })

  function submit(event: FormEvent) {
    event.preventDefault()
    const keyword = query.trim()
    if (!keyword) return
    if (keyword === submitted) void result.refetch()
    else setSubmitted(keyword)
  }

  return (
    <Card className='min-w-0 gap-3 py-4 shadow-none'>
      <CardHeader className='px-4'>
        <CardTitle className='flex flex-wrap items-center gap-2 text-sm'>
          检索测试
          <Badge variant='secondary' className='max-w-full truncate' title={global ? '全部获权知识库' : selection}>
            {global ? '全部获权知识库' : selection}
          </Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className='space-y-3 px-4'>
        <form className='flex flex-wrap items-center gap-2' onSubmit={submit}>
          <Input className='min-w-40 flex-1' aria-label='检索词' placeholder='输入关键词' maxLength={1000}
            value={query} onChange={(event) => setQuery(event.target.value)} />
          <Label htmlFor={globalId} className='shrink-0'>
            <Checkbox id={globalId} checked={global} onCheckedChange={(value) => {
              setGlobal(value === true)
              setSubmitted(query.trim())
            }} />
            全局检索
          </Label>
          <Button type='submit' size='sm' disabled={!query.trim() || result.isFetching}>
            <Search />{result.isFetching ? '检索中…' : '检索'}
          </Button>
        </form>
        {result.isError && (
          <div className='flex flex-wrap items-center gap-2 text-sm text-muted-foreground' role='status'>
            {result.error.message}
            <Button type='button' size='sm' variant='outline' onClick={() => void result.refetch()}>重试</Button>
          </div>
        )}
        {result.data && !result.isError && (
          <SearchResults key={JSON.stringify([filters, submitted])} hits={result.data.items} keyword={submitted}
            partial={Boolean(result.data.partial)} global={global} onPreview={onPreview} />
        )}
      </CardContent>
    </Card>
  )
}

export function SearchResults({ hits, partial, global, keyword, onPreview }: {
  hits: SearchHit[]; partial: boolean; global: boolean; keyword: string; onPreview: (hit: SearchHit) => void
}) {
  const [page, setPage] = useState(0)
  const [expanded, setExpanded] = useState<string>()
  const pages = Math.ceil(hits.length / pageSize)
  const activePage = Math.max(0, Math.min(page, pages - 1))
  if (!hits.length) return <EmptyView text={partial ? '部分文档正在建立索引，请稍后再查。' : '没有匹配的片段，可尝试更换关键词。'} />

  return (
    <div className='space-y-2' aria-label='检索结果'>
      <div className='flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground'>
        <span role='status'>显示 {activePage * pageSize + 1}–{Math.min((activePage + 1) * pageSize, hits.length)} / {hits.length} 条片段</span>
        {partial && <Badge variant='outline'>部分文档仍在索引</Badge>}
      </div>
      {hits.slice(activePage * pageSize, (activePage + 1) * pageSize).map((hit, index) => {
        const key = hit.document_id + '-' + (hit.passage_number ?? index)
        const open = expanded === key
        const source = previewSearchHit(hit)
        const clean = hit.text.replace(/\s+/g, ' ').trim()
        const match = clean.toLowerCase().indexOf(keyword.toLowerCase())
        const start = Math.max(0, match - 24)
        const summary = (start ? '…' : '') + clean.slice(start)
        return (
          <Collapsible key={key} open={open} onOpenChange={(value) => setExpanded(value ? key : undefined)}>
            <Item variant='outline' size='sm' className='min-w-0 flex-nowrap items-start gap-2'>
              <ItemMedia className='pt-1 text-muted-foreground'><FileText className='size-4' /></ItemMedia>
              <ItemContent className='min-w-0 flex-1'>
                <ItemTitle className='block w-full truncate' title={hit.document_name}>{hit.document_name || '文档'}</ItemTitle>
                {global && hit.library_name && (
                  <span className='truncate text-xs text-muted-foreground' title={hit.library_name}>{hit.library_name}</span>
                )}
                {!open && <p className='line-clamp-2 break-words text-sm text-muted-foreground'>{summary}</p>}
                <CollapsibleContent>
                  <ScrollArea viewportClassName='!h-auto max-h-40'>
                    <p className='whitespace-pre-wrap break-words pe-3 text-sm'>{hit.text}</p>
                  </ScrollArea>
                </CollapsibleContent>
              </ItemContent>
              <div className='flex shrink-0 gap-1'>
                {source && <DocumentActions name={source.name} url={source.url} onPreview={() => onPreview(hit)} />}
                <CollapsibleTrigger asChild>
                  <Button type='button' variant='ghost' size='icon-sm' aria-label={open ? '收起片段' : '展开片段'}
                    title={open ? '收起片段' : '展开片段'}>
                    <ChevronDown className={open ? 'rotate-180' : undefined} />
                  </Button>
                </CollapsibleTrigger>
              </div>
            </Item>
          </Collapsible>
        )
      })}
      {pages > 1 && (
        <div className='flex items-center justify-end gap-2'>
          <Button type='button' size='icon-sm' variant='outline' aria-label='上一页'
            disabled={activePage === 0} onClick={() => { setPage(activePage - 1); setExpanded(undefined) }}><ChevronLeft /></Button>
          <span className='text-xs tabular-nums text-muted-foreground'>{activePage + 1} / {pages}</span>
          <Button type='button' size='icon-sm' variant='outline' aria-label='下一页'
            disabled={activePage === pages - 1} onClick={() => { setPage(activePage + 1); setExpanded(undefined) }}><ChevronRight /></Button>
        </div>
      )}
    </div>
  )
}
