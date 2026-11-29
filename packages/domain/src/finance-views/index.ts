// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide authorized finance queries for revenue, cost, margin, client credit, employee debit and payment status.
// SCOPE: Read-only, exact-decimal finance projection over injected billing, payroll, rate and ledger ports.
//        Revenue and earned values come from the LUVr/ПотериПоЛУВР views (РегистрСведений.ЛистУчета.Сумма is the
//        report's "Доход"), cost is Сумма + СуммаБонусная + СуммаФиксированная from the payroll view (the report's
//        "Себестоимость"), and margin is the report's Прибыль = Сумма - Себестоимость. Client credit is the
//        КредитПоКлиентам decomposition: unbilled client time valued at the dated client hour rate plus billed time of
//        a not-yet-Оплачен LUVr, reported as billed - paid; paid LUVr amounts are the paid side. Employee debit is the
//        ДебетПоСотрудникам decomposition: earned time/payslip amounts minus payslips whose status is
//        ОплатаПодтверждена (already paid). Payment status exposes the operational unpaid (no paid LUVr),
//        paid-for-closure (paid LUVr whose RFC is still open) and by-status views over the canonical
//        Enum.СтатусыРасчетов vocabulary, with payroll fields redacted for managers who lack payroll:read.
//        Period filters are date-only business dates resolved to UTC instants at the business timezone boundary;
//        grouping period labels are business-timezone months. All amounts are exact M-002 Decimals (JS numbers are
//        rejected); grouping and row order are deterministic; every empty result is an explicit "no-data" result.
//        Reconciliation proves income (billed revenue) and expense (base + bonus + fixed payroll cost) totals equal
//        posted M-030 ledger movements for the selected period, reports the explicit difference, uses a tolerance of
//        exactly zero and fails with a typed diagnostic on mismatch. Authorization uses only the canonical M-003
//        13-permission vocabulary mirrored structurally (no Node-only identity import); clients are always denied;
//        non-canonical permissions fail closed. Logging is marker-only and never contains amounts, identities, dates
//        or payloads. No direct PostgreSQL or Node-only imports; no write repositories are used.
// DEPENDS: M-002 exact Decimal/UtcTimestamp/Clock/DatabaseLogger helpers only; M-030 ledger turnover query port
//          types (read-only) and the injected FinanceLedgerPort; M-031 canonical Enum.СтатусыРасчетов names and
//          LUVr payment semantics; M-032 canonical Enum.СтатусыРасчетовСотр names and payroll cost composition;
//          M-013 effective dated client hour rate semantics are consumed through the injected rate port;
//          M-020 project and M-003 actor/permission vocabulary are mirrored structurally. Persistence, time and
//          logging are injected by the composition root.
// LINKS: docs/modules/M-033.xml; docs/verification/V-M-033.xml; UC-013; UC-014; UC-016; ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// FinanceQueryService -> authorized revenue, cost, margin, employee-debit and ledger-reconciliation queries.
// ProfitMarginQuery -> ВЫБОР Прибыль = Сумма - Себестоимость margin query with the BLOCK_CALCULATE_MARGIN marker.
// ClientCreditQuery -> КредитПоКлиентам billed - paid projection with dated client hour rates and an unrated count.
// PaymentStatusService -> unpaid, paid-for-closure and by-status payment views with manager payroll redaction.
// FinanceRevenueRow/FinanceCostRow/FinanceClientWorkRow/FinanceEmployeeEarningRow/FinancePaymentRow -> typed, tenant-scoped read models supplied by injected ports.
// FinanceBillingPort/FinancePayrollPort/FinanceRatePort/FinanceLedgerPort -> read-only injected source ports (no write repositories).
// FinanceQueryCache -> optional opaque query cache for validated raw read models (never authorized projections).
// createFinanceViews -> composition root over ports, clock, logger, cache and the business timezone.
// createFinanceLedgerPort -> read-only M-030 turnover adapter over LedgerService.getTurnovers and a caller transaction.
// createInMemoryFinanceBillingPort/createInMemoryFinancePayrollPort/createInMemoryFinanceRatePort/createInMemoryFinanceQueryCache -> deterministic test adapters.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-033 initial implementation. Dump evidence (read-only sup_conf_xml):
// - Reports/ДоходыИРасходы/Templates/ОсновнаяСхемаКомпоновкиДанных/Ext/Template.xml (real DCS schema):
//   query joins РегистрСведений.ЛистУчета (filtered by Задача.БилинговаяДата between НачалоПериода/КонецПериода)
//   to a per-task payroll subquery over РегистрСведений.РасчетныйЛистПоЗадачам; selects ЛистУчета.Сумма as the
//   Доход field, Себестоимость = РасчетныйЛист.Сумма + СуммаБонусная + СуммаФиксированная, the display Период =
//   ЛистУчета.Регистратор.ПериодПриемкиКонец, and dimensions Задание/Клиент/Проект/Задача/Ответственный/
//   Исполнитель. Calculated fields: Прибыль = Сумма-Себестоимость; ПроцентНаценки (titled Маржа) =
//   ВЫБОР КОГДА Сумма = 0 ТОГДА 100 ИНАЧЕ (Сумма-Себестоимость)/Сумма*100 КОНЕЦ displayed with ЧДЦ=2 and totalled
//   with Среднее. Totals: Сумма(Сумма), Сумма(Себестоимость), Сумма(Прибыль). Parameters НачалоПериода/КонецПериода.
// - The report's МАРЖА percentage is deliberately deferred: the dump displays a 2-digit ЧДЦ ratio whose total is a
//   non-additive Среднее, while M-002 divideDecimal refuses non-terminating quotients. Absolute Прибыль is exact.
// - Reports/КредитПоКлиентам ObjectModule.bsl loads ОбщийЗадачи.ПоулчитьСтоимостьКлиентскогоЧаса() into
//   ВТ_СтоимостьКлиентскогоЧаса; the DCS query sums ВыставленоБезЛУВР = ЗадачиДляОплаты.КлиентскоеВремя / 60 *
//   СтоимостьКлиентскогоЧаса.Ставка when no ЛУВР line exists, and ВыставленоСЛУВР = БиллинговоеВремяКлиента / 60 *
//   Ставка when a ЛУВР line exists and its Статус is not Enum.СтатусыРасчетов.Оплачен; both are 0 otherwise.
//   HAVING keeps only clients with a positive column; grouping is by Клиент and the period filter is
//   Задача.БилинговаяДата. The implementation exposes billed = paid + (both columns), paid = paid LUVr amount, so
//   credit = billed - paid preserves the two confirmed columns exactly.
// - Reports/ДебетПоСотрудникам/Templates/.../Ext/Template.xml: a four-way UNION over participation roles using
//   ЗадачиДляОплаты and РасчетныйЛистПоЗадачам; ЗаработаноСРЛ = Сумма + СуммаБонусная + СуммаФиксированная when
//   the payslip exists and its Статус is not Enum.СтатусыРасчетовСотр.ОплатаПодтверждена (paid payslips contribute
//   0). Time-based fallbacks use the participation rates for rows without a payslip. Employee debit is therefore
//   earned - paid (paid = confirmed-paid payslip amounts), matching the report's debit intent; time-only fallbacks
//   are supplied by the payroll read model rather than re-derived here.
// - Reports/СтатусОплатЗадач (ObjectModule.bsl + DCS): non-ПолныеПрава users are forced onto their own
//   ТекущийСотрудник filter; the query returns task, task status, participation time and the payslip status
//   (СтатусРасчетногоЛиста), i.e. operational payment status with payroll detail. This confirms the manager
//   redaction rule: managers see operational payment rows while payroll fields stay redacted.
// - Reports/НеоплаченныеRFC: RFC/task list (Клиент, СтатусЗадачи, RFC, НаименованиеRFC, СтатусRFC, ОтветственныйRFC,
//   Задача) with no amounts; the dump's FROM lists two tables without a join predicate (legacy cartesian quirk).
//   The implementation keeps the confirmed row shape and the task-status filter but links RFC to its task instead of
//   reproducing the cartesian product (recorded deviation).
// - Reports/ОплаченныеRFCДляЗакрытия: ЛистУчета left-joined to Документ.Задание on ЛистУчета.Задания.Задание,
//   filtered by Задание.Статус = &Статус, selecting RFC, НаименованиеRFC, Описание, Система, Клиент, ДатаСоздания
//   and ЛУВР. Its operational meaning (paid LUVr whose linked RFC is still open) is the paid-for-closure view; the
//   dump's parameter is typed EnumRef.СтатусыИнцидента, a configuration inconsistency, so the view uses the
//   confirmed paid/closed operational state instead of an unrelated enum.
// - Documents/Задание.xml has Статус (Enum.СтатусыЗадания: Новый, ВРаботе, Выполнен, Просрочен, Удален,
//   Возвращен), ОплатаПоRFC and БиллинговаяДатаЗакрытия; Enums/СтатусыРасчетов.xml is exactly Черновик,
//   Согласование, Согласован, ВыставленСчет, Оплачен, НеОплачен; InformationRegisters/RFCДляОплаты.xml supplies
//   Клиент, ЛистУчета, СтатусЛУ and the billing times. Statuses are reused from M-031/M-032 public constants.
// - Contract refinement under the approved implementation policy: FINANCEVIEWS_INVALID_INPUT and
//   FINANCEVIEWS_POLICY_VIOLATION are kept and FINANCEVIEWS_RECONCILIATION_MISMATCH plus
//   FINANCEVIEWS_LEDGER_READ_FAILED were added so callers can act on each condition; purpose, scope, dependencies
//   and architecture are unchanged.
// - Authorization decisions: internal actors only; canonical 13-permission vocabulary enforced with non-canonical
//   permissions failing closed; revenue/margin/client-credit require payroll:read or rate:read; cost, employee debit
//   and reconciliation require payroll:read (M-030 financial reads also require it); payment status is full with
//   payroll:read, otherwise operational-only (payroll fields redacted) for the manager/administrator roles; client
//   actors are always denied.
// - The by-status payment view is a derived projection over the confirmed payment rows and canonical
//   Enum.СтатусыРасчетов vocabulary (the dump has no standalone by-status DCS report); it adds counts and exact
//   billed/paid sums of the same operational fields, never a new financial metric. Client-credit unratedRowCount
//   counts every filtered work row whose dated client rate is absent (no silent zero fallback); rows hidden by the
//   report's positive-credit HAVING still contribute to that integrity count. Employee debit keeps zero-debit
//   employees by default because the source report has no positive-only filter.
// - Deferred, never invented: the Маржа percentage (non-terminating exact division and the dump's Среднее total);
//   1C DCS appearance/formatting, variants and standard periods; PostgreSQL adapters (ports are wired by the
//   composition root); the dump's cartesian НеоплаченныеRFC join; statistics by project annotation/system/task type
//   and man-hour charts from the nearby reports; the current-rate (non-dated) client hour rate lookup replaced by the
//   confirmed M-013 effective-dated resolution; per-project client credit grouping (the dump groups by client only);
//   payroll time-based fallbacks for rows without a payslip (the payroll read model supplies the amount).
// - Implementation evidence: Bun tests, strict typecheck and canonical mygrace verify for V-M-033.
// END_CHANGE_SUMMARY

import {
  addDecimal,
  compareDecimal,
  decimalFromParts,
  parseDecimal,
  subtractDecimal,
  SYSTEM_CLOCK,
  toUtcTimestamp,
  type Clock,
  type DatabaseLogger,
  type Decimal,
  type UtcTimestamp,
} from "../../../data/src/foundation/index";
import type {
  LedgerActor,
  LedgerRegisterName,
  LedgerService,
  LedgerTransaction,
} from "../../../data/src/ledger/index";
import {
  TIMESHEET_STATUSES,
  type TimeSheetStatus,
} from "../billing/index";
import { PAYSLIP_STATUSES, type PayslipStatus } from "../payroll/index";

// ---------------------------------------------------------------------------
// Typed errors
// ---------------------------------------------------------------------------

export type FinanceViewsErrorCode =
  | "FINANCEVIEWS_INVALID_INPUT"
  | "FINANCEVIEWS_POLICY_VIOLATION"
  | "FINANCEVIEWS_RECONCILIATION_MISMATCH"
  | "FINANCEVIEWS_LEDGER_READ_FAILED";

/** Explicit reconciliation delta; tolerance is always exactly zero. */
export interface FinanceReconciliationDiagnostic {
  readonly stream: "income" | "expense";
  readonly viewTotal: Decimal;
  readonly ledgerTotal: Decimal;
  readonly difference: Decimal;
  readonly tolerance: Decimal;
}

export interface FinanceViewsErrorOptions {
  readonly field?: string;
  readonly cause?: unknown;
  readonly diagnostic?: FinanceReconciliationDiagnostic;
}

export class FinanceViewsError extends Error {
  readonly code: FinanceViewsErrorCode;
  readonly field: string | undefined;
  override readonly cause: unknown;
  readonly diagnostic: FinanceReconciliationDiagnostic | undefined;

  constructor(
    code: FinanceViewsErrorCode,
    message: string,
    options: FinanceViewsErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field;
    this.cause = options.cause;
    this.diagnostic = options.diagnostic;
  }
}

export function isFinanceViewsError(value: unknown): value is FinanceViewsError {
  return value instanceof FinanceViewsError;
}

function failInvalid(field: string, requirement: string): never {
  throw new FinanceViewsError(
    "FINANCEVIEWS_INVALID_INPUT",
    `${field} ${requirement}`,
    { field },
  );
}

function failPolicy(
  message: string,
  field = "actor",
  reason = "policy",
): never {
  throw new FinanceViewsError("FINANCEVIEWS_POLICY_VIOLATION", message, {
    field,
    cause: reason,
  });
}

