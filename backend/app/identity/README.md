# 身份与授权

在后端 app.main 中导入 app.identity.router，并与现有路由一起用 `prefix="/api/v1"` 注册。导入会将身份表注册到共享 SQLAlchemy 元数据。现有 Database.connect() 负责首次建表。

## 初始化系统管理员

在部署的 `.env` 中设置 `TENANT_ID` 和 `INITIAL_ADMIN_PASSWORD` 后，API 会在首次创建该租户时添加内置管理员 `admin`。密码须为 8 到 256 个字符，通过受保护的部署配置提供。INITIAL_DEPARTMENT_NAME 和 INITIAL_DEPARTMENT_CODE 设置默认根部门名称和编号，默认分别为总部和 default。首次初始化或无根部门的旧库升级时使用，已有根部门的名称和有效编号保留。重复启动会保留管理员现有的密码和状态。未配置初始密码时，可以用下方命令手动初始化。

在宿主机的 backend 目录，通过已配置项目 DATABASE_URL 的终端运行以下命令。将命令参数替换为实际身份空间和账户信息。密码由终端交互输入。

```sh
.venv/bin/python -m app.identity.bootstrap \
  --tenant '<内部身份空间标识>' --tenant-name '<身份空间名称>' \
  --username '<邮箱或用户名>' --display-name '<显示名>'
```

每个新租户预置查看者（viewer）、开发者（developer）、管理员（admin）和使用者（owner）。初始账号为管理员。内置管理员固定拥有通配权限；开发者默认具备团队资源维护及申请权限；使用者默认可以管理自己的个人资源和使用团队资源；管理员可通过角色权限为其授予团队管理和审批权限。重复初始化同一租户会报错。

## 接入接口

```python
from typing import Annotated

from fastapi import Depends

from app.identity import Principal, require

AgentReader = Annotated[Principal, Depends(require("agents.read"))]
```

使用 principal.tenant_id 限定所有查询和写入，使用 principal.user_id 限定个人对象。require() 检查登录状态，传入权限标识时也检查该权限。未登录、会话已撤销、用户已禁用或会话过期返回 401，当前角色缺少权限返回 403，身份数据库不可用时返回 503。

登录、当前会话和退出接口位于 /api/v1/auth 下。登录必填部门编号、用户名和密码；部门编号全局唯一，服务端要求账号当前隶属该部门。浏览器用同源 HttpOnly Cookie，会话有效期为 12 小时。登录页的「记住登录账号」仅在当前浏览器保存部门编号和用户名，成功登录时取消勾选可清除。代理须保留请求 Host 和端口。如果代理终止 TLS，传入的 HTTPS 协议应由应用信任的代理转发。服务端只存储会话凭证的 SHA-256 摘要。

授权检查读取会话、当前用户、租户及角色。update_role、update_user 和 revoke_session 在调用方事务中执行，提交后的授权检查立即生效。禁用用户也撤销该用户现有会话，重新启用后须重新登录。已通过授权检查的在途请求可继续执行。

## 租户与部门隔离边界

租户标识仍是服务端内部的数据分区键，不再作为登录字段或治理界面中的用户概念。部门编号只用于定位部门并校验用户的当前部门归属；它不是授权范围，也不会自动把用户可见数据限制到该部门或其子部门。登录成功后，身份、权限、会话及业务 API 仍使用 Principal.tenant_id 做租户级隔离；个人资源同时按 user_id 限制，知识库等共享资源按各自 ACL/可见性规则判定。部门目前用于组织树、负责人、用户筛选和登录归属校验。

因此，同一租户不同部门的用户仍可按现有角色、资源可见性及授权规则访问租户内团队资源。若将来需要部门级数据隔离，必须逐个定义团队资源、专家团、知识库授权、审计、后台任务和文件存储的部门继承策略，并迁移既有资源；仅把查询条件从 tenant_id 改成 department_id 会造成共享语义和后台任务权限不一致。

## 用户管理和密码

新建用户只提交用户名、显示名和角色。API 使用 `DEFAULT_USER_PASSWORD` 设置初始密码，示例值为 `beida@2026`。修改根目录 `.env` 后，开发态执行 `sh scripts/pm2.sh restart ecosystem.config.cjs --only agent-dev-api --update-env`，Compose 环境执行 `docker compose up -d api`。新值对后续创建的账号生效。密码有效长度为 8 到 256 个字符。此设置独立于初始化管理员的 `INITIAL_ADMIN_PASSWORD`。

`identity.manage` 控制用户管理的访问和创建。编辑用户、重置密码、删除以及切换启用状态还需 `identity.update_user_status`，在角色权限的「治理与安全 → 修改用户状态」中分配。管理员通过通配权限获得该权限。管理操作受当前租户和可分配角色范围约束。

