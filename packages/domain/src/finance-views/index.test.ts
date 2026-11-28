import { describe, expect, test } from "bun:test";
import {
  formatDecimal,
  parseDecimal,
  toUtcTimestamp,
  type Decimal,
} from "../../../data/src/foundation/index";
import {
  createInMemoryLedgerStore,
  createLedgerService,
  type InMemoryLedgerStore,
  type LedgerActor,
  type LedgerService,
} from "../../../data/src/ledger/index";
import {
  FINANCE_DEFAULT_BUSINESS_TIME_ZONE,
  FINANCE_LOG_MARKERS,
  FINANCE_RECONCILIATION_TOLERANCE,
  FinanceViewsError,
  createFinanceLedgerPort,
  createFinanceViews,
  createInMemoryFinanceBillingPort,
  createInMemoryFinancePayrollPort,
  createInMemoryFinanceQueryCache,
  createInMemoryFinanceRatePort,
  type ClientCreditQueryInput,
  type EmployeeDebitQuery,
  type FinanceActor,
  type FinanceBillingPort,
  type FinanceClientWorkRowInput,
  type FinanceCostRowInput,
  type FinanceEmployeeEarningRowInput,
  type FinancePaymentRowInput,
  type FinanceRevenueRowInput,
  type FinanceViews,
  type MarginQuery,
  type PaymentStatusQuery,
  type ReconciliationQuery,
  type RevenueQuery,
} from "./index";

const TENANT = "tenant-1";
const FIXED_NOW = "2026-11-28T12:00:00.000Z";
const CLOCK = Object.freeze({ now: () => FIXED_NOW });
const PERIOD = Object.freeze({ from: "2026-11-01", to: "2026-11-30" });
const WINDOW_START = "2026-10-31T21:00:00.000Z";
const WINDOW_END = "2026-11-30T21:00:00.000Z";
const NOV_END = "2026-11-30T12:00:00.000Z";

const LEDGER_ADMIN: LedgerActor = Object.freeze({
  id: "ledger-admin",
  employerId: TENANT,
  kind: "internal",
  roles: Object.freeze(["administrator"]),
  permissions: Object.freeze(["payroll:read"] as const),
});

const AUDITOR: FinanceActor = Object.freeze({
  id: "actor-auditor",
  kind: "internal",
  employerId: TENANT,
  roles: Object.freeze(["auditor"]),
  permissions: Object.freeze([]),
  employeeId: null,
});

const MANAGER: FinanceActor = Object.freeze({
  id: "actor-manager",
  kind: "internal",
  employerId: TENANT,
  roles: Object.freeze(["manager"]),
  permissions: Object.freeze([]),
  employeeId: null,
});

const RATE_ONLY: FinanceActor = Object.freeze({
  id: "actor-rate",
  kind: "internal",
  employerId: TENANT,
  roles: Object.freeze(["viewer"]),
  permissions: Object.freeze(["rate:read"]),
  employeeId: null,
});

const VIEWER: FinanceActor = Object.freeze({
  id: "actor-viewer",
  kind: "internal",
  employerId: TENANT,
  roles: Object.freeze(["viewer"]),
  permissions: Object.freeze([]),
  employeeId: null,
});

const CLIENT: FinanceActor = Object.freeze({
  id: "actor-client",
  kind: "client",
  employerId: "client-a",
  roles: Object.freeze(["client_manager"]),
  permissions: Object.freeze(["project:read"]),
  employeeId: null,
});

const NON_CANONICAL: FinanceActor = Object.freeze({
  id: "actor-finance",
  kind: "internal",
  employerId: TENANT,
  roles: Object.freeze(["auditor"]),
  permissions: Object.freeze(["finance:read"]),
  employeeId: null,
});

const REVENUE: readonly FinanceRevenueRowInput[] = Object.freeze([
  Object.freeze({
    tenantId: TENANT,
    billingDate: "2026-11-05T09:00:00.000Z",
    periodEnd: NOV_END,
    clientId: "client-a",
    projectId: "project-x",
    taskId: "task-1",
    billed: "1000.00",
    earned: "950.00",
  }),
  Object.freeze({
    tenantId: TENANT,
    billingDate: "2026-11-10T09:00:00.000Z",
    periodEnd: NOV_END,
    clientId: "client-a",
    projectId: "project-y",
    taskId: "task-2",
    billed: "250.25",
    earned: "200.10",
  }),
  Object.freeze({
    tenantId: TENANT,
    billingDate: "2026-11-15T09:00:00.000Z",
    periodEnd: NOV_END,
    clientId: "client-b",
    projectId: "project-x",
    taskId: "task-3",
    billed: "400.00",
    earned: "400.00",
  }),
  Object.freeze({
    tenantId: TENANT,
    billingDate: "2026-11-20T09:00:00.000Z",
    periodEnd: NOV_END,
    clientId: "client-b",
    projectId: "project-y",
    taskId: "task-4",
    billed: "10.00",
    earned: "5.00",
  }),
]);

const COST: readonly FinanceCostRowInput[] = Object.freeze([
  Object.freeze({
    tenantId: TENANT,
    periodEnd: NOV_END,
    clientId: "client-a",
    projectId: "project-x",
    taskId: "task-1",
    employeeId: "employee-1",
    base: "600.00",
    bonus: "50.00",
    fixed: "25.00",
  }),
  Object.freeze({
    tenantId: TENANT,
    periodEnd: NOV_END,
    clientId: "client-a",
    projectId: "project-x",
    taskId: "task-1",
    employeeId: "employee-2",
    base: "100.00",
    bonus: "0.00",
    fixed: "0.00",
  }),
  Object.freeze({
    tenantId: TENANT,
    periodEnd: NOV_END,
    clientId: "client-b",
    projectId: "project-x",
    taskId: "task-3",
    employeeId: "employee-1",
    base: "300.00",
    bonus: "0.00",
    fixed: "0.00",
  }),
  Object.freeze({
    tenantId: TENANT,
    periodEnd: NOV_END,
    clientId: "client-a",
    projectId: "project-y",
    taskId: "task-2",
    employeeId: "employee-2",
    base: "120.50",
    bonus: "0.00",
    fixed: "0.00",
  }),
]);

