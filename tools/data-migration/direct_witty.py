"""Import a Witty snapshot using explicit database endpoints and a one-off migration worker."""
import argparse
from getpass import getpass
import json
import os
from pathlib import Path
import re
import subprocess
from urllib.parse import parse_qs, quote, unquote, urlsplit, urlunsplit

from online_witty import artifact_settings, migrate


def endpoint_url(service, address, login):
    endpoint = urlsplit(address)
    drivers = {'PostgreSQL': 'postgresql', 'openGauss': 'opengauss', 'MariaDB': 'mariadb'}
    driver = drivers.get(service)
    schemes = {'http', driver} if driver else {'http', 'https'}
    if driver == 'postgresql':
        schemes.add('postgres')
    if (endpoint.scheme not in schemes or not endpoint.hostname or endpoint.port == 0
            or endpoint.username is not None or endpoint.fragment):
        raise ValueError(f'{service} 地址应只包含协议、主机、端口及可选的库名和连接选项')
    if driver:
        overrides = {'host', 'hostaddr', 'port', 'dbname', 'database', 'user', 'password'}
        if overrides.intersection(parse_qs(endpoint.query, keep_blank_values=True)):
            raise ValueError(f'{service} 地址中的连接选项不能覆盖主机、端口、库名或凭据')
        path = endpoint.path if endpoint.path.strip('/') else '/agent_insight'
        endpoint = endpoint._replace(scheme=driver, path=path)
    username, separator, password = login.partition(':')
    if not username:
        raise ValueError(f'请输入 {service} 用户名')
    if not separator:
        password = getpass(f'{service} 密码：')
    authority = f'{quote(username, safe="")}:{quote(password, safe="")}@{endpoint.netloc}'
    return endpoint._replace(netloc=authority).geturl()


def target_urls(args):
    if args.postgresql:
        tx = endpoint_url('PostgreSQL', *args.postgresql)
    elif args.opengauss:
        tx = endpoint_url('openGauss', *args.opengauss)
    elif args.mariadb:
        tx = endpoint_url('MariaDB', *args.mariadb)
    elif args.sqlite:
        tx = 'sqlite://' + quote(str(args.sqlite.resolve()), safe='/')
    else:
        tx = args.transactional_url or os.getenv('WITTY_TRANSACTIONAL_URL') or getpass('事务库连接串（含用户名和密码）：')
    if args.clickhouse:
        ch = endpoint_url('ClickHouse', *args.clickhouse)
    elif (args.postgresql or args.opengauss or args.mariadb or args.sqlite) and not (args.clickhouse_url or os.getenv('WITTY_CLICKHOUSE_URL')):
        ch = endpoint_url('ClickHouse', input('ClickHouse HTTP(S) 地址：').strip(), input('ClickHouse 用户名：'))
    else:
        ch = args.clickhouse_url or os.getenv('WITTY_CLICKHOUSE_URL') or getpass('ClickHouse HTTP 连接串（含用户名和密码）：')
    return tx, ch


def database_settings(transactional, analytical):
    tx, ch = urlsplit(transactional), urlsplit(analytical)
    if ch.scheme not in ('http', 'https') or not ch.hostname or ch.fragment:
        raise ValueError('ClickHouse requires an HTTP(S) URL, optionally with /database')
    query = parse_qs(ch.query, strict_parsing=True)
    if set(query) - {'database'} or len(query.get('database', [])) > 1:
        raise ValueError('Unsupported ClickHouse URL option')
    path_db = unquote(ch.path.removeprefix('/'))
    db = query.get('database', [path_db or 'default'])[0]
    if not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', db) or path_db and path_db != db:
        raise ValueError('Invalid or conflicting ClickHouse database')
    origin = urlunsplit((ch.scheme, ch.netloc.rsplit('@', 1)[-1], '', '', ''))
    settings = dict(CLICKHOUSE_URL=origin, CLICKHOUSE_DATABASE=db, CLICKHOUSE_USER=unquote(ch.username or ''),
                    CLICKHOUSE_PASSWORD=unquote(ch.password or ''))
    if tx.scheme == 'sqlite':
        if tx.netloc or not tx.path.startswith('/') or tx.fragment or tx.query:
            raise ValueError('SQLite target requires sqlite:///absolute/path')
        settings['SQLITE_PATH'] = str(Path(unquote(tx.path)).resolve())
    else:
        keys = {'postgres': 'POSTGRESQL_URL', 'postgresql': 'POSTGRESQL_URL', 'opengauss': 'OPENGAUSS_URL',
                'mariadb': 'MARIADB_URL'}
        if tx.scheme not in keys or not tx.hostname or not tx.path.strip('/') or tx.fragment:
            raise ValueError('Provide a PostgreSQL, openGauss, MariaDB or SQLite target URL with its database name')
        settings[keys[tx.scheme]] = transactional if tx.scheme != 'opengauss' else tx._replace(scheme='postgresql').geturl()
    for key in ('POSTGRESQL_URL', 'OPENGAUSS_URL', 'MARIADB_URL', 'STORAGE_TRANSACTIONAL_ADAPTER',
                'STORAGE_ANALYTICAL_ADAPTER', 'STORAGE_CACHE_ADAPTER'):
        settings.setdefault(key, '')
    return settings


