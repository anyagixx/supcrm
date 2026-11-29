// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Verify a seeded dataset against the plan: counts, status distribution, ledger balance and payroll/leave reconciliation.
// SCOPE: Read-only SQL aggregates over the seeded tables, tenant-isolation probes and actionable failure diagnostics.
//        Queries are batched into a handful of statements so verification stays fast over a high-latency link.
//        Emits only marker lines and counts; never rows, amounts or personal data.
// DEPENDS: M-002 PgExecutor; seed/contract; seed/random (exact decimal comparison).
// LINKS: docs/modules/M-064.xml; docs/verification/V-M-064.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// verifySeed -> typed report with pass/fail checks and failure diagnostics (optionally throws)
// checkTableCounts/checkStatusDistribution -> expected-vs-actual table and status totals in one statement each
// checkLedger -> per-register nets, per-recorder reversal balance and movement counts
// checkPayroll/checkLeave -> header-vs-line reconciliation and derivable leave balances
// checkTenantIsolation -> the isolation tenant must observe zero rows in every seeded table
// END_MODULE_MAP

import type { PgExecutor } from "../../../data/src/foundation/index";
import {
  DemoSeedError,
  isSeedClient,
  SEED_LOG_MARKERS,
  type SeedCheck,
  type SeedExpectations,
  type SeedPlan,
  type SeedVerificationReport,
  type VerifySeedOptions,
} from "./contract";
import { centsToMoney } from "./random";

interface ResolvedVerifier {
  readonly executor: PgExecutor;
  readonly close: () => Promise<void>;
}

const SAFE_IDENTIFIER = /^[a-z_][a-z0-9_]*$/u;

async function resolveVerifier(options: VerifySeedOptions): Promise<ResolvedVerifier> {
  const { executor } = options;
  if (isSeedClient(executor)) {
    const connection = await executor.connect();
    return { executor: connection, close: () => connection.close() };
  }
  return { executor, close: async () => undefined };
}

function numericToCents(value: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/u.exec(value.trim());
  if (match === null) {
    return 0n;
  }
  const sign = match[1] === "-" ? -1n : 1n;
  const whole = BigInt(match[2] ?? "0");
  const fraction = (match[3] ?? "").padEnd(4, "0");
  const cents = BigInt(fraction.slice(0, 2));
  const rounding = Number(fraction[2] ?? "0");
  return sign * (whole * 100n + cents + (rounding >= 5 ? 1n : 0n));
}

function addCheck(
  checks: SeedCheck[],
  name: string,
  expected: string,
  actual: string,
  detail: string | null = null,
): void {
  checks.push(
    Object.freeze({
      name,
      status: expected === actual ? "pass" : "fail",
      expected,
      actual,
      detail,
    }),
  );
}

function safeName(value: string): string {
  if (!SAFE_IDENTIFIER.test(value)) {
    throw new DemoSeedError("DEMOSEED_VERIFICATION_FAILED", "Unsafe identifier in the seed plan.", value);
  }
  return value;
}

async function checkTableCounts(
  executor: PgExecutor,
  tenantId: string,
  expectations: SeedExpectations,
  checks: SeedCheck[],
): Promise<void> {
  const entries = Object.entries(expectations.counts);
  const sql = entries
    .map(
      ([table]) =>
        `SELECT '${safeName(table)}' AS tbl, count(*)::text AS total FROM public."${safeName(table)}" WHERE tenant_id = $1`,
    )
    .join(" UNION ALL ");
  const result = await executor.query<{ tbl: string; total: string }>(sql, [tenantId]);
  const actual = new Map(result.rows.map((row) => [row.tbl, Number(row.total)]));
  for (const [table, expected] of entries) {
    addCheck(checks, `count:${table}`, String(expected), String(actual.get(table) ?? -1));
  }
}

