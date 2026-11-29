// START_CONTRACT: Finance API boundary
/**
 * Injected transport for M-070. Components never touch the network: the container receives
 * these typed functions as props and the server owns authorization, row scoping and payroll
 * redaction. Every amount is a canonical exact decimal string produced by the M-065 jsonSafe
 * pass, so the browser never converts money to a JS number.
 */
/** Inclusive date-only business-date period (YYYY-MM-DD), exactly the M-033/М-053 period. */
export interface FinancePeriod {
  readonly from: string;
  readonly to: string;
}

export interface FinancePeriodWindow {
  readonly fromDate: string;
  readonly toDate: string;
  /** First instant of fromDate in the business timezone (inclusive). */
  readonly from: string;
  /** First instant after toDate in the business timezone (exclusive). */
  readonly toExclusive: string;
  readonly businessTimeZone: string;
}

export type FinanceViewStatus = "ok" | "no-data";
export type RevenueDimension = "period" | "client" | "project";
export type CostDimension = "period" | "employee" | "project";

/** Canonical Enum.СтатусыРасчетов values; null in a view means "no LUVr document". */
export type TimeSheetStatus =
  | "Черновик"
  | "Согласование"
  | "Согласован"
  | "ВыставленСчет"
  | "Оплачен"
  | "НеОплачен";

// --- Finance read models (exactly M-033 over M-065 jsonSafe) -----------------

export interface RevenueGroup {
  readonly period: string | null;
  readonly clientId: string | null;
  /** M-074 display name; null when the directory port is absent or the row is unknown. */
  readonly clientName?: string | null;
  readonly projectId: string | null;
  /** M-074 display name; null when the directory port is absent or the row is unknown. */
  readonly projectName?: string | null;
  readonly billed: string;
  readonly earned: string;
  readonly lineCount: number;
}

export interface RevenueView {
  readonly status: FinanceViewStatus;
  readonly period: FinancePeriodWindow;
  readonly generatedAt: string;
  readonly groupBy: readonly RevenueDimension[];
  readonly groups: readonly RevenueGroup[];
  readonly totals: Readonly<{
    billed: string;
    earned: string;
    lineCount: number;
  }>;
}

export interface CostGroup {
  readonly period: string | null;
  readonly employeeId: string | null;
  /** Employee full name (ФИО) from M-074; null when unavailable, never an invented label. */
  readonly employeeName?: string | null;
  readonly projectId: string | null;
  /** M-074 display name; null when the directory port is absent or the row is unknown. */
  readonly projectName?: string | null;
  readonly amount: string;
  readonly lineCount: number;
}

export interface CostView {
  readonly status: FinanceViewStatus;
  readonly period: FinancePeriodWindow;
  readonly generatedAt: string;
  readonly groupBy: readonly CostDimension[];
  readonly groups: readonly CostGroup[];
  readonly totals: Readonly<{ amount: string; lineCount: number }>;
}

export interface MarginGroup {
  readonly period: string | null;
  readonly clientId: string | null;
  readonly projectId: string | null;
  readonly revenue: string;
  readonly cost: string;
  readonly profit: string;
  readonly lineCount: number;
}

export interface MarginView {
  readonly status: FinanceViewStatus;
  readonly period: FinancePeriodWindow;
  readonly generatedAt: string;
  readonly groupBy: readonly RevenueDimension[];
  readonly groups: readonly MarginGroup[];
  readonly totals: Readonly<{
    revenue: string;
    cost: string;
    profit: string;
    lineCount: number;
  }>;
  /** Revenue rows without a payroll cost row; a non-zero count is an explicit reconciliation gap. */
  readonly unmatchedTaskCount: number;
}

export interface ClientCreditRow {
  readonly clientId: string;
  /** M-074 client display name; null when the directory port is absent or the row is unknown. */
  readonly clientName?: string | null;
  readonly billed: string;
  readonly paid: string;
  readonly credit: string;
  readonly rowCount: number;
  readonly unratedRowCount: number;
}

export interface ClientCreditView {
  readonly status: FinanceViewStatus;
  readonly period: FinancePeriodWindow;
  readonly generatedAt: string;
  readonly rows: readonly ClientCreditRow[];
  readonly totals: Readonly<{
    billed: string;
    paid: string;
    credit: string;
    rowCount: number;
    unratedRowCount: number;
  }>;
}

export interface PaymentStatusGroup {
  /** null means no LUVr document exists for the task (the report's ЕСТЬNULL status). */
  readonly status: TimeSheetStatus | null;
  readonly rowCount: number;
  readonly billed: string;
  readonly paid: string;
}

