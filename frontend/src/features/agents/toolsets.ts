export type Toolset = { id: string; name: string; description: string; capabilities: string[] }

// 统一配置目录；标识用于配置持久化，不代表工具已连接或正在运行。
export const TOOLSETS: Toolset[] = [
  { id: 'platform.files', name: '平台文件', description: '在授权的文件空间中整理和读写资料。', capabilities: ['浏览文件与目录', '读取和保存文件', '批量整理与归档'] },
  { id: 'documents.process', name: '文档处理', description: '阅读常见文档，并生成可交付的文字成果。', capabilities: ['解析文档内容', '起草与改写文稿', '生成报告和纪要'] },
  { id: 'data.tables', name: '表格与数据', description: '处理表格数据，完成统计、汇总和图表分析。', capabilities: ['读取与编辑表格', '清洗和汇总数据', '生成统计与图表'] },
  { id: 'research.search', name: '资料检索', description: '围绕主题查找、整理和归纳已有资料。', capabilities: ['检索资料来源', '提取关键信息', '归纳并附来源说明'] },
  { id: 'tasks.planning', name: '任务规划', description: '把目标拆解为清晰步骤，规划依赖与完成条件。', capabilities: ['拆分任务步骤', '梳理先后依赖', '检查目标与完成条件'] },
  { id: 'deliverables.export', name: '成果交付', description: '将处理结果整理成适合交付和复用的成果。', capabilities: ['整理交付内容', '生成可下载成果', '输出摘要与说明'] },
]
