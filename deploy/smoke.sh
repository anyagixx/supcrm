#!/usr/bin/env bash
# SUP demo stand smoke test (M-067).
#
# Verifies the public entrypoint end to end with curl only:
#   /healthz, /readyz,
#   login as every documented demo role (manager, developer, support, client, finance, admin),
#   task list, Kanban board, one task transition, KPI readings, client-portal projects and a report query.
#
# Usage:
#   BASE_URL=http://2.29.123.24 SUP_DEMO_PASSWORD=sup-stand-2026 ./deploy/smoke.sh
#
# Exits non-zero with a clear FAIL line for every failed check. Requires curl and python3 (used only to read JSON;
# no jq dependency). The password is read from the environment and never echoed.

set -euo pipefail

BASE_URL="${BASE_URL:-http://127.0.0.1}"
BASE_URL="${BASE_URL%/}"
DEMO_PASSWORD="${SUP_DEMO_PASSWORD:-sup-stand-2026}"
ROLES=(manager developer support client finance admin)

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT
BODY="${TMP_DIR}/body.json"
FAILURES=0
CHECKS=0

red() { printf '\033[31m%s\033[0m\n' "$1"; }
green() { printf '\033[32m%s\033[0m\n' "$1"; }

for tool in curl python3; do
  if ! command -v "${tool}" >/dev/null 2>&1; then
    red "FAIL: ${tool} is required for the smoke test"
    exit 2
  fi
done

fail() {
  FAILURES=$((FAILURES + 1))
  red "FAIL: $1"
}

pass() {
  CHECKS=$((CHECKS + 1))
  green "ok: $1"
}

# jget <file> <dotted.path> -> prints a scalar ("" when absent)
jget() {
  python3 - "$1" "$2" <<'PY'
import json, sys
path = sys.argv[2].split(".") if sys.argv[2] else []
with open(sys.argv[1], "r", encoding="utf-8") as handle:
    current = json.load(handle)
for part in path:
    if isinstance(current, list):
        current = current[int(part)]
    elif isinstance(current, dict):
        current = current.get(part)
    else:
        current = None
    if current is None:
        break
if current is None:
    print("")
elif isinstance(current, (dict, list)):
    print(json.dumps(current, ensure_ascii=False))
else:
    print(current)
PY
}

# request <METHOD> <PATH> -> sets HTTP_STATUS and writes BODY
request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}" csrf="${5:-}" idempotency="${6:-}" if_match="${7:-}"
  local args=(-sS -o "${BODY}" -w '%{http_code}' -X "${method}" "${BASE_URL}${path}" -H 'accept: application/json')
  if [[ -n "${token}" ]]; then args+=(-H "authorization: Bearer ${token}"); fi
  if [[ -n "${csrf}" ]]; then args+=(-H "x-csrf-token: ${csrf}"); fi
  if [[ -n "${idempotency}" ]]; then args+=(-H "idempotency-key: ${idempotency}"); fi
  if [[ -n "${if_match}" ]]; then args+=(-H "if-match: \"${if_match}\""); fi
  if [[ -n "${data}" ]]; then
    args+=(-H 'content-type: application/json' --data "${data}")
  fi
  # -w prints "000" when the connection fails; suppress curl noise and normalise an empty status.
  HTTP_STATUS="$(curl "${args[@]}" 2>/dev/null || true)"
  if [[ -z "${HTTP_STATUS}" ]]; then
    HTTP_STATUS="000"
  fi
}

expect_status() {
  local label="$1" expected="$2"
  if [[ "${HTTP_STATUS}" == "${expected}" ]]; then
    pass "${label} (${HTTP_STATUS})"
    return 0
  fi
  if [[ "${HTTP_STATUS}" == "000" ]]; then
    fail "${label}: expected HTTP ${expected}, the stand is unreachable at ${BASE_URL}"
  else
    fail "${label}: expected HTTP ${expected}, got ${HTTP_STATUS}"
  fi
  return 1
}

