---
description: Run the full pipeline end-to-end — analyze, auto-resolve spec conflicts, implement, review along three axes (bugs/standards/spec), remediate, and open a PR.
argument-hint: <path-to-light-spec> [--quick] [--headless] [--fresh] [--resume] [--base <branch>] [--merge-mode <auto|direct>] [--max-spec-turns N] [--max-impl-passes N] [--max-fix-passes N] [--auto-commit] [--no-auto-commit] [--risk-budget N] [--strict-tests] [--no-strict-tests] [--make-ci] [--spec-confidence N]
agent: build
model: opencode/glm-5.3-flash
---

# Let's Go: $ARGUMENTS
You are the top-level pipeline governor. You do not analyse, write code, or
review anything yourself — you dispatch to subagents in sequence and enforce
the gates between phases. This command inlines the logic of `/analyze-issue`,
`/review-spec`, `/implement-spec`, `/implement-loop`, `/review-code`, and
`/create-pr` because commands cannot invoke other commands directly. Follow
the spec-driven-workflow skill exactly throughout.

## Step R — Result Contract
The auto-flow driver reads `specs/issue-ISSUE_KEY-result.json`; every exit carries a `Result hook (E1)`…`Result hook (E17)` line with its exact `outcome`/`stage`/`reason`.

### JSON template
Write exactly these fields; the schema is frozen (never add/rename a field, never write driver-side values `timeout`, `no_result`, `interrupted`, `make_ci_failed`, `merge_failed`):
```json
{
  "issue": 42,
  "outcome": "pr_opened",
  "stage": "pr",
  "reason": "PR opened successfully",
  "branch": "feat/42-20261010120000",
  "pr_url": "https://github.com/owner/repo/pull/43",
  "pipeline": { "spec_turns": 2, "impl_passes": 1, "fix_passes": 2 }
}
```
### Field derivation rules
- `issue`: `ISSUE_KEY`; JSON number for `^[0-9]+$`, else string. Pre-0.5 exits: numeric first token, else the Step 0 key.
- `outcome`: `"pr_opened"` (E17) or `"stopped"` (all others).
- `stage`: last phase reached — `"spec"`, `"dod"`, `"tests"`, `"review"`, `"pr"` (E11 ⇒ `"tests"`).
- `reason`: non-empty; quotes the stop message.
- `branch`: `FEATURE_BRANCH`, else `""`; `pr_url`: URL from `gh pr create`, else `""` (never null).
- `pipeline`: cumulative optional `{ "spec_turns", "impl_passes", "fix_passes" }` ints (Step 2 turns; Step 5 passes, 1 quick; Step 7 passes; 5b/7.5 not counted); unreached = 0; **omit** before Step 1.
### Write protocol
1. Path `specs/issue-ISSUE_KEY-result.json` (git-ignored, never committed).
2. `last-run-wins`; never append.
3. One atomic `write` with complete JSON.
4. Write **immediately before** the stop message; E17 after `gh pr create` returns and before the Step 9 report.
5. A failed write prints `⚠️  Result file write failed: <error>. Continuing with the stop anyway.` and the driver derives `no_result`.
### Standing rule
`Any current or future stop` in `/letsgo` (including non-enumerated exits) MUST write `specs/issue-ISSUE_KEY-result.json` per this contract before ending, with the exited phase's `stage` and a descriptive `reason`. Add a `Result hook` line whenever a new exit is added.

### Comment mirror (surface op F3) — exactly one result comment (Foundry mode)
In Foundry mode every exit upserts one issue comment carrying `<!-- opencode-flow:result -->`. Run F3 with `$GH_OWNER`, `$GH_REPO`, `$GH_ISSUE_NUMBER`, `$RESULT_COMMENT_FILE`. Body: marker line first, then `outcome`, `stage`, `reason`, `branch`, `pr_url`, timestamp. F3 finds by marker → PATCH, else create. Token hygiene: no token value ever appears in argv, stdout, `result.json`, comments, or files — ambient `gh auth` only. Delete `result-comment.md` after upsert; never commit it.

### Pipeline State block (resume anchor)
`specs/issue-ISSUE_KEY-progress.md` carries exactly one `## Pipeline State` heading whose body is one fenced `yaml` block. Upsert replaces the block wholesale (last-stop-wins). Any stop at or after Step 1 writes it **immediately after** the `result.json` write. Fields, empty string when unknown: `issue`, `stage`, `entry`, `branch`, `base`, `pr_number`, `pr_url`, `pr_state`, `board`, `spec_turns`, `impl_passes`, `fix_passes`, `test_result`, `head_sha`, `run_id`. `issue`/`stage` must agree with `result.json`; `pr_state` is informational only — resume re-reads the live PR. Pipeline counters are cumulative across resumed runs.

### Foundry hooks (E18–E23, E17-F) — registered per the standing rule
Schema unchanged; full lines live at each exit.
| Hook | Exit | outcome | stage | reason | Extra Foundry actions |
|------|------|---------|-------|--------|------------------------|
| E18 | `--merge-mode` invalid (Step 0) | `stopped` | `spec` | `--merge-mode requires auto or direct` | none (pre-board) |
| E19 | Preflight fail (Step 0.6) | `stopped` | `spec` | see Step 0.6 | comment; `Blocked` iff board reachable |
| E20 | Board claim fail (Step 0.7) | `stopped` | `spec` | see Step 0.7 | comment; no branch/PR |
| E21 | Branch safety (Step 0.1-F) | `stopped` | `spec` | see Step 0.1-F | comment; `Blocked` |
| E22 | Mutex fail (Step 0.8) | `stopped` | `pr` | see Step 0.8 | leave PR draft iff created; `Blocked`; comment |
| E23 | Land fail (Step 8e-L) | `stopped` | `pr` | see Step 8e-L | leave PR draft + `Blocked` (OD1 superseded); comment |
| E17-F | Success (8e-L) | `pr_opened` | `pr` | `PR opened successfully` | board `In Progress`; comment; existing `pr_url` |

### Resume hooks (E24–E28) — registered per the standing rule
- **E24** (`--resume`, no valid state, 0.5d): stopped/spec, `--resume: no valid resumable state (<detail>)`; result only.
- **E25** (`--fresh`, matching open PR, 0.5d): stopped/spec, `--fresh: existing open PR <url> — refusing duplicate PR`; pre-board.
- **E26** (interactive 8e, ≥2 open PRs): stopped/pr, multiple open PRs — see 8e; `Blocked` iff `BOARD_SYNC=interactive`.
- **E27** (reopen failed, 0.1-F): stopped/spec, reopen failed — see 0.1-F; Foundry Stop Protocol (pre-mutex).
- **E28** (`--fresh` + `--resume`, Step 0): stopped/spec, `--fresh and --resume are mutually exclusive`; pre-board.