async function checkStatusDistribution(
  executor: PgExecutor,
  tenantId: string,
  expectations: SeedExpectations,
  checks: SeedCheck[],
): Promise<void> {
  const sql = expectations.statuses
    .map(
      (entry) =>
        `SELECT '${safeName(entry.table)}' AS tbl, "${safeName(entry.column)}"::text AS key, count(*)::text AS total FROM public."${safeName(entry.table)}" WHERE tenant_id = $1 GROUP BY 1, 2`,
    )
    .join(" UNION ALL ");
  const result = await executor.query<{ tbl: string; key: string | null; total: string }>(sql, [tenantId]);
  const actual = new Map<string, Map<string, number>>();
  for (const row of result.rows) {
    const bucket = actual.get(row.tbl) ?? new Map<string, number>();
    bucket.set(String(row.key), Number(row.total));
    actual.set(row.tbl, bucket);
  }
  for (const entry of expectations.statuses) {
    const observed = actual.get(entry.table) ?? new Map<string, number>();
    const keys = new Set([...Object.keys(entry.counts), ...observed.keys()]);
    let mismatches = 0;
    for (const key of keys) {
      if ((entry.counts[key] ?? 0) !== (observed.get(key) ?? 0)) {
        mismatches += 1;
      }
    }
    const summary = Object.keys(entry.counts)
      .sort()
      .map((key) => `${key}=${String(entry.counts[key])}`)
      .join(",");
    addCheck(
      checks,
      `status:${entry.table}.${entry.column}`,
      "0 mismatched buckets",
      mismatches === 0 ? "0 mismatched buckets" : `${String(mismatches)} mismatched buckets`,
      summary,
    );
  }
}

async function checkLedger(
  executor: PgExecutor,
  tenantId: string,
  expectations: SeedExpectations,
  checks: SeedCheck[],
): Promise<void> {
  const nets = await executor.query<{ register: string; net: string | null }>(
    `SELECT register, sum((resources->>'Сумма')::numeric)::text AS net
       FROM public.ledger_movements WHERE tenant_id = $1 GROUP BY register ORDER BY register`,
    [tenantId],
  );
  const actualNets = new Map(nets.rows.map((row) => [row.register, numericToCents(row.net ?? "0")]));
  for (const register of expectations.ledger.registers) {
    const expected = numericToCents(expectations.ledger.netByRegister[register] ?? "0.00");
    const actual = actualNets.get(register) ?? 0n;
    addCheck(
      checks,
      `ledger:net:${register}`,
      `${String(expected)} cents`,
      `${String(actual)} cents`,
      "posted and reversed movements must reconcile exactly",
    );
  }

  const scalars = await executor.query<{
    imbalanced: string;
    aggregate_mismatch: string;
    postings: string;
    reversals: string;
    reversed_recorders: string;
  }>(
    `SELECT
       (SELECT count(*) FROM (
          SELECT m.recorder_id, m.register, r.key
            FROM public.ledger_movements AS m, jsonb_each_text(m.resources) AS r(key, value)
           WHERE m.tenant_id = $1
           GROUP BY m.recorder_id, m.register, r.key
          HAVING bool_or(m.entry_kind = 'reversal') AND sum((r.value)::numeric) <> 0
        ) AS imbalanced)::text AS imbalanced,
       (SELECT count(*) FROM (
          SELECT coalesce(mv.register, ag.register) AS register,
                 coalesce(mv.resource, ag.resource) AS resource
            FROM (
              SELECT m.register, r.key AS resource, sum((r.value)::numeric) AS net
                FROM public.ledger_movements AS m, jsonb_each_text(m.resources) AS r(key, value)
               WHERE m.tenant_id = $1
                 AND m.register IN ('ПотериПоЛУВР', 'РасчетныйЛист')
               GROUP BY m.register, r.key
            ) AS mv
            FULL OUTER JOIN (
              SELECT a.register, r.key AS resource,
                     sum((r.value->>'receipt')::numeric - (r.value->>'expense')::numeric) AS net
                FROM public.ledger_aggregates AS a, jsonb_each(a.resources) AS r(key, value)
               WHERE a.tenant_id = $1
                 AND a.register IN ('ПотериПоЛУВР', 'РасчетныйЛист')
               GROUP BY a.register, r.key
            ) AS ag ON ag.register = mv.register AND ag.resource = mv.resource
           WHERE coalesce(mv.net, 0) <> coalesce(ag.net, 0)
        ) AS aggregate_mismatch)::text AS aggregate_mismatch,
       (SELECT count(*) FROM public.ledger_movements WHERE tenant_id = $1 AND entry_kind = 'posting')::text AS postings,
       (SELECT count(*) FROM public.ledger_movements WHERE tenant_id = $1 AND entry_kind = 'reversal')::text AS reversals,
       (SELECT count(DISTINCT recorder_id) FROM public.ledger_movements WHERE tenant_id = $1 AND entry_kind = 'reversal')::text AS reversed_recorders`,
    [tenantId],
  );
  const row = scalars.rows[0];
  addCheck(
    checks,
    "ledger:reversed-recorders-net-zero",
    "0",
    String(Number(row?.imbalanced ?? "0")),
    "every (recorder, register, resource) carrying a reversal must net to exactly zero",
  );
  addCheck(
    checks,
    "ledger:aggregate-vs-movements",
    "0",
    String(Number(row?.aggregate_mismatch ?? "0")),
    "period/dimension aggregates must equal the net of their movements",
  );
  addCheck(
    checks,
    "ledger:posting-movements",
    String(expectations.ledger.postingMovementCount),
    String(Number(row?.postings ?? "0")),
  );
  addCheck(
    checks,
    "ledger:reversal-movements",
    String(expectations.ledger.reversalMovementCount),
    String(Number(row?.reversals ?? "0")),
  );
  addCheck(
    checks,
    "ledger:reversed-recorders",
    String(expectations.ledger.reversedRecorderCount),
    String(Number(row?.reversed_recorders ?? "0")),
  );
}

