import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { LLMStatsModel, LLMStatsRankings, RankingRow } from "./types.ts";

const BASE_URL = "https://api.llm-stats.com/stats/v1";

export interface KeyResolutionOptions {
  env: Record<string, string | undefined>;
  scriptDir: string;
  homeDir?: string;
}

export function parseEnvFile(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator === -1) continue;
    const key = trimmed.slice(0, separator).trim();
    const value = trimmed.slice(separator + 1).trim().replace(/^["']|["']$/g, "");
    result[key] = value;
  }
  return result;
}

export function resolveApiKey(options: KeyResolutionOptions): string | null {
  const fromEnv = options.env.LLM_STATS_API_KEY?.trim();
  if (fromEnv) return fromEnv;

  const candidates = [
    join(options.homeDir ?? homedir(), ".config", "opencode", ".env"),
    join(options.scriptDir, ".env"),
  ];
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    const parsed = parseEnvFile(readFileSync(path, "utf8"));
    const value = parsed.LLM_STATS_API_KEY?.trim();
    if (value) return value;
  }
  return null;
}

export function redact(text: string, key: string | null): string {
  if (!key) return text;
  return text.split(key).join("[REDACTED]");
}

interface CacheEnvelope<T> {
  fetched_at: string;
  data: T;
}

interface LLMStatsClientOptions {
  outDir: string;
  apiKey: string;
  fixturesDir?: string;
  refresh?: boolean;
  ttlHours?: number;
  quotaRemainingOverride?: number;
}

function normalizeModel(raw: unknown): LLMStatsModel {
  const model = (raw ?? {}) as Record<string, any>;
  const topScores: Record<string, number> = {};
  for (const [key, value] of Object.entries(model.top_scores ?? {})) {
    if (typeof value === "number" && Number.isFinite(value)) topScores[key] = value;
  }
  return {
    id: String(model.id ?? ""),
    name: String(model.name ?? model.id ?? ""),
    organization: typeof model.organization === "string" ? model.organization : model.organization?.name ?? null,
    family: typeof model.family === "string" ? model.family : model.family?.name ?? null,
    topScores,
    raw,
  };
}

function extractModels(payload: unknown): unknown[] {
  const body = (payload ?? {}) as Record<string, any>;
  if (Array.isArray(body.models)) return body.models;
  if (Array.isArray(body)) return body;
  return [];
}

function normalizeRankings(payload: unknown, category: string): LLMStatsRankings {
  const body = (payload ?? {}) as Record<string, any>;
  const rows: RankingRow[] = Array.isArray(body.models)
    ? body.models
        .map((row: any) => ({
          rank: Number(row.rank),
          modelId: String(row.model_id ?? row.id ?? ""),
          score: Number(row.score),
        }))
        .filter((row) => row.modelId.length > 0 && Number.isFinite(row.rank) && Number.isFinite(row.score))
    : [];
  return {
    category: String(body.category ?? category),
    rankedAt: typeof body.ranked_at === "string" ? body.ranked_at : null,
    models: rows,
  };
}

export class LLMStatsClient {
  calls = 0;
  cacheHits = 0;
  quota: Record<string, string> = {};
  fetchedAt: string | null = null;
  private readonly cacheDir: string;
  private readonly ttlMs: number;
  private readonly quotaOverride: number | null;

  constructor(private readonly options: LLMStatsClientOptions) {
    this.cacheDir = join(options.outDir, "cache");
    this.ttlMs = (options.ttlHours ?? 24) * 60 * 60 * 1000;
    this.quotaOverride = options.quotaRemainingOverride ?? null;
  }

  quotaRemaining(): number {
    if (this.quotaOverride !== null) return this.quotaOverride;
    const raw = this.quota["x-quota-remaining"];
    const parsed = raw === undefined ? Number.NaN : Number(raw);
    return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
  }

  private cachePath(name: string): string {
    return join(this.cacheDir, `${name}.json`);
  }

