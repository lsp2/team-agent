import type { UserIdentity } from '@/components/user-display'
import type { Visibility } from '@/features/agents/api'

export type SkillSummary={creator?:UserIdentity|null;creator_username?:string|null;id:string;name:string;description:string;source:'personal'|'team';is_builtin:boolean;from_skillhub:boolean;is_added:boolean;can_delete:boolean;owner_id:string;used:boolean;bound_agents:number;can_edit:boolean;created_at:string}
export type Skill=SkillSummary&{content:string}
export type SkillAgent={id:string;name:string;visibility:Visibility;bindings:number;enabled_bindings:number;can_edit:boolean;pending_action:'publish'|'delete'|null;withdraw_approval_id:string|null}
export type HubConflict={skill_id:string;name:string;conflict_name:string;owner:'self'|'other'}
export type PublishCheck={status:'ok'|'duplicate'|'blocked';conflict_name:string|null}
export type BoundSkill = Pick<SkillSummary, 'id' | 'name' | 'description' | 'source' | 'is_builtin' | 'created_at'>
async function request<T>(path:string,init?:RequestInit):Promise<T>{
 const response=await fetch('/api/v1/skills'+path,{credentials:'same-origin',headers:{Accept:'application/json',...(init?.body&&typeof init.body==='string'?{'Content-Type':'application/json'}:{}),...init?.headers},...init})
 if(!response.ok){const data=await response.json().catch(()=>null) as {detail?:unknown}|null;throw new Error(typeof data?.detail==='string'?data.detail:'技能请求失败（'+response.status+'）')}
 return response.status===204?undefined as T:await response.json() as T
}
type SkillPage<T> = { items: T[]; total: number }
type Query = Record<string, string>
function queryString(params: Query) { return '?' + new URLSearchParams(params) }
export const skillsApi={
 list:(filter = 'all', library = 'all', params: Query = {})=>request<SkillPage<SkillSummary>>(queryString({filter,library,...params})),
 detail:(id:string)=>request<Skill>('/'+encodeURIComponent(id)),
 importUrl:(url:string)=>request<Skill>('/import/url',{method:'POST',body:JSON.stringify({url})}),
 importFile:(file:File)=>request<Skill>('/import/zip?filename='+encodeURIComponent(file.name),{method:'POST',headers:{'Content-Type':file.name.toLowerCase().endsWith('.md')?'text/markdown':'application/zip'},body:file}),
 addToLibrary:(id:string)=>request<Skill>('/'+encodeURIComponent(id)+'/add-to-library',{method:'POST'}),
 checkPublish:(id:string)=>request<PublishCheck>('/'+encodeURIComponent(id)+'/publish-check'),
 publish:(id:string,overwrite=false)=>request<Skill>('/'+encodeURIComponent(id)+'/publish?overwrite='+overwrite,{method:'POST'}),
 hubConflicts:(ids:string[])=>request<{items:HubConflict[]}>('/hub-conflicts',{method:'POST',body:JSON.stringify({skill_ids:ids})}),
 remove:(id:string)=>request<void>('/'+encodeURIComponent(id),{method:'DELETE'}),
 agents:(filter:string, params: Query = {})=>request<SkillPage<SkillAgent>>('/agents'+queryString({filter,...params})),
 agentSkills:(id:string, params: Query = {})=>request<SkillPage<BoundSkill> & {agent_id:string}>('/agents/'+encodeURIComponent(id)+queryString(params)),
}
