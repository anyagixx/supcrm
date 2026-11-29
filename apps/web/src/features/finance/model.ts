// START_CONTRACT: Finance workspace model
/**
 * Browser-safe view model for M-070: permission gates delegated to the M-008 shell helpers,
 * business-date period presets, exact decimal-string formatting (never JS float arithmetic),
 * payroll-status labels, report-result discrimination and the payload-free audit vocabulary.
 */
import { checkPermissionAccess } from "@sup/web/shell";
import type { ActorDto } from "@sup/web/shell";
import type {
  FinancePeriod,
  FinanceViewStatus,
  ReportQueryDeferred,
  ReportQueryResult,
  ReportQuerySuccess,
  ReportResolvedColumn,
  TimeSheetStatus,
} from "./api";

// ---------------------------------------------------------------------------
// Audit (fixed marker/outcome pairs only; no amounts, identities or dates)
// ---------------------------------------------------------------------------

export const FINANCE_AUDIT_MARKERS = Object.freeze({
  mount: "[FinanceWorkspace][FinanceWorkspace][BLOCK_MOUNT_FINANCE]",
  runReport: "[FinanceWorkspace][ReportsWorkspace][BLOCK_RUN_REPORT]",
} as const);

export type FinanceAuditMarker = (typeof FINANCE_AUDIT_MARKERS)[keyof typeof FINANCE_AUDIT_MARKERS];

export type FinanceAuditOutcome = "mounted" | "requested" | "succeeded" | "deferred" | "empty" | "failed";

export interface FinanceAuditEvent {
  readonly marker: FinanceAuditMarker;
  readonly outcome: FinanceAuditOutcome;
}

// ---------------------------------------------------------------------------
// Typed refusals (exactly the two M-070 contract codes)
// ---------------------------------------------------------------------------

export const FINANCE_ERROR_CODES = Object.freeze({
  invalidInput: "FINANCEWORKSPACE_INVALID_INPUT",
  policyViolation: "FINANCEWORKSPACE_POLICY_VIOLATION",
} as const);

export type FinanceErrorCode = (typeof FINANCE_ERROR_CODES)[keyof typeof FINANCE_ERROR_CODES];

export type FinanceRefusalReason =
  | "unauthenticated"
  | "invalid-actor"
  | "client-denied"
  | "missing-permission"
  | "invalid-period";

export type FinanceDeniedGate = {
  readonly allowed: false;
  readonly code: FinanceErrorCode;
  readonly reason: FinanceRefusalReason;
  readonly message: string;
};

export type FinanceGate = { readonly allowed: true } | FinanceDeniedGate;

export type FinanceSection = "overview" | "billing" | "payroll" | "reports";

export interface FinanceSectionDefinition {
  readonly id: FinanceSection;
  readonly label: string;
  readonly description: string;
}

export const FINANCE_SECTIONS: readonly FinanceSectionDefinition[] = Object.freeze([
  Object.freeze({
    id: "overview",
    label: "Обзор",
    description: "Выручка, себестоимость и маржа за выбранный период.",
  }),
  Object.freeze({
    id: "billing",
    label: "Биллинг",
    description: "Выручка по клиентам, кредит клиентов и статусы оплат.",
  }),
  Object.freeze({
    id: "payroll",
    label: "Зарплаты",
    description: "Себестоимость по сотрудникам; требуется payroll:read.",
  }),
  Object.freeze({
    id: "reports",
    label: "Отчёты",
    description: "Каталог отчётов и выполнение запроса с явным состоянием отсрочки.",
  }),
]);

export function isFinanceSection(value: unknown): value is FinanceSection {
  return (
    value === "overview" || value === "billing" || value === "payroll" || value === "reports"
  );
}

const OVERVIEW_SECTION: FinanceSectionDefinition = FINANCE_SECTIONS[0] ?? Object.freeze({
  id: "overview",
  label: "Обзор",
  description: "Выручка, себестоимость и маржа за выбранный период.",
});

export function findFinanceSection(section: FinanceSection): FinanceSectionDefinition {
  return FINANCE_SECTIONS.find((candidate) => candidate.id === section) ?? OVERVIEW_SECTION;
}

export interface FinanceAccess {
  readonly workspace: FinanceGate;
  readonly sections: Readonly<Record<FinanceSection, FinanceGate>>;
}

const ALLOWED: FinanceGate = Object.freeze({ allowed: true });

function refuse(
  code: FinanceErrorCode,
  reason: FinanceRefusalReason,
  message: string,
): FinanceDeniedGate {
  return Object.freeze({ allowed: false, code, reason, message });
}

