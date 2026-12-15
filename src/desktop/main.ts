import { app, BrowserWindow, dialog, globalShortcut, ipcMain, net, protocol, screen, session } from 'electron';
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import fs from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createFileStorage } from './storage';
import { createMetatftClient } from '../core/metatft';
import { bundledAugmentTiers, parseAugmentTiers, type AugmentTierSnapshot } from '../game/metatft-augments';
import { requireCurrentSeason } from '../game/current-season';
import { createNativeReader } from './native-reader';
import type { ReaderStatus } from '../recognition/status';
import { createClientBoardReader } from './client-board';
import { createLiveMonitor } from './live-monitor';
import { resolveSelectedComp, highlightedCompUnits } from '../game/selected-comp';
import {dataset} from '../game/tft-data';
import {shopCatalog} from '../game/shop-mechanics';
import {createBattleService} from './battle-service';
import {version as applicationVersion} from '../../package.json';
import {createHash} from 'node:crypto';
import {createLiveHud} from './live-hud';
import {createLeaderboardService} from './leaderboard-service';
import {createAutoReroll, rerollShopSlots, type RerollState} from './auto-reroll';
import {rerollShortcut, trackerShortcut} from './hud-hotkeys';
import {windowsStartup, requestWindowsAdmin} from './windows-startup';

const smoke = process.argv.includes('--smoke');
const developmentMonitor=process.argv.includes('--dev-monitor');
const headlessSmoke=smoke&&process.argv.includes('--headless');
const liveHudSmoke=smoke&&process.argv.includes('--live-hud-smoke');
const liveMode=!smoke||liveHudSmoke;
const clientStatsOnly = !smoke && process.argv.includes('--client-stats-only');
const smokeDir = process.env.TFTBOT_SMOKE_DIR;
app.setName('TFTBot');
// Direct Electron file launches otherwise inherit its default application
// profile. Share the released app's lock/config so a second collector cannot
// be started accidentally through the normal shortcut.
if(!smoke)app.setPath('userData',path.join(app.getPath('appData'),'TFTBot'));
if(smoke){const profile=path.resolve(smokeDir??app.getPath('temp'),`test-profile-${process.pid}`);mkdirSync(profile,{recursive:true});app.setPath('userData',profile);}
// codeCache lets V8 reuse compiled renderer chunks across launches (http(s) only by default).
protocol.registerSchemesAsPrivileged([{ scheme: 'tftbot', privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } }]);
// The HUD sits over a fullscreen game: an uncaught main-process error must be logged,
// not shown as Electron's modal error dialog on top of the game.
let reportFatal: (kind: string, error: unknown) => void = () => {};
if (!smoke) {
  process.on('uncaughtException', error => { console.error('[main] uncaught exception', error); reportFatal('uncaught-exception', error); });
  process.on('unhandledRejection', reason => { console.error('[main] unhandled rejection', reason); reportFatal('unhandled-rejection', reason); });
}
let window: BrowserWindow | null = null;
let overlayWindow: BrowserWindow | null = null;
let augmentWindow: BrowserWindow | null = null;
let liveHud: ReturnType<typeof createLiveHud> | null = null;
if (!smoke && !app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (window?.isMinimized()) window.restore(); window?.show(); window?.focus(); });
  app.whenReady().then(async () => {
    const integrity = app.getAppMetrics().find(metric => metric.pid === process.pid)?.integrityLevel;
    const action = windowsStartup(process.platform, smoke, integrity, process.argv);
    if (action === 'failed') throw new Error('TFTBot 未获得管理员权限，请重新启动并确认 Windows 授权。');
    if (action === 'request') {
      app.releaseSingleInstanceLock();
      await requestWindowsAdmin(app.isPackaged ? null : __filename);
      app.quit();
      return;
    }
    await start(integrity);
  }).catch(async (error) => {
    console.error(error);
    if (!smoke) dialog.showErrorBox('TFTBot 启动失败', String(error?.message ?? error));
    app.exit(1);
  });
}
app.on('window-all-closed', () => app.quit());

function trusted(event: IpcMainEvent | IpcMainInvokeEvent) {
  const url = new URL(event.senderFrame?.url ?? 'about:blank');
  const owned = !!liveHud?.owns(event.sender) || [window?.webContents, overlayWindow?.webContents, augmentWindow?.webContents].includes(event.sender);
  if (!owned || url.protocol !== 'tftbot:' || url.host !== 'app') throw new Error('无效桌面请求');
}