export interface PaymentStatusByStatusView {
  readonly status: FinanceViewStatus;
  readonly period: FinancePeriodWindow;
  readonly generatedAt: string;
  readonly redacted: boolean;
  readonly groups: readonly PaymentStatusGroup[];
  readonly totals: Readonly<{ rowCount: number; billed: string; paid: string }>;
}

/**
 * Authoritative M-033 reconciliation over posted M-030 ledger movements. Every amount is the
 * server's exact decimal string; the browser never adds, subtracts or rounds them.
 */
export interface ReconciliationStream {
  readonly stream: "income" | "expense";
  readonly viewTotal: string;
  readonly ledgerTotal: string;
  readonly difference: string;
}

export interface ReconciliationView {
  readonly status: FinanceViewStatus;
  readonly period: FinancePeriodWindow;
  readonly generatedAt: string;
  readonly income: ReconciliationStream;
  readonly expense: ReconciliationStream;
  readonly tolerance: string;
  readonly reconciled: boolean;
  readonly ledgerLineCount: number;
}

/** Exact diagnostic carried by the 409 mismatch envelope; no other amount is disclosed. */
export interface FinanceReconciliationDiagnostic {
  readonly stream: "income" | "expense";
  readonly viewTotal: string;
  readonly ledgerTotal: string;
  readonly difference: string;
  readonly tolerance: string;
}

// --- Reporting read models (exactly M-053 over M-065 jsonSafe) --------------

export type ReportColumnType = "string" | "decimal" | "integer" | "date" | "boolean" | "reference" | "unknown";
export type ReportAlignment = "left" | "right" | "center";
export type ReportTotalKind = "none" | "sum" | "count" | "average";

export interface ReportCapabilities {
  readonly chart: boolean;
  readonly pivot: boolean;
  readonly gantt: boolean;
  readonly csv: boolean;
  readonly savedFilters: boolean;
}

export interface ReportDefinitionSummary {
  readonly id: string;
  readonly sourceName: string;
  readonly title: string;
  readonly availability: "ported" | "structured-deferral";
  readonly columnCount: number;
  readonly groupingCount: number;
  readonly hasTotals: boolean;
  readonly capabilities: ReportCapabilities;
}

export interface ReportResolvedColumn {
  readonly id: string;
  readonly title: string;
  readonly type: ReportColumnType;
  readonly decimals: number | null;
  readonly alignment: ReportAlignment;
  readonly total: ReportTotalKind;
}

export interface ReportRow {
  readonly key: readonly string[];
  readonly values: Readonly<Record<string, string | null>>;
}

export interface ReportPageInfo {
  readonly offset: number;
  readonly limit: number;
  readonly totalRows: number;
  readonly hasMore: boolean;
}

export interface ReportPeriodResolution {
  readonly fromDate: string;
  readonly toDate: string;
  readonly from: string;
  readonly toExclusive: string;
  readonly businessTimeZone: string;
  readonly calendarDayCount: number;
  readonly workingDayCount: number;
  readonly shortenedDayCount: number;
  readonly nonWorkingDayCount: number;
}

export interface ReportExportDescriptor {
  readonly format: "csv";
  readonly reportId: string;
  readonly fileName: string;
  readonly delimiter: ",";
  readonly decimalSeparator: ".";
  readonly lineEnding: "\r\n";
  readonly encoding: "utf-8";
  readonly bom: true;
  readonly header: readonly string[];
  readonly rowCount: number;
  readonly includeTotalsRow: boolean;
  readonly totalsRow: readonly string[] | null;
  readonly generatedAt: string;
}

export interface ReportQuerySuccess {
  readonly status: "ok" | "no-data";
  readonly availability: "ported";
  readonly reportId: string;
  readonly title: string;
  readonly sourcePath: string;
  readonly period: ReportPeriodResolution;
  readonly columns: readonly ReportResolvedColumn[];
  readonly groupings: readonly string[];
  readonly pivot: { readonly columnField: string; readonly valueField: string } | null;
  readonly rows: readonly ReportRow[];
  readonly totals: Readonly<Record<string, string>>;
  readonly page: ReportPageInfo;
  readonly integrity: Readonly<Record<string, number>>;
  readonly exportDescriptor: ReportExportDescriptor | null;
  readonly generatedAt: string;
}

