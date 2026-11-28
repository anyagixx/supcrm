// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Manage work entries, daily work reports, plan/fact projections and employee workload calculations.
// SCOPE: Tenant-scoped, versioned work-entry aggregate derived from InformationRegister.Работы (periodic,
//        second, Independent): periodic period timestamp in canonical UTC (second precision), author,
//        task, client, initiator, whole-minute Трудозатраты (Number 3,0, non-negative), Наименование
//        (100), Описание (required), Начало/Окончание time-of-day, СкрытьЗапись hidden flag, UUID
//        Идентификатор plus an optional source code, optimistic version, soft deletion and one immutable
//        history snapshot per write; the form defaults (period=now, minutes=1, client from the selected
//        task), the author-only edit rule and the dump's "period may move at most two days" guard; the
//        daily work report derived from Document.ОтчетОРаботе (one document per employee per day, task
//        table with plan/fact/spent minutes) with idempotent generate/regenerate keyed by employee+day;
//        the confirmed workload formula from ОбщийЗадачи.РасчитатьЗагруженностьСотрудника (planned
//        executor time divided by the status-specific factor 60 for ВРаботе and 300 otherwise, then
//        divided by 15), the factor-normalized planned-executor projection with typed missing-factor
//        results, and the status-specific plan/fact inclusion groups from
//        Documents.Задача.ManagerModule.ПолучитьКоличествоЧасовПланФактПоЗадачам (minutes / 60); the
//        task-client propagation performed by Document.Задача's object module
//        ВыполнитьКонтрольДанныхПрикрепленныхРабот, exposed as a typed port so M-022 can run it inside
//        the task write transaction; separate persisted workload snapshots; async repository ports;
//        injected transaction manager/clock/logger/id generator and task/employee/client/project/release
//        ports; in-memory adapters for tests; canonical M-003 13-permission authorization with
//        counterparty-scoped redacted client projection. No direct PostgreSQL or Node-only import.
// DEPENDS: M-002 Clock/DatabaseLogger/IdGenerator/UtcTimestamp conventions and pure timestamp helpers
//          only; M-003 canonical roles and the 13-permission vocabulary mirrored structurally so no
//          Node-only identity code enters this module; M-022 tasks, M-011 employees, M-010 clients,
//          M-020 projects and M-025 releases are read through narrow injected ports (never imported).
//          Persistence, clock, id generation and logging are injected.
// LINKS: docs/modules/M-026.xml; docs/verification/V-M-026.xml; UC-011, ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// WorkEntryService -> create, update, soft delete, idempotent source-key upsert, read, list and history over one transaction.
// DailyReportService -> idempotent per-employee/day report generation, regeneration and reads (marker BLOCK_GENERATE_DAILY_REPORT).
// WorkloadCalculator -> confirmed status-factor workload, typed missing-factor results, period entry minutes and snapshots (marker BLOCK_CALCULATE_LOAD).
// TimeProjectionService -> confirmed status-specific plan/fact inclusion groups converted from minutes to hours and the
//   factor-normalized planned-executor projection with typed missing factors (marker BLOCK_AGGREGATE_TIME).
// TaskClientChangePort -> typed command/port that re-points a task's work entries inside the caller's transaction.
// WorkEntry/DailyWorkReport/WorkloadSnapshot -> versioned aggregates with optimistic versions, soft deletion and append-only history.
// WORKLOAD_STATUS_FACTORS/resolveWorkloadFactor/computeWorkload/computePlannedExecutorUnits -> exact 60/300 factor
//   table, /15 normalization and the 5-decimal factor-normalized planned-executor projection.
// PLAN_FACT_STATUS_GROUPS/computePlanFact -> exact plan/fact status groups and /60 hour conversion.
// TimeTrackingRepository/TimeTrackingTransactionManager -> async PostgreSQL-ready persistence ports.
// createInMemoryTimeTrackingStore -> deterministic test adapter with commit/rollback snapshots.
// createInMemoryTimeTrackingTaskPort/createInMemoryTimeTrackingEmployeePort/createInMemoryTimeTrackingClientPort/
//   createInMemoryTimeTrackingProjectPort/createInMemoryTimeTrackingReleasePort -> injected test ports.
// createTimeTracking -> composition root over transactions, clock, logger, id generator and all ports.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-026 initial implementation. Dump evidence (read-only sup_conf_xml):
// - InformationRegisters/Работы.xml: InformationRegisterPeriodicity=Second (line 164),
//   WriteMode=Independent (165); resources Описание (184, required ShowError), Трудозатраты (227,
//   Number 3,0 Nonnegative, lines 238-239), СкрытьЗапись (271, xs:boolean), Наименование (310, 100),
//   Начало/Окончание (353/405, time-of-day), Дата (457, DateTime mirror of the period);
//   dimensions Автор->Catalog.Пользователи (499), Задача->Document.Задача (542), Клиент->
//   Catalog.Контрагенты (585), Инициатор->Catalog.СотрудникиКлиента (628) and Идентификатор->
//   v8:UUID (677). The aggregate mirrors those fields; Автор and Инициатор are modelled as opaque
//   employee ids resolved through the composition-root crosswalk (documented deferral).
// - InformationRegisters/Работы/Forms/ФормаЗаписи/Ext/Form/Module.bsl:1-52: a new record defaults
//   Автор to the authorized user (or the task author when opened from the task), Клиент/Задача from
//   the task parameters, Период=ТекущаяДата() and Трудозатраты=1; ПередЗаписью fills an empty
//   Идентификатор with a new UUID and an empty Период with the current date.
// - Same form, 116-121: choosing a task re-points Клиент to Запись.Задача.Клиент (and only when a
//   task is filled). 278-300: the author field is read-only; the client is read-only once a task is
//   chosen; a work entry is editable only by its author and is locked when the task status is Сделано.
//   316-324: Трудозатраты = (Окончание-Начало)/60 whole minutes, zero when not positive.
//   399-405: changing Период by more than 172800 seconds (two days) is refused.
// - InformationRegisters/Работы/Ext/ManagerModule.bsl:1-19: deletion is a privileged, transactional
//   removal of the record set selected by Идентификатор (attached files are flagged in the same
//   transaction). M-026 requires soft deletion instead, so the dump's hard delete is preserved
//   semantically (removed entries leave all aggregates/lists) while the row is retained as history.
// - Documents/Задача/Ext/ObjectModule.bsl:66,683-712: on every task write
//   ВыполнитьКонтрольДанныхПрикрепленныхРабот reads the Работы set for the task, compares each
//   record's Клиент with the document's Клиент, re-points the differing rows and writes the set; a
//   write failure cancels the task write. This is the oracle for the typed client-change port below.
// - Documents/ОтчетОРаботе.xml: document "Отчет о работе за день", NumberLength=9, Autonumbering,
//   Posting=Allow/RealTimePosting=Allow, header Ответственный->Catalog.Сотрудники (90);
//   tabular section Задачи with НаименованиеЗадачи (157, 100), НомерЗадачи (198, 11),
//   СтатусЗадачи (239, Enum.СтатусыЗадач), ВремяПотраченное (276, Number 3,0), ВремяФакт (318,
//   Number 3,0), Задание (360), Проект (398), Исполнитель (435), Ответственный (472), ВремяПлан
//   (509, Number 3,0) and Комментарий (551).
// - Documents/ОтчетОРаботе/Ext/ObjectModule.bsl:2-21 and Forms/ФормаДокумента/Ext/Form/Module.bsl:
//   76-98 enforce one report per Ответственный per document day, both on posting and before write.
//   The form fill (8-63) selects distinct task numbers from РегистрСведений.Задачи for the employee
//   and takes plan/fact/spent time from Задачи.СрезПоследних. M-026's report aggregates the module's
//   own work entries per employee/day (the M-026 contract) and derives plan/fact from the task
//   projection; the divergence from the dump's task-register fill is documented as a parity note.
// - CommonModules/ОбщийЗадачи/Ext/Module.bsl:565-596 (РасчитатьЗагруженностьСотрудника): for the
//   executor's tasks in statuses ВРаботе, ТребуютсяУточнения, Тестирование and УКлиента, sum
//   ВремяПланИсполнителя / 60 when the status is ВРаботе (line 570) and / 300 otherwise (571), then
//   divide the sum by 15 (572); the result is written to
//   InformationRegister.ЗагруженностьСотрудников.Загруженность, Number(10,5) (xml lines 69-85).
//   ПолучитьЗагруженностьСотрудника (598-615) reads the stored snapshot back. This module reproduces
//   the formula exactly with integer arithmetic and documents the 5-decimal half-up rounding.
// - Documents/Задача/Ext/ManagerModule.bsl:78-137 (ПолучитьКоличествоЧасовПланФактПоЗадачам):
//   plan responsible includes ВРаботе, ПостановкаЗадачи, ТребуютсяУточнения, Тестирование (83-88);
//   plan executor includes ВРаботе, ПостановкаЗадачи, ТребуютсяУточнения (91-95); fact responsible
//   includes ОдобреннаНаТесте, Проверена, УКлиента (98-102); fact executor includes Тестирование,
//   ОдобреннаНаТесте, Проверена, УКлиента (105-110); fact author includes every status except Сделано
//   and Аннулирована (113-116); client time only for Сделано (119-122); every sum is divided by 60
//   (89,96,103,111,117,122) and deleted tasks are excluded (127). Plan = plan responsible + plan
//   executor and fact = fact responsible + fact executor + fact author + client time (130-132).
// - Runtime contract refinement under the approved implementation policy: the documented
//   TIMEWORKTRACKING_INVALID_INPUT/POLICY_VIOLATION codes are kept and NOT_FOUND, UNKNOWN_REFERENCE,
//   VERSION_CONFLICT, DUPLICATE_SOURCE, TRANSACTION_FAILED and MISSING_FACTOR were added so callers can
//   act on each condition. No purpose, scope, dependency or architecture changed.
// - Cross-module integration (reported refinement): M-022 calls
//   TaskClientChangePort.propagate(transaction, command) with a shared TimeTrackingTransaction so the
//   task write and the work-entry re-pointing commit atomically. Production composition must expose one
//   unit-of-work transaction to both aggregates; without that adapter, clientChange.apply() still runs
//   atomically but in its own transaction. The port refuses to run until the task port already reports
//   the new client, so it cannot silently commit a half-applied client change.
// - Dependency note (reported refinement): M-026's declared depends are M-003/M-011/M-022. Project
//   (M-020) and release (M-025) data are read only as optional annotations through injected read-only
//   ports; they add no compile-time import and no new write dependency. Employee and client references
//   are likewise opaque ids validated through M-011/M-010 ports.
// - Parity decisions: M-003 has no time-tracking permission, so reads reuse task:read, writes reuse
//   task:update and payroll-adjacent workload reads reuse payroll:read; no ad-hoc permission is
//   invented. Hidden records (СкрытьЗапись) stay visible only to their author, mirroring the report
//   filter "WHEN СкрытьЗапись THEN Автор = &ТекущийПользователь" (ЗадачиМенеджера form xml 4869).
// - Deferred, never invented: 1C automatic 9-character report numbering (number stays null); document
//   posting/unposting and printed forms; attached-file linkage and work-entry removal cascades
//   (M-044); the exact Пользователи/СотрудникиКлиента crosswalk (opaque ids supplied by the
//   composition root); server-timezone day boundaries (the module keys employee+day on the canonical
//   UTC day); manual line comments in the daily report (the latest work-entry description is used);
//   the dump's task-register fill for daily report lines (replaced by the module's work-entry
//   aggregation, as M-026 requires); and release attribution remains a read-only annotation.
// END_CHANGE_SUMMARY

import {
  toUtcTimestamp,
  type Clock,
  type DatabaseLogger,
  type IdGenerator,
  type UtcTimestamp,
} from "../../../data/src/foundation/index";

// ---------------------------------------------------------------------------
// Typed errors
// ---------------------------------------------------------------------------

export type TimeTrackingErrorCode =
  | "TIMEWORKTRACKING_INVALID_INPUT"
  | "TIMEWORKTRACKING_POLICY_VIOLATION"
  | "TIMEWORKTRACKING_NOT_FOUND"
  | "TIMEWORKTRACKING_UNKNOWN_REFERENCE"
  | "TIMEWORKTRACKING_VERSION_CONFLICT"
  | "TIMEWORKTRACKING_DUPLICATE_SOURCE"
  | "TIMEWORKTRACKING_TRANSACTION_FAILED"
  | "TIMEWORKTRACKING_MISSING_FACTOR";

export interface TimeTrackingErrorOptions {
  readonly field?: string;
  readonly cause?: unknown;
}

export class TimeTrackingError extends Error {
  readonly code: TimeTrackingErrorCode;
  readonly field: string | undefined;
  override readonly cause: unknown;

  constructor(
    code: TimeTrackingErrorCode,
    message: string,
    options: TimeTrackingErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field;
    this.cause = options.cause;
  }
}

export function isTimeTrackingError(
  value: unknown,
): value is TimeTrackingError {
  return value instanceof TimeTrackingError;
}

function failInvalid(field: string, requirement: string): never {
  throw new TimeTrackingError(
    "TIMEWORKTRACKING_INVALID_INPUT",
    `${field} ${requirement}`,
    { field },
  );
}

function failPolicy(
  message: string,
  field = "permission",
  reason = "policy",
): never {
  throw new TimeTrackingError(
    "TIMEWORKTRACKING_POLICY_VIOLATION",
    message,
    { field, cause: reason },
  );
}

function failNotFound(entity: string, field = "id"): never {
  throw new TimeTrackingError(
    "TIMEWORKTRACKING_NOT_FOUND",
    `${entity} was not found.`,
    { field },
  );
}

function failUnknownReference(field: string, entity: string): never {
  throw new TimeTrackingError(
    "TIMEWORKTRACKING_UNKNOWN_REFERENCE",
    `${field} must reference an existing ${entity}.`,
    { field },
  );
}

function failVersionConflict(
  entity: string,
  expected: bigint,
  actual: bigint,
): never {
  throw new TimeTrackingError(
    "TIMEWORKTRACKING_VERSION_CONFLICT",
    `${entity} was modified concurrently; reload and retry with the current version.`,
    { field: "expectedVersion", cause: { expected, actual } },
  );
}

function failDuplicateSource(field = "sourceIdentifier"): never {
  throw new TimeTrackingError(
    "TIMEWORKTRACKING_DUPLICATE_SOURCE",
    `${field} already identifies another work entry in this tenant.`,
    { field },
  );
}

// ---------------------------------------------------------------------------
// Canonical M-003 authority vocabulary (structurally mirrored)
// ---------------------------------------------------------------------------

/**
 * Exact canonical M-003 identity permission vocabulary. An ad-hoc value such
 * as time:write fails closed; this module never invents a time-tracking
 * permission. Mirrored instead of imported because M-003 pulls Node-only
 * credential code into the module graph.
 */
