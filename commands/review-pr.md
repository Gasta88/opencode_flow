---
description: Bounded repair loop for a red Foundry PR — gate, poll checks, merge on green, diagnose and fix on red up to --max-attempts, then mark the issue Blocked via the shared Foundry surface. Headless-safe: never prompts.
argument-hint: <PR number|URL> [--merge-mode <auto|direct>] [--base <branch>] [--max-attempts N] [--poll-interval S] [--deadline S]
agent: build
model: opencode/glm-5.3-flash
---

# /review-pr: $ARGUMENTS

Load skill: foundry-headless-contract

You are the PR repair governor: gate, poll, dispatch subagents inline (commands cannot invoke other commands), and enforce the bounds. Follow the spec-driven-workflow skill and the foundry-headless-contract surface exactly.

## Step 0 — Parse arguments

- **PR_REF**: first token (number or URL); missing/neither ⇒ `❌ /review-pr requires a PR number or URL.` (no mutation).
- **MERGE_MODE**: after `--merge-mode`, default `auto`; values `auto|direct`; invalid ⇒ `❌ --merge-mode requires auto or direct.`
- **BASE**: after `--base`, strip leading `origin/`. Default: `BASE_BRANCH=$(git symbolic-ref refs/remotes/origin/HEAD 2>/dev/null | sed 's|refs/remotes/origin/||' || echo main)`; `BASE_REF=origin/$BASE_BRANCH` for git, bare name for `gh`.
- **MAX_ATTEMPTS**: after `--max-attempts`, default `2`. **POLL_INTERVAL** `60`, **DEADLINE** `900` (seconds).

Banner: `🔁 /review-pr PR_REF | merge-mode=… base=… max-attempts=… poll-interval=…s deadline=…s`.

## Step 1 — Fetch and gate

```bash
timeout 120 gh pr view "$PR_REF" --json number,url,state,isDraft,baseRefName,headRefName,headRefOid,autoMergeRequest,body,repository
timeout 120 gh repo view --json nameWithOwner
```

Bind `GH_OWNER`/`GH_REPO` by splitting `nameWithOwner` on `/` (the Foundry surface F1–F3 requires both).

Any failing row ⇒ `⏭️  review-pr: skipping PR <ref> — <reason>. No changes made.` STOP (zero writes):

| Check | Pass |
|-------|------|
| Same repo | `repository.nameWithOwner` equals `gh repo view --json nameWithOwner` |
| State | `state == "OPEN"` (rejects CLOSED/MERGED) |
| Draft | `isDraft == false` (draft = in-flight `/letsgo`) |
| Base | `baseRefName == BASE_BRANCH` (bare compare) |

Bind `PR_NUMBER`, `PR_URL`, `HEAD_BRANCH=headRefName`, `HEAD_SHA=headRefOid`; extract `GH_ISSUE_NUMBER` per Step 6.

## Step 2 — Verdict memoization

F3 find on `GH_ISSUE_NUMBER` (skip if no linked issue):

```bash
timeout 120 gh api "repos/$GH_OWNER/$GH_REPO/issues/$GH_ISSUE_NUMBER/comments" --jq '.[] | select(.body | contains("<!-- opencode-flow:result -->")) | .body'
```

A terminal exhaustion verdict containing `head <SHA>` equal to `HEAD_SHA` ⇒ `⏭️  review-pr: prior terminal verdict recorded for head <SHA> — <summary>. No changes made.` STOP. Green/armed outcomes need no memoization.

## Step 3 — Poll checks

```bash
timeout 120 gh pr checks "$PR_REF" --json name,bucket,link
```

- Classify by `bucket`: `pass`/`skipping` green, `fail` red, `pending` non-terminal. Never use the exit code.
- All terminal ⇒ any `fail` = RED (names + links), else GREEN; zero checks = GREEN.
- Otherwise `sleep "$POLL_INTERVAL"` (bounded by `START_TIME + DEADLINE`) and re-poll.
- Deadline with pending ⇒ `⏳ review-pr: checks still pending at deadline — <names>. No changes made.` STOP (not a terminal verdict, not memoized). `--watch` is forbidden; every poll is bounded.

## Step 4 — Green path

Before ANY merge: `timeout 120 gh pr view "$PR_REF" --json baseRefName` and compare to `BASE_BRANCH`; mismatch ⇒ stop, no merge.