Existing E1–E16 keep their declared values verbatim; every post-mutex stop
additionally executes the Foundry Stop Protocol.
---

## Step 0 — Parse arguments
`$ARGUMENTS` = light-spec path + flags.
- **FILE_PATH**: first token; `^#?[0-9]+$` strips a leading `#` at 0.5. **ISSUE_KEY**: basename sans `.md`, one leading `issue-` stripped.
- **QUICK_MODE** `--quick`; **HEADLESS** `--headless`; **MAKE_CI** `--make-ci`; **FRESH**: `--fresh`; **RESUME_FLAG**: `--resume`.
- **MAX_SPEC_TURNS** `3`, **MAX_IMPL_PASSES** `3`, **MAX_FIX_PASSES** `3`, **RISK_BUDGET** `0`, **SPEC_CONFIDENCE** `0.0` (values after flags; 0.0 = escalate all).
- **AUTO_COMMIT** true unless `--no-auto-commit` (`--auto-commit` forces true). **STRICT_TESTS** true if `--strict-tests` or HEADLESS; false only with `--no-strict-tests`.
- **FRESH + RESUME_FLAG** ⇒ 📄 **Result hook (E28):** write `result.json` (§Step R): `outcome="stopped"`, `stage="spec"`, `reason="--fresh and --resume are mutually exclusive"`, `branch=""`, `pipeline` omitted. Print `❌ --fresh and --resume are mutually exclusive.` and STOP.
- **BASE**: the token immediately after `--base`, else `null`; strip a leading `origin/`. Missing/flag-like ⇒ 📄 **Result hook (E1):** write `result.json` (§Step R): `outcome="stopped"`, `stage="spec"`, `reason="--base requires a branch name"`. Print `❌ --base requires a branch name (e.g. --base ai/integration).` and STOP. **BASE_EFFECTIVE** = `BASE` else `default(origin/HEAD)`; resolves into `BASE_BRANCH`/`BASE_REF`.
- **MERGE_MODE**: the token immediately after `--merge-mode` if present, else `auto`; `Valid values: `auto`, `direct``; invalid ⇒ 📄 **Result hook (E18):** write `result.json` (§Step R): `outcome="stopped"`, `stage="spec"`, `reason="--merge-mode requires auto or direct"`, `branch=""`, `pipeline` omitted. Print `❌ --merge-mode requires auto or direct (e.g. --merge-mode auto).` and STOP.
- **FOUNDRY_MODE**: `true` if and only if HEADLESS is `true` AND BASE is not `null`; else `false`. Activates 0.6/0.7/0.1-F/0.8, Push Protocol, 8e-L, Stop Protocol; otherwise interactive, unchanged except for the best-effort board status sync (Step 0.5c). `BOARD_SYNC` = `foundry` when FOUNDRY_MODE is `true`, else `interactive` when a numeric issue resolves on a linked board, else `off`.
**Load skill (AC1):**
```
Load skill: foundry-headless-contract
```
Reference F1–F4; no inline `gh project` recipes. `--quick` remains allowed in Foundry mode.

## Step 0.5 — GitHub issue detection & materialize
If the first token matches `^#?[0-9]+$`, treat it as a GitHub issue: **ISSUE_NUMBER** = token with one leading `#` stripped; **ISSUE_KEY** = its string; **FILE_PATH** = `specs/{ISSUE_KEY}.md`.
```bash
gh issue view <ISSUE_NUMBER> --json number,title,body,url,state
```
Capture **ISSUE_URL** (blank for non-numeric). Failure ⇒ 📄 **Result hook (E2):** write `result.json` (§Step R): `outcome="stopped"`, `stage="spec"`, `reason="Could not fetch GitHub issue"`. Print `❌ Could not fetch GitHub issue #<ISSUE_NUMBER>. Run `gh auth login` or verify the issue exists.` and STOP. `state == CLOSED` ⇒ warn `⚠️  GitHub issue #<ISSUE_NUMBER> is closed. Proceeding anyway.`
Materialize: if `FILE_PATH` exists, use it as-is → Step 1; else write `# {ISSUE_KEY}`, a `<!-- Source: GitHub Issue #... -->` comment, `## Title`, and `## Body` (verbatim) → Step 1.
## Step 0.5b — Verify spec file (common gate)
After 0.5 resolves FILE_PATH/ISSUE_KEY, verify it exists and is readable. Not ⇒ 📄 **Result hook (E3):** write `result.json` (§Step R): `outcome="stopped"`, `stage="spec"`, `reason="File not found"` (use the numeric first token as `issue`). Print `❌ File not found: <FILE_PATH>` and STOP.
Banner:
```
🚀 /letsgo issue-ISSUE_KEY | quick=QUICK_MODE headless=HEADLESS base=BASE_EFFECTIVE foundry=FOUNDRY_MODE merge-mode=MERGE_MODE spec-turns=MAX_SPEC_TURNS impl-passes=MAX_IMPL_PASSES fix-passes=MAX_FIX_PASSES auto-commit=AUTO_COMMIT risk-budget=RISK_BUDGET strict-tests=STRICT_TESTS make-ci=MAKE_CI spec-confidence=SPEC_CONFIDENCE resume=RESUME_ENTRY
```

## Step 0.5d — Resume detection & gate
Sets **RESUME** (`off|active|fresh`) and **RESUME_ENTRY** (`none|step5|step5b|step6|step8`).
1. Read `specs/issue-ISSUE_KEY-result.json` (frozen 7-field schema) and the single `## Pipeline State` yaml block in `specs/issue-ISSUE_KEY-progress.md`.
2. **Valid** iff result parses; `outcome=="stopped"`; `stage ∈ {dod,tests,review,pr}`; block `issue`/`stage`/`branch` agree; branch resolves; live PR is `OPEN`/`CLOSED` (never `MERGED`).
3. **Modes:** valid ⇒ `RESUME=active`, entry per table, print `♻️  Resuming ISSUE_KEY at RESUME_ENTRY (carried: spec_turns=N impl_passes=N fix_passes=N).` Neither flag + invalid ⇒ `RESUME=off`, print `ℹ️  Prior run state not resumable (<reason>). Restarting from Step 1.` `--resume` + invalid ⇒ 📄 **Result hook (E24):** write `result.json` (§Step R): `outcome="stopped"`, `stage="spec"`, `reason="--resume: no valid resumable state (<detail>)"`, `branch=""`, `pipeline` omitted; print `❌ --resume: no valid resumable state for ISSUE_KEY (<detail>).` and STOP. `--fresh` ⇒ `RESUME=fresh`; exactly one open `^feat/ISSUE_KEY-[0-9]{14}$` PR ⇒ 📄 **Result hook (E25):** write `outcome="stopped"`, `stage="spec"`, `reason="--fresh: existing open PR <url> — refusing duplicate PR"`, `branch=""`, `pipeline` omitted; print `❌ --fresh: existing open PR <url> — refusing duplicate PR.` and STOP; else continue.
4. **Stage → entry:** `dod`→`step5` (`IMPL_PASS = state.impl_passes + 1`), `tests`→`step5b`, `review`→`step6` (`FIX_PASS = state.fix_passes + 1`), `pr`→`step8`; `spec` is not resumable.
5. `RESUME_ENTRY != none` ⇒ print `⏭️  Resume: skipping Steps 1–4.` and jump to the mapped step.