export const TIME_TRACKING_PERMISSIONS = Object.freeze([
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

export type TimeTrackingPermission =
  (typeof TIME_TRACKING_PERMISSIONS)[number];

const TIME_TRACKING_PERMISSION_SET: ReadonlySet<string> = new Set(
  TIME_TRACKING_PERMISSIONS,
);

/**
 * M-003 has no time-tracking permission. Work-entry reads reuse task:read,
 * writes reuse task:update, payroll-adjacent workload reads reuse payroll:read
 * and task locks can be bypassed only with user:manage (the analogue of the
 * dump's full-rights check). No ad-hoc permission is invented.
 */
export const TIME_TRACKING_PERMISSION_POLICY = Object.freeze({
  read: "task:read",
  write: "task:update",
  workload: "payroll:read",
  fullRights: "user:manage",
} as const);

const ROLE_PERMISSIONS: Readonly<
  Record<string, readonly TimeTrackingPermission[]>
> = Object.freeze({
  administrator: TIME_TRACKING_PERMISSIONS,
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
  executor: Object.freeze([
    "task:read",
    "task:update",
    "task:comment",
  ] as const),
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

export type TimeTrackingActorKind = "internal" | "client";

export interface TimeTrackingActor {
  readonly id: string;
  readonly kind: TimeTrackingActorKind;
  /** Internal users carry the tenant id; client users carry their counterparty id. */
  readonly employerId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  /** Composition-root crosswalk to Catalog.Сотрудники; required for work-entry writes. */
  readonly employeeId?: string | null;
}

// ---------------------------------------------------------------------------
// Canonical Enum.СтатусыЗадач (structurally mirrored from M-022)
// ---------------------------------------------------------------------------

export const TIME_TRACKING_TASK_STATUSES = Object.freeze([
  "Черновик",
  "ПостановкаЗадачи",
  "ТребуютсяУточнения",
  "ВРаботе",
  "Тестирование",
  "Выполняется",
  "Проверена",
  "УКлиента",
  "ОдобреннаНаТесте",
  "Сделано",
  "Закрыто",
  "Аннулирована",
] as const);

export type TimeTrackingTaskStatus =
  (typeof TIME_TRACKING_TASK_STATUSES)[number];

const TASK_STATUS_SET: ReadonlySet<string> = new Set(
  TIME_TRACKING_TASK_STATUSES,
);

/** Document.Задача status that locks its work entries in the dump form. */
export const TIME_TRACKING_LOCKING_TASK_STATUS: TimeTrackingTaskStatus =
  "Сделано";

// ---------------------------------------------------------------------------
// Confirmed workload factor table (ОбщийЗадачи.РасчитатьЗагруженностьСотрудника)
// ---------------------------------------------------------------------------

/**
 * Exact status-specific divisor table confirmed by
 * CommonModules/ОбщийЗадачи/Ext/Module.bsl:568-573:
 *   WHEN Статус = ВРаботе THEN ВремяПланИсполнителя / 60 ELSE / 300.
 * Only the four statuses of the query WHERE clause have a factor; every other
 * canonical status has no factor (a typed missing-factor result, never a
 * silent fallback). null means "not in the workload scope".
 */
export const WORKLOAD_STATUS_FACTORS: Readonly<
  Record<TimeTrackingTaskStatus, 60 | 300 | null>
> = Object.freeze({
  Черновик: null,
  ПостановкаЗадачи: null,
  ТребуютсяУточнения: 300,
  ВРаботе: 60,
  Тестирование: 300,
  Выполняется: null,
  Проверена: null,
  УКлиента: 300,
  ОдобреннаНаТесте: null,
  Сделано: null,
  Закрыто: null,
  Аннулирована: null,
});

/** The four statuses selected by the confirmed workload query. */
export const WORKLOAD_STATUS_SCOPE = Object.freeze([
  "ВРаботе",
  "ТребуютсяУточнения",
  "Тестирование",
  "УКлиента",
] as const satisfies readonly TimeTrackingTaskStatus[]);

/** The confirmed final divisor applied to the factor-weighted sum. */
export const WORKLOAD_NORMALIZATION_DIVISOR = 15;

/** InformationRegister.ЗагруженностьСотрудников.Загруженность is Number(10,5). */
export const WORKLOAD_DECIMAL_SCALE = 5;

/**
 * Typed factor resolution: a canonical status outside the workload scope is a
 * typed missing-factor result, never an exception and never a silent /300.
 */
export type WorkloadFactorResolution =
  | {
      readonly ok: true;
      readonly status: TimeTrackingTaskStatus;
      readonly factor: 60 | 300;
      readonly includedInWorkload: true;
    }
  | {
      readonly ok: false;
      readonly code: "TIMEWORKTRACKING_MISSING_FACTOR";
      readonly status: TimeTrackingTaskStatus;
      readonly factor: null;
      readonly includedInWorkload: false;
      readonly reason: "STATUS_NOT_IN_WORKLOAD_SCOPE";
      readonly evidence: "CommonModules/ОбщийЗадачи/Ext/Module.bsl:568-573";
    };

// START_CONTRACT: resolveWorkloadFactor
// INPUTS: A canonical Enum.СтатусыЗадач value.
// OUTPUTS: The confirmed 60/300 factor, or a typed missing-factor result for a status outside the workload scope.
// ERRORS: TIMEWORKTRACKING_INVALID_INPUT for a value outside the canonical twelve statuses.
// END_CONTRACT: resolveWorkloadFactor
export function resolveWorkloadFactor(
  statusValue: unknown,
): WorkloadFactorResolution {
  const status = requireTaskStatus(statusValue, "status");
  const factor = WORKLOAD_STATUS_FACTORS[status];
  if (factor === null) {
    return Object.freeze({
      ok: false,
      code: "TIMEWORKTRACKING_MISSING_FACTOR",
      status,
      factor: null,
      includedInWorkload: false,
      reason: "STATUS_NOT_IN_WORKLOAD_SCOPE",
      evidence: "CommonModules/ОбщийЗадачи/Ext/Module.bsl:568-573",
    });
  }
  return Object.freeze({
    ok: true,
    status,
    factor,
    includedInWorkload: true,
  });
}

// ---------------------------------------------------------------------------
// Confirmed plan/fact status groups (Documents/Задача/Ext/ManagerModule.bsl)
// ---------------------------------------------------------------------------

/** Confirmed status groups of ПолучитьКоличествоЧасовПланФактПоЗадачам. */
export const PLAN_FACT_STATUS_GROUPS = Object.freeze({
  planResponsible: Object.freeze([
    "ВРаботе",
    "ПостановкаЗадачи",
    "ТребуютсяУточнения",
    "Тестирование",
  ] as const satisfies readonly TimeTrackingTaskStatus[]),
  planExecutor: Object.freeze([
    "ВРаботе",
    "ПостановкаЗадачи",
    "ТребуютсяУточнения",
  ] as const satisfies readonly TimeTrackingTaskStatus[]),
  factResponsible: Object.freeze([
    "ОдобреннаНаТесте",
    "Проверена",
    "УКлиента",
  ] as const satisfies readonly TimeTrackingTaskStatus[]),
  factExecutor: Object.freeze([
    "Тестирование",
    "ОдобреннаНаТесте",
    "Проверена",
    "УКлиента",
  ] as const satisfies readonly TimeTrackingTaskStatus[]),
  factAuthorExcluded: Object.freeze([
    "Сделано",
    "Аннулирована",
  ] as const satisfies readonly TimeTrackingTaskStatus[]),
  clientTime: Object.freeze([
    "Сделано",
  ] as const satisfies readonly TimeTrackingTaskStatus[]),
});

/** Minutes per hour conversion of the confirmed manager query. */
export const PLAN_FACT_MINUTES_PER_HOUR = 60;

/** Presentation scale for plan/fact hour strings (documented rounding policy). */
export const PLAN_FACT_HOUR_DECIMAL_SCALE = 2;

/** The dump's period-change guard: at most two days (172800 seconds). */
export const WORK_ENTRY_PERIOD_CHANGE_LIMIT_MS = 172_800_000;

/** Number 3,0 of ИнформационныйРегистр.Работы.Трудозатраты. */
export const WORK_ENTRY_MAX_MINUTES = 999n;

const MAX_TASK_MINUTES = 999_999_999_999n;
const MAX_ID_LENGTH = 128;
const MAX_NAME_LENGTH = 100;
const MAX_TEXT_LENGTH = 1_000_000;
const MAX_SOURCE_CODE_LENGTH = 100;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TIME_OF_DAY_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------
// Aggregates
// ---------------------------------------------------------------------------

export interface WorkEntryContent {
  /** Periodic timestamp (InformationRegister.Работы.Period), canonical UTC, second precision. */
  readonly period: UtcTimestamp;
  /** Автор; opaque employee id via the composition-root Пользователи crosswalk. */
  readonly authorEmployeeId: string;
  /** Задача; null for the dump's task-less work entries. */
  readonly taskId: string | null;
  /** Клиент (Catalog.Контрагенты); must match the linked task client when a task is set. */
  readonly clientId: string;
  /** Инициатор (Catalog.СотрудникиКлиента), opaque id. */
  readonly initiatorId: string | null;
  /** Трудозатраты in whole minutes (Number 3,0, non-negative). */
  readonly minutes: bigint;
  /** Наименование (100). */
  readonly name: string;
  /** Описание (required in the dump). */
  readonly description: string;
  /** Начало time-of-day (HH:mm). */
  readonly startTime: string | null;
  /** Окончание time-of-day (HH:mm). */
  readonly endTime: string | null;
  /** СкрытьЗапись. */
  readonly hidden: boolean;
  /** Идентификатор (v8:UUID), the idempotent source key. */
  readonly sourceIdentifier: string;
  /** Optional external source code kept for migration traceability. */
  readonly sourceCode: string | null;
}

export interface WorkEntry extends WorkEntryContent {
  readonly id: string;
  readonly tenantId: string;
  readonly version: bigint;
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly deletedBy: string | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

/**
 * Permission-projected work entry. Clients always receive null payroll-adjacent
 * minutes/times and a null author/initiator/source; redactedFields names every
 * withheld field so the API can explain the projection.
 */
export interface WorkEntryView {
  readonly id: string;
  readonly period: UtcTimestamp;
  readonly authorEmployeeId: string | null;
  readonly taskId: string | null;
  readonly clientId: string;
  readonly initiatorId: string | null;
  readonly minutes: bigint | null;
  readonly name: string;
  readonly description: string | null;
  readonly startTime: string | null;
  readonly endTime: string | null;
  readonly hidden: boolean;
  readonly sourceIdentifier: string | null;
  readonly sourceCode: string | null;
  readonly version: bigint;
  readonly isDeleted: boolean;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
  readonly redactedFields: readonly string[];
}

export type WorkEntryWriteOperation =
  | "create"
  | "update"
  | "soft-delete"
  | "upsert"
  | "client-propagation";

export type WorkEntrySnapshot = Readonly<WorkEntryContent>;

export interface WorkEntryHistoryEntry {
  readonly id: string;
  readonly tenantId: string;
  readonly workEntryId: string;
  /** 1-based append-only sequence per work entry. */
  readonly sequence: number;
  readonly operation: WorkEntryWriteOperation;
  readonly actorId: string;
  readonly occurredAt: UtcTimestamp;
  readonly version: bigint;
  readonly before: WorkEntrySnapshot | null;
  readonly after: WorkEntrySnapshot;
}

export interface WorkEntryWriteResult {
  readonly workEntry: WorkEntryView;
  readonly history: WorkEntryHistoryEntry | null;
  readonly changed: boolean;
}

export interface WorkEntryUpsertResult extends WorkEntryWriteResult {
  readonly created: boolean;
}

export interface DailyReportLine {
  readonly lineNumber: number;
  readonly taskId: string | null;
  readonly taskNumber: string | null;
  readonly taskName: string;
  readonly status: TimeTrackingTaskStatus | null;
  readonly projectId: string | null;
  readonly executorEmployeeId: string | null;
  readonly responsibleEmployeeId: string | null;
  /** Sum of the visible work-entry minutes for the task (whole minutes). */
  readonly spentMinutes: bigint;
  readonly planMinutes: bigint;
  readonly factMinutes: bigint;
  /** Latest visible work-entry description for the task. */
  readonly comment: string | null;
}

export interface DailyWorkReport {
  readonly id: string;
  readonly tenantId: string;
  readonly employeeId: string;
  /** Canonical UTC day start that keys the report. */
  readonly reportDate: UtcTimestamp;
  /** 1C automatic 9-character numbering is deferred; the field stays null. */
  readonly number: string | null;
  readonly lines: readonly DailyReportLine[];
  readonly lineCount: number;
  readonly totalSpentMinutes: bigint;
  readonly totalPlanMinutes: bigint;
  readonly totalFactMinutes: bigint;
  readonly version: bigint;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface DailyReportWriteResult {
  readonly report: DailyWorkReport;
  readonly created: boolean;
  readonly changed: boolean;
}

export interface WorkloadTaskInput {
  readonly taskId: string;
  readonly status: TimeTrackingTaskStatus;
  readonly plannedExecutorMinutes: bigint;
}

export interface WorkloadTaskContribution {
  readonly taskId: string;
  readonly status: TimeTrackingTaskStatus;
  readonly factor: 60 | 300;
  readonly plannedExecutorMinutes: bigint;
  /** minutes * (300 / factor), the exact numerator over denominator 4500. */
  readonly weightedUnits: bigint;
}

export interface WorkloadComputation {
  /** Exact 5-decimal half-up string, matching Number(10,5). */
  readonly workload: string;
  readonly weightedUnits: bigint;
  readonly denominator: bigint;
  readonly taskCount: number;
  readonly plannedMinutes: bigint;
  readonly contributions: readonly WorkloadTaskContribution[];
  readonly skipped: readonly WorkloadFactorResolution[];
  readonly evidence: "CommonModules/ОбщийЗадачи/Ext/Module.bsl:565-596";
}

export interface WorkloadSnapshot {
  readonly id: string;
  readonly tenantId: string;
  readonly employeeId: string;
  readonly periodStart: UtcTimestamp;
  readonly periodEnd: UtcTimestamp;
  readonly workload: string;
  readonly weightedUnits: bigint;
  readonly plannedMinutes: bigint;
  readonly taskCount: number;
  readonly calculatedAt: UtcTimestamp;
  readonly version: bigint;
}

export interface EmployeeWorkload {
  readonly tenantId: string;
  readonly employeeId: string;
  readonly periodStart: UtcTimestamp;
  readonly periodEnd: UtcTimestamp;
  readonly workload: string;
  readonly plannedMinutes: bigint;
  readonly taskCount: number;
  readonly contributions: readonly WorkloadTaskContribution[];
  readonly skipped: readonly WorkloadFactorResolution[];
  /** Sum of the employee's visible work-entry minutes in the period (separate metric). */
  readonly periodWorkEntryMinutes: bigint;
  readonly calculatedAt: UtcTimestamp;
  readonly snapshot: WorkloadSnapshot | null;
  readonly evidence: "CommonModules/ОбщийЗадачи/Ext/Module.bsl:565-596";
}

export interface PlanFactTaskProjection {
  readonly taskId: string;
  readonly clientId: string;
  readonly status: TimeTrackingTaskStatus;
  readonly projectId: string | null;
  readonly projectName: string | null;
  readonly releaseId: string | null;
  readonly planResponsibleMinutes: bigint;
  readonly planExecutorMinutes: bigint;
  readonly factResponsibleMinutes: bigint;
  readonly factExecutorMinutes: bigint;
  readonly factAuthorMinutes: bigint;
  readonly clientTimeMinutes: bigint;
  readonly planMinutes: bigint;
  readonly factMinutes: bigint;
  readonly closedMinutes: bigint;
}

export interface PlanFactTotals {
  readonly taskCount: number;
  readonly planResponsibleMinutes: bigint;
  readonly planExecutorMinutes: bigint;
  readonly factResponsibleMinutes: bigint;
  readonly factExecutorMinutes: bigint;
  readonly factAuthorMinutes: bigint;
  readonly clientTimeMinutes: bigint;
  readonly planMinutes: bigint;
  readonly factMinutes: bigint;
  readonly closedMinutes: bigint;
  /** Documented presentation rounding: 2 decimals, half away from zero. */
  readonly planHours: string;
  readonly factHours: string;
  readonly closedHours: string;
}

export interface PlanFactProjection {
  readonly tasks: readonly PlanFactTaskProjection[];
  readonly totals: PlanFactTotals;
  readonly evidence: "Documents/Задача/Ext/ManagerModule.bsl:78-137";
}

export interface PlannedExecutorContribution {
  readonly taskId: string;
  readonly status: TimeTrackingTaskStatus;
  readonly plannedExecutorMinutes: bigint;
  /** null when the status has no confirmed factor (typed missing-factor result). */
  readonly factor: 60 | 300 | null;
  /** minutes / factor with the documented 5-decimal half-up rounding; null when missing. */
  readonly normalizedUnits: string | null;
  readonly missingFactor: boolean;
}

export interface PlannedExecutorProjection {
  readonly contributions: readonly PlannedExecutorContribution[];
  /** Sum of the factor-normalized units, 5 decimals (the inner term of the workload formula). */
  readonly plannedExecutorUnits: string;
  /** The confirmed workload value (units / 15), 5 decimals. */
  readonly workload: string;
  readonly taskCount: number;
  readonly missingFactorCount: number;
  readonly evidence: "CommonModules/ОбщийЗадачи/Ext/Module.bsl:565-596";
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export interface CreateWorkEntryInput {
  readonly period?: UtcTimestamp;
  readonly taskId?: string | null;
  readonly clientId: string;
  readonly initiatorId?: string | null;
  readonly minutes?: bigint | number | string;
  readonly name?: string;
  readonly description: string;
  readonly startTime?: string | null;
  readonly endTime?: string | null;
  readonly hidden?: boolean;
  readonly sourceIdentifier?: string;
  readonly sourceCode?: string | null;
}

export interface WorkEntryPatch {
  readonly period?: UtcTimestamp;
  readonly taskId?: string | null;
  readonly clientId?: string;
  readonly initiatorId?: string | null;
  readonly minutes?: bigint | number | string;
  readonly name?: string;
  readonly description?: string;
  readonly startTime?: string | null;
  readonly endTime?: string | null;
  readonly hidden?: boolean;
}

export interface UpdateWorkEntryInput {
  readonly workEntryId: string;
  readonly expectedVersion: bigint | number | string;
  readonly patch: WorkEntryPatch;
}

export interface SoftDeleteWorkEntryInput {
  readonly workEntryId: string;
  readonly expectedVersion: bigint | number | string;
}

export interface UpsertWorkEntryInput {
  readonly period: UtcTimestamp;
  readonly authorEmployeeId?: string;
  readonly taskId?: string | null;
  readonly clientId: string;
  readonly initiatorId?: string | null;
  readonly minutes: bigint | number | string;
  readonly name?: string;
  readonly description: string;
  readonly startTime?: string | null;
  readonly endTime?: string | null;
  readonly hidden?: boolean;
  readonly sourceIdentifier: string;
  readonly sourceCode?: string | null;
}

export interface ListWorkEntriesFilter {
  readonly employeeId?: string;
  readonly taskId?: string;
  readonly clientId?: string;
  readonly periodStart?: UtcTimestamp;
  readonly periodEnd?: UtcTimestamp;
  readonly includeDeleted?: boolean;
}

export interface GenerateDailyReportInput {
  /** Defaults to the actor's employee crosswalk. */
  readonly employeeId?: string;
  readonly reportDate: UtcTimestamp;
}

export interface WorkloadPeriodInput {
  readonly employeeId?: string;
  readonly periodStart: UtcTimestamp;
  readonly periodEnd: UtcTimestamp;
}

export interface PlanFactInput {
  readonly taskIds?: readonly string[];
  readonly clientId?: string;
  readonly projectId?: string;
  readonly releaseId?: string;
}

export interface TaskClientChangeCommand {
  readonly actor: TimeTrackingActor;
  readonly taskId: string;
  readonly previousClientId: string | null;
  readonly newClientId: string;
  readonly occurredAt?: UtcTimestamp;
}

export interface TaskClientChangeResult {
  readonly taskId: string;
  readonly previousClientId: string | null;
  readonly newClientId: string;
  readonly updatedWorkEntryIds: readonly string[];
  readonly unchangedWorkEntryIds: readonly string[];
  readonly historyEntryIds: readonly string[];
}

/** Typed cross-module port: M-022 calls propagate() inside its own task transaction. */
export interface TaskClientChangePort {
  readonly propagate: (
    transaction: TimeTrackingTransaction,
    command: TaskClientChangeCommand,
  ) => Promise<TaskClientChangeResult>;
}

// ---------------------------------------------------------------------------
// Ports and repositories
// ---------------------------------------------------------------------------

/** Narrow read-only projection of the M-022 task aggregate. */
export interface TimeTrackingTaskReference {
  readonly taskId: string;
  readonly clientId: string;
  readonly projectId: string | null;
  /** Document.Задача number (String, 11); null when the task has no number yet. */
  readonly sourceNumber: string | null;
  /** КраткоеОписание (100) used by the daily report line. */
  readonly name: string;
  readonly status: TimeTrackingTaskStatus;
  readonly responsibleEmployeeId: string | null;
  readonly executorEmployeeId: string | null;
  readonly authorEmployeeId: string | null;
  /** Planned/actual task times are whole minutes. */
  readonly plannedResponsibleMinutes: bigint;
  readonly plannedExecutorMinutes: bigint;
  readonly actualResponsibleMinutes: bigint;
  readonly actualExecutorMinutes: bigint;
  readonly actualAuthorMinutes: bigint;
  readonly clientTimeMinutes: bigint;
  readonly isDeleted: boolean;
}

export interface TimeTrackingTaskPort {
  readonly get: (input: {
    readonly tenantId: string;
    readonly taskId: string;
  }) => Promise<TimeTrackingTaskReference | null>;
  readonly listByExecutor: (input: {
    readonly tenantId: string;
    readonly employeeId: string;
  }) => Promise<readonly TimeTrackingTaskReference[]>;
  readonly listByClient: (input: {
    readonly tenantId: string;
    readonly clientId: string;
  }) => Promise<readonly TimeTrackingTaskReference[]>;
}

export interface TimeTrackingEmployeeReference {
  readonly employeeId: string;
}

export interface TimeTrackingEmployeePort {
  readonly get: (input: {
    readonly tenantId: string;
    readonly employeeId: string;
  }) => Promise<TimeTrackingEmployeeReference | null>;
}

export interface TimeTrackingClientPort {
  readonly exists: (input: {
    readonly tenantId: string;
    readonly clientId: string;
  }) => Promise<boolean>;
}

export interface TimeTrackingProjectReference {
  readonly projectId: string;
  readonly clientId: string;
  readonly name: string;
}

export interface TimeTrackingProjectPort {
  readonly get: (input: {
    readonly tenantId: string;
    readonly projectId: string;
  }) => Promise<TimeTrackingProjectReference | null>;
}

export interface TimeTrackingReleaseReference {
  readonly releaseId: string;
  readonly clientId: string;
  readonly taskId: string;
}

export interface TimeTrackingReleasePort {
  readonly getTaskRelease: (input: {
    readonly tenantId: string;
    readonly taskId: string;
  }) => Promise<TimeTrackingReleaseReference | null>;
}

export interface WorkEntryRepository {
  readonly findById: (id: string) => Promise<WorkEntry | null>;
  readonly findBySourceKey: (
    tenantId: string,
    sourceIdentifier: string,
  ) => Promise<WorkEntry | null>;
  readonly listByTenant: (tenantId: string) => Promise<readonly WorkEntry[]>;
  readonly listByTask: (
    tenantId: string,
    taskId: string,
  ) => Promise<readonly WorkEntry[]>;
  readonly listByClient: (
    tenantId: string,
    clientId: string,
  ) => Promise<readonly WorkEntry[]>;
  /**
   * Client-actor read: the adapter resolves the owning tenant from its scope
   * and returns the entries of this counterparty. Counterparty ids reused
   * across tenants fail closed.
   */
  readonly listByCounterparty: (
    clientId: string,
  ) => Promise<readonly WorkEntry[]>;
  readonly listByEmployeeWindow: (
    tenantId: string,
    employeeId: string,
    fromInclusive: UtcTimestamp,
    toExclusive: UtcTimestamp,
  ) => Promise<readonly WorkEntry[]>;
  readonly insert: (record: WorkEntry) => Promise<void>;
  readonly save: (record: WorkEntry, expectedVersion: bigint) => Promise<void>;
}

export interface WorkEntryHistoryRepository {
  readonly listByWorkEntry: (
    tenantId: string,
    workEntryId: string,
  ) => Promise<readonly WorkEntryHistoryEntry[]>;
  /** Append-only: implementations reject updates and duplicate sequences. */
  readonly append: (entry: WorkEntryHistoryEntry) => Promise<void>;
}

export interface DailyReportRepository {
  readonly findByEmployeeDay: (
    tenantId: string,
    employeeId: string,
    reportDate: UtcTimestamp,
  ) => Promise<DailyWorkReport | null>;
  readonly listByTenant: (tenantId: string) => Promise<readonly DailyWorkReport[]>;
  readonly insert: (record: DailyWorkReport) => Promise<void>;
  readonly save: (
    record: DailyWorkReport,
    expectedVersion: bigint,
  ) => Promise<void>;
}

export interface WorkloadSnapshotRepository {
  readonly find: (
    tenantId: string,
    employeeId: string,
    periodStart: UtcTimestamp,
    periodEnd: UtcTimestamp,
  ) => Promise<WorkloadSnapshot | null>;
  readonly listByEmployee: (
    tenantId: string,
    employeeId: string,
  ) => Promise<readonly WorkloadSnapshot[]>;
  readonly upsert: (record: WorkloadSnapshot) => Promise<void>;
}

export interface TimeTrackingRepositories {
  readonly workEntries: WorkEntryRepository;
  readonly workEntryHistory: WorkEntryHistoryRepository;
  readonly dailyReports: DailyReportRepository;
  readonly workloadSnapshots: WorkloadSnapshotRepository;
}

export interface TimeTrackingTransaction extends TimeTrackingRepositories {
  readonly id: string;
}

/** PostgreSQL-ready unit of work; services never hold a pool. */
export interface TimeTrackingTransactionManager {
  readonly run: <TResult>(
    operation: (transaction: TimeTrackingTransaction) => Promise<TResult>,
  ) => Promise<TResult>;
}

// ---------------------------------------------------------------------------
// Log markers (never include payloads, periods, minutes, ids or personal data)
// ---------------------------------------------------------------------------

export const TIME_TRACKING_LOG_MARKERS = Object.freeze({
  validateWorkEntry:
    "[TimeWorkTracking][WorkEntryService][BLOCK_VALIDATE_WORK_ENTRY]",
  createWorkEntry: "[TimeWorkTracking][WorkEntryService][BLOCK_CREATE_WORK_ENTRY]",
  updateWorkEntry: "[TimeWorkTracking][WorkEntryService][BLOCK_UPDATE_WORK_ENTRY]",
  softDeleteWorkEntry:
    "[TimeWorkTracking][WorkEntryService][BLOCK_SOFT_DELETE_WORK_ENTRY]",
  upsertWorkEntry: "[TimeWorkTracking][WorkEntryService][BLOCK_UPSERT_WORK_ENTRY]",
  appendSnapshot:
    "[TimeWorkTracking][WorkEntryHistoryService][BLOCK_APPEND_WORK_ENTRY_SNAPSHOT]",
  projectWorkEntry:
    "[TimeWorkTracking][WorkEntryService][BLOCK_PROJECT_WORK_ENTRY_VIEW]",
  generateDailyReport:
    "[TimeWorkTracking][DailyReportService][BLOCK_GENERATE_DAILY_REPORT]",
  calculateLoad:
    "[TimeWorkTracking][WorkloadCalculator][BLOCK_CALCULATE_LOAD]",
  aggregateTime:
    "[TimeWorkTracking][TimeProjectionService][BLOCK_AGGREGATE_TIME]",
  propagateClient:
    "[TimeWorkTracking][TaskClientChangePort][BLOCK_PROPAGATE_CLIENT]",
  commit: "[TimeWorkTracking][TimeTrackingUnitOfWork][BLOCK_COMMIT]",
  rollback: "[TimeWorkTracking][TimeTrackingUnitOfWork][BLOCK_ROLLBACK]",
  parityNotes: "[TimeWorkTracking][TimeTrackingParityNotes][BLOCK_PARITY_NOTES]",
});

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

function requirementRecord(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    failInvalid(field, "must be an object.");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) {
    failInvalid(field, "must be a plain object with own input fields only.");
  }
  const snapshot: Record<string, unknown> = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") {
      failInvalid(field, "must not contain symbol input fields.");
    }
    snapshot[key] = (value as Record<string, unknown>)[key];
  }
  return snapshot;
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function requireText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string") {
    failInvalid(field, "must be a string.");
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    failInvalid(field, "must be a non-empty string.");
  }
  if (trimmed !== value) {
    failInvalid(field, "must not have surrounding whitespace.");
  }
  if (
    value.length > maxLength ||
    CONTROL_CHARACTER_PATTERN.test(value)
  ) {
    failInvalid(field, "must be a bounded string without control characters.");
  }
  return value;
}

function nullableText(
  value: unknown,
  field: string,
  maxLength: number,
): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string") {
    failInvalid(field, "must be a string or null.");
  }
  if (value.length > maxLength || CONTROL_CHARACTER_PATTERN.test(value)) {
    failInvalid(field, "must be a bounded string without control characters.");
  }
  return value;
}

function requireId(value: unknown, field: string): string {
  return requireText(value, field, MAX_ID_LENGTH);
}

function nullableId(value: unknown, field: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return requireId(value, field);
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    failInvalid(field, "must be a boolean.");
  }
  return value;
}

