import { useState } from 'react'
import { ModuleTabs } from '@/components/module-tabs'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { ModelProviders } from '@/features/platform/providers'
import { PlatformAgentContext } from '@/features/platform/agent-context'

const settings = [
  { name: '模型管理', fields: ['供应商与服务地址', '模型列表与 Embedding', '智能体引用与最近变更'] },
  { name: '长期记忆', fields: ['租户级记忆服务', '智能体独立开关'] },
  { name: '联网搜索', fields: ['搜索引擎', '自托管地址与授权凭证'] },
  { name: '网关与限流', fields: ['网关策略与调用限额'] },
  { name: '智能体上下文', fields: [] },
  { name: '密钥与凭证', fields: ['凭证名称', '租户或智能体作用域'] },
  { name: '配置审计', fields: ['配置修改与审核记录'] },
]

export function PlatformSettingsPage({ scope, canRead, canWrite }: {
  scope: string; canRead: boolean; canWrite: boolean
}) {
  const [selected, setSelected] = useState('模型管理')
  const active = settings.find((item) => item.name === selected) ?? settings[0]

  const isContext = selected === '智能体上下文'

  return (
    <div className={'flex min-w-0 flex-col' + (isContext ? ' h-[calc(100dvh-5rem)] min-h-[19rem]' : '')}>
      <ModuleTabs labels={settings.map((item) => item.name)} value={selected} onChange={setSelected} />
      <div className={isContext ? 'min-h-0 flex-1 pt-4' : 'pt-4'}>
        {selected === '模型管理'
          ? canRead
            ? <ModelProviders scope={scope} canWrite={canWrite} />
            : <Alert><AlertDescription>当前角色无法查看平台配置</AlertDescription></Alert>
          : isContext
            ? canRead
              ? <PlatformAgentContext scope={scope} canWrite={canWrite} />
              : <Alert><AlertDescription>当前角色无法查看平台配置</AlertDescription></Alert>
            : <>
              <div className='mb-2 flex items-center justify-between gap-3'>
                <h2 className='text-sm font-semibold'>{active.name}</h2>
                <Badge variant='secondary'>待接入</Badge>
              </div>
              <ul className='divide-y'>
                {active.fields.map((field) => (
                  <li key={field} className='flex min-h-11 items-center py-2 text-sm'>{field}</li>
                ))}
              </ul>
            </>}
      </div>
    </div>
  )
}