// START_CONTRACT: checkReconciliation
// INPUTS: The seeded tenant, the plan's reconciliation targets and the shared check list.
// OUTPUTS: Two checks that compare the M-033 revenue/cost view totals with the ledger aggregate net.
// ERRORS: Database failures surface through verifySeed as DEMOSEED_VERIFICATION_FAILED.
// INVARIANTS: tolerance is exactly zero; the period spans every seeded LUVr/payslip document.
// END_CONTRACT: checkReconciliation
async function checkReconciliation(
  executor: PgExecutor,
  tenantId: string,
  expectations: SeedExpectations,
  checks: SeedCheck[],
): Promise<boolean> {
  const { periodFrom, periodTo } = expectations.reconciliation;
  const result = await executor.query<Record<string, string>>(
    `SELECT
       (SELECT coalesce(sum(COALESCE(l.amount, round(l.client_minutes::numeric * COALESCE(l.rate, t.rate) / 60, 2))), 0)
          FROM public.timesheet_lines AS l
          JOIN public.timesheets AS t ON t.id = l.timesheet_id AND t.tenant_id = l.tenant_id
         WHERE t.tenant_id = $1 AND t.is_deleted = FALSE AND l.task_id IS NOT NULL
           AND (COALESCE(l.billing_at, t.document_at) AT TIME ZONE 'UTC')::date >= $2::date
           AND (COALESCE(l.billing_at, t.document_at) AT TIME ZONE 'UTC')::date <= $3::date)::text AS view_income,
       (SELECT coalesce(sum(l.base_amount + l.bonus_amount + l.fixed_allocation), 0)
          FROM public.payslip_lines AS l
          JOIN public.payslips AS p ON p.id = l.payslip_id AND p.tenant_id = l.tenant_id
         WHERE p.tenant_id = $1 AND p.is_deleted = FALSE
           AND l.task_id IS NOT NULL AND l.client_id IS NOT NULL
           AND p.period_to >= $2::date AND p.period_to <= $3::date)::text AS view_expense,
       (SELECT coalesce(sum((r.value->>'receipt')::numeric - (r.value->>'expense')::numeric), 0)
          FROM public.ledger_aggregates AS a, jsonb_each(a.resources) AS r(key, value)
         WHERE a.tenant_id = $1 AND a.register = 'ПотериПоЛУВР' AND r.key = 'Выставлено'
           AND (a.period AT TIME ZONE 'UTC')::date >= $2::date
           AND (a.period AT TIME ZONE 'UTC')::date <= $3::date)::text AS ledger_income,
       (SELECT coalesce(sum((r.value->>'receipt')::numeric - (r.value->>'expense')::numeric), 0)
          FROM public.ledger_aggregates AS a, jsonb_each(a.resources) AS r(key, value)
         WHERE a.tenant_id = $1 AND a.register <> 'ПотериПоЛУВР'
           AND r.key IN ('Сумма', 'СуммаБонусная', 'СуммаФиксированная')
           AND (a.period AT TIME ZONE 'UTC')::date >= $2::date
           AND (a.period AT TIME ZONE 'UTC')::date <= $3::date)::text AS ledger_expense`,
    [tenantId, periodFrom, periodTo],
  );
  const row = result.rows[0];
  const viewIncome = numericToCents(row?.["view_income"] ?? "0");
  const viewExpense = numericToCents(row?.["view_expense"] ?? "0");
  const ledgerIncome = numericToCents(row?.["ledger_income"] ?? "0");
  const ledgerExpense = numericToCents(row?.["ledger_expense"] ?? "0");
  const incomeDifference = viewIncome - ledgerIncome;
  const expenseDifference = viewExpense - ledgerExpense;
  addCheck(
    checks,
    "reconciliation:income",
    "0.00",
    centsToMoney(incomeDifference),
    `view=${centsToMoney(viewIncome)} ledger=${centsToMoney(ledgerIncome)} period=${periodFrom}..${periodTo}`,
  );
  addCheck(
    checks,
    "reconciliation:expense",
    "0.00",
    centsToMoney(expenseDifference),
    `view=${centsToMoney(viewExpense)} ledger=${centsToMoney(ledgerExpense)} period=${periodFrom}..${periodTo}`,
  );
  addCheck(
    checks,
    "reconciliation:view-income",
    expectations.reconciliation.income,
    centsToMoney(viewIncome),
    "the finance revenue view must match the plan-derived target",
  );
  addCheck(
    checks,
    "reconciliation:view-expense",
    expectations.reconciliation.expense,
    centsToMoney(viewExpense),
    "the finance cost view must match the plan-derived target",
  );
  return (
    incomeDifference === 0n &&
    expenseDifference === 0n &&
    viewIncome === numericToCents(expectations.reconciliation.income) &&
    viewExpense === numericToCents(expectations.reconciliation.expense)
  );
}