function requireTimestamp(value: unknown, field: string): UtcTimestamp {
  try {
    return toUtcTimestamp(value);
  } catch {
    failInvalid(
      field,
      "must be a canonical ISO UTC timestamp ending in Z with millisecond precision.",
    );
  }
}

/** The register is periodic by Second; the period keeps whole-second precision. */
function normalizePeriod(value: unknown, field = "period"): UtcTimestamp {
  const timestamp = requireTimestamp(value, field);
  const milliseconds = Date.parse(timestamp);
  if (milliseconds % 1000 === 0) {
    return timestamp;
  }
  return toUtcTimestamp(new Date(Math.floor(milliseconds / 1000) * 1000));
}

function requireMinutes(
  value: unknown,
  field: string,
  max: bigint,
): bigint {
  if (typeof value === "bigint") {
    if (value < 0n || value > max) {
      failInvalid(field, `must be a whole number of minutes between 0 and ${max}.`);
    }
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      failInvalid(field, "must be a safe whole number of minutes.");
    }
    return requireMinutes(BigInt(value), field, max);
  }
  if (typeof value === "string") {
    if (!/^\d+$/.test(value)) {
      failInvalid(field, "must be a whole number of minutes.");
    }
    return requireMinutes(BigInt(value), field, max);
  }
  failInvalid(field, "must be a whole number of minutes.");
}

function requireWholeMinutes(value: unknown, field: string): bigint {
  return requireMinutes(value, field, WORK_ENTRY_MAX_MINUTES);
}

function requireTaskMinutes(value: unknown, field: string): bigint {
  return requireMinutes(value, field, MAX_TASK_MINUTES);
}

function requireTaskStatus(
  value: unknown,
  field: string,
): TimeTrackingTaskStatus {
  if (typeof value !== "string" || !TASK_STATUS_SET.has(value)) {
    failInvalid(field, "must be one of the canonical Enum.СтатусыЗадач values.");
  }
  return value as TimeTrackingTaskStatus;
}

function requireUuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    failInvalid(field, "must be a UUID.");
  }
  return value;
}


function requireTimeOfDay(value: unknown, field: string): string {
  if (typeof value !== "string" || !TIME_OF_DAY_PATTERN.test(value)) {
    failInvalid(field, "must be a time of day in HH:mm format.");
  }
  return value;
}

function nullableTimeOfDay(value: unknown, field: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return requireTimeOfDay(value, field);
}

function requireVersion(value: unknown): bigint {
  const version = requireMinutes(value, "expectedVersion", MAX_TASK_MINUTES);
  if (version < 1n) {
    failInvalid("expectedVersion", "must be at least 1.");
  }
  return version;
}


function requireList<T>(values: unknown, field: string): readonly T[] {
  if (!Array.isArray(values)) {
    failInvalid(field, "must be an array.");
  }
  return Object.freeze([...values]) as readonly T[];
}

function requireActor(value: unknown): TimeTrackingActor {
  const record = requirementRecord(value, "actor");
  const id = requireId(record["id"], "actor.id");
  const kind = record["kind"];
  if (kind !== "internal" && kind !== "client") {
    failInvalid("actor.kind", "must be internal or client.");
  }
  const employerId = requireId(record["employerId"], "actor.employerId");
  const employeeId = nullableId(record["employeeId"], "actor.employeeId");
  const rawRoles = record["roles"];
  if (!Array.isArray(rawRoles)) {
    failInvalid("actor.roles", "must be an array.");
  }
  const roles: string[] = [];
  for (const role of rawRoles) {
    roles.push(requireText(role, "actor.roles", 64));
  }
  const rawPermissions = record["permissions"];
  if (!Array.isArray(rawPermissions)) {
    failInvalid("actor.permissions", "must be an array.");
  }
  const permissions: string[] = [];
  for (const permission of rawPermissions) {
    if (
      typeof permission !== "string" ||
      !TIME_TRACKING_PERMISSION_SET.has(permission)
    ) {
      failPolicy(
        "actor.permissions contains a permission outside the canonical identity set.",
        "actor.permissions",
        "permission",
      );
    }
    permissions.push(permission);
  }
  return Object.freeze({
    id,
    kind,
    employerId,
    employeeId,
    roles: Object.freeze(roles),
    permissions: Object.freeze(permissions),
  });
}

function actorHasPermission(
  actor: TimeTrackingActor,
  permission: TimeTrackingPermission,
): boolean {
  if (actor.permissions.includes(permission)) {
    return true;
  }
  return actor.roles.some(
    (role) => ROLE_PERMISSIONS[role]?.includes(permission) === true,
  );
}

function requirePermission(
  actor: TimeTrackingActor,
  permission: TimeTrackingPermission,
): void {
  if (!actorHasPermission(actor, permission)) {
    failPolicy(
      `The ${permission} permission is required.`,
      "permission",
      permission,
    );
  }
}

function requireInternalActor(actor: TimeTrackingActor): string {
  if (actor.kind !== "internal") {
    failPolicy(
      "Time-tracking writes and payroll-adjacent projections require an internal actor.",
      "actor.kind",
      "actor-kind",
    );
  }
  return actor.employerId;
}

function requireAuthorEmployee(actor: TimeTrackingActor): string {
  const employeeId = actor.employeeId;
  if (employeeId === null || employeeId === undefined) {
    failInvalid(
      "actor.employeeId",
      "must identify the author's employee for a work-entry write.",
    );
  }
  return employeeId;
}

function logSafely(
  logger: DatabaseLogger,
  level: "info" | "warn" | "error",
  message: string,
): void {
  try {
    logger[level]?.(message);
  } catch {
    // Logging must never change transaction state or expose an injected error.
  }
}

// ---------------------------------------------------------------------------
// Pure formulas
// ---------------------------------------------------------------------------

function pow10(scale: number): bigint {
  let result = 1n;
  for (let index = 0; index < scale; index += 1) {
    result *= 10n;
  }
  return result;
}

/** Half-away-from-zero decimal formatting for non-negative scaled integers. */
function formatScaled(value: bigint, scale: number): string {
  const unit = pow10(scale);
  const whole = value / unit;
  const fraction = value % unit;
  if (scale === 0) {
    return whole.toString();
  }
  return `${whole.toString()}.${fraction.toString().padStart(scale, "0")}`;
}

/** Half-away-from-zero rounding of a non-negative a/b rational to a fixed scale. */
function roundRational(a: bigint, b: bigint, scale: number): bigint {
  if (a < 0n || b <= 0n) {
    failInvalid("scale", "must be a non-negative rational.");
  }
  const unit = pow10(scale);
  return (a * unit * 2n + b) / (b * 2n);
}

// START_CONTRACT: computeWorkload
// INPUTS: Task id/status/plannedExecutorMinutes triples; only the four confirmed workload statuses contribute.
// OUTPUTS: Exact weighted units over the 4500 denominator, a 5-decimal workload string, and typed missing-factor skips.
// ERRORS: TIMEWORKTRACKING_INVALID_INPUT for malformed task inputs.
// END_CONTRACT: computeWorkload
// START_BLOCK_CALCULATE_LOAD
export function computeWorkload(
  tasks: readonly WorkloadTaskInput[],
): WorkloadComputation {
  const contributions: WorkloadTaskContribution[] = [];
  const skipped: WorkloadFactorResolution[] = [];
  let weightedUnits = 0n;
  let plannedMinutes = 0n;
  for (const raw of requireList<WorkloadTaskInput>(tasks, "tasks")) {
    const record = requirementRecord(raw, "tasks[]");
    const taskId = requireId(record["taskId"], "tasks[].taskId");
    const status = requireTaskStatus(record["status"], "tasks[].status");
    const minutes = requireTaskMinutes(
      record["plannedExecutorMinutes"],
      "tasks[].plannedExecutorMinutes",
    );
    const factor = resolveWorkloadFactor(status);
    if (!factor.ok) {
      skipped.push(factor);
      continue;
    }
    const units = minutes * BigInt(300 / factor.factor);
    weightedUnits += units;
    plannedMinutes += minutes;
    contributions.push(
      Object.freeze({
        taskId,
        status,
        factor: factor.factor,
        plannedExecutorMinutes: minutes,
        weightedUnits: units,
      }),
    );
  }
  const denominator = 300n * BigInt(WORKLOAD_NORMALIZATION_DIVISOR);
  const scaled = roundRational(weightedUnits, denominator, WORKLOAD_DECIMAL_SCALE);
  return Object.freeze({
    workload: formatScaled(scaled, WORKLOAD_DECIMAL_SCALE),
    weightedUnits,
    denominator,
    taskCount: contributions.length,
    plannedMinutes,
    contributions: Object.freeze(contributions),
    skipped: Object.freeze(skipped),
    evidence: "CommonModules/ОбщийЗадачи/Ext/Module.bsl:565-596",
  });
}

// END_BLOCK_CALCULATE_LOAD
function statusIn(
  status: TimeTrackingTaskStatus,
  group: readonly TimeTrackingTaskStatus[],
): boolean {
  return group.includes(status);
}

// START_CONTRACT: computePlanFact
// INPUTS: Task projections; deleted tasks are excluded exactly as the manager query does.
// OUTPUTS: Exact status-group minute totals plus the confirmed /60 hour strings with documented 2-decimal rounding.
// ERRORS: TIMEWORKTRACKING_INVALID_INPUT for malformed task projections.
// END_CONTRACT: computePlanFact
// START_BLOCK_AGGREGATE_TIME
export function computePlanFact(
  tasks: readonly TimeTrackingTaskReference[],
): PlanFactTotals {
  let taskCount = 0;
  let planResponsibleMinutes = 0n;
  let planExecutorMinutes = 0n;
  let factResponsibleMinutes = 0n;
  let factExecutorMinutes = 0n;
  let factAuthorMinutes = 0n;
  let clientTimeMinutes = 0n;
  for (const raw of requireList<TimeTrackingTaskReference>(tasks, "tasks")) {
    const task = validateTaskReference(raw);
    if (task.isDeleted) {
      continue;
    }
    taskCount += 1;
    if (statusIn(task.status, PLAN_FACT_STATUS_GROUPS.planResponsible)) {
      planResponsibleMinutes += task.plannedResponsibleMinutes;
    }
    if (statusIn(task.status, PLAN_FACT_STATUS_GROUPS.planExecutor)) {
      planExecutorMinutes += task.plannedExecutorMinutes;
    }
    if (statusIn(task.status, PLAN_FACT_STATUS_GROUPS.factResponsible)) {
      factResponsibleMinutes += task.actualResponsibleMinutes;
    }
    if (statusIn(task.status, PLAN_FACT_STATUS_GROUPS.factExecutor)) {
      factExecutorMinutes += task.actualExecutorMinutes;
    }
    if (!statusIn(task.status, PLAN_FACT_STATUS_GROUPS.factAuthorExcluded)) {
      factAuthorMinutes += task.actualAuthorMinutes;
    }
    if (statusIn(task.status, PLAN_FACT_STATUS_GROUPS.clientTime)) {
      clientTimeMinutes += task.clientTimeMinutes;
    }
  }
  const planMinutes = planResponsibleMinutes + planExecutorMinutes;
  const factMinutes =
    factResponsibleMinutes +
    factExecutorMinutes +
    factAuthorMinutes +
    clientTimeMinutes;
  return Object.freeze({
    taskCount,
    planResponsibleMinutes,
    planExecutorMinutes,
    factResponsibleMinutes,
    factExecutorMinutes,
    factAuthorMinutes,
    clientTimeMinutes,
    planMinutes,
    factMinutes,
    closedMinutes: clientTimeMinutes,
    planHours: formatScaled(
      roundRational(planMinutes * 5n, 3n, 0),
      PLAN_FACT_HOUR_DECIMAL_SCALE,
    ),
    factHours: formatScaled(
      roundRational(factMinutes * 5n, 3n, 0),
      PLAN_FACT_HOUR_DECIMAL_SCALE,
    ),
    closedHours: formatScaled(
      roundRational(clientTimeMinutes * 5n, 3n, 0),
      PLAN_FACT_HOUR_DECIMAL_SCALE,
    ),
  });
}

