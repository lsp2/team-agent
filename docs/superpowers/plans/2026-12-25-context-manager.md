# 三层上下文实施计划

依据 [架构设计](../specs/2026-12-25-context-manager-design.md)，采用 executing-plans 在单一隔离工作树执行。后端使用 Python 3.11、SQLAlchemy、PostgreSQL、uv。保留原调度、租约、工具权限、群消息可见性和个人会话分支边界。

- [x] 共享预算。为 tests/test_context_manager.py 建立 8K 与 32K、图文、长工具结果、不可裁剪指令和上下文错误样本。实现 app/context_manager.py 的请求计划，从完整请求中按层选取内容，检查协议组完整性。用 uv run --offline --frozen pytest -q tests/test_context_manager.py 验收。
- [x] 模型请求。接入 app/chat_runtime.py、providers.py、platform_domain、chat.py、automation/runner.py、board_runtime.py、collaboration_worker.py，复核上下文来源。限制只在明确超窗且未输出时缩减重试一次。用模拟 HTTP 响应验证截断、拒绝与计量。app/model_usage.py 记录逐请求分层数据，app/db.py 做兼容升级。
- [x] 群任务。在 app/messenger 中关联根任务、发言与回复，固定可见对话快照。规划与执行共用预算，步骤和汇总只取明确依赖。app/evolution/group_learning.py 仅学习任务内证据。运行 tests/test_group_agents.py、tests/test_messenger_membership.py 及记忆测试。
- [x] 验收。对比全套 pytest 与基线，运行 PYTHONPATH=. uv run --offline --frozen python tests/runtime_integration.py 对照回放。核验跨用户隔离、任务恢复、名额释放、模拟供应商收到的真实请求体和迁移。更新架构、运维、消息、经验及更新日志，合并后按空闲情况刷新 PM2。