const CLIENT_WORK: readonly FinanceClientWorkRowInput[] = Object.freeze([
  Object.freeze({
    tenantId: TENANT,
    billingDate: "2026-11-05T09:00:00.000Z",
    taskId: "task-1",
    clientId: "client-a",
    projectId: "project-x",
    clientMinutes: 7n,
    billedClientMinutes: 0n,
    hasTimesheet: false,
    timesheetStatus: null,
    paidAmount: "0.00",
  }),
  Object.freeze({
    tenantId: TENANT,
    billingDate: "2026-11-10T09:00:00.000Z",
    taskId: "task-2",
    clientId: "client-a",
    projectId: "project-y",
    clientMinutes: 60n,
    billedClientMinutes: 30n,
    hasTimesheet: true,
    timesheetStatus: "Согласование" as const,
    paidAmount: "0.00",
  }),
  Object.freeze({
    tenantId: TENANT,
    billingDate: "2026-11-15T09:00:00.000Z",
    taskId: "task-3",
    clientId: "client-b",
    projectId: "project-x",
    clientMinutes: 60n,
    billedClientMinutes: 60n,
    hasTimesheet: true,
    timesheetStatus: "Оплачен" as const,
    paidAmount: "400.00",
  }),
  Object.freeze({
    tenantId: TENANT,
    billingDate: "2026-11-20T09:00:00.000Z",
    taskId: "task-4",
    clientId: "client-b",
    projectId: "project-y",
    clientMinutes: 10n,
    billedClientMinutes: 0n,
    hasTimesheet: false,
    timesheetStatus: null,
    paidAmount: "0.00",
  }),
  Object.freeze({
    tenantId: TENANT,
    billingDate: "2026-11-21T09:00:00.000Z",
    taskId: "task-5",
    clientId: "client-c",
    projectId: null,
    clientMinutes: 5n,
    billedClientMinutes: 0n,
    hasTimesheet: false,
    timesheetStatus: null,
    paidAmount: "0.00",
  }),
]);

const EMPLOYEE_EARNING: readonly FinanceEmployeeEarningRowInput[] =
  Object.freeze([
    Object.freeze({
      tenantId: TENANT,
      occurredAt: "2026-11-10T00:00:00.000Z",
      employeeId: "employee-1",
      earned: "1000.00",
      paid: "300.00",
    }),
    Object.freeze({
      tenantId: TENANT,
      occurredAt: "2026-11-20T00:00:00.000Z",
      employeeId: "employee-1",
      earned: "50.50",
      paid: "0.00",
    }),
    Object.freeze({
      tenantId: TENANT,
      occurredAt: "2026-11-15T00:00:00.000Z",
      employeeId: "employee-2",
      earned: "500.00",
      paid: "500.00",
    }),
  ]);

const PAYMENT: readonly FinancePaymentRowInput[] = Object.freeze([
  Object.freeze({
    tenantId: TENANT,
    billingDate: "2026-11-05T09:00:00.000Z",
    rfcId: "rfc-1",
    taskId: "task-1",
    clientId: "client-a",
    projectId: "project-x",
    timesheetStatus: "Согласование" as const,
    paid: false,
    rfcClosed: false,
    billed: "1000.00",
    paidAmount: "0.00",
    paidAt: null,
    employeeId: "employee-1",
    payrollStatus: "Согласован" as const,
    payrollAmount: "775.00",
  }),
  Object.freeze({
    tenantId: TENANT,
    billingDate: "2026-11-10T09:00:00.000Z",
    rfcId: "rfc-2",
    taskId: "task-2",
    clientId: "client-a",
    projectId: "project-y",
    timesheetStatus: "Оплачен" as const,
    paid: true,
    rfcClosed: false,
    billed: "250.25",
    paidAmount: "250.25",
    paidAt: "2026-11-18T10:00:00.000Z",
    employeeId: "employee-2",
    payrollStatus: "ОплатаПодтверждена" as const,
    payrollAmount: "120.50",
  }),
  Object.freeze({
    tenantId: TENANT,
    billingDate: "2026-11-15T09:00:00.000Z",
    rfcId: "rfc-3",
    taskId: "task-3",
    clientId: "client-b",
    projectId: "project-x",
    timesheetStatus: "Оплачен" as const,
    paid: true,
    rfcClosed: true,
    billed: "400.00",
    paidAmount: "400.00",
    paidAt: "2026-11-19T10:00:00.000Z",
    employeeId: "employee-1",
    payrollStatus: "ОплатаПодтверждена" as const,
    payrollAmount: "300.00",
  }),
  Object.freeze({
    tenantId: TENANT,
    billingDate: "2026-11-20T09:00:00.000Z",
    rfcId: "rfc-4",
    taskId: "task-4",
    clientId: "client-b",
    projectId: "project-y",
    timesheetStatus: null,
    paid: false,
    rfcClosed: false,
    billed: "10.00",
    paidAmount: "0.00",
    paidAt: null,
    employeeId: null,
    payrollStatus: null,
    payrollAmount: null,
  }),
]);

interface LedgerPosting {
  readonly register: "ПотериПоЛУВР" | "РасчетныйЛист";
  readonly recorderId: string;
  readonly period: string;
  readonly dimensions: Readonly<Record<string, string | null>>;
  readonly resources: Readonly<Record<string, string>>;
}

