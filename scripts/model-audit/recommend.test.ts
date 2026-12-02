import { describe, expect, test } from "bun:test";
import { DEFAULT_CONFIG } from "./config.ts";
import { blendedPrice, dominates, paretoFrontier, recommend, scoreFor } from "./recommend.ts";
import type { Asset, AuditConfig, ModelRecord, ZenModel } from "./types.ts";

function makeZen(id: string, overrides: Partial<ZenModel> = {}): ZenModel {
  return {
    id,
    name: id,
    family: id.split("-")[0],
    canonicalId: null,
    type: "chat",
    releaseDate: null,
    modalities: ["text"],
    tools: true,
    reasoning: true,
    limits: { context: 200000, input: 180000, output: 65536 },
    cost: { input: 1, output: 1, cachedRead: 0, cachedWrite: 0 },
    stability: "stable",
    raw: {},
    ...overrides,
  };
}

function makeRecord(
  id: string,
  quality: number | null,
  price: number,
  overrides: Partial<ZenModel> = {},
): ModelRecord {
  const zen = makeZen(id, {
    cost: { input: price, output: price, cachedRead: 0, cachedWrite: 0 },
    ...overrides,
  });
  return {
    zen,
    llmStats: {
      llmStatsId: id,
      llmStatsName: id,
      matchedBy: "id",
      coverage: quality === null ? "none" : "full",
      topScores: quality === null ? {} : { code: quality, reasoning: quality },
      rankings: {},
    },
    blendedPrice: price,
  };
}

function makeAsset(zenId: string, axis = "code", overrides: Partial<Asset> = {}): Asset {
  return {
    path: `agents/${zenId}.md`,
    kind: "agent",
    name: zenId,
    model: `opencode/${zenId}`,
    zenId,
    provider: "opencode",
    axis,
    verdict: "NO_DATA",
    bestCandidate: null,
    deltas: null,
    sameFamily: [],
    note: null,
    ...overrides,
  };
}

function run(assets: Asset[], records: ModelRecord[], config: AuditConfig = DEFAULT_CONFIG) {
  return recommend(assets, records, config);
}

describe("blendedPrice", () => {
  test("uses the documented ratio formula", () => {
    expect(blendedPrice({ input: 2, output: 10 }, 3)).toBe(4);
  });
});

describe("dominates and paretoFrontier", () => {
  test("detects strict and weak dominance", () => {
    expect(dominates({ id: "a", quality: 10, price: 1 }, { id: "b", quality: 9, price: 1 })).toBe(true);
    expect(dominates({ id: "a", quality: 10, price: 1 }, { id: "b", quality: 10, price: 1 })).toBe(false);
    expect(dominates({ id: "a", quality: 9, price: 2 }, { id: "b", quality: 9, price: 1 })).toBe(false);
  });

  test("keeps only non-dominated points", () => {
    const frontier = paretoFrontier([
      { id: "cheap", quality: 10, price: 1 },
      { id: "pricier", quality: 12, price: 2 },
      { id: "dominated", quality: 9, price: 2 },
    ]);
    expect(frontier.map((point) => point.id).sort()).toEqual(["cheap", "pricier"]);
  });
});

describe("scoreFor fallbacks", () => {
  test("balanced falls back to the best ranking score", () => {
    const record = makeRecord("x", null, 1);
    record.llmStats.rankings.reasoning = { rank: 1, score: 80 };
    expect(scoreFor(record, "balanced")).toBe(80);
  });

  test("axis falls back to the matching ranking score", () => {
    const record = makeRecord("x", null, 1);
    record.llmStats.rankings.reasoning = { rank: 1, score: 70 };
    expect(scoreFor(record, "reasoning")).toBe(70);
  });
});

