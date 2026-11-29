// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Verify the M-064 demo seed: deterministic plan, LARGE volumes/status mix, domain invariants, idempotent
//          application, verification diagnostics, ledger/payroll reconciliation, marker hygiene and tenant isolation.
// SCOPE: Pure plan assertions (no database) plus DATABASE_URL-gated PostgreSQL 16 scenarios that migrate an isolated
//        database through the M-002 MigrationRunner, seed it twice and verify it against the plan.
// DEPENDS: bun:test; the shared isolated-database harness; the M-064 public API.
// LINKS: docs/verification/V-M-064.xml
// END_MODULE_CONTRACT

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  createLiveTestDatabase,
  isLiveDatabaseConfigured,
  type LiveTestDatabase,
} from "../../../data/src/postgres/testing/index";
import type { PgExecutor, PgQueryResult, PgRow } from "../../../data/src/foundation/index";
import {
  createSeedPlan,
  DEFAULT_SEED_KEY,
  DemoSeedError,
  runSeed,
  SEED_LOG_MARKERS,
  TASK_STATUS_DISTRIBUTION,
  verifySeed,
} from "./index";
import type { SeedPlan, SeedReport, SeedRow } from "./contract";

setDefaultTimeout(120_000);

const PLAN: SeedPlan = createSeedPlan("large", DEFAULT_SEED_KEY);

function rowsOf(table: string): readonly SeedRow[] {
  return PLAN.tables.find((entry) => entry.table === table)?.rows ?? [];
}

function cents(value: string): bigint {
  const negative = value.startsWith("-");
  const [whole = "0", fraction = ""] = value.replace("-", "").split(".");
  const magnitude = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0").slice(0, 2));
  return negative ? -magnitude : magnitude;
}

class RecordingExecutor implements PgExecutor {
  readonly statements: string[] = [];
  readonly parameters: (readonly unknown[])[] = [];
  readonly query = async <TRow extends PgRow = PgRow>(): Promise<PgQueryResult<TRow>> => {
    this.statements.push("executed");
    return { rows: [], rowCount: 0 } as PgQueryResult<TRow>;
  };
}

class CapturingLogger {
  readonly lines: string[] = [];
  readonly info = (message: string): void => {
    this.lines.push(message);
  };
}

