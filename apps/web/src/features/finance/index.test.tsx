import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { JSDOM } from "jsdom";
import { act } from "react";
import { QueryClient } from "@tanstack/react-query";
import type { ActorDto, IdentityPermission, IdentityRole } from "@sup/web/shell";
import {
  FINANCE_AUDIT_MARKERS,
  FINANCE_ERROR_CODES,
  FinanceWorkspace,
  createFinanceApi,
  formatCount,
  formatMoney,
  formatReportCell,
  parseReconciliationMismatch,
  reportAvailabilityLabel,
  resolveFinanceAccess,
  resolveFinancePeriod,
  resolveReconciliationPanel,
  type ClientCreditRequest,
  type ClientCreditView,
  type CostView,
  type FinanceApi,
  type FinanceAuditEvent,
  type FinanceCostRequest,
  type FinanceMarginRequest,
  type FinancePeriod,
  type FinancePeriodWindow,
  type FinanceReconciliationDiagnostic,
  type FinanceRevenueRequest,
  type FinanceSection,
  type FinanceTransportRequest,
  type MarginView,
  type PaymentStatusByStatusView,
  type PaymentStatusRequest,
  type ReconciliationView,
  type ReportDefinitionSummary,
  type ReportQueryDeferred,
  type ReportQueryRequest,
  type ReportQueryResult,
  type ReportQuerySuccess,
  type RevenueView,
} from "./index";

let dom: JSDOM;
let render: typeof import("@testing-library/react").render;
let cleanup: typeof import("@testing-library/react").cleanup;
let screen: typeof import("@testing-library/react").screen;
let within: typeof import("@testing-library/react").within;
let waitFor: typeof import("@testing-library/react").waitFor;
let userEvent: typeof import("@testing-library/user-event").default;

const originalGlobalDescriptors = new Map<string, PropertyDescriptor | undefined>();
const queryClients: QueryClient[] = [];

function installGlobal(name: string, value: unknown): void {
  originalGlobalDescriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

let ownsDom = false;

async function setupDom(): Promise<void> {
  const existing = (globalThis as { window?: Window }).window;
  if (existing && existing.document) {
    dom = existing as unknown as JSDOM;
    ownsDom = false;
  } else {
    dom = new JSDOM("<!doctype html><html lang='ru'><body></body></html>", {
      url: "http://localhost/",
      pretendToBeVisual: true,
    });
    ownsDom = true;
  }
  installGlobal("window", dom.window);
  installGlobal("document", dom.window.document);
  installGlobal("navigator", dom.window.navigator);
  installGlobal("HTMLElement", dom.window.HTMLElement);
  installGlobal("HTMLButtonElement", dom.window.HTMLButtonElement);
  installGlobal("HTMLSelectElement", dom.window.HTMLSelectElement);
  installGlobal("HTMLInputElement", dom.window.HTMLInputElement);
  installGlobal("Node", dom.window.Node);
  installGlobal("Event", dom.window.Event);
  installGlobal("KeyboardEvent", dom.window.KeyboardEvent);
  installGlobal("MouseEvent", dom.window.MouseEvent);
  installGlobal("MutationObserver", dom.window.MutationObserver);
  installGlobal("getComputedStyle", dom.window.getComputedStyle.bind(dom.window));
  installGlobal("requestAnimationFrame", dom.window.requestAnimationFrame.bind(dom.window));
  installGlobal("cancelAnimationFrame", dom.window.cancelAnimationFrame.bind(dom.window));
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

  const testingLibrary = await import("@testing-library/react");
  render = testingLibrary.render;
  cleanup = testingLibrary.cleanup;
  screen = testingLibrary.screen;
  within = testingLibrary.within;
  waitFor = testingLibrary.waitFor;
  userEvent = (await import("@testing-library/user-event")).default;
}

await setupDom();

beforeEach(() => {
  dom.window.document.body.innerHTML = "";
});

afterEach(async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  cleanup();
  for (const client of queryClients.splice(0)) client.clear();
});

