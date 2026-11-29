// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Implement SUP analytical reports, saved filters, groupings, charts, pivots, Gantt views and exports.
// SCOPE: Read-only report registry and query engine over injected ledger, billing, payroll, finance, task,
//        workforce and production-calendar ports. One definition per report enumerated from the real
//        sup_conf_xml/Reports folder (45 entries); each definition carries the dump source path, title, purpose,
//        role policy in the canonical M-003 13-permission vocabulary, parameter schema, column schema (title, type,
//        decimals, alignment, total kind), grouping chain, totals, chart/pivot/Gantt/export capability flags and an
//        explicit availability state. Reports whose formulas are proven exactly by the DCS query are ported and
//        evaluated from typed read models; every other report is a typed "structured-deferral" definition that
//        returns the dump evidence path, purpose, columns, filters, role policy and the concrete blocked-by reasons
//        instead of fabricated rows. The engine resolves periods through the production calendar, aggregates grouped
//        and pivoted rows with exact M-002 Decimals, orders deterministically, applies paging/limits, resolves saved
//        filters, and produces CSV/column export descriptors as pure data (no file IO). Authorization enforces the
//        per-report role policy plus the report-level own-employee row scope; clients are always denied and every
//        denial is a typed error. Logging is marker-only and never contains values, amounts, dates or identities.
//        No direct PostgreSQL or Node-only imports: only M-002 pure helpers plus M-027/M-031 public vocabulary.
// DEPENDS: M-002 exact Decimal/UtcTimestamp/Clock/DatabaseLogger helpers and the business-timezone formatter;
//          M-027 canonical production-calendar day types and Пребывание semantics (calendar port shape);
//          M-031 canonical Enum.СтатусыРасчетов (TimeSheetStatus) vocabulary; M-003 canonical 13-permission and
//          internal-role vocabulary mirrored structurally (the identity module is not imported at runtime);
//          M-020 project, M-021 RFC and M-022 task read semantics are supplied by injected ports. Persistence,
//          time and logging are injected by the composition root.
// LINKS: docs/modules/M-053.xml; docs/verification/V-M-053.xml; UC-016; ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// ReportCatalog -> registry access, per-actor listing, dump-completeness check and coverage statistics.
// ReportQueryService -> authorized execution of a registered report into grouped/pivoted exact-decimal rows.
// ExportService -> pure-data CSV/column export descriptor (no file IO).
// SavedReportSettingsService -> validated saved-filter/grouping settings as pure data (no persistence).
// ReportDefinition/ReportColumnDefinition/ReportParameterDefinition/ReportRolePolicy/ReportAvailability -> the report definition model.
// REPORT_REGISTRY/DUMP_REPORT_SOURCES -> the 45 enumerated dump reports and their one-to-one definitions.
// REPORT_GOLDEN_FIXTURES/assertGoldenFixture -> fixture format and golden harness for ported reports.
// ReportCoverageReport/assertReportCoverage -> ported-vs-deferral proof with reasons, fixture ids and no unexplained entry.
// ReportingLedgerPort/ReportingBillingPort/ReportingPayrollPort/ReportingFinancePort/ReportingTaskPort/ReportingWorkforcePort/ReportingCalendarPort -> injected read-only query ports.
// createReportingAnalytics -> composition root over ports, clock, logger and business timezone.
// createInMemoryReportingPorts -> deterministic test adapters for the seven ports.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-053 initial implementation. Dump evidence (read-only sup_conf_xml, 45 report folders enumerated
// with `ls sup_conf_xml/Reports`; every folder has a matching <Name>.xml metadata object):
// - Registry source of truth: each definition records Reports/<Name>/Templates/ОсновнаяСхемаКомпоновкиДанных/
//   Ext/Template.xml (the DataCompositionSchema actually referenced by <MainDataCompositionSchema>) or, for the
//   five layout-driven reports that have no DCS (ДвиженияДокумента, ЗагруженностьРазработчикаДинамика,
//   КалендарьОтпусков, ПраваДоступа, СтруктураПодчиненности), the real Forms/.../Module.bsl and Templates/Макет.
//   Parameters, grouping chains, selected columns and total fields were extracted from the DCS <parameter>,
//   <settingsVariant> and <totalField> elements; titles come from the ru <Synonym>/<title> content.
// - Role policy evidence: every Report.<Name> node with <right><name>View</name><value>true</value> across
//   Roles/*/Ext/Rights.xml. 25 reports are granted to named roles; the other 20 appear in no role and are therefore
//   reachable only through ПолныеПрава (setForNewObjects=true, no explicit deny node), mapped to administrator.
//   The dump role names are bridged to the canonical internal roles through REPORTING_ROLE_BRIDGE.
// - Ported with exact formulas (10): ПотериПоЛУВР (register ПотериПоЛУВР turnover resources Выставлено/Заработано,
//   Разница = Выставлено - Заработано, totals on all three, grouping Клиент>Проект);
//   КредитПоКлиентам (ВыставленоБезЛУВР = КлиентскоеВремя/60 * ЕСТЬNULL(Ставка,0) without a ЛУВР line,
//   ВыставленоСЛУВР = БиллинговоеВремяКлиента/60 * ЕСТЬNULL(Ставка,0) when the ЛУВР line exists and its Статус is
//   not Оплачен, grouping Клиент, positive-only HAVING);
//   ДебетПоСотрудникам (four participation UNION branches; ВремяБезРЛ = time/60 without a payslip,
//   ЗаработаноСРЛ = Сумма+СуммаБонусная+СуммаФиксированная when a payslip exists and its status is not
//   ОплатаПодтверждена, ЗаработаноБезРЛ = ВремяБезРЛ * participation rate, grouping Сотрудник);
//   ДоходыИРасходы (ЛистУчета.Сумма as Сумма, Себестоимость = Сумма+СуммаБонусная+СуммаФиксированная per task,
//   Прибыль = Сумма-Себестоимость, grouping Клиент>Проект>Задание, totals on three fields);
//   НеоплаченныеRFC (RFC/task list with a task-status filter, all seven fields grouped, no totals);
//   ОплаченныеRFCДляЗакрытия (paid ЛУВР whose RFC is still open, columns RFC/Наименование/Описание/ДатаСоздания/
//   Ответственный/Статус/Система, grouping Клиент>ЛУВР);
//   СтатусОплатЗадач (task + payslip status, participation minutes, grouping Задача>СтатусЗадачи>РасчетныйЛист>
//   СтатусРасчетногоЛиста, totals on the five time fields, own-employee row scope for non-full-rights users);
//   НеактивныеRFC (RFC without a non-closed task, grouping Клиент, columns RFC/Наименование/Ответственный);
//   СистемыВСУП (system/client/manager/terminated flag, ordered by client name); ОтчетПоПроектам (project listing
//   grouped by Фирма>Клиент; the DCS declares НачалоПериода/КонецПериода but never applies them — recorded, not
//   invented).
// - Structured deferrals (35) are typed definitions with dump path, purpose, columns, filters and role policy plus
//   concrete blocked-by reasons. Deferred, never invented: ФинансовыйОтчет (per-role rate = Сумма/Трудозатраты with
//   ОКР(...,-1) rounding and non-terminating division, three variants), ЗаработокСотрудников, ПотериПоОценкеЗадач
//   and ПотериПоОценкеЗадачРФС (RFCДляОплаты hours join), НезакрытыеRFC (the source compares Enum.СтатусыЗадания
//   with Enum.СтатусыИнцидента.Закрыт — unprovable effective behavior without an infobase run), the task-time
//   reports (ВремяФакт/ВремяПлан from Документы.Задача.ПолучитьКоличествоЧасовПланФактПоЗадачам), the four
//   layout/макет reports, the Gantt calendar (ДиаграммаГанта), ПраваДоступа, presence, production volume (8
//   variants) and the DCS-percentage/average reports (СреднееКоличествоЧасовВЗадаче, ДлительностьСтатусовЗадач,
//   ОтчетПоОблакам, ПроизводственныйОбъем) where M-002 refuses non-terminating quotas.
// - Golden fixtures are hand-computed from the confirmed DCS formulas on explicit input rows because the dump holds
//   configuration metadata only (no infobase business records); each fixture carries its provenance string. The
//   harness compares exact decimal totals and ordered row keys, so a regression cannot pass silently.
// - Contract refinement under the approved implementation policy: the two canonical error codes are kept and
//   REPORTINGANALYTICS_UNKNOWN_REPORT, _REPORT_UNAVAILABLE, _QUERY_FAILED, _EXPORT_UNSUPPORTED,
//   _REGISTRY_INCOMPLETE and _FIXTURE_MISMATCH were added so callers can act on each condition; purpose, scope,
//   dependencies and architecture are unchanged.
// - Implementation evidence: Bun tests, strict typecheck and canonical mygrace verify for V-M-053.
// 2026-11-29 | M-076 report coverage. Re-read all 35 deferred DCS/object-module/forms evidence and
// classified each definition strictly against the existing ReportingPorts read models:
// - Newly ported (2), both with hand-computed golden fixtures:
//   billing-task-analysis (АнализЗадачПоБилингу): the DCS drives completed tasks
//   (Статус = Сделано) from the billing date through the production calendar and exposes the
//   day/week/month/quarter/year variants plus ВремяФакт = ВремяФактОтвественного +
//   ВремяФактИсполнителя and ВремяДляКлиента. The evaluator derives the fact split from the
//   canonical participation rows, client time from the ЗадачиДляОплаты projection, computes the
//   business-date period parts (ISO week start/end/number, month, quarter, year) and reproduces
//   the dump's Sum totals. ДатаПриемки is not modelled by the task read model and is a typed
//   deferred column (always null, never guessed).
//   labor-cost-analytics (АналитикаТрудозатрат): the DCS groups Сотрудник > Задача >
//   КраткоеОписание, totals the client, responsible, executor and total hours, and repeats the
//   task's two role aggregates on both the responsible and the executor row (the worker join is by
//   author, not by row). The evaluator reproduces that exact row shape and repetition from
//   participation minutes by employee plus the client-time projection, with the dump's employee/task
//   ordering and Sum totals.
// - No port method was added: both formulas are fully derivable from the existing
//   tasks.listTasks / billing.listParticipationRows / billing.listClientWorkRows /
//   workforce.listEmployees projections, so ReportingPorts, the production adapter and the
//   composition root are untouched.
// - Coverage: 12 ported + 33 structured deferrals = 45. checkCoverage now returns one entry per
//   report with its state, evaluator, fixture id, reason and blockedBy, plus missingFixtures,
//   orphanFixtures and unexplained; stats adds withFixture. assertReportCoverage proves the
//   invariant and throws REPORTINGANALYTICS_REGISTRY_INCOMPLETE or _FIXTURE_MISMATCH.
// - Remaining 33 deferrals keep their precise reasons: 5 layout-only reports with no DCS
//   (ДвиженияДокумента, ЗагруженностьРазработчикаДинамика, КалендарьОтпусков, ПраваДоступа,
//   СтруктураПодчиненности); 5 BSL/tree/config-semantics reports that need an infobase run
//   (НезакрытыеRFC's cross-enum predicate, ТекущиеСтатусыRFC, the two ТопЗависших matrices,
//   ПотериПоОценкеЗадачРФС); 4 non-terminating DCS ratios/averages (ДлительностьСтатусовЗадач,
//   ОтчетПоОблакам, СреднееКоличествоЧасовВЗадаче, ФинансовыйОтчет); and 19 reports whose source
//   registers/projections are not modelled by the platform (task plan/fact accumulators, status
//   history, work reports, presence/work-time, calls, cloud accounts, leave accruals, production
//   volume, RFC agreed hours, task system/type, acceptance-date grouping).
// - No existing test was weakened: the exact coverage counts were updated (10/35 -> 12/33) and four
//   coverage-invariant tests were added; all 45 reporting tests pass.
// END_CHANGE_SUMMARY

import {
  addDecimal,
  compareDecimal,
  decimalFromParts,
  divideDecimal,
  formatDecimal,
  multiplyDecimal,
  parseDecimal,
  subtractDecimal,
  SYSTEM_CLOCK,
  toUtcTimestamp,
  type Clock,
  type DatabaseLogger,
  type Decimal,
  type UtcTimestamp,
} from "../../../data/src/foundation/index";
import type { LedgerRegisterName } from "../../../data/src/ledger/index";
import { PRODUCTION_DAY_TYPES, type ProductionDayType } from "../attendance/index";
import { TIMESHEET_STATUSES, type TimeSheetStatus } from "../billing/index";
import type { ParticipationType } from "../payroll/index";

// ---------------------------------------------------------------------------
// Typed errors
// ---------------------------------------------------------------------------

export type ReportingErrorCode =
  | "REPORTINGANALYTICS_INVALID_INPUT"
  | "REPORTINGANALYTICS_POLICY_VIOLATION"
  | "REPORTINGANALYTICS_UNKNOWN_REPORT"
  | "REPORTINGANALYTICS_REPORT_UNAVAILABLE"
  | "REPORTINGANALYTICS_QUERY_FAILED"
  | "REPORTINGANALYTICS_EXPORT_UNSUPPORTED"
  | "REPORTINGANALYTICS_REGISTRY_INCOMPLETE"
  | "REPORTINGANALYTICS_FIXTURE_MISMATCH";

export type ReportingErrorReason =
  | "invalid-input"
  | "policy-violation"
  | "unknown-report"
  | "report-unavailable"
  | "query-failed"
  | "export-unsupported"
  | "registry-incomplete"
  | "fixture-mismatch";

export interface ReportingErrorOptions {
  readonly field?: string | undefined;
  readonly details?: Readonly<Record<string, string | number | boolean>> | undefined;
  readonly cause?: unknown;
}

export class ReportingError extends Error {
  readonly code: ReportingErrorCode;
  readonly reason: ReportingErrorReason;
  readonly field: string | null;
  readonly details: Readonly<Record<string, string | number | boolean>>;

