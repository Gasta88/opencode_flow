import { join, resolve } from "node:path";
import { loadConfig } from "./config.ts";
import { buildDataset, buildRecords, writeDataset, writeFetchMeta } from "./dataset.ts";
import { inventory } from "./inventory.ts";
import { LLMStatsClient, redact, resolveApiKey } from "./llmstats.ts";
import { buildNormalizer, paretoFrontier, recommend, scoreFor } from "./recommend.ts";
import { writeReport } from "./report.ts";
import type { FetchMeta, LLMStatsRankings, ModelRecord } from "./types.ts";
import { loadUsageMix } from "./usage.ts";
import { fetchZenCatalog } from "./zen.ts";
import type { MixResolver } from "./pricing.ts";

const SCRIPT_DIR = import.meta.dir;
const CONFIG_PATH = join(SCRIPT_DIR, "config.yml");
const RANKING_CATEGORIES = ["code", "reasoning", "math"];
let activeKey: string | null = null;

function nowFromEnv(): Date | undefined {
  const raw = process.env.MODEL_AUDIT_NOW;
  if (!raw) return undefined;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function quotaOverrideFromEnv(): number | undefined {
  const raw = process.env.MODEL_AUDIT_QUOTA_REMAINING;
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

interface ParsedArgs {
  command: string;
  root: string;
  refresh: boolean;
  allowStale: boolean;
  allowExperimental: boolean;
  zenOnly: boolean;
  usageMix: string | null;
  formats: Set<string>;
  against: string | null;
  positional: string[];
  error: string | null;
}

function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = {
    command: argv[0] && !argv[0].startsWith("-") ? argv[0] : "help",
    root: process.cwd(),
    refresh: false,
    allowStale: false,
    allowExperimental: false,
    zenOnly: false,
    usageMix: null,
    formats: new Set(["md", "json", "csv"]),
    against: null,
    positional: [],
    error: null,
  };

  const start = parsed.command === "help" ? 0 : 1;
  for (let index = start; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case "--root":
        parsed.root = resolve(argv[++index] ?? parsed.root);
        break;
      case "--refresh":
        parsed.refresh = true;
        break;
      case "--allow-stale":
        parsed.allowStale = true;
        break;
      case "--allow-experimental":
        parsed.allowExperimental = true;
        break;
      case "--zen-only":
        parsed.zenOnly = true;
        break;
      case "--against":
        parsed.against = argv[++index] ?? null;
        break;
      case "--usage-mix":
        parsed.usageMix = argv[++index] ?? null;
        break;
      case "--format": {
        const value = argv[++index];
        if (!value) {
          parsed.error = "--format requires a value (md,json,csv)";
          return parsed;
        }
        const formats = new Set(value.split(",").map((item) => item.trim()).filter(Boolean));
        const invalid = [...formats].filter((item) => !["md", "json", "csv"].includes(item));
        if (invalid.length > 0) {
          parsed.error = `unknown format(s): ${invalid.join(", ")}`;
          return parsed;
        }
        parsed.formats = formats;
        break;
      }
      case "--help":
      case "-h":
        parsed.command = "help";
        break;
      default:
        if (arg.startsWith("-")) {
          parsed.error = `unknown option: ${arg}`;
          return parsed;
        }
        parsed.positional.push(arg);
    }
  }
  return parsed;
}

function help(): void {
  console.log(`model-audit — compare assets against the live OpenCode Zen catalog

Usage:
  bun scripts/model-audit/cli.ts audit   [--root .] [--refresh] [--allow-stale]
                                         [--allow-experimental] [--usage-mix <file>]
                                         [--format md,json,csv]
  bun scripts/model-audit/cli.ts fetch   [--refresh] [--zen-only]
  bun scripts/model-audit/cli.ts compare <zen-id> [--against <zen-id>]

Pricing:
  --usage-mix <file>             Cache-aware token mix (codeburn "models --format json"
                                 array, or { input, output, cacheRead, cacheWrite }).
                                 Overrides config usage_mix for observed-cost pricing.

Environment:
  LLM_STATS_API_KEY              required for audit/compare (not for fetch --zen-only)
  MODEL_AUDIT_FIXTURES           offline fixture directory (tests)
  MODEL_AUDIT_OUT_DIR            override output directory (default <root>/specs/model-audit)
  MODEL_AUDIT_CONFIG             override config path
  MODEL_AUDIT_NOW                freeze the clock (ISO date/time; tests)
  MODEL_AUDIT_QUOTA_REMAINING    override the remaining-quota floor (tests)
`);
}

function outDirFor(root: string): string {
  return process.env.MODEL_AUDIT_OUT_DIR
    ? resolve(process.env.MODEL_AUDIT_OUT_DIR)
    : join(root, "specs", "model-audit");
}

