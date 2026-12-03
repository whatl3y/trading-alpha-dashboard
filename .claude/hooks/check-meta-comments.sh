#!/usr/bin/env bash
# Guard: comments and test labels in code files describe the code itself, never the audit,
# review, plan or agent process that produced it. Rules: meta-comment-rules.pl next to this
# file. Policy: docs/reference/CODE-COMMENTS.md.
#
# Modes:
#   (no args)         Claude Code PreToolUse hook. Reads the tool payload on stdin; when the
#                     command is a `git commit`, scans the lines the commit would add in
#                     first-party code files and denies the commit (JSON permissionDecision)
#                     when one carries a forbidden reference. Scans the staged diff; with an
#                     `-a`-style flag the unstaged tracked diff is scanned too. Known gaps:
#                     `git commit <pathspec>` commits working-tree content this guard does not
#                     see; `git -C <other-repo> commit` scans THIS repo's diff.
#   --staged          The same staged-diff scan for a git pre-commit hook or a human.
#                     Prints hits and exits 1 when any are found.
#   --scan            Whole working tree (tracked + untracked, .gitignore respected).
#                     Prints hits and exits 1 when any are found.
#   --files F...      The same scan over the named files only (fast feedback while editing).
#                     A named file --scan would not list (docs/, *.md, an ignored or
#                     out-of-scope path) or that does not exist is skipped with a stderr line;
#                     exits 2 when no named file is left to scan.
#   --diff BASE HEAD  Added lines and added/renamed filenames between two revisions (CI).
#   --classify        Reads `path:line:text` rows on stdin and prints the hits. For testing a
#                     snippet before committing it.
#
# Known gaps in the comment scope (see docs/reference/CODE-COMMENTS.md):
#   - The diff modes (commit guard, --staged, --diff) see only added lines, so block-comment
#     state starts on an added line. A continuation line added inside a /* ... */ or <!-- ... -->
#     block whose opener is unchanged is not in comment scope there; run --files on that file.
#   - Quote state does not carry from one line to the next: a /* inside a multi-line template
#     literal opens a block that is not there, and an apostrophe in JSX text before {/* reads as
#     an open string, so that block comment is not seen.
set -uo pipefail

HOOK_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
RULES="$HOOK_DIR/meta-comment-rules.pl"
POLICY='docs/reference/CODE-COMMENTS.md'

# First-party code files. Documentation (docs/, *.md) is where this information belongs, so it
# is not scanned. The deprecated locum-tenens-recruiting app is not maintained.
PATHSPECS=(
  '*.ts' '*.tsx' '*.js' '*.jsx' '*.mjs' '*.cjs' '*.css' '*.scss' '*.html' '*.sh' '*.sql'
  '*.py' '*.yml' '*.yaml' '*.conf' '*.xml' 'Dockerfile*' '*/Dockerfile*' '.env.example'
  '.gitignore' 'Procfile' '*/Procfile'
  ':(exclude)docs'
  ':(exclude).claude'
  ':(exclude)apps/locum-tenens-recruiting'
  ':(exclude)node_modules/*'    ':(exclude)*/node_modules/*'
  ':(exclude)dist/*'            ':(exclude)*/dist/*'
  ':(exclude)build/*'           ':(exclude)*/build/*'
  ':(exclude)coverage/*'        ':(exclude)*/coverage/*'
  ':(exclude)*.min.js'
)

classify() {
  # stdin: `path:line:text` rows. stdout: offending rows. The rules read docs/reference and
  # docs/legal under the repo root to learn which document names code may cite.
  META_COMMENT_REPO_ROOT="${META_COMMENT_REPO_ROOT:-$PWD}" perl "$RULES"
}

repo_root() {
  local root
  root="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || true)}"
  if [ -z "$root" ]; then
    echo "check-meta-comments: not inside a git repository and CLAUDE_PROJECT_DIR unset" >&2
    exit 2
  fi
  cd "$root" || exit 2
  export META_COMMENT_REPO_ROOT="$root"
}

