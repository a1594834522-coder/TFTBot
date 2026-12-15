import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// Exercise the actual helper's C# control flow without sending any desktop input.
it.runIf(process.platform === 'win32')('自动 D 仅给当前聚焦窗口发一次按下，失焦和超时不发送', () => {
  const script = readFileSync('src/desktop/leaderboard-reader.ps1', 'utf8');
  const source = script.split("Add-Type -TypeDefinition @'")[1].split("'@")[0];
  const stub = source.replace(/\[DllImport\([^)]+\)\]\s*[^;]+;/g, '').replace('public static class TftForeground {', `
public static class TftForeground {
    public static string events = "";
    public static int held, focus = 7, foreground = 7;
    public static bool failDown;
    static short GetAsyncKeyState(int key) { return (short)(held == key ? -1 : 0); }
    static bool GetGUIThreadInfo(uint thread, ref GuiThreadInfo info) {
        info.active = new IntPtr(7); info.focus = new IntPtr(focus); return true;
    }
    static IntPtr GetForegroundWindow() { return new IntPtr(foreground); }
    static uint MapVirtualKeyW(uint key, uint mode) { return key == 0x44 ? 32u : 0u; }
    static bool PostMessageW(IntPtr hwnd, uint message, UIntPtr key, IntPtr data) {
        events += String.Format("{0}/{1:x}/{2:x}/{3:x8},", hwnd, message, key.ToUInt32(), data.ToInt32());
        return !(failDown && message == 0x100);
    }
`);
  expect(stub).not.toMatch(/DllImport|extern\s/);
  const result = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition ([Console]::In.ReadToEnd())
$deadline = [long]::MaxValue
[TftForeground]::held = 18
[TftForeground]::Reroll(7, $deadline)
[TftForeground]::held = 0
[TftForeground]::Reroll(7, 0)
[TftForeground]::focus = 8
[TftForeground]::Reroll(7, $deadline)
[TftForeground]::focus = 7
[TftForeground]::foreground = 8
[TftForeground]::Reroll(7, $deadline)
[TftForeground]::foreground = 7
[TftForeground]::Reroll(7, $deadline)
[TftForeground]::events
[TftForeground]::events = ''
[TftForeground]::failDown = $true
[TftForeground]::Reroll(7, $deadline)
[TftForeground]::events
`], { input: stub, encoding: 'utf8', windowsHide: true, timeout: 10000 });
  expect(result.trim().split(/\r?\n/)).toEqual([
    'busy', 'failed', 'failed', 'failed', 'sent', '7/100/44/00200001,7/101/44/c0200001,',
    'failed', '7/100/44/00200001,',
  ]);
}, 15000);
