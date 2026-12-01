import { useState, type FormEvent, type ReactNode } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { TOOLSETS } from './toolsets'
import { AgentRequestError, type AgentDetail, type AgentInput, type Capabilities, type Profiles, type Visibility } from './api'

export const visibilityLabels: Record<Visibility, string> = { private: '私有', team: '团队', template: '模板' }

const capabilityLabels: Record<keyof Capabilities, string> = {
  tools: '工具集', skills: '技能', mcp: 'MCP', knowledge_bases: '知识库',
}
const profileLabels: Record<keyof Profiles, string> = {
  soul: 'SOUL 性格', user: 'USER 用户级', memory: 'MEMORY 长期记忆', agents: 'AGENTS 系统级',
}
const emptyModel = { provider: '', name: '', url: null, multimodal: false, long_term_memory: false }
const emptyCapabilities = { tools: [], skills: [], mcp: [], knowledge_bases: [] }
const knownToolsetIds = new Set(TOOLSETS.map((toolset) => toolset.id))
const emptyProfiles = { soul: '', user: '', memory: '', agents: '' }
const fieldStyle = 'border-input bg-background rounded-md border px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring'

function initialInput(detail?: AgentDetail, visibility?: Visibility, copying?: boolean): AgentInput {
  return {
    name: copying ? (detail?.name ?? '').slice(0, 120) + ' 副本' : detail?.name ?? '',
    description: detail?.description ?? '',
    visibility: visibility ?? detail?.visibility ?? 'private',
    runtime: detail?.runtime ?? 'agent',
    tags: detail?.tags ?? [],
    status: copying ? 'draft' : detail?.status ?? 'draft',
    model: detail ? {
      provider: detail.model.provider, name: detail.model.name, url: detail.model.url,
      multimodal: detail.model.multimodal, long_term_memory: detail.model.long_term_memory,
    } : emptyModel,
    capabilities: detail?.capabilities ?? emptyCapabilities,
    profiles: detail?.profiles ?? emptyProfiles,
  }
}

function parseReferences(value: string) {
  return [...new Set(value.split(/[,，\n]/).map((item) => item.trim()).filter(Boolean))]
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className='flex min-w-0 flex-col gap-1.5 text-sm font-medium'>{label}{children}</label>
}