diff_candidates() {
  # Added lines of a diff as `path:N:text` (N is the line's number in the new file, so the
  # classifier can follow a block comment across consecutive added lines), plus
  # `path:0:filename` for every added, copied, modified or renamed destination path. Git errors
  # stay fatal: a missing revision must not become an empty, passing scan.
  local patch changed_paths
  patch=$(git -c core.quotepath=false diff --no-ext-diff --no-textconv --no-color --find-renames --unified=0 "$@" -- "${PATHSPECS[@]}") || return 2
  changed_paths=$(git -c core.quotepath=false diff --no-ext-diff --name-only --find-renames --diff-filter=ACMR "$@" -- "${PATHSPECS[@]}") || return 2
  printf '%s\n' "$patch" | awk '
    /^diff --git / { in_hunk = 0; path = "" }
    /^\+\+\+ b\// { path = substr($0, 7); next }
    /^@@ / {
      in_hunk = 1
      # `@@ -a,b +c,d @@`: c is the new-file number of the first added line of the hunk.
      n = match($0, /\+[0-9]+/) ? substr($0, RSTART + 1, RLENGTH - 1) + 0 : 0
      next
    }
    in_hunk && /^\+/ && path != "" { print path ":" n ":" substr($0, 2); n++; next }
    in_hunk && /^ / { n++ }
  '
  printf '%s\n' "$changed_paths" | sed '/^$/d; s/$/:0:filename/'
}

report_and_exit() {
  # $1: hits (may be empty). Prints them and exits 1 when present.
  local hits="$1"
  if [ -n "$hits" ]; then
    printf 'Meta references found in code (comments and test labels must describe the code, not the audit, plan or review that shaped it; see %s):\n%s\n' "$POLICY" "$hits"
    exit 1
  fi
  exit 0
}

case "${1:-}" in
  --classify)
    [ "$#" -eq 1 ] || { echo "usage: check-meta-comments.sh --classify < rows" >&2; exit 2; }
    repo_root
    classify
    exit 0
    ;;
  --diff)
    [ "$#" -eq 3 ] || { echo "usage: check-meta-comments.sh --diff BASE HEAD" >&2; exit 2; }
    repo_root
    base_tree=$(git rev-parse --verify --end-of-options "${2}^{tree}" 2>/dev/null) || exit 2
    head_tree=$(git rev-parse --verify --end-of-options "${3}^{tree}" 2>/dev/null) || exit 2
    candidates=$(diff_candidates "$base_tree" "$head_tree") || exit 2
    report_and_exit "$(printf '%s\n' "$candidates" | classify)"
    ;;
  --staged)
    [ "$#" -eq 1 ] || { echo "usage: check-meta-comments.sh --staged" >&2; exit 2; }
    repo_root
    candidates=$(diff_candidates --cached) || exit 2
    report_and_exit "$(printf '%s\n' "$candidates" | classify)"
    ;;
  --scan|--files)
    mode="$1"; shift
    if [ "$mode" = "--scan" ]; then
      [ "$#" -eq 0 ] || { echo "usage: check-meta-comments.sh --scan" >&2; exit 2; }
      repo_root
      files=$(git -c core.quotepath=false ls-files -co --exclude-standard -- "${PATHSPECS[@]}" 2>/dev/null)
    else
      [ "$#" -ge 1 ] || { echo "usage: check-meta-comments.sh --files FILE..." >&2; exit 2; }
      start_dir=$PWD
      repo_root
      named=""
      for f in "$@"; do
        # Absolute or relative to the caller's directory; reported relative to the repo root.
        # The directory part is resolved so `./` and `../` segments match the git listing.
        if [ "${f#/}" = "$f" ]; then f="$start_dir/$f"; fi
        dir=$(dirname -- "$f")
        if [ -d "$dir" ]; then f="$(cd -- "$dir" && pwd)/$(basename -- "$f")"; fi
        named="$named${f#"$PWD"/}"$'\n'
      done
      # Keep only the named files that --scan would list, so the PATHSPECS scope (code files,
      # never docs/ or markdown) and .gitignore apply here too. Each skipped file gets a stderr
      # line, so a skipped file is never mistaken for a clean one.
      in_scope=$(git -c core.quotepath=false ls-files -co --exclude-standard -- "${PATHSPECS[@]}" 2>/dev/null)
      listed=$(printf '%s' "$named" | awk '
        NR == FNR { ok[$0] = 1; next }
        ($0 in ok) { print; next }
        { print "check-meta-comments: skipped, not in the code-file scope: " $0 > "/dev/stderr" }
      ' <(printf '%s\n' "$in_scope") -)
      files=""
      while IFS= read -r f; do
        [ -n "$f" ] || continue
        if [ -f "$f" ]; then
          files="$files$f"$'\n'
        else
          echo "check-meta-comments: skipped, no such file: $f" >&2
        fi
      done <<< "$listed"
      files=${files%$'\n'}
      if [ -z "$files" ]; then
        echo "check-meta-comments: no named file is in the code-file scope; nothing was scanned" >&2
        exit 2
      fi
    fi
    [ -z "$files" ] && exit 0
    hits=$(printf '%s\n' "$files" | while IFS= read -r f; do
      [ -f "$f" ] || continue
      printf '%s:0:filename\n' "$f"
      grep -nHI '' -- "$f" 2>/dev/null
    done | classify)
    report_and_exit "$hits"
    ;;
  '')
    ;;
  *)
    echo "usage: check-meta-comments.sh [--scan | --files FILE... | --staged | --diff BASE HEAD | --classify]" >&2
    exit 2
    ;;