// END_BLOCK_AGGREGATE_TIME
// START_CONTRACT: computePlannedExecutorUnits
// INPUTS: Task id/status/plannedExecutorMinutes triples.
// OUTPUTS: planned executor minutes / the confirmed status factor with 5-decimal half-up rounding, typed missing factors, and the derived workload.
// ERRORS: TIMEWORKTRACKING_INVALID_INPUT for malformed task inputs.
// END_CONTRACT: computePlannedExecutorUnits
export function computePlannedExecutorUnits(
  tasks: readonly WorkloadTaskInput[],
): PlannedExecutorProjection {
  const contributions: PlannedExecutorContribution[] = [];
  const computation = computeWorkload(tasks);
  for (const raw of requireList<WorkloadTaskInput>(tasks, "tasks")) {
    const record = requirementRecord(raw, "tasks[]");
    const taskId = requireId(record["taskId"], "tasks[].taskId");
    const status = requireTaskStatus(record["status"], "tasks[].status");
    const minutes = requireTaskMinutes(
      record["plannedExecutorMinutes"],
      "tasks[].plannedExecutorMinutes",
    );
    const factor = resolveWorkloadFactor(status);
    contributions.push(
      Object.freeze({
        taskId,
        status,
        plannedExecutorMinutes: minutes,
        factor: factor.ok ? factor.factor : null,
        normalizedUnits: factor.ok
          ? formatScaled(
              roundRational(minutes, BigInt(factor.factor), WORKLOAD_DECIMAL_SCALE),
              WORKLOAD_DECIMAL_SCALE,
            )
          : null,
        missingFactor: !factor.ok,
      }),
    );
  }
  return Object.freeze({
    contributions: Object.freeze(contributions),
    plannedExecutorUnits: formatScaled(
      roundRational(computation.weightedUnits, 300n, WORKLOAD_DECIMAL_SCALE),
      WORKLOAD_DECIMAL_SCALE,
    ),
    workload: computation.workload,
    taskCount: computation.taskCount,
    missingFactorCount: computation.skipped.length,
    evidence: "CommonModules/ОбщийЗадачи/Ext/Module.bsl:565-596",
  });
}

function validateTaskReference(
  value: unknown,
): TimeTrackingTaskReference {
  const record = requirementRecord(value, "task");
  return Object.freeze({
    taskId: requireId(record["taskId"], "task.taskId"),
    clientId: requireId(record["clientId"], "task.clientId"),
    projectId: nullableId(record["projectId"], "task.projectId"),
    sourceNumber: nullableText(record["sourceNumber"], "task.sourceNumber", 11),
    name: nullableText(record["name"], "task.name", MAX_NAME_LENGTH) ?? "",
    status: requireTaskStatus(record["status"], "task.status"),
    responsibleEmployeeId: nullableId(
      record["responsibleEmployeeId"],
      "task.responsibleEmployeeId",
    ),
    executorEmployeeId: nullableId(
      record["executorEmployeeId"],
      "task.executorEmployeeId",
    ),
    authorEmployeeId: nullableId(
      record["authorEmployeeId"],
      "task.authorEmployeeId",
    ),
    plannedResponsibleMinutes: requireTaskMinutes(
      record["plannedResponsibleMinutes"],
      "task.plannedResponsibleMinutes",
    ),
    plannedExecutorMinutes: requireTaskMinutes(
      record["plannedExecutorMinutes"],
      "task.plannedExecutorMinutes",
    ),
    actualResponsibleMinutes: requireTaskMinutes(
      record["actualResponsibleMinutes"],
      "task.actualResponsibleMinutes",
    ),
    actualExecutorMinutes: requireTaskMinutes(
      record["actualExecutorMinutes"],
      "task.actualExecutorMinutes",
    ),
    actualAuthorMinutes: requireTaskMinutes(
      record["actualAuthorMinutes"],
      "task.actualAuthorMinutes",
    ),
    clientTimeMinutes: requireTaskMinutes(
      record["clientTimeMinutes"],
      "task.clientTimeMinutes",
    ),
    isDeleted: requireBoolean(record["isDeleted"], "task.isDeleted"),
  });
}

// ---------------------------------------------------------------------------
// Projections and day helpers
// ---------------------------------------------------------------------------

function dayStartOf(period: UtcTimestamp): UtcTimestamp {
  return toUtcTimestamp(`${period.slice(0, 10)}T00:00:00.000Z`);
}

function dayEndOf(period: UtcTimestamp): UtcTimestamp {
  return toUtcTimestamp(
    new Date(Date.parse(dayStartOf(period)) + DAY_MS),
  );
}

function isSameUtcDay(left: UtcTimestamp, right: UtcTimestamp): boolean {
  return left.slice(0, 10) === right.slice(0, 10);
}

function workEntrySnapshot(entry: WorkEntry): WorkEntrySnapshot {
  return Object.freeze({
    period: entry.period,
    authorEmployeeId: entry.authorEmployeeId,
    taskId: entry.taskId,
    clientId: entry.clientId,
    initiatorId: entry.initiatorId,
    minutes: entry.minutes,
    name: entry.name,
    description: entry.description,
    startTime: entry.startTime,
    endTime: entry.endTime,
    hidden: entry.hidden,
    sourceIdentifier: entry.sourceIdentifier,
    sourceCode: entry.sourceCode,
  });
}

function snapshotOfContent(content: WorkEntryContent): WorkEntrySnapshot {
  return Object.freeze({ ...content });
}

function sameSnapshot(
  left: WorkEntrySnapshot,
  right: WorkEntrySnapshot,
): boolean {
  return (
    left.period === right.period &&
    left.authorEmployeeId === right.authorEmployeeId &&
    left.taskId === right.taskId &&
    left.clientId === right.clientId &&
    left.initiatorId === right.initiatorId &&
    left.minutes === right.minutes &&
    left.name === right.name &&
    left.description === right.description &&
    left.startTime === right.startTime &&
    left.endTime === right.endTime &&
    left.hidden === right.hidden &&
    left.sourceIdentifier === right.sourceIdentifier &&
    left.sourceCode === right.sourceCode
  );
}

const CLIENT_REDACTED_FIELDS = Object.freeze([
  "authorEmployeeId",
  "initiatorId",
  "minutes",
  "description",
  "startTime",
  "endTime",
  "hidden",
  "sourceIdentifier",
  "sourceCode",
]);

// START_CONTRACT: projectWorkEntry
// INPUTS: A committed work entry and the authorized actor.
// OUTPUTS: Internal view or a counterparty-scoped client view with payroll-adjacent fields nulled and listed.
// ERRORS: None; authorization already happened.
// END_CONTRACT: projectWorkEntry
// START_BLOCK_PROJECT_WORK_ENTRY_VIEW
export function projectWorkEntry(
  entry: WorkEntry,
  actor: TimeTrackingActor,
): WorkEntryView {
  if (actor.kind === "client") {
    return Object.freeze({
      id: entry.id,
      period: entry.period,
      authorEmployeeId: null,
      taskId: entry.taskId,
      clientId: entry.clientId,
      initiatorId: null,
      minutes: null,
      name: entry.name,
      description: null,
      startTime: null,
      endTime: null,
      hidden: false,
      sourceIdentifier: null,
      sourceCode: null,
      version: entry.version,
      isDeleted: entry.isDeleted,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      redactedFields: CLIENT_REDACTED_FIELDS,
    });
  }
  return Object.freeze({
    id: entry.id,
    period: entry.period,
    authorEmployeeId: entry.authorEmployeeId,
    taskId: entry.taskId,
    clientId: entry.clientId,
    initiatorId: entry.initiatorId,
    minutes: entry.minutes,
    name: entry.name,
    description: entry.description,
    startTime: entry.startTime,
    endTime: entry.endTime,
    hidden: entry.hidden,
    sourceIdentifier: entry.sourceIdentifier,
    sourceCode: entry.sourceCode,
    version: entry.version,
    isDeleted: entry.isDeleted,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    redactedFields: Object.freeze([]),
  });
}

// END_BLOCK_PROJECT_WORK_ENTRY_VIEW
// ---------------------------------------------------------------------------
// Parity notes (exported, never silently "fixed")
// ---------------------------------------------------------------------------

export interface TimeTrackingParityNote {
  readonly id: string;
  readonly summary: string;
  readonly bslEvidence: string;
  readonly activeBehaviour: string;
  readonly contradiction: string;
}

export const TIME_TRACKING_PARITY_NOTES: readonly TimeTrackingParityNote[] =
  Object.freeze([
    Object.freeze({
      id: "soft-delete-instead-of-hard-delete",
      summary: "The dump deletes a work entry by writing an empty record set.",
      bslEvidence:
        "InformationRegisters/Работы/Ext/ManagerModule.bsl:1-19",
      activeBehaviour:
        "M-026 requires soft deletion: deleted entries disappear from lists, aggregates and workload but the row and its history remain.",
      contradiction:
        "The dump has no deleted flag; business effects (entry no longer counts) are preserved, storage is not.",
    }),
    Object.freeze({
      id: "daily-report-source",
      summary: "The dump fills daily report lines from the task slice register, not from work entries.",
      bslEvidence:
        "Documents/ОтчетОРаботе/Forms/ФормаДокумента/Ext/Form/Module.bsl:8-63",
      activeBehaviour:
        "The M-026 report aggregates the module's visible work entries per employee/day and derives plan/fact from the task projection.",
      contradiction:
        "The dump's Задачи.СрезПоследних fill is a different data source; the M-026 contract explicitly owns work-entry daily aggregation.",
    }),
    Object.freeze({
      id: "employee-day-key",
      summary: "The dump keys the daily report on the server-local document day.",
      bslEvidence:
        "Documents/ОтчетОРаботе/Ext/ObjectModule.bsl:2-21; Forms/ФормаДокумента/Ext/Form/Module.bsl:76-98",
      activeBehaviour:
        "M-026 keys employee+day on the canonical UTC day because no business timezone is part of this module.",
      contradiction:
        "A server in a non-UTC timezone would bucket entries differently; timezone mapping is deferred to the composition root.",
    }),
    Object.freeze({
      id: "workload-period-scope",
      summary: "The confirmed workload query has no period filter.",
      bslEvidence: "CommonModules/ОбщийЗадачи/Ext/Module.bsl:565-596",
      activeBehaviour:
        "The factor-weighted workload keeps the dump's period-less scope over the executor's four open statuses; the requested period only scopes the separate work-entry minutes metric.",
      contradiction:
        "Treating the period as a task filter would change the confirmed number; it is not applied to the factor formula.",
    }),
    Object.freeze({
      id: "plan-fact-hour-rounding",
      summary: "The manager query returns unrounded decimal hours.",
      bslEvidence: "Documents/Задача/Ext/ManagerModule.bsl:78-137",
      activeBehaviour:
        "Exact plan/fact minutes are returned and hour strings are presented with 2 decimals, half away from zero.",
      contradiction:
        "The presentation rounding is explicit; consumers that need raw values use the minute totals.",
    }),
    Object.freeze({
      id: "workload-decimal-rounding",
      summary: "The workload register stores Number(10,5) while the BSL divides without rounding.",
      bslEvidence:
        "CommonModules/ОбщийЗадачи/Ext/Module.bsl:565-596; InformationRegisters/ЗагруженностьСотрудников.xml:69-85",
      activeBehaviour:
        "The exact rational is rounded half away from zero to 5 decimals, matching the register's stored precision.",
      contradiction:
        "Rounding beyond the register precision is not applied; the exact weighted units remain available.",
    }),
    Object.freeze({
      id: "period-change-guard",
      summary: "The dump refuses a period change larger than two days.",
      bslEvidence:
        "InformationRegisters/Работы/Forms/ФормаЗаписи/Ext/Form/Module.bsl:399-405",
      activeBehaviour:
        "An update whose period differs from the committed period by more than 172800 seconds is refused.",
      contradiction:
        "The guard lives in the form in the dump; M-026 enforces it on the server as a data invariant.",
    }),
    Object.freeze({
      id: "author-crosswalk",
      summary: "The register author is Catalog.Пользователи, while the module models an employee.",
      bslEvidence: "InformationRegisters/Работы.xml:499",
      activeBehaviour:
        "The author is an opaque employee id supplied by the composition root; no credentials or user record are stored.",
      contradiction:
        "The exact Пользователи/Сотрудники crosswalk is a composition-root concern and is deferred.",
    }),
    Object.freeze({
      id: "hidden-record-aggregation",
      summary: "The dump filters hidden work records only from the author's list view.",
      bslEvidence:
        "DataProcessors/ЗадачиМенеджера/Forms/Форма/Ext/Form.xml:4869-4874; InformationRegisters/Работы/Forms/ФормаЗаписи/Ext/Form/Module.bsl:278-300",
      activeBehaviour:
        "A hidden entry stays readable by its author but is excluded from daily report totals and workload metrics, so a manager reading an aggregate never sees hidden minutes.",
      contradiction:
        "The dump's list filter would show a hidden record to its author in an ad-hoc list; the module additionally keeps it out of persisted aggregates for consistent authorization.",
    }),
    Object.freeze({
      id: "client-time-visibility",
      summary: "The dump has no client-facing work-entry register view.",
      bslEvidence:
        "InformationRegisters/Работы.xml:499-677; Documents/Задача/Forms/ФормаДокументаКлиент/Ext/Form/Module.bsl",
      activeBehaviour:
        "Clients may read only their own counterparty's non-hidden entries with minutes, times, descriptions, author/initiator and source keys redacted; writes and workload are internal-only.",
      contradiction:
        "The redacted client projection is a security refinement consistent with M-003; it does not expose payroll-adjacent minutes.",
    }),
  ]);

// ---------------------------------------------------------------------------
// Service ports
// ---------------------------------------------------------------------------

export interface WorkEntryService {
  readonly create: (
    actor: TimeTrackingActor,
    input: CreateWorkEntryInput,
  ) => Promise<WorkEntryWriteResult>;
  readonly update: (
    actor: TimeTrackingActor,
    input: UpdateWorkEntryInput,
  ) => Promise<WorkEntryWriteResult>;
  readonly softDelete: (
    actor: TimeTrackingActor,
    input: SoftDeleteWorkEntryInput,
  ) => Promise<WorkEntryWriteResult>;
  readonly upsert: (
    actor: TimeTrackingActor,
    input: UpsertWorkEntryInput,
  ) => Promise<WorkEntryUpsertResult>;
  readonly get: (
    actor: TimeTrackingActor,
    workEntryId: string,
  ) => Promise<WorkEntryView>;
  readonly list: (
    actor: TimeTrackingActor,
    filter?: ListWorkEntriesFilter,
  ) => Promise<readonly WorkEntryView[]>;
  readonly history: (
    actor: TimeTrackingActor,
    workEntryId: string,
  ) => Promise<readonly WorkEntryHistoryEntry[]>;
}

export interface DailyReportService {
  readonly generate: (
    actor: TimeTrackingActor,
    input: GenerateDailyReportInput,
  ) => Promise<DailyReportWriteResult>;
  readonly get: (
    actor: TimeTrackingActor,
    input: GenerateDailyReportInput,
  ) => Promise<DailyWorkReport | null>;
  readonly list: (
    actor: TimeTrackingActor,
    options?: {
      readonly employeeId?: string;
      readonly from?: UtcTimestamp;
      readonly to?: UtcTimestamp;
    },
  ) => Promise<readonly DailyWorkReport[]>;
}

export interface WorkloadCalculator {
  readonly calculate: (
    actor: TimeTrackingActor,
    input: WorkloadPeriodInput,
  ) => Promise<EmployeeWorkload>;
  /** Computes and persists the separate workload snapshot (the dump's register write). */
  readonly refresh: (
    actor: TimeTrackingActor,
    input: WorkloadPeriodInput,
  ) => Promise<EmployeeWorkload>;
  readonly getSnapshot: (
    actor: TimeTrackingActor,
    input: WorkloadPeriodInput,
  ) => Promise<WorkloadSnapshot | null>;
  readonly resolveFactor: (status: unknown) => WorkloadFactorResolution;
}

export interface TimeProjectionService {
  readonly project: (
    actor: TimeTrackingActor,
    input: PlanFactInput,
  ) => Promise<PlanFactProjection>;
  /** Planned executor minutes divided by the confirmed status-specific factor. */
  readonly projectPlannedExecutor: (
    actor: TimeTrackingActor,
    input: PlanFactInput,
  ) => Promise<PlannedExecutorProjection>;
}

export interface TaskClientChangeService extends TaskClientChangePort {
  /** Opens its own transaction; M-022 uses propagate() inside the task transaction instead. */
  readonly apply: (
    command: TaskClientChangeCommand,
  ) => Promise<TaskClientChangeResult>;
}

export interface TimeTrackingDependencies {
  readonly transactions: TimeTrackingTransactionManager;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly ids: IdGenerator;
  readonly tasks: TimeTrackingTaskPort;
  readonly employees: TimeTrackingEmployeePort;
  readonly clients: TimeTrackingClientPort;
  readonly projects: TimeTrackingProjectPort;
  readonly releases: TimeTrackingReleasePort;
}

export interface TimeTracking {
  readonly workEntries: WorkEntryService;
  readonly dailyReports: DailyReportService;
  readonly workload: WorkloadCalculator;
  readonly planFact: TimeProjectionService;
  readonly clientChange: TaskClientChangeService;
}

// ---------------------------------------------------------------------------
// Input parsing
// ---------------------------------------------------------------------------

interface ParsedCreateWorkEntry {
  readonly period: UtcTimestamp | null;
  readonly taskId: string | null;
  readonly clientId: string;
  readonly initiatorId: string | null;
  readonly minutes: bigint;
  readonly name: string;
  readonly description: string;
  readonly startTime: string | null;
  readonly endTime: string | null;
  readonly hidden: boolean;
  readonly sourceIdentifier: string | null;
  readonly sourceCode: string | null;
}

