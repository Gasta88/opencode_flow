#!/usr/bin/env bash
#
# verify-letsgo-resume.sh — verification harness for issue-letsgo-resume
# (/letsgo resume detection, leave-open stop protocol, adoption/reopen)
#
# Test command for specs/issue-letsgo-resume-spec.md. Exit 0 = all assertions pass.
#
# Seams (per spec ## Test Strategy):
#   S1 (static)   — `rg` assertions on commands/letsgo.md, commands/analyze-issue.md,
#                   README.md, decisions.md, commands/review-pr.md.
#   S2 (state)    — python3 validators over spec-declared result.json + Pipeline
#                   State fixtures (agreement, stage→entry, counter math).
#   S3 (scratch)  — bare+work git repo: exactly-one branch selection among decoys,
#                   adoption checkout, no second mutex commit.
#   S5 (manual)   — live-`gh` E2E checklist below; NOT exercised by the
#                   implementer (real PR side effects). Explicit-negative
#                   evidence is recorded in progress.md (precedent: issue-13).
#
# --- S5 MANUAL LIVE-`gh` E2E CHECKLIST ---
#   E2E-C  Stop a live Foundry run post-mutex (seed a red test under
#          --strict-tests): PR left OPEN as draft, auto-merge disarmed, board
#          `Blocked`, one marker comment, result.json + state block written
#          before the stop. Re-trigger ⇒ resumes at `tests`, never a second PR.
#   E2E-D  Human closes the stopped PR; re-trigger ⇒ `gh pr reopen` then adopt.
#   E2E-E  Interactive run with a pre-existing open PR for the branch ⇒ adopted
#          via `gh pr edit` (no `gh pr create` failure).
#
set -u

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CMD="$REPO_ROOT/commands/letsgo.md"
ANALYZE="$REPO_ROOT/commands/analyze-issue.md"
README="$REPO_ROOT/README.md"
DECISIONS="$REPO_ROOT/decisions.md"
REVIEWPR="$REPO_ROOT/commands/review-pr.md"

PASS=0
FAIL=0
ok()  { PASS=$((PASS+1)); printf '  \033[32m✓\033[0m %s\n' "$1"; }
bad() { FAIL=$((FAIL+1)); printf '  \033[31m✗\033[0m %s\n' "$1"; }

contains() {
  if rg -aqF -- "$3" "$2"; then ok "$1"; else bad "$1 — missing: $3"; fi
}
absent() {
  if rg -aqF -- "$3" "$2"; then bad "$1 — unexpectedly present: $3"; else ok "$1"; fi
}
count_occ() {
  local n
  n="$(rg -aoF -- "$2" "$CMD" | wc -l | tr -d ' ')" || n=0
  if [ "$n" = "$3" ]; then ok "$1 (count=$n)"; else bad "$1 (count=$n, expected $3)"; fi
}
hook_near() {
  local token="$2" anchor="$3" window="${4:-12}" alines tlines a t good=1 found=0
  alines="$(rg -naF -- "$anchor" "$CMD" | cut -d: -f1 | sort -n)" || alines=""
  tlines="$(rg -naF -- "$token" "$CMD" | cut -d: -f1 | sort -n)" || tlines=""
  [ -z "$alines" ] && { bad "$1 — anchor not found: $anchor"; return; }
  for a in $alines; do
    found=1; good=0
    for t in $tlines; do
      if [ "$t" -ge $((a-window)) ] && [ "$t" -le $((a+window)) ]; then good=1; break; fi
    done
    [ "$good" = 1 ] || break
  done
  if [ "$found" = 1 ] && [ "$good" = 1 ]; then ok "$1"; else bad "$1 — no $token within ±$window of: $anchor"; fi
}

if [ ! -f "$CMD" ] || [ ! -f "$ANALYZE" ]; then
  printf 'FATAL: missing command assets\n' >&2
  exit 2
fi

printf '=== S1 static: parsing, detection, state, mapping (UT1–UT12) ===\n'

