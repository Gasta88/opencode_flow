import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..", "..");
const CLI = join(REPO_ROOT, "scripts", "model-audit", "cli.ts");
const FIXTURES = join(REPO_ROOT, "scripts", "model-audit", "testdata");
const FIXTURE_REPO = join(FIXTURES, "repo");

function tempOut(): string {
  return mkdtempSync(join(tmpdir(), "model-audit-cli-"));
}

function run(args: string[], env: Record<string, string | undefined> = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      MODEL_AUDIT_FIXTURES: FIXTURES,
      LLM_STATS_API_KEY: "fixture-key",
      MODEL_AUDIT_NOW: "2026-12-02T12:00:00Z",
      ...env,
    },
    encoding: "utf8",
  });
}

describe("cli audit", () => {
  test("writes report, dataset, and fetch metadata from fixtures", () => {
    const out = tempOut();
    const result = run(["audit", "--root", REPO_ROOT], { MODEL_AUDIT_OUT_DIR: out });
    expect(result.status).toBe(0);
    expect(existsSync(join(out, "report-2026-12-02.md"))).toBe(true);
    expect(existsSync(join(out, "dataset.json"))).toBe(true);
    expect(existsSync(join(out, "dataset.csv"))).toBe(true);
    expect(existsSync(join(out, "fetch-meta.json"))).toBe(true);

    const dataset = JSON.parse(readFileSync(join(out, "dataset.json"), "utf8"));
    expect(dataset.assets.length).toBe(25);
    expect(dataset.assets.filter((asset: any) => asset.kind === "agent").length).toBe(11);
    expect(dataset.assets.filter((asset: any) => asset.kind === "command").length).toBe(11);
    expect(dataset.assets.filter((asset: any) => asset.kind === "skill").length).toBe(3);
    expect(dataset.models[0].zen.id).toBeDefined();
    expect(dataset.models[0].llm_stats).toBeDefined();
    expect(dataset.models[0].derived).toBeDefined();
    expect(dataset.assets[0].path).toBeDefined();
    expect(
      dataset.models.some((model: any) => typeof model.derived.primary_axis === "string"),
    ).toBe(true);
    const report = readFileSync(join(out, "report-2026-12-02.md"), "utf8");
    expect(report).toContain("Data by LLM Stats");
    expect(report).toContain("First run");
  });

  test("handles UNAVAILABLE, OFF_ZEN, and INHERITS fixture assets", () => {
    const out = tempOut();
    const result = run(["audit", "--root", FIXTURE_REPO], { MODEL_AUDIT_OUT_DIR: out });
    expect(result.status).toBe(0);
    const dataset = JSON.parse(readFileSync(join(out, "dataset.json"), "utf8"));
    const byPath = new Map(dataset.assets.map((asset: any) => [asset.path, asset]));
    const removed = byPath.get("agents/removed-model-agent.md") as any;
    const offZen = byPath.get("agents/off-zen-agent.md") as any;
    const skill = byPath.get("skills/demo/SKILL.md") as any;
    expect(removed.verdict).toBe("UNAVAILABLE");
    expect(removed.best_candidate).toBeNull();
    expect(removed.same_family).toContain("qwen3.8-flash");
    expect(offZen.verdict).toBe("OFF_ZEN");
    expect(skill.verdict).toBe("INHERITS");
  });

  test("never recommends experimental models by default", () => {
    const out = tempOut();
    const result = run(["audit", "--root", REPO_ROOT], { MODEL_AUDIT_OUT_DIR: out });
    expect(result.status).toBe(0);
    const dataset = JSON.parse(readFileSync(join(out, "dataset.json"), "utf8"));
    for (const asset of dataset.assets) {
      if (asset.best_candidate) {
        const candidate = dataset.models.find((model: any) => model.zen.id === asset.best_candidate);
        expect(candidate.zen.stability).toBe("stable");
      }
    }
  });

  test("audit without a key exits non-zero with guidance", () => {
    const out = tempOut();
    const result = run(["audit", "--root", REPO_ROOT], {
      MODEL_AUDIT_OUT_DIR: out,
      LLM_STATS_API_KEY: undefined,
      HOME: mkdtempSync(join(tmpdir(), "model-audit-home-")),
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("LLM_STATS_API_KEY is not set");
    expect(existsSync(join(out, "dataset.json"))).toBe(false);
  });

  test("fails closed when the Zen catalog cannot be fetched", () => {
    const fixtures = mkdtempSync(join(tmpdir(), "model-audit-bad-fixtures-"));
    writeFileSync(join(fixtures, "zen.error"), "fail");
    const out = tempOut();
    const result = run(["audit", "--root", REPO_ROOT], {
      MODEL_AUDIT_FIXTURES: fixtures,
      MODEL_AUDIT_OUT_DIR: out,
    });
    expect(result.status).toBe(1);
    expect(existsSync(join(out, "report-2026-12-02.md"))).toBe(false);
  });

  test("--allow-stale stamps the report when Zen is unavailable", () => {
    const out = tempOut();
    expect(run(["audit", "--root", REPO_ROOT], { MODEL_AUDIT_OUT_DIR: out }).status).toBe(0);

    const fixtures = mkdtempSync(join(tmpdir(), "model-audit-bad-fixtures-"));
    writeFileSync(join(fixtures, "zen.error"), "fail");
    const stale = run(["audit", "--root", REPO_ROOT, "--allow-stale"], {
      MODEL_AUDIT_FIXTURES: fixtures,
      MODEL_AUDIT_OUT_DIR: out,
    });
    expect(stale.status).toBe(0);
    expect(readFileSync(join(out, "report-2026-12-02.md"), "utf8")).toContain("STALE — do not act");
  });

  test("fetch --zen-only succeeds without a key and writes a Zen-only dataset", () => {
    const out = tempOut();
    const result = run(["fetch", "--zen-only"], {
      MODEL_AUDIT_OUT_DIR: out,
      LLM_STATS_API_KEY: undefined,
      HOME: mkdtempSync(join(tmpdir(), "model-audit-home-")),
    });
    expect(result.status).toBe(0);
    expect(existsSync(join(out, "fetch-meta.json"))).toBe(true);
    const dataset = JSON.parse(readFileSync(join(out, "dataset.json"), "utf8"));
    expect(dataset.models.length).toBeGreaterThan(0);
    expect(dataset.llmstats_fetched_at).toBeNull();
    expect(existsSync(join(out, "report-2026-12-02.md"))).toBe(false);
  });

  test("fetch --refresh writes snapshot and metadata only", () => {
    const out = tempOut();
    const result = run(["fetch", "--refresh"], { MODEL_AUDIT_OUT_DIR: out });
    expect(result.status).toBe(0);
    expect(existsSync(join(out, "fetch-meta.json"))).toBe(true);
    expect(existsSync(join(out, "snapshots", "zen-2026-12-02.json"))).toBe(true);
    expect(existsSync(join(out, "report-2026-12-02.md"))).toBe(false);
  });

  test("--allow-experimental can select a free candidate", () => {
    const out = tempOut();
    const result = run(["audit", "--root", FIXTURE_REPO, "--allow-experimental"], {
      MODEL_AUDIT_OUT_DIR: out,
    });
    expect(result.status).toBe(0);
    const dataset = JSON.parse(readFileSync(join(out, "dataset.json"), "utf8"));
    const asset = dataset.assets.find((item: any) => item.path === "agents/experimental-pick.md");
    expect(asset.best_candidate).toBe("deepseek-v4.1-flash-free");
  });

  test("low quota skips optional rankings", () => {
    const out = tempOut();
    const result = run(["audit", "--refresh"], {
      MODEL_AUDIT_OUT_DIR: out,
      MODEL_AUDIT_QUOTA_REMAINING: "10",
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("quota below 25");
    const meta = JSON.parse(readFileSync(join(out, "fetch-meta.json"), "utf8"));
    expect(meta.llmstatsCalls).toBe(1);
  });

  test("compare rejects unknown ids", () => {
    const out = tempOut();
    const result = run(["compare", "not-a-model"], { MODEL_AUDIT_OUT_DIR: out });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("unknown Zen model");
  });

  test("compare prints stats for a known model", () => {
    const out = tempOut();
    const result = run(["compare", "qwen3.8-flash"], { MODEL_AUDIT_OUT_DIR: out });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("qwen3.8-flash");
    expect(result.stdout).toContain("frontier");
  });
});