describe("DemoSeedGenerator plan (pure)", () => {
  test("the same key and profile produce an identical plan hash and identical counts", () => {
    const copy = createSeedPlan("large", DEFAULT_SEED_KEY);
    expect(copy.hash).toBe(PLAN.hash);
    expect(copy.rowCounts).toEqual(PLAN.rowCounts);
    expect(copy.totalRows).toBe(PLAN.totalRows);
    expect(copy.tables.map((table) => table.table)).toEqual(PLAN.tables.map((table) => table.table));
  });

  test("a different seed key changes the plan hash and every derived identifier", () => {
    const other = createSeedPlan("large", "sup-stand-v2");
    expect(other.hash).not.toBe(PLAN.hash);
    expect(other.mainTenant.tenantId).not.toBe(PLAN.mainTenant.tenantId);
    expect(String(rowsOf("tasks")[0]?.["id"])).not.toBe(String(other.tables.find((table) => table.table === "tasks")?.rows[0]?.["id"]));
    expect(other.tables.map((table) => table.table)).toEqual(PLAN.tables.map((table) => table.table));
    expect(other.profile).toEqual(PLAN.profile);
  });

  test("an unknown profile or an empty seed key fails with a typed error", () => {
    for (const action of [
      () => createSeedPlan("huge" as unknown as "large", DEFAULT_SEED_KEY),
      () => createSeedPlan("large", "   "),
    ]) {
      let caught: unknown;
      try {
        action();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(DemoSeedError);
      expect((caught as DemoSeedError).code).toBe("DEMOSEED_INVALID_INPUT");
    }
  });

  test("generates the approved LARGE volume for every aggregate", () => {
    expect(PLAN.profile.name).toBe("large");
    expect(PLAN.rowCounts["employees"] ?? 0).toBe(20);
    expect(PLAN.rowCounts["employee_rates"] ?? 0).toBe(40);
    expect(PLAN.rowCounts["counterparties"] ?? 0).toBe(30);
    expect(PLAN.rowCounts["client_employees"] ?? 0).toBe(60);
    expect(PLAN.rowCounts["client_systems"] ?? 0).toBe(15);
    expect(PLAN.rowCounts["databases"] ?? 0).toBe(18);
    expect(PLAN.rowCounts["servers"] ?? 0).toBe(8);
    expect(PLAN.rowCounts["projects"] ?? 0).toBe(40);
    expect(PLAN.rowCounts["rfcs"] ?? 0).toBe(120);
    expect(PLAN.rowCounts["releases"] ?? 0).toBe(12);
    expect(PLAN.rowCounts["timesheets"] ?? 0).toBe(144);
    expect(PLAN.rowCounts["payslips"] ?? 0).toBe(480);
    expect(PLAN.rowCounts["problems"] ?? 0).toBe(30);
    expect(PLAN.rowCounts["job_definitions"] ?? 0).toBe(12);
    const tasks = PLAN.rowCounts["tasks"] ?? 0;
    expect(tasks).toBeGreaterThanOrEqual(600);
    expect(tasks).toBeLessThanOrEqual(900);
    const entries = PLAN.rowCounts["work_entries"] ?? 0;
    expect(entries).toBeGreaterThanOrEqual(15_000);
    expect(entries).toBeLessThanOrEqual(25_000);
    expect(PLAN.totalRows).toBeGreaterThan(60_000);
  });

  test("covers all twelve canonical task statuses with the approved distribution", () => {
    const distribution = PLAN.expectations.statusDistribution["tasks.status"] ?? {};
    const statuses = Object.keys(distribution);
    expect(statuses.length).toBe(12);
    expect(distribution).toEqual({ ...TASK_STATUS_DISTRIBUTION });
    expect(Object.values(distribution).reduce((total, value) => total + value, 0)).toBe(PLAN.rowCounts["tasks"] ?? 0);
    for (const [status, count] of Object.entries(TASK_STATUS_DISTRIBUTION)) {
      expect(distribution[status]).toBe(count);
    }
  });

  test("spans 24 months of work entries with daily reports", () => {
    const entries = rowsOf("work_entries");
    const months = new Set(entries.map((row) => String(row["period"]).slice(0, 7)));
    expect(months.size).toBe(24);
    const first = [...months].sort()[0] ?? "";
    const last = [...months].sort().at(-1) ?? "";
    expect(first).toBe("2024-01");
    expect(last).toBe("2025-12");
    expect(PLAN.rowCounts["daily_work_reports"] ?? 0).toBeGreaterThan(9_000);
    expect(PLAN.rowCounts["daily_report_lines"]).toBe(entries.length);
  });

  test("keeps money exact, minutes integral and billing dates consistent with the task status", () => {
    const moneyColumns: readonly [string, string][] = [
      ["payslips", "amount"],
      ["payslips", "line_total"],
      ["timesheets", "earned"],
      ["timesheets", "total_hours"],
      ["payslip_lines", "amount"],
      ["projects", "agreed_hours"],
      ["employee_rates", "rate"],
      ["client_hour_rates", "rate"],
    ];
    for (const [table, column] of moneyColumns) {
      for (const row of rowsOf(table)) {
        const value = row[column];
        expect(typeof value).toBe("string");
        expect(value as string).toMatch(/^-?\d+\.\d{2}$/u);
      }
    }
    for (const row of rowsOf("work_entries")) {
      const minutes = row["minutes"];
      expect(Number.isInteger(minutes)).toBe(true);
      expect(Number(minutes)).toBeGreaterThan(0);
    }
    const billable = new Set(["Сделано", "Закрыто"]);
    for (const row of rowsOf("tasks")) {
      const status = String(row["status"]);
      const billingAt = row["billing_at"];
      if (billable.has(status)) {
        expect(billingAt).not.toBeNull();
      } else {
        expect(billingAt).toBeNull();
      }
      if (billingAt !== null) {
        expect(String(billingAt) <= String(row["status_at"])).toBe(true);
      }
      const execution = row["execution_at"];
      if (execution !== null) {
        expect(String(execution) <= String(row["status_at"])).toBe(true);
      }
    }
  });

  test("ledger postings and reversals net to exactly zero per recorder, register and resource", () => {
    const movements = rowsOf("ledger_movements");
    const net = new Map<string, bigint>();
    const reversalKeys = new Set<string>();
    let reversals = 0;
    for (const row of movements) {
      const recorder = String(row["recorder_id"]);
      const register = String(row["register"]);
      const resources = row["resources"] as Readonly<Record<string, string>>;
      const isReversal = row["entry_kind"] === "reversal";
      for (const [resource, value] of Object.entries(resources)) {
        const key = `${recorder}|${register}|${resource}`;
        net.set(key, (net.get(key) ?? 0n) + cents(value));
        if (isReversal) {
          reversalKeys.add(key);
        }
      }
      if (isReversal) {
        reversals += 1;
        expect(row["reversal_of_id"]).not.toBeNull();
      }
    }
    expect(reversals).toBe(PLAN.expectations.ledger.reversalMovementCount);
    expect(reversals).toBeGreaterThan(0);
    for (const key of reversalKeys) {
      expect(net.get(key) ?? 0n).toBe(0n);
    }
    expect(PLAN.expectations.ledger.reversedRecordersNetToZero).toBe(true);
  });

  test("derived period aggregates reproduce the finance reconciliation targets", () => {
    let ledgerIncome = 0n;
    let ledgerExpense = 0n;
    for (const row of rowsOf("ledger_aggregates")) {
      const register = String(row["register"]);
      const resources = row["resources"] as Readonly<Record<string, { receipt: string; expense: string }>>;
      for (const [resource, totals] of Object.entries(resources)) {
        const net = cents(totals.receipt) - cents(totals.expense);
        if (register === "ПотериПоЛУВР" && resource === "Выставлено") {
          ledgerIncome += net;
        }
        if (register !== "ПотериПоЛУВР" && ["Сумма", "СуммаБонусная", "СуммаФиксированная"].includes(resource)) {
          ledgerExpense += net;
        }
      }
    }
    const target = PLAN.expectations.reconciliation;
    expect(target.periodFrom).toBe("2024-01-01");
    expect(target.periodTo).toBe("2025-12-31");
    expect(ledgerIncome).toBe(cents(target.income));
    expect(ledgerExpense).toBe(cents(target.expense));
    expect(ledgerIncome).toBeGreaterThan(0n);
    expect(ledgerExpense).toBeGreaterThan(0n);
  });

  test("payroll and LUVr headers reconcile to their line sums", () => {
    const linesByPayslip = new Map<string, bigint>();
    for (const row of rowsOf("payslip_lines")) {
      const key = String(row["payslip_id"]);
      linesByPayslip.set(key, (linesByPayslip.get(key) ?? 0n) + cents(String(row["amount"])));
    }
    for (const row of rowsOf("payslips")) {
      const total = cents(String(row["amount"]));
      expect(linesByPayslip.get(String(row["id"]))).toBe(total);
      expect(cents(String(row["line_total"]))).toBe(total);
      const components =
        cents(String(row["responsible"])) +
        cents(String(row["executor"])) +
        cents(String(row["author"])) +
        cents(String(row["curator"])) +
        cents(String(row["bonus"])) +
        cents(String(row["fixed"])) +
        cents(String(row["rfc"])) +
        cents(String(row["partnership"])) +
        cents(String(row["vacation_pay"]));
      expect(components).toBe(total);
    }
    const linesByTimesheet = new Map<string, bigint>();
    for (const row of rowsOf("timesheet_lines")) {
      const key = String(row["timesheet_id"]);
      linesByTimesheet.set(key, (linesByTimesheet.get(key) ?? 0n) + cents(String(row["amount"])));
    }
    for (const row of rowsOf("timesheets")) {
      expect(linesByTimesheet.get(String(row["id"])) ?? 0n).toBe(cents(String(row["earned"])));
    }
  });

  test("leave movements are signed and every employee balance is derivable", () => {
    const balances = new Map<string, bigint>();
    let reversals = 0;
    for (const row of rowsOf("leave_movements")) {
      const employee = String(row["employee_id"]);
      const days = cents(String(row["days"]));
      balances.set(employee, (balances.get(employee) ?? 0n) + days);
      if (row["kind"] === "reversal") {
        reversals += 1;
        expect(days < 0n).toBe(true);
        expect(row["reversal_of_id"]).not.toBeNull();
      }
    }
    expect(reversals).toBeGreaterThan(0);
    for (const [employee, balance] of balances) {
      expect(cents(PLAN.expectations.leave.balanceByEmployee[employee] ?? "0.00")).toBe(balance);
    }
    expect(Object.keys(PLAN.expectations.leave.balanceByEmployee).length).toBe(balances.size);
  });

  test("identifiers and call links are unique", () => {
    for (const table of PLAN.tables) {
      const ids = new Set(table.rows.map((row) => String(row["id"])));
      expect(ids.size).toBe(table.rows.length);
    }
    const callLinks = rowsOf("task_call_links");
    expect(new Set(callLinks.map((row) => `${String(row["task_id"])}|${String(row["call_id"])}`)).size).toBe(callLinks.length);
    expect(new Set(callLinks.map((row) => String(row["call_id"]))).size).toBe(callLinks.length);
  });

  test("the plan hash does not depend on the host timezone", () => {
    const original = process.env["TZ"];
    try {
      process.env["TZ"] = "Asia/Tokyo";
      const tokyo = createSeedPlan("large", DEFAULT_SEED_KEY);
      process.env["TZ"] = "America/New_York";
      const newYork = createSeedPlan("large", DEFAULT_SEED_KEY);
      expect(tokyo.hash).toBe(PLAN.hash);
      expect(newYork.hash).toBe(PLAN.hash);
      expect(tokyo.generatedAt).toBe(PLAN.generatedAt);
    } finally {
      if (original === undefined) {
        delete process.env["TZ"];
      } else {
        process.env["TZ"] = original;
      }
    }
  });

  test("planner and runner logs carry markers and no credentials, amounts or personal data", async () => {
    const logger = new CapturingLogger();
    createSeedPlan("large", DEFAULT_SEED_KEY, { logger });
    const executor = new RecordingExecutor();
    const report = await runSeed({ executor, plan: PLAN, logger });
    expect(logger.lines.some((line) => line.includes(SEED_LOG_MARKERS.planner))).toBe(true);
    expect(logger.lines.some((line) => line.includes(SEED_LOG_MARKERS.runner))).toBe(true);
    for (const line of logger.lines) {
      expect(line).not.toContain(PLAN.credentials.demoPassword);
      expect(line).not.toContain("@");
      expect(line).not.toContain("password");
      expect(line).not.toMatch(/\d+\.\d{2}/u);
      expect(line).not.toContain("demo.emp");
    }
    expect(report.totals.planned).toBeGreaterThan(60_000);
  });

  test("runSeed emits conflict-safe SQL and reports skipped rows for an empty executor", async () => {
    const executor = new RecordingExecutor();
    const report = await runSeed({ executor, plan: PLAN, batchSize: 500 });
    expect(report.totals.inserted).toBe(0);
    expect(report.totals.updated).toBe(0);
    expect(report.totals.skipped).toBe(report.totals.planned);
    expect(executor.statements.length).toBeGreaterThan(50);
  });

  test("verification reports an actionable diagnostic when an expected count is tampered", async () => {
    const executor = new RecordingExecutor();
    const logger = new CapturingLogger();
    const tampered = {
      ...PLAN.expectations,
      counts: { ...PLAN.expectations.counts, tasks: (PLAN.expectations.counts["tasks"] ?? 0) + 1 },
    };
    const report = await verifySeed({ executor, plan: PLAN, expectations: tampered, logger });
    expect(report.ok).toBe(false);
    const failure = report.failures.find((check) => check.name === "count:tasks");
    expect(failure).toBeDefined();
    expect(failure?.expected).toBe(String((PLAN.rowCounts["tasks"] ?? 0) + 1));
    expect(failure?.actual).toBe("-1");
    expect(report.failures.length).toBeGreaterThan(0);
    expect(logger.lines.some((line) => line.includes(SEED_LOG_MARKERS.verifier))).toBe(true);
  });

  test("verification throws the typed error when failures must be fatal", async () => {
    const executor = new RecordingExecutor();
    let caught: unknown;
    try {
      await verifySeed({ executor, plan: PLAN, throwOnFailure: true });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DemoSeedError);
    expect((caught as DemoSeedError).code).toBe("DEMOSEED_VERIFICATION_FAILED");
  });
});

// ---------------------------------------------------------------------------
// PostgreSQL integration: isolated database, M-060 migrations, live seed
// ---------------------------------------------------------------------------

const hasDatabase = isLiveDatabaseConfigured();

describe.skipIf(!hasDatabase)("DemoSeedGenerator integration (DATABASE_URL)", () => {
  let database: LiveTestDatabase;
  let firstRun: SeedReport;
  let liveLogs = "";

  beforeAll(async () => {
    database = await createLiveTestDatabase();
    const lines: string[] = [];
    firstRun = await runSeed({
      executor: database.client,
      plan: PLAN,
      logger: { info: (message) => lines.push(message) },
    });
    liveLogs = lines.join("\n");
  }, 400_000);

  afterAll(async () => {
    if (database !== undefined) {
      await database.dispose();
    }
  }, 120_000);

  test("seeds every planned row and verifies without a single failing check", async () => {
    expect(firstRun.totals.inserted).toBe(firstRun.totals.planned);
    expect(firstRun.totals.updated).toBe(0);
    expect(firstRun.totals.skipped).toBe(0);
    const report = await verifySeed({ executor: database.client, plan: PLAN });
    expect(report.failures.map((check) => check.name)).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.checks.length).toBeGreaterThan(90);
    expect(report.totals["checks"] ?? 0).toBe(report.checks.length);
  }, 120_000);

  test("the seeded finance view totals equal the ledger net (zero reconciliation difference)", async () => {
    const report = await verifySeed({ executor: database.client, plan: PLAN });
    const income = report.checks.find((check) => check.name === "reconciliation:income");
    const expense = report.checks.find((check) => check.name === "reconciliation:expense");
    expect(income?.status).toBe("pass");
    expect(income?.actual).toBe("0.00");
    expect(expense?.status).toBe("pass");
    expect(expense?.actual).toBe("0.00");
    expect(report.totals["reconciled"]).toBe(1);
    expect(report.totals["reconciliationChecks"]).toBe(4);
    expect(report.failures.map((check) => check.name)).toEqual([]);
  }, 120_000);

  test("persisted row counts equal the plan for representative aggregates", async () => {
    for (const table of ["tasks", "work_entries", "payslips", "timesheets", "comments", "ledger_movements"]) {
      const result = await database.pool.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM public."${table}" WHERE tenant_id = $1`,
        [PLAN.mainTenant.tenantId],
      );
      expect(Number(result.rows[0]?.total)).toBe(PLAN.rowCounts[table] ?? 0);
    }
    const total = await database.pool.query<{ total: string }>(
      `SELECT (
         (SELECT count(*) FROM public.employees WHERE tenant_id = $1) +
         (SELECT count(*) FROM public.tasks WHERE tenant_id = $1) +
         (SELECT count(*) FROM public.work_entries WHERE tenant_id = $1)
       )::text AS total`,
      [PLAN.mainTenant.tenantId],
    );
    expect(Number(total.rows[0]?.total)).toBe(
      (PLAN.rowCounts["employees"] ?? 0) + (PLAN.rowCounts["tasks"] ?? 0) + (PLAN.rowCounts["work_entries"] ?? 0),
    );
  }, 120_000);

  test("re-running the same plan inserts nothing and duplicates nothing", async () => {
    const second = await runSeed({ executor: database.client, plan: PLAN });
    expect(second.totals.inserted).toBe(0);
    expect(second.totals.updated).toBe(0);
    expect(second.totals.skipped).toBe(second.totals.planned);
    const tasks = await database.pool.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM public.tasks WHERE tenant_id = $1`,
      [PLAN.mainTenant.tenantId],
    );
    expect(Number(tasks.rows[0]?.total)).toBe(PLAN.rowCounts["tasks"] ?? 0);
    const report = await verifySeed({ executor: database.client, plan: PLAN });
    expect(report.ok).toBe(true);
  }, 400_000);

  test("an unrelated tenant observes zero seeded rows", async () => {
    const result = await database.pool.query<{ tasks: string; payslips: string; entries: string }>(
      `SELECT
         (SELECT count(*) FROM public.tasks WHERE tenant_id = $1)::text AS tasks,
         (SELECT count(*) FROM public.payslips WHERE tenant_id = $1)::text AS payslips,
         (SELECT count(*) FROM public.work_entries WHERE tenant_id = $1)::text AS entries`,
      [PLAN.isolationTenant.tenantId],
    );
    expect(Number(result.rows[0]?.tasks)).toBe(0);
    expect(Number(result.rows[0]?.payslips)).toBe(0);
    expect(Number(result.rows[0]?.entries)).toBe(0);
    const own = await database.pool.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM public.tasks WHERE tenant_id = $1`,
      [PLAN.mainTenant.tenantId],
    );
    expect(Number(own.rows[0]?.total)).toBe(PLAN.rowCounts["tasks"] ?? 0);
  }, 120_000);

  test("a tampered expected count fails verification with a named diagnostic", async () => {
    const tampered = {
      ...PLAN.expectations,
      counts: { ...PLAN.expectations.counts, tasks: (PLAN.expectations.counts["tasks"] ?? 0) + 1 },
    };
    const report = await verifySeed({ executor: database.client, plan: PLAN, expectations: tampered });
    expect(report.ok).toBe(false);
    const failure = report.failures.find((check) => check.name === "count:tasks");
    expect(failure?.expected).toBe(String((PLAN.rowCounts["tasks"] ?? 0) + 1));
    expect(failure?.actual).toBe(String(PLAN.rowCounts["tasks"]));
  }, 120_000);

  test("ledger tampering is detected and an idempotent re-run restores the balance", async () => {
    const tampered = await database.pool.query<{ id: string }>(
      `SELECT posting.id
         FROM public.ledger_movements AS posting
         JOIN public.ledger_movements AS reversal
           ON reversal.reversal_of_id = posting.id AND reversal.tenant_id = posting.tenant_id
        WHERE posting.tenant_id = $1 AND posting.entry_kind = 'posting'
        ORDER BY posting.id LIMIT 1`,
      [PLAN.mainTenant.tenantId],
    );
    const movementId = tampered.rows[0]?.id;
    expect(movementId).toBeDefined();
    await database.pool.query(
      `UPDATE public.ledger_movements
          SET resources = jsonb_set(resources, '{Сумма}', to_jsonb(((resources->>'Сумма')::numeric + 1)::text::jsonb))
        WHERE id = $1 AND tenant_id = $2`,
      [movementId, PLAN.mainTenant.tenantId],
    );
    const broken = await verifySeed({ executor: database.client, plan: PLAN });
    expect(broken.ok).toBe(false);
    expect(
      broken.failures.some(
        (check) => check.name === "ledger:reversed-recorders-net-zero" || check.name.startsWith("ledger:net:"),
      ),
    ).toBe(true);
    await runSeed({ executor: database.client, plan: PLAN, onlyTables: ["ledger_movements"] });
    const restored = await verifySeed({ executor: database.client, plan: PLAN });
    expect(restored.ok).toBe(true);
  }, 200_000);

  test("payroll tampering is detected and a targeted re-run restores the line sum", async () => {
    await database.pool.query(
      `UPDATE public.payslip_lines SET amount = amount + 1
        WHERE id = (SELECT id FROM public.payslip_lines WHERE tenant_id = $1 ORDER BY id LIMIT 1)`,
      [PLAN.mainTenant.tenantId],
    );
    const broken = await verifySeed({ executor: database.client, plan: PLAN });
    expect(broken.ok).toBe(false);
    expect(broken.failures.some((check) => check.name === "payroll:line-sum")).toBe(true);
    await runSeed({ executor: database.client, plan: PLAN, onlyTables: ["payslip_lines"] });
    const restored = await verifySeed({ executor: database.client, plan: PLAN });
    expect(restored.ok).toBe(true);
  }, 200_000);

  test("money is stored as exact numeric(15,2) and minutes as bigint", async () => {
    const columns = await database.pool.query<{ table_name: string; column_name: string; data_type: string; numeric_scale: number | null }>(
      `SELECT table_name, column_name, data_type, numeric_scale
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND ((table_name = 'payslips' AND column_name IN ('amount', 'line_total'))
            OR (table_name = 'work_entries' AND column_name = 'minutes')
            OR (table_name = 'tasks' AND column_name = 'client_time_minutes'))`,
    );
    expect(columns.rows.length).toBe(4);
    for (const row of columns.rows) {
      if (row.column_name === "minutes" || row.column_name === "client_time_minutes") {
        expect(row.data_type).toBe("bigint");
      } else {
        expect(row.data_type).toBe("numeric");
        expect(Number(row.numeric_scale)).toBe(2);
      }
    }
    const sample = await database.pool.query<{ amount: string }>(
      `SELECT amount::text AS amount FROM public.payslips WHERE tenant_id = $1 ORDER BY id LIMIT 1`,
      [PLAN.mainTenant.tenantId],
    );
    expect(sample.rows[0]?.amount).toMatch(/^\d+\.\d{2}$/u);
  }, 120_000);

  test("live seeding logs markers only", () => {
    expect(liveLogs).toContain(SEED_LOG_MARKERS.runner);
    expect(liveLogs).not.toContain(PLAN.credentials.demoPassword);
    expect(liveLogs).not.toContain("@");
    expect(liveLogs).not.toMatch(/\d+\.\d{2}/u);
  });
});

if (!hasDatabase) {
  test("PostgreSQL integration skipped: DATABASE_URL is not set (start the CI PostgreSQL 16 service to run it)", () => {
    expect(isLiveDatabaseConfigured()).toBe(false);
  });
}
