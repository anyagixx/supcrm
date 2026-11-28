// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Manage releases, release policy, task/RFC assignment and periodic release history.
// SCOPE: Tenant-scoped, versioned release aggregate derived from Document.Релиз: Наименование (100,
//        required), Клиент (required), Система (required), База, РелизМенеджер (required),
//        ДатаРелизаПлан, ДатаРелизаФакт, the canonical five-value Enum.СтатусыРелизов lifecycle
//        (Планируется, Аналитика, ВРаботе, ВИнтегральномТестировании, НаРабочей) with the dump's
//        per-status transition dates, the production status as the posted lifecycle state
//        (Проведен, forced on every write while НаРабочей and requiring the actual release date),
//        ОписаниеДляРелиза as the release description, source number/UUID, optimistic version and
//        soft deletion; release-policy linkage through Catalog.Системы.РелизнаяПолитика read
//        through an injected system port; current task/RFC assignment from
//        РегистрСведений.УправлениеРелизами and append-only periodic assignment history from
//        РегистрСведений.ЗадачиВРелизах (period, per-basis version, registrar and employee);
//        immutable release snapshots committed atomically with every release write; assignment
//        eligibility for a development task on a release-policy system that cannot leave a
//        placement status without a release; exclusion of production, posted and soft-deleted
//        releases from active assignment choices; idempotent source-key upserts; canonical M-003
//        13-permission authorization with counterparty-scoped redacted client projection; typed
//        errors; async repository ports; injected transaction manager/clock/logger/id generator and
//        system/task/RFC/project/reference ports; in-memory adapters for tests. No direct PostgreSQL
//        or Node-only import. No month/quarter release period exists in the dump, so no calendar
//        period field is invented; periodic history keeps the register's period timestamp.
// DEPENDS: M-002 Clock/DatabaseLogger/IdGenerator/UtcTimestamp conventions and toUtcTimestamp only;
//          M-003 canonical roles and the 13-permission vocabulary mirrored structurally so no
//          Node-only identity code enters this module; M-012 systems (release-policy flag), M-021
//          RFCs and M-022 tasks are read through narrow injected ports (never imported). M-020
//          projects are used only to resolve a task/RFC system when the basis has no system id.
//          Persistence, clock, id generation and logging are injected.
// LINKS: docs/modules/M-025.xml; docs/verification/V-M-025.xml; UC-009, ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// ReleaseService -> create, idempotent source-key upsert, update, status lifecycle, read, list and soft delete over one transaction.
// ReleasePolicyService -> release-policy lookup and typed development-task eligibility (BLOCK_REQUIRE_RELEASE).
// ReleaseAssignmentService -> assign/unassign tasks and RFCs, move between releases and list active choices.
// ReleaseHistoryService -> append-only release snapshots and periodic assignment history reads (BLOCK_APPEND_HISTORY).
// Release -> tenant-scoped versioned aggregate derived from Document.Релиз.
// ReleaseStatus/RELEASE_STATUSES -> canonical Enum.СтатусыРелизов values (exactly five, distinct dictionary).
// ReleaseStatusDates -> the dump's five per-status transition timestamps with later-stage clearing.
// ReleaseAssignment -> current task/RFC to release mapping mirroring РегистрСведений.УправлениеРелизами.
// ReleaseAssignmentHistoryEntry -> append-only periodic row mirroring РегистрСведений.ЗадачиВРелизах.
// ReleaseRepository/ReleaseHistoryRepository/ReleaseAssignmentRepository/ReleaseAssignmentHistoryRepository -> async persistence ports.
// ReleaseTransactionManager -> all-or-nothing write unit of work with read-only repository access.
// createInMemoryReleaseStore -> deterministic test adapter with commit/rollback snapshots.
// createInMemoryReleaseSystemPort/createInMemoryReleaseTaskPort/createInMemoryReleaseRfcPort/
//   createInMemoryReleaseProjectPort/createInMemoryReleaseReferencePort -> injected test ports.
// createReleaseManagement -> composition root over transactions, clock, logger, id generator and ports.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-025 initial implementation. Dump evidence (read-only sup_conf_xml):
// - Document.Релиз (sup_conf_xml/Documents/Релиз.xml): NumberType=String, NumberLength=9,
//   NumberAllowedLength=Variable, CheckUnique=true, Autonumbering=true, Posting=Allow,
//   RealTimePosting=Allow, RegisterRecords empty (the document writes no register by itself),
//   DataLockControlMode=Automatic. Attributes mirrored by the aggregate: Статус->Enum.СтатусыРелизов
//   (ShowError), Клиент->Catalog.Контрагенты (ShowError), Система->Catalog.Системы (ShowError),
//   База->Catalog.Базы (DontCheck), РелизМенеджер->Catalog.Сотрудники (ShowError),
//   ДатаРелизаПлан/ДатаРелизаФакт (Date fractions), the five transition dates
//   ДатаПереводаВСтатусПланируется/Аналитика/ВРаботе/ВИнтТест/НаРабочей (DateTime), Наименование
//   (100, ShowError) and ОписаниеДляРелиза (unbounded multi-line string, DontCheck). A standard
//   document Дата exists and is modelled as createdAt; it has no month/quarter period attribute.
// - Enum.СтатусыРелизов (sup_conf_xml/Enums/СтатусыРелизов.xml) has exactly five values in
//   declaration order with labels/UUIDs mirrored: Планируется (6d86487f-...), Аналитика
//   (26aea95b-...), ВРаботе label "В работе" (cb16eec4-...), ВИнтегральномТестировании label
//   "В интегральном тестировании" (27f8fc93-...), НаРабочей label "На рабочей" (e0d9fd8f-...).
// - ObjectModule.bsl (1-5): on write, status НаРабочей forces posting mode
//   (РежимЗаписиДокумента.Проведение). Form module ПередЗаписью (259-300) mirrors the state:
//   entering a status stamps its transition date and clears every later-stage date; status
//   НаРабочей plus write mode forces posting and requires ДатаРелизаФакт; Наименование, Клиент
//   and Система are required on every write. ПриСозданииНаСервере (22-40) defaults a new release
//   to Планируется and derives the description date from ДатаРелизаФакт or the document date.
// - CommonModule.ОбщийРелизыСервер (sup_conf_xml/CommonModules/ОбщийРелизыСервер/Ext/Module.bsl):
//   ПолучитьСписокРелизов selects releases of a system ordered by Дата descending and excludes
//   Статус=НаРабочей, Проведен and ПометкаУдаления (the active assignment choices);
//   ЕстьРелизнаяПолитика returns false for an empty system and otherwise Система.РелизнаяПолитика;
//   ПолучитьРелиз reads the УправлениеРелизами record set by Основание;
//   ВключитьВРелиз clears the record for an empty release or a system without release policy,
//   otherwise upserts Основание/Система/Дата/Релиз;
//   ЗаписатьИсториюЗадачиВРелизе returns for an empty release, skips writing when the last
//   ЗадачиВРелизах slice already names the same release, and otherwise appends a new periodic row
//   with ДокументРегистратор, Задание, Задача, Релиз, Сотрудник and Период=ТекущаяДата.
// - Registers: УправлениеРелизами is Nonperiodical/Independent with resources Система and Релиз,
//   attribute Дата and dimension Основание (Задание|Задача); ЗадачиВРелизах is periodic by Second,
//   Independent, with dimensions Релиз, Задача, Задание and attributes Сотрудник and
//   ДокументРегистратор. The current mapping and the periodic history are therefore separate
//   structures: history rows are appended, never collapsed into current state.
// - Document.Задача ObjectModule.bsl (284-297) is the placement oracle: for a status outside
//   Черновик/ПостановкаЗадачи/Аннулирована, when the system has release policy and the task type
//   is Разработка, the release is resolved from the basis RFC (new task) or the task's own
//   УправлениеРелизами record, and an empty release refuses the write ("Необходимо заполнить
//   <Релиз)>!"). This module reports that condition as a typed eligibility result and refuses
//   unassignment; it does not embed task lifecycle logic.
// - Catalog.Системы.РелизнаяПолитика is an xs:boolean with no policy catalogue in the dump, so it
//   stays a system flag read through the system port.
// - Catalog.Базы has no same-system ownership guard on the release attribute (DontCheck); this
//   module verifies the database exists but does not invent a system match. It does require the
//   release client to equal the owning system's client (security integrity guard, reported as a
//   contract refinement; the dump form does not enforce it).
// - Contract refinement under the approved implementation policy: the documented
//   RELEASEMANAGEMENT_INVALID_INPUT/POLICY_VIOLATION codes are kept and NOT_FOUND,
//   UNKNOWN_REFERENCE, VERSION_CONFLICT, DUPLICATE_SOURCE, TRANSACTION_FAILED, RELEASE_REQUIRED and
//   RELEASE_NOT_ASSIGNABLE were added so callers can act on each condition (as M-020/M-021/M-022/
//   M-024 did). M-003 defines no release-specific permission, so reads reuse project:read (release
//   lookups) or task:read (assignments) and writes reuse project:update (release aggregate) or
//   task:assign (assignment); no ad-hoc permission is invented or accepted.
// - Deferred dump material (documented, not silently implemented): 1C automatic numbering
//   (sourceCode is supplied or derived from the generated id, NumberLength=9 is enforced), the
//   standard document Дата as a first-class attribute (modelled as createdAt), print/templates and
//   the Excel description export, attachments and comment journals, explicit unposting
//   (ОбработкаУдаленияПроведения; posting is derived and preserves its flag), the description
//   text builder and its ДатаПереходаОписанияДляРелизаВРФС constant, exchange-load bypass (M-006),
//   enum membership beyond the five mirrored statuses (M-014 owns the catalogue), release-period
//   month/quarter reporting (no such field exists in the dump), task/RFC lifecycle enforcement
//   beyond the typed release-eligibility result (M-022/M-021 own it) and the actor-to-employee
//   crosswalk (ReleaseActor.employeeId is supplied by the composition root).
// - Active behaviour preserved rather than "fixed": a release that leaves НаРабочей keeps its
//   posted flag (the object module never forces unposting); active choices exclude it because they
//   exclude every posted release, exactly like ПолучитьСписокРелизов. Status transition dates are
//   stamped on create/status change, not on every content edit (the dump form re-stamps on save; a
//   content edit is not a lifecycle transition here). Release and assignment history reads are
//   internal evidence only: a client sees its own release projections with redacted fields, never
//   the internal snapshots. Soft deletion keeps existing assignment rows (the dump's mark-deletion
//   does not touch УправлениеРелизами) while removing the release from every active choice. Upsert
//   is a full replacement: omitted optional fields adopt creation defaults (including status
//   Планируется) and the source key identifies the record. ВключитьВРелиз silently clears the
//   assignment for a basis whose system has no release policy; this module refuses that write with
//   a typed policy violation instead, so no assignment row is ever persisted for such a system.
// END_CHANGE_SUMMARY

import {
  toUtcTimestamp,
  type Clock,
  type DatabaseLogger,
  type IdGenerator,
  type UtcTimestamp,
} from "../../../data/src/foundation/index";

/* ------------------------------------------------------------------------------------------------
 * Typed failure surface
 * ---------------------------------------------------------------------------------------------- */

export type ReleaseManagementErrorCode =
  | "RELEASEMANAGEMENT_INVALID_INPUT"
  | "RELEASEMANAGEMENT_POLICY_VIOLATION"
  | "RELEASEMANAGEMENT_NOT_FOUND"
  | "RELEASEMANAGEMENT_UNKNOWN_REFERENCE"
  | "RELEASEMANAGEMENT_VERSION_CONFLICT"
  | "RELEASEMANAGEMENT_DUPLICATE_SOURCE"
  | "RELEASEMANAGEMENT_TRANSACTION_FAILED"
  | "RELEASEMANAGEMENT_RELEASE_REQUIRED"
  | "RELEASEMANAGEMENT_RELEASE_NOT_ASSIGNABLE";

export interface ReleaseManagementErrorOptions {
  readonly field?: string;
  readonly cause?: unknown;
  /** Typed eligibility evidence attached to a refused unassignment. */
  readonly eligibility?: ReleaseEligibility;
}

/** Base typed failure; every rejection in this module is an instance of this class. */
export class ReleaseManagementError extends Error {
  readonly code: ReleaseManagementErrorCode;
  readonly field: string | undefined;
  override readonly cause: unknown;
  readonly eligibility: ReleaseEligibility | undefined;

  constructor(
    code: ReleaseManagementErrorCode,
    message: string,
    options: ReleaseManagementErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field;
    this.cause = options.cause;
    this.eligibility = options.eligibility;
  }
}

export function isReleaseManagementError(
  value: unknown,
): value is ReleaseManagementError {
  return value instanceof ReleaseManagementError;
}

function failInvalid(field: string, requirement: string): never {
  throw new ReleaseManagementError(
    "RELEASEMANAGEMENT_INVALID_INPUT",
    `${field} ${requirement}`,
    { field },
  );
}

function failPolicy(message: string, field = "permission", reason = "policy"): never {
  throw new ReleaseManagementError(
    "RELEASEMANAGEMENT_POLICY_VIOLATION",
    message,
    { field, cause: reason },
  );
}

function failNotFound(entity: string, field = "id"): never {
  throw new ReleaseManagementError(
    "RELEASEMANAGEMENT_NOT_FOUND",
    `${entity} was not found.`,
    { field },
  );
}

function failUnknownReference(field: string, entity: string): never {
  throw new ReleaseManagementError(
    "RELEASEMANAGEMENT_UNKNOWN_REFERENCE",
    `${field} must reference an existing ${entity}.`,
    { field },
  );
}

function failVersionConflict(entity: string, expected: bigint, actual: bigint): never {
  throw new ReleaseManagementError(
    "RELEASEMANAGEMENT_VERSION_CONFLICT",
    `${entity} was modified concurrently; reload and retry with the current version.`,
    { field: "expectedVersion", cause: { expected, actual } },
  );
}

function failDuplicateSource(): never {
  throw new ReleaseManagementError(
    "RELEASEMANAGEMENT_DUPLICATE_SOURCE",
    "The release source code or UUID already identifies another release.",
    { field: "source" },
  );
}