const DEFAULT_POSTINGS: readonly LedgerPosting[] = Object.freeze([
  Object.freeze({
    register: "ПотериПоЛУВР" as const,
    recorderId: "timesheet-1",
    period: "2026-11-15T00:00:00.000Z",
    dimensions: Object.freeze({
      Клиент: "client-a",
      Проект: "project-x",
      Подпроект: null,
    }),
    resources: Object.freeze({
      Выставлено: "1660.25",
      Заработано: "1555.10",
    }),
  }),
  Object.freeze({
    register: "РасчетныйЛист" as const,
    recorderId: "payslip-1",
    period: "2026-11-15T00:00:00.000Z",
    dimensions: Object.freeze({ Сотрудник: "employee-1" }),
    resources: Object.freeze({ Сумма: "1195.50" }),
  }),
]);

interface HarnessOptions {
  readonly revenue?: readonly FinanceRevenueRowInput[] | undefined;
  readonly cost?: readonly FinanceCostRowInput[] | undefined;
  readonly clientWork?: readonly FinanceClientWorkRowInput[] | undefined;
  readonly employeeEarning?: readonly FinanceEmployeeEarningRowInput[] | undefined;
  readonly payment?: readonly FinancePaymentRowInput[] | undefined;
  readonly postings?: readonly LedgerPosting[] | undefined;
  readonly timeZone?: string | undefined;
  readonly cache?: ReturnType<typeof createInMemoryFinanceQueryCache> | undefined;
  readonly billingPort?: FinanceBillingPort | undefined;
}

interface Harness {
  readonly views: FinanceViews;
  readonly ledgerStore: InMemoryLedgerStore;
  readonly ledgerService: LedgerService;
  readonly logs: readonly string[];
}

function money(value: Decimal): string {
  return formatDecimal(value);
}

async function postLedger(
  harness: Pick<Harness, "ledgerService" | "ledgerStore">,
  postings: readonly LedgerPosting[],
): Promise<void> {
  for (const posting of postings) {
    await harness.ledgerService.postMovements(
      {
        register: posting.register,
        recorder: {
          documentType:
            posting.register === "ПотериПоЛУВР" ? "ЛистУчета" : "РасчетныйЛист",
          id: posting.recorderId,
          tenantId: TENANT,
        },
        lines: [
          {
            period: posting.period,
            dimensions: posting.dimensions,
            resources: posting.resources,
          },
        ],
      },
      harness.ledgerStore.transaction,
    );
  }
}

async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const logs: string[] = [];
  const logger = Object.freeze({
    info: (message: string): void => {
      logs.push(message);
    },
  });
  const ledgerStore = createInMemoryLedgerStore();
  let sequence = 0;
  const ledgerService = createLedgerService({
    store: ledgerStore,
    clock: CLOCK,
    idGenerator: (): string => {
      sequence += 1;
      return `movement-${sequence}`;
    },
  });
  const billing =
    options.billingPort ??
    createInMemoryFinanceBillingPort({
      revenue: options.revenue ?? REVENUE,
      clientWork: options.clientWork ?? CLIENT_WORK,
      payment: options.payment ?? PAYMENT,
    });
  const payroll = createInMemoryFinancePayrollPort({
    cost: options.cost ?? COST,
    employeeEarning: options.employeeEarning ?? EMPLOYEE_EARNING,
  });
  const rates = createInMemoryFinanceRatePort([
    Object.freeze({
      tenantId: TENANT,
      clientId: "client-a",
      effectiveDate: "2025-01-01",
      rate: "900.00",
      id: "old",
    }),
    Object.freeze({
      tenantId: TENANT,
      clientId: "client-a",
      effectiveDate: "2026-01-01",
      rate: "1000.00",
      id: "current",
    }),
    Object.freeze({
      tenantId: TENANT,
      clientId: "client-a",
      effectiveDate: "2026-12-01",
      rate: "2000.00",
      id: "future",
    }),
    Object.freeze({
      tenantId: TENANT,
      clientId: "client-b",
      effectiveDate: "2026-01-01",
      rate: "600.00",
    }),
  ]);
  const views = createFinanceViews({
    billing,
    payroll,
    rates,
    ledger: createFinanceLedgerPort({
      ledger: ledgerService,
      transaction: ledgerStore.transaction,
      actor: LEDGER_ADMIN,
    }),
    clock: CLOCK,
    logger,
    ...(options.timeZone === undefined
      ? {}
      : { businessTimeZone: options.timeZone }),
    ...(options.cache === undefined ? {} : { cache: options.cache }),
  });
  const harness: Harness = {
    views,
    ledgerStore,
    ledgerService,
    logs,
  };
  await postLedger(harness, options.postings ?? DEFAULT_POSTINGS);
  return harness;
}

async function expectFinanceError(
  operation: Promise<unknown>,
): Promise<FinanceViewsError> {
  try {
    await operation;
  } catch (error) {
    expect(error).toBeInstanceOf(FinanceViewsError);
    return error as FinanceViewsError;
  }
  throw new Error("expected a FinanceViewsError");
}

const revenueQuery = (
  overrides: Partial<RevenueQuery> = {},
): RevenueQuery => ({
  period: PERIOD,
  ...overrides,
});

const marginQuery = (
  overrides: Partial<MarginQuery> = {},
): MarginQuery => ({
  period: PERIOD,
  ...overrides,
});

const creditQuery = (
  overrides: Partial<ClientCreditQueryInput> = {},
): ClientCreditQueryInput => ({
  period: PERIOD,
  ...overrides,
});

const debitQuery = (
  overrides: Partial<EmployeeDebitQuery> = {},
): EmployeeDebitQuery => ({
  period: PERIOD,
  ...overrides,
});

