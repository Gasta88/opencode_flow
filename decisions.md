# Architectural Decisions

<!--
Format per entry:
## <YYYY-MM-DD> — <short title>
Issue: <ISSUE-KEY>
Decision: <ruling>
Rationale: <why>
Alternatives considered: <rejected options>
Scope: <repo-wide | subsystem | files>
-->

## 2026-08-11 — Numeric first argument always means GitHub issue number

Issue: 3b972d662ff3806793d4ebabb9ce8df8
Decision: A purely numeric first argument to `/brainstorm`, `/analyze-issue`, or `/letsgo` is a GitHub issue number, not a manual KEY. The command fetches it with `gh issue view` and materializes `specs/{NUMBER}.md`.
Rationale: Issues become the entry point; no manual light-spec file needed.
Alternatives considered: (1) `--issue` flag — rejected (minimal interface). (2) File-first lookup — rejected (ambiguous, silently overrides intent).
Scope: repo-wide; commands accepting a first KEY/FILE_PATH (`brainstorm.md`, `analyze-issue.md`, `letsgo.md`).

## 2026-10-06 — /letsgo automation hardening for AI Software Factory

Issue: Auto OpenCode Flow v1 design (Notion)
Decision: `/letsgo` gains `--headless` (prompts become structured stops), `--strict-tests` (default under headless), `--make-ci`, `--spec-confidence N`, and `--no-auto-commit`. The feature branch is created in Step 0.1 before implementation; a post-review test re-run catches code-fixer regressions; `specs/` is excluded from `git add`; `make *` is allowlisted for `spec-implementer`/`dod-evaluator`; `spec-conflict-checker` and `code-reviewer` move to `qwen3.8-flash`.
Rationale: 10+ real runs showed blocking prompts, late branch creation, untested fixes, false positives on a cheap model, and blocked `make` commands.
Alternatives considered: (1) External driver — deferred to v2. (2) Remote CI loop — out of scope. (3) Strict tests always on — rejected (breaks advisory workflows).
Scope: repo-wide — `letsgo.md`, agent files, `SKILL.md`.

## 2026-10-09 — /brainstorm is Notion-URL-only and project-scoped

Issue: Auto OpenCode Flow — Notion-to-issues front end
Decision: `/brainstorm` accepts **only** a Notion page URL and works at project scope. It fetches via the Notion MCP, grills in rounds over a design tree, cuts tracer-bullet vertical slices, quizzes the breakdown, then publishes light GitHub issues in dependency order onto a Project board. It writes **no** `specs/` files — the issues are the light specs. Vision/decisions/breakdown persist only to Engram (`vision/{PROJECT_SLUG}/{source,decisions,breakdown}`). Blocking edges are `## Blocked by` body text. The Project is discovered via `repository.projectsV2` every run (never cached); if absent, create and link in one `createProjectV2` mutation. **Supersedes 2026-08-11 for `brainstorm.md` only.**
Rationale: Projects start as briefs, not spec files; grilling closes misalignment before spec work; issues keep the deep-spec-on-demand contract.
Alternatives considered: separate command, `--project` flag, git-tracked vision file, native sub-issues, epic issue, cached project number, reusable grilling skill — all rejected (single entry point, shared contract, no extra permissions, no staleness).
Scope: `brainstorm.md`, `AGENTS.md` Rule 1, `README.md`, `skills/spec-driven-workflow/SKILL.md`.

## 2026-10-10 — /letsgo --base flag: ref-form contract and default-path freeze

Issue: 9
Decision: `--base <branch>` resolves once into `BASE_BRANCH` (bare, leading `origin/` stripped) and `BASE_REF` (`origin/<branch>`). Git plumbing (checkout, `merge-base`, diff/log) uses `BASE_REF`; `gh pr create --base` uses the bare `BASE_BRANCH`; branch-equality checks compare bare names. Omitting `--base` keeps the `origin/HEAD` derivation **byte-identical** (no fetch, no explicit start-point). The flag lives only in `/letsgo`; standalone `/review-code`, `/create-pr`, `/handover` keep their own derivations.
Rationale: `gh` misbehaves on `origin/<name>`; git needs the remote-tracking ref; unattended runs require a frozen default path.
Alternatives considered: (1) One variable stripped at each consumer — rejected (drift-prone). (2) Change the default path too — rejected (violates AC4). (3) Propagate the flag now — out of scope.
Scope: `commands/letsgo.md`; binds future `--base` propagation to the `symbolic-ref` idiom.