function failReleaseNotAssignable(reason: string): never {
  throw new ReleaseManagementError(
    "RELEASEMANAGEMENT_RELEASE_NOT_ASSIGNABLE",
    "The target release cannot receive a new assignment.",
    { field: "releaseId", cause: reason },
  );
}

/* ------------------------------------------------------------------------------------------------
 * Canonical M-003 authority vocabulary (structurally mirrored)
 * ---------------------------------------------------------------------------------------------- */

/**
 * Exact canonical M-003 identity permission vocabulary. An ad-hoc value such as release:manage fails
 * closed; this module never invents a release permission. Mirrored instead of imported because
 * M-003 pulls Node-only credential code into the module graph.
 */
export const RELEASE_PERMISSIONS = Object.freeze([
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

export type ReleasePermission = (typeof RELEASE_PERMISSIONS)[number];

const RELEASE_PERMISSION_SET: ReadonlySet<string> = new Set(RELEASE_PERMISSIONS);

/**
 * M-003 has no release-specific permission. Release reads reuse project:read, release writes reuse
 * project:update, assignment reads reuse task:read and assignment writes reuse task:assign.
 * Refinement reported to the controller; no ad-hoc permission is invented.
 */
export const RELEASE_PERMISSION_POLICY = Object.freeze({
  read: "project:read",
  write: "project:update",
  assignmentRead: "task:read",
  assignmentWrite: "task:assign",
} as const);

const ROLE_PERMISSIONS: Readonly<Record<string, readonly ReleasePermission[]>> =
  Object.freeze({
    administrator: RELEASE_PERMISSIONS,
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
    responsible: Object.freeze(["task:read", "task:update", "task:comment"] as const),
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

export type ReleaseActorKind = "internal" | "client";

export interface ReleaseActor {
  readonly id: string;
  readonly kind: ReleaseActorKind;
  /** Internal users carry the tenant id; client users carry their counterparty id. */
  readonly employerId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  /** Composition-root crosswalk to Catalog.Сотрудники; never required by this module. */
  readonly employeeId?: string | null;
}

/* ------------------------------------------------------------------------------------------------
 * Canonical Enum.СтатусыРелизов (exactly five values in declaration order)
 * ---------------------------------------------------------------------------------------------- */

const RELEASE_STATUS_SOURCE = [
  ["Планируется", "Планируется", "6d86487f-5410-42ee-a9db-0afdef340cee"],
  ["Аналитика", "Аналитика", "26aea95b-a12e-4128-8db6-493eb0b48377"],
  ["ВРаботе", "В работе", "cb16eec4-df6a-4279-861e-c12d4e7fb157"],
  [
    "ВИнтегральномТестировании",
    "В интегральном тестировании",
    "27f8fc93-8009-4bf0-a799-c21bf20c9329",
  ],
  ["НаРабочей", "На рабочей", "e0d9fd8f-99fe-4306-a234-f18c98529dab"],
] as const;

export type ReleaseStatus = (typeof RELEASE_STATUS_SOURCE)[number][0];

export interface ReleaseStatusDefinition {
  readonly name: ReleaseStatus;
  readonly label: string;
  readonly sourceUuid: string;
  readonly ordinal: number;
}

export const RELEASE_STATUSES: readonly ReleaseStatusDefinition[] = Object.freeze(
  RELEASE_STATUS_SOURCE.map(([name, label, sourceUuid], ordinal) =>
    Object.freeze({ name, label, sourceUuid, ordinal }),
  ),
);

export const RELEASE_STATUS_NAMES: readonly ReleaseStatus[] = Object.freeze(
  RELEASE_STATUSES.map((definition) => definition.name),
);

export const RELEASE_STATUS_PLANNED: ReleaseStatus = "Планируется";
export const RELEASE_STATUS_ANALYTICS: ReleaseStatus = "Аналитика";
export const RELEASE_STATUS_IN_WORK: ReleaseStatus = "ВРаботе";
export const RELEASE_STATUS_INTEGRATION_TESTING: ReleaseStatus =
  "ВИнтегральномТестировании";
export const RELEASE_STATUS_PRODUCTION: ReleaseStatus = "НаРабочей";

const RELEASE_STATUS_BY_NAME: ReadonlyMap<string, ReleaseStatusDefinition> = new Map(
  RELEASE_STATUSES.map((definition) => [definition.name, definition] as const),
);

export function isReleaseStatus(value: unknown): value is ReleaseStatus {
  return typeof value === "string" && RELEASE_STATUS_BY_NAME.has(value);
}

export function requireReleaseStatus(
  value: unknown,
  field = "status",
): ReleaseStatus {
  if (!isReleaseStatus(value)) {
    failInvalid(
      field,
      `must be one of the canonical СтатусыРелизов values (${RELEASE_STATUS_NAMES.join(", ")}).`,
    );
  }
  return value;
}

/**
 * Task lifecycle statuses exempt from the release requirement. Mirrors Document.Задача
 * ObjectModule.bsl 284-297: a task is in placement while its status is Черновик,
 * ПостановкаЗадачи or Аннулирована. The names are mirrored strings; M-022 owns the task lifecycle.
 */
export const TASK_PLACEMENT_STATUSES = Object.freeze([
  "Черновик",
  "ПостановкаЗадачи",
  "Аннулирована",
] as const);

export type ReleasePlacementTaskStatus = (typeof TASK_PLACEMENT_STATUSES)[number];

const TASK_PLACEMENT_STATUS_SET: ReadonlySet<string> = new Set(
  TASK_PLACEMENT_STATUSES,
);

/** The only task type governed by the release requirement (Enum.ТипыЗадач.Разработка). */
export const RELEASE_GOVERNED_TASK_TYPE = "Разработка";

/* ------------------------------------------------------------------------------------------------
 * Lifecycle dates
 * ---------------------------------------------------------------------------------------------- */

export type ReleaseStatusDateKey =
  | "planned"
  | "analytics"
  | "inWork"
  | "integrationTesting"
  | "production";

export interface ReleaseStatusDates {
  readonly planned: UtcTimestamp | null;
  readonly analytics: UtcTimestamp | null;
  readonly inWork: UtcTimestamp | null;
  readonly integrationTesting: UtcTimestamp | null;
  readonly production: UtcTimestamp | null;
}

const STATUS_DATE_KEY_BY_STATUS: Readonly<
  Record<ReleaseStatus, ReleaseStatusDateKey>
> = Object.freeze({
  Планируется: "planned",
  Аналитика: "analytics",
  ВРаботе: "inWork",
  ВИнтегральномТестировании: "integrationTesting",
  НаРабочей: "production",
});

export function emptyReleaseStatusDates(): ReleaseStatusDates {
  return Object.freeze({
    planned: null,
    analytics: null,
    inWork: null,
    integrationTesting: null,
    production: null,
  });
}

/**
 * Dump form rule (ФормаДокумента/Ext/Form/Module.bsl 259-289): entering a status stamps its
 * transition date and clears every later-stage date; earlier dates are preserved.
 */
export function deriveReleaseStatusDates(
  previous: ReleaseStatusDates,
  status: ReleaseStatus,
  timestamp: UtcTimestamp,
): ReleaseStatusDates {
  const target = RELEASE_STATUS_BY_NAME.get(status);
  if (target === undefined) {
    failInvalid("status", "must be a canonical release status.");
  }
  const next: {
    -readonly [TKey in keyof ReleaseStatusDates]: ReleaseStatusDates[TKey];
  } = { ...previous };
  for (const definition of RELEASE_STATUSES) {
    const key = STATUS_DATE_KEY_BY_STATUS[definition.name];
    if (definition.ordinal === target.ordinal) {
      next[key] = timestamp;
    } else if (definition.ordinal > target.ordinal) {
      next[key] = null;
    }
  }
  return Object.freeze(next);
}

/* ------------------------------------------------------------------------------------------------
 * Aggregate, history, assignment and view types
 * ---------------------------------------------------------------------------------------------- */

export interface Release {
  readonly id: string;
  readonly tenantId: string;
  readonly clientId: string;
  readonly systemId: string;
  readonly databaseId: string | null;
  readonly releaseManagerEmployeeId: string;
  readonly name: string;
  readonly description: string;
  readonly status: ReleaseStatus;
  readonly statusDates: ReleaseStatusDates;
  readonly plannedDate: UtcTimestamp | null;
  readonly actualDate: UtcTimestamp | null;
  /** Проведен: derived production lifecycle state; never a freely writable input. */
  readonly posted: boolean;
  readonly postedAt: UtcTimestamp | null;
  readonly sourceCode: string;
  readonly sourceUuid: string | null;
  readonly version: bigint;
  readonly createdAt: UtcTimestamp;
  readonly createdBy: string;
  readonly updatedAt: UtcTimestamp;
  readonly updatedBy: string;
  readonly deletedAt: UtcTimestamp | null;
  readonly deletedBy: string | null;
}

export type ReleaseWriteOperation = "create" | "update" | "status" | "delete" | "upsert";

export interface ReleaseSnapshot {
  readonly id: string;
  readonly clientId: string;
  readonly systemId: string;
  readonly databaseId: string | null;
  readonly releaseManagerEmployeeId: string;
  readonly name: string;
  readonly description: string;
  readonly status: ReleaseStatus;
  readonly statusDates: ReleaseStatusDates;
  readonly plannedDate: UtcTimestamp | null;
  readonly actualDate: UtcTimestamp | null;
  readonly posted: boolean;
  readonly postedAt: UtcTimestamp | null;
  readonly sourceCode: string;
  readonly sourceUuid: string | null;
  readonly version: string;
  readonly deletedAt: UtcTimestamp | null;
}

export interface ReleaseHistoryEntry {
  readonly id: string;
  readonly tenantId: string;
  readonly releaseId: string;
  /** Release version after the write; exactly one immutable snapshot per write. */
  readonly revision: bigint;
  readonly operation: ReleaseWriteOperation;
  readonly before: ReleaseSnapshot | null;
  readonly after: ReleaseSnapshot;
  readonly actorId: string;
  readonly occurredAt: UtcTimestamp;
}

export type ReleaseBasisKind = "task" | "rfc";

export interface ReleaseAssignment {
  readonly id: string;
  readonly tenantId: string;
  readonly basisKind: ReleaseBasisKind;
  readonly basisId: string;
  readonly clientId: string;
  readonly systemId: string;
  readonly releaseId: string;
  readonly assignedAt: UtcTimestamp;
  readonly assignedBy: string;
  readonly version: bigint;
}

/**
 * Append-only periodic row mirroring РегистрСведений.ЗадачиВРелизах: period is the register period,
 * version is this module's monotonic per-basis history sequence (the register has no version field).
 * Rows are never collapsed into the current assignment.
 */
export interface ReleaseAssignmentHistoryEntry {
  readonly id: string;
  readonly tenantId: string;
  readonly basisKind: ReleaseBasisKind;
  readonly basisId: string;
  readonly clientId: string;
  readonly systemId: string;
  readonly releaseId: string;
  readonly period: UtcTimestamp;
  readonly version: bigint;
  readonly employeeId: string | null;
  /** ДокументРегистратор: the release document that caused the history write. */
  readonly registrarId: string | null;
  readonly actorId: string;
  readonly recordedAt: UtcTimestamp;
}

export interface ReleaseEligibility {
  readonly eligible: boolean;
  readonly requiresRelease: boolean;
  readonly hasRelease: boolean;
  readonly releasePolicy: boolean;
  readonly taskType: string;
  readonly taskStatus: string;
  readonly code:
    | "RELEASE_REQUIRED"
    | "RELEASE_ASSIGNED"
    | "RELEASE_NOT_REQUIRED"
    | "PLACEMENT_EXEMPT";
}

export interface ReleaseView {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly status: ReleaseStatus;
  readonly statusDates: ReleaseStatusDates;
  readonly plannedDate: UtcTimestamp | null;
  readonly actualDate: UtcTimestamp | null;
  readonly posted: boolean;
  readonly createdAt: UtcTimestamp;
  readonly redactedFields: readonly string[];
  readonly systemId?: string;
  readonly clientId?: string;
  readonly releaseManagerEmployeeId?: string;
  readonly databaseId?: string | null;
  readonly sourceCode?: string;
  readonly sourceUuid?: string | null;
  readonly version?: string;
  readonly updatedAt?: UtcTimestamp;
  readonly deletedAt?: UtcTimestamp;
  readonly isDeleted?: boolean;
}

export interface ReleaseAssignmentView {
  readonly basisKind: ReleaseBasisKind;
  readonly basisId: string;
  readonly releaseId: string;
  readonly systemId: string;
  readonly clientId: string;
  readonly assignedAt: UtcTimestamp;
  readonly version: string;
}

export interface ReleaseAssignmentMoveResult {
  readonly assignment: ReleaseAssignmentView | null;
  readonly history: ReleaseAssignmentHistoryEntry | null;
}

export interface ReleaseWriteResult {
  readonly release: ReleaseView;
  readonly history: ReleaseHistoryEntry | null;
}

export interface ReleaseStatusChangeResult extends ReleaseWriteResult {
  readonly posted: boolean;
}

export interface ReleaseUpsertResult {
  readonly release: ReleaseView;
  readonly created: boolean;
  readonly changed: boolean;
  readonly history: ReleaseHistoryEntry | null;
}

/* ------------------------------------------------------------------------------------------------
 * Commands
 * ---------------------------------------------------------------------------------------------- */

export interface CreateReleaseInput {
  readonly name: string;
  readonly description?: string | null;
  readonly clientId: string;
  readonly systemId: string;
  readonly databaseId?: string | null;
  readonly releaseManagerEmployeeId: string;
  readonly status?: ReleaseStatus | string;
  readonly plannedDate?: UtcTimestamp | Date | string | null;
  readonly actualDate?: UtcTimestamp | Date | string | null;
  readonly sourceCode?: string | null;
  readonly sourceUuid?: string | null;
}

export interface UpsertReleaseInput extends CreateReleaseInput {
  /** Idempotent source key; at least one of sourceCode/sourceUuid is required. */
  readonly sourceCode?: string | null;
  readonly sourceUuid?: string | null;
}export interface UpdateReleaseInput {
  readonly releaseId: string;
  readonly expectedVersion: bigint;
  readonly name?: string;
  readonly description?: string | null;
  readonly databaseId?: string | null;
  readonly releaseManagerEmployeeId?: string;
  readonly plannedDate?: UtcTimestamp | Date | string | null;
  readonly actualDate?: UtcTimestamp | Date | string | null;
}

export interface ChangeReleaseStatusInput {
  readonly releaseId: string;
  readonly expectedVersion: bigint;
  readonly status: ReleaseStatus | string;
}

export interface SoftDeleteReleaseInput {
  readonly releaseId: string;
  readonly expectedVersion: bigint;
}

export interface ListReleasesOptions {
  readonly systemId?: string;
  readonly clientId?: string;
  readonly includeDeleted?: boolean;
}

export interface AssignTaskToReleaseInput {
  readonly taskId: string;
  readonly releaseId: string;
}

export interface UnassignTaskInput {
  readonly taskId: string;
}

export interface AssignRfcToReleaseInput {
  readonly rfcId: string;
  readonly releaseId: string;
}

export interface UnassignRfcInput {
  readonly rfcId: string;
}

export interface ListReleaseChoicesInput {
  readonly systemId: string;
}

export interface EvaluateTaskReleaseInput {
  readonly taskId: string;
  /** Optional override; defaults to the current assignment from УправлениеРелизами. */
  readonly releaseId?: string | null;
  /** Optional proposed lifecycle values; default to the committed task projection. */
  readonly taskType?: string;
  readonly taskStatus?: string;
}

/* ------------------------------------------------------------------------------------------------
 * Repository and transaction ports
 * ---------------------------------------------------------------------------------------------- */

export interface ReleaseRepository {
  readonly findById: (id: string) => Promise<Release | null>;
  readonly findBySourceCode: (
    tenantId: string,
    sourceCode: string,
  ) => Promise<Release | null>;
  readonly findBySourceUuid: (
    tenantId: string,
    sourceUuid: string,
  ) => Promise<Release | null>;
  readonly listByTenant: (tenantId: string) => Promise<readonly Release[]>;
  /** Client-scoped read; the adapter resolves the owning tenant from its scope. */
  readonly listByClient: (clientId: string) => Promise<readonly Release[]>;
  readonly insert: (record: Release) => Promise<void>;
  readonly save: (record: Release, expectedVersion: bigint) => Promise<void>;
}

export interface ReleaseHistoryRepository {
  readonly listByRelease: (
    tenantId: string,
    releaseId: string,
  ) => Promise<readonly ReleaseHistoryEntry[]>;
  /** Append-only: implementations must reject updates and duplicate revisions. */
  readonly append: (entry: ReleaseHistoryEntry) => Promise<void>;
}

export interface ReleaseAssignmentRepository {
  readonly findCurrent: (
    tenantId: string,
    basisKind: ReleaseBasisKind,
    basisId: string,
  ) => Promise<ReleaseAssignment | null>;
  readonly listByRelease: (
    tenantId: string,
    releaseId: string,
  ) => Promise<readonly ReleaseAssignment[]>;
  readonly insert: (record: ReleaseAssignment) => Promise<void>;
  readonly save: (record: ReleaseAssignment, expectedVersion: bigint) => Promise<void>;
  readonly remove: (
    tenantId: string,
    basisKind: ReleaseBasisKind,
    basisId: string,
    expectedVersion: bigint,
  ) => Promise<void>;
}

export interface ReleaseAssignmentHistoryRepository {
  readonly listByBasis: (
    tenantId: string,
    basisKind: ReleaseBasisKind,
    basisId: string,
  ) => Promise<readonly ReleaseAssignmentHistoryEntry[]>;
  /** Append-only: implementations must reject updates and duplicate sequences. */
  readonly append: (entry: ReleaseAssignmentHistoryEntry) => Promise<void>;
}

export interface ReleaseRepositories {
  readonly releases: ReleaseRepository;
  readonly history: ReleaseHistoryRepository;
  readonly assignments: ReleaseAssignmentRepository;
  readonly assignmentHistory: ReleaseAssignmentHistoryRepository;
}

export interface ReleaseTransaction extends ReleaseRepositories {
  readonly id: string;
}

/** PostgreSQL-ready unit of work; services never hold a pool. */
export interface ReleaseTransactionManager {
  readonly run: <TResult>(
    operation: (transaction: ReleaseTransaction) => Promise<TResult>,
  ) => Promise<TResult>;
}

/* ------------------------------------------------------------------------------------------------
 * Opaque reference ports
 * ---------------------------------------------------------------------------------------------- */

/** Narrow read-only projection of the M-012 Catalog.Системы record. */
export interface ReleaseSystemReference {
  readonly systemId: string;
  readonly clientId: string;
  /** Системы.РелизнаяПолитика (xs:boolean). */
  readonly releasePolicy: boolean;
}

export interface ReleaseSystemPort {
  readonly get: (input: {
    readonly tenantId: string;
    readonly systemId: string;
  }) => Promise<ReleaseSystemReference | null>;
}

/** Narrow read-only projection of the M-022 task aggregate. */
export interface ReleaseTaskReference {
  readonly taskId: string;
  readonly clientId: string;
  readonly systemId: string | null;
  readonly projectId: string | null;
  /** Enum.ТипыЗадач value; kept opaque except for the mirrored Разработка rule. */
  readonly type: string;
  /** Enum.СтатусыЗадач value; kept opaque except for the mirrored placement list. */
  readonly status: string;
}

export interface ReleaseTaskPort {
  readonly get: (input: {
    readonly tenantId: string;
    readonly taskId: string;
  }) => Promise<ReleaseTaskReference | null>;
}

/** Narrow read-only projection of the M-021 RFC aggregate. */
export interface ReleaseRfcReference {
  readonly rfcId: string;
  readonly clientId: string;
  readonly systemId: string | null;
  readonly projectId: string | null;
}

export interface ReleaseRfcPort {
  readonly get: (input: {
    readonly tenantId: string;
    readonly rfcId: string;
  }) => Promise<ReleaseRfcReference | null>;
}

/** Narrow read-only projection of the M-020 project aggregate. */
export interface ReleaseProjectReference {
  readonly projectId: string;
  readonly clientId: string;
  readonly systemId: string;
}

export interface ReleaseProjectPort {
  readonly get: (input: {
    readonly tenantId: string;
    readonly projectId: string;
  }) => Promise<ReleaseProjectReference | null>;
}

export type ReleaseReferenceKind = "client" | "employee" | "database";

export interface ReleaseReferencePort {
  readonly exists: (input: {
    readonly tenantId: string;
    readonly kind: ReleaseReferenceKind;
    readonly id: string;
  }) => Promise<boolean>;
}

/* ------------------------------------------------------------------------------------------------
 * Log markers (never include payloads, names, descriptions, identifiers or personal data)
 * ---------------------------------------------------------------------------------------------- */

export const RELEASE_LOG_MARKERS = Object.freeze({
  requireRelease: "[ReleaseManagement][ReleasePolicyService][BLOCK_REQUIRE_RELEASE]",
  appendHistory: "[ReleaseManagement][ReleaseHistoryService][BLOCK_APPEND_HISTORY]",
  appendSnapshot: "[ReleaseManagement][ReleaseHistoryService][BLOCK_APPEND_SNAPSHOT]",
  createRelease: "[ReleaseManagement][ReleaseService][BLOCK_CREATE_RELEASE]",
  updateRelease: "[ReleaseManagement][ReleaseService][BLOCK_UPDATE_RELEASE]",
  changeStatus: "[ReleaseManagement][ReleaseService][BLOCK_CHANGE_STATUS]",
  softDelete: "[ReleaseManagement][ReleaseService][BLOCK_SOFT_DELETE]",
  upsertRelease: "[ReleaseManagement][ReleaseService][BLOCK_UPSERT_RELEASE]",
  readRelease: "[ReleaseManagement][ReleaseService][BLOCK_READ_RELEASE]",
  listReleases: "[ReleaseManagement][ReleaseService][BLOCK_LIST_RELEASES]",
  assignTask: "[ReleaseManagement][ReleaseAssignmentService][BLOCK_ASSIGN_TASK]",
  unassignTask: "[ReleaseManagement][ReleaseAssignmentService][BLOCK_UNASSIGN_TASK]",
  assignRfc: "[ReleaseManagement][ReleaseAssignmentService][BLOCK_ASSIGN_RFC]",
  unassignRfc: "[ReleaseManagement][ReleaseAssignmentService][BLOCK_UNASSIGN_RFC]",
  listChoices: "[ReleaseManagement][ReleaseAssignmentService][BLOCK_LIST_CHOICES]",
  releaseView: "[ReleaseManagement][ReleaseService][BLOCK_RELEASE_VIEW]",
  commit: "[ReleaseManagement][ReleaseUnitOfWork][BLOCK_COMMIT]",
  rollback: "[ReleaseManagement][ReleaseUnitOfWork][BLOCK_ROLLBACK]",
});

/* ------------------------------------------------------------------------------------------------
 * Input helpers
 * ---------------------------------------------------------------------------------------------- */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_ID_LENGTH = 128;
const MAX_NAME_LENGTH = 100;
const MAX_DESCRIPTION_LENGTH = 1_000_000;
const MAX_SOURCE_CODE_LENGTH = 9;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const SINGLE_LINE_PATTERN = /[\n\r]/;

/**
 * Commands/actors/options must be plain objects whose data lives exclusively in own properties, so
 * an inherited permissions array or release status cannot bypass validation.
 */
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
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined) {
      continue;
    }
    if (!("value" in descriptor)) {
      failInvalid(field, "must not contain accessor input fields.");
    }
    snapshot[key] = descriptor.value;
  }
  return Object.freeze(snapshot) as Record<string, unknown>;
}

function has(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function requireText(
  value: unknown,
  field: string,
  maxLength: number,
  options: { readonly multiline?: boolean; readonly allowEmpty?: boolean } = {},
): string {
  if (typeof value !== "string") {
    failInvalid(field, "must be a string.");
  }
  const trimmed = value.trim();
  if (options.allowEmpty !== true && trimmed.length === 0) {
    failInvalid(field, "must not be empty.");
  }
  if (trimmed !== value) {
    failInvalid(field, "must not contain surrounding whitespace.");
  }
  if (trimmed.length > maxLength) {
    failInvalid(field, `must be no longer than ${maxLength} characters.`);
  }
  if (CONTROL_CHARACTER_PATTERN.test(value)) {
    failInvalid(field, "must not contain control characters.");
  }
  if (options.multiline !== true && SINGLE_LINE_PATTERN.test(value)) {
    failInvalid(field, "must be a single line.");
  }
  return value;
}

function requireId(value: unknown, field: string): string {
  return requireText(value, field, MAX_ID_LENGTH);
}

function nullableId(value: unknown, field: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireId(value, field);
}

function requireUuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    failInvalid(field, "must be a canonical UUID.");
  }
  return value.toLowerCase();
}