const paymentQuery = (
  overrides: Partial<PaymentStatusQuery> = {},
): PaymentStatusQuery => ({
  period: PERIOD,
  ...overrides,
});

const reconciliationQuery = (
  overrides: Partial<ReconciliationQuery> = {},
): ReconciliationQuery => ({
  period: PERIOD,
  ...overrides,
});

describe("finance revenue and cost", () => {
  test("revenue groups by period, client and project with exact decimals", async () => {
    const harness = await createHarness();
    const view = await harness.views.queries.revenue(
      AUDITOR,
      revenueQuery(),
    );

    expect(view.status).toBe("ok");
    expect(view.groupBy).toEqual(["period", "client", "project"]);
    expect(String(view.period.from)).toBe(WINDOW_START);
    expect(String(view.period.toExclusive)).toBe(WINDOW_END);
    expect(view.groups.map((group) => [group.period, group.clientId, group.projectId])).toEqual([
      ["2026-11", "client-a", "project-x"],
      ["2026-11", "client-a", "project-y"],
      ["2026-11", "client-b", "project-x"],
      ["2026-11", "client-b", "project-y"],
    ]);
    expect(money(view.groups[0]!.billed)).toBe("1000.00");
    expect(money(view.groups[0]!.earned)).toBe("950.00");
    expect(money(view.groups[1]!.billed)).toBe("250.25");
    expect(money(view.totals.billed)).toBe("1660.25");
    expect(money(view.totals.earned)).toBe("1555.10");
    expect(view.totals.lineCount).toBe(4);
  });

  test("revenue filters client and project and supports a single grouping dimension", async () => {
    const harness = await createHarness();
    const byClient = await harness.views.queries.revenue(
      AUDITOR,
      revenueQuery({ groupBy: ["client"] }),
    );
    expect(byClient.groups.map((group) => group.clientId)).toEqual([
      "client-a",
      "client-b",
    ]);
    expect(byClient.groups[0]!.period).toBeNull();
    expect(money(byClient.groups[0]!.billed)).toBe("1250.25");

    const filtered = await harness.views.queries.revenue(
      AUDITOR,
      revenueQuery({ clientId: "client-b", projectId: "project-y" }),
    );
    expect(filtered.totals.lineCount).toBe(1);
    expect(money(filtered.totals.billed)).toBe("10.00");
  });

  test("cost is base + bonus + fixed grouped by period and employee", async () => {
    const harness = await createHarness();
    const view = await harness.views.queries.cost(AUDITOR, {
      period: PERIOD,
    });

    expect(view.groupBy).toEqual(["period", "employee"]);
    expect(view.groups.map((group) => [group.period, group.employeeId])).toEqual([
      ["2026-11", "employee-1"],
      ["2026-11", "employee-2"],
    ]);
    expect(money(view.groups[0]!.amount)).toBe("975.00");
    expect(money(view.groups[1]!.amount)).toBe("220.50");
    expect(money(view.totals.amount)).toBe("1195.50");
    expect(view.totals.lineCount).toBe(4);
  });
});

describe("finance margin", () => {
  test("profit equals billed revenue minus payroll cost per task", async () => {
    const harness = await createHarness();
    const view = await harness.views.margin.calculateMargin(
      AUDITOR,
      marginQuery(),
    );

    expect(view.status).toBe("ok");
    expect(view.groups.map((group) => [group.clientId, group.projectId])).toEqual([
      ["client-a", "project-x"],
      ["client-a", "project-y"],
      ["client-b", "project-x"],
      ["client-b", "project-y"],
    ]);
    expect(money(view.groups[0]!.revenue)).toBe("1000.00");
    expect(money(view.groups[0]!.cost)).toBe("775.00");
    expect(money(view.groups[0]!.profit)).toBe("225.00");
    expect(money(view.groups[1]!.profit)).toBe("129.75");
    expect(money(view.groups[2]!.profit)).toBe("100.00");
    expect(money(view.groups[3]!.cost)).toBe("0.00");
    expect(money(view.groups[3]!.profit)).toBe("10.00");
    expect(money(view.totals.revenue)).toBe("1660.25");
    expect(money(view.totals.cost)).toBe("1195.50");
    expect(money(view.totals.profit)).toBe("464.75");
    expect(view.unmatchedTaskCount).toBe(1);
  });

  test("the margin query is exposed through FinanceQueryService too", async () => {
    const harness = await createHarness();
    const direct = await harness.views.margin.calculateMargin(
      AUDITOR,
      marginQuery(),
    );
    const composed = await harness.views.queries.margin(
      AUDITOR,
      marginQuery(),
    );
    expect(money(composed.totals.profit)).toBe(money(direct.totals.profit));
  });
});