## 2026-10-10 — /letsgo result.json driver contract and every-exit invariant

Issue: 10
Decision: `/letsgo` writes `specs/issue-{ISSUE_KEY}-result.json` at **every** exit (E1–E17), including interactive stops. The schema is frozen to 7 fields (`issue`, `outcome`, `stage`, `reason`, `branch`, `pr_url`, `pipeline{spec_turns,impl_passes,fix_passes}`). Rulings: `issue` is a number for `^[0-9]+$`, else a string; `pipeline` is **absent** before Step 1; `branch`/`pr_url` are empty strings, never null; write-before-stop; last-run-wins; any future stop must carry a hook.
Rationale: The driver reads outcomes without logs; one missed exit yields `no_result`; freezing protects the external boundary.
Alternatives considered: (1) Headless-only hooks — rejected (Goal says every exit). (2) A test-fix counter — rejected (driver contract). (3) `stage="review"` for Step 7.5 — rejected (the failing gate is tests). (4) Plugin enforcement — deferred.
Scope: `commands/letsgo.md` + the auto-flow driver contract; binds every future exit point.

## 2026-10-19 — deepseek-v4.1-flash confirmed as the flash tier; extended to three more subagents

Issue: n/a (model-routing maintenance)
Decision: `opencode/deepseek-v4.1-flash` is the flash tier for mechanical subagents: `code-fixer`, `dod-evaluator`, `external-scout`, `code-review-filter`, `spec-analyst-quick` (temp 0.1). `deepseek-v4-flash` is **not** adopted. Reviewers/generators (`code-reviewer`, `spec-conflict-checker`, `spec-fidelity-reviewer`, `standards-reviewer`, `spec-analyst`, `spec-implementer`) stay on `qwen3.8-flash`; commands stay on the `qwen3.5/3.6-plus` tier. Applied to repo and global mirror.
Rationale: Flash fits mechanical, high-volume work; adversarial review stays on another vendor; orchestration keeps the plus tier.
Alternatives considered: adopt `v4-flash`, move reviewers to flash, move commands to flash, leave the three on qwen — all rejected.
Scope: `external-scout.md`, `code-review-filter.md`, `spec-analyst-quick.md` (+ mirrors); sets the model policy for future agents.

## 2026-10-28 — /brainstorm routes slices to the Foundry or the human lane

Issue: n/a (project-level brainstorm / Code Foundry integration)
Decision: `/brainstorm` classifies every slice with `## Foundry fit` (`Fit: yes|no`, `Why`, `Needs before Ready`, `Verification`) and primes Status after `item-add`. `Ready` = Fit yes AND blockers closed/Integrated AND all prerequisites satisfied AND user confirmed; everything else goes to intake (`Backlog`/`To Do`/`Todo`). Never set `Blocked`/`In Progress` at creation. `Fit` is a slice property; `Ready` is a board state. Foundry-fit bodies are self-contained with a `## Context` vision excerpt (sandbox cannot reach Engram). Use the real `PROJECT_OWNER`; provision/repair Status only with consent. No `foundry-fit` label. Extends 2026-10-09.
Rationale: The Foundry picks only `Ready` by board position and exact option names; `item-add` alone lands in the default.
Alternatives considered: Engram injection into sandbox (deferred), a `Human` status, auto-promotion, a label, strict `Fit: no` until CI exists — all rejected.
Scope: `brainstorm.md`, `AGENTS.md` Rule 1, `README.md`, `SKILL.md`; binds future `/brainstorm` changes.

## 2026-10-29 — /letsgo Foundry mode: activation gate, draft-PR mutex, land contract