function failLedgerRead(cause: unknown): never {
  throw new FinanceViewsError(
    "FINANCEVIEWS_LEDGER_READ_FAILED",
    "Posted ledger turnovers could not be read for reconciliation.",
    { field: "ledger", cause },
  );
}

function failMismatch(diagnostic: FinanceReconciliationDiagnostic): never {
  throw new FinanceViewsError(
    "FINANCEVIEWS_RECONCILIATION_MISMATCH",
    `${diagnostic.stream} totals do not reconcile to posted ledger movements.`,
    { field: diagnostic.stream, diagnostic, cause: diagnostic },
  );
}

// ---------------------------------------------------------------------------
// Canonical M-003 authority vocabulary (structurally mirrored)
// ---------------------------------------------------------------------------

/**
 * Exact canonical M-003 identity permission vocabulary. A value such as
 * finance:read or billing:read fails closed; this module never invents a
 * permission. Mirrored instead of imported because M-003 pulls Node-only
 * credential code into the module graph.
 */
export const FINANCE_VIEWS_PERMISSIONS = Object.freeze([
  "task:read",
  "task:create",
  "task:update",
  "task:comment",
  "task:assign",
  "project:read",
  "project:create",
  "project:update",
  "user:manage",
  "payroll:read",
  "rate:read",
  "taxId:read",
  "internalComment:read",
] as const);

export type FinanceViewsPermission = (typeof FINANCE_VIEWS_PERMISSIONS)[number];

const FINANCE_PERMISSION_SET: ReadonlySet<string> = new Set(
  FINANCE_VIEWS_PERMISSIONS,
);

/**
 * Canonical role grants mirror M-003 exactly (identical table to M-013/M-030/
 * M-032). An unknown role grants nothing, and an actor may only gain a
 * permission its canonical role already holds.
 */
const ROLE_PERMISSIONS: Readonly<
  Record<string, readonly FinanceViewsPermission[]>
> = Object.freeze({
  administrator: FINANCE_VIEWS_PERMISSIONS,
  manager: Object.freeze([
    "task:read",
    "task:create",
    "task:update",
    "task:comment",
    "task:assign",
    "project:read",
    "project:update",
    "rate:read",
    "internalComment:read",
  ] as const),
  responsible: Object.freeze([
    "task:read",
    "task:update",
    "task:comment",
  ] as const),
  executor: Object.freeze(["task:read", "task:update", "task:comment"] as const),
  initiator: Object.freeze(["task:read", "task:comment"] as const),
  curator: Object.freeze([
    "task:read",
    "task:update",
    "task:comment",
    "internalComment:read",
  ] as const),
  auditor: Object.freeze([
    "task:read",
    "project:read",
    "payroll:read",
    "rate:read",
    "taxId:read",
    "internalComment:read",
  ] as const),
  viewer: Object.freeze(["task:read", "project:read"] as const),
  client_administrator: Object.freeze([
    "task:read",
    "task:create",
    "task:comment",
    "project:read",
  ] as const),
  client_manager: Object.freeze([
    "task:read",
    "task:create",
    "task:comment",
    "project:read",
  ] as const),
  client_member: Object.freeze([
    "task:read",
    "task:create",
    "task:comment",
    "project:read",
  ] as const),
  client_viewer: Object.freeze(["task:read", "project:read"] as const),
});

/** Roles that may read operational payment status without payroll detail. */
export const FINANCE_PAYMENT_STATUS_ROLES = Object.freeze([
  "administrator",
  "manager",
] as const);

/**
 * Effective permission check: an explicit canonical grant or a grant held by a
 * canonical role. Callers never pass ad-hoc permissions (they are rejected
 * before this check).
 */
function actorHasPermission(
  actor: FinanceActor,
  permission: FinanceViewsPermission,
): boolean {
  if (actor.permissions.includes(permission)) {
    return true;
  }
  return actor.roles.some(
    (role) => ROLE_PERMISSIONS[role]?.includes(permission) === true,
  );
}

// ---------------------------------------------------------------------------
// Log markers (never include amounts, identities, dates or payloads)
// ---------------------------------------------------------------------------

export const FINANCE_LOG_MARKERS = Object.freeze({
  validateQuery: "[FinanceViews][FinanceQueryService][BLOCK_VALIDATE_QUERY]",
  authorize: "[FinanceViews][FinanceQueryService][BLOCK_AUTHORIZE]",
  revenue: "[FinanceViews][FinanceQueryService][BLOCK_CALCULATE_REVENUE]",
  cost: "[FinanceViews][FinanceQueryService][BLOCK_CALCULATE_COST]",
  margin: "[FinanceViews][ProfitMarginQuery][BLOCK_CALCULATE_MARGIN]",
  clientCredit: "[FinanceViews][ClientCreditQuery][BLOCK_CALCULATE_CREDIT]",
  employeeDebit: "[FinanceViews][FinanceQueryService][BLOCK_CALCULATE_DEBIT]",
  reconcile: "[FinanceViews][FinanceQueryService][BLOCK_RECONCILE_LEDGER]",
  filterStatus: "[FinanceViews][PaymentStatusService][BLOCK_FILTER_STATUS]",
  redactDetail: "[FinanceViews][PaymentStatusService][BLOCK_REDACT_DETAIL]",
});

// ---------------------------------------------------------------------------
// Confirmed dump constants
// ---------------------------------------------------------------------------

/** Exact zero tolerance required by the reconciliation contract. */
export const FINANCE_RECONCILIATION_TOLERANCE: Decimal = parseDecimal("0.00");

/** Money scale of the confirmed report columns (LUVr/РасчетныйЛист are 2-digit). */
export const FINANCE_MONEY_SCALE = 2;

/** M-030 register carrying billed/earned LUVr revenue (ПотериПоЛУВР). */
export const FINANCE_REVENUE_LEDGER_REGISTER: LedgerRegisterName =
  "ПотериПоЛУВР";
/** M-030 register carrying posted payroll cost (РасчетныйЛист). */
export const FINANCE_COST_LEDGER_REGISTER: LedgerRegisterName = "РасчетныйЛист";
/** Report revenue resource: ПотериПоЛУВР.Выставлено (the LUVr billed amount). */
export const FINANCE_REVENUE_LEDGER_RESOURCE = "Выставлено";
/** Report cost resources: РасчетныйЛист.Сумма + СуммаБонусная + СуммаФиксированная. */
export const FINANCE_COST_LEDGER_RESOURCES = Object.freeze([
  "Сумма",
  "СуммаБонусная",
  "СуммаФиксированная",
] as const);
/** Fallback business timezone, matching the confirmed Moscow-based delivery baseline. */
export const FINANCE_DEFAULT_BUSINESS_TIME_ZONE = "Europe/Moscow";

const ZERO = parseDecimal("0.00");
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ID_LENGTH = 200;

// ---------------------------------------------------------------------------
// Actors, periods and queries
// ---------------------------------------------------------------------------

export type FinanceActorKind = "internal" | "client";

export interface FinanceActor {
  readonly id: string;
  readonly kind: FinanceActorKind;
  /** Internal users carry the tenant id; client users carry their counterparty id. */
  readonly employerId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  /** Composition-root crosswalk to Catalog.Сотрудники; never authorizes by itself. */
  readonly employeeId: string | null;
}

/** Inclusive date-only business-date period (YYYY-MM-DD). */
export interface FinancePeriod {
  readonly from: string;
  readonly to: string;
}

/** Resolved UTC boundaries of a business-date period. */
export interface FinancePeriodWindow {
  readonly fromDate: string;
  readonly toDate: string;
  /** First instant of fromDate in the business timezone (inclusive). */
  readonly from: UtcTimestamp;
  /** First instant after toDate in the business timezone (exclusive). */
  readonly toExclusive: UtcTimestamp;
  readonly businessTimeZone: string;
}

export type FinanceViewStatus = "ok" | "no-data";
export type RevenueDimension = "period" | "client" | "project";
export type CostDimension = "period" | "employee" | "project";

export const REVENUE_DIMENSIONS = Object.freeze([
  "period",
  "client",
  "project",
] as const);
export const COST_DIMENSIONS = Object.freeze([
  "period",
  "employee",
  "project",
] as const);

export interface RevenueQuery {
  readonly period: FinancePeriod;
  /** Defaults to ["period", "client", "project"]. */
  readonly groupBy?: readonly RevenueDimension[] | undefined;
  readonly clientId?: string | undefined;
  readonly projectId?: string | undefined;
}

export interface CostQuery {
  readonly period: FinancePeriod;
  /** Defaults to ["period", "employee"]. */
  readonly groupBy?: readonly CostDimension[] | undefined;
  readonly clientId?: string | undefined;
  readonly projectId?: string | undefined;
  readonly employeeId?: string | undefined;
}

export interface MarginQuery {
  readonly period: FinancePeriod;
  /** Defaults to ["period", "client", "project"]. */
  readonly groupBy?: readonly RevenueDimension[] | undefined;
  readonly clientId?: string | undefined;
  readonly projectId?: string | undefined;
}

export interface ClientCreditQueryInput {
  readonly period: FinancePeriod;
  readonly clientId?: string | undefined;
  readonly projectId?: string | undefined;
  /** Defaults to false, matching the report's positive-credit HAVING clause. */
  readonly includeZero?: boolean | undefined;
}

export interface EmployeeDebitQuery {
  readonly period: FinancePeriod;
  readonly employeeId?: string | undefined;
  /** Defaults to true: the source report has no positive-only filter. */
  readonly includeZero?: boolean | undefined;
}

export interface PaymentStatusQuery {
  readonly period: FinancePeriod;
  readonly clientId?: string | undefined;
  readonly projectId?: string | undefined;
  /** Canonical Enum.СтатусыРасчетов subset; no-timesheet rows are excluded when set. */
  readonly statuses?: readonly TimeSheetStatus[] | undefined;
}

export interface ReconciliationQuery {
  readonly period: FinancePeriod;
  readonly clientId?: string | undefined;
  readonly projectId?: string | undefined;
}

// ---------------------------------------------------------------------------
// Read models supplied by injected ports
// ---------------------------------------------------------------------------

/** LUVr/ПотериПоЛУВР revenue row; the report filters on billingDate and groups on periodEnd. */
export interface FinanceRevenueRow {
  readonly tenantId: string;
  readonly billingDate: UtcTimestamp;
  readonly periodEnd: UtcTimestamp;
  readonly clientId: string;
  readonly projectId: string | null;
  readonly taskId: string;
  readonly billed: Decimal;
  readonly earned: Decimal;
}

/** Payroll cost row; cost is base (Сумма) + bonus (СуммаБонусная) + fixed (СуммаФиксированная). */
export interface FinanceCostRow {
  readonly tenantId: string;
  readonly periodEnd: UtcTimestamp;
  readonly clientId: string;
  readonly projectId: string | null;
  readonly taskId: string;
  readonly employeeId: string;
  readonly base: Decimal;
  readonly bonus: Decimal;
  readonly fixed: Decimal;
}

/** ЗадачиДляОплаты client work row used by the КредитПоКлиентам decomposition. */
export interface FinanceClientWorkRow {
  readonly tenantId: string;
  readonly billingDate: UtcTimestamp;
  readonly taskId: string;
  readonly clientId: string;
  readonly projectId: string | null;
  /** ЗадачиДляОплаты.КлиентскоеВремя in whole minutes. */
  readonly clientMinutes: bigint;
  /** ЗадачиДляОплаты.БиллинговоеВремяКлиента in whole minutes. */
  readonly billedClientMinutes: bigint;
  readonly hasTimesheet: boolean;
  readonly timesheetStatus: TimeSheetStatus | null;
  /** Billed amount of the paid LUVr attributed to this task (0 without one). */
  readonly paidAmount: Decimal;
}

/** ДебетПоСотрудникам row: earned amounts and already-paid (ОплатаПодтверждена) amounts. */
export interface FinanceEmployeeEarningRow {
  readonly tenantId: string;
  readonly occurredAt: UtcTimestamp;
  readonly employeeId: string;
  readonly earned: Decimal;
  readonly paid: Decimal;
}

/** Operational payment row with optional payroll detail (redacted for managers). */
export interface FinancePaymentRow {
  readonly tenantId: string;
  readonly billingDate: UtcTimestamp;
  readonly rfcId: string | null;
  readonly taskId: string;
  readonly clientId: string;
  readonly projectId: string | null;
  readonly timesheetStatus: TimeSheetStatus | null;
  readonly paid: boolean;
  readonly rfcClosed: boolean;
  readonly billed: Decimal;
  readonly paidAmount: Decimal;
  readonly paidAt: UtcTimestamp | null;
  readonly employeeId: string | null;
  readonly payrollStatus: PayslipStatus | null;
  readonly payrollAmount: Decimal | null;
}

/** Flat ledger turnover total for one register resource. */
export interface FinanceLedgerTurnoverRow {
  readonly register: LedgerRegisterName;
  readonly resource: string;
  readonly net: Decimal;
  readonly receipt: Decimal;
  readonly expense: Decimal;
  readonly lineCount: number;
}

export interface FinanceWindowQuery {
  readonly tenantId: string;
  readonly from: UtcTimestamp;
  readonly toExclusive: UtcTimestamp;
}

export interface FinanceClientRateQuery {
  readonly tenantId: string;
  readonly clientId: string;
  /** Date-only business date used by the effective-dated rate rule. */
  readonly businessDate: string;
}

export interface FinanceBillingPort {
  readonly listRevenueRows: (
    query: FinanceWindowQuery,
  ) => Promise<readonly FinanceRevenueRow[]>;
  readonly listClientWorkRows: (
    query: FinanceWindowQuery,
  ) => Promise<readonly FinanceClientWorkRow[]>;
  readonly listPaymentRows: (
    query: FinanceWindowQuery,
  ) => Promise<readonly FinancePaymentRow[]>;
}