describe("client credit and employee debit", () => {
  test("client credit preserves both dump columns as billed minus paid", async () => {
    const harness = await createHarness();
    const view = await harness.views.clientCredit.clientCredit(
      AUDITOR,
      creditQuery(),
    );

    expect(view.status).toBe("ok");
    expect(view.rows.map((row) => row.clientId)).toEqual([
      "client-a",
      "client-b",
    ]);
    expect(money(view.rows[0]!.billed)).toBe("616.67");
    expect(money(view.rows[0]!.paid)).toBe("0.00");
    expect(money(view.rows[0]!.credit)).toBe("616.67");
    expect(money(view.rows[1]!.billed)).toBe("500.00");
    expect(money(view.rows[1]!.paid)).toBe("400.00");
    expect(money(view.rows[1]!.credit)).toBe("100.00");
    expect(money(view.totals.billed)).toBe("1116.67");
    expect(money(view.totals.paid)).toBe("400.00");
    expect(money(view.totals.credit)).toBe("716.67");
    expect(view.rows).toHaveLength(2);
    expect(view.totals.unratedRowCount).toBe(1);
  });

  test("includeZero keeps paid and unrated clients with exact totals", async () => {
    const harness = await createHarness();
    const view = await harness.views.clientCredit.clientCredit(
      AUDITOR,
      creditQuery({ includeZero: true }),
    );

    expect(view.rows.map((row) => row.clientId)).toEqual([
      "client-a",
      "client-b",
      "client-c",
    ]);
    expect(money(view.rows[1]!.billed)).toBe("500.00");
    expect(money(view.rows[1]!.paid)).toBe("400.00");
    expect(money(view.rows[1]!.credit)).toBe("100.00");
    expect(money(view.rows[2]!.billed)).toBe("0.00");
    expect(money(view.totals.billed)).toBe("1116.67");
    expect(money(view.totals.paid)).toBe("400.00");
    expect(money(view.totals.credit)).toBe("716.67");
    expect(view.totals.rowCount).toBe(3);
    expect(view.totals.unratedRowCount).toBe(1);
  });

  test("minute-to-money conversion rounds once to the money scale", async () => {
    const harness = await createHarness({
      clientWork: Object.freeze([
        Object.freeze({
          tenantId: TENANT,
          billingDate: "2026-11-05T09:00:00.000Z",
          taskId: "task-round",
          clientId: "client-a",
          projectId: null,
          clientMinutes: 1n,
          billedClientMinutes: 0n,
          hasTimesheet: false,
          timesheetStatus: null,
          paidAmount: "0.00",
        }),
      ]),
    });
    const view = await harness.views.clientCredit.clientCredit(
      AUDITOR,
      creditQuery(),
    );
    expect(money(view.rows[0]!.billed)).toBe("16.67");
  });

  test("employee debit is earned minus paid and keeps zero-debit employees", async () => {
    const harness = await createHarness();
    const view = await harness.views.queries.employeeDebit(
      AUDITOR,
      debitQuery(),
    );

    expect(view.status).toBe("ok");
    expect(view.rows.map((row) => row.employeeId)).toEqual([
      "employee-1",
      "employee-2",
    ]);
    expect(money(view.rows[0]!.earned)).toBe("1050.50");
    expect(money(view.rows[0]!.paid)).toBe("300.00");
    expect(money(view.rows[0]!.debit)).toBe("750.50");
    expect(money(view.rows[1]!.debit)).toBe("0.00");
    expect(money(view.totals.earned)).toBe("1550.50");
    expect(money(view.totals.paid)).toBe("800.00");
    expect(money(view.totals.debit)).toBe("750.50");
  });
});

describe("payment status", () => {
  test("unpaid and paid-for-closure views filter the operational state", async () => {
    const harness = await createHarness();
    const unpaid = await harness.views.paymentStatus.listUnpaid(
      AUDITOR,
      paymentQuery(),
    );
    expect(unpaid.status).toBe("ok");
    expect(unpaid.redacted).toBe(false);
    expect(unpaid.rows.map((row) => row.rfcId)).toEqual(["rfc-1", "rfc-4"]);
    expect(money(unpaid.totals.billed)).toBe("1010.00");

    const paidForClosure = await harness.views.paymentStatus.listPaidForClosure(
      AUDITOR,
      paymentQuery(),
    );
    expect(paidForClosure.rows.map((row) => row.rfcId)).toEqual(["rfc-2"]);
    expect(paidForClosure.rows[0]!.rfcClosed).toBe(false);
  });

  test("by-status groups use the canonical settlement vocabulary with deterministic order", async () => {
    const harness = await createHarness();
    const view = await harness.views.paymentStatus.byStatus(
      AUDITOR,
      paymentQuery(),
    );
    expect(view.groups.map((group) => group.status)).toEqual([
      null,
      "Согласование",
      "Оплачен",
    ]);
    expect(view.groups.map((group) => group.rowCount)).toEqual([1, 1, 2]);
    expect(money(view.groups[0]!.billed)).toBe("10.00");
    expect(money(view.groups[1]!.billed)).toBe("1000.00");
    expect(money(view.groups[2]!.billed)).toBe("650.25");
    expect(money(view.groups[2]!.paid)).toBe("650.25");
    expect(view.totals.rowCount).toBe(4);
  });

  test("a canonical status filter excludes rows without a timesheet", async () => {
    const harness = await createHarness();
    const view = await harness.views.paymentStatus.byStatus(
      AUDITOR,
      paymentQuery({ statuses: ["Оплачен"] }),
    );
    expect(view.groups.map((group) => group.status)).toEqual(["Оплачен"]);
    expect(view.groups[0]!.rowCount).toBe(2);
    expect(view.totals.rowCount).toBe(2);
  });
});

