import { describe, expect, test } from "bun:test";
import { attachRankings, buildIndex, matchModel, normalizeKey } from "./match.ts";
import type { LLMStatsModel, LLMStatsRankings, ModelRecord, ZenModel } from "./types.ts";

function zen(overrides: Partial<ZenModel> = {}): ZenModel {
  return {
    id: "qwen3.8-flash",
    name: "Qwen3.8 Flash",
    family: "qwen3.8",
    canonicalId: "alibaba/qwen3.8-flash",
    type: "chat",
    releaseDate: null,
    modalities: ["text"],
    tools: true,
    reasoning: true,
    limits: { context: 1000000, input: 900000, output: 131072 },
    cost: { input: 0.15, output: 0.47, cachedRead: 0.016, cachedWrite: 0.2 },
    stability: "stable",
    raw: {},
    ...overrides,
  };
}

function stats(overrides: Partial<LLMStatsModel> = {}): LLMStatsModel {
  return {
    id: "qwen3.8-flash",
    name: "Qwen3.8 Flash",
    organization: "Qwen",
    family: "qwen3.8",
    topScores: { code: 72.1, reasoning: 68.4 },
    raw: {},
    ...overrides,
  };
}

describe("normalizeKey", () => {
  test("removes punctuation and case", () => {
    expect(normalizeKey("GPT-5.3 Codex")).toBe("gpt53codex");
  });
});

describe("matchModel", () => {
  test("matches by exact id", () => {
    const match = matchModel(zen(), [stats()]);
    expect(match.matchedBy).toBe("id");
    expect(match.coverage).toBe("full");
  });

  test("matches by name when ids differ", () => {
    const match = matchModel(zen(), [stats({ id: "qwen-3-8-flash-2026" })]);
    expect(match.matchedBy).toBe("name");
    expect(match.llmStatsId).toBe("qwen-3-8-flash-2026");
  });

  test("matches by canonical id tail", () => {
    const match = matchModel(zen(), [stats({ id: "alibaba/qwen3.8-flash" })], {});
    expect(match.matchedBy).toBe("id");
  });

  test("matches aliases before ids", () => {
    const match = matchModel(zen(), [stats({ id: "alias-target" })], { "qwen3.8-flash": "alias-target" });
    expect(match.matchedBy).toBe("alias");
    expect(match.llmStatsId).toBe("alias-target");
  });

  test("returns none without a match", () => {
    const match = matchModel(zen({ id: "unknown", name: "Unknown", canonicalId: null }), [stats()]);
    expect(match.matchedBy).toBe("none");
    expect(match.coverage).toBe("none");
    expect(match.topScores).toEqual({});
  });

  test("classifies partial coverage", () => {
    const match = matchModel(zen(), [stats({ topScores: { code: 72.1 } })]);
    expect(match.coverage).toBe("partial");
  });
});

describe("attachRankings", () => {
  test("attaches category ranks by stats id or zen id", () => {
    const record = {
      zen: zen(),
      llmStats: matchModel(zen(), [stats()]),
      blendedPrice: 1,
    } as ModelRecord;
    const rankings: Record<string, LLMStatsRankings> = {
      code: {
        category: "code",
        rankedAt: null,
        models: [{ rank: 5, modelId: "qwen3.8-flash", score: 72.1 }],
      },
    };
    attachRankings([record], rankings);
    expect(record.llmStats.rankings.code).toEqual({ rank: 5, score: 72.1 });
  });
});

describe("buildIndex", () => {
  test("indexes id and name", () => {
    const index = buildIndex([stats()]);
    expect(index.byId.get("qwen3.8-flash")?.id).toBe("qwen3.8-flash");
    expect(index.byNormalized.get("qwen38flash")?.id).toBe("qwen3.8-flash");
  });
});