const WORKSPACE_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  unauthenticated: "Войдите в систему, чтобы открыть финансовый раздел.",
  "invalid-actor": "Не удалось подтвердить данные сеанса. Обновите страницу или войдите повторно.",
  "client-denied": "Финансовые данные недоступны клиентским учётным записям.",
  "missing-permission": "Финансовый раздел требует разрешения payroll:read или rate:read.",
});

export const FINANCE_SECTION_REFUSALS: Readonly<Record<Exclude<FinanceSection, "reports">, string>> =
  Object.freeze({
    overview: "Для финансового обзора требуется разрешение payroll:read или rate:read.",
    billing: "Для раздела биллинга требуется разрешение rate:read.",
    payroll: "Для раздела зарплат требуется разрешение payroll:read.",
  });

function deniedSection(section: FinanceSection, reason: FinanceRefusalReason): FinanceDeniedGate {
  if (reason !== "missing-permission") {
    return refuse(FINANCE_ERROR_CODES.policyViolation, reason, WORKSPACE_MESSAGES[reason] ?? WORKSPACE_MESSAGES["missing-permission"]!);
  }
  const message =
    section === "reports"
      ? WORKSPACE_MESSAGES["missing-permission"]!
      : FINANCE_SECTION_REFUSALS[section];
  return refuse(FINANCE_ERROR_CODES.policyViolation, reason, message);
}

// START_CONTRACT: resolveFinanceAccess
/**
 * Delegate every gate to the M-008 shell helpers. `payroll:read` or `rate:read` opens the
 * aggregate views (M-033 requires one of them), `rate:read` opens billing, `payroll:read`
 * opens payroll detail, and the report catalogue stays server-filtered for the same audience.
 * A denied section renders a typed refusal and issues no query.
 */
export function resolveFinanceAccess(actor: ActorDto | null | undefined): FinanceAccess {
  const payroll = checkPermissionAccess(actor, "payroll:read", "finance");
  const rate = checkPermissionAccess(actor, "rate:read", "finance");

  let reason: FinanceRefusalReason | null = null;
  if (!actor) reason = "unauthenticated";
  else if (payroll.allowed || rate.allowed) reason = null;
  else if (actor.kind === "client") reason = "client-denied";
  else if (!payroll.allowed && payroll.reason === "invalid-actor") reason = "invalid-actor";
  else if (!rate.allowed && rate.reason === "invalid-actor") reason = "invalid-actor";
  else reason = "missing-permission";

  if (reason !== null) {
    const workspace = denyAll(reason);
    return Object.freeze({
      workspace,
      sections: Object.freeze({
        overview: workspace,
        billing: workspace,
        payroll: workspace,
        reports: workspace,
      }),
    });
  }

  return Object.freeze({
    workspace: ALLOWED,
    sections: Object.freeze({
      overview: payroll.allowed || rate.allowed ? ALLOWED : deniedSection("overview", "missing-permission"),
      billing: rate.allowed ? ALLOWED : deniedSection("billing", "missing-permission"),
      payroll: payroll.allowed ? ALLOWED : deniedSection("payroll", "missing-permission"),
      reports: payroll.allowed || rate.allowed ? ALLOWED : deniedSection("reports", "missing-permission"),
    }),
  });
}

function denyAll(reason: FinanceRefusalReason): FinanceDeniedGate {
  return refuse(
    FINANCE_ERROR_CODES.policyViolation,
    reason,
    WORKSPACE_MESSAGES[reason] ?? WORKSPACE_MESSAGES["missing-permission"]!,
  );
}
// END_CONTRACT: resolveFinanceAccess

export function resolveInvalidPeriodGate(): FinanceDeniedGate {
  return refuse(
    FINANCE_ERROR_CODES.invalidInput,
    "invalid-period",
    "Не удалось определить период: дата отсчёта должна быть реальной датой ГГГГ-ММ-ДД.",
  );
}

// ---------------------------------------------------------------------------
// Business-date periods (inclusive date-only, no timezone drift)
// ---------------------------------------------------------------------------

export type FinancePeriodPreset =
  | "current-month"
  | "previous-month"
  | "current-quarter"
  | "previous-quarter";

export interface FinancePeriodPresetDefinition {
  readonly id: FinancePeriodPreset;
  readonly label: string;
}

