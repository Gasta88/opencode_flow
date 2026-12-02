import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LLMStatsClient, parseEnvFile, redact, resolveApiKey } from "./llmstats.ts";

const FIXTURES = join(import.meta.dir, "testdata");

describe("parseEnvFile", () => {
  test("reads key/value pairs and ignores comments", () => {
    expect(parseEnvFile("# comment\nLLM_STATS_API_KEY=abc\nOTHER='x'\n")).toEqual({
      LLM_STATS_API_KEY: "abc",
      OTHER: "x",
    });
  });
});

describe("resolveApiKey", () => {
  test("env wins", () => {
    expect(
      resolveApiKey({ env: { LLM_STATS_API_KEY: "env-key" }, scriptDir: "/nonexistent" }),
    ).toBe("env-key");
  });

  test("falls back to the script .env", () => {
    const dir = mkdtempSync(join(tmpdir(), "model-audit-key-"));
    writeFileSync(join(dir, ".env"), "LLM_STATS_API_KEY=file-key\n");
    expect(resolveApiKey({ env: {}, scriptDir: dir, homeDir: dir })).toBe("file-key");
  });

  test("returns null when no key exists", () => {
    expect(resolveApiKey({ env: {}, scriptDir: "/nonexistent", homeDir: "/nonexistent" })).toBeNull();
  });
});

describe("redact", () => {
  test("removes the key from logs", () => {
    expect(redact("Authorization: Bearer secret", "secret")).toBe("Authorization: Bearer [REDACTED]");
  });
});

describe("LLMStatsClient fixtures and cache", () => {
  test("reads fixture data and caches the second call", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "model-audit-stats-"));
    const client = new LLMStatsClient({
      outDir,
      apiKey: "test-key",
      fixturesDir: FIXTURES,
      ttlHours: 24,
    });
    const models = await client.fetchModels();
    expect(models.length).toBe(14);
    expect(client.calls).toBe(1);

    const second = new LLMStatsClient({ outDir, apiKey: "test-key", fixturesDir: FIXTURES, ttlHours: 24 });
    await second.fetchModels();
    expect(second.calls).toBe(0);
    expect(second.cacheHits).toBe(1);
  });

  test("reads rankings fixtures", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "model-audit-stats-"));
    const client = new LLMStatsClient({ outDir, apiKey: "test-key", fixturesDir: FIXTURES });
    const rankings = await client.fetchRankings("code");
    expect(rankings.category).toBe("code");
    expect(rankings.models[0].modelId).toBe("gpt-5.3-codex");
  });

  test("throws when a fixture is missing", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "model-audit-stats-"));
    const emptyFixtures = mkdtempSync(join(tmpdir(), "model-audit-empty-"));
    const client = new LLMStatsClient({ outDir, apiKey: "test-key", fixturesDir: emptyFixtures });
    await expect(client.fetchModels()).rejects.toThrow("LLM-Stats fixture not found");
  });

  test("retries exactly once on 429", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "model-audit-stats-"));
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("", { status: 429, headers: { "retry-after": "0" } });
      }
      return new Response(
        JSON.stringify({ models: [{ id: "x", name: "X", top_scores: {} }], next_cursor: null }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    try {
      const client = new LLMStatsClient({ outDir, apiKey: "test-key", ttlHours: 24 });
      const models = await client.fetchModels();
      expect(models.length).toBe(1);
      expect(calls).toBe(2);
    } finally {
      globalThis.fetch = original;
    }
  });
});