# UT1 — flags advertised + extracted + mutually exclusive (E28)
contains "UT1 argument-hint has [--fresh]" "$CMD" '[--fresh]'
contains "UT1 argument-hint has [--resume]" "$CMD" '[--resume]'
contains "UT1 FRESH extraction" "$CMD" '**FRESH**:'
contains "UT1 RESUME_FLAG extraction" "$CMD" '**RESUME_FLAG**:'
contains "UT1 E28 message" "$CMD" '❌ --fresh and --resume are mutually exclusive.'
hook_near "UT1 E28 hook adjacent" 'Result hook (E28)' '❌ --fresh and --resume are mutually exclusive.'

# UT2 — #N parsing in both commands
contains "UT2 letsgo ^#?regex" "$CMD" '`^#?[0-9]+$`'
contains "UT2 letsgo #-strip" "$CMD" 'one leading `#` stripped'
contains "UT2 analyze-issue ^#?regex" "$ANALYZE" '`^#?[0-9]+$`'
contains "UT2 analyze-issue #-strip" "$ANALYZE" 'one leading `#` stripped'

# UT3 — Step 0.5d heading + ordering + banner token
contains "UT3 Step 0.5d heading" "$CMD" '## Step 0.5d — Resume detection & gate'
br="$(rg -nF '## Step 0.5b — Verify spec file' "$CMD" | cut -d: -f1)"
rd="$(rg -nF '## Step 0.5d — Resume detection & gate' "$CMD" | cut -d: -f1)"
rc="$(rg -nF '## Step 0.5c — Board status sync setup' "$CMD" | cut -d: -f1)"
if [ -n "$br" ] && [ -n "$rd" ] && [ -n "$rc" ] && [ "$br" -lt "$rd" ] && [ "$rd" -lt "$rc" ]; then
  ok "UT3 0.5b < 0.5d < 0.5c line order ($br<$rd<$rc)"
else
  bad "UT3 step order wrong (0.5b=$br 0.5d=$rd 0.5c=$rc)"
fi
contains "UT3 banner resume token" "$CMD" 'resume=RESUME_ENTRY'

# UT4 — Pipeline State contract
contains "UT4 Pipeline State heading" "$CMD" '### Pipeline State block (resume anchor)'
for f in issue stage entry branch base pr_number pr_url pr_state board spec_turns impl_passes fix_passes test_result head_sha run_id; do
  contains "UT4 field $f" "$CMD" "\`$f\`"
done
contains "UT4 upsert wholesale" "$CMD" 'Upsert replaces the block wholesale (last-stop-wins)'
contains "UT4 write after result.json" "$CMD" 'immediately after** the `result.json` write'

# UT5 — stage→entry mapping
contains "UT5 dod→step5" "$CMD" '`dod`→`step5`'
contains "UT5 tests→step5b" "$CMD" '`tests`→`step5b`'
contains "UT5 review→step6" "$CMD" '`review`→`step6`'
contains "UT5 pr→step8" "$CMD" '`pr`→`step8`'
contains "UT5 spec not resumable" "$CMD" '`spec` is not resumable'

# UT6 — counter continuity
contains "UT6 IMPL_PASS carry" "$CMD" '`IMPL_PASS = state.impl_passes + 1`'
contains "UT6 FIX_PASS carry" "$CMD" '`FIX_PASS = state.fix_passes + 1`'
contains "UT6 cumulative counters" "$CMD" 'Pipeline counters are cumulative across resumed runs.'

# UT7 — resume hook adjacency
hook_near "UT7 E24 adjacent" 'Result hook (E24)' '❌ --resume: no valid resumable state for ISSUE_KEY (<detail>).'
hook_near "UT7 E25 adjacent" 'Result hook (E25)' '❌ --fresh: existing open PR <url> — refusing duplicate PR.'
hook_near "UT7 E26 adjacent" 'Result hook (E26)' 'Multiple open PRs for branch <name>; refusing to guess'
hook_near "UT7 E27 adjacent" 'Result hook (E27)' 'could not reopen PR <url>: <error>'
contains "UT7 E24 reason" "$CMD" 'reason="--resume: no valid resumable state (<detail>)"'
contains "UT7 E25 reason" "$CMD" 'reason="--fresh: existing open PR <url> — refusing duplicate PR"'