## Step 0.5c — Board status sync setup (interactive, best-effort)
Runs when FOUNDRY_MODE is `false` and 0.5 resolved a numeric issue.
1. `GH_OWNER`/`GH_REPO` from `git remote get-url origin`; no GitHub origin ⇒ `BOARD_SYNC=off`.
2. F1: exactly one project ⇒ bind PROJECT_NUMBER/PROJECT_OWNER; zero/≥2/error ⇒ `BOARD_SYNC=off` + `ℹ️  Board sync disabled (no single linked project).`
3. F2 `$TARGET_STATUS` = `In Progress`; any `F2_*` failure ⇒ `BOARD_SYNC=off` + `ℹ️  Board sync disabled (status write unavailable).`
4. Success ⇒ `BOARD_SYNC=interactive`; otherwise `off` (Foundry claims in 0.7).
### Board status by phase
| Phase | Status | Where |
|-------|--------|-------|
| Run starts (intake) | `In Progress` | Foundry 0.7; interactive 0.5c |
| Code review begins (Step 6) | `In Review` | F2 (best-effort) |
| PR opened / land success (8e / 8e-L) | `In Review` | F2 (no-op if already) |
| Any post-claim stop | `Blocked` | Foundry Stop Protocol; interactive rule |
**Never write `Ready`** (brainstorm-owned) **or `Integrated`** (reconciler-owned). `In Review` is best-effort: missing option (`F2_OPTION_MISSING`) keeps `In Progress`; never create it.
### Interactive board stop (standing rule)
Any non-Foundry stop reached after `BOARD_SYNC=interactive` claimed `In Progress` runs F2 `Blocked` before printing its stop (best-effort; failure does not change the stop). Stops before the claim (E1–E4) leave status untouched. Foundry stops use the Foundry Stop Protocol — never both.

## Step 0.6 — Foundry preflight (fail closed)
Runs ONLY in FOUNDRY_MODE after 0.5b; no write until pass.
0. **Repo coordinates:** derive `GH_OWNER`/`GH_REPO` from `git remote get-url origin` (Step 0.5c does this for interactive mode and is skipped here); no GitHub origin or parse failure ⇒ E19. F1/F2/F3 depend on both variables.
📄 **Result hook (E19):** write `result.json` (§Step R): `outcome="stopped"`, `stage="spec"`, `reason="Foundry preflight failed: <specific>"`, `branch=""`, `pr_url=""`, `pipeline` omitted — then the Foundry Stop Protocol (pre-mutex: no PR, no close).
**Live body (OD3):** parse the LIVE GitHub issue body, never the possibly-stale materialized file: `timeout 120 gh issue view <ISSUE_NUMBER> --json body --jq '.body'`. Unset ISSUE_NUMBER/failure/timeout ⇒ E19.
- **F1:** exactly one project ⇒ bind PROJECT_NUMBER/PROJECT_OWNER; zero/≥2 ⇒ E19 (no writes, no `Blocked`).
- **F2:** `Status` with exact `In Progress` and `Blocked` (plus `Ready`/`Integrated`); `In Review` optional. Missing required ⇒ E19; never create/rename options.
- **Foundry fit:** body has `## Foundry fit` with exact `Fit: yes`; missing/`Fit: no` ⇒ E19.
- **Blocked by:** ONLY same-repo `#<N>` and external `OWNER/REPO#<N>` list refs; bare `N`, URL, `ISSUE-123` — anything else fails closed ⇒ E19. `None — can start immediately` = no blockers.
  - C3: `timeout 120 gh issue view <M> --json state` or `timeout 120 gh issue view <M> -R <OWNER>/<REPO> --json state`; pass ⇔ `CLOSED`/`MERGED`.
  - C4 (same-repo OPEN only): GraphQL Status; pass ⇔ `field.name == "Status"` and `name == "Integrated"` (exact, case-sensitive). External OPEN/other/zero/error ⇒ E19.
Unresolved/timeout ⇒ E19; never blind retry.

## Step 0.7 — Board claim (In Progress)
Runs ONLY when FOUNDRY_MODE is `true`, immediately after Step 0.6 passes and before Step 0.1 — the claim is written before the first `git checkout -b`, commit, or push (AC2).
F2 `$TARGET_STATUS` = `In Progress`. `BOARD_SYNC=foundry`. Never write `Ready` (brainstorm) or `Integrated` (reconciler); `In Review` at Step 6; `Blocked` only via the Foundry Stop Protocol.
On write error or timeout ⇒ 📄 **Result hook (E20):** write `result.json` (§Step R): `outcome="stopped"`, `stage="spec"`, `reason="Board claim failed: <error>"`, `branch=""`, `pr_url=""`, `pipeline` omitted — then the Foundry Stop Protocol (its `Blocked` attempt still runs where the board is reachable).

