export type Toolset={id:string;name:string;description:string;capabilities:string[]}
// IDs remain stable for persisted agent capability configuration.
export const TOOLSETS:Toolset[]=[
{id:'platform.files',name:'平台文件',description:'查看会话附件，保存可预览和下载的会话文件。',capabilities:['list_conversation_attachments','read_attachment','save_session_file']},
{id:'documents.process',name:'文档与表格',description:'读取、编辑文档并查询表格数据。',capabilities:['docs.read','docs.write','docs.export','tables.query','tables.update']},
{id:'office.read',name:'Office 工具集',description:'读写 Word、Excel 与 PowerPoint，支持 Word 文档样式、页眉页脚、页码与目录。',capabilities:['office_read_word','office_read_excel','office_read_powerpoint','office_write_word','office_write_excel','office_write_powerpoint']},
{id:'knowledge.search',name:'知识库工具',description:'列出会话可访问的已绑定知识库，并检索索引中的资料。',capabilities:['list_knowledge_libraries','search_knowledge']},
{id:'automation.tasks',name:'自动化任务',description:'管理当前智能体下的个人定时任务及其近期运行记录。',capabilities:['list_scheduled_tasks','get_scheduled_task','create_scheduled_task','update_scheduled_task','operate_scheduled_task']},
{id:'tasks.planning',name:'任务规划',description:'拆分目标、管理任务步骤与进度。',capabilities:['tasks.plan','tasks.create','tasks.update','tasks.list']},
{id:'terminal.access',name:'终端',description:'配置终端能力标识。',capabilities:['terminal.run']},
{id:'agents.delegate',name:'子智能体',description:'配置调用与协同子智能体能力。',capabilities:['agents.list','agents.invoke']},
{id:'skills.manage',name:'技能管理',description:'浏览并配置可用技能。',capabilities:['skills.list','skills.read','skills.bind']},
{id:'memory.manage',name:'记忆管理',description:'查看与维护智能体记忆。',capabilities:['memory.read','memory.write','memory.search']},
]
export const LEGACY_DELIVERY_ID='deliverables.export'
