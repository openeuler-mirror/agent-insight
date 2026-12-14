# Copyright (c) 2026 Huawei Technologies Co., Ltd. Licensed under Apache-2.0.

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

function ConvertTo-ProxyNativeArgument {
    param([AllowEmptyString()][string]$Value)
    # ProcessStartInfo.Arguments needs Windows CRT quoting on PowerShell 5.1 too.
    $escaped = [regex]::Replace($Value, '(\\*)"', '$1$1\"')
    $escaped = [regex]::Replace($escaped, '(\\+)$', '$1$1')
    return '"' + $escaped + '"'
}

function Invoke-ProxyNode {
    param(
        [string]$Executable,
        [string[]]$Arguments,
        [string]$WorkingDirectory,
        [int]$TimeoutMilliseconds = 0
    )
    $startInfo = New-Object System.Diagnostics.ProcessStartInfo
    $startInfo.FileName = $Executable
    $startInfo.Arguments = (($Arguments | ForEach-Object { ConvertTo-ProxyNativeArgument $_ }) -join ' ')
    $startInfo.WorkingDirectory = $WorkingDirectory
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $startInfo
    try {
        [void]$process.Start()
        # Copy bytes concurrently: preserve UTF-8 and avoid stdout/stderr pipe deadlocks.
        $stdout = [Console]::OpenStandardOutput()
        $stderr = [Console]::OpenStandardError()
        # Keep console-pipe writes bounded; large pooled buffers can lose trailing blocks on Windows.
        $stdoutTask = $process.StandardOutput.BaseStream.CopyToAsync($stdout, 4096)
        $stderrTask = $process.StandardError.BaseStream.CopyToAsync($stderr, 4096)
        $timedOut = $false
        if ($TimeoutMilliseconds -gt 0) {
            if (-not $process.WaitForExit($TimeoutMilliseconds)) {
                $process.Kill()
                $process.WaitForExit()
                $timedOut = $true
            }
        } else {
            $process.WaitForExit()
        }
        [void]$stdoutTask.GetAwaiter().GetResult()
        [void]$stderrTask.GetAwaiter().GetResult()
        $stdout.Flush()
        $stderr.Flush()
        if ($timedOut) { return 1 }
        return $process.ExitCode
    } finally {
        $process.Dispose()
    }
}

try {
    $proxyArguments = @($args)
    $selection = 'opencode'
    if ($proxyArguments.Count -gt 0) { $selection = [string]$proxyArguments[0] }
    if ($selection -in @('-h', '--help', '-?')) {
        Write-Output 'Usage: model-proxy.ps1 [opencode|qoder|opencode,qoder] [Qoder arguments]'
        Write-Output '       model-proxy.ps1 status'
        Write-Output 'Run in the Agent project directory. Explicit configuration backs up and rewrites model URLs. Requires Node.js 20+.'
        exit 0
    }
    if ($selection -notin @('opencode', 'qoder', 'opencode,qoder', 'qoder,opencode', 'status')) {
        [Console]::Error.WriteLine('Choose opencode, qoder, opencode,qoder, or status. Use --help for usage.')
        exit 2
    }
    if ($selection -eq 'status' -and $proxyArguments.Count -gt 1) {
        [Console]::Error.WriteLine('status does not accept Agent or configuration arguments.')
        exit 2
    }
    if ((Get-Location).Provider.Name -ne 'FileSystem') { throw 'Run this command from a filesystem project directory.' }
    $proxyWorkingDirectory = (Get-Location).ProviderPath
    $proxyRoot = $PSScriptRoot
    if (-not [string]::IsNullOrWhiteSpace($env:AGENT_INSIGHT_HOME)) { $proxyRoot = $env:AGENT_INSIGHT_HOME }
    $proxyRoot = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($proxyRoot)
    $locator = Join-Path $proxyRoot 'inference_runtime.mjs'
    if (-not (Test-Path -LiteralPath $locator -PathType Leaf)) {
        throw 'Inference runtime locator is missing. Reinstall the model forwarding components. Model configuration was not changed.'
    }

    $manifestFile = Join-Path $proxyRoot 'inference-runtime.json'
    $hasManifest = Test-Path -LiteralPath $manifestFile
    $candidates = @()
    if ($hasManifest) {
        # Only bootstrap Node here; release selection and validation stay in the shared resolver.
        $manifest = [IO.File]::ReadAllText($manifestFile, [Text.Encoding]::UTF8) | ConvertFrom-Json
        $nodeProperty = $manifest.PSObject.Properties['nodePath']
        if ($null -eq $nodeProperty -or $nodeProperty.Value -isnot [string] -or
            $nodeProperty.Value -notmatch '^(?:[a-zA-Z]:[\\/]|\\\\[^\\]+\\[^\\]+\\)') {
            throw 'Invalid manifest Node path. Reinstall the inference runtime.'
        }
        $candidates += $nodeProperty.Value
    } else {
        $legacyNode = Join-Path $proxyRoot 'inference-runtime\node-path'
        if (Test-Path -LiteralPath $legacyNode -PathType Leaf) {
            $candidates += [IO.File]::ReadAllText($legacyNode, [Text.Encoding]::UTF8).Trim()
        }
        $pathNode = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -ne $pathNode) { $candidates += $pathNode.Source }
    }
    $proxyNode = $null
    foreach ($candidate in ($candidates | Select-Object -Unique)) {
        if ([string]::IsNullOrWhiteSpace($candidate) -or -not [IO.Path]::IsPathRooted($candidate) -or
            -not (Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
        try {
            $probe = Invoke-ProxyNode -Executable $candidate -Arguments @('-e', 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)') -WorkingDirectory $proxyWorkingDirectory -TimeoutMilliseconds 3000
            if ($probe -eq 0) { $proxyNode = $candidate; break }
        } catch {
            if ($hasManifest) { throw }
        }
    }
    if ($null -eq $proxyNode) { throw 'An available Node.js 20+ is required. Repair the selected runtime or reinstall it. Model configuration was not changed.' }

    $forward = @()
    if ($selection -eq 'status') {
        $forward += 'status'
    } else {
        $forward += @('configure', $selection)
        if ($proxyArguments.Count -gt 1) { $forward += $proxyArguments[1..($proxyArguments.Count - 1)] }
    }
    # Encode once so PowerShell 5.1 cannot strip embedded JSON quotes or empty arguments.
    $argumentJson = ConvertTo-Json -InputObject @($forward) -Compress
    $argumentPayload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($argumentJson))
    $proxyExitCode = Invoke-ProxyNode -Executable $proxyNode -Arguments @($locator, 'run-encoded', $proxyRoot, $argumentPayload) -WorkingDirectory $proxyWorkingDirectory
    exit $proxyExitCode
} catch {
    [Console]::Error.WriteLine('Agent Insight model proxy: ' + $_.Exception.Message)
    exit 1
}
