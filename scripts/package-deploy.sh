#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "$0")/.."

target=all
skip_build=false
for argument in "$@"; do
    case "$argument" in
        all|app|api|web|postgres|minio) target="$argument" ;;
        --skip-build) skip_build=true ;;
        -h|--help)
            echo "用法: bash scripts/package-deploy.sh [all|app|api|web|postgres|minio] [--skip-build]"
            exit 0 ;;
        *)
            printf '未知参数：%s\n' "$argument" >&2
            exit 1 ;;
    esac
done

case "$target" in
    all) components=(api web postgres minio) ;;
    app) components=(api web) ;;
    *) components=("$target") ;;
esac

compose=(docker compose --project-directory deploy --env-file deploy/.env -f deploy/compose.yaml)
images=$("${compose[@]}" config --images | sort -u)
mkdir -p deploy/images

for component in "${components[@]}"; do
    image=$(grep "^team-agent-$component:" <<< "$images")
    tag=${image#*:}
    if [[ ! "$tag" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]]; then
        printf '无法确定 %s 的唯一镜像标签\n' "$component" >&2
        exit 1
    fi
    case "$component" in
        api)
            if ! $skip_build; then
                docker build --platform linux/amd64 -t "$image" -f backend/Dockerfile .
            fi ;;
        web)
            if ! $skip_build; then
                docker build --platform linux/amd64 -t "$image" frontend
            fi ;;
        postgres)
            docker tag "${POSTGRES_SOURCE_IMAGE:-postgres:16-alpine}" "$image" ;;
        minio)
            docker tag "${MINIO_SOURCE_IMAGE:-agent-dev-minio:local}" "$image" ;;
    esac

    if [[ $(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image") != linux/amd64 ]]; then
        printf '镜像 %s 不是 Linux AMD64\n' "$image" >&2
        exit 1
    fi

    (
        cd deploy/images
        archive="team-agent-$component-$tag.tar.gz"
        temporary=$(mktemp -d .package.XXXXXX)
        trap 'rm -f -- "$temporary/$archive" "$temporary/$archive.sha256"; rmdir -- "$temporary"' EXIT
        docker image save "$image" | gzip -1 > "$temporary/$archive"
        (cd "$temporary" && sha256sum "$archive" > "$archive.sha256")
        mv -- "$temporary/$archive" "$temporary/$archive.sha256" .
        printf '已打包：deploy/images/%s\n' "$archive"
    )
done