async function runLiveHudSmoke(hud: ReturnType<typeof createLiveHud>, forecast: () => { phase: string },
  reader: Pick<ReturnType<typeof createNativeReader>, 'snapshot' | 'stop'>, setSmokeOverlay: (rows: boolean, augments: boolean) => void) {
  const readTracker = (code: string) => hud.tracker.webContents.executeJavaScript(code);
  const readBattle = (code: string) => hud.battle.webContents.executeJavaScript(code);
  const readRatings = () => readBattle("Array.from(document.querySelectorAll('[data-anchored-rating]')).map(el => [el.dataset.anchoredRating, el.querySelector('b').textContent])");
  const wait = () => new Promise(resolve => setTimeout(resolve, 125));
  let ready = false;
  for (let i = 0; i < 80; i++) {
    ready = forecast().phase === 'ready' &&
      await readTracker("document.querySelector('[data-live-tracker]')?.dataset.complete === 'true'") &&
      await readBattle("Array.from(document.querySelectorAll('[data-player-winrate]')).some(r => r.textContent.includes('%'))") &&
      (await readRatings()).length === 3;
    if (ready) break;
    await wait();
  }
  if (!ready) throw new Error('局内记牌、逐对手胜率或海克斯评级未就绪');
  const ratings = await readRatings();
  const expectedRatings = reader.snapshot().cards.augments.map(card => [card?.id, card?.rating]);
  if (JSON.stringify(ratings) !== JSON.stringify(expectedRatings)) throw new Error('局内海克斯评级和卡片顺序不匹配');
  if (BrowserWindow.getAllWindows().length !== 2 || hud.tracker.isFocusable() || hud.battle.isFocusable()) {
    throw new Error('局内模式存在抢焦点窗口');
  }
  if (!hud.expanded() || hud.tracker.getBounds().height <= 42) throw new Error('记牌器启动时未展开');
  const fees = await readTracker("Array.from(document.querySelectorAll('nav[aria-label=费用筛选] button'), button => button.textContent.trim()).join(',')");
  if (fees !== '1费,2费,3费,4费,5费,7费') throw new Error('记牌器费用筛选项有误');
  async function waitForTier(tier: number, showDetail = false) {
    const expected = shopCatalog.filter(card => card.cost === tier).map(card => card.character_id).sort();
    for (let i = 0; i < 20; i++) {
      const { ids, contentHeight, detail } = await readTracker(`({
        ids: Array.from(document.querySelectorAll('[data-tracker-unit]'), card => card.dataset.trackerUnit),
        contentHeight: Math.ceil(Array.from(document.querySelectorAll('.tracker-toolbar, .grid, .detail'))
          .reduce((height, item) => height + item.getBoundingClientRect().height, 2)),
        detail: document.querySelector('[data-live-tracker-detail]')?.textContent ?? ''
      })`) as { ids: string[]; contentHeight: number; detail: string };
      const height = hud.tracker.getBounds().height;
      if (JSON.stringify([...ids].sort()) === JSON.stringify(expected) && !!detail === showDetail && height === contentHeight) {
        return { unit: ids[0], height, detail };
      }
      await wait();
    }
    throw new Error(`记牌器 ${tier} 费的英雄或窗口高度有误`);
  }
  const oneCost = await waitForTier(1);
  await readTracker("Array.from(document.querySelectorAll('nav button')).find(button => button.textContent.trim() === '7费').click()");
  const sevenCost = await waitForTier(7);
  if (sevenCost.height >= oneCost.height) throw new Error('费用切换后记牌器没有缩短');
  await readTracker("document.querySelector('[data-tracker-unit]').click()");
  const { unit, height, detail } = await waitForTier(7, true);
  if (height <= sevenCost.height || !detail.includes('已拿') || !detail.includes('自有')) throw new Error('目标持牌详情未展开');
  await readTracker("document.querySelector('[data-roll-target]').click()");
  await wait();
  const selected = await readTracker("window.tftDesktop.reroll('snapshot')");
  if (selected.phase !== 'idle' || selected.targets.length !== 1 || selected.targets[0] !== unit ||
    !await readTracker("document.querySelector('[data-tracker-unit] .roll-mark') && document.querySelector('[data-roll-target]').getAttribute('aria-pressed') === 'true'")) {
    throw new Error('自动 D 目标未正确选中');
  }
  if (smokeDir) {
    const expandedCapture = await hud.tracker.webContents.capturePage(undefined, { stayHidden:true, stayAwake:true });
    await fs.writeFile(path.join(smokeDir, 'live-tracker-expanded.png'), expandedCapture.toPNG());
  }
  await readTracker("document.querySelector('[data-tracker-unit]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))");
  await wait();
  if ((await readTracker("window.tftDesktop.reroll('snapshot')")).targets.length) throw new Error('自动 D 目标未取消');
  await readTracker("document.querySelector('[data-live-tracker-detail] button').click()");
  hud.collapse();
  await wait();
  const pinned = await readTracker(`Array.from(document.querySelectorAll('[data-tracked-unit]')).some(r => r.dataset.trackedUnit === ${JSON.stringify(unit)})`);
  if (!pinned || hud.tracker.getBounds().height !== 42) throw new Error('记牌器收起后置顶失效');
  const readBadges = () => readBattle(`Array.from(document.querySelectorAll('[data-player-winrate]'), row => {
    const layer = row.parentElement.getBoundingClientRect();
    const anchorX = layer.left + layer.width * parseFloat(row.style.left) / 100;
    const markerGap = Math.round(anchorX - row.getBoundingClientRect().right);
    const scoreLeft = row.querySelector('.win-rate').getBoundingClientRect().left;
    const alerts = Array.from(row.querySelectorAll('[data-three-star-alert]'), alert => ({ copies: Number(alert.dataset.copies),
      urgent: alert.classList.contains('urgent'), leftOfScore: alert.getBoundingClientRect().right < scoreLeft }));
    return {id:row.dataset.playerWinrate,top:row.style.top,left:row.style.left,text:row.textContent,markerGap,alerts};
  })`);
  const hasAlignedBadge = (rows: Array<{ id: string; top: string; left: string; markerGap: number; alerts: Array<{copies: number; urgent: boolean; leftOfScore: boolean}> }>) =>
    rows.some(row => row.id === '协议对手#002' && row.top === '25%' && row.left === '94%' && row.markerGap >= 24 && row.markerGap <= 48 &&
      row.alerts.length===2 && row.alerts[0].copies===8 && row.alerts[0].urgent && row.alerts[1].copies===7 && !row.alerts[1].urgent && row.alerts.every(alert=>alert.leftOfScore));
  let badge = await readBadges();
  for (let i = 0; i < 20 && !hasAlignedBadge(badge); i++) {
    await wait();
    badge = await readBadges();
  }
  if (!hasAlignedBadge(badge)) {
    throw new Error('对手胜率与三星预警未按身份和画面位置对齐');
  }
  const gameBounds = screen.getPrimaryDisplay().bounds;
  if (hud.battle.getBounds().width !== gameBounds.width) throw new Error('海克斯评级未覆盖完整游戏区域');
  if (smokeDir) {
    const photo = await hud.battle.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
    if (photo.toBitmap()[3] !== 0) throw new Error('对手胜率叠加层背景不透明');
    await fs.writeFile(path.join(smokeDir, 'live-battle.png'), photo.toPNG());
    await fs.writeFile(path.join(smokeDir, 'live-tracker.png'), (await hud.tracker.webContents.capturePage(undefined, {stayHidden:true,stayAwake:true})).toPNG());
    const trackerHeights = { oneCost: oneCost.height, sevenCost: sevenCost.height, detail: height, collapsed: hud.tracker.getBounds().height };
    await fs.writeFile(path.join(smokeDir, 'live-hud-checks.json'), JSON.stringify({ badge, ratings, trackerHeights, pinned, forecast: forecast() }, null, 2));
  }
  setSmokeOverlay(true, false);
  await wait();
  const compactBadge = await readBattle(`(() => {
    const row = Array.from(document.querySelectorAll('[data-player-winrate]')).find(el => el.dataset.playerWinrate === '协议对手#002');
    if (!row || !row.classList.contains('strip')) return null;
    const gap = innerWidth - row.getBoundingClientRect().right - parseFloat(row.style.right) * innerHeight / 100;
    return { gap, top: row.style.top, alerts: row.querySelectorAll('[data-three-star-alert]').length };
  })()`) as { gap: number; top: string; alerts: number } | null;
  if (hud.battle.getBounds().width !== Math.round(gameBounds.height * .36) || (await readRatings()).length ||
    !compactBadge || compactBadge.top !== '25%' || compactBadge.gap < 23 || compactBadge.gap > 49 || compactBadge.alerts !== 2) {
    throw new Error('胜率浮窗缩到右侧后，胜率或三星预警位置有误');
  }
  const offer = reader.snapshot().cards.shop;
  const target = offer.find(card => card && shopCatalog.some(hero => hero.character_id === card.id));
  if (!target) throw new Error('缺少商店高亮测试英雄');
  const toggleTarget = () => readTracker(`window.tftDesktop.reroll('target', ${JSON.stringify(target.id)})`);
  await toggleTarget();
  await wait();
  const shopAligned = await readBattle(`(() => {
    const cells = Array.from(document.querySelectorAll('.shop-target-outlines > div'));
    const opponent = document.querySelector('[data-player-winrate]');
    if (cells.length !== 5 || !opponent || opponent.classList.contains('strip')) return false;
    if (Math.abs(innerWidth / innerHeight - 16 / 9) > .005) return true;
    const scale = innerHeight / 1440;
    return cells.every((cell, i) => {
      const box = cell.getBoundingClientRect();
      const x = innerWidth / 2 + ([729, 998, 1268, 1537, 1806][i] - 1280) * scale;
      return Math.abs(box.left - x) <= 1 && Math.abs(box.right - x - 260 * scale) <= 1 &&
        Math.abs(box.top - 1235 * scale) <= 1 && Math.abs(box.bottom - 1435 * scale) <= 1;
    });
  })()`);
  if (!shopAligned) throw new Error('普通对局的商店五格未对齐或对手胜率被遮挡');
  setSmokeOverlay(false, false);
  await wait();
  const highlights = await readBattle(`Array.from(document.querySelectorAll('[data-shop-highlight]'), el => {
    const rect = el.getBoundingClientRect();
    if (rect.top < innerHeight * .8 || rect.width < 20 || rect.bottom > innerHeight ||
      getComputedStyle(el).pointerEvents !== 'none' || getComputedStyle(el).borderTopWidth !== '3px') return -1;
    return Number(el.dataset.shopHighlight) - 1;
  })`);
  const expected = offer.flatMap((card, i) => card?.id === target.id ? [i] : []);
  if (hud.battle.getBounds().width !== gameBounds.width || JSON.stringify(highlights) !== JSON.stringify(expected)) {
    throw new Error('无对手时商店目标未高亮或位置不正确');
  }
  await toggleTarget();
  await wait();
  if (await readBattle("document.querySelector('[data-shop-highlight]') !== null")) throw new Error('取消目标后高亮未消失');
  setSmokeOverlay(false, true);
  await wait();
  if (await readBattle("document.querySelectorAll('[data-player-winrate]').length") ||
    (await readRatings()).length !== 3 || (!headlessSmoke && !hud.battle.isVisible())) {
    throw new Error('没有对手头像时局内海克斯评级未显示');
  }
  hud.sync(null, false);
  if (hud.tracker.isVisible() || hud.battle.isVisible()) throw new Error('切出游戏后局内浮窗仍可见');
  reader.stop();
  await wait();
  if ((await readRatings()).length) throw new Error('采集停止后局内海克斯评级仍可见');
  console.log('LIVE_HUD_SMOKE_PASS');
}