function optionalUuid(value: unknown, field: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireUuid(value, field);
}

function requireExpectedVersion(value: unknown): bigint {
  if (typeof value !== "bigint" || value < 1n) {
    failInvalid("expectedVersion", "must be a positive bigint.");
  }
  return value;
}

function requireTimestamp(value: unknown, field: string): UtcTimestamp {
  try {
    return toUtcTimestamp(value);
  } catch {
    failInvalid(field, "must be a canonical UTC timestamp.");
  }
}

function optionalTimestamp(value: unknown, field: string): UtcTimestamp | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireTimestamp(value, field);
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    failInvalid(field, "must be a boolean.");
  }
  return value;
}

function requireSourceCode(value: unknown, field = "sourceCode"): string {
  const code = requireText(value, field, MAX_SOURCE_CODE_LENGTH);
  return code;
}

function optionalSourceCode(value: unknown, field = "sourceCode"): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireSourceCode(value, field);
}

function currentTimestamp(clock: Clock): UtcTimestamp {
  return toUtcTimestamp(clock.now());
}

function nextId(runtime: { readonly idGenerator: IdGenerator }): string {
  return requireId(runtime.idGenerator(), "id");
}

function resolveClock(clock: Clock | undefined): Clock {
  if (clock === undefined) {
    return Object.freeze({ now: () => new Date() });
  }
  if (
    clock === null ||
    typeof clock !== "object" ||
    typeof clock.now !== "function"
  ) {
    failInvalid("clock", "must provide a now() function.");
  }
  return clock;
}

function defaultIdGenerator(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  throw new ReleaseManagementError(
    "RELEASEMANAGEMENT_INVALID_INPUT",
    "idGenerator must be supplied when crypto.randomUUID is unavailable.",
    { field: "idGenerator" },
  );
}

