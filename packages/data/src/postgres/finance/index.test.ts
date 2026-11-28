// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Verify the M-063 PostgreSQL finance adapters: statement shape, tenant scope, exact decimals,
//          version conflicts, lock claims, outbox atomicity and optional live PostgreSQL contracts.
// SCOPE: Pure unit tests over a faked PgClient plus DATABASE_URL-gated contract tests for real SQL, each live run in its own sup_test_<random> database from the shared harness.
// DEPENDS: M-063 adapters; M-002 foundation; the shared isolated-database harness (M-060 migrations); `pg` types.
// LINKS: docs/modules/M-063.xml; docs/verification/V-M-063.xml
// END_MODULE_CONTRACT

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type {
  OutboxMessage,
  PgClient,
  PgConnection,
  PgExecutor,
  PgQueryResult,
  PgRow,
  PgTransaction,
  UnitOfWork,
} from "../../foundation/index";
import {
  createDatabaseFoundation,
  formatDecimal,
  parseDecimal,
  toUtcTimestamp,
} from "../../foundation/index";
import type { TimeSheet, TimeSheetLine } from "../../../../domain/src/billing/index";
import type { NotificationMessage } from "../../../../domain/src/notifications/index";
import type { Payslip } from "../../../../domain/src/payroll/index";
import type { LedgerMovement } from "../../ledger/index";
import {
  createLiveTestDatabase,
  isLiveDatabaseConfigured,
  type LiveTestDatabase,
} from "../testing/index";
import {
  createBillingPayrollRepositories,
  createFinanceRepositories,
  createPlatformStores,
  createReportingFinanceReadPorts,
  POSTGRES_FINANCE_LOG_MARKERS,
  PostgresFinanceError,
} from "./index";

const TENANT = "11111111-1111-4111-8111-111111111111";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const EMPLOYEE = "44444444-4444-4444-8444-444444444444";
const DOCUMENT = "55555555-5555-4555-8555-555555555555";
const AT = toUtcTimestamp("2026-01-15T10:00:00.000Z");
const WINDOW_FROM = toUtcTimestamp("2026-01-01T00:00:00.000Z");
const WINDOW_TO = toUtcTimestamp("2026-02-01T00:00:00.000Z");
// Live PostgreSQL runs over a remote stand tunnel; one scenario does dozens of round trips.
setDefaultTimeout(120_000);

interface FakeResponse {
  readonly rows?: readonly PgRow[];
  readonly rowCount?: number | null;
}

class FakePgClient implements PgClient {
  readonly calls: { readonly sql: string; readonly params: readonly unknown[] }[] = [];
  readonly events: string[] = [];
  readonly responses: FakeResponse[] = [];
  readonly loggerMessages: string[] = [];

  push(...responses: FakeResponse[]): void {
    this.responses.push(...responses);
  }

  async run<TRow extends PgRow = PgRow>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<PgQueryResult<TRow>> {
    this.calls.push({ sql, params: params ?? [] });
    if (sql.includes("set_config") || sql.startsWith("SET TRANSACTION")) {
      return { rows: [] as unknown as readonly TRow[], rowCount: 0 };
    }
    const next = this.responses.shift() ?? {};
    return {
      rows: (next.rows ?? []) as unknown as readonly TRow[],
      rowCount: next.rowCount ?? (next.rows?.length ?? 0),
    };
  }

  async connect(): Promise<PgConnection> {
    this.events.push("CONNECT");
    const query: PgExecutor["query"] = <TRow extends PgRow = PgRow>(
      sql: string,
      params?: readonly unknown[],
    ) => this.run<TRow>(sql, params);
    const transaction: PgTransaction = {
      query,
      commit: async () => {
        this.events.push("COMMIT");
      },
      rollback: async () => {
        this.events.push("ROLLBACK");
      },
    };
    return {
      query,
      begin: async () => {
        this.events.push("BEGIN");
        return transaction;
      },
      close: async () => {
        this.events.push("CLOSE");
      },
    };
  }

  executor(): PgExecutor {
    return { query: <TRow extends PgRow = PgRow>(sql: string, params?: readonly unknown[]) => this.run<TRow>(sql, params) };
  }
}

function optionsFor(client: FakePgClient, executor?: PgExecutor) {
  return {
    client,
    ...(executor === undefined ? {} : { executor }),
    tenantId: TENANT,
    logger: {
      info: (message: string) => {
        client.loggerMessages.push(message);
      },
    },
  };
}