Issue: 13
Decision: Foundry mode is active **only** when `--headless` AND `--base` are present; the interactive path is byte-identical. Lifecycle: fail-closed preflight on the live body (`Fit: yes`; refs only `#N`/`OWNER/REPO#N`; CLOSED/MERGED or same-repo OPEN `Status == Integrated`; exactly-one project) → claim `In Progress` before any branch/commit/push → branch `feat/<N>-<14-digit-ts>` from `origin/<base>` (never reuse a non-base branch; unique-match RESUME_CHECK) → draft-PR mutex (empty commit → sensitive scan → push → `gh pr create --draft`) → pipeline with scan-before-every-push → land via `gh pr edit` → conditional `gh pr ready` → exactly one strategy (`--auto --merge` or `--merge`). Every exit writes result.json (E18–E23, E17-F) and one marker comment; post-mutex stops close the PR and set `Blocked`. Never write `Integrated`, never squash/rebase, never retry with another strategy, never add `Closes #N`, bound every external call.
Rationale: The reconciler decides *when*, not *how*; needs a fail-closed gate, a crash-safe mutex, and safe re-entry; merge truth belongs to the reconciler.
Alternatives considered: squash/rebase, write `Integrated` after arming, reuse the non-base branch, terminal PR creation, shared surface now, new enums — rejected/deferred.
Scope: `letsgo.md`, `spec-implementer.md` push rule, `README.md`, `tests/verify-letsgo-foundry.sh`; binds exits, board writes, and the flag surface.

## 2026-10-29 — Shared Foundry surface is a skill (`foundry-headless-contract`)

Issue: 14
Decision: The canonical board + result-comment surface is a **skill** defining F1 project discovery (exactly-one, never cached, fail-closed), F2 status write (precheck → read → no-op or exact `item-edit`; never create/rename options; never `Ready`/`Integrated`), F3 idempotent marker-comment upsert (find→`-X PATCH`, else create; token hygiene; F1-independent), and F4 the `gh` allowlist — which **must include `gh api *`**. Consumers carry `Load skill: foundry-headless-contract` and no inline recipes; the harness pins load-line presence, recipe absence, and runs the recipes against a fake-`gh` shim. OD1: a consumer glob auto-covers `review-pr.md`. OD2: "zero comments" constrains the surface; command-level mirrors keep their hooks.
Rationale: Commands are LLM governors; `Load skill:` is the repo idiom; a hidden agent loses governor state; executable recipes are testable.
Alternatives considered: hidden agent, bash helper library, refactor `/brainstorm` onto the surface, narrow F4 to three families — all rejected.
Scope: `skills/foundry-headless-contract/` (+ mirror), `letsgo.md` load line, `tests/verify-foundry-surface.sh`, `tests/verify-letsgo-foundry.sh`; the sandbox image must ship the skill.

## 2026-10-29 — /review-pr repair loop: bucket polling, F3-comment verdict memoization, never-close ownership

Issue: 15
Decision: `commands/review-pr.md` repairs red Foundry PRs under three rulings. (1) Polling: classify by `gh pr checks --json name,bucket,link` `bucket` values, never the exit code; bound each cycle by `--deadline` (900 s, 60 s interval); `--watch` forbidden; pending-at-deadline is a non-terminal, non-memoized stop. (2) Memoization: terminal exhaustion verdicts live in the existing F3 comment — `reason` carries a `head <SHA>` token compared to `headRefOid`; no new artifact, no result.json write. (3) Ownership: never close, never retry a merge with another strategy, never write `Ready`/`Integrated`/`In Progress`; only `Blocked` via F2; leave the PR OPEN at exhaustion; if no linked issue resolves (branch `^feat/<N>-`, then body `Related Issues #N`), degrade to a zero-write summary. Reviewer/fixer dispatches carry no-commit/no-push; the governor creates exactly one commit per attempt.
Rationale: Repeated ticks would re-spend the budget without memoization; slow CI is misread as red by exit codes; `/review-pr` does not own the mutex; the 7-field vocabulary is frozen.
Alternatives considered: a separate state file, exit-code classification, subagent commits, invoking `/review-code`, closing at exhaustion — all rejected.
Scope: `commands/review-pr.md` + `tests/verify-review-pr.sh`; binds the reconciler tick semantics, future `gh pr checks` pollers, and the Foundry surface.