function mixResolverFor(parsed: ParsedArgs): MixResolver | undefined {
  if (!parsed.usageMix) return undefined;
  return loadUsageMix(parsed.usageMix) ?? undefined;
}

function missingKeyMessage(): string {
  return [
    "LLM_STATS_API_KEY is not set.",
    "Export it, or add it to ~/.config/opencode/.env (or scripts/model-audit/.env).",
    "For Zen-only data, run: bun scripts/model-audit/cli.ts fetch --zen-only",
  ].join("\n");
}

function metaFor(
  parsed: ParsedArgs,
  zen: Awaited<ReturnType<typeof fetchZenCatalog>>,
  client: LLMStatsClient | null,
  config: ReturnType<typeof loadConfig>["config"],
  now?: Date,
): FetchMeta {
  return {
    generatedAt: (now ?? new Date()).toISOString(),
    zenSnapshot: zen.snapshotDate,
    llmstatsFetchedAt: client?.fetchedAt ?? null,
    stale: zen.stale,
    zenCalls: zen.calls,
    llmstatsCalls: client?.calls ?? 0,
    cacheHits: client?.cacheHits ?? 0,
    quota: client?.quota ?? {},
    experimentalIncluded: parsed.allowExperimental || !config.experimentalExclude,
  };
}

async function fetchStats(
  parsed: ParsedArgs,
  outDir: string,
  fixturesDir: string | undefined,
  config: ReturnType<typeof loadConfig>["config"],
  apiKey: string,
): Promise<{
  client: LLMStatsClient;
  catalog: Awaited<ReturnType<LLMStatsClient["fetchModels"]>>;
  rankings: Record<string, LLMStatsRankings>;
}> {
  const client = new LLMStatsClient({
    outDir,
    apiKey,
    fixturesDir,
    refresh: parsed.refresh,
    ttlHours: config.llmstatsTtlHours,
    quotaRemainingOverride: quotaOverrideFromEnv(),
  });
  const catalog = await client.fetchModels();
  const rankings: Record<string, LLMStatsRankings> = {};
  if (client.quotaRemaining() < 25) {
    console.error("warning: LLM-Stats quota below 25; skipping optional rankings");
  } else {
    for (const category of RANKING_CATEGORIES) {
      try {
        rankings[category] = await client.fetchRankings(category);
      } catch (error) {
        console.error(`warning: rankings ${category}: ${redact((error as Error).message, apiKey)}`);
      }
    }
  }
  return { client, catalog, rankings };
}

async function runAudit(parsed: ParsedArgs): Promise<number> {
  const root = parsed.root;
  const outDir = outDirFor(root);
  const fixturesDir = process.env.MODEL_AUDIT_FIXTURES || undefined;
  const now = nowFromEnv();
  const { config, warnings } = loadConfig(process.env.MODEL_AUDIT_CONFIG ?? CONFIG_PATH);
  for (const warning of warnings) console.error(`warning: ${warning}`);

  const zen = await fetchZenCatalog({
    fixturesDir,
    outDir,
    allowStale: parsed.allowStale,
    now,
  });

  const apiKey = resolveApiKey({ env: process.env, scriptDir: SCRIPT_DIR });
  activeKey = apiKey;
  if (!apiKey) {
    console.error(missingKeyMessage());
    return 1;
  }

  const { client, catalog, rankings } = await fetchStats(parsed, outDir, fixturesDir, config, apiKey);
  const records = buildRecords(zen.models, catalog, rankings, config.aliases, config, mixResolverFor(parsed));
  const assets = recommend(inventory(root, config), records, config, {
    allowExperimental: parsed.allowExperimental,
  });
  const meta = metaFor(parsed, zen, client, config, now);

  writeFetchMeta(outDir, meta);
  writeDataset(outDir, buildDataset({ assets, records, meta }), parsed.formats, records);
  if (parsed.formats.has("md")) {
    writeReport(outDir, {
      assets,
      records,
      config,
      meta,
      snapshotDiff: zen.snapshotDiff,
      allowExperimental: parsed.allowExperimental,
    });
  }

  console.log(
    `model-audit: ${assets.length} assets · ${records.length} Zen chat models · ${outDir}` +
      (meta.stale ? " (STALE)" : ""),
  );
  return 0;
}

