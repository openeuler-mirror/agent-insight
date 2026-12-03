import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const output = process.argv[2];
if (!output) throw new Error('Pass the collector asset output directory.');

const source = fileURLToPath(new URL('../../extensions/observation/agent-runtimes/autogen/', import.meta.url));
execFileSync(process.env.AGENT_INSIGHT_AUTOGEN_BUILD_PYTHON || 'python3', ['-I', '-c', `
import json
from email.parser import BytesParser
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import tomllib
from zipfile import ZipFile

source = Path(sys.argv[1])
output = Path(sys.argv[2]).resolve()
output.mkdir(parents=True, exist_ok=True)
manifest_path = output / 'manifest.json'
try:
    manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
except FileNotFoundError:
    manifest = {'version': 1, 'installers': [], 'assets': []}
if manifest.get('version') != 1 or not all(isinstance(manifest.get(key), list) for key in ('installers', 'assets')):
    raise RuntimeError('The client distribution manifest must use version 1.')

metadata = tomllib.loads((source / 'pyproject.toml').read_text(encoding='utf-8'))['project']
with tempfile.TemporaryDirectory(prefix='.autogen-wheel-', dir=output) as directory:
    stage = Path(directory)
    package = stage / 'source'
    package.mkdir()
    for name in ('LICENSE', 'README.txt', 'pyproject.toml', 'agent_insight_autogen.py', 'agent_insight_autogen_demo.py'):
        shutil.copyfile(source / name, package / name)
    subprocess.run([sys.executable, '-I', '-m', 'pip', '--disable-pip-version-check', '--quiet', 'wheel',
                    '--no-deps', '--wheel-dir', str(stage), str(package)], check=True)
    wheels = list(stage.glob('*.whl'))
    if len(wheels) != 1:
        raise RuntimeError('Exactly one AutoGen Trace wheel must be built.')
    wheel = wheels[0]
    with ZipFile(wheel) as archive:
        metadata_files = [name for name in archive.namelist() if name.endswith('.dist-info/METADATA')]
        if len(metadata_files) != 1:
            raise RuntimeError('The AutoGen Trace wheel is missing package metadata.')
        built = BytesParser().parsebytes(archive.read(metadata_files[0]))
        if built['Name'] != metadata['name'] or built['Version'] != metadata['version']:
            raise RuntimeError('The AutoGen Trace wheel has unexpected package metadata.')

    descriptors = [{'key': 'autogen-package', 'file': wheel.name, 'path': wheel.name},
                   {'key': 'autogen-install-manifest', 'path': 'autogen-install-manifest.json'}]
    for descriptor in descriptors:
        key, filename = descriptor['key'], descriptor.get('file')
        index = next((i for i, item in enumerate(manifest['assets']) if isinstance(item, dict)
                      and item.get('key') == key and item.get('file') == filename), None)
        if index is None:
            manifest['assets'].append(descriptor)
        else:
            manifest['assets'][index] = descriptor

    descriptor_file = stage / 'autogen-install-manifest.json'
    descriptor_file.write_text(json.dumps({'filename': wheel.name}) + '\\n', encoding='utf-8')
    next_manifest = stage / 'manifest.json'
    next_manifest.write_text(json.dumps(manifest, indent=2) + '\\n', encoding='utf-8')
    wheel.replace(output / wheel.name)
    descriptor_file.replace(output / descriptor_file.name)
    next_manifest.replace(manifest_path)
    print('AutoGen Trace wheel:', wheel.name)
`, source, output], { stdio: 'inherit' });