- **auto**: `timeout 120 gh pr view "$PR_REF" --json autoMergeRequest`; non-null ⇒ `✅ review-pr: green, auto-merge already armed — no action.` STOP; null ⇒ exactly one `timeout 120 gh pr merge "$PR_REF" --auto --merge`, then `✅ review-pr: green, armed auto-merge.` STOP.
- **direct**: `timeout 120 gh pr checkout "$PR_REF"` ⇒ `timeout 1800 make ci`; pass ⇒ exactly one `timeout 120 gh pr merge "$PR_REF" --merge`; fail ⇒ `❌ review-pr: green checks but make ci failed at head <SHA> — not merging, stopping.`
- Merge failure ⇒ report, do NOT retry another strategy, no board write (merge truth is the reconciler's).

## Step 5 — Red repair cycle

`for ATTEMPT in 1..MAX_ATTEMPTS` while RED:

1. `SHA_BEFORE = HEAD_SHA`.
2. **Diagnose**: run id from the check `link` (`runs/<id>`); `timeout 120 gh run view <run-id> --log-failed`, `tail -c 20000`. Any unretrievable log ⇒ `❌ review-pr: could not retrieve failing log for <check> — stopping rather than guessing.` STOP the whole invocation (not memoized).
3. **Worktree**: `timeout 120 gh pr checkout "$PR_REF"`; verify local head == `HEAD_SHA`; context = `git diff $(git merge-base HEAD $BASE_REF)..HEAD` + `git log $(git merge-base HEAD $BASE_REF)..HEAD --oneline`.
4. **Reviewers inline** (one message, parallel): `@code-reviewer`, `@standards-reviewer`, `@spec-fidelity-reviewer` plus the failing-check block (`---FAILING CHECKS START---` names/links + bounded log excerpts `---FAILING CHECKS END---`). Spec axis only if `specs/issue-<LINKED_N>-spec.md` exists (else `SPEC_OUTPUT = "SKIPPED — no spec available"`). Combine `## Bugs`/`## Standards`/`## Spec`, then `@code-review-filter` ⇒ FINAL_OUTPUT. One round per attempt; no nested loop.
5. **Fix, no commits**: bugs/standards ⇒ `@code-fixer`; spec ⇒ `@spec-implementer` (with spec path). Every dispatch: *"Apply fixes in the working tree only. Do NOT run git commit, do NOT run git push."*
6. **No progress**: clean `git status --short` AND `HEAD == SHA_BEFORE` ⇒ `⚠️  review-pr: no progress at attempt <N> — head unchanged. Stopping.` STOP.
7. **Sensitive scan**: `.env*`, `*.pem`, `*.key`, `*credentials*`, `*secret*`, `.DS_Store`; match ⇒ stop, leave tree dirty, no push.
8. **Exactly one commit**: `git add -A -- ':!specs/'` then `git commit -m "fix(review-pr): attempt <N> — <summary>"`. If a subagent committed, do not add a second; verify exactly 1 new commit and push; >1 ⇒ `❌ review-pr: expected ≤1 new commit, found <K> — stopping without push.`
9. **Push**: `timeout 120 git push origin "$HEAD_BRANCH"` — never `--force`/`-f`. Rejected ⇒ `❌ review-pr: push rejected (another writer holds the branch) — stopping without retry.` STOP.
10. **Re-poll** with a fresh deadline: GREEN ⇒ Step 4; pending ⇒ Step 3 exit; RED ⇒ next attempt.

## Step 6 — Exhaustion

After `MAX_ATTEMPTS` still red:

1. **LINKED_N**: (a) `HEAD_BRANCH` matches `^feat/([0-9]+)-`; (b) else `timeout 120 gh pr view "$PR_REF" --json body` and scan `Related Issues` for `#<N>`; (c) else `⚠️  review-pr: exhausted <MAX_ATTEMPTS> attempts at head <SHA> — <failing checks>. No linked issue resolved: no board write, no comment. PR left OPEN.` STOP.
2. **F1** discovery; `F1_UNRESOLVED` ⇒ skip F2, continue F3.
3. **F2** `$TARGET_STATUS = Blocked`; failure ⇒ record and continue.
4. **F3** upsert exactly one marker comment: `outcome="stopped"`, `stage="pr"`, `reason="review-pr: exhausted <MAX_ATTEMPTS> repair attempts at head <SHA>; attempts: <summaries>; remaining failing checks: <names>"`, `branch=HEAD_BRANCH`, `pr_url=PR_URL`, timestamp. `head <SHA>` is the Step 2 memoization key.
5. `🛑 review-pr: exhausted <MAX_ATTEMPTS> attempts — issue #<N> marked Blocked, one comment posted. PR left OPEN.` STOP. Never close, never merge, never `Integrated`.

## Exit lines

Fixed prefixes: `⏭️  review-pr: skipping PR …` / `⏳ review-pr: checks still pending at deadline …` / `✅ review-pr: green, …` / `❌ review-pr: …` / `⚠️  review-pr: no progress …` / `🛑 review-pr: exhausted …`.

No interactive prompts anywhere.