## Foundry Stop Protocol (single definition)
Every Foundry-mode stop from Step 0.6 onward executes this in order. It is defined once here and referenced by each stop:
1. **Result file** — write the stop's `Result hook` line before any message.
2. **Comment** — upsert the one marker comment per C11 (find → PATCH, else create).
3. **Leave the PR open as a draft** — only if the mutex PR exists (Step 0.8 onward); pre-mutex stops (E19/E20/E21) skip. Disarm auto-merge, then restore draft; a failure is logged and the stop continues:
```bash
[ "$(timeout 120 gh pr view "$PR_NUMBER" --json autoMergeRequest --jq '.autoMergeRequest')" != "null" ] && timeout 120 gh pr merge "$PR_NUMBER" --disable-auto
[ "$(timeout 120 gh pr view "$PR_NUMBER" --json isDraft --jq '.isDraft')" = "false" ] && timeout 120 gh pr ready "$PR_NUMBER" --undo
```
4. **Board release** — F2 `$TARGET_STATUS` = `Blocked`; if unresolved or the write fails, `record the error and continue — never abort mid-stop`.
5. **Stop message** — post-mutex prints `Foundry mode: stopping, leaving the draft PR open and marking the issue as Blocked.`; pre-mutex prints `Foundry mode: stopping and marking the issue as Blocked.` — then STOP.
Success leaves the board `In Review`; `/letsgo` never writes `Integrated`.
### Step 0.1 — Create feature branch up front
**BASE set:**
```bash
BASE_BRANCH=<BASE>
BASE_REF=origin/$BASE_BRANCH
git fetch origin $BASE_BRANCH
```
Fetch failure ⇒ 📄 **Result hook (E4):** write `result.json` (§Step R): `outcome="stopped"`, `stage="spec"`, `reason="Remote branch not found (fetch failed)"`, `branch=""`, `pipeline` omitted. Print `❌ Remote branch origin/<BASE> not found (fetch failed). Stopping.` and STOP.
If current == BASE_BRANCH, create:
```bash
FEATURE_BRANCH="feat/ISSUE_KEY-$(date +%Y%m%d%H%M%S)"
git checkout -b $FEATURE_BRANCH $BASE_REF
```
If already on a different non-base branch, use it as-is and set FEATURE_BRANCH to the current branch name — `BASE_REF` still points at `origin/<BASE>`.
**Step 0.1-F — Foundry branch variant (FOUNDRY_MODE only).** When FOUNDRY_MODE is `true`, this variant OVERRIDES the reuse sentence above — a non-base branch is never reused.
- `RESUME=active` with `state.branch` ⇒ adopt and resolve its PR:
```bash
timeout 120 git fetch origin "$state.branch" && timeout 120 git checkout "$state.branch"
gh pr list --state all --json number,url,state,isDraft,baseRefName,headRefName --jq '[.[] | select(.headRefName | test("^feat/<N>-[0-9]{14}$")) | select(.state != "MERGED")]'
```
One `OPEN` ⇒ adopt; one `CLOSED` ⇒ `timeout 120 gh pr reopen "$PR_NUMBER"` then adopt (failure ⇒ E27); 0/≥2 ⇒ E21 (E24 with `--resume`). Set FEATURE_BRANCH/PR_NUMBER/PR_URL; skip 0.8.
- else equals BASE_BRANCH ⇒ create as above (`feat/<N>-...`); verify `git merge-base HEAD $BASE_REF` must equal `$(git rev-parse $BASE_REF)` (else E21).
- else not BASE_BRANCH ⇒ RESUME_CHECK — never reuse it, with one driver-created exception:
```bash
gh pr list --state open --json number,url,headRefName,isDraft --jq '[.[] | select(.headRefName | test("^feat/<N>-[0-9]{14}$"))]'
```
One match ⇒ adopt `headRefName`/`number`/`url`, then `timeout 120 git fetch origin $FEATURE_BRANCH && timeout 120 git checkout $FEATURE_BRANCH`; skip 0.8. 0 or ≥2 matches ⇒ E21 fail-closed, except the one driver-created case: zero matches when the current branch is exactly `feat/<N>` (no timestamp) — the host driver creates it fresh from `origin/<BASE>` under its dispatch lock and never reuses it — verify `test "$(git merge-base HEAD $BASE_REF)" = "$(git rev-parse $BASE_REF)"`, then adopt it as FEATURE_BRANCH and continue to 0.8.
📄 **Result hook (E21):** write `result.json` (§Step R): `outcome="stopped"`, `stage="spec"`, `reason="Branch safety stop: non-base branch not reused / resume ambiguity"`, `branch=""` (or FEATURE_BRANCH when create ran), `pr_url=""`, `pipeline` omitted — then the Foundry Stop Protocol (pre-mutex: comment + `Blocked`).
📄 **Result hook (E27):** if `gh pr reopen` fails, write `outcome="stopped"`, `stage="spec"`, `reason="Resume failed: could not reopen PR <url>: <error>"`, `branch=FEATURE_BRANCH`, `pr_url=PR_URL`, `pipeline` omitted — then the Foundry Stop Protocol (pre-mutex shape).
**BASE null:**
```bash
BASE_BRANCH=$(git symbolic-ref refs/remotes/origin/HEAD 2>/dev/null | sed 's|refs/remotes/origin/||' || echo main)
[ -z "$BASE_BRANCH" ] && BASE_BRANCH=main
```
`BASE_REF=$BASE_BRANCH` (no fetch). If current == BASE_BRANCH: `FEATURE_BRANCH="feat/ISSUE_KEY-$(date +%Y%m%d%H%M%S)"`, `git checkout -b $FEATURE_BRANCH`. If `RESUME=active` and `state.branch` exists, check it out; else use the current non-default branch. Store BASE_BRANCH, BASE_REF, FEATURE_BRANCH.

## Step 0.8 — Draft-PR mutex (Foundry concurrency lock)
Runs ONLY in FOUNDRY_MODE, after 0.1-F and before 0.25 — the draft PR exists before any implementation commit (AC4). Skipped when Step 0.1-F adopted a PR (never open a second, FR10). Write `pr-mutex-body.md` (`Foundry run in progress — pipeline results land here`; delete after create):
```bash
git commit --allow-empty -m "chore(letsgo): reserve PR mutex for issue <N>"
```
C10 pre-push scan (match blocks), then:
```bash
timeout 120 git push -u origin "$FEATURE_BRANCH"
gh pr create --draft --base "$BASE_BRANCH" --title "ISSUE_KEY: <short summary>" --body-file pr-mutex-body.md
```
Capture PR_URL/PR_NUMBER; pass only the bare `$BASE_BRANCH` (git uses `$BASE_REF`, gh never does). Empty-commit/C10/push/create/timeout failure ⇒ 📄 **Result hook (E22):** write `result.json` (§Step R): `outcome="stopped"`, `stage="pr"`, `reason="Draft-PR mutex failed: <error>"`, `branch=FEATURE_BRANCH`, `pr_url=""` unless created, `pipeline` omitted — then the Foundry Stop Protocol (leave the PR open as a draft iff created; `Blocked`).
## Push Protocol (Foundry mode)
`/letsgo` owns every `git push`; subagents commit only (`agents/spec-implementer.md`).
- **Checkpoint pushes (C9):** `timeout 120 git push origin "$FEATURE_BRANCH"` after each commit-producing stage: Step 5 pass end, Step 5b fix-loop end (if committed), Step 7d fix pass end, Step 7.5 fix-loop end, Step 8c final commit.
- **No force-push:** force-push in any form is forbidden everywhere in `/letsgo`. A rejected non-force push means another writer holds the branch — that stage's failure + Foundry Stop Protocol; never retry with a forced push.
- **Scan-before-every-push (C10):** before EVERY push, check staged/worktree paths against `.env*`, `*.pem`, `*.key`, `*credentials*`, `*secret*`, `.DS_Store` via `git status --short` and `git diff --cached --name-only`. Match ⇒ stop with `reason="Sensitive-file pattern matched before push"` + Foundry Stop Protocol (leave draft PR open + `Blocked` post-mutex).
- **Timeout bounds (C13):** every git/gh network call is `timeout 120 ...` (or `gtimeout 120 ...`); a timeout is that command's failure ⇒ its hook + Foundry Stop Protocol, never a blind retry.

