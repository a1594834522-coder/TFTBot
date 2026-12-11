import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

/** Files the native reader needs from an Amumu `resources` directory. */
export const AMUMU_REQUIRED = ['win64/node-native.node', 'win64/amumu.exe', 'apps/amumu.bin'] as const;
export const AMUMU_MISSING = '未找到 Amumu 组件：请先安装 Amumu，或在托盘菜单“选择 Amumu 目录…”中指定安装目录';

export async function isAmumuResources(dir: string) {
  try { await Promise.all(AMUMU_REQUIRED.map(file => fs.access(path.join(dir, file)))); return true; }
  catch { return false; }
}

/** Accepts the install root, its `resources` folder, or a folder inside `resources`. */
export async function normalizeAmumuDir(input: string) {
  const dir = path.resolve(input);
  for (const candidate of [dir, path.join(dir, 'resources'), path.dirname(dir)]) if (await isAmumuResources(candidate)) return candidate;
  return null;
}

const UNINSTALL_ROOTS = [
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
];

/** Paths mentioned by `reg query ... /s /f amumu` output (InstallLocation, DisplayIcon, UninstallString). */
export function registryPaths(output: string) {
  const paths: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const value = /^\s+\S.*?\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/.exec(line)?.[1];
    if (!value) continue;
    const quoted = /^"([^"]+)"/.exec(value)?.[1];
    const raw = (quoted ?? value.replace(/,\s*-?\d+$/, '').replace(/(\.exe)\s.*$/i, '$1')).trim();
    if (!/^[a-z]:\\/i.test(raw)) continue;
    const dir = /\.(exe|ico|dll)$/i.test(raw) ? path.win32.dirname(raw) : raw;
    if (!paths.includes(dir)) paths.push(dir);
  }
  return paths;
}

function queryRegistry(root: string) {
  return new Promise<string>(resolve => {
    execFile('reg', ['query', root, '/s', '/f', 'amumu'], { windowsHide: true, timeout: 5000, maxBuffer: 1 << 20 },
      (_error, stdout) => resolve(String(stdout ?? '')));
  });
}

/** Ordered install guesses on Windows: uninstall registry, per-user install, Program Files, then drive roots. */
export async function defaultAmumuCandidates(env: NodeJS.ProcessEnv = process.env) {
  const list: string[] = [];
  if (process.platform === 'win32') for (const output of await Promise.all(UNINSTALL_ROOTS.map(queryRegistry))) list.push(...registryPaths(output));
  for (const base of [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs'), env.ProgramFiles, env['ProgramFiles(x86)']]) if (base) list.push(path.join(base, 'Amumu'));
  for (const letter of 'CDEFGHIJ') {
    list.push(`${letter}:\\amumu`, `${letter}:\\Program Files\\Amumu`, `${letter}:\\Program Files (x86)\\Amumu`);
  }
  return list;
}

/** First valid `resources` directory: explicit override, the kernel shipped inside the package,
 * the saved choice, then installation guesses. */
export async function locateAmumuResources(options: { override?: string; bundled?: string; saved?: string; candidates?: () => Promise<string[]> }) {
  for (const dir of [options.override, options.bundled, options.saved]) if (dir?.trim()) { const found = await normalizeAmumuDir(dir.trim()); if (found) return found; }
  for (const dir of await (options.candidates ?? defaultAmumuCandidates)()) { const found = await normalizeAmumuDir(dir); if (found) return found; }
  return null;
}