export function AgentEditor({ detail, newVisibility, copying, readOnly, busy, error, onCancel, onSave, onReload }: {
  detail?: AgentDetail
  newVisibility?: Visibility
  copying?: boolean
  readOnly?: boolean
  busy: boolean
  error: Error | null
  onCancel: () => void
  onSave: (input: AgentInput) => void
  onReload: () => void
}) {
  const [input, setInput] = useState(() => initialInput(detail, newVisibility, copying))
  const [tab, setTab] = useState('general')
  const [toolsTab, setToolsTab] = useState('tools')
  const [selectedTools, setSelectedTools] = useState(() => [...new Set(input.capabilities.tools)])
  const [tags, setTags] = useState(() => input.tags.join('，'))
  const [references, setReferences] = useState(() => ({
    skills: input.capabilities.skills.join('\n'),
    mcp: input.capabilities.mcp.join('\n'), knowledge_bases: input.capabilities.knowledge_bases.join('\n'),
  }))
  const [key, setKey] = useState('')
  const [clearKey, setClearKey] = useState(false)
  const [invalid, setInvalid] = useState('')
  const keyConfigured = !copying && detail?.model.api_key_configured
  const conflict = error instanceof AgentRequestError && error.status === 409
  const unknownTools = [...new Set(input.capabilities.tools.filter((tool) => !knownToolsetIds.has(tool)))]

  function update<K extends keyof AgentInput>(field: K, value: AgentInput[K]) {
    setInput((current) => ({ ...current, [field]: value }))
  }

  function model<K extends keyof AgentInput['model']>(field: K, value: AgentInput['model'][K]) {
    setInput((current) => ({ ...current, model: { ...current.model, [field]: value } }))
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    setInvalid('')
    if (!input.name.trim()) {
      setTab('general')
      setInvalid('请输入名称')
      return
    }
    if (input.model.url) {
      try {
        const url = new URL(input.model.url)
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error()
      } catch {
        setTab('model')
        setInvalid('请输入有效的 HTTP 或 HTTPS 模型地址，地址中请勿包含凭证')
        return
      }
    }
    const capabilities = {
      tools: selectedTools, skills: parseReferences(references.skills),
      mcp: parseReferences(references.mcp), knowledge_bases: parseReferences(references.knowledge_bases),
    }
    onSave({
      ...input,
      name: input.name.trim(),
      tags: parseReferences(tags),
      capabilities,
      model: { ...input.model, ...(clearKey ? { api_key: null } : key ? { api_key: key } : {}) },
    })
  }

  return (
    <form className='flex flex-col gap-4' onSubmit={submit}>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className='flex h-auto flex-wrap justify-start'>
          <TabsTrigger value='general'>基本设置</TabsTrigger>
          <TabsTrigger value='model'>模型</TabsTrigger>
          <TabsTrigger value='capabilities'>能力配置</TabsTrigger>
          <TabsTrigger value='profiles'>画像文件</TabsTrigger>
        </TabsList>

        <TabsContent value='general'>
          <fieldset disabled={readOnly || busy} className='mt-3 grid min-w-0 gap-4 sm:grid-cols-2'>
            <Field label='名称'><Input value={input.name} maxLength={128} onChange={(event) => update('name', event.target.value)} /></Field>
            <Field label='标签'><Input value={tags} onChange={(event) => setTags(event.target.value)} placeholder='用逗号分隔' /></Field>
            <div className='sm:col-span-2'>
              <Field label='描述'><textarea className={fieldStyle} rows={3} maxLength={4096} value={input.description} onChange={(event) => update('description', event.target.value)} /></Field>
            </div>
            <Field label='可见性'>
              <select className={fieldStyle} value={input.visibility} onChange={(event) => update('visibility', event.target.value as Visibility)}>
                <option value='private'>私有</option>
                <option value='team'>团队</option>
                {!copying && <option value='template'>模板</option>}
              </select>
            </Field>
            <Field label='默认运行时'>
              <select className={fieldStyle} value={input.runtime} onChange={(event) => update('runtime', event.target.value as AgentInput['runtime'])}>
                <option value='agent'>智能体运行时</option><option value='user'>用户运行时</option>
              </select>
            </Field>
            <Field label='发布状态'>
              <select className={fieldStyle} value={input.status} onChange={(event) => update('status', event.target.value as AgentInput['status'])}>
                <option value='draft'>草稿</option>{!copying && <option value='published'>已发布</option>}
              </select>
            </Field>
          </fieldset>
        </TabsContent>

        <TabsContent value='model'>
          <fieldset disabled={readOnly || busy} className='mt-3 grid min-w-0 gap-4 sm:grid-cols-2'>
            <Field label='供应商'><Input maxLength={128} value={input.model.provider} onChange={(event) => model('provider', event.target.value)} /></Field>
            <Field label='模型名称'><Input maxLength={128} value={input.model.name} onChange={(event) => model('name', event.target.value)} /></Field>
            <div className='sm:col-span-2'>
              <Field label='模型 URL'><Input value={input.model.url ?? ''} type='url' onChange={(event) => model('url', event.target.value || null)} /></Field>
            </div>
            <div className='flex flex-col gap-2 sm:col-span-2'>
              {readOnly ? <p className='text-sm'>API Key {keyConfigured ? '已配置' : '未配置'}</p> :
                <Field label='API Key'>
                  <Input type='password' autoComplete='new-password' maxLength={4096} value={key} disabled={clearKey}
                    placeholder={keyConfigured ? '已配置，留空保留现有密钥' : '未配置'} onChange={(event) => setKey(event.target.value)} />
                </Field>
              }
              {keyConfigured && !readOnly && (
                <label className='flex items-center gap-2 text-sm'>
                  <input type='checkbox' checked={clearKey} onChange={(event) => setClearKey(event.target.checked)} />保存时清除密钥
                </label>
              )}
            </div>
            <label className='flex items-center gap-2 text-sm'>
              <Switch checked={input.model.multimodal} disabled={readOnly || busy} onCheckedChange={(value) => model('multimodal', value)} />多模态
            </label>
            <label className='flex items-center gap-2 text-sm'>
              <Switch checked={input.model.long_term_memory} disabled={readOnly || busy} onCheckedChange={(value) => model('long_term_memory', value)} />长期记忆
            </label>
          </fieldset>
        </TabsContent>

        <TabsContent value='capabilities'>
          <Tabs value={toolsTab} onValueChange={setToolsTab}>
            <TabsList className='mt-3 flex h-auto flex-wrap justify-start' onKeyDown={(event) => event.stopPropagation()}>
              <TabsTrigger value='tools'>工具集</TabsTrigger><TabsTrigger value='skills'>技能</TabsTrigger>
              <TabsTrigger value='mcp'>MCP</TabsTrigger><TabsTrigger value='knowledge_bases'>知识库</TabsTrigger>
            </TabsList>
            <TabsContent value='tools' className='mt-3 space-y-4'>
              <div className='flex flex-wrap justify-between gap-2 text-sm text-muted-foreground'>
                <p>勾选此智能体可配置的工具集。配置不表示工具已连接或正在运行。</p><span>已选择 {selectedTools.length} 组</span>
              </div>
              <fieldset disabled={readOnly || busy} className='grid gap-3 sm:grid-cols-2'>
                {TOOLSETS.map((toolset) => (
                  <label key={toolset.id} className='cursor-pointer'>
                    <Card className={selectedTools.includes(toolset.id) ? 'border-primary bg-primary/5' : 'hover:bg-muted/50'}>
                      <CardContent className='flex gap-3 pt-6'>
                        <input type='checkbox' className='mt-1 size-4 shrink-0 accent-primary' checked={selectedTools.includes(toolset.id)}
                          onChange={(event) => setSelectedTools((current) => event.target.checked
                            ? [...new Set([...current, toolset.id])] : current.filter((tool) => tool !== toolset.id))} />
                        <span className='min-w-0 space-y-1'>
                          <span className='block font-medium'>{toolset.name}</span>
                          <span className='block text-sm text-muted-foreground'>{toolset.description}</span>
                          <span className='block text-xs text-muted-foreground'>包含：{toolset.capabilities.join('、')}</span>
                          <span className='block font-mono text-xs text-muted-foreground'>{toolset.id}</span>
                        </span>
                      </CardContent>
                    </Card>
                  </label>
                ))}
              </fieldset>
              {unknownTools.length > 0 && <section className='space-y-2 rounded-lg border border-dashed p-4'>
                <div><h3 className='text-sm font-medium'>未收录的已有工具</h3><p className='text-xs text-muted-foreground'>旧配置会保留。取消勾选并保存后将移除。</p></div>
                <fieldset disabled={readOnly || busy} className='flex flex-wrap gap-3'>
                  {unknownTools.map((tool) => <label key={tool} className='flex items-center gap-2 rounded-md border px-3 py-2 text-sm'>
                    <input type='checkbox' className='size-4 accent-primary' checked={selectedTools.includes(tool)}
                      onChange={() => setSelectedTools((current) => current.filter((item) => item !== tool))} />
                    <span className='font-mono'>{tool}</span>
                  </label>)}
                </fieldset>
              </section>}
            </TabsContent>
            {(['skills', 'mcp', 'knowledge_bases'] as const).map((field) => (
              <TabsContent key={field} value={field} className='mt-3'>
                <fieldset disabled={readOnly || busy}>
                  {!readOnly && <p className='mb-3 text-sm text-muted-foreground'>每行填写一个已有{capabilityLabels[field]}标识。</p>}
                  <Field label={capabilityLabels[field]}>
                    <textarea className={fieldStyle + ' w-full'} rows={6} value={references[field]}
                      onChange={(event) => setReferences((current) => ({ ...current, [field]: event.target.value }))} />
                  </Field>
                </fieldset>
              </TabsContent>
            ))}
          </Tabs>
        </TabsContent>

        <TabsContent value='profiles'>
          <fieldset disabled={readOnly || busy} className='mt-3 grid min-w-0 gap-4 sm:grid-cols-2'>
            {(Object.keys(profileLabels) as (keyof Profiles)[]).map((field) => (
              <Field key={field} label={profileLabels[field]}>
                <textarea className={fieldStyle + ' font-mono'} rows={5} maxLength={100000} value={input.profiles[field]}
                  onChange={(event) => update('profiles', { ...input.profiles, [field]: event.target.value })} />
              </Field>
            ))}
          </fieldset>
        </TabsContent>
      </Tabs>

      {(error || invalid) && (
        <Alert variant='destructive'><AlertDescription>{invalid || error?.message}</AlertDescription></Alert>
      )}
      <div className='flex flex-wrap justify-end gap-2 border-t pt-4'>
        {conflict && <Button type='button' variant='outline' onClick={onReload}>放弃更改并重新加载</Button>}
        <Button type='button' variant='outline' disabled={busy} onClick={onCancel}>{readOnly ? '关闭' : '取消'}</Button>
        {!readOnly && <Button disabled={busy || conflict}>{busy ? '保存中…' : copying ? '另存为智能体' : '保存'}</Button>}
      </div>
    </form>
  )
}
