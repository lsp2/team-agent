# 租户身份与授权

在后端 app.main 中导入 app.identity.router，并与现有路由一起用 `prefix="/api/v1"` 注册。导入会将身份表注册到共享 SQLAlchemy 元数据。现有 Database.connect() 负责首次建表。

## 初始化租户

在宿主机的 backend 目录，通过已配置项目 DATABASE_URL 的终端运行以下命令。将命令参数替换为实际租户和账户信息。密码由终端交互输入。

```sh
.venv/bin/python -m app.identity.bootstrap \
  --tenant '<租户标识>' --tenant-name '<租户名称>' \
  --username '<邮箱或用户名>' --display-name '<显示名>'
```

每个新租户预置 viewer、developer、admin 和 owner 角色。角色权限按租户存储。owner 默认使用通配权限，其他角色默认授予各自的原子权限，admin 也有 identity.manage。重复初始化同一租户会报错。

## 接入接口

```python
from typing import Annotated

from fastapi import Depends

from app.identity import Principal, require

AgentReader = Annotated[Principal, Depends(require("agents.read"))]
```

使用 principal.tenant_id 限定所有查询和写入，使用 principal.user_id 限定私有对象。require() 仅要求登录。未登录、会话已撤销、用户已禁用或会话过期返回 401，当前角色缺少权限返回 403，身份数据库不可用时返回 503。

登录、当前会话和退出接口位于 /api/v1/auth 下。浏览器用同源 HttpOnly Cookie，会话有效期为 12 小时。代理须保留请求 Host 和端口。如果代理终止 TLS，传入的 HTTPS 协议应由应用信任的代理转发。服务端只存储会话凭证的 SHA-256 摘要。

授权检查读取会话、当前用户、租户及角色。update_role、update_user 和 revoke_session 在调用方事务中执行，提交后的授权检查立即生效。禁用用户也撤销该用户现有会话，重新启用后须重新登录。已通过授权检查的在途请求可继续执行。

## 角色权限

`GET /api/v1/governance/roles` 返回当前租户的角色及版本，`GET /api/v1/governance/roles/permissions` 返回原子权限目录。持有 `identity.manage` 的用户可以创建角色及编辑其权限范围内的现有角色。保存 `PATCH /api/v1/governance/roles/{slug}` 时，在 `If-Match` 头中原样传入读取到的 `version`（包括双引号）。版本缺失返回 428，已修改的版本返回 412。

旧的通配权限 `*` 可以保留或显式转换为选定的原子权限。已有的目录外权限可以保留或移除。角色编辑和用户调整共用租户事务锁，并保护最后一个启用且拥有 `identity.manage` 或通配权限的用户，并保留至少一名启用的所有者供宿主恢复。原子权限仍可被租户内的管理员全部移除。如果没有账号仍能重新授予某个权限，持有该宿主机数据库管理权限的运维人员可以在 backend 目录用同一个 `DATABASE_URL` 连接数据库，确认租户及仍启用的既有 owner 账户后，在受控事务中执行 `update_role(db, tenant_id, "owner", {"*"})` 和 `db.commit()`。这会将该租户 owner 角色恢复为通配权限，下一次请求即生效。

## 接入 React

从 @/features/identity 导入 SessionGate、SignOutButton、useIdentitySession 和 hasPermission。在 QueryClientProvider 内用 SessionGate 包裹登录后界面，通过其 render prop 获取会话。按 tenant_id 和 user_id 约束受保护数据的查询键。hasPermission 用于控制界面显示，接口继续执行服务端授权检查。

## 验证

`backend/tests/test_identity.py` 默认使用临时 SQLite。设置 IDENTITY_TEST_POSTGRES_URL 后使用同一 PostgreSQL 实例上的临时测试 schema。测试完成后删除该 schema。
