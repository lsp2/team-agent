export type Toolset={id:string;name:string;description:string;capabilities:string[]}
// IDs remain stable for persisted agent capability configuration.
export const TOOLSETS:Toolset[]=[
{id:'platform.files',name:'平台文件',description:'浏览和管理个人网盘，读取会话附件，把对话及自动化产物保存到对应目录。',capabilities:['list_personal_files','read_personal_file','download_personal_files','operate_personal_files','list_conversation_attachments','read_attachment','save_session_file']},
{id:'office.read',name:'Office 工具集',description:'读写 Word、Excel 与 PowerPoint，支持 Word 文档样式、页眉页脚、页码与目录。',capabilities:['office_read_word','office_read_excel','office_read_powerpoint','office_write_word','office_write_excel','office_write_powerpoint']},
{id:'knowledge.search',name:'知识库工具',description:'列出会话可访问的已绑定知识库，并检索索引中的资料。',capabilities:['list_knowledge_libraries','search_knowledge']},
{id:'automation.tasks',name:'自动化任务',description:'管理当前智能体下的个人定时任务及其近期运行记录。',capabilities:['list_scheduled_tasks','get_scheduled_task','create_scheduled_task','update_scheduled_task','operate_scheduled_task']},
{id:'tasks.planning',name:'任务规划',description:'拆分目标、管理任务步骤与进度。',capabilities:['tasks.plan','tasks.create','tasks.update','tasks.list']},
{id:'terminal.access',name:'终端',description:'在独立受限沙箱中执行已启用技能包内的 Python 脚本。',capabilities:['run_skill_script']},
{id:'agents.delegate',name:'子智能体',description:'配置调用与协同子智能体能力。',capabilities:['agents.list','agents.invoke']},
{id:'skills.manage',name:'技能管理',description:'浏览并配置可用技能。',capabilities:['skills.list','skills.read','skills.bind']},
]
export const LEGACY_DELIVERY_ID='deliverables.export'

export const GROUP_UNAVAILABLE_TOOLSETS = new Set(['automation.tasks'])
export const GROUP_TOOLSETS: Toolset[] = TOOLSETS.map(tool => {
  if (tool.id === 'platform.files') return {...tool, name: '群文件', description: '浏览和管理群文件，读取群工作区文件，将任务成果保存到群文件目录。', capabilities: ['list_group_files', 'read_group_file', 'download_group_files', 'operate_group_files', 'save_session_file']}
  if (tool.id === 'agents.delegate') return {...tool, description: '查询群智能体并委托执行独立子任务。', capabilities: ['list_group_agents', 'delegate_group_agent']}
  if (tool.id === 'tasks.planning') return {...tool, description: '自动规划任务、分配成员及依赖步骤，查询实际进度。', capabilities: ['list_group_plan']}
  if (tool.id === 'skills.manage') return {...tool, description: '浏览、读取和生成群技能。', capabilities: ['list_skills', 'read_skill_file', 'publish_group_skill']}
  return tool
})