describe("ledger reconciliation", () => {
  test("income and expense totals reconcile to posted movements with zero tolerance", async () => {
    const harness = await createHarness();
    const view = await harness.views.queries.reconcile(
      AUDITOR,
      reconciliationQuery(),
    );

    expect(view.reconciled).toBe(true);
    expect(money(view.tolerance)).toBe("0.00");
    expect(money(FINANCE_RECONCILIATION_TOLERANCE)).toBe("0.00");
    expect(money(view.income.viewTotal)).toBe("1660.25");
    expect(money(view.income.ledgerTotal)).toBe("1660.25");
    expect(money(view.income.difference)).toBe("0.00");
    expect(money(view.expense.viewTotal)).toBe("1195.50");
    expect(money(view.expense.ledgerTotal)).toBe("1195.50");
    expect(money(view.expense.difference)).toBe("0.00");
    expect(view.ledgerLineCount).toBe(2);
    expect(view.status).toBe("ok");
  });

  test("an income mismatch fails with a typed diagnostic and explicit difference", async () => {
    const postings = [
      { ...DEFAULT_POSTINGS[0]!, resources: { Выставлено: "1660.24", Заработано: "1555.10" } },
      DEFAULT_POSTINGS[1]!,
    ] as const;
    const harness = await createHarness({ postings });
    const error = await expectFinanceError(
      harness.views.queries.reconcile(AUDITOR, reconciliationQuery()),
    );
    expect(error.code).toBe("FINANCEVIEWS_RECONCILIATION_MISMATCH");
    expect(error.diagnostic?.stream).toBe("income");
    expect(money(error.diagnostic!.viewTotal)).toBe("1660.25");
    expect(money(error.diagnostic!.ledgerTotal)).toBe("1660.24");
    expect(money(error.diagnostic!.difference)).toBe("0.01");
    expect(money(error.diagnostic!.tolerance)).toBe("0.00");
  });

  test("an expense mismatch is reported on the expense stream", async () => {
    const postings = [
      DEFAULT_POSTINGS[0]!,
      { ...DEFAULT_POSTINGS[1]!, resources: { Сумма: "1195.49" } },
    ] as const;
    const harness = await createHarness({ postings });
    const error = await expectFinanceError(
      harness.views.queries.reconcile(AUDITOR, reconciliationQuery()),
    );
    expect(error.diagnostic?.stream).toBe("expense");
    expect(money(error.diagnostic!.difference)).toBe("0.01");
  });

  test("ledger read failures surface as a typed ledger error", async () => {
    const failing = createFinanceViewsFailingLedger();
    const error = await expectFinanceError(
      failing.views.queries.reconcile(AUDITOR, reconciliationQuery()),
    );
    expect(error.code).toBe("FINANCEVIEWS_LEDGER_READ_FAILED");
    expect(error.field).toBe("ledger");
  });
});

function createFinanceViewsFailingLedger(): Pick<Harness, "views"> {
  const views = createFinanceViews({
    billing: createInMemoryFinanceBillingPort({ revenue: REVENUE }),
    payroll: createInMemoryFinancePayrollPort({
      cost: COST,
      employeeEarning: EMPLOYEE_EARNING,
    }),
    rates: createInMemoryFinanceRatePort([]),
    ledger: {
      readTurnovers: async () => {
        throw new Error("ledger unavailable");
      },
    },
    clock: CLOCK,
  });
  return { views };
}

describe("authorization", () => {
  test("finance and management roles see full detail through payroll:read/rate:read", async () => {
    const harness = await createHarness();
    const viewM = await harness.views.queries.revenue(MANAGER, revenueQuery());
    expect(viewM.status).toBe("ok");
    const viewR = await harness.views.queries.revenue(RATE_ONLY, revenueQuery());
    expect(viewR.status).toBe("ok");
    const margin = await harness.views.queries.margin(MANAGER, marginQuery());
    expect(margin.status).toBe("ok");
  });

  test("managers see operational payment status with redacted payroll detail", async () => {
    const harness = await createHarness();
    const managerView = await harness.views.paymentStatus.listUnpaid(
      MANAGER,
      paymentQuery(),
    );
    expect(managerView.redacted).toBe(true);
    const payrollRow = managerView.rows.find((row) => row.rfcId === "rfc-1");
    expect(payrollRow?.employeeId).toBeNull();
    expect(payrollRow?.payrollStatus).toBeNull();
    expect(payrollRow?.payrollAmount).toBeNull();
    expect(money(payrollRow!.billed)).toBe("1000.00");

    const financeView = await harness.views.paymentStatus.listUnpaid(
      AUDITOR,
      paymentQuery(),
    );
    expect(financeView.redacted).toBe(false);
    const financeRow = financeView.rows.find((row) => row.rfcId === "rfc-1");
    expect(financeRow?.employeeId).toBe("employee-1");
    expect(financeRow?.payrollStatus).toBe("Согласован");
    expect(money(financeRow!.payrollAmount!)).toBe("775.00");
  });

  test("managers keep aggregate access but not payroll detail", async () => {
    const harness = await createHarness();
    const credit = await harness.views.clientCredit.clientCredit(
      MANAGER,
      creditQuery(),
    );
    expect(credit.status).toBe("ok");
    await expectFinanceError(harness.views.queries.cost(MANAGER, { period: PERIOD }));
    await expectFinanceError(
      harness.views.queries.employeeDebit(MANAGER, debitQuery()),
    );
  });

  test("clients never see finance data across every query surface", async () => {
    const harness = await createHarness();
    const operations = [
      harness.views.queries.revenue(CLIENT, revenueQuery()),
      harness.views.queries.cost(CLIENT, { period: PERIOD }),
      harness.views.queries.margin(CLIENT, marginQuery()),
      harness.views.clientCredit.clientCredit(CLIENT, creditQuery()),
      harness.views.queries.employeeDebit(CLIENT, debitQuery()),
      harness.views.paymentStatus.listUnpaid(CLIENT, paymentQuery()),
      harness.views.paymentStatus.listPaidForClosure(CLIENT, paymentQuery()),
      harness.views.paymentStatus.byStatus(CLIENT, paymentQuery()),
      harness.views.queries.reconcile(CLIENT, reconciliationQuery()),
    ];
    for (const operation of operations) {
      const error = await expectFinanceError(operation);
      expect(error.code).toBe("FINANCEVIEWS_POLICY_VIOLATION");
      expect(error.field).toBe("actor.kind");
    }
  });

  test("non-canonical permissions are rejected before any disclosure", async () => {
    const harness = await createHarness();
    const error = await expectFinanceError(
      harness.views.queries.revenue(NON_CANONICAL, revenueQuery()),
    );
    expect(error.code).toBe("FINANCEVIEWS_POLICY_VIOLATION");
    expect(error.field).toBe("actor.permissions");
    expect(error.cause).toBe("non-canonical-permission");
  });

  test("viewers without finance permissions are denied", async () => {
    const harness = await createHarness();
    await expectFinanceError(
      harness.views.queries.revenue(VIEWER, revenueQuery()),
    );
    await expectFinanceError(
      harness.views.paymentStatus.listUnpaid(VIEWER, paymentQuery()),
    );
  });

  test("rate-only actors cannot read payroll detail or reconcile the ledger", async () => {
    const harness = await createHarness();
    await expectFinanceError(
      harness.views.queries.cost(RATE_ONLY, { period: PERIOD }),
    );
    await expectFinanceError(
      harness.views.queries.reconcile(RATE_ONLY, reconciliationQuery()),
    );
  });
});

