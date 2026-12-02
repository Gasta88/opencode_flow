import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadUsageMix } from "./usage.ts";

function fixture(content: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "model-audit-usage-"));
  const path = join(dir, "usage.json");
  writeFileSync(path, JSON.stringify(content));
  return path;
}

describe("loadUsageMix", () => {
  test("reads a codeburn models array, keyed by model, with an aggregate fallback", () => {
    const resolver = loadUsageMix(
      fixture([
        { model: "a", inputTokens: 1, outputTokens: 1, cacheReadTokens: 8, cacheWriteTokens: 0 },
        { model: "b", inputTokens: 0, outputTokens: 2, cacheReadTokens: 18, cacheWriteTokens: 0 },
      ]),
    )!;
    expect(resolver("a")).toEqual({ input: 0.1, output: 0.1, cacheRead: 0.8, cacheWrite: 0 });
    const fallback = resolver("unknown")!;
    expect(fallback.input).toBeCloseTo(1 / 30);
    expect(fallback.output).toBeCloseTo(0.1);
    expect(fallback.cacheRead).toBeCloseTo(26 / 30);
    expect(fallback.cacheWrite).toBe(0);
  });

  test("reads a flat weight object as the fallback for every model", () => {
    const resolver = loadUsageMix(
      fixture({ input: 1, output: 1, cacheRead: 8, cacheWrite: 0 }),
    )!;
    expect(resolver("anything")).toEqual({ input: 0.1, output: 0.1, cacheRead: 0.8, cacheWrite: 0 });
  });

  test("reads an explicit default plus per-model overrides", () => {
    const resolver = loadUsageMix(
      fixture({
        default: { input: 1, output: 1, cacheRead: 8, cacheWrite: 0 },
        models: { special: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } },
      }),
    )!;
    expect(resolver("special")).toEqual({ input: 0.5, output: 0.5, cacheRead: 0, cacheWrite: 0 });
    expect(resolver("other")).toEqual({ input: 0.1, output: 0.1, cacheRead: 0.8, cacheWrite: 0 });
  });

  test("returns null when no usable mix is present", () => {
    expect(loadUsageMix(fixture([]))).toBeNull();
    expect(loadUsageMix(fixture({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }))).toBeNull();
  });
});