export const FINANCE_PERIOD_PRESETS: readonly FinancePeriodPresetDefinition[] = Object.freeze([
  Object.freeze({ id: "current-month", label: "Текущий месяц" }),
  Object.freeze({ id: "previous-month", label: "Прошлый месяц" }),
  Object.freeze({ id: "current-quarter", label: "Текущий квартал" }),
  Object.freeze({ id: "previous-quarter", label: "Прошлый квартал" }),
]);

export function isFinancePeriodPreset(value: unknown): value is FinancePeriodPreset {
  return (
    value === "current-month" ||
    value === "previous-month" ||
    value === "current-quarter" ||
    value === "previous-quarter"
  );
}

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/u;

interface DateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

export function todayIsoDate(): string {
  const now = new Date();
  return `${String(now.getFullYear()).padStart(4, "0")}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
    now.getDate(),
  ).padStart(2, "0")}`;
}

function parseIsoDate(value: unknown): DateParts | null {
  if (typeof value !== "string") return null;
  const match = ISO_DATE_PATTERN.exec(value);
  if (!match) return null;
  const [, yearText = "", monthText = "", dayText = ""] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function isoFromParts(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

// START_CONTRACT: resolveFinancePeriod
/** Resolve a preset to an inclusive business-date period; an invalid reference date is null. */
export function resolveFinancePeriod(
  preset: FinancePeriodPreset,
  today: string,
): FinancePeriod | null {
  const parts = parseIsoDate(today);
  if (parts === null) return null;
  const { year, month } = parts;

  if (preset === "current-month") {
    return { from: isoFromParts(year, month, 1), to: isoFromParts(year, month, lastDayOfMonth(year, month)) };
  }

  if (preset === "previous-month") {
    const previousYear = month === 1 ? year - 1 : year;
    const previousMonth = month === 1 ? 12 : month - 1;
    return {
      from: isoFromParts(previousYear, previousMonth, 1),
      to: isoFromParts(previousYear, previousMonth, lastDayOfMonth(previousYear, previousMonth)),
    };
  }

  const quarterStartMonth = Math.floor((month - 1) / 3) * 3 + 1;
  if (preset === "current-quarter") {
    const endMonth = quarterStartMonth + 2;
    return {
      from: isoFromParts(year, quarterStartMonth, 1),
      to: isoFromParts(year, endMonth, lastDayOfMonth(year, endMonth)),
    };
  }

  const previousQuarterStart = quarterStartMonth - 3;
  const previousQuarterYear = previousQuarterStart <= 0 ? year - 1 : year;
  const startMonth = previousQuarterStart <= 0 ? previousQuarterStart + 12 : previousQuarterStart;
  const endMonth = startMonth + 2;
  return {
    from: isoFromParts(previousQuarterYear, startMonth, 1),
    to: isoFromParts(previousQuarterYear, endMonth, lastDayOfMonth(previousQuarterYear, endMonth)),
  };
}
// END_CONTRACT: resolveFinancePeriod

// ---------------------------------------------------------------------------
// Exact formatting
// ---------------------------------------------------------------------------

const NBSP = "\u00A0";
const DECIMAL_PATTERN = /^-?\d+(?:\.\d+)?$/u;
const INTEGER_PATTERN = /^-?\d+$/u;

export const EMPTY_CELL = "—";

function groupInteger(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/gu, NBSP);
}

// START_CONTRACT: formatMoney
/**
 * Render the API's exact decimal string as-is: canonical integer grouping with a
 * non-breaking space and a comma decimal separator. No rounding, padding or float
 * arithmetic happens here, so "1234.50" stays "1 234,50" and "0.10" stays "0,10".
 */
export function formatMoney(value: string | null | undefined): string {
  if (typeof value !== "string" || !DECIMAL_PATTERN.test(value)) return EMPTY_CELL;
  const negative = value.startsWith("-");
  const unsigned = negative ? value.slice(1) : value;
  const dot = unsigned.indexOf(".");
  const rawInteger = dot === -1 ? unsigned : unsigned.slice(0, dot);
  const fraction = dot === -1 ? null : unsigned.slice(dot + 1);
  const integer = rawInteger.replace(/^0+(?=\d)/u, "");
  const body = fraction === null ? groupInteger(integer) : `${groupInteger(integer)},${fraction}`;
  return negative ? `-${body}` : body;
}
// END_CONTRACT: formatMoney

export function formatCount(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return EMPTY_CELL;
  const text = String(Math.trunc(value));
  const negative = text.startsWith("-");
  const digits = negative ? text.slice(1) : text;
  const body = groupInteger(digits);
  return negative ? `-${body}` : body;
}

function formatIntegerText(value: string): string {
  if (!INTEGER_PATTERN.test(value)) return value;
  const negative = value.startsWith("-");
  const digits = negative ? value.slice(1) : value;
  return negative ? `-${groupInteger(digits)}` : groupInteger(digits);
}

export function formatDateOnly(value: string | null | undefined): string {
  if (typeof value !== "string" || value.length === 0) return EMPTY_CELL;
  const match = /^(\d{4})-(\d{2})-(\d{2})/u.exec(value);
  if (!match) return value;
  const [, year = "", month = "", day = ""] = match;
  return `${day}.${month}.${year}`;
}

export function formatFinancePeriod(period: FinancePeriod): string {
  return `${formatDateOnly(period.from)} — ${formatDateOnly(period.to)}`;
}

export const TIMESHEET_STATUS_LABELS: Readonly<Record<TimeSheetStatus, string>> = Object.freeze({
  "Черновик": "Черновик",
  "Согласование": "Согласование",
  "Согласован": "Согласован",
  "ВыставленСчет": "Выставлен счёт",
  "Оплачен": "Оплачен",
  "НеОплачен": "Не оплачен",
});

export function labelTimeSheetStatus(status: TimeSheetStatus | null | undefined): string {
  if (status === null || status === undefined) return "Без ЛУВРа";
  return TIMESHEET_STATUS_LABELS[status] ?? status;
}

// ---------------------------------------------------------------------------
// Reconciliation status
// ---------------------------------------------------------------------------

export type FinanceReconciliationTone = "pending" | "unavailable" | "empty" | "gap" | "reconciled";

export interface FinanceReconciliationState {
  readonly tone: FinanceReconciliationTone;
  readonly label: string;
  readonly detail: string;
}

const RECONCILIATION_LEDGER_NOTE =
  "Отдельная сверка с реестром операций M-030 в M-065 не экспонирована; статус отражает только маржинальный отчёт.";

export interface ReconciliationInput {
  readonly loading: boolean;
  readonly failed: boolean;
  readonly status: FinanceViewStatus | undefined;
  readonly unmatchedTaskCount: number | undefined;
}

export function resolveReconciliationStatus(input: ReconciliationInput): FinanceReconciliationState {
  if (input.loading) {
    return {
      tone: "pending",
      label: "Сверка выполняется…",
      detail: "Ожидание маржинального отчёта за выбранный период.",
    };
  }
  if (input.failed || input.status === undefined) {
    return {
      tone: "unavailable",
      label: "Сверка недоступна",
      detail: "Не удалось получить маржинальный отчёт за выбранный период.",
    };
  }
  if (input.status === "no-data") {
    return {
      tone: "empty",
      label: "Нет данных за период",
      detail: `Маржинальный отчёт не содержит строк за выбранный период. ${RECONCILIATION_LEDGER_NOTE}`,
    };
  }
  const unmatched = input.unmatchedTaskCount ?? 0;
  if (unmatched > 0) {
    return {
      tone: "gap",
      label: `Расхождение: ${formatCount(unmatched)} задач без себестоимости`,
      detail: `Выручка по этим задачам не сопоставлена с расходом. ${RECONCILIATION_LEDGER_NOTE}`,
    };
  }
  return {
    tone: "reconciled",
    label: "Сверено по маржинальному отчёту",
    detail: `Все строки выручки сопоставлены с себестоимостью. ${RECONCILIATION_LEDGER_NOTE}`,
  };
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

export function isDeferredReportResult(result: ReportQueryResult): result is ReportQueryDeferred {
  return result.availability === "structured-deferral";
}

export function isPortedReportResult(result: ReportQueryResult): result is ReportQuerySuccess {
  return result.availability === "ported";
}

export function reportAvailabilityLabel(availability: "ported" | "structured-deferral"): string {
  return availability === "ported" ? "Перенесён" : "Не перенесён";
}

export function formatReportCell(
  column: ReportResolvedColumn,
  value: string | null | undefined,
): string {
  if (value === null || value === undefined || value === "") return EMPTY_CELL;
  switch (column.type) {
    case "decimal":
      return formatMoney(value);
    case "date":
      return formatDateOnly(value);
    case "integer":
      return formatIntegerText(value);
    case "boolean":
      return value === "true" ? "Да" : value === "false" ? "Нет" : value;
    default:
      return value;
  }
}

export function formatReportTotal(column: ReportResolvedColumn, value: string | undefined): string {
  if (value === undefined || value === "") return EMPTY_CELL;
  return column.type === "decimal" ? formatMoney(value) : formatIntegerText(value);
}
