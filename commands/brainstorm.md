---
description: Turn a Notion brief into an aligned vision and light GitHub issues on a Project board, routed to the Foundry or human lane.
argument-hint: <notion-url>
agent: build
model: opencode/glm-5.3-flash
---

# Brainstorm: $ARGUMENTS

Project ideation: fetch a Notion brief, interview until the vision is unambiguous, cut vertical slices, route each to the Foundry or human lane, and publish it as a **light** GitHub issue on a Project board. No code or implementation specs — `/analyze-issue`/`/letsgo` produce those later. This command writes no `specs/` files; the issues are the light specs. Vision persists to Engram when available; Foundry-fit bodies stay self-contained.

## Step 0 — Parse arguments and preflight

**NOTION_URL** = first token. Accept `https://www.notion.so/...`, `https://<workspace>.notion.site/...`, or a bare 32-char hex page ID. Empty/no match → stop:
```
❌ /brainstorm expects a Notion page URL.
   Usage: /brainstorm https://www.notion.so/<page>
   The page should contain the starting information for the project.
```
Never treat it as a KEY, path, or issue number.

```bash
git remote get-url origin
gh api users/OWNER --jq '.type'
gh auth status
```
Parse `github.com[:/]OWNER/REPO(.git)`; no GitHub origin → stop (`❌ Not a GitHub repository. /brainstorm publishes to GitHub Issues and Projects.`). Set **OWNER_TYPE** = `User|Organization`. Unauthenticated → stop (`❌ GitHub CLI is not authenticated. Run `gh auth login`.`).

**Foundry availability probe** (read-only, never stops the run):
1. `git ls-remote --heads origin ai/integration` (empty = missing).
2. `make ci` on that ref, not default:
```bash
gh api repos/OWNER/REPO/contents/Makefile?ref=ai/integration --jq '.content' | base64 -d | grep -Eq '^ci[[:space:]]*:'
```
3. Linked project `Status` has exactly `Ready`, `In Progress`, `Blocked`, `Integrated`. Exactly one project → run the Step 5 `projectsV2` query read-only, then `gh project field-list PROJECT_NUMBER --owner PROJECT_OWNER --format json`. More than one → defer to Step 5; none → print "board provisioned in Step 5". Never create a project here.

**FOUNDRY_AVAILABLE** = all three; else print missing items and continue:
```
ℹ️  Foundry not available yet — missing: <list>.
    Slices can still be published; Foundry-fit candidates start in intake and
    can be promoted after the gap is closed.
```

## Step 1 — Fetch the brief

Call MCP `fetch` with NOTION_URL; capture title + full markdown body. If `truncated` or `unknown_block_count > 0`, warn that blocks were omitted. **PROJECT_SLUG** = lowercase kebab `a-z0-9-`, collapse hyphens, trim to 40 chars (Engram namespace only, never a filename).

On failure (MCP unavailable, not shared, error) do not stop; ask the user to paste the brief and continue. Re-prompt if empty; derive PROJECT_SLUG from its first heading if possible.

`mem_save` the raw brief: `title: "Vision source — PROJECT_SLUG"`, `type: discovery`, `scope: project`, `topic_key: "vision/PROJECT_SLUG/source"`, content What/Why/Where/Learned (Learned = verbatim brief). Engram unavailable → print a warning and continue (never crash).

## Step 2 — Grill in rounds

Map the vision as a **design tree**: Problem, Outcome, Users/actors, Constraints, Out of scope, Boundaries, Sequencing, Verification. The **frontier** is every decision whose prerequisites are settled. Ask the whole frontier in one numbered round, each with your recommended answer, then wait:
```
❓ **Q1** — **<title>**: <body>
➡️ <recommended answer>
```
Word questions so "yes" accepts the recommendation. A question depending on another open question moves to a later round. Skip what the brief already answers; grill gaps, ambiguities, contradictions; push back on vagueness. Facts are your job (codebase → `explore`/codegraph; tracker → read-only `gh`; existing rulings → `decisions.md`) — do not block on a running exploration.

**Termination:** frontier empty, nothing silently assumed. Restate problem/outcome/constraints/out-of-scope and **wait for explicit confirmation** before Step 3. `mem_save` decisions: `title: "Vision decisions — PROJECT_SLUG"`, `type: decision`, `scope: project`, `topic_key: "vision/PROJECT_SLUG/decisions"` (one settled decision + rationale per line). Engram unavailable → skip.

## Step 3 — Draft tracer-bullet slices

