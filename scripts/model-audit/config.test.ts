import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG, loadConfig, parseConfigYaml } from "./config.ts";

describe("parseConfigYaml", () => {
  test("parses the documented shallow shape", () => {
    const parsed = parseConfigYaml(`
blend_ratio: 2
max_premium: 0.1
experimental:
  exclude: false
axes:
  code: [alpha, beta]
  reasoning: [gamma]
aliases:
  zen-model: stats-model
`);
    expect(parsed.blend_ratio).toBe(2);
    expect(parsed.max_premium).toBe(0.1);
    expect(parsed.experimental).toEqual({ exclude: false });
    expect(parsed.axes).toEqual({ code: ["alpha", "beta"], reasoning: ["gamma"] });
    expect(parsed.aliases).toEqual({ "zen-model": "stats-model" });
  });

  test("ignores comments and blank lines", () => {
    const parsed = parseConfigYaml(`
# leading comment
blend_ratio: 4 # trailing comment
`);
    expect(parsed.blend_ratio).toBe(4);
  });
});

describe("loadConfig", () => {
  test("absent file returns defaults with a warning", () => {
    const { config, warnings } = loadConfig(join(tmpdir(), "definitely-missing-config.yml"));
    expect(config).toEqual(DEFAULT_CONFIG);
    expect(warnings.length).toBeGreaterThan(0);
  });

  test("malformed file returns defaults with a warning", () => {
    const dir = mkdtempSync(join(tmpdir(), "model-audit-config-"));
    const path = join(dir, "config.yml");
    writeFileSync(path, "not yaml at all\n  broken: [\n");
    const { config, warnings } = loadConfig(path);
    expect(config.blendRatio).toBe(DEFAULT_CONFIG.blendRatio);
    expect(warnings.some((warning) => warning.includes("failed to parse"))).toBe(true);
  });

  test("valid file overrides defaults", () => {
    const dir = mkdtempSync(join(tmpdir(), "model-audit-config-"));
    const path = join(dir, "config.yml");
    writeFileSync(
      path,
      `blend_ratio: 2
max_premium: 0.5
experimental:
  exclude: false
usage_mix:
  input: 1
  output: 1
  cache_read: 8
  cache_write: 0
axes:
  code: [custom-agent]
`,
    );
    const { config } = loadConfig(path);
    expect(config.blendRatio).toBe(2);
    expect(config.maxPremium).toBe(0.5);
    expect(config.experimentalExclude).toBe(false);
    expect(config.usageMix).toEqual({ input: 0.1, output: 0.1, cacheRead: 0.8, cacheWrite: 0 });
    expect(config.axes).toEqual({ code: ["custom-agent"] });
  });
});
