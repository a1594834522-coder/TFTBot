import { afterEach, expect, it, vi } from 'vitest';
import { createAutoReroll, rerollShopSlots, type RerollResult } from '../src/desktop/auto-reroll';
import { shopCatalog, mechanics } from '../src/game/shop-mechanics';
import { createOriginalRecognition } from '../src/recognition/original-events';
import type { ReaderStatus } from '../src/recognition/status';

const [a, b, c, d, e, f, g] = shopCatalog.map(card => card.character_id);
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
afterEach(() => vi.useRealTimers());

function setup() {
  vi.useFakeTimers();
  const reader = createOriginalRecognition(Date.now, () => controller.onShop());
  let foreground = true;
  const press = vi.fn(async (): Promise<RerollResult> => 'sent');
  const status: Omit<ReaderStatus, 'cards'> = {
    phase: 'receiving', testMode: false, frames: 1, transport: 'original-native', lastFrameAt: Date.now(), message: '',
  };
  const read = () => ({ ...status, cards: reader.view(), tracker: reader.tracker() });
  const controller = createAutoReroll(read, () => foreground, press, vi.fn());
  function frame(key: string, value: unknown) {
    expect(reader.accept(JSON.stringify({ type: 'info', category: 'game_info', key, value: JSON.stringify(value) }))).toBe(true);
    status.lastFrameAt = Date.now();
  }
  const shop = (...ids: string[]) => frame('tft_shop',
    Object.fromEntries(ids.map((name, i) => ['slot_' + (i + 1), { name }])));
  frame('tft_round', '3-2');
  frame('tft_gold', 30);
  shop(c, d, e, f, g);
  const target = (id: string) => controller.edit('target', id);
  return { ...controller, target, read, status, press, frame, shop, blur: () => { foreground = false; } };
}

it('发条鸟 1-3 商店提前 69ms 到达，单人备战静置后仍能 D，命中后等待手买', async () => {
  const r = setup();
  r.frame('tft_roster', [{ summoner: '我', is_locale: true, health: 3 }]);
  r.frame('tft_shop_visible', true);
  r.frame('tft_round', { stage: '1-2', round_type: 'DA_Tockers19_Round02' });
  r.shop('DA_Taric19', 'DA_Kayn19', 'DA_Sett19', 'DA_Taric19', 'DA_Yunara19');
  await advance(69);
  r.frame('tft_round', { stage: '1-3', round_type: 'DA_Tockers19_Round03' });
  r.frame('tft_gold', 15);
  expect(r.read().cards.shopReady).toBe(true);
  r.target('DA_Ziggs19');
  await advance(60000);
  r.status.gameBounds = { x: 0, y: 0, width: 2560, height: 1440 };
  r.status.nativeWindowAt = Date.now();
  expect(rerollShopSlots(r.read(), ['DA_Taric19'])).toEqual([0, 3]);
  r.toggle();
  await advance(150);
  expect(r.press).toHaveBeenCalledOnce();
  r.shop(c, 'DA_Ziggs19', e, f, 'DA_Ziggs19');
  await advance(1000);
  expect(r.snapshot().phase).toBe('buying');
  expect(r.press).toHaveBeenCalledOnce();
});

it.each(['普通对局', '过期商店', '有已售槽', '缺槽'])('%s不继承上一回合的商店', async reason => {
  const r = setup();
  if (reason === '有已售槽') r.shop(c, d, e, f, 'Sold');
  if (reason === '缺槽') r.shop(c, d, e, f);
  await advance(reason === '过期商店' ? 251 : 69);
  r.frame('tft_round', reason === '普通对局' ? '3-3' : { stage: '3-3', round_type: 'DA_Tockers19_Round13' });
  expect(r.read().cards.shop).toEqual([]);
  expect(r.read().cards.shopReady).toBe(false);
  r.target(a); r.toggle();
  expect(r.snapshot().message).toBe('等商店更新后再按快捷键');
  r.shop(c, d, e, f, g);
  await advance(500);
  expect(r.press).not.toHaveBeenCalled();
});