  constructor(
    code: ReportingErrorCode,
    reason: ReportingErrorReason,
    message: string,
    options: ReportingErrorOptions = {},
  ) {
    super(message);
    this.name = "ReportingError";
    this.code = code;
    this.reason = reason;
    this.field = options.field ?? null;
    this.details = Object.freeze({ ...(options.details ?? {}) });
    if (options.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

export function isReportingError(value: unknown): value is ReportingError {
  return value instanceof ReportingError;
}

function failInvalid(field: string, message: string): never {
  throw new ReportingError(
    "REPORTINGANALYTICS_INVALID_INPUT",
    "invalid-input",
    `${field} ${message}`,
    { field },
  );
}

function failPolicy(message: string, details?: Record<string, string>): never {
  throw new ReportingError(
    "REPORTINGANALYTICS_POLICY_VIOLATION",
    "policy-violation",
    message,
    details === undefined ? {} : { details },
  );
}

// ---------------------------------------------------------------------------
// Canonical vocabulary (mirrored from M-003, not imported: identity pulls a Node-only hash dependency)
// ---------------------------------------------------------------------------

/** Exact M-003 IDENTITY_PERMISSIONS in declaration order. */
export const REPORTING_PERMISSIONS = Object.freeze([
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

export type ReportingPermission = (typeof REPORTING_PERMISSIONS)[number];

const REPORTING_PERMISSION_SET: ReadonlySet<string> = new Set(
  REPORTING_PERMISSIONS,
);

/** Exact M-003 INTERNAL_IDENTITY_ROLES; client roles are never report actors. */
export const REPORTING_INTERNAL_ROLES = Object.freeze([
  "administrator",
  "manager",
  "responsible",
  "executor",
  "initiator",
  "curator",
  "auditor",
  "viewer",
] as const);

export type ReportingInternalRole = (typeof REPORTING_INTERNAL_ROLES)[number];

const REPORTING_INTERNAL_ROLE_SET: ReadonlySet<string> = new Set(
  REPORTING_INTERNAL_ROLES,
);

/**
 * Dump role name -> canonical internal roles. The dump role names are 1C role
 * objects, not canonical permissions; this bridge is recorded evidence, not a
 * new authorization vocabulary. Клиент maps to no internal role (clients are
 * denied analytical reports), and ПолныеПрава/АдминистраторБаз map to
 * administrator because those roles carry the implicit full-rights grant.
 */
export const REPORTING_ROLE_BRIDGE: Readonly<
  Record<string, readonly ReportingInternalRole[]>
> = Object.freeze({
  ПолныеПрава: Object.freeze(["administrator"] as const),
  АдминистраторБаз: Object.freeze(["administrator"] as const),
  АдминистраторСервисов: Object.freeze(["administrator"] as const),
  Менеджер: Object.freeze(["manager"] as const),
  ПомощникДиректора: Object.freeze(["manager", "auditor"] as const),
  Финансы: Object.freeze(["auditor"] as const),
  Разработчик: Object.freeze(["executor"] as const),
  РазработчикТакси: Object.freeze(["executor"] as const),
  ТехПоддержка: Object.freeze(["responsible"] as const),
  ПерваяЛинияПоддержки: Object.freeze(["responsible"] as const),
  ПростыеЗвонки: Object.freeze(["responsible"] as const),
  Новичок: Object.freeze(["viewer"] as const),
  РедакторВидовРабот: Object.freeze(["curator"] as const),
  РедактированиеСтатусовВRFC: Object.freeze(["curator"] as const),
  ДобавлениеРегистраРаботы: Object.freeze(["curator"] as const),
  Клиент: Object.freeze([] as const),
});

export const REPORTING_LOG_MARKERS = Object.freeze({
  executeReport: "[ReportingAnalytics][ReportQueryService][BLOCK_EXECUTE_REPORT]",
  validateCoverage: "[ReportingAnalytics][ReportCatalog][BLOCK_VALIDATE_COVERAGE]",
  authorizeReport: "[ReportingAnalytics][ReportCatalog][BLOCK_AUTHORIZE_REPORT]",
  resolvePeriod: "[ReportingAnalytics][ReportQueryService][BLOCK_RESOLVE_PERIOD]",
  aggregateGroups: "[ReportingAnalytics][ReportQueryService][BLOCK_AGGREGATE_GROUPS]",
  deferredReport: "[ReportingAnalytics][ReportQueryService][BLOCK_DEFERRED_REPORT]",
  describeExport: "[ReportingAnalytics][ExportService][BLOCK_DESCRIBE_EXPORT]",
} as const);

export const REPORTING_MONEY_SCALE = 2;
export const REPORTING_DEFAULT_BUSINESS_TIME_ZONE = "Europe/Moscow";
export const REPORTING_DEFAULT_LIMIT = 100;
export const REPORTING_MAX_LIMIT = 1_000;
export const REPORTING_MAX_PERIOD_DAYS = 3_660;
/** The dump register behind ПотериПоЛУВР and its two turnover resources. */
export const REPORTING_LOSS_LEDGER_REGISTER: LedgerRegisterName = "ПотериПоЛУВР";
export const REPORTING_LOSS_BILLED_RESOURCE = "Выставлено";
export const REPORTING_LOSS_EARNED_RESOURCE = "Заработано";

// ---------------------------------------------------------------------------
// Report definition model
// ---------------------------------------------------------------------------

export type ReportColumnType =
  | "string"
  | "decimal"
  | "integer"
  | "date"
  | "boolean"
  | "reference"
  | "unknown";

export type ReportAlignment = "left" | "right" | "center";

export type ReportTotalKind = "none" | "sum" | "count" | "average";

export interface ReportColumnDefinition {
  readonly id: string;
  readonly title: string;
  readonly type: ReportColumnType;
  readonly decimals: number | null;
  readonly alignment: ReportAlignment;
  readonly total: ReportTotalKind;
  /** Dump dataPath (or parameter name) this column is derived from. */
  readonly sourceField: string | null;
}

export type ReportParameterKind =
  | "period"
  | "date"
  | "grouping"
  | "filter"
  | "status"
  | "boolean";

export interface ReportParameterDefinition {
  readonly id: string;
  readonly title: string;
  readonly kind: ReportParameterKind;
  readonly required: boolean;
  /** Dump parameter name from the DCS <parameter> element. */
  readonly sourceField: string;
  /** Whether the DCS default settings enable the parameter. */
  readonly enabledByDefault: boolean;
}

export interface ReportRolePolicy {
  /** Internal roles allowed to execute the report (canonical vocabulary only). */
  readonly internalRoles: readonly ReportingInternalRole[];
  /** Every listed permission is required (canonical 13-permission vocabulary). */
  readonly requiredPermissions: readonly ReportingPermission[];
  /** Clients are always denied analytical reports. */
  readonly clients: "denied";
  /** Dump role names that grant Report.<Name>.View (evidence, not authority). */
  readonly dumpRoles: readonly string[];
  /** True when the dump grants the report only through ПолныеПрава. */
  readonly fullRightsOnly: boolean;
  /**
   * Restricts rows to the actor's own employee when the actor lacks
   * user:manage, mirroring СтатусОплатЗадач's ТекСотрудник forcing.
   */
  readonly ownEmployeeScope: boolean;
}

export type ReportCapabilityKind = "chart" | "pivot" | "gantt" | "csv";

export interface ReportCapabilities {
  /** DCS variant or form chart capable of a chart presentation. */
  readonly chart: boolean;
  /** Grouping/pivot aggregation supported by the definition. */
  readonly pivot: boolean;
  /** Form-based Gantt presentation (ДиаграммаГанта). */
  readonly gantt: boolean;
  /** CSV export descriptor capability. */
  readonly csv: boolean;
  readonly savedFilters: boolean;
}

export interface ReportDeferredColumn {
  readonly columnId: string;
  readonly reason: string;
}

export interface ReportPortedAvailability {
  readonly state: "ported";
  readonly evaluator: string;
}

export interface ReportDeferralAvailability {
  readonly state: "structured-deferral";
  readonly reason: string;
  readonly blockedBy: readonly string[];
}

export type ReportAvailability =
  | ReportPortedAvailability
  | ReportDeferralAvailability;

export interface ReportDefinition {
  /** Stable kebab-case id, independent of the Cyrillic dump name. */
  readonly id: string;
  /** Exact dump folder/metadata name (Reports/<sourceName>). */
  readonly sourceName: string;
  /** Dump evidence path relative to sup_conf_xml/. */
  readonly sourcePath: string;
  readonly title: string;
  readonly purpose: string;
  readonly rolePolicy: ReportRolePolicy;
  readonly parameters: readonly ReportParameterDefinition[];
  /** Default grouping chain as ordered column ids. */
  readonly groupings: readonly string[];
  readonly columns: readonly ReportColumnDefinition[];
  /** Column ids that receive a report total. */
  readonly totals: readonly string[];
  /** Dump ORDER BY equivalent applied before any request sort. */
  readonly defaultSort: readonly ReportSortRequest[];
  readonly capabilities: ReportCapabilities;
  readonly availability: ReportAvailability;
  readonly deferredColumns: readonly ReportDeferredColumn[];
  /** True when the dump never applies the declared period parameter. */
  readonly declaredPeriodUnused: boolean;
  /** Recorded parity notes for deviations that must stay visible. */
  readonly parityNotes: readonly string[];
}

// ---------------------------------------------------------------------------
// Dump enumeration (the real `ls sup_conf_xml/Reports` evidence, 45 folders)
// ---------------------------------------------------------------------------

export interface ReportSourceEntry {
  readonly sourceName: string;
  /** "dcs" when a DataCompositionSchema exists, "layout" when the report is form/макет driven. */
  readonly schemaKind: "dcs" | "layout";
  readonly sourcePath: string;
}

function dcsPath(sourceName: string): string {
  return `Reports/${sourceName}/Templates/ОсновнаяСхемаКомпоновкиДанных/Ext/Template.xml`;
}

function layoutPath(sourceName: string, file: string): string {
  return `Reports/${sourceName}/${file}`;
}

export const DUMP_REPORT_SOURCES: readonly ReportSourceEntry[] = Object.freeze(
  [
    { sourceName: "RFC", schemaKind: "dcs", sourcePath: dcsPath("RFC") },
    {
      sourceName: "АнализЗадачМенеджераПоБилингу",
      schemaKind: "dcs",
      sourcePath: dcsPath("АнализЗадачМенеджераПоБилингу"),
    },
    {
      sourceName: "АнализЗадачПоБилингу",
      schemaKind: "dcs",
      sourcePath: dcsPath("АнализЗадачПоБилингу"),
    },
    {
      sourceName: "АнализФактическогоВремени",
      schemaKind: "dcs",
      sourcePath: dcsPath("АнализФактическогоВремени"),
    },
    {
      sourceName: "АналитикаТрудозатрат",
      schemaKind: "dcs",
      sourcePath: dcsPath("АналитикаТрудозатрат"),
    },
    {
      sourceName: "ДвиженияДокумента",
      schemaKind: "layout",
      sourcePath: layoutPath(
        "ДвиженияДокумента",
        "Forms/ФормаОтчета/Ext/Form/Module.bsl",
      ),
    },
    {
      sourceName: "ДебетПоСотрудникам",
      schemaKind: "dcs",
      sourcePath: dcsPath("ДебетПоСотрудникам"),
    },
    {
      sourceName: "ДинамикаПлановыхЧасов",
      schemaKind: "dcs",
      sourcePath: dcsPath("ДинамикаПлановыхЧасов"),
    },
    {
      sourceName: "ДлительностьСтатусовЗадач",
      schemaKind: "dcs",
      sourcePath: dcsPath("ДлительностьСтатусовЗадач"),
    },
    {
      sourceName: "ДоходыИРасходы",
      schemaKind: "dcs",
      sourcePath: dcsPath("ДоходыИРасходы"),
    },
    {
      sourceName: "ЗагруженностьРазработчикаДинамика",
      schemaKind: "layout",
      sourcePath: layoutPath(
        "ЗагруженностьРазработчикаДинамика",
        "Forms/ФормаОтчета/Ext/Form/Module.bsl",
      ),
    },
    {
      sourceName: "ЗагруженностьРазработчикаСтатика",
      schemaKind: "dcs",
      sourcePath: dcsPath("ЗагруженностьРазработчикаСтатика"),
    },
    {
      sourceName: "ЗадачиБезСогласованныхЧасов",
      schemaKind: "dcs",
      sourcePath: dcsPath("ЗадачиБезСогласованныхЧасов"),
    },
    {
      sourceName: "ЗаработокСотрудников",
      schemaKind: "dcs",
      sourcePath: dcsPath("ЗаработокСотрудников"),
    },
    {
      sourceName: "ЗвонкиОтНеизвестногоАбонента",
      schemaKind: "dcs",
      sourcePath: dcsPath("ЗвонкиОтНеизвестногоАбонента"),
    },
    {
      sourceName: "КалендарьОтпусков",
      schemaKind: "layout",
      sourcePath: layoutPath(
        "КалендарьОтпусков",
        "Forms/ФормаОтчета/Ext/Form/Module.bsl",
      ),
    },
    {
      sourceName: "КредитПоКлиентам",
      schemaKind: "dcs",
      sourcePath: dcsPath("КредитПоКлиентам"),
    },
    {
      sourceName: "НеактивныеRFC",
      schemaKind: "dcs",
      sourcePath: dcsPath("НеактивныеRFC"),
    },
    {
      sourceName: "НезакрытыеRFC",
      schemaKind: "dcs",
      sourcePath: dcsPath("НезакрытыеRFC"),
    },
    {
      sourceName: "НеоплаченныеRFC",
      schemaKind: "dcs",
      sourcePath: dcsPath("НеоплаченныеRFC"),
    },
    {
      sourceName: "ОплаченныеRFCДляЗакрытия",
      schemaKind: "dcs",
      sourcePath: dcsPath("ОплаченныеRFCДляЗакрытия"),
    },
    {
      sourceName: "ОтработанныеЧасы",
      schemaKind: "dcs",
      sourcePath: dcsPath("ОтработанныеЧасы"),
    },
    {
      sourceName: "ОтчетПоЗадачам",
      schemaKind: "dcs",
      sourcePath: dcsPath("ОтчетПоЗадачам"),
    },
    {
      sourceName: "ОтчетПоОблакам",
      schemaKind: "dcs",
      sourcePath: dcsPath("ОтчетПоОблакам"),
    },
    {
      sourceName: "ОтчетПоОтпускам",
      schemaKind: "dcs",
      sourcePath: dcsPath("ОтчетПоОтпускам"),
    },
    {
      sourceName: "ОтчетПоПроектам",
      schemaKind: "dcs",
      sourcePath: dcsPath("ОтчетПоПроектам"),
    },
    {
      sourceName: "ПланФактныйАнализЗадач",
      schemaKind: "dcs",
      sourcePath: dcsPath("ПланФактныйАнализЗадач"),
    },
    {
      sourceName: "ПотериПоЛУВР",
      schemaKind: "dcs",
      sourcePath: dcsPath("ПотериПоЛУВР"),
    },
    {
      sourceName: "ПотериПоОценкеЗадач",
      schemaKind: "dcs",
      sourcePath: dcsPath("ПотериПоОценкеЗадач"),
    },
    {
      sourceName: "ПотериПоОценкеЗадачРФС",
      schemaKind: "dcs",
      sourcePath: dcsPath("ПотериПоОценкеЗадачРФС"),
    },
    {
      sourceName: "ПраваДоступа",
      schemaKind: "layout",
      sourcePath: layoutPath(
        "ПраваДоступа",
        "Forms/ФормаОтчета/Ext/Form/Module.bsl",
      ),
    },
    {
      sourceName: "ПребываниеНаРабочемМесте",
      schemaKind: "dcs",
      sourcePath: dcsPath("ПребываниеНаРабочемМесте"),
    },
    {
      sourceName: "ПроизводственныйОбъем",
      schemaKind: "dcs",
      sourcePath: dcsPath("ПроизводственныйОбъем"),
    },
    {
      sourceName: "РабочееВремяСотрудников",
      schemaKind: "dcs",
      sourcePath: dcsPath("РабочееВремяСотрудников"),
    },
    {
      sourceName: "СервисМенеджерыПоСистемам",
      schemaKind: "dcs",
      sourcePath: dcsPath("СервисМенеджерыПоСистемам"),
    },
    {
      sourceName: "СистемыВСУП",
      schemaKind: "dcs",
      sourcePath: dcsPath("СистемыВСУП"),
    },
    {
      sourceName: "СреднееКоличествоЧасовВЗадаче",
      schemaKind: "dcs",
      sourcePath: dcsPath("СреднееКоличествоЧасовВЗадаче"),
    },
    {
      sourceName: "СтатусОплатЗадач",
      schemaKind: "dcs",
      sourcePath: dcsPath("СтатусОплатЗадач"),
    },
    {
      sourceName: "СтруктураПодчиненности",
      schemaKind: "layout",
      sourcePath: layoutPath(
        "СтруктураПодчиненности",
        "Forms/ФормаОтчета/Ext/Form/Module.bsl",
      ),
    },
    {
      sourceName: "СуммаПереходов",
      schemaKind: "dcs",
      sourcePath: dcsPath("СуммаПереходов"),
    },
    {
      sourceName: "ТекущиеСтатусыRFC",
      schemaKind: "dcs",
      sourcePath: dcsPath("ТекущиеСтатусыRFC"),
    },
    {
      sourceName: "ТопЗависшихRFCПоСтатусам",
      schemaKind: "dcs",
      sourcePath: dcsPath("ТопЗависшихRFCПоСтатусам"),
    },
    {
      sourceName: "ТопЗависшихЗадачПоСтатусам",
      schemaKind: "dcs",
      sourcePath: dcsPath("ТопЗависшихЗадачПоСтатусам"),
    },
    {
      sourceName: "Трудозатраты",
      schemaKind: "dcs",
      sourcePath: dcsPath("Трудозатраты"),
    },
    {
      sourceName: "ФинансовыйОтчет",
      schemaKind: "dcs",
      sourcePath: dcsPath("ФинансовыйОтчет"),
    },
  ].map((entry) => Object.freeze(entry as ReportSourceEntry)),
);

// ---------------------------------------------------------------------------
// Definition builders
// ---------------------------------------------------------------------------

function freezeColumn(
  column: ReportColumnDefinition,
): ReportColumnDefinition {
  return Object.freeze(column);
}

function stringColumn(
  id: string,
  title: string,
  sourceField: string | null,
): ReportColumnDefinition {
  return freezeColumn({
    id,
    title,
    type: "string",
    decimals: null,
    alignment: "left",
    total: "none",
    sourceField,
  });
}

function referenceColumn(
  id: string,
  title: string,
  sourceField: string | null,
): ReportColumnDefinition {
  return freezeColumn({
    id,
    title,
    type: "reference",
    decimals: null,
    alignment: "left",
    total: "none",
    sourceField,
  });
}

function dateColumn(
  id: string,
  title: string,
  sourceField: string | null,
): ReportColumnDefinition {
  return freezeColumn({
    id,
    title,
    type: "date",
    decimals: null,
    alignment: "left",
    total: "none",
    sourceField,
  });
}

function booleanColumn(
  id: string,
  title: string,
  sourceField: string | null,
): ReportColumnDefinition {
  return freezeColumn({
    id,
    title,
    type: "boolean",
    decimals: null,
    alignment: "center",
    total: "none",
    sourceField,
  });
}

function decimalColumn(
  id: string,
  title: string,
  decimals: number,
  total: ReportTotalKind,
  sourceField: string | null,
): ReportColumnDefinition {
  return freezeColumn({
    id,
    title,
    type: "decimal",
    decimals,
    alignment: "right",
    total,
    sourceField,
  });
}

function integerColumn(
  id: string,
  title: string,
  total: ReportTotalKind,
  sourceField: string | null,
): ReportColumnDefinition {
  return freezeColumn({
    id,
    title,
    type: "integer",
    decimals: 0,
    alignment: "right",
    total,
    sourceField,
  });
}

function periodParameter(
  id: string,
  title: string,
  sourceField: string,
): ReportParameterDefinition {
  return Object.freeze({
    id,
    title,
    kind: "period",
    required: false,
    sourceField,
    enabledByDefault: false,
  });
}

function filterParameter(
  id: string,
  title: string,
  sourceField: string,
  kind: ReportParameterKind,
  enabledByDefault: boolean,
): ReportParameterDefinition {
  return Object.freeze({
    id,
    title,
    kind,
    required: kind === "status" ? false : false,
    sourceField,
    enabledByDefault,
  });
}

function requiredStatusParameter(
  id: string,
  title: string,
  sourceField: string,
): ReportParameterDefinition {
  return Object.freeze({
    id,
    title,
    kind: "status",
    required: true,
    sourceField,
    enabledByDefault: true,
  });
}

function capabilities(input: {
  readonly chart?: boolean | undefined;
  readonly pivot?: boolean | undefined;
  readonly gantt?: boolean | undefined;
  readonly csv?: boolean | undefined;
}): ReportCapabilities {
  return Object.freeze({
    chart: input.chart === true,
    pivot: input.pivot === true,
    gantt: input.gantt === true,
    csv: input.csv !== false,
    savedFilters: true,
  });
}

function rolePolicy(
  dumpRoles: readonly string[],
  requiredPermissions: readonly ReportingPermission[],
  options: {
    readonly ownEmployeeScope?: boolean | undefined;
    readonly extraRoles?: readonly ReportingInternalRole[] | undefined;
    readonly fullRightsOnly?: boolean | undefined;
  } = {},
): ReportRolePolicy {
  const roles = new Set<ReportingInternalRole>();
  for (const dumpRole of dumpRoles) {
    const bridged = REPORTING_ROLE_BRIDGE[dumpRole];
    if (bridged === undefined) {
      continue;
    }
    for (const role of bridged) {
      roles.add(role);
    }
  }
  for (const role of options.extraRoles ?? []) {
    roles.add(role);
  }
  const ordered = REPORTING_INTERNAL_ROLES.filter((role) => roles.has(role));
  return Object.freeze({
    internalRoles: Object.freeze(ordered),
    requiredPermissions: Object.freeze([...requiredPermissions]),
    clients: "denied" as const,
    dumpRoles: Object.freeze([...dumpRoles]),
    fullRightsOnly: options.fullRightsOnly === true,
    ownEmployeeScope: options.ownEmployeeScope === true,
  });
}

function ported(
  evaluator: string,
  parityNotes: readonly string[] = [],
  deferredColumns: readonly ReportDeferredColumn[] = [],
): {
  readonly availability: ReportAvailability;
  readonly parityNotes: readonly string[];
  readonly deferredColumns: readonly ReportDeferredColumn[];
} {
  return Object.freeze({
    availability: Object.freeze({
      state: "ported" as const,
      evaluator,
    }),
    parityNotes: Object.freeze([...parityNotes]),
    deferredColumns: Object.freeze([...deferredColumns]),
  });
}

function deferred(
  reason: string,
  blockedBy: readonly string[],
  parityNotes: readonly string[] = [],
): {
  readonly availability: ReportAvailability;
  readonly parityNotes: readonly string[];
  readonly deferredColumns: readonly ReportDeferredColumn[];
} {
  return Object.freeze({
    availability: Object.freeze({
      state: "structured-deferral" as const,
      reason,
      blockedBy: Object.freeze([...blockedBy]),
    }),
    parityNotes: Object.freeze([...parityNotes]),
    deferredColumns: Object.freeze([]),
  });
}

interface DefinitionInput {
  readonly id: string;
  readonly sourceName: string;
  readonly title: string;
  readonly purpose: string;
  readonly rolePolicy: ReportRolePolicy;
  readonly parameters?: readonly ReportParameterDefinition[] | undefined;
  readonly groupings?: readonly string[] | undefined;
  readonly columns: readonly ReportColumnDefinition[];
  readonly totals?: readonly string[] | undefined;
  readonly defaultSort?: readonly ReportSortRequest[] | undefined;
  readonly capabilities: ReportCapabilities;
  readonly availability: ReportAvailability;
  readonly deferredColumns?: readonly ReportDeferredColumn[] | undefined;
  readonly declaredPeriodUnused?: boolean | undefined;
  readonly parityNotes?: readonly string[] | undefined;
}

function defineReport(input: DefinitionInput): ReportDefinition {
  const entry = DUMP_REPORT_SOURCES.find(
    (source) => source.sourceName === input.sourceName,
  );
  if (entry === undefined) {
    failInvalid(
      "report.sourceName",
      `is not an enumerated dump report: ${input.sourceName}`,
    );
  }
  return Object.freeze({
    id: input.id,
    sourceName: input.sourceName,
    sourcePath: entry.sourcePath,
    title: input.title,
    purpose: input.purpose,
    rolePolicy: input.rolePolicy,
    parameters: Object.freeze([...(input.parameters ?? [])]),
    groupings: Object.freeze([...(input.groupings ?? [])]),
    columns: Object.freeze([...input.columns]),
    totals: Object.freeze([...(input.totals ?? [])]),
    defaultSort: Object.freeze([...(input.defaultSort ?? [])]),
    capabilities: input.capabilities,
    availability: input.availability,
    deferredColumns: Object.freeze([...(input.deferredColumns ?? [])]),
    declaredPeriodUnused: input.declaredPeriodUnused === true,
    parityNotes: Object.freeze([...(input.parityNotes ?? [])]),
  });
}

// ---------------------------------------------------------------------------
// Registry: one definition per enumerated dump report
// ---------------------------------------------------------------------------

const FULL_RIGHTS = ["ПолныеПрава"] as const;

const DETAIL_GROUPING_PARITY_NOTE =
  "The DCS groups coarsely (Клиент/ЛУВР, Клиент, Фирма/Клиент) but displays detail columns that are functionally dependent on the row; the definition groups by every displayed column so the row identity is complete and no displayed value is silently collapsed.";


const RFC_DEF = defineReport({
  id: "rfc-register",
  sourceName: "RFC",
  title: "RFC",
  purpose:
    "Flat RFC register of task/RFC attributes with the dump's subproject hierarchy grouping.",
  rolePolicy: rolePolicy(
    ["Менеджер", "ПерваяЛинияПоддержки", "ПомощникДиректора"],
    ["task:read"],
  ),
  groupings: ["subproject", "requiredDate"],
  columns: [
    referenceColumn("rfc", "RFC", "Ссылка"),
    stringColumn("number", "Номер", "Номер"),
    dateColumn("date", "Дата", "Дата"),
    stringColumn("client", "Клиент", "Клиент"),
    stringColumn("responsible", "Ответственный", "Ответственный"),
    referenceColumn("status", "Статус", "Статус"),
    stringColumn("description", "Краткое описание", "КраткоеОписание"),
    dateColumn("requiredDate", "Требуемая дата", "ТребуемаяДата"),
    stringColumn("system", "Система", "Система"),
    stringColumn("subproject", "Подпроект", "ПодПроект"),
    decimalColumn("clientHours", "Время для клиента", 2, "sum", "ВремяДляКлиента"),
  ],
  totals: ["clientHours"],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "The schema selects 50 task/RFC fields across Документ.Задача and its Основание chain with DCS system fields and a hierarchical ПодПроект grouping; the task read model does not yet expose the subproject hierarchy, evaluation totals or the plan/fact time split.",
    [
      "task read model: subproject hierarchy and plan/fact time split",
      "project read model: contract type and firm dimensions",
      "RFC read model: 50 selected attributes",
    ],
  ),
});

const ANALIZ_MANAGER_DEF = defineReport({
  id: "billing-manager-task-analysis",
  sourceName: "АнализЗадачМенеджераПоБилингу",
  title: "Анализ задач менеджера по билингу",
  purpose:
    "Per-manager task billing analysis: actual, executor, responsible and client hours by day.",
  rolePolicy: rolePolicy(["Менеджер", "ПерваяЛинияПоддержки"], ["task:read"]),
  parameters: [
    periodParameter("periodStart", "Дата начала", "ДатаНачала"),
    periodParameter("periodEnd", "Дата конца", "ДатаКонца"),
    filterParameter(
      "currentEmployee",
      "Текущий сотрудник",
      "ТекущийСотрудник",
      "filter",
      true,
    ),
  ],
  groupings: ["date"],
  columns: [
    stringColumn("date", "Дата", "Дата"),
    referenceColumn("task", "Задача", "Задача"),
    stringColumn("client", "Клиент", "Клиент"),
    stringColumn("responsible", "Ответственный", "Ответственный"),
    stringColumn("executor", "Исполнитель", "Исполнитель"),
    decimalColumn("actualHours", "Время факт", 2, "sum", "ВремяФакт"),
    decimalColumn(
      "executorHours",
      "Время факт исполнителя",
      2,
      "sum",
      "ВремяФактИсполнителя",
    ),
    decimalColumn(
      "responsibleHours",
      "Время факт ответственного",
      2,
      "sum",
      "ВремяФактОтвественного",
    ),
    decimalColumn(
      "clientHours",
      "Время для клиента",
      2,
      "sum",
      "ВремяДляКлиента",
    ),
  ],
  totals: ["actualHours", "executorHours", "responsibleHours", "clientHours"],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "The DCS restricts rows to the current employee (the task responsible, or the responsible's curator when the responsible is a trainee) and groups by Задача.ДатаПриемки through the production calendar; the task read model exposes neither the curator/trainee relation nor the acceptance timestamp, so the employee scope and date dimension cannot be reproduced.",
    [
      "task read model: responsible curator/trainee relation",
      "task read model: acceptance timestamp (ДатаПриемки)",
      "period variant matrix execution",
    ],
  ),
});

const ANALIZ_BILLING_DEF = defineReport({
  id: "billing-task-analysis",
  sourceName: "АнализЗадачПоБилингу",
  title: "Анализ задач по билингу",
  purpose:
    "Billing analysis of tasks by day: actual, executor, responsible and client hours.",
  rolePolicy: rolePolicy(FULL_RIGHTS, ["task:read"], { fullRightsOnly: true }),
  parameters: [
    periodParameter("periodStart", "Дата начала", "ДатаНачала"),
    periodParameter("periodEnd", "Дата конца", "ДатаКонца"),
    filterParameter("client", "Клиент", "Задача.Клиент", "filter", false),
    filterParameter(
      "responsible",
      "Ответственный",
      "Задача.Ответственный",
      "filter",
      false,
    ),
    filterParameter("executor", "Исполнитель", "Задача.Исполнитель", "filter", false),
    filterParameter("project", "Проект", "Задача.Проект", "filter", false),
    filterParameter("subproject", "Подпроект", "Задача.ПодПроект", "filter", false),
  ],
  groupings: [
    "year",
    "month",
    "quarter",
    "weekStart",
    "weekEnd",
    "weekNumber",
    "date",
    "task",
    "responsible",
    "executor",
    "subproject",
    "client",
    "project",
  ],
  columns: [
    stringColumn("year", "Год", "Год"),
    stringColumn("month", "Месяц", "Месяц"),
    stringColumn("quarter", "Квартал", "Квартал"),
    stringColumn("weekStart", "Неделя", "Неделя"),
    stringColumn("weekEnd", "Номер недели", "НомерНедели"),
    stringColumn("weekNumber", "Неделя число", "НеделяЧисло"),
    stringColumn("date", "Дата", "Дата"),
    referenceColumn("task", "Задача", "Задача"),
    decimalColumn("actualHours", "Время факт", 2, "sum", "ВремяФакт"),
    stringColumn("responsible", "Ответственный", "Ответственный"),
    dateColumn("acceptanceDate", "Дата приемки", "ДатаПриемки"),
    decimalColumn(
      "executorHours",
      "Время факт исполнителя",
      2,
      "sum",
      "ВремяФактИсполнителя",
    ),
    stringColumn("executor", "Исполнитель", "Исполнитель"),
    referenceColumn("subproject", "Подпроект", "ПодПроект"),
    stringColumn("client", "Клиент", "Клиент"),
    stringColumn("project", "Проект", "Проект"),
    decimalColumn(
      "responsibleHours",
      "Время факт ответственного",
      2,
      "sum",
      "ВремяФактОтвественного",
    ),
    decimalColumn(
      "clientHours",
      "Время для клиента",
      2,
      "sum",
      "ВремяДляКлиента",
    ),
  ],
  totals: ["actualHours", "executorHours", "responsibleHours", "clientHours"],
  defaultSort: [
    { columnId: "date", direction: "asc" },
    { columnId: "task", direction: "asc" },
  ],
  capabilities: capabilities({ pivot: true }),
  ...ported("billing-task-analysis", [
    "The default DCS variant groups by Дата and renders the task detail selection inside the group; the definition groups by every displayed dimension so task identity survives aggregation and the period-part columns stay populated. The week/month/quarter/year variants are reachable through request.groupBy on weekStart/month/quarter/year.",
    "The dump filters Задача.Статус = Enum.СтатусыЗадач.Сделано and a billing-date window; the evaluator applies both, deriving the fact split from the canonical per-participation rows.",
    "Дата приемки is selected by the DCS but the task read model exposes no acceptance timestamp, so it is a typed deferred column instead of a guessed date.",
  ], [
    {
      columnId: "acceptanceDate",
      reason:
        "The DCS selects Задача.ДатаПриемки, but the task reporting read model exposes only billingDate/createdAt; the acceptance timestamp is not modelled, so the column stays null instead of being inferred.",
    },
  ]),
});

const ANALIZ_FACT_DEF = defineReport({
  id: "actual-time-analysis",
  sourceName: "АнализФактическогоВремени",
  title: "Анализ фактического времени",
  purpose:
    "Actual-time analysis with period variants (day, week, month, year) over task participations.",
  rolePolicy: rolePolicy(["Финансы"], ["task:read", "payroll:read"]),
  parameters: [
    periodParameter("periodStart", "Дата начала", "ДатаНачала"),
    periodParameter("periodEnd", "Дата конца", "ДатаКонца"),
  ],
  groupings: ["date"],
  columns: [
    stringColumn("date", "Дата", "Дата"),
    referenceColumn("task", "Задача", "Задача"),
    stringColumn("client", "Клиент", "Клиент"),
    stringColumn("responsible", "Ответственный", "Ответственный"),
    stringColumn("executor", "Исполнитель", "Исполнитель"),
    decimalColumn("actualHours", "Время факт", 2, "sum", "ВремяФакт"),
    decimalColumn(
      "executorHours",
      "Время факт исполнителя",
      2,
      "sum",
      "ВремяФактИсполнителя",
    ),
    decimalColumn(
      "responsibleHours",
      "Время факт ответственного",
      2,
      "sum",
      "ВремяФактОтвественного",
    ),
    decimalColumn(
      "clientHours",
      "Время для клиента",
      2,
      "sum",
      "ВремяДляКлиента",
    ),
  ],
  totals: ["actualHours", "executorHours", "responsibleHours", "clientHours"],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "The DCS joins the production calendar on Задача.ДатаПриемки, filters and groups by that acceptance date and exposes five day/week/month/quarter/year variants; the task read model exposes billingDate/createdAt but no acceptance timestamp, so the date dimension and variant matrix cannot be reproduced.",
    [
      "task read model: acceptance timestamp (ДатаПриемки)",
      "period variant matrix execution",
    ],
  ),
});

const ANALITIKA_TRUDOZATRAT_DEF = defineReport({
  id: "labor-cost-analytics",
  sourceName: "АналитикаТрудозатрат",
  title: "Аналитика трудозатрат",
  purpose:
    "Labor-cost analytics per employee/task with client, executor, responsible and total hours.",
  rolePolicy: rolePolicy(FULL_RIGHTS, ["task:read"], { fullRightsOnly: true }),
  parameters: [
    periodParameter("periodStart", "Начало периода", "НачалоПериода"),
    periodParameter("periodEnd", "Конец периода", "КонецПериода"),
    filterParameter("reportPeriod", "Период отчета", "ПериодОтчета", "period", true),
    filterParameter("client", "Клиент", "Клиент", "filter", false),
    filterParameter("employee", "Сотрудник", "Сотрудник", "filter", false),
  ],
  groupings: ["employee", "task", "description"],
  columns: [
    stringColumn("employee", "Сотрудник", "Сотрудник"),
    referenceColumn("task", "Задача", "Задача"),
    stringColumn("description", "Краткое описание", "КраткоеОписание"),
    decimalColumn("clientHours", "Время для клиента", 2, "sum", "ВремяДляКлиента"),
    decimalColumn(
      "executorHours",
      "Трудозатраты исполнителя",
      2,
      "sum",
      "ИсполнительТрудозатраты",
    ),
    decimalColumn(
      "responsibleHours",
      "Трудозатраты ответственного",
      2,
      "sum",
      "ОтветственныйТрудозатраты",
    ),
    decimalColumn(
      "totalHours",
      "Итого трудозатраты",
      2,
      "sum",
      "ИтогоТрудозатраты",
    ),
  ],
  totals: ["clientHours", "executorHours", "responsibleHours", "totalHours"],
  defaultSort: [
    { columnId: "employee", direction: "asc" },
    { columnId: "task", direction: "asc" },
  ],
  capabilities: capabilities({ pivot: true }),
  ...ported("labor-cost-analytics", [
    "The DCS reads РегистрСведений.Работы by author and repeats the task's two role aggregates on both the responsible and the executor row; the evaluator reproduces that shape from participation minutes grouped by employee.",
    "ВремяДляКлиента comes from ЗадачиДляОплаты.КлиентскоеВремя (the platform projection of the task's client time) and is repeated on each role row exactly as the DCS does; the report total therefore sums the repeated values.",
    "The DCS filters by Задача.ДатаОбращения; the reporting task window uses billingDate (COALESCE billing_at/created_at), the same convention as the other ported task reports.",
  ]),
});

const DVIGENIA_DEF = defineReport({
  id: "document-movements",
  sourceName: "ДвиженияДокумента",
  title: "Движения документа",
  purpose:
    "Document movement drill-down (cash orders, tasks, timesheets) printed from the Макет layout.",
  rolePolicy: rolePolicy(
    [
      "АдминистраторБаз",
      "АдминистраторСервисов",
      "Клиент",
      "Менеджер",
      "Новичок",
      "ПерваяЛинияПоддержки",
      "ПростыеЗвонки",
      "Разработчик",
      "РазработчикТакси",
      "РедактированиеСтатусовВRFC",
      "РедакторВидовРабот",
      "ТехПоддержка",
      "Финансы",
    ],
    ["task:read"],
  ),
  columns: [
    stringColumn("document", "Документ", null),
    stringColumn("movementKind", "Вид движения", null),
    dateColumn("date", "Дата", null),
    stringColumn("register", "Регистр", null),
  ],
  capabilities: capabilities({ csv: false }),
  ...deferred(
    "No DataCompositionSchema exists: the report is a client-side Макет print driven by the form module and ManagerModule, so its columns are layout areas, not a typed dataset.",
    [
      "layout/Макет print model",
      "form-module document traversal",
      "no typed dataset to verify",
    ],
    ["The dump defines this report through Forms/ФормаОтчета/Ext/Form/Module.bsl and Templates/Макет."],
  ),
});

const DEBET_DEF = defineReport({
  id: "employee-debit",
  sourceName: "ДебетПоСотрудникам",
  title: "Дебет по сотрудникам",
  purpose:
    "Employee debit: time without a payslip valued at the participation rate plus accrued payslip amounts.",
  rolePolicy: rolePolicy(["Финансы"], ["payroll:read", "rate:read"]),
  parameters: [
    periodParameter("periodStart", "Дата начала", "ДатаНачала"),
    periodParameter("periodEnd", "Дата конца", "ДатаКонца"),
  ],
  groupings: ["employee"],
  columns: [
    stringColumn("employee", "Сотрудник", "Сотрудник"),
    decimalColumn(
      "earnedWithoutPayslip",
      "Заработано без РЛ",
      2,
      "sum",
      "ЗаработаноБезРЛ",
    ),
    decimalColumn(
      "earnedWithPayslip",
      "Заработано (в РЛ но не оплачено)",
      2,
      "sum",
      "ЗаработаноСРЛ",
    ),
    decimalColumn(
      "timeWithoutPayslip",
      "Время без РЛ",
      2,
      "sum",
      "ВремяБезРЛ",
    ),
  ],
  totals: ["earnedWithPayslip", "earnedWithoutPayslip", "timeWithoutPayslip"],
  capabilities: capabilities({ pivot: true }),
  ...ported("employee-debit", [
    "The dump aggregates four UNION participation branches; the engine aggregates one row per employee and participation type, so the participation dimension is retained as an internal key and not displayed.",
  ]),
});

const DINAMIKA_DEF = defineReport({
  id: "planned-hours-dynamics",
  sourceName: "ДинамикаПлановыхЧасов",
  title: "Динамика плановых часов",
  purpose:
    "Planned-hours dynamics per task and status transition between two snapshot dates.",
  rolePolicy: rolePolicy(FULL_RIGHTS, ["task:read"], { fullRightsOnly: true }),
  parameters: [
    periodParameter("snapshotStart", "Дата среза нач", "ДатаСрезаНач"),
    periodParameter("snapshotEnd", "Дата среза кон", "ДатаСрезаКон"),
    filterParameter("status", "Статус", "Статус", "status", false),
  ],
  groupings: ["snapshotDate", "movementType"],
  columns: [
    dateColumn("snapshotDate", "Дата среза", "ДатаСреза"),
    stringColumn("movementType", "Тип движения", "ТипДвижения"),
    referenceColumn("task", "Задача", "Задача"),
    stringColumn("client", "Клиент", "ЗадачаКлиент"),
    stringColumn("project", "Проект", "ЗадачаПроект"),
    stringColumn("subproject", "Подпроект", "ЗадачаПодПроект"),
    stringColumn("responsible", "Ответственный", "ЗадачаОтветственный"),
    stringColumn("executor", "Исполнитель", "ЗадачаИсполнитель"),
    referenceColumn("previousStatus", "Предыдущий статус", "ПредыдущийСтатус"),
    referenceColumn("status", "Статус", "Статус"),
    decimalColumn("plannedHours", "План время", 2, "sum", "ПланВремя"),
  ],
  totals: ["plannedHours"],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "The schema diffs ПланВремя between two task snapshots and groups by the snapshot date and movement type; the task history read model is not yet exposed.",
    ["task history read model: plan hours over time", "DCS snapshot diff"],
  ),
});

const DURATION_DEF = defineReport({
  id: "task-status-duration",
  sourceName: "ДлительностьСтатусовЗадач",
  title: "Длительность статусов задач",
  purpose:
    "Task status duration versus the normative time with an absolute and percentage deviation.",
  rolePolicy: rolePolicy(FULL_RIGHTS, ["task:read"], { fullRightsOnly: true }),
  parameters: [
    periodParameter("period", "Период", "Период"),
    filterParameter("currentDate", "Текущая дата", "ТекущаяДата", "date", true),
  ],
  groupings: ["status"],
  columns: [
    referenceColumn("status", "Статус", "Статус"),
    decimalColumn("duration", "Длительность", 2, "sum", "Длительность"),
    decimalColumn("normHours", "Норма времени", 2, "sum", "НормаВремени"),
    decimalColumn("difference", "Разница", 2, "sum", "Разница"),
    decimalColumn("differencePercent", "Разница процент", 2, "none", "РазницаПроцент"),
  ],
  totals: ["duration", "normHours", "difference"],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "РазницаПроцент is a division-based DCS percentage with an average total, which M-002 refuses to compute as a non-terminating quota, and the status-duration register is not exposed by the task port.",
    [
      "status-duration information register",
      "non-terminating percentage division",
      "non-additive average total",
    ],
  ),
});

const DOHODY_DEF = defineReport({
  id: "revenue-and-expenses",
  sourceName: "ДоходыИРасходы",
  title: "Доходы и расходы",
  purpose:
    "Revenue and expenses per task: billed amount, payroll cost, profit and margin.",
  rolePolicy: rolePolicy(["Финансы"], ["payroll:read", "rate:read"]),
  parameters: [
    periodParameter("periodStart", "Начало периода", "НачалоПериода"),
    periodParameter("periodEnd", "Конец периода", "КонецПериода"),
  ],
  groupings: ["client", "project", "assignment", "task"],
  columns: [
    stringColumn("client", "Клиент", "Клиент"),
    stringColumn("project", "Проект", "Проект"),
    stringColumn("assignment", "Задание", "Задание"),
    referenceColumn("task", "Задача", "Задача"),
    decimalColumn("cost", "Себестоимость", 2, "sum", "Себестоимость"),
    decimalColumn("billed", "Сумма", 2, "sum", "Сумма"),
    decimalColumn("profit", "Прибыль", 2, "sum", "Прибыль"),
    decimalColumn("marginPercent", "Маржа", 2, "average", "ПроцентНаценки"),
  ],
  totals: ["cost", "billed", "profit"],
  capabilities: capabilities({ pivot: true, chart: true }),
  ...ported(
    "revenue-and-expenses",
    [
      "The dump joins the per-task payroll subquery to every LUVr row of that task, so a task with several LUVr rows contributes its cost once per row; the ported evaluator reproduces that join instead of de-duplicating it.",
      "The ДиаграммаПрибыли variant charts Прибыль grouped by Клиент; the chart capability is declared, the presentation is the client's job.",
    ],
    [
      {
        columnId: "marginPercent",
        reason:
          "ПроцентНаценки = ВЫБОР КОГДА Сумма = 0 ТОГДА 100 ИНАЧЕ (Сумма-Себестоимость)/Сумма*100 КОНЕЦ is a non-terminating division totalled with Среднее; exact arithmetic refuses it and rounding is not allowed without approval.",
      },
    ],
  ),
});

const ZAGRUZ_DINAMIKA_DEF = defineReport({
  id: "developer-load-dynamics",
  sourceName: "ЗагруженностьРазработчикаДинамика",
  title: "Загруженность разработчика (динамика)",
  purpose:
    "Developer load over time rendered as a Gantt chart of planned and actual workload.",
  rolePolicy: rolePolicy(FULL_RIGHTS, ["task:read", "payroll:read"], {
    fullRightsOnly: true,
  }),
  columns: [
    stringColumn("employee", "Сотрудник", null),
    dateColumn("periodStart", "Начало", null),
    dateColumn("periodEnd", "Окончание", null),
    decimalColumn("plannedHours", "План", 2, "sum", null),
    decimalColumn("actualHours", "Факт", 2, "sum", null),
  ],
  totals: ["plannedHours", "actualHours"],
  capabilities: capabilities({ gantt: true, csv: false }),
  ...deferred(
    "No DataCompositionSchema exists: the report is built in the form module as a ДиаграммаГанта with layout areas, so only the visual contract is known.",
    ["Gantt presentation model", "form-module dataset", "no typed dataset to verify"],
    [
      "The dump defines this report through Forms/ФормаОтчета/Ext/Form/Module.bsl and Templates/Макет.",
    ],
  ),
});

const ZAGRUZ_STATIKA_DEF = defineReport({
  id: "developer-load-static",
  sourceName: "ЗагруженностьРазработчикаСтатика",
  title: "Загруженность разработчика (статика)",
  purpose: "Developer load for a period: planned hours versus working time.",
  rolePolicy: rolePolicy(FULL_RIGHTS, ["task:read", "payroll:read"], {
    fullRightsOnly: true,
  }),
  parameters: [
    periodParameter("period", "Период", "Период"),
    periodParameter("dateFrom", "Дата нач", "ДатаНач"),
    periodParameter("dateTo", "Дата кон", "ДатаКон"),
  ],
  groupings: ["executor"],
  columns: [
    stringColumn("executor", "Исполнитель", "Исполнитель"),
    decimalColumn("plannedHours", "Время план", 2, "sum", "ВремяПлан"),
    decimalColumn("workingHours", "Рабочее время", 2, "sum", "РабочееВремя"),
  ],
  totals: ["plannedHours", "workingHours"],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "The schema compares planned task hours with the working-time register, and the production-calendar/working-time join is not yet exposed through the reporting ports.",
    ["working-time register read model", "planned-vs-working-time join"],
  ),
});

const ZADACHI_BEZ_DEF = defineReport({
  id: "tasks-without-agreed-hours",
  sourceName: "ЗадачиБезСогласованныхЧасов",
  title: "Задачи без согласованных часов",
  purpose:
    "Tasks lacking agreed client hours, grouped by client, responsible, RFC and project.",
  rolePolicy: rolePolicy(FULL_RIGHTS, ["task:read"], { fullRightsOnly: true }),
  parameters: [
    periodParameter("periodStart", "Дата начала", "ДатаНачала"),
    periodParameter("periodEnd", "Дата окончания", "ДатаОкончания"),
  ],
  groupings: ["client", "responsible", "rfc", "project"],
  columns: [
    stringColumn("client", "Клиент", "Клиент"),
    stringColumn("responsible", "Ответственный", "Ответственный"),
    stringColumn("rfc", "RFC", "RFC"),
    stringColumn("project", "Проект", "Проект"),
    referenceColumn("task", "Задача", "Задача"),
    stringColumn("description", "Краткое описание", "КраткоеОписание"),
    decimalColumn("time", "Время", 2, "sum", "Время"),
  ],
  totals: ["time"],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "The schema filters tasks whose agreed client hours are empty or zero after joining the RFC hours register; the agreed-hours projection is not exposed by the task port.",
    ["RFC agreed-hours register read model", "task/RFC/проект join"],
  ),
});

const ZARABOTOK_DEF = defineReport({
  id: "employee-earnings",
  sourceName: "ЗаработокСотрудников",
  title: "Заработок сотрудников",
  purpose:
    "Employee earnings per period from payslip amounts, grouped by the report period.",
  rolePolicy: rolePolicy(FULL_RIGHTS, ["payroll:read"], { fullRightsOnly: true }),
  parameters: [
    periodParameter("periodStart", "Дата начала", "ДатаНачала"),
    periodParameter("periodEnd", "Дата конца", "ДатаКонца"),
    filterParameter("period", "Период", "Период", "period", true),
  ],
  groupings: ["period"],
  columns: [
    stringColumn("period", "Период", "Период"),
    decimalColumn("earned", "Заработано", 2, "sum", "Заработано"),
  ],
  totals: ["earned"],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "The four UNION branches value executor, responsible, author and curator time with different rules (responsible adds client time / 2, author is a fixed 5 minutes, curator uses the trainee rate) and group by month/client/system/task type/project; the payroll projection exposes employee/time/rate/earned but none of those dimensions or branch rules.",
    [
      "payroll read model: client/system/task-type/project dimensions",
      "rate read model: author/responsible/curator branch rules",
    ],
  ),
});

const ZVONKI_DEF = defineReport({
  id: "unknown-caller-calls",
  sourceName: "ЗвонкиОтНеизвестногоАбонента",
  title: "Звонки (неизвестный абонент)",
  purpose:
    "Calls from an unknown subscriber with phone-number and spam dimensions.",
  rolePolicy: rolePolicy(FULL_RIGHTS, ["task:read"], { fullRightsOnly: true }),
  parameters: [
    filterParameter("subscriberContact", "Абонент контакт", "АбонентКонтакт", "filter", false),
  ],
  groupings: ["phoneNumber", "call"],
  columns: [
    stringColumn("phoneNumber", "Номер телефона", "НомерТелефона"),
    booleanColumn("spam", "Спам", "Спам"),
    referenceColumn("call", "Звонок", "Звонок"),
    dateColumn("date", "Дата", "Дата"),
    integerColumn("callCount", "Количество звонков", "sum", "КоличествоЗвонков"),
  ],
  totals: ["callCount"],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "The schema reads the telephony call register with a contact filter; the reporting ports expose no call read model yet.",
    ["telephony call register read model", "M-043 integration projection"],
  ),
});

const KALENDAR_OTPUSKOV_DEF = defineReport({
  id: "vacation-calendar",
  sourceName: "КалендарьОтпусков",
  title: "Календарь отпусков",
  purpose:
    "Vacation Gantt calendar per employee with the approved, approving and draft request statuses.",
  rolePolicy: rolePolicy(["Менеджер", "ПомощникДиректора"], ["task:read"]),
  columns: [
    stringColumn("employee", "Сотрудник", null),
    dateColumn("startDate", "Дата начала", null),
    dateColumn("endDate", "Дата конца", null),
    referenceColumn("status", "Статус", null),
  ],
  capabilities: capabilities({ gantt: true, csv: false }),
  ...deferred(
    "No DataCompositionSchema exists: the form module fills a ДиаграммаГанта per employee from ЗаявлениеНаОтпуск rows; the leave read model exposes accruals, not the Gantt interval contract.",
    ["Gantt presentation model", "leave request interval projection", "no typed dataset"],
    [
      "The dump builds the timeline in Forms/ФормаОтчета/Ext/Form/Module.bsl with ДиаграммаГанта.УстановитьТочку.",
    ],
  ),
});

const KREDIT_DEF = defineReport({
  id: "client-credit",
  sourceName: "КредитПоКлиентам",
  title: "Кредит по клиентам",
  purpose:
    "Client credit: unbilled client time plus billed-but-unpaid timesheet time, valued at the client hour rate.",
  rolePolicy: rolePolicy(["ПомощникДиректора", "Финансы"], ["rate:read"]),
  parameters: [
    periodParameter("periodStart", "Дата начала", "ДатаНачала"),
    periodParameter("periodEnd", "Дата конца", "ДатаКонца"),
  ],
  groupings: ["client"],
  columns: [
    stringColumn("client", "Клиент", "Клиент"),
    decimalColumn(
      "billedWithoutTimesheet",
      "Выставлено (без ЛУВРа)",
      2,
      "sum",
      "ВыставленоБезЛУВР",
    ),
    decimalColumn(
      "billedWithTimesheet",
      "Выставлено (В ЛУВРе но не оплачено)",
      2,
      "sum",
      "ВыставленоСЛУВР",
    ),
  ],
  totals: ["billedWithoutTimesheet", "billedWithTimesheet"],
  capabilities: capabilities({ pivot: true }),
  ...ported("client-credit", [
    "ЕСТЬNULL(СтоимостьКлиентскогоЧаса.Ставка, 0) is preserved: a missing dated client rate contributes zero to the amount and increments the integrity counter unratedRowCount instead of silently disappearing.",
    "The DCS HAVING keeps only clients with a positive column; includeZero reproduces the disabled-HAVING variant.",
  ]),
});

const NEAKTIVNYE_DEF = defineReport({
  id: "inactive-rfcs",
  sourceName: "НеактивныеRFC",
  title: "Неактивные RFC",
  purpose:
    "RFCs without any open (non-closed, non-deleted) linked task, grouped by client.",
  rolePolicy: rolePolicy(FULL_RIGHTS, ["task:read"], { fullRightsOnly: true }),
  parameters: [
    requiredStatusParameter("closedStatuses", "Статусы закрыт", "СтатусыЗакрыт"),
  ],
  groupings: ["client", "rfc", "name", "responsible"],
  columns: [
    stringColumn("client", "Клиент", "Клиент"),
    referenceColumn("rfc", "RFC", "Ссылка"),
    stringColumn("name", "Наименование", "Наименование"),
    stringColumn("responsible", "Ответственный", "Ответственный"),
  ],
  capabilities: capabilities({ pivot: true }),
  ...ported("inactive-rfcs", [
    DETAIL_GROUPING_PARITY_NOTE,
    "The dump's second NOT IN branch compares Задача.ПодПроект against RFC references, a type-mismatched legacy quirk that can never match; the ported evaluator keeps only the confirmed Основание branch and records the deviation.",
  ]),
});

const NEZAKRYTYE_DEF = defineReport({
  id: "open-rfcs",
  sourceName: "НезакрытыеRFC",
  title: "Незакрытые RFC",
  purpose:
    "Open RFCs whose tasks have timesheet lines, grouped by client/RFC/responsible.",
  rolePolicy: rolePolicy(FULL_RIGHTS, ["task:read"], { fullRightsOnly: true }),
  groupings: ["client", "rfc", "rfcName", "responsible"],
  columns: [
    stringColumn("client", "Клиент", "Клиент"),
    referenceColumn("rfc", "RFC", "RFC"),
    stringColumn("rfcName", "Наименование", "КраткоеНаименованиеRFC"),
    stringColumn("responsible", "Ответственный", "ОтветственныйRFC"),
    referenceColumn("task", "Задача", "Задача"),
    stringColumn("taskName", "Наименование задачи", "КраткоеНаименованиеЗадачи"),
    referenceColumn("timesheet", "Лист учета", "ЛистУчета"),
  ],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "The schema compares Документ.Задача.Основание.Статус (Enum.СтатусыЗадания) with Enum.СтатусыИнцидента.Закрыт, an inconsistent enum vocabulary whose effective behavior cannot be proven without an infobase run; porting it would fabricate a closed-status rule.",
    [
      "inconsistent dump enum vocabulary",
      "RFC/task close status semantics",
      "no fixture possible without an infobase run",
    ],
  ),
});

