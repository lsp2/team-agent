import { ArrowLeft } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DocumentPanel } from './documents-panel'
import { GraphPanel, GrantsPanel, SearchPanel, SettingsPanel, SyncPanel } from './management-panels'
import type { Library } from './api'

const labels = { private: '私有', shared: '授权共享', tenant: '租户可见' }

export function LibraryWorkspace({ library, scope, canUpload, onBack, onUpdated, onDeleted }: {
  library: Library
  scope: string
  canUpload: boolean
  onBack: () => void
  onUpdated: (library: Library) => void
  onDeleted: () => void
}) {
  return <div className='space-y-4'>
    <header className='flex flex-wrap items-center gap-3 border-b pb-4'>
      <Button variant='ghost' size='sm' onClick={onBack}><ArrowLeft className='mr-2 size-4' />返回资料库</Button>
      <div className='min-w-0 flex-1'>
        <div className='flex flex-wrap items-center gap-2'><h2 className='truncate text-lg font-semibold'>{library.name}</h2><Badge variant='secondary'>{labels[library.visibility]}</Badge><Badge variant='outline'>{library.access}</Badge></div>
        {library.description && <p className='mt-1 truncate text-sm text-muted-foreground'>{library.description}</p>}
      </div>
    </header>
    <Tabs defaultValue='documents'>
      <ScrollArea orientation='horizontal' className='w-full'>
        <TabsList className='w-max'>
          <TabsTrigger value='documents'>文档列表</TabsTrigger>
          <TabsTrigger value='search'>检索测试</TabsTrigger>
          <TabsTrigger value='graph'>知识图谱</TabsTrigger>
          <TabsTrigger value='access'>授权管理</TabsTrigger>
          <TabsTrigger value='sync'>资料同步</TabsTrigger>
          <TabsTrigger value='settings'>设置</TabsTrigger>
        </TabsList>
      </ScrollArea>
      <TabsContent value='documents'><DocumentPanel library={library} scope={scope} canUpload={canUpload} /></TabsContent>
      <TabsContent value='search'><SearchPanel libraryId={library.id} /></TabsContent>
      <TabsContent value='graph'><GraphPanel libraryId={library.id} /></TabsContent>
      <TabsContent value='access'><GrantsPanel library={library} /></TabsContent>
      <TabsContent value='sync'><SyncPanel library={library} /></TabsContent>
      <TabsContent value='settings'><SettingsPanel library={library} onSaved={onUpdated} onDeleted={onDeleted} /></TabsContent>
    </Tabs>
  </div>
}