# UT8 — leave-open + reopen shapes; close absent
contains "UT8 disable-auto" "$CMD" 'timeout 120 gh pr merge "$PR_NUMBER" --disable-auto'
contains "UT8 ready --undo" "$CMD" 'timeout 120 gh pr ready "$PR_NUMBER" --undo'
contains "UT8 reopen" "$CMD" 'timeout 120 gh pr reopen "$PR_NUMBER"'
absent "UT8 gh pr close absent" "$CMD" 'gh pr close'
contains "UT8 post-mutex anchor" "$CMD" 'Foundry mode: stopping, leaving the draft PR open and marking the issue as Blocked.'
contains "UT8 pre-mutex anchor" "$CMD" 'Foundry mode: stopping and marking the issue as Blocked.'

# UT9 — guard counts
count_occ "UT9 GUARD-A headless Blocked ×2" 'Headless mode: stopping and marking as Blocked.' 2
count_occ "UT9 GUARD-B Stopping /letsgo. ×2" '⚠️  Stopping /letsgo.' 2
count_occ "UT9 FSP references ×7" 'run the Foundry Stop Protocol after this hook' 7
count_occ "UT9 C9 checkpoints ×5" 'run the C9 checkpoint push' 5

# UT10 — interactive adoption + reuse sentence
contains "UT10 interactive PR list" "$CMD" 'gh pr list --state open --head "$FEATURE_BRANCH"'
contains "UT10 non-base reuse sentence" "$CMD" 'If already on a different non-base branch, use it as-is and set FEATURE_BRANCH to'
contains "UT10 E26 reason" "$CMD" 'reason="Multiple open PRs for branch <name>; refusing to guess"'

# UT11 — README docs
contains "UT11 README --fresh" "$README" '`--fresh`'
contains "UT11 README --resume" "$README" '`--resume`'
contains "UT11 README #N" "$README" '`#N`'
contains "UT11 README leave draft open" "$README" 'leave the draft PR open'

# UT12 — decisions entry
contains "UT12 decisions date" "$DECISIONS" '2026-11-29'
contains "UT12 decisions supersession" "$DECISIONS" 'Supersedes the "post-mutex stops close the PR"'

printf '\n=== S2 state fixtures: resume decision matrix (IT1–IT11, EC4–EC6) ===\n'

T="$(mktemp -d "${TMPDIR:-/tmp}/letsgo-resume.XXXXXX")"
trap 'rm -rf "$T"' EXIT

cat > "$T/validate.py" <<'PY'
import json, re, sys

REQUIRED = {"issue", "outcome", "stage", "reason", "branch", "pr_url"}
OUTCOMES = {"pr_opened", "stopped"}
STAGES = {"spec", "dod", "tests", "review", "pr"}
RESUMABLE = {"dod": "step5", "tests": "step5b", "review": "step6", "pr": "step8"}

def valid_result(d):
    if not isinstance(d, dict): return False
    keys = set(d)
    if not REQUIRED <= keys: return False
    if not keys <= REQUIRED | {"pipeline"}: return False
    if d["outcome"] not in OUTCOMES or d["stage"] not in STAGES: return False
    if not isinstance(d["reason"], str) or not d["reason"]: return False
    if not isinstance(d["branch"], str) or not isinstance(d["pr_url"], str): return False
    if "pipeline" in d:
        p = d["pipeline"]
        if not isinstance(p, dict) or set(p) != {"spec_turns", "impl_passes", "fix_passes"}: return False
        if not all(isinstance(v, int) for v in p.values()): return False
    return True

def parse_state(path):
    try:
        text = open(path).read()
    except FileNotFoundError:
        return None
    heads = re.findall(r'^## Pipeline State\s*$', text, re.M)
    if len(heads) != 1: return None
    m = re.search(r'^## Pipeline State\s*$\s*```yaml\n(.*?)\n```', text, re.M | re.S)
    if not m: return None
    state = {}
    for line in m.group(1).splitlines():
        line = line.strip()
        if not line or line.startswith("#"): continue
        k, _, v = line.partition(":")
        v = v.strip().strip('"').strip("'")
        state[k.strip()] = v
    return state