const NEOPLACHENNYE_DEF = defineReport({
  id: "unpaid-rfcs",
  sourceName: "НеоплаченныеRFC",
  title: "Неоплаченные RFC",
  purpose:
    "RFC/task list filtered by task status, grouped by client, RFC, RFC status and responsible.",
  rolePolicy: rolePolicy(["ПомощникДиректора"], ["task:read"]),
  parameters: [
    requiredStatusParameter("taskStatuses", "Статус задачи", "СтатусЗадачи"),
  ],
  groupings: ["client", "rfc", "rfcStatus", "rfcName", "responsible", "task", "taskStatus"],
  columns: [
    stringColumn("client", "Клиент", "Клиент"),
    referenceColumn("rfc", "RFC", "RFC"),
    stringColumn("rfcName", "Наименование RFC", "НаименованиеRFC"),
    stringColumn("rfcStatus", "Статус RFC", "СтатусRFC"),
    stringColumn("responsible", "Ответственный RFC", "ОтветственныйRFC"),
    referenceColumn("task", "Задача", "Задача"),
    stringColumn("taskStatus", "Статус задачи", "СтатусЗадачи"),
  ],
  capabilities: capabilities({ pivot: true }),
  ...ported("unpaid-rfcs", [
    "The dump's FROM lists Документ.Задание and Документ.Задача without a join predicate (a cartesian legacy quirk); the ported evaluator links the RFC to its task through the task's Основание link, the same deviation recorded by M-033.",
    "With no task-status filter the DCS В(&СтатусЗадачи) matches nothing; the ported evaluator returns an explicit no-data result instead of every row.",
  ]),
});

const OPLACHENNYE_DEF = defineReport({
  id: "paid-rfcs-for-closure",
  sourceName: "ОплаченныеRFCДляЗакрытия",
  title: "Оплаченные RFC для закрытия",
  purpose:
    "Paid timesheets whose linked RFC is still open, grouped by client and timesheet.",
  rolePolicy: rolePolicy(FULL_RIGHTS, ["task:read", "rate:read"], {
    fullRightsOnly: true,
  }),
  parameters: [
    filterParameter("rfcStatus", "Статус", "Статус", "status", false),
    filterParameter("client", "Клиент", "Клиент", "filter", false),
    filterParameter("responsible", "Ответственный", "Ответственный", "filter", false),
    periodParameter("dateFrom", "Дата начала", "ДатаНачала"),
    periodParameter("dateTo", "Дата окончания", "ДатаОкончания"),
  ],
  groupings: [
    "client",
    "timesheet",
    "rfc",
    "rfcName",
    "description",
    "createdAt",
    "responsible",
    "status",
    "system",
  ],
  columns: [
    stringColumn("client", "Клиент", "Клиент"),
    referenceColumn("timesheet", "ЛУВР", "ЛУВР"),
    referenceColumn("rfc", "RFC", "RFC"),
    stringColumn("rfcName", "Наименование RFC", "НаименованиеRFC"),
    stringColumn("description", "Описание", "Описание"),
    dateColumn("createdAt", "Дата создания", "ДатаСоздания"),
    stringColumn("responsible", "Ответственный", "Ответственный"),
    stringColumn("status", "Статус", "Статус"),
    stringColumn("system", "Система", "Система"),
  ],
  capabilities: capabilities({ pivot: true }),
  ...ported("paid-rfcs-for-closure", [
    DETAIL_GROUPING_PARITY_NOTE,
    "The dump's Статус parameter is typed as Enum.СтатусыИнцидента while it filters Задание.Статус (Enum.СтатусыЗадания), a configuration inconsistency; the ported evaluator applies the status filter against the RFC status vocabulary returned by the read model.",
  ]),
});

const OTRABOTANNYE_DEF = defineReport({
  id: "worked-hours",
  sourceName: "ОтработанныеЧасы",
  title: "Отработанные часы",
  purpose:
    "Worked hours per author with planned and spent time and task/project detail.",
  rolePolicy: rolePolicy(
    ["Менеджер", "ПерваяЛинияПоддержки", "Разработчик", "РазработчикТакси", "ТехПоддержка"],
    ["task:read"],
  ),
  parameters: [
    periodParameter("periodStart", "Начало периода", "НачалоПериода"),
    periodParameter("periodEnd", "Конец периода", "КонецПериода"),
    filterParameter("period", "Период", "Период", "period", true),
    filterParameter("timeMeasure", "Измерение времени", "ИзмерениеВремени", "filter", true),
    filterParameter("taskSelection", "Выбор задач", "ВыборЗадач", "filter", true),
  ],
  groupings: ["author"],
  columns: [
    stringColumn("author", "Автор", "Автор"),
    stringColumn("project", "Проект", "Проект"),
    stringColumn("taskNumber", "Номер задачи", "НомерЗадачи"),
    stringColumn("taskName", "Наименование задачи", "НаименованиеЗадачи"),
    stringColumn("status", "Статус", "Статус"),
    stringColumn("responsible", "Ответственный", "Ответственный"),
    stringColumn("executor", "Исполнитель", "Исполнитель"),
    decimalColumn("plannedHours", "Время план", 2, "sum", "ВремяПлан"),
    decimalColumn(
      "spentHours",
      "Время потраченное",
      2,
      "sum",
      "ВремяПотраченное",
    ),
  ],
  totals: ["spentHours"],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "The DCS reads Документ.ОтчетОРаботе.Задачи (the daily work-report document) and the task plan/fact slice, then derives ВремяПотраченное with a minutes/hours measurement switch; the work-report document projection is not modelled by the reporting ports.",
    [
      "work-report document projection (ОтчетОРаботе)",
      "task plan/fact slice (Задачи.СрезПоследних)",
      "time-measure variant",
    ],
  ),
});

const OTCHET_ZADACHI_DEF = defineReport({
  id: "task-report",
  sourceName: "ОтчетПоЗадачам",
  title: "Отчет по задачам",
  purpose:
    "Task report per executor and month with plan/fact executor hours and payslip membership.",
  rolePolicy: rolePolicy(["Разработчик", "РазработчикТакси"], ["task:read"]),
  parameters: [
    periodParameter("dateFrom", "Дата начала", "ДатаНачала"),
    periodParameter("dateTo", "Дата окончания", "ДатаОкончания"),
    filterParameter("executor", "Исполнитель", "Исполнитель", "filter", false),
    filterParameter("standardPeriod", "Стандартный период", "СтандартныйПериод", "period", false),
    filterParameter("inPayslip", "В расчетном листе", "ВРасчетномЛисте", "boolean", false),
    filterParameter(
      "inPayslipOnForm",
      "В расчетном листе (форма)",
      "ВРасчетномЛистеНаФорме",
      "boolean",
      false,
    ),
  ],
  groupings: ["executor", "month", "task"],
  columns: [
    stringColumn("executor", "Исполнитель", "Исполнитель"),
    dateColumn("month", "Месяц", "Месяц"),
    referenceColumn("task", "Задача", "Ссылка"),
    referenceColumn("status", "Статус", "Статус"),
    dateColumn("completedAt", "Дата исполнения", "ДатаИсполнения"),
    dateColumn("handedAt", "Дата передачи исполнителю", "ДатаПередачиИсполнителю"),
    dateColumn("acceptedAt", "Дата приемки", "ДатаПриемки"),
    stringColumn("description", "Краткое описание", "КраткоеОписание"),
    stringColumn("descriptionFull", "Описание", "Описание"),
    stringColumn("responsible", "Ответственный", "Ответственный"),
    referenceColumn("payslip", "Расчетный лист", "РасчетныйЛист"),
    decimalColumn(
      "plannedExecutorHours",
      "Время план исполнителя",
      2,
      "sum",
      "ВремяПланИсполнителя",
    ),
    decimalColumn(
      "actualExecutorHours",
      "Время факт исполнителя",
      2,
      "sum",
      "ВремяФактИсполнителя",
    ),
  ],
  totals: ["plannedExecutorHours", "actualExecutorHours"],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "The schema groups by eleven fields including month and payslip membership and filters on two derived payslip flags; the payslip-membership projection is not exposed by the task port.",
    ["task read model: payslip membership", "month grouping", "derived boolean filters"],
  ),
});

const OBLAKA_DEF = defineReport({
  id: "cloud-report",
  sourceName: "ОтчетПоОблакам",
  title: "Отчет по облакам",
  purpose:
    "Cloud economics: cost, user capacity, occupancy, potential/current revenue, profit and margin per cloud.",
  rolePolicy: rolePolicy(FULL_RIGHTS, ["payroll:read", "rate:read"], {
    fullRightsOnly: true,
  }),
  groupings: ["cloud"],
  columns: [
    referenceColumn("cloud", "Ссылка", "Ссылка"),
    decimalColumn("cost", "Стоимость", 2, "sum", "Стоимость"),
    integerColumn(
      "maxUsers",
      "Максимальное количество пользователей",
      "sum",
      "МаксимальноеКоличествоПользователей",
    ),
    integerColumn(
      "currentUsers",
      "Текущее количество пользователей",
      "sum",
      "ТекущееКоличествоПользователей",
    ),
    decimalColumn(
      "maxUserCost",
      "Макс стоимость пользования в облаке",
      2,
      "sum",
      "МаксСтоимостьПользованияВОблаке",
    ),
    decimalColumn(
      "potentialRevenue",
      "Потенциальный максимальный доход",
      2,
      "sum",
      "ПотенциальныйМаксимальныйДоход",
    ),
    decimalColumn("currentRevenue", "Текущий доход", 2, "sum", "ТекущийДоход"),
    decimalColumn("profit", "Прибыль", 2, "sum", "Прибыль"),
    decimalColumn("margin", "Маржа", 2, "average", "Маржа"),
    decimalColumn("occupancy", "Заселенность", 2, "average", "Заселенность"),
    integerColumn("freeSeats", "Свободные места", "sum", "СвободныеМеста"),
    decimalColumn(
      "lostProfit",
      "Недополученная прибыль",
      2,
      "sum",
      "НедополученнаяПрибыль",
    ),
  ],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "The schema derives Маржа and Заселенность as DCS ratios with average totals over the cloud cost/price tables; both are non-terminating divisions and the cloud read model is not exposed.",
    [
      "non-terminating ratio (Маржа, Заселенность)",
      "non-additive average totals",
      "cloud cost/price read model",
    ],
  ),
});

const OTCHET_OTPUSK_DEF = defineReport({
  id: "vacation-report",
  sourceName: "ОтчетПоОтпускам",
  title: "Отчет по отпускам",
  purpose:
    "Vacation report per employee: accounting year, vacation days, paid days and intervals.",
  rolePolicy: rolePolicy(["ПомощникДиректора"], ["task:read"]),
  parameters: [
    filterParameter("currentDate", "Текущая дата", "ТекущаяДата", "date", true),
  ],
  groupings: ["employee"],
  columns: [
    stringColumn("employee", "Сотрудник", "Сотрудник"),
    dateColumn("accountingYearStart", "Начало расчетного года", "НачалоРасчетногоГода"),
    dateColumn("accountingYearEnd", "Конец расчетного года", "КонецРасчетногоГода"),
    decimalColumn("dayCount", "Количество дней", 2, "sum", "КоличествоДней"),
    decimalColumn(
      "paidDayCount",
      "Количество оплаченных дней",
      2,
      "sum",
      "КоличествоОплаченныхДней",
    ),
    dateColumn("startDate", "Дата начала", "ДатаНачала"),
    dateColumn("endDate", "Дата конца", "ДатаКонца"),
    referenceColumn("request", "Ссылка", "Ссылка"),
    decimalColumn("days", "Дней", 2, "sum", "Дней"),
  ],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "The schema unions the vacation accrual dataset with the leave-request dataset and computes the accounting-year window; M-028 keeps an in-module accrual ledger whose reporting projection is not yet exposed.",
    [
      "leave accrual reporting projection",
      "accounting-year window computation",
      "two-dataset union",
    ],
  ),
});

const PROEKTY_DEF = defineReport({
  id: "project-report",
  sourceName: "ОтчетПоПроектам",
  title: "Отчет по проектам",
  purpose:
    "Project register grouped by firm and client with contract type, responsible and required date.",
  rolePolicy: rolePolicy(
    ["Менеджер", "ПерваяЛинияПоддержки", "ТехПоддержка"],
    ["project:read"],
  ),
  parameters: [
    periodParameter("periodStart", "Начало периода", "НачалоПериода"),
    periodParameter("periodEnd", "Конец периода", "КонецПериода"),
  ],
  groupings: [
    "firm",
    "client",
    "project",
    "contractType",
    "responsible",
    "requiredDate",
    "description",
    "status",
    "date",
    "signedAt",
    "nextContactAt",
  ],
  columns: [
    stringColumn("firm", "Фирма", "Фирма"),
    stringColumn("client", "Клиент", "Клиент"),
    referenceColumn("project", "Проект", "Ссылка"),
    stringColumn("contractType", "Тип договора", "ТипДоговора"),
    stringColumn("responsible", "Ответственный", "Ответственный"),
    dateColumn("requiredDate", "Требуемая дата", "ТребуемаяДата"),
    stringColumn("description", "Описание", "Описание"),
    referenceColumn("status", "Статус", "Статус"),
    dateColumn("date", "Дата", "Дата"),
    dateColumn("signedAt", "Дата подписания", "ДатаПодписания"),
    dateColumn("nextContactAt", "Дата следующего контакта", "ДатаСледующегоКонтакта"),
  ],
  capabilities: capabilities({ pivot: true }),
  ...ported("project-report", [
    DETAIL_GROUPING_PARITY_NOTE,
    "The DCS declares НачалоПериода and КонецПериода but the query has no WHERE clause, so the parameters never filter; declaredPeriodUnused records that and the evaluator ignores them for parity.",
  ]),
});

const PLANFAKT_DEF = defineReport({
  id: "plan-fact-task-analysis",
  sourceName: "ПланФактныйАнализЗадач",
  title: "План-фактный анализ задач",
  purpose:
    "Plan-fact task analysis with planned, actual and overtime hours per task.",
  rolePolicy: rolePolicy(
    ["Менеджер", "ПерваяЛинияПоддержки", "Разработчик", "РазработчикТакси", "ТехПоддержка"],
    ["task:read"],
  ),
  parameters: [
    periodParameter("period", "Период", "Период"),
    filterParameter("assignment", "Задание", "Задание", "filter", false),
    filterParameter("project", "Проект", "Проект", "filter", false),
    filterParameter("showCompleted", "Показывать завершенные", "ПоказыватьЗавершенные", "boolean", false),
    periodParameter("periodStart", "Начало периода", "НачалоПериода"),
    periodParameter("periodEnd", "Окончание периода", "ОкончаниеПериода"),
  ],
  columns: [
    referenceColumn("task", "Задача", "Задача"),
    stringColumn("number", "Номер", "Номер"),
    stringColumn("description", "Описание", "Описание"),
    decimalColumn("plannedHours", "Время план", 2, "sum", "ВремяПлан"),
    decimalColumn("actualHours", "Время факт", 2, "sum", "ВремяФакт"),
    decimalColumn("overtimeHours", "Переработка", 2, "sum", "Переработка"),
  ],
  totals: ["plannedHours", "actualHours", "overtimeHours"],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "Переработка is a DCS calculated expression over plan/fact task time with a non-additive presentation, and the plan/fact task-time projection is not yet exposed.",
    ["task read model: plan/fact time", "DCS calculated expression"],
  ),
});

const POTERI_LUVR_DEF = defineReport({
  id: "timesheet-losses",
  sourceName: "ПотериПоЛУВР",
  title: "Потери по ЛУВР",
  purpose:
    "Billed versus earned turnover per client and project, with the loss difference.",
  rolePolicy: rolePolicy(["Финансы"], ["payroll:read"]),
  parameters: [
    periodParameter("periodStart", "Начало периода", "НачалоПериода"),
    periodParameter("periodEnd", "Конец периода", "КонецПериода"),
  ],
  groupings: ["client", "project"],
  columns: [
    stringColumn("client", "Клиент", "Клиент"),
    stringColumn("project", "Проект", "Проект"),
    decimalColumn("billed", "Выставлено", 2, "sum", "Выставлено"),
    decimalColumn("earned", "Заработано", 2, "sum", "Заработано"),
    decimalColumn("difference", "Разница", 2, "sum", "Разница"),
  ],
  totals: ["billed", "earned", "difference"],
  capabilities: capabilities({ pivot: true, chart: true }),
  ...ported("timesheet-losses", [
    "Разница = Выставлено - Заработано is computed from the two turnover resources exactly, never recomputed from a ratio.",
    "The register turnover window is the report period resolved through the production calendar.",
  ]),
});

const POTERI_OCENKA_DEF = defineReport({
  id: "task-estimate-losses",
  sourceName: "ПотериПоОценкеЗадач",
  title: "Потери по оценке задач",
  purpose:
    "Estimate losses: billed client time plus RFC hours versus earned client time, per task and month.",
  rolePolicy: rolePolicy(["Финансы"], ["payroll:read", "rate:read"]),
  parameters: [
    periodParameter("dateFrom", "Дата начала", "ДатаНачала"),
    periodParameter("dateTo", "Дата конца", "ДатаКонца"),
  ],
  columns: [
    dateColumn("month", "Месяц", "Месяц"),
    referenceColumn("task", "Задача", "Задача"),
    stringColumn("client", "Клиент", "Клиент"),
    stringColumn("executor", "Исполнитель", "Исполнитель"),
    stringColumn("responsible", "Ответственный", "Ответственный"),
    stringColumn("rfcStatus", "Статус RFC", "СтатусRFC"),
    decimalColumn("billed", "Выставлено", 2, "sum", "Выставлено"),
    decimalColumn("earned", "Заработано", 2, "sum", "Заработано"),
    decimalColumn("difference", "Разница (рубль)", 2, "sum", "Разница"),
  ],
  totals: ["billed", "earned", "difference"],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "Выставлено adds RFCДляОплаты.КоличествоЧасов * Ставка to the billed client time, so the RFC agreed-hours register and the RFC payment-flag projection are required before the total can be proven.",
    [
      "RFC agreed-hours read model (RFCДляОплаты.КоличествоЧасов)",
      "RFC payment flag (Задание.ОплатаПоRFC)",
      "month grouping",
    ],
  ),
});

const POTERI_OCENKA_RFS_DEF = defineReport({
  id: "task-estimate-losses-rfs",
  sourceName: "ПотериПоОценкеЗадачРФС",
  title: "Потери по оценке задач РФС",
  purpose:
    "Estimate losses over the RFC-hours dataset with period variants and the dated client rate.",
  rolePolicy: rolePolicy(["Финансы"], ["payroll:read", "rate:read"]),
  parameters: [
    periodParameter("reportPeriod", "Период отчета", "ПериодОтчета"),
    periodParameter("periodEnd", "Конец периода", "КонецПериода"),
    periodParameter("periodStart", "Начало периода", "НачалоПериода"),
  ],
  columns: [
    dateColumn("period", "Период", "Период"),
    referenceColumn("task", "Задача", "Задача"),
    stringColumn("client", "Клиент", "Клиент"),
    decimalColumn("billed", "Выставлено", 2, "sum", "Выставлено"),
    decimalColumn("earned", "Заработано", 2, "sum", "Заработано"),
    decimalColumn("difference", "Разница", 2, "sum", "Разница"),
  ],
  totals: ["billed", "earned", "difference"],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "The ObjectModule loads ОбщийЗадачи.ПоулчитьСтоимостьКлиентскогоЧаса() into a temporary table and the DCS sums RFC hours with period variants; the RFC-hours dataset and the temporary-table rate injection have no port.",
    [
      "RFC hours dataset",
      "temporary-table client-rate injection",
      "period variants",
    ],
  ),
});

const PRAVA_DOSTUPA_DEF = defineReport({
  id: "access-rights",
  sourceName: "ПраваДоступа",
  title: "Права доступа",
  purpose:
    "Access-rights report over users, roles and object permissions printed from the Макет layout.",
  rolePolicy: rolePolicy(FULL_RIGHTS, ["user:manage"], { fullRightsOnly: true }),
  columns: [
    stringColumn("user", "Пользователь", null),
    stringColumn("role", "Роль", null),
    stringColumn("object", "Объект", null),
    stringColumn("right", "Право", null),
    booleanColumn("granted", "Разрешено", null),
  ],
  capabilities: capabilities({ csv: false }),
  ...deferred(
    "No DataCompositionSchema exists: a 1531-line form module walks roles and metadata objects and prints the Макет layout; the result is a permission audit, not a dataset.",
    ["layout print model", "role/metadata traversal", "no typed dataset to verify"],
  ),
});

const PREBYVANIE_DEF = defineReport({
  id: "workplace-presence",
  sourceName: "ПребываниеНаРабочемМесте",
  title: "Пребывание на рабочем месте",
  purpose:
    "Workplace presence hours per employee and day from entry/exit presence events.",
  rolePolicy: rolePolicy(["Финансы"], ["payroll:read"]),
  parameters: [
    periodParameter("dateFrom", "Дата с", "ДатаС"),
    periodParameter("dateTo", "Дата по", "ДатаПо"),
  ],
  columns: [
    stringColumn("employee", "Сотрудник", "Сотрудник"),
    dateColumn("date", "Дата", "Дата"),
    decimalColumn("workHours", "Время работы часов", 2, "sum", "ВремяРаботыЧасов"),
  ],
  totals: ["workHours"],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "The schema pairs Вход/Выход presence events per employee and day and applies a presence-place type lookup; M-027 exposes presence events but not the paired per-day presence projection, and the canonical 13-permission vocabulary has no schedule permission (the dump grants this report only to the Финансы role).",
    [
      "presence event pairing (Вход/Выход)",
      "presence-place type lookup",
      "canonical vocabulary lacks a schedule permission",
    ],
  ),
});

const PROIZVODSTVENNYI_DEF = defineReport({
  id: "production-volume",
  sourceName: "ПроизводственныйОбъем",
  title: "Производственный объем",
  purpose:
    "Production volume by day/week/month/year with plan, fact and closed hours and an optional time split.",
  rolePolicy: rolePolicy(FULL_RIGHTS, ["task:read"], { fullRightsOnly: true }),
  parameters: [
    periodParameter("dateFrom", "Дата начала", "ДатаНачала"),
    periodParameter("dateTo", "Дата окончания", "ДатаОкончания"),
  ],
  columns: [
    dateColumn("period", "Период", "Период"),
    decimalColumn("time", "Время", 2, "sum", "Время"),
    decimalColumn("plan", "План", 2, "sum", "План"),
    decimalColumn("fact", "Факт", 2, "sum", "Факт"),
    decimalColumn("closed", "Закрыто", 2, "sum", "Закрыто"),
  ],
  totals: ["time", "plan", "fact", "closed"],
  capabilities: capabilities({ pivot: true, chart: true }),
  ...deferred(
    "An eight-variant DCS (daily/weekly/monthly/yearly with and without time splitting) over the production registers; the variant matrix and the closed-hours projection are not exposed.",
    [
      "eight period variants",
      "production register projection",
      "closed-hours projection",
    ],
  ),
});

const RABOCHEE_VREMYA_DEF = defineReport({
  id: "employee-work-time",
  sourceName: "РабочееВремяСотрудников",
  title: "Рабочее время сотрудников",
  purpose:
    "Employee work time per day: planned/actual arrival and departure with planned and actual hours.",
  rolePolicy: rolePolicy(FULL_RIGHTS, ["payroll:read"], { fullRightsOnly: true }),
  parameters: [
    periodParameter("periodStart", "Начало периода", "НачалоПериода"),
    periodParameter("periodEnd", "Конец периода", "КонецПериода"),
  ],
  columns: [
    stringColumn("employee", "Сотрудник", "Сотрудник"),
    dateColumn("date", "Дата", "Дата"),
    dateColumn("plannedArrival", "Дата планируемого прихода", "ДатаПланируемогоПрихода"),
    dateColumn("plannedDeparture", "Дата планируемого ухода", "ДатаПланируемогоУхода"),
    dateColumn("actualArrival", "Дата фактического прихода", "ДатаФактическогоПрихода"),
    dateColumn("actualDeparture", "Дата фактического ухода", "ДатаФактическогоУхода"),
    decimalColumn("plannedHours", "План часы", 2, "sum", "ПланЧасы"),
    decimalColumn("actualHours", "Факт часы", 2, "sum", "ФактЧасы"),
  ],
  totals: ["plannedHours", "actualHours"],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "The schema joins the daily work-time register with the presence register and derives hours from time slots; the paired daily attendance projection is owned by M-027 but not exposed as a reporting read model.",
    [
      "daily work-time reporting projection",
      "presence-to-hours derivation",
      "two-variant grouping (by employee / by date)",
    ],
  ),
});

const SERVIS_MENEDZHERY_DEF = defineReport({
  id: "service-managers-by-system",
  sourceName: "СервисМенеджерыПоСистемам",
  title: "Сервис-менеджеры по системам",
  purpose:
    "Service managers per system: whether a responsible manager exists for tasks in the period.",
  rolePolicy: rolePolicy(["ПомощникДиректора"], ["task:read"]),
  parameters: [
    periodParameter("dateFrom", "Дата начала", "ДатаНачала"),
    periodParameter("dateTo", "Дата окончания", "ДатаОкончания"),
  ],
  columns: [
    referenceColumn("system", "Система", "Система"),
    stringColumn("client", "Клиент", "Клиент"),
    stringColumn("responsible", "Ответственный", "Ответственный"),
    integerColumn("hasResponsible", "Есть ответственный", "sum", "ЕстьОтветственный"),
  ],
  totals: ["hasResponsible"],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "The schema left-joins Справочник.Системы to Документ.Задача and keeps МАКСИМУМ(ЕстьОтветственный) per system/responsible/client with an ordered grouping by system name; the system/task responsible projection is not exposed.",
    [
      "system-to-task left join projection",
      "МАКСИМУМ boolean aggregate",
      "ordered grouping by system name",
    ],
  ),
});

const SISTEMY_DEF = defineReport({
  id: "systems-register",
  sourceName: "СистемыВСУП",
  title: "Системы В СУП",
  purpose:
    "Systems register with owner client, service manager and the manager's terminated state.",
  rolePolicy: rolePolicy(FULL_RIGHTS, ["project:read"], { fullRightsOnly: true }),
  defaultSort: [
    { columnId: "client", direction: "asc" },
    { columnId: "system", direction: "asc" },
  ],
  columns: [
    referenceColumn("system", "Система", "Система"),
    stringColumn("client", "Клиент", "Клиент"),
    stringColumn("responsible", "Ответственный", "Ответственный"),
    booleanColumn("terminated", "Состояние (Уволен)", "СостояниеУволен"),
  ],
  capabilities: capabilities({ pivot: true }),
  ...ported("systems-register", [
    "The DCS orders by Системы.Владелец.Наименование; the evaluator orders by the client display name and then by system id for determinism.",
  ]),
});

const SREDNEE_DEF = defineReport({
  id: "average-task-hours",
  sourceName: "СреднееКоличествоЧасовВЗадаче",
  title: "Среднее количество времени в задаче",
  purpose:
    "Average time per completed task per responsible, with task count and total time.",
  rolePolicy: rolePolicy(FULL_RIGHTS, ["task:read"], { fullRightsOnly: true }),
  parameters: [
    periodParameter("dateFrom", "Дата начала", "ДатаНачала"),
    periodParameter("dateTo", "Дата конца", "ДатаКонца"),
  ],
  groupings: ["responsible"],
  columns: [
    stringColumn("responsible", "Ответственный", "Ответственный"),
    decimalColumn("totalHours", "Время задач", 2, "sum", "ВремяЗадач"),
    integerColumn("taskCount", "Количество задач", "count", "КоличествоЗадач"),
    decimalColumn("averageHours", "Среднее количество времени в задаче", 2, "average", "СреднееВремяНаЗадачу"),
  ],
  totals: ["totalHours", "taskCount", "averageHours"],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "СреднееВремяНаЗадачу = СУММА(ВремяЗадач) / Количество(КоличествоЗадач) is a non-terminating average with an average total; M-002 refuses implicit rounding and the dump declares no rounding.",
    ["non-terminating average division", "non-additive average total"],
  ),
});

const STATUS_OPLAT_DEF = defineReport({
  id: "task-payment-status",
  sourceName: "СтатусОплатЗадач",
  title: "Статус оплат задач",
  purpose:
    "Task payment status: task and payslip status with executor/author/curator/responsible minutes.",
  rolePolicy: rolePolicy(
    ["Менеджер", "ПомощникДиректора", "Разработчик"],
    ["task:read", "payroll:read"],
    { ownEmployeeScope: true },
  ),
  parameters: [
    periodParameter("dateFrom", "Начальная дата", "НачальнаяДата"),
    periodParameter("dateTo", "Конечная дата", "КонечнаяДата"),
    filterParameter("period", "Период", "Период", "period", true),
    filterParameter("currentEmployee", "Тек сотрудник", "ТекСотрудник", "filter", true),
  ],
  groupings: ["task", "taskStatus", "payslip", "payslipStatus"],
  columns: [
    referenceColumn("task", "Задача", "Задача"),
    stringColumn("taskStatus", "Статус задачи", "СтатусЗадачи"),
    referenceColumn("payslip", "Расчетный лист", "РасчетныйЛист"),
    stringColumn("payslipStatus", "Статус расчетного листа", "СтатусРасчетногоЛиста"),
    decimalColumn("time", "Время", 2, "sum", "Время"),
    decimalColumn("responsibleTime", "Время ответственного", 2, "sum", "ВремяОтветственного"),
    decimalColumn("executorTime", "Время исполнителя", 2, "sum", "ВремяИсполнителя"),
    decimalColumn("authorTime", "Время автора", 2, "sum", "ВремяАвтора"),
    decimalColumn("curatorTime", "Время куратора", 2, "sum", "ВремяКуратора"),
  ],
  totals: ["executorTime", "authorTime", "curatorTime", "responsibleTime", "time"],
  capabilities: capabilities({ pivot: true }),
  ...ported("task-payment-status", [
    "The ObjectModule forces non-ПолныеПрава users onto their own ТекСотрудник; ownEmployeeScope reproduces that as a row scope for actors without user:manage.",
    "The second variant adds the same filter as a visible user setting; the engine always applies the row scope first, then any explicit employee filter.",
    "The query replaces ЗадачиДляОплаты.ВремяФактАвтора with the literal 5 when the task author is the current employee, an evident placeholder; the ported evaluator reports the register's author minutes and records the divergence instead of reproducing a magic 5.",
    "Minutes are converted to hours at an explicit 2-decimal reporting precision; the dump's integer-minute resources are divided by 60 with 1C's implicit numeric precision, which is not observable from the configuration.",
  ]),
});

const STRUKTURA_DEF = defineReport({
  id: "subordination-structure",
  sourceName: "СтруктураПодчиненности",
  title: "Структура подчиненности",
  purpose:
    "Document subordination tree (cash orders, tasks, timesheets) printed from the Макет layout.",
  rolePolicy: rolePolicy(
    ["Менеджер", "ПерваяЛинияПоддержки", "Разработчик", "РазработчикТакси", "ТехПоддержка"],
    ["task:read"],
  ),
  columns: [
    stringColumn("document", "Документ", null),
    stringColumn("level", "Уровень", null),
    referenceColumn("related", "Связанный документ", null),
  ],
  capabilities: capabilities({ csv: false }),
  ...deferred(
    "No DataCompositionSchema exists: the form module recursively prints the Макет layout for a document and its related documents.",
    ["layout print model", "recursive document traversal", "no typed dataset"],
  ),
});

const SUMMA_PEREHODOV_DEF = defineReport({
  id: "status-transition-sum",
  sourceName: "СуммаПереходов",
  title: "Сумма переходов",
  purpose:
    "Status transition counts per day and status: upward and downward task movements.",
  rolePolicy: rolePolicy(FULL_RIGHTS, ["task:read"], { fullRightsOnly: true }),
  parameters: [
    periodParameter("dateFrom", "Дата начала", "ДатаНачала"),
    periodParameter("dateTo", "Дата конца", "ДатаКонца"),
  ],
  groupings: ["actionDate", "status"],
  columns: [
    dateColumn("actionAt", "Дата время действия", "ДатаВремяДействия"),
    dateColumn("actionDate", "Дата действия", "ДатаДействия"),
    referenceColumn("task", "Задача", "Задача"),
    referenceColumn("previousStatus", "Предыдущий статус", "ПредыдущийСтатус"),
    referenceColumn("status", "Статус", "Статус"),
    stringColumn("responsible", "Ответственный", "ЗадачаОтветственный"),
    stringColumn("executor", "Исполнитель", "ЗадачаИсполнитель"),
    stringColumn("client", "Клиент", "ЗадачаКлиент"),
    stringColumn("project", "Проект", "ЗадачаПроект"),
    stringColumn("subproject", "Подпроект", "ЗадачаПодПроект"),
    integerColumn("movementsUp", "Движение вверх", "sum", "ДвижениеВверх"),
    integerColumn("movementsDown", "Движение вниз", "sum", "ДвижениеВниз"),
  ],
  totals: ["movementsUp", "movementsDown"],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "The schema reads the ЗадачиИстория register and computes Движение from the status Порядок attribute; the status-history read model with the Порядок ordering is not exposed.",
    ["task status history register", "status Порядок ordering", "top-ten layout"],
  ),
});

const TEKUSHIE_DEF = defineReport({
  id: "current-rfc-statuses",
  sourceName: "ТекущиеСтатусыRFC",
  title: "Текущие статусы RFC",
  purpose:
    "Current RFC statuses with client and spent time per task, over an RFC period filter.",
  rolePolicy: rolePolicy(["Менеджер"], ["task:read"]),
  parameters: [
    periodParameter("reportPeriod", "Период отчета", "ПериодОтчета"),
  ],
  groupings: ["client", "rfc"],
  columns: [
    stringColumn("client", "Клиент", "Клиент"),
    referenceColumn("rfc", "RFC", "RFC"),
    referenceColumn("task", "Задача", "Задача"),
    stringColumn("responsible", "Ответственный", "Ответственный"),
    decimalColumn("clientHours", "Время для клиента", 2, "sum", "ВремяДляКлиента"),
    decimalColumn("spentHours", "Время затраченное", 2, "sum", "ВремяЗатраченное"),
    stringColumn("status", "Статус", "Статус"),
  ],
  totals: ["clientHours", "spentHours"],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "The ObjectModule replaces the empty DCS query and computes ВремяЗатраченное = ВремяФакт + ВремяПлан through Документы.Задача.ПолучитьКоличествоЧасовПланФактПоЗадачам for every row; that time aggregate is not exposed as a reporting read model.",
    [
      "task plan/fact time aggregate per row",
      "ObjectModule query override",
      "RFC period filter",
    ],
  ),
});