def image_name(repo):
    explicit = os.getenv('WITTY_WORKER_IMAGE')
    if explicit:
        return explicit
    # Only reuse the image tag. No database or account settings come from a deployment.
    config = repo / '.env'
    if config.is_file():
        for line in config.read_text().splitlines():
            if line.startswith('AGENT_INSIGHT_API_IMAGE=') and line.partition('=')[2].strip():
                return line.partition('=')[2].strip().strip('"').strip("'")
    return 'agent-insight-api:local'


def connection(args, settings):
    settings = {**settings, **artifact_settings(os.environ)}
    tools = Path(__file__).resolve().parent
    data = args.target_data_dir.resolve()
    if not data.exists():
        data.mkdir(mode=0o750, parents=True)
        if os.getuid() == 0:
            os.chown(data, 1000, 1000)
    mounts = [(data, '/data', 'rw'), (tools, '/app/tools/data-migration', 'ro')]
    if args.artifact_dir:
        mounts.append((args.artifact_dir.resolve(strict=True), '/witty-artifacts', 'ro'))
    if 'SQLITE_PATH' in settings:
        dest = Path(settings['SQLITE_PATH'])
        if dest == args.source or dest.exists() and os.path.samefile(dest, args.source):
            raise ValueError('Source and destination SQLite databases must differ')
        if dest.parent != data:
            mounts.append((dest.parent.resolve(strict=True), '/witty-sqlite', 'rw'))
        settings['SQLITE_PATH'] = ('/data/' if dest.parent == data else '/witty-sqlite/') + dest.name
    settings.update(WITTY_DIRECT='1', PLATFORM_ARTIFACT_DIRECTORY='/data/artifacts',
                    WITTY_DEPLOYMENT=json.dumps(dict(mode='direct', dataMount=str(data),
                        sharedMounts=[mount for _,mount,access in mounts if access == 'rw'])))
    env = os.environ.copy()
    env.pop('WITTY_EXPECT_TARGET', None)
    env.update(settings)
    # The one-off image supplies Node and storage drivers. It does not start an API or Web server.
    command = ['docker','run','--pull=never','--rm','-i','--network',args.network,'-w','/app']
    for path, mount, access in mounts:
        if ':' in str(path):
            raise ValueError('Bind mount path contains a colon')
        command += ['-v', f'{path}:{mount}:{access}']
    for key in (*settings, 'WITTY_EXPECT_TARGET'):
        command += ['-e', key]
    command += [args.worker_image or image_name(tools.parent.parent), 'node','--import','tsx','tools/data-migration/import-records.ts']
    return command, env, data


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', required=True, type=Path)
    tx_group = parser.add_mutually_exclusive_group()
    tx_group.add_argument('--postgresql', nargs=2, metavar=('ADDRESS', 'USER[:PASSWORD]'),
                          help='PostgreSQL endpoint and login; prompts for an omitted password. Default database: agent_insight')
    tx_group.add_argument('--opengauss', nargs=2, metavar=('ADDRESS', 'USER[:PASSWORD]'))
    tx_group.add_argument('--mariadb', nargs=2, metavar=('ADDRESS', 'USER[:PASSWORD]'))
    tx_group.add_argument('--sqlite', type=Path, metavar='TARGET_FILE')
    tx_group.add_argument('--transactional-url', help='Alternatively set WITTY_TRANSACTIONAL_URL or enter at the prompt')
    ch_group = parser.add_mutually_exclusive_group()
    ch_group.add_argument('--clickhouse', nargs=2, metavar=('ADDRESS', 'USER[:PASSWORD]'),
                          help='ClickHouse HTTP(S) endpoint and login; prompts for an omitted password. Default database: default')
    ch_group.add_argument('--clickhouse-url', help='Alternatively set WITTY_CLICKHOUSE_URL or enter at the prompt')
    parser.add_argument('--target-data-dir', type=Path, default=Path('/data/agent-insight/container-database/platform'))
    parser.add_argument('--artifact-dir', type=Path)
    parser.add_argument('--system-dataset-owner', help='Optionally restrict system question sets to this enabled administrator; other data is independent')
    parser.add_argument('--network', default='host', help='Docker network used to reach the given endpoints (default: Linux host)')
    parser.add_argument('--worker-image')
    parser.add_argument('--report-parent', type=Path)
    group = parser.add_mutually_exclusive_group()
    group.add_argument('--sample', type=int)
    group.add_argument('--verify-report', type=Path)
    args = parser.parse_args()
    if args.sample is not None and args.sample < 1:
        parser.error('--sample must be positive')
    args.all_supported = args.sample is None and args.verify_report is None
    try:
        args.source = args.source.resolve(strict=True)
        staged = args.source.parent / 'witty-artifacts'
        if args.artifact_dir is None and staged.is_dir():
            args.artifact_dir = staged
        tx, ch = target_urls(args)
        settings = database_settings(tx, ch)
        t = urlsplit(tx)
        print('事务库', t.scheme, t.hostname or '', t.port or '', unquote(t.path),
              '| ClickHouse', settings['CLICKHOUSE_URL'], settings['CLICKHOUSE_DATABASE'], flush=True)
        raise SystemExit(migrate(args, connection(args, settings)))
    except EOFError:
        parser.exit(1, '缺少交互输入，请提供目标数据库的地址和凭据。\n')
    except subprocess.CalledProcessError as exc:
        parser.exit(1, f'迁移进程退出（{exc.returncode}）。请查看上方错误信息。\n')
    except (ValueError, OSError, RuntimeError, subprocess.SubprocessError) as exc:
        parser.exit(1, str(exc) + '\n')