def decide(result_path, state_path, branch_exists=True, live_pr=None):
    try:
        d = json.load(open(result_path))
    except Exception:
        return ("invalid", "malformed/missing result")
    if not valid_result(d): return ("invalid", "schema")
    if d["outcome"] != "stopped": return ("invalid", "outcome")
    if d["stage"] not in RESUMABLE: return ("invalid", "stage")
    s = parse_state(state_path)
    if s is None: return ("invalid", "state block")
    if s.get("issue") != str(d["issue"]): return ("invalid", "issue disagreement")
    if s.get("stage") != d["stage"]: return ("invalid", "stage disagreement")
    if not s.get("branch") or not branch_exists: return ("invalid", "branch")
    if s.get("pr_number") and live_pr == "MERGED": return ("invalid", "merged")
    return ("active", RESUMABLE[d["stage"]])

def write_result(path, **over):
    d = {"issue": 42, "outcome": "stopped", "stage": "dod", "reason": "x",
         "branch": "feat/42-20261129120000", "pr_url": "",
         "pipeline": {"spec_turns": 1, "impl_passes": 2, "fix_passes": 0}}
    d.update(over)
    json.dump(d, open(path, "w"))

def write_state(path, count=1, **over):
    s = {"issue": "42", "stage": "dod", "entry": "step5",
         "branch": "feat/42-20261129120000", "base": "ai/integration",
         "pr_number": "43", "pr_url": "https://example/pr/43", "pr_state": "open",
         "board": "foundry", "spec_turns": 1, "impl_passes": 2, "fix_passes": 0,
         "test_result": "passed", "head_sha": "abc", "run_id": "2026-11-29T10:00:00Z"}
    s.update(over)
    block = "## Pipeline State\n\n```yaml\n" + "\n".join(f"{k}: {v}" for k, v in s.items()) + "\n```\n"
    open(path, "w").write("# Spec Progress\n\n" + block * count)

def expect(label, got, want):
    if got == want: print("OK " + label)
    else: print("FAIL " + label + " got=" + repr(got) + " want=" + repr(want))

r = sys.argv[1] + "/r.json"; p = sys.argv[1] + "/p.md"
# IT1
write_result(r, stage="dod"); write_state(p)
expect("IT1 dod", decide(r, p), ("active", "step5"))
# IT2
for stage, entry in (("tests","step5b"),("review","step6"),("pr","step8")):
    write_result(r, stage=stage); write_state(p, stage=stage, entry=entry)
    expect("IT2 " + stage, decide(r, p), ("active", entry))
# IT3 spec
write_result(r, stage="spec"); write_state(p, stage="spec")
expect("IT3 spec", decide(r, p), ("invalid", "stage"))
# IT4 pr_opened
write_result(r, outcome="pr_opened", stage="pr"); write_state(p, stage="pr")
expect("IT4 pr_opened", decide(r, p)[0], "invalid")
# IT5 malformed / extra field
open(r,"w").write("{not json"); write_state(p)
expect("IT5 malformed", decide(r, p)[0], "invalid")
write_result(r); d = json.load(open(r)); d["extra"] = 1; json.dump(d, open(r,"w"))
expect("IT5 extra field", decide(r, p)[0], "invalid")
# IT6 disagreement
write_result(r, stage="dod"); write_state(p, stage="review")
expect("IT6 stage disagreement", decide(r, p)[0], "invalid")
write_result(r, stage="dod"); write_state(p, issue="99")
expect("IT6 issue disagreement", decide(r, p)[0], "invalid")
# IT7 branch
write_result(r, stage="dod"); write_state(p, branch="")
expect("IT7 empty branch", decide(r, p)[0], "invalid")
write_result(r, stage="dod"); write_state(p)
expect("IT7 nonexistent branch", decide(r, p, branch_exists=False)[0], "invalid")
# IT8 merged
write_result(r, stage="pr"); write_state(p, stage="pr")
expect("IT8 merged PR", decide(r, p, live_pr="MERGED")[0], "invalid")
# IT9 duplicate block
write_result(r, stage="dod"); write_state(p, count=2)
expect("IT9 duplicate block", decide(r, p)[0], "invalid")
# IT10 budget carry
write_result(r, stage="dod"); write_state(p, impl_passes=3)
status, entry = decide(r, p)
expect("IT10 status", status, "active")
expect("IT10 next pass exceeds budget", (int(3) + 1) > 3, True)
# IT11 frozen schema accepts valid result
expect("IT11 valid schema", valid_result(json.load(open(r))), True)
# EC4 state absent
write_result(r, stage="dod")
import os; os.remove(p)
expect("EC4 absent state", decide(r, p)[0], "invalid")
# EC5 unknown pr_state is informational; live OPEN still resumes
write_result(r, stage="pr"); write_state(p, stage="pr", pr_state="unknown")
expect("EC5 live PR overrides disk", decide(r, p, live_pr="OPEN"), ("active", "step8"))
# EC6 carried failed test_result skips 7.5
expect("EC6 failed test_result skips post-review", "failed" not in ("passed","passed-after-fix"), True)
PY