const TOP_RFC_DEF = defineReport({
  id: "top-stuck-rfcs",
  sourceName: "ТопЗависшихRFCПоСтатусам",
  title: "ТОП зависших RFC по статусам",
  purpose:
    "Top stuck RFCs per status with duration in days, printed as a side-by-side status matrix.",
  rolePolicy: rolePolicy(["ПомощникДиректора"], ["task:read"]),
  parameters: [
    periodParameter("period", "Период", "Период"),
    filterParameter("currentDate", "Текущая дата", "ТекущаяДата", "date", true),
    filterParameter("currentStatus", "Текущий статус", "ТекущийСтатус", "status", false),
  ],
  groupings: ["status"],
  columns: [
    stringColumn("status", "Статус", "Статус"),
    stringColumn("responsible", "Ответственный", "Ответственный"),
    stringColumn("number", "Номер", "Номер"),
    dateColumn("date", "Дата", "Дата"),
    referenceColumn("rfc", "Задание", "Задание"),
    integerColumn("durationDays", "Длительность дней", "sum", "ДлительностьДней"),
  ],
  totals: ["durationDays"],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "The ObjectModule runs the DCS into a value tree and re-prints the results as a status-by-top matrix through the Макет with an explicit ТОП cap; the matrix presentation and the status duration projection are not implemented.",
    [
      "status duration projection",
      "Макет matrix presentation",
      "ObjectModule result tree",
    ],
  ),
});

const TOP_TASK_DEF = defineReport({
  id: "top-stuck-tasks",
  sourceName: "ТопЗависшихЗадачПоСтатусам",
  title: "ТОП зависших задач по статусам",
  purpose:
    "Top stuck tasks per status with creation date and duration in days.",
  rolePolicy: rolePolicy(["ПомощникДиректора"], ["task:read"]),
  parameters: [
    periodParameter("period", "Период", "Период"),
    filterParameter("currentStatus", "Текущий статус", "ТекущийСтатус", "status", false),
    filterParameter("currentDate", "Текущая дата", "ТекущаяДата", "date", true),
  ],
  groupings: ["status"],
  columns: [
    stringColumn("status", "Статус", "Статус"),
    stringColumn("responsible", "Ответственный", "Ответственный"),
    stringColumn("taskNumber", "Номер задачи", "НомерЗадачи"),
    dateColumn("createdAt", "Дата создания", "ДатаСоздания"),
    referenceColumn("task", "Задача", "Задача"),
    integerColumn("durationDays", "Длительность дней", "sum", "ДлительностьДней"),
  ],
  totals: ["durationDays"],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "The ObjectModule prints a status-by-top matrix from the result tree and the report depends on the current status duration projection, neither of which is exposed.",
    [
      "status duration projection",
      "Макет matrix presentation",
      "ObjectModule result tree",
    ],
  ),
});

const TRUDOZATRATY_DEF = defineReport({
  id: "labor-costs",
  sourceName: "Трудозатраты",
  title: "Трудозатраты",
  purpose:
    "Labor costs per client and employee with responsible/executor fact and work time and their divergence.",
  rolePolicy: rolePolicy(["Менеджер", "ПомощникДиректора", "Разработчик"], ["task:read"]),
  parameters: [
    filterParameter("fullRights", "Полные права", "ПолныеПрава", "boolean", true),
    periodParameter("periodEnd", "Конец периода", "КонецПериода"),
    periodParameter("periodStart", "Начало периода", "НачалоПериода"),
    filterParameter("useClient", "Использовать клиент", "ИспользоватьКлиент", "boolean", true),
    filterParameter("useEmployee", "Использовать сотрудник", "ИспользоватьСотрудник", "boolean", true),
    filterParameter("useStatus", "Использовать статус", "ИспользоватьСтатус", "boolean", true),
    filterParameter("client", "Клиент", "Клиент", "filter", false),
    filterParameter("employee", "Сотрудник", "Сотрудник", "filter", false),
    filterParameter("status", "Статус", "Статус", "status", false),
    filterParameter("excludedStatuses", "Статусы исключения", "СтатусыИсключения", "status", false),
  ],
  groupings: ["client", "employee"],
  columns: [
    stringColumn("client", "Клиент", "Клиент"),
    stringColumn("employee", "Сотрудник", "Сотрудник"),
    referenceColumn("task", "Задача", "Задача"),
    stringColumn("project", "Проект", "Проект"),
    referenceColumn("rfc", "RFC", "RFC"),
    stringColumn("status", "Статус", "Статус"),
    decimalColumn(
      "responsibleFactHours",
      "Время факт ответственного",
      2,
      "sum",
      "ВремяФактОтвественного",
    ),
    decimalColumn(
      "executorFactHours",
      "Время факт исполнителя",
      2,
      "sum",
      "ВремяФактИсполнителя",
    ),
    decimalColumn(
      "responsibleWorkHours",
      "Время работы ответственного",
      2,
      "sum",
      "ВремяработыОтветственного",
    ),
    decimalColumn(
      "executorWorkHours",
      "Время работы исполнителя",
      2,
      "sum",
      "ВремяРаботыИсполнителя",
    ),
    decimalColumn("divergence", "Расхождение", 2, "sum", "Расхождение"),
  ],
  totals: [
    "executorWorkHours",
    "executorFactHours",
    "responsibleFactHours",
    "divergence",
    "responsibleWorkHours",
  ],
  capabilities: capabilities({ pivot: true }),
  ...deferred(
    "The ten-parameter schema splits fact time from work time per participation and derives Расхождение as a DCS expression over both, with three user-controlled filters; the work-time projection and the divergence expression are not exposed.",
    [
      "work-time vs fact-time projection",
      "Расхождение DCS expression",
      "three conditional user filters",
    ],
  ),
});

const FINANSOVYI_DEF = defineReport({
  id: "financial-report",
  sourceName: "ФинансовыйОтчет",
  title: "Финансовый отчет",
  purpose:
    "Financial report: revenue, cost, profit and per-role rates with month/quarter/year variants.",
  rolePolicy: rolePolicy(FULL_RIGHTS, ["payroll:read", "rate:read"], {
    fullRightsOnly: true,
  }),
  parameters: [
    periodParameter("periodEnd", "Кон", "Кон"),
    periodParameter("periodStart", "Нач", "Нач"),
    filterParameter("period", "Период", "Период", "period", true),
    filterParameter("hasClientFilter", "Есть отбор клиента", "ЕстьОтборКлиента", "boolean", true),
    filterParameter("client", "Клиент", "Клиент", "filter", false),
  ],
  columns: [
    stringColumn("client", "Клиент", "Клиент"),
    decimalColumn("result", "Результат", 2, "sum", "Результат"),
    stringColumn("field1", "Доход/Расход", "Поле1"),
    stringColumn("field2", "Часы/Деньги/Ставка", "Поле2"),
    stringColumn("field3", "Ответственный/Исполнитель/Автор", "Поле3"),
    dateColumn("month", "Месяц", "Месяц"),
    integerColumn("year", "Год", "none", "Год"),
    integerColumn("quarter", "Квартал", "none", "Квартал"),
    decimalColumn("priority1", "Приоритет1", 2, "none", "Приоритет1"),
  ],
  totals: ["result"],
  capabilities: capabilities({ pivot: true, chart: true }),
  ...deferred(
    "The 13 KB query derives author/executor/responsible cost rates as Сумма/Трудозатраты and rounds money with ОКР(...,-1) to tens; both the non-terminating division and the rounding rule are excluded by the exact-decimal policy, and the three period variants are not implemented.",
    [
      "non-terminating cost-rate division",
      "ОКР(...,-1) rounding-to-tens rule",
      "three period variants (Месяц/Квартал/Год)",
      "13 KB multi-temporary-table query",
    ],
  ),
});

/**
 * The registry, in the exact order of the dump enumeration. Reports with an
 * exact, verified formula are ported; every other report is a typed
 * structured-deferral definition carrying its evidence and blocked-by reasons.
 * Coverage after M-076: 12 ported with golden fixtures + 33 structured
 * deferrals = 45, proven by assertReportCoverage.
 */
export const REPORT_REGISTRY: readonly ReportDefinition[] = Object.freeze([
  RFC_DEF,
  ANALIZ_MANAGER_DEF,
  ANALIZ_BILLING_DEF,
  ANALIZ_FACT_DEF,
  ANALITIKA_TRUDOZATRAT_DEF,
  DVIGENIA_DEF,
  DEBET_DEF,
  DINAMIKA_DEF,
  DURATION_DEF,
  DOHODY_DEF,
  ZAGRUZ_DINAMIKA_DEF,
  ZAGRUZ_STATIKA_DEF,
  ZADACHI_BEZ_DEF,
  ZARABOTOK_DEF,
  ZVONKI_DEF,
  KALENDAR_OTPUSKOV_DEF,
  KREDIT_DEF,
  NEAKTIVNYE_DEF,
  NEZAKRYTYE_DEF,
  NEOPLACHENNYE_DEF,
  OPLACHENNYE_DEF,
  OTRABOTANNYE_DEF,
  OTCHET_ZADACHI_DEF,
  OBLAKA_DEF,
  OTCHET_OTPUSK_DEF,
  PROEKTY_DEF,
  PLANFAKT_DEF,
  POTERI_LUVR_DEF,
  POTERI_OCENKA_DEF,
  POTERI_OCENKA_RFS_DEF,
  PRAVA_DOSTUPA_DEF,
  PREBYVANIE_DEF,
  PROIZVODSTVENNYI_DEF,
  RABOCHEE_VREMYA_DEF,
  SERVIS_MENEDZHERY_DEF,
  SISTEMY_DEF,
  SREDNEE_DEF,
  STATUS_OPLAT_DEF,
  STRUKTURA_DEF,
  SUMMA_PEREHODOV_DEF,
  TEKUSHIE_DEF,
  TOP_RFC_DEF,
  TOP_TASK_DEF,
  TRUDOZATRATY_DEF,
  FINANSOVYI_DEF,
]);

// ---------------------------------------------------------------------------
// Actor and read models
// ---------------------------------------------------------------------------

export type ReportingActorKind = "internal" | "client";

export interface ReportingActor {
  readonly id: string;
  readonly kind: ReportingActorKind;
  /** Internal users carry the tenant id; client users carry their counterparty id. */
  readonly employerId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  /** Composition-root crosswalk to Catalog.Сотрудники; never authorizes by itself. */
  readonly employeeId: string | null;
}

/** Inclusive date-only business-date period (YYYY-MM-DD). */
export interface ReportPeriod {
  readonly from: string;
  readonly to: string;
}

export interface ReportingWindowQuery {
  readonly tenantId: string;
  readonly from: UtcTimestamp;
  readonly toExclusive: UtcTimestamp;
}

export interface ReportingRateQuery {
  readonly tenantId: string;
  readonly clientId: string;
  /** Date-only business date used by the effective-dated rate rule. */
  readonly businessDate: string;
}

/** РегистрСведений.ЛистУчета revenue row (the "Доход" of ДоходыИРасходы). */
export interface ReportRevenueRow {
  readonly tenantId: string;
  readonly billingDate: UtcTimestamp;
  readonly periodEnd: UtcTimestamp;
  readonly clientId: string;
  readonly clientName: string;
  readonly projectId: string | null;
  readonly projectName: string | null;
  /** Задание (the RFC/assignment the LUVr line bills against). */
  readonly assignmentId: string | null;
  readonly assignmentName: string | null;
  readonly taskId: string;
  readonly billed: Decimal;
  readonly earned: Decimal;
}

/** РегистрСведений.РасчетныйЛистПоЗадачам cost row; cost = base + bonus + fixed. */
export interface ReportCostRow {
  readonly tenantId: string;
  readonly periodEnd: UtcTimestamp;
  readonly clientId: string;
  readonly projectId: string | null;
  readonly assignmentId: string | null;
  readonly taskId: string;
  readonly employeeId: string;
  readonly base: Decimal;
  readonly bonus: Decimal;
  readonly fixed: Decimal;
}

export type ReportParticipationType = ParticipationType;

/** ДебетПоСотрудникам participation row (one per participation type per task). */
export interface ReportEmployeeEarningRow {
  readonly tenantId: string;
  readonly billingDate: UtcTimestamp;
  readonly employeeId: string;
  readonly employeeName: string;
  readonly participationType: ReportParticipationType;
  /** Time without a payslip in hours (already divided by 60 by the read model). */
  readonly timeWithoutPayslipHours: Decimal;
  /** Participation rate effective for the row; null when the register has no rate. */
  readonly rate: Decimal | null;
  /** Сумма + СуммаБонусная + СуммаФиксированная of a non-confirmed payslip, else 0. */
  readonly earnedWithPayslip: Decimal;
}

/** ЗадачиДляОплаты client work row used by the КредитПоКлиентам decomposition. */
export interface ReportClientWorkRow {
  readonly tenantId: string;
  readonly billingDate: UtcTimestamp;
  readonly taskId: string;
  readonly clientId: string;
  readonly clientName: string;
  readonly projectId: string | null;
  readonly projectName: string | null;
  /** ЗадачиДляОплаты.КлиентскоеВремя in whole minutes. */
  readonly clientMinutes: bigint;
  /** ЗадачиДляОплаты.БиллинговоеВремяКлиента in whole minutes. */
  readonly billedClientMinutes: bigint;
  readonly hasTimesheet: boolean;
  readonly timesheetStatus: TimeSheetStatus | null;
  /** Billed amount of the paid LUVr attributed to this task (0 without one). */
  readonly paidAmount: Decimal;
}

/** Operational payment row with the RFC, task and payslip detail of СтатусОплатЗадач. */
export interface ReportPaymentRow {
  readonly tenantId: string;
  readonly billingDate: UtcTimestamp;
  readonly timesheetId: string | null;
  readonly taskId: string;
  readonly clientId: string;
  readonly clientName: string;
  readonly projectId: string | null;
  readonly projectName: string | null;
  readonly rfcId: string | null;
  readonly rfcName: string | null;
  readonly rfcDescription: string | null;
  readonly rfcCreatedAt: UtcTimestamp | null;
  readonly rfcResponsibleId: string | null;
  readonly rfcResponsibleName: string | null;
  readonly rfcStatus: string | null;
  readonly rfcSystemName: string | null;
  readonly rfcClosed: boolean;
  readonly taskStatus: string | null;
  readonly timesheetStatus: TimeSheetStatus | null;
  readonly paid: boolean;
  readonly payslipId: string | null;
  readonly payslipStatus: string | null;
  readonly billed: Decimal;
  readonly paidAmount: Decimal;
}

/**
 * One task participation row of СтатусОплатЗадач: the dump splits the fact time
 * into one row per participation type (responsible/executor/author/curator) and
 * zeroes the other three, so a row carries exactly one participation.
 */
export interface ReportParticipationRow {
  readonly tenantId: string;
  readonly billingDate: UtcTimestamp;
  readonly taskId: string;
  readonly taskStatus: string | null;
  readonly employeeId: string;
  readonly participationType: ReportParticipationType;
  readonly minutes: bigint;
  readonly payslipId: string | null;
  readonly payslipStatus: string | null;
}

/** Таск read model for the task/RFC reports. */
export interface ReportTaskRow {
  readonly tenantId: string;
  readonly taskId: string;
  readonly taskName: string;
  readonly clientId: string;
  readonly clientName: string;
  readonly projectId: string | null;
  readonly projectName: string | null;
  readonly rfcId: string | null;
  readonly subProjectId: string | null;
  readonly status: string;
  readonly deleted: boolean;
  readonly authorId: string | null;
  readonly responsibleId: string | null;
  readonly executorId: string | null;
  readonly billingDate: UtcTimestamp | null;
  readonly createdAt: UtcTimestamp | null;
  /** Submitted LUVr lines that reference this task. */
  readonly timesheetIds: readonly string[];
}

/** Документ.Задание (RFC) read model. */
export interface ReportRfcRow {
  readonly tenantId: string;
  readonly rfcId: string;
  readonly name: string;
  readonly clientId: string;
  readonly clientName: string;
  readonly responsibleId: string | null;
  readonly responsibleName: string | null;
  readonly status: string;
  readonly deleted: boolean;
  readonly description: string | null;
  readonly createdAt: UtcTimestamp;
  readonly systemName: string | null;
}

/** Документ.Проект read model for ОтчетПоПроектам. */
export interface ReportProjectRow {
  readonly tenantId: string;
  readonly projectId: string;
  readonly number: string;
  readonly clientId: string;
  readonly clientName: string;
  readonly firm: string;
  readonly contractType: string | null;
  readonly responsibleName: string | null;
  readonly requiredDate: string | null;
  readonly description: string | null;
  readonly status: string;
  readonly date: string;
  readonly signedAt: string | null;
  readonly nextContactAt: string | null;
}

/** Справочник.Системы read model for СистемыВСУП. */
export interface ReportSystemRow {
  readonly tenantId: string;
  readonly systemId: string;
  readonly systemName: string;
  readonly clientId: string;
  readonly clientName: string;
  readonly responsibleId: string | null;
  readonly responsibleName: string | null;
  readonly managerTerminated: boolean;
}

/** Turnover row with the dimensions ПотериПоЛУВР groups by. */
export interface ReportLedgerRow {
  readonly tenantId: string;
  readonly register: LedgerRegisterName;
  readonly resource: string;
  readonly clientId: string | null;
  readonly clientName: string | null;
  readonly projectId: string | null;
  readonly projectName: string | null;
  readonly periodEnd: UtcTimestamp;
  readonly amount: Decimal;
}

export interface ReportLedgerQuery extends ReportingWindowQuery {
  readonly register: LedgerRegisterName;
  readonly resources: readonly string[];
}

/** Employee row for display-name resolution and workforce dimensions. */
export interface ReportEmployeeRow {
  readonly tenantId: string;
  readonly employeeId: string;
  readonly name: string;
  readonly terminated: boolean;
}

/** Canonical production-calendar day (M-027 vocabulary). */
export interface ReportCalendarDay {
  readonly date: string;
  readonly dayType: ProductionDayType;
  readonly workingDay: boolean;
  readonly shortened: boolean;
  readonly nonWorking: boolean;
}

// ---------------------------------------------------------------------------
// Injected read-only query ports (no writes, no repository access)
// ---------------------------------------------------------------------------

export interface ReportingLedgerPort {
  readonly listTurnovers: (
    query: ReportLedgerQuery,
  ) => Promise<readonly ReportLedgerRow[]>;
}

export interface ReportingFinancePort {
  readonly listRevenueRows: (
    query: ReportingWindowQuery,
  ) => Promise<readonly ReportRevenueRow[]>;
  /** Effective-dated client hour rate (M-013 semantics); null when unset. */
  readonly resolveClientHourRate: (
    query: ReportingRateQuery,
  ) => Promise<Decimal | null>;
}

export interface ReportingBillingPort {
  readonly listClientWorkRows: (
    query: ReportingWindowQuery,
  ) => Promise<readonly ReportClientWorkRow[]>;
  readonly listPaymentRows: (
    query: ReportingWindowQuery,
  ) => Promise<readonly ReportPaymentRow[]>;
  readonly listParticipationRows: (
    query: ReportingWindowQuery,
  ) => Promise<readonly ReportParticipationRow[]>;
}

export interface ReportingPayrollPort {
  readonly listCostRows: (
    query: ReportingWindowQuery,
  ) => Promise<readonly ReportCostRow[]>;
  readonly listEmployeeEarningRows: (
    query: ReportingWindowQuery,
  ) => Promise<readonly ReportEmployeeEarningRow[]>;
}

export interface ReportingTaskPort {
  readonly listTasks: (
    query: ReportingWindowQuery,
  ) => Promise<readonly ReportTaskRow[]>;
  readonly listRfcs: (
    query: ReportingWindowQuery,
  ) => Promise<readonly ReportRfcRow[]>;
  readonly listProjects: (
    query: ReportingWindowQuery,
  ) => Promise<readonly ReportProjectRow[]>;
  readonly listSystems: (
    query: ReportingWindowQuery,
  ) => Promise<readonly ReportSystemRow[]>;
}

export interface ReportingWorkforcePort {
  readonly listEmployees: (
    query: Readonly<{ readonly tenantId: string }>,
  ) => Promise<readonly ReportEmployeeRow[]>;
}

export interface ReportingCalendarPort {
  readonly resolveRange: (
    query: Readonly<{
      readonly tenantId: string;
      readonly from: string;
      readonly to: string;
    }>,
  ) => Promise<readonly ReportCalendarDay[]>;
}

export interface ReportingPorts {
  readonly ledger: ReportingLedgerPort;
  readonly billing: ReportingBillingPort;
  readonly payroll: ReportingPayrollPort;
  readonly finance: ReportingFinancePort;
  readonly tasks: ReportingTaskPort;
  readonly workforce: ReportingWorkforcePort;
  readonly calendar: ReportingCalendarPort;
}

// ---------------------------------------------------------------------------
// Value validation helpers (typed, no silent coercion)
// ---------------------------------------------------------------------------

function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    failInvalid(field, "must be an object.");
  }
  return value as Record<string, unknown>;
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    failInvalid(field, "must be a non-empty string.");
  }
  return value;
}

function requireOptionalText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string") {
    failInvalid(field, "must be a string or null.");
  }
  return value;
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    failInvalid(field, "must be a boolean.");
  }
  return value;
}

function requireDecimalValue(value: unknown, field: string): Decimal {
  const record = requireRecord(value, field);
  const coefficient = record["coefficient"];
  const scale = record["scale"];
  if (typeof coefficient !== "bigint") {
    failInvalid(`${field}.coefficient`, "must be a bigint.");
  }
  if (typeof scale !== "number" || !Number.isInteger(scale) || scale < 0) {
    failInvalid(`${field}.scale`, "must be a non-negative integer.");
  }
  return decimalFromParts(coefficient, scale);
}

function requireOptionalDecimalValue(
  value: unknown,
  field: string,
): Decimal | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireDecimalValue(value, field);
}

function requireMinutesValue(value: unknown, field: string): bigint {
  if (typeof value !== "bigint" || value < 0n) {
    failInvalid(field, "must be a non-negative bigint.");
  }
  return value;
}

function requireTimestamp(value: unknown, field: string): UtcTimestamp {
  if (typeof value !== "string") {
    failInvalid(field, "must be a canonical UTC timestamp.");
  }
  try {
    return toUtcTimestamp(value);
  } catch {
    failInvalid(field, "must be a canonical UTC timestamp.");
  }
}

function requireOptionalTimestamp(
  value: unknown,
  field: string,
): UtcTimestamp | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireTimestamp(value, field);
}

function requireIdList(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value)) {
    failInvalid(field, "must be an array of ids.");
  }
  return Object.freeze(
    value.map((entry, index) => requireText(entry, `${field}[${index}]`)),
  );
}

const ZERO = parseDecimal("0");

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Amount from whole minutes at an hourly rate: rate * minutes / 60 rounded
 * half-up to the reporting money scale. This is the confirmed reporting money
 * convention already used by M-033, shared so billing totals agree across
 * modules instead of drifting by a rounding rule.
 */
function moneyFromMinutes(
  minutes: bigint,
  rate: Decimal,
  field: string,
): Decimal {
  if (typeof minutes !== "bigint" || minutes < 0n) {
    failInvalid(field, "minutes must be a non-negative bigint.");
  }
  if (compareDecimal(rate, ZERO) < 0) {
    failInvalid(field, "rate must be non-negative.");
  }
  if (minutes === 0n) {
    return ZERO;
  }
  const numerator = rate.coefficient * minutes;
  const denominator = 60n * 10n ** BigInt(rate.scale);
  const scaleFactor = 10n ** BigInt(REPORTING_MONEY_SCALE);
  const scaled = (numerator * scaleFactor) / denominator;
  const remainder = (numerator * scaleFactor) % denominator;
  const rounded = remainder * 2n >= denominator ? scaled + 1n : scaled;
  return decimalFromParts(rounded, REPORTING_MONEY_SCALE);
}

function sumDecimals(values: readonly Decimal[]): Decimal {
  let total = ZERO;
  for (const value of values) {
    total = addDecimal(total, value);
  }
  return total;
}

// ---------------------------------------------------------------------------
// Business calendar period resolution
// ---------------------------------------------------------------------------

const BUSINESS_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function requireBusinessDate(value: unknown, field: string): string {
  if (typeof value !== "string" || !BUSINESS_DATE_PATTERN.test(value)) {
    failInvalid(field, "must be a YYYY-MM-DD business date.");
  }
  const [yearText = "", monthText = "", dayText = ""] = value.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    failInvalid(field, "must be a real calendar date.");
  }
  return value;
}

function nextBusinessDate(date: string): string {
  const [yearText = "", monthText = "", dayText = ""] = date.split("-");
  const next = new Date(
    Date.UTC(Number(yearText), Number(monthText) - 1, Number(dayText) + 1),
  );
  return `${String(next.getUTCFullYear()).padStart(4, "0")}-${String(
    next.getUTCMonth() + 1,
  ).padStart(2, "0")}-${String(next.getUTCDate()).padStart(2, "0")}`;
}

function businessDateSpan(from: string, to: string): number {
  const [fy = "", fm = "", fd = ""] = from.split("-");
  const [ty = "", tm = "", td = ""] = to.split("-");
  const start = Date.UTC(Number(fy), Number(fm) - 1, Number(fd));
  const end = Date.UTC(Number(ty), Number(tm) - 1, Number(td));
  return Math.round((end - start) / 86_400_000) + 1;
}

function zonedParts(
  formatter: Intl.DateTimeFormat,
  instant: Date,
): Readonly<{ year: number; month: number; day: number }> {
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
  });
}

function createZoneFormatter(timeZone: string): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    failInvalid("businessTimeZone", "must be a valid IANA time zone.");
  }
}