export interface FinancePayrollPort {
  readonly listCostRows: (
    query: FinanceWindowQuery,
  ) => Promise<readonly FinanceCostRow[]>;
  readonly listEmployeeEarningRows: (
    query: FinanceWindowQuery,
  ) => Promise<readonly FinanceEmployeeEarningRow[]>;
}

export interface FinanceRatePort {
  readonly resolveClientHourRate: (
    query: FinanceClientRateQuery,
  ) => Promise<Decimal | null>;
}

export interface FinanceLedgerQuery extends FinanceWindowQuery {
  readonly clientId?: string | undefined;
  readonly projectId?: string | undefined;
}

export interface FinanceLedgerPort {
  readonly readTurnovers: (
    query: FinanceLedgerQuery,
  ) => Promise<readonly FinanceLedgerTurnoverRow[]>;
}

/** Opaque cache of validated raw read models; never stores authorized projections. */
export interface FinanceQueryCache {
  readonly get: (key: string) => unknown;
  readonly set: (key: string, value: unknown) => void;
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export interface RevenueGroup {
  readonly period: string | null;
  readonly clientId: string | null;
  readonly projectId: string | null;
  readonly billed: Decimal;
  readonly earned: Decimal;
  readonly lineCount: number;
}

export interface RevenueView {
  readonly status: FinanceViewStatus;
  readonly period: FinancePeriodWindow;
  readonly generatedAt: UtcTimestamp;
  readonly groupBy: readonly RevenueDimension[];
  readonly groups: readonly RevenueGroup[];
  readonly totals: Readonly<{
    billed: Decimal;
    earned: Decimal;
    lineCount: number;
  }>;
}

export interface CostGroup {
  readonly period: string | null;
  readonly employeeId: string | null;
  readonly projectId: string | null;
  readonly amount: Decimal;
  readonly lineCount: number;
}

export interface CostView {
  readonly status: FinanceViewStatus;
  readonly period: FinancePeriodWindow;
  readonly generatedAt: UtcTimestamp;
  readonly groupBy: readonly CostDimension[];
  readonly groups: readonly CostGroup[];
  readonly totals: Readonly<{ amount: Decimal; lineCount: number }>;
}

export interface MarginGroup {
  readonly period: string | null;
  readonly clientId: string | null;
  readonly projectId: string | null;
  readonly revenue: Decimal;
  readonly cost: Decimal;
  readonly profit: Decimal;
  readonly lineCount: number;
}

export interface MarginView {
  readonly status: FinanceViewStatus;
  readonly period: FinancePeriodWindow;
  readonly generatedAt: UtcTimestamp;
  readonly groupBy: readonly RevenueDimension[];
  readonly groups: readonly MarginGroup[];
  readonly totals: Readonly<{
    revenue: Decimal;
    cost: Decimal;
    profit: Decimal;
    lineCount: number;
  }>;
  /** Revenue tasks without a payroll cost row (the report's LEFT JOIN blank). */
  readonly unmatchedTaskCount: number;
}

export interface ClientCreditRow {
  readonly clientId: string;
  readonly billed: Decimal;
  readonly paid: Decimal;
  readonly credit: Decimal;
  readonly rowCount: number;
  readonly unratedRowCount: number;
}

export interface ClientCreditView {
  readonly status: FinanceViewStatus;
  readonly period: FinancePeriodWindow;
  readonly generatedAt: UtcTimestamp;
  readonly rows: readonly ClientCreditRow[];
  readonly totals: Readonly<{
    billed: Decimal;
    paid: Decimal;
    credit: Decimal;
    rowCount: number;
    unratedRowCount: number;
  }>;
}

export interface EmployeeDebitRow {
  readonly employeeId: string;
  readonly earned: Decimal;
  readonly paid: Decimal;
  readonly debit: Decimal;
  readonly rowCount: number;
}

export interface EmployeeDebitView {
  readonly status: FinanceViewStatus;
  readonly period: FinancePeriodWindow;
  readonly generatedAt: UtcTimestamp;
  readonly rows: readonly EmployeeDebitRow[];
  readonly totals: Readonly<{
    earned: Decimal;
    paid: Decimal;
    debit: Decimal;
    rowCount: number;
  }>;
}

export interface PaymentStatusRowView {
  readonly rfcId: string | null;
  readonly taskId: string;
  readonly clientId: string;
  readonly projectId: string | null;
  readonly timesheetStatus: TimeSheetStatus | null;
  readonly paid: boolean;
  readonly rfcClosed: boolean;
  readonly billed: Decimal;
  readonly paidAmount: Decimal;
  readonly paidAt: UtcTimestamp | null;
  readonly redacted: boolean;
  readonly employeeId: string | null;
  readonly payrollStatus: PayslipStatus | null;
  readonly payrollAmount: Decimal | null;
}

export interface PaymentStatusView {
  readonly status: FinanceViewStatus;
  readonly period: FinancePeriodWindow;
  readonly generatedAt: UtcTimestamp;
  readonly redacted: boolean;
  readonly rows: readonly PaymentStatusRowView[];
  readonly totals: Readonly<{ rowCount: number; billed: Decimal; paid: Decimal }>;
}

export interface PaymentStatusGroup {
  /** null means no LUVr document exists for the task (the report's ЕСТЬNULL status). */
  readonly status: TimeSheetStatus | null;
  readonly rowCount: number;
  readonly billed: Decimal;
  readonly paid: Decimal;
}

export interface PaymentStatusByStatusView {
  readonly status: FinanceViewStatus;
  readonly period: FinancePeriodWindow;
  readonly generatedAt: UtcTimestamp;
  readonly redacted: boolean;
  readonly groups: readonly PaymentStatusGroup[];
  readonly totals: Readonly<{ rowCount: number; billed: Decimal; paid: Decimal }>;
}

export interface ReconciliationStream {
  readonly stream: "income" | "expense";
  readonly viewTotal: Decimal;
  readonly ledgerTotal: Decimal;
  readonly difference: Decimal;
}

export interface ReconciliationView {
  readonly status: FinanceViewStatus;
  readonly period: FinancePeriodWindow;
  readonly generatedAt: UtcTimestamp;
  readonly income: ReconciliationStream;
  readonly expense: ReconciliationStream;
  /** Always exactly zero; any non-zero difference fails with a typed diagnostic. */
  readonly tolerance: Decimal;
  readonly reconciled: boolean;
  readonly ledgerLineCount: number;
}

// ---------------------------------------------------------------------------
// Service surface
// ---------------------------------------------------------------------------

export interface FinanceQueryService {
  readonly revenue: (
    actor: FinanceActor,
    query: RevenueQuery,
  ) => Promise<RevenueView>;
  readonly cost: (actor: FinanceActor, query: CostQuery) => Promise<CostView>;
  readonly margin: (
    actor: FinanceActor,
    query: MarginQuery,
  ) => Promise<MarginView>;
  readonly employeeDebit: (
    actor: FinanceActor,
    query: EmployeeDebitQuery,
  ) => Promise<EmployeeDebitView>;
  readonly reconcile: (
    actor: FinanceActor,
    query: ReconciliationQuery,
  ) => Promise<ReconciliationView>;
}

export interface ProfitMarginQuery {
  readonly calculateMargin: (
    actor: FinanceActor,
    query: MarginQuery,
  ) => Promise<MarginView>;
}

export interface ClientCreditQuery {
  readonly clientCredit: (
    actor: FinanceActor,
    query: ClientCreditQueryInput,
  ) => Promise<ClientCreditView>;
}

export interface PaymentStatusService {
  readonly listUnpaid: (
    actor: FinanceActor,
    query: PaymentStatusQuery,
  ) => Promise<PaymentStatusView>;
  readonly listPaidForClosure: (
    actor: FinanceActor,
    query: PaymentStatusQuery,
  ) => Promise<PaymentStatusView>;
  readonly byStatus: (
    actor: FinanceActor,
    query: PaymentStatusQuery,
  ) => Promise<PaymentStatusByStatusView>;
}

export interface FinanceViews {
  readonly queries: FinanceQueryService;
  readonly margin: ProfitMarginQuery;
  readonly clientCredit: ClientCreditQuery;
  readonly paymentStatus: PaymentStatusService;
  /** Resolved business-timezone window for a date-only period. */
  readonly resolvePeriod: (period: FinancePeriod) => FinancePeriodWindow;
}

export interface CreateFinanceViewsOptions {
  readonly billing: FinanceBillingPort;
  readonly payroll: FinancePayrollPort;
  readonly rates: FinanceRatePort;
  readonly ledger: FinanceLedgerPort;
  readonly clock?: Clock | undefined;
  readonly logger?: DatabaseLogger | undefined;
  readonly cache?: FinanceQueryCache | undefined;
  readonly businessTimeZone?: string | undefined;
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

function requireRecord(
  value: unknown,
  field: string,
): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    failInvalid(field, "must be an object.");
  }
  return value as Readonly<Record<string, unknown>>;
}

function requireBoundedString(
  value: unknown,
  field: string,
  maxLength = MAX_ID_LENGTH,
): string {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength) {
    failInvalid(field, `must be a non-empty string of at most ${maxLength} characters.`);
  }
  return value;
}

function optionalId(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return requireBoundedString(value, field);
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    failInvalid(field, "must be a boolean.");
  }
  return value;
}

function requireDecimal(value: unknown, field: string): Decimal {
  if (typeof value === "string") {
    try {
      return parseDecimal(value);
    } catch {
      failInvalid(field, "must be a plain exact decimal string.");
    }
  }
  try {
    compareDecimal(value as Decimal, ZERO);
  } catch {
    failInvalid(field, "must be an exact M-002 Decimal.");
  }
  return value as Decimal;
}

function requireNonNegativeDecimal(value: unknown, field: string): Decimal {
  const decimal = requireDecimal(value, field);
  if (compareDecimal(decimal, ZERO) < 0) {
    failInvalid(field, "must be non-negative.");
  }
  return decimal;
}

function requireMinutes(value: unknown, field: string): bigint {
  if (typeof value !== "bigint" || value < 0n || value > 10n ** 12n) {
    failInvalid(field, "must be a non-negative whole-minute bigint.");
  }
  return value;
}

function requireTimestamp(value: unknown, field: string): UtcTimestamp {
  try {
    return toUtcTimestamp(value);
  } catch {
    failInvalid(field, "must be a canonical ISO UTC timestamp.");
  }
}

function optionalTimestamp(
  value: unknown,
  field: string,
): UtcTimestamp | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireTimestamp(value, field);
}

function optionalString(value: unknown, field: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireBoundedString(value, field);
}

function requireDateOnly(value: unknown, field: string): string {
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) {
    failInvalid(field, "must be a YYYY-MM-DD business date.");
  }
  const [yearText = "", monthText = "", dayText = ""] = value.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    failInvalid(field, "must be a calendar business date.");
  }
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    failInvalid(field, "must be a real calendar business date.");
  }
  return value;
}

function requirePeriod(value: unknown): FinancePeriod {
  const record = requireRecord(value, "query.period");
  const from = requireDateOnly(record["from"], "query.period.from");
  const to = requireDateOnly(record["to"], "query.period.to");
  if (from > to) {
    failInvalid("query.period.from", "must not be later than query.period.to.");
  }
  return Object.freeze({ from, to });
}

function requireDimensionList<T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
  fallback: readonly T[],
): readonly T[] {
  if (value === undefined || value === null) {
    return Object.freeze([...fallback]);
  }
  if (!Array.isArray(value) || value.length === 0) {
    failInvalid(field, "must be a non-empty array of grouping dimensions.");
  }
  const allowedSet = new Set<string>(allowed);
  const seen = new Set<string>();
  const dimensions: T[] = [];
  for (const candidate of value) {
    if (typeof candidate !== "string" || !allowedSet.has(candidate)) {
      failInvalid(field, `contains an unsupported dimension; allowed: ${allowed.join(", ")}.`);
    }
    if (seen.has(candidate)) {
      failInvalid(field, "must not repeat a dimension.");
    }
    seen.add(candidate);
    dimensions.push(candidate as T);
  }
  return Object.freeze(dimensions);
}

function requireStatusList(
  value: unknown,
  field: string,
): readonly TimeSheetStatus[] | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Array.isArray(value) || value.length === 0) {
    failInvalid(field, "must be a non-empty array of canonical settlement statuses.");
  }
  const canonical = new Set<string>(TIMESHEET_STATUSES);
  const statuses: TimeSheetStatus[] = [];
  for (const candidate of value) {
    if (typeof candidate !== "string" || !canonical.has(candidate)) {
      failInvalid(field, "contains a non-canonical settlement status.");
    }
    statuses.push(candidate as TimeSheetStatus);
  }
  return Object.freeze(statuses);
}

function requireActor(value: unknown): FinanceActor {
  const record = requireRecord(value, "actor");
  const kind = record["kind"];
  if (kind !== "internal" && kind !== "client") {
    failInvalid("actor.kind", "must be internal or client.");
  }
  const id = requireBoundedString(record["id"], "actor.id");
  const employerId = requireBoundedString(
    record["employerId"],
    "actor.employerId",
  );
  const roles = requireStringArray(record["roles"], "actor.roles");
  const permissions = requireStringArray(
    record["permissions"],
    "actor.permissions",
  );
  const employeeId = optionalString(record["employeeId"], "actor.employeeId");
  for (const permission of permissions) {
    if (!FINANCE_PERMISSION_SET.has(permission)) {
      failPolicy(
        "actor.permissions contains a permission outside the canonical identity set.",
        "actor.permissions",
        "non-canonical-permission",
      );
    }
  }
  return Object.freeze({
    id,
    kind,
    employerId,
    roles,
    permissions,
    employeeId,
  });
}

