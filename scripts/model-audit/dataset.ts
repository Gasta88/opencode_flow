import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { attachRankings, buildIndex, matchModel } from "./match.ts";
import { legacyMix, priceFor, type MixResolver } from "./pricing.ts";
import { buildNormalizer, paretoFrontier, scoreFor } from "./recommend.ts";
import type {
  Asset,
  AuditConfig,
  FetchMeta,
  LLMStatsModel,
  LLMStatsRankings,
  ModelRecord,
  ZenModel,
} from "./types.ts";

export function buildRecords(
  zenModels: ZenModel[],
  catalog: LLMStatsModel[],
  rankings: Record<string, LLMStatsRankings>,
  aliases: Record<string, string>,
  config: AuditConfig,
  mixResolver?: MixResolver,
): ModelRecord[] {
  const index = buildIndex(catalog);
  const fallbackMix = config.usageMix ?? legacyMix(config.blendRatio);
  const records: ModelRecord[] = zenModels.map((zen) => {
    const priceMix = mixResolver?.(zen.id) ?? fallbackMix;
    return {
      zen,
      llmStats: matchModel(zen, index, aliases),
      blendedPrice: priceFor(zen.cost, priceMix),
      priceMix,
    };
  });
  attachRankings(records, rankings);
  return records;
}

function maxScore(record: ModelRecord): number | null {
  const values = Object.values(record.llmStats.topScores);
  return values.length > 0 ? Math.max(...values) : null;
}

function cleanZen(zen: ZenModel) {
  return {
    id: zen.id,
    name: zen.name,
    family: zen.family,
    canonical_id: zen.canonicalId,
    stability: zen.stability,
    release_date: zen.releaseDate,
    cost: {
      input: zen.cost.input,
      output: zen.cost.output,
      cache_read: zen.cost.cachedRead,
      cache_write: zen.cost.cachedWrite,
    },
    limit: {
      context: zen.limits.context,
      input: zen.limits.input,
      output: zen.limits.output,
    },
    capabilities: {
      tools: zen.tools,
      reasoning: zen.reasoning,
    },
  };
}

function cleanAsset(asset: Asset) {
  return {
    path: asset.path,
    kind: asset.kind,
    model: asset.model,
    zen_id: asset.zenId,
    axis: asset.axis,
    verdict: asset.verdict,
    best_candidate: asset.bestCandidate,
    deltas: asset.deltas,
    same_family: asset.sameFamily,
    note: asset.note,
  };
}

export function buildDataset(input: {
  assets: Asset[];
  records: ModelRecord[];
  meta: FetchMeta;
}) {
  const normalizer = buildNormalizer(input.records);
  const axisByModel = new Map<string, string>();
  for (const asset of input.assets) {
    if (asset.zenId && asset.axis !== "inherits" && !axisByModel.has(asset.zenId)) {
      axisByModel.set(asset.zenId, asset.axis);
    }
  }
  return {
    generated_at: input.meta.generatedAt,
    zen_snapshot: input.meta.zenSnapshot,
    llmstats_fetched_at: input.meta.llmstatsFetchedAt,
    models: input.records.map((record) => ({
      zen: cleanZen(record.zen),
      llm_stats: {
        id: record.llmStats.llmStatsId,
        name: record.llmStats.llmStatsName,
        matched_by: record.llmStats.matchedBy,
        coverage: record.llmStats.coverage,
        top_scores: record.llmStats.topScores,
        rankings: record.llmStats.rankings,
      },
      derived: {
        blended_price: record.blendedPrice,
        primary_axis: axisByModel.get(record.zen.id) ?? null,
        primary_score: axisByModel.has(record.zen.id)
          ? scoreFor(record, axisByModel.get(record.zen.id)!, normalizer)
          : null,
        top_score: maxScore(record),
        code_score: record.llmStats.topScores.code ?? null,
        reasoning_score: record.llmStats.topScores.reasoning ?? null,
      },
    })),
    assets: input.assets.map(cleanAsset),
  };
}

function csv(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function buildCsv(records: ModelRecord[]): string {
  const scored = records
    .map((record) => ({ record, top: maxScore(record) }))
    .filter((entry): entry is { record: ModelRecord; top: number } => entry.top !== null);
  const frontier = new Set(
    paretoFrontier(
      scored.map((entry) => ({
        id: entry.record.zen.id,
        quality: entry.top,
        price: entry.record.blendedPrice,
      })),
    ).map((point) => point.id),
  );

  const header = [
    "id",
    "name",
    "family",
    "canonical_id",
    "stability",
    "tools",
    "reasoning",
    "context",
    "input_limit",
    "output_limit",
    "input_price",
    "output_price",
    "cached_read",
    "cached_write",
    "blended_price",
    "top_score",
    "code_score",
    "reasoning_score",
    "code_rank",
    "reasoning_rank",
    "math_rank",
    "on_frontier",
  ];
  const rows = records.map((record) => {
    const top = maxScore(record);
    return [
      record.zen.id,
      record.zen.name,
      record.zen.family,
      record.zen.canonicalId,
      record.zen.stability,
      record.zen.tools,
      record.zen.reasoning,
      record.zen.limits.context,
      record.zen.limits.input,
      record.zen.limits.output,
      record.zen.cost.input,
      record.zen.cost.output,
      record.zen.cost.cachedRead,
      record.zen.cost.cachedWrite,
      record.blendedPrice,
      top,
      record.llmStats.topScores.code ?? null,
      record.llmStats.topScores.reasoning ?? null,
      record.llmStats.rankings.code?.rank ?? null,
      record.llmStats.rankings.reasoning?.rank ?? null,
      record.llmStats.rankings.math?.rank ?? null,
      frontier.has(record.zen.id),
    ]
      .map(csv)
      .join(",");
  });
  return `${header.join(",")}\n${rows.join("\n")}\n`;
}

export function writeDataset(
  outDir: string,
  dataset: ReturnType<typeof buildDataset>,
  formats: Set<string>,
  records: ModelRecord[],
): void {
  mkdirSync(outDir, { recursive: true });
  if (formats.has("json")) {
    writeFileSync(join(outDir, "dataset.json"), JSON.stringify(dataset, null, 2));
  }
  if (formats.has("csv")) {
    writeFileSync(join(outDir, "dataset.csv"), buildCsv(records));
  }
}

export function writeFetchMeta(outDir: string, meta: FetchMeta): void {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "fetch-meta.json"), JSON.stringify(meta, null, 2));
}
