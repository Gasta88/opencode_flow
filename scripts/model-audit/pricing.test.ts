import { describe, expect, test } from "bun:test";
import { blendedPrice } from "./recommend.ts";
import { legacyMix, mixFromRecord, normalizeMix, priceFor } from "./pricing.ts";
import type { ZenCost } from "./types.ts";

const DEEPSEEK: ZenCost = { input: 0.12, output: 0.48, cachedRead: 0.0024, cachedWrite: 0 };
const CLAUDE_HAIKU: ZenCost = { input: 0.1, output: 0.5, cachedRead: 0.01, cachedWrite: 0.125 };

describe("normalizeMix", () => {
  test("normalizes weights and raw counts to fractions", () => {
    expect(normalizeMix({ input: 1, output: 1, cacheRead: 8, cacheWrite: 0 })).toEqual({
      input: 0.1,
      output: 0.1,
      cacheRead: 0.8,
      cacheWrite: 0,
    });
  });

  test("rejects empty, negative, and invalid mixes", () => {
    expect(normalizeMix({})).toBeNull();
    expect(normalizeMix({ input: -1, output: 2 })).toBeNull();
    expect(normalizeMix({ input: "x", output: 1 })).toEqual({
      input: 0,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
    });
  });
});

describe("legacyMix and priceFor", () => {
  test("legacy mix reproduces the documented 3:1 blend", () => {
    const mix = legacyMix(3);
    expect(mix).toEqual({ input: 0.75, output: 0.25, cacheRead: 0, cacheWrite: 0 });
    expect(priceFor(DEEPSEEK, mix)).toBeCloseTo(blendedPrice(DEEPSEEK, 3));
  });

  test("cache-heavy mix inverts the deepseek vs claude-haiku cost order", () => {
    const legacy = legacyMix(3);
    expect(priceFor(CLAUDE_HAIKU, legacy)).toBeLessThan(priceFor(DEEPSEEK, legacy));

    const observed = normalizeMix({ input: 1, output: 1, cacheRead: 98, cacheWrite: 0 })!;
    expect(priceFor(DEEPSEEK, observed)).toBeLessThan(priceFor(CLAUDE_HAIKU, observed));
  });
});

describe("mixFromRecord", () => {
  test("reads codeburn token-count fields", () => {
    expect(
      mixFromRecord({ inputTokens: 1, outputTokens: 1, cacheReadTokens: 8, cacheWriteTokens: 0 }),
    ).toEqual({ input: 0.1, output: 0.1, cacheRead: 0.8, cacheWrite: 0 });
  });

  test("reads explicit weight fields", () => {
    expect(mixFromRecord({ input: 0.5, output: 0.5, cacheRead: 0, cacheWrite: 0 })).toEqual({
      input: 0.5,
      output: 0.5,
      cacheRead: 0,
      cacheWrite: 0,
    });
  });
});
