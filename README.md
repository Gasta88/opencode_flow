# OpenCode Flow

A structured, spec-driven AI development workflow for OpenCode: custom agents, commands, and skills that carry a change from light spec to implementation, adversarial review, and a PR.

## Overview

**Spec before code.** Every change starts as a light spec, becomes a structured implementation plan, then runs through specialized subagents. This reduces hallucination, preserves context across sessions, and keeps code reviewable.

## Architecture

### Agents (`agents/`)
`spec-analyst` / `spec-analyst-quick` (specs), `spec-implementer` (red-green TDD at declared seams), `code-reviewer` / `standards-reviewer` / `spec-fidelity-reviewer` (three review axes), `code-review-filter`, `code-fixer`, `dod-evaluator`, `spec-conflict-checker`, `external-scout`.
### Commands (`commands/`)
`/brainstorm` (Notion brief → light GitHub issues on a Project board, routed Foundry/human), `/analyze-issue` (`--quick` for minor changes), `/review-spec`, `/implement-spec` (`--max-parallel` waves), `/implement-loop`, `/review-code` (three axes + fix loop), `/review-pr` (bounded repair of red Foundry PRs), `/create-pr`, `/handover`, `/retro`, `/letsgo` (full pipeline).
### Skills (`skills/`)
`spec-driven-workflow` (3-file pattern, lifecycle, decision escalation); `debugging-and-error-recovery` (six-phase diagnosis, stop-the-line, 3-strike escalation).
## Workflow

**Project pipeline:**
```
Notion brief → /brainstorm → grilling rounds → vertical slices → Foundry/human routing → GitHub issues + primed board
```
Issues stay light (user story, goal, constraints, acceptance criteria, `## Foundry fit`). `Ready` is reserved for Foundry-fit, unblocked, prerequisite-satisfied, user-confirmed slices; everything else starts in intake. The deep spec is generated later by `/analyze-issue <N>` or `/letsgo <N>`.

**Manual pipeline:**
```
Light Spec → /analyze-issue → [spec files] → /review-spec → /implement-spec or /implement-loop → Code + tests → /review-code → /create-pr → PR
```

**One-shot (`/letsgo`):** analyze → auto-resolve spec conflicts → implement (DoD loop) → test gate → adversarial review + remediation → PR. Humans are interrupted only for unresolved spec conflicts, critical DoD failures, or residual review findings. On a numeric GitHub issue with a linked board, `/letsgo` mirrors `In Progress` → `In Review` → `Blocked` (best-effort). See `commands/letsgo.md`.

**Foundry mode (`/letsgo <N> --headless --base <branch> [...]`):** requires BOTH `--headless` and `--base`. Runs the Code Foundry lifecycle: fail-closed preflight on the live issue body (`Fit: yes`, resolved `## Blocked by`), board claim `In Progress`, `feat/<N>-<timestamp>` branch from `origin/<base>` with resume detection (never a second PR), a draft-PR mutex before the first commit, checkpoint pushes (never force), and a land path (body → ready → one merge strategy). Every exit writes the frozen-schema `result.json` and one marker comment; a post-mutex stop leaves the draft PR open (auto-merge disarmed) and marks the issue `Blocked`; success leaves it `In Review`. `Integrated` and merge truth belong to the host reconciler, which ticks `/review-pr <PR> --base <branch> [--merge-mode auto|direct] [--max-attempts N]` on open non-draft PRs with failing checks. Board writes use `skills/foundry-headless-contract/SKILL.md` (F1–F4). Verify: `bash tests/verify-letsgo-resume.sh && bash tests/verify-context-budget.sh && bash tests/verify-foundry-surface.sh && bash tests/verify-letsgo-foundry.sh && bash tests/verify-letsgo-base.sh && bash tests/verify-letsgo-result.sh && bash tests/verify-review-pr.sh`.

## The 3-File Pattern

| File | Purpose |
|------|---------|
| `issue-{KEY}-findings.md` | Verbatim light spec + raw codebase notes |
| `issue-{KEY}-progress.md` | Phase checkboxes, implementation progress, error log |
| `issue-{KEY}-spec.md` | Requirements, technical details, test strategy, DoD |

## Getting Started

1. Install [OpenCode](https://opencode.ai).
2. Copy this repository into your OpenCode configuration directory.
3. Add `specs/*-extdocs.md` to `.gitignore`.
4. Start with `/brainstorm <notion-url>`, a light spec (e.g. `specs/FEAT-123.md`), or a GitHub issue number.
5. Run `/analyze-issue specs/FEAT-123.md` (or `/letsgo 123` / `/letsgo #123`).

### Notion Projects

`/brainstorm <notion-url>` reads a brief, interviews until the vision is unambiguous, cuts vertical slices, routes each to the Foundry or human lane, and publishes light issues on a Project board (creating/linking it if absent). Requires the Notion MCP server and `gh auth login` with `project` scope. Vision persists to Engram when available; Foundry-fit bodies stay self-contained. `Ready` is set only for confirmed, unblocked, `Fit: yes` slices; all others land in intake.

### GitHub Issue Numbers

Pass a bare number or `#N` to `/analyze-issue` or `/letsgo` (e.g. `/letsgo 123` or `/letsgo #123`). The command fetches the issue via `gh` and materializes `specs/123.md`; requires `gh auth login`. A numeric first argument is always a GitHub issue, never a manual KEY. `/brainstorm` takes a Notion URL, not a number (see `AGENTS.md` Rule 1).

### Resuming a run

Re-triggering `/letsgo` auto-resumes a stopped run at `dod`, `tests`, `review`, or `pr` from the same workspace (`specs/issue-{KEY}-result.json` + the `## Pipeline State` block in `progress.md`; both git-ignored). `--fresh` restarts from Step 1 and refuses to open a duplicate PR; `--resume` errors when no valid state exists. Post-mutex Foundry stops leave the draft PR open and mark the issue `Blocked` so the next run can adopt it.
