import type { Visibility } from '@/features/agents/api'

export type SkillSummary={creator_username?:string|null;id:string;name:string;description:string;source:'builtin'|'tenant';visibility:'private'|'team';owner_id:string;used:boolean;can_edit:boolean}
export type Skill=SkillSummary&{content:string}
export type SkillAgent={id:string;name:string;visibility:Visibility;bindings:number;enabled_bindings:number;can_edit:boolean;pending_action:'publish'|'delete'|null;withdraw_approval_id:string|null}
export type BoundSkill={id:string;name:string;description:string;enabled:boolean}
export type HubSkill={id:string;name:string;description:string}
async function request<T>(path:string,init?:RequestInit):Promise<T>{
 const response=await fetch('/api/v1/skills'+path,{credentials:'same-origin',headers:{Accept:'application/json',...(init?.body&&typeof init.body==='string'?{'Content-Type':'application/json'}:{}),...init?.headers},...init})
 if(!response.ok){const data=await response.json().catch(()=>null) as {detail?:unknown}|null;throw new Error(typeof data?.detail==='string'?data.detail:'技能请求失败（'+response.status+'）')}
 return response.status===204?undefined as T:await response.json() as T
}
export const skillsApi={
 list:(filter:string)=>request<{items:SkillSummary[]}>('?filter='+encodeURIComponent(filter)),
 detail:(id:string)=>request<Skill>('/'+encodeURIComponent(id)),
 importUrl:(url:string)=>request<Skill>('/import/url',{method:'POST',body:JSON.stringify({url})}),
 importZip:(file:File)=>request<Skill>('/import/zip?filename='+encodeURIComponent(file.name),{method:'POST',headers:{'Content-Type':'application/zip'},body:file}),
 searchHub:(q:string)=>request<{items:HubSkill[]}>('/hub/search?q='+encodeURIComponent(q)),
 importHub:(id:string)=>request<Skill>('/hub/import',{method:'POST',body:JSON.stringify({id})}),
 publish:(id:string,shared:boolean)=>request<Skill>('/'+encodeURIComponent(id)+'/publish?shared='+shared,{method:'POST'}),
 agents:(filter:string)=>request<{items:SkillAgent[]}>('/agents?filter='+filter),
 agentSkills:(id:string)=>request<{agent_id:string;items:BoundSkill[]}>('/agents/'+encodeURIComponent(id)),
 bind:(agent:string,skill:string,enabled:boolean)=>request('/agents/'+encodeURIComponent(agent)+'/'+encodeURIComponent(skill),{method:'PUT',body:JSON.stringify({enabled})}),
}
