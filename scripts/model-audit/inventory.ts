import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Asset, AssetKind, AuditConfig } from "./types.ts";

export function parseFrontmatter(text: string): Record<string, string> {
  if (!text.startsWith("---")) return {};
  const end = text.indexOf("\n---", 3);
  if (end === -1) return {};
  const block = text.slice(3, end);
  const result: Record<string, string> = {};
  for (const line of block.split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!match) continue;
    result[match[1]] = match[2].trim().replace(/^["']|["']$/g, "");
  }
  return result;
}

export function resolveModel(model: string | null): {
  provider: string | null;
  zenId: string | null;
  offZen: boolean;
} {
  if (!model) return { provider: null, zenId: null, offZen: false };
  const slash = model.indexOf("/");
  if (slash === -1) return { provider: "opencode", zenId: model, offZen: false };
  const provider = model.slice(0, slash);
  const id = model.slice(slash + 1);
  return { provider, zenId: id, offZen: provider !== "opencode" };
}

export function inferAxis(name: string, description: string, config: AuditConfig): string {
  for (const [axis, members] of Object.entries(config.axes)) {
    if (members.includes(name)) return axis;
  }
  const haystack = `${name} ${description}`.toLowerCase();
  if (/(scout|external|research)/.test(haystack)) return "price";
  if (/(review|reviewer|fixer|implement|standard|fidelity|code)/.test(haystack)) return "code";
  if (/(analyst|analy[sz]e|evaluat|conflict|dod|letsgo|spec)/.test(haystack)) return "reasoning";
  return "balanced";
}

function makeAsset(
  kind: AssetKind,
  path: string,
  name: string,
  model: string | null,
  description: string,
  config: AuditConfig,
): Asset {
  const resolved = resolveModel(model);
  const axis = kind === "skill" ? "inherits" : inferAxis(name, description, config);
  return {
    path,
    kind,
    name,
    model,
    zenId: resolved.zenId,
    provider: resolved.provider,
    axis,
    verdict: kind === "skill" ? "INHERITS" : resolved.offZen ? "OFF_ZEN" : "NO_DATA",
    bestCandidate: null,
    deltas: null,
    sameFamily: [],
    note: null,
  };
}

function readMarkdownAssets(root: string, dir: string, kind: AssetKind, config: AuditConfig): Asset[] {
  const fullDir = join(root, dir);
  if (!existsSync(fullDir)) return [];
  const assets: Asset[] = [];
  for (const file of readdirSync(fullDir).sort()) {
    if (!file.endsWith(".md")) continue;
    const text = readFileSync(join(fullDir, file), "utf8");
    const frontmatter = parseFrontmatter(text);
    const name = frontmatter.name ?? file.slice(0, -3);
    assets.push(
      makeAsset(
        kind,
        `${dir}/${file}`,
        name,
        frontmatter.model ?? null,
        frontmatter.description ?? "",
        config,
      ),
    );
  }
  return assets;
}

function readSkills(root: string, config: AuditConfig): Asset[] {
  const skillsDir = join(root, "skills");
  if (!existsSync(skillsDir)) return [];
  const assets: Asset[] = [];
  for (const entry of readdirSync(skillsDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!entry.isDirectory()) continue;
    const skillPath = join(skillsDir, entry.name, "SKILL.md");
    if (!existsSync(skillPath)) continue;
    const frontmatter = parseFrontmatter(readFileSync(skillPath, "utf8"));
    assets.push(
      makeAsset(
        "skill",
        `skills/${entry.name}/SKILL.md`,
        frontmatter.name ?? entry.name,
        null,
        frontmatter.description ?? "",
        config,
      ),
    );
  }
  return assets;
}

function readOpencodeConfig(root: string, assets: Asset[], config: AuditConfig): void {
  const path = join(root, "opencode.json");
  if (!existsSync(path)) return;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as {
      model?: string;
      agent?: Record<string, { model?: string }>;
    };
    const byName = new Map(assets.filter((asset) => asset.kind === "agent").map((asset) => [asset.name, asset]));
    for (const [name, agentConfig] of Object.entries(parsed.agent ?? {})) {
      const asset = byName.get(name);
      if (asset && agentConfig?.model) {
        const resolved = resolveModel(agentConfig.model);
        asset.model = agentConfig.model;
        asset.zenId = resolved.zenId;
        asset.provider = resolved.provider;
        asset.verdict = resolved.offZen ? "OFF_ZEN" : "NO_DATA";
        asset.note = "model from opencode.json agent override";
      }
    }
    if (typeof parsed.model === "string" && parsed.model.length > 0) {
      assets.push(
        makeAsset("config", "opencode.json", "default", parsed.model, "", config),
      );
    }
  } catch {
    // A malformed opencode.json is ignored; it is an optional override source only.
  }
}

export function inventory(root: string, config: AuditConfig): Asset[] {
  const assets: Asset[] = [
    ...readMarkdownAssets(root, "agents", "agent", config),
    ...readMarkdownAssets(root, "commands", "command", config),
    ...readSkills(root, config),
  ];
  readOpencodeConfig(root, assets, config);
  return assets.sort((a, b) => a.path.localeCompare(b.path));
}