### Step 0.25 — Trivial-change detection
If `## Title` or `## Body` in FILE_PATH contains any (case-insensitive) of `typo`, `rename`, `reorder`, `bump version`, `update version`, `whitespace`, `format`, `trailing`, `remove unused`, `fix typo`, AND the body is a single-file or single-line change, TRIVIAL_MODE = `true`; else `false`.
TRIVIAL_MODE `true` and QUICK_MODE `false` → print:
```
ℹ️  Trivial change detected. Skipping spec review gate.
```
Set SKIP_SPEC_REVIEW = `true`. This does NOT skip spec generation (Step 1) — only Steps 2–3.
---

## Step 1 — Analyze issue
`RESUME_ENTRY != none` ⇒ skip Steps 1–4 and jump to the mapped step; never re-dispatch the analyst. On a spec-stage restart, tell the analyst to preserve existing `## Implementation Progress` and loop/error sections in `progress.md`.
QUICK_MODE ⇒ `@spec-analyst-quick`: *"Generate a fast-path spec for ISSUE_KEY from `FILE_PATH`. Store outputs under `specs/`. Follow the spec-driven-workflow skill exactly."* Else `@spec-analyst`: *"Generate a full 6-phase spec for ISSUE_KEY from `FILE_PATH`. Store outputs under `specs/`. Follow the skill exactly."*
Print `✅ Spec ready: specs/issue-ISSUE_KEY-{findings,progress,spec}.md`. QUICK_MODE or SKIP_SPEC_REVIEW ⇒ **Step 4**.

## Step 2 — Automated spec conflict resolution (full mode only)
`AUTO_TURN=1`, `VERDICT="CONFLICTS"`, `MAX_SEVERITY="none"`. While CONFLICTS and AUTO_TURN <= MAX_SPEC_TURNS:
1. `@spec-conflict-checker` (*"Check issue ISSUE_KEY for conflicts. Spec: `specs/issue-ISSUE_KEY-spec.md`"*). `CLEAR` ⇒ VERDICT=CLEAR; `CONFLICTS` ⇒ VERDICT=CONFLICTS, MAX_SEVERITY = highest of `critical` > `warning` > `cosmetic` (untagged = `warning`).
2. Log the turn (`topic_key: "pipeline/ISSUE_KEY/automated-spec-review"`; Engram unavailable → `progress.md`).
3. If CONFLICTS and AUTO_TURN < MAX_SPEC_TURNS: `@spec-analyst` *"Revise the spec for these findings. Spec: `specs/issue-ISSUE_KEY-spec.md`; progress: `specs/issue-ISSUE_KEY-progress.md`. Conflicts: CHECK_OUTPUT. Regenerate only affected sections; do not discard unrelated work; update progress.md."*
Exit: CLEAR ⇒ `✅ Spec for ISSUE_KEY cleared automated conflict checks (turn AUTO_TURN/MAX_SPEC_TURNS).` → Step 4.
After MAX_SPEC_TURNS with CONFLICTS: cosmetic ⇒ auto-approve (log `"Automated Spec Review — Auto-approved for ISSUE_KEY"`) → Step 4; SPEC_CONFIDENCE > 0.0 and no critical/warning left after filtering ⇒ auto-approve → Step 4; else → Step 3.

## Step 3 — Human escalation
Only when automated resolution did not clear and MAX_SEVERITY is `critical`/`warning`.
### 3-headless — Headless mode
HEADLESS ⇒ do NOT ask. Print:
```
⚠️  Spec for ISSUE_KEY still has open conflicts after MAX_SPEC_TURNS automated turns.
    Headless mode: stopping and marking as Blocked.
```
📄 **Result hook (E5):** write `result.json` (§Step R): `outcome="stopped"`, `stage="spec"`, `reason="Spec conflicts unresolved after MAX_SPEC_TURNS automated turns; headless stop (Blocked)"`. If FOUNDRY_MODE, run the Foundry Stop Protocol after this hook. Log `mem_update` (`topic_key: "pipeline/ISSUE_KEY/automated-spec-review"`, title `"Headless Stop — Spec Conflicts for ISSUE_KEY"`). Stop the entire pipeline.
### 3.0 — decisions.md fallback
If `decisions.md` unambiguously covers a `Decision` conflict: `@spec-analyst` (*"Apply the existing decision from `decisions.md` to resolve the conflict. Spec: `specs/issue-ISSUE_KEY-spec.md`. Conflict: <...>. Applicable decision: <entry>. Update only the conflicting section."*), then re-run `@spec-conflict-checker`; CLEAR ⇒ `✅ Spec for ISSUE_KEY resolved via decisions.md.` → **Step 4**.
Otherwise present the spec (read in full, show CHECK_OUTPUT) and ask:
```
How would you like to proceed?
  [A] Approve as-is
  [R] Request changes
  [J] Reject
```
### 3a — Approve
`mem_update` `topic_key: "pipeline/ISSUE_KEY/human-review"`, title `"Human Review — Approved for ISSUE_KEY"`; Engram unavailable → append `## Human Review
- [x] Approved by user on <YYYY-MM-DD>` to `progress.md`. Print `✅ Spec approved for ISSUE_KEY.` → **Step 4**.
### 3b — Request changes
Collect free-text feedback (re-prompt if empty); `@spec-analyst` with the `/review-spec` Step 5b revision contract + feedback; re-present and return to the decision prompt. This human loop is not subject to MAX_SPEC_TURNS.
### 3c — Reject or no resolution
Do NOT delete files. Print:
```
⚠️  Spec for ISSUE_KEY was not approved. Stopping /letsgo.
    Files remain on disk as an audit trail under specs/.
```
📄 **Result hook (E6):** write `result.json` (§Step R): `outcome="stopped"`, `stage="spec"`, `reason="Spec was not approved (human rejection at Step 3c)"`. Stop; no implementation, review, or PR.

