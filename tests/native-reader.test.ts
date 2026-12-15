import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createNativeReader } from '../src/desktop/native-reader';
import { dataset } from '../src/game/tft-data';
import { bundledAugmentTiers } from '../src/game/metatft-augments';
import { utilityProcess } from 'electron';
import { prepareOriginalAssets } from '../src/desktop/original-assets';

vi.mock('electron', () => ({ utilityProcess: { fork: vi.fn() } }));
vi.mock('../src/desktop/original-assets', () => ({ prepareOriginalAssets: vi.fn(async () => 'test-provider.dll') }));
class Worker extends EventEmitter {
  kill = vi.fn(() => { this.emit('exit', 0); return true; });
  postMessage(message: string) { if (message === 'stop') queueMicrotask(() => this.emit('exit', 0)); }
}
let workers: Worker[];
beforeEach(() => {
  vi.restoreAllMocks(); workers = [];
  vi.spyOn(fs, 'access').mockResolvedValue();
  vi.mocked(utilityProcess.fork).mockImplementation(() => { const worker = new Worker(); workers.push(worker); return worker as any; });
});
const frame = (key: string, value: unknown) => ({ type: 'frame', payload: new TextEncoder().encode(JSON.stringify({ type: 'info', category: 'game_info', key, value: JSON.stringify(value) })) });
describe('独立原生采集子进程生命周期', () => {
  it('原生 IPC 暂断重连后恢复同一游戏的记牌通道，游戏结束后不再恢复', async () => {
    const reader = createNativeReader(() => {}, {cacheRoot:'test',testMode:true});
    try {
      await reader.start();
      const native = workers[0];
      native.emit('message',{type:'scoreboard-ready',file:'test-tft.node'});
      const full = {type:'scoreboard-frame',value:{players:[{index:0,champions:[]}]}};
      workers[1].emit('message',full);
      native.emit('message',{type:'disconnect'});
      native.emit('message',{type:'connect'});
      workers[1].emit('message',full);
      expect(reader.snapshot().cards.scoreboardPlayers).toBeUndefined();
      expect(workers).toHaveLength(3);
      workers[2].emit('message',full);
      expect(reader.snapshot().scoreboard?.frames).toBe(1);
      native.emit('message',{type:'disconnect'});
      native.emit('message',{type:'scoreboard-stop'});
      native.emit('message',{type:'connect'});
      expect(workers).toHaveLength(3);
    } finally { await reader.dispose(); }
  });
  it('最后一帧超过 12 秒主动撤下全场持牌，后续快照刷新过期时间', async () => {
    vi.useFakeTimers();
    const changed = vi.fn();
    const reader = createNativeReader(changed, {cacheRoot:'test',testMode:true});
    try {
      await reader.start();
      workers[0].emit('message',{type:'scoreboard-ready',file:'test-tft.node'});
      const full = {type:'scoreboard-frame',value:{players:[{index:0,champions:[]}]}};
      workers[1].emit('message',full);
      await vi.advanceTimersByTimeAsync(5000);
      workers[1].emit('message',full);
      await vi.advanceTimersByTimeAsync(12000);
      expect(changed.mock.lastCall![0].cards.scoreboardPlayers).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(changed.mock.lastCall![0].cards.scoreboardPlayers).toBeUndefined();
      expect(changed.mock.lastCall![0].scoreboard.phase).toBe('waiting');
      workers[1].emit('message',full);
      await reader.dispose();
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
  it('更换 Amumu 版本时从同一目录读取插件包、原生桥接和后台服务', async () => {
    const resources = path.resolve('replacement/resources');
    const win64 = path.join(resources, 'win64');
    vi.stubEnv('TFTBOT_AMUMU_RESOURCES', resources);
    const reader = createNativeReader(() => {}, { cacheRoot: 'test' });
    try {
      await reader.start();
      expect(prepareOriginalAssets).toHaveBeenCalledWith('test', resources);
      const [module, , plugin, service] = vi.mocked(utilityProcess.fork).mock.lastCall![1]!;
      expect(module).toBe(path.join(win64, 'node-native.node'));
      expect(plugin).toBe('test-provider.dll');
      expect(service).toBe(path.join(win64, 'amumu.exe'));
    } finally {
      await reader.dispose();
      vi.unstubAllEnvs();
    }
  });

  it('全场模块独立崩溃不会清掉商店与海克斯，停止时拒绝迟到快照',async()=>{
    const reader=createNativeReader(()=>{},{cacheRoot:'test',testMode:true});await reader.start();
    workers[0].emit('message',frame('tft_shop',dataset.characters.slice(0,5).map(c=>({name:c.character_id}))));
    workers[0].emit('message',{type:'scoreboard-ready',file:'test-tft.node'});
    expect(workers).toHaveLength(2);
    workers[1].emit('message',{type:'scoreboard-status',phase:'error',message:'UE5 object walker initialization failed'});
    expect(reader.snapshot().scoreboard?.phase).toBe('error');
    expect(reader.snapshot().cards.shopReady).toBe(true);
    workers[1].emit('exit',1);
    expect(reader.snapshot().cards.shopReady).toBe(true);
    expect(reader.snapshot().phase).toBe('receiving');
    reader.stop();workers[1].emit('message',{type:'scoreboard-frame',value:{players:[]}});
    expect(reader.snapshot().scoreboard?.phase).toBe('stopped');await reader.dispose();
  });
  it('游戏窗口矩形验证，生命周期结束清空玩家和定位', async () => {
    const reader = createNativeReader(() => {}, { cacheRoot: 'test', testMode: true });
    await reader.start();
    workers[0].emit('message', {type:'window-bounds',bounds:{x:10,y:20,width:1920,height:1080}});
    expect(reader.snapshot().gameBounds?.width).toBe(1920);
    const previous = reader.snapshot().nativeWindowAt!;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(previous + 500);
    workers[0].emit('message', {type:'window-bounds',bounds:{x:10,y:20,width:1920,height:1080}});
    expect(reader.snapshot().nativeWindowAt).toBe(previous + 500);
    clock.mockRestore();
    reader.snapshot().gameBounds!.width = 1;
    expect(reader.snapshot().gameBounds?.width).toBe(1920);
    workers[0].emit('message', frame('tft_roster', [{summoner:'甲',health:100}]));
    workers[0].emit('message', frame('players_info', [{summoner:'甲',champions:[]}]));
    expect(reader.snapshot().tracker?.snapshot?.alive).toBe(1);
    workers[0].emit('message', {type:'provider-status',message:'对局结束',reset:true});
    expect(reader.snapshot().phase).toBe('waiting');
    expect(reader.snapshot().tracker?.snapshot).toBeNull();
    expect(reader.snapshot().gameBounds).toBeNull();
    expect(reader.snapshot().nativeWindowAt).toBeUndefined();
    workers[0].emit('message', {type:'window-bounds',bounds:{x:0,y:0,width:-1,height:1080}});
    expect(reader.snapshot().gameBounds).toBeNull();
    await reader.dispose();
  });
  it('重复连接只启动一个子进程，停止后忽略迟到事件', async () => {
    const reader = createNativeReader(() => {}, { cacheRoot: 'test', testMode: true });
    await Promise.all([reader.start(), reader.start()]);
    expect(workers).toHaveLength(1);
    workers[0].emit('message', frame('tft_shop', dataset.characters.slice(0, 5).map(c => ({ name: c.character_id }))));
    expect(reader.snapshot().cards.shopReady).toBe(true);
    reader.stop();
    workers[0].emit('message', frame('tft_shop', dataset.characters.slice(0, 5).map(c => ({ name: c.character_id }))));
    expect(reader.snapshot().phase).toBe('stopped');
    expect(reader.snapshot().cards.shop).toEqual([]);
    await reader.dispose();
  });
  it('启动过程中再次重连（stop+start）不会让采集停住', async () => {
    const reader = createNativeReader(() => {}, { cacheRoot: 'test', testMode: true });
    const first = reader.start();
    reader.stop(); const second = reader.start();
    await Promise.all([first, second]);
    expect(workers).toHaveLength(1);
    expect(reader.snapshot().phase).not.toBe('stopped');
    await reader.dispose();
  });
  it('子进程意外退出后按退避自动重启，手动停止后不再重启', async () => {
    vi.useFakeTimers();
    try {
      const reader = createNativeReader(() => {}, { cacheRoot: 'test', testMode: true });
      await reader.start();
      workers[0].emit('exit', 1);
      expect(reader.snapshot().phase).toBe('error');
      await vi.advanceTimersByTimeAsync(999); expect(workers).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1); expect(workers).toHaveLength(2);
      workers[1].emit('exit', 1);
      await vi.advanceTimersByTimeAsync(2999); expect(workers).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1); expect(workers).toHaveLength(3);
      workers[2].emit('exit', 1); reader.stop();
      await vi.advanceTimersByTimeAsync(60000); expect(workers).toHaveLength(3);
      await reader.dispose();
    } finally { vi.useRealTimers(); }
  });
  it('连续帧合并推送，窗口矩形不变时不推送', async () => {
    vi.useFakeTimers();
    try {
      const pushes: unknown[] = [];
      const onShop = vi.fn();
      const reader = createNativeReader(status => pushes.push(status), { cacheRoot: 'test', testMode: true, onShop });
      await reader.start();
      const shop = frame('tft_shop', dataset.characters.slice(0, 5).map(c => ({ name: c.character_id })));
      workers[0].emit('message', shop);
      const afterFirst = pushes.length;
      for (let i = 0; i < 10; i++) workers[0].emit('message', shop);
      expect(onShop).toHaveBeenCalledTimes(11);
      expect(pushes.length).toBe(afterFirst);
      await vi.advanceTimersByTimeAsync(100);
      expect(pushes.length).toBe(afterFirst + 1);
      for (let i = 0; i < 3; i++) workers[0].emit('message', { type: 'window-bounds', bounds: { x: 0, y: 0, width: 1920, height: 1080 } });
      await vi.advanceTimersByTimeAsync(500);
      expect(pushes.length).toBe(afterFirst + 2);
      expect(reader.snapshot().frames).toBe(11);
      await reader.dispose();
    } finally { vi.useRealTimers(); }
  });
  it('错误可以重连；断开连接清空旧海克斯和接收时间', async () => {
    const reader = createNativeReader(() => {}, { cacheRoot: 'test', testMode: true });
    await reader.start(); workers[0].emit('message', { type: 'error', message: 'native error' });
    await reader.start(); expect(workers).toHaveLength(2);
    const choices = Object.fromEntries(bundledAugmentTiers.augments.slice(0, 3).map((a, i) => [`augment_${i + 1}`, { name: a.id }]));
    workers[1].emit('message', frame('tft_augments', choices));
    expect(reader.snapshot().cards.augmentsReady).toBe(true);
    workers[1].emit('message', { type: 'disconnect' });
    expect(reader.snapshot().cards.augments).toEqual([]);
    expect(reader.snapshot().lastFrameAt).toBeNull();
    await reader.dispose();
  });
});
