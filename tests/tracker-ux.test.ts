import { afterEach, expect, it, vi } from 'vitest';
import { compile, createRenderer, nextTick, ssrContextKey } from 'vue';
import { parse } from 'vue/compiler-sfc';
import Tracker from '../src/desktop/LiveTrackerApp.vue';
import source from '../src/desktop/LiveTrackerApp.vue?raw';
import type { RerollState } from '../src/desktop/auto-reroll';
import type { ReaderStatus } from '../src/recognition/status';
import * as pool from '../src/game/cardTracker';
import { createTrackerHoldings, liveTracker, trackerBook } from '../src/game/live-tracker';
import { shopAvailabilityIndex } from '../src/game/shop-availability';
import { shopCatalog } from '../src/game/shop-mechanics';
import { buildSnapshot } from '../src/game/roster';
import { find, host, node } from './helpers/renderer';

// Vitest loads the SFC in SSR mode. Reuse its setup and compile the client template for the memory host.
const render = compile(parse(source).descriptor.template!.content);
const id = shopCatalog.find(c => c.cost === 1)!.character_id;
const roster = Array.from({ length: 8 }, (_, i) => ({ summoner: '玩家' + i, health: 100 - i, is_locale: !i }));
function frame(level = 1): ReaderStatus {
  const snapshot = buildSnapshot(roster, roster.map((p, i) => ({
    ...p, champions: i === 1 ? [{ name: id, level }] : [],
  })));
  const card = { id, known: true, name: '棋子' };
  return { phase: 'receiving', message: '', transport: 'original-native', testMode: true,
    lastFrameAt: Date.now(), frames: 1, tracker: { revision: 1, snapshot },
    cards: { shop: [card, card, null, null, null], shopReady: true, augments: [], augmentsReady: false, pickedAugment: null } };
}
const flush = async () => { for (let i = 0; i < 5; i++) await nextTick(); };
let unmount: () => void;
afterEach(() => { unmount?.(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function mount() {
  vi.useFakeTimers({ now: 100000 });
  let read!: (s: ReaderStatus) => void, expand!: (e: boolean) => void, roll!: (s: RerollState) => void;
  const reroll = vi.fn(async () => ({ targets: [], phase: 'idle', hits: [], message: '' }));
  const bridge = {
    onReader(cb: typeof read) { read = cb; return () => {}; },
    onLiveTracker(cb: typeof expand) { expand = cb; return () => {}; },
    onReroll(cb: typeof roll) { roll = cb; return () => {}; },
    readerSnapshot: async () => frame(), liveTracker: async () => true, reroll,
  };
  vi.stubGlobal('window', { tftDesktop: bridge });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  const root = node();
  const app = createRenderer(host).createApp({
    setup: (_, context) => ({ ...Tracker.setup!({}, context) }), render,
  });
  app.provide(ssrContextKey, { modules: new Set() });
  app.mount(root);
  unmount = () => app.unmount();
  await flush();
  const entry = (unit = id) => find(root, n => n.props['data-tracker-unit'] === unit)!;
  const button = (text: string) => find(root, n => n.type === 'button' && n.text.trim() === text)!;
  const count = () => find(entry(), n => n.type === 'b')!.text;
  const ids = () => find(root, n => n.props.class === 'grid')!.children
    .map(n => n.props['data-tracker-unit']).filter(Boolean);
  return { root, entry, count, ids, button, read, expand, roll, reroll };
}

it('取消拖拽后恢复亮度，外部拖入不能重排', async () => {
  const { entry, root } = await mount();
  entry().props.onDragstart({});
  await nextTick();
  expect(entry().props.class).toContain('dragging');
  entry().props.onDragend?.({});
  await nextTick();
  expect(entry().props.class).not.toContain('dragging');
  find(root, n => n.props['data-tracker-unit'] && n !== entry())!.props.onDrop({ preventDefault() {} });
  expect(localStorage.setItem).not.toHaveBeenCalled();
});

it('收起时收到持牌变化，再展开立刻显示最新数字', async () => {
  const { read, expand, count } = await mount();
  expect(count()).toBe('1');
  expand(false);
  await nextTick();
  read(frame(2));
  await nextTick();
  expand(true);
  await nextTick();
  expect(count()).toBe('3');
});

it('恰好在有效期末尾收到帧，下一毫秒清空持牌和商店', async () => {
  const { read, entry, count, root } = await mount();
  entry().props.onClick();
  read({ ...frame(), lastFrameAt: Date.now() - 15000 });
  await nextTick();
  expect(find(root, n => n.text.includes('当前商店 2 张'))).toBeDefined();
  await vi.advanceTimersByTimeAsync(1);
  expect(find(root, n => n.text.includes('当前商店'))?.text).toBeUndefined();
  expect(count()).toBe('—');
  expect(find(root, n => n.text.includes('自有'))?.text).toContain('自有 待同步');
});

it('置顶、拖动、切费和自动 D 目标相互独立，买牌时显示命中张数', async () => {
  const { root, entry, ids, button, roll, reroll, expand } = await mount();
  const [first, second, third] = ids();
  entry(third).props.onDragstart({});
  entry(first).props.onDrop({ preventDefault() {} });
  await nextTick();
  expect(ids().slice(0, 3)).toEqual([third, first, second]);
  entry(second).props.onClick();
  await nextTick();
  button('置顶').props.onClick();
  await nextTick();
  expect(ids().slice(0, 3)).toEqual([second, third, first]);
  entry(first).props.onContextmenu({ preventDefault() {} });
  expect(reroll).toHaveBeenLastCalledWith('target', first);
  roll({ phase: 'idle', targets: [first], hits: [], message: '' });
  await nextTick();
  expect(find(entry(first), n => n.props.class === 'roll-mark')?.text).toBe('D');
  button('加入自动 D').props.onClick();
  expect(reroll).toHaveBeenLastCalledWith('target', second);
  button('7费').props.onClick();
  await nextTick();
  expect(ids().sort()).toEqual(shopCatalog.filter(c => c.cost === 7).map(c => c.character_id).sort());
  expect(find(root, n => n.props.class === 'detail')?.type).toBeUndefined();
  roll({ phase: 'buying', targets: [first, second], hits: [first, first], message: '' });
  expand(false);
  await nextTick();
  expect(find(root, n => n.props.class === 'compact-roll')?.text).toMatch(/等你买完.*×2/);
  expect(find(root, n => n.props['data-tracked-unit'] === second)?.type).toBe('span');
  expand(true);
  await nextTick();
  button('1费').props.onClick();
  await nextTick();
  expect(ids().slice(0, 3)).toEqual([second, third, first]);
  expect(find(entry(first), n => n.props.class === 'roll-mark')?.text).toBe('D');
});

it('同版本号下换持有人、独立全场数据到期、断开、重连都与逐帧重算一致', () => {
  const read = createTrackerHoldings();
  const at = Date.now(), initial = { ...frame(2), lastFrameAt: at };
  const moved = structuredClone(initial);
  const players = moved.tracker!.snapshot!.players;
  [players[1].champions, players[2].champions] = [players[2].champions, players[1].champions];
  const partial = structuredClone(moved);
  partial.tracker!.snapshot!.players[1].coverage = 'partial';
  const complete = structuredClone(partial);
  complete.cards.poolHoldings = { at, units: [{ name: id, level: 3 }] };
  const check = (s: ReaderStatus, t = at) => {
    const cached = trackerBook(read(s, t), [id], shopAvailabilityIndex(s, t));
    expect(cached).toEqual(liveTracker(s, [id], t));
    return cached.focus[0];
  };
  expect(check(initial).holders[0].name).toBe('玩家1');
  expect(check(moved).holders[0].name).toBe('玩家2');
  expect(check(partial).contest).toBeNull();
  expect(check(complete, at + 12000).taken).toBe(9);
  expect(check(complete, at + 12001).taken).toBe(3);
  expect(check(complete, at + 15001).taken).toBeUndefined();
  expect(check({ ...initial, phase: 'stopped' }).availability).toBeNull();
  expect(check(initial).availability?.count).toBe(2);
});

it('连续 30 帧同持牌时不重复全表排序和牌池分析，商店每帧最多扫一次', async () => {
  const { read, entry } = await mount();
  entry().props.onClick();
  await nextTick();
  const analyze = vi.spyOn(pool, 'analyzePool');
  let sorts = 0, reads = 0;
  const sort = Array.prototype.sort;
  vi.spyOn(Array.prototype, 'sort').mockImplementation(function(this: unknown[], compare) {
    if (this.length === shopCatalog.length) sorts++;
    return sort.call(this, compare);
  });
  for (let i = 1; i <= 30; i++) {
    const s = frame();
    s.tracker!.revision = i;
    s.cards.gold = i;
    s.cards.shop = shopCatalog.slice(i, i + 5).map(c => ({
      id: c.character_id, name: c.display_name, get known() { reads++; return true; },
    }));
    read(s);
    await nextTick();
  }
  expect({ sorts, analyses: analyze.mock.calls.length, reads }).toEqual({ sorts: 0, analyses: 0, reads: 150 });
});
