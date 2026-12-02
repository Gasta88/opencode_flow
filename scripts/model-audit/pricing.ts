import type { TokenMix, ZenCost } from "./types.ts";

type MixInput = Partial<Record<keyof TokenMix, unknown>>;

export type MixResolver = (zenId: string) => TokenMix | null;

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function normalizeMix(raw: MixInput): TokenMix | null {
  const input = finite(raw.input) ?? 0;
  const output = finite(raw.output) ?? 0;
  const cacheRead = finite(raw.cacheRead) ?? 0;
  const cacheWrite = finite(raw.cacheWrite) ?? 0;
  const values = [input, output, cacheRead, cacheWrite];
  if (values.some((value) => value < 0)) return null;
  const total = values.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return null;
  return {
    input: input / total,
    output: output / total,
    cacheRead: cacheRead / total,
    cacheWrite: cacheWrite / total,
  };
}

/** Legacy 3:1 input:output blend, with no cache weighting. */
export function legacyMix(ratio: number): TokenMix {
  const safe = Number.isFinite(ratio) && ratio > 0 ? ratio : 3;
  return { input: safe / (safe + 1), output: 1 / (safe + 1), cacheRead: 0, cacheWrite: 0 };
}

export function priceFor(cost: ZenCost, mix: TokenMix): number {
  return (
    cost.input * mix.input +
    cost.output * mix.output +
    cost.cachedRead * mix.cacheRead +
    cost.cachedWrite * mix.cacheWrite
  );
}

/** Accepts either weight fields or the token-count fields emitted by codeburn. */
export function mixFromRecord(raw: Record<string, unknown> | null | undefined): TokenMix | null {
  if (!raw || typeof raw !== "object") return null;
  return normalizeMix({
    input: raw.input ?? raw.inputTokens,
    output: raw.output ?? raw.outputTokens,
    cacheRead: raw.cacheRead ?? raw.cacheReadTokens,
    cacheWrite: raw.cacheWrite ?? raw.cacheWriteTokens,
  });
}
