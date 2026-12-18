#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
arch=${1:-}
case "$arch" in
  amd64) machine=x86_64; node_arch=x64; cli=x64-baseline
    node_sha=680d3f30b24a7ff24b98db5e96f294c0070f8f9078df658da1bce1b9c9873c88 ;;
  arm64) machine=aarch64; node_arch=arm64; cli=arm64
    node_sha=e660365729b434af422bcd2e8e14228637ecf24a1de2cd7c916ad48f2a0521e1 ;;
  *) echo 'Usage: package-offline.sh amd64|arm64 [--plan|OUTPUT_DIRECTORY]' >&2; exit 2 ;;
esac

tx=sqlite
ck=external
select_db() {
  case "$1" in
    true)
      if [[ $2 == clickhouse ]]; then
        ck=clickhouse
      elif [[ $tx == sqlite ]]; then
        tx=$2
      else
        echo 'PostgreSQL、MariaDB、openGauss 最多勾选一种' >&2
        exit 2
      fi ;;
    false) ;;
    *) echo "Invalid checkbox for $2" >&2; exit 2 ;;
  esac
}
select_db "${WITH_POSTGRESQL-true}" postgresql
select_db "${WITH_MARIADB-false}" mariadb
select_db "${WITH_OPENGAUSS-false}" opengauss
select_db "${WITH_CLICKHOUSE-true}" clickhouse
count=2
if [[ $tx != sqlite ]]; then count=$((count+1)); fi
if [[ $ck != external ]]; then count=$((count+1)); fi
echo "linux/$arch | transaction=$tx | analytics=$ck | images=$count"
[[ ${2:-} != --plan ]] || exit 0
out=${2:-out}
[[ $out == /* ]] || out="$PWD/$out"
[[ ! -e $out && ! -L $out ]] || { echo "Output directory exists" >&2; exit 1; }
[[ $(uname -s) == Linux && $(uname -m) == "$machine" ]] || { echo "Use a linux/$arch runner" >&2; exit 2; }
commit=$(git -C "$root" rev-parse HEAD)
git -C "$root" diff --quiet HEAD -- || { echo "Use a clean checkout" >&2; exit 2; }
echo "Source revision $commit"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
cd "$tmp"
mkdir source
git -C "$root" archive "$commit" | tar -xf - -C source
# The daemonless build must be reviewed when the regular image build changes.
echo 'bf883352678acf81eb92d2fc01d4742ebf1adce392dc5c4396dda092fc068be8  source/deploy/images/Dockerfile
04a83ce49d82c7ff381e40bbd2dae602dfcfa51a5799fae4a598cccdbb8c0115  source/.dockerignore' | sha256sum -c -
tool=source/deploy/images/offline_images.py
python3 "$tool" fetch "$arch" "$tx" "$ck"
mkdir python-runtime
tar -xf "$(cat python-layer)" -C python-runtime opt/harbor-python
python-runtime/opt/harbor-python/cpython-3.12.*-linux-*-gnu/bin/python3.12 -I -m venv collector-env
node=node-v22.21.1-linux-$node_arch
curl -qfsSL --proto '=https' --proto-redir '=https' --retry 3 --max-time 240 -o node.tar.xz "https://nodejs.org/dist/v22.21.1/$node.tar.xz"
echo "$node_sha  node.tar.xz" | sha256sum -c -
tar xf node.tar.xz
export PATH="$PWD/$node/bin:$PWD/collector-env/bin:$PATH"
node --version
python3 -I -c 'import tomllib,sys; print(sys.version)'

echo 'Building Web'
mkdir frontend
(cd source; tar -cf - --exclude='apps/web/public/sync_skills.ts' --exclude='apps/web/public/brand/README.md' \
  --exclude=apps/web/public/{file,globe,next,vercel,window}.svg --exclude='*/.env*' package.json apps/web packages) | tar -xf - -C frontend
(
  cd frontend
  npm --prefix apps/web ci --replace-registry-host=always --no-audit --no-fund --fetch-retries=3
  export AGENT_INSIGHT_WEB_STANDALONE=1 AGENT_INSIGHT_API_URL=http://127.0.0.1:4310 NEXT_TELEMETRY_DISABLED=1
  npm --prefix apps/web run build
  cd apps/web/.next/standalone/apps/web
  rm -rf node_modules/@img/sharp*linuxmusl-* node_modules/@img/sharp-wasm32
  find . -type f -name '*.map' -delete
)

echo 'Building API and collectors'
mkdir backend
(cd source; tar -cf - --exclude='extensions/optimization/skills/skill-optimizer/tests' \
  package.json package-lock.json LICENSE* apps/client apps/server/src deploy/collectors packages extensions example/coding-demo) | tar -xf - -C backend
(
  cd backend
  npm ci --omit=dev --replace-registry-host=always --no-audit --no-fund --fetch-retries=3
  rm -f node_modules/@opencode/cli/bin/opencode.exe
  ln "node_modules/@opencode/cli-linux-$cli/bin/opencode" node_modules/@opencode/cli/bin/opencode.exe
  rm -rf node_modules/@opencode/cli-* node_modules/@napi-rs/canvas-linux-*-musl
  node_modules/.bin/opencode --version
  find node_modules -type f \( -name '*.map' -o -name '*.d.ts' \) -delete
  export PIP_INDEX_URL=https://repo.huaweicloud.com/repository/pypi/simple PIP_DEFAULT_TIMEOUT=45
  node deploy/collectors/build-client-install.mjs "$PWD/../client-installers"
)

echo 'Assembling Linux images'
mkdir -p root-api/app root-web/app/apps/web/.next root-api/app/client-installers
(cd backend;tar cf - node_modules package.json LICENSE apps/server/src packages extensions/{diagnosis,evaluation,optimization} example/coding-demo) |tar xf - -C root-api/app
cp -a client-installers/. root-api/app/client-installers/
cp -a frontend/apps/web/.next/standalone/. root-web/app/
cp -a frontend/apps/web/public root-web/app/apps/web/
cp -a frontend/apps/web/.next/static root-web/app/apps/web/.next/
mkdir -p root-web/app/apps/web/.next/cache
chmod 770 root-web/app/apps/web/.next/cache
test -s root-api/app/client-installers/manifest.json
test -s root-api/app/apps/server/src/bootstrap/http.ts
test -s root-web/app/apps/web/server.js
for target in api web; do
  test -z "$(find "root-$target" -name .env -print -quit)"
  tar --owner=0 --group=0 --format=gnu -cf "$target.tar" -C "root-$target" app
done
tar --owner=1000 --group=0 --format=gnu -cf cache.tar -C root-web app/apps/web/.next/cache
python3 "$tool" assemble "$arch" "$tx" "$ck" "$commit"
test "$(wc -l < images.list)" -eq "$count"
name=agent-insight-${commit:0:12}-$arch-$tx-$ck
pack=$tmp/$name
mkdir "$pack"
src=$tmp/source
cp images.list "$pack/"
cp "$src"/{LICENSE,LICENSE-MIT-Historical,NOTICE,Third_Party_Open_Source_Software_Notice.txt} "$pack/"
cp -R "$src/licenses" "$pack/licenses"
cp "$src/scripts/deploy-offline.sh" "$pack/deploy.sh"
cp "$src/scripts/prepare-deployment-env.sh" "$pack/"
echo "$arch" > "$pack/architecture"
echo "$commit" > "$pack/source-commit"
awk -v tx="$tx" -v ck="$ck" '
  /^PLATFORM_(BOOTSTRAP_TOKEN|LOCAL_ACCOUNT|LOCAL_ACCOUNT_ADMIN|LOCAL_ACCOUNT_PASSWORD|SETTINGS_ENCRYPTION_KEY|PUBLIC_URL)=/ {print}
  /^(WEB_HOST|API_PUBLISH_HOST|API_PUBLISH_PORT|DB_PUBLISH_HOST|CLICKHOUSE_HTTP_PUBLISH_PORT|CLICKHOUSE_TCP_PUBLISH_PORT|POSTGRES_PUBLISH_PORT|TRANSACTIONAL_PUBLISH_PORT)=/ {print}
  END {
    print "WEB_PORT=auto"
    print "STORAGE_TRANSACTIONAL_ADAPTER="tx
    print "PLATFORM_ARTIFACT_DIRECTORY=/data/artifacts"
    print "PLATFORM_INSTALL_ARTIFACT_DIRECTORY=/app/client-installers"
    print "SQLITE_PATH=/data/platform.sqlite3"
    if(tx=="postgresql"){print "POSTGRESQL_URL=";print "POSTGRES_ADMIN_PASSWORD="}
    if(tx=="opengauss"||tx=="mariadb"){print toupper(tx)"_URL=";print "DB_ADMIN_PASSWORD=";print "DB_APP_PASSWORD="}
    print "CLICKHOUSE_URL="(ck=="clickhouse" ? "http://clickhouse:8123" : "")
    print "CLICKHOUSE_DATABASE=default"
    print "CLICKHOUSE_USER="
    print "CLICKHOUSE_PASSWORD="
  }' "$src/.env.example" > "$pack/env.template"
sed -e "s/@PACKAGE@/$name/g" -e "s/@TX@/$tx/g" -e "s/@CK@/$ck/g" -e "s/@SOURCE@/$commit/g" \
  "$src/deploy/images/offline-install.txt" > "$pack/INSTALL.txt"
gzip < images.tar -n -3 > "$pack/images.tar.gz"
(
  cd "$pack"
  find . -type f -print0 | sort -z > "$tmp/files"
  xargs -0 sha256sum < "$tmp/files" > SHA256SUMS
  xargs -0 md5sum < "$tmp/files" > MD5SUMS
)
mkdir -p "$out"
tar --owner=0 --group=0 --numeric-owner -cf "$out/$name.tar" "$name"
cp "$pack"/{INSTALL.txt,images.list,source-commit} "$out/"
cd "$out"
sha256sum "$name.tar" > SHA256SUMS
md5sum "$name.tar" > MD5SUMS
sha256sum -c SHA256SUMS
md5sum -c MD5SUMS
cat images.list SHA256SUMS
