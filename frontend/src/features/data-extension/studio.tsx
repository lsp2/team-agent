import { createRoot } from 'react-dom/client'
import { Alert, AlertDescription } from '@/components/ui/alert'
import '@/styles/index.css'
import { DataExtensionConfiguration } from './configuration'
import { installedCatalog, loadPrivateCatalog } from './studio-api'

const root = createRoot(document.getElementById('root')!)
root.render(<main className='mx-auto max-w-5xl p-6'><p role='status'>正在加载工具配置…</p></main>)
void Promise.all([installedCatalog(), loadPrivateCatalog().catch(() => undefined)]).then(([catalog, local]) => {
  root.render(
    <main className='mx-auto max-w-5xl space-y-4 p-6'>
      <header className='space-y-1'>
        <h1 className='text-lg font-semibold'>数据接口工具配置</h1>
        <p className='text-sm text-muted-foreground'>当前版本 {catalog.version}。打包后可在工作台连接器页面上传发布。</p>
      </header>
      <DataExtensionConfiguration initial={{ platforms: catalog.platforms, tools: catalog.tools }} local={local?.catalog ?? undefined} scopeKey={local?.scopeKey ?? undefined} version={catalog.version} starter={catalog.starter} />
    </main>,
  )
}).catch(() => root.render(
  <main className='mx-auto max-w-5xl p-6'><Alert variant='destructive'>
    <AlertDescription>无法读取扩展包，请下载最新版并重新加载。</AlertDescription>
  </Alert></main>,
))
