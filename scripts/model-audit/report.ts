import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildNormalizer, candidatesFor, paretoFrontier, scoreFor } from "./recommend.ts";
import type {
  Asset,
  AuditConfig,
  FetchMeta,
  ModelRecord,
  SnapshotDiff,
} from "./types.ts";

function money(value: number): string {
  return `$${value.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
}

function score(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value) ? value.toFixed(1) : "—";
}

function context(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value % 1_000_000 === 0 ? 0 : 1)}M`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}k`;
  return String(value);
}

function delta(value: number | null): string {
  if (value === null) return "—";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(2)}`;
}

function pct(value: number | null): string {
  if (value === null) return "—";
  const sign = value > 0 ? "+" : "";
  return `${sign}${(value * 100).toFixed(1)}%`;
}

function currentStats(record: ModelRecord, axis: string): string {
  const scores = record.llmStats.topScores;
  const rank = record.llmStats.rankings[axis]?.rank;
  return [
    `${money(record.zen.cost.input)} in / ${money(record.zen.cost.output)} out per 1M`,
    `cache ${money(record.zen.cost.cachedRead)}/${money(record.zen.cost.cachedWrite)}`,
    `blended ${money(record.blendedPrice)}`,
    `ctx ${context(record.zen.limits.context)}`,
    `out ${context(record.zen.limits.output)}`,
    `top ${score(scores.overall ?? Math.max(...Object.values(scores)))}`,
    `code ${score(scores.code)}`,
    `reasoning ${score(scores.reasoning)}`,
    rank === undefined ? null : `rank #${rank} on ${axis}`,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
}

function candidateTable(
  asset: Asset,
  current: ModelRecord,
  records: ModelRecord[],
  config: AuditConfig,
  allowExperimental: boolean,
  normalizer: ReturnType<typeof buildNormalizer>,
): string[] {
  const candidates = candidatesFor(current, asset.axis, records, config, allowExperimental, normalizer);
  if (candidates.length === 0) {
    return ["", "_No scored, stable, context-compatible Zen candidates._"];
  }
  const frontierPoints = paretoFrontier(candidates);
  const frontier = new Set(frontierPoints.map((point) => point.id));
  const shown = frontierPoints.length > 0 ? frontierPoints : candidates;
  const rows = [...shown]
    .sort((a, b) => b.quality - a.quality || a.price - b.price)
    .slice(0, 5)
    .map((candidate) => {
      const record = records.find((item) => item.zen.id === candidate.id)!;
      const scores = record.llmStats.topScores;
      const best = candidate.id === asset.bestCandidate ? " **best**" : "";
      const frontierMark = frontier.has(candidate.id) ? "yes" : "no";
      return [
        `\`${candidate.id}\`${best}`,
        score(candidate.quality),
        score(scores.code),
        score(scores.reasoning),
        `${money(record.zen.cost.input)}/${money(record.zen.cost.output)}`,
        money(candidate.price),
        context(record.zen.limits.context),
        frontierMark,
      ].join(" | ");
    });

  return [
    "",
    `| Candidate | ${asset.axis} (primary) | code | reasoning | in/out $/M | blended | ctx | frontier |`,
    "|---|---|---|---|---|---|---|---|",
    ...rows.map((row) => `| ${row} |`),
  ];
}

function renderAsset(
  asset: Asset,
  records: ModelRecord[],
  config: AuditConfig,
  allowExperimental: boolean,
  normalizer: ReturnType<typeof buildNormalizer>,
): string[] {
  const lines: string[] = [
    `### \`${asset.path}\` — ${asset.kind} — **${asset.verdict}**`,
    "",
  ];

  if (asset.verdict === "INHERITS") {
    lines.push("Skill has no model assignment; it inherits the caller's model.");
    return lines;
  }
  if (asset.verdict === "OFF_ZEN") {
    lines.push(
      `Current model \`${asset.model}\` is not an OpenCode Zen model; no Zen comparison was attempted.`,
    );
    return lines;
  }

  lines.push(`- Current: \`${asset.model ?? "—"}\` (zen id \`${asset.zenId ?? "—"}\`, axis **${asset.axis}**)`);

  if (asset.verdict === "UNAVAILABLE") {
    lines.push(
      `- \`${asset.zenId}\` is not in the live Zen catalog. This asset's \`model:\` is stale.`,
      asset.sameFamily.length > 0
        ? `- Same-family Zen models: ${asset.sameFamily.map((id) => `\`${id}\``).join(", ")}`
        : "- No same-family Zen models were found.",
      "- No replacement is recommended automatically; update the asset deliberately.",
    );
    return lines;
  }

  const current = records.find((record) => record.zen.id === asset.zenId);
  if (!current) {
    lines.push("- Current model is not present in the fetched catalog.");
    return lines;
  }

  lines.push(`- Stats: ${currentStats(current, asset.axis)}`);

  if (asset.verdict === "NO_DATA") {
    lines.push(
      `- No ${asset.axis} score is available from LLM-Stats for the current model, so no verdict is possible.`,
    );
    if (asset.note) lines.push(`- Note: ${asset.note}`);
    return lines;
  }

  if (asset.bestCandidate && asset.deltas) {
    lines.push(
      `- Candidate: \`${asset.bestCandidate}\` (Δquality ${delta(asset.deltas.quality)}, Δprice ${delta(
        asset.deltas.price,
      )} / ${pct(asset.deltas.pricePct)})`,
    );
  }
  if (asset.note) lines.push(`- Note: ${asset.note}`);

  lines.push(
    ...candidateTable(asset, current, records, config, allowExperimental, normalizer),
    "",
    "_Verdicts are evidence for a human decision; the audit never changes model assignments._",
  );
  return lines;
}