function resolveIdGenerator(idGenerator: IdGenerator | undefined): IdGenerator {
  if (idGenerator === undefined) {
    return defaultIdGenerator;
  }
  if (typeof idGenerator !== "function") {
    failInvalid("idGenerator", "must be a function.");
  }
  return idGenerator;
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

async function runInTransaction<TResult>(
  runtime: { readonly transactions: ReleaseTransactionManager },
  operation: (transaction: ReleaseTransaction) => Promise<TResult>,
): Promise<TResult> {
  try {
    return await runtime.transactions.run(operation);
  } catch (error) {
    if (error instanceof ReleaseManagementError) {
      throw error;
    }
    throw new ReleaseManagementError(
      "RELEASEMANAGEMENT_TRANSACTION_FAILED",
      "The release transaction failed.",
      { cause: error },
    );
  }
}

/* ------------------------------------------------------------------------------------------------
 * Actor validation and authorization
 * ---------------------------------------------------------------------------------------------- */

function requireActor(value: unknown): ReleaseActor {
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
      !RELEASE_PERMISSION_SET.has(permission)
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
  actor: ReleaseActor,
  permission: ReleasePermission,
): boolean {
  if (actor.permissions.includes(permission)) {
    return true;
  }
  return actor.roles.some(
    (role) => ROLE_PERMISSIONS[role]?.includes(permission) === true,
  );
}

function requirePermission(
  actor: ReleaseActor,
  permission: ReleasePermission,
): void {
  if (!actorHasPermission(actor, permission)) {
    failPolicy(`The ${permission} permission is required.`, "permission", permission);
  }
}

function requireInternalActor(actor: ReleaseActor): string {
  if (actor.kind !== "internal") {
    failPolicy(
      "Release writes require an internal actor.",
      "actor.kind",
      "actor-kind",
    );
  }
  return actor.employerId;
}

function assertReleaseReadable(actor: ReleaseActor, release: Release): void {
  if (actor.kind === "internal") {
    if (release.tenantId !== actor.employerId) {
      failNotFound("release");
    }
    return;
  }
  if (release.clientId !== actor.employerId || release.deletedAt !== null) {
    failNotFound("release");
  }
}

function assertReleaseWritable(release: Release): void {
  if (release.deletedAt !== null) {
    failPolicy(
      "A soft-deleted release cannot be modified.",
      "releaseId",
      "release-deleted",
    );
  }
}

/* ------------------------------------------------------------------------------------------------
 * In-memory transaction adapter
 * ---------------------------------------------------------------------------------------------- */

interface ReleaseState {
  readonly releases: Map<string, Release>;
  readonly history: Map<string, ReleaseHistoryEntry[]>;
  readonly assignments: Map<string, ReleaseAssignment>;
  readonly assignmentHistory: Map<string, ReleaseAssignmentHistoryEntry[]>;
}

function emptyReleaseState(): ReleaseState {
  return {
    releases: new Map(),
    history: new Map(),
    assignments: new Map(),
    assignmentHistory: new Map(),
  };
}

function cloneReleaseState(state: ReleaseState): ReleaseState {
  return {
    releases: new Map(state.releases),
    history: new Map(
      [...state.history.entries()].map(([key, entries]) => [key, [...entries]]),
    ),
    assignments: new Map(state.assignments),
    assignmentHistory: new Map(
      [...state.assignmentHistory.entries()].map(([key, entries]) => [
        key,
        [...entries],
      ]),
    ),
  };
}

function releaseHistoryKey(tenantId: string, releaseId: string): string {
  return `${tenantId}\u0000${releaseId}`;
}

function assignmentKey(
  tenantId: string,
  basisKind: ReleaseBasisKind,
  basisId: string,
): string {
  return `${tenantId}\u0000${basisKind}\u0000${basisId}`;
}

function createReleaseRepositories(state: ReleaseState): ReleaseRepositories {
  const releases: ReleaseRepository = Object.freeze({
    findById: async (id: string): Promise<Release | null> =>
      state.releases.get(id) ?? null,
    findBySourceCode: async (
      tenantId: string,
      sourceCode: string,
    ): Promise<Release | null> => {
      for (const record of state.releases.values()) {
        if (record.tenantId === tenantId && record.sourceCode === sourceCode) {
          return record;
        }
      }
      return null;
    },
    findBySourceUuid: async (
      tenantId: string,
      sourceUuid: string,
    ): Promise<Release | null> => {
      for (const record of state.releases.values()) {
        if (record.tenantId === tenantId && record.sourceUuid === sourceUuid) {
          return record;
        }
      }
      return null;
    },
    listByTenant: async (tenantId: string): Promise<readonly Release[]> =>
      Object.freeze(
        [...state.releases.values()].filter(
          (record) => record.tenantId === tenantId,
        ),
      ),
    listByClient: async (clientId: string): Promise<readonly Release[]> =>
      Object.freeze(
        [...state.releases.values()].filter(
          (record) => record.clientId === clientId,
        ),
      ),
    insert: async (record: Release): Promise<void> => {
      if (state.releases.has(record.id)) {
        failDuplicateSource();
      }
      for (const existing of state.releases.values()) {
        if (
          existing.tenantId === record.tenantId &&
          existing.sourceCode === record.sourceCode
        ) {
          failDuplicateSource();
        }
        if (
          existing.tenantId === record.tenantId &&
          record.sourceUuid !== null &&
          existing.sourceUuid === record.sourceUuid
        ) {
          failDuplicateSource();
        }
      }
      state.releases.set(record.id, record);
    },
    save: async (record: Release, expectedVersion: bigint): Promise<void> => {
      const existing = state.releases.get(record.id);
      if (existing === undefined) {
        failNotFound("release");
      }
      if (existing.version !== expectedVersion) {
        failVersionConflict("release", expectedVersion, existing.version);
      }
      for (const other of state.releases.values()) {
        if (other.id === record.id || other.tenantId !== record.tenantId) {
          continue;
        }
        if (other.sourceCode === record.sourceCode) {
          failDuplicateSource();
        }
        if (
          record.sourceUuid !== null &&
          other.sourceUuid === record.sourceUuid
        ) {
          failDuplicateSource();
        }
      }
      state.releases.set(record.id, record);
    },
  });

  const history: ReleaseHistoryRepository = Object.freeze({
    listByRelease: async (
      tenantId: string,
      releaseId: string,
    ): Promise<readonly ReleaseHistoryEntry[]> =>
      Object.freeze([
        ...(state.history.get(releaseHistoryKey(tenantId, releaseId)) ?? []),
      ]),
    append: async (entry: ReleaseHistoryEntry): Promise<void> => {
      const key = releaseHistoryKey(entry.tenantId, entry.releaseId);
      const entries = state.history.get(key) ?? [];
      if (entries.some((existing) => existing.revision === entry.revision)) {
        failInvalid("history", "must not contain duplicate revisions.");
      }
      state.history.set(key, [...entries, entry]);
    },
  });

  const assignments: ReleaseAssignmentRepository = Object.freeze({
    findCurrent: async (
      tenantId: string,
      basisKind: ReleaseBasisKind,
      basisId: string,
    ): Promise<ReleaseAssignment | null> =>
      state.assignments.get(assignmentKey(tenantId, basisKind, basisId)) ?? null,
    listByRelease: async (
      tenantId: string,
      releaseId: string,
    ): Promise<readonly ReleaseAssignment[]> =>
      Object.freeze(
        [...state.assignments.values()].filter(
          (record) =>
            record.tenantId === tenantId && record.releaseId === releaseId,
        ),
      ),
    insert: async (record: ReleaseAssignment): Promise<void> => {
      const key = assignmentKey(record.tenantId, record.basisKind, record.basisId);
      if (state.assignments.has(key)) {
        failInvalid("assignment", "must be unique per basis.");
      }
      state.assignments.set(key, record);
    },
    save: async (
      record: ReleaseAssignment,
      expectedVersion: bigint,
    ): Promise<void> => {
      const key = assignmentKey(record.tenantId, record.basisKind, record.basisId);
      const existing = state.assignments.get(key);
      if (existing === undefined) {
        failNotFound("release assignment");
      }
      if (existing.version !== expectedVersion) {
        failVersionConflict(
          "release assignment",
          expectedVersion,
          existing.version,
        );
      }
      state.assignments.set(key, record);
    },
    remove: async (
      tenantId: string,
      basisKind: ReleaseBasisKind,
      basisId: string,
      expectedVersion: bigint,
    ): Promise<void> => {
      const key = assignmentKey(tenantId, basisKind, basisId);
      const existing = state.assignments.get(key);
      if (existing === undefined) {
        return;
      }
      if (existing.version !== expectedVersion) {
        failVersionConflict(
          "release assignment",
          expectedVersion,
          existing.version,
        );
      }
      state.assignments.delete(key);
    },
  });

  const assignmentHistory: ReleaseAssignmentHistoryRepository = Object.freeze({
    listByBasis: async (
      tenantId: string,
      basisKind: ReleaseBasisKind,
      basisId: string,
    ): Promise<readonly ReleaseAssignmentHistoryEntry[]> =>
      Object.freeze([
        ...(state.assignmentHistory.get(
          assignmentKey(tenantId, basisKind, basisId),
        ) ?? []),
      ]),
    append: async (entry: ReleaseAssignmentHistoryEntry): Promise<void> => {
      const key = assignmentKey(entry.tenantId, entry.basisKind, entry.basisId);
      const entries = state.assignmentHistory.get(key) ?? [];
      if (entries.some((existing) => existing.version === entry.version)) {
        failInvalid("assignmentHistory", "must not contain duplicate versions.");
      }
      state.assignmentHistory.set(key, [...entries, entry]);
    },
  });

  return Object.freeze({ releases, history, assignments, assignmentHistory });
}

export interface ReleaseStoreSnapshot {
  readonly releases: readonly Release[];
  readonly releaseHistory: readonly ReleaseHistoryEntry[];
  readonly assignments: readonly ReleaseAssignment[];
  readonly assignmentHistory: readonly ReleaseAssignmentHistoryEntry[];
}

export interface InMemoryReleaseStoreOptions {
  readonly logger?: DatabaseLogger;
}

// START_CONTRACT: createInMemoryReleaseStore
// INPUTS: Optional safe logger used for the commit/rollback markers only.
// OUTPUTS: Transaction manager with serialized write transactions, a snapshot() and isolated drafts.
// ERRORS: RELEASEMANAGEMENT_INVALID_INPUT for a nested run and typed errors raised by operations.
// END_CONTRACT: createInMemoryReleaseStore
export class InMemoryReleaseStore implements ReleaseTransactionManager {
  #state: ReleaseState = emptyReleaseState();
  #tail: Promise<void> = Promise.resolve();
  #depth = 0;
  #transactionCounter = 0;
  readonly #logger: DatabaseLogger;

  constructor(options: InMemoryReleaseStoreOptions = {}) {
    this.#logger = resolveLogger(
      options.logger ?? Object.freeze({ info: () => undefined }),
    );
  }

  run = async <TResult>(
    operation: (transaction: ReleaseTransaction) => Promise<TResult>,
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
    const draft = cloneReleaseState(this.#state);
    this.#transactionCounter += 1;
    this.#depth += 1;
    try {
      const result = await operation(
        Object.freeze({
          ...createReleaseRepositories(draft),
          id: `tx-${this.#transactionCounter}`,
        }),
      );
      this.#state = draft;
      logSafely(
        this.#logger,
        "info",
        `${RELEASE_LOG_MARKERS.commit} Transaction committed.`,
      );
      return result;
    } catch (error) {
      logSafely(
        this.#logger,
        "info",
        `${RELEASE_LOG_MARKERS.rollback} Transaction rolled back.`,
      );
      throw error;
    } finally {
      this.#depth -= 1;
      release?.();
    }
  };

  snapshot = (): ReleaseStoreSnapshot =>
    Object.freeze({
      releases: Object.freeze([...this.#state.releases.values()]),
      releaseHistory: Object.freeze(
        [...this.#state.history.values()].flatMap((entries) =>
          Object.freeze([...entries]),
        ),
      ),
      assignments: Object.freeze([...this.#state.assignments.values()]),
      assignmentHistory: Object.freeze(
        [...this.#state.assignmentHistory.values()].flatMap((entries) =>
          Object.freeze([...entries]),
        ),
      ),
    });
}

export function createInMemoryReleaseStore(
  options: InMemoryReleaseStoreOptions = {},
): InMemoryReleaseStore {
  return new InMemoryReleaseStore(options);
}

/* ------------------------------------------------------------------------------------------------
 * In-memory reference ports
 * ---------------------------------------------------------------------------------------------- */

function requireReferenceList<T>(
  values: readonly T[],
  field: string,
): readonly T[] {
  if (!Array.isArray(values)) {
    failInvalid(field, "must be an array.");
  }
  return Object.freeze([...values]);
}

function freezeSystemReference(
  record: ReleaseSystemReference,
): ReleaseSystemReference {
  return Object.freeze({
    systemId: requireId(record.systemId, "systemId"),
    clientId: requireId(record.clientId, "clientId"),
    releasePolicy: requireBoolean(record.releasePolicy, "releasePolicy"),
  });
}

export function createInMemoryReleaseSystemPort(
  records: readonly ReleaseSystemReference[],
): ReleaseSystemPort {
  const byId = new Map(
    requireReferenceList(records, "records").map((record) => {
      const frozen = freezeSystemReference(record);
      return [frozen.systemId, frozen] as const;
    }),
  );
  return Object.freeze({
    get: async (input: {
      readonly tenantId: string;
      readonly systemId: string;
    }): Promise<ReleaseSystemReference | null> =>
      byId.get(input.systemId) ?? null,
  });
}

function freezeTaskReference(record: ReleaseTaskReference): ReleaseTaskReference {
  return Object.freeze({
    taskId: requireId(record.taskId, "taskId"),
    clientId: requireId(record.clientId, "clientId"),
    systemId: nullableId(record.systemId, "systemId"),
    projectId: nullableId(record.projectId, "projectId"),
    type: requireText(record.type, "type", 64),
    status: requireText(record.status, "status", 64),
  });
}

export function createInMemoryReleaseTaskPort(
  records: readonly ReleaseTaskReference[],
): ReleaseTaskPort {
  const byId = new Map(
    requireReferenceList(records, "records").map((record) => {
      const frozen = freezeTaskReference(record);
      return [frozen.taskId, frozen] as const;
    }),
  );
  return Object.freeze({
    get: async (input: {
      readonly tenantId: string;
      readonly taskId: string;
    }): Promise<ReleaseTaskReference | null> => byId.get(input.taskId) ?? null,
  });
}

function freezeRfcReference(record: ReleaseRfcReference): ReleaseRfcReference {
  return Object.freeze({
    rfcId: requireId(record.rfcId, "rfcId"),
    clientId: requireId(record.clientId, "clientId"),
    systemId: nullableId(record.systemId, "systemId"),
    projectId: nullableId(record.projectId, "projectId"),
  });
}

export function createInMemoryReleaseRfcPort(
  records: readonly ReleaseRfcReference[],
): ReleaseRfcPort {
  const byId = new Map(
    requireReferenceList(records, "records").map((record) => {
      const frozen = freezeRfcReference(record);
      return [frozen.rfcId, frozen] as const;
    }),
  );
  return Object.freeze({
    get: async (input: {
      readonly tenantId: string;
      readonly rfcId: string;
    }): Promise<ReleaseRfcReference | null> => byId.get(input.rfcId) ?? null,
  });
}

function freezeProjectReference(
  record: ReleaseProjectReference,
): ReleaseProjectReference {
  return Object.freeze({
    projectId: requireId(record.projectId, "projectId"),
    clientId: requireId(record.clientId, "clientId"),
    systemId: requireId(record.systemId, "systemId"),
  });
}

export function createInMemoryReleaseProjectPort(
  records: readonly ReleaseProjectReference[],
): ReleaseProjectPort {
  const byId = new Map(
    requireReferenceList(records, "records").map((record) => {
      const frozen = freezeProjectReference(record);
      return [frozen.projectId, frozen] as const;
    }),
  );
  return Object.freeze({
    get: async (input: {
      readonly tenantId: string;
      readonly projectId: string;
    }): Promise<ReleaseProjectReference | null> =>
      byId.get(input.projectId) ?? null,
  });
}

export interface ReleaseReferenceSeed {
  readonly clients?: readonly string[];
  readonly employees?: readonly string[];
  readonly databases?: readonly string[];
}

export function createInMemoryReleaseReferencePort(
  seed: ReleaseReferenceSeed = {},
): ReleaseReferencePort {
  const byKind: Readonly<Record<ReleaseReferenceKind, ReadonlySet<string>>> =
    Object.freeze({
      client: new Set(seed.clients ?? []),
      employee: new Set(seed.employees ?? []),
      database: new Set(seed.databases ?? []),
    });
  return Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly kind: ReleaseReferenceKind;
      readonly id: string;
    }): Promise<boolean> => byKind[input.kind].has(input.id),
  });
}

export function createSequentialReleaseIdGenerator(prefix = "rel"): IdGenerator {
  let counter = 0;
  return (): string => {
    counter += 1;
    return `${prefix}-${String(counter).padStart(6, "0")}`;
  };
}

/* ------------------------------------------------------------------------------------------------
 * Runtime and projections
 * ---------------------------------------------------------------------------------------------- */

interface ReleaseRuntime {
  readonly transactions: ReleaseTransactionManager;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly idGenerator: IdGenerator;
  readonly systems: ReleaseSystemPort;
  readonly tasks: ReleaseTaskPort;
  readonly rfcs: ReleaseRfcPort;
  readonly projects: ReleaseProjectPort;
  readonly references: ReleaseReferencePort;
}

interface NormalizedReleaseContent {
  readonly name: string;
  readonly description: string;
  readonly clientId: string;
  readonly systemId: string;
  readonly databaseId: string | null;
  readonly releaseManagerEmployeeId: string;
  readonly status: ReleaseStatus;
  readonly plannedDate: UtcTimestamp | null;
  readonly actualDate: UtcTimestamp | null;
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
}

function releaseSnapshotOf(release: Release): ReleaseSnapshot {
  return Object.freeze({
    id: release.id,
    clientId: release.clientId,
    systemId: release.systemId,
    databaseId: release.databaseId,
    releaseManagerEmployeeId: release.releaseManagerEmployeeId,
    name: release.name,
    description: release.description,
    status: release.status,
    statusDates: release.statusDates,
    plannedDate: release.plannedDate,
    actualDate: release.actualDate,
    posted: release.posted,
    postedAt: release.postedAt,
    sourceCode: release.sourceCode,
    sourceUuid: release.sourceUuid,
    version: release.version.toString(),
    deletedAt: release.deletedAt,
  });
}

// START_CONTRACT: buildReleaseView
// INPUTS: Authorized actor and a committed release.
// OUTPUTS: API projection; clients receive only their own counterparty release with internal
//          manager, database, source-key, version and audit fields removed and listed in
//          redactedFields.
// ERRORS: None; authorization and visibility happened before projection.
// END_CONTRACT: buildReleaseView
// START_BLOCK_RELEASE_VIEW
export function buildReleaseView(actor: ReleaseActor, release: Release): ReleaseView {
  const base = {
    id: release.id,
    name: release.name,
    description: release.description,
    status: release.status,
    statusDates: release.statusDates,
    plannedDate: release.plannedDate,
    actualDate: release.actualDate,
    posted: release.posted,
    systemId: release.systemId,
    createdAt: release.createdAt,
  } as const;
  if (actor.kind === "client") {
    return Object.freeze({
      ...base,
      redactedFields: Object.freeze([
        "clientId",
        "releaseManagerEmployeeId",
        "databaseId",
        "sourceCode",
        "sourceUuid",
        "version",
        "updatedAt",
        "deletedAt",
        "isDeleted",
      ]),
    });
  }
  return Object.freeze({
    ...base,
    redactedFields: Object.freeze([]),
    clientId: release.clientId,
    releaseManagerEmployeeId: release.releaseManagerEmployeeId,
    databaseId: release.databaseId,
    sourceCode: release.sourceCode,
    sourceUuid: release.sourceUuid,
    version: release.version.toString(),
    updatedAt: release.updatedAt,
    ...(release.deletedAt === null
      ? { isDeleted: false }
      : { isDeleted: true, deletedAt: release.deletedAt }),
  });
}
// END_BLOCK_RELEASE_VIEW

/* ------------------------------------------------------------------------------------------------
 * Pure release-policy rule
 * ---------------------------------------------------------------------------------------------- */

// START_CONTRACT: deriveTaskReleaseEligibility
// INPUTS: Opaque task type/status, the owning system's release-policy flag and the effective release.
// OUTPUTS: Typed eligibility; a development task on a release-policy system outside the placement
//          statuses requires a release.
// ERRORS: None; malformed values are handled by the calling service.
// INVARIANTS: Task lifecycle logic stays in M-022; this module only mirrors the placement exemption
//             (Черновик/ПостановкаЗадачи/Аннулирована) and the Разработка type.
// END_CONTRACT: deriveTaskReleaseEligibility
export function deriveTaskReleaseEligibility(input: {
  readonly taskType: string;
  readonly taskStatus: string;
  readonly releasePolicy: boolean;
  readonly releaseId: string | null;
}): ReleaseEligibility {
  const governed =
    input.taskType === RELEASE_GOVERNED_TASK_TYPE && input.releasePolicy;
  const placement = TASK_PLACEMENT_STATUS_SET.has(input.taskStatus);
  const requiresRelease = governed && !placement;
  const hasRelease = input.releaseId !== null;
  const code: ReleaseEligibility["code"] = requiresRelease
    ? hasRelease
      ? "RELEASE_ASSIGNED"
      : "RELEASE_REQUIRED"
    : governed && placement
      ? "PLACEMENT_EXEMPT"
      : "RELEASE_NOT_REQUIRED";
  return Object.freeze({
    eligible: !requiresRelease || hasRelease,
    requiresRelease,
    hasRelease,
    releasePolicy: input.releasePolicy,
    taskType: input.taskType,
    taskStatus: input.taskStatus,
    code,
  });
}

async function releasePolicyForSystem(
  runtime: ReleaseRuntime,
  tenantId: string,
  systemId: string | null,
): Promise<boolean> {
  if (systemId === null) {
    return false;
  }
  const system = await runtime.systems.get({ tenantId, systemId });
  return system?.releasePolicy ?? false;
}

// START_BLOCK_REQUIRE_RELEASE
async function evaluateTaskEligibility(
  runtime: ReleaseRuntime,
  tenantId: string,
  task: ReleaseTaskReference,
  systemId: string | null,
  releaseId: string | null,
): Promise<ReleaseEligibility> {
  const releasePolicy = await releasePolicyForSystem(runtime, tenantId, systemId);
  const eligibility = deriveTaskReleaseEligibility({
    taskType: task.type,
    taskStatus: task.status,
    releasePolicy,
    releaseId,
  });
  logSafely(
    runtime.logger,
    "info",
    `${RELEASE_LOG_MARKERS.requireRelease} Release requirement evaluated.`,
  );
  return eligibility;
}
// END_BLOCK_REQUIRE_RELEASE

/* ------------------------------------------------------------------------------------------------
 * Input normalization and reference checks
 * ---------------------------------------------------------------------------------------------- */

function readCreateContent(
  record: Record<string, unknown>,
): NormalizedReleaseContent {
  const rawDescription = record["description"];
  const description =
    rawDescription === undefined || rawDescription === null
      ? ""
      : requireText(rawDescription, "description", MAX_DESCRIPTION_LENGTH, {
          multiline: true,
          allowEmpty: true,
        });
  const rawStatus = record["status"];
  const status =
    rawStatus === undefined
      ? RELEASE_STATUS_PLANNED
      : requireReleaseStatus(rawStatus);
  return Object.freeze({
    name: requireText(record["name"], "name", MAX_NAME_LENGTH),
    description,
    clientId: requireId(record["clientId"], "clientId"),
    systemId: requireId(record["systemId"], "systemId"),
    databaseId: nullableId(record["databaseId"], "databaseId"),
    releaseManagerEmployeeId: requireId(
      record["releaseManagerEmployeeId"],
      "releaseManagerEmployeeId",
    ),
    status,
    plannedDate: optionalTimestamp(record["plannedDate"], "plannedDate"),
    actualDate: optionalTimestamp(record["actualDate"], "actualDate"),
    sourceCode: optionalSourceCode(record["sourceCode"]),
    sourceUuid: optionalUuid(record["sourceUuid"], "sourceUuid"),
  });
}

function validateProductionState(
  status: ReleaseStatus,
  actualDate: UtcTimestamp | null,
): void {
  if (status === RELEASE_STATUS_PRODUCTION && actualDate === null) {
    failInvalid(
      "actualDate",
      "is required when the release status is НаРабочей.",
    );
  }
}

async function assertReleaseReferences(
  runtime: ReleaseRuntime,
  tenantId: string,
  content: {
    readonly clientId: string;
    readonly systemId: string;
    readonly databaseId: string | null;
    readonly releaseManagerEmployeeId: string;
  },
): Promise<void> {
  const system = await runtime.systems.get({
    tenantId,
    systemId: content.systemId,
  });
  if (system === null) {
    failUnknownReference("systemId", "system");
  }
  if (system.clientId !== content.clientId) {
    failPolicy(
      "The release client must own the selected system.",
      "clientId",
      "ownership",
    );
  }
  const clientExists = await runtime.references.exists({
    tenantId,
    kind: "client",
    id: content.clientId,
  });
  if (!clientExists) {
    failUnknownReference("clientId", "counterparty");
  }
  const managerExists = await runtime.references.exists({
    tenantId,
    kind: "employee",
    id: content.releaseManagerEmployeeId,
  });
  if (!managerExists) {
    failUnknownReference("releaseManagerEmployeeId", "employee");
  }
  if (content.databaseId !== null) {
    const databaseExists = await runtime.references.exists({
      tenantId,
      kind: "database",
      id: content.databaseId,
    });
    if (!databaseExists) {
      failUnknownReference("databaseId", "database");
    }
  }
}

function deriveSourceCode(id: string): string {
  const normalized = id.replace(/[^0-9A-Za-z]/g, "").toUpperCase().slice(0, MAX_SOURCE_CODE_LENGTH);
  return normalized.length === 0 ? "REL" : normalized;
}

function releaseContentEquals(left: Release, right: Release): boolean {
  return (
    left.clientId === right.clientId &&
    left.systemId === right.systemId &&
    left.databaseId === right.databaseId &&
    left.releaseManagerEmployeeId === right.releaseManagerEmployeeId &&
    left.name === right.name &&
    left.description === right.description &&
    left.status === right.status &&
    left.statusDates.planned === right.statusDates.planned &&
    left.statusDates.analytics === right.statusDates.analytics &&
    left.statusDates.inWork === right.statusDates.inWork &&
    left.statusDates.integrationTesting ===
      right.statusDates.integrationTesting &&
    left.statusDates.production === right.statusDates.production &&
    left.plannedDate === right.plannedDate &&
    left.actualDate === right.actualDate &&
    left.posted === right.posted &&
    left.postedAt === right.postedAt &&
    left.sourceCode === right.sourceCode &&
    left.sourceUuid === right.sourceUuid
  );
}

/* ------------------------------------------------------------------------------------------------
 * History append helpers
 * ---------------------------------------------------------------------------------------------- */

// START_BLOCK_APPEND_SNAPSHOT
async function appendReleaseHistory(
  transaction: ReleaseTransaction,
  runtime: ReleaseRuntime,
  release: Release,
  before: ReleaseSnapshot | null,
  operation: ReleaseWriteOperation,
  actorId: string,
  occurredAt: UtcTimestamp,
): Promise<ReleaseHistoryEntry> {
  const entry: ReleaseHistoryEntry = Object.freeze({
    id: nextId(runtime),
    tenantId: release.tenantId,
    releaseId: release.id,
    revision: release.version,
    operation,
    before,
    after: releaseSnapshotOf(release),
    actorId,
    occurredAt,
  });
  await transaction.history.append(entry);
  logSafely(
    runtime.logger,
    "info",
    `${RELEASE_LOG_MARKERS.appendSnapshot} Release snapshot appended.`,
  );
  return entry;
}
// END_BLOCK_APPEND_SNAPSHOT

// START_BLOCK_APPEND_HISTORY
async function appendAssignmentHistory(
  transaction: ReleaseTransaction,
  runtime: ReleaseRuntime,
  input: {
    readonly tenantId: string;
    readonly basisKind: ReleaseBasisKind;
    readonly basisId: string;
    readonly clientId: string;
    readonly systemId: string;
    readonly releaseId: string;
    readonly actor: ReleaseActor;
    readonly occurredAt: UtcTimestamp;
  },
): Promise<ReleaseAssignmentHistoryEntry> {
  const prior = await transaction.assignmentHistory.listByBasis(
    input.tenantId,
    input.basisKind,
    input.basisId,
  );
  const last = prior[prior.length - 1];
  const version = last === undefined ? 1n : last.version + 1n;
  const entry: ReleaseAssignmentHistoryEntry = Object.freeze({
    id: nextId(runtime),
    tenantId: input.tenantId,
    basisKind: input.basisKind,
    basisId: input.basisId,
    clientId: input.clientId,
    systemId: input.systemId,
    releaseId: input.releaseId,
    period: input.occurredAt,
    version,
    employeeId: input.actor.employeeId ?? null,
    registrarId: input.releaseId,
    actorId: input.actor.id,
    recordedAt: input.occurredAt,
  });
  await transaction.assignmentHistory.append(entry);
  logSafely(
    runtime.logger,
    "info",
    `${RELEASE_LOG_MARKERS.appendHistory} Release assignment history appended.`,
  );
  return entry;
}
// END_BLOCK_APPEND_HISTORY

/* ------------------------------------------------------------------------------------------------
 * Basis resolution and assignment guards
 * ---------------------------------------------------------------------------------------------- */

interface TaskBasis {
  readonly task: ReleaseTaskReference;
  readonly systemId: string | null;
}

async function resolveTaskBasis(
  runtime: ReleaseRuntime,
  tenantId: string,
  taskId: string,
): Promise<TaskBasis> {
  const task = await runtime.tasks.get({ tenantId, taskId });
  if (task === null) {
    failUnknownReference("taskId", "task");
  }
  let systemId = task.systemId;
  if (systemId === null && task.projectId !== null) {
    const project = await runtime.projects.get({
      tenantId,
      projectId: task.projectId,
    });
    if (project !== null && project.clientId === task.clientId) {
      systemId = project.systemId;
    }
  }
  return Object.freeze({ task, systemId });
}

interface RfcBasis {
  readonly rfc: ReleaseRfcReference;
  readonly systemId: string | null;
}

async function resolveRfcBasis(
  runtime: ReleaseRuntime,
  tenantId: string,
  rfcId: string,
): Promise<RfcBasis> {
  const rfc = await runtime.rfcs.get({ tenantId, rfcId });
  if (rfc === null) {
    failUnknownReference("rfcId", "rfc");
  }
  let systemId = rfc.systemId;
  if (systemId === null && rfc.projectId !== null) {
    const project = await runtime.projects.get({
      tenantId,
      projectId: rfc.projectId,
    });
    if (project !== null && project.clientId === rfc.clientId) {
      systemId = project.systemId;
    }
  }
  return Object.freeze({ rfc, systemId });
}

function assertReleaseAssignable(release: Release): void {
  if (release.deletedAt !== null) {
    failReleaseNotAssignable("deleted");
  }
  if (release.posted) {
    failReleaseNotAssignable("posted");
  }
  if (release.status === RELEASE_STATUS_PRODUCTION) {
    failReleaseNotAssignable("production");
  }
}

function assertBasisMatchesRelease(
  clientId: string,
  systemId: string | null,
  release: Release,
): void {
  if (clientId !== release.clientId) {
    failPolicy(
      "The basis and the release must belong to the same client.",
      "releaseId",
      "client",
    );
  }
  if (systemId !== null && systemId !== release.systemId) {
    failPolicy(
      "The basis and the release must belong to the same system.",
      "releaseId",
      "system",
    );
  }
}

function assignmentView(assignment: ReleaseAssignment): ReleaseAssignmentView {
  return Object.freeze({
    basisKind: assignment.basisKind,
    basisId: assignment.basisId,
    releaseId: assignment.releaseId,
    systemId: assignment.systemId,
    clientId: assignment.clientId,
    assignedAt: assignment.assignedAt,
    version: assignment.version.toString(),
  });
}

/* ------------------------------------------------------------------------------------------------
 * Release aggregate service
 * ---------------------------------------------------------------------------------------------- */

export interface ReleaseService {
  readonly create: (
    actor: ReleaseActor,
    input: CreateReleaseInput,
  ) => Promise<ReleaseWriteResult>;
  readonly update: (
    actor: ReleaseActor,
    input: UpdateReleaseInput,
  ) => Promise<ReleaseWriteResult>;
  readonly changeStatus: (
    actor: ReleaseActor,
    input: ChangeReleaseStatusInput,
  ) => Promise<ReleaseStatusChangeResult>;
  readonly softDelete: (
    actor: ReleaseActor,
    input: SoftDeleteReleaseInput,
  ) => Promise<ReleaseWriteResult>;
  readonly upsert: (
    actor: ReleaseActor,
    input: UpsertReleaseInput,
  ) => Promise<ReleaseUpsertResult>;
  readonly get: (
    actor: ReleaseActor,
    releaseId: string,
  ) => Promise<ReleaseView>;
  readonly list: (
    actor: ReleaseActor,
    options?: ListReleasesOptions,
  ) => Promise<readonly ReleaseView[]>;
}

async function loadRelease(
  transaction: ReleaseTransaction,
  releaseId: string,
): Promise<Release> {
  const release = await transaction.releases.findById(releaseId);
  if (release === null) {
    failNotFound("release");
  }
  return release;
}

function createReleaseService(runtime: ReleaseRuntime): ReleaseService {
  const insertRelease = async (
    transaction: ReleaseTransaction,
    tenantId: string,
    actor: ReleaseActor,
    content: NormalizedReleaseContent,
    now: UtcTimestamp,
    operation: "create" | "upsert",
  ): Promise<ReleaseWriteResult> => {
    await assertReleaseReferences(runtime, tenantId, content);
    validateProductionState(content.status, content.actualDate);
    if (content.sourceCode !== null) {
      const duplicate = await transaction.releases.findBySourceCode(
        tenantId,
        content.sourceCode,
      );
      if (duplicate !== null) {
        failDuplicateSource();
      }
    }
    if (content.sourceUuid !== null) {
      const duplicate = await transaction.releases.findBySourceUuid(
        tenantId,
        content.sourceUuid,
      );
      if (duplicate !== null) {
        failDuplicateSource();
      }
    }
    const id = nextId(runtime);
    const sourceCode = content.sourceCode ?? deriveSourceCode(id);
    if (content.sourceCode === null) {
      const duplicate = await transaction.releases.findBySourceCode(
        tenantId,
        sourceCode,
      );
      if (duplicate !== null) {
        failDuplicateSource();
      }
    }
    const posted = content.status === RELEASE_STATUS_PRODUCTION;
    const release: Release = Object.freeze({
      id,
      tenantId,
      clientId: content.clientId,
      systemId: content.systemId,
      databaseId: content.databaseId,
      releaseManagerEmployeeId: content.releaseManagerEmployeeId,
      name: content.name,
      description: content.description,
      status: content.status,
      statusDates: deriveReleaseStatusDates(
        emptyReleaseStatusDates(),
        content.status,
        now,
      ),
      plannedDate: content.plannedDate,
      actualDate: content.actualDate,
      posted,
      postedAt: posted ? now : null,
      sourceCode,
      sourceUuid: content.sourceUuid,
      version: 1n,
      createdAt: now,
      createdBy: actor.id,
      updatedAt: now,
      updatedBy: actor.id,
      deletedAt: null,
      deletedBy: null,
    });
    await transaction.releases.insert(release);
    const entry = await appendReleaseHistory(
      transaction,
      runtime,
      release,
      null,
      operation,
      actor.id,
      now,
    );
    return Object.freeze({
      release: buildReleaseView(actor, release),
      history: entry,
    });
  };

  const create = async (
    actor: ReleaseActor,
    input: CreateReleaseInput,
  ): Promise<ReleaseWriteResult> => {
    const exactActor = requireActor(actor);
    requirePermission(exactActor, RELEASE_PERMISSION_POLICY.write);
    const tenantId = requireInternalActor(exactActor);
    const record = requirementRecord(input, "input");
    const content = readCreateContent(record);
    const now = currentTimestamp(runtime.clock);
    const result = await runInTransaction(runtime, async (transaction) =>
      insertRelease(transaction, tenantId, exactActor, content, now, "create"),
    );
    logSafely(
      runtime.logger,
      "info",
      `${RELEASE_LOG_MARKERS.createRelease} Release created.`,
    );
    return result;
  };

  const update = async (
    actor: ReleaseActor,
    input: UpdateReleaseInput,
  ): Promise<ReleaseWriteResult> => {
    const exactActor = requireActor(actor);
    requirePermission(exactActor, RELEASE_PERMISSION_POLICY.write);
    const tenantId = requireInternalActor(exactActor);
    const record = requirementRecord(input, "input");
    const releaseId = requireId(record["releaseId"], "releaseId");
    const expectedVersion = requireExpectedVersion(record["expectedVersion"]);
    return runInTransaction(runtime, async (transaction) => {
      const existing = await loadRelease(transaction, releaseId);
      assertReleaseReadable(exactActor, existing);
      assertReleaseWritable(existing);
      if (existing.version !== expectedVersion) {
        failVersionConflict("release", expectedVersion, existing.version);
      }
      const name = has(record, "name")
        ? requireText(record["name"], "name", MAX_NAME_LENGTH)
        : existing.name;
      const description = has(record, "description")
        ? record["description"] === null
          ? ""
          : requireText(
              record["description"],
              "description",
              MAX_DESCRIPTION_LENGTH,
              { multiline: true, allowEmpty: true },
            )
        : existing.description;
      const databaseId = has(record, "databaseId")
        ? nullableId(record["databaseId"], "databaseId")
        : existing.databaseId;
      const releaseManagerEmployeeId = has(
        record,
        "releaseManagerEmployeeId",
      )
        ? requireId(
            record["releaseManagerEmployeeId"],
            "releaseManagerEmployeeId",
          )
        : existing.releaseManagerEmployeeId;
      const plannedDate = has(record, "plannedDate")
        ? optionalTimestamp(record["plannedDate"], "plannedDate")
        : existing.plannedDate;
      const actualDate = has(record, "actualDate")
        ? optionalTimestamp(record["actualDate"], "actualDate")
        : existing.actualDate;
      await assertReleaseReferences(runtime, tenantId, {
        clientId: existing.clientId,
        systemId: existing.systemId,
        databaseId,
        releaseManagerEmployeeId,
      });
      validateProductionState(existing.status, actualDate);
      const now = currentTimestamp(runtime.clock);
      const updated: Release = Object.freeze({
        ...existing,
        name,
        description,
        databaseId,
        releaseManagerEmployeeId,
        plannedDate,
        actualDate,
        version: existing.version + 1n,
        updatedAt: now,
        updatedBy: exactActor.id,
      });
      await transaction.releases.save(updated, existing.version);
      const entry = await appendReleaseHistory(
        transaction,
        runtime,
        updated,
        releaseSnapshotOf(existing),
        "update",
        exactActor.id,
        now,
      );
      return Object.freeze({
        release: buildReleaseView(exactActor, updated),
        history: entry,
      });
    });
  };

  const changeStatus = async (
    actor: ReleaseActor,
    input: ChangeReleaseStatusInput,
  ): Promise<ReleaseStatusChangeResult> => {
    const exactActor = requireActor(actor);
    requirePermission(exactActor, RELEASE_PERMISSION_POLICY.write);
    requireInternalActor(exactActor);
    const record = requirementRecord(input, "input");
    const releaseId = requireId(record["releaseId"], "releaseId");
    const expectedVersion = requireExpectedVersion(record["expectedVersion"]);
    const status = requireReleaseStatus(record["status"]);
    return runInTransaction(runtime, async (transaction) => {
      const existing = await loadRelease(transaction, releaseId);
      assertReleaseReadable(exactActor, existing);
      assertReleaseWritable(existing);
      if (existing.version !== expectedVersion) {
        failVersionConflict("release", expectedVersion, existing.version);
      }
      validateProductionState(status, existing.actualDate);
      const now = currentTimestamp(runtime.clock);
      const posted = existing.posted || status === RELEASE_STATUS_PRODUCTION;
      const updated: Release = Object.freeze({
        ...existing,
        status,
        statusDates: deriveReleaseStatusDates(existing.statusDates, status, now),
        posted,
        postedAt: posted ? (existing.postedAt ?? now) : existing.postedAt,
        version: existing.version + 1n,
        updatedAt: now,
        updatedBy: exactActor.id,
      });
      await transaction.releases.save(updated, existing.version);
      const entry = await appendReleaseHistory(
        transaction,
        runtime,
        updated,
        releaseSnapshotOf(existing),
        "status",
        exactActor.id,
        now,
      );
      logSafely(
        runtime.logger,
        "info",
        `${RELEASE_LOG_MARKERS.changeStatus} Release status changed.`,
      );
      return Object.freeze({
        release: buildReleaseView(exactActor, updated),
        history: entry,
        posted: updated.posted,
      });
    });
  };

  const softDelete = async (
    actor: ReleaseActor,
    input: SoftDeleteReleaseInput,
  ): Promise<ReleaseWriteResult> => {
    const exactActor = requireActor(actor);
    requirePermission(exactActor, RELEASE_PERMISSION_POLICY.write);
    requireInternalActor(exactActor);
    const record = requirementRecord(input, "input");
    const releaseId = requireId(record["releaseId"], "releaseId");
    const expectedVersion = requireExpectedVersion(record["expectedVersion"]);
    return runInTransaction(runtime, async (transaction) => {
      const existing = await loadRelease(transaction, releaseId);
      assertReleaseReadable(exactActor, existing);
      if (existing.deletedAt !== null) {
        return Object.freeze({
          release: buildReleaseView(exactActor, existing),
          history: null,
        });
      }
      if (existing.version !== expectedVersion) {
        failVersionConflict("release", expectedVersion, existing.version);
      }
      const now = currentTimestamp(runtime.clock);
      const deleted: Release = Object.freeze({
        ...existing,
        deletedAt: now,
        deletedBy: exactActor.id,
        version: existing.version + 1n,
        updatedAt: now,
        updatedBy: exactActor.id,
      });
      await transaction.releases.save(deleted, existing.version);
      const entry = await appendReleaseHistory(
        transaction,
        runtime,
        deleted,
        releaseSnapshotOf(existing),
        "delete",
        exactActor.id,
        now,
      );
      logSafely(
        runtime.logger,
        "info",
        `${RELEASE_LOG_MARKERS.softDelete} Release soft-deleted.`,
      );
      return Object.freeze({
        release: buildReleaseView(exactActor, deleted),
        history: entry,
      });
    });
  };

  const upsert = async (
    actor: ReleaseActor,
    input: UpsertReleaseInput,
  ): Promise<ReleaseUpsertResult> => {
    const exactActor = requireActor(actor);
    requirePermission(exactActor, RELEASE_PERMISSION_POLICY.write);
    const tenantId = requireInternalActor(exactActor);
    const record = requirementRecord(input, "input");
    const sourceCode = optionalSourceCode(record["sourceCode"]);
    const sourceUuid = optionalUuid(record["sourceUuid"], "sourceUuid");
    if (sourceCode === null && sourceUuid === null) {
      failInvalid("source", "must provide sourceCode or sourceUuid.");
    }
    const content = readCreateContent(record);
    return runInTransaction(runtime, async (transaction) => {
      const byCode =
        sourceCode === null
          ? null
          : await transaction.releases.findBySourceCode(tenantId, sourceCode);
      const byUuid =
        sourceUuid === null
          ? null
          : await transaction.releases.findBySourceUuid(tenantId, sourceUuid);
      if (
        byCode !== null &&
        byUuid !== null &&
        byCode.id !== byUuid.id
      ) {
        failDuplicateSource();
      }
      const existing = byCode ?? byUuid;
      if (existing === null) {
        const created = await insertRelease(
          transaction,
          tenantId,
          exactActor,
          content,
          currentTimestamp(runtime.clock),
          "create",
        );
        logSafely(
          runtime.logger,
          "info",
          `${RELEASE_LOG_MARKERS.upsertRelease} Release upserted as a new record.`,
        );
        return Object.freeze({
          release: created.release,
          created: true,
          changed: true,
          history: created.history,
        });
      }
      assertReleaseReadable(exactActor, existing);
      const nextSourceCode = content.sourceCode ?? existing.sourceCode;
      if (nextSourceCode !== existing.sourceCode) {
        const duplicate = await transaction.releases.findBySourceCode(
          tenantId,
          nextSourceCode,
        );
        if (duplicate !== null && duplicate.id !== existing.id) {
          failDuplicateSource();
        }
      }
      const nextSourceUuid = content.sourceUuid ?? existing.sourceUuid;
      if (
        nextSourceUuid !== null &&
        nextSourceUuid !== existing.sourceUuid
      ) {
        const duplicate = await transaction.releases.findBySourceUuid(
          tenantId,
          nextSourceUuid,
        );
        if (duplicate !== null && duplicate.id !== existing.id) {
          failDuplicateSource();
        }
      }
      await assertReleaseReferences(runtime, tenantId, content);
      validateProductionState(content.status, content.actualDate);
      const now = currentTimestamp(runtime.clock);
      const statusDates =
        content.status === existing.status
          ? existing.statusDates
          : deriveReleaseStatusDates(existing.statusDates, content.status, now);
      const posted =
        existing.posted || content.status === RELEASE_STATUS_PRODUCTION;
      const updated: Release = Object.freeze({
        ...existing,
        clientId: content.clientId,
        systemId: content.systemId,
        databaseId: content.databaseId,
        releaseManagerEmployeeId: content.releaseManagerEmployeeId,
        name: content.name,
        description: content.description,
        status: content.status,
        statusDates,
        plannedDate: content.plannedDate,
        actualDate: content.actualDate,
        posted,
        postedAt: posted ? (existing.postedAt ?? now) : existing.postedAt,
        sourceCode: nextSourceCode,
        sourceUuid: nextSourceUuid,
        version: existing.version + 1n,
        updatedAt: now,
        updatedBy: exactActor.id,
      });
      if (releaseContentEquals(existing, updated)) {
        return Object.freeze({
          release: buildReleaseView(exactActor, existing),
          created: false,
          changed: false,
          history: null,
        });
      }
      await transaction.releases.save(updated, existing.version);
      const entry = await appendReleaseHistory(
        transaction,
        runtime,
        updated,
        releaseSnapshotOf(existing),
        "upsert",
        exactActor.id,
        now,
      );
      logSafely(
        runtime.logger,
        "info",
        `${RELEASE_LOG_MARKERS.upsertRelease} Release upserted.`,
      );
      return Object.freeze({
        release: buildReleaseView(exactActor, updated),
        created: false,
        changed: true,
        history: entry,
      });
    });
  };

  const get = async (
    actor: ReleaseActor,
    releaseId: string,
  ): Promise<ReleaseView> => {
    const exactActor = requireActor(actor);
    requirePermission(exactActor, RELEASE_PERMISSION_POLICY.read);
    const id = requireId(releaseId, "releaseId");
    return runInTransaction(runtime, async (transaction) => {
      const release = await loadRelease(transaction, id);
      assertReleaseReadable(exactActor, release);
      logSafely(
        runtime.logger,
        "info",
        `${RELEASE_LOG_MARKERS.readRelease} Release read.`,
      );
      return buildReleaseView(exactActor, release);
    });
  };

  const list = async (
    actor: ReleaseActor,
    options: ListReleasesOptions = {},
  ): Promise<readonly ReleaseView[]> => {
    const exactActor = requireActor(actor);
    requirePermission(exactActor, RELEASE_PERMISSION_POLICY.read);
    const record = requirementRecord(options, "options");
    const systemId = has(record, "systemId")
      ? requireId(record["systemId"], "systemId")
      : null;
    const clientIdFilter = has(record, "clientId")
      ? requireId(record["clientId"], "clientId")
      : null;
    const includeDeleted = has(record, "includeDeleted")
      ? requireBoolean(record["includeDeleted"], "includeDeleted")
      : false;
    return runInTransaction(runtime, async (transaction) => {
      const records =
        exactActor.kind === "internal"
          ? await transaction.releases.listByTenant(exactActor.employerId)
          : await transaction.releases.listByClient(exactActor.employerId);
      const visible = records.filter((release) => {
        if (systemId !== null && release.systemId !== systemId) {
          return false;
        }
        if (
          clientIdFilter !== null &&
          release.clientId !== clientIdFilter
        ) {
          return false;
        }
        if (release.deletedAt !== null && !(includeDeleted && exactActor.kind === "internal")) {
          return false;
        }
        return true;
      });
      const sorted = [...visible].sort((left, right) => {
        if (left.createdAt === right.createdAt) {
          return left.id < right.id ? 1 : -1;
        }
        return left.createdAt < right.createdAt ? 1 : -1;
      });
      logSafely(
        runtime.logger,
        "info",
        `${RELEASE_LOG_MARKERS.listReleases} Releases listed.`,
      );
      return Object.freeze(
        sorted.map((release) => buildReleaseView(exactActor, release)),
      );
    });
  };

  return Object.freeze({
    create,
    update,
    changeStatus,
    softDelete,
    upsert,
    get,
    list,
  });
}

/* ------------------------------------------------------------------------------------------------
 * Release policy service
 * ---------------------------------------------------------------------------------------------- */

export interface ReleasePolicyService {
  readonly hasReleasePolicy: (
    actor: ReleaseActor,
    systemId: string,
  ) => Promise<boolean>;
  readonly evaluateTask: (
    actor: ReleaseActor,
    input: EvaluateTaskReleaseInput,
  ) => Promise<ReleaseEligibility>;
}

function createReleasePolicyService(runtime: ReleaseRuntime): ReleasePolicyService {
  const hasReleasePolicy = async (
    actor: ReleaseActor,
    systemId: string,
  ): Promise<boolean> => {
    const exactActor = requireActor(actor);
    requirePermission(exactActor, RELEASE_PERMISSION_POLICY.read);
    const tenantId = requireInternalActor(exactActor);
    const id = requireId(systemId, "systemId");
    const system = await runtime.systems.get({ tenantId, systemId: id });
    return system?.releasePolicy ?? false;
  };

  const evaluateTask = async (
    actor: ReleaseActor,
    input: EvaluateTaskReleaseInput,
  ): Promise<ReleaseEligibility> => {
    const exactActor = requireActor(actor);
    requirePermission(exactActor, RELEASE_PERMISSION_POLICY.assignmentRead);
    const tenantId = requireInternalActor(exactActor);
    const record = requirementRecord(input, "input");
    const taskId = requireId(record["taskId"], "taskId");
    const override = has(record, "releaseId")
      ? nullableId(record["releaseId"], "releaseId")
      : undefined;
    const proposedType = has(record, "taskType")
      ? requireText(record["taskType"], "taskType", 64)
      : undefined;
    const proposedStatus = has(record, "taskStatus")
      ? requireText(record["taskStatus"], "taskStatus", 64)
      : undefined;
    return runInTransaction(runtime, async (transaction) => {
      const basis = await resolveTaskBasis(runtime, tenantId, taskId);
      let releaseId = override;
      if (releaseId === undefined) {
        const current = await transaction.assignments.findCurrent(
          tenantId,
          "task",
          taskId,
        );
        releaseId = current?.releaseId ?? null;
      }
      const effectiveTask: ReleaseTaskReference =
        proposedType === undefined && proposedStatus === undefined
          ? basis.task
          : Object.freeze({
              ...basis.task,
              type: proposedType ?? basis.task.type,
              status: proposedStatus ?? basis.task.status,
            });
      return evaluateTaskEligibility(
        runtime,
        tenantId,
        effectiveTask,
        basis.systemId,
        releaseId,
      );
    });
  };

  return Object.freeze({ hasReleasePolicy, evaluateTask });
}

/* ------------------------------------------------------------------------------------------------
 * Release history service
 * ---------------------------------------------------------------------------------------------- */

export interface ReleaseHistoryService {
  readonly listReleaseHistory: (
    actor: ReleaseActor,
    releaseId: string,
  ) => Promise<readonly ReleaseHistoryEntry[]>;
  readonly listAssignmentHistory: (
    actor: ReleaseActor,
    basisKind: ReleaseBasisKind,
    basisId: string,
  ) => Promise<readonly ReleaseAssignmentHistoryEntry[]>;
}

function createReleaseHistoryService(
  runtime: ReleaseRuntime,
): ReleaseHistoryService {
  const listReleaseHistory = async (
    actor: ReleaseActor,
    releaseId: string,
  ): Promise<readonly ReleaseHistoryEntry[]> => {
    const exactActor = requireActor(actor);
    requirePermission(exactActor, RELEASE_PERMISSION_POLICY.read);
    const tenantId = requireInternalActor(exactActor);
    const id = requireId(releaseId, "releaseId");
    return runInTransaction(runtime, async (transaction) => {
      const release = await loadRelease(transaction, id);
      assertReleaseReadable(exactActor, release);
      return transaction.history.listByRelease(tenantId, release.id);
    });
  };

  const listAssignmentHistory = async (
    actor: ReleaseActor,
    basisKind: ReleaseBasisKind,
    basisId: string,
  ): Promise<readonly ReleaseAssignmentHistoryEntry[]> => {
    const exactActor = requireActor(actor);
    requirePermission(exactActor, RELEASE_PERMISSION_POLICY.assignmentRead);
    const tenantId = requireInternalActor(exactActor);
    const kind = requireBasisKind(basisKind);
    const id = requireId(basisId, "basisId");
    return runInTransaction(runtime, async (transaction) => {
      if (kind === "task") {
        await resolveTaskBasis(runtime, tenantId, id);
      } else {
        await resolveRfcBasis(runtime, tenantId, id);
      }
      return transaction.assignmentHistory.listByBasis(tenantId, kind, id);
    });
  };

  return Object.freeze({ listReleaseHistory, listAssignmentHistory });
}

function requireBasisKind(value: unknown): ReleaseBasisKind {
  if (value !== "task" && value !== "rfc") {
    failInvalid("basisKind", "must be task or rfc.");
  }
  return value;
}

/* ------------------------------------------------------------------------------------------------
 * Release assignment service
 * ---------------------------------------------------------------------------------------------- */

export interface ReleaseAssignmentService {
  readonly assignTask: (
    actor: ReleaseActor,
    input: AssignTaskToReleaseInput,
  ) => Promise<ReleaseAssignmentMoveResult>;
  readonly unassignTask: (
    actor: ReleaseActor,
    input: UnassignTaskInput,
  ) => Promise<ReleaseAssignmentMoveResult>;
  readonly assignRfc: (
    actor: ReleaseActor,
    input: AssignRfcToReleaseInput,
  ) => Promise<ReleaseAssignmentMoveResult>;
  readonly unassignRfc: (
    actor: ReleaseActor,
    input: UnassignRfcInput,
  ) => Promise<ReleaseAssignmentMoveResult>;
  readonly getTaskAssignment: (
    actor: ReleaseActor,
    taskId: string,
  ) => Promise<ReleaseAssignmentView | null>;
  readonly getRfcAssignment: (
    actor: ReleaseActor,
    rfcId: string,
  ) => Promise<ReleaseAssignmentView | null>;
  readonly listByRelease: (
    actor: ReleaseActor,
    releaseId: string,
  ) => Promise<readonly ReleaseAssignmentView[]>;
  readonly listChoices: (
    actor: ReleaseActor,
    input: ListReleaseChoicesInput,
  ) => Promise<readonly ReleaseView[]>;
}

function createReleaseAssignmentService(
  runtime: ReleaseRuntime,
): ReleaseAssignmentService {
  const assignTask = async (
    actor: ReleaseActor,
    input: AssignTaskToReleaseInput,
  ): Promise<ReleaseAssignmentMoveResult> => {
    const exactActor = requireActor(actor);
    requirePermission(exactActor, RELEASE_PERMISSION_POLICY.assignmentWrite);
    const tenantId = requireInternalActor(exactActor);
    const record = requirementRecord(input, "input");
    const taskId = requireId(record["taskId"], "taskId");
    const releaseId = requireId(record["releaseId"], "releaseId");
    const result = await runInTransaction(runtime, async (transaction) => {
      const basis = await resolveTaskBasis(runtime, tenantId, taskId);
      const release = await transaction.releases.findById(releaseId);
      if (release === null || release.tenantId !== tenantId) {
        failUnknownReference("releaseId", "release");
      }
      assertReleaseAssignable(release);
      assertBasisMatchesRelease(basis.task.clientId, basis.systemId, release);
      const releasePolicy = await releasePolicyForSystem(
        runtime,
        tenantId,
        basis.systemId,
      );
      if (!releasePolicy) {
        failPolicy(
          "A release can only be assigned on a release-policy system.",
          "systemId",
          "release-policy",
        );
      }
      const current = await transaction.assignments.findCurrent(
        tenantId,
        "task",
        taskId,
      );
      if (current !== null && current.releaseId === release.id) {
        return Object.freeze({
          assignment: assignmentView(current),
          history: null,
        });
      }
      const now = currentTimestamp(runtime.clock);
      const assignment: ReleaseAssignment =
        current === null
          ? Object.freeze({
              id: nextId(runtime),
              tenantId,
              basisKind: "task",
              basisId: taskId,
              clientId: release.clientId,
              systemId: release.systemId,
              releaseId: release.id,
              assignedAt: now,
              assignedBy: exactActor.id,
              version: 1n,
            })
          : Object.freeze({
              ...current,
              clientId: release.clientId,
              systemId: release.systemId,
              releaseId: release.id,
              assignedAt: now,
              assignedBy: exactActor.id,
              version: current.version + 1n,
            });
      if (current === null) {
        await transaction.assignments.insert(assignment);
      } else {
        await transaction.assignments.save(assignment, current.version);
      }
      const history = await appendAssignmentHistory(transaction, runtime, {
        tenantId,
        basisKind: "task",
        basisId: taskId,
        clientId: release.clientId,
        systemId: release.systemId,
        releaseId: release.id,
        actor: exactActor,
        occurredAt: now,
      });
      return Object.freeze({
        assignment: assignmentView(assignment),
        history,
      });
    });
    logSafely(
      runtime.logger,
      "info",
      `${RELEASE_LOG_MARKERS.assignTask} Task assigned to a release.`,
    );
    return result;
  };

  const unassignTask = async (
    actor: ReleaseActor,
    input: UnassignTaskInput,
  ): Promise<ReleaseAssignmentMoveResult> => {
    const exactActor = requireActor(actor);
    requirePermission(exactActor, RELEASE_PERMISSION_POLICY.assignmentWrite);
    const tenantId = requireInternalActor(exactActor);
    const record = requirementRecord(input, "input");
    const taskId = requireId(record["taskId"], "taskId");
    return runInTransaction(runtime, async (transaction) => {
      const basis = await resolveTaskBasis(runtime, tenantId, taskId);
      const current = await transaction.assignments.findCurrent(
        tenantId,
        "task",
        taskId,
      );
      const eligibility = await evaluateTaskEligibility(
        runtime,
        tenantId,
        basis.task,
        basis.systemId,
        null,
      );
      if (current === null) {
        return Object.freeze({ assignment: null, history: null });
      }
      if (!eligibility.eligible) {
        throw new ReleaseManagementError(
          "RELEASEMANAGEMENT_RELEASE_REQUIRED",
          "A development task on a release-policy system cannot leave placement without a release.",
          {
            field: "releaseId",
            cause: eligibility.code,
            eligibility,
          },
        );
      }
      await transaction.assignments.remove(
        tenantId,
        "task",
        taskId,
        current.version,
      );
      logSafely(
        runtime.logger,
        "info",
        `${RELEASE_LOG_MARKERS.unassignTask} Task unassigned from its release.`,
      );
      return Object.freeze({ assignment: null, history: null });
    });
  };

  const assignRfc = async (
    actor: ReleaseActor,
    input: AssignRfcToReleaseInput,
  ): Promise<ReleaseAssignmentMoveResult> => {
    const exactActor = requireActor(actor);
    requirePermission(exactActor, RELEASE_PERMISSION_POLICY.assignmentWrite);
    const tenantId = requireInternalActor(exactActor);
    const record = requirementRecord(input, "input");
    const rfcId = requireId(record["rfcId"], "rfcId");
    const releaseId = requireId(record["releaseId"], "releaseId");
    const result = await runInTransaction(runtime, async (transaction) => {
      const basis = await resolveRfcBasis(runtime, tenantId, rfcId);
      const release = await transaction.releases.findById(releaseId);
      if (release === null || release.tenantId !== tenantId) {
        failUnknownReference("releaseId", "release");
      }
      assertReleaseAssignable(release);
      assertBasisMatchesRelease(basis.rfc.clientId, basis.systemId, release);
      const releasePolicy = await releasePolicyForSystem(
        runtime,
        tenantId,
        basis.systemId,
      );
      if (!releasePolicy) {
        failPolicy(
          "A release can only be assigned on a release-policy system.",
          "systemId",
          "release-policy",
        );
      }
      const current = await transaction.assignments.findCurrent(
        tenantId,
        "rfc",
        rfcId,
      );
      if (current !== null && current.releaseId === release.id) {
        return Object.freeze({
          assignment: assignmentView(current),
          history: null,
        });
      }
      const now = currentTimestamp(runtime.clock);
      const assignment: ReleaseAssignment =
        current === null
          ? Object.freeze({
              id: nextId(runtime),
              tenantId,
              basisKind: "rfc",
              basisId: rfcId,
              clientId: release.clientId,
              systemId: release.systemId,
              releaseId: release.id,
              assignedAt: now,
              assignedBy: exactActor.id,
              version: 1n,
            })
          : Object.freeze({
              ...current,
              clientId: release.clientId,
              systemId: release.systemId,
              releaseId: release.id,
              assignedAt: now,
              assignedBy: exactActor.id,
              version: current.version + 1n,
            });
      if (current === null) {
        await transaction.assignments.insert(assignment);
      } else {
        await transaction.assignments.save(assignment, current.version);
      }
      const history = await appendAssignmentHistory(transaction, runtime, {
        tenantId,
        basisKind: "rfc",
        basisId: rfcId,
        clientId: release.clientId,
        systemId: release.systemId,
        releaseId: release.id,
        actor: exactActor,
        occurredAt: now,
      });
      return Object.freeze({
        assignment: assignmentView(assignment),
        history,
      });
    });
    logSafely(
      runtime.logger,
      "info",
      `${RELEASE_LOG_MARKERS.assignRfc} RFC assigned to a release.`,
    );
    return result;
  };

  const unassignRfc = async (
    actor: ReleaseActor,
    input: UnassignRfcInput,
  ): Promise<ReleaseAssignmentMoveResult> => {
    const exactActor = requireActor(actor);
    requirePermission(exactActor, RELEASE_PERMISSION_POLICY.assignmentWrite);
    const tenantId = requireInternalActor(exactActor);
    const record = requirementRecord(input, "input");
    const rfcId = requireId(record["rfcId"], "rfcId");
    return runInTransaction(runtime, async (transaction) => {
      await resolveRfcBasis(runtime, tenantId, rfcId);
      const current = await transaction.assignments.findCurrent(
        tenantId,
        "rfc",
        rfcId,
      );
      if (current === null) {
        return Object.freeze({ assignment: null, history: null });
      }
      await transaction.assignments.remove(
        tenantId,
        "rfc",
        rfcId,
        current.version,
      );
      logSafely(
        runtime.logger,
        "info",
        `${RELEASE_LOG_MARKERS.unassignRfc} RFC unassigned from its release.`,
      );
      return Object.freeze({ assignment: null, history: null });
    });
  };

  const getTaskAssignment = async (
    actor: ReleaseActor,
    taskId: string,
  ): Promise<ReleaseAssignmentView | null> => {
    const exactActor = requireActor(actor);
    requirePermission(exactActor, RELEASE_PERMISSION_POLICY.assignmentRead);
    const tenantId = requireInternalActor(exactActor);
    const id = requireId(taskId, "taskId");
    return runInTransaction(runtime, async (transaction) => {
      await resolveTaskBasis(runtime, tenantId, id);
      const current = await transaction.assignments.findCurrent(
        tenantId,
        "task",
        id,
      );
      return current === null ? null : assignmentView(current);
    });
  };

  const getRfcAssignment = async (
    actor: ReleaseActor,
    rfcId: string,
  ): Promise<ReleaseAssignmentView | null> => {
    const exactActor = requireActor(actor);
    requirePermission(exactActor, RELEASE_PERMISSION_POLICY.assignmentRead);
    const tenantId = requireInternalActor(exactActor);
    const id = requireId(rfcId, "rfcId");
    return runInTransaction(runtime, async (transaction) => {
      await resolveRfcBasis(runtime, tenantId, id);
      const current = await transaction.assignments.findCurrent(
        tenantId,
        "rfc",
        id,
      );
      return current === null ? null : assignmentView(current);
    });
  };

  const listByRelease = async (
    actor: ReleaseActor,
    releaseId: string,
  ): Promise<readonly ReleaseAssignmentView[]> => {
    const exactActor = requireActor(actor);
    requirePermission(exactActor, RELEASE_PERMISSION_POLICY.assignmentRead);
    const tenantId = requireInternalActor(exactActor);
    const id = requireId(releaseId, "releaseId");
    return runInTransaction(runtime, async (transaction) => {
      const release = await loadRelease(transaction, id);
      assertReleaseReadable(exactActor, release);
      const records = await transaction.assignments.listByRelease(
        tenantId,
        release.id,
      );
      return Object.freeze(records.map((record) => assignmentView(record)));
    });
  };

  const listChoices = async (
    actor: ReleaseActor,
    input: ListReleaseChoicesInput,
  ): Promise<readonly ReleaseView[]> => {
    const exactActor = requireActor(actor);
    requirePermission(exactActor, RELEASE_PERMISSION_POLICY.assignmentRead);
    const tenantId = requireInternalActor(exactActor);
    const record = requirementRecord(input, "input");
    const systemId = requireId(record["systemId"], "systemId");
    return runInTransaction(runtime, async (transaction) => {
      const records = await transaction.releases.listByTenant(tenantId);
      const choices = records
        .filter(
          (release) =>
            release.systemId === systemId &&
            release.deletedAt === null &&
            !release.posted &&
            release.status !== RELEASE_STATUS_PRODUCTION,
        )
        .sort((left, right) => {
          if (left.createdAt === right.createdAt) {
            return left.id < right.id ? 1 : -1;
          }
          return left.createdAt < right.createdAt ? 1 : -1;
        });
      logSafely(
        runtime.logger,
        "info",
        `${RELEASE_LOG_MARKERS.listChoices} Release assignment choices listed.`,
      );
      return Object.freeze(
        choices.map((release) => buildReleaseView(exactActor, release)),
      );
    });
  };

  return Object.freeze({
    assignTask,
    unassignTask,
    assignRfc,
    unassignRfc,
    getTaskAssignment,
    getRfcAssignment,
    listByRelease,
    listChoices,
  });
}

/* ------------------------------------------------------------------------------------------------
 * Composition root
 * ---------------------------------------------------------------------------------------------- */

export interface CreateReleaseManagementOptions {
  readonly transactions: ReleaseTransactionManager;
  readonly clock?: Clock;
  readonly logger?: DatabaseLogger;
  readonly idGenerator?: IdGenerator;
  readonly systems?: ReleaseSystemPort;
  readonly tasks?: ReleaseTaskPort;
  readonly rfcs?: ReleaseRfcPort;
  readonly projects?: ReleaseProjectPort;
  readonly references?: ReleaseReferencePort;
}

export interface ReleaseManagement {
  readonly releases: ReleaseService;
  readonly policy: ReleasePolicyService;
  readonly history: ReleaseHistoryService;
  readonly assignments: ReleaseAssignmentService;
}

const NO_SYSTEM_PORT: ReleaseSystemPort = Object.freeze({
  get: async (): Promise<ReleaseSystemReference | null> => null,
});

const NO_TASK_PORT: ReleaseTaskPort = Object.freeze({
  get: async (): Promise<ReleaseTaskReference | null> => null,
});

const NO_RFC_PORT: ReleaseRfcPort = Object.freeze({
  get: async (): Promise<ReleaseRfcReference | null> => null,
});

const NO_PROJECT_PORT: ReleaseProjectPort = Object.freeze({
  get: async (): Promise<ReleaseProjectReference | null> => null,
});

const ACCEPT_ALL_REFERENCE_PORT: ReleaseReferencePort = Object.freeze({
  exists: async (): Promise<boolean> => true,
});

// START_CONTRACT: createReleaseManagement
// INPUTS: Injected transaction manager, optional clock/logger/id generator and the
//         system/task/RFC/project/reference ports.
// OUTPUTS: Frozen release, policy, history and assignment services.
// ERRORS: RELEASEMANAGEMENT_INVALID_INPUT for a malformed dependency. Operations surface
//         infrastructure failures as RELEASEMANAGEMENT_TRANSACTION_FAILED; typed domain errors pass
//         through unchanged.
// END_CONTRACT: createReleaseManagement
export function createReleaseManagement(
  options: CreateReleaseManagementOptions,
): ReleaseManagement {
  if (options === null || typeof options !== "object") {
    failInvalid("options", "must be an object.");
  }
  const transactions = options.transactions;
  if (
    transactions === null ||
    typeof transactions !== "object" ||
    typeof transactions.run !== "function"
  ) {
    failInvalid("transactions", "must provide a run() function.");
  }
  const runtime: ReleaseRuntime = Object.freeze({
    transactions,
    clock: resolveClock(options.clock),
    logger: resolveLogger(
      options.logger ?? Object.freeze({ info: () => undefined }),
    ),
    idGenerator: resolveIdGenerator(options.idGenerator),
    systems: options.systems ?? NO_SYSTEM_PORT,
    tasks: options.tasks ?? NO_TASK_PORT,
    rfcs: options.rfcs ?? NO_RFC_PORT,
    projects: options.projects ?? NO_PROJECT_PORT,
    references: options.references ?? ACCEPT_ALL_REFERENCE_PORT,
  });
  return Object.freeze({
    releases: createReleaseService(runtime),
    policy: createReleasePolicyService(runtime),
    history: createReleaseHistoryService(runtime),
    assignments: createReleaseAssignmentService(runtime),
  });
}
