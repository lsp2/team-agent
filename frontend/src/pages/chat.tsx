import { MessageSquare, PanelRight, Send } from 'lucide-react'
import { lazy, Suspense, useState } from 'react'
import { EmptyView } from '@/components/empty-view'
import { ModuleTabs } from '@/components/module-tabs'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

const FilePreview = lazy(() =>
  import('@/components/file-preview').then((module) => ({ default: module.FilePreview }))
)

export function ChatPage() {
  const [search, setSearch] = useState('')
  const [preview, setPreview] = useState(false)
  const [active, setActive] = useState('文件预览')

  return (
    <div className='grid min-w-0 md:grid-cols-[200px_minmax(0,1fr)]'>
      <section className='border-b pb-4 md:border-b-0 md:border-r md:pr-4'>
        <h2 className='mb-3 text-sm font-semibold'>会话</h2>
        <Input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          type='search'
          aria-label='搜索会话'
          placeholder='搜索会话'
        />
        <p className='mt-3 text-xs text-muted-foreground'>
          {search ? '尚无可搜索的会话' : '会话记录尚未接入'}
        </p>
      </section>

      <div className='min-w-0 md:pl-4'>
        <div className='flex flex-wrap items-center justify-between gap-2 border-b pb-2'>
          <label className='flex items-center gap-2 text-xs'>
            智能体
            <Select disabled><SelectTrigger className='h-8 rounded-md border border-input bg-transparent px-2 text-xs text-muted-foreground' disabled><SelectValue/></SelectTrigger><SelectContent>
              <SelectItem value='未配置'>未配置</SelectItem>
            </SelectContent></Select>
          </label>
          <Button size='sm' variant='ghost' aria-expanded={preview} onClick={() => setPreview(!preview)}>
            <PanelRight />
            调用预览
          </Button>
        </div>

        <div className={`grid ${preview ? 'xl:grid-cols-[minmax(0,1fr)_260px]' : ''}`}>
          <div>
            <div className='grid min-h-[220px] place-items-center'>
              <EmptyView text='对话服务尚未接入' icon={<MessageSquare className='size-5' />} />
            </div>
            <div className='rounded-lg border bg-muted/40 p-3'>
              <textarea
                disabled
                aria-label='消息内容'
                placeholder='智能体接入后可发送消息'
                className='w-full resize-none bg-transparent p-1'
                rows={2}
              />
              <div className='flex items-center justify-between'>
                <label className='flex items-center gap-2 text-xs text-muted-foreground'>
                  最大执行步数
                  <Input type='number' min={1} defaultValue={8} className='h-8 w-16' aria-label='最大执行步数' />
                </label>
                <Button size='sm' disabled>
                  <Send />
                  发送
                </Button>
              </div>
            </div>
          </div>

          {preview && (
            <section className='border-t xl:border-t-0 xl:border-l xl:pl-4'>
              <ModuleTabs labels={['文件预览', '浏览器调用']} value={active} onChange={setActive} />
              {active === '文件预览' ? (
                <Suspense fallback={<div className='h-40' role='status' aria-label='正在加载预览' />}>
                  <FilePreview />
                </Suspense>
              ) : (
                <EmptyView text='暂无浏览器调用记录' />
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  )
}
