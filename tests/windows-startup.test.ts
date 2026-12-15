import { expect, it } from 'vitest';
import { elevatedArguments, windowsStartup } from '../src/desktop/windows-startup';

it('仅普通权限的 Windows 正式启动请求 UAC，取消或重启未提权时不循环', () => {
  expect(windowsStartup('win32', false, 'medium', [])).toBe('request');
  expect(windowsStartup('win32', false, 'high', [])).toBe('start');
  expect(windowsStartup('win32', true, 'medium', [])).toBe('start');
  expect(windowsStartup('linux', false, undefined, [])).toBe('start');
  const retry = elevatedArguments(null, []).split(' ');
  expect(windowsStartup('win32', false, 'medium', retry)).toBe('failed');
  expect(windowsStartup('win32', false, undefined, retry)).toBe('failed');
  expect(windowsStartup('win32', false, 'high', retry)).toBe('start');
});

it('提权只保留已知选项和当前源码入口，打包程序不带额外脚本路径', () => {
  const entry = 'E:\\云顶 工具\\dist\\desktop\\main.cjs';
  const argv = ['other.cjs', '--client-stats-only', '--inspect=9229', '--background', '--no-sandbox'];
  const options = '--tftbot-uac-relaunch --background --client-stats-only';
  expect(elevatedArguments(entry, argv)).toBe(`"${entry}" ${options}`);
  expect(elevatedArguments(null, argv)).toBe(options);
});
