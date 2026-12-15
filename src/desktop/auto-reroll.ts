import { freshReader } from '../game/reader-freshness';
import { shopCatalog } from '../game/shop-mechanics';
import type { ReaderStatus } from '../recognition/status';

export interface RerollState {
  targets: string[];
  phase: 'idle' | 'rolling' | 'buying';
  hits: string[];
  message: string;
}
export type RerollResult = 'sent' | 'busy' | 'failed';
const catalog = new Set(shopCatalog.map(card => card.character_id));
const minPressGapMs = 250, settleMs = 100, busyRetryMs = 12, responseMs = 2500;
type Shop = Array<string | null>;

function shopFeedReady(status: ReaderStatus, now: number) {
  if (status.transport !== 'original-native' || status.phase !== 'receiving') return false;
  if (freshReader(status, now)) return true;
  // Tockers preparation can sit idle with no game deltas. The native reader
  // still reports the game window every 500 ms. Each D still needs a new offer.
  const { cards, nativeWindowAt, lastFrameAt, scoreboard } = status;
  if (!status.gameBounds || nativeWindowAt === undefined || now < nativeWindowAt || now - nativeWindowAt > 1500 ||
    lastFrameAt === null || !Number.isFinite(lastFrameAt) || lastFrameAt > now ||
    cards.shopVisible === false || cards.tockers === false) return false;
  if (cards.tockers && cards.shopVisible) return true;
  // A mid-round reconnect may miss both one-shot events. Only accept a live
  // single-player board that has kept updating since this session's shop frame.
  const players = cards.scoreboardPlayers;
  return (!cards.round || cards.tockers === true) && !status.tracker?.snapshot?.players.some(p => !p.isLocal) &&
    players?.length === 1 && players[0].index === 0 && scoreboard?.phase === 'receiving' &&
    scoreboard.frames >= 2 && scoreboard.lastFrameAt !== null && scoreboard.lastFrameAt > lastFrameAt &&
    now >= scoreboard.lastFrameAt && now - scoreboard.lastFrameAt <= 5000;
}

/** Keep slot positions (including duplicates) even when auto D is off. */
export function rerollShopSlots(status: ReaderStatus, targets: readonly string[]) {
  const { cards } = status;
  if (!targets.length || !shopFeedReady(status, Date.now()) || cards.shopVisible === false ||
    cards.augments.some(Boolean) || cards.shop.length !== 5) return [];
  return cards.shop.flatMap((card, i) => card?.known && targets.includes(card.id) ? [i] : []);
}

