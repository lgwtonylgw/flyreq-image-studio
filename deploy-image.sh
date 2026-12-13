#!/usr/bin/env bash
set -euo pipefail
umask 077

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
service=flyreq-image-studio
repository=${FLYREQ_IMAGE_REPOSITORY:-ghcr.io/lgwtonylgw/flyreq-image-studio}
state_dir=.release
state_file="$state_dir/images"

action=${1:-status}
case "$action" in
  deploy) [[ $# -eq 2 ]] || { echo 'Usage: bash deploy-image.sh deploy IMAGE@sha256:DIGEST' >&2; exit 2; } ;;
  rollback|status) [[ $# -le 1 ]] || { echo "Usage: bash deploy-image.sh $action" >&2; exit 2; } ;;
  cleanup) [[ $# -eq 1 || ( $# -eq 2 && "$2" == --apply ) ]] || { echo 'Usage: bash deploy-image.sh cleanup [--apply]' >&2; exit 2; } ;;
  *) echo 'Usage: bash deploy-image.sh deploy IMAGE@sha256:DIGEST | rollback | status | cleanup [--apply]' >&2; exit 2 ;;
esac

mkdir -p -- "$state_dir"
exec 9>"$state_dir/deploy.lock"
flock -n 9 || { echo 'Another FlyReq deployment is running.' >&2; exit 1; }

# 根据环境变量和可选的 --apply 参数预览或清理镜像，返回清理程序的退出状态。
cleanup_images() {
  command -v python3 >/dev/null || { echo 'Image cleanup requires Python 3.10+.' >&2; return 1; }
  FLYREQ_IMAGE_REPOSITORY="$repository" python3 scripts/cleanup-flyreq-images.py \
    --app-dir "$PWD" \
    --keep "${KEEP_ROLLBACK_IMAGES:-3}" \
    --min-age-days "${IMAGE_MIN_AGE_DAYS:-7}" "$@"
}

if [[ "$action" == cleanup ]]; then
  cleanup_images "${@:2}"
  exit 0
fi

current=''
previous=''
if [[ -f "$state_file" ]]; then
  read -r current previous < "$state_file"
fi
if [[ "$action" != deploy ]]; then
  container=$(docker container ls --all --filter "name=^/${service}$" --format '{{.ID}}')
fi

if [[ "$action" == status ]]; then
  if [[ -n "$container" ]]; then
    docker container inspect --format 'Image={{.Config.Image}} Status={{.State.Status}} Health={{if .State.Health}}{{.State.Health.Status}}{{else}}not-configured{{end}}' "$container"
  else
    echo 'No FlyReq container exists.'
  fi
  printf 'Last healthy image: %s\nPrevious healthy image: %s\n' "${current:-none}" "${previous:-none}"
  printf 'Local cleanup: keep=%s, minimum-age=%sd, automatic=%s\n' "${KEEP_ROLLBACK_IMAGES:-3}" "${IMAGE_MIN_AGE_DAYS:-7}" "${AUTO_CLEANUP_IMAGES:-1}"
  exit 0
fi

# 若最近一次升级未通过健康检查，优先恢复上一次健康的镜像。
target=${2:-}
if [[ "$action" == rollback ]]; then
  actual=''
  if [[ -n "$container" ]]; then
    actual=$(docker container inspect --format '{{.Config.Image}}' "$container")
  fi
  target=$previous
  if [[ "$actual" != "$current" ]]; then
    target=$current
  fi
  [[ -n "$target" ]] || { echo 'No healthy image has been recorded for rollback.' >&2; exit 1; }
fi

[[ "$target" == "${repository}@"* && "${target#*@}" =~ ^sha256:[a-f0-9]{64}$ ]] || {
  printf 'Use a full image digest from %s.\n' "$repository" >&2
  exit 2
}

for file in docker-compose.yml .env prompts.json blacklist.json; do
  [[ -f "$file" ]] || { printf 'Missing required file: %s\n' "$file" >&2; exit 1; }
done

case "$(uname -m)" in
  x86_64) platform=linux/amd64 ;;
  aarch64|arm64) platform=linux/arm64 ;;
  *) echo 'FlyReq deployment supports amd64 and arm64 servers.' >&2; exit 1 ;;
esac

export FLYREQ_IMAGE="$target"
compose=(docker compose --env-file .env -f docker-compose.yml)
"${compose[@]}" config --quiet

# 在替换容器前完成下载。回滚优先使用服务器保存的本地镜像。
if [[ "$action" == deploy ]] || ! docker image inspect "$target" >/dev/null 2>&1; then
  docker pull --platform "$platform" "$target"
fi
image_platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$target")
[[ "$image_platform" == "$platform" ]] || {
  printf 'Image platform %s does not match server %s.\n' "$image_platform" "$platform" >&2
  exit 1
}

# 为退出使用的健康镜像添加时间标签，保留期从本次替换开始计算。
# 已有部署的状态文件仍使用原来的 digest 格式，回滚流程继续通过原引用定位镜像。
if [[ -n "$current" && "$target" != "$current" ]]; then
  if current_id=$(docker image inspect --format '{{.Id}}' "$current" 2>/dev/null); then
    target_id=$(docker image inspect --format '{{.Id}}' "$target")
    if [[ "$current_id" != "$target_id" ]]; then
      docker tag "$current_id" "flyreq-image-studio-local-rollback:$(date -u +%Y%m%dT%H%M%SZ)-$RANDOM"
    fi
  fi
fi

# 等待健康检查成功后原子更新状态，失败时保留两次成功部署的镜像引用。
if [[ "$target" != "$current" ]]; then
  previous=$current
fi
pending=$(mktemp "$state_dir/images.XXXXXX")
trap 'rm -f -- "$pending"' EXIT
printf '%s %s\n' "$target" "$previous" > "$pending"

if ! "${compose[@]}" up -d --no-deps --no-build --pull never --wait --wait-timeout 90 "$service"; then
  echo 'Deployment did not pass the health check. Inspect the logs or run bash deploy-image.sh rollback.' >&2
  exit 1
fi
mv -f -- "$pending" "$state_file"
printf 'Healthy image: %s\n' "$target"
if [[ "$action" == deploy && "${AUTO_CLEANUP_IMAGES:-1}" == 1 ]]; then
  if ! cleanup_images --apply; then
    echo 'Warning: image cleanup did not finish. The application deployment is healthy.' >&2
  fi
fi
