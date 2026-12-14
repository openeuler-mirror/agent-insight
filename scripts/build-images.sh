#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo 'Usage: bash scripts/build-images.sh amd64|arm64|all [--version TAG] [--output NEW_DIRECTORY | --load-only]'
}

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
target_arch=${1:-}
case "$target_arch" in
  amd64|arm64) architectures=("$1") ;;
  all) architectures=(amd64 arm64) ;;
  -h|--help) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac
shift

version=
output=
load_only=false
while (( $# )); do
  if [[ "$1" == --load-only ]]; then
    load_only=true
    shift
    continue
  fi
  if [[ -z ${2:-} || $2 == --* ]]; then
    usage >&2
    exit 2
  fi
  case "$1" in
    --version) version=$2 ;;
    --output) output=$2 ;;
    *) usage >&2; exit 2 ;;
  esac
  shift 2
done

revision=$(git -C "$repo" rev-parse HEAD 2>/dev/null || echo local)
if [[ $revision != local ]] && ! git -C "$repo" diff --quiet HEAD --; then
  revision="$revision-dirty"
fi
if [[ -z $version ]]; then
  version=$(git -C "$repo" rev-parse --short=12 HEAD 2>/dev/null || echo local)
  if [[ $revision == *-dirty ]]; then version="$version-dirty"; fi
fi
if [[ ! $version =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,121}$ ]]; then
  echo 'Invalid image version (maximum 122 characters).' >&2
  exit 2
fi

if [[ $load_only == true && -n $output ]]; then usage >&2; exit 2; fi
if [[ $load_only == false ]]; then
  output=${output:-dist/images-$version-$target_arch-$(date -u +%Y%m%dT%H%M%SZ)}
  if ! command -v gzip >/dev/null; then
    echo 'Export requires gzip.' >&2
    exit 1
  fi
  output=${output%/}
  if [[ -z $output ]]; then usage >&2; exit 2; fi
  if [[ -e $output || -L $output ]]; then
    echo "Output already exists: $output" >&2
    exit 2
  fi
  mkdir -p -- "$(dirname -- "$output")"
  staging=$(mktemp -d "$output.tmp.XXXXXXXX")
  trap 'rm -rf -- "$staging"' EXIT
  if ! command -v md5sum >/dev/null && ! command -v md5 >/dev/null; then
    echo 'Export requires md5sum or md5.' >&2
    exit 1
  fi
fi

build_image() {
  local arch=$1 target=$2 image=$3 started=$SECONDS metadata platform bytes base user
  docker buildx build --platform "linux/$arch" --load \
    --label "org.opencontainers.image.revision=$revision" \
    --label "org.opencontainers.image.source=https://gitcode.com/openeuler/agent-insight" \
    --file "$repo/deploy/images/Dockerfile" --target "$target" --tag "$image" "$repo"
  metadata=$(docker image inspect --format '{{.Os}}/{{.Architecture}} {{.Size}} {{index .Config.Labels "name"}} {{.Config.User}}' "$image")
  read -r platform bytes base user <<< "$metadata"
  if [[ $platform != "linux/$arch" ]]; then
    echo "Expected linux/$arch for $image, found $platform" >&2
    exit 1
  fi
  if [[ $base != ubi9/* || $user != 1000:0 ]]; then
    printf 'Expected UBI9 and UID 1000/GID 0 for %s, found %s and %s\n' "$image" "$base" "$user" >&2
    exit 1
  fi
  printf '%s  %s  %d MiB  %ds\n' "$image" "$platform" "$((bytes / 1048576))" "$((SECONDS - started))"
}

for arch in "${architectures[@]}"; do
  api="agent-insight-api:$version-$arch"
  web="agent-insight-web:$version-$arch"
  build_image "$arch" api "$api"
  build_image "$arch" web "$web"
  if [[ -n $output ]]; then
    file="agent-insight-$version-$arch.tar.gz"
    docker save "$api" "$web" | gzip -n -6 > "$staging/$file"
    if command -v md5sum >/dev/null; then
      (cd "$staging" && md5sum "$file") >> "$staging/MD5SUMS"
    else
      digest=$(md5 -q "$staging/$file")
      printf '%s  %s\n' "$digest" "$file" >> "$staging/MD5SUMS"
    fi
  fi
  printf 'AGENT_INSIGHT_API_IMAGE=%s AGENT_INSIGHT_WEB_IMAGE=%s bash scripts/start-image.sh\n' "$api" "$web"
done

if [[ -n $output ]]; then
  mv -- "$staging" "$output"
  trap - EXIT
  echo "Exported images and MD5SUMS to $output"
fi