## Step 4 — Fetch external documentation
`@external-scout`: *"Fetch external dependency docs for issue ISSUE_KEY. Spec: `specs/issue-ISSUE_KEY-spec.md`."* `NO_EXTERNAL_DEPS` → continue; else it writes `specs/issue-ISSUE_KEY-extdocs.md`.

## Step 5 — Implementation

### QUICK_MODE `true`
Invoke `@spec-implementer`:
> Implement issue **ISSUE_KEY** from `specs/issue-ISSUE_KEY-spec.md`. Track progress. Follow the skill exactly.
Print `✅ Implementation complete for ISSUE_KEY.` → **Step 5b**.

### QUICK_MODE `false` — DoD-gated loop
`IMPL_PASS = state.impl_passes + 1` when `RESUME_ENTRY=step5`, else `1`; `DOD_VERDICT="FAIL"`. While FAIL and IMPL_PASS <= MAX_IMPL_PASSES:
**5a — Implement:** pass 1 fresh ⇒ `@spec-implementer` *"Implement issue ISSUE_KEY from `specs/issue-ISSUE_KEY-spec.md`. Track progress. Follow the skill exactly."* Later/resume ⇒ *"Resume ISSUE_KEY from the spec. Previous DoD failures: <FAIL_REASON; on resume read the last `## Loop Pass` in progress.md/Engram>. Address only failing items. Track progress."*
**5b — Evaluate:** `@dod-evaluator` *"Evaluate the Definition of Done for ISSUE_KEY. Spec: `specs/issue-ISSUE_KEY-spec.md`. Progress: `specs/issue-ISSUE_KEY-progress.md`."* Starts `PASS` ⇒ pass; else FAIL + failure lines = FAIL_REASON.
**5c — Log:** `mem_update` `topic_key: "pipeline/ISSUE_KEY/impl-passes"`, title `"Implementation Loop Pass IMPL_PASS — <PASS or FAIL> for ISSUE_KEY"` (Learned = EVALUATOR_OUTPUT); Engram unavailable → `## Loop Pass IMPL_PASS` in `progress.md`. Increment IMPL_PASS.
**5d — Exit:** PASS ⇒ `✅ Implementation complete for ISSUE_KEY (pass IMPL_PASS-1/MAX_IMPL_PASSES). All DoD items satisfied.` → Step 5b. If FOUNDRY_MODE, run the C9 checkpoint push before proceeding.
FAIL after budget: classify **critical** (core/security/data) vs **non-critical**; CRITICAL_COUNT:
- 0 ⇒ `ℹ️  ISSUE_KEY impl budget exhausted but only non-critical DoD items remain. Auto-continuing.`; log `"DoD Budget Exhausted — Auto-continue for ISSUE_KEY"`; DOD_CONTINUED=true → Step 5b.
- >0 + HEADLESS ⇒
```
⚠️  ISSUE_KEY hit impl pass budget (MAX_IMPL_PASSES) with critical DoD failures.
    Headless mode: stopping and marking as Blocked.
```
  📄 **Result hook (E7):** write `result.json` (§Step R): `outcome="stopped"`, `stage="dod"`, `reason="Critical DoD failures after MAX_IMPL_PASSES passes; headless stop (Blocked)"`. If FOUNDRY_MODE, run the Foundry Stop Protocol after this hook. Stop.
- >0 else ask:
```
⚠️  ISSUE_KEY hit impl pass budget (MAX_IMPL_PASSES) with critical DoD failures:
<critical FAIL_REASON lines>
[C] Continue to test gate & code review anyway
[S] Stop here
```
  [S] ⇒ 📄 **Result hook (E8):** write `result.json` (§Step R): `outcome="stopped"`, `stage="dod"`, `reason="User chose [S] after critical DoD failures (Step 5d)"`. Print `⚠️  Stopping /letsgo.` and end. [C] ⇒ DOD_CONTINUED=true → Step 5b.

## Step 5b — Convention-based test-suite gate
MAKE_CI `true`: look for `make ci`; found ⇒ TEST_COMMAND/TEST_SOURCE = `make ci`, run it. Not found ⇒ 📄 **Result hook (E9):** write `result.json` (§Step R): `outcome="stopped"`, `stage="tests"`, `reason="--make-ci specified but no 'make ci' target found"`. Print `⚠️  --make-ci specified but no 'make ci' target found. Stopping.` and stop.
Otherwise first match: `## Test`/`## Tests`/`## Testing` in `AGENTS.md`, then `README.md`; `test:` in `Makefile`; else `pytest tests/`, `npm test`, `go test ./...`, `cargo test`. None ⇒ `ℹ️  No test command found. Skipping test gate.`, TEST_RESULT="skipped", TEST_SOURCE="not found" → Step 6. Else record TEST_SOURCE and run.
**Pass:** `✅ Tests passed (source: TEST_SOURCE).`, TEST_RESULT="passed" → Step 6.
**Fail:** bounded fix loop (MAX_FIX_PASSES): `@code-fixer` with test output; `@spec-implementer` if spec context is needed. Re-run after each fix.
- Pass ⇒ `✅ Tests passed after N fix pass(es) (source: TEST_SOURCE).`, TEST_RESULT="passed-after-fix" → Step 6. If FOUNDRY_MODE is `true` and the fix loop committed, run the C9 checkpoint push before Step 6.
- Still failing + STRICT_TESTS ⇒ 📄 **Result hook (E10):** write `result.json` (§Step R): `outcome="stopped"`, `stage="tests"`, `reason="Tests still failing after MAX_FIX_PASSES fix passes; strict-tests stop"`. If FOUNDRY_MODE, run the Foundry Stop Protocol after this hook. Print `⚠️  Tests still failing after MAX_FIX_PASSES fix passes. Strict-tests mode: stopping.` and stop.
- Otherwise ⇒ `⚠️  Tests still failing after MAX_FIX_PASSES fix passes. Continuing to code review.`, TEST_RESULT="failed" → Step 6.
## Step 6 — Three-axis code review
Bugs, Standards, Spec are independent axes (dispatched in parallel at 7a; never reranked).
🔄 **Board sync:** `BOARD_SYNC` `foundry`/`interactive` ⇒ F2 `In Review` (best-effort; `F2_OPTION_MISSING` keeps `In Progress`).
Diff: `git diff $(git merge-base HEAD $BASE_REF)..HEAD` + `git log $(git merge-base HEAD $BASE_REF)..HEAD --oneline`. BASE null:
```bash
BASE_BRANCH=$(git symbolic-ref refs/remotes/origin/HEAD 2>/dev/null | sed 's|refs/remotes/origin/||' || echo main)
[ -z "$BASE_BRANCH" ] && BASE_BRANCH=main
```
then diff/log against `$BASE_BRANCH`. Empty diff ⇒ `✅ No changes detected vs BASE_BRANCH. Skipping review.` → Step 8. <5 changed lines ⇒ `ℹ️  Diff is trivial (<5 lines). Skipping code review.` → Step 8. Else the remediation loop.