describe("period boundaries and business timezone", () => {
  test("Moscow boundaries include the first instant and exclude the next day", async () => {
    const harness = await createHarness({
      revenue: Object.freeze([
        boundaryRow("2026-10-31T20:59:59.999Z"),
        boundaryRow("2026-10-31T21:00:00.000Z"),
        boundaryRow("2026-11-30T20:59:59.999Z"),
        boundaryRow("2026-11-30T21:00:00.000Z"),
      ]),
    });
    const window = harness.views.resolvePeriod(PERIOD);
    expect(String(window.from)).toBe(WINDOW_START);
    expect(String(window.toExclusive)).toBe(WINDOW_END);
    expect(window.businessTimeZone).toBe(FINANCE_DEFAULT_BUSINESS_TIME_ZONE);

    const view = await harness.views.queries.revenue(AUDITOR, revenueQuery());
    expect(view.totals.lineCount).toBe(2);
    expect(money(view.totals.billed)).toBe("200.00");
    expect(view.groups.map((group) => group.period)).toEqual(["2026-11"]);
  });

  test("a plus-five business timezone resolves its own boundaries", async () => {
    const harness = await createHarness({
      timeZone: "Asia/Yekaterinburg",
      revenue: Object.freeze([
        boundaryRow("2026-10-31T18:59:59.999Z"),
        boundaryRow("2026-10-31T19:00:00.000Z"),
      ]),
    });
    const window = harness.views.resolvePeriod(PERIOD);
    expect(window.businessTimeZone).toBe("Asia/Yekaterinburg");
    expect(String(window.from)).toBe("2026-10-31T19:00:00.000Z");
    expect(String(window.toExclusive)).toBe("2026-11-30T19:00:00.000Z");
    const view = await harness.views.queries.revenue(AUDITOR, revenueQuery());
    expect(view.totals.lineCount).toBe(1);
    expect(money(view.totals.billed)).toBe("100.00");
  });

  test("a period whose only row falls outside its billing dates is explicit no-data", async () => {
    const harness = await createHarness({
      revenue: Object.freeze([boundaryRow("2026-12-05T00:00:00.000Z")]),
    });
    const view = await harness.views.queries.revenue(AUDITOR, revenueQuery());
    expect(view.status).toBe("no-data");
    expect(view.groups).toEqual([]);
    expect(money(view.totals.billed)).toBe("0.00");
    expect(view.totals.lineCount).toBe(0);
  });
});

function boundaryRow(billingDate: string): FinanceRevenueRowInput {
  return Object.freeze({
    tenantId: TENANT,
    billingDate: toUtcTimestamp(billingDate),
    periodEnd: toUtcTimestamp(billingDate),
    clientId: "client-a",
    projectId: "project-x",
    taskId: `task-${billingDate}`,
    billed: "100.00",
    earned: "100.00",
  });
}

