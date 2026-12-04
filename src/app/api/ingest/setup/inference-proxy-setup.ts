/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

export const INFERENCE_PROXY_UNIX_SETUP_BLOCK = `# Stage the optional inference runtime without enrolling model endpoints.
if [ "$INSTALL_OPENCODE" = "true" ] || [ "$INSTALL_QODER" = "true" ]; then
    echo "采集安装不改写模型地址。模型转发需安装后单独执行显式配置命令。"
    if ! (
        set -e
        INFERENCE_PROXY_AGENTS=""
        if [ "$INSTALL_OPENCODE" = "true" ]; then INFERENCE_PROXY_AGENTS="opencode"; fi
        if [ "$INSTALL_QODER" = "true" ]; then
            if [ -n "$INFERENCE_PROXY_AGENTS" ]; then INFERENCE_PROXY_AGENTS="$INFERENCE_PROXY_AGENTS,qoder"; else INFERENCE_PROXY_AGENTS="qoder"; fi
        fi
        INFERENCE_PROXY_ROOT="$AGENT_INSIGHT_HOME/inference-versions"
        mkdir -p "$INFERENCE_PROXY_ROOT" || exit 1
        INFERENCE_PROXY_STAGE=$(mktemp -d "$INFERENCE_PROXY_ROOT/release.XXXXXX") || exit 1
        INFERENCE_PROXY_PUBLISHED=false
        trap 'if [ "$INFERENCE_PROXY_PUBLISHED" != "true" ]; then rm -rf -- "$INFERENCE_PROXY_STAGE"; fi' EXIT
        for component in inference_gateway.mjs inference_config.mjs inference_proxy.mjs inference_runtime.mjs model-proxy.sh; do
            if ! curl -fsSL --connect-timeout 5 --max-time 20 "$AGENT_INSIGHT_BASE_URL/api/setup?component=$component" -o "$INFERENCE_PROXY_STAGE/$component"; then
                echo "Inference proxy component download failed: $component" >&2
                exit 1
            fi
            if [ "$component" = "model-proxy.sh" ]; then
                sh -n "$INFERENCE_PROXY_STAGE/$component" || exit 1
            elif ! node --check "$INFERENCE_PROXY_STAGE/$component"; then
                echo "Inference proxy component validation failed: $component" >&2
                exit 1
            fi
            chmod 600 "$INFERENCE_PROXY_STAGE/$component" || exit 1
        done
        node -p 'process.execPath' > "$INFERENCE_PROXY_STAGE/node-path"
        chmod 600 "$INFERENCE_PROXY_STAGE/node-path"
        if ! node --input-type=commonjs - "$INFERENCE_PROXY_STAGE" "$AGENT_INSIGHT_HOME/inference-runtime" << 'INFERENCE_PROXY_PUBLISH_EOF'
const fs = require('node:fs');
const path = require('node:path');
const [version, target] = process.argv.slice(2);
const temporary = target + '.tmp.' + process.pid;
const wrapper = path.join(path.dirname(target), 'model-proxy.sh');
const wrapperTemporary = wrapper + '.tmp.' + process.pid;
const locator = path.join(path.dirname(target), 'inference_runtime.mjs');
const locatorTemporary = locator + '.tmp.' + process.pid;
try {
    for (const destination of [target, wrapper]) {
        let current;
        try { current = fs.lstatSync(destination); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (current && !current.isSymbolicLink()) throw new Error('Existing runtime entry is not a managed symlink; move it aside before retrying: ' + destination);
    }
    fs.copyFileSync(path.join(version, 'inference_runtime.mjs'), locatorTemporary);
    fs.chmodSync(locatorTemporary, 0o600);
    fs.renameSync(locatorTemporary, locator);
    fs.symlinkSync('inference-runtime/model-proxy.sh', wrapperTemporary);
    fs.renameSync(wrapperTemporary, wrapper);
    fs.symlinkSync(version, temporary, 'dir');
    fs.renameSync(temporary, target);
} catch (error) {
    process.stderr.write('Inference proxy publication failed: ' + error.message + '\\n');
    process.exitCode = 1;
} finally {
    try { fs.unlinkSync(temporary); } catch {}
    try { fs.unlinkSync(wrapperTemporary); } catch {}
    try { fs.unlinkSync(locatorTemporary); } catch {}
}
INFERENCE_PROXY_PUBLISH_EOF
        then
            exit 1
        fi
        INFERENCE_PROXY_PUBLISHED=true
        if [ -n "$SETUP_WORKING_DIR" ]; then cd "$SETUP_WORKING_DIR" || exit 1; fi
        if ! AGENT_INSIGHT_API_KEY="$FINAL_KEY" node "$AGENT_INSIGHT_HOME/inference-runtime/inference_proxy.mjs" prepare "$AGENT_INSIGHT_HOME" "$INFERENCE_PROXY_AGENTS"; then
            echo "Inference proxy preparation failed; inspect the error above before retrying." >&2
            exit 1
        fi
        echo "模型转发工具已准备，未新增接管任何模型地址。"
        echo "启用或同步模型转发（先进入 Agent 项目目录）："
        printf 'sh "%s/model-proxy.sh" %s\\n' "$AGENT_INSIGHT_HOME" "$INFERENCE_PROXY_AGENTS"
    ); then
        echo "Warning: optional inference proxy is unavailable; collector installation will continue. Re-run setup before explicitly enabling model forwarding." >&2
    fi
fi`;

