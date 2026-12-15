import { execFile } from 'node:child_process';
import { win32 as path } from 'node:path';
import { promisify } from 'node:util';

const relaunchFlag = '--tftbot-uac-relaunch';
const liveOptions = ['--background', '--reader', '--overlay', '--client-stats-only', '--dev-monitor', '--clear-selection'];

export function windowsStartup(platform: string, smoke: boolean, integrity: string | undefined, argv: string[]) {
  if (platform !== 'win32' || smoke || integrity === 'high') return 'start';
  return argv.includes(relaunchFlag) ? 'failed' : 'request';
}

export function elevatedArguments(entry: string | null, argv: string[]) {
  // Never forward a second app path, arbitrary Chromium flags or user-supplied code.
  return [entry && '"' + entry + '"', relaunchFlag, ...liveOptions.filter(flag => argv.includes(flag))]
    .filter(Boolean).join(' ');
}

/** Windows asks for consent for the built app only. Dependency setup and compilation
 * have finished before this point. Never fall back to a second non-admin collector. */
export async function requestWindowsAdmin(entry: string | null) {
  const shell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const command = `
    $ErrorActionPreference = 'Stop'
    try {
      Start-Process -FilePath $env:TFTBOT_APP_EXE -ArgumentList $env:TFTBOT_APP_ARGS -WorkingDirectory $env:TFTBOT_APP_DIR -Verb RunAs -WindowStyle Hidden
    } catch {
      if ($_.Exception.NativeErrorCode -eq 1223 -or $_.Exception.InnerException.NativeErrorCode -eq 1223) { exit 0 }
      throw
    }`;
  await promisify(execFile)(shell, ['-NoProfile', '-NonInteractive', '-Command', command], {
    windowsHide: true,
    env: {
      SystemRoot: process.env.SystemRoot,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      TFTBOT_APP_EXE: process.execPath,
      TFTBOT_APP_ARGS: elevatedArguments(entry, process.argv),
      TFTBOT_APP_DIR: entry ? path.resolve(path.dirname(entry), '../..') : path.dirname(process.execPath),
    },
  });
}
