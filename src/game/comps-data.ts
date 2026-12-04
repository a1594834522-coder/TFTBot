/**
 * 阵容通用结构。阵容数据只来自 MetaTFT（见 comps-sources.ts / metatft-comps.ts）；
 * `OfficialComp` 是沿用下来的类型名。
 */

export interface CompUnit {
  character_id: string;
  level?: number;
  items?: string[];
  position?: number;
  chosen?: boolean;
}

export interface CompSynergy {
  trait_id: string;
  count: number;
  rank?: string;
}

export interface OfficialComp {
  id: string | number;
  name: string;
  units: CompUnit[];
  early_units?: CompUnit[];
  synergy?: CompSynergy[];
  play_tags?: string[];
  augments?: Array<string | { name?: string }>;
  replacements?: Array<{ out: string[]; in: string[] }>;
  tier?: number;
}