interface ParsedUpsertWorkEntry {
  readonly period: UtcTimestamp;
  readonly authorEmployeeId: string | null;
  readonly taskId: string | null;
  readonly clientId: string;
  readonly initiatorId: string | null;
  readonly minutes: bigint;
  readonly name: string;
  readonly description: string;
  readonly startTime: string | null;
  readonly endTime: string | null;
  readonly hidden: boolean;
  readonly sourceIdentifier: string;
  readonly sourceCode: string | null;
}

interface ParsedWorkEntryPatch {
  period?: UtcTimestamp;
  taskId?: string | null;
  clientId?: string;
  initiatorId?: string | null;
  minutes?: bigint;
  name?: string;
  description?: string;
  startTime?: string | null;
  endTime?: string | null;
  hidden?: boolean;
}

// START_BLOCK_VALIDATE_WORK_ENTRY
function parseCreateWorkEntry(value: unknown): ParsedCreateWorkEntry {
  const record = requirementRecord(value, "input");
  return Object.freeze({
    period: hasOwn(record, "period")
      ? normalizePeriod(record["period"], "input.period")
      : null,
    taskId: hasOwn(record, "taskId")
      ? nullableId(record["taskId"], "input.taskId")
      : null,
    clientId: requireId(record["clientId"], "input.clientId"),
    initiatorId: hasOwn(record, "initiatorId")
      ? nullableId(record["initiatorId"], "input.initiatorId")
      : null,
    minutes: hasOwn(record, "minutes")
      ? requireWholeMinutes(record["minutes"], "input.minutes")
      : 1n,
    name: hasOwn(record, "name")
      ? nullableText(record["name"], "input.name", MAX_NAME_LENGTH) ?? ""
      : "",
    description: requireText(
      record["description"],
      "input.description",
      MAX_TEXT_LENGTH,
    ),
    startTime: hasOwn(record, "startTime")
      ? nullableTimeOfDay(record["startTime"], "input.startTime")
      : null,
    endTime: hasOwn(record, "endTime")
      ? nullableTimeOfDay(record["endTime"], "input.endTime")
      : null,
    hidden: hasOwn(record, "hidden")
      ? requireBoolean(record["hidden"], "input.hidden")
      : false,
    sourceIdentifier: hasOwn(record, "sourceIdentifier")
      ? requireUuid(record["sourceIdentifier"], "input.sourceIdentifier")
      : null,
    sourceCode: hasOwn(record, "sourceCode")
      ? nullableText(
          record["sourceCode"],
          "input.sourceCode",
          MAX_SOURCE_CODE_LENGTH,
        )
      : null,
  });
}

function parseUpsertWorkEntry(value: unknown): ParsedUpsertWorkEntry {
  const record = requirementRecord(value, "input");
  return Object.freeze({
    period: normalizePeriod(record["period"], "input.period"),
    authorEmployeeId: hasOwn(record, "authorEmployeeId")
      ? nullableId(record["authorEmployeeId"], "input.authorEmployeeId")
      : null,
    taskId: hasOwn(record, "taskId")
      ? nullableId(record["taskId"], "input.taskId")
      : null,
    clientId: requireId(record["clientId"], "input.clientId"),
    initiatorId: hasOwn(record, "initiatorId")
      ? nullableId(record["initiatorId"], "input.initiatorId")
      : null,
    minutes: requireWholeMinutes(record["minutes"], "input.minutes"),
    name: hasOwn(record, "name")
      ? nullableText(record["name"], "input.name", MAX_NAME_LENGTH) ?? ""
      : "",
    description: requireText(
      record["description"],
      "input.description",
      MAX_TEXT_LENGTH,
    ),
    startTime: hasOwn(record, "startTime")
      ? nullableTimeOfDay(record["startTime"], "input.startTime")
      : null,
    endTime: hasOwn(record, "endTime")
      ? nullableTimeOfDay(record["endTime"], "input.endTime")
      : null,
    hidden: hasOwn(record, "hidden")
      ? requireBoolean(record["hidden"], "input.hidden")
      : false,
    sourceIdentifier: requireUuid(
      record["sourceIdentifier"],
      "input.sourceIdentifier",
    ),
    sourceCode: hasOwn(record, "sourceCode")
      ? nullableText(
          record["sourceCode"],
          "input.sourceCode",
          MAX_SOURCE_CODE_LENGTH,
        )
      : null,
  });
}

function parseWorkEntryPatch(value: unknown): ParsedWorkEntryPatch {
  const record = requirementRecord(value, "patch");
  const patch: ParsedWorkEntryPatch = {};
  if (hasOwn(record, "period")) {
    patch.period = normalizePeriod(record["period"], "patch.period");
  }
  if (hasOwn(record, "taskId")) {
    patch.taskId = nullableId(record["taskId"], "patch.taskId");
  }
  if (hasOwn(record, "clientId")) {
    patch.clientId = requireId(record["clientId"], "patch.clientId");
  }
  if (hasOwn(record, "initiatorId")) {
    patch.initiatorId = nullableId(record["initiatorId"], "patch.initiatorId");
  }
  if (hasOwn(record, "minutes")) {
    patch.minutes = requireWholeMinutes(record["minutes"], "patch.minutes");
  }
  if (hasOwn(record, "name")) {
    patch.name =
      nullableText(record["name"], "patch.name", MAX_NAME_LENGTH) ?? "";
  }
  if (hasOwn(record, "description")) {
    patch.description = requireText(
      record["description"],
      "patch.description",
      MAX_TEXT_LENGTH,
    );
  }
  if (hasOwn(record, "startTime")) {
    patch.startTime = nullableTimeOfDay(
      record["startTime"],
      "patch.startTime",
    );
  }
  if (hasOwn(record, "endTime")) {
    patch.endTime = nullableTimeOfDay(record["endTime"], "patch.endTime");
  }
  if (hasOwn(record, "hidden")) {
    patch.hidden = requireBoolean(record["hidden"], "patch.hidden");
  }
  return Object.freeze(patch);
}

function parseTaskClientChangeCommand(
  value: unknown,
): TaskClientChangeCommand {
  const record = requirementRecord(value, "command");
  const base = {
    actor: requireActor(record["actor"]),
    taskId: requireId(record["taskId"], "command.taskId"),
    previousClientId: nullableId(
      record["previousClientId"],
      "command.previousClientId",
    ),
    newClientId: requireId(record["newClientId"], "command.newClientId"),
  };
  if (hasOwn(record, "occurredAt")) {
    return Object.freeze({
      ...base,
      occurredAt: requireTimestamp(record["occurredAt"], "command.occurredAt"),
    });
  }
  return Object.freeze(base);
}

// END_BLOCK_VALIDATE_WORK_ENTRY

// ---------------------------------------------------------------------------
// Transaction and cross-reference helpers
// ---------------------------------------------------------------------------

async function runInTransaction<TResult>(
  runtime: TimeTrackingDependencies,
  operation: (transaction: TimeTrackingTransaction) => Promise<TResult>,
): Promise<TResult> {
  try {
    return await runtime.transactions.run(operation);
  } catch (error) {
    if (error instanceof TimeTrackingError) {
      throw error;
    }
    throw new TimeTrackingError(
      "TIMEWORKTRACKING_TRANSACTION_FAILED",
      "The time-tracking transaction failed.",
      { cause: error },
    );
  }
}

async function requireEmployee(
  runtime: TimeTrackingDependencies,
  tenantId: string,
  employeeId: string,
  field: string,
): Promise<void> {
  const employee = await runtime.employees.get({ tenantId, employeeId });
  if (employee === null) {
    failUnknownReference(field, "employee");
  }
}

async function resolveTaskAndClient(
  runtime: TimeTrackingDependencies,
  tenantId: string,
  taskId: string | null,
  clientId: string,
  clientProvided: boolean,
  clientField = "clientId",
): Promise<{ readonly task: TimeTrackingTaskReference | null; readonly clientId: string }> {
  let task: TimeTrackingTaskReference | null = null;
  let resolvedClientId = clientId;
  if (taskId !== null) {
    task = await runtime.tasks.get({ tenantId, taskId });
    if (task === null || task.isDeleted) {
      failUnknownReference("taskId", "task");
    }
    if (clientProvided && clientId !== task.clientId) {
      failInvalid(
        clientField,
        "must match the linked task client; the dump locks the client once a task is chosen.",
      );
    }
    resolvedClientId = task.clientId;
  }
  const exists = await runtime.clients.exists({
    tenantId,
    clientId: resolvedClientId,
  });
  if (!exists) {
    failUnknownReference(clientField, "client");
  }
  return { task, clientId: resolvedClientId };
}

// START_BLOCK_APPEND_WORK_ENTRY_SNAPSHOT
async function appendWorkEntryHistory(
  runtime: TimeTrackingDependencies,
  transaction: TimeTrackingTransaction,
  entry: WorkEntry,
  operation: WorkEntryWriteOperation,
  actorId: string,
  occurredAt: UtcTimestamp,
  before: WorkEntryContent | null,
): Promise<WorkEntryHistoryEntry> {
  const existing = await transaction.workEntryHistory.listByWorkEntry(
    entry.tenantId,
    entry.id,
  );
  const history: WorkEntryHistoryEntry = Object.freeze({
    id: requireId(runtime.ids(), "historyId"),
    tenantId: entry.tenantId,
    workEntryId: entry.id,
    sequence: existing.length + 1,
    operation,
    actorId,
    occurredAt,
    version: entry.version,
    before: before === null ? null : snapshotOfContent(before),
    after: workEntrySnapshot(entry),
  });
  await transaction.workEntryHistory.append(history);
  logSafely(
    runtime.logger,
    "info",
    `${TIME_TRACKING_LOG_MARKERS.appendSnapshot} Snapshot appended.`,
  );
  return history;
}

// END_BLOCK_APPEND_WORK_ENTRY_SNAPSHOT
function nowOf(runtime: TimeTrackingDependencies): UtcTimestamp {
  return requireTimestamp(runtime.clock.now(), "clock.now");
}

function canSeeHidden(
  actor: TimeTrackingActor,
  entry: WorkEntry,
): boolean {
  if (actor.kind === "client") {
    return false;
  }
  return (
    actor.employeeId !== null &&
    actor.employeeId !== undefined &&
    actor.employeeId === entry.authorEmployeeId
  );
}

function assertWorkEntryVisible(
  actor: TimeTrackingActor,
  entry: WorkEntry,
): void {
  if (actor.kind === "client") {
    if (entry.clientId !== actor.employerId || entry.isDeleted) {
      failNotFound("work entry");
    }
    if (entry.hidden) {
      failNotFound("work entry");
    }
    return;
  }
  if (entry.tenantId !== actor.employerId || entry.isDeleted) {
    failNotFound("work entry");
  }
  if (entry.hidden && !canSeeHidden(actor, entry)) {
    failNotFound("work entry");
  }
}

function assertWorkEntryWritable(
  actor: TimeTrackingActor,
  entry: WorkEntry,
): void {
  if (entry.isDeleted) {
    failNotFound("work entry");
  }
  if (entry.hidden && !canSeeHidden(actor, entry)) {
    failNotFound("work entry");
  }
  const isAuthor =
    actor.employeeId !== null &&
    actor.employeeId !== undefined &&
    actor.employeeId === entry.authorEmployeeId;
  if (
    !isAuthor &&
    !actorHasPermission(actor, TIME_TRACKING_PERMISSION_POLICY.fullRights)
  ) {
    failPolicy(
      "Only the work-entry author may modify the entry.",
      "actor",
      "author-only",
    );
  }
}

async function assertWorkEntryUnlocked(
  runtime: TimeTrackingDependencies,
  actor: TimeTrackingActor,
  transaction: TimeTrackingTransaction,
  entry: WorkEntry,
): Promise<void> {
  if (entry.taskId === null) {
    return;
  }
  const task = await runtime.tasks.get({
    tenantId: entry.tenantId,
    taskId: entry.taskId,
  });
  if (task === null) {
    return;
  }
  void transaction;
  if (
    task.status === TIME_TRACKING_LOCKING_TASK_STATUS &&
    !actorHasPermission(actor, TIME_TRACKING_PERMISSION_POLICY.fullRights)
  ) {
    failPolicy(
      "A work entry linked to a task in status Сделано is read-only.",
      "taskId",
      "task-locked",
    );
  }
}

function requireEmployeeScope(
  actor: TimeTrackingActor,
  requestedEmployeeId: string | undefined,
): string {
  requireInternalActor(actor);
  const employeeId = requestedEmployeeId ?? actor.employeeId ?? null;
  if (employeeId === null) {
    failInvalid(
      "employeeId",
      "must be supplied when the actor has no employee crosswalk.",
    );
  }
  const isSelf = actor.employeeId === employeeId;
  if (isSelf) {
    requirePermission(actor, TIME_TRACKING_PERMISSION_POLICY.read);
  } else {
    requirePermission(actor, TIME_TRACKING_PERMISSION_POLICY.workload);
  }
  return employeeId;
}

function requireWholePeriod(input: WorkloadPeriodInput): {
  readonly periodStart: UtcTimestamp;
  readonly periodEnd: UtcTimestamp;
} {
  const record = requirementRecord(input, "input");
  const periodStart = requireTimestamp(record["periodStart"], "input.periodStart");
  const periodEnd = requireTimestamp(record["periodEnd"], "input.periodEnd");
  if (Date.parse(periodEnd) <= Date.parse(periodStart)) {
    failInvalid("periodEnd", "must be later than periodStart.");
  }
  return { periodStart, periodEnd };
}

// ---------------------------------------------------------------------------
// Daily report construction
// ---------------------------------------------------------------------------

