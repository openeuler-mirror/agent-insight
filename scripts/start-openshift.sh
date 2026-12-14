#!/usr/bin/env bash
set -euo pipefail

namespace=${1:?Usage: bash scripts/start-openshift.sh NAMESPACE}
[[ "$namespace" =~ ^[a-z0-9][a-z0-9-]*$ ]] || { echo 'Invalid project name' >&2; exit 1; }
api=${AGENT_INSIGHT_API_IMAGE:?Set AGENT_INSIGHT_API_IMAGE to the published API image}
web=${AGENT_INSIGHT_WEB_IMAGE:?Set AGENT_INSIGHT_WEB_IMAGE to the published Web image}
db=${CLICKHOUSE_IMAGE:-clickhouse/clickhouse-server:26.8}
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cp -R "$repo/deploy/kubernetes/." "$work/"
overlay="$work/overlays/openshift"
config="$overlay/kustomization.yaml"
ocp=(oc -n "$namespace")
app=agent-insight-ocp

# The local builder tags single-platform images with an architecture suffix.
arch=
add_image() {
  local original=$1 ref=$2 image version field
  if [[ $ref =~ ^([a-z0-9._:/-]+)@(sha256:[0-9a-f]{64})$ ]]; then
    field=digest
  elif [[ $ref =~ ^([a-z0-9._:/-]+):([a-zA-Z0-9_.-]+)$ ]]; then
    field=newTag
  else
    printf 'Expected an image with an explicit tag or digest: %s\n' "$ref" >&2
    exit 1
  fi
  image=${BASH_REMATCH[1]}
  version=${BASH_REMATCH[2]}
  printf "  - name: %s\n    newName: '%s'\n    %s: '%s'\n" "$original" "$image" "$field" "$version" >> "$config"
  if [[ $version =~ -(amd64|arm64)$ ]]; then
    if [[ -n $arch && $arch != "${BASH_REMATCH[1]}" ]]; then
      echo 'Conflicting image architectures' >&2
      exit 1
    fi
    arch=${BASH_REMATCH[1]}
  fi
}
echo 'images:' >> "$config"
add_image agent-insight-api "$api"
add_image agent-insight-web "$web"
add_image clickhouse/clickhouse-server "$db"
secret="$app-secret"
existing=$("${ocp[@]}" get secret "$secret" --ignore-not-found -o name)
if [[ -z "$existing" ]]; then
  for v in "$app" agent-insight-clickhouse; do
    found=$("${ocp[@]}" get pvc "$v" --ignore-not-found -o name)
    [[ -z "$found" ]] || { echo "PVC $v exists but Secret $secret is missing. Restore the original Secret first." >&2; exit 1; }
  done
  token=$(openssl rand -hex 32)
  password=$(openssl rand -hex 24)
  key=$(openssl rand -base64 32)
  ckpassword=$(openssl rand -hex 24)
  [[ ${#key} == 44 && ${#token} == 64 && ${#password} == 48 && ${#ckpassword} == 48 ]] || exit 1
  {
    printf 'PLATFORM_BOOTSTRAP_TOKEN=%s\n' "$token"
    printf 'PLATFORM_LOCAL_ACCOUNT_PASSWORD=%s\n' "$password"
    printf 'PLATFORM_SETTINGS_ENCRYPTION_KEY=%s\n' "$key"
    printf 'CLICKHOUSE_USER=agent_insight\n'
    printf 'CLICKHOUSE_PASSWORD=%s\n' "$ckpassword"
  } | "${ocp[@]}" create secret generic "$secret" --from-env-file=/dev/stdin
else
  echo "Keeping existing Secret $secret"
fi

"${ocp[@]}" apply -f "$overlay/route.yaml"
host=$("${ocp[@]}" get route "$app" -o jsonpath='{.spec.host}')
[[ $host =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]+$ ]] || { echo 'No Route host assigned' >&2; exit 1; }
cat >> "$config" <<YAML
patches:
  - patch: |-
      apiVersion: apps/v1
      kind: Deployment
      metadata:
        name: $app
      spec:
        template:
          spec:
            containers:
              - name: api
                env:
                  - name: PLATFORM_PUBLIC_URL
                    value: https://$host
YAML
if [[ -n $arch ]]; then
  cat >> "$config" <<YAML
  - target:
      kind: Deployment
    patch: |-
      - op: add
        path: /spec/template/spec/nodeSelector/kubernetes.io~1arch
        value: $arch
YAML
fi

"${ocp[@]}" apply -k "$overlay" -l app.kubernetes.io/component=clickhouse
"${ocp[@]}" rollout status deployment/agent-insight-clickhouse --timeout=12m
"${ocp[@]}" apply -k "$overlay" -l 'app.kubernetes.io/component!=clickhouse'
"${ocp[@]}" rollout status "deployment/$app" --timeout=15m
printf 'https://%s/login\n' "$host"