afterAll(() => {
  if (ownsDom) dom.window.close();
  for (const [name, descriptor] of originalGlobalDescriptors) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const TODAY = "2026-03-15";
const MARCH: FinancePeriod = { from: "2026-03-01", to: "2026-03-31" };
const FEBRUARY: FinancePeriod = { from: "2026-02-01", to: "2026-02-28" };
const NBSP = "\u00A0";

function grouped(integer: string, separator: string): string {
  return integer.replace(/\B(?=(\d{3})+(?!\d))/gu, separator);
}

/** Exact API-facing formatting: thousands use a non-breaking space. */
function money(integer: string, fraction: string): string {
  return `${grouped(integer, NBSP)},${fraction}`;
}

/** Testing Library normalizes NBSP to an ASCII space before matching DOM text. */
function shown(integer: string, fraction: string): string {
  return `${grouped(integer, " ")},${fraction}`;
}

function makeActor(
  roles: readonly IdentityRole[],
  permissions: readonly IdentityPermission[],
  kind: ActorDto["kind"] = "internal",
): ActorDto {
  return {
    id: `actor-${kind}-${roles[0] ?? "none"}`,
    kind,
    employerId: "employer-test",
    roles,
    permissions,
    projectAssignments: [],
  };
}

const FINANCE_MANAGER = makeActor(["manager"], ["task:read", "payroll:read", "rate:read"]);
const BILLING_MANAGER = makeActor(["manager"], ["task:read", "rate:read"]);
const NO_FINANCE = makeActor(["executor"], ["task:read"]);
const CLIENT_ACTOR = makeActor(["client_member"], ["task:read", "project:read"], "client");

function windowFor(period: FinancePeriod): FinancePeriodWindow {
  return {
    fromDate: period.from,
    toDate: period.to,
    from: `${period.from}T00:00:00.000Z`,
    toExclusive: `${period.to}T21:00:00.000Z`,
    businessTimeZone: "Europe/Moscow",
  };
}

function revenueView(period: FinancePeriod, billed: string, earned: string, lineCount = 12): RevenueView {
  return {
    status: "ok",
    period: windowFor(period),
    generatedAt: "2026-03-15T09:00:00.000Z",
    groupBy: ["client"],
    groups: [
      { period: null, clientId: "client-1", projectId: null, billed, earned, lineCount },
    ],
    totals: { billed, earned, lineCount },
  };
}

function costView(period: FinancePeriod, amount: string, lineCount = 12): CostView {
  return {
    status: "ok",
    period: windowFor(period),
    generatedAt: "2026-03-15T09:00:00.000Z",
    groupBy: ["period"],
    groups: [{ period: "2026-03", employeeId: null, projectId: null, amount, lineCount }],
    totals: { amount, lineCount },
  };
}

function marginView(period: FinancePeriod, profit: string, unmatchedTaskCount = 0): MarginView {
  return {
    status: "ok",
    period: windowFor(period),
    generatedAt: "2026-03-15T09:00:00.000Z",
    groupBy: ["period"],
    groups: [
      {
        period: "2026-03",
        clientId: null,
        projectId: null,
        revenue: "1234567.89",
        cost: "987654.32",
        profit,
        lineCount: 12,
      },
    ],
    totals: { revenue: "1234567.89", cost: "987654.32", profit, lineCount: 12 },
    unmatchedTaskCount,
  };
}

function creditView(period: FinancePeriod): ClientCreditView {
  return {
    status: "ok",
    period: windowFor(period),
    generatedAt: "2026-03-15T09:00:00.000Z",
    rows: [
      { clientId: "client-1", billed: "500000.00", paid: "200000.50", credit: "299999.50", rowCount: 12, unratedRowCount: 1 },
    ],
    totals: { billed: "500000.00", paid: "200000.50", credit: "299999.50", rowCount: 12, unratedRowCount: 1 },
  };
}

function paymentView(period: FinancePeriod, redacted = false): PaymentStatusByStatusView {
  return {
    status: "ok",
    period: windowFor(period),
    generatedAt: "2026-03-15T09:00:00.000Z",
    redacted,
    groups: [
      { status: "НеОплачен", rowCount: 3, billed: "150000.25", paid: "0.00" },
      { status: null, rowCount: 1, billed: "1000.00", paid: "1000.00" },
    ],
    totals: { rowCount: 4, billed: "151000.25", paid: "1000.00" },
  };
}

function payrollView(period: FinancePeriod): CostView {
  return {
    status: "ok",
    period: windowFor(period),
    generatedAt: "2026-03-15T09:00:00.000Z",
    groupBy: ["period", "employee"],
    groups: [
      { period: "2026-03", employeeId: "emp-1", projectId: null, amount: "120000.00", lineCount: 5 },
      { period: "2026-03", employeeId: "emp-2", projectId: null, amount: "80000.50", lineCount: 3 },
    ],
    totals: { amount: "200000.50", lineCount: 8 },
  };
}

function reconcileView(period: FinancePeriod, ledgerLineCount = 42): ReconciliationView {
  return {
    status: "ok",
    period: windowFor(period),
    generatedAt: "2026-03-15T09:00:00.000Z",
    income: {
      stream: "income",
      viewTotal: "1234567.89",
      ledgerTotal: "1234567.89",
      difference: "0.00",
    },
    expense: {
      stream: "expense",
      viewTotal: "987654.32",
      ledgerTotal: "987654.32",
      difference: "0.00",
    },
    tolerance: "0.00",
    reconciled: true,
    ledgerLineCount,
  };
}

function reconciliationMismatchError(
  diagnostic: FinanceReconciliationDiagnostic = {
    stream: "income",
    viewTotal: "1234567.89",
    ledgerTotal: "1234567.88",
    difference: "0.01",
    tolerance: "0.00",
  },
): Record<string, unknown> {
  return {
    status: 409,
    code: "DOMAINHTTP_VERSION_CONFLICT",
    field: diagnostic.stream,
    details: [
      { field: "viewTotal", message: diagnostic.viewTotal },
      { field: "ledgerTotal", message: diagnostic.ledgerTotal },
      { field: "difference", message: diagnostic.difference },
      { field: "tolerance", message: diagnostic.tolerance },
    ],
  };
}

const REPORT_CATALOGUE: readonly ReportDefinitionSummary[] = Object.freeze([
  {
    id: "client-credit",
    sourceName: "КредитПоКлиентам",
    title: "Кредит по клиентам",
    availability: "ported",
    columnCount: 3,
    groupingCount: 1,
    hasTotals: true,
    capabilities: { chart: false, pivot: true, gantt: false, csv: true, savedFilters: false },
  },
  {
    id: "rfc-register",
    sourceName: "RFC",
    title: "RFC",
    availability: "structured-deferral",
    columnCount: 11,
    groupingCount: 2,
    hasTotals: true,
    capabilities: { chart: false, pivot: true, gantt: false, csv: false, savedFilters: false },
  },
  {
    id: "unpaid-rfcs",
    sourceName: "НеоплаченныеRFC",
    title: "Неоплаченные RFC",
    availability: "ported",
    columnCount: 2,
    groupingCount: 1,
    hasTotals: false,
    capabilities: { chart: false, pivot: false, gantt: false, csv: true, savedFilters: false },
  },
]);

const PORTED_COLUMNS = [
  { id: "client", title: "Клиент", type: "string" as const, decimals: null, alignment: "left" as const, total: "none" as const },
  {
    id: "billedWithoutTimesheet",
    title: "Выставлено (без ЛУВРа)",
    type: "decimal" as const,
    decimals: 2,
    alignment: "right" as const,
    total: "sum" as const,
  },
  {
    id: "billedWithTimesheet",
    title: "Выставлено (В ЛУВРе но не оплачено)",
    type: "decimal" as const,
    decimals: 2,
    alignment: "right" as const,
    total: "sum" as const,
  },
];

function portedReport(period: FinancePeriod): ReportQuerySuccess {
  return {
    status: "ok",
    availability: "ported",
    reportId: "client-credit",
    title: "Кредит по клиентам",
    sourcePath: "Reports/КредитПоКлиентам/Templates/ОсновнаяСхемаКомпоновкиДанных/Ext/Template.xml",
    period: {
      fromDate: period.from,
      toDate: period.to,
      from: `${period.from}T00:00:00.000Z`,
      toExclusive: `${period.to}T21:00:00.000Z`,
      businessTimeZone: "Europe/Moscow",
      calendarDayCount: 31,
      workingDayCount: 21,
      shortenedDayCount: 0,
      nonWorkingDayCount: 10,
    },
    columns: PORTED_COLUMNS,
    groupings: ["client"],
    pivot: null,
    rows: [
      {
        key: ["Ромашка"],
        values: { client: "Ромашка", billedWithoutTimesheet: "1500.00", billedWithTimesheet: "250.50" },
      },
      {
        key: ["Василёк"],
        values: { client: "Василёк", billedWithoutTimesheet: "0.00", billedWithTimesheet: "99.90" },
      },
    ],
    totals: { billedWithoutTimesheet: "1500.00", billedWithTimesheet: "350.40" },
    page: { offset: 0, limit: 100, totalRows: 2, hasMore: false },
    integrity: { unratedRowCount: 1 },
    exportDescriptor: null,
    generatedAt: "2026-03-15T09:00:00.000Z",
  };
}

function emptyPortedReport(period: FinancePeriod): ReportQuerySuccess {
  return {
    ...portedReport(period),
    reportId: "unpaid-rfcs",
    title: "Неоплаченные RFC",
    columns: [
      { id: "number", title: "Номер", type: "string", decimals: null, alignment: "left", total: "none" },
    ],
    rows: [],
    totals: {},
    page: { offset: 0, limit: 100, totalRows: 0, hasMore: false },
    groupings: ["client"],
  };
}

function deferredReport(period: FinancePeriod): ReportQueryDeferred {
  return {
    status: "structured-deferral",
    availability: "structured-deferral",
    reportId: "rfc-register",
    title: "RFC",
    sourcePath: "Reports/RFC/Templates/ОсновнаяСхемаКомпоновкиДанных/Ext/Template.xml",
    purpose: "Flat RFC register with the dump's subproject hierarchy grouping.",
    reason:
      "The schema selects 50 task/RFC fields with a hierarchical ПодПроект grouping; the task read model does not yet expose the subproject hierarchy.",
    blockedBy: [
      "task read model: subproject hierarchy and plan/fact time split",
      "RFC read model: 50 selected attributes",
    ],
    columns: PORTED_COLUMNS,
    parameters: [],
    totals: ["clientHours"],
    rolePolicy: {
      internalRoles: ["manager"],
      requiredPermissions: ["task:read"],
      clients: "denied",
      dumpRoles: ["Менеджер"],
      fullRightsOnly: false,
      ownEmployeeScope: false,
    },
    generatedAt: "2026-03-15T09:00:00.000Z",
    period,
  } as unknown as ReportQueryDeferred;
}

function runResult(request: ReportQueryRequest): ReportQueryResult {
  const period = request.period ?? MARCH;
  if (request.reportId === "rfc-register") return deferredReport(period);
  if (request.reportId === "unpaid-rfcs") return emptyPortedReport(period);
  return portedReport(period);
}

// ---------------------------------------------------------------------------
// Fake API
// ---------------------------------------------------------------------------

interface ApiCalls {
  readonly revenue: FinanceRevenueRequest[];
  readonly cost: FinanceCostRequest[];
  readonly margin: FinanceMarginRequest[];
  readonly credit: ClientCreditRequest[];
  readonly payment: PaymentStatusRequest[];
  readonly payroll: FinancePeriod[];
  readonly reconcile: FinancePeriod[];
  reports: number;
  readonly run: ReportQueryRequest[];
}

interface FinanceApiHarness {
  readonly api: FinanceApi;
  readonly calls: ApiCalls;
}

function isFebruary(period: FinancePeriod): boolean {
  return period.from === FEBRUARY.from;
}

function makeApi(overrides: Partial<FinanceApi> = {}): FinanceApiHarness {
  const calls: ApiCalls = {
    revenue: [],
    cost: [],
    margin: [],
    credit: [],
    payment: [],
    payroll: [],
    reconcile: [],
    reports: 0,
    run: [],
  };
  const defaults: FinanceApi = {
    financeRevenue: async (request) =>
      isFebruary(request)
        ? revenueView(request, "222222.22", "200000.00", 4)
        : revenueView(request, "1234567.89", "1000000.05", 42),
    financeCost: async (request) =>
      isFebruary(request) ? costView(request, "111111.11", 4) : costView(request, "987654.32", 42),
    financeMargin: async (request) =>
      isFebruary(request) ? marginView(request, "111111.11") : marginView(request, "246913.57"),
    clientCredit: async (request) => creditView(request),
    paymentStatus: async (request) => paymentView(request),
    reconcile: async (period) => reconcileView(period),
    payrollCost: async (period) => payrollView(period),
    listReports: async () => REPORT_CATALOGUE,
    runReport: async (request) => runResult(request),
  };
  const impl: FinanceApi = { ...defaults, ...overrides };
  const api: FinanceApi = {
    financeRevenue: async (request) => {
      calls.revenue.push(request);
      return impl.financeRevenue(request);
    },
    financeCost: async (request) => {
      calls.cost.push(request);
      return impl.financeCost(request);
    },
    financeMargin: async (request) => {
      calls.margin.push(request);
      return impl.financeMargin(request);
    },
    clientCredit: async (request) => {
      calls.credit.push(request);
      return impl.clientCredit(request);
    },
    paymentStatus: async (request) => {
      calls.payment.push(request);
      return impl.paymentStatus(request);
    },
    reconcile: async (period) => {
      calls.reconcile.push(period);
      return impl.reconcile(period);
    },
    payrollCost: async (period) => {
      calls.payroll.push(period);
      return impl.payrollCost(period);
    },
    listReports: async () => {
      calls.reports += 1;
      return impl.listReports();
    },
    runReport: async (request) => {
      calls.run.push(request);
      return impl.runReport(request);
    },
  };
  return { api, calls };
}

interface RenderOptions {
  readonly harness?: FinanceApiHarness;
  readonly actor?: ActorDto | null;
  readonly section?: FinanceSection;
  readonly today?: string;
  readonly onAudit?: (event: FinanceAuditEvent) => void;
}

function renderFinance(options: RenderOptions = {}) {
  const harness = options.harness ?? makeApi();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0, refetchOnWindowFocus: false } },
  });
  queryClients.push(client);
  const view = render(
    <FinanceWorkspace
      actor={options.actor === undefined ? FINANCE_MANAGER : options.actor}
      api={harness.api}
      queryClient={client}
      initialSection={options.section}
      today={options.today ?? TODAY}
      onAudit={options.onAudit}
    />,
  );
  return { ...view, harness, client };
}

