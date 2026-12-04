export type Toolset={id:string;name:string;description:string;capabilities:string[]}
// IDs remain stable for persisted agent capability configuration.
export const TOOLSETS:Toolset[]=[
{id:'browser.control',name:'浏览器控制',description:'在已连接的 Chrome 中操作用户授权的网页标签。',capabilities:['browser_action']},
{id:'platform.files',name:'平台文件',description:'查看会话附件，保存可预览和下载的会话文件。',capabilities:['list_conversation_attachments','read_attachment','save_session_file']},
{id:'documents.process',name:'文档与表格',description:'读取、编辑文档并查询表格数据。',capabilities:['docs.read','docs.write','docs.export','tables.query','tables.update']},
{id:'office.read',name:'Office 工具集',description:'读取 Word 正文与表格、Excel 指定区域和 PowerPoint 幻灯片与备注。',capabilities:['office_read_word','office_read_excel','office_read_powerpoint']},
{id:'knowledge.search',name:'知识库工具',description:'列出会话可访问的已绑定知识库，并检索索引中的资料。',capabilities:['list_knowledge_libraries','search_knowledge']},
{id:'tasks.planning',name:'任务规划',description:'拆分目标、管理任务步骤与进度。',capabilities:['tasks.plan','tasks.create','tasks.update','tasks.list']},
{id:'terminal.access',name:'终端',description:'配置终端能力标识。',capabilities:['terminal.run']},
{id:'agents.delegate',name:'子智能体',description:'配置调用与协同子智能体能力。',capabilities:['agents.list','agents.invoke']},
{id:'skills.manage',name:'技能管理',description:'浏览并配置可用技能。',capabilities:['skills.list','skills.read','skills.bind']},
{id:'memory.manage',name:'记忆管理',description:'查看与维护智能体记忆。',capabilities:['memory.read','memory.write','memory.search']},
]
export const LEGACY_DELIVERY_ID='deliverables.export'
