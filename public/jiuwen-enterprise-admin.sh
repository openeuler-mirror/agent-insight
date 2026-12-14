#!/usr/bin/env bash
# Copyright (c) 2026 Huawei Technologies Co., Ltd.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
platform=${1:?Supply the Insight URL}
shift
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
headers=()
if [[ -n ${INSIGHT_API_KEY:-} ]]; then
  headers=(-H "x-witty-api-key: $INSIGHT_API_KEY")
fi
curl -fsS "${headers[@]}" "${platform%/}/api/ingest/setup/bundle?name=jiuwen-admin" -o "$work/admin.tgz"
tar -xzf "$work/admin.tgz" -C "$work"
python3 "$work/scripts/install-jiuwen-enterprise.py" "$@"
