#!/usr/bin/env bash
#
# verify-model-audit.sh — offline verification for scripts/model-audit.
#
# Runs the Bun unit tests and the CLI against local fixtures. Makes zero network
# calls. Exit 0 only when every acceptance criterion below is observed.
#
set -u

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT" || exit 2
export PATH="$HOME/.bun/bin:$PATH"

PASS=0
FAIL=0
ok()  { PASS=$((PASS+1)); printf '  \033[32m✓\033[0m %s\n' "$1"; }
bad() { FAIL=$((FAIL+1)); printf '  \033[31m✗\033[0m %s\n' "$1"; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

FIXTURES="$REPO_ROOT/scripts/model-audit/testdata"
FIXTURE_REPO="$FIXTURES/repo"
export MODEL_AUDIT_FIXTURES="$FIXTURES"
export LLM_STATS_API_KEY="fixture-test-key"
export MODEL_AUDIT_NOW="2026-12-02T12:00:00Z"
RUN_DATE="${MODEL_AUDIT_NOW%%T*}"

hash_tree() {
  find agents commands skills -type f -exec shasum {} + | sort | shasum | awk '{print $1}'
}

printf '=== Unit tests ===\n'
if bun test scripts/model-audit >"$TMP/unit.log" 2>&1; then
  ok "bun test scripts/model-audit"
else
  bad "bun test scripts/model-audit"
  tail -20 "$TMP/unit.log"
fi

printf '\n=== E2E audit against the real asset inventory ===\n'
BEFORE="$(hash_tree)"
export MODEL_AUDIT_OUT_DIR="$TMP/out"
if bun scripts/model-audit/cli.ts audit --root "$REPO_ROOT" >"$TMP/audit.log" 2>&1; then
  ok "audit exits 0"
else
  bad "audit exits non-zero"
  cat "$TMP/audit.log"
fi
AFTER="$(hash_tree)"
[ "$BEFORE" = "$AFTER" ] && ok "agents/commands/skills unchanged" || bad "asset files were modified"

REPORT="$(ls "$TMP/out"/report-*.md 2>/dev/null | head -1)"
for path in dataset.json dataset.csv fetch-meta.json; do
  [ -f "$TMP/out/$path" ] && ok "wrote $path" || bad "missing $path"
done
[ -n "$REPORT" ] && [ -f "$REPORT" ] && ok "wrote report" || bad "missing report"
if [ -n "$REPORT" ] && grep -q 'Data by LLM Stats' "$REPORT"; then
  ok "report carries LLM Stats attribution"
else
  bad "report attribution missing"
fi

if jq -e '.assets | length == 25' "$TMP/out/dataset.json" >/dev/null 2>&1; then
  ok "dataset has 25 assets"
else
  bad "dataset asset count"
fi
if jq -e '[.assets[] | select(.kind == "agent")] | length == 11' "$TMP/out/dataset.json" >/dev/null 2>&1; then
  ok "11 agents inventoried"
else
  bad "agent count"
fi
if jq -e '[.assets[] | select(.kind == "command")] | length == 11' "$TMP/out/dataset.json" >/dev/null 2>&1; then
  ok "11 commands inventoried"
else
  bad "command count"
fi
if jq -e '[.assets[] | select(.kind == "skill")] | length == 3' "$TMP/out/dataset.json" >/dev/null 2>&1; then
  ok "3 skills inventoried as inherits"
else
  bad "skill count"
fi

if jq -e '([.models[].zen.id]) as $ids | all(.assets[]; .best_candidate as $b | $b == null or ($ids | index($b)) != null)' "$TMP/out/dataset.json" >/dev/null 2>&1; then
  ok "every recommended model is in the Zen catalog"
else
  bad "a recommendation escaped the Zen catalog"
fi
if jq -e '([.models[] | select(.zen.stability == "stable") | .zen.id]) as $stable | all(.assets[]; .best_candidate as $b | $b == null or ($stable | index($b)) != null)' "$TMP/out/dataset.json" >/dev/null 2>&1; then
  ok "no experimental model recommended by default"
else
  bad "an experimental model was recommended"
fi
if grep -rq "fixture-test-key" "$TMP/out"; then
  bad "API key leaked into outputs"
else
  ok "API key absent from outputs"
fi
if jq -e '.llmstatsCalls <= 20 and .zenCalls <= 1' "$TMP/out/fetch-meta.json" >/dev/null 2>&1; then
  ok "call budget respected"
else
  bad "call budget exceeded"
fi
[ -f "$TMP/out/snapshots/zen-$RUN_DATE.json" ] && ok "Zen snapshot written" || bad "Zen snapshot missing"
if [ -n "$REPORT" ] && grep -q 'First run' "$REPORT"; then
  ok "first run reports no previous snapshot"
else
  bad "first-run catalog text missing"
fi
if jq -e '.models[0].zen.id and .models[0].llm_stats and .models[0].derived and .assets[0].path' "$TMP/out/dataset.json" >/dev/null 2>&1 &&
   jq -e '.models[] | select(.derived.primary_axis != null)' "$TMP/out/dataset.json" >/dev/null 2>&1; then
  ok "dataset shape and derived primary axis"
else
  bad "dataset shape"
fi

if bun scripts/model-audit/cli.ts audit --root "$REPO_ROOT" >"$TMP/audit2.log" 2>&1 &&
   jq -e '.llmstatsCalls == 0 and .cacheHits >= 1' "$TMP/out/fetch-meta.json" >/dev/null 2>&1; then
  ok "second run uses the LLM-Stats cache"
else
  bad "cache was not reused"
fi

printf '\n=== Fixture repo edge cases ===\n'
export MODEL_AUDIT_OUT_DIR="$TMP/fixture-out"
if bun scripts/model-audit/cli.ts audit --root "$FIXTURE_REPO" >"$TMP/fixture.log" 2>&1; then
  ok "fixture-repo audit exits 0"
else
  bad "fixture-repo audit failed"
  cat "$TMP/fixture.log"
fi
FIXTURE_DATASET="$TMP/fixture-out/dataset.json"
if jq -e '.assets[] | select(.path == "agents/removed-model-agent.md") | .verdict == "UNAVAILABLE" and .best_candidate == null and (.same_family | index("qwen3.8-flash")) != null' "$FIXTURE_DATASET" >/dev/null 2>&1; then
  ok "removed model is UNAVAILABLE with same-family ids"
else
  bad "UNAVAILABLE handling"
fi
if jq -e '.assets[] | select(.path == "agents/off-zen-agent.md") | .verdict == "OFF_ZEN"' "$FIXTURE_DATASET" >/dev/null 2>&1; then
  ok "non-Zen provider flagged OFF_ZEN"
else
  bad "OFF_ZEN handling"
fi
if jq -e '.assets[] | select(.path == "skills/demo/SKILL.md") | .verdict == "INHERITS"' "$FIXTURE_DATASET" >/dev/null 2>&1; then
  ok "skill reported as INHERITS"
else
  bad "INHERITS handling"
fi

export MODEL_AUDIT_OUT_DIR="$TMP/experimental-out"
if bun scripts/model-audit/cli.ts audit --root "$FIXTURE_REPO" --allow-experimental >"$TMP/experimental.log" 2>&1 &&
   jq -e '.assets[] | select(.path == "agents/experimental-pick.md") | .best_candidate == "deepseek-v4.1-flash-free"' "$TMP/experimental-out/dataset.json" >/dev/null 2>&1; then
  ok "--allow-experimental can select a free candidate"
else
  bad "--allow-experimental behavior"
fi

printf '\n=== Fail-closed and stale ===\n'
BAD_FIXTURES="$TMP/bad-fixtures"
mkdir -p "$BAD_FIXTURES"
printf 'fail\n' > "$BAD_FIXTURES/zen.error"
export MODEL_AUDIT_FIXTURES="$BAD_FIXTURES"
export MODEL_AUDIT_OUT_DIR="$TMP/fail-out"
if bun scripts/model-audit/cli.ts audit --root "$REPO_ROOT" >"$TMP/fail.log" 2>&1; then
  bad "Zen failure did not abort"
else
  ok "Zen failure aborts"
fi
if ls "$TMP/fail-out"/report-*.md >/dev/null 2>&1; then
  bad "recommendations written after Zen failure"
else
  ok "no recommendations after Zen failure"
fi

export MODEL_AUDIT_OUT_DIR="$TMP/out"
export MODEL_AUDIT_FIXTURES="$BAD_FIXTURES"
if bun scripts/model-audit/cli.ts audit --root "$REPO_ROOT" --allow-stale >"$TMP/stale.log" 2>&1 &&
   grep -q 'STALE — do not act' "$TMP/out/report-$RUN_DATE.md"; then
  ok "--allow-stale stamps the report"
else
  bad "stale stamp missing"
fi
export MODEL_AUDIT_FIXTURES="$FIXTURES"

printf '\n=== Missing key and zen-only fetch ===\n'
export MODEL_AUDIT_OUT_DIR="$TMP/nokey-out"
if env -u LLM_STATS_API_KEY HOME="$TMP/nohome" bun scripts/model-audit/cli.ts audit --root "$REPO_ROOT" >"$TMP/nokey.log" 2>&1; then
  bad "audit without a key succeeded"
else
  if grep -q 'LLM_STATS_API_KEY is not set' "$TMP/nokey.log"; then
    ok "missing key exits with guidance"
  else
    bad "missing-key guidance missing"
  fi
fi
[ -f "$TMP/nokey-out/dataset.json" ] && bad "dataset written without a key" || ok "no dataset without a key"

export MODEL_AUDIT_OUT_DIR="$TMP/zenonly-out"
if env -u LLM_STATS_API_KEY HOME="$TMP/nohome" bun scripts/model-audit/cli.ts fetch --zen-only >"$TMP/zenonly.log" 2>&1; then
  ok "fetch --zen-only works without a key"
else
  bad "fetch --zen-only failed"
  cat "$TMP/zenonly.log"
fi
[ -f "$TMP/zenonly-out/fetch-meta.json" ] && ok "zen-only wrote fetch metadata" || bad "zen-only metadata missing"
if jq -e '.models | length > 0' "$TMP/zenonly-out/dataset.json" >/dev/null 2>&1 &&
   jq -e '.llmstats_fetched_at == null' "$TMP/zenonly-out/dataset.json" >/dev/null 2>&1; then
  ok "zen-only writes a Zen-only dataset"
else
  bad "zen-only dataset"
fi
[ -f "$TMP/zenonly-out/report-$RUN_DATE.md" ] && bad "zen-only wrote a report" || ok "zen-only writes no report"

export MODEL_AUDIT_OUT_DIR="$TMP/refresh-out"
if bun scripts/model-audit/cli.ts fetch --refresh >"$TMP/refresh.log" 2>&1 &&
   [ -f "$TMP/refresh-out/snapshots/zen-$RUN_DATE.json" ] &&
   [ -f "$TMP/refresh-out/fetch-meta.json" ] &&
   [ ! -f "$TMP/refresh-out/report-$RUN_DATE.md" ]; then
  ok "fetch --refresh writes snapshot and metadata only"
else
  bad "fetch --refresh behavior"
fi

export MODEL_AUDIT_OUT_DIR="$TMP/quota-out"
if MODEL_AUDIT_QUOTA_REMAINING=10 bun scripts/model-audit/cli.ts audit --refresh >"$TMP/quota.log" 2>&1 &&
   grep -q 'quota below 25' "$TMP/quota.log" &&
   jq -e '.llmstatsCalls == 1' "$TMP/quota-out/fetch-meta.json" >/dev/null 2>&1; then
  ok "low quota skips optional rankings"
else
  bad "quota floor behavior"
fi

printf '\n=== compare ===\n'
export MODEL_AUDIT_OUT_DIR="$TMP/compare-out"
if bun scripts/model-audit/cli.ts compare not-a-model >"$TMP/compare-bad.log" 2>&1; then
  bad "compare accepted an unknown id"
else
  ok "compare rejects unknown ids"
fi
if bun scripts/model-audit/cli.ts compare qwen3.8-flash >"$TMP/compare.log" 2>&1 &&
   grep -q 'frontier' "$TMP/compare.log"; then
  ok "compare prints stats and frontier"
else
  bad "compare output"
fi

printf '\n=== Repo contracts ===\n'
grep -q '## Rule 11 — Model changes require a model audit' AGENTS.md && ok "AGENTS.md Rule 11 present" || bad "Rule 11 missing"
grep -q '^\.env$' .gitignore && ok ".env is gitignored" || bad ".env is not gitignored"
git check-ignore -q specs/model-audit/dataset.json && ok "specs/model-audit output is gitignored" || bad "specs/model-audit output is not gitignored"

printf '\n=== Summary ===\n'
printf 'passed=%d failed=%d\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] || exit 1
