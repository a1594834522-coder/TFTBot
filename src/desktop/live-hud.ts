import { app, BrowserWindow, globalShortcut, Menu, nativeImage, Tray, type Rectangle, type WebContents } from 'electron';
import path from 'node:path';
import { rerollShortcut, trackerShortcut } from './hud-hotkeys';
import type { createAutoReroll } from './auto-reroll';

const collapsedHeight = 42;
const maxTrackerHeight = 385;

export function createLiveHud(reconnect: () => void, reroll: ReturnType<typeof createAutoReroll>, smoke = false, headless = false, onExpanded?: (value: boolean) => void,
  onDiagnostic?: (event: string, data: Record<string, unknown>) => void) {
  let disposed = false;
  /** A crashed or failed HUD renderer would otherwise stay blank over the game until restart. */
  function recover(window: BrowserWindow, url: string, name: string) {
    let failures = 0, retry: ReturnType<typeof setTimeout> | null = null, stable: ReturnType<typeof setTimeout> | null = null;
    const reload = (reason: string, detail: Record<string, unknown>) => {
      onDiagnostic?.('hud-renderer-recover', { window: name, reason, failures, ...detail });
      if (disposed || window.isDestroyed() || retry || failures >= 5) return;
      const delay = [500, 2000, 5000, 15000, 30000][failures++];
      retry = setTimeout(() => { retry = null; if (!disposed && !window.isDestroyed()) void window.loadURL(url).catch(() => {}); }, delay);
    };
    window.webContents.on('render-process-gone', (_event, details) => { console.error(`[${name}] renderer stopped:`, details.reason); if (details.reason !== 'clean-exit') reload('render-process-gone', { ...details }); });
    window.webContents.on('did-fail-load', (_event, code, description, _url, mainFrame) => { if (mainFrame && code !== -3) reload('did-fail-load', { code, description }); });
    window.webContents.on('did-finish-load', () => { if (stable) clearTimeout(stable); stable = setTimeout(() => { failures = 0; }, 60000); });
    window.on('unresponsive', () => onDiagnostic?.('hud-unresponsive', { window: name }));
    window.webContents.on('console-message', details => { if (details.level === 'error') { console.error(`[${name}]`, details.message); onDiagnostic?.('hud-console-error', { window: name, message: details.message.slice(0, 2000), source: details.sourceId, line: details.lineNumber }); } });
  }
  function layer(title: string) {
    const window = new BrowserWindow({
      title, width: 480, height: collapsedHeight, frame: false, transparent: true, backgroundColor: '#00000000',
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
  tracker.webContents.on('render-process-gone', () => reroll.stop());
  tracker.on('unresponsive', () => reroll.stop());
  const battle = layer('TFTBot · 局内评级与胜率');
  const trackerUrl = 'tftbot://app/index.html#live-tracker', battleUrl = 'tftbot://app/index.html#live-battle';
  recover(tracker, trackerUrl, 'live-tracker');
  recover(battle, battleUrl, 'live-battle');
  let expanded = true;
  let expandedHeight = 116;
  tracker.setIgnoreMouseEvents(false);
  let enabled = true;
  let activeBounds: Rectangle | null = null;
  let showGameLayer = false;
  let fullWidth = false;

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
      for (const window of [tracker, battle]) if (!window.isDestroyed() && window.isVisible()) window.hide();
      return;
    }
    const bounds = activeBounds;
    place(tracker, {
      x: bounds.x + 12, y: bounds.y + 10,
      width: Math.min(488, bounds.width - 24), height: expanded ? Math.min(expandedHeight, bounds.height - 20) : collapsedHeight,
    }, true);
    // The opponent badges sit beside the right-hand leaderboard (game-height × 0.36 wide,
    // see leaderboardStrip); a full-game transparent layer made Windows composite the
    // whole frame. Full height keeps the renderer's vh-based sizes unchanged.
    const strip = Math.min(bounds.width, Math.round(bounds.height * .36));
    const battleBounds = fullWidth ? bounds : { x: bounds.x + bounds.width - strip, y: bounds.y, width: strip, height: bounds.height };
    place(battle, battleBounds, showGameLayer);
  }
  function setExpanded(value: boolean) {
    if (expanded === value) return;
    expanded = value;
    tracker.setIgnoreMouseEvents(!value);
    tracker.webContents.send('desktop:live-tracker:update', value);
    onExpanded?.(value);
    layout();
  }
  let tray: Tray | undefined, tooltip = '';
  let rerollRegistered = false;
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
      { label: `${rerollShortcut} 启停自动 D 牌`, enabled: false },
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
    register(rerollShortcut, () => {
      onDiagnostic?.('reroll-shortcut', { shortcut: rerollShortcut, active: !!activeBounds, enabled });
      if (activeBounds && enabled) reroll.toggle();
    });
    rerollRegistered = shortcuts.includes(rerollShortcut);
    register('CommandOrControl+Shift+F8', () => {
      if (!activeBounds) return;
      enabled = !enabled;
      if (!enabled) reroll.stop();
      layout();
    });
  }
  const ready = Promise.all([
    tracker.loadURL(trackerUrl),
    battle.loadURL(battleUrl),
  ]);
  return {
    tracker, battle, ready,
    rerollRegistered,
    active: () => !disposed && enabled && !!activeBounds && !tracker.isDestroyed() && tracker.isVisible(),
    owns(contents: WebContents) { return [tracker, battle].some(window => !window.isDestroyed() && contents === window.webContents); },
    send(channel: string, value: unknown) {
      for (const window of [tracker, battle]) {
        if (!window.isDestroyed()) window.webContents.send(channel, value);
      }
    },
    sync(bounds: Rectangle | null, hasGameLayerContent: boolean, needsFullWidth = false) {
      activeBounds = bounds && bounds.width >= 480 && bounds.height >= 320 ? bounds : null;
      showGameLayer = hasGameLayerContent;
      fullWidth = needsFullWidth;
      layout();
    },
    resizeTracker(height: number) {
      const next = Math.max(collapsedHeight, Math.min(maxTrackerHeight, height));
      if (expandedHeight === next) return;
      expandedHeight = next;
      layout();
    },
    collapse() { setExpanded(false); return expanded; },
    status(message: string) {
      const text = 'TFTBot · ' + message.slice(0, 70);
      if (text !== tooltip) { tooltip = text; tray?.setToolTip(text); }
    },
    expanded: () => expanded,
    dispose() {
      disposed = true;
      reroll.stop();
      for (const shortcut of shortcuts) globalShortcut.unregister(shortcut);
      tray?.destroy();
    },
  };
}
