import type {ReaderStatus} from '../recognition/status';
/** Freshness window of a reader status. Data-free so HUD windows can use it without the game catalog. */
export const readerFreshMs=(status:Pick<ReaderStatus,'transport'>)=>status.transport==='client-stats'?90000:15000;
export const freshReader=(status:ReaderStatus|null,now=Date.now())=>status?.phase==='receiving'&&status.lastFrameAt!==null&&Number.isFinite(status.lastFrameAt)&&now-status.lastFrameAt>=0&&now-status.lastFrameAt<=readerFreshMs(status);
