# 当前远端交付

主机为 192.168.200.181。Docker 数据根目录 /var/lib/docker 位于 ext4 数据盘 /dev/vdb。工程卷 agent-dev 在宿主机对应 /var/lib/docker/volumes/agent-dev/_data，工作容器 agent-dev-workspace 将其挂载于 /workspace/agent-dev。

## 进入开发环境

```sh
ssh ubuntu@192.168.200.181
docker exec -it agent-dev-workspace bash
npm run status
```

开发态使用 PM2。Compose 部署态入口为 http://192.168.200.181:8180 。可直接查询 /api/v1/health 和 /api/v1/openapi.json。部署未配置真实上游地址或令牌。程序只在显式调用受保护的适配器路由时访问上游。

## 导出离线部署包

在远端宿主机使用 docker cp agent-dev-workspace:/workspace/agent-dev/release/. ./agent-dev-release 获取部署文件。目标 Ubuntu 安装 Docker Engine 与 Compose 后，在交付目录运行以下命令。WEB_BIND 按部署网卡设置，也可以写入 .env。

```sh
sha256sum -c SHA256SUMS
docker image load -i agent-dev-images.tar.gz
docker compose up -d --no-build --pull never --wait
```

## 后续宿主机目录

管理员准备好属于 ubuntu 的 /srv/agent-dev 并确认其位于 /dev/vdb 后，可从工作容器导出版本化源文件。目标应为空目录。以下命令以 ubuntu 身份运行，保留当前卷作为备份。

```sh
docker exec agent-dev-workspace git archive HEAD | tar -x -C /srv/agent-dev
```

若需保留 Git 历史，可在容器中使用 git bundle create /tmp/agent-dev.bundle --all，通过 docker cp 取出后克隆。