function compareText(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

interface WorkEntryGroup {
  readonly taskId: string | null;
  readonly entries: readonly WorkEntry[];
}

function groupEntriesByTask(
  entries: readonly WorkEntry[],
): readonly WorkEntryGroup[] {
  const groups = new Map<string, WorkEntry[]>();
  for (const entry of entries) {
    const key = entry.taskId === null ? "\u0000none" : `\u0000task:${entry.taskId}`;
    const bucket = groups.get(key);
    if (bucket === undefined) {
      groups.set(key, [entry]);
    } else {
      bucket.push(entry);
    }
  }
  const result: WorkEntryGroup[] = [];
  for (const bucket of groups.values()) {
    const sorted = [...bucket].sort((left, right) => {
      const byPeriod = compareText(left.period, right.period);
      return byPeriod !== 0 ? byPeriod : compareText(left.id, right.id);
    });
    result.push(
      Object.freeze({
        taskId: sorted[0]?.taskId ?? null,
        entries: Object.freeze(sorted),
      }),
    );
  }
  return Object.freeze(
    result.sort((left, right) => {
      if (left.taskId === null) {
        return right.taskId === null ? 0 : 1;
      }
      if (right.taskId === null) {
        return -1;
      }
      return compareText(left.taskId, right.taskId);
    }),
  );
}

async function buildDailyReportLines(
  runtime: TimeTrackingDependencies,
  tenantId: string,
  entries: readonly WorkEntry[],
): Promise<{
  readonly lines: readonly DailyReportLine[];
  readonly totalSpentMinutes: bigint;
  readonly totalPlanMinutes: bigint;
  readonly totalFactMinutes: bigint;
}> {
  const lines: DailyReportLine[] = [];
  let totalSpentMinutes = 0n;
  let totalPlanMinutes = 0n;
  let totalFactMinutes = 0n;
  const groups = groupEntriesByTask(entries);
  let lineNumber = 0;
  for (const group of groups) {
    lineNumber += 1;
    let spentMinutes = 0n;
    for (const entry of group.entries) {
      spentMinutes += entry.minutes;
    }
    const latest = group.entries[group.entries.length - 1];
    const task =
      group.taskId === null
        ? null
        : await runtime.tasks.get({ tenantId, taskId: group.taskId });
    const totals =
      task === null ? null : computePlanFact([task]);
    const planMinutes = totals === null ? 0n : totals.planMinutes;
    const factMinutes = totals === null ? 0n : totals.factMinutes;
    totalSpentMinutes += spentMinutes;
    totalPlanMinutes += planMinutes;
    totalFactMinutes += factMinutes;
    lines.push(
      Object.freeze({
        lineNumber,
        taskId: group.taskId,
        taskNumber: task === null ? null : task.sourceNumber,
        taskName: task === null ? latest?.name ?? "" : task.name,
        status: task === null ? null : task.status,
        projectId: task === null ? null : task.projectId,
        executorEmployeeId: task === null ? null : task.executorEmployeeId,
        responsibleEmployeeId:
          task === null ? null : task.responsibleEmployeeId,
        spentMinutes,
        planMinutes,
        factMinutes,
        comment:
          latest !== undefined && latest.description.length > 0
            ? latest.description
            : null,
      }),
    );
  }
  return {
    lines: Object.freeze(lines),
    totalSpentMinutes,
    totalPlanMinutes,
    totalFactMinutes,
  };
}

function sameDailyReportContent(
  report: DailyWorkReport,
  lines: readonly DailyReportLine[],
  totalSpentMinutes: bigint,
  totalPlanMinutes: bigint,
  totalFactMinutes: bigint,
): boolean {
  if (
    report.lines.length !== lines.length ||
    report.totalSpentMinutes !== totalSpentMinutes ||
    report.totalPlanMinutes !== totalPlanMinutes ||
    report.totalFactMinutes !== totalFactMinutes ||
    report.lineCount !== lines.length
  ) {
    return false;
  }
  for (let index = 0; index < lines.length; index += 1) {
    const left = report.lines[index];
    const right = lines[index];
    if (
      left === undefined ||
      right === undefined ||
      left.lineNumber !== right.lineNumber ||
      left.taskId !== right.taskId ||
      left.taskNumber !== right.taskNumber ||
      left.taskName !== right.taskName ||
      left.status !== right.status ||
      left.projectId !== right.projectId ||
      left.executorEmployeeId !== right.executorEmployeeId ||
      left.responsibleEmployeeId !== right.responsibleEmployeeId ||
      left.spentMinutes !== right.spentMinutes ||
      left.planMinutes !== right.planMinutes ||
      left.factMinutes !== right.factMinutes ||
      left.comment !== right.comment
    ) {
      return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Work entry service
// ---------------------------------------------------------------------------

let generatedSourceSequence = 0;

/**
 * Creates a UUID-shaped source identifier for API-created entries when the
 * caller supplies none. Migration/composition code should always pass the
 * dump's Идентификатор instead. No Node-only crypto import is used.
 */
function generateSourceIdentifier(): string {
  generatedSourceSequence += 1;
  const suffix = generatedSourceSequence
    .toString(16)
    .padStart(12, "0")
    .slice(-12);
  return `00000000-0000-4000-8000-${suffix}`;
}

// START_BLOCK_APPLY_WORK_ENTRY_WRITE
function createWorkEntryService(
  runtime: TimeTrackingDependencies,
): WorkEntryService {
  const loadReadable = async (
    transaction: TimeTrackingTransaction,
    actor: TimeTrackingActor,
    workEntryId: string,
  ): Promise<WorkEntry> => {
    const entry = await transaction.workEntries.findById(workEntryId);
    if (entry === null) {
      failNotFound("work entry");
    }
    assertWorkEntryVisible(actor, entry);
    return entry;
  };

  return Object.freeze<WorkEntryService>({
    create: async (actorValue, inputValue) => {
      const actor = requireActor(actorValue);
      const tenantId = requireInternalActor(actor);
      requirePermission(actor, TIME_TRACKING_PERMISSION_POLICY.write);
      const authorEmployeeId = requireAuthorEmployee(actor);
      const input = parseCreateWorkEntry(inputValue);
      return runInTransaction(runtime, async (transaction) => {
        await requireEmployee(
          runtime,
          tenantId,
          authorEmployeeId,
          "authorEmployeeId",
        );
        if (input.initiatorId !== null) {
          await requireEmployee(
            runtime,
            tenantId,
            input.initiatorId,
            "initiatorId",
          );
        }
        const link = await resolveTaskAndClient(
          runtime,
          tenantId,
          input.taskId,
          input.clientId,
          true,
        );
        const now = nowOf(runtime);
        const content: WorkEntryContent = {
          period: input.period ?? normalizePeriod(now),
          authorEmployeeId,
          taskId: input.taskId,
          clientId: link.clientId,
          initiatorId: input.initiatorId,
          minutes: input.minutes,
          name: input.name,
          description: input.description,
          startTime: input.startTime,
          endTime: input.endTime,
          hidden: input.hidden,
          sourceIdentifier:
            input.sourceIdentifier ?? generateSourceIdentifier(),
          sourceCode: input.sourceCode,
        };
        const record: WorkEntry = Object.freeze({
          ...content,
          id: requireId(runtime.ids(), "id"),
          tenantId,
          version: 1n,
          isDeleted: false,
          deletedAt: null,
          deletedBy: null,
          createdAt: now,
          updatedAt: now,
        });
        await transaction.workEntries.insert(record);
        const history = await appendWorkEntryHistory(
          runtime,
          transaction,
          record,
          "create",
          actor.id,
          now,
          null,
        );
        logSafely(
          runtime.logger,
          "info",
          `${TIME_TRACKING_LOG_MARKERS.createWorkEntry} Work entry created.`,
        );
        return Object.freeze({
          workEntry: projectWorkEntry(record, actor),
          history,
          changed: true,
        });
      });
    },

    update: async (actorValue, inputValue) => {
      const actor = requireActor(actorValue);
      const tenantId = requireInternalActor(actor);
      requirePermission(actor, TIME_TRACKING_PERMISSION_POLICY.write);
      const record = requirementRecord(inputValue, "input");
      const workEntryId = requireId(record["workEntryId"], "input.workEntryId");
      const expectedVersion = requireVersion(record["expectedVersion"]);
      const patch = parseWorkEntryPatch(record["patch"]);
      return runInTransaction(runtime, async (transaction) => {
        const entry = await loadReadable(transaction, actor, workEntryId);
        if (entry.tenantId !== tenantId) {
          failNotFound("work entry");
        }
        assertWorkEntryWritable(actor, entry);
        await assertWorkEntryUnlocked(runtime, actor, transaction, entry);
        const nextPeriod = patch.period ?? entry.period;
        if (patch.period !== undefined) {
          const delta = Math.abs(
            Date.parse(patch.period) - Date.parse(entry.period),
          );
          if (delta > WORK_ENTRY_PERIOD_CHANGE_LIMIT_MS) {
            failInvalid(
              "patch.period",
              "must stay within two days of the committed period.",
            );
          }
        }
        const nextTaskId =
          patch.taskId !== undefined ? patch.taskId : entry.taskId;
        const clientProvided = patch.clientId !== undefined;
        const requestedClientId = patch.clientId ?? entry.clientId;
        const link = await resolveTaskAndClient(
          runtime,
          tenantId,
          nextTaskId,
          requestedClientId,
          clientProvided,
          "patch.clientId",
        );
        const nextInitiatorId =
          patch.initiatorId !== undefined
            ? patch.initiatorId
            : entry.initiatorId;
        if (
          patch.initiatorId !== undefined &&
          patch.initiatorId !== null
        ) {
          await requireEmployee(
            runtime,
            tenantId,
            patch.initiatorId,
            "patch.initiatorId",
          );
        }
        const content: WorkEntryContent = {
          period: nextPeriod,
          authorEmployeeId: entry.authorEmployeeId,
          taskId: nextTaskId,
          clientId: link.clientId,
          initiatorId: nextInitiatorId,
          minutes: patch.minutes ?? entry.minutes,
          name: patch.name ?? entry.name,
          description: patch.description ?? entry.description,
          startTime: patch.startTime !== undefined ? patch.startTime : entry.startTime,
          endTime: patch.endTime !== undefined ? patch.endTime : entry.endTime,
          hidden: patch.hidden ?? entry.hidden,
          sourceIdentifier: entry.sourceIdentifier,
          sourceCode: entry.sourceCode,
        };
        if (sameSnapshot(snapshotOfContent(content), workEntrySnapshot(entry))) {
          return Object.freeze({
            workEntry: projectWorkEntry(entry, actor),
            history: null,
            changed: false,
          });
        }
        const now = nowOf(runtime);
        const updated: WorkEntry = Object.freeze({
          ...content,
          id: entry.id,
          tenantId: entry.tenantId,
          version: entry.version + 1n,
          isDeleted: entry.isDeleted,
          deletedAt: entry.deletedAt,
          deletedBy: entry.deletedBy,
          createdAt: entry.createdAt,
          updatedAt: now,
        });
        await transaction.workEntries.save(updated, expectedVersion);
        const history = await appendWorkEntryHistory(
          runtime,
          transaction,
          updated,
          "update",
          actor.id,
          now,
          entry,
        );
        logSafely(
          runtime.logger,
          "info",
          `${TIME_TRACKING_LOG_MARKERS.updateWorkEntry} Work entry updated.`,
        );
        return Object.freeze({
          workEntry: projectWorkEntry(updated, actor),
          history,
          changed: true,
        });
      });
    },

    softDelete: async (actorValue, inputValue) => {
      const actor = requireActor(actorValue);
      const tenantId = requireInternalActor(actor);
      requirePermission(actor, TIME_TRACKING_PERMISSION_POLICY.write);
      const record = requirementRecord(inputValue, "input");
      const workEntryId = requireId(record["workEntryId"], "input.workEntryId");
      const expectedVersion = requireVersion(record["expectedVersion"]);
      return runInTransaction(runtime, async (transaction) => {
        const entry = await loadReadable(transaction, actor, workEntryId);
        if (entry.tenantId !== tenantId) {
          failNotFound("work entry");
        }
        assertWorkEntryWritable(actor, entry);
        await assertWorkEntryUnlocked(runtime, actor, transaction, entry);
        const now = nowOf(runtime);
        const deleted: WorkEntry = Object.freeze({
          ...entry,
          version: entry.version + 1n,
          isDeleted: true,
          deletedAt: now,
          deletedBy: actor.id,
          updatedAt: now,
        });
        await transaction.workEntries.save(deleted, expectedVersion);
        const history = await appendWorkEntryHistory(
          runtime,
          transaction,
          deleted,
          "soft-delete",
          actor.id,
          now,
          entry,
        );
        logSafely(
          runtime.logger,
          "info",
          `${TIME_TRACKING_LOG_MARKERS.softDeleteWorkEntry} Work entry soft-deleted.`,
        );
        return Object.freeze({
          workEntry: projectWorkEntry(deleted, actor),
          history,
          changed: true,
        });
      });
    },

    upsert: async (actorValue, inputValue) => {
      const actor = requireActor(actorValue);
      const tenantId = requireInternalActor(actor);
      requirePermission(actor, TIME_TRACKING_PERMISSION_POLICY.write);
      const input = parseUpsertWorkEntry(inputValue);
      const authorEmployeeId =
        input.authorEmployeeId ?? requireAuthorEmployee(actor);
      if (
        input.authorEmployeeId !== null &&
        input.authorEmployeeId !== actor.employeeId &&
        !actorHasPermission(actor, TIME_TRACKING_PERMISSION_POLICY.fullRights)
      ) {
        failPolicy(
          "Only user:manage may upsert another employee's work entry.",
          "authorEmployeeId",
          "author-only",
        );
      }
      return runInTransaction(runtime, async (transaction) => {
        await requireEmployee(
          runtime,
          tenantId,
          authorEmployeeId,
          "authorEmployeeId",
        );
        if (input.initiatorId !== null) {
          await requireEmployee(
            runtime,
            tenantId,
            input.initiatorId,
            "initiatorId",
          );
        }
        const link = await resolveTaskAndClient(
          runtime,
          tenantId,
          input.taskId,
          input.clientId,
          true,
        );
        const content: WorkEntryContent = {
          period: input.period,
          authorEmployeeId,
          taskId: input.taskId,
          clientId: link.clientId,
          initiatorId: input.initiatorId,
          minutes: input.minutes,
          name: input.name,
          description: input.description,
          startTime: input.startTime,
          endTime: input.endTime,
          hidden: input.hidden,
          sourceIdentifier: input.sourceIdentifier,
          sourceCode: input.sourceCode,
        };
        const existing = await transaction.workEntries.findBySourceKey(
          tenantId,
          input.sourceIdentifier,
        );
        const now = nowOf(runtime);
        if (existing === null) {
          const record: WorkEntry = Object.freeze({
            ...content,
            id: requireId(runtime.ids(), "id"),
            tenantId,
            version: 1n,
            isDeleted: false,
            deletedAt: null,
            deletedBy: null,
            createdAt: now,
            updatedAt: now,
          });
          await transaction.workEntries.insert(record);
          const history = await appendWorkEntryHistory(
            runtime,
            transaction,
            record,
            "upsert",
            actor.id,
            now,
            null,
          );
          logSafely(
            runtime.logger,
            "info",
            `${TIME_TRACKING_LOG_MARKERS.upsertWorkEntry} Work entry inserted by source key.`,
          );
          return Object.freeze({
            workEntry: projectWorkEntry(record, actor),
            history,
            changed: true,
            created: true,
          });
        }
        if (existing.tenantId !== tenantId) {
          failDuplicateSource("sourceIdentifier");
        }
        if (existing.authorEmployeeId !== authorEmployeeId) {
          failPolicy(
            "sourceIdentifier already belongs to another author; the author is immutable.",
            "sourceIdentifier",
            "author-mismatch",
          );
        }
        const sameContent = sameSnapshot(
          snapshotOfContent(content),
          workEntrySnapshot(existing),
        );
        if (sameContent && !existing.isDeleted) {
          logSafely(
            runtime.logger,
            "info",
            `${TIME_TRACKING_LOG_MARKERS.upsertWorkEntry} Work entry replay was a no-op.`,
          );
          return Object.freeze({
            workEntry: projectWorkEntry(existing, actor),
            history: null,
            changed: false,
            created: false,
          });
        }
        if (!sameContent) {
          await assertWorkEntryUnlocked(runtime, actor, transaction, existing);
        }
        const updated: WorkEntry = Object.freeze({
          ...content,
          id: existing.id,
          tenantId: existing.tenantId,
          version: existing.version + 1n,
          isDeleted: false,
          deletedAt: null,
          deletedBy: null,
          createdAt: existing.createdAt,
          updatedAt: now,
        });
        await transaction.workEntries.save(updated, existing.version);
        const history = await appendWorkEntryHistory(
          runtime,
          transaction,
          updated,
          "upsert",
          actor.id,
          now,
          existing,
        );
        logSafely(
          runtime.logger,
          "info",
          `${TIME_TRACKING_LOG_MARKERS.upsertWorkEntry} Work entry updated by source key.`,
        );
        return Object.freeze({
          workEntry: projectWorkEntry(updated, actor),
          history,
          changed: true,
          created: false,
        });
      });
    },

    get: async (actorValue, workEntryIdValue) => {
      const actor = requireActor(actorValue);
      const workEntryId = requireId(workEntryIdValue, "workEntryId");
      requirePermission(actor, TIME_TRACKING_PERMISSION_POLICY.read);
      return runInTransaction(runtime, async (transaction) => {
        const entry = await transaction.workEntries.findById(workEntryId);
        if (entry === null) {
          failNotFound("work entry");
        }
        assertWorkEntryVisible(actor, entry);
        logSafely(
          runtime.logger,
          "info",
          `${TIME_TRACKING_LOG_MARKERS.projectWorkEntry} Work entry projected.`,
        );
        return projectWorkEntry(entry, actor);
      });
    },

    list: async (actorValue, filterValue) => {
      const actor = requireActor(actorValue);
      requirePermission(actor, TIME_TRACKING_PERMISSION_POLICY.read);
      const filter: Record<string, unknown> =
        filterValue === undefined
          ? {}
          : requirementRecord(filterValue, "filter");
      const employeeId = hasOwn(filter, "employeeId")
        ? nullableId(filter["employeeId"], "filter.employeeId")
        : null;
      const taskId = hasOwn(filter, "taskId")
        ? nullableId(filter["taskId"], "filter.taskId")
        : null;
      const clientId = hasOwn(filter, "clientId")
        ? nullableId(filter["clientId"], "filter.clientId")
        : null;
      const periodStart = hasOwn(filter, "periodStart")
        ? requireTimestamp(filter["periodStart"], "filter.periodStart")
        : null;
      const periodEnd = hasOwn(filter, "periodEnd")
        ? requireTimestamp(filter["periodEnd"], "filter.periodEnd")
        : null;
      if ((periodStart === null) !== (periodEnd === null)) {
        failInvalid("filter.periodEnd", "must be supplied with periodStart.");
      }
      if (
        periodStart !== null &&
        periodEnd !== null &&
        Date.parse(periodEnd) <= Date.parse(periodStart)
      ) {
        failInvalid("filter.periodEnd", "must be later than periodStart.");
      }
      const includeDeleted = hasOwn(filter, "includeDeleted")
        ? requireBoolean(filter["includeDeleted"], "filter.includeDeleted")
        : false;
      if (actor.kind === "client" && includeDeleted) {
        failPolicy(
          "Clients cannot list deleted work entries.",
          "filter.includeDeleted",
          "client-deleted",
        );
      }
      if (actor.kind === "client" && clientId !== null && clientId !== actor.employerId) {
        failNotFound("work entry");
      }
      return runInTransaction(runtime, async (transaction) => {
        let candidates: readonly WorkEntry[];
        if (actor.kind === "client") {
          candidates = await transaction.workEntries.listByCounterparty(
            actor.employerId,
          );
        } else {
          requireInternalActor(actor);
          candidates = await transaction.workEntries.listByTenant(
            actor.employerId,
          );
        }
        const views: WorkEntryView[] = [];
        for (const entry of candidates) {
          if (!includeDeleted && entry.isDeleted) {
            continue;
          }
          if (actor.kind === "client" && entry.isDeleted) {
            continue;
          }
          if (entry.hidden && !canSeeHidden(actor, entry)) {
            continue;
          }
          if (employeeId !== null && entry.authorEmployeeId !== employeeId) {
            continue;
          }
          if (taskId !== null && entry.taskId !== taskId) {
            continue;
          }
          if (clientId !== null && entry.clientId !== clientId) {
            continue;
          }
          if (
            periodStart !== null &&
            periodEnd !== null &&
            (entry.period < periodStart || entry.period >= periodEnd)
          ) {
            continue;
          }
          views.push(projectWorkEntry(entry, actor));
        }
        views.sort((left, right) => {
          const byPeriod = compareText(left.period, right.period);
          return byPeriod !== 0 ? byPeriod : compareText(left.id, right.id);
        });
        logSafely(
          runtime.logger,
          "info",
          `${TIME_TRACKING_LOG_MARKERS.projectWorkEntry} Work entries listed.`,
        );
        return Object.freeze(views);
      });
    },

    history: async (actorValue, workEntryIdValue) => {
      const actor = requireActor(actorValue);
      requireInternalActor(actor);
      requirePermission(actor, TIME_TRACKING_PERMISSION_POLICY.read);
      const workEntryId = requireId(workEntryIdValue, "workEntryId");
      return runInTransaction(runtime, async (transaction) => {
        const entry = await transaction.workEntries.findById(workEntryId);
        if (entry === null) {
          failNotFound("work entry");
        }
        if (entry.tenantId !== actor.employerId) {
          failNotFound("work entry");
        }
        if (entry.hidden && !canSeeHidden(actor, entry)) {
          failNotFound("work entry");
        }
        const entries = await transaction.workEntryHistory.listByWorkEntry(
          entry.tenantId,
          entry.id,
        );
        return Object.freeze([...entries]);
      });
    },
  });
}

// END_BLOCK_APPLY_WORK_ENTRY_WRITE

// ---------------------------------------------------------------------------
// Daily report service
// ---------------------------------------------------------------------------

// START_BLOCK_GENERATE_DAILY_REPORT
function createDailyReportService(
  runtime: TimeTrackingDependencies,
): DailyReportService {
  return Object.freeze<DailyReportService>({
    generate: async (actorValue, inputValue) => {
      const actor = requireActor(actorValue);
      const tenantId = requireInternalActor(actor);
      const record = requirementRecord(inputValue, "input");
      const requestedEmployeeId = hasOwn(record, "employeeId")
        ? requireId(record["employeeId"], "input.employeeId")
        : undefined;
      const employeeId = requireEmployeeScope(actor, requestedEmployeeId);
      const reportDate = dayStartOf(
        normalizePeriod(record["reportDate"], "input.reportDate"),
      );
      return runInTransaction(runtime, async (transaction) => {
        await requireEmployee(runtime, tenantId, employeeId, "employeeId");
        const entries = await transaction.workEntries.listByEmployeeWindow(
          tenantId,
          employeeId,
          reportDate,
          dayEndOf(reportDate),
        );
        const visible = entries.filter(
          (entry) =>
            !entry.isDeleted &&
            !entry.hidden &&
            isSameUtcDay(entry.period, reportDate),
        );
        const built = await buildDailyReportLines(
          runtime,
          tenantId,
          visible,
        );
        const existing = await transaction.dailyReports.findByEmployeeDay(
          tenantId,
          employeeId,
          reportDate,
        );
        const now = nowOf(runtime);
        if (existing !== null) {
          if (
            sameDailyReportContent(
              existing,
              built.lines,
              built.totalSpentMinutes,
              built.totalPlanMinutes,
              built.totalFactMinutes,
            )
          ) {
            logSafely(
              runtime.logger,
              "info",
              `${TIME_TRACKING_LOG_MARKERS.generateDailyReport} Report replay was a no-op.`,
            );
            return Object.freeze({
              report: existing,
              created: false,
              changed: false,
            });
          }
          const updated: DailyWorkReport = Object.freeze({
            ...existing,
            lines: built.lines,
            lineCount: built.lines.length,
            totalSpentMinutes: built.totalSpentMinutes,
            totalPlanMinutes: built.totalPlanMinutes,
            totalFactMinutes: built.totalFactMinutes,
            version: existing.version + 1n,
            updatedAt: now,
          });
          await transaction.dailyReports.save(updated, existing.version);
          logSafely(
            runtime.logger,
            "info",
            `${TIME_TRACKING_LOG_MARKERS.generateDailyReport} Report regenerated.`,
          );
          return Object.freeze({
            report: updated,
            created: false,
            changed: true,
          });
        }
        const created: DailyWorkReport = Object.freeze({
          id: requireId(runtime.ids(), "id"),
          tenantId,
          employeeId,
          reportDate,
          number: null,
          lines: built.lines,
          lineCount: built.lines.length,
          totalSpentMinutes: built.totalSpentMinutes,
          totalPlanMinutes: built.totalPlanMinutes,
          totalFactMinutes: built.totalFactMinutes,
          version: 1n,
          createdAt: now,
          updatedAt: now,
        });
        await transaction.dailyReports.insert(created);
        logSafely(
          runtime.logger,
          "info",
          `${TIME_TRACKING_LOG_MARKERS.generateDailyReport} Report generated.`,
        );
        return Object.freeze({
          report: created,
          created: true,
          changed: true,
        });
      });
    },

    get: async (actorValue, inputValue) => {
      const actor = requireActor(actorValue);
      const tenantId = requireInternalActor(actor);
      const record = requirementRecord(inputValue, "input");
      const requestedEmployeeId = hasOwn(record, "employeeId")
        ? requireId(record["employeeId"], "input.employeeId")
        : undefined;
      const employeeId = requireEmployeeScope(actor, requestedEmployeeId);
      const reportDate = dayStartOf(
        normalizePeriod(record["reportDate"], "input.reportDate"),
      );
      return runInTransaction(runtime, async (transaction) =>
        transaction.dailyReports.findByEmployeeDay(
          tenantId,
          employeeId,
          reportDate,
        ),
      );
    },

    list: async (actorValue, optionsValue) => {
      const actor = requireActor(actorValue);
      const tenantId = requireInternalActor(actor);
      requirePermission(actor, TIME_TRACKING_PERMISSION_POLICY.read);
      const options: Record<string, unknown> =
        optionsValue === undefined
          ? {}
          : requirementRecord(optionsValue, "options");
      const employeeId = hasOwn(options, "employeeId")
        ? nullableId(options["employeeId"], "options.employeeId")
        : null;
      if (
        employeeId === null ||
        (actor.employeeId !== null &&
          actor.employeeId !== undefined &&
          actor.employeeId !== employeeId)
      ) {
        requirePermission(
          actor,
          TIME_TRACKING_PERMISSION_POLICY.workload,
        );
      }
      const from = hasOwn(options, "from")
        ? requireTimestamp(options["from"], "options.from")
        : null;
      const to = hasOwn(options, "to")
        ? requireTimestamp(options["to"], "options.to")
        : null;
      if (from !== null && to !== null && Date.parse(to) <= Date.parse(from)) {
        failInvalid("options.to", "must be later than options.from.");
      }
      return runInTransaction(runtime, async (transaction) => {
        const reports = await transaction.dailyReports.listByTenant(tenantId);
        return Object.freeze(
          reports.filter(
            (report) =>
              (employeeId === null || report.employeeId === employeeId) &&
              (from === null || report.reportDate >= dayStartOf(from)) &&
              (to === null || report.reportDate < dayEndOf(to)),
          ),
        );
      });
    },
  });
}

// END_BLOCK_GENERATE_DAILY_REPORT
// ---------------------------------------------------------------------------
// Workload calculator
// ---------------------------------------------------------------------------

async function persistWorkloadSnapshot(
  runtime: TimeTrackingDependencies,
  transaction: TimeTrackingTransaction,
  tenantId: string,
  employeeId: string,
  periodStart: UtcTimestamp,
  periodEnd: UtcTimestamp,
  computation: WorkloadComputation,
  calculatedAt: UtcTimestamp,
): Promise<WorkloadSnapshot> {
  const existing = await transaction.workloadSnapshots.find(
    tenantId,
    employeeId,
    periodStart,
    periodEnd,
  );
  if (
    existing !== null &&
    existing.workload === computation.workload &&
    existing.plannedMinutes === computation.plannedMinutes &&
    existing.taskCount === computation.taskCount
  ) {
    return existing;
  }
  const snapshot: WorkloadSnapshot = Object.freeze({
    id: existing === null ? requireId(runtime.ids(), "id") : existing.id,
    tenantId,
    employeeId,
    periodStart,
    periodEnd,
    workload: computation.workload,
    weightedUnits: computation.weightedUnits,
    plannedMinutes: computation.plannedMinutes,
    taskCount: computation.taskCount,
    calculatedAt,
    version: existing === null ? 1n : existing.version + 1n,
  });
  await transaction.workloadSnapshots.upsert(snapshot);
  return snapshot;
}

function createWorkloadCalculator(
  runtime: TimeTrackingDependencies,
): WorkloadCalculator {
  const compute = async (
    actorValue: unknown,
    inputValue: unknown,
    persist: boolean,
  ): Promise<EmployeeWorkload> => {
    const actor = requireActor(actorValue);
    const tenantId = requireInternalActor(actor);
    const record = requirementRecord(inputValue, "input");
    const requestedEmployeeId = hasOwn(record, "employeeId")
      ? requireId(record["employeeId"], "input.employeeId")
      : undefined;
    const employeeId = requireEmployeeScope(actor, requestedEmployeeId);
    const { periodStart, periodEnd } = requireWholePeriod(
      inputValue as WorkloadPeriodInput,
    );
    return runInTransaction(runtime, async (transaction) => {
      await requireEmployee(runtime, tenantId, employeeId, "employeeId");
      const tasks = await runtime.tasks.listByExecutor({
        tenantId,
        employeeId,
      });
      const computation = computeWorkload(
        tasks.map((task) => ({
          taskId: task.taskId,
          status: task.status,
          plannedExecutorMinutes: task.plannedExecutorMinutes,
        })),
      );
      const entries = await transaction.workEntries.listByEmployeeWindow(
        tenantId,
        employeeId,
        periodStart,
        periodEnd,
      );
      let periodWorkEntryMinutes = 0n;
      for (const entry of entries) {
        if (!entry.isDeleted && !entry.hidden) {
          periodWorkEntryMinutes += entry.minutes;
        }
      }
      const now = nowOf(runtime);
      const snapshot = persist
        ? await persistWorkloadSnapshot(
            runtime,
            transaction,
            tenantId,
            employeeId,
            periodStart,
            periodEnd,
            computation,
            now,
          )
        : null;
      logSafely(
        runtime.logger,
        "info",
        `${TIME_TRACKING_LOG_MARKERS.calculateLoad} Workload calculated.`,
      );
      return Object.freeze({
        tenantId,
        employeeId,
        periodStart,
        periodEnd,
        workload: computation.workload,
        plannedMinutes: computation.plannedMinutes,
        taskCount: computation.taskCount,
        contributions: computation.contributions,
        skipped: computation.skipped,
        periodWorkEntryMinutes,
        calculatedAt: now,
        snapshot,
        evidence: computation.evidence,
      });
    });
  };

  return Object.freeze<WorkloadCalculator>({
    calculate: (actor, input) => compute(actor, input, false),
    refresh: (actor, input) => compute(actor, input, true),
    getSnapshot: async (actorValue, inputValue) => {
      const actor = requireActor(actorValue);
      const tenantId = requireInternalActor(actor);
      const record = requirementRecord(inputValue, "input");
      const requestedEmployeeId = hasOwn(record, "employeeId")
        ? requireId(record["employeeId"], "input.employeeId")
        : undefined;
      const employeeId = requireEmployeeScope(actor, requestedEmployeeId);
      const { periodStart, periodEnd } = requireWholePeriod(
        inputValue as WorkloadPeriodInput,
      );
      return runInTransaction(runtime, async (transaction) =>
        transaction.workloadSnapshots.find(
          tenantId,
          employeeId,
          periodStart,
          periodEnd,
        ),
      );
    },
    resolveFactor: resolveWorkloadFactor,
  });
}

// ---------------------------------------------------------------------------
// Plan/fact projection
// ---------------------------------------------------------------------------

function planFactTaskProjection(
  task: TimeTrackingTaskReference,
  projectName: string | null,
  releaseId: string | null,
): PlanFactTaskProjection {
  const planResponsibleMinutes = statusIn(
    task.status,
    PLAN_FACT_STATUS_GROUPS.planResponsible,
  )
    ? task.plannedResponsibleMinutes
    : 0n;
  const planExecutorMinutes = statusIn(
    task.status,
    PLAN_FACT_STATUS_GROUPS.planExecutor,
  )
    ? task.plannedExecutorMinutes
    : 0n;
  const factResponsibleMinutes = statusIn(
    task.status,
    PLAN_FACT_STATUS_GROUPS.factResponsible,
  )
    ? task.actualResponsibleMinutes
    : 0n;
  const factExecutorMinutes = statusIn(
    task.status,
    PLAN_FACT_STATUS_GROUPS.factExecutor,
  )
    ? task.actualExecutorMinutes
    : 0n;
  const factAuthorMinutes = statusIn(
    task.status,
    PLAN_FACT_STATUS_GROUPS.factAuthorExcluded,
  )
    ? 0n
    : task.actualAuthorMinutes;
  const clientTimeMinutes = statusIn(
    task.status,
    PLAN_FACT_STATUS_GROUPS.clientTime,
  )
    ? task.clientTimeMinutes
    : 0n;
  return Object.freeze({
    taskId: task.taskId,
    clientId: task.clientId,
    status: task.status,
    projectId: task.projectId,
    projectName,
    releaseId,
    planResponsibleMinutes,
    planExecutorMinutes,
    factResponsibleMinutes,
    factExecutorMinutes,
    factAuthorMinutes,
    clientTimeMinutes,
    planMinutes: planResponsibleMinutes + planExecutorMinutes,
    factMinutes:
      factResponsibleMinutes +
      factExecutorMinutes +
      factAuthorMinutes +
      clientTimeMinutes,
    closedMinutes: clientTimeMinutes,
  });
}

interface SelectedProjectionTask {
  readonly task: TimeTrackingTaskReference;
  readonly projectName: string | null;
  readonly releaseId: string | null;
}

async function resolveProjectionSelection(
  runtime: TimeTrackingDependencies,
  tenantId: string,
  record: Record<string, unknown>,
): Promise<readonly SelectedProjectionTask[]> {
  const rawTaskIds = hasOwn(record, "taskIds")
    ? requireList<unknown>(record["taskIds"], "input.taskIds")
    : null;
  const taskIds =
    rawTaskIds === null
      ? null
      : Object.freeze(
          rawTaskIds.map((value) => requireId(value, "input.taskIds[]")),
        );
  if (taskIds !== null && (taskIds.length === 0 || taskIds.length > 200)) {
    failInvalid("input.taskIds", "must contain between 1 and 200 task ids.");
  }
  const clientId = hasOwn(record, "clientId")
    ? requireId(record["clientId"], "input.clientId")
    : null;
  const projectId = hasOwn(record, "projectId")
    ? requireId(record["projectId"], "input.projectId")
    : null;
  const releaseId = hasOwn(record, "releaseId")
    ? requireId(record["releaseId"], "input.releaseId")
    : null;
  if (taskIds === null && clientId === null) {
    failInvalid("input", "must select at least one of taskIds or clientId.");
  }
  let tasks: readonly TimeTrackingTaskReference[];
  if (taskIds !== null) {
    const resolved: TimeTrackingTaskReference[] = [];
    for (const taskId of taskIds) {
      const task = await runtime.tasks.get({ tenantId, taskId });
      if (task === null) {
        failUnknownReference("input.taskIds", "task");
      }
      resolved.push(validateTaskReference(task));
    }
    tasks = Object.freeze(resolved);
  } else {
    tasks = (
      await runtime.tasks.listByClient({
        tenantId,
        clientId: clientId as string,
      })
    ).map(validateTaskReference);
  }
  const selected: SelectedProjectionTask[] = [];
  for (const task of tasks) {
    if (task.isDeleted) {
      continue;
    }
    if (projectId !== null && task.projectId !== projectId) {
      continue;
    }
    const project =
      task.projectId === null
        ? null
        : await runtime.projects.get({
            tenantId,
            projectId: task.projectId,
          });
    if (project !== null && project.clientId !== task.clientId) {
      failInvalid(
        "input.projectId",
        "the linked project belongs to another client.",
      );
    }
    const release = await runtime.releases.getTaskRelease({
      tenantId,
      taskId: task.taskId,
    });
    if (
      releaseId !== null &&
      (release === null || release.releaseId !== releaseId)
    ) {
      continue;
    }
    selected.push(
      Object.freeze({
        task,
        projectName: project === null ? null : project.name,
        releaseId: release === null ? null : release.releaseId,
      }),
    );
  }
  return Object.freeze(selected);
}

function createTimeProjectionService(
  runtime: TimeTrackingDependencies,
): TimeProjectionService {
  return Object.freeze<TimeProjectionService>({
    project: async (actorValue, inputValue) => {
      const actor = requireActor(actorValue);
      const tenantId = requireInternalActor(actor);
      requirePermission(actor, TIME_TRACKING_PERMISSION_POLICY.read);
      const selection = await resolveProjectionSelection(
        runtime,
        tenantId,
        requirementRecord(inputValue, "input"),
      );
      const projections = selection.map((selected) =>
        planFactTaskProjection(
          selected.task,
          selected.projectName,
          selected.releaseId,
        ),
      );
      const totals = computePlanFact(
        selection.map((selected) => selected.task),
      );
      logSafely(
        runtime.logger,
        "info",
        `${TIME_TRACKING_LOG_MARKERS.aggregateTime} Plan/fact aggregated.`,
      );
      return Object.freeze({
        tasks: Object.freeze(projections),
        totals,
        evidence: "Documents/Задача/Ext/ManagerModule.bsl:78-137",
      });
    },
    projectPlannedExecutor: async (actorValue, inputValue) => {
      const actor = requireActor(actorValue);
      const tenantId = requireInternalActor(actor);
      requirePermission(actor, TIME_TRACKING_PERMISSION_POLICY.read);
      const selection = await resolveProjectionSelection(
        runtime,
        tenantId,
        requirementRecord(inputValue, "input"),
      );
      const computed = computePlannedExecutorUnits(
        selection.map((selected) => ({
          taskId: selected.task.taskId,
          status: selected.task.status,
          plannedExecutorMinutes: selected.task.plannedExecutorMinutes,
        })),
      );
      logSafely(
        runtime.logger,
        "info",
        `${TIME_TRACKING_LOG_MARKERS.aggregateTime} Planned executor units aggregated.`,
      );
      return computed;
    },
  });
}

// ---------------------------------------------------------------------------
// Task-client propagation
// ---------------------------------------------------------------------------

// START_BLOCK_PROPAGATE_CLIENT
function createClientChangeService(
  runtime: TimeTrackingDependencies,
): TaskClientChangeService {
  const propagate = async (
    transaction: TimeTrackingTransaction,
    commandValue: unknown,
  ): Promise<TaskClientChangeResult> => {
    const command = parseTaskClientChangeCommand(commandValue);
    const actor = command.actor;
    const tenantId = requireInternalActor(actor);
    requirePermission(actor, TIME_TRACKING_PERMISSION_POLICY.write);
    const task = await runtime.tasks.get({
      tenantId,
      taskId: command.taskId,
    });
    if (task === null || task.isDeleted) {
      failUnknownReference("command.taskId", "task");
    }
    if (task.clientId !== command.newClientId) {
      failPolicy(
        "The task client change must be committed before work entries are re-pointed.",
        "command.newClientId",
        "task-client-not-committed",
      );
    }
    const exists = await runtime.clients.exists({
      tenantId,
      clientId: command.newClientId,
    });
    if (!exists) {
      failUnknownReference("command.newClientId", "client");
    }
    const occurredAt = command.occurredAt ?? nowOf(runtime);
    const entries = await transaction.workEntries.listByTask(
      tenantId,
      command.taskId,
    );
    const updatedWorkEntryIds: string[] = [];
    const unchangedWorkEntryIds: string[] = [];
    const historyEntryIds: string[] = [];
    for (const entry of entries) {
      if (entry.tenantId !== tenantId) {
        continue;
      }
      if (entry.clientId === command.newClientId) {
        unchangedWorkEntryIds.push(entry.id);
        continue;
      }
      const updated: WorkEntry = Object.freeze({
        ...entry,
        clientId: command.newClientId,
        version: entry.version + 1n,
        updatedAt: occurredAt,
      });
      await transaction.workEntries.save(updated, entry.version);
      const history = await appendWorkEntryHistory(
        runtime,
        transaction,
        updated,
        "client-propagation",
        actor.id,
        occurredAt,
        entry,
      );
      updatedWorkEntryIds.push(updated.id);
      historyEntryIds.push(history.id);
    }
    logSafely(
      runtime.logger,
      "info",
      `${TIME_TRACKING_LOG_MARKERS.propagateClient} Work entry clients propagated.`,
    );
    return Object.freeze({
      taskId: command.taskId,
      previousClientId: command.previousClientId,
      newClientId: command.newClientId,
      updatedWorkEntryIds: Object.freeze(updatedWorkEntryIds),
      unchangedWorkEntryIds: Object.freeze(unchangedWorkEntryIds),
      historyEntryIds: Object.freeze(historyEntryIds),
    });
  };
  return Object.freeze<TaskClientChangeService>({
    propagate: (
      transaction: TimeTrackingTransaction,
      command: TaskClientChangeCommand,
    ) => propagate(transaction, command),
    apply: async (command: TaskClientChangeCommand) =>
      runInTransaction(runtime, (transaction) =>
        propagate(transaction, command),
      ),
  });
}

// END_BLOCK_PROPAGATE_CLIENT
// ---------------------------------------------------------------------------
// In-memory store (transaction manager + repositories)
// ---------------------------------------------------------------------------

export interface TimeTrackingStoreSnapshot {
  readonly workEntries: readonly WorkEntry[];
  readonly workEntryHistory: readonly WorkEntryHistoryEntry[];
  readonly dailyReports: readonly DailyWorkReport[];
  readonly workloadSnapshots: readonly WorkloadSnapshot[];
}

export interface InMemoryTimeTrackingStoreOptions {
  readonly logger?: DatabaseLogger;
}

interface TimeTrackingState {
  readonly workEntries: Map<string, WorkEntry>;
  readonly workEntryHistory: Map<string, WorkEntryHistoryEntry[]>;
  readonly dailyReports: Map<string, DailyWorkReport>;
  readonly workloadSnapshots: Map<string, WorkloadSnapshot>;
}

function emptyTimeTrackingState(): TimeTrackingState {
  return {
    workEntries: new Map(),
    workEntryHistory: new Map(),
    dailyReports: new Map(),
    workloadSnapshots: new Map(),
  };
}

function cloneTimeTrackingState(state: TimeTrackingState): TimeTrackingState {
  const history = new Map<string, WorkEntryHistoryEntry[]>();
  for (const [key, entries] of state.workEntryHistory) {
    history.set(key, [...entries]);
  }
  return {
    workEntries: new Map(state.workEntries),
    workEntryHistory: history,
    dailyReports: new Map(state.dailyReports),
    workloadSnapshots: new Map(state.workloadSnapshots),
  };
}

function reportKey(
  tenantId: string,
  employeeId: string,
  reportDate: UtcTimestamp,
): string {
  return `${tenantId}\u0000${employeeId}\u0000${reportDate}`;
}

function snapshotKey(
  tenantId: string,
  employeeId: string,
  periodStart: UtcTimestamp,
  periodEnd: UtcTimestamp,
): string {
  return `${tenantId}\u0000${employeeId}\u0000${periodStart}\u0000${periodEnd}`;
}

function sortWorkEntries(entries: readonly WorkEntry[]): readonly WorkEntry[] {
  return Object.freeze(
    [...entries].sort((left, right) => {
      const byPeriod = compareText(left.period, right.period);
      return byPeriod !== 0 ? byPeriod : compareText(left.id, right.id);
    }),
  );
}

function createTransactionRepositories(
  state: TimeTrackingState,
): TimeTrackingRepositories {
  return {
    workEntries: Object.freeze({
      findById: async (id: string) => state.workEntries.get(id) ?? null,
      findBySourceKey: async (tenantId: string, sourceIdentifier: string) => {
        for (const entry of state.workEntries.values()) {
          if (
            entry.tenantId === tenantId &&
            entry.sourceIdentifier === sourceIdentifier
          ) {
            return entry;
          }
        }
        return null;
      },
      listByTenant: async (tenantId: string) =>
        sortWorkEntries(
          [...state.workEntries.values()].filter(
            (entry) => entry.tenantId === tenantId,
          ),
        ),
      listByTask: async (tenantId: string, taskId: string) =>
        sortWorkEntries(
          [...state.workEntries.values()].filter(
            (entry) => entry.tenantId === tenantId && entry.taskId === taskId,
          ),
        ),
      listByClient: async (tenantId: string, clientId: string) =>
        sortWorkEntries(
          [...state.workEntries.values()].filter(
            (entry) =>
              entry.tenantId === tenantId && entry.clientId === clientId,
          ),
        ),
      listByCounterparty: async (clientId: string) =>
        sortWorkEntries(
          [...state.workEntries.values()].filter(
            (entry) => entry.clientId === clientId,
          ),
        ),
      listByEmployeeWindow: async (
        tenantId: string,
        employeeId: string,
        fromInclusive: UtcTimestamp,
        toExclusive: UtcTimestamp,
      ) =>
        sortWorkEntries(
          [...state.workEntries.values()].filter(
            (entry) =>
              entry.tenantId === tenantId &&
              entry.authorEmployeeId === employeeId &&
              entry.period >= fromInclusive &&
              entry.period < toExclusive,
          ),
        ),
      insert: async (record: WorkEntry) => {
        if (state.workEntries.has(record.id)) {
          failDuplicateSource("id");
        }
        for (const entry of state.workEntries.values()) {
          if (
            entry.tenantId === record.tenantId &&
            entry.sourceIdentifier === record.sourceIdentifier
          ) {
            failDuplicateSource();
          }
        }
        state.workEntries.set(record.id, record);
      },
      save: async (record: WorkEntry, expectedVersion: bigint) => {
        const current = state.workEntries.get(record.id);
        if (current === undefined) {
          failNotFound("work entry");
        }
        if (current.version !== expectedVersion) {
          failVersionConflict("work entry", expectedVersion, current.version);
        }
        state.workEntries.set(record.id, record);
      },
    }),
    workEntryHistory: Object.freeze({
      listByWorkEntry: async (tenantId: string, workEntryId: string) => {
        const entries = state.workEntryHistory.get(workEntryId);
        if (entries === undefined) {
          return Object.freeze([]);
        }
        void tenantId;
        return Object.freeze([...entries]);
      },
      append: async (entry: WorkEntryHistoryEntry) => {
        const existing = state.workEntryHistory.get(entry.workEntryId) ?? [];
        if (existing.some((candidate) => candidate.id === entry.id)) {
          failDuplicateSource("historyId");
        }
        if (entry.sequence !== existing.length + 1) {
          failVersionConflict(
            "work entry history",
            BigInt(existing.length + 1),
            BigInt(entry.sequence),
          );
        }
        existing.push(entry);
        state.workEntryHistory.set(entry.workEntryId, existing);
      },
    }),
    dailyReports: Object.freeze({
      findByEmployeeDay: async (
        tenantId: string,
        employeeId: string,
        reportDate: UtcTimestamp,
      ) =>
        state.dailyReports.get(reportKey(tenantId, employeeId, reportDate)) ??
        null,
      listByTenant: async (tenantId: string) =>
        Object.freeze(
          [...state.dailyReports.values()]
            .filter((report) => report.tenantId === tenantId)
            .sort((left, right) => {
              const byDate = compareText(left.reportDate, right.reportDate);
              return byDate !== 0
                ? byDate
                : compareText(left.employeeId, right.employeeId);
            }),
        ),
      insert: async (record: DailyWorkReport) => {
        const key = reportKey(
          record.tenantId,
          record.employeeId,
          record.reportDate,
        );
        if (state.dailyReports.has(key)) {
          failDuplicateSource("employeeId/reportDate");
        }
        state.dailyReports.set(key, record);
      },
      save: async (record: DailyWorkReport, expectedVersion: bigint) => {
        const key = reportKey(
          record.tenantId,
          record.employeeId,
          record.reportDate,
        );
        const current = state.dailyReports.get(key);
        if (current === undefined) {
          failNotFound("daily report");
        }
        if (current.version !== expectedVersion) {
          failVersionConflict("daily report", expectedVersion, current.version);
        }
        state.dailyReports.set(key, record);
      },
    }),
    workloadSnapshots: Object.freeze({
      find: async (
        tenantId: string,
        employeeId: string,
        periodStart: UtcTimestamp,
        periodEnd: UtcTimestamp,
      ) =>
        state.workloadSnapshots.get(
          snapshotKey(tenantId, employeeId, periodStart, periodEnd),
        ) ?? null,
      listByEmployee: async (tenantId: string, employeeId: string) =>
        Object.freeze(
          [...state.workloadSnapshots.values()].filter(
            (snapshot) =>
              snapshot.tenantId === tenantId &&
              snapshot.employeeId === employeeId,
          ),
        ),
      upsert: async (record: WorkloadSnapshot) => {
        state.workloadSnapshots.set(
          snapshotKey(
            record.tenantId,
            record.employeeId,
            record.periodStart,
            record.periodEnd,
          ),
          record,
        );
      },
    }),
  };
}

// START_CONTRACT: createInMemoryTimeTrackingStore
// INPUTS: Optional safe logger used for the commit/rollback markers only.
// OUTPUTS: Transaction manager with serialized write transactions, snapshot() and isolated drafts.
// ERRORS: TIMEWORKTRACKING_INVALID_INPUT for a nested run; typed errors raised by operations.
// END_CONTRACT: createInMemoryTimeTrackingStore
export class InMemoryTimeTrackingStore implements TimeTrackingTransactionManager {
  #state: TimeTrackingState = emptyTimeTrackingState();
  #tail: Promise<void> = Promise.resolve();
  #depth = 0;
  #transactionCounter = 0;
  readonly #logger: DatabaseLogger;

  constructor(options: InMemoryTimeTrackingStoreOptions = {}) {
    this.#logger = resolveLogger(
      options.logger ?? Object.freeze({ info: () => undefined }),
    );
  }

  run = async <TResult>(
    operation: (transaction: TimeTrackingTransaction) => Promise<TResult>,
  ): Promise<TResult> => {
    if (typeof operation !== "function") {
      failInvalid("operation", "must be a function.");
    }
    if (this.#depth > 0) {
      failInvalid("transaction", "must not be nested.");
    }
    const previous = this.#tail;
    let release: (() => void) | undefined;
    this.#tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    const draft = cloneTimeTrackingState(this.#state);
    this.#transactionCounter += 1;
    this.#depth += 1;
    try {
      const result = await operation(
        Object.freeze({
          ...createTransactionRepositories(draft),
          id: `tx-${this.#transactionCounter}`,
        }),
      );
      this.#state = draft;
      logSafely(
        this.#logger,
        "info",
        `${TIME_TRACKING_LOG_MARKERS.commit} Transaction committed.`,
      );
      return result;
    } catch (error) {
      logSafely(
        this.#logger,
        "info",
        `${TIME_TRACKING_LOG_MARKERS.rollback} Transaction rolled back.`,
      );
      throw error;
    } finally {
      this.#depth -= 1;
      release?.();
    }
  };

  snapshot = (): TimeTrackingStoreSnapshot =>
    Object.freeze({
      workEntries: Object.freeze([...this.#state.workEntries.values()]),
      workEntryHistory: Object.freeze(
        [...this.#state.workEntryHistory.values()].flatMap((entries) =>
          Object.freeze([...entries]),
        ),
      ),
      dailyReports: Object.freeze([...this.#state.dailyReports.values()]),
      workloadSnapshots: Object.freeze([
        ...this.#state.workloadSnapshots.values(),
      ]),
    });
}

export function createInMemoryTimeTrackingStore(
  options: InMemoryTimeTrackingStoreOptions = {},
): InMemoryTimeTrackingStore {
  return new InMemoryTimeTrackingStore(options);
}

// ---------------------------------------------------------------------------
// In-memory reference ports
// ---------------------------------------------------------------------------

function requireReferenceList<T>(
  values: readonly T[],
  field: string,
): readonly T[] {
  if (!Array.isArray(values)) {
    failInvalid(field, "must be an array.");
  }
  return Object.freeze([...values]);
}

export function createInMemoryTimeTrackingTaskPort(
  tasks: readonly TimeTrackingTaskReference[],
): TimeTrackingTaskPort {
  const byId = new Map<string, TimeTrackingTaskReference>();
  for (const raw of requireReferenceList(tasks, "tasks")) {
    const task = validateTaskReference(raw);
    byId.set(task.taskId, task);
  }
  return Object.freeze({
    get: async (input: {
      readonly tenantId: string;
      readonly taskId: string;
    }): Promise<TimeTrackingTaskReference | null> => {
      void input.tenantId;
      return byId.get(requireId(input.taskId, "taskId")) ?? null;
    },
    listByExecutor: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
    }): Promise<readonly TimeTrackingTaskReference[]> => {
      void input.tenantId;
      const employeeId = requireId(input.employeeId, "employeeId");
      return Object.freeze(
        [...byId.values()].filter(
          (task) => task.executorEmployeeId === employeeId,
        ),
      );
    },
    listByClient: async (input: {
      readonly tenantId: string;
      readonly clientId: string;
    }): Promise<readonly TimeTrackingTaskReference[]> => {
      void input.tenantId;
      const clientId = requireId(input.clientId, "clientId");
      return Object.freeze(
        [...byId.values()].filter((task) => task.clientId === clientId),
      );
    },
  });
}

export function createInMemoryTimeTrackingEmployeePort(
  employees: readonly TimeTrackingEmployeeReference[],
): TimeTrackingEmployeePort {
  const known = new Set<string>();
  for (const raw of requireReferenceList(employees, "employees")) {
    const record = requirementRecord(raw, "employees[]");
    known.add(requireId(record["employeeId"], "employees[].employeeId"));
  }
  return Object.freeze({
    get: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
    }): Promise<TimeTrackingEmployeeReference | null> => {
      void input.tenantId;
      const employeeId = requireId(input.employeeId, "employeeId");
      return known.has(employeeId) ? Object.freeze({ employeeId }) : null;
    },
  });
}

export function createInMemoryTimeTrackingClientPort(
  clientIds: readonly string[],
): TimeTrackingClientPort {
  const known = new Set<string>();
  for (const clientId of requireReferenceList(clientIds, "clientIds")) {
    known.add(requireId(clientId, "clientIds"));
  }
  return Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly clientId: string;
    }): Promise<boolean> => {
      void input.tenantId;
      return known.has(requireId(input.clientId, "clientId"));
    },
  });
}