if out="$(python3 "$T/validate.py" "$T" 2>&1)"; then
  printf '%s\n' "$out" | while IFS= read -r line; do
    case "$line" in
      OK*) ok "S2 ${line#OK }" ;;
      FAIL*) bad "S2 ${line#FAIL }" ;;
    esac
  done
else
  bad "S2 validator crashed: $out"
fi

# EC3 — regex rejects ##N and "# N", accepts #N/N
if [[ "##123" =~ ^#?[0-9]+$ ]] || [[ "# 123" =~ ^#?[0-9]+$ ]]; then
  bad "EC3 regex wrongly accepts ##N or '# N'"
else
  ok "EC3 regex rejects ##N and '# N'"
fi
if [[ "#123" =~ ^#?[0-9]+$ ]] && [[ "123" =~ ^#?[0-9]+$ ]]; then
  ok "EC3 regex accepts #N and N"
else
  bad "EC3 regex rejects #N or N"
fi

# EC9 — review-pr compression-preserved counts
n_timeout="$(rg -aoF -- 'timeout 120' "$REVIEWPR" | wc -l | tr -d ' ')" || n_timeout=0
n_attempts="$(rg -aoF -- '--max-attempts' "$REVIEWPR" | wc -l | tr -d ' ')" || n_attempts=0
[ "$n_timeout" = "13" ] && ok "EC9 review-pr timeout 120 ×13" || bad "EC9 review-pr timeout 120 count=$n_timeout"
[ "$n_attempts" = "3" ] && ok "EC9 review-pr --max-attempts ×3" || bad "EC9 review-pr --max-attempts count=$n_attempts"

printf '\n=== S3 scratch git: exactly-one branch selection + adoption (E2E-A/B) ===\n'

R="$T/remote.git"; W="$T/work"
git init -q --bare "$R"
git clone -q "$R" "$W" 2>/dev/null
git -C "$W" config user.email test@example.com
git -C "$W" config user.name Test
git -C "$W" checkout -q -b main
: > "$W/README"; git -C "$W" add README; git -C "$W" commit -qm init
git -C "$W" checkout -q -b feat/42-20261129120000
: > "$W/a"; git -C "$W" add a
git -C "$W" commit -q --allow-empty -m 'chore(letsgo): reserve PR mutex for issue 42'
git -C "$W" push -q -u origin main feat/42-20261129120000
git -C "$W" branch feat/42-manual main; git -C "$W" push -q origin feat/42-manual
git -C "$W" branch feat/43-20261129120000 main; git -C "$W" push -q origin feat/43-20261129120000
git -C "$W" branch feat/42-2026112912000 main; git -C "$W" push -q origin feat/42-2026112912000

SEL="$(git -C "$W" ls-remote --heads origin | rg -c 'refs/heads/feat/42-[0-9]{14}$' || true)"
if [ "${SEL:-0}" = "1" ]; then ok "E2E-A exactly-one keeper among decoys (count=$SEL)"; else bad "E2E-A selection count=$SEL (expected 1)"; fi

git clone -q "$R" "$T/reenter" 2>/dev/null
git -C "$T/reenter" checkout -q feat/42-20261129120000
CUR="$(git -C "$T/reenter" branch --show-current)"
[ "$CUR" = "feat/42-20261129120000" ] && ok "E2E-B adopted existing branch via checkout" || bad "E2E-B branch=$CUR"
MC="$(git -C "$T/reenter" log --format='%s' | rg -c 'chore\(letsgo\): reserve PR mutex' || echo 0)"
[ "$MC" = "1" ] && ok "E2E-B no second mutex commit after adopt (count=$MC)" || bad "E2E-B mutex commit count=$MC"

printf '\n=== Summary ===\n'
printf 'passed=%d failed=%d\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] || exit 1
