import { useState } from 'react'
import { ModuleTabs } from '@/components/module-tabs'
import { Badge } from '@/components/ui/badge'

const settings = [
  { name: '模型管理', fields: ['供应商与服务地址', '模型列表与 Embedding', '智能体引用与最近变更'] },
  { name: '长期记忆', fields: ['租户级记忆服务', '智能体独立开关'] },
  { name: '联网搜索', fields: ['搜索引擎', '自托管地址与授权凭证'] },
  { name: '网关与限流', fields: ['网关策略与调用限额'] },
  { name: '智能体上下文', fields: ['可见性与默认运行时', 'SOUL、USER、MEMORY、AGENTS 画像'] },
  { name: '密钥与凭证', fields: ['凭证名称', '租户或智能体作用域'] },
  { name: '配置审计', fields: ['配置修改与审核记录'] },
]

export function PlatformSettingsPage({ configured }: { configured: boolean }) {
  const [selected, setSelected] = useState('模型管理')
  const active = settings.find((item) => item.name === selected) ?? settings[0]

  return (
    <div className='flex min-w-0 flex-col'>
      <ModuleTabs labels={settings.map((item) => item.name)} value={selected} onChange={setSelected} />
      <div className='pt-4'>
        <div className='mb-2 flex items-center justify-between gap-3'>
          <h2 className='text-sm font-semibold'>{active.name}</h2>
          <Badge variant='secondary'>
            {selected === '模型管理'
              ? configured
                ? '已配置服务地址'
                : '未配置服务地址'
              : '待接入'}
          </Badge>
        </div>
        <ul className='divide-y'>
          {active.fields.map((field) => (
            <li key={field} className='flex min-h-11 items-center justify-between gap-3 py-2 text-sm'>
              {field}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
