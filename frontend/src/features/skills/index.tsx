import { StatusBadge } from '@/components/status-badge'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import { ResourceCreator } from '@/components/username-avatar'
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query'
import {useState,type FormEvent} from 'react'
import {FileArchive,Link2,Search,Users} from 'lucide-react'
import {toast} from 'sonner'
import {Alert,AlertDescription} from '@/components/ui/alert'
import {Badge} from '@/components/ui/badge'
import {Button} from '@/components/ui/button'
import {Dialog,DialogContent,DialogDescription,DialogHeader,DialogTitle} from '@/components/ui/dialog'
import {Input} from '@/components/ui/input'
import {Switch} from '@/components/ui/switch'
import {Tabs,TabsContent,TabsList,TabsTrigger} from '@/components/ui/tabs'
import {Table,TableBody,TableCell,TableHead,TableHeader,TableRow} from '@/components/ui/table'
import {skillsApi,type Skill,type SkillSummary} from './api'
import {ScrollArea} from '@/components/ui/scroll-area'
const filters=[['all','全部'],['builtin','内置'],['tenant','租户创建'],['unused','未使用']]
const agentFilters=[['all','全部'],['enabled','已启用'],['disabled','未启用']]
export function SkillsPage({scope,canWrite,canShare}:{scope:string;canWrite:boolean;canShare:boolean}){
 const qc=useQueryClient(),[tab,setTab]=useState('library'),[filter,setFilter]=useState('all'),[agentFilter,setAgentFilter]=useState('all')
 const [selected,setSelected]=useState<string|null>(null),[opened,setOpened]=useState<SkillSummary|null>(null),[url,setUrl]=useState(''),[hubTerm,setHubTerm]=useState(''),[hubSearch,setHubSearch]=useState(''),[zip,setZip]=useState<File|null>(null),[busy,setBusy]=useState(false)
 const [unsharing,setUnsharing]=useState<SkillSummary>()
 const list=useQuery({queryKey:['skills',scope,filter],queryFn:()=>skillsApi.list(filter)})
 const agents=useQuery({queryKey:['skill-agents',scope,agentFilter],queryFn:()=>skillsApi.agents(agentFilter),enabled:tab==='agents'})
 const bindings=useQuery({queryKey:['skill-agent-bindings',scope,selected],queryFn:()=>skillsApi.agentSkills(selected!),enabled:Boolean(selected)})
 const hub=useQuery({queryKey:['skills-hub',hubSearch],queryFn:()=>skillsApi.searchHub(hubSearch),enabled:Boolean(hubSearch)})
 const detail=useQuery({queryKey:['skill-detail',scope,opened?.id],queryFn:()=>skillsApi.detail(opened!.id),enabled:Boolean(opened)})
 const mutation=useMutation({mutationFn:(fn:()=>Promise<unknown>)=>fn(),onSuccess:()=>{void qc.invalidateQueries({queryKey:['skills',scope]});void qc.invalidateQueries({queryKey:['skill-agents',scope]});void qc.invalidateQueries({queryKey:['skill-agent-bindings',scope]});void qc.invalidateQueries({queryKey:['agents',scope]});toast.success('技能状态已更新')},onError:e=>toast.error(e instanceof Error?e.message:'操作失败')})
 async function importWith(fn:()=>Promise<Skill>){setBusy(true);try{const skill=await fn();setUrl('');setZip(null);void qc.invalidateQueries({queryKey:['skills',scope]});toast.success('已导入“'+skill.name+'”')}catch(e){toast.error(e instanceof Error?e.message:'导入失败')}finally{setBusy(false)}}
 function submitUrl(e:FormEvent){e.preventDefault();if(url.trim())void importWith(()=>skillsApi.importUrl(url.trim()))}
 function submitHub(e:FormEvent){e.preventDefault();if(hubTerm.trim())setHubSearch(hubTerm.trim())}
 const skills=list.data?.items??[],selectedAgent=agents.data?.items.find(a=>a.id===selected),bound=new Map((bindings.data?.items??[]).map(x=>[x.id,x.enabled]))
 return <section className='flex min-w-0 flex-col gap-5'>
  <Tabs value={tab} onValueChange={setTab}><TabsList aria-label='技能视图'><TabsTrigger value='library'>技能库</TabsTrigger><TabsTrigger value='agents'><Users className='me-1 size-4' aria-hidden='true'/>智能体分组</TabsTrigger></TabsList>
   <TabsContent value='library' className='mt-4'>
    <div className='flex flex-wrap items-center justify-between gap-3'><div><h2 className='text-lg font-semibold'>技能库</h2><p className='text-sm text-muted-foreground'>导入内容只作为资料保存，不会在工作台中运行。</p></div><div className='flex gap-2'>{filters.map(([v,l])=><Button key={v} size='sm' variant={filter===v?'secondary':'outline'} onClick={()=>setFilter(v)}>{l}</Button>)}</div></div>
    {canWrite&&<div className='mt-4 grid gap-3 rounded-xl border bg-card p-4 md:grid-cols-3'>
     <form onSubmit={submitUrl} className='flex flex-col gap-2'><label htmlFor='skill-url' className='text-sm font-medium'>从 SKILL.md URL 导入</label><div className='flex gap-2'><Input id='skill-url' type='url' value={url} onChange={e=>setUrl(e.target.value)} placeholder='https://…/SKILL.md'/><Button type='submit' disabled={busy||!url.trim()}><Link2 className='size-4'/>导入</Button></div></form>
     <form onSubmit={submitHub} className='flex flex-col gap-2'><label htmlFor='hub-search' className='text-sm font-medium'>搜索自部署 Skills Hub</label><div className='flex gap-2'><Input id='hub-search' value={hubTerm} onChange={e=>setHubTerm(e.target.value)} placeholder='输入技能名称或关键词'/><Button type='submit' variant='outline' disabled={!hubTerm.trim()}><Search className='size-4'/>搜索</Button></div></form>
     <div className='flex flex-col gap-2'><label htmlFor='skill-zip' className='text-sm font-medium'>从 ZIP 包导入</label><div className='flex gap-2'><Input id='skill-zip' type='file' accept='.zip,application/zip' onChange={e=>setZip(e.target.files?.[0]??null)}/><Button type='button' disabled={busy||!zip} onClick={()=>zip&&void importWith(()=>skillsApi.importZip(zip))}><FileArchive className='size-4'/>导入</Button></div></div>
    </div>}
    {hubSearch&&<div className='mt-4 rounded-xl border p-4'><div className='mb-3 flex items-center justify-between'><h3 className='font-medium'>Skills Hub：{hubSearch}</h3><Button size='sm' variant='ghost' onClick={()=>setHubSearch('')}>关闭</Button></div>
     {hub.isLoading&&<p role='status'>正在搜索…</p>}{hub.isError&&<Alert variant='destructive'><AlertDescription>{hub.error.message}</AlertDescription></Alert>}
     {hub.isSuccess&&(hub.data.items.length?<Table aria-label='Skills Hub 搜索结果'><TableHeader><TableRow><TableHead>名称</TableHead><TableHead>描述</TableHead><TableHead className='text-right'>操作</TableHead></TableRow></TableHeader><TableBody>{hub.data.items.map(x=><TableRow key={x.id}><TableCell className='font-medium'>{x.name}</TableCell><TableCell>{x.description}</TableCell><TableCell><Button size='sm' variant='outline' disabled={busy} onClick={()=>void importWith(()=>skillsApi.importHub(x.id))}>导入</Button></TableCell></TableRow>)}</TableBody></Table>:<p className='text-sm text-muted-foreground'>没有搜索结果。</p>)}
    </div>}
    <div className='mt-4'>{list.isPending&&<p role='status' className='text-sm text-muted-foreground'>正在加载技能…</p>}{list.isError&&<Alert variant='destructive'><AlertDescription>{list.error.message}<Button size='sm' variant='outline' onClick={()=>void list.refetch()}>重新加载</Button></AlertDescription></Alert>}
    {list.isSuccess&&(skills.length?<Table aria-label='技能库'><TableHeader><TableRow><TableHead>技能名称</TableHead><TableHead>创建者</TableHead><TableHead>来源</TableHead><TableHead>可见性</TableHead><TableHead>使用情况</TableHead><TableHead className='text-right'>操作</TableHead></TableRow></TableHeader><TableBody>{skills.map(s=><TableRow key={s.id}><TableCell className='min-w-48'><Button size='sm' variant='outline' className='h-auto min-h-8 max-w-full whitespace-normal py-1 text-start' onClick={()=>setOpened(s)}>{s.name}</Button>{s.description&&<p className='max-w-md truncate text-sm text-muted-foreground'>{s.description}</p>}</TableCell><TableCell><ResourceCreator username={s.creator_username} /></TableCell><TableCell><Badge variant='outline'>{s.source==='builtin'?'内置':'租户创建'}</Badge></TableCell><TableCell><Badge variant={s.visibility==='team'?'secondary':'outline'}>{s.visibility==='team'?'已共享':'个人'}</Badge></TableCell><TableCell><StatusBadge tone={s.used ? 'success' : 'neutral'}>{s.used?'已绑定':'未使用'}</StatusBadge></TableCell><TableCell className='text-right'>{canShare&&canWrite&&s.can_edit&&<Button size='sm' variant='outline' disabled={mutation.isPending} onClick={()=>s.visibility==='team'?setUnsharing(s):mutation.mutate(()=>skillsApi.publish(s.id,true))}>{s.visibility==='team'?'取消共享':'发布共享'}</Button>}</TableCell></TableRow>)}</TableBody></Table>:<div className='rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground'>当前筛选下暂无技能。</div>)}</div>
   </TabsContent>
   <TabsContent value='agents' className='mt-4'><div className='mb-4 flex flex-wrap items-center justify-between gap-3'><div><h2 className='text-lg font-semibold'>智能体分组</h2><p className='text-sm text-muted-foreground'>查看绑定，并按需启用或停用技能。</p></div><div className='flex gap-2'>{agentFilters.map(([v,l])=><Button key={v} size='sm' variant={agentFilter===v?'secondary':'outline'} onClick={()=>setAgentFilter(v)}>{l}</Button>)}</div></div>
    {agents.isPending&&<p role='status'>正在加载智能体…</p>}{agents.isError&&<Alert variant='destructive'><AlertDescription>{agents.error.message}</AlertDescription></Alert>}
    {agents.isSuccess&&(agents.data.items.length?<Table aria-label='智能体技能分组'><TableHeader><TableRow><TableHead>智能体</TableHead><TableHead>绑定技能</TableHead><TableHead>已启用</TableHead><TableHead className='text-right'>操作</TableHead></TableRow></TableHeader><TableBody>{agents.data.items.map(a=><TableRow key={a.id}><TableCell className='font-medium'>{a.name}</TableCell><TableCell>{a.bindings}</TableCell><TableCell>{a.enabled_bindings}</TableCell><TableCell><Button size='sm' variant={selected===a.id?'secondary':'outline'} onClick={()=>setSelected(selected===a.id?null:a.id)}>{selected===a.id?'收起':'管理技能'}</Button></TableCell></TableRow>)}</TableBody></Table>:<div className='rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground'>当前筛选下暂无智能体。</div>)}
    {selected&&<div className='mt-4 rounded-xl border p-4'><h3 className='mb-3 font-medium'>技能启用状态</h3>{bindings.isError&&<Alert variant='destructive'><AlertDescription>{bindings.error.message}</AlertDescription></Alert>}
     {list.isSuccess&&(skills.length?<Table aria-label='技能绑定状态'><TableHeader><TableRow><TableHead>技能</TableHead><TableHead>状态</TableHead><TableHead>启用</TableHead></TableRow></TableHeader><TableBody>{skills.map(s=>{const isBound=bound.has(s.id),enabled=bound.get(s.id)??false;return <TableRow key={s.id}><TableCell className='font-medium'>{s.name}{s.visibility==='team'&&<Badge className='ms-2' variant='secondary'>共享</Badge>}</TableCell><TableCell><StatusBadge tone={isBound ? 'success' : 'neutral'}>{isBound?'已绑定':'未绑定'}</StatusBadge></TableCell><TableCell><Switch checked={enabled} disabled={!canWrite||!selectedAgent?.can_edit||(!s.can_edit&&s.visibility!=='team')||mutation.isPending} aria-label={(enabled?'停用 ':'启用 ')+s.name} onCheckedChange={value=>mutation.mutate(()=>skillsApi.bind(selected,s.id,value))}/></TableCell></TableRow>})}</TableBody></Table>:<p className='text-sm text-muted-foreground'>当前没有可绑定技能。</p>)}
    </div>}
   </TabsContent>
  </Tabs>
  {unsharing&&<DeleteConfirmation title='取消技能共享' action='取消共享' name={unsharing.name}
    consequence='当前已绑定此技能的所有智能体都会失去该技能。' close={()=>setUnsharing(undefined)}
    remove={()=>mutation.mutateAsync(()=>skillsApi.publish(unsharing.id,false)).then(()=>undefined)} />}
  {opened&&<Dialog open onOpenChange={open=>!open&&setOpened(null)}><DialogContent className='flex max-h-[85vh] flex-col sm:max-w-3xl'><DialogHeader><DialogTitle>{opened.name}</DialogTitle><DialogDescription>{opened.description||'技能正文作为资料保存。'}</DialogDescription></DialogHeader><ScrollArea className='pr-3' viewportClassName='!h-auto max-h-[calc(85dvh-8rem)]'>{detail.isPending&&<p role='status'>正在加载技能正文…</p>}{detail.isError&&<Alert variant='destructive'><AlertDescription>{detail.error.message}</AlertDescription></Alert>}{detail.data&&<pre className='whitespace-pre-wrap rounded-md bg-muted p-4 text-xs leading-5'>{detail.data.content}</pre>}</ScrollArea></DialogContent></Dialog>}
 </section>
}