// ---------------------------------------------------------------------------
// Exact money
// ---------------------------------------------------------------------------

describe("M-070 exact decimal formatting", () => {
  test("formatMoney groups thousands, keeps the API scale and never rounds", () => {
    expect(formatMoney("1234567.89")).toBe(money("1234567", "89"));
    expect(formatMoney("1000.5")).toBe(money("1000", "5"));
    expect(formatMoney("0.10")).toBe("0,10");
    expect(formatMoney("0.00")).toBe("0,00");
    expect(formatMoney("-1234.50")).toBe(`-${money("1234", "50")}`);
    expect(formatMoney("9007199254740993.01")).toBe(`${money("9007199254740993", "01")}`);
    expect(formatMoney("12")).toBe("12");
    expect(formatMoney("1e3")).toBe("—");
    expect(formatMoney(null)).toBe("—");
    expect(formatMoney(undefined)).toBe("—");
  });

  test("formatCount groups integers and formatReportCell honours the column type", () => {
    expect(formatCount(1234567)).toBe(grouped("1234567", NBSP));
    expect(formatCount(0)).toBe("0");
    expect(formatCount(Number.NaN)).toBe("—");

    const decimalColumn = PORTED_COLUMNS[1]!;
    expect(formatReportCell(decimalColumn, "1500.00")).toBe(money("1500", "00"));
    expect(formatReportCell({ ...decimalColumn, type: "date", id: "d" }, "2026-03-31")).toBe("31.03.2026");
    expect(formatReportCell({ ...decimalColumn, type: "boolean", id: "b" }, "true")).toBe("Да");
    expect(formatReportCell({ ...decimalColumn, type: "integer", id: "i" }, "1234")).toBe(grouped("1234", NBSP));
    expect(formatReportCell(decimalColumn, null)).toBe("—");
    expect(reportAvailabilityLabel("ported")).toBe("Перенесён");
    expect(reportAvailabilityLabel("structured-deferral")).toBe("Не перенесён");
  });

  test("period presets resolve to inclusive business dates", () => {
    expect(resolveFinancePeriod("current-month", TODAY)).toEqual(MARCH);
    expect(resolveFinancePeriod("previous-month", TODAY)).toEqual(FEBRUARY);
    expect(resolveFinancePeriod("current-quarter", TODAY)).toEqual({ from: "2026-01-01", to: "2026-03-31" });
    expect(resolveFinancePeriod("previous-quarter", TODAY)).toEqual({ from: "2025-10-01", to: "2025-12-31" });
    expect(resolveFinancePeriod("previous-quarter", "2026-01-10")).toEqual({
      from: "2025-10-01",
      to: "2025-12-31",
    });
    expect(resolveFinancePeriod("previous-month", "2026-01-10")).toEqual({ from: "2025-12-01", to: "2025-12-31" });
    expect(resolveFinancePeriod("current-month", "2026-02-10")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(resolveFinancePeriod("current-month", "2026-02-30")).toBeNull();
    expect(resolveFinancePeriod("current-month", "not-a-date")).toBeNull();
  });

  test("authoritative reconciliation panel is explicit for every state", () => {
    expect(resolveReconciliationPanel({ pending: true, error: null, view: undefined })).toMatchObject({
      tone: "pending",
      label: "Сверка выполняется…",
    });
    expect(resolveReconciliationPanel({ pending: false, error: new Error("down"), view: undefined })).toMatchObject({
      tone: "unavailable",
      label: "Сверка недоступна",
      retryable: true,
    });
    expect(
      resolveReconciliationPanel({
        pending: false,
        error: null,
        view: { ...reconcileView(MARCH), status: "no-data" },
      }),
    ).toMatchObject({ tone: "empty", label: "Нет данных за период" });
    expect(
      resolveReconciliationPanel({ pending: false, error: null, view: reconcileView(MARCH) }),
    ).toMatchObject({ tone: "reconciled", label: "Сверено с реестром M-030" });
    const mismatch = resolveReconciliationPanel({
      pending: false,
      error: reconciliationMismatchError(),
      view: undefined,
    });
    expect(mismatch).toMatchObject({
      tone: "mismatch",
      label: "Расхождение при сверке: доходы",
      diagnostic: {
        stream: "income",
        viewTotal: "1234567.89",
        ledgerTotal: "1234567.88",
        difference: "0.01",
        tolerance: "0.00",
      },
    });
  });

  test("the mismatch parser accepts only the typed exact diagnostic", () => {
    expect(
      parseReconciliationMismatch({
        status: 409,
        code: "DOMAINHTTP_VERSION_CONFLICT",
        field: "expense",
        details: [
          { path: "/viewTotal", message: "10.00" },
          { path: "/ledgerTotal", message: "9.99" },
          { path: "/difference", message: "0.01" },
          { path: "/tolerance", message: "0.00" },
        ],
      }),
    ).toEqual({
      stream: "expense",
      viewTotal: "10.00",
      ledgerTotal: "9.99",
      difference: "0.01",
      tolerance: "0.00",
    });
    expect(parseReconciliationMismatch({ status: 403, code: "DOMAINHTTP_POLICY_VIOLATION" })).toBeNull();
    expect(parseReconciliationMismatch(new Error("transport down"))).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Access gates
// ---------------------------------------------------------------------------

describe("M-070 access gates", () => {
  test("the shell delegates every section gate to payroll:read and rate:read", () => {
    const finance = resolveFinanceAccess(FINANCE_MANAGER);
    expect(finance.workspace.allowed).toBe(true);
    expect(finance.sections.overview.allowed).toBe(true);
    expect(finance.sections.billing.allowed).toBe(true);
    expect(finance.sections.payroll.allowed).toBe(true);
    expect(finance.sections.reports.allowed).toBe(true);

    const billing = resolveFinanceAccess(BILLING_MANAGER);
    expect(billing.sections.overview.allowed).toBe(true);
    expect(billing.sections.billing.allowed).toBe(true);
    expect(billing.sections.payroll).toMatchObject({
      allowed: false,
      code: "FINANCEWORKSPACE_POLICY_VIOLATION",
      reason: "missing-permission",
    });

    const none = resolveFinanceAccess(NO_FINANCE);
    expect(none.workspace).toMatchObject({
      allowed: false,
      code: "FINANCEWORKSPACE_POLICY_VIOLATION",
      reason: "missing-permission",
    });

    const anonymous = resolveFinanceAccess(null);
    expect(anonymous.workspace).toMatchObject({ allowed: false, reason: "unauthenticated" });

    const client = resolveFinanceAccess(CLIENT_ACTOR);
    expect(client.workspace).toMatchObject({ allowed: false, reason: "client-denied" });
  });

  test("an unauthenticated actor gets a typed refusal and no query at all", async () => {
    const { harness } = renderFinance({ actor: null });
    expect(screen.getByRole("alert")).toBeDefined();
    expect(screen.getByText("Финансовый раздел недоступен")).toBeDefined();
    expect(screen.getByText("unauthenticated")).toBeDefined();
    expect(screen.getAllByText(FINANCE_ERROR_CODES.policyViolation).length).toBeGreaterThan(0);
    expect(harness.calls.revenue).toHaveLength(0);
    expect(harness.calls.reports).toBe(0);
    expect(screen.queryByLabelText("Период")).toBeNull();
  });

  test("a client actor is refused with the client-denied reason and no query", () => {
    const { harness } = renderFinance({ actor: CLIENT_ACTOR });
    expect(screen.getByText("client-denied")).toBeDefined();
    expect(harness.calls.revenue).toHaveLength(0);
    expect(harness.calls.credit).toHaveLength(0);
  });

  test("the payroll section is refused without payroll:read and never calls payrollCost", async () => {
    const { harness } = renderFinance({ actor: BILLING_MANAGER, section: "payroll" });
    expect(screen.getByText("Раздел «Зарплаты» недоступен")).toBeDefined();
    expect(screen.getByText("missing-permission")).toBeDefined();
    expect(screen.getByText("Для раздела зарплат требуется разрешение payroll:read.")).toBeDefined();
    expect(harness.calls.payroll).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Зарплаты" })).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    await waitFor(() => expect(harness.calls.revenue).toHaveLength(0));
  });

  test("a rate:read-only actor still reaches the aggregate overview and the report catalogue", async () => {
    const { harness } = renderFinance({ actor: BILLING_MANAGER });
    expect(screen.getByRole("button", { name: "Обзор" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Биллинг" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Отчёты" })).toBeDefined();
    await screen.findAllByText(shown("1234567", "89"));
    expect(harness.calls.revenue).toHaveLength(1);
  });

  test("an invalid reference date is a typed invalid-input refusal", () => {
    const { harness } = renderFinance({ today: "2026-02-30" });
    expect(screen.getByText("Период не определён")).toBeDefined();
    expect(screen.getByText("invalid-period")).toBeDefined();
    expect(screen.getByText(FINANCE_ERROR_CODES.invalidInput)).toBeDefined();
    expect(harness.calls.revenue).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

describe("M-070 finance overview", () => {
  test("renders the four exact totals and the authoritative reconciliation result", async () => {
    const { harness } = renderFinance();
    const billedCard = (await screen.findByText("Выручка · выставлено")).closest("li");
    expect(billedCard).not.toBeNull();
    const billedAmount = within(billedCard as HTMLElement).getByText(shown("1234567", "89"));
    expect(billedAmount.textContent).toBe(money("1234567", "89"));
    expect(screen.getByText(shown("1000000", "05"))).toBeDefined();
    expect(screen.getByText("Выручка · выставлено")).toBeDefined();
    expect(screen.getByText("Себестоимость")).toBeDefined();
    expect(screen.getByText("Маржа (прибыль)")).toBeDefined();

    const region = screen.getByRole("region", { name: "Статус сверки" });
    expect(await within(region).findByText("Сверено с реестром M-030")).toBeDefined();
    const totals = within(region).getByLabelText("Сверка с реестром M-030");
    expect(within(totals).getByText("Доходы · представление")).toBeDefined();
    expect(within(totals).getByText("Доходы · реестр M-030")).toBeDefined();
    expect(within(totals).getByText("Расходы · представление")).toBeDefined();
    expect(within(totals).getAllByText(shown("1234567", "89")).length).toBeGreaterThan(0);
    expect(within(totals).getAllByText(shown("987654", "32")).length).toBeGreaterThan(0);
    expect(within(totals).getByText("Строк реестра")).toBeDefined();
    expect(harness.calls.reconcile).toEqual([MARCH]);
  });

  test("a typed mismatch renders the exact diagnostic instead of a derived gap", async () => {
    const harness = makeApi({
      reconcile: async () => {
        throw reconciliationMismatchError();
      },
    });
    renderFinance({ harness });
    const region = screen.getByRole("region", { name: "Статус сверки" });
    expect(await within(region).findByText("Расхождение при сверке: доходы")).toBeDefined();
    const diagnostic = within(region).getByLabelText("Диагностика расхождения");
    expect(within(diagnostic).getByText("Доходы · представление")).toBeDefined();
    expect(within(diagnostic).getByText(shown("1234567", "89"))).toBeDefined();
    expect(within(diagnostic).getByText(shown("1234567", "88"))).toBeDefined();
    expect(within(diagnostic).getByText(shown("0", "01"))).toBeDefined();
    expect(within(diagnostic).getByText("Допуск")).toBeDefined();
    expect(within(diagnostic).getByText(shown("0", "00"))).toBeDefined();
    expect(within(region).queryByRole("alert")).toBeNull();
  });

  test("changing the period preset issues new queries with the new business-date range", async () => {
    const { harness } = renderFinance();
    await screen.findAllByText(shown("1234567", "89"));
    expect(harness.calls.revenue[0]).toMatchObject({ from: MARCH.from, to: MARCH.to });
    expect(harness.calls.margin[0]).toMatchObject({ from: MARCH.from, to: MARCH.to });
    expect(harness.calls.reconcile[0]).toEqual(MARCH);

    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText("Период"), "previous-month");

    expect(await screen.findByText(shown("222222", "22"))).toBeDefined();
    expect(harness.calls.revenue.length).toBeGreaterThanOrEqual(2);
    expect(harness.calls.revenue.at(-1)).toMatchObject({ from: FEBRUARY.from, to: FEBRUARY.to });
    expect(harness.calls.cost.at(-1)).toMatchObject({ from: FEBRUARY.from, to: FEBRUARY.to });
    expect(harness.calls.margin.at(-1)).toMatchObject({ from: FEBRUARY.from, to: FEBRUARY.to });
    expect(harness.calls.reconcile.at(-1)).toEqual(FEBRUARY);
    expect(screen.getByText(/01\.02\.2026 — 28\.02\.2026/)).toBeDefined();
  });

  test("pending queries render an announced loading state", () => {
    const harness = makeApi({
      financeRevenue: () => new Promise<RevenueView>(() => undefined),
      financeCost: () => new Promise<CostView>(() => undefined),
      financeMargin: () => new Promise<MarginView>(() => undefined),
      reconcile: () => new Promise<ReconciliationView>(() => undefined),
    });
    renderFinance({ harness });
    const statuses = screen.getAllByRole("status");
    expect(statuses.some((node) => node.textContent?.includes("Загрузка финансовых показателей…"))).toBe(true);
    expect(screen.getByText("Сверка выполняется…")).toBeDefined();
  });

  test("a failed overview query renders an alert and retries into the exact totals", async () => {
    let attempts = 0;
    const harness = makeApi({
      financeRevenue: async (request) => {
        attempts += 1;
        if (attempts === 1) throw new Error("transport down");
        return revenueView(request, "1234567.89", "1000000.05", 42);
      },
    });
    renderFinance({ harness });
    expect(await screen.findByText("Не удалось загрузить финансовые показатели.")).toBeDefined();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Повторить" }));
    expect(await screen.findAllByText(shown("1234567", "89"))).not.toHaveLength(0);
    expect(screen.queryByText("Не удалось загрузить финансовые показатели.")).toBeNull();
  });

  test("a reconciliation transport failure stays retryable and never fabricates a status", async () => {
    let attempts = 0;
    const harness = makeApi({
      reconcile: async (period) => {
        attempts += 1;
        if (attempts === 1) throw new Error("reconcile down");
        return reconcileView(period);
      },
    });
    renderFinance({ harness });
    const region = screen.getByRole("region", { name: "Статус сверки" });
    expect(await within(region).findByText("Сверка недоступна")).toBeDefined();
    expect(within(region).getByRole("alert")).toBeDefined();
    expect(within(region).getByText("Не удалось получить результат сверки с реестром M-030 за выбранный период.")).toBeDefined();

    const user = userEvent.setup();
    await user.click(within(region).getByRole("button", { name: "Повторить" }));
    expect(await within(region).findByText("Сверено с реестром M-030")).toBeDefined();
    expect(within(region).queryByRole("alert")).toBeNull();
  });

  test("a no-data reconciliation result reports the empty state", async () => {
    const harness = makeApi({
      reconcile: async (period) => ({ ...reconcileView(period), status: "no-data" }),
    });
    renderFinance({ harness });
    expect(await screen.findByText("Нет данных за период")).toBeDefined();
    expect(screen.getByText(/нет ни строк представлений, ни оборотов реестра M-030/)).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Billing tables
// ---------------------------------------------------------------------------

describe("M-070 billing tables", () => {
  test("revenue, client credit and payment status tables expose caption, scope and totals", async () => {
    renderFinance({ section: "billing" });

    const credit = await screen.findByRole("table", { name: "Кредит по клиентам за период" });
    expect(credit.querySelector("caption")?.textContent).toBe("Кредит по клиентам за период");
    const headers = within(credit).getAllByRole("columnheader");
    expect(headers.map((header) => header.textContent)).toEqual([
      "Клиент",
      "Выставлено",
      "Оплачено",
      "Кредит",
      "Строк",
      "Без ставки",
    ]);
    for (const header of headers) expect(header.getAttribute("scope")).toBe("col");
    expect(within(credit).getByText("client-1")).toBeDefined();
    expect(within(credit).getAllByText(shown("500000", "00")).length).toBeGreaterThan(0);
    expect(within(credit).getAllByText(shown("299999", "50")).length).toBeGreaterThan(0);
    const totals = within(credit).getByRole("rowheader", { name: "Итого" });
    expect(totals.getAttribute("scope")).toBe("row");
    expect(within(credit).getAllByText(shown("200000", "50")).length).toBeGreaterThan(0);

    const revenue = screen.getByRole("table", { name: "Выручка по клиентам за период" });
    expect(within(revenue).getAllByText(shown("1234567", "89")).length).toBeGreaterThan(0);
    expect(within(revenue).getAllByText(shown("1000000", "05")).length).toBeGreaterThan(0);

    const payments = screen.getByRole("table", { name: "Статусы оплат за период" });
    expect(within(payments).getByText("Не оплачен")).toBeDefined();
    expect(within(payments).getByText("Без ЛУВРа")).toBeDefined();
    expect(within(payments).getByText(shown("150000", "25"))).toBeDefined();
  });

  test("server-side payroll redaction is stated without calling the payroll route", async () => {
    const harness = makeApi({ paymentStatus: async (request) => paymentView(request, true) });
    renderFinance({ actor: BILLING_MANAGER, section: "billing", harness });
    expect(await screen.findByText(/Суммы по сотрудникам скрыты сервером/)).toBeDefined();
    expect(screen.getByText(/требуется payroll:read/)).toBeDefined();
    expect(harness.calls.payroll).toHaveLength(0);
    expect(harness.calls.payment).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Payroll
// ---------------------------------------------------------------------------

describe("M-070 payroll", () => {
  test("payroll:read renders per-employee cost with exact totals", async () => {
    const { harness } = renderFinance({ section: "payroll" });
    const table = await screen.findByRole("table", { name: "Себестоимость по сотрудникам за период" });
    expect(within(table).getByText("emp-1")).toBeDefined();
    expect(within(table).getByText("emp-2")).toBeDefined();
    expect(within(table).getByText(shown("120000", "00"))).toBeDefined();
    expect(within(table).getByRole("rowheader", { name: "Итого" })).toBeDefined();
    expect(within(table).getAllByText(shown("200000", "50")).length).toBeGreaterThan(0);
    expect(harness.calls.payroll).toHaveLength(1);
    expect(harness.calls.payroll[0]).toEqual(MARCH);
    expect(screen.getByText(/идентификаторы сотрудников, а не имена/)).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

describe("M-070 reports workspace", () => {
  test("running a ported report renders its exact rows and totals", async () => {
    const { harness } = renderFinance({ section: "reports" });
    const select = await screen.findByLabelText("Отчёт");
    expect(screen.getByText(/Кредит по клиентам — Перенесён/)).toBeDefined();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Выполнить отчёт" }));

    const table = await screen.findByRole("table", { name: "Кредит по клиентам" });
    expect(within(table).getByText("Ромашка")).toBeDefined();
    expect(within(table).getByText("Василёк")).toBeDefined();
    expect(within(table).getAllByText(shown("1500", "00")).length).toBeGreaterThan(0);
    expect(within(table).getAllByText(shown("350", "40")).length).toBeGreaterThan(0);
    const headers = within(table).getAllByRole("columnheader");
    expect(headers.map((header) => header.textContent)).toEqual([
      "Клиент",
      "Выставлено (без ЛУВРа)",
      "Выставлено (В ЛУВРе но не оплачено)",
    ]);
    for (const header of headers) expect(header.getAttribute("scope")).toBe("col");
    expect(within(table).getByRole("rowheader", { name: "Итого" })).toBeDefined();
    expect(screen.getByText("Отчёт выполнен: строк 2 из 2.")).toBeDefined();
    expect(select).toBeDefined();
    expect(harness.calls.run).toHaveLength(1);
    expect(harness.calls.run[0]).toMatchObject({ reportId: "client-credit", period: MARCH });
  });

  test("a structured deferral renders its reason and blockers, never an empty success", async () => {
    const { harness } = renderFinance({ section: "reports" });
    await screen.findByLabelText("Отчёт");

    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText("Отчёт"), "rfc-register");
    expect(screen.getByText(/выполнение вернёт явное состояние отсрочки без строк/)).toBeDefined();

    await user.click(screen.getByRole("button", { name: "Выполнить отчёт" }));

    expect(await screen.findByRole("heading", { name: "Отчёт не перенесён" })).toBeDefined();
    expect(screen.getByText(/task read model does not yet expose the subproject hierarchy/)).toBeDefined();
    expect(screen.getByText("task read model: subproject hierarchy and plan/fact time split")).toBeDefined();
    expect(screen.getByText("RFC read model: 50 selected attributes")).toBeDefined();
    expect(screen.getByText("structured-deferral")).toBeDefined();
    expect(screen.getByText("Отчёт не перенесён: строки не выводятся.")).toBeDefined();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText(/Отчёт выполнен/)).toBeNull();
    expect(harness.calls.run[0]).toMatchObject({ reportId: "rfc-register", period: MARCH });
  });

  test("a ported report with no rows states that explicitly and renders no table", async () => {
    renderFinance({ section: "reports" });
    await screen.findByLabelText("Отчёт");

    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText("Отчёт"), "unpaid-rfcs");
    await user.click(screen.getByRole("button", { name: "Выполнить отчёт" }));

    expect(await screen.findByText("Нет строк за выбранный период.")).toBeDefined();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText("Отчёт не перенесён: строки не выводятся.")).toBeNull();
  });

  test("mount and report-run markers are payload-free", async () => {
    expect(FINANCE_AUDIT_MARKERS).toEqual({
      mount: "[FinanceWorkspace][FinanceWorkspace][BLOCK_MOUNT_FINANCE]",
      runReport: "[FinanceWorkspace][ReportsWorkspace][BLOCK_RUN_REPORT]",
    });

    const events: FinanceAuditEvent[] = [];
    renderFinance({ section: "reports", onAudit: (event) => events.push(event) });

    await waitFor(() =>
      expect(events.some((event) => event.marker === FINANCE_AUDIT_MARKERS.mount && event.outcome === "mounted")).toBe(true),
    );

    const user = userEvent.setup();
    await screen.findByLabelText("Отчёт");
    await user.click(screen.getByRole("button", { name: "Выполнить отчёт" }));
    await screen.findByRole("table", { name: "Кредит по клиентам" });

    const runEvents = events.filter((event) => event.marker === FINANCE_AUDIT_MARKERS.runReport);
    expect(runEvents.map((event) => event.outcome)).toEqual(["requested", "succeeded"]);

    await user.selectOptions(screen.getByLabelText("Отчёт"), "rfc-register");
    await user.click(screen.getByRole("button", { name: "Выполнить отчёт" }));
    await screen.findByRole("heading", { name: "Отчёт не перенесён" });
    expect(events.filter((event) => event.marker === FINANCE_AUDIT_MARKERS.runReport).at(-1)?.outcome).toBe(
      "deferred",
    );

    for (const event of events) {
      expect(Object.keys(event).sort()).toEqual(["marker", "outcome"]);
      expect(JSON.stringify(event)).not.toMatch(/\d/u);
      expect([FINANCE_AUDIT_MARKERS.mount, FINANCE_AUDIT_MARKERS.runReport]).toContain(event.marker);
    }
  });
});

// ---------------------------------------------------------------------------
// M-074 directory names
// ---------------------------------------------------------------------------

describe("M-074 directory names in finance tables", () => {
  test("payroll renders ФИО when resolved and falls back to the employee id", async () => {
    const harness = makeApi({
      payrollCost: async (period) => {
        const view = payrollView(period);
        return {
          ...view,
          groups: [
            { ...view.groups[0]!, employeeName: "Иванов Иван Иванович" },
            view.groups[1]!,
          ],
        };
      },
    });
    renderFinance({ section: "payroll", harness });

    const table = await screen.findByRole("table", { name: "Себестоимость по сотрудникам за период" });
    expect(within(table).getByText("Иванов Иван Иванович")).toBeDefined();
    expect(within(table).queryByText("emp-1")).toBeNull();
    expect(within(table).getByText("emp-2")).toBeDefined();
    expect(within(table).getAllByText(shown("200000", "50")).length).toBeGreaterThan(0);
    expect(within(table).getByRole("rowheader", { name: "Итого" })).toBeDefined();
  });

  test("payroll falls back to the employee id when no name is provided", async () => {
    renderFinance({ section: "payroll" });
    const table = await screen.findByRole("table", { name: "Себестоимость по сотрудникам за период" });
    expect(within(table).getByText("emp-1")).toBeDefined();
    expect(within(table).getByText("emp-2")).toBeDefined();
  });

  test("billing renders client and project names with raw-id fallback", async () => {
    const harness = makeApi({
      financeRevenue: async (request) => {
        const view = revenueView(request, "1234567.89", "1000000.05");
        return {
          ...view,
          groups: [
            { ...view.groups[0]!, clientName: "ООО Ромашка", projectName: "Проект Ромашка" },
            {
              ...view.groups[0]!,
              clientId: "client-2",
              clientName: null,
              projectId: "project-2",
              projectName: null,
              billed: "1.00",
              earned: "1.00",
            },
          ],
        };
      },
      clientCredit: async (request) => {
        const view = creditView(request);
        return { ...view, rows: [{ ...view.rows[0]!, clientName: "ООО Ромашка" }] };
      },
    });
    renderFinance({ section: "billing", harness });

    const revenue = await screen.findByRole("table", { name: "Выручка по клиентам за период" });
    expect(within(revenue).getByText("ООО Ромашка")).toBeDefined();
    expect(within(revenue).getByText("Проект Ромашка")).toBeDefined();
    expect(within(revenue).getByText("client-2")).toBeDefined();
    expect(within(revenue).getByText("project-2")).toBeDefined();
    const revenueHeaders = within(revenue).getAllByRole("columnheader");
    expect(revenueHeaders.map((header) => header.textContent)).toContain("Проект");
    for (const header of revenueHeaders) expect(header.getAttribute("scope")).toBe("col");

    const credit = screen.getByRole("table", { name: "Кредит по клиентам за период" });
    expect(within(credit).getByText("ООО Ромашка")).toBeDefined();
    expect(within(credit).queryByText("client-1")).toBeNull();
    expect(within(credit).getAllByText(shown("299999", "50")).length).toBeGreaterThan(0);
  });

  test("reports render a name column when the row provides one, totals unchanged", async () => {
    const harness = makeApi({
      runReport: async (): Promise<ReportQuerySuccess> => {
        const base = portedReport(MARCH);
        return {
          ...base,
          columns: [
            { id: "clientId", title: "Клиент", type: "reference", decimals: null, alignment: "left", total: "none" },
            { id: "amount", title: "Сумма", type: "decimal", decimals: 2, alignment: "right", total: "sum" },
          ],
          groupings: ["clientId"],
          rows: [
            {
              key: ["client-1"],
              values: { clientId: "client-1", clientIdName: "ООО Ромашка", amount: "1500.00" },
            },
            {
              key: ["client-2"],
              values: { clientId: "client-2", clientIdName: "ООО Василёк", amount: "250.40" },
            },
          ],
          totals: { amount: "1750.40" },
          page: { offset: 0, limit: 100, totalRows: 2, hasMore: false },
        };
      },
    });
    renderFinance({ section: "reports", harness });
    const user = userEvent.setup();
    await screen.findByLabelText("Отчёт");
    await user.click(screen.getByRole("button", { name: "Выполнить отчёт" }));

    const table = await screen.findByRole("table", { name: "Кредит по клиентам" });
    const headers = within(table).getAllByRole("columnheader");
    expect(headers.map((header) => header.textContent)).toEqual([
      "Клиент",
      "Клиент (наименование)",
      "Сумма",
    ]);
    for (const header of headers) expect(header.getAttribute("scope")).toBe("col");
    expect(within(table).getByText("ООО Ромашка")).toBeDefined();
    expect(within(table).getByText("ООО Василёк")).toBeDefined();
    expect(within(table).getAllByText(shown("1750", "40")).length).toBeGreaterThan(0);
    expect(within(table).getByRole("rowheader", { name: "Итого" })).toBeDefined();
  });

  test("reports without a resolved name keep their exact server columns", async () => {
    renderFinance({ section: "reports" });
    const user = userEvent.setup();
    await screen.findByLabelText("Отчёт");
    await user.click(screen.getByRole("button", { name: "Выполнить отчёт" }));
    const table = await screen.findByRole("table", { name: "Кредит по клиентам" });
    expect(within(table).getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Клиент",
      "Выставлено (без ЛУВРа)",
      "Выставлено (В ЛУВРе но не оплачено)",
    ]);
  });
});

// ---------------------------------------------------------------------------
// Accessibility and safety
// ---------------------------------------------------------------------------

describe("M-070 accessibility and safety", () => {
  test("landmarks, the labelled period control and an announced period range are present", async () => {
    renderFinance();
    expect(screen.getByRole("heading", { level: 1, name: "Рабочее место финансов" })).toBeDefined();
    expect(screen.getByRole("navigation", { name: "Разделы финансов" })).toBeDefined();
    expect(screen.getByRole("heading", { level: 2, name: "Финансовый обзор" })).toBeDefined();
    expect(screen.getByRole("region", { name: "Статус сверки" })).toBeDefined();

    const period = screen.getByLabelText("Период");
    expect(period.tagName).toBe("SELECT");
    expect(period.id).toBe("finance-period");
    expect(screen.getByText(/01\.03\.2026 — 31\.03\.2026/)).toBeDefined();

    const live = screen.getByText("Сверка выполняется…").closest("[aria-live]");
    expect(live?.getAttribute("aria-live")).toBe("polite");

    await screen.findAllByText(shown("1234567", "89"));
    await screen.findByText("Сверено с реестром M-030");
    expect(screen.getByText("Сверено с реестром M-030").closest("[aria-live]")).toBeDefined();
  });

  test("the feature never calls fetch and imports only React, TanStack Query and the shell", () => {
    const directory = new URL("./", import.meta.url);
    const files = readdirSync(directory).filter(
      (file) => (file.endsWith(".ts") || file.endsWith(".tsx")) && !file.endsWith(".test.tsx"),
    );
    expect(files.length).toBeGreaterThan(5);

    for (const file of files) {
      const source = readFileSync(new URL(file, directory), "utf8");
      expect(/\bfetch\s*\(/u.test(source), file).toBe(false);
      expect(source.includes("dangerouslySetInnerHTML"), file).toBe(false);
      expect(source.includes("localStorage"), file).toBe(false);
      const specifiers = [...source.matchAll(/from\s+"([^"]+)"/gu)].map((match) => match[1] ?? "");
      for (const specifier of specifiers) {
        const allowed =
          specifier === "react" ||
          specifier === "@tanstack/react-query" ||
          specifier === "@sup/web/shell" ||
          specifier.startsWith("./");
        expect(allowed, `${file} -> ${specifier}`).toBe(true);
      }
    }
  });

  test("createFinanceApi maps the documented endpoints and headers", async () => {
    const recorded: FinanceTransportRequest[] = [];
    const transport = {
      request: async <T,>(request: FinanceTransportRequest): Promise<T> => {
        recorded.push(request);
        return undefined as T;
      },
    };
    const api = createFinanceApi(transport, { newIdempotencyKey: () => "test-key-0001" });

    await api.financeRevenue({ from: MARCH.from, to: MARCH.to, groupBy: ["client"] });
    expect(recorded[0]).toEqual({
      method: "POST",
      path: "/api/v1/finance/revenue",
      body: { from: MARCH.from, to: MARCH.to, groupBy: ["client"] },
    });

    await api.financeCost({ from: MARCH.from, to: MARCH.to, groupBy: ["period"] });
    expect(recorded[1]).toMatchObject({ method: "POST", path: "/api/v1/finance/cost" });

    await api.financeMargin({ from: MARCH.from, to: MARCH.to });
    expect(recorded[2]).toMatchObject({ method: "POST", path: "/api/v1/finance/margin" });

    await api.clientCredit({ from: MARCH.from, to: MARCH.to });
    expect(recorded[3]).toMatchObject({ method: "POST", path: "/api/v1/finance/client-credit" });

    await api.paymentStatus({ from: MARCH.from, to: MARCH.to });
    expect(recorded[4]).toMatchObject({ method: "POST", path: "/api/v1/finance/payment-status" });

    await api.reconcile(MARCH);
    expect(recorded[5]).toEqual({
      method: "POST",
      path: "/api/v1/finance/reconcile",
      body: { from: MARCH.from, to: MARCH.to },
    });

    await api.payrollCost(MARCH);
    expect(recorded[6]).toEqual({
      method: "GET",
      path: "/api/v1/payroll/cost",
      query: { from: MARCH.from, to: MARCH.to },
    });

    await api.listReports();
    expect(recorded[7]).toEqual({ method: "GET", path: "/api/v1/reports" });

    await api.runReport({ reportId: "client-credit", period: MARCH });
    expect(recorded[8]).toEqual({
      method: "POST",
      path: "/api/v1/reports/query",
      headers: { "idempotency-key": "test-key-0001" },
      body: { reportId: "client-credit", period: { from: MARCH.from, to: MARCH.to } },
    });
  });

  test("a transport refusal surfaces as a retryable alert instead of fabricated rows", async () => {
    const harness = makeApi({
      listReports: async () => {
        throw new Error("catalogue down");
      },
    });
    renderFinance({ section: "reports", harness });
    expect(await screen.findByText("Не удалось загрузить каталог отчётов.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Повторить" })).toBeDefined();
    expect(screen.queryByRole("table")).toBeNull();
    expect(harness.calls.run).toHaveLength(0);
  });
});