echo "== SUP demo stand smoke test =="
echo "base: ${BASE_URL}"

request GET /healthz
expect_status "healthz" 200 || true

request GET /readyz
expect_status "readyz" 200 || true

request GET /api/v1/stand/demo
if ! expect_status "demo directory" 200; then
  red "FAIL: cannot continue without the demo directory"
  exit 1
fi
# Keep the directory response: BODY is reused by every later request.
DEMO_JSON="${TMP_DIR}/demo.json"
cp "${BODY}" "${DEMO_JSON}"
TENANT_ID="$(jget "${DEMO_JSON}" "tenantId")"
SEED_KEY="$(jget "${DEMO_JSON}" "seedKey")"
if [[ -z "${TENANT_ID}" ]]; then
  red "FAIL: /api/v1/stand/demo returned no tenantId"
  exit 1
fi
echo "tenant: ${TENANT_ID} (${SEED_KEY})"

declare -A TOKENS=()
declare -A CSRF=()
for role in "${ROLES[@]}"; do
  ROLE_INFO="$(python3 - "${DEMO_JSON}" "${role}" <<'PY'
import json, sys
with open(sys.argv[1], "r", encoding="utf-8") as handle:
    directory = json.load(handle)
role = sys.argv[2]
for account in directory.get("accounts", []):
    if account.get("role") == role:
        print(account.get("kind", "internal"), account.get("employerId", ""))
        break
PY
)"
  KIND="${ROLE_INFO%% *}"
  EMPLOYER="${ROLE_INFO#* }"
  LOGIN="demo.${role}"
  if [[ -z "${ROLE_INFO}" || -z "${EMPLOYER}" ]]; then
    fail "login ${LOGIN}: the demo directory does not expose this role"
    continue
  fi
  PAYLOAD="$(python3 - "${KIND}" "${EMPLOYER}" "${LOGIN}" "${DEMO_PASSWORD}" <<'PY'
import json, sys
kind, employer, login, password = sys.argv[1:5]
print(json.dumps({"kind": kind, "employerId": employer, "login": login, "password": password}))
PY
)"
  request POST /api/v1/session/login "${PAYLOAD}" "" "" "smoke-login-${role}-0001"
  if expect_status "login ${LOGIN}" 200; then
    TOKENS["${role}"]="$(jget "${BODY}" "token")"
    CSRF["${role}"]="$(jget "${BODY}" "csrfToken")"
    if [[ -z "${TOKENS[${role}]}" || -z "${CSRF[${role}]}" ]]; then
      fail "login ${LOGIN}: the issued session has no bearer/CSRF token"
    fi
  fi
done

MANAGER_TOKEN="${TOKENS[manager]:-}"
MANAGER_CSRF="${CSRF[manager]:-}"

if [[ -n "${MANAGER_TOKEN}" ]]; then
  request GET "/api/v1/tasks?page=1&pageSize=5" "" "${MANAGER_TOKEN}"
  expect_status "list tasks" 200 || true

  request GET "/api/v1/tasks/board?page=1&pageSize=5" "" "${MANAGER_TOKEN}"
  expect_status "open the Kanban board" 200 || true

  request GET "/api/v1/tasks/kpis?role=manager" "" "${MANAGER_TOKEN}"
  expect_status "fetch KPIs" 200 || true

  # Pick a transitionable task from a fresh list response.
  request GET "/api/v1/tasks?page=1&pageSize=25" "" "${MANAGER_TOKEN}"
  if expect_status "refresh task list for transition" 200; then
    CANDIDATES="$(python3 - "${BODY}" <<'PY'