describe("recommend verdicts", () => {
  test("KEEP when nothing strictly dominates, upgrades, or saves", () => {
    const [asset] = run(
      [makeAsset("current")],
      [
        makeRecord("current", 70, 1),
        makeRecord("cheaper-but-worse", 60, 0.5),
        makeRecord("better-but-pricier", 80, 2),
      ],
    );
    expect(asset.verdict).toBe("KEEP");
    expect(asset.bestCandidate).toBeNull();
  });

  test("SWITCH when a candidate dominates", () => {
    const [asset] = run(
      [makeAsset("current")],
      [makeRecord("current", 70, 1), makeRecord("better", 71, 1)],
    );
    expect(asset.verdict).toBe("SWITCH");
    expect(asset.bestCandidate).toBe("better");
    expect(asset.deltas?.quality).toBe(1);
  });

  test("UPGRADE at exactly the 25% premium boundary", () => {
    const [asset] = run(
      [makeAsset("current")],
      [makeRecord("current", 70, 1), makeRecord("better", 71, 1.25)],
    );
    expect(asset.verdict).toBe("UPGRADE");
    expect(asset.bestCandidate).toBe("better");
  });

  test("no UPGRADE past the 25% premium boundary", () => {
    const [asset] = run(
      [makeAsset("current")],
      [makeRecord("current", 70, 1), makeRecord("better", 71, 1.2501)],
    );
    expect(asset.verdict).toBe("KEEP");
  });

  test("SAVE can pick a free candidate", () => {
    const [asset] = run(
      [makeAsset("current")],
      [makeRecord("current", 70, 1), makeRecord("free", 68, 0)],
    );
    expect(asset.verdict).toBe("SAVE");
    expect(asset.bestCandidate).toBe("free");
  });

  test("SAVE at exactly the 5% quality-drop boundary", () => {
    const [asset] = run(
      [makeAsset("current")],
      [makeRecord("current", 70, 1), makeRecord("cheaper", 66.5, 0.9)],
    );
    expect(asset.verdict).toBe("SAVE");
    expect(asset.bestCandidate).toBe("cheaper");
  });

  test("no SAVE past the 5% quality-drop boundary", () => {
    const [asset] = run(
      [makeAsset("current")],
      [makeRecord("current", 70, 1), makeRecord("cheaper", 66.4999, 0.9)],
    );
    expect(asset.verdict).toBe("KEEP");
  });

  test("NO_DATA when the current axis has no score", () => {
    const [asset] = run(
      [makeAsset("current")],
      [makeRecord("current", null, 1), makeRecord("other", 70, 1)],
    );
    expect(asset.verdict).toBe("NO_DATA");
    expect(asset.bestCandidate).toBeNull();
  });

  test("UNAVAILABLE lists same-family current Zen ids and recommends nothing", () => {
    const [asset] = run(
      [makeAsset("qwen3.6-plus")],
      [makeRecord("qwen3.6-plus-v2", 70, 1), makeRecord("deepseek-v4.1-flash", 71, 1)],
    );
    expect(asset.verdict).toBe("UNAVAILABLE");
    expect(asset.bestCandidate).toBeNull();
    expect(asset.sameFamily).toContain("qwen3.6-plus-v2");
    expect(asset.sameFamily).not.toContain("deepseek-v4.1-flash");
  });

  test("preserves OFF_ZEN and INHERITS", () => {
    const assets = run(
      [
        makeAsset("x", "code", { provider: "anthropic", verdict: "OFF_ZEN" }),
        makeAsset("y", "inherits", { kind: "skill", zenId: null, model: null, verdict: "INHERITS" }),
      ],
      [],
    );
    expect(assets[0].verdict).toBe("OFF_ZEN");
    expect(assets[1].verdict).toBe("INHERITS");
  });

  test("excludes experimental models unless allowed", () => {
    const records = [
      makeRecord("current", 70, 1),
      makeRecord("experimental", 99, 0.1, { stability: "experimental" }),
    ];
    expect(run([makeAsset("current")], records)[0].verdict).toBe("KEEP");
    const allowed = recommend([makeAsset("current")], records, DEFAULT_CONFIG, {
      allowExperimental: true,
    });
    expect(allowed[0].verdict).toBe("SWITCH");
    expect(allowed[0].bestCandidate).toBe("experimental");
  });

  test("filters candidates on context, output, and tools", () => {
    const records = [
      makeRecord("current", 70, 1),
      makeRecord("small-context", 99, 0.1, { limits: { context: 1000, input: 1000, output: 65536 } }),
      makeRecord("small-output", 99, 0.1, { limits: { context: 200000, input: 180000, output: 1000 } }),
      makeRecord("no-tools", 99, 0.1, { tools: false }),
    ];
    expect(run([makeAsset("current")], records)[0].verdict).toBe("KEEP");
  });

  test("never proposes an LLM-Stats-only model", () => {
    const records = [makeRecord("current", 70, 1)];
    const [asset] = recommend([makeAsset("current")], records, DEFAULT_CONFIG);
    expect(asset.bestCandidate).toBeNull();
  });
});

describe("scoreFor", () => {
  test("uses the requested axis", () => {
    const record = makeRecord("x", 70, 1);
    expect(scoreFor(record, "code")).toBe(70);
    expect(scoreFor(record, "reasoning")).toBe(70);
  });

  test("balanced uses the maximum available score", () => {
    const record = makeRecord("x", 70, 1);
    record.llmStats.topScores = { code: 70, reasoning: 88 };
    expect(scoreFor(record, "balanced")).toBe(88);
  });

  test("returns null when no score exists", () => {
    const record = makeRecord("x", null, 1);
    expect(scoreFor(record, "code")).toBeNull();
  });
});