function requireStringArray(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value)) {
    failInvalid(field, "must be an array.");
  }
  const values: string[] = [];
  for (const candidate of value) {
    values.push(requireBoundedString(candidate, field));
  }
  return Object.freeze(values);
}

function requireRevenueQuery(value: unknown): RevenueQuery {
  const record = requireRecord(value, "query");
  return Object.freeze({
    period: requirePeriod(record["period"]),
    groupBy: requireDimensionList(
      record["groupBy"],
      REVENUE_DIMENSIONS,
      "query.groupBy",
      ["period", "client", "project"],
    ),
    clientId: optionalId(record["clientId"], "query.clientId"),
    projectId: optionalId(record["projectId"], "query.projectId"),
  });
}

function requireCostQuery(value: unknown): CostQuery {
  const record = requireRecord(value, "query");
  return Object.freeze({
    period: requirePeriod(record["period"]),
    groupBy: requireDimensionList(
      record["groupBy"],
      COST_DIMENSIONS,
      "query.groupBy",
      ["period", "employee"],
    ),
    clientId: optionalId(record["clientId"], "query.clientId"),
    projectId: optionalId(record["projectId"], "query.projectId"),
    employeeId: optionalId(record["employeeId"], "query.employeeId"),
  });
}

function requireMarginQuery(value: unknown): MarginQuery {
  const record = requireRecord(value, "query");
  return Object.freeze({
    period: requirePeriod(record["period"]),
    groupBy: requireDimensionList(
      record["groupBy"],
      REVENUE_DIMENSIONS,
      "query.groupBy",
      ["period", "client", "project"],
    ),
    clientId: optionalId(record["clientId"], "query.clientId"),
    projectId: optionalId(record["projectId"], "query.projectId"),
  });
}

function requireClientCreditQuery(value: unknown): ClientCreditQueryInput {
  const record = requireRecord(value, "query");
  const includeZero = record["includeZero"];
  return Object.freeze({
    period: requirePeriod(record["period"]),
    clientId: optionalId(record["clientId"], "query.clientId"),
    projectId: optionalId(record["projectId"], "query.projectId"),
    includeZero:
      includeZero === undefined || includeZero === null
        ? false
        : requireBoolean(includeZero, "query.includeZero"),
  });
}

function requireEmployeeDebitQuery(value: unknown): EmployeeDebitQuery {
  const record = requireRecord(value, "query");
  const includeZero = record["includeZero"];
  return Object.freeze({
    period: requirePeriod(record["period"]),
    employeeId: optionalId(record["employeeId"], "query.employeeId"),
    includeZero:
      includeZero === undefined || includeZero === null
        ? true
        : requireBoolean(includeZero, "query.includeZero"),
  });
}

function requirePaymentStatusQuery(value: unknown): PaymentStatusQuery {
  const record = requireRecord(value, "query");
  return Object.freeze({
    period: requirePeriod(record["period"]),
    clientId: optionalId(record["clientId"], "query.clientId"),
    projectId: optionalId(record["projectId"], "query.projectId"),
    statuses: requireStatusList(record["statuses"], "query.statuses"),
  });
}

function requireReconciliationQuery(value: unknown): ReconciliationQuery {
  const record = requireRecord(value, "query");
  return Object.freeze({
    period: requirePeriod(record["period"]),
    clientId: optionalId(record["clientId"], "query.clientId"),
    projectId: optionalId(record["projectId"], "query.projectId"),
  });
}

// ---------------------------------------------------------------------------
// Read-model validation
// ---------------------------------------------------------------------------

function toRevenueRow(value: unknown): FinanceRevenueRow {
  const record = requireRecord(value, "revenueRow");
  return Object.freeze({
    tenantId: requireBoundedString(record["tenantId"], "revenueRow.tenantId"),
    billingDate: requireTimestamp(
      record["billingDate"],
      "revenueRow.billingDate",
    ),
    periodEnd: requireTimestamp(record["periodEnd"], "revenueRow.periodEnd"),
    clientId: requireBoundedString(record["clientId"], "revenueRow.clientId"),
    projectId: optionalString(record["projectId"], "revenueRow.projectId"),
    taskId: requireBoundedString(record["taskId"], "revenueRow.taskId"),
    billed: requireNonNegativeDecimal(record["billed"], "revenueRow.billed"),
    earned: requireNonNegativeDecimal(record["earned"], "revenueRow.earned"),
  });
}

function toCostRow(value: unknown): FinanceCostRow {
  const record = requireRecord(value, "costRow");
  return Object.freeze({
    tenantId: requireBoundedString(record["tenantId"], "costRow.tenantId"),
    periodEnd: requireTimestamp(record["periodEnd"], "costRow.periodEnd"),
    clientId: requireBoundedString(record["clientId"], "costRow.clientId"),
    projectId: optionalString(record["projectId"], "costRow.projectId"),
    taskId: requireBoundedString(record["taskId"], "costRow.taskId"),
    employeeId: requireBoundedString(
      record["employeeId"],
      "costRow.employeeId",
    ),
    base: requireNonNegativeDecimal(record["base"], "costRow.base"),
    bonus: requireNonNegativeDecimal(record["bonus"], "costRow.bonus"),
    fixed: requireNonNegativeDecimal(record["fixed"], "costRow.fixed"),
  });
}

function toClientWorkRow(value: unknown): FinanceClientWorkRow {
  const record = requireRecord(value, "clientWorkRow");
  const hasTimesheet = requireBoolean(
    record["hasTimesheet"],
    "clientWorkRow.hasTimesheet",
  );
  const rawStatus = record["timesheetStatus"];
  let timesheetStatus: TimeSheetStatus | null = null;
  if (rawStatus !== undefined && rawStatus !== null) {
    if (
      typeof rawStatus !== "string" ||
      !(TIMESHEET_STATUSES as readonly string[]).includes(rawStatus)
    ) {
      failInvalid(
        "clientWorkRow.timesheetStatus",
        "must be a canonical Enum.СтатусыРасчетов value or null.",
      );
    }
    timesheetStatus = rawStatus as TimeSheetStatus;
  }
  if (!hasTimesheet && timesheetStatus !== null) {
    failInvalid(
      "clientWorkRow.timesheetStatus",
      "must be null when no LUVr document exists.",
    );
  }
  return Object.freeze({
    tenantId: requireBoundedString(
      record["tenantId"],
      "clientWorkRow.tenantId",
    ),
    billingDate: requireTimestamp(
      record["billingDate"],
      "clientWorkRow.billingDate",
    ),
    taskId: requireBoundedString(record["taskId"], "clientWorkRow.taskId"),
    clientId: requireBoundedString(record["clientId"], "clientWorkRow.clientId"),
    projectId: optionalString(record["projectId"], "clientWorkRow.projectId"),
    clientMinutes: requireMinutes(
      record["clientMinutes"],
      "clientWorkRow.clientMinutes",
    ),
    billedClientMinutes: requireMinutes(
      record["billedClientMinutes"],
      "clientWorkRow.billedClientMinutes",
    ),
    hasTimesheet,
    timesheetStatus,
    paidAmount: requireNonNegativeDecimal(
      record["paidAmount"],
      "clientWorkRow.paidAmount",
    ),
  });
}

function toEmployeeEarningRow(value: unknown): FinanceEmployeeEarningRow {
  const record = requireRecord(value, "employeeEarningRow");
  return Object.freeze({
    tenantId: requireBoundedString(
      record["tenantId"],
      "employeeEarningRow.tenantId",
    ),
    occurredAt: requireTimestamp(
      record["occurredAt"],
      "employeeEarningRow.occurredAt",
    ),
    employeeId: requireBoundedString(
      record["employeeId"],
      "employeeEarningRow.employeeId",
    ),
    earned: requireNonNegativeDecimal(
      record["earned"],
      "employeeEarningRow.earned",
    ),
    paid: requireNonNegativeDecimal(
      record["paid"],
      "employeeEarningRow.paid",
    ),
  });
}

function toPaymentRow(value: unknown): FinancePaymentRow {
  const record = requireRecord(value, "paymentRow");
  const rawStatus = record["timesheetStatus"];
  let timesheetStatus: TimeSheetStatus | null = null;
  if (rawStatus !== undefined && rawStatus !== null) {
    if (
      typeof rawStatus !== "string" ||
      !(TIMESHEET_STATUSES as readonly string[]).includes(rawStatus)
    ) {
      failInvalid(
        "paymentRow.timesheetStatus",
        "must be a canonical Enum.СтатусыРасчетов value or null.",
      );
    }
    timesheetStatus = rawStatus as TimeSheetStatus;
  }
  const rawPayrollStatus = record["payrollStatus"];
  let payrollStatus: PayslipStatus | null = null;
  if (rawPayrollStatus !== undefined && rawPayrollStatus !== null) {
    if (
      typeof rawPayrollStatus !== "string" ||
      !(PAYSLIP_STATUSES as readonly string[]).includes(rawPayrollStatus)
    ) {
      failInvalid(
        "paymentRow.payrollStatus",
        "must be a canonical Enum.СтатусыРасчетовСотр value or null.",
      );
    }
    payrollStatus = rawPayrollStatus as PayslipStatus;
  }
  const rawPayrollAmount = record["payrollAmount"];
  const payrollAmount =
    rawPayrollAmount === undefined || rawPayrollAmount === null
      ? null
      : requireNonNegativeDecimal(
          rawPayrollAmount,
          "paymentRow.payrollAmount",
        );
  return Object.freeze({
    tenantId: requireBoundedString(record["tenantId"], "paymentRow.tenantId"),
    billingDate: requireTimestamp(
      record["billingDate"],
      "paymentRow.billingDate",
    ),
    rfcId: optionalString(record["rfcId"], "paymentRow.rfcId"),
    taskId: requireBoundedString(record["taskId"], "paymentRow.taskId"),
    clientId: requireBoundedString(record["clientId"], "paymentRow.clientId"),
    projectId: optionalString(record["projectId"], "paymentRow.projectId"),
    timesheetStatus,
    paid: requireBoolean(record["paid"], "paymentRow.paid"),
    rfcClosed: requireBoolean(record["rfcClosed"], "paymentRow.rfcClosed"),
    billed: requireNonNegativeDecimal(record["billed"], "paymentRow.billed"),
    paidAmount: requireNonNegativeDecimal(
      record["paidAmount"],
      "paymentRow.paidAmount",
    ),
    paidAt: optionalTimestamp(record["paidAt"], "paymentRow.paidAt"),
    employeeId: optionalString(record["employeeId"], "paymentRow.employeeId"),
    payrollStatus,
    payrollAmount,
  });
}

function isFinanceLedgerRegister(value: unknown): value is LedgerRegisterName {
  return (
    value === FINANCE_REVENUE_LEDGER_REGISTER ||
    value === FINANCE_COST_LEDGER_REGISTER
  );
}

function toLedgerTurnoverRow(value: unknown): FinanceLedgerTurnoverRow {
  const record = requireRecord(value, "ledgerTurnoverRow");
  const register = record["register"];
  if (typeof register !== "string" || !isFinanceLedgerRegister(register)) {
    failInvalid("ledgerTurnoverRow.register", "must be a confirmed finance register.");
  }
  return Object.freeze({
    register: register as LedgerRegisterName,
    resource: requireBoundedString(
      record["resource"],
      "ledgerTurnoverRow.resource",
    ),
    net: requireDecimal(record["net"], "ledgerTurnoverRow.net"),
    receipt: requireDecimal(record["receipt"], "ledgerTurnoverRow.receipt"),
    expense: requireDecimal(record["expense"], "ledgerTurnoverRow.expense"),
    lineCount: requireLineCount(record["lineCount"]),
  });
}

function requireLineCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    failInvalid("lineCount", "must be a non-negative integer.");
  }
  return value;
}

// ---------------------------------------------------------------------------
// Business-timezone helpers
// ---------------------------------------------------------------------------

function createZonedFormatter(timeZone: string): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      calendar: "gregory",
      numberingSystem: "latn",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    failInvalid(
      "options.businessTimeZone",
      "must be a valid IANA time zone.",
    );
  }
}

function zonedParts(
  formatter: Intl.DateTimeFormat,
  instant: Date,
): Readonly<{
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}> {
  const parts: Record<string, string> = {};
  for (const part of formatter.formatToParts(instant)) {
    if (part.type !== "literal") {
      parts[part.type] = part.value;
    }
  }
  const read = (name: string): number => {
    const raw = parts[name];
    const parsed = raw === undefined ? Number.NaN : Number(raw);
    if (!Number.isInteger(parsed)) {
      failInvalid("businessTimeZone", `did not return a valid ${name} part.`);
    }
    return parsed === 24 ? 0 : parsed;
  };
  return Object.freeze({
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour: read("hour"),
    minute: read("minute"),
    second: read("second"),
  });
}

function pad(value: number, length: number): string {
  return String(value).padStart(length, "0");
}

/**
 * First instant of a business date in the business timezone, expressed as a
 * canonical UTC timestamp. Iterates the zone offset so DST transitions cannot
 * shift the boundary; a skipped local midnight resolves to the first existing
 * instant of that date.
 */
function businessDateStartUtc(
  date: string,
  formatter: Intl.DateTimeFormat,
): UtcTimestamp {
  const [yearText = "", monthText = "", dayText = ""] = date.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const target = Date.UTC(year, month - 1, day, 0, 0, 0);
  let guess = target;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const parts = zonedParts(formatter, new Date(guess));
    const represented = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    );
    const delta = target - represented;
    if (delta === 0) {
      break;
    }
    guess += delta;
  }
  return toUtcTimestamp(new Date(guess));
}