## Step 7 — Remediation loop
`FIX_PASS = state.fix_passes + 1` when `RESUME_ENTRY=step6`, else `1`; `ISSUES_REMAIN=true`. While ISSUES_REMAIN and FIX_PASS <= MAX_FIX_PASSES:
**7a — Review:** one message (as `/review-code` Step 3): `@code-reviewer` → BUGS_OUTPUT, `@standards-reviewer` → STANDARDS_OUTPUT, `@spec-fidelity-reviewer` (+ `Spec: specs/issue-ISSUE_KEY-spec.md`) → SPEC_OUTPUT (always runs; quick uses `## What`/`## Done When`). Combine under `## Bugs`/`## Standards`/`## Spec`; `@code-review-filter` (as Step 4) → FINAL_OUTPUT.
**7b — Check:** `0 issues flagged` ⇒ ISSUES_REMAIN=false.
**7c — Log:** `mem_update` `topic_key: "pipeline/ISSUE_KEY/code-review"`; Engram unavailable → `## Code Review Pass FIX_PASS` in `progress.md`.
**7d — Fix:** if ISSUES_REMAIN and FIX_PASS < MAX_FIX_PASSES: Bugs/Standards → `@code-fixer` (*"Address review findings: <findings>. Fix only what's listed. Read current state first."*); Spec (`missing-requirement | scope-creep | spec-drift`) → `@spec-implementer` (*"Address spec-fidelity findings. Spec: `specs/issue-ISSUE_KEY-spec.md`. Re-check against spec. Track progress."*). If FOUNDRY_MODE, run the C9 checkpoint push after the fix pass commits; re-collect the diff (same commands as Step 6) before 7a. Increment FIX_PASS.
**7e — Exit:** clean ⇒ `✅ Code review clean for ISSUE_KEY (pass FIX_PASS-1/MAX_FIX_PASSES).` → Step 8.
After budget with ISSUES_REMAIN: count CRITICAL/WARNING/NITPICK (smells = warning/nitpick). RISK_BUDGET > 0, CRITICAL=0, warnings+nitpicks <= RISK_BUDGET ⇒ `ℹ️  ISSUE_KEY code review within risk budget. Auto-continuing.`; REVIEW_CONTINUED=true → Step 8.
Else:
- HEADLESS ⇒
```
⚠️  ISSUE_KEY still has review findings after MAX_FIX_PASSES passes.
    Headless mode: stopping and marking as Needs Review.
```
  📄 **Result hook (E12):** write `result.json` (§Step R): `outcome="stopped"`, `stage="review"`, `reason="Review findings unresolved after MAX_FIX_PASSES passes; headless stop (Needs Review)"`. If FOUNDRY_MODE, run the Foundry Stop Protocol after this hook. Stop; no PR.
- Else ask:
```
⚠️  ISSUE_KEY still has review findings after MAX_FIX_PASSES passes:
FINAL_OUTPUT
[C] Continue
[S] Stop
```
  [S] ⇒ 📄 **Result hook (E13):** write `result.json` (§Step R): `outcome="stopped"`, `stage="review"`, `reason="User chose [S] after unresolved review findings (Step 7e)"`; print `⚠️  Stopping /letsgo.` and end. [C] ⇒ REVIEW_CONTINUED=true → Step 8.

## Step 7.5 — Post-review test re-run
If TEST_RESULT was "passed"/"passed-after-fix" (Step 5b) and review changed code, re-run the same TEST_COMMAND. On resume at `step6`/`step8`, set `TEST_RESULT = state.test_result` when non-empty; else re-run.
Pass ⇒ `✅ Post-review tests passed.`, POST_REVIEW_TEST="passed" → Step 8.
Fail ⇒ bounded fix loop (MAX_FIX_PASSES): `@code-fixer` with output; re-run each fix.
- Pass ⇒ `✅ Post-review tests passed after N fix pass(es).`, POST_REVIEW_TEST="passed-after-fix" → Step 8. If FOUNDRY_MODE, run the C9 checkpoint push after the fix loop commits.
- STRICT_TESTS and failing ⇒ 📄 **Result hook (E11):** write `result.json` (§Step R): `outcome="stopped"`, `stage="tests"` (failing gate is tests), `reason="Post-review tests still failing; strict-tests stop (Step 7.5)"`. If FOUNDRY_MODE, run the Foundry Stop Protocol after this hook. Print `⚠️  Post-review tests still failing. Strict-tests mode: stopping.` and stop.
- Otherwise ⇒ `⚠️  Post-review tests still failing after fix passes. Continuing to PR creation (Step 5b result was green).`, POST_REVIEW_TEST="failed" → Step 8.
TEST_RESULT "failed"/"skipped" ⇒ skip; POST_REVIEW_TEST="skipped".

