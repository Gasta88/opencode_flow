#!/usr/bin/env bash
#
# verify-context-budget.sh — per-asset context ceilings for issue-letsgo-resume.
#
# Enforced by the 2026-11-29 decisions.md entry. KB = 1024 bytes.
# Total set = commands/*.md + agents/*.md + skills/*/SKILL.md + README.md.
# Exit 0 = every ceiling met.
#
set -u

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT" || exit 2

KB=1024
PASS=0
FAIL=0
ok()  { PASS=$((PASS+1)); printf '  \033[32m✓\033[0m %s\n' "$1"; }
bad() { FAIL=$((FAIL+1)); printf '  \033[31m✗\033[0m %s\n' "$1"; }

check() {
  local path="$1" maxb="$2" maxl="$3" b l
  if [ ! -f "$path" ]; then bad "$path missing"; return; fi
  b="$(wc -c < "$path" | tr -d ' ')"
  l="$(wc -l < "$path" | tr -d ' ')"
  if [ "$b" -le "$maxb" ] && [ "$l" -le "$maxl" ]; then
    ok "$path ${b}B/${l}L (<= ${maxb}B/${maxl}L)"
  else
    bad "$path ${b}B/${l}L exceeds ${maxb}B/${maxl}L"
  fi
}

printf '=== Per-asset ceilings (KB=1024) ===\n'
check commands/letsgo.md $((42*KB)) 700
check commands/brainstorm.md $((13*KB)) 280
check commands/review-pr.md $((8*KB)) 100
check agents/spec-analyst.md $((5*KB + KB/2)) 150
check README.md $((7*KB)) 60

printf '\n=== Total asset budget ===\n'
TOTAL=0
while IFS= read -r f; do
  [ -n "$f" ] || continue
  s="$(wc -c < "$f" | tr -d ' ')"
  TOTAL=$((TOTAL + s))
done < <(find commands agents skills -name '*.md' -type f; printf '%s\n' README.md)
MAX=$((145*KB))
if [ "$TOTAL" -le "$MAX" ]; then ok "total assets ${TOTAL}B (<= ${MAX}B)"; else bad "total assets ${TOTAL}B (> ${MAX}B)"; fi

printf '\n=== Summary ===\n'
printf 'passed=%d failed=%d\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] || exit 1
