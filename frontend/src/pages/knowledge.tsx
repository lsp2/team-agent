import { FolderTree } from 'lucide-react'
import { lazy, Suspense, useState, type ReactNode } from 'react'
import { EmptyView } from '@/components/empty-view'
import { ModuleTabs } from '@/components/module-tabs'
import { Badge } from '@/components/ui/badge'

const FilePreview = lazy(() =>
  import('@/components/file-preview').then((module) => ({ default: module.FilePreview }))
)

const labels = ['文档', '文件预览', '检索测试', '知识图谱', '授权管理', '资料同步', '设置']

const notices: Record<string, string> = {
  检索测试: '选择知识库后可查看库内检索，跨库检索使用全局范围。',
  知识图谱: '图谱数据尚未接入',
  授权管理: '用户与智能体授权记录尚未接入',
  资料同步: '资料投递与同步记录尚未接入',
}

export function KnowledgePage({ configured, documentUpload }: { configured: boolean, documentUpload?: ReactNode }) {
  const [selected, setSelected] = useState('文档')

  return (
    <div className='flex min-w-0 flex-col'>
      <ModuleTabs labels={labels} value={selected} onChange={setSelected} />

      {selected === '文档' && (
        <div className='grid pt-4 md:grid-cols-[200px_minmax(0,1fr)]'>
          <aside className='border-b pb-4 md:border-b-0 md:border-r md:pr-4'>
            <h2 className='flex items-center gap-2 text-sm font-semibold'>
              <FolderTree className='size-4' />
              文件目录
            </h2>
            <p className='mt-2 text-xs text-muted-foreground'>尚未选择知识库</p>
          </aside>
          <section className='space-y-4 md:pl-4'>
            {documentUpload}
            <div className='flex items-center gap-2 border-b pb-2 text-xs font-semibold'>文档列表</div>
            <EmptyView text='选择知识库后查看文档' />
          </section>
        </div>
      )}

      {selected === '文件预览' && (
        <Suspense fallback={<div className='h-40' role='status' aria-label='正在加载预览' />}>
          <FilePreview />
        </Suspense>
      )}

      {selected === '设置' && (
        <dl className='divide-y'>
          <div className='flex min-h-11 items-center justify-between gap-3 py-2'>
            <dt className='text-sm'>知识库服务</dt>
            <dd>
              <Badge variant='secondary'>{configured ? '已配置地址' : '未配置地址'}</Badge>
            </dd>
          </div>
          <div className='flex min-h-11 items-center justify-between gap-3 py-2'>
            <dt className='text-sm'>当前知识库</dt>
            <dd className='text-sm text-muted-foreground'>未选择</dd>
          </div>
        </dl>
      )}

      {['检索测试', '知识图谱', '授权管理', '资料同步'].includes(selected) && (
        <EmptyView text={notices[selected]} />
      )}
    </div>
  )
}
