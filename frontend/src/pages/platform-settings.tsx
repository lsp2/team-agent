import { useState } from 'react'
import { ModuleTabs } from '@/components/module-tabs'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { ModelProviders } from '@/features/platform/providers'
import { PlatformAgentContext } from '@/features/platform/agent-context'
import { PlatformMemory } from '@/features/platform/memory'
import { PlatformAuditPolicy } from '@/features/platform/audit-policy'

const settings = [
  { name: '模型管理', fields: ['供应商与服务地址', 'LLM 模型列表', '接入情况与最近变更'] },
  { name: '长期记忆', fields: [] },
  // { name: '联网搜索', fields: ['搜索引擎', '自托管地址与授权凭证'] },
  // { name: '网关与限流', fields: ['网关策略与调用限额'] },
  { name: '智能体上下文', fields: [] },
  // { name: '密钥与凭证', fields: ['凭证名称', '租户或智能体作用域'] },
  { name: '配置审计', fields: [] },
]

export function PlatformSettingsPage({ scope, canRead, canWrite }: {
  scope: string; canRead: boolean; canWrite: boolean
}) {
  const [selected, setSelected] = useState('模型管理')
  const active = settings.find((item) => item.name === selected) ?? settings[0]

  const isContext = selected === '智能体上下文'

  function content() {
    if (isContext) return <PlatformAgentContext scope={scope} canWrite={canWrite} />
    if (!canRead) return <Alert><AlertDescription>当前角色无法查看平台配置</AlertDescription></Alert>
    switch (selected) {
      case '模型管理': return <ModelProviders scope={scope} canWrite={canWrite} />
      case '长期记忆': return <PlatformMemory scope={scope} canWrite={canWrite} />
      case '配置审计': return <PlatformAuditPolicy scope={scope} canWrite={canWrite} />
      default: return <>
        <h2 className='mb-2 text-sm font-semibold'>{active.name}</h2>
        <ul className='divide-y'>
          {active.fields.map((field) => (
            <li key={field} className='flex min-h-11 items-center py-2 text-sm'>{field}</li>
          ))}
        </ul>
      </>
    }
  }

  return (
    <div className={'flex min-w-0 flex-col' + (isContext ? ' h-[calc(100dvh-5rem)] min-h-[19rem]' : '')}>
      <ModuleTabs labels={settings.map((item) => item.name)} value={selected} onChange={setSelected} />
      <div className={isContext ? 'min-h-0 flex-1 pt-4' : 'pt-4'}>
        {content()}
      </div>
    </div>
  )
}
