export type Stability = "stable" | "experimental";

/**
 * Fractions of total tokens attributable to each pricing bucket, normalized to
 * sum to 1. Raw token counts may be passed to `normalizeMix` instead.
 */
export interface TokenMix {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export type Coverage = "full" | "partial" | "none";

export type Verdict =
  | "KEEP"
  | "SWITCH"
  | "UPGRADE"
  | "SAVE"
  | "NO_DATA"
  | "UNAVAILABLE"
  | "OFF_ZEN"
  | "INHERITS";

export type AssetKind = "agent" | "command" | "skill" | "config";

export type MatchMethod = "id" | "name" | "alias" | "none";

export interface ZenCost {
  input: number;
  output: number;
  cachedRead: number;
  cachedWrite: number;
}

export interface ZenLimits {
  context: number;
  input: number;
  output: number;
}

export interface ZenModel {
  id: string;
  name: string;
  family: string | null;
  canonicalId: string | null;
  type: string;
  releaseDate: string | null;
  modalities: string[];
  tools: boolean;
  reasoning: boolean;
  limits: ZenLimits;
  cost: ZenCost;
  stability: Stability;
  raw: unknown;
}

export interface LLMStatsModel {
  id: string;
  name: string;
  organization: string | null;
  family: string | null;
  topScores: Record<string, number>;
  raw: unknown;
}

export interface RankingRow {
  rank: number;
  modelId: string;
  score: number;
}

export interface LLMStatsRankings {
  category: string;
  rankedAt: string | null;
  models: RankingRow[];
}

export interface ModelMatch {
  llmStatsId: string | null;
  llmStatsName: string | null;
  matchedBy: MatchMethod;
  coverage: Coverage;
  topScores: Record<string, number>;
  rankings: Record<string, { rank: number; score: number }>;
}

export interface ModelRecord {
  zen: ZenModel;
  llmStats: ModelMatch;
  blendedPrice: number;
  priceMix?: TokenMix;
}

export interface AssetDeltas {
  quality: number;
  price: number;
  pricePct: number;
}

export interface Asset {
  path: string;
  kind: AssetKind;
  name: string;
  model: string | null;
  zenId: string | null;
  provider: string | null;
  axis: string;
  verdict: Verdict;
  bestCandidate: string | null;
  deltas: AssetDeltas | null;
  sameFamily: string[];
  note: string | null;
}

export interface AuditConfig {
  blendRatio: number;
  maxPremium: number;
  maxQualityDrop: number;
  minOutputTokens: number;
  llmstatsTtlHours: number;
  experimentalExclude: boolean;
  usageMix: TokenMix | null;
  aliases: Record<string, string>;
  axes: Record<string, string[]>;
}

export interface FetchMeta {
  generatedAt: string;
  zenSnapshot: string;
  llmstatsFetchedAt: string | null;
  stale: boolean;
  zenCalls: number;
  llmstatsCalls: number;
  cacheHits: number;
  quota: Record<string, string>;
  experimentalIncluded: boolean;
}

export interface SnapshotDiff {
  previousDate: string | null;
  added: string[];
  removed: string[];
}

export interface AuditResult {
  assets: Asset[];
  models: ModelRecord[];
  zenModels: ZenModel[];
  config: AuditConfig;
  meta: FetchMeta;
  snapshotDiff: SnapshotDiff;
}