async function runFetch(parsed: ParsedArgs): Promise<number> {
  const root = parsed.root;
  const outDir = outDirFor(root);
  const fixturesDir = process.env.MODEL_AUDIT_FIXTURES || undefined;
  const now = nowFromEnv();
  const { config } = loadConfig(process.env.MODEL_AUDIT_CONFIG ?? CONFIG_PATH);
  const zen = await fetchZenCatalog({
    fixturesDir,
    outDir,
    allowStale: parsed.allowStale,
    now,
  });

  if (parsed.zenOnly) {
    const records = buildRecords(zen.models, [], {}, config.aliases, config, mixResolverFor(parsed));
    const meta = metaFor(parsed, zen, null, config, now);
    writeFetchMeta(outDir, meta);
    writeDataset(outDir, buildDataset({ assets: [], records, meta }), new Set(["json"]), records);
    console.log(`model-audit: fetched ${zen.models.length} Zen chat models (zen only) · ${outDir}`);
    return 0;
  }

  const apiKey = resolveApiKey({ env: process.env, scriptDir: SCRIPT_DIR });
  activeKey = apiKey;
  if (!apiKey) {
    console.error(missingKeyMessage());
    return 1;
  }
  const { client } = await fetchStats(parsed, outDir, fixturesDir, config, apiKey);
  writeFetchMeta(outDir, metaFor(parsed, zen, client, config, now));
  console.log(`model-audit: fetched ${zen.models.length} Zen chat models and LLM-Stats data · ${outDir}`);
  return 0;
}

async function runCompare(parsed: ParsedArgs): Promise<number> {
  const id = parsed.positional[0];
  if (!id) {
    console.error("usage: cli.ts compare <zen-id> [--against <zen-id>]");
    return 2;
  }
  const root = parsed.root;
  const outDir = outDirFor(root);
  const fixturesDir = process.env.MODEL_AUDIT_FIXTURES || undefined;
  const now = nowFromEnv();
  const zen = await fetchZenCatalog({ fixturesDir, outDir, allowStale: parsed.allowStale, now });
  if (zen.stale) {
    console.error(`STALE — snapshot ${zen.snapshotDate}; do not act`);
  }
  if (!zen.models.some((model) => model.id === id)) {
    console.error(`unknown Zen model: ${id}`);
    return 1;
  }
  if (parsed.against && !zen.models.some((model) => model.id === parsed.against)) {
    console.error(`unknown Zen model: ${parsed.against}`);
    return 1;
  }

  const apiKey = resolveApiKey({ env: process.env, scriptDir: SCRIPT_DIR });
  activeKey = apiKey;
  if (!apiKey) {
    console.error(missingKeyMessage());
    return 1;
  }
  const { config } = loadConfig(process.env.MODEL_AUDIT_CONFIG ?? CONFIG_PATH);
  const { catalog, rankings } = await fetchStats(parsed, outDir, fixturesDir, config, apiKey);
  const records = buildRecords(zen.models, catalog, rankings, config.aliases, config, mixResolverFor(parsed));
  const normalizer = buildNormalizer(records);
  const points = records
    .map((record) => ({ id: record.zen.id, quality: scoreFor(record, "balanced", normalizer), record }))
    .filter((point): point is { id: string; quality: number; record: ModelRecord } => point.quality !== null);
  const frontier = new Set(
    paretoFrontier(points.map(({ id: pointId, quality, record }) => ({ id: pointId, quality, price: record.blendedPrice }))).map(
      (point) => point.id,
    ),
  );

  const show = (modelId: string) => {
    const record = records.find((item) => item.zen.id === modelId)!;
    console.log(
      `${record.zen.id}  ${record.zen.name}\n` +
        `  price: ${record.zen.cost.input}/${record.zen.cost.output} $/M (blended ${record.blendedPrice.toFixed(4)})\n` +
        `  context/output: ${record.zen.limits.context}/${record.zen.limits.output}\n` +
        `  scores: top ${scoreFor(record, "balanced", normalizer)?.toFixed(1) ?? "—"} · code ${record.llmStats.topScores.code?.toFixed(1) ?? "—"} · reasoning ${record.llmStats.topScores.reasoning?.toFixed(1) ?? "—"}\n` +
        `  frontier (balanced vs price): ${frontier.has(record.zen.id) ? "yes" : "no"}`,
    );
  };

  show(id);
  if (parsed.against) {
    console.log("");
    show(parsed.against);
  }
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv);
  if (parsed.error) {
    console.error(parsed.error);
    return 2;
  }
  if (parsed.command === "help") {
    help();
    return 0;
  }
  try {
    if (parsed.command === "audit") return await runAudit(parsed);
    if (parsed.command === "fetch") return await runFetch(parsed);
    if (parsed.command === "compare") return await runCompare(parsed);
    console.error(`unknown command: ${parsed.command}`);
    help();
    return 2;
  } catch (error) {
    const key = activeKey ?? process.env.LLM_STATS_API_KEY ?? null;
    console.error(`model-audit: ${redact((error as Error).message, key)}`);
    return 1;
  }
}

if (import.meta.main) {
  main(Bun.argv.slice(2)).then((code) => process.exit(code));
}