async function checkAggregateScalars(
  executor: PgExecutor,
  tenantId: string,
  expectations: SeedExpectations,
  checks: SeedCheck[],
): Promise<void> {
  const result = await executor.query<Record<string, string>>(
    `SELECT
       (SELECT count(*) FROM public.payslips WHERE tenant_id = $1 AND amount <> line_total)::text AS header_mismatch,
       (SELECT count(*) FROM (
          SELECT p.id FROM public.payslips p
            JOIN public.payslip_lines l ON l.payslip_id = p.id AND l.tenant_id = p.tenant_id
           WHERE p.tenant_id = $1
           GROUP BY p.id, p.amount
          HAVING sum(l.amount) <> p.amount
        ) AS line_mismatch)::text AS line_mismatch,
       (SELECT count(*) FROM public.payslips
         WHERE tenant_id = $1
           AND amount <> responsible + executor + author + curator + bonus + fixed + rfc + partnership + vacation_pay)::text AS component_mismatch,
       (SELECT count(*) FROM public.payslips WHERE tenant_id = $1)::text AS payslips,
       (SELECT count(*) FROM public.payslip_lines WHERE tenant_id = $1)::text AS lines,
       (SELECT coalesce(sum(amount), 0) FROM public.payslips WHERE tenant_id = $1)::text AS amount,
       (SELECT coalesce(sum(amount), 0) FROM public.payslip_lines WHERE tenant_id = $1)::text AS line_amount,
       (SELECT count(*) FROM public.leave_movements WHERE tenant_id = $1)::text AS leave_movements`,
    [tenantId],
  );
  const row = result.rows[0];
  addCheck(checks, "payroll:header-total", "0", String(Number(row?.["header_mismatch"] ?? "0")),
    "payslip amount must equal its stored line total");
  addCheck(checks, "payroll:line-sum", "0", String(Number(row?.["line_mismatch"] ?? "0")),
    "payslip amount must equal the sum of its lines");
  addCheck(checks, "payroll:components", "0", String(Number(row?.["component_mismatch"] ?? "0")),
    "component columns must sum to the payslip amount");
  addCheck(checks, "payroll:payslips", String(expectations.payroll.payslips), String(Number(row?.["payslips"] ?? "0")));
  addCheck(checks, "payroll:lines", String(expectations.payroll.lines), String(Number(row?.["lines"] ?? "0")));
  addCheck(
    checks,
    "payroll:total-amount",
    String(numericToCents(expectations.payroll.totalAmount)),
    String(numericToCents(row?.["amount"] ?? "0")),
  );
  addCheck(
    checks,
    "payroll:line-amount",
    String(numericToCents(expectations.payroll.totalLineAmount)),
    String(numericToCents(row?.["line_amount"] ?? "0")),
  );
  addCheck(
    checks,
    "leave:movements",
    String(expectations.leave.movementCount),
    String(Number(row?.["leave_movements"] ?? "0")),
  );
}

