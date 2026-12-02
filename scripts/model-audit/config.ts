import { existsSync, readFileSync } from "node:fs";
import { normalizeMix } from "./pricing.ts";
import type { AuditConfig } from "./types.ts";

export const DEFAULT_CONFIG: AuditConfig = {
  blendRatio: 3,
  maxPremium: 0.25,
  maxQualityDrop: 0.05,
  minOutputTokens: 16000,
  llmstatsTtlHours: 24,
  experimentalExclude: true,
  usageMix: null,
  aliases: {},
  axes: {
    code: ["spec-implementer", "code-fixer", "code-reviewer", "standards-reviewer"],
    reasoning: [
      "spec-analyst",
      "spec-analyst-quick",
      "spec-conflict-checker",
      "dod-evaluator",
    ],
    balanced: [
      "letsgo",
      "analyze-issue",
      "review-spec",
      "review-code",
      "review-pr",
      "implement-spec",
      "implement-loop",
      "create-pr",
      "handover",
      "retro",
      "brainstorm",
    ],
    price: ["external-scout"],
  },
};

type Scalar = string | number | boolean | string[] | Record<string, never>;

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function stripComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if ((char === '"' || char === "'") && line[i - 1] !== "\\") {
      quote = quote === char ? null : quote === null ? char : quote;
    } else if (char === "#" && quote === null) {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseScalar(value: string): Scalar {
  const trimmed = value.trim();
  if (trimmed === "{}") return {};
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed
      .slice(1, -1)
      .split(",")
      .map((item) => unquote(item.trim()))
      .filter((item) => item.length > 0);
  }
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return unquote(trimmed);
}

export function parseConfigYaml(text: string): Record<string, Scalar> {
  const top: Record<string, Scalar> = {};
  let openKey: string | null = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripComment(rawLine);
    if (line.trim().length === 0) continue;
    const indent = line.length - line.trimStart().length;
    const trimmed = line.trim();
    const separator = trimmed.indexOf(":");
    if (separator === -1) {
      throw new Error(`invalid config line: ${trimmed}`);
    }
    const key = trimmed.slice(0, separator).trim();
    const rest = trimmed.slice(separator + 1).trim();

    if (indent === 0) {
      if (rest.length === 0) {
        top[key] = {};
        openKey = key;
      } else {
        top[key] = parseScalar(rest);
        openKey = null;
      }
      continue;
    }

    if (openKey === null || typeof top[openKey] !== "object") {
      throw new Error(`unexpected indentation for key: ${key}`);
    }
    (top[openKey] as Record<string, Scalar>)[key] = rest.length === 0 ? {} : parseScalar(rest);
  }

  return top;
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function mergeConfig(parsed: Record<string, Scalar>, warnings: string[]): AuditConfig {
  const config: AuditConfig = {
    ...DEFAULT_CONFIG,
    aliases: { ...DEFAULT_CONFIG.aliases },
    axes: { ...DEFAULT_CONFIG.axes },
  };

  if (isNumber(parsed.blend_ratio)) config.blendRatio = parsed.blend_ratio;
  if (isNumber(parsed.max_premium)) config.maxPremium = parsed.max_premium;
  if (isNumber(parsed.max_quality_drop)) config.maxQualityDrop = parsed.max_quality_drop;
  if (isNumber(parsed.min_output_tokens)) config.minOutputTokens = parsed.min_output_tokens;
  if (isNumber(parsed.llmstats_ttl_hours)) config.llmstatsTtlHours = parsed.llmstats_ttl_hours;

  if (typeof parsed.experimental === "object" && parsed.experimental !== null) {
    const exclude = (parsed.experimental as Record<string, Scalar>).exclude;
    if (typeof exclude === "boolean") config.experimentalExclude = exclude;
  }

  if (typeof parsed.usage_mix === "object" && parsed.usage_mix !== null && !Array.isArray(parsed.usage_mix)) {
    const raw = parsed.usage_mix as Record<string, Scalar>;
    const mix = normalizeMix({
      input: raw.input,
      output: raw.output,
      cacheRead: raw.cache_read,
      cacheWrite: raw.cache_write,
    });
    if (mix) config.usageMix = mix;
    else warnings.push("config: usage_mix must contain non-negative weights summing above zero; ignored");
  }

  if (typeof parsed.aliases === "object" && parsed.aliases !== null && !Array.isArray(parsed.aliases)) {
    const aliases: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed.aliases as Record<string, Scalar>)) {
      if (typeof value === "string") aliases[key] = value;
      else warnings.push(`config: alias "${key}" is not a string; ignored`);
    }
    config.aliases = aliases;
  }

  if (typeof parsed.axes === "object" && parsed.axes !== null && !Array.isArray(parsed.axes)) {
    const axes: Record<string, string[]> = {};
    for (const [key, value] of Object.entries(parsed.axes as Record<string, Scalar>)) {
      if (Array.isArray(value)) axes[key] = value;
      else warnings.push(`config: axis "${key}" is not a list; ignored`);
    }
    if (Object.keys(axes).length > 0) config.axes = axes;
  }

  return config;
}

export function loadConfig(path: string | null): { config: AuditConfig; warnings: string[] } {
  const warnings: string[] = [];
  if (path === null || !existsSync(path)) {
    warnings.push(`config: ${path ?? "(none)"} not found; using built-in defaults`);
    return { config: { ...DEFAULT_CONFIG }, warnings };
  }
  try {
    const parsed = parseConfigYaml(readFileSync(path, "utf8"));
    return { config: mergeConfig(parsed, warnings), warnings };
  } catch (error) {
    warnings.push(
      `config: failed to parse ${path} (${(error as Error).message}); using built-in defaults`,
    );
    return { config: { ...DEFAULT_CONFIG }, warnings };
  }
}
