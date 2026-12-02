import { readFileSync } from "node:fs";
import { mixFromRecord, normalizeMix, type MixResolver, type TokenMix } from "./pricing.ts";

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function aggregate(mixes: TokenMix[]): TokenMix | null {
  if (mixes.length === 0) return null;
  return normalizeMix({
    input: mixes.reduce((sum, mix) => sum + mix.input, 0),
    output: mixes.reduce((sum, mix) => sum + mix.output, 0),
    cacheRead: mixes.reduce((sum, mix) => sum + mix.cacheRead, 0),
    cacheWrite: mixes.reduce((sum, mix) => sum + mix.cacheWrite, 0),
  });
}

/**
 * Loads an observed token mix. Accepts a codeburn `models --format json` array,
 * a `{ default, models }` object, or a flat weight/count object. Weights are
 * normalized, so raw token counts can be passed directly. Unknown models fall
 * back to the token-weighted aggregate (array) or the explicit default.
 */
export function loadUsageMix(path: string): MixResolver | null {
  const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  const byModel = new Map<string, TokenMix>();
  let fallback: TokenMix | null = null;

  if (Array.isArray(parsed)) {
    const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    let seen = 0;
    for (const row of parsed) {
      if (!row || typeof row !== "object") continue;
      const record = row as Record<string, unknown>;
      const mix = mixFromRecord(record);
      if (!mix) continue;
      seen += 1;
      totals.input += num(record.input ?? record.inputTokens);
      totals.output += num(record.output ?? record.outputTokens);
      totals.cacheRead += num(record.cacheRead ?? record.cacheReadTokens);
      totals.cacheWrite += num(record.cacheWrite ?? record.cacheWriteTokens);
      if (typeof record.model === "string" && record.model.length > 0) {
        byModel.set(record.model, mix);
      }
    }
    fallback = seen > 0 ? normalizeMix(totals) : null;
  } else if (parsed && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>;
    const models = record.models;
    if (models && typeof models === "object") {
      for (const [id, value] of Object.entries(models as Record<string, unknown>)) {
        const mix = mixFromRecord(value as Record<string, unknown>);
        if (mix) byModel.set(id, mix);
      }
      fallback =
        mixFromRecord(record.default as Record<string, unknown>) ?? aggregate([...byModel.values()]);
    } else {
      fallback = mixFromRecord(record);
    }
  }

  if (byModel.size === 0 && fallback === null) return null;
  return (zenId: string) => byModel.get(zenId) ?? fallback;
}
