#!/usr/bin/env bash
set -euo pipefail

export GAUSSHOME=/acceptance-gauss
export LD_LIBRARY_PATH="${GAUSSHOME}/lib:${GAUSSHOME}/dependency"
export GAUSSLOG=/var/log/opengauss
data_dir=/gauss-data

# The enterprise image supplies the openEuler runtime. Lite also supports the
# LinuxKit kernel without NUMA topology on Apple Silicon.
if [ ! -x "${GAUSSHOME}/bin/gaussdb" ]; then
  printf '%s  %s\n' '089fbd9b6b42e464a4a160a5c25aefe4c960b39e6a5cbdb9d4ebbc776e662e66' /acceptance/opengauss-lite.tgz | sha256sum -c -
  archive_dir=$(mktemp -d)
  tar -xzf /acceptance/opengauss-lite.tgz -C "$archive_dir"
  mkdir -p "$GAUSSHOME"
  tar -xzf "$archive_dir"/*.bin -C "$GAUSSHOME"
  cp -a "$archive_dir/dependency" "$GAUSSHOME/"
fi
chown -R omm:omm "$GAUSSHOME"
install -d -o omm -g omm -m 700 "$GAUSSLOG"

if [ ! -s "$data_dir/PG_VERSION" ]; then
  chown omm:omm "$data_dir"
  gosu omm "$GAUSSHOME/bin/gs_initdb" -D "$data_dir" --nodename=observation \
    --auth=trust --encoding=UTF8 --locale=C -w 'AcceptanceAdmin9-'
  printf '%s\n' 'host all obs_test 0.0.0.0/0 md5' >> "$data_dir/pg_hba.conf"
  printf '%s\n' 'password_encryption_type = 0' >> "$data_dir/postgresql.conf"
fi

if [ ! -f "$data_dir/.acceptance-provisioned" ]; then
  temp_options="-h 127.0.0.1 -p 55432 -c logging_collector=off -c max_connections=30 -c shared_buffers=128MB -c bulk_write_ring_size=128MB -c max_process_memory=3GB"
  gosu omm "$GAUSSHOME/bin/gs_ctl" start -w -t 55 -D "$data_dir" -Z single_node -l "$GAUSSLOG/bootstrap.log" -o "$temp_options"
  gosu omm "$GAUSSHOME/bin/gsql" -p 55432 -d postgres -v ON_ERROR_STOP=1 \
    -c "CREATE ROLE obs_test LOGIN PASSWORD 'AcceptanceOnly9-'"
  gosu omm "$GAUSSHOME/bin/gsql" -p 55432 -d postgres -v ON_ERROR_STOP=1 \
    -c "CREATE DATABASE observation OWNER obs_test"
  gosu omm "$GAUSSHOME/bin/gsql" -p 55432 -d observation -v ON_ERROR_STOP=1 \
    -c "GRANT USAGE, CREATE ON SCHEMA public TO obs_test"
  gosu omm "$GAUSSHOME/bin/gs_ctl" stop -w -m fast -D "$data_dir"
  touch "$data_dir/.acceptance-provisioned"
fi

exec gosu omm "$GAUSSHOME/bin/gaussdb" --single_node -D "$data_dir" -h 0.0.0.0 -p 5432 \
  -c logging_collector=off -c max_connections=30 -c shared_buffers=128MB \
  -c bulk_write_ring_size=128MB -c max_process_memory=3GB