## 2026-11-27 — /letsgo phase status transitions (To Do → In Progress → In Review / Blocked)

Issue: n/a (board lifecycle)
Decision: `/letsgo` mirrors its pipeline phase onto the linked Project board. The item is already in intake (`To Do`/`Backlog`/`Todo`) from `/brainstorm`; `/letsgo` claims `In Progress` at pipeline start (Foundry Step 0.7, interactive best-effort Step 0.5c), writes `In Review` when code review begins (Step 6) and before opening/landing the PR (Step 8e / Step 8e-L), leaves the item `In Review` on success, and sets `Blocked` on any post-claim stop (Foundry Stop Protocol; new interactive standing rule). `/letsgo` still never writes `Ready` (brainstorm-owned) or `Integrated` (reconciler-owned). `In Review` is an optional board option: missing ⇒ the caller keeps `In Progress` and never creates the option; `/brainstorm` adds it to new-board provisioning and offers to add it to existing boards with consent. Interactive board sync is best-effort: no numeric issue, no/multiple linked project, or an F2 failure disables sync without stopping the pipeline. **Supersedes the "interactive path byte-for-byte unchanged" clause of 2026-10-29, the "board stays In Progress" clause of 2026-10-29, and the "Blocked only for Foundry" clause of 2026-10-28 for `/letsgo` only.**
Rationale: Humans watching the board need the issue to track the real phase; a stale `In Progress` during review/PR hides where the run is; `Ready`/`Integrated` remain the Foundry queue and merge-truth signals.
Alternatives considered: Foundry-only sync (rejected — interactive runs also need the signal), a new `Done` status (rejected — merge truth is the reconciler's `Integrated`), required `In Review` option (rejected — breaks existing boards), writing `To Do` explicitly (rejected — the item already starts there).
Scope: `commands/letsgo.md`, `commands/brainstorm.md`, `skills/foundry-headless-contract/SKILL.md` (+ mirror), `tests/verify-letsgo-foundry.sh`, `tests/verify-foundry-surface.sh`, `README.md`.

## 2026-11-29 — /letsgo resumable runs, leave-open stop protocol, and the asset context budget

Issue: letsgo-resume
Decision: Three rulings. (1) **Resume:** re-triggering `/letsgo` auto-resumes from a valid same-workspace stopped state — `result.json` (`outcome=stopped`, `stage ∈ {dod, tests, review, pr}`) plus a machine-readable `## Pipeline State` block in `progress.md` (15 fields, upsert last-stop-wins, written immediately after every post-Step-1 `result.json` write). Stage→entry: `dod`→Step 5, `tests`→Step 5b, `review`→Step 6, `pr`→Step 8; `spec`-stage stops restart Step 1 and past-spec resumes skip Steps 1–4. Pipeline counters carry forward (cumulative in `result.json`; budgets compared against carried values). `--fresh` forces restart (ambiguity stop E25 if a matching open PR exists); `--resume` makes missing/invalid state a hard error (E24); the pair is mutually exclusive (E28). First-token parsing accepts `^#?[0-9]+$` (`#` stripped), mirrored in `/analyze-issue`. The frozen 7-field `result.json` schema is unchanged. (2) **Stop protocol:** post-mutex Foundry stops **leave the PR open as a draft** — disable armed auto-merge (`gh pr merge --disable-auto`), convert non-draft back (`gh pr ready --undo`), set `Blocked` — instead of closing; resume **reopens** a closed matching PR (`gh pr reopen`) before adopting under an exactly-one open/closed rule (0 or ≥2, or MERGED, fail closed); interactive `/letsgo` adopts an existing open PR for the feature branch instead of failing `gh pr create`. **Supersedes the "post-mutex stops close the PR" clause and the E23 OD1 close rationale of 2026-10-29.** (3) **Asset context budget:** prose-only compression with per-asset ceilings (KB=1024): `letsgo.md` ≤42KB/700 lines, `brainstorm.md` ≤13KB/280, `review-pr.md` ≤8KB/100, `spec-analyst.md` ≤5.5KB/150, `README.md` ≤7KB/60, total assets (`commands/*` + `agents/*` + `skills/*/SKILL.md` + `README.md`) ≤145KB, enforced by `tests/verify-context-budget.sh`; every harness-pinned literal survives.
Rationale: Long pipelines lost the whole run to interruptions; closing the PR at a stop destroyed the mutex artifact a resume needs, while a left-open **draft** keeps it (and is already skipped by `/review-pr`'s draft gate); assets had grown past their context budget and the resume feature must not add weight.
Alternatives considered: remote/cross-sandbox resume state (rejected — same-workspace only), `result.json` schema extension (rejected — 2026-10-10 freeze), resume depth into `spec` (rejected — stale specs must be regenerated), keeping close-on-stop with reopen-on-resume only (rejected — needlessly destroys the mutex between runs), new `--no-resume`/`--resume-from <stage>` flags (rejected — minimal interface).
Scope: `commands/letsgo.md`, `commands/analyze-issue.md`, `commands/brainstorm.md`, `commands/review-pr.md`, `agents/spec-analyst.md`, `agents/spec-implementer.md`, `skills/spec-driven-workflow/SKILL.md`, `README.md`, `tests/verify-letsgo-foundry.sh` (stop-protocol anchors), `tests/verify-letsgo-resume.sh`, `tests/verify-context-budget.sh`; binds every future `/letsgo` exit and every asset edit.

## 2026-12-02 — Dependency-free scripts: minimal YAML-subset parser, fixture-injection seam, README freeze

Issue: model-audit
Decision: Repo-local tooling under `scripts/` stays dependency-free (TypeScript on Bun, built-in `fetch`, Bun test runner). Three binding conventions: (1) YAML config files are parsed by a hand-written minimal-subset parser covering only the documented shallow shape; absent/malformed config falls back to built-in defaults with a warning, never aborts. (2) Network-dependent CLIs expose an env-var fixture seam (e.g. `MODEL_AUDIT_FIXTURES`) that redirects HTTP clients to local `testdata/`, so the bash `verify-*.sh` gate runs fully offline; expected values in tests come from the spec, not from re-running the code. (3) `README.md` is at its 60-line/7KB budget ceiling — new user-facing documentation lands in `AGENTS.md` rules or the issue spec, not the README; generated artifacts live under `specs/` (ignored via `specs/*`).
Rationale: The 2026-11-29 asset budget makes README edits fail `verify-context-budget.sh`; offline ACs require a deterministic network seam; a YAML dependency would violate the no-new-deps constraint the design settled on.
Alternatives considered: add a `yaml` package (rejected — no deps); live-network tests (rejected — quota + nondeterminism); trim README to make room (rejected — budget is a decision constraint, and AGENTS.md rules are the agent-facing surface).
Scope: future `scripts/**` tooling, `tests/verify-*.sh` conventions, `AGENTS.md`/`README.md` edit policy.

## 2026-12-02 — Model-audit quality normalization and experimental-token detection

Issue: model-audit
Decision: Two rulings. (1) **Quality normalization:** every axis is scored by ranking the metric within its own distribution across the audited Zen cohort (`buildNormalizer`) and returning its percentile. Aggregate axes (`balanced`, `price`) average the percentiles of all available metrics into a [0, 1] value; direct axes (`code`, `reasoning`, `math`) use the percentile of that single metric (falling back from `top_scores[axis]` to the matching ranking score). Raw `top_scores` are never compared directly when a normalizer is available: LLM-Stats mixes bounded capability probabilities (0–1) with Elo-like arena ratings (hundreds/thousands) under the same object, so `max`/`mean` over raw values compares incomparable scales. `scoreFor` falls back to raw reads only when no normalizer is supplied (tests/standalone callers). (2) **Experimental detection:** `isExperimental` tokenizes `id` + `name` on non-alphanumerics and matches whole tokens (`free`, `alpha`, `stealth`, `preview`, plus `big pickle`), so `-free`/`Free` models (e.g. `nemotron-3.5-super-vl-free`) are classified experimental and excluded by default.
Rationale: The prior `Math.max` fallback produced deltas like +1772.10 by comparing a 0.9 probability with a 1773 Elo value, making every `balanced`/`price` SWITCH unreliable; the prior regex missed `Free` when preceded by whitespace or followed by the separating space, so free-tier models leaked into recommendations.
Alternatives considered: clamp each value to [0, 1] (rejected — destroys Elo ordering), logistic-map Elo to [0, 1] (rejected — arbitrary anchors, not grounded), use `conservative_rating` only (rejected — covers only 42/81 models, leaves the rest unscored), leave direct axes raw (rejected — reproduces the same scale-mixing on `reasoning`/`code` deltas, e.g. +247.80).
Scope: `scripts/model-audit/recommend.ts`, `scripts/model-audit/zen.ts`, `scripts/model-audit/report.ts`, `scripts/model-audit/dataset.ts`, `scripts/model-audit/cli.ts`; binds future model-audit scoring changes.

## 2026-12-02 — Model-audit pricing must be cache-aware

Issue: model-audit
Decision: Model-audit accepts an observed token mix (`--usage-mix <file>` or `usage_mix` in config) and prices a model as `Σ(rate × share)` over input, output, cache-read, and cache-write Zen costs. Shares are normalized, so a codeburn `models --format json` export can be passed directly; candidate prices are projected using the **current asset model's** mix. With no mix, the legacy 3:1 input:output blend is retained. Codeburn's own price table is aligned to Zen for the OpenCode models that diverged (`qwen3.6-plus`, `deepseek-v4.1-flash`, `qwen3.5-plus`) via `price-override`. Verification recorded in `specs/model-audit/verification-2026-12-02.md`.
Rationale: Real OpenCode workloads are 95–99% cache tokens, so the 3:1 blend inverted two audit recommendations — `deepseek-v4.1-flash → claude-haiku-5-5` is really +70.2% (audit said −4.8%) and `deepseek-v4.1-flash → glm-5.3-flash` is really +295.2% (audit said +13.1%). Cache-aware re-run flips `code-fixer`, `code-review-filter`, and `external-scout` to KEEP.
Alternatives considered: keep the blended price (rejected — wrong for cache-heavy work), config-only global mix (rejected — per-model codeburn export is more accurate), fix codeburn alone (rejected — the audit would still mis-price).
Scope: `scripts/model-audit/{pricing,usage,config,types,dataset,recommend,cli}.ts`, `config.yml`; binds future model-audit pricing and the codeburn/audit pairing.

## 2026-12-02 — Model routing updated from the cache-aware audit

Issue: model-audit
Decision: Apply the cache-aware audit's SWITCH verdicts. `code-reviewer`, `spec-fidelity-reviewer`, `spec-implementer`, `standards-reviewer` → `opencode/claude-haiku-5-5`; `spec-analyst`, `spec-conflict-checker` → `opencode/deepseek-v4.1-flash`; all commands (`analyze-issue`, `create-pr`, `implement-loop`, `implement-spec`, `review-code`, `brainstorm`, `handover`, `letsgo`, `retro`, `review-pr`, `review-spec`) → `opencode/glm-5.3-flash`. `code-fixer`, `code-review-filter`, `dod-evaluator`, `external-scout`, `spec-analyst-quick` stay on `opencode/deepseek-v4.1-flash`. **Supersedes the model-routing half of 2026-10-19.**
Rationale: The cache-aware audit (`specs/model-audit/cache-aware/report-2026-12-02.md`, codeburn token mix + Zen prices) predicts −30.4% (qwen3.8-flash → claude-haiku-5-5), −76.0% (qwen3.8-flash → deepseek-v4.1-flash), −33.0% (qwen3.5-plus → glm-5.3-flash), and −77.0% (qwen3.6-plus → glm-5.3-flash); it held deepseek-v4.1-flash → claude/glm as real cost increases. Post-switch audit: KEEP 22, INHERITS 3.
Alternatives considered: apply the legacy 3:1-blend audit (rejected — contradicted by cache-heavy usage), switch code-fixer/code-review-filter/external-scout (rejected — +70%/+295% real cost).
Scope: `agents/*.md` and `commands/*.md` `model:` frontmatter; the global OpenCode mirror is not changed by this decision and needs a separate sync.