function nextBusinessDate(date: string): string {
  const [yearText = "", monthText = "", dayText = ""] = date.split("-");
  const next = new Date(
    Date.UTC(Number(yearText), Number(monthText) - 1, Number(dayText) + 1),
  );
  return `${pad(next.getUTCFullYear(), 4)}-${pad(
    next.getUTCMonth() + 1,
    2,
  )}-${pad(next.getUTCDate(), 2)}`;
}

function businessMonthOf(
  instant: UtcTimestamp,
  formatter: Intl.DateTimeFormat,
): string {
  const parts = zonedParts(formatter, new Date(instant));
  return `${pad(parts.year, 4)}-${pad(parts.month, 2)}`;
}

function businessDateOf(
  instant: UtcTimestamp,
  formatter: Intl.DateTimeFormat,
): string {
  const parts = zonedParts(formatter, new Date(instant));
  return `${pad(parts.year, 4)}-${pad(parts.month, 2)}-${pad(parts.day, 2)}`;
}

function windowContains(
  instant: UtcTimestamp,
  window: FinancePeriodWindow,
): boolean {
  return instant >= window.from && instant < window.toExclusive;
}

// ---------------------------------------------------------------------------
// Exact-decimal helpers
// ---------------------------------------------------------------------------

/** Exact time * rate / 60 rounded once to the money scale. */
function moneyFromMinutesAndRate(minutes: bigint, rate: Decimal): Decimal {
  if (minutes === 0n) {
    return ZERO;
  }
  if (compareDecimal(rate, ZERO) < 0) {
    failInvalid("rate", "must be non-negative.");
  }
  const numerator = rate.coefficient * minutes;
  const denominator = 60n * 10n ** BigInt(rate.scale);
  const scaleFactor = 10n ** BigInt(FINANCE_MONEY_SCALE);
  const scaled = (numerator * scaleFactor) / denominator;
  const remainder = (numerator * scaleFactor) % denominator;
  const rounded = remainder * 2n >= denominator ? scaled + 1n : scaled;
  return decimalFromParts(rounded, FINANCE_MONEY_SCALE);
}

function costOf(row: FinanceCostRow): Decimal {
  return addDecimal(addDecimal(row.base, row.bonus), row.fixed);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareValues(
  left: readonly string[],
  right: readonly string[],
): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const result = compareText(left[index] ?? "", right[index] ?? "");
    if (result !== 0) {
      return result;
    }
  }
  return left.length - right.length;
}

function zeroIfEmpty(value: Decimal | undefined): Decimal {
  return value ?? ZERO;
}

// ---------------------------------------------------------------------------
// Authorization
// ---------------------------------------------------------------------------

type FinanceRequirement = "aggregate" | "payroll" | "reconcile" | "payment";

interface AuthorizedAccess {
  readonly tenantId: string;
  /** true when payroll detail may be disclosed. */
  readonly payrollDetail: boolean;
}

// START_BLOCK_AUTHORIZE
function authorize(
  actorValue: unknown,
  requirement: FinanceRequirement,
): AuthorizedAccess {
  const actor = requireActor(actorValue);
  if (actor.kind === "client") {
    failPolicy(
      "Client actors never receive finance data.",
      "actor.kind",
      "client-denied",
    );
  }
  const payrollRead = actorHasPermission(actor, "payroll:read");
  const rateRead = actorHasPermission(actor, "rate:read");
  if (requirement === "aggregate" && !(payrollRead || rateRead)) {
    failPolicy(
      "Finance aggregates require payroll:read or rate:read.",
      "actor.permissions",
      "permission-denied",
    );
  }
  if (
    (requirement === "payroll" || requirement === "reconcile") &&
    !payrollRead
  ) {
    failPolicy(
      "Payroll-level finance detail and ledger reconciliation require payroll:read.",
      "actor.permissions",
      "permission-denied",
    );
  }
  if (requirement === "payment" && !payrollRead) {
    const managerRole = actor.roles.some((role) =>
      (FINANCE_PAYMENT_STATUS_ROLES as readonly string[]).includes(role),
    );
    if (!managerRole) {
      failPolicy(
        "Operational payment status requires payroll:read or a manager role.",
        "actor.permissions",
        "permission-denied",
      );
    }
  }
  return Object.freeze({
    tenantId: actor.employerId,
    payrollDetail: payrollRead,
  });
}
// END_BLOCK_AUTHORIZE

// ---------------------------------------------------------------------------
// Composition root
// ---------------------------------------------------------------------------

