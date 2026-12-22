#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
umask 077
prefix=agent-insight-offline
arch=$(cat architecture)
image_tag(){ awk -v p="$1:" 'index($2,p)==1 { print $2;exit }' images.list; }
tx=$(awk -F= '$1=="STORAGE_TRANSACTIONAL_ADAPTER"{print $2}' env.template)
db=$prefix-$tx
dbdata=$prefix-$tx-data
pg_image=$(image_tag postgres)
maria_image=$(image_tag mariadb)
gauss_image=$(image_tag opengauss/opengauss-server)
label=io.agent-insight.offline
ck=$prefix-clickhouse
api=$prefix-api
web=$prefix-web
net=$prefix-net
data=$prefix-data
store=$prefix-clickhouse-data
api_image=$(image_tag agent-insight-api)
web_image=$(image_tag agent-insight-web)
verifier_image=$(image_tag agent-insight-verifier)
ck_image=$(image_tag clickhouse/clickhouse-server)
common=(--pull=never --platform linux/$arch --label "$label=$prefix")
service=("--restart=unless-stopped" --log-driver json-file --log-opt max-size=20m --log-opt max-file=3 --health-interval=5s --health-timeout=4s --health-retries=36)
die(){ echo "错误 $*" >&2; exit 1; }
value(){ awk -v k="$1" 'index($0,k"=")==1 { print substr($0,length(k)+2); exit }' .env; }
exists(){ docker "$1" inspect "$2" >/dev/null 2>&1; }
guard(){
  local kind=$1 n=$2 field=Labels
  if exists "$kind" "$n"; then
    if [[ $kind == container ]]; then field=Config.Labels; fi
    [[ $(docker "$kind" inspect -f "{{index .$field \"$label\"}}" "$n") == "$prefix" ]] || die "同名 $n 不属于此部署，已停止操作。"
  fi
}
verify(){
  sha256sum -c SHA256SUMS
}
matches_image(){
  local tag=$1 digest=$2 manifest=$3 actual
  actual=$(docker image inspect -f '{{.Os}}/{{.Architecture}} {{.Id}}' "$tag" 2>/dev/null) || return 1
  [[ $actual == "linux/$arch $digest" || $actual == "linux/$arch $manifest" ]]
}
images(){
  local digest tag manifest
  [[ -n $api_image && -n $web_image ]] || die '缺少 API 或 Web 镜像'
  while read -r digest tag manifest; do
    if [[ $tag == "$verifier_image" && ${1:-} == start ]] && ! matches_image "$tag" "$digest" "$manifest"; then
      echo "评分镜像缺失或与离线包不匹配。请重新导入离线镜像后再评分。" >&2
      # Never run an unrelated image that has taken the release tag.
      verifier_image=$digest
      continue
    fi
    matches_image "$tag" "$digest" "$manifest" || die "$tag 不匹配，请运行 bash deploy.sh install"
  done < images.list
}
check(){
  docker version --format 'Docker {{.Server.Version}} {{.Server.Os}}/{{.Server.Arch}} {{range .Server.Components}}{{.Name}}={{.Version}} {{end}}'
  case "$arch:$(uname -m)" in amd64:x86_64|arm64:aarch64) ;; *) die "架构不匹配，需要 linux/$arch" ;; esac
  images
  if [[ -n $pg_image ]]; then docker run "${common[@]}" --rm --network none "$pg_image" postgres --version; fi
  docker run "${common[@]}" --rm --network none "$api_image" node -e "new (require('node:sqlite').DatabaseSync)(':memory:'); new (require('node:worker_threads').Worker)('0',{eval:true}); console.log(process.arch,'SQLite OK')"
  if [[ -n $ck_image ]]; then docker run "${common[@]}" --rm --network none --entrypoint clickhouse "$ck_image" local --path /tmp/check -q 'SELECT version(),timezone(),1'; fi
}
validate_port(){
  [[ $1 =~ ^[1-9][0-9]{0,4}$ && $1 -le 65535 ]] || die "端口无效 $1"
}
record_port(){
  local tmp
  tmp=$(mktemp .env.XXXXXX)
  awk -v port="$port" '/^WEB_PORT=/{print "WEB_PORT="port;next}{print}' .env > "$tmp"
  mv "$tmp" .env
}
prepare(){
  local n
  for n in "$web" "$api" "$ck" "$db"; do guard container "$n"; done
  guard network "$net"
  for n in "$data" "$store" "$dbdata"; do
    guard volume "$n"
    if exists volume "$n" && [[ ! -s .env ]]; then die "发现历史数据卷，请先恢复对应的 .env"; fi
  done
  if [[ -e .env && -z $(value PLATFORM_SETTINGS_ENCRYPTION_KEY) ]]; then
    die ".env 缺少 PLATFORM_SETTINGS_ENCRYPTION_KEY"
  fi
  unset PLATFORM_SETTINGS_ENCRYPTION_KEY
  bash prepare-deployment-env.sh .env image env.template
  chmod 600 .env
  for n in PLATFORM_LOCAL_ACCOUNT_PASSWORD PLATFORM_SETTINGS_ENCRYPTION_KEY PLATFORM_BOOTSTRAP_TOKEN CLICKHOUSE_DATABASE WEB_HOST WEB_PORT; do
    [[ -n $(value "$n") ]] || die ".env 缺少 $n"
  done
}
load_config(){
  local n url
  port=$(value WEB_PORT)
  host=$(value WEB_HOST)
  apihost=$(value API_PUBLISH_HOST)
  dbhost=$(value DB_PUBLISH_HOST)
  ap=$(value API_PUBLISH_PORT)
  pp=$(value POSTGRES_PUBLISH_PORT)
  if [[ $tx != postgresql ]]; then pp=$(value TRANSACTIONAL_PUBLISH_PORT); fi
  ch=$(value CLICKHOUSE_HTTP_PUBLISH_PORT)
  ct=$(value CLICKHOUSE_TCP_PUBLISH_PORT)
  builtin_db=0
  builtin_ck=0
  [[ -n $(value CLICKHOUSE_URL) ]] || die '本包未选择 ClickHouse，请先在 .env 配置外部 CLICKHOUSE_URL、CLICKHOUSE_DATABASE、CLICKHOUSE_USER 和 CLICKHOUSE_PASSWORD'
  url=$(value POSTGRESQL_URL)
  case "$(value STORAGE_TRANSACTIONAL_ADAPTER)" in
    postgresql)
      [[ $url == postgresql://* || $url == postgres://* ]] || die '请配置 POSTGRESQL_URL'
      if [[ $url == *@postgresql:5432/agent_insight ]]; then
        [[ $url =~ ^postgresql://agent_insight:([0-9a-f]{48})@postgresql:5432/agent_insight$ ]] || die '内置 PostgreSQL 连接串有误，请恢复 .env'
        [[ -n $pg_image ]] || die '此包未选择 PostgreSQL 镜像'
        pgpass=${BASH_REMATCH[1]}
        [[ $(value POSTGRES_ADMIN_PASSWORD) =~ ^[0-9a-f]{48}$ ]] || die '缺失 PostgreSQL 管理密码'
        builtin_db=1
      fi ;;
    mariadb|opengauss)
      [[ $tx == "$(value STORAGE_TRANSACTIONAL_ADAPTER)" ]] || die '事务数据库类型与包不匹配'
      if [[ $tx == mariadb ]]; then url=$(value MARIADB_URL); else url=$(value OPENGAUSS_URL); fi
      [[ -n $url ]] || die '请配置数据库连接'
      if [[ $url == *"@$tx:"* ]]; then
        builtin_db=1
        [[ -n $(value DB_APP_PASSWORD) && -n $(value DB_ADMIN_PASSWORD) ]] || die '内置数据库需要初始密码'
      fi ;;
    sqlite) [[ -z $url && -z $(value MARIADB_URL) && -z $(value OPENGAUSS_URL) ]] || die '选择 SQLite 时需清空 POSTGRESQL_URL' ;;
    *) die '事务数据库类型有误' ;;
  esac
  if [[ $(value CLICKHOUSE_URL) == http://clickhouse:8123 ]]; then
    [[ -n $ck_image ]] || die '此包不含 ClickHouse，请配置外部地址'
    builtin_ck=1
    [[ -n $(value CLICKHOUSE_USER) && -n $(value CLICKHOUSE_PASSWORD) ]] || die '内置 ClickHouse 凭据不能为空'
  fi
  [[ $builtin_db == 1 || -z $pp ]] || die '外置事务库或 SQLite 请清空事务库映射端口'
  [[ $builtin_ck == 1 || ( -z $ch && -z $ct ) ]] || die '外置 ClickHouse 请清空两个 ClickHouse 映射端口'
  [[ -n $apihost && -n $dbhost ]] || die '请检查 API_PUBLISH_HOST 和 DB_PUBLISH_HOST'
  local used=' '
  for n in "$ap" "$pp" "$ch" "$ct" "$port"; do
    [[ -n $n ]] || continue
    if [[ $n == auto && $port == auto ]]; then continue; fi
    validate_port "$n"
    [[ $used != *" $n "* ]] || die "端口 $n 重复，请分别配置"
    used+="$n "
  done
  if [[ $port == auto && -n $(value PLATFORM_PUBLIC_URL) ]]; then die '使用固定 PLATFORM_PUBLIC_URL 时请明确指定 WEB_PORT'; fi
  vols=("$data")
  if [[ $builtin_db == 1 ]]; then vols+=("$dbdata"); fi
  if [[ $builtin_ck == 1 ]]; then vols+=("$store"); fi
  if exists volume "$data"; then
    for n in "${vols[@]}"; do exists volume "$n" || die "缺少数据卷 $n，请检查备份"; done
  fi
}
probe(){
  local ip=$1 p=$2 owner=$3
  if exists container "$owner" && docker port "$owner" 2>/dev/null | awk '{print $NF}' | grep -Fxq "$ip:$p"; then return 0; fi
  docker run "${common[@]}" --rm -p "$ip:$p:5432" --entrypoint /bin/true "$web_image" >/dev/null
}
ports(){
  local n err
  for n in "$ap" "$pp" "$ch" "$ct"; do
    [[ -z $n ]] || validate_port "$n"
  done
  if [[ -n $ap ]]; then probe "$apihost" "$ap" "$api" || die "后端端口 $ap 无法绑定，请修改 API_PUBLISH_PORT"; fi
  if [[ -n $pp ]]; then probe "$dbhost" "$pp" "$db" || die "事务数据库端口 $pp 无法绑定，请检查端口配置"; fi
  if [[ -n $ch ]]; then probe "$dbhost" "$ch" "$ck" || die "ClickHouse HTTP 端口 $ch 无法绑定"; fi
  if [[ -n $ct ]]; then probe "$dbhost" "$ct" "$ck" || die "ClickHouse TCP 端口 $ct 无法绑定"; fi
  if [[ $port == auto ]]; then
    for ((n=4311;n<=4330;n++)); do
      [[ " $ap $pp $ch $ct " != *" $n "* ]] || continue
      if err=$(probe "$host" "$n" "$api" 2>&1); then
        port=$n
        record_port
        echo "Web 端口已写入 .env，WEB_PORT=$port"
        return
      fi
      case "$err" in
        *already*allocated*|*address*already*in*use*) echo "Web 端口 $n 已被占用，尝试下一个端口" ;;
        *) die "$err" ;;
      esac
    done
    die '4311 到 4330 无可用端口，请设置 WEB_PORT'
  fi
  probe "$host" "$port" "$api" || die "端口 $port 无法绑定，请修改 WEB_PORT"
}
wait_ready(){
  local n=$1 st i
  for ((i=0;i<140;i++)); do
    st=$(docker inspect -f '{{.State.Status}} {{.State.Health.Status}}' "$n")
    case "$st" in
      "running healthy") echo "$n OK"; return ;;
      *unhealthy*|exited*|dead*) break ;;
    esac
    sleep 2
  done
  die "$n 未就绪，可运行 docker logs --tail 60 $n 查看日志"
}
stop(){
  local n
  for n in "$web" "$api" "$ck" "$db"; do guard container "$n"; done
  for n in "$web" "$api" "$ck" "$db"; do
    if exists container "$n"; then docker stop -t 45 "$n" >/dev/null; docker rm "$n" >/dev/null; fi
  done
}
launch(){
  local n=$1
  shift
  if exists container "$n"; then
    if [[ $(docker inspect -f '{{.State.Running}}' "$n") != true ]]; then docker start "$n" >/dev/null; fi
  else
    docker run -d "${common[@]}" "${service[@]}" --name "$n" "$@" >/dev/null
  fi
  wait_ready "$n"
}
start(){
  local n
  images start
  prepare
  load_config
  local apiargs=(-e API_PORT=4310 -e EVALUATION_HARBOR_VERIFIER_PULL_POLICY=never) verifier_args
  if [[ -z $(value EVALUATION_HARBOR_STORE) ]]; then apiargs+=(-e EVALUATION_HARBOR_STORE=/data/harbor); fi
  if [[ -z $(value EVALUATION_HARBOR_IMPORTS) ]]; then apiargs+=(-e EVALUATION_HARBOR_IMPORTS=/app/offline-datasets.json); fi
  if [[ -n $verifier_image ]]; then
    source ./prepare-verifier-docker.sh
    prepare_verifier_docker "$api_image" "$verifier_image"
    apiargs+=("${verifier_args[@]}")
  else
    echo '本包未包含 Harbor 评测沙箱，服务端沙箱评分不可用。'
  fi
  ports
  if [[ $1 == restart ]]; then stop; fi
  if ! exists network "$net"; then docker network create --label "$label=$prefix" "$net" >/dev/null; fi
  for n in "${vols[@]}"; do
    if ! exists volume "$n"; then docker volume create --label "$label=$prefix" "$n" >/dev/null; fi
  done
  local pgmaps=() ckmaps=()
  apiargs+=(-p "$host:$port:4311")
  local dbport=5432
  if [[ $tx == mariadb ]]; then dbport=3306; fi
  if [[ -n $pp ]]; then pgmaps+=(-p "$dbhost:$pp:$dbport"); fi
  if [[ -n $ch ]]; then ckmaps+=(-p "$dbhost:$ch:8123"); fi
  if [[ -n $ct ]]; then ckmaps+=(-p "$dbhost:$ct:9000"); fi
  if [[ -n $ap ]]; then apiargs+=(-p "$apihost:$ap:4310" -e API_HOST=0.0.0.0); else apiargs+=(-e API_HOST=127.0.0.1); fi
  if [[ $builtin_db == 1 && $tx == mariadb ]]; then
    export MARIADB_ROOT_PASSWORD=$(value DB_ADMIN_PASSWORD) MARIADB_PASSWORD=$(value DB_APP_PASSWORD)
    launch "$db" --network "$net" --network-alias mariadb -v "$dbdata:/var/lib/mysql" \
      "${pgmaps[@]}" -e MARIADB_USER=agent_insight -e MARIADB_DATABASE=agent_insight -e MARIADB_ROOT_PASSWORD -e MARIADB_PASSWORD \
      --health-cmd 'healthcheck.sh --connect --innodb_initialized' "$maria_image"
    unset MARIADB_ROOT_PASSWORD MARIADB_PASSWORD
  elif [[ $builtin_db == 1 && $tx == opengauss ]]; then
    export GS_PASSWORD=$(value DB_ADMIN_PASSWORD) GS_USER_PASSWORD=$(value DB_APP_PASSWORD)
    launch "$db" --network "$net" --network-alias opengauss --shm-size=1g -v "$dbdata:/var/lib/opengauss" \
      "${pgmaps[@]}" -e GS_DB=agent_insight -e GS_USERNAME=agent_insight -e GS_PASSWORD -e GS_USER_PASSWORD \
      --health-cmd "grep -qx gaussdb /proc/1/comm && su - omm -c 'gsql -d agent_insight -c \"select 1\"'" "$gauss_image"
    unset GS_PASSWORD GS_USER_PASSWORD
    # The image's init script grants SYSADMIN to GS_USERNAME.
    docker exec -i "$db" su - omm -c 'gsql -d agent_insight -v ON_ERROR_STOP=1' <<'SQL'
ALTER USER agent_insight NOSYSADMIN;
GRANT CONNECT ON DATABASE agent_insight TO agent_insight;
GRANT USAGE, CREATE ON SCHEMA public TO agent_insight;
SQL
  elif [[ $builtin_db == 1 ]]; then
    export POSTGRES_PASSWORD=$(value POSTGRES_ADMIN_PASSWORD)
    launch "$db" --network "$net" --network-alias postgresql -v "$dbdata:/var/lib/postgresql/data" \
      "${pgmaps[@]}" -e POSTGRES_DB=agent_insight -e POSTGRES_PASSWORD \
      --health-cmd 'pg_isready -h 127.0.0.1 -U postgres -d agent_insight' "$pg_image"
    unset POSTGRES_PASSWORD
    if [[ $(docker exec "$db" psql -X -U postgres -d agent_insight -Atc "SELECT count(*) FROM pg_roles WHERE rolname='agent_insight'") == 0 ]]; then
      docker exec -i "$db" psql -X -v ON_ERROR_STOP=1 -U postgres -d agent_insight <<SQL
BEGIN;
CREATE ROLE agent_insight LOGIN PASSWORD '$pgpass';
GRANT CONNECT ON DATABASE agent_insight TO agent_insight;
GRANT USAGE, CREATE ON SCHEMA public TO agent_insight;
COMMIT;
SQL
    fi
  fi
  if [[ $builtin_ck == 1 ]]; then
    export CLICKHOUSE_USER=$(value CLICKHOUSE_USER) CLICKHOUSE_PASSWORD=$(value CLICKHOUSE_PASSWORD) CLICKHOUSE_DB=$(value CLICKHOUSE_DATABASE)
    launch "$ck" --network "$net" --network-alias clickhouse -v "$store:/var/lib/clickhouse" \
      "${ckmaps[@]}" -e CLICKHOUSE_DB -e CLICKHOUSE_USER -e CLICKHOUSE_PASSWORD \
      --health-cmd 'wget -q --spider http://clickhouse:8123/ping' "$ck_image"
  fi
  local args=(--network "$net" --env-file .env -e POSTGRES_ADMIN_PASSWORD= -e DB_ADMIN_PASSWORD= -e DB_APP_PASSWORD= -v "$data:/data")
  if ! exists container "$api"; then
    docker run "${common[@]}" --rm "${args[@]}" "$api_image" node --import tsx apps/server/src/bootstrap/migrate-observation.ts
  fi
  launch "$api" "${args[@]}" "${apiargs[@]}" \
    --health-cmd "node -e \"fetch('http://127.0.0.1:4310/ready').then(r=>process.exit(r.ok?0:1))\"" "$api_image"
  launch "$web" --network "container:$api" \
    --health-cmd "node -e \"fetch('http://127.0.0.1:4311/login').then(r=>process.exit(r.ok?0:1))\"" "$web_image"
  echo "服务就绪。Web 映射如下，初始管理员见当前目录 .env"
  docker port "$api" 4311/tcp
}
case "${1:-help}" in
  init) prepare ;;
  install) verify; docker load -i images.tar.gz; check; start start ;;
  check)
    check
    if [[ -n $verifier_image ]]; then
      source ./prepare-verifier-docker.sh
      prepare_verifier_docker "$api_image" "$verifier_image" check
    fi ;;
  start|restart) start "$1" ;;
  stop) stop ;;
  status) docker ps -a --filter "label=$label=$prefix" --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}' ;;
  logs) case "${2:-api}" in api|web|postgresql|mariadb|opengauss|clickhouse) docker logs --tail 100 "$prefix-${2:-api}" ;; *) die "选择 api、web、事务数据库或 clickhouse" ;; esac ;;
  *) echo "bash deploy.sh init|install|check|start|restart|stop|status|logs [api|web|postgresql|mariadb|opengauss|clickhouse]"; exit 2 ;;
esac
