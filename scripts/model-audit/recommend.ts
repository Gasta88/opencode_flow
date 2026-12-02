import type { Asset, AuditConfig, ModelRecord, Verdict } from "./types.ts";
import { priceFor } from "./pricing.ts";

const EPS = 1e-9;

export interface Point {
  id: string;
  quality: number;
  price: number;
}

export function blendedPrice(
  cost: { input: number; output: number },
  ratio: number,
): number {
  return (cost.input * ratio + cost.output) / (ratio + 1);
}

function mean(values: number[]): number | null {
  return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function percentile(sorted: number[], value: number): number {
  if (sorted.length === 0) return 0;
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (sorted[mid] <= value) low = mid + 1;
    else high = mid;
  }
  return low / sorted.length;
}

export interface ScoreNormalizer {
  balanced(record: ModelRecord): number | null;
  metric(record: ModelRecord, axis: string): number | null;
}

function collect(list: Map<string, number[]>, key: string, value: number): void {
  const values = list.get(key);
  if (values) values.push(value);
  else list.set(key, [value]);
}

function sortedCopy(value: number[]): number[] {
  return [...value].sort((a, b) => a - b);
}

/**
 * Normalizes the mixed metric families in `top_scores` to a shared [0, 1] scale.
 * LLM-Stats emits both bounded capability probabilities (0–1) and Elo-like arena
 * ratings (hundreds/thousands) under the same object, so raw values are not
 * comparable across keys or models. Each metric is instead ranked within its own
 * distribution across the audited cohort, then those percentiles are averaged.
 */
export function buildNormalizer(records: ModelRecord[]): ScoreNormalizer {
  const topScoresByKey = new Map<string, number[]>();
  const rankingScoresByCategory = new Map<string, number[]>();
  for (const record of records) {
    for (const [key, value] of Object.entries(record.llmStats.topScores)) {
      if (Number.isFinite(value)) collect(topScoresByKey, key, value);
    }
    for (const [category, row] of Object.entries(record.llmStats.rankings)) {
      if (Number.isFinite(row.score)) collect(rankingScoresByCategory, category, row.score);
    }
  }
  const topScores = new Map([...topScoresByKey].map(([key, values]) => [key, sortedCopy(values)]));
  const rankings = new Map(
    [...rankingScoresByCategory].map(([category, values]) => [category, sortedCopy(values)]),
  );

  const metric = (record: ModelRecord, axis: string): number | null => {
    const direct = record.llmStats.topScores[axis];
    if (typeof direct === "number" && Number.isFinite(direct)) {
      return percentile(topScores.get(axis) ?? [], direct);
    }
    const ranked = record.llmStats.rankings[axis];
    if (ranked && Number.isFinite(ranked.score)) {
      return percentile(rankings.get(axis) ?? [], ranked.score);
    }
    return null;
  };

  return {
    metric,
    balanced(record: ModelRecord): number | null {
      const available = Object.keys(record.llmStats.topScores).filter((key) =>
        Number.isFinite(record.llmStats.topScores[key]),
      );
      if (available.length > 0) {
        return mean(available.map((key) => metric(record, key)!));
      }
      const ranked = Object.keys(record.llmStats.rankings).filter((category) =>
        Number.isFinite(record.llmStats.rankings[category].score),
      );
      if (ranked.length > 0) {
        return mean(ranked.map((category) => metric(record, category)!));
      }
      return null;
    },
  };
}

export function scoreFor(
  record: ModelRecord,
  axis: string,
  normalizer?: ScoreNormalizer,
): number | null {
  const topScores = record.llmStats.topScores;
  if (axis === "balanced" || axis === "price") {
    if (normalizer) return normalizer.balanced(record);
    const values = Object.values(topScores).filter((value) => Number.isFinite(value));
    if (values.length > 0) return mean(values);
    const ranked = Object.values(record.llmStats.rankings)
      .map((row) => row.score)
      .filter((value) => Number.isFinite(value));
    return ranked.length > 0 ? mean(ranked) : null;
  }
  if (normalizer) return normalizer.metric(record, axis);
  const direct = topScores[axis] ?? record.llmStats.rankings[axis]?.score;
  return typeof direct === "number" && Number.isFinite(direct) ? direct : null;
}

export function dominates(a: Point, b: Point): boolean {
  return (
    a.price <= b.price + EPS &&
    a.quality >= b.quality - EPS &&
    (a.price < b.price - EPS || a.quality > b.quality + EPS)
  );
}

export function paretoFrontier(points: Point[]): Point[] {
  return points.filter(
    (point) => !points.some((other) => other.id !== point.id && dominates(other, point)),
  );
}

function familyPrefix(id: string): string {
  const first = id.split("-")[0];
  return first.length > 0 ? first.toLowerCase() : id.toLowerCase();
}

function sameFamilyIds(zenId: string, records: ModelRecord[]): string[] {
  const prefix = familyPrefix(zenId);
  return records
    .filter((record) => {
      const candidate = record.zen.id.toLowerCase();
      const family = (record.zen.family ?? "").toLowerCase();
      const canonical = (record.zen.canonicalId ?? "").toLowerCase();
      return candidate.startsWith(prefix) || family.startsWith(prefix) || canonical.includes(prefix);
    })
    .map((record) => record.zen.id)
    .slice(0, 5);
}