export function createInMemoryTimeTrackingProjectPort(
  projects: readonly TimeTrackingProjectReference[],
): TimeTrackingProjectPort {
  const byId = new Map<string, TimeTrackingProjectReference>();
  for (const raw of requireReferenceList(projects, "projects")) {
    const record = requirementRecord(raw, "projects[]");
    const project = Object.freeze({
      projectId: requireId(record["projectId"], "projects[].projectId"),
      clientId: requireId(record["clientId"], "projects[].clientId"),
      name: nullableText(record["name"], "projects[].name", MAX_NAME_LENGTH) ?? "",
    });
    byId.set(project.projectId, project);
  }
  return Object.freeze({
    get: async (input: {
      readonly tenantId: string;
      readonly projectId: string;
    }): Promise<TimeTrackingProjectReference | null> => {
      void input.tenantId;
      return byId.get(requireId(input.projectId, "projectId")) ?? null;
    },
  });
}

export function createInMemoryTimeTrackingReleasePort(
  assignments: readonly TimeTrackingReleaseReference[],
): TimeTrackingReleasePort {
  const byTask = new Map<string, TimeTrackingReleaseReference>();
  for (const raw of requireReferenceList(assignments, "assignments")) {
    const record = requirementRecord(raw, "assignments[]");
    const assignment = Object.freeze({
      releaseId: requireId(record["releaseId"], "assignments[].releaseId"),
      clientId: requireId(record["clientId"], "assignments[].clientId"),
      taskId: requireId(record["taskId"], "assignments[].taskId"),
    });
    byTask.set(assignment.taskId, assignment);
  }
  return Object.freeze({
    getTaskRelease: async (input: {
      readonly tenantId: string;
      readonly taskId: string;
    }): Promise<TimeTrackingReleaseReference | null> => {
      void input.tenantId;
      return byTask.get(requireId(input.taskId, "taskId")) ?? null;
    },
  });
}