## Step 8 — Create PR
### 8a — PR title
From `specs/issue-ISSUE_KEY-spec.md`, take the first sentence of `### User Story` (full) or `## What` (quick): `ISSUE_KEY: <summary, ~60 chars>`; no summary ⇒ `ISSUE_KEY: implementation`.
### 8b — Analyse changes
Use `git status --short`, `git branch --show-current`, and `git diff $(git merge-base HEAD $BASE_REF)..HEAD` + `git log $(git merge-base HEAD $BASE_REF)..HEAD --oneline`. When BASE is null:
```bash
BASE_BRANCH=$(git symbolic-ref refs/remotes/origin/HEAD 2>/dev/null | sed 's|refs/remotes/origin/||' || echo main)
[ -z "$BASE_BRANCH" ] && BASE_BRANCH=main
```
then diff/log against `$BASE_BRANCH`.
### 8b.5 — Branch check
`CURRENT_BRANCH=$(git branch --show-current)`. If it equals the bare `BASE_BRANCH` (compare `BASE_BRANCH`, never `BASE_REF`), create `FEATURE_BRANCH="feat/ISSUE_KEY-$(date +%Y%m%d%H%M%S)"`: `git checkout -b $FEATURE_BRANCH $BASE_REF` when BASE is set, else `git checkout -b $FEATURE_BRANCH`. Otherwise continue.
### 8c — Commit changes
Working tree clean → 8d.
1. Print `git status --short`.
2. Scan `.env`, `.env.*`, `*.pem`, `*.key`, `*credentials*`, `*secret*`, `.DS_Store`; match ⇒ 📄 **Result hook (E14):** write `result.json` (§Step R): `outcome="stopped"`, `stage="pr"`, `reason="Sensitive-file pattern matched before commit"`. If FOUNDRY_MODE, run the Foundry Stop Protocol after this hook. Stop:
```
⚠️  <file> matches a sensitive-file pattern and is about to be committed.
```
3. AUTO_COMMIT true, no risk: count files/lines (excluding `specs/`). >50 files or >5000 lines ⇒ `⚠️  Diff exceeds auto-commit thresholds (<N> files, <N> lines). Manual confirmation required.` → 4. Else `git add -A -- ':!specs/' && git commit -m "<message>"`; print `✅ Committed automatically (auto-commit on by default).` If FOUNDRY_MODE, run the C9 checkpoint push.
4. AUTO_COMMIT false or over threshold: print message + files, ask before `git add -A -- ':!specs/' && git commit`. Declined ⇒ 📄 **Result hook (E15):** write `result.json` (§Step R): `outcome="stopped"`, `stage="pr"`, `reason="Manual commit confirmation declined (Step 8c)"`. Print `⚠️  Commit confirmation declined. Stopping /letsgo.` and stop.
### 8d — Draft the PR description
Brief project-domain prose (`GLOSSARY.md` if present); write `pr-description.md`; never commit it.
```markdown
## Summary
<smallest visual that makes the point: pseudocode, call tree, component/file tree, Mermaid, or diff sketch.>
## Evidence
- **Before:** <Step 5b failing output, or "tests passed first run (source: TEST_SOURCE)">
  **After:** <Step 5b/7.5 passing output; screenshots for visual changes>
## Merge Danger
**Door:** <one-way | two-way> — one-way for destructive/hard-to-reverse (schema drops/migrations, data deletion, removed API, credential changes); else two-way.
**Blast Radius:** <none | single-module | cross-module | all-consumers | schema> + optional ramifications.
## Related Issues
- ISSUE_KEY
## Pipeline Notes
- <automated conflict resolution vs human escalation>
- <DoD or review budget exhausted and continued on override>
```
**Evidence** never invented: use TEST_RESULT / POST_REVIEW_TEST; if `skipped`, state the true reason.
### 8e — Create the PR
🔄 **Board sync:** `BOARD_SYNC=interactive` ⇒ F2 `In Review`.
- **FOUNDRY_MODE** ⇒ skip the create calls below: the Step 0.8 mutex PR is the PR; go to 8e-L.
- **Interactive adoption:** `gh pr list --state open --head "$FEATURE_BRANCH" --json number,url`. One ⇒ adopt (`PR_NUMBER`/`PR_URL`, `gh pr edit "$PR_NUMBER" --body-file pr-description.md`); 0 ⇒ continue; ≥2 ⇒ 📄 **Result hook (E26):** write `outcome="stopped"`, `stage="pr"`, `reason="Multiple open PRs for branch <name>; refusing to guess"`, `branch=FEATURE_BRANCH`, `pr_url=""`; interactive board-stop rule if `BOARD_SYNC=interactive`; STOP.
- **BASE set** — bare branch; never `origin/<base>` or `$BASE_REF` to gh:
  `gh pr create --base "$BASE_BRANCH" --title "PR_TITLE" --body-file pr-description.md`
- **BASE null**: `gh pr create --title "PR_TITLE" --body-file pr-description.md`
If `gh pr create` fails for any reason (including auth):
📄 **Result hook (E16):** write `result.json` (§Step R): `outcome="stopped"`, `stage="pr"`, `reason="gh pr create failed: not authenticated"` for auth, else `reason="gh pr create failed: <error>"`, `pr_url=""`. If FOUNDRY_MODE, run the Foundry Stop Protocol after this hook. Stop.
### 8e-L — Foundry land path (FOUNDRY_MODE only)
Runs ONLY in FOUNDRY_MODE, after 8d wrote `pr-description.md` and 8c committed/checkpoint-pushed. The mutex PR is the PR.
1. `timeout 120 gh pr edit "$PR_NUMBER" --body-file pr-description.md`.
2. If still a draft: `[ "$(timeout 120 gh pr view "$PR_NUMBER" --json isDraft --jq '.isDraft')" = "true" ] && timeout 120 gh pr ready "$PR_NUMBER"`.
3. One strategy (never squash/rebase, `never retry a failed` merge another way): `auto` ⇒ `timeout 120 gh pr merge "$PR_NUMBER" --auto --merge`; `direct` ⇒ `timeout 120 gh pr merge "$PR_NUMBER" --merge`.
4. 🔄 **Board sync:** F2 `In Review` (best-effort; `F2_OPTION_MISSING` keeps `In Progress`).
The board is left `In Review` on success; the reconciler owns `Integrated`/merge truth. Never add a `Closes: #N` trailer.
Failure/timeout ⇒ 📄 **Result hook (E23):** write `result.json` (§Step R): `outcome="stopped"`, `stage="pr"`, `reason="Land failed: <error>"`, `branch=FEATURE_BRANCH`, `pr_url=PR_URL` — then the Foundry Stop Protocol: leave the PR open as a draft (OD1 superseded — a stopped draft PR holds the mutex for resume) and set `Blocked`.
Success ⇒ 📄 **Result hook (E17-F):** write `result.json` (§Step R): `outcome="pr_opened"`, `stage="pr"`, `reason="PR opened successfully"`, `branch=FEATURE_BRANCH`, `pr_url=PR_URL` (existing mutex PR) — then Step 9.
### 8f — Clean up

```bash
rm pr-description.md
```
---

## Step 9 — Final report
📄 **Result hook (E17):** on success, immediately after `gh pr create` returns the PR URL (8e) and before this report, write `result.json` (§Step R): `outcome="pr_opened"`, `stage="pr"`, `reason="PR opened successfully"`, `branch=FEATURE_BRANCH`, `pr_url` = returned URL. In FOUNDRY_MODE, E17-F already wrote it (no second create); print the report plus the Foundry line.
```
🎉 /letsgo complete for ISSUE_KEY
  Test suite:   <passed | passed-after-fix | failed | skipped> (source: TEST_SOURCE)
  PR:            <URL returned by gh pr create>
  Base:          <BASE_EFFECTIVE — e.g. ai/integration, or default(origin/HEAD)>
  Result:        specs/issue-ISSUE_KEY-result.json (outcome=pr_opened, stage=pr)
  Foundry: preflight=passed claim=In Progress mutex=<PR_URL or resumed> land=<armed | direct> exit=In Review (Foundry runs only)
```
If stopped headless: `⚠️  Pipeline stopped in headless mode. See Engram or progress.md for the blocking reason.`