function bestByQuality(candidates: Point[]): Point {
  return [...candidates].sort((a, b) => b.quality - a.quality || a.price - b.price)[0];
}

function bestByValue(candidates: Point[]): Point {
  const value = (point: Point): number =>
    point.price === 0 ? Number.POSITIVE_INFINITY : point.quality / point.price;
  return [...candidates].sort((a, b) => {
    const valueA = value(a);
    const valueB = value(b);
    if (valueA === valueB || (Number.isNaN(valueA) && Number.isNaN(valueB))) {
      return b.quality - a.quality;
    }
    return valueB - valueA;
  })[0];
}

function withVerdict(
  asset: Asset,
  verdict: Verdict,
  best: Point | null,
  currentQuality: number | null,
  currentPrice: number | null,
  note: string | null,
): Asset {
  let deltas: Asset["deltas"] = null;
  if (best && currentQuality !== null && currentPrice !== null) {
    deltas = {
      quality: best.quality - currentQuality,
      price: best.price - currentPrice,
      pricePct: currentPrice === 0 ? 0 : (best.price - currentPrice) / currentPrice,
    };
  }
  return {
    ...asset,
    verdict,
    bestCandidate: best?.id ?? null,
    deltas,
    note,
  };
}

export function candidatesFor(
  current: ModelRecord,
  axis: string,
  records: ModelRecord[],
  config: AuditConfig,
  allowExperimental = false,
  normalizer?: ScoreNormalizer,
): Point[] {
  const candidates: Point[] = [];
  for (const record of records) {
    if (record.zen.id === current.zen.id) continue;
    if (!record.zen.tools) continue;
    if (record.zen.limits.context <= 0) continue;
    if (record.zen.limits.context < current.zen.limits.context) continue;
    if (record.zen.limits.output < config.minOutputTokens) continue;
    if (config.experimentalExclude && !allowExperimental && record.zen.stability === "experimental") {
      continue;
    }
    const quality = scoreFor(record, axis, normalizer);
    if (quality === null) continue;
    candidates.push({
      id: record.zen.id,
      quality,
      price: current.priceMix ? priceFor(record.zen.cost, current.priceMix) : record.blendedPrice,
    });
  }
  return candidates;
}

export function recommend(
  assets: Asset[],
  records: ModelRecord[],
  config: AuditConfig,
  options: { allowExperimental?: boolean; normalize?: boolean } = {},
): Asset[] {
  const byId = new Map(records.map((record) => [record.zen.id, record]));
  const allowExperimental = options.allowExperimental === true;
  const normalizer = options.normalize === false ? undefined : buildNormalizer(records);

  return assets.map((asset) => {
    if (asset.kind === "skill" || !asset.zenId) {
      return { ...asset, verdict: "INHERITS" as Verdict, bestCandidate: null, deltas: null };
    }
    if (asset.provider !== null && asset.provider !== "opencode") {
      return { ...asset, verdict: "OFF_ZEN" as Verdict, bestCandidate: null, deltas: null };
    }

    const current = byId.get(asset.zenId);
    if (!current) {
      return {
        ...asset,
        verdict: "UNAVAILABLE" as Verdict,
        bestCandidate: null,
        deltas: null,
        sameFamily: sameFamilyIds(asset.zenId, records),
        note: "current model is not in the live OpenCode Zen catalog",
      };
    }

    const currentQuality = scoreFor(current, asset.axis, normalizer);
    const currentPrice = current.blendedPrice;
    if (currentQuality === null) {
      return withVerdict(
        asset,
        "NO_DATA",
        null,
        null,
        currentPrice,
        `LLM-Stats has no ${asset.axis} score for ${current.zen.id}`,
      );
    }

    const candidates = candidatesFor(
      current,
      asset.axis,
      records,
      config,
      allowExperimental,
      normalizer,
    );

    const dominators = candidates.filter(
      (candidate) =>
        candidate.quality >= currentQuality - EPS &&
        candidate.price <= currentPrice + EPS &&
        (candidate.quality > currentQuality + EPS || candidate.price < currentPrice - EPS),
    );
    if (dominators.length > 0) {
      return withVerdict(
        asset,
        "SWITCH",
        bestByQuality(dominators),
        currentQuality,
        currentPrice,
        null,
      );
    }

    const upgrades = candidates.filter(
      (candidate) =>
        candidate.quality > currentQuality + EPS &&
        candidate.price <= currentPrice * (1 + config.maxPremium) + EPS,
    );
    if (upgrades.length > 0) {
      return withVerdict(
        asset,
        "UPGRADE",
        bestByValue(upgrades),
        currentQuality,
        currentPrice,
        null,
      );
    }

    const savers = candidates.filter(
      (candidate) =>
        candidate.price < currentPrice - EPS &&
        candidate.quality >= currentQuality * (1 - config.maxQualityDrop) - EPS,
    );
    if (savers.length > 0) {
      return withVerdict(asset, "SAVE", bestByValue(savers), currentQuality, currentPrice, null);
    }

    return withVerdict(asset, "KEEP", null, currentQuality, currentPrice, null);
  });
}