async function checkLeaveBalances(
  executor: PgExecutor,
  tenantId: string,
  expectations: SeedExpectations,
  checks: SeedCheck[],
): Promise<void> {
  const balances = await executor.query<{ employee_id: string; balance: string | null }>(
    `SELECT employee_id, sum(days)::text AS balance
       FROM public.leave_movements WHERE tenant_id = $1 GROUP BY employee_id`,
    [tenantId],
  );
  const actual = new Map(balances.rows.map((row) => [row.employee_id, numericToCents(row.balance ?? "0")]));
  let mismatches = 0;
  for (const [employeeId, expected] of Object.entries(expectations.leave.balanceByEmployee)) {
    if ((actual.get(employeeId) ?? 0n) !== numericToCents(expected)) {
      mismatches += 1;
    }
  }
  addCheck(
    checks,
    "leave:balances",
    "0 mismatched employees",
    mismatches === 0 ? "0 mismatched employees" : `${String(mismatches)} mismatched employees`,
    "signed leave movements must reproduce every employee balance",
  );
}

const ISOLATION_TABLES = Object.freeze([
  "employees", "counterparties", "projects", "rfcs", "tasks", "work_entries",
  "timesheets", "payslips", "comments", "notifications", "ledger_movements", "ledger_aggregates", "job_runs",
] as const);

async function checkTenantIsolation(
  executor: PgExecutor,
  isolationTenantId: string,
  checks: SeedCheck[],
): Promise<void> {
  const selects = ISOLATION_TABLES.map(
    (table) =>
      `SELECT '${safeName(table)}' AS tbl, count(*)::text AS total FROM public."${safeName(table)}" WHERE tenant_id = $1`,
  );
  const result = await executor.query<{ tbl: string; total: string }>(selects.join(" UNION ALL "), [isolationTenantId]);
  const actual = new Map(result.rows.map((row) => [row.tbl, Number(row.total)]));
  for (const table of ISOLATION_TABLES) {
    addCheck(
      checks,
      `tenant-isolation:${table}`,
      "0",
      String(actual.get(table) ?? -1),
      "an unrelated tenant must not observe seeded rows",
    );
  }
}

/**
 * Proves the tenant GUC actually scoped every seeded row: the deterministic first row of each table must belong to the
 * main tenant. A shared stand database may legitimately hold other tenants, so this checks the seeded rows instead of
 * asserting global exclusivity.
 */