describe("determinism, no-data, cache and diagnostics", () => {
  test("row order does not change grouped output", async () => {
    const shuffledRevenue = Object.freeze([...REVENUE].reverse());
    const shuffledCost = Object.freeze([...COST].reverse());
    const first = await createHarness();
    const second = await createHarness({
      revenue: shuffledRevenue,
      cost: shuffledCost,
    });
    const viewA = await first.views.queries.margin(AUDITOR, marginQuery());
    const viewB = await second.views.queries.margin(AUDITOR, marginQuery());
    const signature = (view: typeof viewA): string =>
      view.groups
        .map(
          (group) =>
            `${group.period}:${group.clientId}:${group.projectId}:${money(
              group.profit,
            )}`,
        )
        .join("|");
    expect(signature(viewA)).toBe(signature(viewB));

    const repeat = await second.views.queries.margin(AUDITOR, marginQuery());
    expect(signature(repeat)).toBe(signature(viewA));
  });

  test("every empty source returns an explicit no-data result", async () => {
    const empty = await createHarness({
      revenue: [],
      cost: [],
      clientWork: [],
      employeeEarning: [],
      payment: [],
      postings: [],
    });
    expect((await empty.views.queries.revenue(AUDITOR, revenueQuery())).status).toBe(
      "no-data",
    );
    expect((await empty.views.queries.cost(AUDITOR, { period: PERIOD })).status).toBe(
      "no-data",
    );
    expect((await empty.views.queries.margin(AUDITOR, marginQuery())).status).toBe(
      "no-data",
    );
    expect(
      (await empty.views.clientCredit.clientCredit(AUDITOR, creditQuery())).status,
    ).toBe("no-data");
    expect(
      (await empty.views.queries.employeeDebit(AUDITOR, debitQuery())).status,
    ).toBe("no-data");
    expect(
      (await empty.views.paymentStatus.byStatus(AUDITOR, paymentQuery())).status,
    ).toBe("no-data");
    const reconciliation = await empty.views.queries.reconcile(
      AUDITOR,
      reconciliationQuery(),
    );
    expect(reconciliation.status).toBe("no-data");
    expect(reconciliation.reconciled).toBe(true);
    expect(money(reconciliation.income.difference)).toBe("0.00");
  });

  test("the optional cache avoids duplicate reads and never crosses tenants", async () => {
    const cache = createInMemoryFinanceQueryCache();
    let revenueLoads = 0;
    const billing = createInMemoryFinanceBillingPort({
      revenue: REVENUE,
      clientWork: CLIENT_WORK,
      payment: PAYMENT,
    });
    const countingPort: FinanceBillingPort = {
      listRevenueRows: async (query) => {
        revenueLoads += 1;
        return billing.listRevenueRows(query);
      },
      listClientWorkRows: async (query) => billing.listClientWorkRows(query),
      listPaymentRows: async (query) => billing.listPaymentRows(query),
    };
    const harness = await createHarness({
      billingPort: countingPort,
      cache,
    });
    await harness.views.queries.revenue(AUDITOR, revenueQuery());
    await harness.views.queries.revenue(
      AUDITOR,
      revenueQuery({ groupBy: ["client"] }),
    );
    expect(revenueLoads).toBe(1);
    expect(cache.size).toBe(1);

    const otherTenant: FinanceActor = Object.freeze({
      ...AUDITOR,
      id: "actor-other",
      employerId: "tenant-2",
    });
    const other = await harness.views.queries.revenue(
      otherTenant,
      revenueQuery(),
    );
    expect(other.status).toBe("no-data");
    expect(revenueLoads).toBe(2);
  });

  test("malformed periods, dimensions, statuses and decimals are typed input errors", async () => {
    const harness = await createHarness();
    await expectFinanceError(
      harness.views.queries.revenue(AUDITOR, {
        period: { from: "2026-11-30", to: "2026-11-01" },
      }),
    );
    await expectFinanceError(
      harness.views.queries.revenue(AUDITOR, {
        period: { from: "2026-02-30", to: "2026-03-01" },
      }),
    );
    await expectFinanceError(
      harness.views.queries.revenue(AUDITOR, {
        period: PERIOD,
        groupBy: ["status" as never],
      }),
    );
    await expectFinanceError(
      harness.views.paymentStatus.byStatus(AUDITOR, {
        period: PERIOD,
        statuses: ["Оплачено" as never],
      }),
    );
    expect(() =>
      createInMemoryFinanceBillingPort({
        revenue: [
          {
            ...REVENUE[0]!,
            billed: "10.001",
          },
        ],
      }),
    ).not.toThrow();
    expect(() =>
      createInMemoryFinanceBillingPort({
        revenue: [
          {
            ...REVENUE[0]!,
            billed: "-1.00",
          },
        ],
      }),
    ).toThrow(FinanceViewsError);
    expect(() =>
      createFinanceViews({
        billing: createInMemoryFinanceBillingPort({ revenue: REVENUE }),
        payroll: createInMemoryFinancePayrollPort({ cost: COST }),
        rates: createInMemoryFinanceRatePort([]),
        ledger: {
          readTurnovers: async () => [],
        },
        businessTimeZone: "Not/AZone",
      }),
    ).toThrow(FinanceViewsError);
  });
});

describe("semantic markers and log hygiene", () => {
  test("required markers are emitted and logs never contain amounts or identities", async () => {
    const harness = await createHarness();
    await harness.views.queries.revenue(AUDITOR, revenueQuery());
    await harness.views.queries.margin(AUDITOR, marginQuery());
    await harness.views.clientCredit.clientCredit(AUDITOR, creditQuery());
    await harness.views.queries.employeeDebit(AUDITOR, debitQuery());
    await harness.views.paymentStatus.listUnpaid(AUDITOR, paymentQuery());
    await harness.views.queries.reconcile(AUDITOR, reconciliationQuery());

    expect(harness.logs).toContain(FINANCE_LOG_MARKERS.margin);
    expect(harness.logs).toContain(FINANCE_LOG_MARKERS.filterStatus);
    expect(FINANCE_LOG_MARKERS.margin).toBe(
      "[FinanceViews][ProfitMarginQuery][BLOCK_CALCULATE_MARGIN]",
    );
    expect(FINANCE_LOG_MARKERS.filterStatus).toBe(
      "[FinanceViews][PaymentStatusService][BLOCK_FILTER_STATUS]",
    );
    for (const line of harness.logs) {
      expect(line).toMatch(/^\[FinanceViews\]\[[A-Za-z]+\]\[BLOCK_[A-Z_]+\]$/);
      expect(line).not.toContain("client-");
      expect(line).not.toContain("employee-");
      expect(line).not.toMatch(/\d/);
    }
  });
});

describe("typed error surface", () => {
  test("error codes are stable and finite", async () => {
    const harness = await createHarness();
    const policy = await expectFinanceError(
      harness.views.queries.revenue(CLIENT, revenueQuery()),
    );
    expect(policy.name).toBe("FinanceViewsError");
    expect(policy.code).toBe("FINANCEVIEWS_POLICY_VIOLATION");
    const emptyPeriod = await harness.views.queries.reconcile(AUDITOR, {
      period: { from: "2026-12-01", to: "2026-12-31" },
    });
    expect(emptyPeriod.status).toBe("no-data");
    expect(emptyPeriod.reconciled).toBe(true);
    expect(money(emptyPeriod.tolerance)).toBe("0.00");
    const invalid = await expectFinanceError(
      harness.views.queries.reconcile(AUDITOR, {
        period: { from: "2026-12-31", to: "2026-12-01" },
      }),
    );
    expect(invalid.code).toBe("FINANCEVIEWS_INVALID_INPUT");
  });

  test("parseDecimal rejects JavaScript numbers at the port boundary", () => {
    expect(() => parseDecimal(1 as never)).toThrow();
  });
});