// START_CONTRACT: createFinanceViews
// INPUTS: Injected read-only billing/payroll/rate/ledger ports, optional M-002 clock/logger, an optional raw read-model cache and an optional IANA business timezone.
// OUTPUTS: Frozen FinanceViews composing FinanceQueryService, ProfitMarginQuery, ClientCreditQuery and PaymentStatusService over exact decimals and business-timezone periods.
// ERRORS: FINANCEVIEWS_INVALID_INPUT for malformed options/ports/queries, FINANCEVIEWS_POLICY_VIOLATION for authorization denials and FINANCEVIEWS_RECONCILIATION_MISMATCH for a non-zero reconciliation difference.
// END_CONTRACT: createFinanceViews
export function createFinanceViews(
  options: CreateFinanceViewsOptions,
): FinanceViews {
  const record = requireRecord(options, "options");
  const billing = record["billing"] as FinanceBillingPort | undefined;
  if (
    billing === undefined ||
    billing === null ||
    typeof billing.listRevenueRows !== "function" ||
    typeof billing.listClientWorkRows !== "function" ||
    typeof billing.listPaymentRows !== "function"
  ) {
    failInvalid(
      "options.billing",
      "must implement listRevenueRows/listClientWorkRows/listPaymentRows.",
    );
  }
  const payroll = record["payroll"] as FinancePayrollPort | undefined;
  if (
    payroll === undefined ||
    payroll === null ||
    typeof payroll.listCostRows !== "function" ||
    typeof payroll.listEmployeeEarningRows !== "function"
  ) {
    failInvalid(
      "options.payroll",
      "must implement listCostRows/listEmployeeEarningRows.",
    );
  }
  const rates = record["rates"] as FinanceRatePort | undefined;
  if (
    rates === undefined ||
    rates === null ||
    typeof rates.resolveClientHourRate !== "function"
  ) {
    failInvalid("options.rates", "must implement resolveClientHourRate.");
  }
  const ledger = record["ledger"] as FinanceLedgerPort | undefined;
  if (
    ledger === undefined ||
    ledger === null ||
    typeof ledger.readTurnovers !== "function"
  ) {
    failInvalid("options.ledger", "must implement readTurnovers.");
  }
  const clockOption = record["clock"] as Clock | undefined;
  if (
    clockOption !== undefined &&
    clockOption !== null &&
    typeof clockOption.now !== "function"
  ) {
    failInvalid("options.clock", "must expose a now() function.");
  }
  const clock = clockOption ?? SYSTEM_CLOCK;
  const logger = record["logger"] as DatabaseLogger | undefined;
  if (
    logger !== undefined &&
    logger !== null &&
    typeof logger !== "object"
  ) {
    failInvalid("options.logger", "must be a logger object.");
  }
  const cache = record["cache"] as FinanceQueryCache | undefined;
  if (
    cache !== undefined &&
    cache !== null &&
    (typeof cache.get !== "function" || typeof cache.set !== "function")
  ) {
    failInvalid("options.cache", "must expose get() and set() functions.");
  }
  const timeZone =
    record["businessTimeZone"] === undefined ||
    record["businessTimeZone"] === null
      ? FINANCE_DEFAULT_BUSINESS_TIME_ZONE
      : requireBoundedString(
          record["businessTimeZone"],
          "options.businessTimeZone",
          128,
        );
  const formatter = createZonedFormatter(timeZone);

  const log = (marker: string): void => {
    try {
      logger?.info?.(marker);
    } catch {
      // Logging must never change query outcomes or expose an injected error.
    }
  };

  const resolvePeriod = (period: FinancePeriod): FinancePeriodWindow =>
    Object.freeze({
      fromDate: period.from,
      toDate: period.to,
      from: businessDateStartUtc(period.from, formatter),
      toExclusive: businessDateStartUtc(nextBusinessDate(period.to), formatter),
      businessTimeZone: timeZone,
    });

  const now = (): UtcTimestamp => toUtcTimestamp(clock.now());

  const cacheKey = (
    kind: string,
    tenantId: string,
    window: FinancePeriodWindow,
  ): string =>
    `finance:${kind}:${tenantId}:${window.from}:${window.toExclusive}`;

  const readCached = <TRow,>(
    kind: string,
    tenantId: string,
    window: FinancePeriodWindow,
    load: () => Promise<readonly TRow[]>,
    mapRow: (value: unknown) => TRow,
  ): Promise<readonly TRow[]> => {
    const key = cacheKey(kind, tenantId, window);
    const cached = cache?.get(key);
    if (cached !== undefined) {
      if (!Array.isArray(cached)) {
        failInvalid("cache", "returned a non-array read model.");
      }
      return Promise.resolve(
        Object.freeze(cached.map((row: unknown) => mapRow(row))),
      );
    }
    return load().then((rows) => {
      if (!Array.isArray(rows)) {
        failInvalid(`${kind}.rows`, "must be an array.");
      }
      const validated = Object.freeze(rows.map((row) => mapRow(row)));
      cache?.set(key, validated);
      return validated;
    });
  };

  const loadRevenueRows = (
    tenantId: string,
    window: FinancePeriodWindow,
  ): Promise<readonly FinanceRevenueRow[]> =>
    readCached(
      "revenue",
      tenantId,
      window,
      () =>
        billing.listRevenueRows({
          tenantId,
          from: window.from,
          toExclusive: window.toExclusive,
        }),
      toRevenueRow,
    );

  const loadCostRows = (
    tenantId: string,
    window: FinancePeriodWindow,
  ): Promise<readonly FinanceCostRow[]> =>
    readCached(
      "cost",
      tenantId,
      window,
      () =>
        payroll.listCostRows({
          tenantId,
          from: window.from,
          toExclusive: window.toExclusive,
        }),
      toCostRow,
    );

  const loadClientWorkRows = (
    tenantId: string,
    window: FinancePeriodWindow,
  ): Promise<readonly FinanceClientWorkRow[]> =>
    readCached(
      "client-work",
      tenantId,
      window,
      () =>
        billing.listClientWorkRows({
          tenantId,
          from: window.from,
          toExclusive: window.toExclusive,
        }),
      toClientWorkRow,
    );

  const loadEmployeeEarningRows = (
    tenantId: string,
    window: FinancePeriodWindow,
  ): Promise<readonly FinanceEmployeeEarningRow[]> =>
    readCached(
      "employee-earning",
      tenantId,
      window,
      () =>
        payroll.listEmployeeEarningRows({
          tenantId,
          from: window.from,
          toExclusive: window.toExclusive,
        }),
      toEmployeeEarningRow,
    );

  const loadPaymentRows = (
    tenantId: string,
    window: FinancePeriodWindow,
  ): Promise<readonly FinancePaymentRow[]> =>
    readCached(
      "payment",
      tenantId,
      window,
      () =>
        billing.listPaymentRows({
          tenantId,
          from: window.from,
          toExclusive: window.toExclusive,
        }),
      toPaymentRow,
    );

  // START_BLOCK_CALCULATE_REVENUE
  const revenue = async (
    actor: FinanceActor,
    queryValue: RevenueQuery,
  ): Promise<RevenueView> => {
    const access = authorize(actor, "aggregate");
    const query = requireRevenueQuery(queryValue);
    const window = resolvePeriod(query.period);
    log(FINANCE_LOG_MARKERS.validateQuery);
    const rows = await loadRevenueRows(access.tenantId, window);
    const dims = query.groupBy ?? Object.freeze(["period", "client", "project"] as const);
    const groups = new Map<
      string,
      {
        values: string[];
        billed: Decimal;
        earned: Decimal;
        lineCount: number;
      }
    >();
    let totalBilled = ZERO;
    let totalEarned = ZERO;
    let totalLines = 0;
    for (const row of rows) {
      if (row.tenantId !== access.tenantId) {
        continue;
      }
      if (!windowContains(row.billingDate, window)) {
        continue;
      }
      if (query.clientId !== undefined && row.clientId !== query.clientId) {
        continue;
      }
      if (query.projectId !== undefined && row.projectId !== query.projectId) {
        continue;
      }
      const values = dims.map((dimension) =>
        dimension === "period"
          ? businessMonthOf(row.periodEnd, formatter)
          : dimension === "client"
            ? row.clientId
            : (row.projectId ?? ""),
      );
      const key = values.join("\u0000");
      const group = groups.get(key) ?? {
        values,
        billed: ZERO,
        earned: ZERO,
        lineCount: 0,
      };
      group.billed = addDecimal(group.billed, row.billed);
      group.earned = addDecimal(group.earned, row.earned);
      group.lineCount += 1;
      groups.set(key, group);
      totalBilled = addDecimal(totalBilled, row.billed);
      totalEarned = addDecimal(totalEarned, row.earned);
      totalLines += 1;
    }
    const ordered = [...groups.values()].sort((left, right) =>
      compareValues(left.values, right.values),
    );
    const revenueGroups = Object.freeze(
      ordered.map((group) => {
        const valueOf = (dimension: RevenueDimension): string | null => {
          const index = dims.indexOf(dimension);
          return index < 0 ? null : (group.values[index] ?? null);
        };
        return Object.freeze({
          period: valueOf("period"),
          clientId: valueOf("client"),
          projectId: valueOf("project"),
          billed: group.billed,
          earned: group.earned,
          lineCount: group.lineCount,
        });
      }),
    );
    log(FINANCE_LOG_MARKERS.revenue);
    return Object.freeze({
      status: revenueGroups.length === 0 ? "no-data" : "ok",
      period: window,
      generatedAt: now(),
      groupBy: dims,
      groups: revenueGroups,
      totals: Object.freeze({
        billed: totalBilled,
        earned: totalEarned,
        lineCount: totalLines,
      }),
    });
  };
  // END_BLOCK_CALCULATE_REVENUE

  // START_BLOCK_CALCULATE_COST
  const cost = async (
    actor: FinanceActor,
    queryValue: CostQuery,
  ): Promise<CostView> => {
    const access = authorize(actor, "payroll");
    const query = requireCostQuery(queryValue);
    const window = resolvePeriod(query.period);
    log(FINANCE_LOG_MARKERS.validateQuery);
    const rows = await loadCostRows(access.tenantId, window);
    const dims = query.groupBy ?? Object.freeze(["period", "employee"] as const);
    const groups = new Map<
      string,
      { values: string[]; amount: Decimal; lineCount: number }
    >();
    let totalAmount = ZERO;
    let totalLines = 0;
    for (const row of rows) {
      if (row.tenantId !== access.tenantId) {
        continue;
      }
      if (!windowContains(row.periodEnd, window)) {
        continue;
      }
      if (query.clientId !== undefined && row.clientId !== query.clientId) {
        continue;
      }
      if (query.projectId !== undefined && row.projectId !== query.projectId) {
        continue;
      }
      if (query.employeeId !== undefined && row.employeeId !== query.employeeId) {
        continue;
      }
      const values = dims.map((dimension) =>
        dimension === "period"
          ? businessMonthOf(row.periodEnd, formatter)
          : dimension === "employee"
            ? row.employeeId
            : (row.projectId ?? ""),
      );
      const key = values.join("\u0000");
      const amount = costOf(row);
      const group = groups.get(key) ?? {
        values,
        amount: ZERO,
        lineCount: 0,
      };
      group.amount = addDecimal(group.amount, amount);
      group.lineCount += 1;
      groups.set(key, group);
      totalAmount = addDecimal(totalAmount, amount);
      totalLines += 1;
    }
    const ordered = [...groups.values()].sort((left, right) =>
      compareValues(left.values, right.values),
    );
    const costGroups = Object.freeze(
      ordered.map((group) => {
        const valueOf = (dimension: CostDimension): string | null => {
          const index = dims.indexOf(dimension);
          return index < 0 ? null : (group.values[index] ?? null);
        };
        return Object.freeze({
          period: valueOf("period"),
          employeeId: valueOf("employee"),
          projectId: valueOf("project"),
          amount: group.amount,
          lineCount: group.lineCount,
        });
      }),
    );
    log(FINANCE_LOG_MARKERS.cost);
    return Object.freeze({
      status: costGroups.length === 0 ? "no-data" : "ok",
      period: window,
      generatedAt: now(),
      groupBy: dims,
      groups: costGroups,
      totals: Object.freeze({ amount: totalAmount, lineCount: totalLines }),
    });
  };
  // END_BLOCK_CALCULATE_COST

  const computeMargin = async (
    queryValue: MarginQuery,
    access: AuthorizedAccess,
  ): Promise<MarginView> => {
    const query = requireMarginQuery(queryValue);
    const window = resolvePeriod(query.period);
    const [revenueRows, costRows] = await Promise.all([
      loadRevenueRows(access.tenantId, window),
      loadCostRows(access.tenantId, window),
    ]);
    const costByTask = new Map<string, Decimal>();
    for (const row of costRows) {
      if (row.tenantId !== access.tenantId) {
        continue;
      }
      if (!windowContains(row.periodEnd, window)) {
        continue;
      }
      if (query.clientId !== undefined && row.clientId !== query.clientId) {
        continue;
      }
      if (query.projectId !== undefined && row.projectId !== query.projectId) {
        continue;
      }
      const current = costByTask.get(row.taskId);
      costByTask.set(
        row.taskId,
        current === undefined ? costOf(row) : addDecimal(current, costOf(row)),
      );
    }
    const dims = query.groupBy ?? Object.freeze(["period", "client", "project"] as const);
    const groups = new Map<
      string,
      {
        values: string[];
        revenue: Decimal;
        cost: Decimal;
        profit: Decimal;
        lineCount: number;
      }
    >();
    let totalRevenue = ZERO;
    let totalCost = ZERO;
    let totalProfit = ZERO;
    let totalLines = 0;
    let unmatchedTaskCount = 0;
    for (const row of revenueRows) {
      if (row.tenantId !== access.tenantId) {
        continue;
      }
      if (!windowContains(row.billingDate, window)) {
        continue;
      }
      if (query.clientId !== undefined && row.clientId !== query.clientId) {
        continue;
      }
      if (query.projectId !== undefined && row.projectId !== query.projectId) {
        continue;
      }
      const matchedCost = costByTask.get(row.taskId);
      const rowCost = zeroIfEmpty(matchedCost);
      if (matchedCost === undefined && compareDecimal(row.billed, ZERO) !== 0) {
        unmatchedTaskCount += 1;
      }
      const profit = subtractDecimal(row.billed, rowCost);
      const values = dims.map((dimension) =>
        dimension === "period"
          ? businessMonthOf(row.periodEnd, formatter)
          : dimension === "client"
            ? row.clientId
            : (row.projectId ?? ""),
      );
      const key = values.join("\u0000");
      const group = groups.get(key) ?? {
        values,
        revenue: ZERO,
        cost: ZERO,
        profit: ZERO,
        lineCount: 0,
      };
      group.revenue = addDecimal(group.revenue, row.billed);
      group.cost = addDecimal(group.cost, rowCost);
      group.profit = addDecimal(group.profit, profit);
      group.lineCount += 1;
      groups.set(key, group);
      totalRevenue = addDecimal(totalRevenue, row.billed);
      totalCost = addDecimal(totalCost, rowCost);
      totalProfit = addDecimal(totalProfit, profit);
      totalLines += 1;
    }
    const ordered = [...groups.values()].sort((left, right) =>
      compareValues(left.values, right.values),
    );
    const marginGroups = Object.freeze(
      ordered.map((group) => {
        const valueOf = (dimension: RevenueDimension): string | null => {
          const index = dims.indexOf(dimension);
          return index < 0 ? null : (group.values[index] ?? null);
        };
        return Object.freeze({
          period: valueOf("period"),
          clientId: valueOf("client"),
          projectId: valueOf("project"),
          revenue: group.revenue,
          cost: group.cost,
          profit: group.profit,
          lineCount: group.lineCount,
        });
      }),
    );
    log(FINANCE_LOG_MARKERS.margin);
    return Object.freeze({
      status: marginGroups.length === 0 ? "no-data" : "ok",
      period: window,
      generatedAt: now(),
      groupBy: dims,
      groups: marginGroups,
      totals: Object.freeze({
        revenue: totalRevenue,
        cost: totalCost,
        profit: totalProfit,
        lineCount: totalLines,
      }),
      unmatchedTaskCount,
    });
  };

  // START_BLOCK_CALCULATE_MARGIN
  const margin = async (
    actor: FinanceActor,
    queryValue: MarginQuery,
  ): Promise<MarginView> => {
    const access = authorize(actor, "aggregate");
    log(FINANCE_LOG_MARKERS.validateQuery);
    return computeMargin(queryValue, access);
  };
  // END_BLOCK_CALCULATE_MARGIN

  // START_BLOCK_CALCULATE_CREDIT
  const clientCredit = async (
    actor: FinanceActor,
    queryValue: ClientCreditQueryInput,
  ): Promise<ClientCreditView> => {
    const access = authorize(actor, "aggregate");
    const query = requireClientCreditQuery(queryValue);
    const window = resolvePeriod(query.period);
    log(FINANCE_LOG_MARKERS.validateQuery);
    const rows = await loadClientWorkRows(access.tenantId, window);
    const rateCache = new Map<string, Decimal | null>();
    const resolveRate = async (
      clientId: string,
      businessDate: string,
    ): Promise<Decimal | null> => {
      const key = `${clientId}\u0000${businessDate}`;
      if (rateCache.has(key)) {
        return rateCache.get(key) ?? null;
      }
      const rate = await rates.resolveClientHourRate({
        tenantId: access.tenantId,
        clientId,
        businessDate,
      });
      const resolved =
        rate === null || rate === undefined
          ? null
          : requireNonNegativeDecimal(rate, "rate");
      rateCache.set(key, resolved);
      return resolved;
    };
    const groups = new Map<
      string,
      {
        clientId: string;
        billed: Decimal;
        paid: Decimal;
        rowCount: number;
        unratedRowCount: number;
      }
    >();
    let totalBilled = ZERO;
    let totalPaid = ZERO;
    let totalUnrated = 0;
    for (const row of rows) {
      if (row.tenantId !== access.tenantId) {
        continue;
      }
      if (!windowContains(row.billingDate, window)) {
        continue;
      }
      if (query.clientId !== undefined && row.clientId !== query.clientId) {
        continue;
      }
      if (query.projectId !== undefined && row.projectId !== query.projectId) {
        continue;
      }
      const isPaid = row.hasTimesheet && row.timesheetStatus === "Оплачен";
      let billed = ZERO;
      let paid = ZERO;
      let unrated = false;
      if (isPaid) {
        billed = row.paidAmount;
        paid = row.paidAmount;
      } else {
        const businessDate = businessDateOf(row.billingDate, formatter);
        const rate = await resolveRate(row.clientId, businessDate);
        if (rate === null) {
          unrated = true;
        } else {
          const minutes = row.hasTimesheet
            ? row.billedClientMinutes
            : row.clientMinutes;
          billed = moneyFromMinutesAndRate(minutes, rate);
        }
      }
      const group = groups.get(row.clientId) ?? {
        clientId: row.clientId,
        billed: ZERO,
        paid: ZERO,
        rowCount: 0,
        unratedRowCount: 0,
      };
      group.billed = addDecimal(group.billed, billed);
      group.paid = addDecimal(group.paid, paid);
      group.rowCount += 1;
      if (unrated) {
        group.unratedRowCount += 1;
        totalUnrated += 1;
      }
      groups.set(row.clientId, group);
      totalBilled = addDecimal(totalBilled, billed);
      totalPaid = addDecimal(totalPaid, paid);
    }
    const creditRows = [...groups.values()]
      .map((group) =>
        Object.freeze({
          clientId: group.clientId,
          billed: group.billed,
          paid: group.paid,
          credit: subtractDecimal(group.billed, group.paid),
          rowCount: group.rowCount,
          unratedRowCount: group.unratedRowCount,
        }),
      )
      .filter(
        (group) =>
          query.includeZero === true ||
          compareDecimal(group.credit, ZERO) > 0,
      )
      .sort((left, right) => compareText(left.clientId, right.clientId));
    const visibleRows = Object.freeze(creditRows);
    const visibleBilled = visibleRows.reduce(
      (total, row) => addDecimal(total, row.billed),
      ZERO,
    );
    const visiblePaid = visibleRows.reduce(
      (total, row) => addDecimal(total, row.paid),
      ZERO,
    );
    const visibleCredits = visibleRows.reduce(
      (total, row) => addDecimal(total, row.credit),
      ZERO,
    );
    log(FINANCE_LOG_MARKERS.clientCredit);
    return Object.freeze({
      status: visibleRows.length === 0 ? "no-data" : "ok",
      period: window,
      generatedAt: now(),
      rows: visibleRows,
      totals: Object.freeze({
        billed: query.includeZero === true ? totalBilled : visibleBilled,
        paid: query.includeZero === true ? totalPaid : visiblePaid,
        credit:
          query.includeZero === true
            ? subtractDecimal(totalBilled, totalPaid)
            : visibleCredits,
        rowCount: visibleRows.length,
        unratedRowCount: totalUnrated,
      }),
    });
  };
  // END_BLOCK_CALCULATE_CREDIT

  // START_BLOCK_CALCULATE_DEBIT
  const employeeDebit = async (
    actor: FinanceActor,
    queryValue: EmployeeDebitQuery,
  ): Promise<EmployeeDebitView> => {
    const access = authorize(actor, "payroll");
    const query = requireEmployeeDebitQuery(queryValue);
    const window = resolvePeriod(query.period);
    log(FINANCE_LOG_MARKERS.validateQuery);
    const rows = await loadEmployeeEarningRows(access.tenantId, window);
    const groups = new Map<
      string,
      { employeeId: string; earned: Decimal; paid: Decimal; rowCount: number }
    >();
    let totalEarned = ZERO;
    let totalPaid = ZERO;
    let totalRows = 0;
    for (const row of rows) {
      if (row.tenantId !== access.tenantId) {
        continue;
      }
      if (!windowContains(row.occurredAt, window)) {
        continue;
      }
      if (query.employeeId !== undefined && row.employeeId !== query.employeeId) {
        continue;
      }
      const group = groups.get(row.employeeId) ?? {
        employeeId: row.employeeId,
        earned: ZERO,
        paid: ZERO,
        rowCount: 0,
      };
      group.earned = addDecimal(group.earned, row.earned);
      group.paid = addDecimal(group.paid, row.paid);
      group.rowCount += 1;
      groups.set(row.employeeId, group);
      totalEarned = addDecimal(totalEarned, row.earned);
      totalPaid = addDecimal(totalPaid, row.paid);
      totalRows += 1;
    }
    const debitRows = Object.freeze(
      [...groups.values()]
        .map((group) =>
          Object.freeze({
            employeeId: group.employeeId,
            earned: group.earned,
            paid: group.paid,
            debit: subtractDecimal(group.earned, group.paid),
            rowCount: group.rowCount,
          }),
        )
        .filter(
          (row) =>
            query.includeZero === true ||
            compareDecimal(row.debit, ZERO) !== 0 ||
            compareDecimal(row.earned, ZERO) !== 0,
        )
        .sort((left, right) => compareText(left.employeeId, right.employeeId)),
    );
    const visibleEarned = debitRows.reduce(
      (total, row) => addDecimal(total, row.earned),
      ZERO,
    );
    const visiblePaid = debitRows.reduce(
      (total, row) => addDecimal(total, row.paid),
      ZERO,
    );
    log(FINANCE_LOG_MARKERS.employeeDebit);
    return Object.freeze({
      status: debitRows.length === 0 ? "no-data" : "ok",
      period: window,
      generatedAt: now(),
      rows: debitRows,
      totals: Object.freeze({
        earned: query.includeZero === true ? totalEarned : visibleEarned,
        paid: query.includeZero === true ? totalPaid : visiblePaid,
        debit: subtractDecimal(
          query.includeZero === true ? totalEarned : visibleEarned,
          query.includeZero === true ? totalPaid : visiblePaid,
        ),
        rowCount: query.includeZero === true ? totalRows : debitRows.length,
      }),
    });
  };
  // END_BLOCK_CALCULATE_DEBIT

  // START_BLOCK_RECONCILE_LEDGER
  const reconcile = async (
    actor: FinanceActor,
    queryValue: ReconciliationQuery,
  ): Promise<ReconciliationView> => {
    const access = authorize(actor, "reconcile");
    const query = requireReconciliationQuery(queryValue);
    const window = resolvePeriod(query.period);
    log(FINANCE_LOG_MARKERS.validateQuery);
    const [revenueRows, costRows, ledgerRows] = await Promise.all([
      loadRevenueRows(access.tenantId, window),
      loadCostRows(access.tenantId, window),
      ledger
        .readTurnovers({
          tenantId: access.tenantId,
          from: window.from,
          toExclusive: window.toExclusive,
          ...(query.clientId === undefined
            ? {}
            : { clientId: query.clientId }),
          ...(query.projectId === undefined
            ? {}
            : { projectId: query.projectId }),
        })
        .then((rows) => {
          if (!Array.isArray(rows)) {
            failInvalid("ledger.rows", "must be an array.");
          }
          // The ledger port returns every posted register; reconciliation consumes only the confirmed
          // finance registers and ignores the operational ones (payment/detail registers) by design.
          const financeRows = rows.filter((row) => {
            const register = (row as { register?: unknown }).register;
            return typeof register === "string" && isFinanceLedgerRegister(register);
          });
          return Object.freeze(financeRows.map((row) => toLedgerTurnoverRow(row)));
        })
        .catch((error: unknown) => {
          if (isFinanceViewsError(error)) {
            throw error;
          }
          failLedgerRead(error);
        }),
    ]);
    let viewIncome = ZERO;
    for (const row of revenueRows) {
      if (row.tenantId !== access.tenantId) {
        continue;
      }
      if (!windowContains(row.billingDate, window)) {
        continue;
      }
      if (query.clientId !== undefined && row.clientId !== query.clientId) {
        continue;
      }
      if (query.projectId !== undefined && row.projectId !== query.projectId) {
        continue;
      }
      viewIncome = addDecimal(viewIncome, row.billed);
    }
    let viewExpense = ZERO;
    for (const row of costRows) {
      if (row.tenantId !== access.tenantId) {
        continue;
      }
      if (!windowContains(row.periodEnd, window)) {
        continue;
      }
      if (query.clientId !== undefined && row.clientId !== query.clientId) {
        continue;
      }
      if (query.projectId !== undefined && row.projectId !== query.projectId) {
        continue;
      }
      viewExpense = addDecimal(viewExpense, costOf(row));
    }
    let ledgerIncome = ZERO;
    let ledgerExpense = ZERO;
    const ledgerLinesByRegister = new Map<LedgerRegisterName, number>();
    for (const row of ledgerRows) {
      if (row.register === FINANCE_REVENUE_LEDGER_REGISTER) {
        if (row.resource === FINANCE_REVENUE_LEDGER_RESOURCE) {
          ledgerIncome = addDecimal(ledgerIncome, row.net);
          ledgerLinesByRegister.set(row.register, row.lineCount);
        }
        continue;
      }
      if (
        (FINANCE_COST_LEDGER_RESOURCES as readonly string[]).includes(
          row.resource,
        )
      ) {
        ledgerExpense = addDecimal(ledgerExpense, row.net);
        ledgerLinesByRegister.set(row.register, row.lineCount);
      }
    }
    let ledgerLineCount = 0;
    for (const lineCount of ledgerLinesByRegister.values()) {
      ledgerLineCount += lineCount;
    }
    const incomeDifference = subtractDecimal(viewIncome, ledgerIncome);
    const expenseDifference = subtractDecimal(viewExpense, ledgerExpense);
    const tolerance = FINANCE_RECONCILIATION_TOLERANCE;
    const incomeDiagnostic: FinanceReconciliationDiagnostic = Object.freeze({
      stream: "income",
      viewTotal: viewIncome,
      ledgerTotal: ledgerIncome,
      difference: incomeDifference,
      tolerance,
    });
    if (compareDecimal(incomeDifference, tolerance) !== 0) {
      failMismatch(incomeDiagnostic);
    }
    const expenseDiagnostic: FinanceReconciliationDiagnostic = Object.freeze({
      stream: "expense",
      viewTotal: viewExpense,
      ledgerTotal: ledgerExpense,
      difference: expenseDifference,
      tolerance,
    });
    if (compareDecimal(expenseDifference, tolerance) !== 0) {
      failMismatch(expenseDiagnostic);
    }
    log(FINANCE_LOG_MARKERS.reconcile);
    const noData =
      compareDecimal(viewIncome, ZERO) === 0 &&
      compareDecimal(viewExpense, ZERO) === 0 &&
      ledgerLineCount === 0;
    return Object.freeze({
      status: noData ? "no-data" : "ok",
      period: window,
      generatedAt: now(),
      income: Object.freeze({
        stream: "income" as const,
        viewTotal: viewIncome,
        ledgerTotal: ledgerIncome,
        difference: incomeDifference,
      }),
      expense: Object.freeze({
        stream: "expense" as const,
        viewTotal: viewExpense,
        ledgerTotal: ledgerExpense,
        difference: expenseDifference,
      }),
      tolerance,
      reconciled: true,
      ledgerLineCount,
    });
  };
  // END_BLOCK_RECONCILE_LEDGER

  // START_BLOCK_FILTER_STATUS
  const loadAuthorizedPaymentRows = async (
    actor: FinanceActor,
    queryValue: PaymentStatusQuery,
  ): Promise<{
    readonly window: FinancePeriodWindow;
    readonly redacted: boolean;
    readonly rows: readonly FinancePaymentRow[];
  }> => {
    const access = authorize(actor, "payment");
    const query = requirePaymentStatusQuery(queryValue);
    const window = resolvePeriod(query.period);
    log(FINANCE_LOG_MARKERS.validateQuery);
    const loaded = await loadPaymentRows(access.tenantId, window);
    const statuses =
      query.statuses === undefined ? undefined : new Set(query.statuses);
    const rows = loaded.filter((row) => {
      if (row.tenantId !== access.tenantId) {
        return false;
      }
      if (!windowContains(row.billingDate, window)) {
        return false;
      }
      if (query.clientId !== undefined && row.clientId !== query.clientId) {
        return false;
      }
      if (query.projectId !== undefined && row.projectId !== query.projectId) {
        return false;
      }
      if (statuses !== undefined) {
        if (row.timesheetStatus === null) {
          return false;
        }
        return statuses.has(row.timesheetStatus);
      }
      return true;
    });
    return {
      window,
      redacted: !access.payrollDetail,
      rows,
    };
  };

  const projectPaymentRow = (
    row: FinancePaymentRow,
    redacted: boolean,
  ): PaymentStatusRowView =>
    Object.freeze({
      rfcId: row.rfcId,
      taskId: row.taskId,
      clientId: row.clientId,
      projectId: row.projectId,
      timesheetStatus: row.timesheetStatus,
      paid: row.paid,
      rfcClosed: row.rfcClosed,
      billed: row.billed,
      paidAmount: row.paidAmount,
      paidAt: row.paidAt,
      redacted,
      employeeId: redacted ? null : row.employeeId,
      payrollStatus: redacted ? null : row.payrollStatus,
      payrollAmount: redacted ? null : row.payrollAmount,
    });

  const sortPaymentRows = (
    left: FinancePaymentRow,
    right: FinancePaymentRow,
  ): number =>
    compareText(left.clientId, right.clientId) ||
    compareText(left.projectId ?? "", right.projectId ?? "") ||
    compareText(left.taskId, right.taskId) ||
    compareText(left.rfcId ?? "", right.rfcId ?? "") ||
    compareText(
      left.timesheetStatus ?? "",
      right.timesheetStatus ?? "",
    );

  const buildPaymentView = (
    window: FinancePeriodWindow,
    redacted: boolean,
    rows: readonly FinancePaymentRow[],
  ): PaymentStatusView => {
    const ordered = [...rows].sort(sortPaymentRows);
    const viewRows = Object.freeze(
      ordered.map((row) => projectPaymentRow(row, redacted)),
    );
    let billed = ZERO;
    let paid = ZERO;
    for (const row of ordered) {
      billed = addDecimal(billed, row.billed);
      paid = addDecimal(paid, row.paidAmount);
    }
    if (redacted) {
      log(FINANCE_LOG_MARKERS.redactDetail);
    }
    log(FINANCE_LOG_MARKERS.filterStatus);
    return Object.freeze({
      status: viewRows.length === 0 ? "no-data" : "ok",
      period: window,
      generatedAt: now(),
      redacted,
      rows: viewRows,
      totals: Object.freeze({
        rowCount: viewRows.length,
        billed,
        paid,
      }),
    });
  };

  const listUnpaid = async (
    actor: FinanceActor,
    queryValue: PaymentStatusQuery,
  ): Promise<PaymentStatusView> => {
    const context = await loadAuthorizedPaymentRows(actor, queryValue);
    return buildPaymentView(
      context.window,
      context.redacted,
      context.rows.filter((row) => !row.paid),
    );
  };

  const listPaidForClosure = async (
    actor: FinanceActor,
    queryValue: PaymentStatusQuery,
  ): Promise<PaymentStatusView> => {
    const context = await loadAuthorizedPaymentRows(actor, queryValue);
    return buildPaymentView(
      context.window,
      context.redacted,
      context.rows.filter((row) => row.paid && !row.rfcClosed),
    );
  };

  const byStatus = async (
    actor: FinanceActor,
    queryValue: PaymentStatusQuery,
  ): Promise<PaymentStatusByStatusView> => {
    const context = await loadAuthorizedPaymentRows(actor, queryValue);
    const groups = new Map<
      string,
      { status: TimeSheetStatus | null; rowCount: number; billed: Decimal; paid: Decimal }
    >();
    for (const row of context.rows) {
      const key = row.timesheetStatus ?? "";
      const group = groups.get(key) ?? {
        status: row.timesheetStatus,
        rowCount: 0,
        billed: ZERO,
        paid: ZERO,
      };
      group.rowCount += 1;
      group.billed = addDecimal(group.billed, row.billed);
      group.paid = addDecimal(group.paid, row.paidAmount);
      groups.set(key, group);
    }
    const statusOrder = new Map<string, number>();
    statusOrder.set("", 0);
    TIMESHEET_STATUSES.forEach((status, index) => {
      statusOrder.set(status, index + 1);
    });
    const ordered = [...groups.values()].sort(
      (left, right) =>
        (statusOrder.get(left.status ?? "") ?? Number.MAX_SAFE_INTEGER) -
          (statusOrder.get(right.status ?? "") ?? Number.MAX_SAFE_INTEGER) ||
        compareText(left.status ?? "", right.status ?? ""),
    );
    const viewGroups = Object.freeze(
      ordered.map((group) =>
        Object.freeze({
          status: group.status,
          rowCount: group.rowCount,
          billed: group.billed,
          paid: group.paid,
        }),
      ),
    );
    let totalBilled = ZERO;
    let totalPaid = ZERO;
    let totalRows = 0;
    for (const group of ordered) {
      totalBilled = addDecimal(totalBilled, group.billed);
      totalPaid = addDecimal(totalPaid, group.paid);
      totalRows += group.rowCount;
    }
    if (context.redacted) {
      log(FINANCE_LOG_MARKERS.redactDetail);
    }
    log(FINANCE_LOG_MARKERS.filterStatus);
    return Object.freeze({
      status: viewGroups.length === 0 ? "no-data" : "ok",
      period: context.window,
      generatedAt: now(),
      redacted: context.redacted,
      groups: viewGroups,
      totals: Object.freeze({
        rowCount: totalRows,
        billed: totalBilled,
        paid: totalPaid,
      }),
    });
  };
  // END_BLOCK_FILTER_STATUS

  const queries: FinanceQueryService = Object.freeze({
    revenue,
    cost,
    margin,
    employeeDebit,
    reconcile,
  });
  const marginQuery: ProfitMarginQuery = Object.freeze({
    calculateMargin: margin,
  });
  const creditQuery: ClientCreditQuery = Object.freeze({ clientCredit });
  const paymentStatus: PaymentStatusService = Object.freeze({
    listUnpaid,
    listPaidForClosure,
    byStatus,
  });
  return Object.freeze({
    queries,
    margin: marginQuery,
    clientCredit: creditQuery,
    paymentStatus,
    resolvePeriod,
  });
}