function zonedPartsFull(
  formatter: Intl.DateTimeFormat,
  instant: Date,
): Readonly<{ year: number; month: number; day: number; hour: number; minute: number; second: number }> {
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

/**
 * First instant of a business date in the business timezone as a canonical UTC
 * timestamp. The zone offset is iterated so DST transitions cannot shift the
 * boundary.
 */
function businessDateStartUtc(
  date: string,
  formatter: Intl.DateTimeFormat,
): UtcTimestamp {
  const [yearText = "", monthText = "", dayText = ""] = date.split("-");
  const target = Date.UTC(
    Number(yearText),
    Number(monthText) - 1,
    Number(dayText),
  );
  let guess = target;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const parts = zonedPartsFull(formatter, new Date(guess));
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

function businessDateOf(
  instant: UtcTimestamp,
  formatter: Intl.DateTimeFormat,
): string {
  const parts = zonedParts(formatter, new Date(instant));
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(
    2,
    "0",
  )}-${String(parts.day).padStart(2, "0")}`;
}

export interface ReportPeriodResolution {
  readonly fromDate: string;
  readonly toDate: string;
  /** First instant of fromDate in the business timezone (inclusive). */
  readonly from: UtcTimestamp;
  /** First instant after toDate in the business timezone (exclusive). */
  readonly toExclusive: UtcTimestamp;
  readonly businessTimeZone: string;
  readonly calendarDayCount: number;
  readonly workingDayCount: number;
  readonly shortenedDayCount: number;
  readonly nonWorkingDayCount: number;
}

function windowContains(
  instant: UtcTimestamp,
  resolution: ReportPeriodResolution,
): boolean {
  return instant >= resolution.from && instant < resolution.toExclusive;
}

// ---------------------------------------------------------------------------
// Query request and result model
// ---------------------------------------------------------------------------

export interface ReportFilterSet {
  readonly clientIds?: readonly string[] | undefined;
  readonly projectIds?: readonly string[] | undefined;
  readonly employeeIds?: readonly string[] | undefined;
  /** Report-specific status filter (the DCS status/closed-status parameter). */
  readonly statuses?: readonly string[] | undefined;
  readonly rfcIds?: readonly string[] | undefined;
}

export interface ReportPivotRequest {
  /** Dimension column id whose distinct values become pivot columns. */
  readonly columnField: string;
  /** Measure column id aggregated per pivot column. */
  readonly valueField: string;
}

export interface ReportSortRequest {
  readonly columnId: string;
  readonly direction: "asc" | "desc";
}

export interface ReportQueryRequest {
  readonly reportId: string;
  readonly period?: ReportPeriod | undefined;
  readonly filters?: ReportFilterSet | undefined;
  /** Defaults to the definition's grouping chain; an empty array returns detail rows. */
  readonly groupBy?: readonly string[] | undefined;
  readonly pivot?: ReportPivotRequest | undefined;
  readonly sort?: readonly ReportSortRequest[] | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
  readonly savedFilterId?: string | undefined;
  readonly export?: "csv" | undefined;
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
  /** Deterministic ordering tuple (the grouping key or the detail key). */
  readonly key: readonly string[];
  readonly values: Readonly<Record<string, string | null>>;
}

export interface ReportPage {
  readonly offset: number;
  readonly limit: number;
  readonly totalRows: number;
  readonly hasMore: boolean;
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
  readonly pivot: ReportPivotRequest | null;
  readonly rows: readonly ReportRow[];
  readonly totals: Readonly<Record<string, string>>;
  readonly page: ReportPage;
  readonly integrity: Readonly<Record<string, number>>;
  readonly exportDescriptor: ReportExportDescriptor | null;
  readonly generatedAt: UtcTimestamp;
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
  readonly parameters: readonly ReportParameterDefinition[];
  readonly totals: readonly string[];
  readonly rolePolicy: ReportRolePolicy;
  readonly generatedAt: UtcTimestamp;
}

export type ReportQueryResult = ReportQuerySuccess | ReportQueryDeferred;

export interface ReportExportColumn {
  readonly id: string;
  readonly title: string;
  readonly type: ReportColumnType;
  readonly decimals: number | null;
  readonly alignment: ReportAlignment;
}

/**
 * Pure-data CSV/column contract. Producing a file is the caller's job: this
 * descriptor names the delimiter, encoding, header, ordering and totals row so
 * every exporter emits identical bytes.
 */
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
  readonly columns: readonly ReportExportColumn[];
  readonly rowCount: number;
  readonly includeTotalsRow: boolean;
  readonly totalsRow: readonly string[] | null;
  readonly generatedAt: UtcTimestamp;
}

// ---------------------------------------------------------------------------
// Authorization
// ---------------------------------------------------------------------------

export interface ReportAuthorization {
  readonly allowed: true;
  readonly reportId: string;
  readonly tenantId: string;
  readonly ownEmployeeScope: boolean;
}

function actorPermissions(actor: ReportingActor): ReadonlySet<string> {
  const permissions = new Set<string>();
  for (const permission of actor.permissions) {
    if (!REPORTING_PERMISSION_SET.has(permission)) {
      failPolicy(
        "Actor carries a permission outside the canonical 13-permission vocabulary.",
        { permission },
      );
    }
    permissions.add(permission);
  }
  return permissions;
}

function requireActor(value: unknown): ReportingActor {
  const record = requireRecord(value, "actor");
  const kind = record["kind"];
  if (kind !== "internal" && kind !== "client") {
    failInvalid("actor.kind", 'must be "internal" or "client".');
  }
  const roles = requireIdList(record["roles"], "actor.roles");
  const permissions = requireIdList(record["permissions"], "actor.permissions");
  const employeeId = requireOptionalText(record["employeeId"], "actor.employeeId");
  return Object.freeze({
    id: requireText(record["id"], "actor.id"),
    kind,
    employerId: requireText(record["employerId"], "actor.employerId"),
    roles,
    permissions,
    employeeId,
  });
}

// START_CONTRACT: authorizeReport
// INPUTS: A validated actor and the target report definition.
// OUTPUTS: An allowed authorization with the tenant and own-employee scope flag.
// ERRORS: REPORTINGANALYTICS_POLICY_VIOLATION for clients, non-canonical roles/permissions,
//         a missing required permission or a role outside the definition's role policy.
// END_CONTRACT: authorizeReport
// START_BLOCK_AUTHORIZE_REPORT
function authorizeReport(
  actor: ReportingActor,
  definition: ReportDefinition,
): ReportAuthorization {
  if (actor.kind === "client") {
    failPolicy("Clients are denied analytical reports.", {
      reportId: definition.id,
      reason: "client-actor",
    });
  }
  const permissions = actorPermissions(actor);
  for (const role of actor.roles) {
    if (!REPORTING_INTERNAL_ROLE_SET.has(role)) {
      failPolicy("Actor carries a role outside the canonical internal vocabulary.", {
        reportId: definition.id,
        role,
      });
    }
  }
  for (const permission of definition.rolePolicy.requiredPermissions) {
    if (!permissions.has(permission)) {
      failPolicy("Actor lacks a permission required by the report.", {
        reportId: definition.id,
        permission,
      });
    }
  }
  const isAdministrator = actor.roles.includes("administrator");
  if (!isAdministrator) {
    const allowedRole = definition.rolePolicy.internalRoles.some((role) =>
      actor.roles.includes(role),
    );
    if (!allowedRole) {
      failPolicy("Actor role is not granted this report.", {
        reportId: definition.id,
      });
    }
  }
  return Object.freeze({
    allowed: true as const,
    reportId: definition.id,
    tenantId: actor.employerId,
    ownEmployeeScope: definition.rolePolicy.ownEmployeeScope,
  });
}
// END_BLOCK_AUTHORIZE_REPORT

// ---------------------------------------------------------------------------
// Aggregation engine
// ---------------------------------------------------------------------------

export type ReportCellValue = string | null;

/** Internal evaluator row: dimensions and exact measures, never formatted early. */
export interface ReportEvaluatorRow {
  readonly dimensions: Readonly<Record<string, ReportCellValue>>;
  readonly measures: Readonly<Record<string, Decimal>>;
  readonly counts: Readonly<Record<string, number>>;
}

export interface ReportEvaluatorOutput {
  readonly rows: readonly ReportEvaluatorRow[];
  readonly integrity: Readonly<Record<string, number>>;
}

export interface ReportEvaluatorContext {
  readonly actor: ReportingActor;
  readonly tenantId: string;
  readonly definition: ReportDefinition;
  readonly period: ReportPeriodResolution;
  readonly filters: ReportFilterSet;
  readonly ownEmployeeScope: boolean;
  readonly ports: ReportingPorts;
  readonly clock: Clock;
  readonly formatter: Intl.DateTimeFormat;
}

export type ReportEvaluator = (
  context: ReportEvaluatorContext,
) => Promise<ReportEvaluatorOutput>;

function formatCell(
  _column: Pick<ReportColumnDefinition, "id" | "decimals">,
  value: ReportCellValue,
): ReportCellValue {
  return value;
}

interface GroupAccumulator {
  readonly key: readonly string[];
  readonly dimensions: Record<string, ReportCellValue>;
  readonly measures: Map<string, Decimal>;
  readonly counts: Map<string, number>;
  rowCount: number;
}

function groupKeyOf(
  row: ReportEvaluatorRow,
  groupBy: readonly string[],
): readonly string[] {
  return groupBy.map((field) => {
    const value = row.dimensions[field];
    return value === undefined || value === null ? "" : value;
  });
}

function aggregateEvaluatorRows(
  rows: readonly ReportEvaluatorRow[],
  groupBy: readonly string[],
): readonly GroupAccumulator[] {
  const groups = new Map<string, GroupAccumulator>();
  for (const row of rows) {
    const key = groupKeyOf(row, groupBy);
    const mapKey = JSON.stringify(key);
    let group = groups.get(mapKey);
    if (group === undefined) {
      const dimensions: Record<string, ReportCellValue> = {};
      for (const field of groupBy) {
        dimensions[field] = row.dimensions[field] ?? null;
      }
      group = {
        key,
        dimensions,
        measures: new Map<string, Decimal>(),
        counts: new Map<string, number>(),
        rowCount: 0,
      };
      groups.set(mapKey, group);
    }
    group.rowCount += 1;
    for (const [field, measure] of Object.entries(row.measures)) {
      group.measures.set(
        field,
        addDecimal(group.measures.get(field) ?? ZERO, measure),
      );
    }
    for (const [field, count] of Object.entries(row.counts)) {
      group.counts.set(field, (group.counts.get(field) ?? 0) + count);
    }
  }
  return [...groups.values()];
}

function sortAccumulators(
  groups: readonly GroupAccumulator[],
  order: readonly string[],
  direction: "asc" | "desc",
  extract: (group: GroupAccumulator, field: string) => string,
): GroupAccumulator[] {
  return [...groups].sort((left, right) => {
    for (const field of order) {
      const compared = compareText(extract(left, field), extract(right, field));
      if (compared !== 0) {
        return direction === "asc" ? compared : -compared;
      }
    }
    return 0;
  });
}

function formatDecimalCell(value: Decimal, decimals: number | null): string {
  const formatted = formatDecimal(value);
  if (decimals === null) {
    return formatted;
  }
  const dot = formatted.indexOf(".");
  const whole = dot === -1 ? formatted : formatted.slice(0, dot);
  if (decimals === 0) {
    return whole;
  }
  const fraction =
    dot === -1 ? "" : formatted.slice(dot + 1);
  return `${whole}.${fraction.padEnd(decimals, "0").slice(0, decimals)}`;
}

function accumulatorCell(
  group: GroupAccumulator,
  column: Pick<ReportColumnDefinition, "id" | "decimals">,
): ReportCellValue {
  if (Object.hasOwn(group.dimensions, column.id)) {
    const value = group.dimensions[column.id];
    return formatCell(column, value === undefined ? null : value);
  }
  const count = group.counts.get(column.id);
  if (count !== undefined) {
    return String(count);
  }
  const measure = group.measures.get(column.id);
  if (measure !== undefined) {
    return formatDecimalCell(measure, column.decimals);
  }
  return null;
}

function accumulatorKey(
  group: GroupAccumulator,
  columns: readonly ReportColumnDefinition[],
): readonly string[] {
  const values: string[] = [...group.key];
  for (const column of columns) {
    const cell = accumulatorCell(group, column);
    values.push(cell === null ? "" : cell);
  }
  return Object.freeze(values);
}

interface PivotResult {
  readonly columns: readonly ReportResolvedColumn[];
  readonly rows: readonly ReportRow[];
  readonly totals: Readonly<Record<string, string>>;
}

function pivotEvaluatorRows(
  sourceRows: readonly ReportEvaluatorRow[],
  groupBy: readonly string[],
  columns: readonly ReportColumnDefinition[],
  pivot: ReportPivotRequest,
): PivotResult {
  const pivotColumn = columns.find((column) => column.id === pivot.columnField);
  if (pivotColumn === undefined) {
    failInvalid("pivot.columnField", "must name a column of the report.");
  }
  if (pivotColumn.type === "decimal" || pivotColumn.type === "integer") {
    failInvalid("pivot.columnField", "must name a dimension column.");
  }
  const valueColumn = columns.find((column) => column.id === pivot.valueField);
  if (valueColumn === undefined || valueColumn.type !== "decimal") {
    failInvalid("pivot.valueField", "must name a decimal column of the report.");
  }
  const pivotValues = new Set<string>();
  const cells = new Map<string, Map<string, Decimal>>();
  const rowKeys = new Map<string, readonly string[]>();
  const totals = new Map<string, Decimal>();
  for (const row of sourceRows) {
    const raw = row.dimensions[pivot.columnField];
    const pivotValue = raw === undefined || raw === null ? "" : raw;
    pivotValues.add(pivotValue);
    const key = groupKeyOf(row, groupBy);
    const mapKey = JSON.stringify(key);
    let rowCells = cells.get(mapKey);
    if (rowCells === undefined) {
      rowCells = new Map<string, Decimal>();
      cells.set(mapKey, rowCells);
      rowKeys.set(mapKey, key);
    }
    const measure = row.measures[valueColumn.id] ?? ZERO;
    rowCells.set(pivotValue, addDecimal(rowCells.get(pivotValue) ?? ZERO, measure));
    totals.set(pivotValue, addDecimal(totals.get(pivotValue) ?? ZERO, measure));
  }
  const orderedPivotValues = [...pivotValues].sort(compareText);
  const resolved: ReportResolvedColumn[] = [];
  for (const field of groupBy) {
    const column = columns.find((candidate) => candidate.id === field);
    if (column === undefined) {
      failInvalid("request.groupBy", `must name a column of the report: ${field}`);
    }
    resolved.push(resolveColumn(column));
  }
  for (const pivotValue of orderedPivotValues) {
    resolved.push(
      Object.freeze({
        id: `${valueColumn.id}:${pivotValue}`,
        title: pivotValue,
        type: "decimal" as const,
        decimals: valueColumn.decimals,
        alignment: "right" as const,
        total: "sum" as const,
      }),
    );
  }
  const orderedKeys = [...rowKeys.entries()].sort((left, right) =>
    compareRowKeys(left[1], right[1]),
  );
  const rows: ReportRow[] = orderedKeys.map(([mapKey, key]) => {
    const rowCells = cells.get(mapKey) ?? new Map<string, Decimal>();
    const values: Record<string, ReportCellValue> = {};
    groupBy.forEach((field, index) => {
      values[field] = key[index] ?? null;
    });
    for (const pivotValue of orderedPivotValues) {
      const measure = rowCells.get(pivotValue);
      values[`${valueColumn.id}:${pivotValue}`] =
        measure === undefined
          ? null
          : formatDecimalCell(measure, valueColumn.decimals);
    }
    return Object.freeze({ key, values: Object.freeze(values) });
  });
  const totalCells: Record<string, string> = {};
  for (const pivotValue of orderedPivotValues) {
    totalCells[`${valueColumn.id}:${pivotValue}`] = formatDecimalCell(
      totals.get(pivotValue) ?? ZERO,
      valueColumn.decimals,
    );
  }
  return Object.freeze({
    columns: Object.freeze(resolved),
    rows: Object.freeze(rows),
    totals: Object.freeze(totalCells),
  });
}

function resolveColumn(
  column: ReportColumnDefinition,
): ReportResolvedColumn {
  return Object.freeze({
    id: column.id,
    title: column.title,
    type: column.type,
    decimals: column.decimals,
    alignment: column.alignment,
    total: column.total,
  });
}

function computeTotals(
  columns: readonly ReportColumnDefinition[],
  rows: readonly ReportEvaluatorRow[],
  definition: ReportDefinition,
): Readonly<Record<string, string>> {
  const totals: Record<string, string> = {};
  const deferredIds = new Set(
    definition.deferredColumns.map((deferred) => deferred.columnId),
  );
  for (const column of columns) {
    if (column.total === "none" || deferredIds.has(column.id)) {
      continue;
    }
    if (column.total === "sum") {
      const sum = sumDecimals(
        rows.map((row) => row.measures[column.id] ?? ZERO),
      );
      totals[column.id] = formatDecimalCell(sum, column.decimals);
      continue;
    }
    if (column.total === "count") {
      const count = rows.reduce(
        (total, row) => total + (row.counts[column.id] ?? 0),
        0,
      );
      totals[column.id] = String(count);
      continue;
    }
    const average = column.id;
    const source = rows.map((row) => row.measures[average] ?? ZERO);
    if (source.length === 0) {
      totals[column.id] = formatDecimalCell(ZERO, column.decimals);
      continue;
    }
    const sum = sumDecimals(source);
    let quotient: Decimal;
    try {
      quotient = divideExact(sum, parseDecimal(String(source.length)));
    } catch {
      throw new ReportingError(
        "REPORTINGANALYTICS_QUERY_FAILED",
        "query-failed",
        `Average total for ${definition.id}.${column.id} is not an exact decimal.`,
        { field: column.id },
      );
    }
    totals[column.id] = formatDecimalCell(quotient, column.decimals);
  }
  return Object.freeze(totals);
}

// START_CONTRACT: divideExact
// INPUTS: Two branded Decimals and a non-zero divisor.
// OUTPUTS: The exact quotient from the canonical M-002 divideDecimal helper.
// ERRORS: REPORTINGANALYTICS_QUERY_FAILED for a non-terminating quotient, because a report
//         total may never be silently rounded.
// END_CONTRACT: divideExact
function divideExact(left: Decimal, right: Decimal): Decimal {
  try {
    return divideDecimal(left, right);
  } catch (error) {
    if (isReportingError(error)) {
      throw error;
    }
    throw new ReportingError(
      "REPORTINGANALYTICS_QUERY_FAILED",
      "query-failed",
      "A computed total is not an exact decimal and implicit rounding is not allowed.",
      { cause: error },
    );
  }
}

/**
 * Minutes -> hours at the declared reporting precision (2 decimals, half-up).
 * The dump's time resources are integer minutes (Число(3,0)) and 1C divides by
 * 60 with an implicit numeric precision; this module states the precision
 * explicitly instead of inheriting an unspecified one.
 */
function minutesToHours(minutes: bigint): Decimal {
  const scaleFactor = 10n ** BigInt(REPORTING_MONEY_SCALE);
  const scaled = (minutes * scaleFactor) / 60n;
  const remainder = (minutes * scaleFactor) % 60n;
  const rounded = remainder * 2n >= 60n ? scaled + 1n : scaled;
  return decimalFromParts(rounded, REPORTING_MONEY_SCALE);
}

// ---------------------------------------------------------------------------
// Evaluators for the ported reports
// ---------------------------------------------------------------------------

function requireRowList<T>(value: unknown, field: string): readonly T[] {
  if (!Array.isArray(value)) {
    failInvalid(field, "must be an array of read-model rows.");
  }
  return value as readonly T[];
}

function matchesIdFilter(
  filter: readonly string[] | undefined,
  value: string | null,
): boolean {
  if (filter === undefined || filter.length === 0) {
    return true;
  }
  return value !== null && filter.includes(value);
}

function displayOrId(display: string | null, id: string): string {
  return display !== null && display.length > 0 ? display : id;
}

interface EvaluatorBuilder {
  readonly rows: ReportEvaluatorRow[];
  readonly integrity: Record<string, number>;
}

function createBuilder(): EvaluatorBuilder {
  return { rows: [], integrity: {} };
}

function bump(builder: EvaluatorBuilder, counter: string, amount = 1): void {
  builder.integrity[counter] = (builder.integrity[counter] ?? 0) + amount;
}

function pushRow(
  builder: EvaluatorBuilder,
  dimensions: Record<string, ReportCellValue>,
  measures: Record<string, Decimal> = {},
  counts: Record<string, number> = {},
): void {
  builder.rows.push(
    Object.freeze({
      dimensions: Object.freeze({ ...dimensions }),
      measures: Object.freeze({ ...measures }),
      counts: Object.freeze({ ...counts }),
    }),
  );
}

// START_CONTRACT: timesheetLossesEvaluator
// INPUTS: A resolved period, filters and the read-only ledger turnover port.
// OUTPUTS: One row per client/project with exact Выставлено, Заработано and Разница.
// ERRORS: REPORTINGANALYTICS_INVALID_INPUT for malformed ledger rows.
// END_CONTRACT: timesheetLossesEvaluator
const timesheetLossesEvaluator: ReportEvaluator = async (context) => {
  const builder = createBuilder();
  const rawRows = await context.ports.ledger.listTurnovers({
    tenantId: context.tenantId,
    from: context.period.from,
    toExclusive: context.period.toExclusive,
    register: REPORTING_LOSS_LEDGER_REGISTER,
    resources: [
      REPORTING_LOSS_BILLED_RESOURCE,
      REPORTING_LOSS_EARNED_RESOURCE,
    ],
  });
  const rows = requireRowList<ReportLedgerRow>(rawRows, "ledger.listTurnovers");
  const groups = new Map<
    string,
    { client: string; project: string; billed: Decimal; earned: Decimal }
  >();
  for (const row of rows) {
    const record = requireRecord(row, "ledgerRow");
    if (record["tenantId"] !== context.tenantId) {
      continue;
    }
    if (record["register"] !== REPORTING_LOSS_LEDGER_REGISTER) {
      bump(builder, "ignoredRegisterRows");
      continue;
    }
    const resource = record["resource"];
    if (
      resource !== REPORTING_LOSS_BILLED_RESOURCE &&
      resource !== REPORTING_LOSS_EARNED_RESOURCE
    ) {
      bump(builder, "ignoredResourceRows");
      continue;
    }
    const periodEnd = requireTimestamp(record["periodEnd"], "ledgerRow.periodEnd");
    if (!windowContains(periodEnd, context.period)) {
      continue;
    }
    const clientId = requireOptionalText(record["clientId"], "ledgerRow.clientId");
    const projectId = requireOptionalText(
      record["projectId"],
      "ledgerRow.projectId",
    );
    if (!matchesIdFilter(context.filters.clientIds, clientId)) {
      continue;
    }
    if (!matchesIdFilter(context.filters.projectIds, projectId)) {
      continue;
    }
    const amount = requireDecimalValue(record["amount"], "ledgerRow.amount");
    const client = displayOrId(
      requireOptionalText(record["clientName"], "ledgerRow.clientName"),
      clientId ?? "",
    );
    const project = displayOrId(
      requireOptionalText(record["projectName"], "ledgerRow.projectName"),
      projectId ?? "",
    );
    if (clientId === null) {
      bump(builder, "rowsWithoutClient");
    }
    const key = `${clientId ?? ""}\u0000${projectId ?? ""}`;
    const group = groups.get(key) ?? {
      client,
      project,
      billed: ZERO,
      earned: ZERO,
    };
    if (resource === REPORTING_LOSS_BILLED_RESOURCE) {
      group.billed = addDecimal(group.billed, amount);
    } else {
      group.earned = addDecimal(group.earned, amount);
    }
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    pushRow(
      builder,
      { client: group.client, project: group.project },
      {
        billed: group.billed,
        earned: group.earned,
        difference: subtractDecimal(group.billed, group.earned),
      },
    );
  }
  bump(builder, "groupCount", groups.size);
  return Object.freeze({
    rows: Object.freeze(builder.rows),
    integrity: Object.freeze({ ...builder.integrity }),
  });
};

const clientCreditEvaluator: ReportEvaluator = async (context) => {
  const builder = createBuilder();
  const rawRows = await context.ports.billing.listClientWorkRows({
    tenantId: context.tenantId,
    from: context.period.from,
    toExclusive: context.period.toExclusive,
  });
  const rows = requireRowList<ReportClientWorkRow>(
    rawRows,
    "billing.listClientWorkRows",
  );
  const rateCache = new Map<string, Decimal | null>();
  const groups = new Map<
    string,
    { client: string; withoutTimesheet: Decimal; withTimesheet: Decimal }
  >();
  let unrated = 0;
  for (const row of rows) {
    const record = requireRecord(row, "clientWorkRow");
    if (record["tenantId"] !== context.tenantId) {
      continue;
    }
    const billingDate = requireTimestamp(
      record["billingDate"],
      "clientWorkRow.billingDate",
    );
    if (!windowContains(billingDate, context.period)) {
      continue;
    }
    const clientId = requireText(record["clientId"], "clientWorkRow.clientId");
    const projectId = requireOptionalText(
      record["projectId"],
      "clientWorkRow.projectId",
    );
    if (!matchesIdFilter(context.filters.clientIds, clientId)) {
      continue;
    }
    if (!matchesIdFilter(context.filters.projectIds, projectId)) {
      continue;
    }
    const hasTimesheet = requireBoolean(
      record["hasTimesheet"],
      "clientWorkRow.hasTimesheet",
    );
    const status = record["timesheetStatus"];
    const timesheetStatus =
      status === undefined || status === null
        ? null
        : requireTimesheetStatus(status, "clientWorkRow.timesheetStatus");
    const clientMinutes = requireMinutesValue(
      record["clientMinutes"],
      "clientWorkRow.clientMinutes",
    );
    const billedClientMinutes = requireMinutesValue(
      record["billedClientMinutes"],
      "clientWorkRow.billedClientMinutes",
    );
    const paid = hasTimesheet && timesheetStatus === "Оплачен";
    let withoutTimesheet = ZERO;
    let withTimesheet = ZERO;
    if (!paid) {
      const rate = await resolveRate(
        context,
        rateCache,
        clientId,
        businessDateOf(billingDate, context.formatter),
      );
      if (rate === null) {
        unrated += 1;
      } else if (!hasTimesheet) {
        withoutTimesheet = moneyFromMinutes(
          clientMinutes,
          rate,
          "clientWorkRow.clientMinutes",
        );
      } else {
        withTimesheet = moneyFromMinutes(
          billedClientMinutes,
          rate,
          "clientWorkRow.billedClientMinutes",
        );
      }
    }
    const client = displayOrId(
      requireOptionalText(record["clientName"], "clientWorkRow.clientName"),
      clientId,
    );
    const group = groups.get(clientId) ?? {
      client,
      withoutTimesheet: ZERO,
      withTimesheet: ZERO,
    };
    group.withoutTimesheet = addDecimal(group.withoutTimesheet, withoutTimesheet);
    group.withTimesheet = addDecimal(group.withTimesheet, withTimesheet);
    groups.set(clientId, group);
  }
  let kept = 0;
  for (const group of groups.values()) {
    const positive =
      compareDecimal(group.withoutTimesheet, ZERO) > 0 ||
      compareDecimal(group.withTimesheet, ZERO) > 0;
    if (!positive) {
      bump(builder, "clientsWithoutCredit");
      continue;
    }
    kept += 1;
    pushRow(
      builder,
      { client: group.client },
      {
        billedWithoutTimesheet: group.withoutTimesheet,
        billedWithTimesheet: group.withTimesheet,
      },
    );
  }
  bump(builder, "unratedRowCount", unrated);
  bump(builder, "groupCount", kept);
  return Object.freeze({
    rows: Object.freeze(builder.rows),
    integrity: Object.freeze({ ...builder.integrity }),
  });
};

async function resolveRate(
  context: ReportEvaluatorContext,
  cache: Map<string, Decimal | null>,
  clientId: string,
  businessDate: string,
): Promise<Decimal | null> {
  const key = `${clientId}\u0000${businessDate}`;
  const cached = cache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const resolved = await context.ports.finance.resolveClientHourRate({
    tenantId: context.tenantId,
    clientId,
    businessDate,
  });
  const value =
    resolved === null || resolved === undefined
      ? null
      : requireDecimalValue(resolved, "finance.resolveClientHourRate");
  cache.set(key, value);
  return value;
}

const employeeDebitEvaluator: ReportEvaluator = async (context) => {
  const builder = createBuilder();
  const rawRows = await context.ports.payroll.listEmployeeEarningRows({
    tenantId: context.tenantId,
    from: context.period.from,
    toExclusive: context.period.toExclusive,
  });
  const rows = requireRowList<ReportEmployeeEarningRow>(
    rawRows,
    "payroll.listEmployeeEarningRows",
  );
  const groups = new Map<
    string,
    {
      employee: string;
      withoutPayslip: Decimal;
      withPayslip: Decimal;
      time: Decimal;
    }
  >();
  for (const row of rows) {
    const record = requireRecord(row, "employeeEarningRow");
    if (record["tenantId"] !== context.tenantId) {
      continue;
    }
    const billingDate = requireTimestamp(
      record["billingDate"],
      "employeeEarningRow.billingDate",
    );
    if (!windowContains(billingDate, context.period)) {
      continue;
    }
    const employeeId = requireText(
      record["employeeId"],
      "employeeEarningRow.employeeId",
    );
    if (!matchesIdFilter(context.filters.employeeIds, employeeId)) {
      continue;
    }
    const hours = requireDecimalValue(
      record["timeWithoutPayslipHours"],
      "employeeEarningRow.timeWithoutPayslipHours",
    );
    const rate = requireOptionalDecimalValue(
      record["rate"],
      "employeeEarningRow.rate",
    );
    const earnedWithPayslip = requireDecimalValue(
      record["earnedWithPayslip"],
      "employeeEarningRow.earnedWithPayslip",
    );
    if (rate === null && compareDecimal(hours, ZERO) > 0) {
      bump(builder, "rowsWithoutRate");
    }
    const earnedWithoutPayslip =
      rate === null ? ZERO : multiplyDecimal(hours, rate);
    const employee = displayOrId(
      requireOptionalText(
        record["employeeName"],
        "employeeEarningRow.employeeName",
      ),
      employeeId,
    );
    const group = groups.get(employeeId) ?? {
      employee,
      withoutPayslip: ZERO,
      withPayslip: ZERO,
      time: ZERO,
    };
    group.withoutPayslip = addDecimal(group.withoutPayslip, earnedWithoutPayslip);
    group.withPayslip = addDecimal(group.withPayslip, earnedWithPayslip);
    group.time = addDecimal(group.time, hours);
    groups.set(employeeId, group);
  }
  for (const group of groups.values()) {
    pushRow(
      builder,
      { employee: group.employee },
      {
        earnedWithoutPayslip: group.withoutPayslip,
        earnedWithPayslip: group.withPayslip,
        timeWithoutPayslip: group.time,
      },
    );
  }
  bump(builder, "groupCount", groups.size);
  return Object.freeze({
    rows: Object.freeze(builder.rows),
    integrity: Object.freeze({ ...builder.integrity }),
  });
};

const revenueAndExpensesEvaluator: ReportEvaluator = async (context) => {
  const builder = createBuilder();
  const windowQuery = {
    tenantId: context.tenantId,
    from: context.period.from,
    toExclusive: context.period.toExclusive,
  };
  const revenueRaw = await context.ports.finance.listRevenueRows(windowQuery);
  const costRaw = await context.ports.payroll.listCostRows(windowQuery);
  const revenueRows = requireRowList<ReportRevenueRow>(
    revenueRaw,
    "finance.listRevenueRows",
  );
  const costRows = requireRowList<ReportCostRow>(costRaw, "payroll.listCostRows");
  const costByTask = new Map<string, Decimal>();
  for (const row of costRows) {
    const record = requireRecord(row, "costRow");
    if (record["tenantId"] !== context.tenantId) {
      continue;
    }
    const taskId = requireText(record["taskId"], "costRow.taskId");
    const cost = addDecimal(
      addDecimal(
        requireDecimalValue(record["base"], "costRow.base"),
        requireDecimalValue(record["bonus"], "costRow.bonus"),
      ),
      requireDecimalValue(record["fixed"], "costRow.fixed"),
    );
    costByTask.set(taskId, addDecimal(costByTask.get(taskId) ?? ZERO, cost));
  }
  for (const row of revenueRows) {
    const record = requireRecord(row, "revenueRow");
    if (record["tenantId"] !== context.tenantId) {
      continue;
    }
    const billingDate = requireTimestamp(
      record["billingDate"],
      "revenueRow.billingDate",
    );
    if (!windowContains(billingDate, context.period)) {
      continue;
    }
    const clientId = requireText(record["clientId"], "revenueRow.clientId");
    const projectId = requireOptionalText(
      record["projectId"],
      "revenueRow.projectId",
    );
    if (!matchesIdFilter(context.filters.clientIds, clientId)) {
      continue;
    }
    if (!matchesIdFilter(context.filters.projectIds, projectId)) {
      continue;
    }
    const taskId = requireText(record["taskId"], "revenueRow.taskId");
    const billed = requireDecimalValue(record["billed"], "revenueRow.billed");
    const cost = costByTask.get(taskId) ?? ZERO;
    if (!costByTask.has(taskId)) {
      bump(builder, "revenueRowsWithoutCost");
    }
    pushRow(
      builder,
      {
        client: displayOrId(
          requireOptionalText(record["clientName"], "revenueRow.clientName"),
          clientId,
        ),
        project: displayOrId(
          requireOptionalText(record["projectName"], "revenueRow.projectName"),
          projectId ?? "",
        ),
        assignment: displayOrId(
          requireOptionalText(
            record["assignmentName"],
            "revenueRow.assignmentName",
          ),
          requireOptionalText(record["assignmentId"], "revenueRow.assignmentId") ??
            "",
        ),
        task: taskId,
      },
      { billed, cost, profit: subtractDecimal(billed, cost) },
    );
  }
  bump(builder, "revenueRowCount", builder.rows.length);
  bump(builder, "tasksWithCost", costByTask.size);
  return Object.freeze({
    rows: Object.freeze(builder.rows),
    integrity: Object.freeze({ ...builder.integrity }),
  });
};

const unpaidRfcsEvaluator: ReportEvaluator = async (context) => {
  const builder = createBuilder();
  const statuses = context.filters.statuses ?? [];
  if (statuses.length === 0) {
    bump(builder, "missingStatusFilter");
    return Object.freeze({
      rows: Object.freeze([]),
      integrity: Object.freeze({ ...builder.integrity }),
    });
  }
  const windowQuery = {
    tenantId: context.tenantId,
    from: context.period.from,
    toExclusive: context.period.toExclusive,
  };
  const [taskRaw, rfcRaw] = await Promise.all([
    context.ports.tasks.listTasks(windowQuery),
    context.ports.tasks.listRfcs(windowQuery),
  ]);
  const tasks = requireRowList<ReportTaskRow>(taskRaw, "tasks.listTasks");
  const rfcs = requireRowList<ReportRfcRow>(rfcRaw, "tasks.listRfcs");
  const rfcById = new Map<string, ReportRfcRow>();
  for (const rfc of rfcs) {
    rfcById.set(rfc.rfcId, rfc);
  }
  for (const task of tasks) {
    if (task.tenantId !== context.tenantId || task.deleted) {
      continue;
    }
    if (!statuses.includes(task.status)) {
      continue;
    }
    const rfcId = task.rfcId;
    if (rfcId === null) {
      bump(builder, "tasksWithoutRfc");
      continue;
    }
    if (!matchesIdFilter(context.filters.clientIds, task.clientId)) {
      continue;
    }
    if (!matchesIdFilter(context.filters.rfcIds, rfcId)) {
      continue;
    }
    const rfc = rfcById.get(rfcId);
    if (rfc === undefined) {
      bump(builder, "unresolvedReferences");
    }
    pushRow(builder, {
      client: displayOrId(rfc?.clientName ?? task.clientName, task.clientId),
      rfc: rfcId,
      rfcName: rfc?.name ?? null,
      rfcStatus: rfc?.status ?? null,
      responsible: rfc?.responsibleName ?? null,
      task: task.taskId,
      taskStatus: task.status,
    });
  }
  bump(builder, "detailRowCount", builder.rows.length);
  return Object.freeze({
    rows: Object.freeze(builder.rows),
    integrity: Object.freeze({ ...builder.integrity }),
  });
};

const paidRfcsForClosureEvaluator: ReportEvaluator = async (context) => {
  const builder = createBuilder();
  const rawRows = await context.ports.billing.listPaymentRows({
    tenantId: context.tenantId,
    from: context.period.from,
    toExclusive: context.period.toExclusive,
  });
  const rows = requireRowList<ReportPaymentRow>(
    rawRows,
    "billing.listPaymentRows",
  );
  const statuses = context.filters.statuses ?? [];
  for (const row of rows) {
    const record = requireRecord(row, "paymentRow");
    if (record["tenantId"] !== context.tenantId) {
      continue;
    }
    const paid = requireBoolean(record["paid"], "paymentRow.paid");
    const rfcClosed = requireBoolean(record["rfcClosed"], "paymentRow.rfcClosed");
    if (!paid || rfcClosed) {
      continue;
    }
    const createdAt = requireOptionalTimestamp(
      record["rfcCreatedAt"],
      "paymentRow.rfcCreatedAt",
    );
    if (createdAt !== null && !windowContains(createdAt, context.period)) {
      continue;
    }
    const clientId = requireText(record["clientId"], "paymentRow.clientId");
    if (!matchesIdFilter(context.filters.clientIds, clientId)) {
      continue;
    }
    const rfcId = requireOptionalText(record["rfcId"], "paymentRow.rfcId");
    if (!matchesIdFilter(context.filters.rfcIds, rfcId)) {
      continue;
    }
    const rfcStatus = requireOptionalText(
      record["rfcStatus"],
      "paymentRow.rfcStatus",
    );
    if (
      statuses.length > 0 &&
      (rfcStatus === null || !statuses.includes(rfcStatus))
    ) {
      continue;
    }
    const timesheetId = requireOptionalText(
      record["timesheetId"],
      "paymentRow.timesheetId",
    );
    if (timesheetId === null) {
      bump(builder, "paidRowsWithoutTimesheet");
      continue;
    }
    if (rfcId === null) {
      bump(builder, "paidRowsWithoutRfc");
      continue;
    }
    pushRow(builder, {
      client: displayOrId(
        requireOptionalText(record["clientName"], "paymentRow.clientName"),
        clientId,
      ),
      timesheet: timesheetId,
      rfc: rfcId,
      rfcName: requireOptionalText(record["rfcName"], "paymentRow.rfcName"),
      description: requireOptionalText(
        record["rfcDescription"],
        "paymentRow.rfcDescription",
      ),
      createdAt,
      responsible: requireOptionalText(
        record["rfcResponsibleName"],
        "paymentRow.rfcResponsibleName",
      ),
      status: rfcStatus,
      system: requireOptionalText(
        record["rfcSystemName"],
        "paymentRow.rfcSystemName",
      ),
    });
  }
  bump(builder, "detailRowCount", builder.rows.length);
  return Object.freeze({
    rows: Object.freeze(builder.rows),
    integrity: Object.freeze({ ...builder.integrity }),
  });
};

// START_CONTRACT: taskPaymentStatusEvaluator
// INPUTS: Participation rows, the resolved period and the actor's own-employee scope.
// OUTPUTS: Task/payslip groups with exact participation hours.
// ERRORS: REPORTINGANALYTICS_POLICY_VIOLATION when the own-employee scope has no crosswalk.
// END_CONTRACT: taskPaymentStatusEvaluator
const taskPaymentStatusEvaluator: ReportEvaluator = async (context) => {
  const builder = createBuilder();
  const rawRows = await context.ports.billing.listParticipationRows({
    tenantId: context.tenantId,
    from: context.period.from,
    toExclusive: context.period.toExclusive,
  });
  const rows = requireRowList<ReportParticipationRow>(
    rawRows,
    "billing.listParticipationRows",
  );
  let scopedEmployeeId: string | null = null;
  if (context.ownEmployeeScope) {
    const permissions = actorPermissions(context.actor);
    if (!permissions.has("user:manage")) {
      scopedEmployeeId = context.actor.employeeId;
      if (scopedEmployeeId === null) {
        failPolicy(
          "The report is restricted to the actor's own employee, but the actor has no employee crosswalk.",
          { reportId: context.definition.id, reason: "missing-employee-crosswalk" },
        );
      }
      bump(builder, "ownEmployeeScopeApplied");
    }
  }
  const groups = new Map<
    string,
    {
      task: string;
      taskStatus: string | null;
      payslip: string | null;
      payslipStatus: string | null;
      time: bigint;
      responsible: bigint;
      executor: bigint;
      author: bigint;
      curator: bigint;
    }
  >();
  for (const row of rows) {
    const record = requireRecord(row, "participationRow");
    if (record["tenantId"] !== context.tenantId) {
      continue;
    }
    const billingDate = requireTimestamp(
      record["billingDate"],
      "participationRow.billingDate",
    );
    if (!windowContains(billingDate, context.period)) {
      continue;
    }
    const employeeId = requireText(
      record["employeeId"],
      "participationRow.employeeId",
    );
    if (scopedEmployeeId !== null && employeeId !== scopedEmployeeId) {
      continue;
    }
    if (!matchesIdFilter(context.filters.employeeIds, employeeId)) {
      continue;
    }
    const taskId = requireText(record["taskId"], "participationRow.taskId");
    const participation = record["participationType"];
    if (typeof participation !== "string") {
      failInvalid("participationRow.participationType", "must be a string.");
    }
    const minutes = requireMinutesValue(
      record["minutes"],
      "participationRow.minutes",
    );
    const taskStatus = requireOptionalText(
      record["taskStatus"],
      "participationRow.taskStatus",
    );
    const statuses = context.filters.statuses ?? [];
    if (
      statuses.length > 0 &&
      (taskStatus === null || !statuses.includes(taskStatus))
    ) {
      continue;
    }
    const payslip = requireOptionalText(
      record["payslipId"],
      "participationRow.payslipId",
    );
    const payslipStatus = requireOptionalText(
      record["payslipStatus"],
      "participationRow.payslipStatus",
    );
    const key = `${taskId}\u0000${taskStatus ?? ""}\u0000${payslip ?? ""}\u0000${
      payslipStatus ?? ""
    }`;
    const group = groups.get(key) ?? {
      task: taskId,
      taskStatus,
      payslip,
      payslipStatus,
      time: 0n,
      responsible: 0n,
      executor: 0n,
      author: 0n,
      curator: 0n,
    };
    group.time += minutes;
    if (participation === "Ответственный") {
      group.responsible += minutes;
    } else if (participation === "Исполнитель") {
      group.executor += minutes;
    } else if (participation === "Автор") {
      group.author += minutes;
    } else if (participation === "Куратор") {
      group.curator += minutes;
    } else {
      bump(builder, "unknownParticipationRows");
    }
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    pushRow(
      builder,
      {
        task: group.task,
        taskStatus: group.taskStatus,
        payslip: group.payslip,
        payslipStatus: group.payslipStatus,
      },
      {
        time: minutesToHours(group.time),
        responsibleTime: minutesToHours(group.responsible),
        executorTime: minutesToHours(group.executor),
        authorTime: minutesToHours(group.author),
        curatorTime: minutesToHours(group.curator),
      },
    );
  }
  bump(builder, "groupCount", groups.size);
  return Object.freeze({
    rows: Object.freeze(builder.rows),
    integrity: Object.freeze({ ...builder.integrity }),
  });
};

const inactiveRfcsEvaluator: ReportEvaluator = async (context) => {
  const builder = createBuilder();
  const closedStatuses = context.filters.statuses ?? [];
  const windowQuery = {
    tenantId: context.tenantId,
    from: context.period.from,
    toExclusive: context.period.toExclusive,
  };
  const [taskRaw, rfcRaw] = await Promise.all([
    context.ports.tasks.listTasks(windowQuery),
    context.ports.tasks.listRfcs(windowQuery),
  ]);
  const tasks = requireRowList<ReportTaskRow>(taskRaw, "tasks.listTasks");
  const rfcs = requireRowList<ReportRfcRow>(rfcRaw, "tasks.listRfcs");
  const activeRfcIds = new Set<string>();
  for (const task of tasks) {
    if (task.tenantId !== context.tenantId || task.deleted) {
      continue;
    }
    if (task.rfcId === null) {
      continue;
    }
    if (!closedStatuses.includes(task.status)) {
      activeRfcIds.add(task.rfcId);
    }
  }
  for (const rfc of rfcs) {
    if (rfc.tenantId !== context.tenantId || rfc.deleted) {
      continue;
    }
    if (activeRfcIds.has(rfc.rfcId)) {
      continue;
    }
    if (!matchesIdFilter(context.filters.clientIds, rfc.clientId)) {
      continue;
    }
    if (!matchesIdFilter(context.filters.rfcIds, rfc.rfcId)) {
      continue;
    }
    pushRow(builder, {
      client: displayOrId(rfc.clientName, rfc.clientId),
      rfc: rfc.rfcId,
      name: rfc.name,
      responsible: rfc.responsibleName,
    });
  }
  bump(builder, "detailRowCount", builder.rows.length);
  bump(builder, "activeRfcCount", activeRfcIds.size);
  return Object.freeze({
    rows: Object.freeze(builder.rows),
    integrity: Object.freeze({ ...builder.integrity }),
  });
};

const systemsRegisterEvaluator: ReportEvaluator = async (context) => {
  const builder = createBuilder();
  const rawRows = await context.ports.tasks.listSystems({
    tenantId: context.tenantId,
    from: context.period.from,
    toExclusive: context.period.toExclusive,
  });
  const rows = requireRowList<ReportSystemRow>(rawRows, "tasks.listSystems");
  for (const row of rows) {
    if (row.tenantId !== context.tenantId) {
      continue;
    }
    if (!matchesIdFilter(context.filters.clientIds, row.clientId)) {
      continue;
    }
    pushRow(builder, {
      system: row.systemId,
      client: displayOrId(row.clientName, row.clientId),
      responsible: row.responsibleName,
      terminated: row.managerTerminated ? "true" : "false",
    });
  }
  bump(builder, "detailRowCount", builder.rows.length);
  return Object.freeze({
    rows: Object.freeze(builder.rows),
    integrity: Object.freeze({ ...builder.integrity }),
  });
};

const projectReportEvaluator: ReportEvaluator = async (context) => {
  const builder = createBuilder();
  const rawRows = await context.ports.tasks.listProjects({
    tenantId: context.tenantId,
    from: context.period.from,
    toExclusive: context.period.toExclusive,
  });
  const rows = requireRowList<ReportProjectRow>(rawRows, "tasks.listProjects");
  for (const row of rows) {
    if (row.tenantId !== context.tenantId) {
      continue;
    }
    if (!matchesIdFilter(context.filters.clientIds, row.clientId)) {
      continue;
    }
    if (!matchesIdFilter(context.filters.projectIds, row.projectId)) {
      continue;
    }
    pushRow(builder, {
      firm: row.firm,
      client: displayOrId(row.clientName, row.clientId),
      project: row.projectId,
      contractType: row.contractType,
      responsible: row.responsibleName,
      requiredDate: row.requiredDate,
      description: row.description,
      status: row.status,
      date: row.date,
      signedAt: row.signedAt,
      nextContactAt: row.nextContactAt,
    });
  }
  bump(builder, "detailRowCount", builder.rows.length);
  return Object.freeze({
    rows: Object.freeze(builder.rows),
    integrity: Object.freeze({ ...builder.integrity }),
  });
};

// ---------------------------------------------------------------------------
// Business-date period parts (the DCS production-calendar week/month/quarter fields)
// ---------------------------------------------------------------------------

function shiftBusinessDate(date: string, days: number): string {
  const [yearText = "", monthText = "", dayText = ""] = date.split("-");
  const next = new Date(
    Date.UTC(Number(yearText), Number(monthText) - 1, Number(dayText) + days),
  );
  return `${String(next.getUTCFullYear()).padStart(4, "0")}-${String(
    next.getUTCMonth() + 1,
  ).padStart(2, "0")}-${String(next.getUTCDate()).padStart(2, "0")}`;
}

/** Monday of the ISO week containing the business date (1C's Неделя period start). */
function isoWeekStartOf(date: string): string {
  const [yearText = "", monthText = "", dayText = ""] = date.split("-");
  const weekday = new Date(
    Date.UTC(Number(yearText), Number(monthText) - 1, Number(dayText)),
  ).getUTCDay();
  return shiftBusinessDate(date, -((weekday + 6) % 7));
}

/** ISO week number of the business date (1C's НЕДЕЛЯ(...) projection). */
function isoWeekNumberOf(date: string): number {
  const weekStart = isoWeekStartOf(date);
  const thursday = shiftBusinessDate(weekStart, 3);
  const [yearText = "", monthText = "", dayText = ""] = thursday.split("-");
  const dayOfYear =
    Math.floor(
      (Date.UTC(Number(yearText), Number(monthText) - 1, Number(dayText)) -
        Date.UTC(Number(yearText), 0, 1)) /
        86_400_000,
    ) + 1;
  return Math.floor((dayOfYear - 1) / 7) + 1;
}

interface BusinessPeriodParts {
  readonly year: string;
  readonly month: string;
  readonly quarter: string;
  readonly weekStart: string;
  readonly weekEnd: string;
  readonly weekNumber: string;
}

function businessPeriodPartsOf(date: string): BusinessPeriodParts {
  const [yearText = "", monthText = ""] = date.split("-");
  const weekStart = isoWeekStartOf(date);
  return Object.freeze({
    year: String(Number(yearText)),
    month: String(Number(monthText)),
    quarter: String(Math.floor((Number(monthText) - 1) / 3) + 1),
    weekStart,
    weekEnd: shiftBusinessDate(weekStart, 6),
    weekNumber: String(isoWeekNumberOf(date)),
  });
}

function employeeLabel(
  names: ReadonlyMap<string, string>,
  employeeId: string | null,
): string | null {
  if (employeeId === null) {
    return null;
  }
  const name = names.get(employeeId);
  return name !== undefined && name.length > 0 ? name : employeeId;
}

const BILLING_ANALYSIS_DONE_STATUS = "Сделано";

// START_CONTRACT: billingTaskAnalysisEvaluator
// INPUTS: Task rows, canonical per-participation minutes, client-work minutes and the resolved period.
// OUTPUTS: One detail row per completed task with business-date period parts and exact hour measures.
// ERRORS: REPORTINGANALYTICS_INVALID_INPUT for malformed task/participation/client-work rows.
// END_CONTRACT: billingTaskAnalysisEvaluator
const billingTaskAnalysisEvaluator: ReportEvaluator = async (context) => {
  const builder = createBuilder();
  const windowQuery = {
    tenantId: context.tenantId,
    from: context.period.from,
    toExclusive: context.period.toExclusive,
  };
  const [taskRaw, participationRaw, clientWorkRaw, employeeRaw] =
    await Promise.all([
      context.ports.tasks.listTasks(windowQuery),
      context.ports.billing.listParticipationRows(windowQuery),
      context.ports.billing.listClientWorkRows(windowQuery),
      context.ports.workforce.listEmployees({ tenantId: context.tenantId }),
    ]);
  const tasks = requireRowList<ReportTaskRow>(taskRaw, "tasks.listTasks");
  const participation = requireRowList<ReportParticipationRow>(
    participationRaw,
    "billing.listParticipationRows",
  );
  const clientWork = requireRowList<ReportClientWorkRow>(
    clientWorkRaw,
    "billing.listClientWorkRows",
  );
  const employees = requireRowList<ReportEmployeeRow>(
    employeeRaw,
    "workforce.listEmployees",
  );
  const employeeNames = new Map<string, string>();
  for (const employee of employees) {
    if (employee.tenantId === context.tenantId) {
      employeeNames.set(employee.employeeId, employee.name);
    }
  }
  const responsibleMinutes = new Map<string, bigint>();
  const executorMinutes = new Map<string, bigint>();
  for (const row of participation) {
    const record = requireRecord(row, "participationRow");
    if (record["tenantId"] !== context.tenantId) {
      continue;
    }
    const billingDate = requireTimestamp(
      record["billingDate"],
      "participationRow.billingDate",
    );
    if (!windowContains(billingDate, context.period)) {
      continue;
    }
    const taskId = requireText(record["taskId"], "participationRow.taskId");
    const minutes = requireMinutesValue(
      record["minutes"],
      "participationRow.minutes",
    );
    const participationType = record["participationType"];
    if (participationType === "Ответственный") {
      responsibleMinutes.set(
        taskId,
        (responsibleMinutes.get(taskId) ?? 0n) + minutes,
      );
    } else if (participationType === "Исполнитель") {
      executorMinutes.set(taskId, (executorMinutes.get(taskId) ?? 0n) + minutes);
    } else {
      bump(builder, "unmappedParticipationRows");
    }
  }
  const clientMinutesByTask = new Map<string, bigint>();
  for (const row of clientWork) {
    const record = requireRecord(row, "clientWorkRow");
    if (record["tenantId"] !== context.tenantId) {
      continue;
    }
    const billingDate = requireTimestamp(
      record["billingDate"],
      "clientWorkRow.billingDate",
    );
    if (!windowContains(billingDate, context.period)) {
      continue;
    }
    const taskId = requireText(record["taskId"], "clientWorkRow.taskId");
    const minutes = requireMinutesValue(
      record["clientMinutes"],
      "clientWorkRow.clientMinutes",
    );
    clientMinutesByTask.set(
      taskId,
      (clientMinutesByTask.get(taskId) ?? 0n) + minutes,
    );
  }
  for (const task of tasks) {
    if (task.tenantId !== context.tenantId) {
      continue;
    }
    if (task.status !== BILLING_ANALYSIS_DONE_STATUS) {
      continue;
    }
    if (task.billingDate === null) {
      continue;
    }
    const billingDate = requireTimestamp(task.billingDate, "task.billingDate");
    if (!windowContains(billingDate, context.period)) {
      continue;
    }
    if (!matchesIdFilter(context.filters.clientIds, task.clientId)) {
      continue;
    }
    if (!matchesIdFilter(context.filters.projectIds, task.projectId)) {
      continue;
    }
    if (
      context.filters.employeeIds !== undefined &&
      context.filters.employeeIds.length > 0 &&
      !matchesIdFilter(context.filters.employeeIds, task.responsibleId) &&
      !matchesIdFilter(context.filters.employeeIds, task.executorId)
    ) {
      continue;
    }
    const date = businessDateOf(billingDate, context.formatter);
    const parts = businessPeriodPartsOf(date);
    const responsible = responsibleMinutes.get(task.taskId) ?? 0n;
    const executor = executorMinutes.get(task.taskId) ?? 0n;
    const clientMinutes = clientMinutesByTask.get(task.taskId) ?? 0n;
    pushRow(
      builder,
      {
        year: parts.year,
        month: parts.month,
        quarter: parts.quarter,
        weekStart: parts.weekStart,
        weekEnd: parts.weekEnd,
        weekNumber: parts.weekNumber,
        date,
        task: task.taskId,
        responsible: employeeLabel(employeeNames, task.responsibleId),
        acceptanceDate: null,
        executor: employeeLabel(employeeNames, task.executorId),
        subproject: task.subProjectId,
        client: displayOrId(task.clientName, task.clientId),
        project: task.projectName,
      },
      {
        actualHours: minutesToHours(responsible + executor),
        executorHours: minutesToHours(executor),
        responsibleHours: minutesToHours(responsible),
        clientHours: minutesToHours(clientMinutes),
      },
    );
    bump(builder, "taskCount");
  }
  bump(builder, "detailRowCount", builder.rows.length);
  return Object.freeze({
    rows: Object.freeze(builder.rows),
    integrity: Object.freeze({ ...builder.integrity }),
  });
};

// START_CONTRACT: laborCostAnalyticsEvaluator
// INPUTS: Task rows, per-employee participation minutes and client-work minutes for the period.
// OUTPUTS: Responsible/executor role rows per task with exact hours, mirroring the DCS role-row shape.
// ERRORS: REPORTINGANALYTICS_INVALID_INPUT for malformed task/participation/client-work rows.
// END_CONTRACT: laborCostAnalyticsEvaluator
const laborCostAnalyticsEvaluator: ReportEvaluator = async (context) => {
  const builder = createBuilder();
  const windowQuery = {
    tenantId: context.tenantId,
    from: context.period.from,
    toExclusive: context.period.toExclusive,
  };
  const [taskRaw, participationRaw, clientWorkRaw, employeeRaw] =
    await Promise.all([
      context.ports.tasks.listTasks(windowQuery),
      context.ports.billing.listParticipationRows(windowQuery),
      context.ports.billing.listClientWorkRows(windowQuery),
      context.ports.workforce.listEmployees({ tenantId: context.tenantId }),
    ]);
  const tasks = requireRowList<ReportTaskRow>(taskRaw, "tasks.listTasks");
  const participation = requireRowList<ReportParticipationRow>(
    participationRaw,
    "billing.listParticipationRows",
  );
  const clientWork = requireRowList<ReportClientWorkRow>(
    clientWorkRaw,
    "billing.listClientWorkRows",
  );
  const employees = requireRowList<ReportEmployeeRow>(
    employeeRaw,
    "workforce.listEmployees",
  );
  const employeeNames = new Map<string, string>();
  for (const employee of employees) {
    if (employee.tenantId === context.tenantId) {
      employeeNames.set(employee.employeeId, employee.name);
    }
  }
  const minutesByTaskEmployee = new Map<string, Map<string, bigint>>();
  for (const row of participation) {
    const record = requireRecord(row, "participationRow");
    if (record["tenantId"] !== context.tenantId) {
      continue;
    }
    const billingDate = requireTimestamp(
      record["billingDate"],
      "participationRow.billingDate",
    );
    if (!windowContains(billingDate, context.period)) {
      continue;
    }
    const taskId = requireText(record["taskId"], "participationRow.taskId");
    const employeeId = requireText(
      record["employeeId"],
      "participationRow.employeeId",
    );
    const minutes = requireMinutesValue(
      record["minutes"],
      "participationRow.minutes",
    );
    let byEmployee = minutesByTaskEmployee.get(taskId);
    if (byEmployee === undefined) {
      byEmployee = new Map<string, bigint>();
      minutesByTaskEmployee.set(taskId, byEmployee);
    }
    byEmployee.set(employeeId, (byEmployee.get(employeeId) ?? 0n) + minutes);
  }
  const clientMinutesByTask = new Map<string, bigint>();
  for (const row of clientWork) {
    const record = requireRecord(row, "clientWorkRow");
    if (record["tenantId"] !== context.tenantId) {
      continue;
    }
    const billingDate = requireTimestamp(
      record["billingDate"],
      "clientWorkRow.billingDate",
    );
    if (!windowContains(billingDate, context.period)) {
      continue;
    }
    const taskId = requireText(record["taskId"], "clientWorkRow.taskId");
    const minutes = requireMinutesValue(
      record["clientMinutes"],
      "clientWorkRow.clientMinutes",
    );
    clientMinutesByTask.set(
      taskId,
      (clientMinutesByTask.get(taskId) ?? 0n) + minutes,
    );
  }
  for (const task of tasks) {
    if (task.tenantId !== context.tenantId) {
      continue;
    }
    if (task.billingDate === null) {
      continue;
    }
    const billingDate = requireTimestamp(task.billingDate, "task.billingDate");
    if (!windowContains(billingDate, context.period)) {
      continue;
    }
    if (!matchesIdFilter(context.filters.clientIds, task.clientId)) {
      continue;
    }
    if (!matchesIdFilter(context.filters.projectIds, task.projectId)) {
      continue;
    }
    const roleIds = new Set<string>();
    if (task.responsibleId !== null) {
      roleIds.add(task.responsibleId);
    }
    if (task.executorId !== null) {
      roleIds.add(task.executorId);
    }
    if (roleIds.size === 0) {
      bump(builder, "tasksWithoutRole");
      continue;
    }
    const byEmployee =
      minutesByTaskEmployee.get(task.taskId) ?? new Map<string, bigint>();
    const responsibleMinutes =
      task.responsibleId === null
        ? 0n
        : byEmployee.get(task.responsibleId) ?? 0n;
    const executorMinutes =
      task.executorId === null ? 0n : byEmployee.get(task.executorId) ?? 0n;
    const clientHours = minutesToHours(
      clientMinutesByTask.get(task.taskId) ?? 0n,
    );
    const responsibleHours = minutesToHours(responsibleMinutes);
    const executorHours = minutesToHours(executorMinutes);
    const totalHours = minutesToHours(responsibleMinutes + executorMinutes);
    for (const employeeId of [...roleIds].sort(compareText)) {
      if (!matchesIdFilter(context.filters.employeeIds, employeeId)) {
        continue;
      }
      const ownMinutes = byEmployee.get(employeeId) ?? 0n;
      if (ownMinutes === 0n) {
        bump(builder, "roleRowsWithoutEmployeeWork");
      }
      pushRow(
        builder,
        {
          employee: employeeLabel(employeeNames, employeeId),
          task: task.taskId,
          description: task.taskName,
        },
        {
          clientHours,
          executorHours,
          responsibleHours,
          totalHours,
        },
      );
    }
    bump(builder, "taskCount");
  }
  bump(builder, "detailRowCount", builder.rows.length);
  return Object.freeze({
    rows: Object.freeze(builder.rows),
    integrity: Object.freeze({ ...builder.integrity }),
  });
};

/** Evaluator id -> implementation. Only reports marked "ported" appear here. */
export const REPORT_EVALUATORS: Readonly<Record<string, ReportEvaluator>> =
  Object.freeze({
    "timesheet-losses": timesheetLossesEvaluator,
    "client-credit": clientCreditEvaluator,
    "employee-debit": employeeDebitEvaluator,
    "revenue-and-expenses": revenueAndExpensesEvaluator,
    "unpaid-rfcs": unpaidRfcsEvaluator,
    "paid-rfcs-for-closure": paidRfcsForClosureEvaluator,
    "task-payment-status": taskPaymentStatusEvaluator,
    "inactive-rfcs": inactiveRfcsEvaluator,
    "systems-register": systemsRegisterEvaluator,
    "project-report": projectReportEvaluator,
    "billing-task-analysis": billingTaskAnalysisEvaluator,
    "labor-cost-analytics": laborCostAnalyticsEvaluator,
  });

function requireTimesheetStatus(
  value: unknown,
  field: string,
): TimeSheetStatus {
  if (typeof value !== "string") {
    failInvalid(field, "must be a canonical Enum.СтатусыРасчетов value.");
  }
  if (!(TIMESHEET_STATUSES as readonly string[]).includes(value)) {
    failInvalid(field, "must be a canonical Enum.СтатусыРасчетов value.");
  }
  return value as TimeSheetStatus;
}

// ---------------------------------------------------------------------------
// Catalog, query service, export service and saved settings
// ---------------------------------------------------------------------------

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

export interface ReportRegistryStats {
  readonly total: number;
  readonly ported: number;
  readonly deferral: number;
  readonly dumpEntryCount: number;
  readonly withChart: number;
  readonly withGantt: number;
  readonly withPivot: number;
  readonly withCsv: number;
  readonly withOwnEmployeeScope: number;
  /** Ported reports that carry a golden fixture (must equal `ported`). */
  readonly withFixture: number;
}

/** One registry entry as seen by the coverage proof, including its fixture and reason. */
export interface ReportCoverageEntry {
  readonly reportId: string;
  readonly sourceName: string;
  readonly state: "ported" | "structured-deferral";
  readonly evaluator: string | null;
  readonly fixtureId: string | null;
  readonly reason: string | null;
  readonly blockedBy: readonly string[];
}

export interface ReportCoverageReport {
  readonly ok: boolean;
  readonly total: number;
  readonly ported: number;
  readonly deferral: number;
  readonly dumpEntryCount: number;
  readonly missing: readonly string[];
  readonly unknown: readonly string[];
  readonly pathMismatch: readonly string[];
  readonly duplicateIds: readonly string[];
  readonly duplicateSources: readonly string[];
  readonly orderMismatch: boolean;
  readonly unknownEvaluators: readonly string[];
  /** Every registry entry, in dump order, with its state, fixture and reason. */
  readonly entries: readonly ReportCoverageEntry[];
  /** Ported reports without a golden fixture; must be empty. */
  readonly missingFixtures: readonly string[];
  /** Fixtures that do not belong to a ported report; must be empty. */
  readonly orphanFixtures: readonly string[];
  /** Entries whose state cannot be explained (missing evaluator, reason or blockedBy). */
  readonly unexplained: readonly string[];
}

export interface ReportCatalog {
  readonly list: () => readonly ReportDefinition[];
  readonly get: (reportId: string) => ReportDefinition | null;
  readonly listForActor: (actor: ReportingActor) => readonly ReportDefinitionSummary[];
  readonly checkCoverage: (
    entries?: readonly ReportSourceEntry[],
  ) => ReportCoverageReport;
  readonly stats: () => ReportRegistryStats;
}

export interface ReportQueryService {
  readonly execute: (
    actor: ReportingActor,
    request: ReportQueryRequest,
  ) => Promise<ReportQueryResult>;
}

export interface ExportService {
  readonly describe: (
    actor: ReportingActor,
    request: ReportQueryRequest,
  ) => Promise<ReportExportDescriptor>;
}

export interface SavedReportFilter {
  readonly id: string;
  readonly reportId: string;
  readonly name: string;
  readonly period?: ReportPeriod | undefined;
  readonly filters?: ReportFilterSet | undefined;
  readonly groupBy?: readonly string[] | undefined;
  readonly pivot?: ReportPivotRequest | undefined;
  readonly sort?: readonly ReportSortRequest[] | undefined;
}

export interface SavedReportSettingsService {
  readonly validate: (input: unknown) => SavedReportFilter;
  readonly listForReport: (
    saved: readonly SavedReportFilter[],
    reportId: string,
  ) => readonly SavedReportFilter[];
  /** Saved values fill only what the request leaves undefined; request wins. */
  readonly apply: (
    request: ReportQueryRequest,
    saved: SavedReportFilter,
  ) => ReportQueryRequest;
}

export interface ReportingAnalytics {
  readonly catalog: ReportCatalog;
  readonly queries: ReportQueryService;
  readonly exports: ExportService;
  readonly savedSettings: SavedReportSettingsService;
  readonly resolvePeriod: (
    tenantId: string,
    period: ReportPeriod,
  ) => Promise<ReportPeriodResolution>;
}

export interface CreateReportingAnalyticsOptions {
  readonly ports: ReportingPorts;
  readonly clock?: Clock | undefined;
  readonly logger?: DatabaseLogger | undefined;
  readonly businessTimeZone?: string | undefined;
  readonly savedFilters?: readonly SavedReportFilter[] | undefined;
}

function summarize(definition: ReportDefinition): ReportDefinitionSummary {
  return Object.freeze({
    id: definition.id,
    sourceName: definition.sourceName,
    title: definition.title,
    availability: definition.availability.state,
    columnCount: definition.columns.length,
    groupingCount: definition.groupings.length,
    hasTotals: definition.totals.length > 0,
    capabilities: definition.capabilities,
  });
}

function findDefinition(reportId: string): ReportDefinition {
  const definition = REPORT_REGISTRY.find((entry) => entry.id === reportId);
  if (definition === undefined) {
    throw new ReportingError(
      "REPORTINGANALYTICS_UNKNOWN_REPORT",
      "unknown-report",
      `Unknown report definition: ${reportId}`,
      { field: "request.reportId" },
    );
  }
  return definition;
}

function canAuthorize(
  actor: ReportingActor,
  definition: ReportDefinition,
): boolean {
  try {
    authorizeReport(actor, definition);
    return true;
  } catch {
    return false;
  }
}

function createReportCatalog(logger: DatabaseLogger): ReportCatalog {
  const list = (): readonly ReportDefinition[] => REPORT_REGISTRY;
  const get = (reportId: string): ReportDefinition | null =>
    REPORT_REGISTRY.find((entry) => entry.id === reportId) ?? null;
  const listForActor = (
    actor: ReportingActor,
  ): readonly ReportDefinitionSummary[] => {
    const validated = requireActor(actor);
    return Object.freeze(
      REPORT_REGISTRY.filter((definition) =>
        canAuthorize(validated, definition),
      ).map(summarize),
    );
  };
  // START_CONTRACT: checkCoverage
  // INPUTS: The dump enumeration (defaults to the recorded 45-folder evidence).
  // OUTPUTS: A deterministic completeness report (missing/unknown/path/duplicate/order/evaluator findings).
  // ERRORS: Never throws; a non-ok report is data for the caller and the validate-coverage marker records the run.
  // END_CONTRACT: checkCoverage
  // START_BLOCK_VALIDATE_COVERAGE
  const checkCoverage = (
    entries: readonly ReportSourceEntry[] = DUMP_REPORT_SOURCES,
  ): ReportCoverageReport => {
    const dumpNames = entries.map((entry) => entry.sourceName);
    const registryNames = REPORT_REGISTRY.map(
      (definition) => definition.sourceName,
    );
    const dumpSet = new Set(dumpNames);
    const registrySet = new Set(registryNames);
    const missing = [...dumpNames.filter((name) => !registrySet.has(name))].sort(
      compareText,
    );
    const unknown = [
      ...registryNames.filter((name) => !dumpSet.has(name)),
    ].sort(compareText);
    const pathMismatch: string[] = [];
    for (const definition of REPORT_REGISTRY) {
      const entry = entries.find(
        (candidate) => candidate.sourceName === definition.sourceName,
      );
      if (entry !== undefined && entry.sourcePath !== definition.sourcePath) {
        pathMismatch.push(definition.sourceName);
      }
    }
    const seenIds = new Set<string>();
    const duplicateIds: string[] = [];
    for (const definition of REPORT_REGISTRY) {
      if (seenIds.has(definition.id)) {
        duplicateIds.push(definition.id);
      }
      seenIds.add(definition.id);
    }
    const seenSources = new Set<string>();
    const duplicateSources: string[] = [];
    for (const name of registryNames) {
      if (seenSources.has(name)) {
        duplicateSources.push(name);
      }
      seenSources.add(name);
    }
    const fixtureIds = new Set(
      REPORT_GOLDEN_FIXTURES.map((fixture) => fixture.reportId),
    );
    const unknownEvaluators: string[] = [];
    const unexplained: string[] = [];
    const coverageEntries: ReportCoverageEntry[] = [];
    for (const definition of REPORT_REGISTRY) {
      if (definition.availability.state === "ported") {
        const evaluator = definition.availability.evaluator;
        if (REPORT_EVALUATORS[evaluator] === undefined) {
          unknownEvaluators.push(definition.id);
          unexplained.push(definition.id);
        }
        coverageEntries.push(
          Object.freeze({
            reportId: definition.id,
            sourceName: definition.sourceName,
            state: "ported" as const,
            evaluator,
            fixtureId: fixtureIds.has(definition.id) ? definition.id : null,
            reason: null,
            blockedBy: Object.freeze([] as string[]),
          }),
        );
        continue;
      }
      const reason = definition.availability.reason;
      const blockedBy = definition.availability.blockedBy;
      if (reason.trim().length === 0 || blockedBy.length === 0) {
        unexplained.push(definition.id);
      }
      coverageEntries.push(
        Object.freeze({
          reportId: definition.id,
          sourceName: definition.sourceName,
          state: "structured-deferral" as const,
          evaluator: null,
          fixtureId: null,
          reason,
          blockedBy,
        }),
      );
    }
    if (coverageEntries.length !== REPORT_REGISTRY.length) {
      unexplained.push("registry-entry-count");
    }
    const ported = REPORT_REGISTRY.filter(
      (definition) => definition.availability.state === "ported",
    ).length;
    const deferral = REPORT_REGISTRY.length - ported;
    if (ported + deferral !== REPORT_REGISTRY.length) {
      unexplained.push("ported-deferral-sum");
    }
    const missingFixtures = REPORT_REGISTRY.filter(
      (definition) =>
        definition.availability.state === "ported" &&
        !fixtureIds.has(definition.id),
    ).map((definition) => definition.id);
    const orphanFixtures = [...fixtureIds]
      .filter(
        (fixtureId) =>
          !REPORT_REGISTRY.some(
            (definition) =>
              definition.id === fixtureId &&
              definition.availability.state === "ported",
          ),
      )
      .sort(compareText);
    const orderMismatch =
      registryNames.join("\u0000") !== dumpNames.join("\u0000");
    const report: ReportCoverageReport = Object.freeze({
      ok:
        missing.length === 0 &&
        unknown.length === 0 &&
        pathMismatch.length === 0 &&
        duplicateIds.length === 0 &&
        duplicateSources.length === 0 &&
        unknownEvaluators.length === 0 &&
        missingFixtures.length === 0 &&
        orphanFixtures.length === 0 &&
        unexplained.length === 0 &&
        !orderMismatch,
      total: REPORT_REGISTRY.length,
      ported,
      deferral,
      dumpEntryCount: entries.length,
      missing: Object.freeze(missing),
      unknown: Object.freeze(unknown),
      pathMismatch: Object.freeze(pathMismatch),
      duplicateIds: Object.freeze(duplicateIds),
      duplicateSources: Object.freeze(duplicateSources),
      orderMismatch,
      unknownEvaluators: Object.freeze(unknownEvaluators),
      entries: Object.freeze(coverageEntries),
      missingFixtures: Object.freeze(missingFixtures),
      orphanFixtures: Object.freeze(orphanFixtures),
      unexplained: Object.freeze(unexplained),
    });
    logger.info(REPORTING_LOG_MARKERS.validateCoverage);
    return report;
  };
  // END_BLOCK_VALIDATE_COVERAGE
  const stats = (): ReportRegistryStats => {
    const ported = REPORT_REGISTRY.filter(
      (definition) => definition.availability.state === "ported",
    ).length;
    const fixtureIds = new Set(
      REPORT_GOLDEN_FIXTURES.map((fixture) => fixture.reportId),
    );
    return Object.freeze({
      total: REPORT_REGISTRY.length,
      ported,
      deferral: REPORT_REGISTRY.length - ported,
      dumpEntryCount: DUMP_REPORT_SOURCES.length,
      withChart: REPORT_REGISTRY.filter((d) => d.capabilities.chart).length,
      withGantt: REPORT_REGISTRY.filter((d) => d.capabilities.gantt).length,
      withPivot: REPORT_REGISTRY.filter((d) => d.capabilities.pivot).length,
      withCsv: REPORT_REGISTRY.filter((d) => d.capabilities.csv).length,
      withOwnEmployeeScope: REPORT_REGISTRY.filter(
        (d) => d.rolePolicy.ownEmployeeScope,
      ).length,
      withFixture: REPORT_REGISTRY.filter(
        (d) =>
          d.availability.state === "ported" &&
          fixtureIds.has(d.id),
      ).length,
    });
  };
  return Object.freeze({ list, get, listForActor, checkCoverage, stats });
}

function requireRequest(value: unknown): ReportQueryRequest {
  const record = requireRecord(value, "request");
  const reportId = requireText(record["reportId"], "request.reportId");
  const periodRaw = record["period"];
  let period: ReportPeriod | undefined;
  if (periodRaw !== undefined && periodRaw !== null) {
    const periodRecord = requireRecord(periodRaw, "request.period");
    const from = requireBusinessDate(periodRecord["from"], "request.period.from");
    const to = requireBusinessDate(periodRecord["to"], "request.period.to");
    if (from > to) {
      failInvalid("request.period", "must have from <= to.");
    }
    if (businessDateSpan(from, to) > REPORTING_MAX_PERIOD_DAYS) {
      failInvalid(
        "request.period",
        `must span at most ${REPORTING_MAX_PERIOD_DAYS} days.`,
      );
    }
    period = Object.freeze({ from, to });
  }
  const filtersRaw = record["filters"];
  let filters: ReportFilterSet | undefined;
  if (filtersRaw !== undefined && filtersRaw !== null) {
    filters = requireFilters(filtersRaw, "request.filters");
  }
  const groupByRaw = record["groupBy"];
  let groupBy: readonly string[] | undefined;
  if (groupByRaw !== undefined && groupByRaw !== null) {
    groupBy = requireIdList(groupByRaw, "request.groupBy");
  }
  const pivotRaw = record["pivot"];
  let pivot: ReportPivotRequest | undefined;
  if (pivotRaw !== undefined && pivotRaw !== null) {
    const pivotRecord = requireRecord(pivotRaw, "request.pivot");
    pivot = Object.freeze({
      columnField: requireText(
        pivotRecord["columnField"],
        "request.pivot.columnField",
      ),
      valueField: requireText(
        pivotRecord["valueField"],
        "request.pivot.valueField",
      ),
    });
  }
  const sortRaw = record["sort"];
  let sort: readonly ReportSortRequest[] | undefined;
  if (sortRaw !== undefined && sortRaw !== null) {
    if (!Array.isArray(sortRaw)) {
      failInvalid("request.sort", "must be an array.");
    }
    sort = Object.freeze(
      sortRaw.map((entry, index) => {
        const item = requireRecord(entry, `request.sort[${index}]`);
        const direction = item["direction"];
        if (direction !== "asc" && direction !== "desc") {
          failInvalid(`request.sort[${index}].direction`, 'must be "asc" or "desc".');
        }
        return Object.freeze({
          columnId: requireText(
            item["columnId"],
            `request.sort[${index}].columnId`,
          ),
          direction,
        });
      }),
    );
  }
  const limitRaw = record["limit"];
  let limit: number | undefined;
  if (limitRaw !== undefined && limitRaw !== null) {
    if (
      typeof limitRaw !== "number" ||
      !Number.isInteger(limitRaw) ||
      limitRaw < 1 ||
      limitRaw > REPORTING_MAX_LIMIT
    ) {
      failInvalid("request.limit", `must be an integer between 1 and ${REPORTING_MAX_LIMIT}.`);
    }
    limit = limitRaw;
  }
  const offsetRaw = record["offset"];
  let offset: number | undefined;
  if (offsetRaw !== undefined && offsetRaw !== null) {
    if (
      typeof offsetRaw !== "number" ||
      !Number.isInteger(offsetRaw) ||
      offsetRaw < 0
    ) {
      failInvalid("request.offset", "must be a non-negative integer.");
    }
    offset = offsetRaw;
  }
  const exportRaw = record["export"];
  let exportFormat: "csv" | undefined;
  if (exportRaw !== undefined && exportRaw !== null) {
    if (exportRaw !== "csv") {
      throw new ReportingError(
        "REPORTINGANALYTICS_EXPORT_UNSUPPORTED",
        "export-unsupported",
        'Only the "csv" export format is supported.',
        { field: "request.export" },
      );
    }
    exportFormat = "csv";
  }
  const savedFilterId = requireOptionalText(
    record["savedFilterId"],
    "request.savedFilterId",
  );
  return Object.freeze({
    reportId,
    period,
    filters,
    groupBy,
    pivot,
    sort,
    limit,
    offset,
    savedFilterId: savedFilterId ?? undefined,
    export: exportFormat,
  });
}

function requireFilters(value: unknown, field: string): ReportFilterSet {
  const record = requireRecord(value, field);
  const read = (name: string): readonly string[] | undefined => {
    const raw = record[name];
    if (raw === undefined || raw === null) {
      return undefined;
    }
    return requireIdList(raw, `${field}.${name}`);
  };
  return Object.freeze({
    clientIds: read("clientIds"),
    projectIds: read("projectIds"),
    employeeIds: read("employeeIds"),
    statuses: read("statuses"),
    rfcIds: read("rfcIds"),
  });
}

function assertGrouping(
  definition: ReportDefinition,
  groupBy: readonly string[],
): void {
  if (groupBy.length === 0) {
    return;
  }
  const dimensionIds = new Set(
    definition.columns
      .filter(
        (column) =>
          column.type !== "decimal" && column.type !== "integer",
      )
      .map((column) => column.id),
  );
  for (const field of groupBy) {
    if (!dimensionIds.has(field)) {
      failInvalid(
        "request.groupBy",
        `must name a dimension column of ${definition.id}: ${field}`,
      );
    }
  }
}

function assertSort(
  definition: ReportDefinition,
  sort: readonly ReportSortRequest[],
  columns: readonly ReportResolvedColumn[],
): void {
  const known = new Set(columns.map((column) => column.id));
  for (const item of sort) {
    if (!known.has(item.columnId)) {
      failInvalid(
        "request.sort",
        `must name an output column of ${definition.id}: ${item.columnId}`,
      );
    }
  }
}

function detailAccumulators(
  rows: readonly ReportEvaluatorRow[],
): readonly GroupAccumulator[] {
  return rows.map((row) =>
    Object.freeze({
      key: Object.freeze([] as string[]),
      dimensions: { ...row.dimensions },
      measures: new Map(Object.entries(row.measures)),
      counts: new Map(Object.entries(row.counts)),
      rowCount: 1,
    }),
  );
}

function compareRowKeys(
  left: readonly string[],
  right: readonly string[],
): number {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const compared = compareText(left[index] ?? "", right[index] ?? "");
    if (compared !== 0) {
      return compared;
    }
  }
  return 0;
}

function paginate(
  rows: readonly ReportRow[],
  offset: number,
  limit: number,
): readonly ReportRow[] {
  return Object.freeze(rows.slice(offset, offset + limit));
}

function buildExportDescriptor(
  definition: ReportDefinition,
  columns: readonly ReportResolvedColumn[],
  rows: readonly ReportRow[],
  totals: Readonly<Record<string, string>>,
  period: ReportPeriodResolution,
  generatedAt: UtcTimestamp,
): ReportExportDescriptor {
  const exportColumns: ReportExportColumn[] = columns.map((column) =>
    Object.freeze({
      id: column.id,
      title: column.title,
      type: column.type,
      decimals: column.decimals,
      alignment: column.alignment,
    }),
  );
  return Object.freeze({
    format: "csv" as const,
    reportId: definition.id,
    fileName: `${definition.id}-${period.fromDate}-${period.toDate}.csv`,
    delimiter: "," as const,
    decimalSeparator: "." as const,
    lineEnding: "\r\n" as const,
    encoding: "utf-8" as const,
    bom: true as const,
    header: Object.freeze(columns.map((column) => column.title)),
    columns: Object.freeze(exportColumns),
    rowCount: rows.length,
    includeTotalsRow: definition.totals.length > 0,
    totalsRow:
      definition.totals.length === 0
        ? null
        : Object.freeze(
            columns.map((column) =>
              column.total === "none" ? "" : totals[column.id] ?? "",
            ),
          ),
    generatedAt,
  });
}

// ---------------------------------------------------------------------------
// Composition root
// ---------------------------------------------------------------------------

// START_CONTRACT: createReportingAnalytics
// INPUTS: The seven read-only ports plus optional clock, logger, business timezone and saved filters.
// OUTPUTS: Catalog, query service, export service, saved-settings service and period resolver.
// ERRORS: REPORTINGANALYTICS_INVALID_INPUT for a missing port or malformed option.
// END_CONTRACT: createReportingAnalytics
export function createReportingAnalytics(
  options: CreateReportingAnalyticsOptions,
): ReportingAnalytics {
  const record = requireRecord(options, "options");
  const ports = record["ports"];
  if (ports === undefined || ports === null) {
    failInvalid("options.ports", "must provide the seven reporting ports.");
  }
  const resolvedPorts = ports as ReportingPorts;
  const clock = (record["clock"] as Clock | undefined) ?? SYSTEM_CLOCK;
  const logger = (record["logger"] as DatabaseLogger | undefined) ?? NOOP_LOGGER;
  const businessTimeZone =
    (record["businessTimeZone"] as string | undefined) ??
    REPORTING_DEFAULT_BUSINESS_TIME_ZONE;
  const formatter = createZoneFormatter(businessTimeZone);
  const savedFilters = (record["savedFilters"] as
    | readonly SavedReportFilter[]
    | undefined) ?? [];
  const catalog = createReportCatalog(logger);

  const now = (): UtcTimestamp => toUtcTimestamp(clock.now());

  // START_CONTRACT: resolvePeriod
  // INPUTS: Tenant id and an inclusive date-only business period.
  // OUTPUTS: Calendar-validated counts plus exact business-timezone UTC boundaries.
  // ERRORS: REPORTINGANALYTICS_INVALID_INPUT for malformed dates, an over-long span or an
  //         incomplete/non-canonical production calendar (a missing day is never guessed).
  // END_CONTRACT: resolvePeriod
  // START_BLOCK_RESOLVE_PERIOD
  const resolvePeriod = async (
    tenantId: string,
    period: ReportPeriod,
  ): Promise<ReportPeriodResolution> => {
    const from = requireBusinessDate(period.from, "period.from");
    const to = requireBusinessDate(period.to, "period.to");
    if (from > to) {
      failInvalid("period", "must have from <= to.");
    }
    const span = businessDateSpan(from, to);
    if (span > REPORTING_MAX_PERIOD_DAYS) {
      failInvalid(
        "period",
        `must span at most ${REPORTING_MAX_PERIOD_DAYS} days.`,
      );
    }
    const rawDays = await resolvedPorts.calendar.resolveRange({
      tenantId,
      from,
      to,
    });
    const days = requireRowList<ReportCalendarDay>(
      rawDays,
      "calendar.resolveRange",
    );
    const byDate = new Map<string, ReportCalendarDay>();
    for (const day of days) {
      const dayRecord = requireRecord(day, "calendarDay");
      const date = requireBusinessDate(dayRecord["date"], "calendarDay.date");
      const dayType = dayRecord["dayType"];
      if (
        typeof dayType !== "string" ||
        !(PRODUCTION_DAY_TYPES as readonly string[]).includes(dayType)
      ) {
        failInvalid(
          "calendarDay.dayType",
          "must be a canonical production-calendar day type.",
        );
      }
      if (byDate.has(date)) {
        failInvalid("calendarDay.date", `is duplicated: ${date}`);
      }
      byDate.set(
        date,
        Object.freeze({
          date,
          dayType: dayType as ProductionDayType,
          workingDay: requireBoolean(dayRecord["workingDay"], "calendarDay.workingDay"),
          shortened: requireBoolean(dayRecord["shortened"], "calendarDay.shortened"),
          nonWorking: requireBoolean(dayRecord["nonWorking"], "calendarDay.nonWorking"),
        }),
      );
    }
    if (byDate.size !== span) {
      failInvalid(
        "calendar.resolveRange",
        `must return exactly ${span} calendar days for ${from}..${to}.`,
      );
    }
    let working = 0;
    let shortened = 0;
    let nonWorking = 0;
    for (const day of byDate.values()) {
      if (day.workingDay) {
        working += 1;
      }
      if (day.shortened) {
        shortened += 1;
      }
      if (day.nonWorking) {
        nonWorking += 1;
      }
    }
    logger.info(REPORTING_LOG_MARKERS.resolvePeriod);
    return Object.freeze({
      fromDate: from,
      toDate: to,
      from: businessDateStartUtc(from, formatter),
      toExclusive: businessDateStartUtc(nextBusinessDate(to), formatter),
      businessTimeZone,
      calendarDayCount: span,
      workingDayCount: working,
      shortenedDayCount: shortened,
      nonWorkingDayCount: nonWorking,
    });
  };
  // END_BLOCK_RESOLVE_PERIOD

  // START_CONTRACT: executeReport
  // INPUTS: A validated actor and a report query request.
  // OUTPUTS: A ported grouped/pivoted exact-decimal result, or the typed structured deferral.
  // ERRORS: The REPORTINGANALYTICS_* family: unknown report, policy violation, invalid input,
  //         unsupported export or query failure. No denial is ever a hidden-but-callable path.
  // END_CONTRACT: executeReport
  // START_BLOCK_EXECUTE_REPORT
  const execute: ReportQueryService["execute"] = async (
    actorInput,
    requestInput,
  ) => {
    const actor = requireActor(actorInput);
    const request = requireRequest(requestInput);
    const definition = findDefinition(request.reportId);
    const authorization = authorizeReport(actor, definition);
    logger.info(REPORTING_LOG_MARKERS.authorizeReport);

    let effective = request;
    if (request.savedFilterId !== undefined) {
      const saved = savedFilters.find(
        (entry) => entry.id === request.savedFilterId,
      );
      if (saved === undefined) {
        failInvalid(
          "request.savedFilterId",
          `does not match a saved filter: ${request.savedFilterId}`,
        );
      }
      if (saved.reportId !== request.reportId) {
        failInvalid(
          "request.savedFilterId",
          `belongs to another report: ${saved.reportId}`,
        );
      }
      effective = savedSettings.apply(request, saved);
    }

    if (definition.availability.state === "structured-deferral") {
      logger.info(REPORTING_LOG_MARKERS.deferredReport);
      return Object.freeze({
        status: "structured-deferral" as const,
        availability: "structured-deferral" as const,
        reportId: definition.id,
        title: definition.title,
        sourcePath: definition.sourcePath,
        purpose: definition.purpose,
        reason: definition.availability.reason,
        blockedBy: definition.availability.blockedBy,
        columns: Object.freeze(definition.columns.map(resolveColumn)),
        parameters: definition.parameters,
        totals: definition.totals,
        rolePolicy: definition.rolePolicy,
        generatedAt: now(),
      });
    }

    const evaluator = REPORT_EVALUATORS[definition.availability.evaluator];
    if (evaluator === undefined) {
      throw new ReportingError(
        "REPORTINGANALYTICS_QUERY_FAILED",
        "query-failed",
        `No evaluator is registered for ${definition.id}.`,
        { field: "definition.availability.evaluator" },
      );
    }

    const periodInput = effective.period;
    if (periodInput === undefined) {
      failInvalid(
        "request.period",
        `is required for ${definition.id}; the dump's disabled period parameter means "all data", which is not a valid reporting window.`,
      );
    }
    const period = await resolvePeriod(actor.employerId, periodInput);
    const groupBy = effective.groupBy ?? definition.groupings;
    assertGrouping(definition, groupBy);
    const filters = effective.filters ?? Object.freeze({});
    logger.info(REPORTING_LOG_MARKERS.executeReport);
    const output = await evaluator({
      actor,
      tenantId: actor.employerId,
      definition,
      period,
      filters,
      ownEmployeeScope: authorization.ownEmployeeScope,
      ports: resolvedPorts,
      clock,
      formatter,
    });

    // START_BLOCK_AGGREGATE_GROUPS
    const columns = definition.columns;
    const accumulators =
      groupBy.length === 0
        ? detailAccumulators(output.rows)
        : aggregateEvaluatorRows(output.rows, groupBy);

    let resolvedColumns: readonly ReportResolvedColumn[] = Object.freeze(
      columns.map(resolveColumn),
    );
    let rows: readonly ReportRow[];
    let totals: Readonly<Record<string, string>>;

    if (effective.pivot !== undefined) {
      if (groupBy.length === 0) {
        failInvalid(
          "request.pivot",
          "requires a non-empty grouping so pivot rows are identified.",
        );
      }
      const pivoted = pivotEvaluatorRows(
        output.rows,
        groupBy,
        columns,
        effective.pivot,
      );
      resolvedColumns = pivoted.columns;
      rows = pivoted.rows;
      totals = pivoted.totals;
    } else {
      const sortedGroups = sortAccumulators(
        accumulators,
        groupBy,
        "asc",
        (group, field) => {
          const value = group.dimensions[field];
          return value === undefined || value === null ? "" : value;
        },
      );
      const builtRows = sortedGroups.map((group) => {
        const values: Record<string, ReportCellValue> = {};
        for (const column of columns) {
          values[column.id] = accumulatorCell(group, column);
        }
        return Object.freeze({
          key: accumulatorKey(group, columns),
          values: Object.freeze(values),
        });
      });
      builtRows.sort((left, right) => compareRowKeys(left.key, right.key));
      rows = Object.freeze(builtRows);
      totals = computeTotals(columns, output.rows, definition);
    }

    const sortSpec =
      effective.sort !== undefined && effective.sort.length > 0
        ? effective.sort
        : definition.defaultSort;
    if (sortSpec.length > 0) {
      assertSort(definition, sortSpec, resolvedColumns);
      const ordered = [...rows];
      ordered.sort((left, right) => {
        for (const item of sortSpec) {
          const compared = compareText(
            left.values[item.columnId] ?? "",
            right.values[item.columnId] ?? "",
          );
          if (compared !== 0) {
            return item.direction === "asc" ? compared : -compared;
          }
        }
        return compareRowKeys(left.key, right.key);
      });
      rows = Object.freeze(ordered);
    }

    // END_BLOCK_AGGREGATE_GROUPS
    const limit = effective.limit ?? REPORTING_DEFAULT_LIMIT;
    const offset = effective.offset ?? 0;
    const totalRows = rows.length;
    const pageRows = paginate(rows, offset, limit);
    const generatedAt = now();
    logger.info(REPORTING_LOG_MARKERS.aggregateGroups);

    let exportDescriptor: ReportExportDescriptor | null = null;
    if (effective.export === "csv") {
      // START_BLOCK_DESCRIBE_EXPORT
      exportDescriptor = buildExportDescriptor(
        definition,
        resolvedColumns,
        rows,
        totals,
        period,
        generatedAt,
      );
      logger.info(REPORTING_LOG_MARKERS.describeExport);
      // END_BLOCK_DESCRIBE_EXPORT
    }

    return Object.freeze({
      status: totalRows === 0 ? ("no-data" as const) : ("ok" as const),
      availability: "ported" as const,
      reportId: definition.id,
      title: definition.title,
      sourcePath: definition.sourcePath,
      period,
      columns: resolvedColumns,
      groupings: Object.freeze([...groupBy]),
      pivot: effective.pivot ?? null,
      rows: pageRows,
      totals,
      page: Object.freeze({
        offset,
        limit,
        totalRows,
        hasMore: offset + pageRows.length < totalRows,
      }),
      integrity: output.integrity,
      exportDescriptor,
      generatedAt,
    });
  };

  // END_BLOCK_EXECUTE_REPORT
  const queries: ReportQueryService = Object.freeze({ execute });

  const exports: ExportService = Object.freeze({
    describe: async (actor: ReportingActor, request: ReportQueryRequest) => {
      const result = await execute(actor, { ...request, export: "csv" });
      if (result.availability === "structured-deferral") {
        throw new ReportingError(
          "REPORTINGANALYTICS_EXPORT_UNSUPPORTED",
          "export-unsupported",
          `Report ${result.reportId} is not ported and cannot be exported.`,
          { field: "request.reportId" },
        );
      }
      if (result.exportDescriptor === null) {
        throw new ReportingError(
          "REPORTINGANALYTICS_EXPORT_UNSUPPORTED",
          "export-unsupported",
          `Report ${result.reportId} has no export descriptor.`,
          { field: "request.reportId" },
        );
      }
      return result.exportDescriptor;
    },
  });

  const savedSettings: SavedReportSettingsService = Object.freeze({
    validate: (input: unknown): SavedReportFilter => {
      const savedRecord = requireRecord(input, "savedFilter");
      const savedReportId = requireText(
        savedRecord["reportId"],
        "savedFilter.reportId",
      );
      findDefinition(savedReportId);
      const periodRaw = savedRecord["period"];
      let savedPeriod: ReportPeriod | undefined;
      if (periodRaw !== undefined && periodRaw !== null) {
        const periodRecord = requireRecord(periodRaw, "savedFilter.period");
        savedPeriod = Object.freeze({
          from: requireBusinessDate(
            periodRecord["from"],
            "savedFilter.period.from",
          ),
          to: requireBusinessDate(periodRecord["to"], "savedFilter.period.to"),
        });
      }
      const filtersRaw = savedRecord["filters"];
      const savedFilterSet =
        filtersRaw === undefined || filtersRaw === null
          ? undefined
          : requireFilters(filtersRaw, "savedFilter.filters");
      const groupByRaw = savedRecord["groupBy"];
      const savedGroupBy =
        groupByRaw === undefined || groupByRaw === null
          ? undefined
          : requireIdList(groupByRaw, "savedFilter.groupBy");
      const pivotRaw = savedRecord["pivot"];
      const savedPivot =
        pivotRaw === undefined || pivotRaw === null
          ? undefined
          : (() => {
              const pivotRecord = requireRecord(pivotRaw, "savedFilter.pivot");
              return Object.freeze({
                columnField: requireText(
                  pivotRecord["columnField"],
                  "savedFilter.pivot.columnField",
                ),
                valueField: requireText(
                  pivotRecord["valueField"],
                  "savedFilter.pivot.valueField",
                ),
              });
            })();
      const sortRaw = savedRecord["sort"];
      let savedSort: readonly ReportSortRequest[] | undefined;
      if (sortRaw !== undefined && sortRaw !== null) {
        if (!Array.isArray(sortRaw)) {
          failInvalid("savedFilter.sort", "must be an array.");
        }
        savedSort = Object.freeze(
          sortRaw.map((entry, index) => {
            const item = requireRecord(entry, `savedFilter.sort[${index}]`);
            const direction = item["direction"];
            if (direction !== "asc" && direction !== "desc") {
              failInvalid(
                `savedFilter.sort[${index}].direction`,
                'must be "asc" or "desc".',
              );
            }
            return Object.freeze({
              columnId: requireText(
                item["columnId"],
                `savedFilter.sort[${index}].columnId`,
              ),
              direction,
            });
          }),
        );
      }
      return Object.freeze({
        id: requireText(savedRecord["id"], "savedFilter.id"),
        reportId: savedReportId,
        name: requireText(savedRecord["name"], "savedFilter.name"),
        period: savedPeriod,
        filters: savedFilterSet,
        groupBy: savedGroupBy,
        pivot: savedPivot,
        sort: savedSort,
      });
    },
    listForReport: (
      saved: readonly SavedReportFilter[],
      reportId: string,
    ) =>
      Object.freeze(
        saved.filter((entry: SavedReportFilter) => entry.reportId === reportId),
      ),
    apply: (request: ReportQueryRequest, saved: SavedReportFilter) => {
      if (saved.reportId !== request.reportId) {
        failInvalid("savedFilter.reportId", "must match the requested report.");
      }
      return Object.freeze({
        reportId: request.reportId,
        period: request.period ?? saved.period,
        filters: request.filters ?? saved.filters,
        groupBy: request.groupBy ?? saved.groupBy,
        pivot: request.pivot ?? saved.pivot,
        sort: request.sort ?? saved.sort,
        limit: request.limit,
        offset: request.offset,
        savedFilterId: request.savedFilterId,
        export: request.export,
      });
    },
  });

  return Object.freeze({
    catalog,
    queries,
    exports,
    savedSettings,
    resolvePeriod,
  });
}

