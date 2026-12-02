import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "./config.ts";
import { inferAxis, inventory, parseFrontmatter, resolveModel } from "./inventory.ts";

const FIXTURE_ROOT = join(import.meta.dir, "testdata", "repo");

describe("parseFrontmatter", () => {
  test("reads the first frontmatter block only", () => {
    expect(
      parseFrontmatter(`---
name: demo
model: opencode/qwen3.8-flash
---

# Body
model: ignored
`),
    ).toEqual({ name: "demo", model: "opencode/qwen3.8-flash" });
  });

  test("returns empty object without frontmatter", () => {
    expect(parseFrontmatter("# no frontmatter")).toEqual({});
  });
});

describe("resolveModel", () => {
  test("strips the opencode provider", () => {
    expect(resolveModel("opencode/qwen3.8-flash")).toEqual({
      provider: "opencode",
      zenId: "qwen3.8-flash",
      offZen: false,
    });
  });

  test("flags other providers", () => {
    expect(resolveModel("anthropic/claude-x").offZen).toBe(true);
  });

  test("treats a bare id as opencode", () => {
    expect(resolveModel("qwen3.8-flash").zenId).toBe("qwen3.8-flash");
  });
});

describe("inferAxis", () => {
  test("config membership wins", () => {
    expect(inferAxis("letsgo", "", DEFAULT_CONFIG)).toBe("balanced");
  });

  test("code keywords", () => {
    expect(inferAxis("my-fixer", "applies review findings", DEFAULT_CONFIG)).toBe("code");
  });

  test("reasoning keywords", () => {
    expect(inferAxis("my-analyst", "generates specs", DEFAULT_CONFIG)).toBe("reasoning");
  });

  test("scout keywords", () => {
    expect(inferAxis("external-helper", "scouts dependencies", DEFAULT_CONFIG)).toBe("price");
  });
});

describe("inventory", () => {
  test("returns one entry per model-bearing asset plus inherits", () => {
    const assets = inventory(FIXTURE_ROOT, DEFAULT_CONFIG);
    expect(assets.filter((asset) => asset.kind === "agent").length).toBe(6);
    expect(assets.filter((asset) => asset.kind === "command").length).toBe(2);
    expect(assets.filter((asset) => asset.kind === "skill").length).toBe(1);
    expect(assets.length).toBe(9);
  });

  test("resolves models, off-zen assets, and skills", () => {
    const assets = inventory(FIXTURE_ROOT, DEFAULT_CONFIG);
    const reviewer = assets.find((asset) => asset.path.endsWith("code-reviewer.md"));
    const offZen = assets.find((asset) => asset.path.endsWith("off-zen-agent.md"));
    const skill = assets.find((asset) => asset.kind === "skill");
    expect(reviewer?.zenId).toBe("qwen3.8-flash");
    expect(reviewer?.verdict).toBe("NO_DATA");
    expect(offZen?.verdict).toBe("OFF_ZEN");
    expect(skill?.verdict).toBe("INHERITS");
    expect(skill?.model).toBeNull();
  });

  test("applies opencode.json agent overrides and default model", () => {
    const root = mkdtempSync(join(tmpdir(), "model-audit-inventory-"));
    mkdirSync(join(root, "agents"));
    writeFileSync(
      join(root, "agents", "demo.md"),
      `---
name: demo
description: demo
model: opencode/qwen3.8-flash
---
`,
    );
    writeFileSync(
      join(root, "opencode.json"),
      JSON.stringify({ model: "opencode/qwen3.6-plus", agent: { demo: { model: "opencode/deepseek-v4.1-flash" } } }),
    );
    const assets = inventory(root, DEFAULT_CONFIG);
    const demo = assets.find((asset) => asset.name === "demo");
    const configAsset = assets.find((asset) => asset.kind === "config");
    expect(demo?.zenId).toBe("deepseek-v4.1-flash");
    expect(configAsset?.zenId).toBe("qwen3.6-plus");
  });
});
