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
images=$(docker compose config --images | sort -u)
mapfile -t image_list <<< "$images"

load_archive() {
    local archive=$1 checksum_file=$2 checksum
    if [[ ! -f "images/$archive" || ! -f "images/$checksum_file" ]]; then
        printf '缺少镜像归档或校验文件：images/%s\n' "$archive" >&2
        return 1
    fi
    checksum=$(awk -v archive="$archive" '$2 == archive { print }' "images/$checksum_file")
    if [[ ! "$checksum" =~ ^[[:xdigit:]]{64}[[:space:]]+[A-Za-z0-9_.-]+$ ]]; then
        printf '没有对应的唯一校验记录：%s\n' "$archive" >&2
        return 1
    fi
    (cd images && printf '%s\n' "$checksum" | sha256sum -c -)
    docker image load -i "images/$archive"
}

declare -A split_archives legacy_archives
for image in "${image_list[@]}"; do
    if [[ ! "$image" =~ ^team-agent-(api|web|postgres|minio):([A-Za-z0-9_][A-Za-z0-9_.-]{0,127})$ ]]; then
        printf '无法识别 Compose 镜像：%s\n' "$image" >&2
        exit 1
    fi
    component=${BASH_REMATCH[1]}
    tag=${BASH_REMATCH[2]}
    archive="team-agent-$component-$tag.tar.gz"
    if [[ -f "images/$archive" ]]; then
        split_archives["$image"]=$archive
    elif ! docker image inspect "$image" >/dev/null 2>&1; then
        legacy="team-agent-images-$tag.tar.gz"
        if [[ ! -f "images/$legacy" ]]; then
            printf '缺少镜像 %s，请复制 images/%s 及其 .sha256 文件。\n' "$image" "$archive" >&2
            exit 1
        fi
        legacy_archives["$legacy"]=1
    fi
done

# 先导入旧整包，再导入指定的独立镜像，以便同一标签下独立包始终优先。
for archive in "${!legacy_archives[@]}"; do
    load_archive "$archive" SHA256SUMS
done
for image in "${image_list[@]}"; do
    archive=${split_archives[$image]:-}
    if [[ -n "$archive" ]]; then
        load_archive "$archive" "$archive.sha256"
    fi
done

host=$(docker info --format '{{.OSType}}/{{.Architecture}}')
case "$host" in
    linux/x86_64) host=linux/amd64 ;;
    linux/aarch64) host=linux/arm64 ;;
esac
for image in "${image_list[@]}"; do
    if ! image_platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image"); then
        printf '镜像未成功导入：%s\n' "$image" >&2
        exit 1
    fi
    if [[ "$image_platform" != "$host" ]]; then
        printf '镜像 %s 为 %s，目标主机为 %s，请使用对应架构的离线包。\n' "$image" "$image_platform" "$host" >&2
        exit 1
    fi
done

docker compose up -d --pull never --no-build --wait --wait-timeout 180
docker compose ps