用户可通过账号菜单修改密码。`PUT /api/v1/auth/password` 校验 `current_password`，保存 `new_password`，并撤销当前会话以外的登录会话。管理端 `PUT /api/v1/governance/users/{id}/password` 接收 `new_password`，保存后撤销目标账号的全部会话。

## 角色权限

`GET /api/v1/governance/roles` 返回当前租户的角色及版本，`GET /api/v1/governance/roles/permissions` 返回原子权限目录。持有 `identity.manage` 的用户可以创建角色及编辑其权限范围内的现有角色。保存 `PATCH /api/v1/governance/roles/{slug}` 时，在 `If-Match` 头中原样传入读取到的 `version`（包括双引号）。版本缺失返回 428，已修改的版本返回 412。

角色编辑和用户调整共用租户事务锁，保护最后一个启用且拥有身份管理权限的账号。升级时，如果旧租户只有通配权限的所有者、尚无启用的管理员，迁移会选择一名该类账号转为管理员，并将旧所有者角色改为使用者默认权限。旧角色标识和用户 ID 继续可用于识别已有资源和会话。

## 安全审计

`GET /api/v1/governance/audit` 返回当前租户的操作变更记录，按操作时间倒序分页。读取需要 `identity.audit`，在角色权限的「治理与安全 → 查看安全审计」中分配；内置管理员通过通配权限获得。

记录范围是权限目录中各板块的写操作：智能体、专家团、技能库、知识库、文档、文件、平台、连接器和治理与安全。每条记录保存执行人的账号、显示名与操作时的角色，操作时间，操作类型（新增、变更、删除），操作域，对象类型、标识与名称，变更内容，以及请求标识。只读请求、分片上传、对话运行和 Worker 轮询不记录。

角色权限变更另外保存新增与移除的原子权限，用户变更保存角色前后值或启用状态。角色变更的操作域取本次涉及的权限所属板块，用户与审批变更归入「治理与安全」。

记录与业务变更在同一事务提交，被拒绝的请求不产生记录。记录只追加，不随角色、用户或资源删除而消失，跨租户不可见。

查询参数为 `limit`（1 到 100，默认 25）、`before`（上一页返回的 `next_cursor`）、`action`（如 `role.update`、`agent.create`）、`kind`（`新增`、`变更`、`删除`）、`domain`（操作域，取值即权限目录的板块名）、`start` 与 `end`（ISO 8601 时间，按操作时间过滤，闭区间）。`kind`、`domain` 与时间取值非法时返回 422。响应的 `permissions` 提供本页出现的权限标识对应的名称，`actions` 给出动作码的名称与所属操作域，`domains` 给出全部可选操作域，界面据此展示和筛选。

## 共享审批

「审批治理」展示发布、取消共享和删除申请。从草稿创建个人智能体时直接发布，创建团队智能体按权限直接发布或提交审核。草稿默认保存为个人版；操作列可申请发布或直接创建独立的团队版。团队智能体、团队草稿和团队专家团各有独立的直接创建权限。开发者默认有申请权限，内置管理员拥有直接创建权限。列表中的更多菜单优先显示直接创建，只有申请权限时显示申请。申请人可看自己的记录，拥有 `approvals.review` 的角色可查看本租户的申请并通过或驳回。待审核的智能体和专家团仅申请人和有权审核的账号可查看，审核通过后按资源可见性开放。待审核期间锁定配置和相关操作，申请人或审核员可以撤消申请。撤消发布申请会移除待发布记录；撤消删除和取消共享申请会保留原资源。驳回后修改再提交会保留此前的审核记录。

已发布的团队智能体、团队草稿和团队专家团通过删除申请移除团队副本，个人原件保留。共享知识库仍支持取消共享和删除两种申请。审批通过前资源继续可用。旧的团队副本取消共享申请保留为已撤回记录。智能体仍被专家团使用时须先解除引用，删除提示显示可访问的专家团和创建者。具备身份管理权限的账号也可在删除提示中查看这两项，以便联系个人专家团的创建者。共享智能体只能保存已共享的技能及已共享或租户可见的知识库。知识库授权主体及到期规则继续按 ACL 生效。技能取消共享经界面确认后立即撤销该技能的所有绑定。

## 接入 React

从 @/features/identity 导入 SessionGate、SignOutButton、useIdentitySession 和 hasPermission。在 QueryClientProvider 内用 SessionGate 包裹登录后界面，通过其 render prop 获取会话。按 tenant_id 和 user_id 约束受保护数据的查询键。hasPermission 用于控制界面显示，接口继续执行服务端授权检查。

## 验证

`backend/tests/test_identity.py` 默认使用临时 SQLite。设置 IDENTITY_TEST_POSTGRES_URL 后使用同一 PostgreSQL 实例上的临时测试 schema。测试完成后删除该 schema。