function timeSheetFixture(overrides: Partial<TimeSheet> = {}): TimeSheet {
  const line: TimeSheetLine = {
    id: randomUUID(),
    group: "Задачи",
    lineNumber: 1,
    taskId: null,
    rfcId: null,
    projectId: null,
    subProjectId: null,
    responsibleId: EMPLOYEE,
    initiatorId: null,
    description: "Implementation",
    descriptionForTimeSheet: null,
    clientComment: null,
    internalComment: null,
    createdAt: null,
    billingDate: AT,
    clientMinutes: 90,
    billingMinutes: 90,
    responsibleMinutes: 90,
    executorMinutes: 0,
    rate: parseDecimal("1000.00"),
    amount: parseDecimal("1500.25"),
    hours: parseDecimal("1.50"),
    profitPercent: parseDecimal("0.0000"),
  };
  return {
    id: DOCUMENT,
    tenantId: TENANT,
    number: "LUV-1",
    type: "Первичка",
    status: "Согласован",
    clientId: CLIENT,
    projectId: null,
    authorId: EMPLOYEE,
    responsibleId: EMPLOYEE,
    name: null,
    account: null,
    incomingOrder: null,
    periodStart: toUtcTimestamp("2026-01-01T00:00:00.000Z"),
    periodEnd: toUtcTimestamp("2026-01-31T00:00:00.000Z"),
    documentDate: AT,
    approvalDate: null,
    invoiceDate: null,
    paymentDate: null,
    lines: [line],
    cloudLines: [],
    totals: {
      rate: parseDecimal("1000.00"),
      rateEffectiveDate: "2026-01-01",
      earned: parseDecimal("1234.56"),
      invoiced: parseDecimal("1500.25"),
      cloudCost: parseDecimal("0.00"),
      totalHours: parseDecimal("1.50"),
      taskHours: parseDecimal("1.50"),
      rfcHours: parseDecimal("0.00"),
      nonBillableTaskHours: parseDecimal("0.00"),
      nonBillableProjectTaskHours: parseDecimal("0.00"),
      nonBillableRfcHours: parseDecimal("0.00"),
      taskClientMinutes: 90,
      taskBillingMinutes: 90,
      cloudUserCount: 0,
      billableDayCount: 1,
    },
    posted: false,
    postedAt: null,
    sourceCode: null,
    sourceUuid: null,
    version: 1n,
    isDeleted: false,
    deletedAt: null,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

function headerRow(document: TimeSheet): PgRow {
  return {
    id: document.id,
    tenant_id: document.tenantId,
    number: document.number,
    type: document.type,
    status: document.status,
    client_id: document.clientId,
    project_id: document.projectId,
    author_id: document.authorId,
    responsible_id: document.responsibleId,
    name: document.name,
    account: document.account,
    incoming_order: document.incomingOrder,
    period_start: document.periodStart,
    period_end: document.periodEnd,
    document_at: document.documentDate,
    approval_at: null,
    invoice_at: null,
    payment_at: null,
    posted: document.posted,
    posted_at: null,
    rate: "1000.00",
    rate_effective_date: "2026-01-01",
    earned: "1234.56",
    invoiced: "1500.25",
    cloud_cost: "0.00",
    total_hours: "1.50",
    task_hours: "1.50",
    rfc_hours: "0.00",
    non_billable_task_hours: "0.00",
    non_billable_project_task_hours: "0.00",
    non_billable_rfc_hours: "0.00",
    task_client_minutes: "90",
    task_billing_minutes: "90",
    cloud_user_count: 0,
    billable_day_count: 1,
    source_ref: null,
    source_uuid: null,
    version: "1",
    is_deleted: false,
    deleted_at: null,
    created_at: AT,
    updated_at: AT,
  };
}

function notificationFixture(): NotificationMessage {
  return {
    id: randomUUID(),
    tenantId: TENANT,
    kind: "task.status-changed",
    subject: { kind: "task", id: randomUUID(), displayNumber: "T-1" },
    recipientEmployeeId: EMPLOYEE,
    recipientRoles: ["responsible"],
    channel: "email",
    payload: { status: "Сделано" },
    dedupeKey: "task-status:1",
    scheduledAt: AT,
    state: "pending",
    attempts: 0,
    lastErrorCode: null,
    version: 1n,
    createdAt: AT,
    updatedAt: AT,
    history: [],
  };
}

function runRow(overrides: Partial<PgRow> = {}): PgRow {
  return {
    id: randomUUID(),
    job_id: "mail-sync",
    trigger: "scheduled",
    scheduled_at: AT,
    state: "pending",
    attempt: 0,
    max_attempts: 3,
    worker_id: null,
    lease_expires_at: null,
    started_at: null,
    finished_at: null,
    next_attempt_at: null,
    error_code: null,
    idempotency_key: "run-key-1",
    cancel_requested: false,
    history: { entries: [], config: { retryBackoffMs: 10_000, maxRetryBackoffMs: 60_000, leaseMs: 30_000 } },
    created_at: AT,
    updated_at: AT,
    version: 1,
    definition_retry_backoff_ms: 10_000,
    definition_lease_ms: 30_000,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Unit tests over the faked PgClient
// ---------------------------------------------------------------------------

describe("PostgresRepositoriesFinance unit contracts", () => {
  test("applies tenant/client RLS scope with parameterized set_config", async () => {
    const client = new FakePgClient();
    const executor = client.executor();
    const { search } = createPlatformStores({
      ...optionsFor(client, executor),
      clientId: CLIENT,
    });
    await search.searchText({ tenantId: TENANT, counterpartyId: CLIENT, query: "contract", limit: 10 });

    const scopeCalls = client.calls.filter((call) => call.sql.includes("set_config"));
    expect(scopeCalls.map((call) => call.sql)).toEqual([
      "SELECT set_config('app.tenant_id', $1, true)",
      "SELECT set_config('app.client_id', $1, true)",
    ]);
    expect(scopeCalls[0]?.params).toEqual([TENANT]);
    expect(scopeCalls[1]?.params).toEqual([CLIENT]);
  });

  test("rejects a malformed tenant id before executing SQL", () => {
    const client = new FakePgClient();
    expect(() =>
      createFinanceRepositories({ client, tenantId: "not-a-uuid" }),
    ).toThrowError(PostgresFinanceError);
    expect(client.calls).toHaveLength(0);
  });

  test("reporting projections use read-only explicit-column SELECTs and emit the required marker", async () => {
    const client = new FakePgClient();
    client.push({ rows: [] });
    const { read } = {
      read: createReportingFinanceReadPorts(optionsFor(client, client.executor())),
    };
    await read.finance.billing.listRevenueRows({
      tenantId: TENANT,
      from: WINDOW_FROM,
      toExclusive: WINDOW_TO,
    });

    const select = client.calls.find((call) => call.sql.includes("FROM timesheet_lines"));
    expect(select).toBeDefined();
    expect(select?.sql).toContain("SELECT t.tenant_id");
    expect(select?.sql).not.toContain("SELECT *");
    expect(select?.sql).toContain("ORDER BY billing_date ASC");
    expect(client.events).toEqual([]);
    expect(
      client.loggerMessages.some((message) =>
        message.startsWith(POSTGRES_FINANCE_LOG_MARKERS.readProjection),
      ),
    ).toBe(true);
  });

  test("billing insert uses the caller executor without opening or committing a transaction", async () => {
    const client = new FakePgClient();
    const executor = client.executor();
    const { timeSheets } = createBillingPayrollRepositories(optionsFor(client, executor));
    await timeSheets.insert(timeSheetFixture());

    expect(client.events).toEqual([]);
    const insert = client.calls.find((call) => call.sql.includes("INSERT INTO timesheets"));
    expect(insert).toBeDefined();
    expect(insert?.params).toContain("1234.56");
    expect(insert?.params).toContain("1500.25");
    expect(insert?.params).not.toContain(1234.56);
  });

  test("billing insert owns and closes a short transaction when no executor is injected", async () => {
    const client = new FakePgClient();
    const { timeSheets } = createBillingPayrollRepositories(optionsFor(client));
    await timeSheets.insert(timeSheetFixture());
    expect(client.events).toEqual(["CONNECT", "BEGIN", "COMMIT", "CLOSE"]);
    expect(client.calls[0]?.sql).toBe("SELECT set_config('app.tenant_id', $1, true)");
    expect(client.calls[1]?.sql).toContain("INSERT INTO timesheets");
  });

  test("reads exact decimals as strings and whole minutes as bigint-free numbers", async () => {
    const client = new FakePgClient();
    const document = timeSheetFixture();
    client.push(
      { rows: [headerRow(document)] },
      {
        rows: [
          {
            id: randomUUID(),
            group: "Задачи",
            line_number: 1,
            task_id: null,
            rfc_id: null,
            project_id: null,
            sub_project_id: null,
            responsible_id: EMPLOYEE,
            initiator_id: null,
            description: null,
            description_for_time_sheet: null,
            client_comment: null,
            internal_comment: null,
            billing_at: AT,
            client_minutes: "90",
            billing_minutes: "90",
            responsible_minutes: "90",
            executor_minutes: "0",
            rate: "1000.00",
            amount: "1500.25",
            hours: "1.50",
            profit_percent: "0.0000",
            created_at: AT,
          },
        ],
      },
      { rows: [] },
    );
    const { timeSheets } = createBillingPayrollRepositories(optionsFor(client, client.executor()));
    const loaded = await timeSheets.findById(TENANT, DOCUMENT);
    expect(loaded).not.toBeNull();
    expect(formatDecimal(loaded?.totals.earned ?? parseDecimal("0"))).toBe("1234.56");
    expect(typeof loaded?.totals.earned.coefficient).toBe("bigint");
    expect(loaded?.lines[0]?.clientMinutes).toBe(90);
    expect(formatDecimal(loaded?.lines[0]?.amount ?? parseDecimal("0"))).toBe("1500.25");
  });

  test("reports POSTGRESFINANCE_VERSION_CONFLICT when the stored version differs", async () => {
    const client = new FakePgClient();
    client.push({ rows: [], rowCount: 0 }, { rows: [{ id: DOCUMENT }], rowCount: 1 });
    const { timeSheets } = createBillingPayrollRepositories(optionsFor(client, client.executor()));
    const promise = timeSheets.save(timeSheetFixture(), 7n);
    await expect(promise).rejects.toMatchObject({ code: "POSTGRESFINANCE_VERSION_CONFLICT" });
    expect(client.calls.some((call) => call.sql.includes("WHERE tenant_id = $1 AND id = $2 AND version = $43"))).toBe(true);
  });

  test("reports POSTGRESFINANCE_NOT_FOUND when the aggregate is absent", async () => {
    const client = new FakePgClient();
    client.push({ rows: [], rowCount: 0 }, { rows: [], rowCount: 0 });
    const { timeSheets } = createBillingPayrollRepositories(optionsFor(client, client.executor()));
    await expect(timeSheets.save(timeSheetFixture(), 7n)).rejects.toMatchObject({
      code: "POSTGRESFINANCE_NOT_FOUND",
    });
  });

  test("job claim locks a due run with FOR UPDATE SKIP LOCKED in one transaction", async () => {
    const client = new FakePgClient();
    const selected = runRow();
    const claimed = runRow({
      state: "running",
      attempt: 1,
      worker_id: "worker-1",
      lease_expires_at: "2026-01-15T10:00:30.000Z",
      started_at: AT,
      version: 2,
      history: {
        entries: [{ state: "running", at: AT, attempt: 1, workerId: "worker-1", errorCode: null, reason: null }],
        config: { retryBackoffMs: 10_000, maxRetryBackoffMs: 60_000, leaseMs: 30_000 },
      },
    });
    client.push({ rows: [selected] }, { rows: [claimed] });
    const { jobs } = createPlatformStores(optionsFor(client));
    const run = await jobs.claimDueRun({ workerId: "worker-1", at: AT });

    const claimSelect = client.calls.find((call) => call.sql.includes("FOR UPDATE OF jr SKIP LOCKED"));
    expect(claimSelect).toBeDefined();
    expect(claimSelect?.sql).toContain("jr.state IN ('pending', 'retrying')");
    expect(claimSelect?.sql).toContain("ORDER BY jr.scheduled_at ASC NULLS LAST");
    expect(run?.state).toBe("running");
    expect(run?.workerId).toBe("worker-1");
    expect(client.events).toEqual(["CONNECT", "BEGIN", "COMMIT", "CLOSE"]);
    expect(
      client.loggerMessages.some((message) =>
        message.startsWith(POSTGRES_FINANCE_LOG_MARKERS.claimRun),
      ),
    ).toBe(true);
  });

  test("a second claim finds no run when the first worker holds it", async () => {
    const client = new FakePgClient();
    client.push({ rows: [] });
    const { jobs } = createPlatformStores(optionsFor(client));
    const run = await jobs.claimDueRun({ workerId: "worker-2", at: AT });
    expect(run).toBeNull();
    expect(client.calls.some((call) => call.sql.includes("FOR UPDATE OF jr SKIP LOCKED"))).toBe(true);
  });

  test("release refuses a worker that does not hold the lease", async () => {
    const client = new FakePgClient();
    client.push({ rows: [runRow({ state: "running", worker_id: "worker-1", lease_expires_at: "2026-01-15T10:00:30.000Z" })] });
    const { jobs } = createPlatformStores(optionsFor(client));
    await expect(
      jobs.releaseRun({ runId: "run-1", workerId: "worker-2", at: AT, outcome: "succeeded" }),
    ).rejects.toMatchObject({ code: "POSTGRESFINANCE_POLICY_VIOLATION" });
  });

  test("notification due selection is deterministic and bounded to known states", async () => {
    const client = new FakePgClient();
    client.push({ rows: [] });
    const { notifications } = createPlatformStores(optionsFor(client, client.executor()));
    await notifications.listDue(AT, 25);
    const due = client.calls.find((call) => call.sql.includes("FROM notifications"));
    expect(due?.sql).toContain("state = ANY($2::text[])");
    expect(due?.sql).toContain("ORDER BY scheduled_at ASC, created_at ASC, id ASC");
    expect(due?.params[1]).toEqual(["pending", "scheduled", "failed"]);
  });

  test("notification save reports a version conflict and never persists a raw error message", async () => {
    const client = new FakePgClient();
    const message = notificationFixture();
    client.push({ rows: [], rowCount: 0 }, { rows: [{ id: message.id }], rowCount: 1 });
    const { notifications } = createPlatformStores(optionsFor(client, client.executor()));
    await expect(notifications.save(message, 3n)).rejects.toMatchObject({
      code: "POSTGRESFINANCE_VERSION_CONFLICT",
    });

    const unsafe = { ...message, lastErrorCode: "SMTP said 550 raw body" } as NotificationMessage;
    await expect(notifications.insert(unsafe)).rejects.toMatchObject({
      code: "POSTGRESFINANCE_INVALID_INPUT",
    });
  });

  test("outbox enqueue is atomic with the caller transaction and idempotent by dedupe key", async () => {
    const client = new FakePgClient();
    const existing: OutboxMessage = {
      id: randomUUID(),
      tenantId: TENANT,
      dedupeKey: "task:1:created",
      eventType: "task.created",
      payload: { taskId: "1" },
      createdAt: AT,
    };
    client.push(
      { rows: [], rowCount: 0 },
      { rows: [{ id: existing.id, tenant_id: TENANT, dedupe_key: existing.dedupeKey, event_type: existing.eventType, payload: { taskId: "1" }, created_at: AT }] },
    );
    const { outbox } = createPlatformStores(optionsFor(client, client.executor()));
    const result = await outbox.enqueue({
      tenantId: TENANT,
      dedupeKey: "task:1:created",
      eventType: "task.created",
      payload: { taskId: "1" },
    });
    expect(result.id).toBe(existing.id);
    expect(client.events).toEqual([]);
    expect(client.calls.some((call) => call.sql.includes("INSERT INTO outbox_messages"))).toBe(true);

    client.push(
      { rows: [], rowCount: 0 },
      { rows: [{ id: existing.id, tenant_id: TENANT, dedupe_key: existing.dedupeKey, event_type: existing.eventType, payload: { taskId: "1" }, created_at: AT }] },
    );
    await expect(
      outbox.enqueue({ tenantId: TENANT, dedupeKey: existing.dedupeKey, eventType: "task.created", payload: { taskId: "2" } }),
    ).rejects.toMatchObject({ code: "POSTGRESFINANCE_POLICY_VIOLATION" });
  });

  test("files FTS uses websearch_to_tsquery with caller-supplied permission predicates", async () => {
    const client = new FakePgClient();
    const { search } = createPlatformStores(optionsFor(client, client.executor()));
    await search.searchText({ counterpartyId: CLIENT, query: "contract draft", limit: 20 });
    const fts = client.calls.find((call) => call.sql.includes("websearch_to_tsquery"));
    expect(fts).toBeDefined();
    expect(fts?.sql).toContain("counterparty_id = $1::uuid");
    expect(fts?.sql).toContain("ts_rank_cd");
    expect(fts?.params).toEqual([CLIENT, "contract draft", 20]);
  });

  test("ledger replacement deletes recorder rows then inserts exact decimal resources", async () => {
    const client = new FakePgClient();
    const movement: LedgerMovement = {
      id: randomUUID(),
      register: "РасчетныйЛист",
      recorder: { documentType: "РасчетныйЛист", id: DOCUMENT, tenantId: TENANT },
      lineNumber: 1,
      period: toUtcTimestamp("2026-01-31T00:00:00.000Z"),
      dimensions: [{ name: "Клиент", type: "catalog:Контрагенты", id: CLIENT }],
      resources: { Выставлено: parseDecimal("10.25") },
      attributes: { Часы: parseDecimal("1.50") },
      entryKind: "posting",
      reversalOf: null,
      recordedAt: AT,
    };
    const store = createBillingPayrollRepositories(
      optionsFor(client, client.executor()),
    ).ledgerStore;
    await store.replaceRecorderMovements(
      { id: "tx-1", executor: client.executor() },
      "РасчетныйЛист",
      movement.recorder,
      [movement],
    );
    const del = client.calls.find((call) => call.sql.startsWith("DELETE FROM ledger_movements"));
    expect(del).toBeDefined();
    const insert = client.calls.find((call) => call.sql.includes("INSERT INTO ledger_movements"));
    const serialized = insert?.params.filter(
      (value): value is string => typeof value === "string",
    );
    expect(serialized?.some((value) => value.includes('"10.25"'))).toBe(true);
    expect(insert?.params).not.toContain(10.25);
  });

  test("payslip RFC payment links only touch existing register rows and persist a bounded marker", async () => {
    const client = new FakePgClient();
    const rfcId = randomUUID();
    const payslipId = randomUUID();
    client.push(
      { rows: [] },
      { rows: [] },
      { rows: [] },
    );
    const { rfcPayments } = createBillingPayrollRepositories(optionsFor(client, client.executor()));
    const changes = await rfcPayments.applyPostedLinks(
      { id: "payroll-tx" },
      { tenantId: TENANT, payslipId, rfcIds: [rfcId] },
    );
    const mark = client.calls.find((call) => call.sql.includes("jsonb_set(pl.details"));
    expect(mark).toBeDefined();
    expect(mark?.sql).toContain("EXISTS (");
    expect(mark?.sql).toContain("rfc_payment_registrations");
    expect(changes).toEqual([
      { rfcId, kind: "linked", previousPayslipId: null, payslipId },
    ]);
    expect(
      client.calls.some((call) => call.sql.includes("details #- '{paymentLink}'")),
    ).toBe(true);
  });

  test("keeps tenant ids, amounts and payloads out of marker logs", async () => {
    const client = new FakePgClient();
    const { timeSheets } = createBillingPayrollRepositories(optionsFor(client));
    await timeSheets.findById(TENANT, DOCUMENT);
    const joined = client.loggerMessages.join("\n");
    expect(joined).not.toContain(TENANT);
    expect(joined).not.toContain("1234.56");
    expect(joined).not.toContain("1500.25");
  });
});

// ---------------------------------------------------------------------------
// Optional live PostgreSQL contract tests
// ---------------------------------------------------------------------------

const hasDatabase = isLiveDatabaseConfigured();
const LIVE_SKIP_REASON =
  "DATABASE_URL is not set: live PostgreSQL 16 contract tests for M-063 are skipped";

if (!hasDatabase) {
  test.skip(
    `skipped: ${LIVE_SKIP_REASON}`,
    () => {
      // This dedicated test exists so the skip reason is explicit when DATABASE_URL is absent.
    },
  );
}

describe.skipIf(!hasDatabase)(
  `live PostgreSQL contracts [${hasDatabase ? "DATABASE_URL supplied" : LIVE_SKIP_REASON}]`,
  () => {
    let live: LiveTestDatabase | undefined;
    let client: PgClient;
    let foundation: ReturnType<typeof createDatabaseFoundation>;

    beforeAll(async () => {
      live = await createLiveTestDatabase();
      client = live.client;
      foundation = createDatabaseFoundation({ client });
    }, 180_000);

    afterAll(async () => {
      await live?.dispose();
    });

    async function withTenant<T>(tenantId: string, operation: (uow: UnitOfWork) => Promise<T>): Promise<T> {
      return foundation.withTransaction(async (uow) => {
        await uow.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
        return operation(uow);
      });
    }

    async function seedDirectories(tenantId: string): Promise<{ clientId: string; employeeId: string }> {
      const clientId = randomUUID();
      const employeeId = randomUUID();
      await withTenant(tenantId, async (uow) => {
        await uow.query(
          `INSERT INTO counterparties (id, tenant_id, name, is_folder, is_buyer, is_supplier, is_dealer)
           VALUES ($1, $2, 'Contract Client', false, true, false, false)`,
          [clientId, tenantId],
        );
        await uow.query(
          `INSERT INTO employees (id, tenant_id, last_name, first_name, access_version, is_trainee, is_group, employment_status)
           VALUES ($1, $2, 'Ivanov', 'Ivan', 0, false, false, 'active')`,
          [employeeId, tenantId],
        );
      });
      return { clientId, employeeId };
    }

    function liveTimeSheet(tenantId: string, clientId: string, employeeId: string): TimeSheet {
      const document = timeSheetFixture();
      return {
        ...document,
        id: randomUUID(),
        tenantId,
        clientId,
        authorId: employeeId,
        responsibleId: employeeId,
        lines: document.lines.map((line) => ({ ...line, responsibleId: employeeId })),
      };
    }

    test("billing round-trips exact decimals, minutes and lines through real SQL", async () => {
      const tenantId = randomUUID();
      const { clientId, employeeId } = await seedDirectories(tenantId);
      const document = liveTimeSheet(tenantId, clientId, employeeId);
      await withTenant(tenantId, async (uow) => {
        const { timeSheets } = createBillingPayrollRepositories({
          client,
          executor: uow,
          tenantId,
        });
        await timeSheets.insert(document);
        const loaded = await timeSheets.findById(tenantId, document.id);
        expect(loaded).not.toBeNull();
        expect(formatDecimal(loaded?.totals.earned ?? parseDecimal("0"))).toBe("1234.56");
        expect(formatDecimal(loaded?.totals.invoiced ?? parseDecimal("0"))).toBe("1500.25");
        expect(loaded?.lines).toHaveLength(1);
        expect(loaded?.lines[0]?.clientMinutes).toBe(90);
      });
    });

    test("an outbox message commits with the business write and disappears on rollback", async () => {
      const tenantId = randomUUID();
      await seedDirectories(tenantId);
      const { outbox } = createPlatformStores({ client, tenantId });
      const dedupeKey = `outbox:${tenantId}`;

      await expect(
        foundation.withTransaction(async (uow) => {
          await uow.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
          const scoped = createPlatformStores({ client, executor: uow, tenantId });
          await scoped.outbox.enqueue({
            tenantId,
            dedupeKey,
            eventType: "task.created",
            payload: { taskId: "t-1" },
          });
          throw new Error("rollback");
        }),
      ).rejects.toThrow("rollback");

      await withTenant(tenantId, async (uow) => {
        const rows = await uow.query<{ count: string }>(
          "SELECT count(*) AS count FROM outbox_messages WHERE tenant_id = $1",
          [tenantId],
        );
        expect(rows.rows[0]?.count).toBe("0");
      });

      await foundation.withTransaction(async (uow) => {
        await uow.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
        const scoped = createPlatformStores({ client, executor: uow, tenantId });
        await scoped.outbox.enqueue({
          tenantId,
          dedupeKey,
          eventType: "task.created",
          payload: { taskId: "t-1" },
        });
      });
      const pending = await outbox.listPending({ tenantId, limit: 10 });
      expect(pending).toHaveLength(1);
      expect(pending[0]?.eventType).toBe("task.created");
    });

    test("job runs are claimed once and leased through real row locks", async () => {
      const tenantId = randomUUID();
      const jobId = `job-${randomUUID()}`;
      await withTenant(tenantId, async (uow) => {
        await uow.query(
          `INSERT INTO job_definitions
             (id, tenant_id, job_id, display_name, handler_id, cadence, timezone, enabled, timeout_ms,
              max_attempts, retry_backoff_ms, lease_ms, locking_mode, idempotency_strategy, metadata)
           VALUES ($1,$2,$3,'Mail sync','mail-sync','*/1 * * * *','UTC',true,30000,3,10000,30000,
                   'exclusive-lease','scheduled-instant','{}'::jsonb)`,
          [randomUUID(), tenantId, jobId],
        );
      });
      const { jobs } = createPlatformStores({ client, tenantId });
      const enqueued = await jobs.enqueueRun({
        id: randomUUID(),
        jobId,
        trigger: "manual",
        scheduledInstant: null,
        idempotencyKey: `key-${tenantId}`,
        maxAttempts: 3,
        retryBackoffMs: 10_000,
        maxRetryBackoffMs: 60_000,
        leaseMs: 30_000,
        at: AT,
      });
      expect(enqueued.created).toBe(true);
      const first = await jobs.claimDueRun({ workerId: "worker-a", at: AT });
      expect(first?.state).toBe("running");
      expect(first?.attempt).toBe(1);
      const second = await jobs.claimDueRun({ workerId: "worker-b", at: AT });
      expect(second).toBeNull();
      const renewed = await jobs.renewLease({ runId: first?.id ?? "", workerId: "worker-a", at: AT });
      expect(renewed?.lease?.workerId).toBe("worker-a");
    });

    test("reporting projections read real rows with exact decimal strings", async () => {
      const tenantId = randomUUID();
      const { clientId, employeeId } = await seedDirectories(tenantId);
      const taskId = randomUUID();
      const document = liveTimeSheet(tenantId, clientId, employeeId);
      const scopedDocument: TimeSheet = {
        ...document,
        lines: document.lines.map((line) => ({ ...line, taskId })),
      };
      await withTenant(tenantId, async (uow) => {
        await uow.query(
          `INSERT INTO tasks
             (id, tenant_id, client_id, name, description, status, planned_responsible_minutes,
              planned_executor_minutes, actual_author_minutes, actual_executor_minutes,
              actual_responsible_minutes, client_time_minutes, on_production, on_test, our_mistake,
              urgent, client_approved, work_after_update, use_for_site, status_at)
           VALUES ($1,$2,$3,'Task','Task description','ВРаботе',0,0,0,0,90,90,false,false,false,
                   false,false,false,false,$4)`,
          [taskId, tenantId, clientId, AT],
        );
        const { timeSheets } = createBillingPayrollRepositories({ client, executor: uow, tenantId });
        await timeSheets.insert(scopedDocument);
      });
      const { finance } = createReportingFinanceReadPorts({ client, tenantId });
      const rows = await finance.billing.listRevenueRows({
        tenantId,
        from: WINDOW_FROM,
        toExclusive: WINDOW_TO,
      });
      expect(rows).toHaveLength(1);
      expect(formatDecimal(rows[0]?.billed ?? parseDecimal("0"))).toBe("1500.25");
      expect(formatDecimal(rows[0]?.earned ?? parseDecimal("0"))).toBe("1500.00");
    });

    test("payslips round-trip exact totals and typed lines through real SQL", async () => {
      const tenantId = randomUUID();
      const { clientId, employeeId } = await seedDirectories(tenantId);
      const taskId = randomUUID();
      await withTenant(tenantId, async (uow) => {
        await uow.query(
          `INSERT INTO tasks
             (id, tenant_id, client_id, name, description, status, planned_responsible_minutes,
              planned_executor_minutes, actual_author_minutes, actual_executor_minutes,
              actual_responsible_minutes, client_time_minutes, on_production, on_test, our_mistake,
              urgent, client_approved, work_after_update, use_for_site, status_at)
           VALUES ($1,$2,$3,'Task','Task description','ВРаботе',0,0,0,0,90,90,false,false,false,
                   false,false,false,false,$4)`,
          [taskId, tenantId, clientId, AT],
        );
      });
      const payslipId = randomUUID();
      const payslip: Payslip = {
        id: payslipId,
        tenantId,
        version: 1n,
        employeeId,
        periodFrom: "2026-01-01",
        periodTo: "2026-01-31",
        documentDate: AT,
        status: "НаПроверке",
        posted: false,
        postedAt: null,
        sourceKey: `src-${payslipId}`,
        sourceCode: null,
        sourceUuid: null,
        rate: {
          employeeId,
          effectiveDate: "2026-01-01",
          executorRate: parseDecimal("700.00"),
          responsibleRate: parseDecimal("900.00"),
          traineeRate: parseDecimal("300.00"),
          fixedPay: parseDecimal("1000.00"),
          rfcRate: parseDecimal("800.00"),
        },
        fixedPay: parseDecimal("1000.00"),
        bonusCoefficient: parseDecimal("0.0000"),
        bonusClientMinutes: 0n,
        lines: [
          {
            id: randomUUID(),
            taskId,
            projectId: null,
            clientId,
            type: "Ответственный",
            minutes: 90n,
            clientMinutes: 90n,
            acceptedMinutes: null,
            rateField: "responsibleRate",
            rate: parseDecimal("900.00"),
            baseAmount: parseDecimal("1350.00"),
            bonusAmount: parseDecimal("0.00"),
            fixedAllocation: parseDecimal("0.00"),
            amount: parseDecimal("1350.00"),
          },
        ],
        rfcLines: [],
        partnershipLines: [],
        vacationLines: [],
        totals: {
          amount: parseDecimal("1350.00"),
          responsible: parseDecimal("1350.00"),
          executor: parseDecimal("0.00"),
          author: parseDecimal("0.00"),
          curator: parseDecimal("0.00"),
          bonus: parseDecimal("0.00"),
          fixed: parseDecimal("1000.00"),
          rfc: parseDecimal("0.00"),
          partnership: parseDecimal("0.00"),
          vacationPay: parseDecimal("0.00"),
          fixedAllocation: parseDecimal("0.00"),
          lineTotal: parseDecimal("1350.00"),
        },
        roundingCorrection: { amount: parseDecimal("0.00"), appliedToLineId: null },
        isDeleted: false,
        deletedAt: null,
        deletedBy: null,
        createdAt: AT,
        updatedAt: AT,
      };
      await withTenant(tenantId, async (uow) => {
        const { payslips } = createBillingPayrollRepositories({ client, executor: uow, tenantId });
        await payslips.insert(payslip);
        const loaded = await payslips.findBySourceKey(tenantId, payslip.sourceKey);
        expect(loaded?.id).toBe(payslipId);
        expect(formatDecimal(loaded?.totals.amount ?? parseDecimal("0"))).toBe("1350.00");
        expect(loaded?.lines[0]?.minutes).toBe(90n);
        expect(loaded?.lines[0]?.rateField).toBe("responsibleRate");
      });
    });

    test("notification outbox stores idempotently, selects due rows and versions transitions", async () => {
      const tenantId = randomUUID();
      const { employeeId } = await seedDirectories(tenantId);
      const { notifications } = createPlatformStores({ client, tenantId });
      const message = notificationFixture();
      const scoped: NotificationMessage = {
        ...message,
        tenantId,
        recipientEmployeeId: employeeId,
        subject: { ...message.subject, id: randomUUID() },
        dedupeKey: `notify-${tenantId}`,
      };
      await withTenant(tenantId, async (uow) => {
        const store = createPlatformStores({ client, executor: uow, tenantId }).notifications;
        await store.insert(scoped);
        await store.insert(scoped);
      });
      const stored = await notifications.findByDedupeKey(tenantId, scoped.dedupeKey);
      expect(stored?.id).toBe(scoped.id);
      const due = await notifications.listDue(AT, 10);
      expect(due.map((entry) => entry.id)).toEqual([scoped.id]);
      const sent: NotificationMessage = {
        ...scoped,
        state: "sent",
        attempts: 1,
        version: 2n,
        updatedAt: toUtcTimestamp("2026-01-15T10:05:00.000Z"),
      };
      await notifications.save(sent, 1n);
      const reloaded = await notifications.findById(scoped.id);
      expect(reloaded?.state).toBe("sent");
      expect(reloaded?.version).toBe(2n);
    });

    test("audit entries are append-only and read deterministically", async () => {
      const tenantId = randomUUID();
      const { audit } = createPlatformStores({ client, tenantId });
      const entityId = randomUUID();
      await withTenant(tenantId, async (uow) => {
        const store = createPlatformStores({ client, executor: uow, tenantId }).audit;
        await store.append({
          id: randomUUID(),
          tenantId,
          actorId: null,
          actorKind: "system",
          action: "job.run",
          entityKind: "job",
          entityId,
          correlationId: "corr-1",
          outcome: "success",
          redactedPayload: { outcome: "succeeded" },
          occurredAt: AT,
        });
      });
      const entries = await audit.listByEntity(tenantId, "job", entityId);
      expect(entries).toHaveLength(1);
      expect(entries[0]?.outcome).toBe("success");
    });

    test("ledger movements and aggregates persist exact resources through the LedgerStore", async () => {
      const tenantId = randomUUID();
      const { clientId } = await seedDirectories(tenantId);
      const recorder = { documentType: "РасчетныйЛист" as const, id: randomUUID(), tenantId };
      const movement: LedgerMovement = {
        id: randomUUID(),
        register: "РасчетныйЛист",
        recorder,
        lineNumber: 1,
        period: toUtcTimestamp("2026-01-31T00:00:00.000Z"),
        dimensions: [{ name: "Клиент", type: "catalog:Контрагенты", id: clientId }],
        resources: { Сумма: parseDecimal("250.00") },
        attributes: { Часы: parseDecimal("2.50") },
        entryKind: "posting",
        reversalOf: null,
        recordedAt: AT,
      };
      await withTenant(tenantId, async (uow) => {
        const store = createBillingPayrollRepositories({ client, executor: uow, tenantId }).ledgerStore;
        const transaction = { id: "ledger-live", executor: uow };
        await store.replaceRecorderMovements(transaction, "РасчетныйЛист", recorder, [movement]);
        const movements = await store.readMovements(transaction, "РасчетныйЛист", recorder);
        expect(movements).toHaveLength(1);
        expect(formatDecimal(movements[0]?.resources["Сумма"] ?? parseDecimal("0"))).toBe("250.00");
        await store.applyAggregateChanges(transaction, "РасчетныйЛист", [
          {
            key: `${tenantId}|РасчетныйЛист|2026-01-31T00:00:00.000Z|Клиент=catalog:Контрагенты:${clientId}`,
            aggregate: {
              tenantId,
              register: "РасчетныйЛист",
              period: toUtcTimestamp("2026-01-31T00:00:00.000Z"),
              dimensions: [{ name: "Клиент", type: "catalog:Контрагенты", id: clientId }],
              resources: {
                Сумма: { receipt: parseDecimal("250.00"), expense: parseDecimal("0.00") },
              },
              netLineCount: 1,
            },
          },
        ]);
        const aggregates = await store.readAggregates(transaction, "РасчетныйЛист", {
          tenantId,
          forUpdate: true,
        });
        expect(aggregates).toHaveLength(1);
        expect(formatDecimal(aggregates[0]?.resources["Сумма"]?.receipt ?? parseDecimal("0"))).toBe("250.00");
        expect(aggregates[0]?.netLineCount).toBe(1);
      });
    });

    test("files full-text search uses the schema tsvector expression", async () => {
      const tenantId = randomUUID();
      const { search } = createPlatformStores({ client, tenantId });
      const sourceId = randomUUID();
      await withTenant(tenantId, async (uow) => {
        const scoped = createPlatformStores({ client, executor: uow, tenantId });
        await scoped.search.upsert({
          id: randomUUID(),
          tenantId,
          counterpartyId: null,
          sourceKind: "comment",
          sourceId,
          owner: { kind: "task", id: randomUUID() },
          title: "Contract draft",
          text: "The contract draft awaits approval",
          updatedAt: AT,
        });
      });
      const hits = await search.searchText({ tenantId, query: "contract", limit: 10 });
      expect(hits.map((hit) => hit.sourceId)).toEqual([sourceId]);
    });
  },
);
