import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SnapshotDiff, Stability, ZenModel } from "./types.ts";

const ZEN_URL = "https://opencode.ai/inference/v1/models";

export interface ZenFetchResult {
  models: ZenModel[];
  stale: boolean;
  calls: number;
  snapshotDate: string;
  snapshotDiff: SnapshotDiff;
}

interface ZenFetchOptions {
  fixturesDir?: string;
  outDir: string;
  allowStale?: boolean;
  now?: Date;
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function isExperimental(id: string, name: string): boolean {
  const normalized = `${id} ${name}`.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const tokens = new Set(normalized.split(" ").filter(Boolean));
  return (
    tokens.has("free") ||
    tokens.has("alpha") ||
    tokens.has("stealth") ||
    tokens.has("preview") ||
    normalized.includes("big pickle")
  );
}

function stabilityFor(id: string, name: string): Stability {
  return isExperimental(id, name) ? "experimental" : "stable";
}

export function normalizeZenModel(raw: unknown): ZenModel {
  const model = (raw ?? {}) as Record<string, any>;
  const id = String(model.id ?? "");
  const name = String(model.name ?? id);
  return {
    id,
    name,
    family: typeof model.family === "string" ? model.family : null,
    canonicalId: typeof model.canonical_id === "string" ? model.canonical_id : null,
    type: String(model.type ?? "chat"),
    releaseDate: typeof model.release_date === "string" ? model.release_date : null,
    modalities: Array.isArray(model.modalities?.input) ? model.modalities.input : [],
    tools: model.capabilities?.tools?.supported === true,
    reasoning: model.capabilities?.reasoning?.supported === true,
    limits: {
      context: num(model.limit?.context),
      input: num(model.limit?.input),
      output: num(model.limit?.output),
    },
    cost: {
      input: num(model.cost?.text?.input?.price),
      output: num(model.cost?.text?.output?.price),
      cachedRead: num(model.cost?.text?.input?.cache?.read ?? model.cost?.text?.cache?.read),
      cachedWrite: num(model.cost?.text?.input?.cache?.write ?? model.cost?.text?.cache?.write),
    },
    stability: stabilityFor(id, name),
    raw,
  };
}

function extractRows(payload: unknown): unknown[] {
  const body = (payload ?? {}) as Record<string, any>;
  if (Array.isArray(body.data)) return body.data;
  if (Array.isArray(body.models)) return body.models;
  if (Array.isArray(body)) return body;
  return [];
}

function snapshotPath(outDir: string, date: string): string {
  return join(outDir, "snapshots", `zen-${date}.json`);
}

function listSnapshots(outDir: string): string[] {
  const dir = join(outDir, "snapshots");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => /^zen-\d{4}-\d{2}-\d{2}\.json$/.test(file))
    .sort()
    .reverse();
}

function readSnapshot(path: string): unknown[] {
  return extractRows(JSON.parse(readFileSync(path, "utf8")));
}

function dateFromSnapshot(file: string): string {
  return file.replace(/^zen-|\.json$/g, "");
}

function diffAgainstSnapshot(outDir: string, currentIds: Set<string>): SnapshotDiff {
  const previous = listSnapshots(outDir)[0];
  if (!previous) {
    return { previousDate: null, added: [], removed: [] };
  }
  const previousIds = new Set(
    readSnapshot(join(outDir, "snapshots", previous)).map((row) => String((row as any).id ?? "")),
  );
  return {
    previousDate: dateFromSnapshot(previous),
    added: [...currentIds].filter((id) => !previousIds.has(id)).sort(),
    removed: [...previousIds].filter((id) => !currentIds.has(id)).sort(),
  };
}

function writeSnapshot(outDir: string, date: string, rows: unknown[]): void {
  mkdirSync(join(outDir, "snapshots"), { recursive: true });
  writeFileSync(snapshotPath(outDir, date), JSON.stringify({ models: rows }, null, 2));
}

async function readZenPayload(fixturesDir?: string): Promise<unknown> {
  if (fixturesDir) {
    const errorPath = join(fixturesDir, "zen.error");
    if (existsSync(errorPath)) {
      throw new Error(`Zen fixture requested an error via ${errorPath}`);
    }
    const path = join(fixturesDir, "zen.json");
    if (!existsSync(path)) throw new Error(`Zen fixture not found: ${path}`);
    return JSON.parse(readFileSync(path, "utf8"));
  }
  const response = await fetch(ZEN_URL, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) {
    throw new Error(`Zen catalog fetch failed: HTTP ${response.status}`);
  }
  return response.json();
}

export async function fetchZenCatalog(options: ZenFetchOptions): Promise<ZenFetchResult> {
  const now = options.now ?? new Date();
  const today = now.toISOString().slice(0, 10);
  let stale = false;
  let payload: unknown;

  try {
    payload = await readZenPayload(options.fixturesDir);
  } catch (error) {
    if (!options.allowStale) throw error;
    const latest = listSnapshots(options.outDir)[0];
    if (!latest) throw new Error(`${(error as Error).message}; no Zen snapshot available for --allow-stale`);
    payload = { models: readSnapshot(join(options.outDir, "snapshots", latest)) };
    stale = true;
  }

  const all = extractRows(payload).map(normalizeZenModel);
  const models = all.filter((model) => model.type === "chat");
  if (models.length === 0) {
    throw new Error("Zen catalog returned no chat models");
  }
  const ids = new Set(models.map((model) => model.id));

  if (stale) {
    const dates = listSnapshots(options.outDir);
    const latestDate = dates[0] ? dateFromSnapshot(dates[0]) : today;
    const previous = dates.find((file) => file !== `zen-${latestDate}.json`);
    const previousIds = previous
      ? new Set(readSnapshot(join(options.outDir, "snapshots", previous)).map((row) => String((row as any).id ?? "")))
      : new Set<string>();
    return {
      models,
      stale,
      calls: 1,
      snapshotDate: latestDate,
      snapshotDiff: {
        previousDate: previous ? dateFromSnapshot(previous) : null,
        added: previous ? [...ids].filter((id) => !previousIds.has(id)).sort() : [],
        removed: previous ? [...previousIds].filter((id) => !ids.has(id)).sort() : [],
      },
    };
  }

  const snapshotDiff = diffAgainstSnapshot(options.outDir, ids);
  writeSnapshot(options.outDir, today, models.map((model) => model.raw));

  return { models, stale, calls: 1, snapshotDate: today, snapshotDiff };
}
