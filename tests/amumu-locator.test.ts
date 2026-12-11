import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AMUMU_REQUIRED, locateAmumuResources, normalizeAmumuDir, registryPaths } from '../src/desktop/amumu-locator';

let root: string;
async function install(dir: string) {
  for (const file of AMUMU_REQUIRED) { const target = path.join(dir, 'resources', file); await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, ''); }
  return path.join(dir, 'resources');
}
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'amumu-')); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

describe('Amumu 安装目录定位', () => {
  it('安装根目录、resources 和其子目录都归一到 resources', async () => {
    const resources = await install(path.join(root, 'Amumu'));
    expect(await normalizeAmumuDir(path.join(root, 'Amumu'))).toBe(resources);
    expect(await normalizeAmumuDir(resources)).toBe(resources);
    expect(await normalizeAmumuDir(path.join(resources, 'win64'))).toBe(resources);
    expect(await normalizeAmumuDir(root)).toBeNull();
  });

  it('缺少任一必需文件都不算有效目录', async () => {
    const resources = await install(path.join(root, 'Amumu'));
    await fs.rm(path.join(resources, 'apps', 'amumu.bin'));
    expect(await normalizeAmumuDir(resources)).toBeNull();
  });

  it('按 环境变量 → 已保存 → 候选 的顺序取第一个有效目录，失效的保存值会被跳过', async () => {
    const saved = await install(path.join(root, 'saved'));
    const guessed = await install(path.join(root, 'guessed'));
    const candidates = async () => [path.join(root, 'missing'), path.join(root, 'guessed')];
    expect(await locateAmumuResources({ override: path.join(root, 'saved'), saved: path.join(root, 'nope'), candidates })).toBe(saved);
    expect(await locateAmumuResources({ saved, candidates })).toBe(saved);
    expect(await locateAmumuResources({ saved: path.join(root, 'gone'), candidates })).toBe(guessed);
    expect(await locateAmumuResources({ candidates: async () => [path.join(root, 'missing')] })).toBeNull();
  });

  it('安装包自带的内核优先于已保存目录，但环境变量仍可覆盖', async () => {
    const bundled = await install(path.join(root, 'bundled'));
    const saved = await install(path.join(root, 'saved'));
    const override = await install(path.join(root, 'override'));
    const candidates = async () => [];
    expect(await locateAmumuResources({ bundled, saved, candidates })).toBe(bundled);
    expect(await locateAmumuResources({ override, bundled, saved, candidates })).toBe(override);
    expect(await locateAmumuResources({ bundled: path.join(root, 'not-shipped'), saved, candidates })).toBe(saved);
  });

  it('从注册表卸载项里提取安装目录', () => {
    const output = [
      'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\3c1f-amumu',
      '    DisplayIcon    REG_SZ    C:\\Users\\me\\AppData\\Local\\Programs\\Amumu\\Amumu.exe,0',
      '    UninstallString    REG_SZ    "C:\\Users\\me\\AppData\\Local\\Programs\\Amumu\\Uninstall Amumu.exe" /currentuser',
      '    InstallLocation    REG_SZ    D:\\Games\\Amumu',
      '    DisplayName    REG_SZ    Amumu',
      '',
      'End of search: 4 match(es) found.',
    ].join('\r\n');
    expect(registryPaths(output)).toEqual(['C:\\Users\\me\\AppData\\Local\\Programs\\Amumu', 'D:\\Games\\Amumu']);
  });
});