async function checkSeededTenantScope(
  executor: PgExecutor,
  plan: SeedPlan,
  checks: SeedCheck[],
): Promise<void> {
  const selects: string[] = [];
  for (const table of plan.tables) {
    const firstId = table.rows[0]?.["id"];
    if (typeof firstId !== "string" || !/^[0-9a-f-]{36}$/u.test(firstId)) {
      continue;
    }
    selects.push(
      `SELECT '${safeName(table.table)}' AS tbl, count(*)::text AS total FROM public."${safeName(table.table)}" WHERE id = '${firstId}' AND tenant_id <> $1`,
    );
  }
  if (selects.length === 0) {
    return;
  }
  const result = await executor.query<{ tbl: string; total: string }>(selects.join(" UNION ALL "), [
    plan.mainTenant.tenantId,
  ]);
  const offenders = result.rows.filter((row) => Number(row.total) > 0).map((row) => row.tbl);
  addCheck(
    checks,
    "tenant-scope:seeded-rows",
    "0 tables with foreign rows",
    offenders.length === 0 ? "0 tables with foreign rows" : `${String(offenders.length)} tables with foreign rows`,
    offenders.length === 0 ? null : `tables=${offenders.slice(0, 5).join(",")}`,
  );
}

// START_CONTRACT: verifySeed
// INPUTS: plan (or tampered expectations) plus an injected executor or PgClient.
// OUTPUTS: frozen report with every check; failures carry expected/actual diagnostics and never row values.
// ERRORS: DEMOSEED_VERIFICATION_FAILED only when throwOnFailure is set; database failures surface as that code.
// INVARIANTS: read-only; marker-only logging; the same plan always produces the same check names.
// END_CONTRACT: verifySeed
// START_BLOCK_VERIFY_DATASET
export async function verifySeed(options: VerifySeedOptions): Promise<SeedVerificationReport> {
  const { plan } = options;
  const expectations = options.expectations ?? plan.expectations;
  const resolved = await resolveVerifier(options);
  const checks: SeedCheck[] = [];
  let reconciled = false;
  try {
    const tenantId = plan.mainTenant.tenantId;
    await checkTableCounts(resolved.executor, tenantId, expectations, checks);
    await checkStatusDistribution(resolved.executor, tenantId, expectations, checks);
    await checkLedger(resolved.executor, tenantId, expectations, checks);
    await checkAggregateScalars(resolved.executor, tenantId, expectations, checks);
    await checkLeaveBalances(resolved.executor, tenantId, expectations, checks);
    reconciled = await checkReconciliation(resolved.executor, tenantId, expectations, checks);
    await checkTenantIsolation(resolved.executor, plan.isolationTenant.tenantId, checks);
    await checkSeededTenantScope(resolved.executor, plan, checks);
  } catch (error) {
    if (error instanceof DemoSeedError) {
      throw error;
    }
    throw new DemoSeedError(
      "DEMOSEED_VERIFICATION_FAILED",
      "Seed verification could not complete against the database.",
      "executor",
    );
  } finally {
    await resolved.close();
  }

  const failures = checks.filter((check) => check.status === "fail");
  const totals: Record<string, number> = {
    tables: Object.keys(expectations.counts).length,
    checks: checks.length,
    failures: failures.length,
    expectedRows: Object.values(expectations.counts).reduce((total, value) => total + value, 0),
    ledgerRegisters: expectations.ledger.registers.length,
    payrollPayslips: expectations.payroll.payslips,
    reconciliationChecks: checks.filter((check) => check.name.startsWith("reconciliation:")).length,
    reconciled: reconciled ? 1 : 0,
  };
  const report: SeedVerificationReport = Object.freeze({
    ok: failures.length === 0,
    seedKey: plan.seedKey,
    planHash: plan.hash,
    tenantId: plan.mainTenant.tenantId,
    checks: Object.freeze(checks),
    failures: Object.freeze(failures),
    totals: Object.freeze(totals),
  });
  options.logger?.info(
    `${SEED_LOG_MARKERS.verifier} verified tables=${String(totals["tables"])} checks=${String(totals["checks"])} failures=${String(failures.length)} reconciled=${reconciled ? "true" : "false"}`,
  );
  if (!report.ok && options.throwOnFailure === true) {
    throw new DemoSeedError(
      "DEMOSEED_VERIFICATION_FAILED",
      `Seed verification failed ${String(failures.length)} check(s); first failing check: ${failures[0]?.name ?? "unknown"}.`,
      failures[0]?.name,
    );
  }
  return report;
}
// END_BLOCK_VERIFY_DATASET
