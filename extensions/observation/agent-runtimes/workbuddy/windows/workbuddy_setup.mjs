/* Copyright (c) 2026 Huawei Technologies Co., Ltd. SPDX-License-Identifier: Apache-2.0 */

import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import transport from './trace-transport.cjs';

const taskName = 'AgentInsight-WorkBuddyCollector-OTLP';
const names = ['collector.mjs', 'session-registry.mjs', 'mapper.cjs', 'sdk-log.cjs', 'trace-transport.cjs'];

function runCommand(env) {
  return (command, args) => spawnSync(command, args, { env, encoding: 'utf8', windowsHide: true });
}

function requireSuccess(result, message) {
  if (result.status !== 0) throw new Error(message);
}

function bundledRuntime(env) {
  const candidates = [
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'WorkBuddy', 'WorkBuddy.exe'),
    env.ProgramFiles && path.join(env.ProgramFiles, 'WorkBuddy', 'WorkBuddy.exe'),
  ];
  return candidates.find(candidate => candidate && existsSync(candidate));
}

function launcher(runtime, collectorPath, configPath) {
  const argument = value => `Chr(34) & "${value.replaceAll('"', '""')}" & Chr(34)`;
  const command = [runtime, collectorPath, configPath].map(argument).join(' & " " & ');
  return '\uFEFF' + [
    'Dim shell, code',
    'Set shell = CreateObject("WScript.Shell")',
    'shell.Environment("PROCESS")("ELECTRON_RUN_AS_NODE") = "1"',
    `code = shell.Run(${command}, 0, True)`,
    'WScript.Quit(code)',
    '',
  ].join('\r\n');
}

function taskXml(sid, executable, launcherPath) {
  const xml = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return `\uFEFF<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Agent Insight WorkBuddy trace collector (auto-start on logon).</Description></RegistrationInfo>
  <Triggers><LogonTrigger><Enabled>true</Enabled><UserId>${sid}</UserId></LogonTrigger></Triggers>
  <Principals><Principal id="Author"><UserId>${sid}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>false</Enabled>
    <Hidden>true</Hidden>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>
  </Settings>
  <Actions Context="Author"><Exec><Command>${xml(executable)}</Command><Arguments>"${xml(launcherPath)}"</Arguments></Exec></Actions>
</Task>
`;
}

async function privateDirectory(directory, sid, run) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await lstat(directory)).isDirectory()) throw new Error('WorkBuddy installation requires a private directory.');
  requireSuccess(run('icacls.exe', [directory, '/grant:r', `*${sid}:(OI)(CI)F`, '/inheritance:r']),
    'Could not set private access for WorkBuddy collector files.');
}