Each **vertical slice** cuts a narrow but complete path through every layer it touches (schema, API, UI, tests), is demoable/verifiable alone, fits one fresh context window (`/letsgo` can finish it), and prefactors first. Give each its **blocking edges**; no blockers = can start immediately.

**Wide refactors (expand–contract):** expand (add the new form beside the old), migrate (move call sites in batches sized by blast radius, each blocked by expand; CI stays green), contract (delete the old form, blocked by every migrate batch). If batches cannot stay green alone, share an integration branch that all block a final integrate-and-verify slice.

**Keep slices light:** avoid file paths/snippets. Exception: inline a decision-rich prototype (state machine, reducer, schema, type shape).

**Classify for the Foundry:** record **Fit** (`yes|no`), **Why**, **Needs before Ready** (`make ci` on `ai/integration` | `ai/integration` exists | CI covers this slice | `none`), **Verification** (usually `make ci`). `Fit: yes` only when, conservatively: criteria are CI-executable (no visual/manual QA); no secrets, credentials, infra/ops, or cross-repo work; no open product/architecture decision a headless `spec-analyst` cannot resolve from body + code + `decisions.md`; fits one `/letsgo` run with low/medium blast radius; `make ci` will exist. Unclear → `Fit: no` (human lane). Always `Fit: no` for bootstrap (Makefile/CI, `ai/integration`, board schema, branches, rulesets, credentials, sandbox), wide refactors, product decisions, visual QA, or another repo.

**Fit is a slice property; `Ready` is a board state.** `Fit: yes` with unmet needs stays in intake until a human promotes it.

## Step 4 — Quiz the breakdown

Present a numbered list: per slice **Title**, **Blocked by**, **What it delivers**, **Foundry fit** (+ one-line reason), **Needs before Ready**. Ask: granularity right? edges correct? merge/split? which should the Foundry pick up (recommend, user may override; promoting `Fit: no` requires revising it)? Confirm the final `Ready` set: only `Fit: yes`, unblocked, prerequisites satisfied, confirmed here. Iterate until approved; publish nothing before approval.

## Step 5 — Ensure the GitHub Project

Never cache; resolve every run.
```bash
gh api graphql -f query='{ repository(owner:"OWNER", name:"REPO") { id projectsV2(first:10){ nodes{ id number title url owner { __typename ... on User { login } ... on Organization { login } } } } } }'
```
Set **REPO_ID** = `repository.id`, **PROJECT_OWNER** = `owner.login` (or parse `/users/<login>/` / `/orgs/<login>/`). Use PROJECT_OWNER for every `gh project` command.
- Exactly one linked → use it; print `ℹ️  Using linked project #<N> "<title>".`
- More than one → list and ask; never pick silently.
- None → confirm a title (recommend the Notion title, else PROJECT_SLUG title case), then create and link in one mutation:
```bash
# OWNER_TYPE == User:    viewer { id }  →  .data.viewer.id
# OWNER_TYPE == Org:     organization(login:"OWNER"){ id }  →  .data.organization.id
gh api graphql -f query='mutation($o:ID!,$t:String!,$r:ID!){ createProjectV2(input:{ownerId:$o,title:$t,repositoryId:$r}){ projectV2{ id number url } } }' -f o="$OWNER_ID" -f t="<title>" -f r="$REPO_ID"
```
Set PROJECT_*; print the created/linked project URL. Do not use `gh project create` (cannot link). Permission failure → print error, note issues can still be created, ask whether to continue without placement.

**Ensure Status** (`gh project field-list PROJECT_NUMBER --owner PROJECT_OWNER --format json`):
- New project, no `Status`:
```bash
gh project field-create PROJECT_NUMBER --owner PROJECT_OWNER --name "Status" --data-type SINGLE_SELECT --single-select-options "To Do,Ready,In Progress,In Review,Blocked,Integrated,Done,Won't Do"
```
- Existing, no `Status` → warn and ask to create (same command); no → `FOUNDRY_AVAILABLE=false`.
- Missing required options → print names and ask to add via `updateProjectV2Field` (pass every existing option with `id` plus the missing ones without). Never rename/delete without consent.
- Missing `In Review` → recommend it for `/letsgo` phase tracking; ask to add; declined → continue (items stay `In Progress`). Not required for Foundry availability.
- Declined/unrepairable → `FOUNDRY_AVAILABLE=false`; keep publishing; candidates stay in intake.

**INTAKE_STATUS** = first existing option named `Backlog`, `To Do`, or `Todo` (case-insensitive), else the field's default/first. Recompute **FOUNDRY_AVAILABLE** after provisioning: repo checks passed and `Status` has all four required options (exact names; `ready` ≠ `Ready`).

