import { app, BrowserWindow, globalShortcut, Menu, nativeImage, Tray, type Rectangle, type WebContents } from 'electron';
import path from 'node:path';
import { trackerShortcut } from './hud-hotkeys';

export function createLiveHud(reconnect: () => void, smoke = false, headless = false, onExpanded?: (value: boolean) => void) {
  function layer(title: string) {
    const window = new BrowserWindow({
      title, width: 480, height: 42, frame: false, transparent: true, backgroundColor: '#00000000',
      focusable: false, alwaysOnTop: true, skipTaskbar: true, movable: false, resizable: false, show: false,
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false,
        sandbox: true, backgroundThrottling: !smoke,
      },
    });
    window.setMenu(null);
    window.setAlwaysOnTop(true, 'screen-saver');
    window.setIgnoreMouseEvents(true);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith('tftbot://app/')) event.preventDefault();
    });
    return window;
  }
  const tracker = layer('TFTBot · 局内记牌器');
  const battle = layer('TFTBot · 对手胜率');
  let expanded = true;
  tracker.setIgnoreMouseEvents(false);
  let enabled = true;
  let activeBounds: Rectangle | null = null;
  let showBattle = false;

  function place(window: BrowserWindow, bounds: Rectangle, visible: boolean) {
    if (window.isDestroyed()) return;
    if (!visible) {
      if (window.isVisible()) window.hide();
      return;
    }
    const current = window.getBounds();
    if (current.x !== bounds.x || current.y !== bounds.y || current.width !== bounds.width || current.height !== bounds.height) {
      window.setBounds(bounds);
    }
    if (!headless && !window.isVisible()) window.showInactive();
  }
  function layout() {
    if (!activeBounds || !enabled) {
      tracker.hide();
      battle.hide();
      return;
    }
    const bounds = activeBounds;
    place(tracker, {
      x: bounds.x + 12, y: bounds.y + 10,
      width: Math.min(488, bounds.width - 24), height: expanded ? Math.min(385, bounds.height - 20) : 42,
    }, true);
    place(battle, bounds, showBattle);
  }
  function setExpanded(value: boolean) {
    if (expanded === value) return;
    expanded = value;
    tracker.setIgnoreMouseEvents(!value);
    tracker.webContents.send('desktop:live-tracker:update', value);
    onExpanded?.(value);
    layout();
  }
  let tray: Tray | undefined;
  const shortcuts: string[] = [];
  if (!smoke) {
    const bitmap = Buffer.alloc(16 * 16 * 4);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      if (Math.abs(x - 7.5) + Math.abs(y - 7.5) > 7) continue;
      const offset = (y * 16 + x) * 4;
      bitmap.set([109, 181, 235, 255], offset);
    }
    tray = new Tray(nativeImage.createFromBitmap(bitmap, { width: 16, height: 16 }));
    tray.setToolTip(`TFTBot · ${trackerShortcut} 展开记牌器 · Ctrl+Shift+F8 显隐`);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: `${trackerShortcut} 展开或收起记牌器`, enabled: false },
      { label: 'Ctrl+Shift+F8 显示或隐藏浮窗', enabled: false },
      { type: 'separator' },
      { label: '重新连接采集', click: reconnect },
      { label: '退出 TFTBot', click: () => app.quit() },
    ]));
    function register(accelerator: string, callback: () => void) {
      if (globalShortcut.register(accelerator, callback)) shortcuts.push(accelerator);
      else console.warn(`TFTBot could not register ${accelerator}`);
    }
    register(trackerShortcut, () => { if (activeBounds && enabled) setExpanded(!expanded); });
    register('CommandOrControl+Shift+F8', () => {
      if (!activeBounds) return;
      enabled = !enabled;
      layout();
    });
  }
  const ready = Promise.all([
    tracker.loadURL('tftbot://app/index.html#live-tracker'),
    battle.loadURL('tftbot://app/index.html#live-battle'),
  ]);
  return {
    tracker, battle, ready,
    owns(contents: WebContents) { return [tracker, battle].some(window => !window.isDestroyed() && contents === window.webContents); },
    send(channel: string, value: unknown) {
      for (const window of [tracker, battle]) {
        if (!window.isDestroyed()) window.webContents.send(channel, value);
      }
    },
    sync(bounds: Rectangle | null, hasOpponentRows: boolean) {
      activeBounds = bounds && bounds.width >= 480 && bounds.height >= 320 ? bounds : null;
      showBattle = hasOpponentRows;
      layout();
    },
    collapse() { setExpanded(false); return expanded; },
    status(message: string) { tray?.setToolTip('TFTBot · ' + message.slice(0, 70)); },
    expanded: () => expanded,
    dispose() {
      for (const shortcut of shortcuts) globalShortcut.unregister(shortcut);
      tray?.destroy();
    },
  };
}