const NOOP_LOGGER: DatabaseLogger = Object.freeze({
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
});

// ---------------------------------------------------------------------------
// Deterministic in-memory ports (test/golden-fixture adapters, no IO)
// ---------------------------------------------------------------------------

export interface InMemoryReportingSeed {
  readonly ledger?: readonly ReportLedgerRow[] | undefined;
  readonly revenue?: readonly ReportRevenueRow[] | undefined;
  readonly clientWork?: readonly ReportClientWorkRow[] | undefined;
  readonly payment?: readonly ReportPaymentRow[] | undefined;
  readonly participation?: readonly ReportParticipationRow[] | undefined;
  readonly cost?: readonly ReportCostRow[] | undefined;
  readonly employeeEarnings?: readonly ReportEmployeeEarningRow[] | undefined;
  readonly tasks?: readonly ReportTaskRow[] | undefined;
  readonly rfcs?: readonly ReportRfcRow[] | undefined;
  readonly projects?: readonly ReportProjectRow[] | undefined;
  readonly systems?: readonly ReportSystemRow[] | undefined;
  readonly employees?: readonly ReportEmployeeRow[] | undefined;
  readonly calendar?: readonly ReportCalendarDay[] | undefined;
  /** Effective client hour rate per client id (the adapter is date-agnostic). */
  readonly clientRates?: Readonly<Record<string, Decimal>> | undefined;
}