import json, sys
NEXT = {
    "Черновик": "ПостановкаЗадачи",
    "ТребуютсяУточнения": "ПостановкаЗадачи",
    "ПостановкаЗадачи": "ВРаботе",
    "ВРаботе": "Тестирование",
    "Тестирование": "Проверена",
    "Проверена": "УКлиента",
    "УКлиента": "ОдобреннаНаТесте",
    "ОдобреннаНаТесте": "Сделано",
    "Выполняется": "Тестирование",
}
# Low-risk transitions first: placement statuses are not blocked by project/RFC financial gates.
ORDER = ["Черновик", "ТребуютсяУточнения", "ПостановкаЗадачи", "Выполняется"]
with open(sys.argv[1], "r", encoding="utf-8") as handle:
    page = json.load(handle)
rows = page.get("rows", page if isinstance(page, list) else [])
rows = sorted(rows, key=lambda row: ORDER.index(row.get("status", "")) if row.get("status") in ORDER else len(ORDER))
for row in rows:
    target = NEXT.get(row.get("status", ""))
    if target is None or not row.get("id"):
        continue
    print(row.get("id", ""), row.get("version", ""), target)
PY
)"
    TRANSITION_OK=0
    ATTEMPT=0
    while read -r TASK_ID TASK_VERSION TARGET_STATUS; do
      [[ -z "${TASK_ID:-}" ]] && continue
      ATTEMPT=$((ATTEMPT + 1))
      TRANSITION_BODY="$(python3 -c 'import json,sys; print(json.dumps({"status": sys.argv[1]}))' "${TARGET_STATUS}")"
      request POST "/api/v1/tasks/${TASK_ID}/transition" "${TRANSITION_BODY}" "${MANAGER_TOKEN}" "${MANAGER_CSRF}" "smoke-transition-${ATTEMPT}-0001" "${TASK_VERSION}"
      if [[ "${HTTP_STATUS}" == "200" ]]; then
        TRANSITION_OK=1
        break
      fi
    done <<< "${CANDIDATES}"
    if [[ "${TRANSITION_OK}" -eq 1 ]]; then
      pass "transition one task"
    else
      fail "transition one task: no candidate task accepted the transition"
    fi
  fi

  # Reporting endpoints require finance-level grants (payroll:read); prefer the finance demo session.
  REPORT_TOKEN="${TOKENS[finance]:-${MANAGER_TOKEN}}"
  REPORT_CSRF="${CSRF[finance]:-}"
  request GET /api/v1/reports "" "${REPORT_TOKEN}"
  if expect_status "list report definitions" 200; then
    REPORT_ID="$(jget "${BODY}" "0.id")"
    if [[ -z "${REPORT_ID}" ]]; then
      fail "report query: no report definition for the reporting role"
    else
      REPORT_BODY="$(python3 -c 'import json,sys; print(json.dumps({"reportId": sys.argv[1], "limit": 10}))' "${REPORT_ID}")"
      request POST /api/v1/reports/query "${REPORT_BODY}" "${REPORT_TOKEN}" "${REPORT_CSRF}" "smoke-report-0001"
      expect_status "execute a report query" 200 || true
    fi
  fi
else
  fail "manager session unavailable; task/board/KPI/transition/report checks skipped"
fi

CLIENT_TOKEN="${TOKENS[client]:-}"
if [[ -n "${CLIENT_TOKEN}" ]]; then
  request GET /api/v1/client/projects "" "${CLIENT_TOKEN}"
  expect_status "client-portal project list" 200 || true
else
  fail "client session unavailable; client-portal check skipped"
fi

ADMIN_TOKEN="${TOKENS[admin]:-}"
if [[ -n "${ADMIN_TOKEN}" ]]; then
  request GET "/api/v1/admin/users?limit=10" "" "${ADMIN_TOKEN}"
  expect_status "admin user list" 200 || true
fi

echo
if [[ "${FAILURES}" -gt 0 ]]; then
  red "SMOKE FAILED: ${FAILURES} failing check(s), ${CHECKS} passed"
  echo "Troubleshooting: docker compose -f deploy/docker-compose.yml ps"
  echo "                docker compose -f deploy/docker-compose.yml logs --tail=120 api seed migrate"
  exit 1
fi

green "SMOKE PASSED: ${CHECKS} checks"