## Step 6 — Light issue body

`## User story` and `## Acceptance criteria` are load-bearing (`spec-analyst` Phase 2 extracts exactly those); `## Blocked by` is read by Phase 4. Never rename them.
```markdown
## User story
As a <actor>, I want <capability>, so that <benefit>.

## Goal
<end-to-end behaviour from the user's perspective — not layer-by-layer>

## Constraints
- <what must not change, or must hold>

## Out of scope
- <explicit exclusion>

## Blocked by
- #<N> — <slice title>
<!-- No blockers: replace the list with: None — can start immediately -->

## Acceptance criteria
- [ ] <criterion>

## Foundry fit
- Fit: yes | no
- Why: <one or two lines>
- Needs before Ready: <make ci exists on ai/integration | ai/integration exists | CI covers this slice | none>
- Verification: <command that proves it, e.g. `make ci`>

## Context
Vision excerpt: <Fit: yes — 2–5 sentences on the problem, outcome, constraints,
and out-of-scope that constrain this slice. Fit: no — may omit.>
Vision source: NOTION_URL (as of YYYY-MM-DD)
```
For `Fit: yes` the excerpt is mandatory and at least one criterion must run CI (e.g. `- [ ] make ci passes`). For `Fit: no`, the URL alone is enough. `## Foundry fit` is routing metadata, not an implementation requirement. No paths, snippets, API contracts, or test strategy.

## Step 7 — Publish in dependency order

Publish **blockers first** so every edge references a real issue number; board position matches dependency order (the driver picks the lowest-position `Ready` item). Keep a slice → issue-number map.

**Duplicate guard:**
```bash
gh issue list --search "in:title <slice title>" --state open --json number,title,url
```
Match → ask skip-or-create; never duplicate. If skipped, record the number for later `Blocked by`.

**Create each issue:**
```bash
gh issue create --title "<slice title>" --body-file <tmpfile>
gh project item-add PROJECT_NUMBER --owner PROJECT_OWNER --url <issue-url>
gh project item-edit PROJECT_NUMBER --owner PROJECT_OWNER --url <issue-url> --field "Status" --value "<STATUS>"
```
`STATUS = Ready` iff `Fit: yes` AND every blocker is closed/Integrated AND every Need before Ready is satisfied AND `FOUNDRY_AVAILABLE` AND the user confirmed the slice in Step 4; otherwise `INTAKE_STATUS`. Evaluate needs from the Step 0 probe; check same-repo blockers with `gh issue view <N> --json state`, external with `-R <owner>/<repo>`; any open blocker ⇒ not `Ready`.

Never set `Blocked` or `In Progress` at creation (`Blocked` = business outcome; `In Progress` = recovery's interrupted-cycle marker). If `Ready` fails because the option is missing, leave it in intake and report; never fall back to `Blocked`. No usable `Status` → skip `item-edit` and report the board default. Board placement failure after creation → warn and continue.

Any `gh issue create` failure → stop and report created vs unpublished slices (with numbers) so a re-run can resume without duplicates. Do not retry blindly. Remove temp body files.

## Step 8 — Persist and report

`mem_save` `topic_key: "vision/PROJECT_SLUG/breakdown"`, `type: architecture`, `scope: project` (Learned = slice table: issue number, title, blocked-by, fit, needs, status). Engram unavailable → skip.
```
✅ /brainstorm complete for PROJECT_SLUG
  Vision source:  NOTION_URL
  Project board:  #<PROJECT_NUMBER> "<title>" → <PROJECT_URL> (owner: PROJECT_OWNER)
  Foundry:        available | not available yet (missing: <list>)
  Intake status:  <INTAKE_STATUS>
  Issues created: <count>
  Foundry queue (Ready — do not run /letsgo):
    #<N>  <title>  → will be picked up by the Foundry
  Human lane (<INTAKE_STATUS> — run /letsgo):
    #<N>  <title>  → /letsgo <N>
  Waiting on blockers (promote when blockers reach Integrated):
    #<N>  <title>  ← blocked by #<M>[, #<K>] (Fit: yes)
  Promote: gh project item-edit PROJECT_NUMBER --owner PROJECT_OWNER --url <issue-url> --field "Status" --value "Ready"
  Do not set human-lane items to In Progress/In Review (/letsgo owns those) or Blocked (/letsgo sets it on a stop).
  Next: run /letsgo <N> on a human-lane issue, or let the Foundry pick up Ready. Use /analyze-issue <N> for the spec only.
```
Do not invoke `/analyze-issue` or `/letsgo` yourself.