esac

# --- PreToolUse commit guard ---------------------------------------------------------------
payload=$(cat)

# Without jq the command cannot be inspected; fail closed (exit 2 blocks the tool call and
# surfaces this message). The settings matcher limits this hook to `git commit*` commands.
if ! command -v jq >/dev/null 2>&1; then
  echo "check-meta-comments: jq not found; cannot inspect the command, so the commit is blocked" >&2
  exit 2
fi

cmd=$(printf '%s' "$payload" | jq -r '.tool_input.command // empty' 2>/dev/null)

# Only `git commit` invocations matter. Tolerates `git -C <dir>`, `git -c k=v` and
# --git-dir/--work-tree/--namespace= between git and commit. grep without -q so the whole input
# is consumed (grep -q exits early; under pipefail a multi-MB command then yields SIGPIPE and the
# guard would silently allow).
COMMIT_RE='(^|[[:space:]])git([[:space:]]+(-C[[:space:]]+[^[:space:]]+|-c[[:space:]]+[^[:space:]]+|--(git-dir|work-tree|namespace)=[^[:space:]]+))*[[:space:]]+commit($|[[:space:]])'
if ! printf '%s' "$cmd" | grep -E "$COMMIT_RE" >/dev/null; then
  exit 0
fi

repo_root

diff_added=$(diff_candidates --cached) || exit 2

# `git commit -a` / `--all` / `--include` also commits unstaged tracked changes, so scan those
# too. A quoted "-a" inside a commit message can false-trigger this; that only widens the scan.
if printf '%s' "$cmd" | grep -E '(^|[[:space:]])(-[a-zA-Z]*a[a-zA-Z]*|--all|--include)([[:space:]]|$)' >/dev/null; then
  unstaged=$(diff_candidates) || exit 2
  diff_added=$(printf '%s\n%s\n' "$diff_added" "$unstaged")
fi

[ -z "$(printf '%s' "$diff_added" | tr -d '[:space:]')" ] && exit 0

hits=$(printf '%s\n' "$diff_added" | classify | head -n 30)
[ -z "$hits" ] && exit 0

header="Commit blocked: lines in the diff being committed reference meta information (audit findings, review rounds, plans, tasks, decisions, or agent context)."
guidance="Code comments and test labels carry only information about the code itself. Strip finding IDs (FB-11, F-01, R1-A-API-4), fix-round and re-review notes, task/batch/wave/request/decision numbers, plan and spec references (docs/plans/..., *.spec.md, §N) and agent mentions; state the functional reason instead. Pointers to docs/reference/*.md and README files are fine. Policy and rewrite guidance: $POLICY."

reason="$header

$guidance

Offending added lines (first 30):
$hits"

jq -n --arg reason "$reason" '{
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: $reason
  }
}'