function withinWindow(
  instant: UtcTimestamp | null,
  query: ReportingWindowQuery,
): boolean {
  if (instant === null) {
    return false;
  }
  return instant >= query.from && instant < query.toExclusive;
}

export function createInMemoryReportingPorts(
  seed: InMemoryReportingSeed,
): ReportingPorts {
  const ledgerRows = seed.ledger ?? [];
  const revenueRows = seed.revenue ?? [];
  const clientWorkRows = seed.clientWork ?? [];
  const paymentRows = seed.payment ?? [];
  const participationRows = seed.participation ?? [];
  const costRows = seed.cost ?? [];
  const earningRows = seed.employeeEarnings ?? [];
  const taskRows = seed.tasks ?? [];
  const rfcRows = seed.rfcs ?? [];
  const projectRows = seed.projects ?? [];
  const systemRows = seed.systems ?? [];
  const employeeRows = seed.employees ?? [];
  const calendarRows = seed.calendar ?? [];
  const clientRates = seed.clientRates ?? {};

  const ledger: ReportingLedgerPort = Object.freeze({
    listTurnovers: async (query: ReportLedgerQuery) =>
      Object.freeze(
        ledgerRows.filter(
          (row) =>
            row.tenantId === query.tenantId &&
            row.register === query.register &&
            query.resources.includes(row.resource) &&
            withinWindow(row.periodEnd, query),
        ),
      ),
  });
  const finance: ReportingFinancePort = Object.freeze({
    listRevenueRows: async (query: ReportingWindowQuery) =>
      Object.freeze(
        revenueRows.filter(
          (row) =>
            row.tenantId === query.tenantId &&
            withinWindow(row.billingDate, query),
        ),
      ),
    resolveClientHourRate: async (query: ReportingRateQuery) =>
      clientRates[query.clientId] ?? null,
  });
  const billing: ReportingBillingPort = Object.freeze({
    listClientWorkRows: async (query: ReportingWindowQuery) =>
      Object.freeze(
        clientWorkRows.filter(
          (row) =>
            row.tenantId === query.tenantId &&
            withinWindow(row.billingDate, query),
        ),
      ),
    listPaymentRows: async (query: ReportingWindowQuery) =>
      Object.freeze(
        paymentRows.filter(
          (row) =>
            row.tenantId === query.tenantId &&
            withinWindow(row.rfcCreatedAt ?? row.billingDate, query),
        ),
      ),
    listParticipationRows: async (query: ReportingWindowQuery) =>
      Object.freeze(
        participationRows.filter(
          (row) =>
            row.tenantId === query.tenantId &&
            withinWindow(row.billingDate, query),
        ),
      ),
  });
  const payroll: ReportingPayrollPort = Object.freeze({
    listCostRows: async (query: ReportingWindowQuery) =>
      Object.freeze(
        costRows.filter(
          (row) =>
            row.tenantId === query.tenantId &&
            withinWindow(row.periodEnd, query),
        ),
      ),
    listEmployeeEarningRows: async (query: ReportingWindowQuery) =>
      Object.freeze(
        earningRows.filter(
          (row) =>
            row.tenantId === query.tenantId &&
            withinWindow(row.billingDate, query),
        ),
      ),
  });
  const tasks: ReportingTaskPort = Object.freeze({
    listTasks: async (query: ReportingWindowQuery) =>
      Object.freeze(taskRows.filter((row) => row.tenantId === query.tenantId)),
    listRfcs: async (query: ReportingWindowQuery) =>
      Object.freeze(rfcRows.filter((row) => row.tenantId === query.tenantId)),
    listProjects: async (query: ReportingWindowQuery) =>
      Object.freeze(
        projectRows.filter((row) => row.tenantId === query.tenantId),
      ),
    listSystems: async (query: ReportingWindowQuery) =>
      Object.freeze(
        systemRows.filter((row) => row.tenantId === query.tenantId),
      ),
  });
  const workforce: ReportingWorkforcePort = Object.freeze({
    listEmployees: async (query: Readonly<{ readonly tenantId: string }>) =>
      Object.freeze(
        employeeRows.filter((row) => row.tenantId === query.tenantId),
      ),
  });
  const calendar: ReportingCalendarPort = Object.freeze({
    resolveRange: async (query: Readonly<{
      readonly tenantId: string;
      readonly from: string;
      readonly to: string;
    }>) =>
      Object.freeze(
        calendarRows.filter((row) => row.date >= query.from && row.date <= query.to),
      ),
  });
  return Object.freeze({
    ledger,
    billing,
    payroll,
    finance,
    tasks,
    workforce,
    calendar,
  });
}

// ---------------------------------------------------------------------------
// Golden fixtures and harness
// ---------------------------------------------------------------------------

export function buildReportingTestCalendar(
  from: string,
  to: string,
  overrides: Readonly<
    Record<string, "holiday" | "shortened" | "non-working">
  > = {},
): readonly ReportCalendarDay[] {
  const days: ReportCalendarDay[] = [];
  let cursor = from;
  while (cursor <= to) {
    const override = overrides[cursor];
    const nonWorking = override === "holiday" || override === "non-working";
    const shortened = override === "shortened";
    days.push(
      Object.freeze({
        date: cursor,
        dayType: (nonWorking
          ? "Праздник"
          : shortened
            ? "Предпраздничный"
            : "Рабочий") as ProductionDayType,
        workingDay: !nonWorking,
        shortened,
        nonWorking,
      }),
    );
    cursor = nextBusinessDate(cursor);
  }
  return Object.freeze(days);
}

export interface ReportGoldenExpectation {
  readonly status: "ok" | "no-data";
  readonly rowCount: number;
  readonly totals: Readonly<Record<string, string>>;
  readonly integrity?: Readonly<Record<string, number>> | undefined;
  readonly rows?: readonly Readonly<Record<string, string | null>>[] | undefined;
}

export interface ReportGoldenFixture {
  readonly reportId: string;
  /** How the expected values were produced; never a captured infobase export. */
  readonly provenance: string;
  readonly sourcePath: string;
  readonly period: ReportPeriod;
  readonly filters?: ReportFilterSet | undefined;
  readonly actor?: ReportingActor | undefined;
  readonly seed: InMemoryReportingSeed;
  readonly expected: ReportGoldenExpectation;
}

const FIXTURE_TENANT = "tenant-sup";
function utc(value: string): UtcTimestamp {
  return toUtcTimestamp(value);
}

function decimal(value: string): Decimal {
  return parseDecimal(value);
}

const HAND_COMPUTED =
  "Hand-computed from the confirmed DCS formula on the explicit input rows below; the dump contains configuration metadata only, so no 1C infobase export exists to capture. The arithmetic is stated in the fixture provenance.";

