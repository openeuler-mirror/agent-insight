import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

const output = process.argv[2];
if (!output) throw new Error('Pass the collector asset output directory.');
mkdirSync(output, { recursive: true });
const source = fileURLToPath(new URL('../../extensions/observation/agent-runtimes/trae/', import.meta.url));
const manifestPath = join(output, 'manifest.json');
let manifest;
try {
  manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  manifest = { version: 1, installers: [], assets: [] };
}
if (manifest.version !== 1 || !Array.isArray(manifest.installers) || !Array.isArray(manifest.assets)) {
  throw new Error('The client distribution manifest must use version 1.');
}

function save(file, bytes, mode = 0o644) {
  const target = join(output, file);
  const staged = target + '.' + process.pid + '.tmp';
  writeFileSync(staged, bytes, { mode, flag: 'wx' });
  renameSync(staged, target);
}

const work = mkdtempSync(join(tmpdir(), 'trae-vsix-build-'));
const asset = { key: 'trae', path: 'agent-insight-trae-collector.vsix' };
const filename = 'trae-install.sh';
try {
  const compiled = join(work, 'extension.js');
  buildSync({ entryPoints: [join(source, 'src/extension.ts')], bundle: true, platform: 'node',
    target: 'node18', format: 'cjs', outfile: compiled, external: ['vscode', 'js-tiktoken/*'] });
  const vsix = execFileSync('python3', ['-I', '-B', '-c', [
    'import io, json, sys',
    'from pathlib import Path',
    'from xml.sax.saxutils import escape',
    'from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo',
    'source = Path(sys.argv[1])',
    'package = json.loads((source / "package.json").read_text())',
    'package.pop("dependencies", None)',
    'package.pop("devDependencies", None)',
    'name, version, publisher = (escape(package[k], {chr(34): "&quot;"}) for k in ("name", "version", "publisher"))',
    'display = escape(package["displayName"])',
    'description = escape(package["description"])',
    'engine = escape(package["engines"]["vscode"], {chr(34): "&quot;"})',
    'xml = (\'<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">\'',
    '       \'<Metadata><Identity Language="en-US" Id="{}" Version="{}" Publisher="{}"/>\'',
    '       \'<DisplayName>{}</DisplayName><Description>{}</Description>\'',
    '       \'<Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="{}"/>\'',
    '       \'<Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace"/>\'',
    '       \'<Property Id="Microsoft.VisualStudio.Code.ExecutesCode" Value="true"/></Properties>\'',
    '       \'<License>extension/LICENSE.txt</License></Metadata>\'',
    '       \'<Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>\'',
    '       \'<Dependencies/><Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>\'',
    '       \'<Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.txt" Addressable="true"/></Assets></PackageManifest>\')',
    'types = \'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\'',
    'types += \'\'.join(f\'<Default Extension="{ext}" ContentType="{mime}"/>\' for ext, mime in',
    '  {"vsixmanifest":"text/xml","json":"application/json","js":"text/javascript","png":"image/png","txt":"text/plain",',
    '   "sh":"text/plain","ps1":"text/plain","py":"text/plain"}.items()) + "</Types>"',
    'files = [source / n for n in ("icon.png", "LICENSE.txt", "NOTICE", "Third_Party_Notices.txt", "setup.sh", "setup.ps1", "uninstall.sh")]',
    'files.append(source / "scripts" / "uninstall-cleanup.js")',
    'files.extend(p for p in (source / "hooks").rglob("*") if p.is_file() and p.suffix in (".json", ".sh", ".ps1", ".py"))',
    'buffer = io.BytesIO()',
    'with ZipFile(buffer, "w") as zip:',
    '    def add(name, data):',
    '        zip.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)',
    '    add("[Content_Types].xml", types)',
    '    add("extension.vsixmanifest", xml.format(name, version, publisher, display, description, engine))',
    '    add("extension/package.json", json.dumps(package, ensure_ascii=False))',
    '    add("extension/dist/extension.js", Path(sys.argv[2]).read_bytes())',
    '    for p in sorted(files):',
    '        if not p.is_symlink():',
    '            add("extension/" + p.relative_to(source).as_posix(), p.read_bytes())',
    'sys.stdout.buffer.write(buffer.getvalue())',
  ].join('\n'), source, compiled], { maxBuffer: 16 * 1024 * 1024 });
  const installer = buildSync({ entryPoints: [join(source, 'src/install.ts')], bundle: true, platform: 'node',
    target: 'node18', format: 'cjs', write: false, define: { __TRAE_VSIX__: JSON.stringify(vsix.toString('base64')) } });
  const boundary = 'AGENT_INSIGHT_TRAE_SETUP';
  save(asset.path, vsix);
  save(filename, '#!/usr/bin/env bash\nset -eu\numask 077\nexec node --input-type=commonjs - <<\'' + boundary + '\'\n' +
    installer.outputFiles[0].text + '\n' + boundary + '\n', 0o755);
} finally {
  rmSync(work, { recursive: true, force: true });
}

const assetIndex = manifest.assets.findIndex(row => row?.key === asset.key && row.file === undefined);
if (assetIndex < 0) manifest.assets.push(asset);
else manifest.assets[assetIndex] = asset;
for (const platform of ['linux', 'macos']) {
  const row = { variant: 'standard', platform, frameworks: ['trae'], path: filename };
  const index = manifest.installers.findIndex(item => item?.variant === row.variant && item.platform === platform &&
    Array.isArray(item.frameworks) && item.frameworks.length === 1 && item.frameworks[0] === 'trae');
  if (index < 0) manifest.installers.push(row);
  else manifest.installers[index] = row;
}
save('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