function retireLegacyCollector(home, sid, executable, run) {
  const legacy = path.join(home, '.agent-insight', 'packages', 'workbuddy');
  const literal = value => "'" + value.replaceAll("'", "''") + "'";
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$sid = ${literal(sid)}`,
    "$task = Get-ScheduledTask | Where-Object { $_.TaskPath -eq '\\' -and $_.TaskName -eq 'AgentInsight-WorkBuddyCollector' }",
    `$launcher = ${literal(path.join(legacy, 'collector-launcher.vbs'))}`,
    `if ($task -and @($task.Actions).Count -eq 1 -and $task.Actions[0].Execute -eq ${literal(executable)} -and $task.Actions[0].Arguments -eq ('"' + $launcher + '"')) {`,
    '  $owner = $task.Principal.UserId',
    "  if ($owner -and $owner -notlike 'S-1-*') {",
    '    $owner = [System.Security.Principal.NTAccount]::new($owner).Translate([System.Security.Principal.SecurityIdentifier]).Value',
    '  }',
    '  if ($owner -eq $sid) {',
    "    $running = $task.State -eq 'Running'",
    '    Disable-ScheduledTask -InputObject $task | Out-Null',
    '    if ($running) { Stop-ScheduledTask -InputObject $task }',
    '  }',
    '}',
    `$collector = [regex]::Escape(${literal(path.join(legacy, 'collector.mjs'))})`,
    `Get-CimInstance Win32_Process -Filter "Name = 'WorkBuddy.exe' OR Name = 'node.exe'" | Where-Object { $_.CommandLine -match ('[ "]' + $collector + '"?$') } | ForEach-Object {`,
    '  $owner = Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid',
    '  if ($owner.ReturnValue -eq 0 -and $owner.Sid -eq $sid) { Stop-Process -Id $_.ProcessId }',
    '}',
  ].join('\n');
  requireSuccess(run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]),
    'Could not retire the legacy WorkBuddy collector.');
}

export async function installWorkBuddy({ home = homedir(), platform = process.platform, env = process.env,
  run = runCommand(env), start = true } = {}) {
  if (platform !== 'win32') throw new Error('The WorkBuddy background collector is available on Windows.');
  const pair = transport.capturePair(env.AGENT_INSIGHT_OTLP_TRACES_URL, env.AGENT_INSIGHT_CAPTURE_TOKEN, env.AGENT_INSIGHT_PLATFORM_URL);
  const runtime = bundledRuntime(env) || process.execPath;
  if (!existsSync(path.join(home, '.workbuddy')) && !bundledRuntime(env)) {
    throw new Error('Open WorkBuddy at least once before installing its collector.');
  }
  const account = run('whoami.exe', ['/user', '/fo', 'csv', '/nh']);
  const sid = account.stdout?.match(/\bS-1-(?:\d+-)*\d+\b/)?.[0];
  if (account.status !== 0 || !sid) throw new Error('Could not determine the current Windows account.');
  const insight = path.resolve(env.AGENT_INSIGHT_HOME || path.join(home, '.agent-insight'));
  const install = path.join(insight, 'packages', 'workbuddy-otlp');
  const configDirectory = path.join(insight, 'otel_data', 'workbuddy-otlp');
  const collectorPath = path.join(install, 'collector.mjs');
  const launcherPath = path.join(install, 'collector-launcher.vbs');
  const configPath = path.join(configDirectory, 'capture.json');
  const staged = await mkdtemp(path.join(tmpdir(), 'agent-insight-workbuddy-task-'));
  try {
    await privateDirectory(install, sid, run);
    await privateDirectory(configDirectory, sid, run);
    const stateDirectory = transport.captureStateDir(configPath, pair);
    await privateDirectory(stateDirectory, sid, run);
    const sourceFiles = await readdir(new URL('.', import.meta.url));
    if (!names.every(name => sourceFiles.includes(name))) throw new Error('The WorkBuddy collector bundle is incomplete.');
    const executable = path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe');
    const taskFile = path.join(staged, 'collector.xml');
    await writeFile(taskFile, taskXml(sid, executable, launcherPath), 'utf16le');
    run('schtasks.exe', ['/end', '/tn', taskName]);
    await Promise.all(names.map(name => copyFile(new URL(name, import.meta.url), path.join(install, name))));
    await transport.atomicWriteJson(configPath, pair);
    await writeFile(launcherPath, launcher(runtime, collectorPath, configPath), 'utf16le');
    requireSuccess(run('schtasks.exe', ['/create', '/tn', taskName, '/xml', taskFile, '/f']),
      'Could not register the Windows WorkBuddy scheduled task.');
    retireLegacyCollector(home, sid, executable, run);
    requireSuccess(run('schtasks.exe', ['/change', '/tn', taskName, '/enable']),
      'Could not enable the Windows WorkBuddy scheduled task.');
    if (start) requireSuccess(run('schtasks.exe', ['/run', '/tn', taskName]), 'The WorkBuddy collector task was registered, but could not be started.');
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
  return { collectorPath, launcherPath, configPath };
}

async function main(args) {
  if (process.platform !== 'win32') throw new Error('The WorkBuddy background collector is available on Windows.');
  const run = runCommand(process.env);
  if (args[0] === '--status') {
    const result = run('schtasks.exe', ['/query', '/tn', taskName, '/v', '/fo', 'LIST']);
    requireSuccess(result, 'The WorkBuddy collector task was not found.');
    console.log(result.stdout.trim());
    return;
  }
  if (args[0] === '--uninstall') {
    run('schtasks.exe', ['/end', '/tn', taskName]);
    requireSuccess(run('schtasks.exe', ['/delete', '/tn', taskName, '/f']), 'Could not remove the WorkBuddy collector task.');
    console.log('Removed the WorkBuddy collector task. Configuration and spool were retained.');
    return;
  }
  if (args.length && (args.length !== 1 || args[0] !== '--no-start')) {
    throw new Error('Usage: node workbuddy_setup.mjs [--no-start | --status | --uninstall]');
  }
  await installWorkBuddy({ start: args[0] !== '--no-start' });
  console.log('Registered the WorkBuddy collector to run at Windows logon.');
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