export const INFERENCE_PROXY_WINDOWS_SETUP_BLOCK = String.raw`# Optional Windows inference runtime: prepare only, never enroll model URLs.
if ($INSTALL_OPENCODE -or $INSTALL_QODER) {
    & {
        $ErrorActionPreference = 'Stop'
        $inferenceStage = $null
        $inferenceVersions = $null
        try {
            $inferenceNode = Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1
            & $inferenceNode.Source -e 'process.exit(Number(process.versions.node.split(String.fromCharCode(46))[0]) >= 20 ? 0 : 1)'
            if ($LASTEXITCODE -ne 0) { throw 'Node.js 20 or later is required.' }
            if ([string]::IsNullOrWhiteSpace($env:AGENT_INSIGHT_HOME)) { throw 'AGENT_INSIGHT_HOME is not initialized.' }
            $inferenceHome = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($env:AGENT_INSIGHT_HOME)
            $inferenceVersions = Join-Path $inferenceHome 'inference-versions'
            [void][IO.Directory]::CreateDirectory($inferenceVersions)
            if ((Get-Item -LiteralPath $inferenceVersions).Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw 'Inference version root must not be a directory link.'
            }
            $inferenceStage = Join-Path $inferenceVersions ('.staging-' + [guid]::NewGuid().ToString('N'))
            [void][IO.Directory]::CreateDirectory($inferenceStage)
            $inferenceBase = $AGENT_INSIGHT_BASE_URL.TrimEnd('/')
            $inferenceMetadata = Invoke-WebRequest -UseBasicParsing -TimeoutSec 20 -Uri ($inferenceBase + '/api/setup?component=inference-runtime-manifest.json')
            $inferenceRelease = $inferenceMetadata.Content | ConvertFrom-Json
            $inferenceNames = @('inference_proxy.mjs', 'inference_config.mjs', 'inference_gateway.mjs', 'inference_runtime.mjs', 'model-proxy.ps1')
            if ($inferenceRelease.version -ne 1 -or $inferenceRelease.release -notmatch '^release-[a-f0-9]{24}$' -or @($inferenceRelease.components).Count -ne $inferenceNames.Count) {
                throw 'Invalid inference release metadata.'
            }
            for ($inferenceIndex = 0; $inferenceIndex -lt $inferenceNames.Count; $inferenceIndex++) {
                $component = $inferenceRelease.components[$inferenceIndex]
                if ($component.name -cne $inferenceNames[$inferenceIndex] -or $component.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $component.bytes -lt 1 -or $component.bytes -gt 2097152) {
                    throw 'Invalid inference component metadata.'
                }
                $componentFile = Join-Path $inferenceStage $component.name
                # Windows PowerShell 5.1 OutFile treats brackets in paths as wildcards.
                $download = Invoke-WebRequest -UseBasicParsing -TimeoutSec 20 -Uri ($inferenceBase + '/api/setup?component=' + $component.name + '&sha256=' + $component.sha256)
                if ($download.RawContentStream.Length -ne $component.bytes) { throw ('Inference component length mismatch: ' + $component.name) }
                $download.RawContentStream.Position = 0
                $destination = [IO.File]::Open($componentFile, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
                try { $download.RawContentStream.CopyTo($destination) }
                finally { $destination.Dispose(); $download.RawContentStream.Dispose() }
                $hasher = [Security.Cryptography.SHA256]::Create()
                $hashStream = [IO.File]::OpenRead($componentFile)
                try { $downloadHash = ([BitConverter]::ToString($hasher.ComputeHash($hashStream))).Replace('-', '').ToLowerInvariant() }
                finally { $hashStream.Dispose(); $hasher.Dispose() }
                if ((Get-Item -LiteralPath $componentFile).Length -ne $component.bytes -or $downloadHash -cne $component.sha256) {
                    throw ('Inference component checksum mismatch: ' + $component.name)
                }
            }
            foreach ($name in $inferenceNames) {
                $componentFile = Join-Path $inferenceStage $name
                if ($name.EndsWith('.mjs')) {
                    & $inferenceNode.Source --check $componentFile
                    if ($LASTEXITCODE -ne 0) { throw ('Invalid inference component syntax: ' + $name) }
                } else {
                    $parseErrors = $null; $parseTokens = $null
                    [System.Management.Automation.Language.Parser]::ParseFile($componentFile, [ref]$parseTokens, [ref]$parseErrors) | Out-Null
                    if ($parseErrors.Count) { throw 'Invalid PowerShell entry syntax.' }
                }
            }
            $metadataFile = Join-Path $inferenceStage 'release-manifest.json'
            [IO.File]::WriteAllText($metadataFile, [string]$inferenceMetadata.Content, (New-Object Text.UTF8Encoding($false)))
            $inferenceAgents = @()
            if ($INSTALL_OPENCODE) { $inferenceAgents += 'opencode' }
            if ($INSTALL_QODER) { $inferenceAgents += 'qoder' }
            $installResult = & $inferenceNode.Source (Join-Path $inferenceStage 'inference_runtime.mjs') install-prepared $inferenceHome $metadataFile ($inferenceAgents -join ',')
            if ($LASTEXITCODE -ne 0) { throw 'Inference runtime preparation or publication failed; see the preceding error.' }
            Write-Host 'Model forwarding components prepared. Model URLs were not changed.'
            Write-Host 'Close the Agent, enter its project directory, then explicitly enable forwarding:'
            Write-Host ('& "{0}" ''{1}''' -f (Join-Path $inferenceHome 'model-proxy.ps1'), ($inferenceAgents -join ','))
        } catch {
            Write-Warning ('Optional inference runtime unavailable: ' + $_.Exception.Message + ' Collector installation will continue.')
        } finally {
            if ($inferenceStage -and (Test-Path -LiteralPath $inferenceStage)) {
                $stageFull = [IO.Path]::GetFullPath($inferenceStage)
                $parentFull = [IO.Path]::GetFullPath($inferenceVersions)
                if ([IO.Path]::GetDirectoryName($stageFull) -ne $parentFull -or [IO.Path]::GetFileName($stageFull) -notmatch '^\.staging-[a-f0-9]{32}$' -or
                    ((Get-Item -LiteralPath $inferenceStage).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                    Write-Warning 'Staging cleanup skipped: unexpected path.'
                } else {
                    try { Remove-Item -LiteralPath $stageFull -Recurse -Force -ErrorAction Stop }
                    catch { Write-Warning ('Staging cleanup deferred: ' + $_.Exception.Message) }
                }
            }
        }
    }
}`;