it.each(['普通对局', '心跳过期', '没有窗口', '未确认商店可见', '断开'])('%s时不能用过期的数据刷新', async reason => {
  const r = setup();
  if (reason !== '普通对局') r.frame('tft_round', { stage: '3-2', round_type: 'DA_Tockers19_Round12' });
  if (reason !== '未确认商店可见') r.frame('tft_shop_visible', true);
  await advance(16000);
  if (reason !== '没有窗口') r.status.gameBounds = { x: 0, y: 0, width: 2560, height: 1440 };
  if (reason === '断开') r.status.phase = 'waiting';
  r.status.nativeWindowAt = Date.now() - (reason === '心跳过期' ? 1501 : 0);
  r.target(a); r.toggle();
  await advance(500);
  expect(r.snapshot().message).toBe('原生采集未就绪');
  expect(r.press).not.toHaveBeenCalled();
  expect(rerollShopSlots(r.read(), [c])).toEqual([]);
});

it.each(['单人', '多人', '已隐藏', '记分板过期', '普通回合', '无心跳'])('中途重启漏收回合和商店可见通知：%s', async reason => {
  const r = setup();
  r.shop(c, d, 'Sold', c, g);
  await advance(45000);
  const now = Date.now(), status: ReaderStatus = r.read();
  if (reason !== '普通回合') {
    delete status.cards.round;
    delete status.cards.tockers;
  }
  if (reason === '已隐藏') status.cards.shopVisible = false;
  status.cards.scoreboardPlayers = [{ index: 0, champions: [] }];
  if (reason === '多人') status.cards.scoreboardPlayers.push({ index: 1, champions: [] });
  status.scoreboard = { phase: 'receiving', frames: 10, lastFrameAt: now - (reason === '记分板过期' ? 6000 : 1000), message: '' };
  status.gameBounds = { x: 0, y: 0, width: 2560, height: 1440 };
  if (reason !== '无心跳') status.nativeWindowAt = now;
  expect(rerollShopSlots(status, [c])).toEqual(reason === '单人' ? [0, 3] : []);
  const controller = createAutoReroll(() => status, () => true, r.press, vi.fn());
  controller.edit('target', a);
  controller.toggle();
  await advance(500);
  expect(r.press).toHaveBeenCalledTimes(reason === '单人' ? 1 : 0);
  controller.stop();
});

it('手动刷牌也高亮多个目标和同名卡，售出、取消、隐藏商店或选海克斯时撤下', () => {
  const r = setup();
  const slots = () => rerollShopSlots(r.read(), r.snapshot().targets);
  r.shop(a, c, b, a, d);
  expect(slots()).toEqual([]);
  r.target(a); r.target(b);
  expect(slots()).toEqual([0, 2, 3]);
  r.shop('Sold', c, b, a, d);
  expect(slots()).toEqual([2, 3]);
  r.target(a);
  expect(slots()).toEqual([2]);
  r.frame('tft_shop_visible', false);
  expect(slots()).toEqual([]);
  r.frame('tft_shop_visible', true);
  expect(slots()).toEqual([2]);
  r.frame('tft_augments', { augment_1: { name: 'test' } });
  expect(slots()).toEqual([]);
  expect(r.press).not.toHaveBeenCalled();
});

it('不选目标不按键，拒绝非商店 ID，选中和清空都不自动启动', async () => {
  const r = setup();
  r.toggle();
  expect(r.snapshot().message).toContain('先选择');
  expect(() => r.target('invalid')).toThrow();
  r.target(a); r.target(b); r.target(a);
  expect(r.snapshot().targets).toEqual([b]);
  await advance(500);
  r.toggle(); r.edit('clear');
  await advance(500);
  expect(r.snapshot().targets).toEqual([]);
  expect(r.press).not.toHaveBeenCalled();
});

