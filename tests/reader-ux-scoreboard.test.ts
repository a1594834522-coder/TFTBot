import { afterEach, expect, it, vi } from 'vitest';
import { createScoreboardReader } from '../src/desktop/scoreboard-reader';

afterEach(() => vi.useRealTimers());
function setup(invoke = vi.fn(async () => ({success:true,message:''}))) {
  vi.useFakeTimers();
  const callbacks: Array<(error: unknown, value: unknown) => void> = [];
  const frame = vi.fn(), status = vi.fn(), stop = vi.fn();
  const reader = createScoreboardReader({
    module:{start(_channel, callback) { callbacks.push(callback); return {stop}; }},
    frame, status, invoke,
  });
  return {reader,callbacks,frame,status,stop,invoke};
}
const good = {players:[{index:0,champions:[]}]};

it('每帧都交给记牌器，连续接收只发一次状态，断流后重新连接', async () => {
  const {reader,callbacks,frame,status} = setup();
  await vi.advanceTimersByTimeAsync(1000);
  for (let i=0; i<20; i++) callbacks[0](null,good);
  expect(frame).toHaveBeenCalledTimes(20);
  expect(status.mock.calls.filter(([phase]) => phase === 'receiving')).toHaveLength(1);
  callbacks[0](new Error('断流'), null);
  await vi.advanceTimersByTimeAsync(6000);
  expect(callbacks).toHaveLength(2);
  callbacks[1](null,good);
  expect(frame).toHaveBeenCalledTimes(21);
  reader.stop();
});

it('重开前采集自行恢复，取消重开且不被迟到的接入回执降级', async () => {
  const {reader,callbacks,status,stop} = setup();
  callbacks[0](new Error('尚未就绪'), null);
  callbacks[0](null,good);
  await vi.advanceTimersByTimeAsync(7000);
  expect(stop).not.toHaveBeenCalled();
  expect(status.mock.calls.at(-1)?.[0]).toBe('receiving');
  reader.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it('空帧仍交给主进程清场，但不能取消错误后的重开', async () => {
  const {reader,callbacks,frame} = setup();
  callbacks[0](new Error('断流'),null);
  callbacks[0](null,{players:[]});
  expect(frame).toHaveBeenCalledWith({players:[]});
  await vi.advanceTimersByTimeAsync(6000);
  expect(callbacks).toHaveLength(2);
  reader.stop();
});

it('重开后旧回调和旧接入请求不能发布、重试或覆盖新会话', async () => {
  let reject!: (error:Error) => void;
  const invoke = vi.fn(async () => ({success:true,message:''}))
    .mockImplementationOnce(() => new Promise((_resolve, fail) => { reject=fail; }));
  const {reader,callbacks,frame,status} = setup(invoke);
  await vi.advanceTimersByTimeAsync(1000);
  callbacks[0](new Error('断流'), null);
  await vi.advanceTimersByTimeAsync(6000);
  callbacks[1](null,good);
  callbacks[0](null,{players:[]});
  callbacks[0](new Error('旧错误'),null);
  reject(new Error('旧请求失败'));
  await vi.advanceTimersByTimeAsync(10000);
  expect(frame).toHaveBeenCalledTimes(1);
  expect(status.mock.calls.at(-1)?.[0]).toBe('receiving');
  expect(invoke.mock.calls.length).toBeLessThanOrEqual(2);
  reader.stop();
  expect(vi.getTimerCount()).toBe(0);
});