/** Honest typed result for a report that is registered but not yet ported. */
export interface ReportQueryDeferred {
  readonly status: "structured-deferral";
  readonly availability: "structured-deferral";
  readonly reportId: string;
  readonly title: string;
  readonly sourcePath: string;
  readonly purpose: string;
  readonly reason: string;
  readonly blockedBy: readonly string[];
  readonly columns: readonly ReportResolvedColumn[];
  readonly parameters: readonly ReportQueryDeferredParameter[];
  readonly totals: readonly string[];
  readonly rolePolicy: {
    readonly internalRoles: readonly string[];
    readonly requiredPermissions: readonly string[];
    readonly clients: "denied";
    readonly dumpRoles: readonly string[];
    readonly fullRightsOnly: boolean;
    readonly ownEmployeeScope: boolean;
  };
  readonly generatedAt: string;
}

/** M-053 returns full parameter definitions; the workspace never renders them, so only ids matter. */
export interface ReportQueryDeferredParameter {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly required: boolean;
  readonly sourceField: string;
  readonly enabledByDefault: boolean;
}

export type ReportQueryResult = ReportQuerySuccess | ReportQueryDeferred;

export interface ReportFilterSet {
  readonly clientIds?: readonly string[] | undefined;
  readonly projectIds?: readonly string[] | undefined;
  readonly employeeIds?: readonly string[] | undefined;
  readonly statuses?: readonly string[] | undefined;
  readonly rfcIds?: readonly string[] | undefined;
}

export interface ReportSortRequest {
  readonly columnId: string;
  readonly direction: "asc" | "desc";
}

export interface ReportQueryRequest {
  readonly reportId: string;
  readonly period?: FinancePeriod | undefined;
  readonly filters?: ReportFilterSet | undefined;
  readonly groupBy?: readonly string[] | undefined;
  readonly sort?: readonly ReportSortRequest[] | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
  readonly savedFilterId?: string | undefined;
}

// --- Requests ---------------------------------------------------------------

export interface FinanceRevenueRequest extends FinancePeriod {
  readonly groupBy?: readonly RevenueDimension[] | undefined;
  readonly clientId?: string | undefined;
  readonly projectId?: string | undefined;
}

export interface FinanceCostRequest extends FinancePeriod {
  readonly groupBy?: readonly CostDimension[] | undefined;
  readonly clientId?: string | undefined;
  readonly projectId?: string | undefined;
  readonly employeeId?: string | undefined;
}

export interface FinanceMarginRequest extends FinancePeriod {
  readonly groupBy?: readonly RevenueDimension[] | undefined;
  readonly clientId?: string | undefined;
  readonly projectId?: string | undefined;
}

export interface ClientCreditRequest extends FinancePeriod {
  readonly clientId?: string | undefined;
  readonly projectId?: string | undefined;
  readonly includeZero?: boolean | undefined;
}

export interface PaymentStatusRequest extends FinancePeriod {
  readonly clientId?: string | undefined;
  readonly projectId?: string | undefined;
  readonly statuses?: readonly TimeSheetStatus[] | undefined;
}

export interface FinanceApi {
  readonly financeRevenue: (request: FinanceRevenueRequest) => Promise<RevenueView>;
  readonly financeCost: (request: FinanceCostRequest) => Promise<CostView>;
  readonly financeMargin: (request: FinanceMarginRequest) => Promise<MarginView>;
  readonly clientCredit: (request: ClientCreditRequest) => Promise<ClientCreditView>;
  readonly paymentStatus: (request: PaymentStatusRequest) => Promise<PaymentStatusByStatusView>;
  /** POST /api/v1/finance/reconcile is payroll:read only and returns exact view/ledger diagnostics. */
  readonly reconcile: (period: FinancePeriod) => Promise<ReconciliationView>;
  /** GET /api/v1/payroll/cost is payroll:read only and grouped by period/employee. */
  readonly payrollCost: (period: FinancePeriod) => Promise<CostView>;
  readonly listReports: () => Promise<readonly ReportDefinitionSummary[]>;
  readonly runReport: (request: ReportQueryRequest) => Promise<ReportQueryResult>;
}
// END_CONTRACT: Finance API boundary

// START_CONTRACT: createFinanceApi
/**
 * Bind the typed FinanceApi to the documented M-065 routes over an injected transport.
 * The transport owns bearer/CSRF headers and error envelopes; this binder only maps shapes,
 * so no component and no test needs a fetch-like global.
 */
export interface FinanceTransportRequest {
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly query?: Readonly<Record<string, string>> | undefined;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>> | undefined;
}

export interface FinanceTransport {
  request<T = unknown>(request: FinanceTransportRequest): Promise<T>;
}

export interface CreateFinanceApiOptions {
  /** Idempotency keys for the idempotent POST /api/v1/reports/query route. */
  readonly newIdempotencyKey?: (() => string) | undefined;
}