it('先查当前商店，重复目标和不同目标需全部手买，下一轮命中再次暂停', async () => {
  const r = setup();
  r.target(a); r.target(b);
  const alias = Object.entries(mechanics.aliases).find(([, id]) => id === a)?.[0] ?? a;
  r.shop(alias, c, b, a, d);
  r.toggle();
  expect(r.snapshot()).toMatchObject({ phase: 'buying', hits: [a, b, a] });
  await advance(600);
  r.shop('Sold', c, b, 'Sold', d);
  await advance(1000);
  expect(r.snapshot().hits).toEqual([b]);
  expect(r.press).not.toHaveBeenCalled();
  r.shop('Sold', c, 'Sold', 'Sold', d);
  await advance(400);
  expect(r.press).toHaveBeenCalledTimes(1);
  r.shop(g, f, e, d, c);
  await advance(400);
  expect(r.press).toHaveBeenCalledTimes(2);
  r.shop(c, d, e, a, b);
  await advance(4000);
  expect(r.snapshot()).toMatchObject({ phase: 'buying', hits: [a, b] });
  expect(r.press).toHaveBeenCalledTimes(2);
  r.toggle();
  r.shop(c, d, e, 'Sold', 'Sold');
  await advance(400);
  expect(r.press).toHaveBeenCalledTimes(2);
});

it('等刷新结果时无关帧、同一商店和空槽过渡不能触发连按，超时停机', async () => {
  const r = setup();
  r.target(a); r.toggle();
  await advance(300);
  r.frame('tft_gold', 28);
  r.shop(c, d, e, f, g);
  await advance(500);
  r.shop('Sold', 'Sold', 'Sold', 'Sold', 'Sold');
  await advance(2600);
  expect(r.press).toHaveBeenCalledTimes(1);
  expect(r.snapshot()).toMatchObject({ phase: 'idle', message: '商店未更新' });
  r.shop(g, f, e, d, c);
  await advance(500);
  expect(r.press).toHaveBeenCalledTimes(1);
});

it.each(['漏槽', '空名字', '未知英雄', '手动换店', '换回合'])('%s不能冒充买完', async change => {
  const r = setup();
  r.target(a);
  r.shop(c, d, e, f, a);
  r.toggle();
  if (change === '换回合') {
    r.frame('tft_round', '3-3');
    r.shop(c, d, e, f, 'Sold');
  } else if (change === '漏槽') r.shop(c, d, e, f);
  else r.shop(c, d, e, f, change === '手动换店' ? g : change === '空名字' ? '' : 'unknown');
  await advance(500);
  expect(r.snapshot().phase).toBe('idle');
  expect(r.press).not.toHaveBeenCalled();
});

it.each(['切出', '断连', '过期', '测试', '金币不足', '商店隐藏', '海克斯', '出局', '修改目标', '热键停止'])('%s中止待发的 D', async reason => {
  const r = setup();
  r.target(a); r.toggle();
  await advance(99);
  switch (reason) {
    case '切出': r.blur(); break;
    case '断连': r.status.phase = 'waiting'; break;
    case '过期': r.status.lastFrameAt = Date.now() - 16000; break;
    case '测试': r.status.testMode = true; break;
    case '金币不足': r.frame('tft_gold', '1'); break;
    case '商店隐藏': r.frame('tft_shop_visible', false); break;
    case '海克斯': r.frame('tft_augments', { augment_1: { name: 'test' } }); break;
    case '出局': r.frame('tft_roster', [{ summoner: '我', is_locale: true, health: 0 }]); break;
    case '修改目标': r.target(b); break;
    case '热键停止': r.toggle(); break;
  }
  await advance(600);
  expect(r.snapshot().phase).toBe('idle');
  expect(r.press).not.toHaveBeenCalled();
});

it('按键辅助进程忙时重查商店，失败不重试', async () => {
  const r = setup();
  r.press.mockResolvedValueOnce('busy').mockResolvedValueOnce('failed');
  r.target(a); r.toggle();
  await advance(101);
  r.shop(c, d, a, f, g);
  await advance(500);
  expect(r.snapshot().phase).toBe('buying');
  expect(r.press).toHaveBeenCalledOnce();
  r.shop(c, d, 'Sold', f, g);
  await advance(1000);
  expect(r.press).toHaveBeenCalledTimes(2);
  expect(r.snapshot().phase).toBe('idle');
});

