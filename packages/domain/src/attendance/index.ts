// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Manage work schedules, attendance, presence types and the production calendar used by billing.
// SCOPE: Tenant-scoped, versioned work-schedule aggregate transcribed from Document.ГрафикРабочегоВремени
//        (header Сотрудник + document date month, NumberLength 9, tabular График with a day Период and
//        four composite time-or-enum slots: ДатаПланируемогоПрихода/Ухода and
//        ДатаФактическогоПрихода/Ухода, plus Комментарий). The slot union is the dump's composite type:
//        a whole-minute HH:mm time of day or a canonical Enum.ВидыЯвокНаРабочемМесте value (Отпуск,
//        Удаленно, Больничный, Выезд, Отгул). There is no separate absence enum in the dump; a missing
//        time is the absence representation. Planned and actual values are preserved, the day presence
//        type is derived only from the enum-valued slots, and actual values may only be written by a
//        full-rights (user:manage) actor, mirroring the form's read-only conditional formatting.
//        Recorder-subordinate daily records mirror the two registers the dump writes:
//        InformationRegister.РабочееВремя (Periodicity=Day, WriteMode=RecorderSubordinate; employee,
//        day period, planned ВремяНачала/ВремяОкончания) and InformationRegister.ТабельПосещений
//        (Periodicity=Second, WriteMode=RecorderSubordinate; employee, second-precision presence events,
//        МестоПребывания and canonical Enum.ТипыПребывания Вход/Выход/Спам). Exactly one work-time and
//        one attendance record exists per employee/business day, keyed by an idempotent source key;
//        replaying an identical payload is a no-op and a changed payload bumps the optimistic version and
//        appends a history snapshot. The production calendar mirrors
//        InformationRegister.ПроизводственныйКалендарь (Nonperiodical, Independent; Дата dimension,
//        РабочийДень and canonical Enum.ВидыДнейПроизводственногоКалендаря ВидДня resources, and
//        Неделя/Месяц/Квартал/Год attributes); day types are resolved through the canonical M-014 enum
//        catalogue, РабочийДень is the authoritative working flag, a Предпраздничный working day is a
//        shortened day, and the billing query excludes every non-working day. Business-day boundaries are
//        delegated to an injected business-time port (time zone + clock). Async repository,
//        transaction-manager, clock, logger and id-generator ports; narrow employee and reference-data
//        ports; in-memory adapters for tests; canonical M-003 13-permission authorization with ad-hoc
//        permissions rejected, employee self-read parity and no client-facing schedule/presence surface.
//        No direct PostgreSQL or Node-only import.
// DEPENDS: M-002 Clock/DatabaseLogger/IdGenerator/UtcTimestamp conventions and pure timestamp helpers only;
//          M-003 canonical roles and the 13-permission vocabulary mirrored structurally so no Node-only
//          identity code enters this module; M-011 employees are read through a narrow injected port
//          (never imported); M-014 is imported as the pure canonical enum catalogue and validates every
//          presence/day type. Persistence, clock, id generation and logging are injected.
// LINKS: docs/modules/M-027.xml; docs/verification/V-M-027.xml; UC-011; ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// ScheduleService -> create, update, idempotent source-key upsert, soft delete, read, list and history over one transaction.
// AttendanceService -> idempotent recorder-subordinate daily work-time and attendance records plus reads.
// ProductionCalendarService -> canonical day resolution, range resolution, calendar writes and the billing exclusion query.
// PresenceReportService -> per-day schedule + daily-record + production-calendar presence report with billing exclusion flags.
// BillingCalendarPort -> actor-less narrow calendar port for M-031 so billing never re-implements working-day rules.
// WorkSchedule/ScheduleDay/ScheduleTimeValue -> versioned schedule aggregate with the dump's time-or-presence slot union.
// DailyWorkTimeRecord/DailyAttendanceRecord -> recorder-subordinate daily rows, one per employee/business day.
// ProductionCalendarDayRecord/CalendarDayResolution -> canonical calendar day and its working/shortened/non-working resolution.
// ScheduleAttendanceRepository/AttendanceTransactionManager -> async PostgreSQL-ready persistence ports.
// createInMemoryAttendanceStore -> deterministic test adapter with commit/rollback snapshots.
// createInMemoryAttendanceEmployeePort/createAttendanceBusinessTimePort/createSequentialAttendanceIdGenerator -> injected test adapters.
// createScheduleAttendance -> composition root over transactions, clock, logger, id generator, employees and business time.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-027 initial implementation. Dump evidence (read-only sup_conf_xml):
// - Documents/ГрафикРабочегоВремени.xml: NumberLength=9/NumberAllowedLength=Variable (37-40);
//   attribute Сотрудник -> Catalog.Сотрудники (85-121); tabular section График (124-147) with
//   Период -> xs:dateTime DateFractions=Date (149-188) and four composite attributes typed as BOTH
//   cfg:EnumRef.ВидыЯвокНаРабочемМесте AND xs:dateTime DateFractions=Time: planned arrival (189-229,
//   type block 200-204), planned departure (230-270), actual arrival (271-311), actual departure
//   (312-352); Комментарий String unbounded (353-393). The module models each slot as the exact
//   ScheduleTimeValue union, not as two invented columns.
// - Documents/ГрафикРабочегоВремени/Ext/ObjectModule.bsl:2-11: posting writes ONLY the planned
//   arrival/departure (ВремяНачала/ВремяОкончания) per tabular day to InformationRegister.РабочееВремя.
//   Actual values exist only in the document table; the module preserves them in the aggregate and
//   never invents an actual-time register write.
// - InformationRegisters/РабочееВремя.xml: Periodicity=Day (159), WriteMode=RecorderSubordinate (160);
//   resources ВремяНачала (179) and ВремяОкончания (221), both DateFractions=Time; dimensions
//   Сотрудник (263) and ДеньНедели Number(1,0) (307). The module keys the daily work-time record by
//   employee + business day and derives the weekday from the day instead of duplicating the dimension.
// - Documents/ТабельПриходаУхода.xml: tabular section Сотрудники (84-224) with Дата DateTime (109-147),
//   Сотрудник->Catalog.Сотрудники (149-185) and МестоПребывания->Catalog.МестаПребывания (186-222).
//   Ext/ObjectModule.bsl:2-26 refuses a presence place without ТипПребывания and 28-38 posts one
//   InfoRegister.ТабельПосещений row per tabular row with ТипПребывания taken from the place.
// - InformationRegisters/ТабельПосещений.xml: Periodicity=Second (49), WriteMode=RecorderSubordinate
//   (50); resource МестоПребывания->Catalog.МестаПребывания (67), attribute
//   ТипПребывания->Enum.ТипыПребывания (106), dimension Сотрудник (145). The module stores the day's
//   presence events (canonical Вход/Выход/Спам) inside one recorder-subordinate attendance record per
//   employee/day, keeping the second-precision instants.
// - Enums/ВидыЯвокНаРабочемМесте.xml:41-100: exactly Отпуск, Удаленно, Больничный, Выезд, Отгул.
//   Enums/ТипыПребывания.xml:41-77: exactly Спам, Вход, Выход. Enums/ВидыДнейПроизводственногоКалендаря.xml:
//   97-168: Рабочий, Суббота, Воскресенье, Предпраздничный, Праздник, Нерабочий. All are validated
//   through the canonical M-014 catalogue (createEnumCatalog/getValue), never through a local list only.
// - Documents/ГрафикРабочегоВремени/Forms/ФормаДокумента/Ext/Form/Module.bsl:17 makes a foreign
//   employee's schedule read-only; 299-311 derives actual arrival/departure from the minimum Вход and
//   maximum Выход of ТабельПосещений and copies the planned enum when no event exists; 361-381 makes
//   the actual columns read-only for a non-full-rights user; 405-464 recomputes the same daily
//   min-entry/max-exit slice; 466-511 fills every production-calendar day; 513-567 turns approved
//   vacation days into Отпуск. The module implements the self-read rule, the actual-field authority and
//   the min/max aggregation.
// - InformationRegisters/ПроизводственныйКалендарь.xml: Nonperiodical (49), Independent (50);
//   resources РабочийДень boolean (69) and ВидДня->Enum.ВидыДнейПроизводственногоКалендаря (108);
//   attributes Неделя String(50) (147), Месяц Number(2,0) (190), Квартал Number(2,0) (234),
//   Год Number(4,0) (278); dimension Дата DateFractions=Date (322).
//   Ext/ManagerModule.bsl:2-69 fills the year: РабочийДень is Monday-Friday, Праздник forces false,
//   Рабочий forces true, and the week label is "N (start - end)". The module reproduces the working
//   flag authority, the ISO week label and the derived shortened day (Предпраздничный + working).
// - CommonModules/ОбщийЗадачи/Ext/Module.bsl:1013-1040 counts ВидДня=Праздник days when accruing
//   vacation, and CommonModules/РегламентныеЗаданияСервер/Ext/Module.bsl:700-710 filters billing/day
//   work by ПроизводственныйКалендарь.РабочийДень. The module's billing query excludes every
//   !РабочийДень day and reports the excluded set explicitly.
// - Runtime contract refinement under the approved implementation policy: the documented
//   SCHEDULEATTENDANCE_INVALID_INPUT/POLICY_VIOLATION codes are kept and NOT_FOUND,
//   UNKNOWN_REFERENCE, VERSION_CONFLICT, DUPLICATE_SOURCE, TRANSACTION_FAILED and CALENDAR_INCOMPLETE
//   were added so callers can act on each condition. No purpose, scope, dependency or architecture
//   changed.
// - Authorization parity: the dump has no schedule/attendance permission; schedule reads reuse the
//   self rule plus canonical user:manage/payroll:read for other employees, schedule and daily writes
//   reuse user:manage (the dump's full-rights analogue) and billing reuses payroll:read. No ad-hoc
//   permission is invented and an actor carrying one is rejected.
// - Deferred, never invented: 1C automatic 9-character document numbering (number stays caller-supplied
//   or null); document posting/unposting, register totals, data-lock modes and printed forms; the
//   ДеньНедели register dimension (derived from the day); per-event raw register rows are preserved as
//   an events array inside the required one-row-per-day record; the МестаПребывания.ТипПребывания
//   lookup (the caller supplies the already-resolved canonical event type); production-calendar import
//   from xmlcalendar.ru (no network); second-precision time-of-day values (the business contract uses
//   whole-minute HH:mm); hour-based shortened-day billing (the dump stores no hour field); the exact
//   Пользователи/Сотрудники crosswalk (opaque employee ids supplied by the composition root); and
//   client-facing schedule/presence projections (the dump has none, so every client actor is denied).
// END_CHANGE_SUMMARY

import {
  toUtcTimestamp,
  type Clock,
  type DatabaseLogger,
  type IdGenerator,
  type UtcTimestamp,
} from "../../../data/src/foundation/index";
import { createEnumCatalog } from "../reference-data/index";
import type { EnumCatalog } from "../reference-data/index";

// ---------------------------------------------------------------------------
// Typed errors
// ---------------------------------------------------------------------------

export type ScheduleAttendanceErrorCode =
  | "SCHEDULEATTENDANCE_INVALID_INPUT"
  | "SCHEDULEATTENDANCE_POLICY_VIOLATION"
  | "SCHEDULEATTENDANCE_NOT_FOUND"
  | "SCHEDULEATTENDANCE_UNKNOWN_REFERENCE"
  | "SCHEDULEATTENDANCE_VERSION_CONFLICT"
  | "SCHEDULEATTENDANCE_DUPLICATE_SOURCE"
  | "SCHEDULEATTENDANCE_TRANSACTION_FAILED"
  | "SCHEDULEATTENDANCE_CALENDAR_INCOMPLETE";

export interface ScheduleAttendanceErrorOptions {
  readonly field?: string;
  readonly cause?: unknown;
}

export class ScheduleAttendanceError extends Error {
  readonly code: ScheduleAttendanceErrorCode;
  readonly field: string | undefined;
  override readonly cause: unknown;

  constructor(
    code: ScheduleAttendanceErrorCode,
    message: string,
    options: ScheduleAttendanceErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field;
    this.cause = options.cause;
  }
}

export function isScheduleAttendanceError(
  value: unknown,
): value is ScheduleAttendanceError {
  return value instanceof ScheduleAttendanceError;
}

function failInvalid(field: string, requirement: string): never {
  throw new ScheduleAttendanceError(
    "SCHEDULEATTENDANCE_INVALID_INPUT",
    `${field} ${requirement}`,
    { field },
  );
}

function failPolicy(
  message: string,
  field = "permission",
  reason = "policy",
): never {
  throw new ScheduleAttendanceError(
    "SCHEDULEATTENDANCE_POLICY_VIOLATION",
    message,
    { field, cause: reason },
  );
}

function failNotFound(entity: string, field = "id"): never {
  throw new ScheduleAttendanceError(
    "SCHEDULEATTENDANCE_NOT_FOUND",
    `${entity} was not found.`,
    { field },
  );
}

function failUnknownReference(field: string, entity: string): never {
  throw new ScheduleAttendanceError(
    "SCHEDULEATTENDANCE_UNKNOWN_REFERENCE",
    `${field} must reference an existing ${entity}.`,
    { field },
  );
}

function failVersionConflict(
  entity: string,
  expected: bigint,
  actual: bigint,
): never {
  throw new ScheduleAttendanceError(
    "SCHEDULEATTENDANCE_VERSION_CONFLICT",
    `${entity} was modified concurrently; reload and retry with the current version.`,
    { field: "expectedVersion", cause: { expected, actual } },
  );
}

function failDuplicateSource(field = "sourceKey"): never {
  throw new ScheduleAttendanceError(
    "SCHEDULEATTENDANCE_DUPLICATE_SOURCE",
    `${field} already identifies another attendance record in this tenant.`,
    { field },
  );
}

function failCalendarIncomplete(): never {
  throw new ScheduleAttendanceError(
    "SCHEDULEATTENDANCE_CALENDAR_INCOMPLETE",
    "The production calendar does not cover the requested date range.",
    { field: "date" },
  );
}

// ---------------------------------------------------------------------------
// Canonical M-003 authority vocabulary (structurally mirrored)
// ---------------------------------------------------------------------------

/**
 * Exact canonical M-003 identity permission vocabulary. An ad-hoc value such as
 * attendance:write fails closed; this module never invents an attendance permission.
 * Mirrored instead of imported because M-003 pulls Node-only credential code into the
 * module graph.
 */
