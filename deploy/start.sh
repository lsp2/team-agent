#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "$0")"

if [[ ! -f .env ]]; then
    cp -- .env.example .env
    chmod 600 .env
    printf '%s\n' '已生成 .env。请填写初始密码、数据库凭据和平台密钥，再运行 bash start.sh。' >&2
    exit 1
fi

docker compose config --quiet
images=$(docker compose config --images)
tag=$(sed -n 's/^team-agent-api://p' <<< "$images" | sort -u)
if [[ ! "$tag" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]]; then
    printf '%s\n' '无法从 Compose 配置确定唯一的镜像标签。' >&2
    exit 1
fi

archive="team-agent-images-$tag.tar.gz"
if [[ ! -f "images/$archive" || ! -f images/SHA256SUMS ]]; then
    printf '缺少镜像归档或校验文件：images/%s\n' "$archive" >&2
    exit 1
fi

(
    cd images
    checksum=$(awk -v archive="$archive" '$2 == archive { print }' SHA256SUMS)
    if [[ ! "$checksum" =~ ^[[:xdigit:]]{64}[[:space:]]+[A-Za-z0-9_.-]+$ ]]; then
        printf 'SHA256SUMS 没有对应的唯一校验记录：%s\n' "$archive" >&2
        exit 1
    fi
    printf '%s\n' "$checksum" | sha256sum -c -
)

docker image load -i "images/$archive"
host=$(docker info --format '{{.OSType}}/{{.Architecture}}')
case "$host" in
    linux/x86_64) host=linux/amd64 ;;
    linux/aarch64) host=linux/arm64 ;;
esac
while IFS= read -r name; do
    image_platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$name")
    if [[ "$image_platform" != "$host" ]]; then
        printf '镜像 %s 为 %s，目标主机为 %s，请使用对应架构的离线包。\n' "$name" "$image_platform" "$host" >&2
        exit 1
    fi
done < <(sort -u <<< "$images")

docker compose up -d --pull never --no-build --wait --wait-timeout 180
docker compose ps