function summaryTable(assets: Asset[]): string[] {
  const rows = assets.map((asset) => {
    const deltas = asset.deltas;
    return [
      `\`${asset.path}\``,
      asset.kind,
      asset.model ? `\`${asset.model}\`` : "—",
      asset.axis,
      `**${asset.verdict}**`,
      asset.bestCandidate ? `\`${asset.bestCandidate}\`` : "—",
      delta(deltas?.quality ?? null),
      pct(deltas?.pricePct ?? null),
    ].join(" | ");
  });
  return [
    "| Asset | Kind | Current | Axis | Verdict | Best candidate | Δquality | Δprice |",
    "|---|---|---|---|---|---|---|---|",
    ...rows.map((row) => `| ${row} |`),
  ];
}

function verdictCounts(assets: Asset[]): string {
  const counts = new Map<string, number>();
  for (const asset of assets) counts.set(asset.verdict, (counts.get(asset.verdict) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([verdict, count]) => `${verdict} ${count}`)
    .join(" · ");
}

function catalogChanges(diff: SnapshotDiff): string {
  if (diff.previousDate === null) return "First run — no previous Zen snapshot to compare.";
  const added = diff.added.length > 0 ? diff.added.map((id) => `\`${id}\``).join(", ") : "none";
  const removed = diff.removed.length > 0 ? diff.removed.map((id) => `\`${id}\``).join(", ") : "none";
  return `Since ${diff.previousDate} — added: ${added}; removed: ${removed}.`;
}

function appendix(records: ModelRecord[], meta: FetchMeta): string[] {
  const experimental = records.filter((record) => record.zen.stability === "experimental");
  const unscored = records.filter((record) => Object.keys(record.llmStats.topScores).length === 0);
  const unmatched = records.filter((record) => record.llmStats.matchedBy === "none");

  const lines = ["## Appendix", ""];

  lines.push("### Experimental models (excluded from recommendations by default)", "");
  if (experimental.length === 0) {
    lines.push("None.");
  } else {
    lines.push("| Model | Blended | Top | Code | Reasoning |", "|---|---|---|---|---|");
    for (const record of experimental) {
      const scores = record.llmStats.topScores;
      lines.push(
        `| \`${record.zen.id}\` | ${money(record.blendedPrice)} | ${score(
          scores.overall ?? Math.max(...Object.values(scores)),
        )} | ${score(scores.code)} | ${score(scores.reasoning)} |`,
      );
    }
  }
  lines.push("");

  lines.push("### Unscored models", "");
  lines.push(
    unscored.length === 0
      ? "None."
      : unscored.map((record) => `\`${record.zen.id}\``).join(", "),
  );
  lines.push("");

  lines.push("### Unmatched models", "");
  lines.push(
    unmatched.length === 0
      ? "None."
      : unmatched.map((record) => `\`${record.zen.id}\``).join(", "),
  );
  lines.push("");

  if (Object.keys(meta.quota).length > 0) {
    lines.push("### LLM-Stats quota headers", "");
    for (const [key, value] of Object.entries(meta.quota).sort()) {
      lines.push(`- \`${key}\`: ${value}`);
    }
    lines.push("");
  }

  return lines;
}

export function writeReport(
  outDir: string,
  input: {
    assets: Asset[];
    records: ModelRecord[];
    config: AuditConfig;
    meta: FetchMeta;
    snapshotDiff: SnapshotDiff;
    allowExperimental: boolean;
  },
): string {
  const { assets, records, config, meta, snapshotDiff, allowExperimental } = input;
  const normalizer = buildNormalizer(records);
  const lines: string[] = [
    `# Model audit — ${meta.zenSnapshot}`,
    "",
    "> Data by LLM Stats. Verdicts are evidence for a human decision; this audit never changes model assignments.",
    "",
  ];

  if (meta.stale) {
    lines.push("> **STALE — do not act.** The live Zen catalog could not be fetched; this report reuses the last snapshot.", "");
  }

  lines.push(
    `- Generated: ${meta.generatedAt}`,
    `- Zen snapshot: ${meta.zenSnapshot}`,
    `- LLM-Stats fetched: ${meta.llmstatsFetchedAt ?? "not fetched"}`,
    `- LLM-Stats calls: ${meta.llmstatsCalls} (cache hits: ${meta.cacheHits})`,
    "",
    "## Summary",
    "",
    ...summaryTable(assets),
    "",
    `Counts: ${verdictCounts(assets)} (${assets.length} assets).`,
    "",
    "## Zen catalog changes",
    "",
    catalogChanges(snapshotDiff),
    "",
    "## Per-asset recommendations",
    "",
  );

  for (const asset of assets) {
    lines.push(...renderAsset(asset, records, config, allowExperimental, normalizer), "");
  }

  if (assets.some((asset) => asset.verdict === "SWITCH" || asset.verdict === "UPGRADE" || asset.verdict === "SAVE")) {
    lines.push(
      "> Recommendations are evidence only. Update `model:` values deliberately and rerun the audit afterwards.",
      "",
    );
  }

  lines.push(...appendix(records, meta));

  mkdirSync(outDir, { recursive: true });
  const path = join(outDir, `report-${meta.zenSnapshot}.md`);
  writeFileSync(path, `${lines.join("\n")}\n`);
  return path;
}
