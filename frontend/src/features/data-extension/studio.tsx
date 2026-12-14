import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import '@/styles/index.css'
import { DataExtensionConfiguration } from './configuration'
import { installedCatalog, loadPrivateCatalog } from './studio-api'

type PrivateCatalog = Awaited<ReturnType<typeof loadPrivateCatalog>>

function Studio({ catalog }: { catalog: Awaited<ReturnType<typeof installedCatalog>> }) {
  const [local, setLocal] = useState<PrivateCatalog>()
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string>()
  const pending = useRef<Promise<void> | undefined>(undefined)

  function refreshAccount() {
    if (pending.current) return pending.current
    const reading = loadPrivateCatalog().then((result) => {
      setLocal(result)
      setError(undefined)
    }, (failure: unknown) => {
      setLocal(undefined)
      setError(failure instanceof Error ? failure.message : '无法读取本机配置')
    }).finally(() => {
      pending.current = undefined
      setLoaded(true)
    })
    pending.current = reading
    return reading
  }

  useEffect(() => {
    function refresh() { void refreshAccount() }
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])

  if (!loaded) return <main className='mx-auto max-w-5xl p-6'><p role='status'>正在读取本机配置…</p></main>

  return <main className='mx-auto max-w-5xl space-y-4 p-6'>
    <header className='space-y-1'>
      <h1 className='text-lg font-semibold'>数据接口工具配置</h1>
      <p className='text-sm text-muted-foreground'>当前扩展版本 {catalog.version}</p>
    </header>
    {!local?.scopeKey && <Alert variant={error ? 'destructive' : 'default'}>
      <AlertDescription>
        <p>{error ?? '请打开已登录的工作台，再返回此页读取该账号的本机配置和已保存的登录信息。'}</p>
        <Button type='button' variant='outline' size='sm' onClick={() => void refreshAccount()}>重新读取</Button>
      </AlertDescription>
    </Alert>}
    <DataExtensionConfiguration key={local?.scopeKey ?? 'unbound'} initial={catalog} local={local?.catalog ?? undefined}
      scopeKey={local?.scopeKey ?? undefined} version={catalog.version} starter={catalog.starter} />
  </main>
}

const root = createRoot(document.getElementById('root')!)
root.render(<main className='mx-auto max-w-5xl p-6'><p role='status'>正在加载工具配置…</p></main>)
void installedCatalog().then((catalog) => root.render(<Studio catalog={catalog} />), () => root.render(
  <main className='mx-auto max-w-5xl p-6'><Alert variant='destructive'>
    <AlertDescription>无法读取扩展包，请下载最新版并重新加载。</AlertDescription>
  </Alert></main>,
))