async function start(integrity?: string) {
  let selectedComp: ReturnType<typeof resolveSelectedComp> = null;
  const nativeSmoke = process.argv.includes('--native-smoke');
  let leaderboard:ReturnType<typeof createLeaderboardService>|null=null;
  let smokeOpponentRows = true, smokeAugments = true;
  const monitorDirectory=path.resolve(process.env.TFTBOT_MONITOR_DIR ||
    path.join(app.isPackaged ? app.getPath('userData') : path.dirname(__dirname), 'live-monitor'));
  const monitor = !smoke ? createLiveMonitor(monitorDirectory,{detailed:developmentMonitor}) : null;
  reportFatal = (kind, error) => { try { monitor?.note('main-error', { kind, message: String((error as Error)?.stack ?? error).slice(0, 4000) }); } catch { /* logging must not throw */ } };
  monitor?.note('app-runtime',{development:developmentMonitor,version:applicationVersion,pid:process.pid,integrity,executable:app.getPath('exe'),appPath:app.getAppPath(),userData:app.getPath('userData'),
    mainSha256:createHash('sha256').update(await fs.readFile(__filename)).digest('hex'),versions:{electron:process.versions.electron,node:process.versions.node,chrome:process.versions.chrome}});
  const battles=createBattleService(value=>{for(const target of [window,overlayWindow,augmentWindow])if(target&&!target.isDestroyed())target.webContents.send('desktop:battle:update',value);liveHud?.send('desktop:battle:update',value);syncAugmentLayer(reader.snapshot());monitor?.note('battle-forecast',value);},developmentMonitor?event=>monitor?.note('decision-diagnostic',event):undefined);
  if(!smoke)battles.warm();
  function notifyReader(native?: ReaderStatus) {
    // Native pushes already contain an isolated snapshot. Only client-only
    // changes need to fetch another one from the reducer.
    const status = reader.snapshot(native);
    publishReader(status);
    monitor?.status(status);
  }
  const clientBoard=!smoke && process.env.LOCALAPPDATA ? createClientBoardReader(path.join(process.env.LOCALAPPDATA,'TFT','Saved','Logs'),notifyReader) : null;
  const nativeReader = createNativeReader(notifyReader, {
    onShop: () => reroll.onShop(),
    onNativeLog: message => monitor?.note('native-overlay', message),
    onPacket: (payload, accepted) => monitor?.packet(payload, accepted),
    cacheRoot: path.join(path.dirname(app.getPath('exe')), 'resources', 'tftbot-native'),
    ...(nativeSmoke ? { testMode: true, channel: process.env.TFTBOT_TEST_CHANNEL } : {}),
  });
  let statsEnabled=false;
  const reader={...nativeReader,
    async start(){if(!clientStatsOnly)return nativeReader.start();statsEnabled=true;return reader.snapshot();},
    stop(){statsEnabled=false;nativeReader.stop();},
    snapshot(status = nativeReader.snapshot()){
      status.gameBounds??=leaderboard?.bounds()??null;
      if(clientStatsOnly && statsEnabled){status.phase='waiting';status.message='等待客户端棋盘快照';}
      return clientBoard?.apply(status)??status;
    }};
  // The client board fallback has no shop. Always check the latest native offer
  // directly, including packets not yet published in the throttled HUD feed.
  function rerollView(state: RerollState) {
    if (!smoke && !liveHud?.rerollRegistered) return { ...state, message: `${rerollShortcut} 已被占用` };
    return state;
  }
  const reroll = createAutoReroll(nativeReader.snapshot,
    () => !smoke && !!liveHud?.active() && !!leaderboard?.foreground(),
    async () => {
      const result = await leaderboard?.pressD() ?? 'failed';
      if (result !== 'busy') monitor?.note('reroll-input', { result });
      return result;
    },
    value => {
      if (liveHud && !liveHud.tracker.isDestroyed()) liveHud.tracker.webContents.send('desktop:reroll:update', rerollView(value));
      monitor?.note('auto-reroll', { ...value });
    });
  let lastLayout = '', lastShopSlots = '';
  app.once('before-quit',()=>clientBoard?.dispose());
  function gameStatus(status: ReturnType<typeof reader.snapshot>) {
    if (leaderboard) status.opponentVision = leaderboard.state();
    else if (liveHudSmoke) {
      if (!smokeAugments) status.cards = { ...status.cards, augments: [] };
      const opponents = status.tracker?.snapshot?.players.filter(p => !p.isLocal && p.health > 0) ?? [];
      status.opponentVision = { round: status.cards.round ?? null, at: Date.now(), message: '测试头像', candidates: [],
        rows: smokeOpponentRows ? opponents.map((p, i) => ({ id: p.name, x: .94, y: .25 + .07 * i })) : [] };
    }
    return status;
  }
  function shopSlots(status: ReaderStatus) {
    const { targets } = reroll.snapshot();
    if (targets.length && !status.cards.augments.some(Boolean)) {
      const native = status.transport === 'original-native' ? status : nativeReader.snapshot();
      return rerollShopSlots(native, targets);
    }
    return [];
  }
  function runtimeStatus(){return gameStatus(reader.snapshot());}
  function updateBattles(status:ReturnType<typeof reader.snapshot>){battles.update(gameStatus(status));}
  function publishReader(status: ReturnType<typeof reader.snapshot>) {
    updateBattles(status);
    for (const target of [window, overlayWindow, augmentWindow]) if (target && !target.isDestroyed()) target.webContents.send('desktop:reader:update', status);
    syncAugmentLayer(status, true);
    liveHud?.send('desktop:reader:update', status);
    liveHud?.status(status.phase==='receiving'?`${trackerShortcut} 记牌器 · Ctrl+Shift+F8 显隐`:status.message);
  }
  const battleFreshnessTimer=setInterval(()=>{const status=runtimeStatus();updateBattles(status);syncAugmentLayer(status);},1000);
  let capturedLiveView = false;
  let lastHudHealth = '';
  const monitorTimer = monitor ? setInterval(async () => {
    monitor.status(reader.snapshot(),true);
    if(developmentMonitor && liveHud && !liveHud.tracker.isDestroyed() && !liveHud.battle.isDestroyed()){
      try {
        const [tracker, percentages] = await Promise.all([
          liveHud.tracker.webContents.executeJavaScript(`(() => {
            const root = document.querySelector('[data-live-tracker]');
            return root && {expanded:root.dataset.expanded,complete:root.dataset.complete,status:root.querySelector('.coverage')?.textContent,
              portraits:Array.from(root.querySelectorAll('[data-tracker-unit] img')).filter(img=>img.complete && img.naturalWidth>0).length};
          })()`),
          liveHud.battle.webContents.executeJavaScript("Array.from(document.querySelectorAll('[data-player-winrate]')).filter(row => row.textContent.includes('%')).length"),
        ]);
        const health = {tracker,trackerVisible:liveHud.tracker.isVisible(),percentages,battleVisible:liveHud.battle.isVisible()};
        const signature = JSON.stringify(health);
        if(signature !== lastHudHealth){lastHudHealth=signature;monitor.note('live-hud-health',health);}
      }catch(error){monitor.note('renderer-health-error',String(error));}
    }
    if(window && !window.isDestroyed() && reader.snapshot().frames>0){
      try {
        const view = await window.webContents.executeJavaScript(`({shop:Array.from(document.querySelectorAll('[data-shop-card]')).map(e=>e.querySelector('strong')?.textContent),augments:Array.from(document.querySelectorAll('[data-live-augment]')).map(e=>e.textContent),trackerReady:document.querySelector('[data-card-tracker]')?.getAttribute('data-ready'),trackerComplete:document.querySelector('[data-card-tracker]')?.getAttribute('data-complete'),boardReady:document.querySelector('.trick')?.getAttribute('data-ready')})`);
        monitor.note('renderer-health',view);
        if(overlayWindow && !overlayWindow.isDestroyed()){
          const overlay=await overlayWindow.webContents.executeJavaScript(`({ready:document.querySelector('[data-game-overlay]')?.getAttribute('data-ready'),slots:Array.from(document.querySelectorAll('[data-overlay-unit]')).map(e=>e.textContent),budget:document.querySelector('[data-overlay-budget]')?.textContent,visible:document.visibilityState})`);
          monitor.note('overlay-health',overlay);
        }
        if(!capturedLiveView && view.shop.length){capturedLiveView=true;await fs.writeFile(path.join(monitorDirectory,'latest-ui.png'),(await window.webContents.capturePage()).toPNG());}
      }catch(error){monitor.note('renderer-health-error',String(error));}
    }
  }, 5000) : null;
  app.once('before-quit', event => { event.preventDefault();leaderboard?.dispose();liveHud?.dispose();clearInterval(battleFreshnessTimer);battles.dispose(); if(monitorTimer) clearInterval(monitorTimer); reader.dispose().then(()=>monitor?.flush()).finally(() => {
    // Cleanup is done. A second app.quit() was seen to stall after will-quit (no
    // 'quit' event), leaving the tray process and single-instance lock alive.
    globalShortcut.unregisterAll();
    app.exit(0);
  }); });
  ipcMain.handle('desktop:battle:snapshot',event=>{trusted(event);return battles.snapshot();});
  ipcMain.handle('desktop:reader:start', async event => { trusted(event); return reader.start(); });
  ipcMain.handle('desktop:reader:stop', event => { trusted(event); reader.stop(); });
  ipcMain.handle('desktop:reader:snapshot', event => {
    trusted(event);
    const status = runtimeStatus();
    return { ...status, rerollSlots: shopSlots(status) };
  });
  const rendererRoot = path.join(__dirname, 'renderer');
  protocol.handle('tftbot', (request) => {
    const url = new URL(request.url);
    const file = path.resolve(rendererRoot, '.' + decodeURIComponent(url.pathname));
    const relative = path.relative(rendererRoot, file);
    if (url.host !== 'app' || relative.startsWith('..') || path.isAbsolute(relative)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  const augmentFile = path.join(app.getPath('userData'), 'metatft-augments.json');
  const client = createMetatftClient({ timeoutMs: 15_000, retries: 1 });
  async function readCachedAugmentTiers() {
    try {
      const cached = parseAugmentTiers(JSON.parse(await fs.readFile(augmentFile, 'utf8')));
      requireCurrentSeason(cached.set);
      return cached;
    } catch { return null; }
  }
  async function fetchAugmentTiers() {
    const [patch, response] = await Promise.all([client.patch(), client.augmentTiers()]);
    const raw = { meta: { patch: `${patch.patch}${patch.b_patch_version ?? ''}`, fetchedAt: new Date().toISOString() }, response };
    const snapshot = parseAugmentTiers(raw);
    requireCurrentSeason(snapshot.set);
    return { raw, snapshot };
  }
  async function cacheAugmentTiers(raw: unknown) {
    await fs.mkdir(path.dirname(augmentFile), { recursive: true });
    await fs.writeFile(augmentFile + '.tmp', JSON.stringify(raw), 'utf8');
    await fs.rename(augmentFile + '.tmp', augmentFile);
  }
  if (liveMode) {
    ipcMain.handle('desktop:reroll', (event, action, id) => {
      trusted(event);
      if (!liveHud || event.sender !== liveHud.tracker.webContents ||
        !['snapshot', 'target', 'clear', 'stop'].includes(action) ||
        (action === 'target' ? typeof id !== 'string' || id.length > 128 : id !== undefined)) {
        throw new Error('无效的自动 D 操作');
      }
      if (action !== 'snapshot') {
        reroll.edit(action, id);
        syncAugmentLayer(reader.snapshot());
      }
      return rerollView(reroll.snapshot());
    });
    ipcMain.handle('desktop:live-tracker', (event, action) => {
      trusted(event);
      if (action === 'snapshot') return liveHud!.expanded();
      if (action === 'collapse') return liveHud!.collapse();
      throw new Error('无效记牌器操作');
    });
    ipcMain.handle('desktop:live-tracker:resize', (event, height) => {
      trusted(event);
      if (!liveHud || event.sender !== liveHud.tracker.webContents || !Number.isSafeInteger(height) || height <= 0) {
        throw new Error('无效记牌器高度');
      }
      liveHud.resizeTracker(height);
    });
    liveHud = createLiveHud(() => { reader.stop(); void reader.start(); }, reroll, smoke, headlessSmoke,
      expanded => monitor?.note('live-tracker-expanded', { expanded }), (event, data) => monitor?.note(event, data));
    await liveHud.ready;
    monitor?.note('live-hud-ready',{tracker:'live-tracker',battle:'live-battle',trackerShortcut,
      rerollShortcut,rerollRegistered:liveHud.rerollRegistered,desktopWindow:false});
    if (!liveHudSmoke) leaderboard = createLeaderboardService(reader.snapshot, () => publishReader(reader.snapshot()),
      detail => monitor?.note('leaderboard', { detail }));
    if (!smoke && !clientStatsOnly) {
      let lastAugmentUpdate = Date.parse(bundledAugmentTiers.updatedAt);
      function applyAugmentTiers(snapshot: AugmentTierSnapshot) {
        const time = Date.parse(snapshot.updatedAt);
        if (!Number.isFinite(time) || time <= lastAugmentUpdate) return false;
        lastAugmentUpdate = time;
        reader.setAugmentTiers(snapshot.augments);
        monitor?.note('augment-tiers', { set: snapshot.set, patch: snapshot.patch, updatedAt: snapshot.updatedAt, rated: snapshot.augments.length });
        return true;
      }
      async function refreshAugmentTiers() {
        try {
          const { raw, snapshot } = await fetchAugmentTiers();
          if (applyAugmentTiers(snapshot)) await cacheAugmentTiers(raw);
        } catch (error) { monitor?.note('augment-tiers-error', String(error)); }
      }
      void readCachedAugmentTiers().then(cached => {
        if (cached) applyAugmentTiers(cached);
        return refreshAugmentTiers();
      });
      const refreshTimer = setInterval(() => void refreshAugmentTiers(), 60 * 60 * 1000);
      app.once('before-quit', () => clearInterval(refreshTimer));
    }
    await reader.start();
    if (liveHudSmoke) {
      await runLiveHudSmoke(liveHud, () => battles.snapshot(), reader, (rows, augments) => {
        smokeOpponentRows = rows;
        smokeAugments = augments;
        notifyReader();
      });
      app.quit();
    }
    return;
  }
  let locked = false, collapsed = false;
  const overlayState = () => ({ visible: !!overlayWindow?.isVisible(), locked, collapsed });
  const publishOverlay = () => { for (const target of [window, overlayWindow]) if (target && !target.isDestroyed()) target.webContents.send('desktop:overlay:state', overlayState()); };
  async function showOverlay() {
    if (!overlayWindow || overlayWindow.isDestroyed()) {
      locked = false; collapsed = false;
      overlayWindow = new BrowserWindow({ title: 'TFTBot · 局内记牌器', width: 584, height: selectedComp ? 248 : 192, minWidth: 584, minHeight: 42, frame: false, transparent: true, backgroundColor: '#00000000', alwaysOnTop: true, skipTaskbar: true, show: false, webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: !smoke } });
      overlayWindow.setMenu(null);
      overlayWindow.setAlwaysOnTop(true, 'screen-saver');
      overlayWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      overlayWindow.webContents.on('will-navigate', (event, url) => { if (!url.startsWith('tftbot://app/')) event.preventDefault(); });
      overlayWindow.once('closed', () => { overlayWindow = null; publishOverlay(); });
      await overlayWindow.loadURL('tftbot://app/index.html#overlay');
    }
    if(!headlessSmoke)overlayWindow.showInactive(); publishOverlay();
    if (reader.snapshot().phase === 'stopped') await reader.start();
  }
  function lockOverlay(value: boolean) { locked = value; overlayWindow?.setIgnoreMouseEvents(value, { forward: true }); publishOverlay(); }
  ipcMain.handle('desktop:overlay', async (event, action) => {
    trusted(event);
    if (action === 'show') await showOverlay();
    else if (action === 'hide') overlayWindow?.hide();
    else if (action === 'lock' || action === 'unlock') lockOverlay(action === 'lock');
    else if (action === 'collapse' || action === 'expand') { collapsed = action === 'collapse'; overlayWindow?.setSize(584, collapsed ? 42 : selectedComp ? 248 : 192); }
    else if (action !== 'snapshot') throw new Error('无效浮窗操作');
    publishOverlay(); return overlayState();
  });
  // F8 restores a hidden overlay; Ctrl+Shift+F8 recovers mouse interaction after locking.
  if (!smoke) {
    globalShortcut.register('F8', () => { if (overlayWindow?.isVisible()) { overlayWindow.hide(); publishOverlay(); } else void showOverlay(); });
    globalShortcut.register('CommandOrControl+Shift+F8', () => lockOverlay(!locked));
  }
  app.once('will-quit', () => globalShortcut.unregisterAll());
  function syncAugmentLayer(status: ReturnType<typeof reader.snapshot>, publishing = false) {
    if (liveHud) {
      const local = status.tracker?.snapshot?.players.find(p => p.isLocal);
      const gameActive = liveHudSmoke ? status.phase === 'receiving' && !!local && local.health > 0
        // If the PowerShell helper cannot run at all, fall back to the native window bounds.
        : (leaderboard?.available() === false ? !!status.gameBounds : leaderboard?.foreground()) && (!local || local.health > 0);
      const bounds = !gameActive ? null : liveHudSmoke ? screen.getPrimaryDisplay().bounds
        : status.gameBounds ? screen.screenToDipRect(null, status.gameBounds) : null;
      const rows=gameStatus(status).opponentVision?.rows.length??0;
      const hasAugments = status.phase === 'receiving' && status.cards.augments.some(Boolean);
      reroll.sync(status);
      status.rerollSlots = shopSlots(status);
      const slots = status.rerollSlots.join(',');
      const fullWidth = hasAugments || !!slots;
      liveHud.sync(bounds, rows > 0 || fullWidth, fullWidth);
      // Target edits and stale offers can change the highlights without a new frame.
      if (!publishing && slots !== lastShopSlots && !liveHud.battle.isDestroyed()) {
        liveHud.battle.webContents.send('desktop:reader:update', status);
      }
      lastShopSlots = slots;
      if(developmentMonitor){
        const layout=JSON.stringify([!!bounds,rows,hasAugments,liveHud.battle.isVisible()]);
        if(layout!==lastLayout){lastLayout=layout;monitor?.note('hud-layout',{gameVisible:!!bounds,rows,hasAugments,battleVisible:liveHud.battle.isVisible()});}
      }
      return;
    }
    if (!augmentWindow || augmentWindow.isDestroyed()) return;
    const bounds = nativeSmoke ? screen.getPrimaryDisplay().bounds : status.gameBounds ? screen.screenToDipRect(null, status.gameBounds) : null;
    const shopVisible=status.cards.shopVisible!==false;
    const hasContent = !!status.opponentVision?.rows.length || battles.snapshot().weightSource!=='uniform' || status.cards.augments.some(Boolean) || shopVisible && !!selectedComp && status.cards.shop.some(c=>c && highlightedCompUnits(selectedComp).includes(c.id));
    if (!bounds || !hasContent || ['error','stopped','waiting'].includes(status.phase)) { augmentWindow.hide(); return; }
    const prev = augmentWindow.getBounds();
    if (['x','y','width','height'].some(k => prev[k as keyof typeof prev] !== bounds[k as keyof typeof bounds])) augmentWindow.setBounds(bounds);
    if(!headlessSmoke)augmentWindow.showInactive();
  }
  const storage = createFileStorage(path.join(app.getPath('userData'), 'preferences.json'));
  if(process.argv.includes('--clear-selection'))await storage.removeItem('tftbot:desktop:selected-comp');
  try { selectedComp = resolveSelectedComp(await storage.getItem('tftbot:desktop:selected-comp')); } catch { /* stale season selection */ }
  const publishSelectedComp=()=>{updateBattles(runtimeStatus());if(overlayWindow&&!overlayWindow.isDestroyed()&&!collapsed)overlayWindow.setSize(584,selectedComp?248:192);for(const target of [window,overlayWindow,augmentWindow])if(target && !target.isDestroyed())target.webContents.send('desktop:comp:update',selectedComp);syncAugmentLayer(runtimeStatus());};
  ipcMain.handle('desktop:comp:get', event => { trusted(event); return selectedComp; });
  ipcMain.handle('desktop:comp:select', async (event,key) => {
    trusted(event);
    if(key!==null && (typeof key!=='string' || key.length>256))throw new Error('阵容参数无效');
    const next=resolveSelectedComp(key);
    await storage.setItem('tftbot:desktop:selected-comp',next?.key??'');selectedComp=next;
    publishSelectedComp();
    monitor?.note('selected-comp',selectedComp);
    syncAugmentLayer(reader.snapshot());
    return selectedComp;
  });
  ipcMain.handle('desktop:storage', async (event, action, key, value) => {
    trusted(event);
    if (action === 'get') return storage.getItem(key);
    if (action === 'set') return storage.setItem(key, value);
    if (action === 'remove') return storage.removeItem(key);
    throw new Error('无效存储操作');
  });
  ipcMain.handle('desktop:augments', async (event, cachedOnly) => {
    trusted(event);
    if (cachedOnly === true) return readCachedAugmentTiers();
    const { raw, snapshot } = await fetchAugmentTiers();
    await cacheAugmentTiers(raw);
    return snapshot;
  });
  ipcMain.handle('desktop:recording', async (event) => {
    trusted(event);
    const result = await dialog.showOpenDialog(window!, { title: '打开对局事件录像', properties: ['openFile'], filters: [{ name: '对局录像', extensions: ['jsonl'] }] });
    if (result.canceled || !result.filePaths[0]) return null;
    const file = result.filePaths[0];
    if ((await fs.stat(file)).size > 5_000_000) throw new Error('录像超过 5 MB，请裁剪后导入');
    return { name: path.basename(file), text: await fs.readFile(file, 'utf8') };
  });
  ipcMain.handle('desktop:pin', (event, enabled) => { trusted(event); window!.setAlwaysOnTop(enabled === true); });
  window = new BrowserWindow({
    title: developmentMonitor?'TFTBot · 开发记录版':'TFTBot · 云顶助手', width: 1440, height: 960, minWidth: 1080, minHeight: 720,
    backgroundColor: '#242422', show: false, autoHideMenuBar: true,
    titleBarStyle:'hidden',titleBarOverlay:{color:'#1e1e1c',symbolColor:'#b6b3a8',height:44},
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: !smoke },
  });
  window.once('closed', () => { overlayWindow?.close(); augmentWindow?.close(); app.quit(); });
  if(developmentMonitor)window.on('page-title-updated',event=>{event.preventDefault();window?.setTitle('TFTBot · 开发记录版');});
  window.setMenu(null);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (!url.startsWith('tftbot://app/')) event.preventDefault(); });
  window.webContents.on('render-process-gone', (_event, details) => { console.error('renderer stopped:', details.reason); monitor?.note('renderer-stopped',details); });
  window.webContents.on('console-message', (details) => { if (details.level === 'error') console.error('[renderer]', details.message);if(developmentMonitor)monitor?.note('renderer-console',{level:details.level,message:details.message,line:details.lineNumber,source:details.sourceId}); });
  window.on('unresponsive',()=>monitor?.note('window-unresponsive',{}));
  window.on('responsive',()=>monitor?.note('window-responsive',{}));
  augmentWindow = new BrowserWindow({ title: 'TFTBot · 海克斯卡片评级', ...screen.getPrimaryDisplay().bounds, frame: false, transparent: true, backgroundColor: '#00000000', alwaysOnTop: true, skipTaskbar: true, focusable: false, movable: false, resizable: false, show: false, webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: !smoke } });
  augmentWindow.setAlwaysOnTop(true, 'screen-saver');
  augmentWindow.setIgnoreMouseEvents(true, { forward: true });
  augmentWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  augmentWindow.webContents.on('will-navigate', (event, url) => { if (!url.startsWith('tftbot://app/')) event.preventDefault(); });
  await augmentWindow.loadURL('tftbot://app/index.html#augment-overlay');
  const timeout = smoke ? setTimeout(() => { console.error('DESKTOP_SMOKE_TIMEOUT'); app.exit(1); }, 30_000) : null;
  ipcMain.once('desktop:ready', async (event, report) => {
    trusted(event);
    if (!smoke) {
      if(process.argv.includes('--background'))window!.showInactive();else{window!.show(); window!.focus();}
      if (process.argv.includes('--reader')) {
        await window!.webContents.executeJavaScript(`document.querySelector('[data-nav="board"]').click()`);
        await reader.start();
      }
      if (process.argv.includes('--overlay')) await showOverlay();
      return;
    }
    try {
      if (!(report?.comps > 0 && report?.champions > 0 && report?.augments > 0)) throw new Error('桌面数据或界面未加载');
      // Vue can mount before remote images finish; do not quit while loadURL is pending.
      if (window!.webContents.isLoadingMainFrame()) await new Promise<void>(resolve => window!.webContents.once('did-finish-load', () => resolve()));
      if (smokeDir) {
        await fs.mkdir(smokeDir, { recursive: true });
        await fs.writeFile(path.join(smokeDir, 'desktop-ready.json'), JSON.stringify(report, null, 2));
        if(!headlessSmoke)window!.showInactive();
        await new Promise((resolve) => setTimeout(resolve, 300));
        await fs.writeFile(path.join(smokeDir, 'desktop.png'), (await window!.webContents.capturePage()).toPNG());
        const initial = await window!.webContents.executeJavaScript(`({
          cards: document.querySelectorAll('article[data-comp]').length,
          chinese: [...document.querySelectorAll('.comp-title strong')].every(n => n.textContent.trim() && !/(?:DA_|TFT\\d+_)|名称待更新/.test(n.textContent)),
          historicalSwitcher: !!document.querySelector('select[aria-label="赛季"]')
        })`);
        if (!initial.cards || !initial.chinese || initial.historicalSwitcher) throw new Error('MetaTFT 阵容、中文名称或最新赛季约束未生效');
        for (const page of ['augments', 'board', 'settings', 'comps']) {
          await window!.webContents.executeJavaScript(`document.querySelector('[data-nav="${page}"]').click()`);
          await new Promise(resolve => setTimeout(resolve, 150));
          await window!.webContents.executeJavaScript(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
          const visible = await window!.webContents.executeJavaScript(`!!document.querySelector('[data-nav="${page}"].current') && !!document.querySelector('.desktop-content')?.textContent.trim()`);
          if (!visible) throw new Error(`桌面页面 ${page} 未显示`);
          if(page==='settings'){
            const layout=await window!.webContents.executeJavaScript(`(()=>{const panel=document.querySelector('[data-settings]'),content=document.querySelector('.desktop-content');return {ready:!!panel,display:panel?getComputedStyle(panel).display:null,overflow:content.scrollWidth>content.clientWidth+2};})()`);
            if(!layout.ready||layout.display!=='grid'||layout.overflow)throw Error('设置页面布局或内容异常：'+JSON.stringify(layout));
            await fs.writeFile(path.join(smokeDir,'settings-layout.json'),JSON.stringify(layout,null,2));
          }
          if(page==='settings')await fs.writeFile(path.join(smokeDir,page+'.png'),(await window!.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());
          if (page === 'augments') {
            const count = await window!.webContents.executeJavaScript(`document.querySelectorAll('[data-rating]').length`);
            if (count !== report.augments) throw new Error('海克斯评级页未加载');
            await fs.writeFile(path.join(smokeDir, 'augments.png'), (await window!.webContents.capturePage()).toPNG());
          }
        }
        await fs.writeFile(path.join(smokeDir, 'ui-checks.json'), JSON.stringify(initial, null, 2));
        if (nativeSmoke) {
          await window!.webContents.executeJavaScript(`document.querySelector('[data-nav="comps"]').click()`);
          await new Promise(resolve => setTimeout(resolve, 50));
          await window!.webContents.executeJavaScript(`document.querySelector('[data-pick-comp]').click()`);
          await new Promise(resolve => setTimeout(resolve, 80));
          if (!selectedComp) throw new Error('选用阵容未同步到主进程');
          await window!.webContents.executeJavaScript(`document.querySelector('[data-nav="board"]').click()`);
          await new Promise(resolve => setTimeout(resolve, 100));
          await window!.webContents.executeJavaScript(`document.querySelector('[data-reader-start]').click()`);
          let received = false;
          for (let attempt = 0; attempt < 40; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 150));
            received = await window!.webContents.executeJavaScript(`document.querySelectorAll('[data-shop-card]').length === 5 && document.querySelectorAll('[data-live-augment]').length === 3 && document.querySelector('[data-card-tracker]')?.dataset.complete === 'true' && document.querySelector('[data-roll-estimate]')?.textContent.includes('金币')`);
            if (received) break;
          }
          if (!received || !reader.snapshot().testMode) throw new Error('原生 IPC -> 桌面识别链路失败');
          await fs.writeFile(path.join(smokeDir, 'recognition.json'), JSON.stringify(reader.snapshot(), null, 2));
          await fs.writeFile(path.join(smokeDir, 'recognition.png'), (await window!.webContents.capturePage()).toPNG());
          await window!.webContents.executeJavaScript(`document.querySelector('[data-card-tracker]').scrollIntoView({block:'start'})`);
          await new Promise(resolve => setTimeout(resolve, 100));
          await fs.writeFile(path.join(smokeDir, 'tracker.png'), (await window!.webContents.capturePage()).toPNG());
          const trackerCheck = await window!.webContents.executeJavaScript(`({rows:document.querySelectorAll('[data-tracker-hero]').length,text:document.querySelector('[data-card-tracker]').textContent})`);
          if (trackerCheck.rows !== shopCatalog.length || !trackerCheck.text.includes('测试玩家#001 ×4')) throw new Error('记牌器星级合并或全英雄展示失败');
          await showOverlay();
          let overlayReady = false;
          for (let i = 0; i < 30; i++) {
            await new Promise(resolve => setTimeout(resolve, 100));
            overlayReady = await overlayWindow!.webContents.executeJavaScript(`document.querySelector('[data-game-overlay]')?.dataset.ready === 'true' && document.querySelectorAll('[data-overlay-unit]').length > 0`);
            if (overlayReady) break;
          }
          if (!overlayReady || !overlayWindow!.isAlwaysOnTop() || overlayWindow!.isVisible() !== !headlessSmoke) throw new Error('局内浮窗数据同步或置顶失败');
          const availableId=reader.snapshot().cards.shop.find(c=>c?.known)!.id;
          await overlayWindow!.webContents.executeJavaScript(`Array.from(document.querySelectorAll('[data-overlay-unit]')).find(e=>e.dataset.overlayUnit===${JSON.stringify(availableId)}).click()`);
          for(let i=0;i<20;i++){if(await overlayWindow!.webContents.executeJavaScript(`!!document.querySelector('[data-current-shop-copy]')`))break;await new Promise(resolve=>setTimeout(resolve,50));}
          const directCopy=await overlayWindow!.webContents.executeJavaScript(`({text:document.querySelector('[data-overlay-budget]')?.textContent,overflow:document.documentElement.scrollWidth>innerWidth})`);
          if(!directCopy.text?.includes('无需刷新')||directCopy.text.includes('平均刷新')||directCopy.text.includes('90%')||directCopy.overflow)throw Error('当前商店副本仍被显示为未来刷牌预算');
          await overlayWindow!.webContents.executeJavaScript(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
          await new Promise(resolve=>setTimeout(resolve,100));
          await fs.writeFile(path.join(smokeDir,'shop-copy-overlay.png'),(await overlayWindow!.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());
          await overlayWindow!.webContents.executeJavaScript(`document.querySelector('[aria-label="关闭英雄详情"]').click()`);
          console.log('CURRENT_SHOP_COPY_SMOKE_PASS');
          const visibleShop=new Set(reader.snapshot().cards.shop.flatMap(c=>c?.known?[c.id]:[]));
          const futureId=selectedComp!.units.find(id=>!visibleShop.has(id)&&(dataset.characterById(id)?.cost??99)<=3);
          if(!futureId)throw Error('测试阵容缺少尚未在商店中的低费目标');
          await overlayWindow!.webContents.executeJavaScript(`Array.from(document.querySelectorAll('[data-overlay-unit]')).find(e=>e.dataset.overlayUnit===${JSON.stringify(futureId)}).click()`);
          await overlayWindow!.webContents.executeJavaScript(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
          await new Promise(resolve=>setTimeout(resolve,100));
          const futureCopy=await overlayWindow!.webContents.executeJavaScript(`({text:document.querySelector('[data-overlay-budget]')?.textContent,gold:document.querySelector('[data-overlay-budget] .gold-line b')?.textContent})`);
          if(!futureCopy.text?.includes('平均刷新')||!futureCopy.gold||futureCopy.text.includes('无需刷新'))throw Error('未来下一张的刷牌预算未显示');
          await fs.writeFile(path.join(smokeDir,'future-roll-overlay.png'),(await overlayWindow!.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());
          await overlayWindow!.webContents.executeJavaScript(`document.querySelector('[aria-label="关闭英雄详情"]').click()`);
          console.log('FUTURE_ROLL_SMOKE_PASS');
          for(let i=0;i<40&&battles.snapshot().phase!=='ready';i++)await new Promise(resolve=>setTimeout(resolve,100));
          const forecast=battles.snapshot();
          if(forecast.phase!=='ready'||forecast.coverage!==1||forecast.winRate===null||forecast.opponents.length!==1)throw new Error('原生棋盘→本地模型→全场加权胜率失败：'+JSON.stringify(forecast));
          await fs.writeFile(path.join(smokeDir,'battle-forecast.json'),JSON.stringify(forecast,null,2));
          console.log('BATTLE_FORECAST_SMOKE_PASS');
          const anchored = await augmentWindow!.webContents.executeJavaScript(`({width:innerWidth,ratings:Array.from(document.querySelectorAll('[data-anchored-rating]')).map(e=>{const r=e.getBoundingClientRect();return {rating:e.querySelector('b').textContent,center:(r.left+r.right)/2};})})`);
          const highlights = await augmentWindow!.webContents.executeJavaScript(`document.querySelectorAll('[data-shop-highlight]').length`);
          if (!highlights) throw new Error('选用阵容未高亮游戏商店目标卡');
          if (anchored.ratings.length !== 3 || augmentWindow!.isVisible() !== !headlessSmoke || augmentWindow!.isFocusable()) throw new Error('海克斯独立透明叠加层失败');
          await fs.writeFile(path.join(smokeDir,'anchor-geometry.json'),JSON.stringify(anchored,null,2));
          if (anchored.ratings.some((r:{center:number},i:number)=>Math.abs(r.center/anchored.width - (.145+.71*(i+.5)/3))>.003)) throw new Error('海克斯评级三列锚点偏移');
          const augmentCapture = await augmentWindow!.webContents.capturePage();
          if (augmentCapture.toBitmap()[3] !== 0) throw new Error('海克斯叠加层背景不透明');
          await fs.writeFile(path.join(smokeDir, 'augment-overlay.png'), augmentCapture.toPNG());
          await fs.writeFile(path.join(smokeDir, 'overlay.png'), (await overlayWindow!.webContents.capturePage()).toPNG());
          await overlayWindow!.webContents.executeJavaScript(`window.tftDesktop.overlay('collapse')`);
          if (overlayWindow!.getSize()[1] !== 42) throw new Error('浮窗收起失败');
          await overlayWindow!.webContents.executeJavaScript(`window.tftDesktop.overlay('expand')`);
          await overlayWindow!.webContents.executeJavaScript(`window.tftDesktop.overlay('lock')`);
          if (!locked) throw new Error('浮窗穿透失败');
          await window!.webContents.executeJavaScript(`window.tftDesktop.overlay('unlock')`);
          if (locked) throw new Error('主窗口恢复浮窗交互失败');
          await window!.webContents.executeJavaScript(`window.tftDesktop.overlay('hide')`);
          if (overlayWindow!.isVisible()) throw new Error('浮窗隐藏失败');
          console.log('OVERLAY_SMOKE_PASS');
          console.log('NATIVE_RECOGNITION_SMOKE_PASS');
        }
        if (process.argv.includes('--provider-smoke')) {
          await window!.webContents.executeJavaScript(`document.querySelector('[data-nav="board"]').click()`);
          await new Promise(resolve => setTimeout(resolve, 100));
          await window!.webContents.executeJavaScript(`document.querySelector('[data-reader-start]').click()`);
          for (let attempt = 0; attempt < 60; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 150));
            if (reader.snapshot().message.includes('原生检测服务已连接')) break;
            if (reader.snapshot().phase === 'error') throw new Error(reader.snapshot().message);
          }
          if (!reader.snapshot().message.includes('原生检测服务已连接')) throw new Error('原版采集服务握手超时');
          await fs.writeFile(path.join(smokeDir, 'provider.json'), JSON.stringify(reader.snapshot(), null, 2));
          console.log('ORIGINAL_PROVIDER_HANDSHAKE_PASS');
        }
      }
      console.log('DESKTOP_SMOKE_PASS', JSON.stringify(report));
      if (timeout) clearTimeout(timeout);
      app.quit();
    } catch (error) { console.error(error); app.exit(1); }
  });
  window.once('ready-to-show', () => { if (!smoke && !process.argv.includes('--background')) window!.show(); });
  await window.loadURL('tftbot://app/index.html');
}