  private readCache<T>(name: string): T | null {
    const path = this.cachePath(name);
    if (!existsSync(path)) return null;
    try {
      const envelope = JSON.parse(readFileSync(path, "utf8")) as CacheEnvelope<T>;
      const age = Date.now() - Date.parse(envelope.fetched_at);
      if (!Number.isFinite(age) || age > this.ttlMs) return null;
      this.cacheHits += 1;
      this.fetchedAt = envelope.fetched_at;
      return envelope.data;
    } catch {
      return null;
    }
  }

  private writeCache<T>(name: string, data: T): void {
    mkdirSync(this.cacheDir, { recursive: true });
    const fetchedAt = new Date().toISOString();
    writeFileSync(
      this.cachePath(name),
      JSON.stringify({ fetched_at: fetchedAt, data } satisfies CacheEnvelope<T>, null, 2),
    );
    this.fetchedAt = fetchedAt;
  }

  private async request<T>(
    path: string,
    cacheName: string,
    fixtureName: string,
    retried = false,
  ): Promise<T> {
    if (!this.options.refresh) {
      const cached = this.readCache<T>(cacheName);
      if (cached !== null) return cached;
    }

    if (this.quotaRemaining() <= 0) {
      throw new Error("LLM-Stats quota exhausted; no further data requests attempted");
    }

    let data: T;
    if (this.options.fixturesDir) {
      const fixturePath = join(this.options.fixturesDir, fixtureName);
      if (!existsSync(fixturePath)) {
        throw new Error(`LLM-Stats fixture not found: ${fixturePath}`);
      }
      this.calls += 1;
      data = JSON.parse(readFileSync(fixturePath, "utf8")) as T;
    } else {
      this.calls += 1;
      const response = await fetch(`${BASE_URL}${path}`, {
        headers: { Authorization: `Bearer ${this.options.apiKey}` },
        signal: AbortSignal.timeout(20_000),
      });
      for (const [key, value] of response.headers.entries()) {
        const lower = key.toLowerCase();
        if (lower.startsWith("x-quota") || lower.startsWith("x-ratelimit")) {
          this.quota[lower] = value;
        }
      }
      if (response.status === 429 && !retried) {
        const retryAfter = Number(response.headers.get("retry-after") ?? "1");
        const waitMs = Math.min(Number.isFinite(retryAfter) ? retryAfter : 1, 30) * 1000;
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        return this.request<T>(path, cacheName, fixtureName, true);
      }
      if (!response.ok) {
        throw new Error(`LLM-Stats request failed: ${path} HTTP ${response.status}`);
      }
      data = (await response.json()) as T;
    }

    this.writeCache(cacheName, data);
    return data;
  }

  async fetchModels(): Promise<LLMStatsModel[]> {
    if (this.options.fixturesDir) {
      const payload = await this.request<unknown>("/models?limit=200", "llmstats-models", "llmstats-models.json");
      const rows = extractModels(payload);
      if (rows.length === 0) throw new Error("LLM-Stats fixture returned no models");
      return rows.map(normalizeModel);
    }

    const models: LLMStatsModel[] = [];
    let cursor: string | null = null;
    let page = 0;
    do {
      const query = `?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const cacheName = page === 0 ? "llmstats-models" : `llmstats-models-page-${page + 1}`;
      const payload = await this.request<unknown>(`/models${query}`, cacheName, "llmstats-models.json");
      const body = (payload ?? {}) as Record<string, any>;
      models.push(...extractModels(payload).map(normalizeModel));
      const next = typeof body.next_cursor === "string" ? body.next_cursor : null;
      if (next !== null && next === cursor) {
        throw new Error("LLM-Stats pagination returned a repeated cursor");
      }
      cursor = next;
      page += 1;
    } while (cursor !== null);
    if (models.length === 0) throw new Error("LLM-Stats returned no models");
    return models;
  }

  async fetchRankings(category: string): Promise<LLMStatsRankings> {
    const payload = await this.request<unknown>(
      `/rankings?category=${encodeURIComponent(category)}&limit=50`,
      `llmstats-rankings-${category}`,
      `llmstats-rankings-${category}.json`,
    );
    return normalizeRankings(payload, category);
  }
}
