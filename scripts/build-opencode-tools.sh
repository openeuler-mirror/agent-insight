#!/usr/bin/env bash
# Copyright (c) 2026 Huawei Technologies Co., Ltd.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../services/harbor/opencode-tools"
mkdir -p bin
staging="$(mktemp -d bin/.build.XXXXXX)"
trap 'rm -rf "$staging"' EXIT
for arch in amd64 arm64; do
  CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -mod=readonly -trimpath -ldflags="-s -w" -o "$staging/linux-$arch" .
done
{
  printf 'Go standard library\n\n'
  cat "$(go env GOROOT)/LICENSE"
  for module in github.com/dlclark/regexp2 github.com/pmezard/go-difflib; do
    printf '\n%s\n\n' "$(go list -m -f '{{.Path}} {{.Version}}' "$module")"
    cat "$(go list -m -f '{{.Dir}}' "$module")/LICENSE"
  done
} > "$staging/THIRD-PARTY-LICENSES.txt"
mv "$staging"/linux-* "$staging/THIRD-PARTY-LICENSES.txt" bin/