it('停止后迟到的回执不影响新一轮，对局切换清空目标', async () => {
  const r = setup();
  let finish!: (result: RerollResult) => void;
  r.press.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  r.sync({ ...r.read(), matchId: '1' });
  r.target(a); r.toggle();
  await advance(500);
  r.toggle(); r.toggle();
  finish('failed');
  await advance(500);
  expect(r.snapshot().phase).toBe('rolling');
  expect(r.press).toHaveBeenCalledTimes(2);
  r.sync({ ...r.read(), matchId: '2' });
  expect(r.snapshot()).toMatchObject({ targets: [], phase: 'idle' });
});

it('80ms 回报下连续刷新间隔为 250ms，命中后不再刷新', async () => {
  const r = setup(), start = Date.now();
  const times: number[] = [];
  r.press.mockImplementation(async () => {
    times.push(Date.now() - start);
    const index = times.length;
    setTimeout(() => {
      if (index === 10) r.shop(a, d, e, f, g);
      else if (index % 2) r.shop(g, f, e, d, c);
      else r.shop(c, d, e, f, g);
    }, 80);
    return 'sent';
  });
  r.target(a); r.toggle();
  await advance(4000);
  expect(r.snapshot()).toMatchObject({ phase: 'buying', hits: [a] });
  expect(times).toHaveLength(10);
  expect(times).toEqual(Array.from({ length: 10 }, (_, i) => 100 + 250 * i));
});

it('复核期间命中目标取消待发按键，最后一个 Sold 到达后仍遵守 250ms 间隔', async () => {
  const r = setup();
  r.target(a); r.toggle();
  await advance(100);
  r.shop(g, f, e, d, c);
  await advance(100);
  r.shop(a, f, e, d, a);
  await advance(10);
  expect(r.snapshot().phase).toBe('buying');
  r.shop('Sold', f, e, d, a);
  await advance(40);
  expect(r.press).toHaveBeenCalledOnce();
  r.shop('Sold', f, e, d, 'Sold');
  await advance(99);
  expect(r.press).toHaveBeenCalledOnce();
  await advance(1);
  expect(r.press).toHaveBeenCalledTimes(2);
});

it('发键回执之前的商店更新不能并发发键，回执返回后立即处理最新目标', async () => {
  const r = setup();
  let finish!: (result: RerollResult) => void;
  r.press.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  r.target(a); r.toggle();
  await advance(100);
  r.shop(g, f, e, d, c);
  await advance(50);
  r.shop(a, f, e, d, c);
  await advance(5);
  finish('sent');
  await advance(5);
  expect(r.snapshot().phase).toBe('buying');
  expect(r.press).toHaveBeenCalledOnce();
});

it('短暂换牌后又回到原商店时，不能重复发键', async () => {
  const r = setup();
  r.target(a); r.toggle();
  await advance(100);
  r.shop(g, f, e, d, c);
  await advance(6);
  r.shop(c, d, e, f, g);
  await advance(500);
  expect(r.press).toHaveBeenCalledOnce();
});

it('商店回报慢于按键间隔时继续等，迟到的目标能拦住下一次 D', async () => {
  const r = setup();
  r.target(a); r.toggle();
  await advance(700);
  expect(r.press).toHaveBeenCalledOnce();
  r.shop(g, f, e, d, c);
  await advance(90);
  r.shop(g, f, e, d, a);
  await advance(500);
  expect(r.snapshot().phase).toBe('buying');
  expect(r.press).toHaveBeenCalledOnce();
});

it('商店延后 400ms 才更新，复核 100ms 后只发一次 D', async () => {
  const r = setup();
  r.target(a); r.toggle();
  await advance(100);
  expect(r.press).toHaveBeenCalledOnce();
  await advance(400);
  r.shop(g, f, e, d, c);
  await advance(99);
  expect(r.press).toHaveBeenCalledOnce();
  await advance(1);
  expect(r.press).toHaveBeenCalledTimes(2);
  await advance(600);
  expect(r.press).toHaveBeenCalledTimes(2);
});
