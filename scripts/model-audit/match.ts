import type {
  Coverage,
  LLMStatsModel,
  LLMStatsRankings,
  ModelMatch,
  ModelRecord,
  ZenModel,
} from "./types.ts";

export function normalizeKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function tail(value: string): string {
  const slash = value.lastIndexOf("/");
  return slash === -1 ? value : value.slice(slash + 1);
}

export interface CatalogIndex {
  byId: Map<string, LLMStatsModel>;
  byNormalizedId: Map<string, LLMStatsModel>;
  byNormalizedName: Map<string, LLMStatsModel>;
  byNormalized: Map<string, LLMStatsModel>;
}

export function buildIndex(catalog: LLMStatsModel[]): CatalogIndex {
  const byId = new Map<string, LLMStatsModel>();
  const byNormalizedId = new Map<string, LLMStatsModel>();
  const byNormalizedName = new Map<string, LLMStatsModel>();
  const byNormalized = new Map<string, LLMStatsModel>();
  for (const model of catalog) {
    byId.set(model.id, model);
    for (const key of [model.id, tail(model.id)]) {
      const normalized = normalizeKey(key);
      if (normalized.length > 0 && !byNormalizedId.has(normalized)) {
        byNormalizedId.set(normalized, model);
      }
    }
    const normalizedName = normalizeKey(model.name);
    if (normalizedName.length > 0 && !byNormalizedName.has(normalizedName)) {
      byNormalizedName.set(normalizedName, model);
    }
    for (const key of [model.id, tail(model.id), model.name]) {
      const normalized = normalizeKey(key);
      if (normalized.length > 0 && !byNormalized.has(normalized)) {
        byNormalized.set(normalized, model);
      }
    }
  }
  return { byId, byNormalizedId, byNormalizedName, byNormalized };
}

function coverageFor(topScores: Record<string, number>): Coverage {
  const keys = Object.keys(topScores);
  if (keys.length === 0) return "none";
  if (topScores.code !== undefined && topScores.reasoning !== undefined) return "full";
  return "partial";
}

function result(
  match: LLMStatsModel | null,
  matchedBy: ModelMatch["matchedBy"],
): ModelMatch {
  const topScores = match ? { ...match.topScores } : {};
  return {
    llmStatsId: match?.id ?? null,
    llmStatsName: match?.name ?? null,
    matchedBy,
    coverage: coverageFor(topScores),
    topScores,
    rankings: {},
  };
}

export function matchModel(
  zen: ZenModel,
  catalog: LLMStatsModel[] | CatalogIndex,
  aliases: Record<string, string> = {},
): ModelMatch {
  const index = Array.isArray(catalog) ? buildIndex(catalog) : catalog;

  const aliasTarget = aliases[zen.id];
  if (aliasTarget) {
    const aliasMatch =
      index.byId.get(aliasTarget) ?? index.byNormalized.get(normalizeKey(aliasTarget)) ?? null;
    if (aliasMatch) return result(aliasMatch, "alias");
  }

  const exact = index.byId.get(zen.id);
  if (exact) return result(exact, "id");

  if (zen.canonicalId) {
    const canonical =
      index.byId.get(zen.canonicalId) ??
      index.byNormalizedId.get(normalizeKey(tail(zen.canonicalId))) ??
      null;
    if (canonical) return result(canonical, "id");
  }

  const byName =
    index.byNormalizedName.get(normalizeKey(zen.name)) ??
    index.byNormalizedId.get(normalizeKey(zen.id)) ??
    null;
  if (byName) return result(byName, "name");

  return result(null, "none");
}

export function attachRankings(
  records: ModelRecord[],
  rankings: Record<string, LLMStatsRankings>,
): void {
  for (const record of records) {
    const ids = [record.llmStats.llmStatsId, record.zen.id].filter(
      (id): id is string => typeof id === "string" && id.length > 0,
    );
    for (const [category, ranking] of Object.entries(rankings)) {
      const row = ranking.models.find((candidate) => ids.includes(candidate.modelId));
      if (row) {
        record.llmStats.rankings[category] = { rank: row.rank, score: row.score };
      }
    }
  }
}
