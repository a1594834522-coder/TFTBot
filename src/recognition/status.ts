import type { RecognitionView } from './original-events';
export interface ReaderStatus {
  phase: 'stopped' | 'waiting' | 'connected' | 'receiving' | 'error';
  message: string;
  transport: 'original-native'|'client-stats';
  matchId?:string;
  fight?:{active:boolean;at:number};
  testMode: boolean;
  frames: number;
  lastFrameAt: number | null;
  scoreboard?: {phase:'stopped'|'waiting'|'receiving'|'error';message:string;frames:number;lastFrameAt:number|null};
  cards: RecognitionView;
  tracker?: { revision: number; snapshot: import('../game/roster').RosterSnapshot | null };
  clientBattle?: { at: number; boards: Record<string, import('../core/events').ChampionPlacement[]> };
  gameBounds?: { x: number; y: number; width: number; height: number } | null;
  nativeWindowAt?: number;
  rerollSlots?: number[];
  opponentVision?:{round:string|null;at:number;rows:Array<{id:string;x?:number;y:number}>;candidates:string[];message:string};
}
