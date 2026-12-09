#!/usr/bin/env bash
# scripts/check-architecture.sh  (npm run check:architecture, and CI on every push)
#
# Enforces the boundaries in ARCHITECTURE.md by searching the source. For each
# rule it looks for the forbidden thing OUTSIDE the files the rule allows, and
# prints every hit as "RULE file:line: text". It exits 1 if any rule is crossed,
# and 2 (never 0) if it could not check: a folder is missing or a search failed.
#
# WHAT IT CANNOT CATCH (it searches text, it does not understand code):
#   - a forbidden import hidden behind a re-export, or a dynamic import() of a
#     computed name;
#   - SQL such as BEGIN or set_config built in a variable or another string;
#   - a key built with the right helper but the WRONG company;
#   - personal data put into an allowed log field.
# The tests (cross-tenant suite, RLS tests, observability tests) and review
# cover those.
set -u

# Run from the step folder whatever the current directory is.
cd "$(dirname "$0")/.." || { echo "check-architecture: cannot cd to the step folder" >&2; exit 2; }

for dir in src test scripts widgets; do
  if [ ! -d "$dir" ]; then
    echo "check-architecture: folder '$dir' is missing, so the rules cannot be checked" >&2
    exit 2
  fi
done

failed=0

# search RULE PATTERN PATH... : grep -E with line numbers, result in $hits.
# grep exits 0 (found), 1 (nothing found) or 2 (error). An error stops the
# whole check with exit 2 (this runs in the main shell, not a subshell, so
# the exit really ends the script).
hits=""
search() {
  local rule="$1" pattern="$2"; shift 2
  local status
  hits=$(grep -rnE --include='*.ts' --include='*.tsx' -e "$pattern" "$@")
  status=$?
  if [ "$status" -gt 1 ]; then
    echo "check-architecture: the search for $rule failed (grep exit $status)" >&2
    exit 2
  fi
}

# report RULE "message" HITS ALLOWED_REGEX : prints the hits whose file is not allowed.
report() {
  local rule="$1" message="$2" hits="$3" allowed="$4"
  local bad
  if [ -z "$hits" ]; then return; fi
  bad=$(printf '%s\n' "$hits" | grep -vE "^($allowed):" || true)
  if [ -n "$bad" ]; then
    echo "FAIL $rule: $message"
    printf '%s\n' "$bad" | sed "s/^/  $rule /"
    failed=1
  fi
}

# R1: only src/db.ts imports the database driver.
search R1 "from ['\"](pg|pg/.*|@neondatabase/.*|postgres)['\"]|require\(['\"]pg['\"]\)|import\(['\"]pg['\"]\)" src widgets
report R1 "only src/db.ts may import the database driver" "$hits" "src/db\.ts"

# R2: only src/db.ts (and the owner-only src/seed.ts) open a transaction or set the company.
search R2 "['\"\`][[:space:]]*(BEGIN|COMMIT|ROLLBACK|START TRANSACTION)([[:space:]]+(READ ONLY|READ WRITE|WORK|TRANSACTION))?[[:space:]]*;?['\"\`]|set_config\([[:space:]]*'app\.tenant_id'" src
report R2 "only src/db.ts may open a transaction or call set_config('app.tenant_id')" "$hits" "src/db\.ts|src/seed\.ts"
# R2b: the exception stays an exception: no Worker file imports src/seed.ts.
search R2b "from ['\"]\./seed(\.ts)?['\"]|import\(['\"]\./seed(\.ts)?['\"]\)" src
report R2b "src/seed.ts is for scripts and tests only; no file in src/ may import it" "$hits" "__none__"

# R3: KV keys and Durable Object names come only from the tenant helpers.
search R3 "['\"\`]org:" src
report R3 "only src/tenant.ts may write an org: key by hand (use tenantKey / tenantObjectName)" "$hits" "src/tenant\.ts"
search R3 "(cache|TENANT_CACHE)\.(get|put|delete)\([[:space:]]*['\"\`]" src
report R3 "KV keys must come from tenantKey(), never a literal" "$hits" "__none__"
search R3 "\.(getByName|idFromName)\(" src
bad=$(printf '%s\n' "$hits" | grep -v "tenantObjectName(" || true)
report R3 "Durable Objects are named only with tenantObjectName()" "$bad" "__none__"

# R4: secrets are read from env only at the edge.
search R4 "env\.BETTER_AUTH_SECRET" src
report R4 "BETTER_AUTH_SECRET is read only in src/auth.ts" "$hits" "src/auth\.ts"
search R4 "env\.CONFIRM_STATE_KEY" src
report R4 "CONFIRM_STATE_KEY is read only in src/handler.ts" "$hits" "src/handler\.ts"

# R5: only the edge files import cloudflare:workers.
search R5 "from ['\"]cloudflare:workers['\"]" src
report R5 "only the edge files may import cloudflare:workers" "$hits" "src/(db|handler|index|event-queue|import-queue|report-workflow|tenant-directory|user-state-do|observability)\.ts"

# R6: no schema outside src/tenant.ts has a company field.
search R6 "^[[:space:]]*['\"]?(orgId|org_id|organizationId|organization_id|companyId|company_id|tenantId|tenant_id)['\"]?[[:space:]]*:[[:space:]]*z\." src
report R6 "no tool schema may have a company field; the company comes from the verified token" "$hits" "src/tenant\.ts"

# R7: folders import only downward.
search R7 "from ['\"](\.\./)+(test|scripts)/" src
report R7 "src/ must not import from test/ or scripts/" "$hits" "__none__"
search R7 "from ['\"](\.\./)+src/" widgets
report R7 "widgets/ (browser code) must not import from src/" "$hits" "__none__"

# R8: tool calls and database work are logged through logEvent (structured JSON).
for f in src/tool-guard.ts src/db.ts; do
  if ! grep -q "logEvent(" "$f"; then
    echo "FAIL R8: $f must log through logEvent() from src/observability.ts"
    failed=1
  fi
done

if [ "$failed" -ne 0 ]; then
  echo "Architecture check FAILED: see ARCHITECTURE.md. Fix the code, or change the rule in its own commit first."
  exit 1
fi
echo "Architecture check passed: R1 to R8 hold."