// ---------------------------------------------------------------------------
// M-030 read-only ledger adapter
// ---------------------------------------------------------------------------

export interface CreateFinanceLedgerPortOptions {
  readonly ledger: Pick<LedgerService, "getTurnovers">;
  readonly transaction: LedgerTransaction;
  readonly actor: LedgerActor;
}

// START_CONTRACT: createFinanceLedgerPort
// INPUTS: A read-only LedgerService query surface, the caller read transaction and a LedgerActor holding payroll:read.
// OUTPUTS: Frozen FinanceLedgerPort that flattens the confirmed revenue and cost register turnovers to per-resource totals.
// ERRORS: FINANCEVIEWS_INVALID_INPUT for malformed options; FINANCEVIEWS_LEDGER_READ_FAILED when the ledger read fails.
// END_CONTRACT: createFinanceLedgerPort
export function createFinanceLedgerPort(
  options: CreateFinanceLedgerPortOptions,
): FinanceLedgerPort {
  const record = requireRecord(options, "options");
  const ledger = record["ledger"] as Pick<LedgerService, "getTurnovers"> | undefined;
  if (
    ledger === undefined ||
    ledger === null ||
    typeof ledger.getTurnovers !== "function"
  ) {
    failInvalid("options.ledger", "must implement getTurnovers.");
  }
  const transaction = record["transaction"];
  if (
    transaction === null ||
    typeof transaction !== "object" ||
    typeof (transaction as LedgerTransaction).executor !== "object" ||
    typeof (transaction as LedgerTransaction).executor?.query !== "function"
  ) {
    failInvalid("options.transaction", "must be an M-030 LedgerTransaction.");
  }
  const actor = record["actor"];
  if (
    actor === null ||
    typeof actor !== "object" ||
    (actor as LedgerActor).kind !== "internal"
  ) {
    failInvalid("options.actor", "must be an internal M-030 LedgerActor.");
  }
  const ledgerTransaction = transaction as LedgerTransaction;
  const ledgerActor = actor as LedgerActor;
  return Object.freeze({
    readTurnovers: async (
      query: FinanceLedgerQuery,
    ): Promise<readonly FinanceLedgerTurnoverRow[]> => {
      const decimal = requireDecimal;
      if (query === null || typeof query !== "object") {
        failInvalid("query", "must be an object.");
      }
      const from = requireTimestamp(query.from, "query.from");
      const toExclusive = requireTimestamp(
        query.toExclusive,
        "query.toExclusive",
      );
      if (from >= toExclusive) {
        failInvalid("query.from", "must be earlier than query.toExclusive.");
      }
      const inclusiveTo = toUtcTimestamp(
        new Date(Date.parse(toExclusive) - 1),
      );
      const dimensions: Record<string, string> = {};
      if (query.clientId !== undefined) {
        dimensions["Клиент"] = requireBoundedString(
          query.clientId,
          "query.clientId",
        );
      }
      if (query.projectId !== undefined) {
        dimensions["Проект"] = requireBoundedString(
          query.projectId,
          "query.projectId",
        );
      }
      const rows: FinanceLedgerTurnoverRow[] = [];
      for (const register of [
        FINANCE_REVENUE_LEDGER_REGISTER,
        FINANCE_COST_LEDGER_REGISTER,
      ]) {
        let result;
        try {
          result = await ledger.getTurnovers(
            {
              register,
              actor: ledgerActor,
              period: { from, to: inclusiveTo },
              ...(Object.keys(dimensions).length === 0
                ? {}
                : { dimensions }),
            },
            ledgerTransaction,
          );
        } catch (error) {
          failLedgerRead(error);
        }
        const totals = new Map<
          string,
          { net: Decimal; receipt: Decimal; expense: Decimal; lineCount: number }
        >();
        for (const group of result.groups) {
          for (const resource of group.totals) {
            const current = totals.get(resource.resource) ?? {
              net: ZERO,
              receipt: ZERO,
              expense: ZERO,
              lineCount: 0,
            };
            totals.set(resource.resource, {
              net: decimal(resource.net, "ledger.net"),
              receipt: decimal(resource.receipt, "ledger.receipt"),
              expense: decimal(resource.expense, "ledger.expense"),
              lineCount: current.lineCount + group.netLineCount,
            });
          }
        }
        for (const [resource, total] of totals) {
          rows.push(
            Object.freeze({
              register,
              resource,
              net: total.net,
              receipt: total.receipt,
              expense: total.expense,
              lineCount: total.lineCount,
            }),
          );
        }
      }
      return Object.freeze(rows);
    },
  });
}