/** Only the main-process hotkey can start a run. The renderer can edit targets or stop. */
export function createAutoReroll(
  read: () => ReaderStatus,
  foreground: () => boolean,
  pressD: () => Promise<RerollResult>,
  changed: (value: RerollState) => void,
) {
  let state: RerollState = { targets: [], phase: 'idle', hits: [], message: '' };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wake: (() => void) | undefined;
  function onShop() {
    // Finish committing the native frame (phase and timestamp) before reading it.
    if (wake) queueMicrotask(wake);
  }
  let generation = 0, roster = '', match = '', nextPressAt = 0;
  function update(phase: RerollState['phase'], message = '', hits: string[] = [], targets = state.targets) {
    if (state.phase === phase && state.message === message && targets === state.targets
      && hits.length === state.hits.length && hits.every((id, i) => id === state.hits[i])) return;
    state = { targets, phase, hits, message };
    changed(state);
  }
  function stop(message = '', targets = state.targets) {
    generation++;
    wake = undefined;
    clearTimeout(timer);
    update('idle', message, [], targets);
  }
  function sync(status: ReaderStatus) {
    const players = status.tracker?.snapshot?.players;
    const names = players?.map(p => p.name).sort().join('|');
    if ((names && roster && names !== roster) || (status.matchId && match && status.matchId !== match)) {
      stop('', []);
    }
    if (names) roster = names;
    if (status.matchId) match = status.matchId;
    if (state.phase !== 'idle' && (!foreground() || status.phase !== 'receiving'
      || players?.some(p => p.isLocal && p.health <= 0))) stop('已停止');
  }
  function edit(action: 'target' | 'clear' | 'stop', id?: string) {
    if (action === 'stop') return stop('已停止');
    if (action === 'clear') return stop('', []);
    if (action !== 'target' || !id || !catalog.has(id)) throw new Error('无效的自动 D 目标');
    const targets = state.targets.includes(id) ? state.targets.filter(value => value !== id) : [...state.targets, id];
    stop(state.phase === 'idle' ? '' : '目标已改，已停止', targets);
  }
  function toggle() {
    if (state.phase !== 'idle') return stop('已停止');
    if (!state.targets.length) return stop('请先选择目标');
    const token = ++generation;
    const round = read().cards.round;
    let purchase: Shop | undefined;
    let pending: string | undefined;
    let observed = '', readyAt = 0, deadline = 0;
    let sending = false, shopDuringSend = false;

    async function check() {
      // Shop events wake us immediately. The fallback checks liveness and timeouts.
      let delay = 100;
      const status = read(), now = Date.now(), cards = status.cards;
      if (!foreground()) return stop('游戏不在前台');
      if (!cards.shop.length && (status.phase === 'connected' || status.phase === 'receiving')) {
        return stop('等商店更新后再按快捷键');
      }
      if (status.testMode || !shopFeedReady(status, now)) return stop('原生采集未就绪');
      if (status.tracker?.snapshot?.players.some(p => p.isLocal && p.health <= 0)) return stop('对局已结束');
      if (round !== cards.round) return stop('回合已切换');
      if (cards.shopVisible === false || cards.augments.some(Boolean)) return stop('商店已隐藏');
      if (!cards.shopReady || cards.shop.length !== 5 || !cards.shop.every(c => c === null || (c.known && catalog.has(c.id)))) {
        return stop('商店识别不完整');
      }
      const shop = cards.shop.map(c => c?.id ?? null);
      const key = shop.join('|');
      const hits = shop.filter((id): id is string => !!id && state.targets.includes(id));
      // A purchase only empties slots. A replacement is a different offer,
      // even if it happens to remove every target we were waiting for.
      if (purchase && shop.some((id, i) => id !== null && id !== purchase?.[i])) return stop('商店已更换');
      if (hits.length) {
        purchase = shop;
        pending = undefined;
        observed = '';
        update('buying', '', hits);
      } else if (pending && (key === pending || shop.includes(null))) {
        // Gold, board, duplicate offers and transient empty slots cannot acknowledge D.
        observed = '';
        if (now >= deadline) return stop('商店未更新');
      } else {
        if (!purchase && !shop.some(Boolean)) return stop('商店为空');
        update('rolling');
        if (key !== observed) {
          observed = key;
          // Overlap the rate limit with the wait for a stable shop. A slow
          // response still gets the full recheck window before another D.
          readyAt = Math.max(nextPressAt, now + settleMs);
          // Keep the previous offer and deadline until the new offer survives the recheck.
          if (!pending) deadline = readyAt + responseMs;
        }
        if (now < readyAt) {
          delay = readyAt - now;
        } else {
          if (cards.gold == null || !Number.isSafeInteger(cards.gold)) return stop('金币未同步');
          if (cards.gold < 2) return stop('金币不足');
          if (now >= deadline) return stop('按键等待超时');
          sending = true;
          const result = await pressD();
          sending = false;
          if (token !== generation) return;
          if (result === 'failed') return stop('未能发送 D');
          if (result === 'sent') {
            const sentAt = Date.now();
            nextPressAt = sentAt + minPressGapMs;
            pending = key;
            purchase = undefined;
            deadline = sentAt + responseMs;
          } else {
            delay = busyRetryMs;
          }
          if (shopDuringSend) { shopDuringSend = false; delay = 0; }
        }
      }
      timer = setTimeout(tick, delay);
    }
    function tick() {
      if (token !== generation) return;
      if (sending) { shopDuringSend = true; return; }
      clearTimeout(timer);
      void check().catch(() => { if (token === generation) stop('自动 D 异常'); });
    }
    wake = tick;
    tick();
  }
  return { snapshot: () => state, toggle, edit, sync, stop, onShop };
}