export const SCHEDULE_ATTENDANCE_PERMISSIONS = Object.freeze([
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

export type ScheduleAttendancePermission =
  (typeof SCHEDULE_ATTENDANCE_PERMISSIONS)[number];

const SCHEDULE_ATTENDANCE_PERMISSION_SET: ReadonlySet<string> = new Set(
  SCHEDULE_ATTENDANCE_PERMISSIONS,
);

/**
 * M-003 has no schedule/attendance permission. The dump only distinguishes the owner
 * from a full-rights user (Пользователи.ЭтоПолноправныйПользовательИБ) and payroll-adjacent
 * readers; self reads need no permission, privileged reads and every write reuse
 * user:manage, finance reads reuse payroll:read.
 */
export const SCHEDULE_ATTENDANCE_PERMISSION_POLICY = Object.freeze({
  fullRights: "user:manage",
  financeRead: "payroll:read",
  scheduleWrite: "user:manage",
  actualWrite: "user:manage",
  attendanceWrite: "user:manage",
  calendarWrite: "user:manage",
  billing: "payroll:read",
} as const);

const ROLE_PERMISSIONS: Readonly<
  Record<string, readonly ScheduleAttendancePermission[]>
> = Object.freeze({
  administrator: SCHEDULE_ATTENDANCE_PERMISSIONS,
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

export type ScheduleAttendanceActorKind = "internal" | "client";

export interface ScheduleAttendanceActor {
  readonly id: string;
  readonly kind: ScheduleAttendanceActorKind;
  /** Internal users carry the tenant id; client users carry their counterparty id. */
  readonly employerId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  /** Composition-root crosswalk to Catalog.Сотрудники. */
  readonly employeeId?: string | null;
}

// ---------------------------------------------------------------------------
// Canonical dump values (each name is also validated through the M-014 catalogue)
// ---------------------------------------------------------------------------

/** Exact Enum.ВидыЯвокНаРабочемМесте values in declaration order. */
export const SCHEDULE_PRESENCE_TYPES = Object.freeze([
  "Отпуск",
  "Удаленно",
  "Больничный",
  "Выезд",
  "Отгул",
] as const);

export type SchedulePresenceType = (typeof SCHEDULE_PRESENCE_TYPES)[number];

const SCHEDULE_PRESENCE_TYPE_SET: ReadonlySet<string> = new Set(
  SCHEDULE_PRESENCE_TYPES,
);

/** Exact Enum.ТипыПребывания values in declaration order (ТабельПосещений events). */
export const PRESENCE_EVENT_TYPES = Object.freeze([
  "Спам",
  "Вход",
  "Выход",
] as const);

export type PresenceEventType = (typeof PRESENCE_EVENT_TYPES)[number];

const PRESENCE_EVENT_TYPE_SET: ReadonlySet<string> = new Set(
  PRESENCE_EVENT_TYPES,
);

/** Exact Enum.ВидыДнейПроизводственногоКалендаря values in declaration order. */
export const PRODUCTION_DAY_TYPES = Object.freeze([
  "Рабочий",
  "Суббота",
  "Воскресенье",
  "Предпраздничный",
  "Праздник",
  "Нерабочий",
] as const);

export type ProductionDayType = (typeof PRODUCTION_DAY_TYPES)[number];

const PRODUCTION_DAY_TYPE_SET: ReadonlySet<string> = new Set(
  PRODUCTION_DAY_TYPES,
);

export const SCHEDULE_PRESENCE_ENUM = "ВидыЯвокНаРабочемМесте";
export const PRESENCE_EVENT_ENUM = "ТипыПребывания";
export const PRODUCTION_CALENDAR_DAY_ENUM = "ВидыДнейПроизводственногоКалендаря";

// ---------------------------------------------------------------------------
// Log markers (never include payloads, dates, times, employees or presence labels)
// ---------------------------------------------------------------------------

export const SCHEDULE_ATTENDANCE_LOG_MARKERS = Object.freeze({
  validateDay: "[ScheduleAttendance][ScheduleService][BLOCK_VALIDATE_DAY]",
  resolveDay:
    "[ScheduleAttendance][ProductionCalendarService][BLOCK_RESOLVE_DAY]",
  upsertWorkTime:
    "[ScheduleAttendance][AttendanceService][BLOCK_UPSERT_DAILY_WORK_TIME]",
  upsertAttendance:
    "[ScheduleAttendance][AttendanceService][BLOCK_UPSERT_DAILY_ATTENDANCE]",
  billingExclusion:
    "[ScheduleAttendance][ProductionCalendarService][BLOCK_BILLING_EXCLUSION]",
  presenceReport:
    "[ScheduleAttendance][PresenceReportService][BLOCK_PROJECT_PRESENCE_REPORT]",
  commit: "[ScheduleAttendance][AttendanceUnitOfWork][BLOCK_COMMIT]",
  rollback: "[ScheduleAttendance][AttendanceUnitOfWork][BLOCK_ROLLBACK]",
  parityNotes:
    "[ScheduleAttendance][ScheduleAttendanceParityNotes][BLOCK_PARITY_NOTES]",
});

// ---------------------------------------------------------------------------
// Parity notes (documented decisions, no invented dump fields)
// ---------------------------------------------------------------------------

export interface ScheduleAttendanceParityNote {
  readonly id: string;
  readonly summary: string;
  readonly bslEvidence: string;
  readonly activeBehaviour: string;
  readonly divergence: string;
}

export const SCHEDULE_ATTENDANCE_PARITY_NOTES: readonly ScheduleAttendanceParityNote[] =
  Object.freeze([
    Object.freeze({
      id: "composite-time-or-presence",
      summary:
        "The dump types all four schedule time slots as BOTH xs:dateTime(Time) and Enum.ВидыЯвокНаРабочемМесте.",
      bslEvidence:
        "Documents/ГрафикРабочегоВремени.xml:189-352 (type blocks 200-204, 241-245, 282-286, 323-327)",
      activeBehaviour:
        "A slot is the exact union of a whole-minute HH:mm time or a canonical presence type; a day's presenceType is derived from the enum-valued slots and must be singular.",
      divergence:
        "None; seconds of the 1C Time fraction are rejected because the business contract is whole-minute.",
    }),
    Object.freeze({
      id: "no-separate-absence-enum",
      summary:
        "No absence enum exists in the dump; absence is a missing time, and the only presence exception values are the five Enum.ВидыЯвокНаРабочемМесте values.",
      bslEvidence:
        "Enums/ВидыЯвокНаРабочемМесте.xml:41-100; Enums/*.xml has no absence enum",
      activeBehaviour:
        "Only Отпуск, Удаленно, Больничный, Выезд and Отгул are accepted; an ad-hoc absence/sick/vacation label is rejected with a typed invalid-input error.",
      divergence:
        "None; no absence, прогул or невыход value is invented.",
    }),
    Object.freeze({
      id: "actual-presence-derivation",
      summary:
        "Actual arrival/departure are derived from the day's minimum Вход and maximum Выход, and a planned enum is copied when no event exists.",
      bslEvidence:
        "Documents/ГрафикРабочегоВремени/Forms/ФормаДокумента/Ext/Form/Module.bsl:299-311, 405-464",
      activeBehaviour:
        "The attendance daily record preserves the raw second-precision events; firstEntryTime/lastExitTime are the business-time minimum entry and maximum exit of the day, matching the form.",
      divergence:
        "The dump writes one register row per event and the form aggregates on read; the module stores the day's event array inside the required one-row-per-employee/day recorder-subordinate record.",
    }),
    Object.freeze({
      id: "planned-only-register-write",
      summary:
        "Posting a schedule writes only planned times to РабочееВремя; actual values stay in the document table.",
      bslEvidence:
        "Documents/ГрафикРабочегоВремени/Ext/ObjectModule.bsl:2-11; InformationRegisters/РабочееВремя.xml:159-160, 179-221",
      activeBehaviour:
        "The work-time daily record carries planned arrival/departure with recorder attribution; no actual-time register row is invented.",
      divergence:
        "The register's ДеньНедели dimension is derived from the employee/day key instead of being duplicated.",
    }),
    Object.freeze({
      id: "recorder-subordinate-daily-rows",
      summary:
        "РабочееВремя and ТабельПосещений are both WriteMode=RecorderSubordinate.",
      bslEvidence:
        "InformationRegisters/РабочееВремя.xml:159-160; InformationRegisters/ТабельПосещений.xml:49-50",
      activeBehaviour:
        "Each employee/business day has exactly one work-time and one attendance record with recorderId, recordedByActorId and sourceKey; replaying the same source key and payload is a no-op.",
      divergence:
        "The register Recorder standard attribute is modelled as an opaque recorder id plus the authorized actor id, because recorder documents are owned by other modules.",
    }),
    Object.freeze({
      id: "actual-field-authority",
      summary:
        "A non-full-rights user sees his own schedule read-only for the actual columns.",
      bslEvidence:
        "Documents/ГрафикРабочегоВремени/Forms/ФормаДокумента/Ext/Form/Module.bsl:17, 361-381",
      activeBehaviour:
        "An employee may read his own schedule but may only change planned slots; any new or changed actual value requires canonical user:manage (the full-rights analogue).",
      divergence:
        "The dump hides editability in conditional formatting; the module enforces it as a typed policy denial on the server.",
    }),
    Object.freeze({
      id: "production-calendar-authority",
      summary:
        "РабочийДень is the authoritative working flag; Предпраздничный is a shortened working day and Праздник/Суббота/Воскресенье/Нерабочий are non-working by default.",
      bslEvidence:
        "InformationRegisters/ПроизводственныйКалендарь.xml:49-50, 69-108, 147-322; Ext/ManagerModule.bsl:32-67",
      activeBehaviour:
        "Day types are validated through M-014, resolution reports working/shortened/non-working and every billing query excludes !workingDay days.",
      divergence:
        "Hour-based shortened-day arithmetic is deferred because the dump stores no hour resource.",
    }),
    Object.freeze({
      id: "client-isolation",
      summary:
        "The dump exposes schedules and presence only to internal users; there is no client portal surface for them.",
      bslEvidence:
        "Documents/ГрафикРабочегоВремени.xml:85-121; Documents/ТабельПриходаУхода/Ext/ObjectModule.bsl:2-38",
      activeBehaviour:
        "Every service denies a client actor with a typed policy error before any read, and self projections redact recorder, source key and presence place.",
      divergence:
        "Defense in depth consistent with M-003; no internal attendance data reaches a client actor.",
    }),
  ]);

// ---------------------------------------------------------------------------
// Aggregates
// ---------------------------------------------------------------------------

/**
 * A schedule time slot is the dump's composite type: a whole-minute time of day or a
 * canonical Enum.ВидыЯвокНаРабочемМесте presence type.
 */
export type ScheduleTimeValue =
  | { readonly kind: "time"; readonly time: string }
  | { readonly kind: "presence"; readonly presenceType: SchedulePresenceType };

export type ScheduleTimeInput =
  | string
  | { readonly kind: "time"; readonly time: string }
  | { readonly kind: "presence"; readonly presenceType: string };

export interface ScheduleDayInput {
  /** Calendar day (DateFractions=Date) as YYYY-MM-DD. */
  readonly date: string;
  readonly plannedArrival: ScheduleTimeInput;
  readonly plannedDeparture: ScheduleTimeInput;
  readonly actualArrival?: ScheduleTimeInput | null;
  readonly actualDeparture?: ScheduleTimeInput | null;
  /** Комментарий (String, unbounded in the dump; bounded by the module for safety). */
  readonly comment?: string | null;
}

export interface ScheduleDay {
  readonly date: string;
  readonly plannedArrival: ScheduleTimeValue;
  readonly plannedDeparture: ScheduleTimeValue;
  readonly actualArrival: ScheduleTimeValue | null;
  readonly actualDeparture: ScheduleTimeValue | null;
  /** Derived from the enum-valued slots; null on a working schedule. */
  readonly presenceType: SchedulePresenceType | null;
  readonly comment: string | null;
}

export interface WorkScheduleContent {
  /** Сотрудник. */
  readonly employeeId: string;
  /** Document date month (the dump fills a month of rows). */
  readonly periodMonth: string;
  /** Standard 1C Number (String, 9, variable); null when numbering is deferred. */
  readonly sourceNumber: string | null;
  readonly days: readonly ScheduleDay[];
  /** Idempotent source key (1C Ref UUID or migration key). */
  readonly sourceKey: string;
}

export interface WorkSchedule extends WorkScheduleContent {
  readonly id: string;
  readonly tenantId: string;
  readonly version: bigint;
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly deletedBy: string | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export type ScheduleDayView = ScheduleDay;

export interface WorkScheduleView {
  readonly id: string;
  readonly employeeId: string;
  readonly periodMonth: string;
  readonly sourceNumber: string | null;
  readonly days: readonly ScheduleDayView[];
  readonly sourceKey: string | null;
  readonly version: bigint;
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
  readonly redactedFields: readonly string[];
}

// ---------------------------------------------------------------------------
// Recorder-subordinate daily records
// ---------------------------------------------------------------------------

export interface DailyWorkTimeContent {
  readonly employeeId: string;
  /** Business day (РабочееВремя Periodicity=Day). */
  readonly workDate: string;
  /** РабочееВремя.ВремяНачала. */
  readonly plannedArrival: ScheduleTimeValue;
  /** РабочееВремя.ВремяОкончания. */
  readonly plannedDeparture: ScheduleTimeValue;
  /** Opaque Recorder reference (the document or job that posted the row). */
  readonly recorderId: string;
  readonly sourceKey: string;
}

export interface DailyWorkTimeRecord extends DailyWorkTimeContent {
  readonly id: string;
  readonly tenantId: string;
  readonly recordedByActorId: string;
  readonly version: bigint;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface PresenceEvent {
  /** Second-precision event instant (ТабельПосещений Periodicity=Second), canonical UTC. */
  readonly at: UtcTimestamp;
  readonly presenceType: PresenceEventType;
  readonly presencePlaceId: string;
}

export interface DailyAttendanceContent {
  readonly employeeId: string;
  /** Business day that owns the second-precision events. */
  readonly workDate: string;
  readonly events: readonly PresenceEvent[];
  readonly recorderId: string;
  readonly sourceKey: string;
}

export interface DailyAttendanceRecord extends DailyAttendanceContent {
  readonly id: string;
  readonly tenantId: string;
  readonly recordedByActorId: string;
  readonly version: bigint;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface DailyWorkTimeView {
  readonly id: string;
  readonly employeeId: string;
  readonly workDate: string;
  readonly plannedArrival: ScheduleTimeValue;
  readonly plannedDeparture: ScheduleTimeValue;
  readonly recorderId: string | null;
  readonly recordedByActorId: string | null;
  readonly sourceKey: string | null;
  readonly version: bigint;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
  readonly redactedFields: readonly string[];
}

export interface PresenceEventView {
  readonly at: UtcTimestamp;
  readonly presenceType: PresenceEventType;
  readonly presencePlaceId: string | null;
}

export interface DailyAttendanceView {
  readonly id: string;
  readonly employeeId: string;
  readonly workDate: string;
  readonly events: readonly PresenceEventView[];
  /** Business-time minimum Вход of the day, HH:mm; null when absent. */
  readonly firstEntryTime: string | null;
  /** Business-time maximum Выход of the day, HH:mm; null when absent. */
  readonly lastExitTime: string | null;
  readonly recorderId: string | null;
  readonly recordedByActorId: string | null;
  readonly sourceKey: string | null;
  readonly version: bigint;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
  readonly redactedFields: readonly string[];
}

// ---------------------------------------------------------------------------
// Production calendar
// ---------------------------------------------------------------------------

export interface ProductionCalendarDayRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly date: string;
  readonly dayType: ProductionDayType;
  /** РабочийДень: authoritative working flag. */
  readonly workingDay: boolean;
  readonly week: string;
  readonly month: number;
  readonly quarter: number;
  readonly year: number;
  readonly version: bigint;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface CalendarDayResolution {
  readonly date: string;
  readonly dayType: ProductionDayType;
  readonly workingDay: boolean;
  /** Предпраздничный working day (the dump stores no hour resource). */
  readonly shortened: boolean;
  readonly nonWorking: boolean;
  readonly week: string;
  readonly month: number;
  readonly quarter: number;
  readonly year: number;
  readonly version: bigint;
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

export type AttendanceRecordKind =
  | "work-schedule"
  | "daily-work-time"
  | "daily-attendance";

export type AttendanceWriteOperation =
  | "create"
  | "update"
  | "soft-delete"
  | "upsert";

export interface WorkScheduleSnapshot {
  readonly kind: "work-schedule";
  readonly content: WorkScheduleContent;
}

export interface DailyWorkTimeSnapshot {
  readonly kind: "daily-work-time";
  readonly content: DailyWorkTimeContent;
}

export interface DailyAttendanceSnapshot {
  readonly kind: "daily-attendance";
  readonly content: DailyAttendanceContent;
}

export type AttendanceHistorySnapshot =
  | WorkScheduleSnapshot
  | DailyWorkTimeSnapshot
  | DailyAttendanceSnapshot;

export interface AttendanceHistoryEntry {
  readonly id: string;
  readonly tenantId: string;
  readonly recordKind: AttendanceRecordKind;
  readonly recordId: string;
  /** 1-based append-only sequence per record. */
  readonly sequence: number;
  readonly operation: AttendanceWriteOperation;
  readonly actorId: string;
  readonly occurredAt: UtcTimestamp;
  readonly version: bigint;
  readonly before: AttendanceHistorySnapshot | null;
  readonly after: AttendanceHistorySnapshot;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export interface CreateWorkScheduleInput {
  /** Defaults to the actor's employee crosswalk. */
  readonly employeeId?: string;
  readonly periodMonth: string;
  readonly sourceNumber?: string | null;
  readonly days: readonly ScheduleDayInput[];
  /** Defaults to a generated id; unique per tenant. */
  readonly sourceKey?: string;
}

export interface WorkSchedulePatch {
  readonly periodMonth?: string;
  readonly sourceNumber?: string | null;
  readonly days?: readonly ScheduleDayInput[];
}

export interface UpdateWorkScheduleInput {
  readonly scheduleId: string;
  readonly expectedVersion: bigint | number | string;
  readonly patch: WorkSchedulePatch;
}

export interface UpsertWorkScheduleInput {
  readonly employeeId?: string;
  readonly periodMonth: string;
  readonly sourceNumber?: string | null;
  readonly days: readonly ScheduleDayInput[];
  readonly sourceKey: string;
}

export interface SoftDeleteWorkScheduleInput {
  readonly scheduleId: string;
  readonly expectedVersion: bigint | number | string;
}

export interface ListWorkSchedulesFilter {
  readonly employeeId?: string;
  readonly periodMonth?: string;
  readonly includeDeleted?: boolean;
}

export interface ScheduleWriteResult {
  readonly schedule: WorkScheduleView;
  readonly history: AttendanceHistoryEntry | null;
  readonly changed: boolean;
}

export interface ScheduleUpsertResult extends ScheduleWriteResult {
  readonly created: boolean;
}

export interface UpsertDailyWorkTimeInput {
  /** Defaults to the actor's employee crosswalk. */
  readonly employeeId?: string;
  readonly workDate: string;
  readonly plannedArrival: ScheduleTimeInput;
  readonly plannedDeparture: ScheduleTimeInput;
  /** Opaque Recorder reference; defaults to the actor's employee or user id. */
  readonly recorderId?: string;
  readonly sourceKey: string;
  readonly expectedVersion?: bigint | number | string;
}

export interface AttendanceEventInput {
  readonly at: UtcTimestamp;
  readonly presenceType: string;
  readonly presencePlaceId: string;
}

export interface UpsertDailyAttendanceInput {
  readonly employeeId?: string;
  readonly workDate: string;
  readonly events: readonly AttendanceEventInput[];
  /** Opaque Recorder reference; defaults to the actor's employee or user id. */
  readonly recorderId?: string;
  readonly sourceKey: string;
  readonly expectedVersion?: bigint | number | string;
}

export interface DailyRecordFilter {
  readonly employeeId?: string;
  readonly from: string;
  readonly to: string;
}

export interface DailyWorkTimeWriteResult {
  readonly record: DailyWorkTimeView;
  readonly history: AttendanceHistoryEntry | null;
  readonly created: boolean;
  readonly changed: boolean;
}

export interface DailyAttendanceWriteResult {
  readonly record: DailyAttendanceView;
  readonly history: AttendanceHistoryEntry | null;
  readonly created: boolean;
  readonly changed: boolean;
}

export interface UpsertProductionCalendarDayInput {
  readonly date: string;
  readonly dayType: string;
  readonly workingDay: boolean;
  readonly expectedVersion?: bigint | number | string;
}

export interface ProductionCalendarDayWriteResult {
  readonly day: CalendarDayResolution;
  readonly created: boolean;
  readonly changed: boolean;
}

export interface DateRangeInput {
  readonly from: string;
  readonly to: string;
}

export interface BillingQueryResult {
  readonly from: string;
  readonly to: string;
  readonly billableDays: readonly CalendarDayResolution[];
  readonly excludedDays: readonly CalendarDayResolution[];
  readonly billableDayCount: number;
  readonly excludedDayCount: number;
}

export interface PresenceReportInput {
  /** Defaults to the actor's employee crosswalk. */
  readonly employeeId?: string;
  readonly from: string;
  readonly to: string;
}

export interface PresenceReportDay {
  readonly date: string;
  readonly dayType: ProductionDayType;
  readonly workingDay: boolean;
  readonly shortened: boolean;
  /** Billing day: true only for a production-calendar working day. */
  readonly billable: boolean;
  /** Non-working days are excluded from billing. */
  readonly billingExcluded: boolean;
  readonly scheduled: ScheduleDayView | null;
  readonly workTime: DailyWorkTimeView | null;
  readonly attendance: DailyAttendanceView | null;
}

export interface PresenceReport {
  readonly employeeId: string;
  readonly from: string;
  readonly to: string;
  readonly days: readonly PresenceReportDay[];
  readonly billableDayCount: number;
  readonly excludedDayCount: number;
}

// ---------------------------------------------------------------------------
// Ports and repositories
// ---------------------------------------------------------------------------

/** Narrow read-only projection of the M-011 employee aggregate. */
export interface AttendanceEmployeeReference {
  readonly employeeId: string;
  readonly isDeleted: boolean;
}

export interface AttendanceEmployeePort {
  readonly get: (input: {
    readonly tenantId: string;
    readonly employeeId: string;
  }) => Promise<AttendanceEmployeeReference | null>;
}

export interface ZonedBusinessTimeParts {
  readonly timeZone: string;
  readonly isoDate: string;
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  /** 0 = Sunday .. 6 = Saturday. */
  readonly weekday: number;
  readonly minutesOfDay: number;
}

/**
 * Business-time port delegated by the composition root: the module never assumes UTC or
 * a server-local zone for day boundaries or presence times.
 */
export interface AttendanceBusinessTimePort {
  readonly timeZone: string;
  readonly now: () => UtcTimestamp;
  readonly toBusinessDate: (instant: UtcTimestamp) => string;
  readonly toZonedParts: (instant: UtcTimestamp) => ZonedBusinessTimeParts;
}

export interface CreateAttendanceBusinessTimeOptions {
  readonly timeZone: string;
  readonly clock: Clock;
}

export interface WorkScheduleRepository {
  readonly findById: (id: string) => Promise<WorkSchedule | null>;
  readonly findBySourceKey: (
    tenantId: string,
    sourceKey: string,
  ) => Promise<WorkSchedule | null>;
  readonly listByTenant: (tenantId: string) => Promise<readonly WorkSchedule[]>;
  readonly listByEmployee: (
    tenantId: string,
    employeeId: string,
  ) => Promise<readonly WorkSchedule[]>;
  readonly insert: (record: WorkSchedule) => Promise<void>;
  readonly save: (
    record: WorkSchedule,
    expectedVersion: bigint,
  ) => Promise<void>;
}

export interface AttendanceHistoryRepository {
  readonly listByRecord: (
    tenantId: string,
    recordKind: AttendanceRecordKind,
    recordId: string,
  ) => Promise<readonly AttendanceHistoryEntry[]>;
  /** Append-only: implementations reject updates and duplicate sequences. */
  readonly append: (entry: AttendanceHistoryEntry) => Promise<void>;
}

export interface DailyWorkTimeRepository {
  readonly findById: (id: string) => Promise<DailyWorkTimeRecord | null>;
  readonly findBySourceKey: (
    tenantId: string,
    sourceKey: string,
  ) => Promise<DailyWorkTimeRecord | null>;
  readonly findByEmployeeDay: (
    tenantId: string,
    employeeId: string,
    workDate: string,
  ) => Promise<DailyWorkTimeRecord | null>;
  readonly listByEmployeeRange: (
    tenantId: string,
    employeeId: string,
    from: string,
    to: string,
  ) => Promise<readonly DailyWorkTimeRecord[]>;
  readonly insert: (record: DailyWorkTimeRecord) => Promise<void>;
  readonly save: (
    record: DailyWorkTimeRecord,
    expectedVersion: bigint,
  ) => Promise<void>;
}

export interface DailyAttendanceRepository {
  readonly findById: (id: string) => Promise<DailyAttendanceRecord | null>;
  readonly findBySourceKey: (
    tenantId: string,
    sourceKey: string,
  ) => Promise<DailyAttendanceRecord | null>;
  readonly findByEmployeeDay: (
    tenantId: string,
    employeeId: string,
    workDate: string,
  ) => Promise<DailyAttendanceRecord | null>;
  readonly listByEmployeeRange: (
    tenantId: string,
    employeeId: string,
    from: string,
    to: string,
  ) => Promise<readonly DailyAttendanceRecord[]>;
  readonly insert: (record: DailyAttendanceRecord) => Promise<void>;
  readonly save: (
    record: DailyAttendanceRecord,
    expectedVersion: bigint,
  ) => Promise<void>;
}

export interface ProductionCalendarRepository {
  readonly findByDate: (
    tenantId: string,
    date: string,
  ) => Promise<ProductionCalendarDayRecord | null>;
  readonly listRange: (
    tenantId: string,
    from: string,
    to: string,
  ) => Promise<readonly ProductionCalendarDayRecord[]>;
  readonly upsert: (record: ProductionCalendarDayRecord) => Promise<void>;
}

export interface ScheduleAttendanceRepositories {
  readonly schedules: WorkScheduleRepository;
  readonly history: AttendanceHistoryRepository;
  readonly dailyWorkTime: DailyWorkTimeRepository;
  readonly dailyAttendance: DailyAttendanceRepository;
  readonly productionCalendar: ProductionCalendarRepository;
}

export interface AttendanceTransaction extends ScheduleAttendanceRepositories {
  readonly id: string;
}

/** PostgreSQL-ready unit of work; services never hold a pool. */
export interface AttendanceTransactionManager {
  readonly run: <TResult>(
    operation: (transaction: AttendanceTransaction) => Promise<TResult>,
  ) => Promise<TResult>;
}

/**
 * Narrow actor-less calendar port for M-031. The caller authorizes the billing read
 * (canonical payroll:read); the port only enforces the production-calendar rule and
 * fails closed on a calendar gap.
 */
export interface BillingCalendarPort {
  readonly isWorkingDay: (
    tenantId: string,
    date: string,
  ) => Promise<boolean>;
  readonly listBillableDates: (
    tenantId: string,
    from: string,
    to: string,
  ) => Promise<readonly string[]>;
  readonly countBillableDays: (
    tenantId: string,
    from: string,
    to: string,
  ) => Promise<number>;
}

// ---------------------------------------------------------------------------
// Service ports
// ---------------------------------------------------------------------------

export interface ScheduleService {
  readonly create: (
    actor: ScheduleAttendanceActor,
    input: CreateWorkScheduleInput,
  ) => Promise<ScheduleWriteResult>;
  readonly update: (
    actor: ScheduleAttendanceActor,
    input: UpdateWorkScheduleInput,
  ) => Promise<ScheduleWriteResult>;
  readonly upsert: (
    actor: ScheduleAttendanceActor,
    input: UpsertWorkScheduleInput,
  ) => Promise<ScheduleUpsertResult>;
  readonly softDelete: (
    actor: ScheduleAttendanceActor,
    input: SoftDeleteWorkScheduleInput,
  ) => Promise<ScheduleWriteResult>;
  readonly get: (
    actor: ScheduleAttendanceActor,
    scheduleId: string,
  ) => Promise<WorkScheduleView>;
  readonly list: (
    actor: ScheduleAttendanceActor,
    filter?: ListWorkSchedulesFilter,
  ) => Promise<readonly WorkScheduleView[]>;
  /** Audit history is privileged (user:manage or payroll:read). */
  readonly history: (
    actor: ScheduleAttendanceActor,
    scheduleId: string,
  ) => Promise<readonly AttendanceHistoryEntry[]>;
}

export interface AttendanceService {
  readonly upsertWorkTime: (
    actor: ScheduleAttendanceActor,
    input: UpsertDailyWorkTimeInput,
  ) => Promise<DailyWorkTimeWriteResult>;
  readonly upsertAttendance: (
    actor: ScheduleAttendanceActor,
    input: UpsertDailyAttendanceInput,
  ) => Promise<DailyAttendanceWriteResult>;
  readonly getWorkTime: (
    actor: ScheduleAttendanceActor,
    input: { readonly employeeId?: string; readonly workDate: string },
  ) => Promise<DailyWorkTimeView | null>;
  readonly getAttendance: (
    actor: ScheduleAttendanceActor,
    input: { readonly employeeId?: string; readonly workDate: string },
  ) => Promise<DailyAttendanceView | null>;
  readonly listWorkTime: (
    actor: ScheduleAttendanceActor,
    filter: DailyRecordFilter,
  ) => Promise<readonly DailyWorkTimeView[]>;
  readonly listAttendance: (
    actor: ScheduleAttendanceActor,
    filter: DailyRecordFilter,
  ) => Promise<readonly DailyAttendanceView[]>;
}

export interface ProductionCalendarService {
  readonly upsertDay: (
    actor: ScheduleAttendanceActor,
    input: UpsertProductionCalendarDayInput,
  ) => Promise<ProductionCalendarDayWriteResult>;
  readonly resolveDay: (
    actor: ScheduleAttendanceActor,
    date: string,
  ) => Promise<CalendarDayResolution>;
  readonly resolveRange: (
    actor: ScheduleAttendanceActor,
    range: DateRangeInput,
  ) => Promise<readonly CalendarDayResolution[]>;
  readonly getDay: (
    actor: ScheduleAttendanceActor,
    date: string,
  ) => Promise<CalendarDayResolution | null>;
  /** Billing exclusion: returns only working days (canonical payroll:read). */
  readonly listBillableDays: (
    actor: ScheduleAttendanceActor,
    range: DateRangeInput,
  ) => Promise<readonly CalendarDayResolution[]>;
  readonly countBillableDays: (
    actor: ScheduleAttendanceActor,
    range: DateRangeInput,
  ) => Promise<number>;
  readonly queryBilling: (
    actor: ScheduleAttendanceActor,
    range: DateRangeInput,
  ) => Promise<BillingQueryResult>;
}

export interface PresenceReportService {
  readonly report: (
    actor: ScheduleAttendanceActor,
    input: PresenceReportInput,
  ) => Promise<PresenceReport>;
}

export interface ScheduleAttendanceDependencies {
  readonly transactions: AttendanceTransactionManager;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly ids: IdGenerator;
  readonly employees: AttendanceEmployeePort;
  readonly businessTime: AttendanceBusinessTimePort;
  /** Defaults to the canonical M-014 catalogue built with a no-op logger. */
  readonly enumCatalog?: EnumCatalog;
}

export interface ScheduleAttendance {
  readonly schedules: ScheduleService;
  readonly attendance: AttendanceService;
  readonly productionCalendar: ProductionCalendarService;
  readonly presenceReport: PresenceReportService;
  readonly billingCalendar: BillingCalendarPort;
}

// ---------------------------------------------------------------------------
// Runtime and validation helpers
// ---------------------------------------------------------------------------

const MAX_ID_LENGTH = 128;
const MAX_SOURCE_NUMBER_LENGTH = 9;
const MAX_COMMENT_LENGTH = 2_000;
const MAX_RANGE_DAYS = 3_660;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/;
const TIME_OF_DAY_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const WEEKDAY_INDEX: Readonly<Record<string, number>> = Object.freeze({
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
});

interface AttendanceRuntime {
  readonly transactions: AttendanceTransactionManager;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly ids: IdGenerator;
  readonly employees: AttendanceEmployeePort;
  readonly businessTime: AttendanceBusinessTimePort;
  readonly enumCatalog: EnumCatalog;
}

let defaultEnumCatalog: EnumCatalog | undefined;

function canonicalEnumCatalog(): EnumCatalog {
  defaultEnumCatalog ??= createEnumCatalog();
  return defaultEnumCatalog;
}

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

function requireText(
  value: unknown,
  field: string,
  maxLength: number,
): string {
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

/** ТабельПосещений is periodic by Second; event instants keep whole-second precision. */
function normalizeSecond(value: unknown, field: string): UtcTimestamp {
  const timestamp = requireTimestamp(value, field);
  const milliseconds = Date.parse(timestamp);
  if (milliseconds % 1000 === 0) {
    return timestamp;
  }
  return toUtcTimestamp(new Date(Math.floor(milliseconds / 1000) * 1000));
}

function requireTimeOfDay(value: unknown, field: string): string {
  if (typeof value !== "string" || !TIME_OF_DAY_PATTERN.test(value)) {
    failInvalid(field, "must be a time of day in HH:mm format.");
  }
  return value;
}

function requireIsoDate(value: unknown, field: string): string {
  if (typeof value !== "string" || !ISO_DATE_PATTERN.test(value)) {
    failInvalid(field, "must be a calendar date in YYYY-MM-DD format.");
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    failInvalid(field, "must be a real calendar date in YYYY-MM-DD format.");
  }
  return value;
}

function requireMonth(value: unknown, field: string): string {
  if (typeof value !== "string" || !MONTH_PATTERN.test(value)) {
    failInvalid(field, "must be a month in YYYY-MM format.");
  }
  return value;
}

function requirePositiveInteger(value: unknown, field: string): bigint {
  if (typeof value === "bigint") {
    if (value < 1n) {
      failInvalid(field, "must be at least 1.");
    }
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 1) {
      failInvalid(field, "must be a positive safe integer.");
    }
    return BigInt(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const parsed = BigInt(value);
    if (parsed < 1n) {
      failInvalid(field, "must be at least 1.");
    }
    return parsed;
  }
  failInvalid(field, "must be a positive whole number.");
}

function requireOptionalVersion(
  value: unknown,
  field: string,
): bigint | null {
  if (value === null || value === undefined) {
    return null;
  }
  return requirePositiveInteger(value, field);
}

function dateToUtcMillis(date: string): number {
  return Date.parse(`${date}T00:00:00.000Z`);
}

function monthOf(date: string): string {
  return date.slice(0, 7);
}

function enumerateDates(from: string, to: string): readonly string[] {
  const start = dateToUtcMillis(from);
  const end = dateToUtcMillis(to);
  if (start > end) {
    failInvalid("range", "must have from <= to.");
  }
  const count = Math.floor((end - start) / 86_400_000) + 1;
  if (count > MAX_RANGE_DAYS) {
    failInvalid("range", `must span at most ${MAX_RANGE_DAYS} days.`);
  }
  const dates: string[] = [];
  for (let index = 0; index < count; index += 1) {
    dates.push(new Date(start + index * 86_400_000).toISOString().slice(0, 10));
  }
  return Object.freeze(dates);
}

function parseDateRange(value: unknown): DateRangeInput {
  const record = requirementRecord(value, "range");
  const from = requireIsoDate(record["from"], "range.from");
  const to = requireIsoDate(record["to"], "range.to");
  enumerateDates(from, to);
  return Object.freeze({ from, to });
}

function isoWeekNumber(date: string): number {
  const current = new Date(dateToUtcMillis(date));
  const weekday = current.getUTCDay() || 7;
  current.setUTCDate(current.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(current.getUTCFullYear(), 0, 1);
  return Math.ceil(
    ((current.getTime() - yearStart) / 86_400_000 + 1) / 7,
  );
}

/** Mirrors Ext/ManagerModule.bsl:58-60: "N (Monday - Sunday)". */
function weekLabel(date: string): string {
  const millis = dateToUtcMillis(date);
  const weekday = new Date(millis).getUTCDay();
  const offset = (weekday + 6) % 7;
  const monday = new Date(millis - offset * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const sunday = new Date(millis + (6 - offset) * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return `${isoWeekNumber(date)} (${monday} - ${sunday})`;
}

function canonicalEnumName(
  catalog: EnumCatalog,
  enumName: string,
  value: unknown,
  field: string,
): string {
  if (typeof value !== "string" || value.length === 0) {
    failInvalid(field, `must be a canonical ${enumName} value.`);
  }
  try {
    return catalog.getValue(enumName, value).name;
  } catch {
    failInvalid(field, `must be a canonical ${enumName} value.`);
  }
}

function requirePresenceType(
  catalog: EnumCatalog,
  value: unknown,
  field: string,
): SchedulePresenceType {
  const name = canonicalEnumName(
    catalog,
    SCHEDULE_PRESENCE_ENUM,
    value,
    field,
  );
  if (!SCHEDULE_PRESENCE_TYPE_SET.has(name)) {
    failInvalid(field, "must be a canonical Enum.ВидыЯвокНаРабочемМесте value.");
  }
  return name as SchedulePresenceType;
}

function requirePresenceEventType(
  catalog: EnumCatalog,
  value: unknown,
  field: string,
): PresenceEventType {
  const name = canonicalEnumName(catalog, PRESENCE_EVENT_ENUM, value, field);
  if (!PRESENCE_EVENT_TYPE_SET.has(name)) {
    failInvalid(field, "must be a canonical Enum.ТипыПребывания value.");
  }
  return name as PresenceEventType;
}

function requireProductionDayType(
  catalog: EnumCatalog,
  value: unknown,
  field: string,
): ProductionDayType {
  const name = canonicalEnumName(
    catalog,
    PRODUCTION_CALENDAR_DAY_ENUM,
    value,
    field,
  );
  if (!PRODUCTION_DAY_TYPE_SET.has(name)) {
    failInvalid(
      field,
      "must be a canonical Enum.ВидыДнейПроизводственногоКалендаря value.",
    );
  }
  return name as ProductionDayType;
}

function requireActor(value: unknown): ScheduleAttendanceActor {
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
      !SCHEDULE_ATTENDANCE_PERMISSION_SET.has(permission)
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
  actor: ScheduleAttendanceActor,
  permission: ScheduleAttendancePermission,
): boolean {
  if (actor.permissions.includes(permission)) {
    return true;
  }
  return actor.roles.some(
    (role) => ROLE_PERMISSIONS[role]?.includes(permission) === true,
  );
}

function requirePermission(
  actor: ScheduleAttendanceActor,
  permission: ScheduleAttendancePermission,
): void {
  if (!actorHasPermission(actor, permission)) {
    failPolicy(
      `The ${permission} permission is required.`,
      "permission",
      permission,
    );
  }
}

function requireInternalActor(actor: ScheduleAttendanceActor): string {
  if (actor.kind !== "internal") {
    failPolicy(
      "Schedules and presence data are internal-only; a client actor is never authorized.",
      "actor.kind",
      "actor-kind",
    );
  }
  return actor.employerId;
}

function isPrivileged(actor: ScheduleAttendanceActor): boolean {
  return (
    actorHasPermission(
      actor,
      SCHEDULE_ATTENDANCE_PERMISSION_POLICY.fullRights,
    ) ||
    actorHasPermission(
      actor,
      SCHEDULE_ATTENDANCE_PERMISSION_POLICY.financeRead,
    )
  );
}

function hasFullRights(actor: ScheduleAttendanceActor): boolean {
  return actorHasPermission(
    actor,
    SCHEDULE_ATTENDANCE_PERMISSION_POLICY.fullRights,
  );
}

function requireFullRights(actor: ScheduleAttendanceActor): void {
  requirePermission(
    actor,
    SCHEDULE_ATTENDANCE_PERMISSION_POLICY.fullRights,
  );
}

function actorEmployeeId(
  actor: ScheduleAttendanceActor,
  field = "actor.employeeId",
): string {
  const employeeId = actor.employeeId ?? null;
  if (employeeId === null) {
    failInvalid(field, "must identify the actor's employee.");
  }
  return employeeId;
}

function assertScheduleRead(
  actor: ScheduleAttendanceActor,
  employeeId: string,
): void {
  requireInternalActor(actor);
  if (actor.employeeId === employeeId) {
    return;
  }
  if (isPrivileged(actor)) {
    return;
  }
  failPolicy(
    "Only the employee or a privileged user:manage/payroll:read actor may read this schedule.",
    "employeeId",
    "row-scope",
  );
}

function assertScheduleWrite(
  actor: ScheduleAttendanceActor,
  employeeId: string,
): void {
  requireInternalActor(actor);
  if (actor.employeeId === employeeId) {
    return;
  }
  if (hasFullRights(actor)) {
    return;
  }
  failPolicy(
    "Only the employee or a user:manage actor may write this schedule.",
    "employeeId",
    "row-scope",
  );
}

function assertActualWrite(actor: ScheduleAttendanceActor): void {
  requirePermission(
    actor,
    SCHEDULE_ATTENDANCE_PERMISSION_POLICY.actualWrite,
  );
}

function assertDailyRecordRead(
  actor: ScheduleAttendanceActor,
  employeeId: string,
): void {
  requireInternalActor(actor);
  if (actor.employeeId === employeeId) {
    return;
  }
  if (isPrivileged(actor)) {
    return;
  }
  failPolicy(
    "Only the employee or a privileged user:manage/payroll:read actor may read daily attendance records.",
    "employeeId",
    "row-scope",
  );
}

function assertHistoryRead(actor: ScheduleAttendanceActor): void {
  requireInternalActor(actor);
  if (isPrivileged(actor)) {
    return;
  }
  failPolicy(
    "Attendance history requires canonical user:manage or payroll:read.",
    "permission",
    "history",
  );
}

// ---------------------------------------------------------------------------
// Parsing: schedule
// ---------------------------------------------------------------------------

function parseScheduleTime(
  value: unknown,
  field: string,
  catalog: EnumCatalog,
): ScheduleTimeValue {
  if (typeof value === "string") {
    return Object.freeze({
      kind: "time" as const,
      time: requireTimeOfDay(value, field),
    });
  }
  const record = requirementRecord(value, field);
  const kind = record["kind"];
  if (kind === "time") {
    return Object.freeze({
      kind: "time" as const,
      time: requireTimeOfDay(record["time"], `${field}.time`),
    });
  }
  if (kind === "presence") {
    return Object.freeze({
      kind: "presence" as const,
      presenceType: requirePresenceType(
        catalog,
        record["presenceType"],
        `${field}.presenceType`,
      ),
    });
  }
  failInvalid(`${field}.kind`, 'must be "time" or "presence".');
}

function parseOptionalScheduleTime(
  value: unknown,
  field: string,
  catalog: EnumCatalog,
): ScheduleTimeValue | null {
  if (value === null || value === undefined) {
    return null;
  }
  return parseScheduleTime(value, field, catalog);
}

function derivePresenceType(
  day: {
    readonly plannedArrival: ScheduleTimeValue;
    readonly plannedDeparture: ScheduleTimeValue;
    readonly actualArrival: ScheduleTimeValue | null;
    readonly actualDeparture: ScheduleTimeValue | null;
  },
  field: string,
): SchedulePresenceType | null {
  const seen = new Set<SchedulePresenceType>();
  for (const slot of [
    day.plannedArrival,
    day.plannedDeparture,
    day.actualArrival,
    day.actualDeparture,
  ]) {
    if (slot !== null && slot.kind === "presence") {
      seen.add(slot.presenceType);
    }
  }
  if (seen.size === 0) {
    return null;
  }
  if (seen.size > 1) {
    failInvalid(
      `${field}.presenceType`,
      "must be a single canonical presence type per day.",
    );
  }
  return [...seen][0] ?? null;
}

function parseScheduleDay(
  value: unknown,
  field: string,
  runtime: AttendanceRuntime,
): ScheduleDay {
  const record = requirementRecord(value, field);
  const date = requireIsoDate(record["date"], `${field}.date`);
  const plannedArrival = parseScheduleTime(
    record["plannedArrival"],
    `${field}.plannedArrival`,
    runtime.enumCatalog,
  );
  const plannedDeparture = parseScheduleTime(
    record["plannedDeparture"],
    `${field}.plannedDeparture`,
    runtime.enumCatalog,
  );
  const actualArrival = parseOptionalScheduleTime(
    record["actualArrival"],
    `${field}.actualArrival`,
    runtime.enumCatalog,
  );
  const actualDeparture = parseOptionalScheduleTime(
    record["actualDeparture"],
    `${field}.actualDeparture`,
    runtime.enumCatalog,
  );
  const presenceType = derivePresenceType(
    { plannedArrival, plannedDeparture, actualArrival, actualDeparture },
    field,
  );
  const comment = hasOwn(record, "comment")
    ? nullableText(record["comment"], `${field}.comment`, MAX_COMMENT_LENGTH)
    : null;
  // START_BLOCK_VALIDATE_DAY
  logSafely(
    runtime.logger,
    "info",
    `${SCHEDULE_ATTENDANCE_LOG_MARKERS.validateDay} Schedule day validated.`,
  );
  // END_BLOCK_VALIDATE_DAY
  return Object.freeze({
    date,
    plannedArrival,
    plannedDeparture,
    actualArrival,
    actualDeparture,
    presenceType,
    comment,
  });
}

function parseWorkScheduleContent(
  value: unknown,
  runtime: AttendanceRuntime,
  field: string,
): WorkScheduleContent {
  const record = requirementRecord(value, field);
  const employeeId = requireId(record["employeeId"], `${field}.employeeId`);
  const periodMonth = requireMonth(
    record["periodMonth"],
    `${field}.periodMonth`,
  );
  const sourceNumber = hasOwn(record, "sourceNumber")
    ? nullableText(
        record["sourceNumber"],
        `${field}.sourceNumber`,
        MAX_SOURCE_NUMBER_LENGTH,
      )
    : null;
  const sourceKey = requireId(record["sourceKey"], `${field}.sourceKey`);
  const rawDays = record["days"];
  if (!Array.isArray(rawDays)) {
    failInvalid(`${field}.days`, "must be an array.");
  }
  const days: ScheduleDay[] = [];
  const dates = new Set<string>();
  for (const [index, rawDay] of rawDays.entries()) {
    const day = parseScheduleDay(rawDay, `${field}.days[${index}]`, runtime);
    if (monthOf(day.date) !== periodMonth) {
      failInvalid(
        `${field}.days[${index}].date`,
        "must fall inside the schedule month.",
      );
    }
    if (dates.has(day.date)) {
      failInvalid(`${field}.days[${index}].date`, "must be unique per schedule.");
    }
    dates.add(day.date);
    days.push(day);
  }
  days.sort((left, right) => left.date.localeCompare(right.date));
  return Object.freeze({
    employeeId,
    periodMonth,
    sourceNumber,
    days: Object.freeze(days),
    sourceKey,
  });
}

interface ParsedSchedulePatch {
  readonly hasPeriodMonth: boolean;
  readonly periodMonth: string | null;
  readonly hasSourceNumber: boolean;
  readonly sourceNumber: string | null;
  readonly hasDays: boolean;
  readonly days: readonly ScheduleDay[] | null;
}

function parseWorkSchedulePatch(
  value: unknown,
  runtime: AttendanceRuntime,
): ParsedSchedulePatch {
  const record = requirementRecord(value, "input.patch");
  const hasPeriodMonth = hasOwn(record, "periodMonth");
  const hasSourceNumber = hasOwn(record, "sourceNumber");
  const hasDays = hasOwn(record, "days");
  let days: readonly ScheduleDay[] | null = null;
  if (hasDays) {
    const rawDays = record["days"];
    if (!Array.isArray(rawDays)) {
      failInvalid("input.patch.days", "must be an array.");
    }
    const parsed: ScheduleDay[] = [];
    for (const [index, rawDay] of rawDays.entries()) {
      parsed.push(
        parseScheduleDay(rawDay, `input.patch.days[${index}]`, runtime),
      );
    }
    parsed.sort((left, right) => left.date.localeCompare(right.date));
    days = Object.freeze(parsed);
  }
  return Object.freeze({
    hasPeriodMonth,
    periodMonth: hasPeriodMonth
      ? requireMonth(record["periodMonth"], "input.patch.periodMonth")
      : null,
    hasSourceNumber,
    sourceNumber: hasSourceNumber
      ? nullableText(
          record["sourceNumber"],
          "input.patch.sourceNumber",
          MAX_SOURCE_NUMBER_LENGTH,
        )
      : null,
    hasDays,
    days,
  });
}

function parseCreateWorkScheduleInput(
  value: unknown,
  runtime: AttendanceRuntime,
  employeeId: string,
): WorkScheduleContent {
  const record = requirementRecord(value, "input");
  const sourceKey = hasOwn(record, "sourceKey")
    ? requireId(record["sourceKey"], "input.sourceKey")
    : runtime.ids();
  return parseWorkScheduleContent(
    {
      employeeId,
      periodMonth: record["periodMonth"],
      sourceNumber: hasOwn(record, "sourceNumber")
        ? record["sourceNumber"]
        : null,
      days: record["days"],
      sourceKey,
    },
    runtime,
    "input",
  );
}

// ---------------------------------------------------------------------------
// Parsing: daily records
// ---------------------------------------------------------------------------

interface ParsedDailyWorkTime {
  readonly employeeId: string | null;
  readonly workDate: string;
  readonly plannedArrival: ScheduleTimeValue;
  readonly plannedDeparture: ScheduleTimeValue;
  readonly recorderId: string | null;
  readonly sourceKey: string;
  readonly expectedVersion: bigint | null;
}

function parseUpsertDailyWorkTimeInput(
  value: unknown,
  runtime: AttendanceRuntime,
): ParsedDailyWorkTime {
  const record = requirementRecord(value, "input");
  return Object.freeze({
    employeeId: hasOwn(record, "employeeId")
      ? requireId(record["employeeId"], "input.employeeId")
      : null,
    workDate: requireIsoDate(record["workDate"], "input.workDate"),
    plannedArrival: parseScheduleTime(
      record["plannedArrival"],
      "input.plannedArrival",
      runtime.enumCatalog,
    ),
    plannedDeparture: parseScheduleTime(
      record["plannedDeparture"],
      "input.plannedDeparture",
      runtime.enumCatalog,
    ),
    recorderId: hasOwn(record, "recorderId")
      ? requireId(record["recorderId"], "input.recorderId")
      : null,
    sourceKey: requireId(record["sourceKey"], "input.sourceKey"),
    expectedVersion: requireOptionalVersion(
      record["expectedVersion"],
      "input.expectedVersion",
    ),
  });
}

function parsePresenceEvent(
  value: unknown,
  field: string,
  runtime: AttendanceRuntime,
): PresenceEvent {
  const record = requirementRecord(value, field);
  return Object.freeze({
    at: normalizeSecond(record["at"], `${field}.at`),
    presenceType: requirePresenceEventType(
      runtime.enumCatalog,
      record["presenceType"],
      `${field}.presenceType`,
    ),
    presencePlaceId: requireId(
      record["presencePlaceId"],
      `${field}.presencePlaceId`,
    ),
  });
}

function eventKey(event: PresenceEvent): string {
  return `${event.at}\u0000${event.presenceType}\u0000${event.presencePlaceId}`;
}

interface ParsedDailyAttendance {
  readonly employeeId: string | null;
  readonly workDate: string;
  readonly events: readonly PresenceEvent[];
  readonly recorderId: string | null;
  readonly sourceKey: string;
  readonly expectedVersion: bigint | null;
}

function parseUpsertDailyAttendanceInput(
  value: unknown,
  runtime: AttendanceRuntime,
): ParsedDailyAttendance {
  const record = requirementRecord(value, "input");
  const workDate = requireIsoDate(record["workDate"], "input.workDate");
  const rawEvents = record["events"];
  if (!Array.isArray(rawEvents)) {
    failInvalid("input.events", "must be an array.");
  }
  const events: PresenceEvent[] = [];
  const seen = new Set<string>();
  for (const [index, rawEvent] of rawEvents.entries()) {
    const event = parsePresenceEvent(
      rawEvent,
      `input.events[${index}]`,
      runtime,
    );
    if (runtime.businessTime.toBusinessDate(event.at) !== workDate) {
      failInvalid(
        `input.events[${index}].at`,
        "must fall on the record's business day.",
      );
    }
    const key = eventKey(event);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    events.push(event);
  }
  events.sort((left, right) => {
    const byAt = left.at.localeCompare(right.at);
    if (byAt !== 0) {
      return byAt;
    }
    const byType = left.presenceType.localeCompare(right.presenceType);
    return byType !== 0
      ? byType
      : left.presencePlaceId.localeCompare(right.presencePlaceId);
  });
  return Object.freeze({
    employeeId: hasOwn(record, "employeeId")
      ? requireId(record["employeeId"], "input.employeeId")
      : null,
    workDate,
    events: Object.freeze(events),
    recorderId: hasOwn(record, "recorderId")
      ? requireId(record["recorderId"], "input.recorderId")
      : null,
    sourceKey: requireId(record["sourceKey"], "input.sourceKey"),
    expectedVersion: requireOptionalVersion(
      record["expectedVersion"],
      "input.expectedVersion",
    ),
  });
}

// ---------------------------------------------------------------------------
// Parsing: production calendar
// ---------------------------------------------------------------------------

interface ParsedCalendarDay {
  readonly date: string;
  readonly dayType: ProductionDayType;
  readonly workingDay: boolean;
  readonly expectedVersion: bigint | null;
}

function parseCalendarDayInput(
  value: unknown,
  runtime: AttendanceRuntime,
): ParsedCalendarDay {
  const record = requirementRecord(value, "input");
  return Object.freeze({
    date: requireIsoDate(record["date"], "input.date"),
    dayType: requireProductionDayType(
      runtime.enumCatalog,
      record["dayType"],
      "input.dayType",
    ),
    workingDay: requireBoolean(record["workingDay"], "input.workingDay"),
    expectedVersion: requireOptionalVersion(
      record["expectedVersion"],
      "input.expectedVersion",
    ),
  });
}

// ---------------------------------------------------------------------------
// Copies, equality and snapshots
// ---------------------------------------------------------------------------

function copyScheduleTime(value: ScheduleTimeValue): ScheduleTimeValue {
  return value.kind === "time"
    ? Object.freeze({ kind: "time" as const, time: value.time })
    : Object.freeze({
        kind: "presence" as const,
        presenceType: value.presenceType,
      });
}

function copyScheduleDay(day: ScheduleDay): ScheduleDay {
  return Object.freeze({
    date: day.date,
    plannedArrival: copyScheduleTime(day.plannedArrival),
    plannedDeparture: copyScheduleTime(day.plannedDeparture),
    actualArrival:
      day.actualArrival === null ? null : copyScheduleTime(day.actualArrival),
    actualDeparture:
      day.actualDeparture === null
        ? null
        : copyScheduleTime(day.actualDeparture),
    presenceType: day.presenceType,
    comment: day.comment,
  });
}

function copyScheduleContent(
  content: WorkScheduleContent,
): WorkScheduleContent {
  return Object.freeze({
    employeeId: content.employeeId,
    periodMonth: content.periodMonth,
    sourceNumber: content.sourceNumber,
    days: Object.freeze(content.days.map((day) => copyScheduleDay(day))),
    sourceKey: content.sourceKey,
  });
}

function scheduleContentOf(content: WorkScheduleContent): WorkScheduleContent {
  return copyScheduleContent(content);
}

function sameScheduleContent(
  left: WorkScheduleContent,
  right: WorkScheduleContent,
): boolean {
  return (
    JSON.stringify(scheduleContentOf(left)) ===
    JSON.stringify(scheduleContentOf(right))
  );
}

function copyDailyWorkTimeContent(
  content: DailyWorkTimeContent,
): DailyWorkTimeContent {
  return Object.freeze({
    employeeId: content.employeeId,
    workDate: content.workDate,
    plannedArrival: copyScheduleTime(content.plannedArrival),
    plannedDeparture: copyScheduleTime(content.plannedDeparture),
    recorderId: content.recorderId,
    sourceKey: content.sourceKey,
  });
}

function copyPresenceEvent(event: PresenceEvent): PresenceEvent {
  return Object.freeze({
    at: event.at,
    presenceType: event.presenceType,
    presencePlaceId: event.presencePlaceId,
  });
}

function copyDailyAttendanceContent(
  content: DailyAttendanceContent,
): DailyAttendanceContent {
  return Object.freeze({
    employeeId: content.employeeId,
    workDate: content.workDate,
    events: Object.freeze(content.events.map((event) => copyPresenceEvent(event))),
    recorderId: content.recorderId,
    sourceKey: content.sourceKey,
  });
}

function sameDailyWorkTimeContent(
  left: DailyWorkTimeContent,
  right: DailyWorkTimeContent,
): boolean {
  return (
    JSON.stringify(copyDailyWorkTimeContent(left)) ===
    JSON.stringify(copyDailyWorkTimeContent(right))
  );
}

function sameDailyAttendanceContent(
  left: DailyAttendanceContent,
  right: DailyAttendanceContent,
): boolean {
  return (
    JSON.stringify(copyDailyAttendanceContent(left)) ===
    JSON.stringify(copyDailyAttendanceContent(right))
  );
}

function scheduleSnapshot(
  content: WorkScheduleContent,
): WorkScheduleSnapshot {
  return Object.freeze({
    kind: "work-schedule" as const,
    content: copyScheduleContent(content),
  });
}

function dailyWorkTimeSnapshot(
  content: DailyWorkTimeContent,
): DailyWorkTimeSnapshot {
  return Object.freeze({
    kind: "daily-work-time" as const,
    content: copyDailyWorkTimeContent(content),
  });
}

function dailyAttendanceSnapshot(
  content: DailyAttendanceContent,
): DailyAttendanceSnapshot {
  return Object.freeze({
    kind: "daily-attendance" as const,
    content: copyDailyAttendanceContent(content),
  });
}

function dayHasActual(day: ScheduleDay): boolean {
  return day.actualArrival !== null || day.actualDeparture !== null;
}

function sameScheduleTime(
  left: ScheduleTimeValue | null,
  right: ScheduleTimeValue | null,
): boolean {
  if (left === null || right === null) {
    return left === right;
  }
  if (left.kind !== right.kind) {
    return false;
  }
  return left.kind === "time"
    ? left.time === (right as { readonly time: string }).time
    : left.presenceType ===
        (right as { readonly presenceType: SchedulePresenceType }).presenceType;
}

function actualDaysChanged(
  currentDays: readonly ScheduleDay[],
  nextDays: readonly ScheduleDay[],
): boolean {
  const current = new Map(currentDays.map((day) => [day.date, day]));
  for (const day of nextDays) {
    const before = current.get(day.date);
    if (before === undefined) {
      if (dayHasActual(day)) {
        return true;
      }
      continue;
    }
    if (
      !sameScheduleTime(before.actualArrival, day.actualArrival) ||
      !sameScheduleTime(before.actualDeparture, day.actualDeparture)
    ) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Projection
// ---------------------------------------------------------------------------

function emptyRedacted(): string[] {
  return [];
}

function projectWorkSchedule(
  record: WorkSchedule,
  privileged: boolean,
): WorkScheduleView {
  const redacted = emptyRedacted();
  if (!privileged) {
    redacted.push("sourceKey");
  }
  return Object.freeze({
    id: record.id,
    employeeId: record.employeeId,
    periodMonth: record.periodMonth,
    sourceNumber: record.sourceNumber,
    days: Object.freeze(record.days.map((day) => copyScheduleDay(day))),
    sourceKey: privileged ? record.sourceKey : null,
    version: record.version,
    isDeleted: record.isDeleted,
    deletedAt: record.deletedAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    redactedFields: Object.freeze(redacted),
  });
}

function projectDailyWorkTime(
  record: DailyWorkTimeRecord,
  privileged: boolean,
): DailyWorkTimeView {
  const redacted = emptyRedacted();
  if (!privileged) {
    redacted.push("recorderId", "recordedByActorId", "sourceKey");
  }
  return Object.freeze({
    id: record.id,
    employeeId: record.employeeId,
    workDate: record.workDate,
    plannedArrival: copyScheduleTime(record.plannedArrival),
    plannedDeparture: copyScheduleTime(record.plannedDeparture),
    recorderId: privileged ? record.recorderId : null,
    recordedByActorId: privileged ? record.recordedByActorId : null,
    sourceKey: privileged ? record.sourceKey : null,
    version: record.version,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    redactedFields: Object.freeze(redacted),
  });
}

function firstEntryTime(
  events: readonly PresenceEvent[],
  runtime: AttendanceRuntime,
): string | null {
  const entries = events.filter((event) => event.presenceType === "Вход");
  if (entries.length === 0) {
    return null;
  }
  const earliest = entries.reduce((left, right) =>
    left.at <= right.at ? left : right,
  );
  return timeOfDayInBusinessZone(earliest.at, runtime);
}

function lastExitTime(
  events: readonly PresenceEvent[],
  runtime: AttendanceRuntime,
): string | null {
  const exits = events.filter((event) => event.presenceType === "Выход");
  if (exits.length === 0) {
    return null;
  }
  const latest = exits.reduce((left, right) =>
    left.at >= right.at ? left : right,
  );
  return timeOfDayInBusinessZone(latest.at, runtime);
}

function timeOfDayInBusinessZone(
  instant: UtcTimestamp,
  runtime: AttendanceRuntime,
): string {
  const parts = runtime.businessTime.toZonedParts(instant);
  return `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}

function projectDailyAttendance(
  record: DailyAttendanceRecord,
  privileged: boolean,
  runtime: AttendanceRuntime,
): DailyAttendanceView {
  const redacted = emptyRedacted();
  if (!privileged) {
    redacted.push(
      "recorderId",
      "recordedByActorId",
      "sourceKey",
      "events[].presencePlaceId",
    );
  }
  return Object.freeze({
    id: record.id,
    employeeId: record.employeeId,
    workDate: record.workDate,
    events: Object.freeze(
      record.events.map((event) =>
        Object.freeze({
          at: event.at,
          presenceType: event.presenceType,
          presencePlaceId: privileged ? event.presencePlaceId : null,
        }),
      ),
    ),
    firstEntryTime: firstEntryTime(record.events, runtime),
    lastExitTime: lastExitTime(record.events, runtime),
    recorderId: privileged ? record.recorderId : null,
    recordedByActorId: privileged ? record.recordedByActorId : null,
    sourceKey: privileged ? record.sourceKey : null,
    version: record.version,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    redactedFields: Object.freeze(redacted),
  });
}

function resolveCalendarDay(
  record: ProductionCalendarDayRecord,
): CalendarDayResolution {
  return Object.freeze({
    date: record.date,
    dayType: record.dayType,
    workingDay: record.workingDay,
    shortened: record.dayType === "Предпраздничный" && record.workingDay,
    nonWorking: !record.workingDay,
    week: record.week,
    month: record.month,
    quarter: record.quarter,
    year: record.year,
    version: record.version,
  });
}

// ---------------------------------------------------------------------------
// Transaction and persistence helpers
// ---------------------------------------------------------------------------

async function runInTransaction<TResult>(
  runtime: AttendanceRuntime,
  operation: (transaction: AttendanceTransaction) => Promise<TResult>,
): Promise<TResult> {
  try {
    const result = await runtime.transactions.run(operation);
    logSafely(
      runtime.logger,
      "info",
      `${SCHEDULE_ATTENDANCE_LOG_MARKERS.commit} Transaction committed.`,
    );
    return result;
  } catch (error) {
    logSafely(
      runtime.logger,
      "info",
      `${SCHEDULE_ATTENDANCE_LOG_MARKERS.rollback} Transaction rolled back.`,
    );
    if (isScheduleAttendanceError(error)) {
      throw error;
    }
    throw new ScheduleAttendanceError(
      "SCHEDULEATTENDANCE_TRANSACTION_FAILED",
      "The attendance transaction failed and staged rows were discarded.",
      { cause: error },
    );
  }
}

async function requireEmployeeReference(
  runtime: AttendanceRuntime,
  tenantId: string,
  employeeId: string,
): Promise<void> {
  const reference = await runtime.employees.get({ tenantId, employeeId });
  if (reference === null || reference.isDeleted) {
    failUnknownReference("employeeId", "employee");
  }
}

interface AppendHistoryInput {
  readonly tenantId: string;
  readonly recordKind: AttendanceRecordKind;
  readonly recordId: string;
  readonly operation: AttendanceWriteOperation;
  readonly actorId: string;
  readonly occurredAt: UtcTimestamp;
  readonly version: bigint;
  readonly before: AttendanceHistorySnapshot | null;
  readonly after: AttendanceHistorySnapshot;
}

async function appendHistory(
  runtime: AttendanceRuntime,
  transaction: AttendanceTransaction,
  input: AppendHistoryInput,
): Promise<AttendanceHistoryEntry> {
  const existing = await transaction.history.listByRecord(
    input.tenantId,
    input.recordKind,
    input.recordId,
  );
  const entry: AttendanceHistoryEntry = Object.freeze({
    id: runtime.ids(),
    tenantId: input.tenantId,
    recordKind: input.recordKind,
    recordId: input.recordId,
    sequence: existing.length + 1,
    operation: input.operation,
    actorId: input.actorId,
    occurredAt: input.occurredAt,
    version: input.version,
    before: input.before,
    after: input.after,
  });
  await transaction.history.append(entry);
  return entry;
}

function calendarFields(date: string): {
  readonly year: number;
  readonly month: number;
  readonly quarter: number;
  readonly week: string;
} {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  return {
    year,
    month,
    quarter: Math.ceil(month / 3),
    week: weekLabel(date),
  };
}

async function resolveCalendarRange(
  transaction: AttendanceTransaction,
  tenantId: string,
  range: DateRangeInput,
): Promise<readonly CalendarDayResolution[]> {
  const records = await transaction.productionCalendar.listRange(
    tenantId,
    range.from,
    range.to,
  );
  const byDate = new Map(records.map((record) => [record.date, record]));
  const dates = enumerateDates(range.from, range.to);
  const resolved: CalendarDayResolution[] = [];
  for (const date of dates) {
    const record = byDate.get(date);
    if (record === undefined) {
      failCalendarIncomplete();
    }
    resolved.push(resolveCalendarDay(record));
  }
  return Object.freeze(resolved);
}

// ---------------------------------------------------------------------------
// Schedule service
// ---------------------------------------------------------------------------

function createScheduleService(runtime: AttendanceRuntime): ScheduleService {
  const findSchedule = async (
    transaction: AttendanceTransaction,
    tenantId: string,
    scheduleId: string,
  ): Promise<WorkSchedule> => {
    const record = await transaction.schedules.findById(scheduleId);
    if (record === null || record.tenantId !== tenantId) {
      failNotFound("work schedule");
    }
    return record;
  };

  const create: ScheduleService["create"] = async (rawActor, input) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const record = requirementRecord(input, "input");
    const requestedEmployeeId = hasOwn(record, "employeeId")
      ? requireId(record["employeeId"], "input.employeeId")
      : null;
    const employeeId = requestedEmployeeId ?? actorEmployeeId(actor);
    await requireEmployeeReference(runtime, tenantId, employeeId);
    assertScheduleWrite(actor, employeeId);
    const content = parseCreateWorkScheduleInput(input, runtime, employeeId);
    const occurredAt = runtime.businessTime.now();
    const result = await runInTransaction(runtime, async (transaction) => {
      const duplicate = await transaction.schedules.findBySourceKey(
        tenantId,
        content.sourceKey,
      );
      if (duplicate !== null) {
        failDuplicateSource();
      }
      if (!hasFullRights(actor) && content.days.some(dayHasActual)) {
        assertActualWrite(actor);
      }
      const schedule: WorkSchedule = Object.freeze({
        id: runtime.ids(),
        tenantId,
        version: 1n,
        isDeleted: false,
        deletedAt: null,
        deletedBy: null,
        createdAt: occurredAt,
        updatedAt: occurredAt,
        employeeId: content.employeeId,
        periodMonth: content.periodMonth,
        sourceNumber: content.sourceNumber,
        days: content.days,
        sourceKey: content.sourceKey,
      });
      await transaction.schedules.insert(schedule);
      const history = await appendHistory(runtime, transaction, {
        tenantId,
        recordKind: "work-schedule",
        recordId: schedule.id,
        operation: "create",
        actorId: actor.id,
        occurredAt,
        version: schedule.version,
        before: null,
        after: scheduleSnapshot(content),
      });
      return Object.freeze({
        schedule: projectWorkSchedule(schedule, isPrivileged(actor)),
        history,
        changed: true,
      });
    });
    return result;
  };

  const update: ScheduleService["update"] = async (rawActor, input) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const record = requirementRecord(input, "input");
    const scheduleId = requireId(record["scheduleId"], "input.scheduleId");
    const expectedVersion = requirePositiveInteger(
      record["expectedVersion"],
      "input.expectedVersion",
    );
    const patch = parseWorkSchedulePatch(record["patch"], runtime);
    const occurredAt = runtime.businessTime.now();
    return runInTransaction(runtime, async (transaction) => {
      const current = await findSchedule(transaction, tenantId, scheduleId);
      assertScheduleWrite(actor, current.employeeId);
      const content = parseWorkScheduleContent(
        {
          employeeId: current.employeeId,
          periodMonth: patch.hasPeriodMonth
            ? patch.periodMonth
            : current.periodMonth,
          sourceNumber: patch.hasSourceNumber
            ? patch.sourceNumber
            : current.sourceNumber,
          days: patch.hasDays ? patch.days : current.days,
          sourceKey: current.sourceKey,
        },
        runtime,
        "input",
      );
      if (current.version !== expectedVersion) {
        failVersionConflict(
          "work schedule",
          expectedVersion,
          current.version,
        );
      }
      if (
        !hasFullRights(actor) &&
        actualDaysChanged(current.days, content.days)
      ) {
        assertActualWrite(actor);
      }
      if (sameScheduleContent(current, content)) {
        return Object.freeze({
          schedule: projectWorkSchedule(current, isPrivileged(actor)),
          history: null,
          changed: false,
        });
      }
      const next: WorkSchedule = Object.freeze({
        id: current.id,
        tenantId: current.tenantId,
        version: current.version + 1n,
        isDeleted: current.isDeleted,
        deletedAt: current.deletedAt,
        deletedBy: current.deletedBy,
        createdAt: current.createdAt,
        updatedAt: occurredAt,
        employeeId: content.employeeId,
        periodMonth: content.periodMonth,
        sourceNumber: content.sourceNumber,
        days: content.days,
        sourceKey: content.sourceKey,
      });
      await transaction.schedules.save(next, expectedVersion);
      const history = await appendHistory(runtime, transaction, {
        tenantId,
        recordKind: "work-schedule",
        recordId: next.id,
        operation: "update",
        actorId: actor.id,
        occurredAt,
        version: next.version,
        before: scheduleSnapshot(current),
        after: scheduleSnapshot(content),
      });
      return Object.freeze({
        schedule: projectWorkSchedule(next, isPrivileged(actor)),
        history,
        changed: true,
      });
    });
  };

  const upsert: ScheduleService["upsert"] = async (rawActor, input) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const record = requirementRecord(input, "input");
    const requestedEmployeeId = hasOwn(record, "employeeId")
      ? requireId(record["employeeId"], "input.employeeId")
      : null;
    const employeeId = requestedEmployeeId ?? actorEmployeeId(actor);
    await requireEmployeeReference(runtime, tenantId, employeeId);
    assertScheduleWrite(actor, employeeId);
    const content = parseCreateWorkScheduleInput(input, runtime, employeeId);
    const occurredAt = runtime.businessTime.now();
    return runInTransaction(runtime, async (transaction) => {
      const existing = await transaction.schedules.findBySourceKey(
        tenantId,
        content.sourceKey,
      );
      if (existing !== null) {
        if (existing.employeeId !== content.employeeId) {
          failDuplicateSource();
        }
        if (
          !existing.isDeleted &&
          sameScheduleContent(existing, content)
        ) {
          return Object.freeze({
            schedule: projectWorkSchedule(existing, isPrivileged(actor)),
            history: null,
            changed: false,
            created: false,
          });
        }
        if (
          !hasFullRights(actor) &&
          actualDaysChanged(existing.days, content.days)
        ) {
          assertActualWrite(actor);
        }
        const next: WorkSchedule = Object.freeze({
          id: existing.id,
          tenantId: existing.tenantId,
          version: existing.version + 1n,
          isDeleted: false,
          deletedAt: null,
          deletedBy: null,
          createdAt: existing.createdAt,
          updatedAt: occurredAt,
          employeeId: content.employeeId,
          periodMonth: content.periodMonth,
          sourceNumber: content.sourceNumber,
          days: content.days,
          sourceKey: content.sourceKey,
        });
        await transaction.schedules.save(next, existing.version);
        const history = await appendHistory(runtime, transaction, {
          tenantId,
          recordKind: "work-schedule",
          recordId: next.id,
          operation: "upsert",
          actorId: actor.id,
          occurredAt,
          version: next.version,
          before: scheduleSnapshot(existing),
          after: scheduleSnapshot(content),
        });
        return Object.freeze({
          schedule: projectWorkSchedule(next, isPrivileged(actor)),
          history,
          changed: true,
          created: false,
        });
      }
      if (!hasFullRights(actor) && content.days.some(dayHasActual)) {
        assertActualWrite(actor);
      }
      const schedule: WorkSchedule = Object.freeze({
        id: runtime.ids(),
        tenantId,
        version: 1n,
        isDeleted: false,
        deletedAt: null,
        deletedBy: null,
        createdAt: occurredAt,
        updatedAt: occurredAt,
        employeeId: content.employeeId,
        periodMonth: content.periodMonth,
        sourceNumber: content.sourceNumber,
        days: content.days,
        sourceKey: content.sourceKey,
      });
      await transaction.schedules.insert(schedule);
      const history = await appendHistory(runtime, transaction, {
        tenantId,
        recordKind: "work-schedule",
        recordId: schedule.id,
        operation: "upsert",
        actorId: actor.id,
        occurredAt,
        version: schedule.version,
        before: null,
        after: scheduleSnapshot(content),
      });
      return Object.freeze({
        schedule: projectWorkSchedule(schedule, isPrivileged(actor)),
        history,
        changed: true,
        created: true,
      });
    });
  };

  const softDelete: ScheduleService["softDelete"] = async (
    rawActor,
    input,
  ) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const record = requirementRecord(input, "input");
    const scheduleId = requireId(record["scheduleId"], "input.scheduleId");
    const expectedVersion = requirePositiveInteger(
      record["expectedVersion"],
      "input.expectedVersion",
    );
    const occurredAt = runtime.businessTime.now();
    return runInTransaction(runtime, async (transaction) => {
      const current = await findSchedule(transaction, tenantId, scheduleId);
      assertScheduleWrite(actor, current.employeeId);
      if (current.version !== expectedVersion) {
        failVersionConflict(
          "work schedule",
          expectedVersion,
          current.version,
        );
      }
      if (current.isDeleted) {
        return Object.freeze({
          schedule: projectWorkSchedule(current, isPrivileged(actor)),
          history: null,
          changed: false,
        });
      }
      const next: WorkSchedule = Object.freeze({
        ...current,
        version: current.version + 1n,
        isDeleted: true,
        deletedAt: occurredAt,
        deletedBy: actor.id,
        updatedAt: occurredAt,
      });
      await transaction.schedules.save(next, expectedVersion);
      const history = await appendHistory(runtime, transaction, {
        tenantId,
        recordKind: "work-schedule",
        recordId: next.id,
        operation: "soft-delete",
        actorId: actor.id,
        occurredAt,
        version: next.version,
        before: scheduleSnapshot(current),
        after: scheduleSnapshot(next),
      });
      return Object.freeze({
        schedule: projectWorkSchedule(next, isPrivileged(actor)),
        history,
        changed: true,
      });
    });
  };

  const get: ScheduleService["get"] = async (rawActor, rawScheduleId) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const scheduleId = requireId(rawScheduleId, "scheduleId");
    return runInTransaction(runtime, async (transaction) => {
      const record = await findSchedule(transaction, tenantId, scheduleId);
      assertScheduleRead(actor, record.employeeId);
      return projectWorkSchedule(record, isPrivileged(actor));
    });
  };

  const list: ScheduleService["list"] = async (rawActor, filter) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const filterRecord: Record<string, unknown> =
      filter === undefined
        ? Object.freeze({})
        : requirementRecord(filter, "filter");
    const employeeIdFilter = hasOwn(filterRecord, "employeeId")
      ? requireId(filterRecord["employeeId"], "filter.employeeId")
      : null;
    const periodMonth = hasOwn(filterRecord, "periodMonth")
      ? requireMonth(filterRecord["periodMonth"], "filter.periodMonth")
      : null;
    const includeDeleted = hasOwn(filterRecord, "includeDeleted")
      ? requireBoolean(
          filterRecord["includeDeleted"],
          "filter.includeDeleted",
        )
      : false;
    const targetEmployeeId =
      employeeIdFilter ?? (isPrivileged(actor) ? null : actorEmployeeId(actor));
    if (targetEmployeeId !== null) {
      assertScheduleRead(actor, targetEmployeeId);
    } else if (!isPrivileged(actor)) {
      failPolicy(
        "Listing an entire tenant's schedules requires canonical user:manage or payroll:read.",
        "permission",
        "row-scope",
      );
    }
    return runInTransaction(runtime, async (transaction) => {
      const records =
        targetEmployeeId === null
          ? await transaction.schedules.listByTenant(tenantId)
          : await transaction.schedules.listByEmployee(
              tenantId,
              targetEmployeeId,
            );
      const filtered = records.filter(
        (record) =>
          (includeDeleted || !record.isDeleted) &&
          (periodMonth === null || record.periodMonth === periodMonth),
      );
      return Object.freeze(
        filtered.map((record) =>
          projectWorkSchedule(record, isPrivileged(actor)),
        ),
      );
    });
  };

  const history: ScheduleService["history"] = async (
    rawActor,
    rawScheduleId,
  ) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    assertHistoryRead(actor);
    const scheduleId = requireId(rawScheduleId, "scheduleId");
    return runInTransaction(runtime, async (transaction) => {
      const record = await findSchedule(transaction, tenantId, scheduleId);
      void record;
      const entries = await transaction.history.listByRecord(
        tenantId,
        "work-schedule",
        scheduleId,
      );
      return Object.freeze([...entries]);
    });
  };

  return Object.freeze({ create, update, upsert, softDelete, get, list, history });
}

// ---------------------------------------------------------------------------
// Attendance service (recorder-subordinate daily records)
// ---------------------------------------------------------------------------

function createAttendanceService(runtime: AttendanceRuntime): AttendanceService {
  const upsertWorkTime: AttendanceService["upsertWorkTime"] = async (
    rawActor,
    input,
  ) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    requireFullRights(actor);
    const parsed = parseUpsertDailyWorkTimeInput(input, runtime);
    const employeeId = parsed.employeeId ?? actorEmployeeId(actor);
    await requireEmployeeReference(runtime, tenantId, employeeId);
    const recorderId = parsed.recorderId ?? actor.employeeId ?? actor.id;
    const content: DailyWorkTimeContent = Object.freeze({
      employeeId,
      workDate: parsed.workDate,
      plannedArrival: parsed.plannedArrival,
      plannedDeparture: parsed.plannedDeparture,
      recorderId,
      sourceKey: parsed.sourceKey,
    });
    const occurredAt = runtime.businessTime.now();
    const result = await runInTransaction(runtime, async (transaction) => {
      const existing = await transaction.dailyWorkTime.findBySourceKey(
        tenantId,
        content.sourceKey,
      );
      if (existing !== null) {
        if (
          existing.employeeId !== content.employeeId ||
          existing.workDate !== content.workDate
        ) {
          failDuplicateSource();
        }
        if (sameDailyWorkTimeContent(existing, content)) {
          return Object.freeze({
            record: projectDailyWorkTime(existing, isPrivileged(actor)),
            history: null,
            created: false,
            changed: false,
          });
        }
        if (
          parsed.expectedVersion !== null &&
          existing.version !== parsed.expectedVersion
        ) {
          failVersionConflict(
            "daily work-time record",
            parsed.expectedVersion,
            existing.version,
          );
        }
        const next: DailyWorkTimeRecord = Object.freeze({
          id: existing.id,
          tenantId: existing.tenantId,
          recordedByActorId: actor.id,
          version: existing.version + 1n,
          createdAt: existing.createdAt,
          updatedAt: occurredAt,
          employeeId: content.employeeId,
          workDate: content.workDate,
          plannedArrival: content.plannedArrival,
          plannedDeparture: content.plannedDeparture,
          recorderId: content.recorderId,
          sourceKey: content.sourceKey,
        });
        await transaction.dailyWorkTime.save(next, existing.version);
        const history = await appendHistory(runtime, transaction, {
          tenantId,
          recordKind: "daily-work-time",
          recordId: next.id,
          operation: "upsert",
          actorId: actor.id,
          occurredAt,
          version: next.version,
          before: dailyWorkTimeSnapshot(existing),
          after: dailyWorkTimeSnapshot(content),
        });
        return Object.freeze({
          record: projectDailyWorkTime(next, isPrivileged(actor)),
          history,
          created: false,
          changed: true,
        });
      }
      const sameDay = await transaction.dailyWorkTime.findByEmployeeDay(
        tenantId,
        employeeId,
        content.workDate,
      );
      if (sameDay !== null) {
        failDuplicateSource("employeeId/workDate");
      }
      if (parsed.expectedVersion !== null) {
        failVersionConflict(
          "daily work-time record",
          parsed.expectedVersion,
          0n,
        );
      }
      const record: DailyWorkTimeRecord = Object.freeze({
        id: runtime.ids(),
        tenantId,
        recordedByActorId: actor.id,
        version: 1n,
        createdAt: occurredAt,
        updatedAt: occurredAt,
        employeeId: content.employeeId,
        workDate: content.workDate,
        plannedArrival: content.plannedArrival,
        plannedDeparture: content.plannedDeparture,
        recorderId: content.recorderId,
        sourceKey: content.sourceKey,
      });
      await transaction.dailyWorkTime.insert(record);
      const history = await appendHistory(runtime, transaction, {
        tenantId,
        recordKind: "daily-work-time",
        recordId: record.id,
        operation: "create",
        actorId: actor.id,
        occurredAt,
        version: record.version,
        before: null,
        after: dailyWorkTimeSnapshot(content),
      });
      return Object.freeze({
        record: projectDailyWorkTime(record, isPrivileged(actor)),
        history,
        created: true,
        changed: true,
      });
    });
    // START_BLOCK_UPSERT_DAILY_WORK_TIME
    logSafely(
      runtime.logger,
      "info",
      `${SCHEDULE_ATTENDANCE_LOG_MARKERS.upsertWorkTime} Daily work-time record written.`,
    );
    // END_BLOCK_UPSERT_DAILY_WORK_TIME
    return result;
  };

  const upsertAttendance: AttendanceService["upsertAttendance"] = async (
    rawActor,
    input,
  ) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    requireFullRights(actor);
    const parsed = parseUpsertDailyAttendanceInput(input, runtime);
    const employeeId = parsed.employeeId ?? actorEmployeeId(actor);
    await requireEmployeeReference(runtime, tenantId, employeeId);
    const recorderId = parsed.recorderId ?? actor.employeeId ?? actor.id;
    const content: DailyAttendanceContent = Object.freeze({
      employeeId,
      workDate: parsed.workDate,
      events: parsed.events,
      recorderId,
      sourceKey: parsed.sourceKey,
    });
    const occurredAt = runtime.businessTime.now();
    const result = await runInTransaction(runtime, async (transaction) => {
      const existing = await transaction.dailyAttendance.findBySourceKey(
        tenantId,
        content.sourceKey,
      );
      if (existing !== null) {
        if (
          existing.employeeId !== content.employeeId ||
          existing.workDate !== content.workDate
        ) {
          failDuplicateSource();
        }
        if (sameDailyAttendanceContent(existing, content)) {
          return Object.freeze({
            record: projectDailyAttendance(existing, isPrivileged(actor), runtime),
            history: null,
            created: false,
            changed: false,
          });
        }
        if (
          parsed.expectedVersion !== null &&
          existing.version !== parsed.expectedVersion
        ) {
          failVersionConflict(
            "daily attendance record",
            parsed.expectedVersion,
            existing.version,
          );
        }
        const next: DailyAttendanceRecord = Object.freeze({
          id: existing.id,
          tenantId: existing.tenantId,
          recordedByActorId: actor.id,
          version: existing.version + 1n,
          createdAt: existing.createdAt,
          updatedAt: occurredAt,
          employeeId: content.employeeId,
          workDate: content.workDate,
          events: content.events,
          recorderId: content.recorderId,
          sourceKey: content.sourceKey,
        });
        await transaction.dailyAttendance.save(next, existing.version);
        const history = await appendHistory(runtime, transaction, {
          tenantId,
          recordKind: "daily-attendance",
          recordId: next.id,
          operation: "upsert",
          actorId: actor.id,
          occurredAt,
          version: next.version,
          before: dailyAttendanceSnapshot(existing),
          after: dailyAttendanceSnapshot(content),
        });
        return Object.freeze({
          record: projectDailyAttendance(next, isPrivileged(actor), runtime),
          history,
          created: false,
          changed: true,
        });
      }
      const sameDay = await transaction.dailyAttendance.findByEmployeeDay(
        tenantId,
        employeeId,
        content.workDate,
      );
      if (sameDay !== null) {
        failDuplicateSource("employeeId/workDate");
      }
      if (parsed.expectedVersion !== null) {
        failVersionConflict(
          "daily attendance record",
          parsed.expectedVersion,
          0n,
        );
      }
      const record: DailyAttendanceRecord = Object.freeze({
        id: runtime.ids(),
        tenantId,
        recordedByActorId: actor.id,
        version: 1n,
        createdAt: occurredAt,
        updatedAt: occurredAt,
        employeeId: content.employeeId,
        workDate: content.workDate,
        events: content.events,
        recorderId: content.recorderId,
        sourceKey: content.sourceKey,
      });
      await transaction.dailyAttendance.insert(record);
      const history = await appendHistory(runtime, transaction, {
        tenantId,
        recordKind: "daily-attendance",
        recordId: record.id,
        operation: "create",
        actorId: actor.id,
        occurredAt,
        version: record.version,
        before: null,
        after: dailyAttendanceSnapshot(content),
      });
      return Object.freeze({
        record: projectDailyAttendance(record, isPrivileged(actor), runtime),
        history,
        created: true,
        changed: true,
      });
    });
    // START_BLOCK_UPSERT_DAILY_ATTENDANCE
    logSafely(
      runtime.logger,
      "info",
      `${SCHEDULE_ATTENDANCE_LOG_MARKERS.upsertAttendance} Daily attendance record written.`,
    );
    // END_BLOCK_UPSERT_DAILY_ATTENDANCE
    return result;
  };

  const getWorkTime: AttendanceService["getWorkTime"] = async (
    rawActor,
    input,
  ) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const record = requirementRecord(input, "input");
    const employeeId = hasOwn(record, "employeeId")
      ? requireId(record["employeeId"], "input.employeeId")
      : actorEmployeeId(actor);
    const workDate = requireIsoDate(record["workDate"], "input.workDate");
    assertDailyRecordRead(actor, employeeId);
    return runInTransaction(runtime, async (transaction) => {
      const found = await transaction.dailyWorkTime.findByEmployeeDay(
        tenantId,
        employeeId,
        workDate,
      );
      return found === null
        ? null
        : projectDailyWorkTime(found, isPrivileged(actor));
    });
  };

  const getAttendance: AttendanceService["getAttendance"] = async (
    rawActor,
    input,
  ) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const record = requirementRecord(input, "input");
    const employeeId = hasOwn(record, "employeeId")
      ? requireId(record["employeeId"], "input.employeeId")
      : actorEmployeeId(actor);
    const workDate = requireIsoDate(record["workDate"], "input.workDate");
    assertDailyRecordRead(actor, employeeId);
    return runInTransaction(runtime, async (transaction) => {
      const found = await transaction.dailyAttendance.findByEmployeeDay(
        tenantId,
        employeeId,
        workDate,
      );
      return found === null
        ? null
        : projectDailyAttendance(found, isPrivileged(actor), runtime);
    });
  };

  const listDailyFilter = (
    actor: ScheduleAttendanceActor,
    filter: DailyRecordFilter,
  ): { readonly employeeId: string; readonly range: DateRangeInput } => {
    const record = requirementRecord(filter, "filter");
    const employeeId = hasOwn(record, "employeeId")
      ? requireId(record["employeeId"], "filter.employeeId")
      : actorEmployeeId(actor);
    assertDailyRecordRead(actor, employeeId);
    return {
      employeeId,
      range: parseDateRange({ from: record["from"], to: record["to"] }),
    };
  };

  const listWorkTime: AttendanceService["listWorkTime"] = async (
    rawActor,
    filter,
  ) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const parsed = listDailyFilter(actor, filter);
    return runInTransaction(runtime, async (transaction) => {
      const records = await transaction.dailyWorkTime.listByEmployeeRange(
        tenantId,
        parsed.employeeId,
        parsed.range.from,
        parsed.range.to,
      );
      return Object.freeze(
        records.map((record) =>
          projectDailyWorkTime(record, isPrivileged(actor)),
        ),
      );
    });
  };

  const listAttendance: AttendanceService["listAttendance"] = async (
    rawActor,
    filter,
  ) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const parsed = listDailyFilter(actor, filter);
    return runInTransaction(runtime, async (transaction) => {
      const records = await transaction.dailyAttendance.listByEmployeeRange(
        tenantId,
        parsed.employeeId,
        parsed.range.from,
        parsed.range.to,
      );
      return Object.freeze(
        records.map((record) =>
          projectDailyAttendance(record, isPrivileged(actor), runtime),
        ),
      );
    });
  };

  return Object.freeze({
    upsertWorkTime,
    upsertAttendance,
    getWorkTime,
    getAttendance,
    listWorkTime,
    listAttendance,
  });
}

// ---------------------------------------------------------------------------
// Production calendar service
// ---------------------------------------------------------------------------

function createProductionCalendarService(
  runtime: AttendanceRuntime,
): ProductionCalendarService {
  const upsertDay: ProductionCalendarService["upsertDay"] = async (
    rawActor,
    input,
  ) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    requirePermission(
      actor,
      SCHEDULE_ATTENDANCE_PERMISSION_POLICY.calendarWrite,
    );
    const parsed = parseCalendarDayInput(input, runtime);
    const occurredAt = runtime.businessTime.now();
    const fields = calendarFields(parsed.date);
    return runInTransaction(runtime, async (transaction) => {
      const existing = await transaction.productionCalendar.findByDate(
        tenantId,
        parsed.date,
      );
      if (
        existing !== null &&
        parsed.expectedVersion !== null &&
        existing.version !== parsed.expectedVersion
      ) {
        failVersionConflict(
          "production calendar day",
          parsed.expectedVersion,
          existing.version,
        );
      }
      if (
        existing !== null &&
        existing.dayType === parsed.dayType &&
        existing.workingDay === parsed.workingDay
      ) {
        return Object.freeze({
          day: resolveCalendarDay(existing),
          created: false,
          changed: false,
        });
      }
      const record: ProductionCalendarDayRecord = Object.freeze({
        id: existing?.id ?? runtime.ids(),
        tenantId,
        date: parsed.date,
        dayType: parsed.dayType,
        workingDay: parsed.workingDay,
        week: fields.week,
        month: fields.month,
        quarter: fields.quarter,
        year: fields.year,
        version: existing === null ? 1n : existing.version + 1n,
        createdAt: existing?.createdAt ?? occurredAt,
        updatedAt: occurredAt,
      });
      await transaction.productionCalendar.upsert(record);
      return Object.freeze({
        day: resolveCalendarDay(record),
        created: existing === null,
        changed: true,
      });
    });
  };

  const resolveDay: ProductionCalendarService["resolveDay"] = async (
    rawActor,
    rawDate,
  ) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const date = requireIsoDate(rawDate, "date");
    return runInTransaction(runtime, async (transaction) => {
      const record = await transaction.productionCalendar.findByDate(
        tenantId,
        date,
      );
      if (record === null) {
        failCalendarIncomplete();
      }
      // START_BLOCK_RESOLVE_DAY
      logSafely(
        runtime.logger,
        "info",
        `${SCHEDULE_ATTENDANCE_LOG_MARKERS.resolveDay} Production calendar day resolved.`,
      );
      // END_BLOCK_RESOLVE_DAY
      return resolveCalendarDay(record);
    });
  };

  const resolveRange: ProductionCalendarService["resolveRange"] = async (
    rawActor,
    rawRange,
  ) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const range = parseDateRange(rawRange);
    return runInTransaction(runtime, async (transaction) => {
      const resolved = await resolveCalendarRange(transaction, tenantId, range);
      // START_BLOCK_RESOLVE_DAY_RANGE
      logSafely(
        runtime.logger,
        "info",
        `${SCHEDULE_ATTENDANCE_LOG_MARKERS.resolveDay} Production calendar range resolved.`,
      );
      // END_BLOCK_RESOLVE_DAY_RANGE
      return resolved;
    });
  };

  const getDay: ProductionCalendarService["getDay"] = async (
    rawActor,
    rawDate,
  ) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const date = requireIsoDate(rawDate, "date");
    return runInTransaction(runtime, async (transaction) => {
      const record = await transaction.productionCalendar.findByDate(
        tenantId,
        date,
      );
      return record === null ? null : resolveCalendarDay(record);
    });
  };

  const queryBilling: ProductionCalendarService["queryBilling"] = async (
    rawActor,
    rawRange,
  ) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    requirePermission(
      actor,
      SCHEDULE_ATTENDANCE_PERMISSION_POLICY.billing,
    );
    const range = parseDateRange(rawRange);
    // START_BLOCK_BILLING_EXCLUSION
    const result = await runInTransaction(runtime, async (transaction) => {
      const resolved = await resolveCalendarRange(transaction, tenantId, range);
      const billableDays = resolved.filter((day) => day.workingDay);
      const excludedDays = resolved.filter((day) => !day.workingDay);
      return Object.freeze({
        from: range.from,
        to: range.to,
        billableDays: Object.freeze(billableDays),
        excludedDays: Object.freeze(excludedDays),
        billableDayCount: billableDays.length,
        excludedDayCount: excludedDays.length,
      });
    });
    logSafely(
      runtime.logger,
      "info",
      `${SCHEDULE_ATTENDANCE_LOG_MARKERS.billingExclusion} Billing days resolved without non-working days.`,
    );
    // END_BLOCK_BILLING_EXCLUSION
    return result;
  };

  const listBillableDays: ProductionCalendarService["listBillableDays"] =
    async (actor, range) => (await queryBilling(actor, range)).billableDays;

  const countBillableDays: ProductionCalendarService["countBillableDays"] =
    async (actor, range) => (await queryBilling(actor, range)).billableDayCount;

  return Object.freeze({
    upsertDay,
    resolveDay,
    resolveRange,
    getDay,
    listBillableDays,
    countBillableDays,
    queryBilling,
  });
}

// ---------------------------------------------------------------------------
// Presence report service
// ---------------------------------------------------------------------------

function createPresenceReportService(
  runtime: AttendanceRuntime,
): PresenceReportService {
  const report: PresenceReportService["report"] = async (
    rawActor,
    rawInput,
  ) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const record = requirementRecord(rawInput, "input");
    const employeeId = hasOwn(record, "employeeId")
      ? requireId(record["employeeId"], "input.employeeId")
      : actorEmployeeId(actor);
    assertScheduleRead(actor, employeeId);
    const range = parseDateRange({ from: record["from"], to: record["to"] });
    const privileged = isPrivileged(actor);
    const result = await runInTransaction(runtime, async (transaction) => {
      const calendar = await resolveCalendarRange(transaction, tenantId, range);
      const schedules = await transaction.schedules.listByEmployee(
        tenantId,
        employeeId,
      );
      interface ScheduleCandidate {
        readonly day: ScheduleDay;
        readonly updatedAt: UtcTimestamp;
      }
      const byDate = new Map<string, ScheduleCandidate>();
      for (const schedule of schedules) {
        if (schedule.isDeleted) {
          continue;
        }
        for (const day of schedule.days) {
          if (day.date < range.from || day.date > range.to) {
            continue;
          }
          const existing = byDate.get(day.date);
          if (existing === undefined || existing.updatedAt < schedule.updatedAt) {
            byDate.set(day.date, {
              day,
              updatedAt: schedule.updatedAt,
            });
          }
        }
      }
      const workTimes = await transaction.dailyWorkTime.listByEmployeeRange(
        tenantId,
        employeeId,
        range.from,
        range.to,
      );
      const attendances =
        await transaction.dailyAttendance.listByEmployeeRange(
          tenantId,
          employeeId,
          range.from,
          range.to,
        );
      const workTimeByDate = new Map(
        workTimes.map((entry) => [entry.workDate, entry]),
      );
      const attendanceByDate = new Map(
        attendances.map((entry) => [entry.workDate, entry]),
      );
      const days: PresenceReportDay[] = [];
      let billableDayCount = 0;
      let excludedDayCount = 0;
      for (const day of calendar) {
        const scheduled = byDate.get(day.date)?.day ?? null;
        const workTime = workTimeByDate.get(day.date) ?? null;
        const attendance = attendanceByDate.get(day.date) ?? null;
        if (day.workingDay) {
          billableDayCount += 1;
        } else {
          excludedDayCount += 1;
        }
        days.push(
          Object.freeze({
            date: day.date,
            dayType: day.dayType,
            workingDay: day.workingDay,
            shortened: day.shortened,
            billable: day.workingDay,
            billingExcluded: !day.workingDay,
            scheduled:
              scheduled === null ? null : copyScheduleDay(scheduled),
            workTime:
              workTime === null
                ? null
                : projectDailyWorkTime(workTime, privileged),
            attendance:
              attendance === null
                ? null
                : projectDailyAttendance(attendance, privileged, runtime),
          }),
        );
      }
      return Object.freeze({
        employeeId,
        from: range.from,
        to: range.to,
        days: Object.freeze(days),
        billableDayCount,
        excludedDayCount,
      });
    });
    logSafely(
      runtime.logger,
      "info",
      `${SCHEDULE_ATTENDANCE_LOG_MARKERS.presenceReport} Presence report projected.`,
    );
    return result;
  };

  return Object.freeze({ report });
}

// ---------------------------------------------------------------------------
// Billing calendar port (M-031)
// ---------------------------------------------------------------------------

function listBillableDatesInTransaction(
  transaction: AttendanceTransaction,
  tenantId: string,
  range: DateRangeInput,
): Promise<readonly string[]> {
  return resolveCalendarRange(transaction, tenantId, range).then((resolved) =>
    Object.freeze(
      resolved.filter((day) => day.workingDay).map((day) => day.date),
    ),
  );
}

function createBillingCalendarPort(
  runtime: AttendanceRuntime,
): BillingCalendarPort {
  return Object.freeze({
    isWorkingDay: async (
      rawTenantId: string,
      rawDate: string,
    ): Promise<boolean> => {
      const tenantId = requireId(rawTenantId, "tenantId");
      const date = requireIsoDate(rawDate, "date");
      return runInTransaction(runtime, async (transaction) => {
        const record = await transaction.productionCalendar.findByDate(
          tenantId,
          date,
        );
        if (record === null) {
          failCalendarIncomplete();
        }
        return record.workingDay;
      });
    },
    listBillableDates: async (
      rawTenantId: string,
      rawFrom: string,
      rawTo: string,
    ): Promise<readonly string[]> => {
      const tenantId = requireId(rawTenantId, "tenantId");
      const range = parseDateRange({ from: rawFrom, to: rawTo });
      return runInTransaction(runtime, (transaction) =>
        listBillableDatesInTransaction(transaction, tenantId, range),
      );
    },
    countBillableDays: async (
      rawTenantId: string,
      rawFrom: string,
      rawTo: string,
    ): Promise<number> => {
      const tenantId = requireId(rawTenantId, "tenantId");
      const range = parseDateRange({ from: rawFrom, to: rawTo });
      return runInTransaction(runtime, async (transaction) => {
        const dates = await listBillableDatesInTransaction(
          transaction,
          tenantId,
          range,
        );
        return dates.length;
      });
    },
  });
}

// ---------------------------------------------------------------------------
// In-memory store (transaction manager + repositories)
// ---------------------------------------------------------------------------

export interface ScheduleAttendanceStoreSnapshot {
  readonly schedules: readonly WorkSchedule[];
  readonly history: readonly AttendanceHistoryEntry[];
  readonly dailyWorkTime: readonly DailyWorkTimeRecord[];
  readonly dailyAttendance: readonly DailyAttendanceRecord[];
  readonly productionCalendar: readonly ProductionCalendarDayRecord[];
}

export interface InMemoryAttendanceStoreOptions {
  readonly logger?: DatabaseLogger;
}

interface AttendanceState {
  readonly schedules: Map<string, WorkSchedule>;
  readonly history: Map<string, AttendanceHistoryEntry[]>;
  readonly dailyWorkTime: Map<string, DailyWorkTimeRecord>;
  readonly dailyAttendance: Map<string, DailyAttendanceRecord>;
  readonly productionCalendar: Map<string, ProductionCalendarDayRecord>;
}

function emptyAttendanceState(): AttendanceState {
  return {
    schedules: new Map(),
    history: new Map(),
    dailyWorkTime: new Map(),
    dailyAttendance: new Map(),
    productionCalendar: new Map(),
  };
}

function cloneAttendanceState(state: AttendanceState): AttendanceState {
  const history = new Map<string, AttendanceHistoryEntry[]>();
  for (const [key, entries] of state.history) {
    history.set(key, [...entries]);
  }
  return {
    schedules: new Map(state.schedules),
    history,
    dailyWorkTime: new Map(state.dailyWorkTime),
    dailyAttendance: new Map(state.dailyAttendance),
    productionCalendar: new Map(state.productionCalendar),
  };
}

function historyKey(recordKind: AttendanceRecordKind, recordId: string): string {
  return `${recordKind}\u0000${recordId}`;
}

function calendarKey(tenantId: string, date: string): string {
  return `${tenantId}\u0000${date}`;
}

function compareText(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

function sortSchedules(
  schedules: readonly WorkSchedule[],
): readonly WorkSchedule[] {
  return Object.freeze(
    [...schedules].sort((left, right) => {
      const byPeriod = compareText(left.periodMonth, right.periodMonth);
      if (byPeriod !== 0) {
        return byPeriod;
      }
      const byEmployee = compareText(left.employeeId, right.employeeId);
      return byEmployee !== 0 ? byEmployee : compareText(left.id, right.id);
    }),
  );
}

function createTransactionRepositories(
  state: AttendanceState,
): ScheduleAttendanceRepositories {
  const schedules: WorkScheduleRepository = Object.freeze({
    findById: async (id: string) => state.schedules.get(id) ?? null,
    findBySourceKey: async (tenantId: string, sourceKey: string) => {
      for (const record of state.schedules.values()) {
        if (
          record.tenantId === tenantId &&
          record.sourceKey === sourceKey
        ) {
          return record;
        }
      }
      return null;
    },
    listByTenant: async (tenantId: string) =>
      sortSchedules(
        [...state.schedules.values()].filter(
          (record) => record.tenantId === tenantId,
        ),
      ),
    listByEmployee: async (tenantId: string, employeeId: string) =>
      sortSchedules(
        [...state.schedules.values()].filter(
          (record) =>
            record.tenantId === tenantId &&
            record.employeeId === employeeId,
        ),
      ),
    insert: async (record: WorkSchedule) => {
      if (state.schedules.has(record.id)) {
        failDuplicateSource("id");
      }
      for (const candidate of state.schedules.values()) {
        if (
          candidate.tenantId === record.tenantId &&
          candidate.sourceKey === record.sourceKey
        ) {
          failDuplicateSource();
        }
      }
      state.schedules.set(record.id, record);
    },
    save: async (record: WorkSchedule, expectedVersion: bigint) => {
      const current = state.schedules.get(record.id);
      if (current === undefined) {
        failNotFound("work schedule");
      }
      if (current.version !== expectedVersion) {
        failVersionConflict("work schedule", expectedVersion, current.version);
      }
      state.schedules.set(record.id, record);
    },
  });

  const history: AttendanceHistoryRepository = Object.freeze({
    listByRecord: async (
      tenantId: string,
      recordKind: AttendanceRecordKind,
      recordId: string,
    ) => {
      const entries = state.history.get(historyKey(recordKind, recordId));
      if (entries === undefined) {
        return Object.freeze([]);
      }
      return Object.freeze(
        entries.filter((entry) => entry.tenantId === tenantId),
      );
    },
    append: async (entry: AttendanceHistoryEntry) => {
      const key = historyKey(entry.recordKind, entry.recordId);
      const existing = state.history.get(key) ?? [];
      if (existing.some((candidate) => candidate.id === entry.id)) {
        failDuplicateSource("historyId");
      }
      if (entry.sequence !== existing.length + 1) {
        failVersionConflict(
          "attendance history",
          BigInt(existing.length + 1),
          BigInt(entry.sequence),
        );
      }
      existing.push(entry);
      state.history.set(key, existing);
    },
  });

  const dailyWorkTime: DailyWorkTimeRepository = Object.freeze({
    findById: async (id: string) => state.dailyWorkTime.get(id) ?? null,
    findBySourceKey: async (tenantId: string, sourceKey: string) => {
      for (const record of state.dailyWorkTime.values()) {
        if (
          record.tenantId === tenantId &&
          record.sourceKey === sourceKey
        ) {
          return record;
        }
      }
      return null;
    },
    findByEmployeeDay: async (
      tenantId: string,
      employeeId: string,
      workDate: string,
    ) => {
      for (const record of state.dailyWorkTime.values()) {
        if (
          record.tenantId === tenantId &&
          record.employeeId === employeeId &&
          record.workDate === workDate
        ) {
          return record;
        }
      }
      return null;
    },
    listByEmployeeRange: async (
      tenantId: string,
      employeeId: string,
      from: string,
      to: string,
    ) =>
      Object.freeze(
        [...state.dailyWorkTime.values()]
          .filter(
            (record) =>
              record.tenantId === tenantId &&
              record.employeeId === employeeId &&
              record.workDate >= from &&
              record.workDate <= to,
          )
          .sort((left, right) => compareText(left.workDate, right.workDate)),
      ),
    insert: async (record: DailyWorkTimeRecord) => {
      if (state.dailyWorkTime.has(record.id)) {
        failDuplicateSource("id");
      }
      for (const candidate of state.dailyWorkTime.values()) {
        if (candidate.tenantId !== record.tenantId) {
          continue;
        }
        if (candidate.sourceKey === record.sourceKey) {
          failDuplicateSource();
        }
        if (
          candidate.employeeId === record.employeeId &&
          candidate.workDate === record.workDate
        ) {
          failDuplicateSource("employeeId/workDate");
        }
      }
      state.dailyWorkTime.set(record.id, record);
    },
    save: async (record: DailyWorkTimeRecord, expectedVersion: bigint) => {
      const current = state.dailyWorkTime.get(record.id);
      if (current === undefined) {
        failNotFound("daily work-time record");
      }
      if (current.version !== expectedVersion) {
        failVersionConflict(
          "daily work-time record",
          expectedVersion,
          current.version,
        );
      }
      state.dailyWorkTime.set(record.id, record);
    },
  });

  const dailyAttendance: DailyAttendanceRepository = Object.freeze({
    findById: async (id: string) => state.dailyAttendance.get(id) ?? null,
    findBySourceKey: async (tenantId: string, sourceKey: string) => {
      for (const record of state.dailyAttendance.values()) {
        if (
          record.tenantId === tenantId &&
          record.sourceKey === sourceKey
        ) {
          return record;
        }
      }
      return null;
    },
    findByEmployeeDay: async (
      tenantId: string,
      employeeId: string,
      workDate: string,
    ) => {
      for (const record of state.dailyAttendance.values()) {
        if (
          record.tenantId === tenantId &&
          record.employeeId === employeeId &&
          record.workDate === workDate
        ) {
          return record;
        }
      }
      return null;
    },
    listByEmployeeRange: async (
      tenantId: string,
      employeeId: string,
      from: string,
      to: string,
    ) =>
      Object.freeze(
        [...state.dailyAttendance.values()]
          .filter(
            (record) =>
              record.tenantId === tenantId &&
              record.employeeId === employeeId &&
              record.workDate >= from &&
              record.workDate <= to,
          )
          .sort((left, right) => compareText(left.workDate, right.workDate)),
      ),
    insert: async (record: DailyAttendanceRecord) => {
      if (state.dailyAttendance.has(record.id)) {
        failDuplicateSource("id");
      }
      for (const candidate of state.dailyAttendance.values()) {
        if (candidate.tenantId !== record.tenantId) {
          continue;
        }
        if (candidate.sourceKey === record.sourceKey) {
          failDuplicateSource();
        }
        if (
          candidate.employeeId === record.employeeId &&
          candidate.workDate === record.workDate
        ) {
          failDuplicateSource("employeeId/workDate");
        }
      }
      state.dailyAttendance.set(record.id, record);
    },
    save: async (record: DailyAttendanceRecord, expectedVersion: bigint) => {
      const current = state.dailyAttendance.get(record.id);
      if (current === undefined) {
        failNotFound("daily attendance record");
      }
      if (current.version !== expectedVersion) {
        failVersionConflict(
          "daily attendance record",
          expectedVersion,
          current.version,
        );
      }
      state.dailyAttendance.set(record.id, record);
    },
  });

  const productionCalendar: ProductionCalendarRepository = Object.freeze({
    findByDate: async (tenantId: string, date: string) =>
      state.productionCalendar.get(calendarKey(tenantId, date)) ?? null,
    listRange: async (tenantId: string, from: string, to: string) =>
      Object.freeze(
        [...state.productionCalendar.values()]
          .filter(
            (record) =>
              record.tenantId === tenantId &&
              record.date >= from &&
              record.date <= to,
          )
          .sort((left, right) => compareText(left.date, right.date)),
      ),
    upsert: async (record: ProductionCalendarDayRecord) => {
      state.productionCalendar.set(
        calendarKey(record.tenantId, record.date),
        record,
      );
    },
  });

  return Object.freeze({
    schedules,
    history,
    dailyWorkTime,
    dailyAttendance,
    productionCalendar,
  });
}

// START_CONTRACT: createInMemoryAttendanceStore
// INPUTS: Optional safe logger used for the commit/rollback markers only.
// OUTPUTS: Transaction manager with serialized write transactions, snapshot() and isolated drafts.
// ERRORS: SCHEDULEATTENDANCE_INVALID_INPUT for a nested run; typed errors raised by operations.
// END_CONTRACT: createInMemoryAttendanceStore
export class InMemoryAttendanceStore implements AttendanceTransactionManager {
  #state: AttendanceState = emptyAttendanceState();
  #tail: Promise<void> = Promise.resolve();
  #depth = 0;
  #transactionCounter = 0;
  readonly #logger: DatabaseLogger;

  constructor(options: InMemoryAttendanceStoreOptions = {}) {
    this.#logger = resolveLogger(
      options.logger ?? Object.freeze({ info: () => undefined }),
    );
  }

  run = async <TResult>(
    operation: (transaction: AttendanceTransaction) => Promise<TResult>,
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
    const draft = cloneAttendanceState(this.#state);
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
        `${SCHEDULE_ATTENDANCE_LOG_MARKERS.commit} In-memory transaction committed.`,
      );
      return result;
    } catch (error) {
      logSafely(
        this.#logger,
        "info",
        `${SCHEDULE_ATTENDANCE_LOG_MARKERS.rollback} In-memory transaction rolled back.`,
      );
      throw error;
    } finally {
      this.#depth -= 1;
      release?.();
    }
  };

  snapshot = (): ScheduleAttendanceStoreSnapshot =>
    Object.freeze({
      schedules: Object.freeze([...this.#state.schedules.values()]),
      history: Object.freeze(
        [...this.#state.history.values()].flatMap((entries) =>
          Object.freeze([...entries]),
        ),
      ),
      dailyWorkTime: Object.freeze([...this.#state.dailyWorkTime.values()]),
      dailyAttendance: Object.freeze([
        ...this.#state.dailyAttendance.values(),
      ]),
      productionCalendar: Object.freeze([
        ...this.#state.productionCalendar.values(),
      ]),
    });
}

export function createInMemoryAttendanceStore(
  options: InMemoryAttendanceStoreOptions = {},
): InMemoryAttendanceStore {
  return new InMemoryAttendanceStore(options);
}

// ---------------------------------------------------------------------------
// In-memory reference ports and helpers
// ---------------------------------------------------------------------------

export function createInMemoryAttendanceEmployeePort(
  employees: readonly (
    | AttendanceEmployeeReference
    | { readonly employeeId: string }
  )[],
): AttendanceEmployeePort {
  if (!Array.isArray(employees)) {
    failInvalid("employees", "must be an array.");
  }
  const byId = new Map<string, AttendanceEmployeeReference>();
  for (const raw of employees) {
    const record = requirementRecord(raw, "employees[]");
    const employeeId = requireId(record["employeeId"], "employees[].employeeId");
    const isDeleted = hasOwn(record, "isDeleted")
      ? requireBoolean(record["isDeleted"], "employees[].isDeleted")
      : false;
    byId.set(employeeId, Object.freeze({ employeeId, isDeleted }));
  }
  return Object.freeze({
    get: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
    }): Promise<AttendanceEmployeeReference | null> => {
      void input.tenantId;
      return byId.get(requireId(input.employeeId, "employeeId")) ?? null;
    },
  });
}

function parseInstant(value: unknown, field: string): Date {
  return new Date(requireTimestamp(value, field));
}

// START_CONTRACT: createAttendanceBusinessTimePort
// INPUTS: An IANA time zone and an injected clock.
// OUTPUTS: A frozen port returning instants and zoned business time parts (ISO date, minute, weekday).
// ERRORS: SCHEDULEATTENDANCE_INVALID_INPUT for a blank zone, an invalid IANA zone or a bad instant.
// END_CONTRACT: createAttendanceBusinessTimePort
export function createAttendanceBusinessTimePort(
  options: CreateAttendanceBusinessTimeOptions,
): AttendanceBusinessTimePort {
  if (options === null || typeof options !== "object") {
    failInvalid("options", "must be an object.");
  }
  const timeZone = requireText(options.timeZone, "timeZone", 128);
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      calendar: "gregory",
      numberingSystem: "latn",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
      hourCycle: "h23",
    });
  } catch {
    failInvalid("timeZone", "must be a valid IANA time zone.");
  }
  if (
    options.clock === null ||
    typeof options.clock !== "object" ||
    typeof options.clock.now !== "function"
  ) {
    failInvalid("clock", "must provide a now() function.");
  }
  const clock = options.clock;
  const toZonedParts = (instant: UtcTimestamp): ZonedBusinessTimeParts => {
    const date = parseInstant(instant, "instant");
    const parts: Record<string, string> = {};
    for (const part of formatter.formatToParts(date)) {
      if (part.type !== "literal") {
        parts[part.type] = part.value;
      }
    }
    const year = parsePartNumber(parts["year"], "year");
    const month = parsePartNumber(parts["month"], "month");
    const day = parsePartNumber(parts["day"], "day");
    const rawHour = parsePartNumber(parts["hour"], "hour");
    const hour = rawHour === 24 ? 0 : rawHour;
    const minute = parsePartNumber(parts["minute"], "minute");
    const second = parsePartNumber(parts["second"], "second");
    const weekdayName = parts["weekday"];
    if (weekdayName === undefined) {
      failInvalid("businessTime", "did not return a weekday part.");
    }
    const weekday = WEEKDAY_INDEX[weekdayName];
    if (weekday === undefined) {
      failInvalid("businessTime", "returned an unknown weekday part.");
    }
    return Object.freeze({
      timeZone,
      isoDate: `${padNumber(year, 4)}-${padNumber(month, 2)}-${padNumber(day, 2)}`,
      year,
      month,
      day,
      hour,
      minute,
      second,
      weekday,
      minutesOfDay: hour * 60 + minute,
    });
  };
  return Object.freeze({
    timeZone,
    now: (): UtcTimestamp => toUtcTimestamp(clock.now()),
    toBusinessDate: (instant: UtcTimestamp): string =>
      toZonedParts(instant).isoDate,
    toZonedParts,
  });
}

function parsePartNumber(value: string | undefined, field: string): number {
  if (value === undefined) {
    failInvalid("businessTime", `did not return a ${field} part.`);
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    failInvalid("businessTime", `returned an invalid ${field} part.`);
  }
  return parsed;
}

function padNumber(value: number, length: number): string {
  return String(value).padStart(length, "0");
}

export function createSequentialAttendanceIdGenerator(
  prefix = "att",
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

function validateDependencies(
  dependencies: ScheduleAttendanceDependencies,
): AttendanceRuntime {
  const record = requirementRecord(dependencies, "dependencies");
  const transactions = record["transactions"];
  if (
    transactions === null ||
    typeof transactions !== "object" ||
    typeof (transactions as AttendanceTransactionManager).run !== "function"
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
  const employees = record["employees"];
  if (
    employees === null ||
    typeof employees !== "object" ||
    typeof (employees as AttendanceEmployeePort).get !== "function"
  ) {
    failInvalid("employees", "must provide a get() function.");
  }
  const businessTime = record["businessTime"];
  if (
    businessTime === null ||
    typeof businessTime !== "object" ||
    typeof (businessTime as AttendanceBusinessTimePort).toBusinessDate !==
      "function" ||
    typeof (businessTime as AttendanceBusinessTimePort).toZonedParts !==
      "function" ||
    typeof (businessTime as AttendanceBusinessTimePort).now !== "function" ||
    typeof (businessTime as AttendanceBusinessTimePort).timeZone !== "string"
  ) {
    failInvalid(
      "businessTime",
      "must provide timeZone, now(), toBusinessDate() and toZonedParts().",
    );
  }
  const enumCatalog = record["enumCatalog"];
  if (enumCatalog !== undefined) {
    if (
      enumCatalog === null ||
      typeof enumCatalog !== "object" ||
      typeof (enumCatalog as EnumCatalog).getValue !== "function"
    ) {
      failInvalid("enumCatalog", "must provide a getValue() function.");
    }
  }
  return Object.freeze({
    transactions: transactions as AttendanceTransactionManager,
    clock: clock as Clock,
    logger: resolveLogger(record["logger"] as DatabaseLogger),
    ids: record["ids"] as IdGenerator,
    employees: employees as AttendanceEmployeePort,
    businessTime: businessTime as AttendanceBusinessTimePort,
    enumCatalog:
      enumCatalog === undefined
        ? canonicalEnumCatalog()
        : (enumCatalog as EnumCatalog),
  });
}

// START_CONTRACT: createScheduleAttendance
// INPUTS: Injected transaction manager, clock, logger, id generator, employee port and business-time port.
// OUTPUTS: ScheduleService, AttendanceService, ProductionCalendarService, PresenceReportService and BillingCalendarPort.
// ERRORS: SCHEDULEATTENDANCE_INVALID_INPUT for a malformed dependency object.
// END_CONTRACT: createScheduleAttendance
export function createScheduleAttendance(
  dependencies: ScheduleAttendanceDependencies,
): ScheduleAttendance {
  const runtime = validateDependencies(dependencies);
  logSafely(
    runtime.logger,
    "info",
    `${SCHEDULE_ATTENDANCE_LOG_MARKERS.parityNotes} ${SCHEDULE_ATTENDANCE_PARITY_NOTES.length} parity notes active.`,
  );
  return Object.freeze({
    schedules: createScheduleService(runtime),
    attendance: createAttendanceService(runtime),
    productionCalendar: createProductionCalendarService(runtime),
    presenceReport: createPresenceReportService(runtime),
    billingCalendar: createBillingCalendarPort(runtime),
  });
}