// ---------------------------------------------------------------------------
// In-memory read-only adapters
// ---------------------------------------------------------------------------

/** Seed timestamps may be canonical UTC strings or branded UtcTimestamps. */
export type FinanceTimestampInput = UtcTimestamp | string;

export type FinanceRevenueRowInput = Omit<
  FinanceRevenueRow,
  "billingDate" | "periodEnd" | "billed" | "earned"
> & {
  readonly billingDate: FinanceTimestampInput;
  readonly periodEnd: FinanceTimestampInput;
  readonly billed: Decimal | string;
  readonly earned: Decimal | string;
};

export type FinanceCostRowInput = Omit<
  FinanceCostRow,
  "periodEnd" | "base" | "bonus" | "fixed"
> & {
  readonly periodEnd: FinanceTimestampInput;
  readonly base: Decimal | string;
  readonly bonus: Decimal | string;
  readonly fixed: Decimal | string;
};

export type FinanceClientWorkRowInput = Omit<
  FinanceClientWorkRow,
  "billingDate" | "paidAmount"
> & {
  readonly billingDate: FinanceTimestampInput;
  readonly paidAmount: Decimal | string;
};

export type FinanceEmployeeEarningRowInput = Omit<
  FinanceEmployeeEarningRow,
  "occurredAt" | "earned" | "paid"
> & {
  readonly occurredAt: FinanceTimestampInput;
  readonly earned: Decimal | string;
  readonly paid: Decimal | string;
};

export type FinancePaymentRowInput = Omit<
  FinancePaymentRow,
  "billingDate" | "paidAt" | "billed" | "paidAmount" | "payrollAmount"
> & {
  readonly billingDate: FinanceTimestampInput;
  readonly paidAt: FinanceTimestampInput | null;
  readonly billed: Decimal | string;
  readonly paidAmount: Decimal | string;
  readonly payrollAmount: Decimal | string | null;
};

export interface CreateInMemoryFinanceBillingPortOptions {
  readonly revenue?: readonly FinanceRevenueRowInput[] | undefined;
  readonly clientWork?: readonly FinanceClientWorkRowInput[] | undefined;
  readonly payment?: readonly FinancePaymentRowInput[] | undefined;
}

export interface InMemoryFinanceBillingPort extends FinanceBillingPort {
  readonly revenueRows: readonly FinanceRevenueRow[];
  readonly clientWorkRows: readonly FinanceClientWorkRow[];
  readonly paymentRows: readonly FinancePaymentRow[];
}

// START_CONTRACT: createInMemoryFinanceBillingPort
// INPUTS: Optional revenue, client-work and payment row arrays with exact decimal strings or Decimals.
// OUTPUTS: Frozen FinanceBillingPort returning validated, frozen rows for every window.
// ERRORS: FINANCEVIEWS_INVALID_INPUT for malformed rows.
// END_CONTRACT: createInMemoryFinanceBillingPort
export function createInMemoryFinanceBillingPort(
  options: CreateInMemoryFinanceBillingPortOptions = {},
): InMemoryFinanceBillingPort {
  const record = requireRecord(options, "options");
  const revenueRows = Object.freeze(
    (readArray(record["revenue"], "revenue") ?? []).map((row) =>
      toRevenueRow(row),
    ),
  );
  const clientWorkRows = Object.freeze(
    (readArray(record["clientWork"], "clientWork") ?? []).map((row) =>
      toClientWorkRow(row),
    ),
  );
  const paymentRows = Object.freeze(
    (readArray(record["payment"], "payment") ?? []).map((row) =>
      toPaymentRow(row),
    ),
  );
  return Object.freeze({
    revenueRows,
    clientWorkRows,
    paymentRows,
    listRevenueRows: async () => revenueRows,
    listClientWorkRows: async () => clientWorkRows,
    listPaymentRows: async () => paymentRows,
  });
}

function readArray(value: unknown, field: string): readonly unknown[] | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    failInvalid(field, "must be an array.");
  }
  return value;
}

export interface CreateInMemoryFinancePayrollPortOptions {
  readonly cost?: readonly FinanceCostRowInput[] | undefined;
  readonly employeeEarning?: readonly FinanceEmployeeEarningRowInput[] | undefined;
}

export interface InMemoryFinancePayrollPort extends FinancePayrollPort {
  readonly costRows: readonly FinanceCostRow[];
  readonly employeeEarningRows: readonly FinanceEmployeeEarningRow[];
}

// START_CONTRACT: createInMemoryFinancePayrollPort
// INPUTS: Optional cost and employee-earning row arrays with exact decimal strings or Decimals.
// OUTPUTS: Frozen FinancePayrollPort returning validated, frozen rows for every window.
// ERRORS: FINANCEVIEWS_INVALID_INPUT for malformed rows.
// END_CONTRACT: createInMemoryFinancePayrollPort
export function createInMemoryFinancePayrollPort(
  options: CreateInMemoryFinancePayrollPortOptions = {},
): InMemoryFinancePayrollPort {
  const record = requireRecord(options, "options");
  const costRows = Object.freeze(
    (readArray(record["cost"], "cost") ?? []).map((row) => toCostRow(row)),
  );
  const employeeEarningRows = Object.freeze(
    (readArray(record["employeeEarning"], "employeeEarning") ?? []).map((row) =>
      toEmployeeEarningRow(row),
    ),
  );
  return Object.freeze({
    costRows,
    employeeEarningRows,
    listCostRows: async () => costRows,
    listEmployeeEarningRows: async () => employeeEarningRows,
  });
}

export interface InMemoryFinanceRateRecord {
  readonly tenantId: string;
  readonly clientId: string;
  readonly effectiveDate: string;
  readonly rate: Decimal | string;
  /** Deterministic tie-break among rates with the same effective date. */
  readonly id?: string | undefined;
}

interface ValidatedRateRecord {
  readonly tenantId: string;
  readonly clientId: string;
  readonly effectiveDate: string;
  readonly rate: Decimal;
  readonly id: string;
}

export interface InMemoryFinanceRatePort extends FinanceRatePort {
  readonly records: readonly InMemoryFinanceRateRecord[];
}

// START_CONTRACT: createInMemoryFinanceRatePort
// INPUTS: Dated client hour rate records (M-013 СрезПоследних semantics).
// OUTPUTS: Frozen FinanceRatePort resolving the latest rate whose effective date is not later than the business date.
// ERRORS: FINANCEVIEWS_INVALID_INPUT for malformed records or queries.
// END_CONTRACT: createInMemoryFinanceRatePort
export function createInMemoryFinanceRatePort(
  records: readonly InMemoryFinanceRateRecord[],
): InMemoryFinanceRatePort {
  const validated: readonly ValidatedRateRecord[] = Object.freeze(
    (readArray(records, "records") ?? []).map((value) => {
      const record = requireRecord(value, "rateRecord");
      return Object.freeze({
        tenantId: requireBoundedString(record["tenantId"], "rateRecord.tenantId"),
        clientId: requireBoundedString(record["clientId"], "rateRecord.clientId"),
        effectiveDate: requireDateOnly(
          record["effectiveDate"],
          "rateRecord.effectiveDate",
        ),
        rate: requireNonNegativeDecimal(record["rate"], "rateRecord.rate"),
        id:
          record["id"] === undefined || record["id"] === null
            ? ""
            : requireBoundedString(record["id"], "rateRecord.id"),
      });
    }),
  );
  return Object.freeze({
    records: validated,
    resolveClientHourRate: async (query: FinanceClientRateQuery) => {
      const record = requireRecord(query, "rateQuery");
      const tenantId = requireBoundedString(
        record["tenantId"],
        "rateQuery.tenantId",
      );
      const clientId = requireBoundedString(
        record["clientId"],
        "rateQuery.clientId",
      );
      const businessDate = requireDateOnly(
        record["businessDate"],
        "rateQuery.businessDate",
      );
      let selected: ValidatedRateRecord | undefined;
      for (const candidate of validated) {
        if (
          candidate.tenantId !== tenantId ||
          candidate.clientId !== clientId ||
          candidate.effectiveDate > businessDate
        ) {
          continue;
        }
        if (
          selected === undefined ||
          candidate.effectiveDate > selected.effectiveDate ||
          (candidate.effectiveDate === selected.effectiveDate &&
            (candidate.id ?? "") > (selected.id ?? ""))
        ) {
          selected = candidate;
        }
      }
      return selected === undefined ? null : selected.rate;
    },
  });
}

export interface InMemoryFinanceQueryCache extends FinanceQueryCache {
  readonly size: number;
  readonly clear: () => void;
}

// START_CONTRACT: createInMemoryFinanceQueryCache
// INPUTS: None.
// OUTPUTS: Frozen cache over an internal Map with size and clear helpers.
// ERRORS: None.
// END_CONTRACT: createInMemoryFinanceQueryCache
export function createInMemoryFinanceQueryCache(): InMemoryFinanceQueryCache {
  const entries = new Map<string, unknown>();
  return Object.freeze({
    get: (key: string): unknown => entries.get(key),
    set: (key: string, value: unknown): void => {
      entries.set(key, value);
    },
    get size(): number {
      return entries.size;
    },
    clear: (): void => {
      entries.clear();
    },
  });
}
