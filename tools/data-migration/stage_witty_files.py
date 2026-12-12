"""Run on an SSH client that can reach both hosts. Stage only files listed in the offline snapshot."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import sqlite3
import stat
import subprocess
import sys
import tarfile
import tempfile


def inventory(db_path):
    with sqlite3.connect(Path(db_path).resolve(strict=True).as_uri() + '?mode=ro&immutable=1', uri=True) as db:
        return db.execute("""SELECT storagePath,sizeBytes,sha256 FROM BenchmarkArtifact UNION
                             SELECT storagePath,sizeBytes,sha256 FROM BenchmarkEvaluationArtifact ORDER BY 1""").fetchall()


def path_for(base, name):
    parts = name.split('/')
    if parts[0] not in ('harbor', 'benchmark-artifacts', 'benchmark-evaluation-artifacts') or any(
            p in ('', '.', '..') for p in parts):
        raise ValueError('Invalid legacy attachment path')
    p = (base / name).resolve()
    p.relative_to(base)
    return p


def checksum(file):
    h = hashlib.sha256()
    for block in iter(lambda: file.read(262144), b''):
        h.update(block)
    return 'sha256:' + h.hexdigest()


def pack(source):
    base = Path(source).resolve(strict=True)
    with tarfile.open(fileobj=sys.stdout.buffer, mode='w|') as archive:
        for name, size, digest in json.load(sys.stdin):
            p = path_for(base, name)
            try:
                with p.open('rb') as f:
                    info = os.fstat(f.fileno())
                    if not stat.S_ISREG(info.st_mode) or info.st_size != size or checksum(f) != digest:
                        continue
                    f.seek(0)
                    entry = tarfile.TarInfo(name)
                    entry.size = size
                    archive.addfile(entry, f)
            except FileNotFoundError:
                continue


def receive(snapshot, destination):
    base = Path(destination).resolve()
    base.mkdir(mode=0o700, parents=True, exist_ok=True)
    rows = inventory(snapshot)
    expected = {name: (size, digest) for name, size, digest in rows}
    if len(expected) != len(rows):
        raise ValueError('Conflicting source file references')
    seen = set()
    with tarfile.open(fileobj=sys.stdin.buffer, mode='r|') as archive:
        for entry in archive:
            name = entry.name
            if not entry.isreg() or name in seen or name not in expected or entry.size != expected[name][0]:
                raise ValueError('Unexpected archive entry')
            target = path_for(base, name)
            target.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
            with tempfile.NamedTemporaryFile(dir=target.parent) as tmp:
                reader = archive.extractfile(entry)
                for block in iter(lambda: reader.read(262144), b''):
                    tmp.write(block)
                tmp.flush()
                tmp.seek(0)
                if checksum(tmp) != expected[name][1]:
                    raise ValueError('Attachment digest differs from snapshot')
                try:
                    os.link(tmp.name, target)
                except FileExistsError:
                    with target.open('rb') as existing:
                        if checksum(existing) != expected[name][1]:
                            raise ValueError('Existing staged attachment conflicts')
            seen.add(name)
    print(json.dumps(dict(staged=len(seen), unavailable=len(expected)-len(seen))))


def remote(host, *args):
    if not re.fullmatch(r'[A-Za-z0-9_@][A-Za-z0-9.@_-]*', host):
        raise ValueError('Invalid SSH host')
    return ['ssh', '-T', host, shlex.join(['python3', '-c', Path(__file__).read_text(), *map(str, args)])]


if __name__ == '__main__':
    if sys.argv[1:2] == ['inventory']:
        print(json.dumps(inventory(sys.argv[2])))
    elif sys.argv[1:2] == ['pack']:
        pack(sys.argv[2])
    elif sys.argv[1:2] == ['receive']:
        receive(*sys.argv[2:])
    else:
        cli = argparse.ArgumentParser(description=__doc__)
        for opt in ('old-host','new-host','old-data','snapshot','destination'):
            cli.add_argument('--' + opt, required=True)
        args = cli.parse_args()
        refs = subprocess.check_output(remote(args.new_host, 'inventory', args.snapshot))
        with subprocess.Popen(remote(args.old_host, 'pack', args.old_data), stdin=subprocess.PIPE, stdout=subprocess.PIPE) as old:
            with subprocess.Popen(remote(args.new_host, 'receive', args.snapshot, args.destination), stdin=old.stdout) as new:
                old.stdout.close()
                try:
                    old.stdin.write(refs)
                finally:
                    old.stdin.close()
                if new.wait() or old.wait():
                    raise SystemExit('Attachment staging incomplete. It can be retried.')