function defaultIdempotencyKey(): string {
  const cryptoApi = globalThis.crypto as { randomUUID?: () => string } | undefined;
  const unique = typeof cryptoApi?.randomUUID === "function"
    ? cryptoApi.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
  return `finance-${unique}`.slice(0, 128).replace(/[^A-Za-z0-9._:-]/gu, "-");
}

function periodBody(request: FinancePeriod): Record<string, unknown> {
  return { from: request.from, to: request.to };
}

function revenueBody(request: FinanceRevenueRequest): Record<string, unknown> {
  const body = periodBody(request);
  if (request.groupBy !== undefined) body["groupBy"] = [...request.groupBy];
  if (request.clientId !== undefined) body["clientId"] = request.clientId;
  if (request.projectId !== undefined) body["projectId"] = request.projectId;
  return body;
}

function costBody(request: FinanceCostRequest): Record<string, unknown> {
  const body = periodBody(request);
  if (request.groupBy !== undefined) body["groupBy"] = [...request.groupBy];
  if (request.clientId !== undefined) body["clientId"] = request.clientId;
  if (request.projectId !== undefined) body["projectId"] = request.projectId;
  if (request.employeeId !== undefined) body["employeeId"] = request.employeeId;
  return body;
}

function marginBody(request: FinanceMarginRequest): Record<string, unknown> {
  return revenueBody(request);
}

function clientCreditBody(request: ClientCreditRequest): Record<string, unknown> {
  const body = periodBody(request);
  if (request.clientId !== undefined) body["clientId"] = request.clientId;
  if (request.projectId !== undefined) body["projectId"] = request.projectId;
  if (request.includeZero !== undefined) body["includeZero"] = request.includeZero;
  return body;
}

function paymentStatusBody(request: PaymentStatusRequest): Record<string, unknown> {
  const body = periodBody(request);
  if (request.clientId !== undefined) body["clientId"] = request.clientId;
  if (request.projectId !== undefined) body["projectId"] = request.projectId;
  if (request.statuses !== undefined) body["statuses"] = [...request.statuses];
  return body;
}

function reportQueryBody(request: ReportQueryRequest): Record<string, unknown> {
  const body: Record<string, unknown> = { reportId: request.reportId };
  if (request.period !== undefined) body["period"] = periodBody(request.period);
  if (request.filters !== undefined) body["filters"] = request.filters;
  if (request.groupBy !== undefined) body["groupBy"] = [...request.groupBy];
  if (request.sort !== undefined) body["sort"] = [...request.sort];
  if (request.limit !== undefined) body["limit"] = request.limit;
  if (request.offset !== undefined) body["offset"] = request.offset;
  if (request.savedFilterId !== undefined) body["savedFilterId"] = request.savedFilterId;
  return body;
}

export function createFinanceApi(
  transport: FinanceTransport,
  options: CreateFinanceApiOptions = {},
): FinanceApi {
  const newIdempotencyKey = options.newIdempotencyKey ?? defaultIdempotencyKey;
  const api: FinanceApi = {
    financeRevenue: (request) =>
      transport.request<RevenueView>({
        method: "POST",
        path: "/api/v1/finance/revenue",
        body: revenueBody(request),
      }),
    financeCost: (request) =>
      transport.request<CostView>({
        method: "POST",
        path: "/api/v1/finance/cost",
        body: costBody(request),
      }),
    financeMargin: (request) =>
      transport.request<MarginView>({
        method: "POST",
        path: "/api/v1/finance/margin",
        body: marginBody(request),
      }),
    clientCredit: (request) =>
      transport.request<ClientCreditView>({
        method: "POST",
        path: "/api/v1/finance/client-credit",
        body: clientCreditBody(request),
      }),
    paymentStatus: (request) =>
      transport.request<PaymentStatusByStatusView>({
        method: "POST",
        path: "/api/v1/finance/payment-status",
        body: paymentStatusBody(request),
      }),
    reconcile: (period) =>
      transport.request<ReconciliationView>({
        method: "POST",
        path: "/api/v1/finance/reconcile",
        body: periodBody(period),
      }),
    payrollCost: (period) =>
      transport.request<CostView>({
        method: "GET",
        path: "/api/v1/payroll/cost",
        query: { from: period.from, to: period.to },
      }),
    listReports: () =>
      transport.request<readonly ReportDefinitionSummary[]>({
        method: "GET",
        path: "/api/v1/reports",
      }),
    runReport: (request) =>
      transport.request<ReportQueryResult>({
        method: "POST",
        path: "/api/v1/reports/query",
        headers: { "idempotency-key": newIdempotencyKey() },
        body: reportQueryBody(request),
      }),
  };
  return Object.freeze(api);
}
// END_CONTRACT: createFinanceApi