export function createSequentialTimeTrackingIdGenerator(
  prefix = "ttw",
): IdGenerator {
  const safePrefix = requireId(prefix, "prefix");
  let counter = 0;
  return () => {
    counter += 1;
    return `${safePrefix}-${counter}`;
  };
}

// ---------------------------------------------------------------------------
// Composition root
// ---------------------------------------------------------------------------

function resolveLogger(logger: DatabaseLogger): DatabaseLogger {
  if (
    logger === null ||
    typeof logger !== "object" ||
    typeof logger.info !== "function"
  ) {
    failInvalid("logger", "must provide an info() function.");
  }
  return logger;
}

function validateDependencies(
  dependencies: TimeTrackingDependencies,
): TimeTrackingDependencies {
  const record = requirementRecord(dependencies, "dependencies");
  const transactions = record["transactions"];
  if (
    transactions === null ||
    typeof transactions !== "object" ||
    typeof (transactions as TimeTrackingTransactionManager).run !== "function"
  ) {
    failInvalid("transactions", "must provide a run() function.");
  }
  const clock = record["clock"];
  if (
    clock === null ||
    typeof clock !== "object" ||
    typeof (clock as Clock).now !== "function"
  ) {
    failInvalid("clock", "must provide a now() function.");
  }
  if (typeof record["ids"] !== "function") {
    failInvalid("ids", "must be a function.");
  }
  const logger = record["logger"];
  const tasks = record["tasks"];
  const employees = record["employees"];
  const clients = record["clients"];
  const projects = record["projects"];
  const releases = record["releases"];
  for (const [field, value] of [
    ["tasks", tasks],
    ["employees", employees],
    ["clients", clients],
    ["projects", projects],
    ["releases", releases],
  ] as const) {
    if (value === null || typeof value !== "object") {
      failInvalid(field, "must be an injected port object.");
    }
  }
  return Object.freeze({
    transactions: transactions as TimeTrackingTransactionManager,
    clock: clock as Clock,
    logger: resolveLogger(logger as DatabaseLogger),
    ids: record["ids"] as IdGenerator,
    tasks: tasks as TimeTrackingTaskPort,
    employees: employees as TimeTrackingEmployeePort,
    clients: clients as TimeTrackingClientPort,
    projects: projects as TimeTrackingProjectPort,
    releases: releases as TimeTrackingReleasePort,
  });
}

// START_CONTRACT: createTimeTracking
// INPUTS: Injected transaction manager, clock, logger, id generator and the task/employee/client/project/release ports.
// OUTPUTS: The WorkEntryService, DailyReportService, WorkloadCalculator, TimeProjectionService and cross-module client-change port.
// ERRORS: TIMEWORKTRACKING_INVALID_INPUT for a malformed dependency object.
// END_CONTRACT: createTimeTracking
export function createTimeTracking(
  dependencies: TimeTrackingDependencies,
): TimeTracking {
  const runtime = validateDependencies(dependencies);
  logSafely(
    runtime.logger,
    "info",
    `${TIME_TRACKING_LOG_MARKERS.parityNotes} ${TIME_TRACKING_PARITY_NOTES.length} parity notes active.`,
  );
  return Object.freeze({
    workEntries: createWorkEntryService(runtime),
    dailyReports: createDailyReportService(runtime),
    workload: createWorkloadCalculator(runtime),
    planFact: createTimeProjectionService(runtime),
    clientChange: createClientChangeService(runtime),
  });
}