export const REPORT_GOLDEN_FIXTURES: readonly ReportGoldenFixture[] =
  Object.freeze([
    Object.freeze({
      reportId: "timesheet-losses",
      provenance: `${HAND_COMPUTED} Выставлено 1200.00+300.50+0.00 = 1500.50; Заработано 1000.00+250.25+400.00 = 1650.25; Разница = -149.75.`,
      sourcePath: dcsPath("ПотериПоЛУВР"),
      period: Object.freeze({ from: "2024-03-01", to: "2024-03-31" }),
      seed: Object.freeze({
        ledger: Object.freeze([
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            register: REPORTING_LOSS_LEDGER_REGISTER,
            resource: "Выставлено",
            clientId: "C1",
            clientName: "Клиент А",
            projectId: "P1",
            projectName: "Проект 1",
            periodEnd: utc("2024-03-10T00:00:00.000Z"),
            amount: decimal("1200.00"),
          }),
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            register: REPORTING_LOSS_LEDGER_REGISTER,
            resource: "Заработано",
            clientId: "C1",
            clientName: "Клиент А",
            projectId: "P1",
            projectName: "Проект 1",
            periodEnd: utc("2024-03-10T00:00:00.000Z"),
            amount: decimal("1000.00"),
          }),
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            register: REPORTING_LOSS_LEDGER_REGISTER,
            resource: "Выставлено",
            clientId: "C1",
            clientName: "Клиент А",
            projectId: "P2",
            projectName: "Проект 2",
            periodEnd: utc("2024-03-20T00:00:00.000Z"),
            amount: decimal("300.50"),
          }),
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            register: REPORTING_LOSS_LEDGER_REGISTER,
            resource: "Заработано",
            clientId: "C1",
            clientName: "Клиент А",
            projectId: "P2",
            projectName: "Проект 2",
            periodEnd: utc("2024-03-20T00:00:00.000Z"),
            amount: decimal("250.25"),
          }),
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            register: REPORTING_LOSS_LEDGER_REGISTER,
            resource: "Выставлено",
            clientId: "C2",
            clientName: "Клиент Б",
            projectId: "P1",
            projectName: "Проект 1",
            periodEnd: utc("2024-03-31T00:00:00.000Z"),
            amount: decimal("0.00"),
          }),
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            register: REPORTING_LOSS_LEDGER_REGISTER,
            resource: "Заработано",
            clientId: "C2",
            clientName: "Клиент Б",
            projectId: "P1",
            projectName: "Проект 1",
            periodEnd: utc("2024-03-31T00:00:00.000Z"),
            amount: decimal("400.00"),
          }),
        ]),
      }),
      expected: Object.freeze({
        status: "ok",
        rowCount: 3,
        totals: Object.freeze({
          billed: "1500.50",
          earned: "1650.25",
          difference: "-149.75",
        }),
        rows: Object.freeze([
          Object.freeze({
            client: "Клиент А",
            project: "Проект 1",
            billed: "1200.00",
            earned: "1000.00",
            difference: "200.00",
          }),
          Object.freeze({
            client: "Клиент А",
            project: "Проект 2",
            billed: "300.50",
            earned: "250.25",
            difference: "50.25",
          }),
          Object.freeze({
            client: "Клиент Б",
            project: "Проект 1",
            billed: "0.00",
            earned: "400.00",
            difference: "-400.00",
          }),
        ]),
      }),
    }),
    Object.freeze({
      reportId: "client-credit",
      provenance: `${HAND_COMPUTED} 90 min at 1000.00/h = 1500.00 unbilled; 120 min at 1000.00/h = 2000.00 billed-unpaid; the paid LUVr contributes 0 to both columns; the client without a dated rate contributes 0 and is counted as unrated.`,
      sourcePath: dcsPath("КредитПоКлиентам"),
      period: Object.freeze({ from: "2024-03-01", to: "2024-03-31" }),
      seed: Object.freeze({
        clientRates: Object.freeze({ C1: decimal("1000.00") }),
        clientWork: Object.freeze([
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            billingDate: utc("2024-03-05T00:00:00.000Z"),
            taskId: "T1",
            clientId: "C1",
            clientName: "Клиент А",
            projectId: "P1",
            projectName: "Проект 1",
            clientMinutes: 90n,
            billedClientMinutes: 0n,
            hasTimesheet: false,
            timesheetStatus: null,
            paidAmount: decimal("0.00"),
          }),
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            billingDate: utc("2024-03-06T00:00:00.000Z"),
            taskId: "T2",
            clientId: "C1",
            clientName: "Клиент А",
            projectId: "P1",
            projectName: "Проект 1",
            clientMinutes: 0n,
            billedClientMinutes: 120n,
            hasTimesheet: true,
            timesheetStatus: "ВыставленСчет",
            paidAmount: decimal("0.00"),
          }),
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            billingDate: utc("2024-03-07T00:00:00.000Z"),
            taskId: "T3",
            clientId: "C1",
            clientName: "Клиент А",
            projectId: "P1",
            projectName: "Проект 1",
            clientMinutes: 0n,
            billedClientMinutes: 60n,
            hasTimesheet: true,
            timesheetStatus: "Оплачен",
            paidAmount: decimal("1000.00"),
          }),
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            billingDate: utc("2024-03-08T00:00:00.000Z"),
            taskId: "T4",
            clientId: "C2",
            clientName: "Клиент Б",
            projectId: "P1",
            projectName: "Проект 1",
            clientMinutes: 60n,
            billedClientMinutes: 0n,
            hasTimesheet: false,
            timesheetStatus: null,
            paidAmount: decimal("0.00"),
          }),
        ]),
      }),
      expected: Object.freeze({
        status: "ok",
        rowCount: 1,
        totals: Object.freeze({
          billedWithoutTimesheet: "1500.00",
          billedWithTimesheet: "2000.00",
        }),
        integrity: Object.freeze({
          unratedRowCount: 1,
          clientsWithoutCredit: 1,
          groupCount: 1,
        }),
        rows: Object.freeze([
          Object.freeze({
            client: "Клиент А",
            billedWithoutTimesheet: "1500.00",
            billedWithTimesheet: "2000.00",
          }),
        ]),
      }),
    }),
    Object.freeze({
      reportId: "employee-debit",
      provenance: `${HAND_COMPUTED} 2.50 h * 800.00 = 2000.00 plus 0.00 accrued = 2000.00; 1.25 h * 1200.00 = 1500.00 plus 500.00 accrued = 2000.00; totals 3500.00 / 3500.00 / 3.75 h.`,
      sourcePath: dcsPath("ДебетПоСотрудникам"),
      period: Object.freeze({ from: "2024-03-01", to: "2024-03-31" }),
      seed: Object.freeze({
        employeeEarnings: Object.freeze([
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            billingDate: utc("2024-03-04T00:00:00.000Z"),
            employeeId: "E1",
            employeeName: "Сотрудник 1",
            participationType: "Исполнитель",
            timeWithoutPayslipHours: decimal("2.50"),
            rate: decimal("800.00"),
            earnedWithPayslip: decimal("0.00"),
          }),
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            billingDate: utc("2024-03-11T00:00:00.000Z"),
            employeeId: "E1",
            employeeName: "Сотрудник 1",
            participationType: "Исполнитель",
            timeWithoutPayslipHours: decimal("0.00"),
            rate: decimal("800.00"),
            earnedWithPayslip: decimal("3000.00"),
          }),
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            billingDate: utc("2024-03-12T00:00:00.000Z"),
            employeeId: "E2",
            employeeName: "Сотрудник 2",
            participationType: "Ответственный",
            timeWithoutPayslipHours: decimal("1.25"),
            rate: decimal("1200.00"),
            earnedWithPayslip: decimal("500.00"),
          }),
        ]),
      }),
      expected: Object.freeze({
        status: "ok",
        rowCount: 2,
        totals: Object.freeze({
          earnedWithPayslip: "3500.00",
          earnedWithoutPayslip: "3500.00",
          timeWithoutPayslip: "3.75",
        }),
        rows: Object.freeze([
          Object.freeze({
            employee: "Сотрудник 1",
            earnedWithoutPayslip: "2000.00",
            earnedWithPayslip: "3000.00",
            timeWithoutPayslip: "2.50",
          }),
          Object.freeze({
            employee: "Сотрудник 2",
            earnedWithoutPayslip: "1500.00",
            earnedWithPayslip: "500.00",
            timeWithoutPayslip: "1.25",
          }),
        ]),
      }),
    }),
    Object.freeze({
      reportId: "revenue-and-expenses",
      provenance: `${HAND_COMPUTED} T1 Себестоимость 1000.00+200.00+0.00 = 1200.00, Прибыль 5000.00-1200.00 = 3800.00; T2 2500.00+0.00+500.00 = 3000.00, Прибыль 2500.00-3000.00 = -500.00; totals 4200.00 / 7500.00 / 3300.00.`,
      sourcePath: dcsPath("ДоходыИРасходы"),
      period: Object.freeze({ from: "2024-03-01", to: "2024-03-31" }),
      seed: Object.freeze({
        revenue: Object.freeze([
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            billingDate: utc("2024-03-15T00:00:00.000Z"),
            periodEnd: utc("2024-03-31T00:00:00.000Z"),
            clientId: "C1",
            clientName: "Клиент А",
            projectId: "P1",
            projectName: "Проект 1",
            assignmentId: "A1",
            assignmentName: "Задание 1",
            taskId: "T1",
            billed: decimal("5000.00"),
            earned: decimal("4000.00"),
          }),
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            billingDate: utc("2024-03-16T00:00:00.000Z"),
            periodEnd: utc("2024-03-31T00:00:00.000Z"),
            clientId: "C1",
            clientName: "Клиент А",
            projectId: "P1",
            projectName: "Проект 1",
            assignmentId: "A1",
            assignmentName: "Задание 1",
            taskId: "T2",
            billed: decimal("2500.00"),
            earned: decimal("2500.00"),
          }),
        ]),
        cost: Object.freeze([
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            periodEnd: utc("2024-03-31T00:00:00.000Z"),
            clientId: "C1",
            projectId: "P1",
            assignmentId: "A1",
            taskId: "T1",
            employeeId: "E1",
            base: decimal("1000.00"),
            bonus: decimal("200.00"),
            fixed: decimal("0.00"),
          }),
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            periodEnd: utc("2024-03-31T00:00:00.000Z"),
            clientId: "C1",
            projectId: "P1",
            assignmentId: "A1",
            taskId: "T2",
            employeeId: "E1",
            base: decimal("2500.00"),
            bonus: decimal("0.00"),
            fixed: decimal("500.00"),
          }),
        ]),
      }),
      expected: Object.freeze({
        status: "ok",
        rowCount: 2,
        totals: Object.freeze({
          cost: "4200.00",
          billed: "7500.00",
          profit: "3300.00",
        }),
        rows: Object.freeze([
          Object.freeze({
            client: "Клиент А",
            project: "Проект 1",
            assignment: "Задание 1",
            task: "T1",
            cost: "1200.00",
            billed: "5000.00",
            profit: "3800.00",
            marginPercent: null,
          }),
          Object.freeze({
            client: "Клиент А",
            project: "Проект 1",
            assignment: "Задание 1",
            task: "T2",
            cost: "3000.00",
            billed: "2500.00",
            profit: "-500.00",
            marginPercent: null,
          }),
        ]),
      }),
    }),
    Object.freeze({
      reportId: "paid-rfcs-for-closure",
      provenance: `${HAND_COMPUTED} One paid, still-open RFC line inside March 2024; the unpaid line and the already-closed RFC are excluded by the confirmed paid/closed predicate.`,
      sourcePath: dcsPath("ОплаченныеRFCДляЗакрытия"),
      period: Object.freeze({ from: "2024-03-01", to: "2024-03-31" }),
      seed: Object.freeze({
        payment: Object.freeze([
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            billingDate: utc("2024-03-20T00:00:00.000Z"),
            timesheetId: "TS1",
            taskId: "T1",
            clientId: "C1",
            clientName: "Клиент А",
            projectId: "P1",
            projectName: "Проект 1",
            rfcId: "R1",
            rfcName: "RFC 1",
            rfcDescription: "Описание 1",
            rfcCreatedAt: utc("2024-03-05T00:00:00.000Z"),
            rfcResponsibleId: "E1",
            rfcResponsibleName: "Сотрудник 1",
            rfcStatus: "ВРаботе",
            rfcSystemName: "Система 1",
            rfcClosed: false,
            taskStatus: "ВРаботе",
            timesheetStatus: "Оплачен",
            paid: true,
            payslipId: "PS1",
            payslipStatus: "Согласован",
            billed: decimal("1000.00"),
            paidAmount: decimal("1000.00"),
          }),
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            billingDate: utc("2024-03-21T00:00:00.000Z"),
            timesheetId: "TS2",
            taskId: "T2",
            clientId: "C1",
            clientName: "Клиент А",
            projectId: "P1",
            projectName: "Проект 1",
            rfcId: "R2",
            rfcName: "RFC 2",
            rfcDescription: null,
            rfcCreatedAt: utc("2024-03-06T00:00:00.000Z"),
            rfcResponsibleId: "E1",
            rfcResponsibleName: "Сотрудник 1",
            rfcStatus: "ВРаботе",
            rfcSystemName: null,
            rfcClosed: false,
            taskStatus: "ВРаботе",
            timesheetStatus: "ВыставленСчет",
            paid: false,
            payslipId: null,
            payslipStatus: null,
            billed: decimal("500.00"),
            paidAmount: decimal("0.00"),
          }),
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            billingDate: utc("2024-03-22T00:00:00.000Z"),
            timesheetId: "TS3",
            taskId: "T3",
            clientId: "C1",
            clientName: "Клиент А",
            projectId: "P1",
            projectName: "Проект 1",
            rfcId: "R3",
            rfcName: "RFC 3",
            rfcDescription: null,
            rfcCreatedAt: utc("2024-03-07T00:00:00.000Z"),
            rfcResponsibleId: "E1",
            rfcResponsibleName: "Сотрудник 1",
            rfcStatus: "Выполнен",
            rfcSystemName: null,
            rfcClosed: true,
            taskStatus: "Выполнен",
            timesheetStatus: "Оплачен",
            paid: true,
            payslipId: null,
            payslipStatus: null,
            billed: decimal("700.00"),
            paidAmount: decimal("700.00"),
          }),
        ]),
      }),
      expected: Object.freeze({
        status: "ok",
        rowCount: 1,
        totals: Object.freeze({}),
        rows: Object.freeze([
          Object.freeze({
            client: "Клиент А",
            timesheet: "TS1",
            rfc: "R1",
            rfcName: "RFC 1",
            description: "Описание 1",
            createdAt: "2024-03-05T00:00:00.000Z",
            responsible: "Сотрудник 1",
            status: "ВРаботе",
            system: "Система 1",
          }),
        ]),
      }),
    }),
    Object.freeze({
      reportId: "task-payment-status",
      provenance: `${HAND_COMPUTED} Own-employee row scope for a manager: 120 min executor + 60 min author = 3.00 h on the agreed payslip; 30 min responsible = 0.50 h without a payslip; the other employee's 90 min is out of scope. Totals 3.50 / 0.50 / 2.00 / 1.00 / 0.00.`,
      sourcePath: dcsPath("СтатусОплатЗадач"),
      period: Object.freeze({ from: "2024-03-01", to: "2024-03-31" }),
      actor: Object.freeze({
        id: "manager-1",
        kind: "internal" as const,
        employerId: FIXTURE_TENANT,
        roles: Object.freeze(["manager"]),
        permissions: Object.freeze(["task:read", "payroll:read"]),
        employeeId: "E1",
      }),
      seed: Object.freeze({
        participation: Object.freeze([
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            billingDate: utc("2024-03-10T00:00:00.000Z"),
            taskId: "T1",
            taskStatus: "ВРаботе",
            employeeId: "E1",
            participationType: "Исполнитель",
            minutes: 120n,
            payslipId: "PS1",
            payslipStatus: "Согласован",
          }),
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            billingDate: utc("2024-03-10T00:00:00.000Z"),
            taskId: "T1",
            taskStatus: "ВРаботе",
            employeeId: "E1",
            participationType: "Автор",
            minutes: 60n,
            payslipId: "PS1",
            payslipStatus: "Согласован",
          }),
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            billingDate: utc("2024-03-12T00:00:00.000Z"),
            taskId: "T2",
            taskStatus: "Выполнен",
            employeeId: "E1",
            participationType: "Ответственный",
            minutes: 30n,
            payslipId: null,
            payslipStatus: null,
          }),
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            billingDate: utc("2024-03-13T00:00:00.000Z"),
            taskId: "T3",
            taskStatus: "ВРаботе",
            employeeId: "E2",
            participationType: "Исполнитель",
            minutes: 90n,
            payslipId: null,
            payslipStatus: null,
          }),
        ]),
      }),
      expected: Object.freeze({
        status: "ok",
        rowCount: 2,
        totals: Object.freeze({
          executorTime: "2.00",
          authorTime: "1.00",
          curatorTime: "0.00",
          responsibleTime: "0.50",
          time: "3.50",
        }),
        integrity: Object.freeze({ ownEmployeeScopeApplied: 1, groupCount: 2 }),
        rows: Object.freeze([
          Object.freeze({
            task: "T1",
            taskStatus: "ВРаботе",
            payslip: "PS1",
            payslipStatus: "Согласован",
            time: "3.00",
            responsibleTime: "0.00",
            executorTime: "2.00",
            authorTime: "1.00",
            curatorTime: "0.00",
          }),
          Object.freeze({
            task: "T2",
            taskStatus: "Выполнен",
            payslip: null,
            payslipStatus: null,
            time: "0.50",
            responsibleTime: "0.50",
            executorTime: "0.00",
            authorTime: "0.00",
            curatorTime: "0.00",
          }),
        ]),
      }),
    }),
    Object.freeze({
      reportId: "unpaid-rfcs",
      provenance: `${HAND_COMPUTED} One task with status "ВРаботе" linked to RFC R1; the completed task and the RFC-less task are excluded by the status filter. No totals: the DCS declares none.`,
      sourcePath: dcsPath("НеоплаченныеRFC"),
      period: Object.freeze({ from: "2024-03-01", to: "2024-03-31" }),
      filters: Object.freeze({ statuses: Object.freeze(["ВРаботе"]) }),
      seed: Object.freeze({
        tasks: Object.freeze([
          taskRow("T1", "ВРаботе", "R1"),
          taskRow("T2", "Выполнен", "R1"),
          taskRow("T3", "ВРаботе", null),
        ]),
        rfcs: Object.freeze([rfcRow("R1", "RFC 1", "Новый")]),
      }),
      expected: Object.freeze({
        status: "ok",
        rowCount: 1,
        totals: Object.freeze({}),
        rows: Object.freeze([
          Object.freeze({
            client: "Клиент А",
            rfc: "R1",
            rfcName: "RFC 1",
            rfcStatus: "Новый",
            responsible: "Сотрудник 1",
            task: "T1",
            taskStatus: "ВРаботе",
          }),
        ]),
      }),
    }),
    Object.freeze({
      reportId: "inactive-rfcs",
      provenance: `${HAND_COMPUTED} R1 has an open task, R2 has only a closed task and R3 has no tasks, so R2 and R3 are inactive for the closed-status list ["Выполнен"].`,
      sourcePath: dcsPath("НеактивныеRFC"),
      period: Object.freeze({ from: "2024-03-01", to: "2024-03-31" }),
      filters: Object.freeze({ statuses: Object.freeze(["Выполнен"]) }),
      seed: Object.freeze({
        tasks: Object.freeze([
          taskRow("T1", "ВРаботе", "R1"),
          taskRow("T2", "Выполнен", "R2"),
        ]),
        rfcs: Object.freeze([
          rfcRow("R1", "RFC 1", "Новый"),
          rfcRow("R2", "RFC 2", "Новый"),
          rfcRow("R3", "RFC 3", "Новый"),
        ]),
      }),
      expected: Object.freeze({
        status: "ok",
        rowCount: 2,
        totals: Object.freeze({}),
        rows: Object.freeze([
          Object.freeze({
            client: "Клиент А",
            rfc: "R2",
            name: "RFC 2",
            responsible: "Сотрудник 1",
          }),
          Object.freeze({
            client: "Клиент А",
            rfc: "R3",
            name: "RFC 3",
            responsible: "Сотрудник 1",
          }),
        ]),
      }),
    }),
    Object.freeze({
      reportId: "systems-register",
      provenance: `${HAND_COMPUTED} Two systems ordered by client display name (Клиент А before Клиент Б), one with a terminated manager.`,
      sourcePath: dcsPath("СистемыВСУП"),
      period: Object.freeze({ from: "2024-03-01", to: "2024-03-31" }),
      seed: Object.freeze({
        systems: Object.freeze([
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            systemId: "S1",
            systemName: "Система 1",
            clientId: "C2",
            clientName: "Клиент Б",
            responsibleId: "E1",
            responsibleName: "Сотрудник 1",
            managerTerminated: false,
          }),
          Object.freeze({
            tenantId: FIXTURE_TENANT,
            systemId: "S2",
            systemName: "Система 2",
            clientId: "C1",
            clientName: "Клиент А",
            responsibleId: null,
            responsibleName: null,
            managerTerminated: true,
          }),
        ]),
      }),
      expected: Object.freeze({
        status: "ok",
        rowCount: 2,
        totals: Object.freeze({}),
        rows: Object.freeze([
          Object.freeze({
            system: "S2",
            client: "Клиент А",
            responsible: null,
            terminated: "true",
          }),
          Object.freeze({
            system: "S1",
            client: "Клиент Б",
            responsible: "Сотрудник 1",
            terminated: "false",
          }),
        ]),
      }),
    }),
    Object.freeze({
      reportId: "project-report",
      provenance: `${HAND_COMPUTED} Three projects grouped by firm and client; the declared period parameters never filter because the DCS query has no WHERE clause.`,
      sourcePath: dcsPath("ОтчетПоПроектам"),
      period: Object.freeze({ from: "2024-03-01", to: "2024-03-31" }),
      seed: Object.freeze({
        projects: Object.freeze([
          projectRow("P1", "Клиент А", "Фирма 1"),
          projectRow("P2", "Клиент А", "Фирма 1"),
          projectRow("P3", "Клиент Б", "Фирма 1"),
        ]),
      }),
      expected: Object.freeze({
        status: "ok",
        rowCount: 3,
        totals: Object.freeze({}),
        rows: Object.freeze([
          Object.freeze({
            firm: "Фирма 1",
            client: "Клиент А",
            project: "P1",
            contractType: "Договор",
            responsible: "Сотрудник 1",
            requiredDate: "2024-04-01",
            description: "Проект P1",
            status: "ВРаботе",
            date: "2024-03-01",
            signedAt: null,
            nextContactAt: null,
          }),
          Object.freeze({
            firm: "Фирма 1",
            client: "Клиент А",
            project: "P2",
            contractType: "Договор",
            responsible: "Сотрудник 1",
            requiredDate: "2024-04-01",
            description: "Проект P2",
            status: "ВРаботе",
            date: "2024-03-01",
            signedAt: null,
            nextContactAt: null,
          }),
          Object.freeze({
            firm: "Фирма 1",
            client: "Клиент Б",
            project: "P3",
            contractType: "Договор",
            responsible: "Сотрудник 1",
            requiredDate: "2024-04-01",
            description: "Проект P3",
            status: "ВРаботе",
            date: "2024-03-01",
            signedAt: null,
            nextContactAt: null,
          }),
        ]),
      }),
    }),
    Object.freeze({
      reportId: "billing-task-analysis",
      provenance: `${HAND_COMPUTED} T1 120 min responsible + 180 min executor = 5.00 h, client 240 min = 4.00 h; T2 60 + 30 = 1.50 h, client 90 min = 1.50 h; T3 is excluded because its status is not Сделано. Totals 3.00 responsible / 3.50 executor / 6.50 actual / 5.50 client.`,
      sourcePath: dcsPath("АнализЗадачПоБилингу"),
      period: Object.freeze({ from: "2024-03-01", to: "2024-03-31" }),
      seed: Object.freeze({
        tasks: Object.freeze([
          analysisTaskRow({
            taskId: "T1",
            taskName: "Задача 1",
            status: "Сделано",
            billingDate: utc("2024-03-05T09:00:00.000Z"),
            responsibleId: "E1",
            executorId: "E2",
            subProjectId: "S1",
          }),
          analysisTaskRow({
            taskId: "T2",
            taskName: "Задача 2",
            status: "Сделано",
            billingDate: utc("2024-03-12T09:00:00.000Z"),
            responsibleId: "E1",
            executorId: "E2",
          }),
          analysisTaskRow({
            taskId: "T3",
            taskName: "Задача 3",
            status: "ВРаботе",
            billingDate: utc("2024-03-20T09:00:00.000Z"),
            responsibleId: "E1",
            executorId: "E2",
          }),
        ]),
        participation: Object.freeze([
          analysisParticipationRow({
            taskId: "T1",
            employeeId: "E1",
            participationType: "Ответственный",
            minutes: 120n,
            billingDate: utc("2024-03-05T09:00:00.000Z"),
          }),
          analysisParticipationRow({
            taskId: "T1",
            employeeId: "E2",
            participationType: "Исполнитель",
            minutes: 180n,
            billingDate: utc("2024-03-05T09:00:00.000Z"),
          }),
          analysisParticipationRow({
            taskId: "T2",
            employeeId: "E1",
            participationType: "Ответственный",
            minutes: 60n,
            billingDate: utc("2024-03-12T09:00:00.000Z"),
          }),
          analysisParticipationRow({
            taskId: "T2",
            employeeId: "E2",
            participationType: "Исполнитель",
            minutes: 30n,
            billingDate: utc("2024-03-12T09:00:00.000Z"),
          }),
          analysisParticipationRow({
            taskId: "T3",
            employeeId: "E1",
            participationType: "Ответственный",
            minutes: 600n,
            billingDate: utc("2024-03-20T09:00:00.000Z"),
            taskStatus: "ВРаботе",
          }),
        ]),
        clientWork: Object.freeze([
          analysisClientWorkRow({
            taskId: "T1",
            clientMinutes: 240n,
            billingDate: utc("2024-03-05T09:00:00.000Z"),
          }),
          analysisClientWorkRow({
            taskId: "T2",
            clientMinutes: 90n,
            billingDate: utc("2024-03-12T09:00:00.000Z"),
          }),
        ]),
        employees: Object.freeze([
          analysisEmployeeRow("E1", "Сотрудник 1"),
          analysisEmployeeRow("E2", "Сотрудник 2"),
        ]),
      }),
      expected: Object.freeze({
        status: "ok",
        rowCount: 2,
        totals: Object.freeze({
          actualHours: "6.50",
          executorHours: "3.50",
          responsibleHours: "3.00",
          clientHours: "5.50",
        }),
        integrity: Object.freeze({ taskCount: 2, detailRowCount: 2 }),
        rows: Object.freeze([
          Object.freeze({
            year: "2024",
            month: "3",
            quarter: "1",
            weekStart: "2024-03-04",
            weekEnd: "2024-03-10",
            weekNumber: "10",
            date: "2024-03-05",
            task: "T1",
            actualHours: "5.00",
            responsible: "Сотрудник 1",
            acceptanceDate: null,
            executorHours: "3.00",
            executor: "Сотрудник 2",
            subproject: "S1",
            client: "Клиент А",
            project: "Проект 1",
            responsibleHours: "2.00",
            clientHours: "4.00",
          }),
          Object.freeze({
            year: "2024",
            month: "3",
            quarter: "1",
            weekStart: "2024-03-11",
            weekEnd: "2024-03-17",
            weekNumber: "11",
            date: "2024-03-12",
            task: "T2",
            actualHours: "1.50",
            responsible: "Сотрудник 1",
            acceptanceDate: null,
            executorHours: "0.50",
            executor: "Сотрудник 2",
            subproject: null,
            client: "Клиент А",
            project: "Проект 1",
            responsibleHours: "1.00",
            clientHours: "1.50",
          }),
        ]),
      }),
    }),
    Object.freeze({
      reportId: "labor-cost-analytics",
      provenance: `${HAND_COMPUTED} T1: responsible E1 worked 120 min = 2.00 h, executor E2 worked 180 min = 3.00 h, total 5.00 h, client 240 min = 4.00 h; the DCS repeats those two role aggregates on both the responsible and the executor row. T2: E3 worked 60 min = 1.00 h as executor, E1 did no work, total 1.00 h, client 60 min = 1.00 h, again repeated on both role rows. Row totals therefore repeat client time: 4.00 + 4.00 + 1.00 + 1.00 = 10.00; responsible 2.00 + 2.00 = 4.00; executor 3.00 + 3.00 + 1.00 + 1.00 = 8.00; total 5.00 + 5.00 + 1.00 + 1.00 = 12.00.`,
      sourcePath: dcsPath("АналитикаТрудозатрат"),
      period: Object.freeze({ from: "2024-03-01", to: "2024-03-31" }),
      seed: Object.freeze({
        tasks: Object.freeze([
          analysisTaskRow({
            taskId: "T1",
            taskName: "Задача 1",
            status: "Сделано",
            billingDate: utc("2024-03-05T09:00:00.000Z"),
            responsibleId: "E1",
            executorId: "E2",
          }),
          analysisTaskRow({
            taskId: "T2",
            taskName: "Задача 2",
            status: "Сделано",
            billingDate: utc("2024-03-12T09:00:00.000Z"),
            responsibleId: "E1",
            executorId: "E3",
          }),
        ]),
        participation: Object.freeze([
          analysisParticipationRow({
            taskId: "T1",
            employeeId: "E1",
            participationType: "Ответственный",
            minutes: 120n,
            billingDate: utc("2024-03-05T09:00:00.000Z"),
          }),
          analysisParticipationRow({
            taskId: "T1",
            employeeId: "E2",
            participationType: "Исполнитель",
            minutes: 180n,
            billingDate: utc("2024-03-05T09:00:00.000Z"),
          }),
          analysisParticipationRow({
            taskId: "T2",
            employeeId: "E3",
            participationType: "Исполнитель",
            minutes: 60n,
            billingDate: utc("2024-03-12T09:00:00.000Z"),
          }),
        ]),
        clientWork: Object.freeze([
          analysisClientWorkRow({
            taskId: "T1",
            clientMinutes: 240n,
            billingDate: utc("2024-03-05T09:00:00.000Z"),
          }),
          analysisClientWorkRow({
            taskId: "T2",
            clientMinutes: 60n,
            billingDate: utc("2024-03-12T09:00:00.000Z"),
          }),
        ]),
        employees: Object.freeze([
          analysisEmployeeRow("E1", "Сотрудник 1"),
          analysisEmployeeRow("E2", "Сотрудник 2"),
          analysisEmployeeRow("E3", "Сотрудник 3"),
        ]),
      }),
      expected: Object.freeze({
        status: "ok",
        rowCount: 4,
        totals: Object.freeze({
          clientHours: "10.00",
          executorHours: "8.00",
          responsibleHours: "4.00",
          totalHours: "12.00",
        }),
        integrity: Object.freeze({
          taskCount: 2,
          detailRowCount: 4,
          roleRowsWithoutEmployeeWork: 1,
        }),
        rows: Object.freeze([
          Object.freeze({
            employee: "Сотрудник 1",
            task: "T1",
            description: "Задача 1",
            clientHours: "4.00",
            executorHours: "3.00",
            responsibleHours: "2.00",
            totalHours: "5.00",
          }),
          Object.freeze({
            employee: "Сотрудник 1",
            task: "T2",
            description: "Задача 2",
            clientHours: "1.00",
            executorHours: "1.00",
            responsibleHours: "0.00",
            totalHours: "1.00",
          }),
          Object.freeze({
            employee: "Сотрудник 2",
            task: "T1",
            description: "Задача 1",
            clientHours: "4.00",
            executorHours: "3.00",
            responsibleHours: "2.00",
            totalHours: "5.00",
          }),
          Object.freeze({
            employee: "Сотрудник 3",
            task: "T2",
            description: "Задача 2",
            clientHours: "1.00",
            executorHours: "1.00",
            responsibleHours: "0.00",
            totalHours: "1.00",
          }),
        ]),
      }),
    }),
  ]);

function taskRow(
  taskId: string,
  status: string,
  rfcId: string | null,
): ReportTaskRow {
  return Object.freeze({
    tenantId: FIXTURE_TENANT,
    taskId,
    taskName: `Задача ${taskId}`,
    clientId: "C1",
    clientName: "Клиент А",
    projectId: "P1",
    projectName: "Проект 1",
    rfcId,
    subProjectId: null,
    status,
    deleted: false,
    authorId: "E1",
    responsibleId: "E1",
    executorId: "E1",
    billingDate: utc("2024-03-02T00:00:00.000Z"),
    createdAt: utc("2024-03-02T00:00:00.000Z"),
    timesheetIds: Object.freeze([]),
  });
}

function analysisTaskRow(input: {
  readonly taskId: string;
  readonly taskName: string;
  readonly status: string;
  readonly billingDate: UtcTimestamp;
  readonly responsibleId: string | null;
  readonly executorId: string | null;
  readonly clientId?: string | undefined;
  readonly clientName?: string | undefined;
  readonly projectId?: string | null | undefined;
  readonly projectName?: string | null | undefined;
  readonly subProjectId?: string | null | undefined;
}): ReportTaskRow {
  return Object.freeze({
    tenantId: FIXTURE_TENANT,
    taskId: input.taskId,
    taskName: input.taskName,
    clientId: input.clientId ?? "C1",
    clientName: input.clientName ?? "Клиент А",
    projectId: input.projectId ?? "P1",
    projectName: input.projectName ?? "Проект 1",
    rfcId: null,
    subProjectId: input.subProjectId ?? null,
    status: input.status,
    deleted: false,
    authorId: "E1",
    responsibleId: input.responsibleId,
    executorId: input.executorId,
    billingDate: input.billingDate,
    createdAt: input.billingDate,
    timesheetIds: Object.freeze([]),
  });
}

function analysisParticipationRow(input: {
  readonly taskId: string;
  readonly employeeId: string;
  readonly participationType: ReportParticipationType;
  readonly minutes: bigint;
  readonly billingDate: UtcTimestamp;
  readonly taskStatus?: string | null | undefined;
  readonly payslipId?: string | null | undefined;
  readonly payslipStatus?: string | null | undefined;
}): ReportParticipationRow {
  return Object.freeze({
    tenantId: FIXTURE_TENANT,
    billingDate: input.billingDate,
    taskId: input.taskId,
    taskStatus: input.taskStatus ?? "Сделано",
    employeeId: input.employeeId,
    participationType: input.participationType,
    minutes: input.minutes,
    payslipId: input.payslipId ?? null,
    payslipStatus: input.payslipStatus ?? null,
  });
}

function analysisClientWorkRow(input: {
  readonly taskId: string;
  readonly clientMinutes: bigint;
  readonly billingDate: UtcTimestamp;
  readonly clientId?: string | undefined;
  readonly clientName?: string | undefined;
  readonly projectId?: string | null | undefined;
  readonly projectName?: string | null | undefined;
}): ReportClientWorkRow {
  return Object.freeze({
    tenantId: FIXTURE_TENANT,
    billingDate: input.billingDate,
    taskId: input.taskId,
    clientId: input.clientId ?? "C1",
    clientName: input.clientName ?? "Клиент А",
    projectId: input.projectId ?? "P1",
    projectName: input.projectName ?? "Проект 1",
    clientMinutes: input.clientMinutes,
    billedClientMinutes: 0n,
    hasTimesheet: false,
    timesheetStatus: null,
    paidAmount: ZERO,
  });
}

function analysisEmployeeRow(employeeId: string, name: string): ReportEmployeeRow {
  return Object.freeze({
    tenantId: FIXTURE_TENANT,
    employeeId,
    name,
    terminated: false,
  });
}

function rfcRow(rfcId: string, name: string, status: string): ReportRfcRow {
  return Object.freeze({
    tenantId: FIXTURE_TENANT,
    rfcId,
    name,
    clientId: "C1",
    clientName: "Клиент А",
    responsibleId: "E1",
    responsibleName: "Сотрудник 1",
    status,
    deleted: false,
    description: null,
    createdAt: utc("2024-03-01T00:00:00.000Z"),
    systemName: null,
  });
}

function projectRow(
  projectId: string,
  clientName: string,
  firm: string,
): ReportProjectRow {
  return Object.freeze({
    tenantId: FIXTURE_TENANT,
    projectId,
    number: projectId,
    clientId: clientName === "Клиент А" ? "C1" : "C2",
    clientName,
    firm,
    contractType: "Договор",
    responsibleName: "Сотрудник 1",
    requiredDate: "2024-04-01",
    description: `Проект ${projectId}`,
    status: "ВРаботе",
    date: "2024-03-01",
    signedAt: null,
    nextContactAt: null,
  });
}

const FIXTURE_ACTOR: ReportingActor = Object.freeze({
  id: "fixture-administrator",
  kind: "internal" as const,
  employerId: FIXTURE_TENANT,
  roles: Object.freeze(["administrator"]),
  permissions: Object.freeze([...REPORTING_PERMISSIONS]),
  employeeId: null,
});

/**
 * Golden harness: executes the fixture through the real engine and compares the
 * status, ordered row count, exact decimal totals, integrity counters and (when
 * given) every ordered row cell. A mismatch throws a typed FIXTURE_MISMATCH.
 */
// START_CONTRACT: assertGoldenFixture
// INPUTS: The catalog under test and a golden fixture (seed rows, clock, expected totals).
// OUTPUTS: Resolves only when status, row count, exact totals, integrity and every ordered cell match.
// ERRORS: REPORTINGANALYTICS_FIXTURE_MISMATCH naming the exact field and the expected/actual values.
// END_CONTRACT: assertGoldenFixture
export async function assertGoldenFixture(
  analytics: ReportingAnalytics,
  fixture: ReportGoldenFixture,
): Promise<void> {
  const definition = analytics.catalog.get(fixture.reportId);
  if (definition === null) {
    throw new ReportingError(
      "REPORTINGANALYTICS_FIXTURE_MISMATCH",
      "fixture-mismatch",
      `Fixture target is not registered: ${fixture.reportId}`,
      { field: "fixture.reportId", details: { reportId: fixture.reportId } },
    );
  }
  if (definition.sourcePath !== fixture.sourcePath) {
    throw new ReportingError(
      "REPORTINGANALYTICS_FIXTURE_MISMATCH",
      "fixture-mismatch",
      `Fixture evidence path does not match the registry for ${fixture.reportId}.`,
      { field: "fixture.sourcePath", details: { reportId: fixture.reportId } },
    );
  }
  const calendar =
    fixture.seed.calendar ??
    buildReportingTestCalendar(fixture.period.from, fixture.period.to);
  const analyticsWithFixture = createReportingAnalytics({
    ports: createInMemoryReportingPorts({ ...fixture.seed, calendar }),
    clock: Object.freeze({ now: () => new Date("2024-04-01T00:00:00.000Z") }),
  });
  void analytics;
  const result = await analyticsWithFixture.queries.execute(
    fixture.actor ?? FIXTURE_ACTOR,
    {
      reportId: fixture.reportId,
      period: fixture.period,
      filters: fixture.filters,
      limit: REPORTING_MAX_LIMIT,
    },
  );
  if (result.availability !== "ported") {
    throw new ReportingError(
      "REPORTINGANALYTICS_FIXTURE_MISMATCH",
      "fixture-mismatch",
      `Fixture target is a structured deferral: ${fixture.reportId}`,
      { field: "fixture.reportId", details: { reportId: fixture.reportId } },
    );
  }
  const expected = fixture.expected;
  const fail = (field: string, detail: string): never => {
    throw new ReportingError(
      "REPORTINGANALYTICS_FIXTURE_MISMATCH",
      "fixture-mismatch",
      `Golden fixture mismatch for ${fixture.reportId}: ${detail}`,
      {
        field,
        details: { reportId: fixture.reportId, field, detail },
      },
    );
  };
  if (result.status !== expected.status) {
    fail("expected.status", `expected ${expected.status}, got ${result.status}`);
  }
  if (result.page.totalRows !== expected.rowCount) {
    fail(
      "expected.rowCount",
      `expected ${expected.rowCount} rows, got ${result.page.totalRows}`,
    );
  }
  const totalIds = new Set([
    ...Object.keys(expected.totals),
    ...Object.keys(result.totals),
  ]);
  for (const id of totalIds) {
    const want = expected.totals[id] ?? "";
    const got = result.totals[id] ?? "";
    if (want !== got) {
      fail(`expected.totals.${id}`, `expected ${want}, got ${got}`);
    }
  }
  for (const [id, want] of Object.entries(expected.integrity ?? {})) {
    const got = result.integrity[id];
    if (got !== want) {
      fail(`expected.integrity.${id}`, `expected ${want}, got ${String(got)}`);
    }
  }
  if (expected.rows !== undefined) {
    if (result.rows.length !== expected.rows.length) {
      fail(
        "expected.rows",
        `expected ${expected.rows.length} page rows, got ${result.rows.length}`,
      );
    }
    for (let index = 0; index < expected.rows.length; index += 1) {
      const wantRow = expected.rows[index];
      const gotRow = result.rows[index];
      if (wantRow === undefined || gotRow === undefined) {
        fail("expected.rows", `missing row ${index}`);
        continue;
      }
      for (const [id, want] of Object.entries(wantRow)) {
        const got = gotRow.values[id] ?? null;
        if (want !== got) {
          fail(
            `expected.rows[${index}].${id}`,
            `expected ${String(want)}, got ${String(got)}`,
          );
        }
      }
    }
  }
}

/**
 * Coverage proof: every dump report is either ported with a golden fixture or an
 * explicit structured deferral, with no unexplained entry. Returns the enriched
 * coverage report when the invariant holds and throws a typed registry or
 * fixture error when it does not.
 */
// START_CONTRACT: assertReportCoverage
// INPUTS: The catalog under test and the golden fixtures registered for it.
// OUTPUTS: The ReportCoverageReport whose ported + deferral sum equals the dump enumeration.
// ERRORS: REPORTINGANALYTICS_REGISTRY_INCOMPLETE for registry drift or an unexplained entry;
//         REPORTINGANALYTICS_FIXTURE_MISMATCH for a ported report without a fixture or an orphan fixture.
// END_CONTRACT: assertReportCoverage
export function assertReportCoverage(
  catalog: ReportCatalog,
  fixtures: readonly ReportGoldenFixture[] = REPORT_GOLDEN_FIXTURES,
): ReportCoverageReport {
  const coverage = catalog.checkCoverage();
  const fixtureIds = new Set(fixtures.map((fixture) => fixture.reportId));
  const fixtureMissing = coverage.entries
    .filter(
      (entry) => entry.state === "ported" && !fixtureIds.has(entry.reportId),
    )
    .map((entry) => entry.reportId);
  const fixtureOrphans = [...fixtureIds]
    .filter(
      (fixtureId) =>
        !coverage.entries.some(
          (entry) => entry.reportId === fixtureId && entry.state === "ported",
        ),
    )
    .sort(compareText);
  if (fixtureMissing.length > 0 || fixtureOrphans.length > 0) {
    throw new ReportingError(
      "REPORTINGANALYTICS_FIXTURE_MISMATCH",
      "fixture-mismatch",
      "Every ported report must have a golden fixture and every fixture must target a ported report.",
      {
        field: "REPORT_GOLDEN_FIXTURES",
        details: {
          missing: fixtureMissing.join(","),
          orphan: fixtureOrphans.join(","),
        },
      },
    );
  }
  if (
    !coverage.ok ||
    coverage.ported + coverage.deferral !== coverage.total ||
    coverage.total !== coverage.dumpEntryCount
  ) {
    throw new ReportingError(
      "REPORTINGANALYTICS_REGISTRY_INCOMPLETE",
      "registry-incomplete",
      "The report registry is not fully explained by ported definitions and structured deferrals.",
      {
        field: "REPORT_REGISTRY",
        details: {
          total: coverage.total,
          ported: coverage.ported,
          deferral: coverage.deferral,
          dumpEntryCount: coverage.dumpEntryCount,
          unexplained: coverage.unexplained.join(","),
          missingFixtures: coverage.missingFixtures.join(","),
          unknownEvaluators: coverage.unknownEvaluators.join(","),
        },
      },
    );
  }
  return coverage;
}
