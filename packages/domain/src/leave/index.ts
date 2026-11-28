// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Manage leave requests, approvals, balances, leave sheets and vacation notifications.
// SCOPE: Tenant-scoped, optimistic-versioned leave-request aggregate transcribed from
//        Document.ЗаявлениеНаОтпуск: Сотрудник -> Catalog.Сотрудники, Автор -> Catalog.Сотрудники,
//        СогласующийОтпуска -> Catalog.Сотрудники, ВидОтпуска -> canonical Enum.ВидыОтпусков
//        (Оплачиваемый|Неоплачиваемый), ДатаНачала/ДатаКонца date-only, КоличествоДней
//        Number(10,0), НакопленныеДни Number(3,0), Статус -> canonical
//        Enum.СтатусыЗаявленияНаОтпуск (Черновик, Согласование, Согласован, Отклонен, Отозван),
//        Комментарий String(1000), Организация opaque source ref, NumberLength 9 /
//        Autonumbering (number kept caller-supplied), and ПометкаУдаления as soft deletion.
//        The status machine follows the active BSL guards: a manager's new request starts as
//        Черновик while every other creator starts in Согласование (Form/Module.bsl:91-109);
//        approval is legal from Черновик and — for the standard non-manager path — from
//        Согласование; rejection from either open state; revocation only with the approved
//        status widening documented below; Согласован/Отклонен/Отозван are terminal. The
//        optional СогласующийОтпуска employee is the approval authority, full-rights
//        (user:manage) actors are the dump's ПолныеПрава analogue.
//        Balances are the dump's calculation-year accrual: start of the calculation year from
//        the hire date (anniversaries; the pre-2018-08-01 fixed 1 August boundary), elapsed
//        calendar days minus production-calendar Праздник days, multiplied by the annual leave
//        constant and divided by 351, rounded half away from zero (ManagerModule.bsl:152-240);
//        used days are the sum of payable-day movements inside the calculation-year window,
//        reversal movements included with their negative sign. Days are whole integers exactly
//        as every dump day field declares FractionDigits=0; money resources are payroll-owned
//        and deferred. Approved requests post one movement to the leave ledger with
//        payableDays = max(min(dayCount, availableDays), 0) (ОтпускнойЛист ObjectModule.bsl:2-12);
//        revocation appends a reversal movement instead of deleting rows so the history stays
//        intact. The leave sheet (per-employee periods) mirrors Report.КалендарьОтпусков
//        (draft/approval/approved only) and the payroll projection mirrors
//        Report.ОтчетПоОтпускам row shape plus a derived whole-minute figure from the injected
//        time-tracking port. Vacation notifications are the dump's revocation notification to
//        the configured recipients (ОбщийЗадачи/Ext/Module.bsl:1042-1064) plus the
//        verification-required approval notification and an explicit scheduler-driven upcoming
//        reminder; every notification is deduplicated by a stable key and delivered at most once
//        per key through an injected delivery port. Async repository, transaction-manager, clock,
//        logger and id-generator ports; narrow employee, production-calendar and time-tracking
//        ports; in-memory adapters for tests; canonical M-003 13-permission authorization with
//        ad-hoc permissions rejected, employee self-read, approver read and client denial; no
//        direct PostgreSQL or Node-only import.
// DEPENDS: M-002 Clock/DatabaseLogger/IdGenerator/UtcTimestamp conventions and pure timestamp
//          helpers only; M-003 canonical roles and the 13-permission vocabulary mirrored
//          structurally so no Node-only identity code enters this module; M-011 employees are read
//          through a narrow injected port (never imported); M-014 is imported as the pure
//          canonical enum catalogue and validates every leave kind; M-026/M-027 are consumed only
//          through narrow production-calendar and time-tracking ports owned by the composition
//          root. Persistence, clock, id generation and logging are injected.
// LINKS: docs/modules/M-028.xml; docs/verification/V-M-028.xml; UC-012; ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// LeaveRequestService -> create, update, submit, approve, reject, revoke, soft delete, idempotent source-key upsert, read, list and history over one transaction.
// LeaveBalanceService -> calculation-year accrual, used-day movements, typed insufficiency check and the BLOCK_CALCULATE_BALANCE marker.
// LeaveSheetService -> per-employee leave-period sheet (vacation graph), payroll projection with day/minute semantics and the BLOCK_POST_LEAVE marker.
// LeaveNotificationService -> deduplicated approved/revoked/upcoming vacation notifications with at-most-once delivery.
// LeaveRequest/LeaveMovement/LeaveHistoryEntry/LeaveNotification -> versioned aggregate, append-only ledger, immutable history and outbox-style notification.
// LeaveCalendarPort/LeaveWorkTimePort/LeaveEmployeePort -> narrow actor-less ports owned by the composition root.
// LeaveRepository/LeaveTransactionManager -> async PostgreSQL-ready persistence ports.
// createInMemoryLeaveStore -> deterministic test adapter with commit/rollback snapshots.
// createInMemoryLeaveEmployeePort/createInMemoryLeaveCalendarPort/createInMemoryLeaveWorkTimePort/createInMemoryLeaveNotificationDelivery/createSequentialLeaveIdGenerator -> injected test adapters.
// createLeaveManagement -> composition root over transactions, clock, logger, id generator, ports and settings.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-028 initial implementation. Dump evidence (read-only sup_conf_xml):
// - Documents/ЗаявлениеНаОтпуск.xml:36-42 NumberLength=9/CheckUnique/Autonumbering; 58-65
//   Posting=Allow and an empty RegisterRecords list (the request itself posts nothing);
//   attributes Статус -> Enum.СтатусыЗаявленияНаОтпуск (81-119), Сотрудник (120-158),
//   ДатаНачала (159-200), ДатаКонца (201-242), КоличествоДней Number(10,0) any sign (243-286),
//   СогласующийОтпуска (287-325), Автор (326-364), Комментарий String(1000) (365-407),
//   Организация (408-446), НакопленныеДни Number(3,0) non-negative (447-490),
//   ВидОтпуска -> Enum.ВидыОтпусков (491-529).
// - Enums/СтатусыЗаявленияНаОтпуск.xml:41-101 exactly Черновик, Согласование, Согласован,
//   Отклонен, Отозван. Enums/ВидыОтпусков.xml:41-64 exactly Оплачиваемый, Неоплачиваемый.
//   Both are additionally validated through the canonical M-014 catalogue, never a local list only.
// - Documents/ЗаявлениеНаОтпуск/Forms/ФормаДокумента/Ext/Form/Module.bsl:91-109: a new request
//   takes Сотрудник/Автор from the session employee, СогласующийОтпуска from
//   Сотрудник.СогласующийОтпуска, and starts as Черновик only for the Менеджер role, otherwise
//   Согласование. 41-46 only advises a 9-day lead (Сообщить), it does not block. 62-67 computes
//   КоличествоДней as Цел((ДатаКонца-ДатаНачала)/86400)+1, i.e. inclusive calendar days.
//   355-365 and 367-381: Отозвать is legal only from Черновик and only when the start date is
//   more than 7 calendar days ahead. 384-407: from Черновик the status may only move to Отозван,
//   Согласован, Согласование or Черновик; selecting Отозван requires the current status to be
//   Черновик; 421-431: Согласовать only from Черновик. 111-124 makes dates read-only for
//   Финансы on a foreign request and the approver field read-only without ПолныеПрава;
//   126-136 renders an Отклонен document read-only for the operational roles.
// - Documents/ЗаявлениеНаОтпуск/Ext/ObjectModule.bsl:10-14 writes the status-change notification
//   hook on every write. Ext/ManagerModule.bsl:152-181 computes the accumulated days as the
//   calculation-year earned days minus the payable-day register turnovers; 183-198 the earned
//   days formula Окр(((today - calcStart)/86400 - holidays) * ОтпускныеДни / 351); 200-220 the
//   calculation-year start (pre-2018-08-01 hires use the 1 August boundary, later hires use the
//   hire month/day anniversary in the current or previous calendar year, comparing months only);
//   222-240 counts only ВидДня = Праздник days of InformationRegister.ПроизводственныйКалендарь.
// - Documents/ОтпускнойЛист/Ext/ObjectModule.bsl:2-12 posts one AccumulationRegister
//   РасчетОтпускныхДней movement per leave sheet with Период = ДатаНачала, КоличествоДней and
//   КоличествоДнейОплачиваемых = Макс(Мин(КоличествоДней, НакопленныеДниОтпуска), 0).
//   50-57 shows the insufficient-days refusal is commented out, so insufficiency never blocks
//   posting in the dump; it only caps the payable days. 66-90 fills the sheet from the request
//   and splits the days by ВидОтпуска into the paid/unpaid attributes.
// - AccumulationRegisters/РасчетОтпускныхДней.xml:42 RegisterType=Turnovers; resources
//   СуммаКОплате (15,2) 162-201, КоличествоДней (10,0) 202-241, КоличествоДнейОплачиваемых
//   (10,0) 242-281, attribute СтоимостьДня (15,2) 282-322, dimension Сотрудник 323-360.
//   Every day resource is FractionDigits=0, so no fractional day balance exists in the dump.
// - Constants/ОтпускныеДни.xml:27-34 is Number(10,0) non-negative (the annual entitlement is an
//   infobase value, not metadata; it is injected as the required settings.annualLeaveDays).
//   Constants/ПолучателиУведомленияОтпускОтозван.xml stores a ValueStorage recipient list
//   injected as settings.revocationRecipients.
// - CommonModules/ОбщийЗадачи/Ext/Module.bsl:942-1011 contains a SECOND, divergent balance
//   implementation (rolling anniversary window from the previous year, divisor 351) used only by
//   the analytical report; 1042-1064 is the confirmed revocation notification: only a status
//   change to Отозван sends a message, to Константы.ПолучателиУведомленияОтпускОтозван.
//   This module implements the request-accrual formula (ManagerModule) and documents the report
//   variant as reporting-only and deferred.
// - Reports/КалендарьОтпусков/Forms/ФормаОтчета/Ext/Form/Module.bsl:9-16 includes exactly
//   Согласован, Согласование and Черновик in the vacation graph and 38-58 intersects the period;
//   Reports/ОтчетПоОтпускам/Templates/ОсновнаяСхемаКомпоновкиДанных/Ext/Template.xml:88-132
//   selects every non-deleted ОтпускнойЛист row with employee, days, capped paid days, start/end
//   dates and the calculation-year boundaries; 91-99 caps paid days at the accumulated days
//   without a floor. The sheet/projection mirror both shapes.
// - Roles: Менеджер, Финансы, ПомощникДиректора, ПерваяЛинияПоддержки and Разработчик hold
//   Read/Insert/Update/Posting on Document.ЗаявлениеНаОтпуск (Rights.xml), Финансы additionally
//   edits the register; Documents/ЗаявлениеНаОтпуск/Forms/ФормаСписка/Ext/Form/Module.bsl:9-22
//   forces the Сотрудник = session employee filter for everyone except ПолныеПрава/Финансы.
//   The module maps that to: self reads, approver reads, and user:manage/payroll:read for
//   tenant-wide reads; every read is enforced on the server, not only in a list form.
// - Contract refinement under the approved implementation policy: the documented
//   LEAVEMANAGEMENT_INVALID_INPUT/POLICY_VIOLATION codes are kept and NOT_FOUND,
//   UNKNOWN_REFERENCE, VERSION_CONFLICT, DUPLICATE_SOURCE, TRANSACTION_FAILED,
//   CALENDAR_INCOMPLETE, ILLEGAL_TRANSITION and INSUFFICIENT_BALANCE were added so callers can act
//   on each condition. No purpose, scope, dependency or architecture changed.
// - Approved widening (recorded, no new statuses or fields): revocation of an approved request is
//   accepted so V-M-028 scenario 2 can reverse a posted movement; the dump's Отозвать guard is
//   draft-only and its revocation notification constant only makes business sense for a cancelled
//   approved vacation. The original movement and every history row are kept and a negative
//   reversal movement restores the balance. The dump's insufficient-days refusal is commented out,
//   so insufficiency never blocks approval: it is returned as a typed result and caps payableDays.
// - The approver field (СогласующийОтпуска) is read-only for non-full-rights actors
//   (Form/Module.bsl:122-124), so create/update accept a changed approver only with
//   user:manage. The dump's Автор is the session employee; a full-rights creation on behalf
//   keeps the actor's employee as author and falls back to the target employee when the actor
//   has no employee crosswalk.
// - Deferred, never invented: 1C automatic 9-character numbering (the number stays caller-supplied
//   or null), document posting/unposting, printed forms, the Организации catalog (opaque ref only),
//   the ЗапрещенныеПересеченияСотрудников overlap guard, the ОтпускнойЛист document itself and its
//   money resources СуммаКОплате/СтоимостьДня (payroll-owned by M-032), the report's rolling
//   balance variant, the exact Пользователи/Сотрудники and СогласующийОтпуска crosswalk (the
//   employee port supplies the resolved approver), fractional day balances (the dump has none),
//   hour-based shortened-day minutes, the revocation Telegram channel (M-042 owns delivery),
//   client-facing leave projections (the dump has none, so every client actor is denied) and
//   audit history for non-privileged readers.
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

export type LeaveManagementErrorCode =
  | "LEAVEMANAGEMENT_INVALID_INPUT"
  | "LEAVEMANAGEMENT_POLICY_VIOLATION"
  | "LEAVEMANAGEMENT_NOT_FOUND"
  | "LEAVEMANAGEMENT_UNKNOWN_REFERENCE"
  | "LEAVEMANAGEMENT_VERSION_CONFLICT"
  | "LEAVEMANAGEMENT_DUPLICATE_SOURCE"
  | "LEAVEMANAGEMENT_TRANSACTION_FAILED"
  | "LEAVEMANAGEMENT_CALENDAR_INCOMPLETE"
  | "LEAVEMANAGEMENT_ILLEGAL_TRANSITION"
  | "LEAVEMANAGEMENT_INSUFFICIENT_BALANCE";

export interface LeaveManagementErrorOptions {
  readonly field?: string;
  readonly cause?: unknown;
}

export class LeaveManagementError extends Error {
  readonly code: LeaveManagementErrorCode;
  readonly field: string | undefined;
  override readonly cause: unknown;

  constructor(
    code: LeaveManagementErrorCode,
    message: string,
    options: LeaveManagementErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field;
    this.cause = options.cause;
  }
}

export function isLeaveManagementError(
  value: unknown,
): value is LeaveManagementError {
  return value instanceof LeaveManagementError;
}

function failInvalid(field: string, requirement: string): never {
  throw new LeaveManagementError(
    "LEAVEMANAGEMENT_INVALID_INPUT",
    `${field} ${requirement}`,
    { field },
  );
}

function failPolicy(
  message: string,
  field = "permission",
  reason = "policy",
): never {
  throw new LeaveManagementError(
    "LEAVEMANAGEMENT_POLICY_VIOLATION",
    message,
    { field, cause: reason },
  );
}

function failNotFound(entity: string, field = "id"): never {
  throw new LeaveManagementError(
    "LEAVEMANAGEMENT_NOT_FOUND",
    `${entity} was not found.`,
    { field },
  );
}

function failUnknownReference(field: string, entity: string): never {
  throw new LeaveManagementError(
    "LEAVEMANAGEMENT_UNKNOWN_REFERENCE",
    `${field} must reference an existing ${entity}.`,
    { field },
  );
}

function failVersionConflict(
  entity: string,
  expected: bigint,
  actual: bigint,
): never {
  throw new LeaveManagementError(
    "LEAVEMANAGEMENT_VERSION_CONFLICT",
    `${entity} was modified concurrently; reload and retry with the current version.`,
    { field: "expectedVersion", cause: { expected, actual } },
  );
}

function failDuplicateSource(field = "sourceKey"): never {
  throw new LeaveManagementError(
    "LEAVEMANAGEMENT_DUPLICATE_SOURCE",
    `${field} already identifies another leave record in this tenant.`,
    { field },
  );
}

function failCalendarIncomplete(date: string): never {
  throw new LeaveManagementError(
    "LEAVEMANAGEMENT_CALENDAR_INCOMPLETE",
    "The production calendar does not cover the requested date range.",
    { field: "date", cause: date },
  );
}

function failIllegalTransition(
  from: LeaveRequestStatus,
  to: LeaveRequestStatus,
): never {
  throw new LeaveManagementError(
    "LEAVEMANAGEMENT_ILLEGAL_TRANSITION",
    `A leave request in status ${from} cannot move to ${to}.`,
    { field: "status", cause: { from, to } },
  );
}

// ---------------------------------------------------------------------------
// Canonical M-003 authority vocabulary (structurally mirrored)
// ---------------------------------------------------------------------------

/**
 * Exact canonical M-003 identity permission vocabulary. An ad-hoc value such as
 * leave:approve fails closed; this module never invents a leave permission.
 * Mirrored instead of imported because M-003 pulls Node-only credential code into the
 * module graph.
 */
export const LEAVE_PERMISSIONS = Object.freeze([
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

export type LeavePermission = (typeof LEAVE_PERMISSIONS)[number];

const LEAVE_PERMISSION_SET: ReadonlySet<string> = new Set(LEAVE_PERMISSIONS);

/**
 * M-003 has no leave permission. The dump distinguishes the owner from a full-rights
 * user (ПолныеПрава), the finance reader and the operational roles; self reads need no
 * permission, privileged reads and every write reuse user:manage, finance reads reuse
 * payroll:read.
 */
export const LEAVE_PERMISSION_POLICY = Object.freeze({
  fullRights: "user:manage",
  financeRead: "payroll:read",
  requestWrite: "user:manage",
  approval: "user:manage",
  balanceRead: "payroll:read",
  sheetRead: "payroll:read",
  historyRead: "user:manage",
  notificationDispatch: "user:manage",
} as const);

const ROLE_PERMISSIONS: Readonly<Record<string, readonly LeavePermission[]>> =
  Object.freeze({
    administrator: LEAVE_PERMISSIONS,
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

export type LeaveActorKind = "internal" | "client";

export interface LeaveActor {
  readonly id: string;
  readonly kind: LeaveActorKind;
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

/** Exact Enum.СтатусыЗаявленияНаОтпуск values in declaration order. */
export const LEAVE_REQUEST_STATUSES = Object.freeze([
  "draft",
  "approval",
  "approved",
  "rejected",
  "revoked",
] as const);

export type LeaveRequestStatus = (typeof LEAVE_REQUEST_STATUSES)[number];

const LEAVE_REQUEST_STATUS_SET: ReadonlySet<string> = new Set(
  LEAVE_REQUEST_STATUSES,
);

/** Exact Enum.ВидыОтпусков values in declaration order. */
export const LEAVE_KINDS = Object.freeze(["Оплачиваемый", "Неоплачиваемый"] as const);

export type LeaveKind = (typeof LEAVE_KINDS)[number];

const LEAVE_KIND_SET: ReadonlySet<string> = new Set(LEAVE_KINDS);

export const LEAVE_STATUS_ENUM = "СтатусыЗаявленияНаОтпуск";
export const LEAVE_KIND_ENUM = "ВидыОтпусков";
export const LEAVE_CALENDAR_DAY_ENUM = "ВидыДнейПроизводственногоКалендаря";

/** Enum.СтатусыЗаявленияНаОтпуск value names by canonical status. */
export const LEAVE_STATUS_ENUM_NAMES: Readonly<Record<LeaveRequestStatus, string>> =
  Object.freeze({
    draft: "Черновик",
    approval: "Согласование",
    approved: "Согласован",
    rejected: "Отклонен",
    revoked: "Отозван",
  });

/**
 * Legal transitions, derived from the dump:
 * draft -> approval (status choice), draft -> approved (Согласовать / status choice),
 * draft -> rejected (status choice), draft -> revoked (Отозвать / status choice),
 * approval -> approved (approver decision; the task's submit -> approve path),
 * approval -> rejected (approver decision), approval -> revoked (status choice),
 * approved -> revoked (approved widening documented in CHANGE_SUMMARY).
 * approved/rejected/revoked are terminal: the dump defines no outgoing transition.
 */
export const LEAVE_STATUS_TRANSITIONS: Readonly<
  Record<LeaveRequestStatus, readonly LeaveRequestStatus[]>
> = Object.freeze({
  draft: Object.freeze(["approval", "approved", "rejected", "revoked"] as const),
  approval: Object.freeze(["approved", "rejected", "revoked"] as const),
  approved: Object.freeze(["revoked"] as const),
  rejected: Object.freeze([] as const),
  revoked: Object.freeze([] as const),
});

/** The 7-calendar-day revocation lead of the Отозвать command. */
export const LEAVE_REVOKE_LEAD_DAYS = 7;

/** Divisor of the dump's earned-days formula (ManagerModule.bsl:195). */
export const LEAVE_ACCRUAL_DIVISOR = 351;

/** The dump's fixed calculation-year boundary for hires before 2018-08-01. */
export const LEAVE_LEGACY_HIRE_BOUNDARY = "2018-08-01";

// ---------------------------------------------------------------------------
// Log markers (never include payloads, dates, employees or reasons)
// ---------------------------------------------------------------------------

export const LEAVE_LOG_MARKERS = Object.freeze({
  validateRequest: "[LeaveManagement][LeaveRequestService][BLOCK_VALIDATE_REQUEST]",
  applyTransition:
    "[LeaveManagement][LeaveRequestService][BLOCK_APPLY_TRANSITION]",
  upsertRequest: "[LeaveManagement][LeaveRequestService][BLOCK_UPSERT_REQUEST]",
  calculateBalance:
    "[LeaveManagement][LeaveBalanceService][BLOCK_CALCULATE_BALANCE]",
  postLeave: "[LeaveManagement][LeaveSheetService][BLOCK_POST_LEAVE]",
  projectSheet:
    "[LeaveManagement][LeaveSheetService][BLOCK_PROJECT_LEAVE_SHEET]",
  emitNotification:
    "[LeaveManagement][LeaveNotificationService][BLOCK_EMIT_NOTIFICATION]",
  commit: "[LeaveManagement][LeaveUnitOfWork][BLOCK_COMMIT]",
  rollback: "[LeaveManagement][LeaveUnitOfWork][BLOCK_ROLLBACK]",
  parityNotes: "[LeaveManagement][LeaveParityNotes][BLOCK_PARITY_NOTES]",
});

// ---------------------------------------------------------------------------
// Parity notes (documented decisions, no invented dump fields)
// ---------------------------------------------------------------------------

export interface LeaveParityNote {
  readonly id: string;
  readonly summary: string;
  readonly bslEvidence: string;
  readonly activeBehaviour: string;
  readonly divergence: string;
}

export const LEAVE_PARITY_NOTES: readonly LeaveParityNote[] = Object.freeze([
  Object.freeze({
    id: "day-count-is-inclusive-calendar-days",
    summary:
      "The request day count is inclusive calendar days, not production-calendar working days.",
    bslEvidence:
      "Documents/ЗаявлениеНаОтпуск/Forms/ФормаДокумента/Ext/Form/Module.bsl:62-67",
    activeBehaviour:
      "КоличествоДней = Цел((ДатаКонца - ДатаНачала)/86400) + 1; weekends and holidays still consume entitlement.",
    divergence:
      "None on dayCount. The sheet and the payroll projection additionally expose a derived workingDayCount from the production calendar; the aggregate stores no invented field.",
  }),
  Object.freeze({
    id: "accrual-formula",
    summary:
      "Earned days use the calculation-year window, holiday subtraction and the 351 divisor, rounded half away from zero.",
    bslEvidence:
      "Documents/ЗаявлениеНаОтпуск/Ext/ManagerModule.bsl:152-240; Constants/ОтпускныеДни.xml:27-34",
    activeBehaviour:
      "Окр(((today - calculationYearStart)/86400 - Праздник days) * ОтпускныеДни / 351); today is a business date, not an instant.",
    divergence:
      "The dump evaluates the elapsed difference from an instant (time-of-day fraction). M-028 uses the date-only business date so the result is deterministic; a source quirk where the anniversary start can lie after today is preserved (a negative accrual is not clamped). The request's НакопленныеДни snapshot declares AllowedSign=Nonnegative, yet this same formula can produce a negative value; M-028 stores the exact computed integer (no invented clamp) and flags the persistence column as signed.",
  }),
  Object.freeze({
    id: "reporting-balance-variant",
    summary:
      "A second, divergent rolling-window balance lives in the analytical report helper.",
    bslEvidence:
      "CommonModules/ОбщийЗадачи/Ext/Module.bsl:942-1011; Reports/ОтчетПоОтпускам/Templates/ОсновнаяСхемаКомпоновкиДанных/Ext/Template.xml:100-125",
    activeBehaviour:
      "The report helper restarts from the previous year's hire anniversary and sums payable turnovers up to yesterday.",
    divergence:
      "M-028 implements only the request-accrual variant (the one behind the persisted НакопленныеДни); the report variant is documented as reporting-only and deferred to the reporting module.",
  }),
  Object.freeze({
    id: "integer-days-only",
    summary:
      "Every dump day field is an integer, so no fractional balance exists.",
    bslEvidence:
      "Documents/ЗаявлениеНаОтпуск.xml:243-286; AccumulationRegisters/РасчетОтпускныхДней.xml:202-281",
    activeBehaviour:
      "КоличествоДней, НакопленныеДни, КоличествоДней (register) and КоличествоДнейОплачиваемых all declare FractionDigits=0.",
    divergence:
      "None; fractional days are explicitly unsupported and rejected, money stays with payroll (M-032).",
  }),
  Object.freeze({
    id: "approval-transitions",
    summary:
      "The Согласовать command guards only Черновик, while non-managers submit directly to Согласование.",
    bslEvidence:
      "Documents/ЗаявлениеНаОтпуск/Forms/ФормаДокумента/Ext/Form/Module.bsl:91-109, 384-407, 421-431",
    activeBehaviour:
      "Согласован is reachable from Черновик (command and status choice) and, operationally, from the Согласование state that every non-manager creator starts in.",
    divergence:
      "M-028 accepts approved from draft and approval; without that widening the standard flow would be dead. Terminal states stay terminal.",
  }),
  Object.freeze({
    id: "revocation-widening",
    summary:
      "The dump allows Отозван only from Черновик, but its revocation notification targets exist for a cancelled approved vacation.",
    bslEvidence:
      "Documents/ЗаявлениеНаОтпуск/Forms/ФормаДокумента/Ext/Form/Module.bsl:355-391; CommonModules/ОбщийЗадачи/Ext/Module.bsl:1042-1064; Constants/ПолучателиУведомленияОтпускОтозван.xml",
    activeBehaviour:
      "Draft revocation needs a start date more than 7 calendar days ahead; approved vacations are cancelled outside the request guard.",
    divergence:
      "M-028 revokes draft/approval without a movement and approved with a negative reversal movement. The original movement and all history rows are kept. The 7-day lead applies unless the actor holds canonical user:manage (the dump's status-selection bypass for ПолныеПрава).",
  }),
  Object.freeze({
    id: "insufficiency-never-blocks",
    summary:
      "The insufficient-days refusal is commented out; posting always proceeds and only caps payable days.",
    bslEvidence:
      "Documents/ОтпускнойЛист/Ext/ObjectModule.bsl:2-12, 50-57",
    activeBehaviour:
      "КоличествоДнейОплачиваемых = Макс(Мин(КоличествоДней, НакопленныеДниОтпуска), 0).",
    divergence:
      "M-028 returns a typed insufficiency result (and a typed check) instead of throwing, and caps payableDays identically; approval is never blocked by a short balance.",
  }),
  Object.freeze({
    id: "notification-points",
    summary:
      "Only the revoked status change sends a notification in the dump, to the configured recipients.",
    bslEvidence:
      "CommonModules/ОбщийЗадачи/Ext/Module.bsl:1042-1064; Documents/ЗаявлениеНаОтпуск/Ext/ObjectModule.bsl:10-14",
    activeBehaviour:
      "A status change to Отозван sends a Telegram message per configured recipient; no approval or reminder notification exists.",
    divergence:
      "M-028 also records an approval notification for the employee (required by V-M-028 scenario 1) and an explicit, scheduler-driven upcoming reminder; both are deduplicated domain events delivered through a port, so M-040/M-042 own the channel and the dump keeps its revocation recipients. No recipient is invented for approval beyond the employee.",
  }),
  Object.freeze({
    id: "self-read-and-client-denial",
    summary:
      "The dump filters the request list to the session employee for everyone except ПолныеПрава/Финансы; clients have no leave surface.",
    bslEvidence:
      "Documents/ЗаявлениеНаОтпуск/Forms/ФормаСписка/Ext/Form/Module.bsl:9-22; Roles/Клиент/Ext/Rights.xml",
    activeBehaviour:
      "Non-privileged users only see their own requests; the Клиент role holds no leave rights.",
    divergence:
      "M-028 enforces self-or-approver reads and user:manage/payroll:read tenant-wide reads on the server for every operation, and denies every client actor. The designated approver may read the requests they must decide.",
  }),
]);

// ---------------------------------------------------------------------------
// Actor and settings
// ---------------------------------------------------------------------------

export interface LeaveNotificationRecipient {
  readonly kind: "employee" | "user" | "configured";
  readonly ref: string;
}

/**
 * Leave settings provisioned by the composition root. annualLeaveDays is the dump's
 * Константа.ОтпускныеДни value (an infobase value, never metadata) and is required;
 * revocationRecipients is the ПолучателиУведомленияОтпускОтозван list.
 */
export interface LeaveSettings {
  readonly annualLeaveDays: number;
  readonly revocationRecipients?: readonly LeaveNotificationRecipient[];
  /** Defaults to the dump's 7 calendar days. */
  readonly revokeLeadDays?: number;
  /** Service default for the upcoming reminder window; not a dump value. */
  readonly upcomingHorizonDays?: number;
}

interface LeaveResolvedSettings {
  readonly annualLeaveDays: number;
  readonly revocationRecipients: readonly LeaveNotificationRecipient[];
  readonly revokeLeadDays: number;
  readonly upcomingHorizonDays: number;
}

// ---------------------------------------------------------------------------
// Narrow ports owned by the composition root
// ---------------------------------------------------------------------------

/** Narrow read-only projection of the M-011 employee aggregate. */
export interface LeaveEmployeeReference {
  readonly employeeId: string;
  /** ДатаПринятияНаРаботу; null when the dump field is empty. */
  readonly hireDate: string | null;
  readonly isDeleted: boolean;
  /** СогласующийОтпуска resolved by the composition root (M-011 does not model it). */
  readonly leaveApproverId: string | null;
}

export interface LeaveEmployeePort {
  readonly get: (input: {
    readonly tenantId: string;
    readonly employeeId: string;
  }) => Promise<LeaveEmployeeReference | null>;
}

/** One InformationRegister.ПроизводственныйКалендарь day. */
export interface LeaveCalendarDay {
  readonly date: string;
  readonly dayType: string;
  readonly workingDay: boolean;
}

/**
 * Actor-less production-calendar port for M-028. The composition root authorizes the
 * caller; the port only supplies the canonical days and the module fails closed on a gap.
 */
export interface LeaveCalendarPort {
  readonly listRange: (
    tenantId: string,
    from: string,
    to: string,
  ) => Promise<readonly LeaveCalendarDay[]>;
}

/**
 * Narrow M-026/M-011 time-tracking port: the planned working minutes for one employee
 * and one date, or null when the dump has no planned load for that day.
 */
export interface LeaveWorkTimePort {
  readonly plannedMinutes: (input: {
    readonly tenantId: string;
    readonly employeeId: string;
    readonly date: string;
  }) => Promise<number | null>;
}

/**
 * Delivery port for a recorded notification. M-040 owns the real channel; the port must
 * tolerate a repeated call with the same dedupeKey (at-least-once transport).
 */
export interface LeaveNotificationDeliveryPort {
  readonly deliver: (notification: LeaveNotification) => Promise<void>;
}

// ---------------------------------------------------------------------------
// Aggregate, ledger, history and notification records
// ---------------------------------------------------------------------------

export interface LeaveRequestContent {
  readonly employeeId: string;
  readonly authorId: string;
  /** Designated approver (СогласующийОтпуска). */
  readonly approverId: string;
  readonly leaveKind: LeaveKind;
  readonly startDate: string;
  readonly endDate: string;
  /** Inclusive calendar days (КоличествоДней). */
  readonly dayCount: number;
  readonly status: LeaveRequestStatus;
  readonly reason: string | null;
  /** Opaque CatalogRef.Организации; the catalog is deferred. */
  readonly organizationRef: string | null;
  /** Available-day snapshot at write time (НакопленныеДни). */
  readonly acceptedDays: number;
  readonly sourceNumber: string | null;
  readonly sourceUuid: string | null;
  readonly sourceKey: string | null;
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly deletedBy: string | null;
}

export interface LeaveRequest extends LeaveRequestContent {
  readonly id: string;
  readonly tenantId: string;
  readonly version: bigint;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export type LeaveRequestSnapshot = Readonly<LeaveRequestContent>;

export type LeaveMovementKind = "leave" | "reversal";

/**
 * One AccumulationRegister.РасчетОтпускныхДней turnover row. Days are whole integers
 * (the dump's FractionDigits=0); a reversal carries the negated original days so the
 * ledger history is never deleted. Money resources are payroll-owned (M-032).
 */
export interface LeaveMovement {
  readonly id: string;
  readonly tenantId: string;
  readonly employeeId: string;
  readonly requestId: string;
  readonly kind: LeaveMovementKind;
  /** Register Период: the request start date. */
  readonly period: string;
  /** КоличествоДней, negative for a reversal. */
  readonly days: number;
  /** КоличествоДнейОплачиваемых, negative for a reversal. */
  readonly payableDays: number;
  readonly reversalOfId: string | null;
  readonly recorderId: string;
  readonly recordedAt: UtcTimestamp;
}

export type LeaveRecordKind = "leave-request";

export type LeaveWriteOperation =
  | "create"
  | "update"
  | "upsert"
  | "submit"
  | "approve"
  | "reject"
  | "revoke"
  | "soft-delete";

export interface LeaveHistoryEntry {
  readonly id: string;
  readonly tenantId: string;
  readonly recordKind: LeaveRecordKind;
  readonly recordId: string;
  /** 1-based append-only sequence per record. */
  readonly sequence: number;
  readonly operation: LeaveWriteOperation;
  readonly actorId: string;
  readonly occurredAt: UtcTimestamp;
  readonly version: bigint;
  readonly before: LeaveRequestSnapshot | null;
  readonly after: LeaveRequestSnapshot;
}

export type LeaveNotificationKind =
  | "leave-approved"
  | "leave-revoked"
  | "leave-upcoming";

export interface LeaveNotification {
  readonly id: string;
  readonly tenantId: string;
  readonly requestId: string;
  readonly requestNumber: string | null;
  readonly employeeId: string;
  readonly kind: LeaveNotificationKind;
  readonly recipients: readonly LeaveNotificationRecipient[];
  readonly startDate: string;
  readonly endDate: string;
  readonly dedupeKey: string;
  readonly occurredAt: UtcTimestamp;
  readonly createdAt: UtcTimestamp;
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export interface LeaveRequestView {
  readonly id: string;
  readonly tenantId: string;
  readonly employeeId: string;
  readonly authorId: string;
  readonly approverId: string;
  readonly leaveKind: LeaveKind;
  readonly startDate: string;
  readonly endDate: string;
  readonly dayCount: number;
  readonly status: LeaveRequestStatus;
  readonly reason: string | null;
  readonly organizationRef: string | null;
  readonly acceptedDays: number;
  readonly sourceNumber: string | null;
  readonly sourceUuid: string | null;
  readonly sourceKey: string | null;
  readonly version: bigint;
  readonly isDeleted: boolean;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
  readonly redactedFields: readonly string[];
}

export interface LeaveMovementView {
  readonly id: string;
  readonly requestId: string;
  readonly employeeId: string;
  readonly kind: LeaveMovementKind;
  readonly period: string;
  readonly days: number;
  readonly payableDays: number;
  readonly reversalOfId: string | null;
  readonly recordedAt: UtcTimestamp;
}

export interface LeavePeriodView {
  readonly requestId: string;
  readonly requestNumber: string | null;
  readonly employeeId: string;
  readonly leaveKind: LeaveKind;
  readonly startDate: string;
  readonly endDate: string;
  readonly status: LeaveRequestStatus;
  readonly dayCount: number;
  /** Derived production-calendar working days inside the period. */
  readonly workingDayCount: number;
}

export interface LeaveEmployeePeriods {
  readonly employeeId: string;
  readonly periods: readonly LeavePeriodView[];
}

/** Vacation graph (Report.КалендарьОтпусков): draft, approval and approved periods. */
export interface LeaveSheet {
  readonly from: string;
  readonly to: string;
  readonly employees: readonly LeaveEmployeePeriods[];
}

export interface LeavePayrollLine {
  readonly requestId: string;
  readonly requestNumber: string | null;
  readonly employeeId: string;
  readonly leaveKind: LeaveKind;
  readonly startDate: string;
  readonly endDate: string;
  readonly dayCount: number;
  readonly workingDayCount: number;
  /** Sum of the ledger payable days for this request (0 after a reversal). */
  readonly payableDays: number;
  /** Derived planned working minutes; 0 when no scheduled work exists. */
  readonly minutes: number;
  readonly minutesComplete: boolean;
  readonly calculationYearStart: string;
  readonly calculationYearEnd: string;
  readonly remainingDays: number;
}

/** Payroll projection (Report.ОтчетПоОтпускам row shape plus whole minutes). */
export interface LeavePayrollProjection {
  readonly from: string;
  readonly to: string;
  readonly asOf: string;
  readonly lines: readonly LeavePayrollLine[];
}

export interface LeaveNotificationView {
  readonly id: string;
  readonly requestId: string;
  readonly requestNumber: string | null;
  readonly employeeId: string;
  readonly kind: LeaveNotificationKind;
  readonly recipients: readonly LeaveNotificationRecipient[];
  readonly startDate: string;
  readonly endDate: string;
  readonly occurredAt: UtcTimestamp;
}

// ---------------------------------------------------------------------------
// Balance results
// ---------------------------------------------------------------------------

export interface LeaveBalance {
  readonly employeeId: string;
  readonly hireDate: string;
  readonly asOf: string;
  readonly calculationYearStart: string;
  readonly calculationYearEnd: string;
  readonly annualLeaveDays: number;
  readonly elapsedDays: number;
  readonly holidayDays: number;
  readonly accruedDays: number;
  readonly usedDays: number;
  readonly availableDays: number;
  readonly movementCount: number;
}

export interface LeaveBalanceInsufficiency {
  readonly code: "LEAVEMANAGEMENT_INSUFFICIENT_BALANCE";
  readonly requestedDays: number;
  readonly availableDays: number;
  /** Days beyond the available balance (may exceed requestedDays when negative). */
  readonly shortfallDays: number;
}

export type LeaveBalanceCheck =
  | {
      readonly sufficient: true;
      readonly requestedDays: number;
      readonly balance: LeaveBalance;
    }
  | {
      readonly sufficient: false;
      readonly requestedDays: number;
      readonly balance: LeaveBalance;
      readonly insufficiency: LeaveBalanceInsufficiency;
    };

// ---------------------------------------------------------------------------
// Commands and results
// ---------------------------------------------------------------------------

export interface CreateLeaveRequestInput {
  /** Defaults to the actor's employee crosswalk. */
  readonly employeeId?: string;
  readonly leaveKind: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly reason?: string | null;
  /** Defaults to the employee's СогласующийОтпуска from the employee port. */
  readonly approverId?: string;
  readonly organizationRef?: string | null;
  readonly sourceNumber?: string | null;
  readonly sourceUuid?: string | null;
  readonly sourceKey?: string;
}

export interface LeaveRequestPatch {
  readonly leaveKind?: string;
  readonly startDate?: string;
  readonly endDate?: string;
  readonly reason?: string | null;
  readonly approverId?: string;
  readonly organizationRef?: string | null;
  readonly sourceNumber?: string | null;
  readonly sourceUuid?: string | null;
}

export interface UpdateLeaveRequestInput {
  readonly requestId: string;
  readonly expectedVersion: bigint | number | string;
  readonly patch: LeaveRequestPatch;
}

export interface UpsertLeaveRequestInput extends CreateLeaveRequestInput {
  readonly sourceKey: string;
}

export interface LeaveRequestVersionInput {
  readonly requestId: string;
  readonly expectedVersion: bigint | number | string;
}

export interface ListLeaveRequestsFilter {
  readonly employeeId?: string;
  readonly status?: string;
  readonly from?: string;
  readonly to?: string;
  readonly includeDeleted?: boolean;
}

export interface LeaveRequestWriteResult {
  readonly request: LeaveRequestView;
  readonly history: LeaveHistoryEntry | null;
  readonly changed: boolean;
}

export interface LeaveRequestUpsertResult extends LeaveRequestWriteResult {
  readonly created: boolean;
}

export interface LeaveApprovalResult extends LeaveRequestWriteResult {
  readonly movement: LeaveMovementView;
  readonly notification: LeaveNotificationView;
  readonly balanceAfter: LeaveBalance;
  readonly insufficiency: LeaveBalanceInsufficiency | null;
}

export interface LeaveRevocationResult extends LeaveRequestWriteResult {
  /** Null when the request had no posted movement (draft/approval revocation). */
  readonly reversal: LeaveMovementView | null;
  readonly notification: LeaveNotificationView;
  readonly balanceAfter: LeaveBalance;
}

export interface LeaveBalanceInput {
  readonly employeeId?: string;
  readonly asOf?: string;
}

export interface LeaveBalanceCheckInput extends LeaveBalanceInput {
  readonly days: bigint | number | string;
}

export interface LeaveSheetRangeInput {
  readonly from: string;
  readonly to: string;
  readonly employeeId?: string;
}

export interface LeaveNotificationFilter {
  readonly requestId?: string;
}

export interface LeaveUpcomingInput {
  readonly asOf?: string;
  readonly horizonDays?: number;
}

export interface LeaveUpcomingResult {
  readonly asOf: string;
  readonly horizonDays: number;
  readonly created: readonly LeaveNotificationView[];
  readonly skipped: number;
}

// ---------------------------------------------------------------------------
// Persistence ports
// ---------------------------------------------------------------------------

export interface LeaveRequestRepository {
  readonly findById: (id: string) => Promise<LeaveRequest | null>;
  readonly findBySourceKey: (
    tenantId: string,
    sourceKey: string,
  ) => Promise<LeaveRequest | null>;
  readonly listByTenant: (tenantId: string) => Promise<readonly LeaveRequest[]>;
  readonly listByEmployee: (
    tenantId: string,
    employeeId: string,
  ) => Promise<readonly LeaveRequest[]>;
  readonly insert: (record: LeaveRequest) => Promise<void>;
  readonly save: (record: LeaveRequest, expectedVersion: bigint) => Promise<void>;
}

export interface LeaveMovementRepository {
  readonly listByRequest: (
    tenantId: string,
    requestId: string,
  ) => Promise<readonly LeaveMovement[]>;
  readonly listByEmployeePeriod: (
    tenantId: string,
    employeeId: string,
    from: string,
    to: string,
  ) => Promise<readonly LeaveMovement[]>;
  readonly insert: (record: LeaveMovement) => Promise<void>;
}

export interface LeaveHistoryRepository {
  readonly append: (entry: LeaveHistoryEntry) => Promise<void>;
  readonly listByRecord: (
    tenantId: string,
    recordId: string,
  ) => Promise<readonly LeaveHistoryEntry[]>;
}

export interface LeaveNotificationRepository {
  readonly findByDedupeKey: (
    tenantId: string,
    dedupeKey: string,
  ) => Promise<LeaveNotification | null>;
  readonly listByTenant: (tenantId: string) => Promise<readonly LeaveNotification[]>;
  readonly insert: (record: LeaveNotification) => Promise<void>;
}

export interface LeaveRepositories {
  readonly requests: LeaveRequestRepository;
  readonly movements: LeaveMovementRepository;
  readonly history: LeaveHistoryRepository;
  readonly notifications: LeaveNotificationRepository;
}

export interface LeaveTransaction extends LeaveRepositories {
  readonly id: string;
}

/** PostgreSQL-ready unit of work; services never hold a pool. */
export interface LeaveTransactionManager {
  readonly run: <TResult>(
    operation: (transaction: LeaveTransaction) => Promise<TResult>,
  ) => Promise<TResult>;
}

// ---------------------------------------------------------------------------
// Service ports
// ---------------------------------------------------------------------------

export interface LeaveRequestService {
  readonly create: (
    actor: LeaveActor,
    input: CreateLeaveRequestInput,
  ) => Promise<LeaveRequestWriteResult>;
  readonly update: (
    actor: LeaveActor,
    input: UpdateLeaveRequestInput,
  ) => Promise<LeaveRequestWriteResult>;
  readonly upsert: (
    actor: LeaveActor,
    input: UpsertLeaveRequestInput,
  ) => Promise<LeaveRequestUpsertResult>;
  readonly submit: (
    actor: LeaveActor,
    input: LeaveRequestVersionInput,
  ) => Promise<LeaveRequestWriteResult>;
  readonly approve: (
    actor: LeaveActor,
    input: LeaveRequestVersionInput,
  ) => Promise<LeaveApprovalResult>;
  readonly reject: (
    actor: LeaveActor,
    input: LeaveRequestVersionInput,
  ) => Promise<LeaveRequestWriteResult>;
  readonly revoke: (
    actor: LeaveActor,
    input: LeaveRequestVersionInput,
  ) => Promise<LeaveRevocationResult>;
  readonly softDelete: (
    actor: LeaveActor,
    input: LeaveRequestVersionInput,
  ) => Promise<LeaveRequestWriteResult>;
  readonly get: (
    actor: LeaveActor,
    requestId: string,
  ) => Promise<LeaveRequestView>;
  readonly list: (
    actor: LeaveActor,
    filter?: ListLeaveRequestsFilter,
  ) => Promise<readonly LeaveRequestView[]>;
  /** Audit history is privileged (user:manage or payroll:read). */
  readonly history: (
    actor: LeaveActor,
    requestId: string,
  ) => Promise<readonly LeaveHistoryEntry[]>;
}

export interface LeaveBalanceService {
  readonly calculate: (
    actor: LeaveActor,
    input?: LeaveBalanceInput,
  ) => Promise<LeaveBalance>;
  readonly check: (
    actor: LeaveActor,
    input: LeaveBalanceCheckInput,
  ) => Promise<LeaveBalanceCheck>;
}

export interface LeaveSheetService {
  readonly sheet: (
    actor: LeaveActor,
    range: LeaveSheetRangeInput,
  ) => Promise<LeaveSheet>;
  readonly payrollProjection: (
    actor: LeaveActor,
    range: LeaveSheetRangeInput,
  ) => Promise<LeavePayrollProjection>;
}

export interface LeaveNotificationService {
  readonly list: (
    actor: LeaveActor,
    filter?: LeaveNotificationFilter,
  ) => Promise<readonly LeaveNotificationView[]>;
  /** Scheduler entry point for the upcoming-vacation reminder (M-055). */
  readonly upcoming: (
    actor: LeaveActor,
    input?: LeaveUpcomingInput,
  ) => Promise<LeaveUpcomingResult>;
}

export interface LeaveManagementDependencies {
  readonly transactions: LeaveTransactionManager;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly ids: IdGenerator;
  readonly employees: LeaveEmployeePort;
  readonly calendar: LeaveCalendarPort;
  readonly workTime: LeaveWorkTimePort;
  readonly delivery: LeaveNotificationDeliveryPort;
  readonly settings: LeaveSettings;
  /** Defaults to the canonical M-014 catalogue built with a no-op logger. */
  readonly enumCatalog?: EnumCatalog;
}

export interface LeaveManagement {
  readonly requests: LeaveRequestService;
  readonly balances: LeaveBalanceService;
  readonly sheets: LeaveSheetService;
  readonly notifications: LeaveNotificationService;
}

interface LeaveRuntime {
  readonly transactions: LeaveTransactionManager;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly ids: IdGenerator;
  readonly employees: LeaveEmployeePort;
  readonly calendar: LeaveCalendarPort;
  readonly workTime: LeaveWorkTimePort;
  readonly delivery: LeaveNotificationDeliveryPort;
  readonly settings: LeaveResolvedSettings;
  readonly enumCatalog: EnumCatalog;
}

// ---------------------------------------------------------------------------
// Runtime and validation helpers
// ---------------------------------------------------------------------------

const MAX_ID_LENGTH = 128;

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

/** An optional input field is absent when omitted or explicitly undefined. */
function present(
  value: Readonly<Record<string, unknown>>,
  key: string,
): boolean {
  return hasOwn(value, key) && value[key] !== undefined;
}

function requirementRecord(
  value: unknown,
  field: string,
): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    failInvalid(field, "must be an object.");
  }
  return value as Readonly<Record<string, unknown>>;
}

function requireText(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") {
    failInvalid(field, "must be a string.");
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    failInvalid(field, "must not be empty.");
  }
  if (trimmed.length > max) {
    failInvalid(field, `must be at most ${max} characters.`);
  }
  return trimmed;
}

function requireId(value: unknown, field: string): string {
  const text = requireText(value, field, MAX_ID_LENGTH);
  if (/[\u0000-\u001f\u007f]/.test(text)) {
    failInvalid(field, "must not contain control characters.");
  }
  return text;
}

function nullableId(value: unknown, field: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return requireId(value, field);
}

function optionalText(
  value: unknown,
  field: string,
  max: number,
): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return requireText(value, field, max);
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    failInvalid(field, "must be a boolean.");
  }
  return value;
}

function requireInteger(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    failInvalid(field, "must be an integer.");
  }
  if (value < min || value > max) {
    failInvalid(field, `must be between ${min} and ${max}.`);
  }
  return value;
}

function requireExpectedVersion(value: unknown): bigint {
  if (typeof value === "bigint") {
    if (value < 0n) {
      failInvalid("expectedVersion", "must be a non-negative integer.");
    }
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 0) {
      failInvalid("expectedVersion", "must be a non-negative integer.");
    }
    return BigInt(value);
  }
  if (typeof value === "string") {
    if (!/^\d+$/.test(value)) {
      failInvalid("expectedVersion", "must be a non-negative integer.");
    }
    return BigInt(value);
  }
  failInvalid("expectedVersion", "must be a non-negative integer.");
}

function requireTimestamp(value: unknown, _field: string): UtcTimestamp {
  return toUtcTimestamp(value);
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    return isLeapYear(year) ? 29 : 28;
  }
  if (month === 4 || month === 6 || month === 9 || month === 11) {
    return 30;
  }
  return 31;
}

function requireIsoDate(value: unknown, field: string): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    failInvalid(field, "must be an ISO date (YYYY-MM-DD).");
  }
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    failInvalid(field, "must be a real calendar date.");
  }
  return value;
}

function optionalIsoDate(value: unknown, field: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return requireIsoDate(value, field);
}

interface IsoDateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

function isoDateParts(date: string): IsoDateParts {
  return Object.freeze({
    year: Number(date.slice(0, 4)),
    month: Number(date.slice(5, 7)),
    day: Number(date.slice(8, 10)),
  });
}

function formatIsoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;
}

function epochDayOf(date: string): number {
  return Math.floor(
    Date.UTC(
      Number(date.slice(0, 4)),
      Number(date.slice(5, 7)) - 1,
      Number(date.slice(8, 10)),
    ) / 86_400_000,
  );
}

function dateFromEpochDay(epochDay: number): string {
  const date = new Date(epochDay * 86_400_000).toISOString();
  return date.slice(0, 10);
}

function addDays(date: string, days: number): string {
  return dateFromEpochDay(epochDayOf(date) + days);
}

function daysBetween(from: string, to: string): number {
  return epochDayOf(to) - epochDayOf(from);
}

function startOfMonth(year: number, month: number): string {
  return formatIsoDate(year, month, 1);
}

/** BSL ДобавитьМесяц semantics: the day-of-month is clamped to the target month. */
function addMonths(date: string, months: number): string {
  const parts = isoDateParts(date);
  const total = parts.year * 12 + (parts.month - 1) + months;
  const targetYear = Math.floor(total / 12);
  const targetMonth = total - targetYear * 12 + 1;
  const day = Math.min(parts.day, daysInMonth(targetYear, targetMonth));
  return formatIsoDate(targetYear, targetMonth, day);
}

function businessDate(clock: Clock): string {
  return toUtcTimestamp(clock.now()).slice(0, 10);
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
    if (level === "info") {
      logger.info(message);
      return;
    }
    if (level === "warn") {
      logger.warn?.(message);
      return;
    }
    logger.error?.(message);
  } catch {
    // Logging must never break a committed domain operation.
  }
}

let defaultEnumCatalog: EnumCatalog | undefined;

function canonicalEnumCatalog(): EnumCatalog {
  defaultEnumCatalog ??= createEnumCatalog({
    logger: { info: () => undefined, warn: () => undefined },
  });
  return defaultEnumCatalog;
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

// ---------------------------------------------------------------------------
// Authority (canonical 13-permission vocabulary only)
// ---------------------------------------------------------------------------

function requireActor(value: unknown): LeaveActor {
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
      !LEAVE_PERMISSION_SET.has(permission)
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
  actor: LeaveActor,
  permission: LeavePermission,
): boolean {
  if (actor.permissions.includes(permission)) {
    return true;
  }
  return actor.roles.some(
    (role) => ROLE_PERMISSIONS[role]?.includes(permission) === true,
  );
}

function requirePermission(actor: LeaveActor, permission: LeavePermission): void {
  if (!actorHasPermission(actor, permission)) {
    failPolicy(
      `The ${permission} permission is required.`,
      "permission",
      permission,
    );
  }
}

function requireInternalActor(actor: LeaveActor): string {
  if (actor.kind !== "internal") {
    failPolicy(
      "Leave data is internal-only; a client actor is never authorized.",
      "actor.kind",
      "actor-kind",
    );
  }
  return actor.employerId;
}

function isPrivileged(actor: LeaveActor): boolean {
  return (
    actorHasPermission(actor, LEAVE_PERMISSION_POLICY.fullRights) ||
    actorHasPermission(actor, LEAVE_PERMISSION_POLICY.financeRead)
  );
}

function hasFullRights(actor: LeaveActor): boolean {
  return actorHasPermission(actor, LEAVE_PERMISSION_POLICY.fullRights);
}

function requireFullRights(actor: LeaveActor): void {
  requirePermission(actor, LEAVE_PERMISSION_POLICY.fullRights);
}

function actorEmployeeId(actor: LeaveActor, field = "actor.employeeId"): string {
  const employeeId = actor.employeeId ?? null;
  if (employeeId === null) {
    failInvalid(field, "must identify the actor's employee.");
  }
  return employeeId;
}

function isSelf(actor: LeaveActor, employeeId: string): boolean {
  return actor.employeeId === employeeId;
}

/** Автор is the session employee in the dump; a full-rights creation on behalf keeps it. */
function actorEmployeeOrTarget(actor: LeaveActor, employeeId: string): string {
  return actor.employeeId ?? employeeId;
}

function assertRequestRead(actor: LeaveActor, request: LeaveRequest): void {
  requireInternalActor(actor);
  if (isSelf(actor, request.employeeId) || isSelf(actor, request.approverId)) {
    return;
  }
  if (isPrivileged(actor)) {
    return;
  }
  failPolicy(
    "Only the employee, the designated approver or a privileged user:manage/payroll:read actor may read this leave request.",
    "employeeId",
    "row-scope",
  );
}

function assertEmployeeWrite(actor: LeaveActor, employeeId: string): void {
  requireInternalActor(actor);
  if (isSelf(actor, employeeId)) {
    return;
  }
  if (hasFullRights(actor)) {
    return;
  }
  failPolicy(
    "Only the employee or a user:manage actor may write this leave request.",
    "employeeId",
    "row-scope",
  );
}

function assertRequestWrite(actor: LeaveActor, request: LeaveRequest): void {
  requireInternalActor(actor);
  if (isSelf(actor, request.employeeId) || isSelf(actor, request.authorId)) {
    return;
  }
  if (hasFullRights(actor)) {
    return;
  }
  failPolicy(
    "Only the employee, the author or a user:manage actor may modify this leave request.",
    "employeeId",
    "row-scope",
  );
}

function assertApproverAuthority(actor: LeaveActor, request: LeaveRequest): void {
  requireInternalActor(actor);
  if (isSelf(actor, request.approverId) || hasFullRights(actor)) {
    return;
  }
  failPolicy(
    "Only the designated approver or a user:manage actor may decide this leave request.",
    "approverId",
    "approver-authority",
  );
}

function assertRevocationAuthority(
  actor: LeaveActor,
  request: LeaveRequest,
): void {
  requireInternalActor(actor);
  if (
    isSelf(actor, request.employeeId) ||
    isSelf(actor, request.authorId) ||
    isSelf(actor, request.approverId) ||
    hasFullRights(actor)
  ) {
    return;
  }
  failPolicy(
    "Only the employee, the author, the designated approver or a user:manage actor may revoke this leave request.",
    "employeeId",
    "row-scope",
  );
}

function assertBalanceRead(actor: LeaveActor, employeeId: string): void {
  requireInternalActor(actor);
  if (isSelf(actor, employeeId) || isPrivileged(actor)) {
    return;
  }
  failPolicy(
    "Only the employee or a privileged user:manage/payroll:read actor may read this leave balance.",
    "employeeId",
    "row-scope",
  );
}

function assertHistoryRead(actor: LeaveActor): void {
  requireInternalActor(actor);
  if (isPrivileged(actor)) {
    return;
  }
  failPolicy(
    "Leave history requires canonical user:manage or payroll:read.",
    "permission",
    "history",
  );
}

function initialStatusFor(actor: LeaveActor): LeaveRequestStatus {
  return actor.roles.includes("manager") ? "draft" : "approval";
}

function assertTransition(
  from: LeaveRequestStatus,
  to: LeaveRequestStatus,
): void {
  // START_BLOCK_VALIDATE_TRANSITION
  if (!LEAVE_STATUS_TRANSITIONS[from].includes(to)) {
    failIllegalTransition(from, to);
  }
  // END_BLOCK_VALIDATE_TRANSITION
}

function assertVersionAndTransition(
  request: LeaveRequest,
  expectedVersion: bigint,
  to: LeaveRequestStatus,
): void {
  if (request.version !== expectedVersion) {
    failVersionConflict("leave request", expectedVersion, request.version);
  }
  assertTransition(request.status, to);
}

// ---------------------------------------------------------------------------
// Production calendar resolution
// ---------------------------------------------------------------------------

async function requireCalendarRange(
  runtime: LeaveRuntime,
  tenantId: string,
  from: string,
  to: string,
): Promise<readonly LeaveCalendarDay[]> {
  if (from > to) {
    return Object.freeze([]);
  }
  const raw = await runtime.calendar.listRange(tenantId, from, to);
  if (!Array.isArray(raw)) {
    failInvalid("calendar", "must return an array of days.");
  }
  const byDate = new Map<string, LeaveCalendarDay>();
  for (const entry of raw) {
    const record = requirementRecord(entry, "calendar.days[]");
    const date = requireIsoDate(record["date"], "calendar.days[].date");
    const dayType = canonicalEnumName(
      runtime.enumCatalog,
      LEAVE_CALENDAR_DAY_ENUM,
      record["dayType"],
      "calendar.days[].dayType",
    );
    const workingDay = requireBoolean(
      record["workingDay"],
      "calendar.days[].workingDay",
    );
    if (byDate.has(date)) {
      failInvalid("calendar.days[]", "must not repeat a date.");
    }
    byDate.set(date, Object.freeze({ date, dayType, workingDay }));
  }
  const ordered: LeaveCalendarDay[] = [];
  let cursor = from;
  while (cursor <= to) {
    const day = byDate.get(cursor);
    if (day === undefined) {
      failCalendarIncomplete(cursor);
    }
    ordered.push(day);
    cursor = addDays(cursor, 1);
  }
  return Object.freeze(ordered);
}

function countHolidayDays(days: readonly LeaveCalendarDay[]): number {
  let count = 0;
  for (const day of days) {
    if (day.dayType === "Праздник") {
      count += 1;
    }
  }
  return count;
}

function countWorkingDays(days: readonly LeaveCalendarDay[]): number {
  let count = 0;
  for (const day of days) {
    if (day.workingDay) {
      count += 1;
    }
  }
  return count;
}

// ---------------------------------------------------------------------------
// Pure calculation helpers (dump formulas, independently testable)
// ---------------------------------------------------------------------------

/**
 * START_CONTRACT: resolveLeaveCalculationYearStart
 * INPUTS: A business date (today) and the employee hire date.
 * OUTPUTS: The start of the dump's calculation year: the hire month/day anniversary in the
 *          current or previous calendar year, or the fixed 1 August boundary for hires before
 *          2018-08-01, comparing months only as the BSL does.
 * ERRORS: LEAVEMANAGEMENT_INVALID_INPUT for a malformed date.
 * END_CONTRACT: resolveLeaveCalculationYearStart
 */
export function resolveLeaveCalculationYearStart(
  today: unknown,
  hireDate: unknown,
): string {
  const current = requireIsoDate(today, "today");
  const hire = requireIsoDate(hireDate, "hireDate");
  const currentParts = isoDateParts(current);
  if (hire < LEAVE_LEGACY_HIRE_BOUNDARY) {
    return currentParts.month < 8
      ? formatIsoDate(currentParts.year - 1, 8, 1)
      : formatIsoDate(currentParts.year, 8, 1);
  }
  const hireParts = isoDateParts(hire);
  const baseYear =
    currentParts.month < hireParts.month
      ? currentParts.year - 1
      : currentParts.year;
  return addDays(startOfMonth(baseYear, hireParts.month), hireParts.day - 1);
}

export interface LeaveAccrualInput {
  /** Whole calendar days between the calculation-year start and the business date. */
  readonly elapsedDays: number;
  /** Production-calendar Праздник days inside the elapsed window. */
  readonly holidayDays: number;
  readonly annualLeaveDays: number;
}

/**
 * START_CONTRACT: calculateAccruedLeaveDays
 * INPUTS: Elapsed calendar days, Праздник days and the annual entitlement.
 * OUTPUTS: The BSL Окр(((elapsed - holidays) * annual) / 351) result with exact integer
 *          arithmetic, rounding half away from zero. Negative elapsed windows are preserved.
 * ERRORS: LEAVEMANAGEMENT_INVALID_INPUT for non-integer or negative entitlement/holiday input.
 * END_CONTRACT: calculateAccruedLeaveDays
 */
export function calculateAccruedLeaveDays(input: LeaveAccrualInput): number {
  const record = requirementRecord(input, "accrual");
  const elapsedDays = requireInteger(
    record["elapsedDays"],
    "accrual.elapsedDays",
    -5_000_000,
    5_000_000,
  );
  const holidayDays = requireInteger(
    record["holidayDays"],
    "accrual.holidayDays",
    0,
    5_000_000,
  );
  const annualLeaveDays = requireInteger(
    record["annualLeaveDays"],
    "accrual.annualLeaveDays",
    1,
    366,
  );
  const numerator =
    BigInt(elapsedDays - holidayDays) * BigInt(annualLeaveDays);
  const denominator = BigInt(LEAVE_ACCRUAL_DIVISOR);
  const negative = numerator < 0n;
  const absolute = negative ? -numerator : numerator;
  const rounded = (2n * absolute + denominator) / (2n * denominator);
  return Number(negative ? -rounded : rounded);
}

/**
 * START_CONTRACT: calculatePayableLeaveDays
 * INPUTS: Requested whole days and the available balance.
 * OUTPUTS: Макс(Мин(requested, available), 0) exactly as the leave-sheet posting does.
 * ERRORS: LEAVEMANAGEMENT_INVALID_INPUT for non-integer input.
 * END_CONTRACT: calculatePayableLeaveDays
 */
export function calculatePayableLeaveDays(
  requestedDays: unknown,
  availableDays: unknown,
): number {
  const requested = requireInteger(
    requestedDays,
    "requestedDays",
    0,
    100_000,
  );
  const available = requireInteger(
    availableDays,
    "availableDays",
    -1_000_000,
    1_000_000,
  );
  return Math.max(Math.min(requested, available), 0);
}

// ---------------------------------------------------------------------------
// Transaction and persistence helpers
// ---------------------------------------------------------------------------

async function runInTransaction<TResult>(
  runtime: LeaveRuntime,
  operation: (transaction: LeaveTransaction) => Promise<TResult>,
): Promise<TResult> {
  try {
    const result = await runtime.transactions.run(operation);
    logSafely(
      runtime.logger,
      "info",
      `${LEAVE_LOG_MARKERS.commit} Transaction committed.`,
    );
    return result;
  } catch (error) {
    logSafely(
      runtime.logger,
      "info",
      `${LEAVE_LOG_MARKERS.rollback} Transaction rolled back.`,
    );
    if (isLeaveManagementError(error)) {
      throw error;
    }
    throw new LeaveManagementError(
      "LEAVEMANAGEMENT_TRANSACTION_FAILED",
      "The leave transaction failed and staged rows were discarded.",
      { cause: error },
    );
  }
}

async function loadRequest(
  transaction: LeaveTransaction,
  tenantId: string,
  requestId: string,
): Promise<LeaveRequest> {
  const record = await transaction.requests.findById(requestId);
  if (record === null || record.tenantId !== tenantId) {
    failNotFound("leave request");
  }
  return record;
}

async function loadEmployee(
  runtime: LeaveRuntime,
  tenantId: string,
  employeeId: string,
): Promise<LeaveEmployeeReference> {
  const reference = await runtime.employees.get({ tenantId, employeeId });
  if (reference === null) {
    failUnknownReference("employeeId", "employee");
  }
  return reference;
}

function assertEmployeeActive(reference: LeaveEmployeeReference): void {
  if (reference.isDeleted) {
    failPolicy(
      "A dismissed or deleted employee cannot receive a new leave request.",
      "employeeId",
      "employment-status",
    );
  }
}

function snapshotOf(record: LeaveRequest): LeaveRequestSnapshot {
  return Object.freeze({
    employeeId: record.employeeId,
    authorId: record.authorId,
    approverId: record.approverId,
    leaveKind: record.leaveKind,
    startDate: record.startDate,
    endDate: record.endDate,
    dayCount: record.dayCount,
    status: record.status,
    reason: record.reason,
    organizationRef: record.organizationRef,
    acceptedDays: record.acceptedDays,
    sourceNumber: record.sourceNumber,
    sourceUuid: record.sourceUuid,
    sourceKey: record.sourceKey,
    isDeleted: record.isDeleted,
    deletedAt: record.deletedAt,
    deletedBy: record.deletedBy,
  });
}

interface AppendHistoryInput {
  readonly tenantId: string;
  readonly recordId: string;
  readonly operation: LeaveWriteOperation;
  readonly actorId: string;
  readonly occurredAt: UtcTimestamp;
  readonly version: bigint;
  readonly before: LeaveRequestSnapshot | null;
  readonly after: LeaveRequestSnapshot;
}

async function appendHistory(
  runtime: LeaveRuntime,
  transaction: LeaveTransaction,
  input: AppendHistoryInput,
): Promise<LeaveHistoryEntry> {
  const existing = await transaction.history.listByRecord(
    input.tenantId,
    input.recordId,
  );
  const entry: LeaveHistoryEntry = Object.freeze({
    id: runtime.ids(),
    tenantId: input.tenantId,
    recordKind: "leave-request",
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

// ---------------------------------------------------------------------------
// Balance computation (shared by the three services)
// ---------------------------------------------------------------------------

async function computeBalance(
  runtime: LeaveRuntime,
  transaction: LeaveTransaction,
  tenantId: string,
  employeeId: string,
  asOf: string,
): Promise<LeaveBalance> {
  const employee = await loadEmployee(runtime, tenantId, employeeId);
  const hireDate = employee.hireDate;
  if (hireDate === null) {
    failInvalid(
      "employeeId",
      "must reference an employee with a hire date (ДатаПринятияНаРаботу).",
    );
  }
  const calculationYearStart = resolveLeaveCalculationYearStart(asOf, hireDate);
  const calculationYearEnd = addMonths(calculationYearStart, 12);
  const holidayDays =
    calculationYearStart <= asOf
      ? countHolidayDays(
          await requireCalendarRange(
            runtime,
            tenantId,
            calculationYearStart,
            asOf,
          ),
        )
      : 0;
  const elapsedDays = daysBetween(calculationYearStart, asOf);
  const accruedDays = calculateAccruedLeaveDays({
    elapsedDays,
    holidayDays,
    annualLeaveDays: runtime.settings.annualLeaveDays,
  });
  const movements = await transaction.movements.listByEmployeePeriod(
    tenantId,
    employeeId,
    calculationYearStart,
    calculationYearEnd,
  );
  let usedDays = 0;
  for (const movement of movements) {
    usedDays += movement.payableDays;
  }
  const balance: LeaveBalance = Object.freeze({
    employeeId,
    hireDate,
    asOf,
    calculationYearStart,
    calculationYearEnd,
    annualLeaveDays: runtime.settings.annualLeaveDays,
    elapsedDays,
    holidayDays,
    accruedDays,
    usedDays,
    availableDays: accruedDays - usedDays,
    movementCount: movements.length,
  });
  // START_BLOCK_CALCULATE_BALANCE
  logSafely(
    runtime.logger,
    "info",
    `${LEAVE_LOG_MARKERS.calculateBalance} Leave balance calculated.`,
  );
  // END_BLOCK_CALCULATE_BALANCE
  return balance;
}

// ---------------------------------------------------------------------------
// Ledger and notification helpers
// ---------------------------------------------------------------------------

interface PostMovementInput {
  readonly tenantId: string;
  readonly request: LeaveRequest;
  readonly actorId: string;
  readonly payableDays: number;
  readonly occurredAt: UtcTimestamp;
}

async function postLeaveMovement(
  runtime: LeaveRuntime,
  transaction: LeaveTransaction,
  input: PostMovementInput,
): Promise<LeaveMovement> {
  const movement: LeaveMovement = Object.freeze({
    id: runtime.ids(),
    tenantId: input.tenantId,
    employeeId: input.request.employeeId,
    requestId: input.request.id,
    kind: "leave",
    period: input.request.startDate,
    days: input.request.dayCount,
    payableDays: input.payableDays,
    reversalOfId: null,
    recorderId: input.actorId,
    recordedAt: input.occurredAt,
  });
  await transaction.movements.insert(movement);
  // START_BLOCK_POST_LEAVE
  logSafely(
    runtime.logger,
    "info",
    `${LEAVE_LOG_MARKERS.postLeave} Leave days posted to the balance ledger.`,
  );
  // END_BLOCK_POST_LEAVE
  return movement;
}

interface ReverseMovementInput {
  readonly tenantId: string;
  readonly original: LeaveMovement;
  readonly actorId: string;
  readonly occurredAt: UtcTimestamp;
}

async function reverseLeaveMovement(
  runtime: LeaveRuntime,
  transaction: LeaveTransaction,
  input: ReverseMovementInput,
): Promise<LeaveMovement> {
  const reversal: LeaveMovement = Object.freeze({
    id: runtime.ids(),
    tenantId: input.tenantId,
    employeeId: input.original.employeeId,
    requestId: input.original.requestId,
    kind: "reversal",
    period: input.original.period,
    days: -input.original.days,
    payableDays: -input.original.payableDays,
    reversalOfId: input.original.id,
    recorderId: input.actorId,
    recordedAt: input.occurredAt,
  });
  await transaction.movements.insert(reversal);
  // START_BLOCK_POST_LEAVE
  logSafely(
    runtime.logger,
    "info",
    `${LEAVE_LOG_MARKERS.postLeave} Leave movement reversal posted.`,
  );
  // END_BLOCK_POST_LEAVE
  return reversal;
}

interface EmitNotificationInput {
  readonly tenantId: string;
  readonly request: LeaveRequest;
  readonly kind: LeaveNotificationKind;
  readonly recipients: readonly LeaveNotificationRecipient[];
  readonly dedupeKey: string;
  readonly occurredAt: UtcTimestamp;
}

async function emitNotification(
  runtime: LeaveRuntime,
  transaction: LeaveTransaction,
  input: EmitNotificationInput,
): Promise<{ readonly notification: LeaveNotification; readonly created: boolean }> {
  const existing = await transaction.notifications.findByDedupeKey(
    input.tenantId,
    input.dedupeKey,
  );
  if (existing !== null) {
    return Object.freeze({ notification: existing, created: false });
  }
  const notification: LeaveNotification = Object.freeze({
    id: runtime.ids(),
    tenantId: input.tenantId,
    requestId: input.request.id,
    requestNumber: input.request.sourceNumber,
    employeeId: input.request.employeeId,
    kind: input.kind,
    recipients: Object.freeze(
      input.recipients.map((recipient) => Object.freeze({ ...recipient })),
    ),
    startDate: input.request.startDate,
    endDate: input.request.endDate,
    dedupeKey: input.dedupeKey,
    occurredAt: input.occurredAt,
    createdAt: input.occurredAt,
  });
  await transaction.notifications.insert(notification);
  await runtime.delivery.deliver(notification);
  // START_BLOCK_EMIT_NOTIFICATION
  logSafely(
    runtime.logger,
    "info",
    `${LEAVE_LOG_MARKERS.emitNotification} Notification recorded and delivered once.`,
  );
  // END_BLOCK_EMIT_NOTIFICATION
  return Object.freeze({ notification, created: true });
}

// ---------------------------------------------------------------------------
// Projections
// ---------------------------------------------------------------------------

function projectRequest(
  record: LeaveRequest,
  privileged: boolean,
): LeaveRequestView {
  const redacted: string[] = [];
  const organizationRef = privileged ? record.organizationRef : null;
  if (!privileged && record.organizationRef !== null) {
    redacted.push("organizationRef");
  }
  const sourceNumber = privileged ? record.sourceNumber : null;
  if (!privileged && record.sourceNumber !== null) {
    redacted.push("sourceNumber");
  }
  const sourceUuid = privileged ? record.sourceUuid : null;
  if (!privileged && record.sourceUuid !== null) {
    redacted.push("sourceUuid");
  }
  const sourceKey = privileged ? record.sourceKey : null;
  if (!privileged && record.sourceKey !== null) {
    redacted.push("sourceKey");
  }
  return Object.freeze({
    id: record.id,
    tenantId: record.tenantId,
    employeeId: record.employeeId,
    authorId: record.authorId,
    approverId: record.approverId,
    leaveKind: record.leaveKind,
    startDate: record.startDate,
    endDate: record.endDate,
    dayCount: record.dayCount,
    status: record.status,
    reason: record.reason,
    organizationRef,
    acceptedDays: record.acceptedDays,
    sourceNumber,
    sourceUuid,
    sourceKey,
    version: record.version,
    isDeleted: record.isDeleted,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    redactedFields: Object.freeze(redacted),
  });
}

function projectMovement(record: LeaveMovement): LeaveMovementView {
  return Object.freeze({
    id: record.id,
    requestId: record.requestId,
    employeeId: record.employeeId,
    kind: record.kind,
    period: record.period,
    days: record.days,
    payableDays: record.payableDays,
    reversalOfId: record.reversalOfId,
    recordedAt: record.recordedAt,
  });
}

function projectNotification(record: LeaveNotification): LeaveNotificationView {
  return Object.freeze({
    id: record.id,
    requestId: record.requestId,
    requestNumber: record.requestNumber,
    employeeId: record.employeeId,
    kind: record.kind,
    recipients: Object.freeze(
      record.recipients.map((recipient) => Object.freeze({ ...recipient })),
    ),
    startDate: record.startDate,
    endDate: record.endDate,
    occurredAt: record.occurredAt,
  });
}

// ---------------------------------------------------------------------------
// Input parsing
// ---------------------------------------------------------------------------

interface ParsedRequestFields {
  readonly employeeId: string | null;
  readonly leaveKind: LeaveKind;
  readonly startDate: string;
  readonly endDate: string;
  readonly reason: string | null;
  readonly approverId: string | null;
  readonly organizationRef: string | null;
  readonly sourceNumber: string | null;
  readonly sourceUuid: string | null;
  readonly sourceKey: string | null;
}

function parseLeaveKind(
  catalog: EnumCatalog,
  value: unknown,
  field: string,
): LeaveKind {
  const name = canonicalEnumName(catalog, LEAVE_KIND_ENUM, value, field);
  if (!LEAVE_KIND_SET.has(name)) {
    failInvalid(field, "must be a canonical Enum.ВидыОтпусков value.");
  }
  return name as LeaveKind;
}

function parseRequestFields(
  catalog: EnumCatalog,
  raw: unknown,
  requireSourceKey: boolean,
): ParsedRequestFields {
  const input = requirementRecord(raw, "input");
  const employeeId = present(input, "employeeId")
    ? requireId(input["employeeId"], "employeeId")
    : null;
  const leaveKind = parseLeaveKind(catalog, input["leaveKind"], "leaveKind");
  const startDate = requireIsoDate(input["startDate"], "startDate");
  const endDate = requireIsoDate(input["endDate"], "endDate");
  if (startDate > endDate) {
    failInvalid("startDate", "must not be after endDate.");
  }
  const reason = present(input, "reason")
    ? optionalText(input["reason"], "reason", 1000)
    : null;
  const approverId = present(input, "approverId")
    ? requireId(input["approverId"], "approverId")
    : null;
  const organizationRef = present(input, "organizationRef")
    ? nullableId(input["organizationRef"], "organizationRef")
    : null;
  const sourceNumber = present(input, "sourceNumber")
    ? optionalText(input["sourceNumber"], "sourceNumber", 64)
    : null;
  const sourceUuid = present(input, "sourceUuid")
    ? parseSourceUuid(input["sourceUuid"])
    : null;
  let sourceKey: string | null = null;
  if (present(input, "sourceKey") && input["sourceKey"] !== null) {
    sourceKey = requireText(input["sourceKey"], "sourceKey", 256);
  } else if (requireSourceKey) {
    failInvalid("sourceKey", "is required for an idempotent upsert.");
  }
  return Object.freeze({
    employeeId,
    leaveKind,
    startDate,
    endDate,
    reason,
    approverId,
    organizationRef,
    sourceNumber,
    sourceUuid,
    sourceKey,
  });
}

function parseSourceUuid(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (
    typeof value !== "string" ||
    !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(
      value,
    )
  ) {
    failInvalid("sourceUuid", "must be a UUID.");
  }
  return value.toLowerCase();
}

function parseStatus(value: unknown): LeaveRequestStatus {
  if (typeof value !== "string" || !LEAVE_REQUEST_STATUS_SET.has(value)) {
    failInvalid("filter.status", "must be a canonical leave status.");
  }
  return value as LeaveRequestStatus;
}

function parseRange(raw: unknown): {
  readonly from: string;
  readonly to: string;
  readonly employeeId: string | null;
} {
  const input = requirementRecord(raw, "range");
  const from = requireIsoDate(input["from"], "from");
  const to = requireIsoDate(input["to"], "to");
  if (from > to) {
    failInvalid("from", "must not be after to.");
  }
  const employeeId = present(input, "employeeId")
    ? requireId(input["employeeId"], "employeeId")
    : null;
  return Object.freeze({ from, to, employeeId });
}

function parseVersionInput(raw: unknown): {
  readonly requestId: string;
  readonly expectedVersion: bigint;
} {
  const input = requirementRecord(raw, "input");
  const requestId = requireId(input["requestId"], "requestId");
  const expectedVersion = requireExpectedVersion(input["expectedVersion"]);
  return Object.freeze({ requestId, expectedVersion });
}

function parseDays(value: unknown): number {
  if (typeof value === "bigint") {
    if (value < 0n || value > 100_000n) {
      failInvalid("days", "must be between 0 and 100000.");
    }
    return Number(value);
  }
  return requireInteger(value, "days", 0, 100_000);
}

// ---------------------------------------------------------------------------
// Request write helpers
// ---------------------------------------------------------------------------

interface InsertRequestInput {
  readonly tenantId: string;
  readonly employeeId: string;
  readonly authorId: string;
  readonly approverId: string;
  readonly leaveKind: LeaveKind;
  readonly startDate: string;
  readonly endDate: string;
  readonly reason: string | null;
  readonly organizationRef: string | null;
  readonly acceptedDays: number;
  readonly sourceNumber: string | null;
  readonly sourceUuid: string | null;
  readonly sourceKey: string | null;
  readonly status: LeaveRequestStatus;
  readonly occurredAt: UtcTimestamp;
}

async function insertRequest(
  runtime: LeaveRuntime,
  transaction: LeaveTransaction,
  actor: LeaveActor,
  input: InsertRequestInput,
): Promise<{ readonly record: LeaveRequest; readonly entry: LeaveHistoryEntry }> {
  const record: LeaveRequest = Object.freeze({
    id: runtime.ids(),
    tenantId: input.tenantId,
    employeeId: input.employeeId,
    authorId: input.authorId,
    approverId: input.approverId,
    leaveKind: input.leaveKind,
    startDate: input.startDate,
    endDate: input.endDate,
    dayCount: daysBetween(input.startDate, input.endDate) + 1,
    status: input.status,
    reason: input.reason,
    organizationRef: input.organizationRef,
    acceptedDays: input.acceptedDays,
    sourceNumber: input.sourceNumber,
    sourceUuid: input.sourceUuid,
    sourceKey: input.sourceKey,
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    version: 1n,
    createdAt: input.occurredAt,
    updatedAt: input.occurredAt,
  });
  await transaction.requests.insert(record);
  // START_BLOCK_VALIDATE_REQUEST
  logSafely(
    runtime.logger,
    "info",
    `${LEAVE_LOG_MARKERS.validateRequest} Leave request validated and created.`,
  );
  // END_BLOCK_VALIDATE_REQUEST
  const entry = await appendHistory(runtime, transaction, {
    tenantId: input.tenantId,
    recordId: record.id,
    operation: "create",
    actorId: actor.id,
    occurredAt: input.occurredAt,
    version: record.version,
    before: null,
    after: snapshotOf(record),
  });
  return Object.freeze({ record, entry });
}

function assertEditable(record: LeaveRequest): void {
  if (record.status !== "draft" && record.status !== "approval") {
    failPolicy(
      "Only a draft or in-approval leave request may be edited.",
      "status",
      "state",
    );
  }
}

function equalRequestFields(
  left: LeaveRequestContent,
  right: LeaveRequestContent,
): boolean {
  return (
    left.employeeId === right.employeeId &&
    left.authorId === right.authorId &&
    left.approverId === right.approverId &&
    left.leaveKind === right.leaveKind &&
    left.startDate === right.startDate &&
    left.endDate === right.endDate &&
    left.dayCount === right.dayCount &&
    left.reason === right.reason &&
    left.organizationRef === right.organizationRef &&
    left.sourceNumber === right.sourceNumber &&
    left.sourceUuid === right.sourceUuid &&
    left.sourceKey === right.sourceKey &&
    left.isDeleted === right.isDeleted &&
    left.deletedAt === right.deletedAt &&
    left.deletedBy === right.deletedBy
  );
}

async function resolveApprover(
  parsed: ParsedRequestFields,
  employee: LeaveEmployeeReference,
): Promise<string> {
  const approverId = parsed.approverId ?? employee.leaveApproverId;
  if (approverId === null) {
    failInvalid(
      "approverId",
      "must identify the designated leave approver (СогласующийОтпуска).",
    );
  }
  return approverId;
}

// ---------------------------------------------------------------------------
// Leave request service
// ---------------------------------------------------------------------------

function createLeaveRequestService(runtime: LeaveRuntime): LeaveRequestService {
  const buildDraft = async (
    actor: LeaveActor,
    transaction: LeaveTransaction,
    tenantId: string,
    employeeId: string,
    parsed: ParsedRequestFields,
    occurredAt: UtcTimestamp,
  ): Promise<Omit<InsertRequestInput, "status" | "authorId">> => {
    const employee = await loadEmployee(runtime, tenantId, employeeId);
    assertEmployeeActive(employee);
    if (
      parsed.approverId !== null &&
      parsed.approverId !== employee.leaveApproverId &&
      !hasFullRights(actor)
    ) {
      failPolicy(
        "Only a user:manage actor may change the designated leave approver.",
        "approverId",
        "field-authority",
      );
    }
    const approverId = await resolveApprover(parsed, employee);
    const asOf = occurredAt.slice(0, 10);
    const balance = await computeBalance(
      runtime,
      transaction,
      tenantId,
      employeeId,
      asOf,
    );
    // The production calendar is the authoritative working-day source for the interval.
    await requireCalendarRange(
      runtime,
      tenantId,
      parsed.startDate,
      parsed.endDate,
    );
    return Object.freeze({
      tenantId,
      employeeId,
      approverId,
      leaveKind: parsed.leaveKind,
      startDate: parsed.startDate,
      endDate: parsed.endDate,
      reason: parsed.reason,
      organizationRef: parsed.organizationRef,
      acceptedDays: balance.availableDays,
      sourceNumber: parsed.sourceNumber,
      sourceUuid: parsed.sourceUuid,
      sourceKey: parsed.sourceKey,
      occurredAt,
    });
  };

  const create: LeaveRequestService["create"] = async (rawActor, rawInput) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const parsed = parseRequestFields(
      runtime.enumCatalog,
      rawInput,
      false,
    );
    const employeeId = parsed.employeeId ?? actorEmployeeId(actor);
    assertEmployeeWrite(actor, employeeId);
    return runInTransaction(runtime, async (transaction) => {
      const occurredAt = requireTimestamp(runtime.clock.now(), "clock.now()");
      const draft = await buildDraft(
        actor,
        transaction,
        tenantId,
        employeeId,
        parsed,
        occurredAt,
      );
      const inserted = await insertRequest(runtime, transaction, actor, {
        ...draft,
        authorId: actorEmployeeOrTarget(actor, employeeId),
        status: initialStatusFor(actor),
      });
      return Object.freeze({
        request: projectRequest(inserted.record, isPrivileged(actor)),
        history: inserted.entry,
        changed: true,
      });
    });
  };

  const update: LeaveRequestService["update"] = async (rawActor, rawInput) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const input = requirementRecord(rawInput, "input");
    const requestId = requireId(input["requestId"], "requestId");
    const expectedVersion = requireExpectedVersion(input["expectedVersion"]);
    const patch = requirementRecord(input["patch"], "patch");
    return runInTransaction(runtime, async (transaction) => {
      const request = await loadRequest(transaction, tenantId, requestId);
      if (request.isDeleted) {
        failNotFound("leave request");
      }
      assertRequestWrite(actor, request);
      assertEditable(request);
      if (request.version !== expectedVersion) {
        failVersionConflict(
          "leave request",
          expectedVersion,
          request.version,
        );
      }
      const occurredAt = requireTimestamp(runtime.clock.now(), "clock.now()");
      const nextLeaveKind = present(patch, "leaveKind")
        ? parseLeaveKind(
            runtime.enumCatalog,
            patch["leaveKind"],
            "patch.leaveKind",
          )
        : request.leaveKind;
      const nextStartDate = present(patch, "startDate")
        ? requireIsoDate(patch["startDate"], "patch.startDate")
        : request.startDate;
      const nextEndDate = present(patch, "endDate")
        ? requireIsoDate(patch["endDate"], "patch.endDate")
        : request.endDate;
      if (nextStartDate > nextEndDate) {
        failInvalid("patch.startDate", "must not be after patch.endDate.");
      }
      const nextReason = present(patch, "reason")
        ? optionalText(patch["reason"], "patch.reason", 1000)
        : request.reason;
      const nextOrganizationRef = present(patch, "organizationRef")
        ? nullableId(patch["organizationRef"], "patch.organizationRef")
        : request.organizationRef;
      const nextSourceNumber = present(patch, "sourceNumber")
        ? optionalText(patch["sourceNumber"], "patch.sourceNumber", 64)
        : request.sourceNumber;
      const nextSourceUuid = present(patch, "sourceUuid")
        ? parseSourceUuid(patch["sourceUuid"])
        : request.sourceUuid;
      let nextApproverId = request.approverId;
      if (present(patch, "approverId")) {
        const approverId = requireId(patch["approverId"], "patch.approverId");
        if (approverId !== request.approverId) {
          requireFullRights(actor);
        }
        nextApproverId = approverId;
      }
      if (
        nextOrganizationRef !== request.organizationRef ||
        nextSourceNumber !== request.sourceNumber ||
        nextSourceUuid !== request.sourceUuid
      ) {
        requireFullRights(actor);
      }
      const datesChanged =
        nextStartDate !== request.startDate || nextEndDate !== request.endDate;
      if (datesChanged) {
        await requireCalendarRange(
          runtime,
          tenantId,
          nextStartDate,
          nextEndDate,
        );
      }
      const acceptedDays = datesChanged
        ? (
            await computeBalance(
              runtime,
              transaction,
              tenantId,
              request.employeeId,
              occurredAt.slice(0, 10),
            )
          ).availableDays
        : request.acceptedDays;
      const next: LeaveRequest = Object.freeze({
        ...request,
        leaveKind: nextLeaveKind,
        startDate: nextStartDate,
        endDate: nextEndDate,
        dayCount: daysBetween(nextStartDate, nextEndDate) + 1,
        reason: nextReason,
        approverId: nextApproverId,
        organizationRef: nextOrganizationRef,
        acceptedDays,
        sourceNumber: nextSourceNumber,
        sourceUuid: nextSourceUuid,
        version: request.version + 1n,
        updatedAt: occurredAt,
      });
      if (equalRequestFields(request, next)) {
        return Object.freeze({
          request: projectRequest(request, isPrivileged(actor)),
          history: null,
          changed: false,
        });
      }
      await transaction.requests.save(next, request.version);
      const entry = await appendHistory(runtime, transaction, {
        tenantId,
        recordId: request.id,
        operation: "update",
        actorId: actor.id,
        occurredAt,
        version: next.version,
        before: snapshotOf(request),
        after: snapshotOf(next),
      });
      return Object.freeze({
        request: projectRequest(next, isPrivileged(actor)),
        history: entry,
        changed: true,
      });
    });
  };

  const upsert: LeaveRequestService["upsert"] = async (rawActor, rawInput) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const parsed = parseRequestFields(runtime.enumCatalog, rawInput, true);
    const employeeId = parsed.employeeId ?? actorEmployeeId(actor);
    const sourceKey = parsed.sourceKey;
    if (sourceKey === null) {
      failInvalid("sourceKey", "is required for an idempotent upsert.");
    }
    assertEmployeeWrite(actor, employeeId);
    return runInTransaction(runtime, async (transaction) => {
      const existing = await transaction.requests.findBySourceKey(
        tenantId,
        sourceKey,
      );
      const occurredAt = requireTimestamp(runtime.clock.now(), "clock.now()");
      if (existing === null) {
        const draft = await buildDraft(
          actor,
          transaction,
          tenantId,
          employeeId,
          parsed,
          occurredAt,
        );
        const inserted = await insertRequest(runtime, transaction, actor, {
          ...draft,
          authorId: actorEmployeeOrTarget(actor, employeeId),
          status: initialStatusFor(actor),
        });
        return Object.freeze({
          request: projectRequest(inserted.record, isPrivileged(actor)),
          history: inserted.entry,
          changed: true,
          created: true,
        });
      }
      if (existing.employeeId !== employeeId) {
        failDuplicateSource();
      }
      if (existing.isDeleted) {
        failNotFound("leave request");
      }
      assertEditable(existing);
      const employee = await loadEmployee(runtime, tenantId, employeeId);
      if (
        parsed.approverId !== null &&
        parsed.approverId !== employee.leaveApproverId &&
        !hasFullRights(actor)
      ) {
        failPolicy(
          "Only a user:manage actor may change the designated leave approver.",
          "approverId",
          "field-authority",
        );
      }
      const approverId = await resolveApprover(parsed, employee);
      const candidate: LeaveRequestContent = Object.freeze({
        employeeId,
        authorId: existing.authorId,
        approverId,
        leaveKind: parsed.leaveKind,
        startDate: parsed.startDate,
        endDate: parsed.endDate,
        dayCount: daysBetween(parsed.startDate, parsed.endDate) + 1,
        status: existing.status,
        reason: parsed.reason,
        organizationRef: parsed.organizationRef,
        acceptedDays: existing.acceptedDays,
        sourceNumber: parsed.sourceNumber,
        sourceUuid: parsed.sourceUuid,
        sourceKey,
        isDeleted: existing.isDeleted,
        deletedAt: existing.deletedAt,
        deletedBy: existing.deletedBy,
      });
      if (equalRequestFields(existing, candidate)) {
        logSafely(
          runtime.logger,
          "info",
          `${LEAVE_LOG_MARKERS.upsertRequest} Idempotent leave upsert replayed without changes.`,
        );
        return Object.freeze({
          request: projectRequest(existing, isPrivileged(actor)),
          history: null,
          changed: false,
          created: false,
        });
      }
      if (
        parsed.startDate !== existing.startDate ||
        parsed.endDate !== existing.endDate
      ) {
        await requireCalendarRange(
          runtime,
          tenantId,
          parsed.startDate,
          parsed.endDate,
        );
      }
      const next: LeaveRequest = Object.freeze({
        ...existing,
        approverId,
        leaveKind: parsed.leaveKind,
        startDate: parsed.startDate,
        endDate: parsed.endDate,
        dayCount: candidate.dayCount,
        reason: parsed.reason,
        organizationRef: parsed.organizationRef,
        acceptedDays:
          parsed.startDate !== existing.startDate ||
          parsed.endDate !== existing.endDate
            ? (
                await computeBalance(
                  runtime,
                  transaction,
                  tenantId,
                  employeeId,
                  occurredAt.slice(0, 10),
                )
              ).availableDays
            : existing.acceptedDays,
        sourceNumber: parsed.sourceNumber,
        sourceUuid: parsed.sourceUuid,
        version: existing.version + 1n,
        updatedAt: occurredAt,
      });
      await transaction.requests.save(next, existing.version);
      const entry = await appendHistory(runtime, transaction, {
        tenantId,
        recordId: existing.id,
        operation: "upsert",
        actorId: actor.id,
        occurredAt,
        version: next.version,
        before: snapshotOf(existing),
        after: snapshotOf(next),
      });
      logSafely(
        runtime.logger,
        "info",
        `${LEAVE_LOG_MARKERS.upsertRequest} Leave upsert applied a changed payload.`,
      );
      return Object.freeze({
        request: projectRequest(next, isPrivileged(actor)),
        history: entry,
        changed: true,
        created: false,
      });
    });
  };

  const submit: LeaveRequestService["submit"] = async (rawActor, rawInput) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const input = parseVersionInput(rawInput);
    return runInTransaction(runtime, async (transaction) => {
      const request = await loadRequest(transaction, tenantId, input.requestId);
      if (request.isDeleted) {
        failNotFound("leave request");
      }
      assertRequestWrite(actor, request);
      assertVersionAndTransition(request, input.expectedVersion, "approval");
      const occurredAt = requireTimestamp(runtime.clock.now(), "clock.now()");
      const next: LeaveRequest = Object.freeze({
        ...request,
        status: "approval",
        version: request.version + 1n,
        updatedAt: occurredAt,
      });
      await transaction.requests.save(next, request.version);
      const entry = await appendHistory(runtime, transaction, {
        tenantId,
        recordId: next.id,
        operation: "submit",
        actorId: actor.id,
        occurredAt,
        version: next.version,
        before: snapshotOf(request),
        after: snapshotOf(next),
      });
      logSafely(
        runtime.logger,
        "info",
        `${LEAVE_LOG_MARKERS.applyTransition} Status transition ${request.status} -> approval (submit).`,
      );
      return Object.freeze({
        request: projectRequest(next, isPrivileged(actor)),
        history: entry,
        changed: true,
      });
    });
  };

  const approve: LeaveRequestService["approve"] = async (rawActor, rawInput) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const input = parseVersionInput(rawInput);
    return runInTransaction(runtime, async (transaction) => {
      const request = await loadRequest(transaction, tenantId, input.requestId);
      if (request.isDeleted) {
        failNotFound("leave request");
      }
      assertApproverAuthority(actor, request);
      assertVersionAndTransition(request, input.expectedVersion, "approved");
      const occurredAt = requireTimestamp(runtime.clock.now(), "clock.now()");
      const asOf = occurredAt.slice(0, 10);
      const balance = await computeBalance(
        runtime,
        transaction,
        tenantId,
        request.employeeId,
        asOf,
      );
      const payableDays = calculatePayableLeaveDays(
        request.dayCount,
        balance.availableDays,
      );
      const next: LeaveRequest = Object.freeze({
        ...request,
        status: "approved",
        version: request.version + 1n,
        updatedAt: occurredAt,
      });
      await transaction.requests.save(next, request.version);
      const movement = await postLeaveMovement(runtime, transaction, {
        tenantId,
        request: next,
        actorId: actor.id,
        payableDays,
        occurredAt,
      });
      const entry = await appendHistory(runtime, transaction, {
        tenantId,
        recordId: next.id,
        operation: "approve",
        actorId: actor.id,
        occurredAt,
        version: next.version,
        before: snapshotOf(request),
        after: snapshotOf(next),
      });
      const emitted = await emitNotification(runtime, transaction, {
        tenantId,
        request: next,
        kind: "leave-approved",
        recipients: Object.freeze([
          Object.freeze({ kind: "employee" as const, ref: next.employeeId }),
        ]),
        dedupeKey: `${next.id}:leave-approved:v${next.version}`,
        occurredAt,
      });
      const balanceAfter = await computeBalance(
        runtime,
        transaction,
        tenantId,
        next.employeeId,
        asOf,
      );
      const insufficiency: LeaveBalanceInsufficiency | null =
        payableDays < next.dayCount
          ? Object.freeze({
              code: "LEAVEMANAGEMENT_INSUFFICIENT_BALANCE" as const,
              requestedDays: next.dayCount,
              availableDays: balance.availableDays,
              shortfallDays: next.dayCount - balance.availableDays,
            })
          : null;
      // START_BLOCK_APPLY_TRANSITION
      logSafely(
        runtime.logger,
        "info",
        `${LEAVE_LOG_MARKERS.applyTransition} Status transition ${request.status} -> approved (approve).`,
      );
      // END_BLOCK_APPLY_TRANSITION
      return Object.freeze({
        request: projectRequest(next, isPrivileged(actor)),
        history: entry,
        changed: true,
        movement: projectMovement(movement),
        notification: projectNotification(emitted.notification),
        balanceAfter,
        insufficiency,
      });
    });
  };

  const reject: LeaveRequestService["reject"] = async (rawActor, rawInput) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const input = parseVersionInput(rawInput);
    return runInTransaction(runtime, async (transaction) => {
      const request = await loadRequest(transaction, tenantId, input.requestId);
      if (request.isDeleted) {
        failNotFound("leave request");
      }
      assertApproverAuthority(actor, request);
      assertVersionAndTransition(request, input.expectedVersion, "rejected");
      const occurredAt = requireTimestamp(runtime.clock.now(), "clock.now()");
      const next: LeaveRequest = Object.freeze({
        ...request,
        status: "rejected",
        version: request.version + 1n,
        updatedAt: occurredAt,
      });
      await transaction.requests.save(next, request.version);
      const entry = await appendHistory(runtime, transaction, {
        tenantId,
        recordId: next.id,
        operation: "reject",
        actorId: actor.id,
        occurredAt,
        version: next.version,
        before: snapshotOf(request),
        after: snapshotOf(next),
      });
      logSafely(
        runtime.logger,
        "info",
        `${LEAVE_LOG_MARKERS.applyTransition} Status transition ${request.status} -> rejected (reject).`,
      );
      return Object.freeze({
        request: projectRequest(next, isPrivileged(actor)),
        history: entry,
        changed: true,
      });
    });
  };

// ---------------------------------------------------------------------------
// Leave balance service
// ---------------------------------------------------------------------------

  const revoke: LeaveRequestService["revoke"] = async (rawActor, rawInput) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const input = parseVersionInput(rawInput);
    return runInTransaction(runtime, async (transaction) => {
      const request = await loadRequest(transaction, tenantId, input.requestId);
      if (request.isDeleted) {
        failNotFound("leave request");
      }
      assertRevocationAuthority(actor, request);
      assertVersionAndTransition(request, input.expectedVersion, "revoked");
      const occurredAt = requireTimestamp(runtime.clock.now(), "clock.now()");
      const asOf = occurredAt.slice(0, 10);
      if (
        daysBetween(asOf, request.startDate) <=
          runtime.settings.revokeLeadDays &&
        !hasFullRights(actor)
      ) {
        failPolicy(
          `A leave request may only be revoked more than ${runtime.settings.revokeLeadDays} calendar days before its start.`,
          "startDate",
          "revocation-lead",
        );
      }
      let reversal: LeaveMovement | null = null;
      if (request.status === "approved") {
        const movements = await transaction.movements.listByRequest(
          tenantId,
          request.id,
        );
        const posted = movements.filter(
          (movement) => movement.kind === "leave",
        );
        const alreadyReversed = movements.some(
          (movement) => movement.kind === "reversal",
        );
        if (posted.length !== 1 || alreadyReversed) {
          failPolicy(
            "The approved leave request does not have exactly one unreversed balance movement.",
            "ledger",
            "ledger-state",
          );
        }
        const original = posted[0];
        if (original === undefined) {
          failPolicy(
            "The approved leave request has no balance movement to reverse.",
            "ledger",
            "ledger-state",
          );
        }
        reversal = await reverseLeaveMovement(runtime, transaction, {
          tenantId,
          original,
          actorId: actor.id,
          occurredAt,
        });
      }
      const next: LeaveRequest = Object.freeze({
        ...request,
        status: "revoked",
        version: request.version + 1n,
        updatedAt: occurredAt,
      });
      await transaction.requests.save(next, request.version);
      const entry = await appendHistory(runtime, transaction, {
        tenantId,
        recordId: next.id,
        operation: "revoke",
        actorId: actor.id,
        occurredAt,
        version: next.version,
        before: snapshotOf(request),
        after: snapshotOf(next),
      });
      const emitted = await emitNotification(runtime, transaction, {
        tenantId,
        request: next,
        kind: "leave-revoked",
        recipients: runtime.settings.revocationRecipients,
        dedupeKey: `${next.id}:leave-revoked:v${next.version}`,
        occurredAt,
      });
      const balanceAfter = await computeBalance(
        runtime,
        transaction,
        tenantId,
        next.employeeId,
        asOf,
      );
      logSafely(
        runtime.logger,
        "info",
        `${LEAVE_LOG_MARKERS.applyTransition} Status transition ${request.status} -> revoked (revoke).`,
      );
      return Object.freeze({
        request: projectRequest(next, isPrivileged(actor)),
        history: entry,
        changed: true,
        reversal: reversal === null ? null : projectMovement(reversal),
        notification: projectNotification(emitted.notification),
        balanceAfter,
      });
    });
  };

  const softDelete: LeaveRequestService["softDelete"] = async (
    rawActor,
    rawInput,
  ) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    requireFullRights(actor);
    const input = parseVersionInput(rawInput);
    return runInTransaction(runtime, async (transaction) => {
      const request = await loadRequest(transaction, tenantId, input.requestId);
      if (request.isDeleted) {
        return Object.freeze({
          request: projectRequest(request, isPrivileged(actor)),
          history: null,
          changed: false,
        });
      }
      assertEditable(request);
      if (request.version !== input.expectedVersion) {
        failVersionConflict(
          "leave request",
          input.expectedVersion,
          request.version,
        );
      }
      const occurredAt = requireTimestamp(runtime.clock.now(), "clock.now()");
      const next: LeaveRequest = Object.freeze({
        ...request,
        isDeleted: true,
        deletedAt: occurredAt,
        deletedBy: actor.id,
        version: request.version + 1n,
        updatedAt: occurredAt,
      });
      await transaction.requests.save(next, request.version);
      const entry = await appendHistory(runtime, transaction, {
        tenantId,
        recordId: next.id,
        operation: "soft-delete",
        actorId: actor.id,
        occurredAt,
        version: next.version,
        before: snapshotOf(request),
        after: snapshotOf(next),
      });
      return Object.freeze({
        request: projectRequest(next, isPrivileged(actor)),
        history: entry,
        changed: true,
      });
    });
  };

  const get: LeaveRequestService["get"] = async (rawActor, rawRequestId) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const requestId = requireId(rawRequestId, "requestId");
    return runInTransaction(runtime, async (transaction) => {
      const record = await loadRequest(transaction, tenantId, requestId);
      if (record.isDeleted && !isPrivileged(actor)) {
        failNotFound("leave request");
      }
      assertRequestRead(actor, record);
      return projectRequest(record, isPrivileged(actor));
    });
  };

  const list: LeaveRequestService["list"] = async (rawActor, filter) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const filterRecord: Readonly<Record<string, unknown>> =
      filter === undefined
        ? Object.freeze({})
        : requirementRecord(filter, "filter");
    const employeeIdFilter = present(filterRecord, "employeeId")
      ? requireId(filterRecord["employeeId"], "filter.employeeId")
      : null;
    const statusFilter = present(filterRecord, "status")
      ? parseStatus(filterRecord["status"])
      : null;
    const from = present(filterRecord, "from")
      ? requireIsoDate(filterRecord["from"], "filter.from")
      : null;
    const to = present(filterRecord, "to")
      ? requireIsoDate(filterRecord["to"], "filter.to")
      : null;
    if (from !== null && to !== null && from > to) {
      failInvalid("filter.from", "must not be after filter.to.");
    }
    const includeDeleted = present(filterRecord, "includeDeleted")
      ? requireBoolean(
          filterRecord["includeDeleted"],
          "filter.includeDeleted",
        )
      : false;
    const privileged = isPrivileged(actor);
    const targetEmployeeId =
      employeeIdFilter ?? (privileged ? null : actorEmployeeId(actor));
    if (targetEmployeeId !== null) {
      assertBalanceRead(actor, targetEmployeeId);
    } else if (!privileged) {
      failPolicy(
        "Listing an entire tenant's leave requests requires canonical user:manage or payroll:read.",
        "permission",
        "row-scope",
      );
    }
    if (includeDeleted && !privileged) {
      failPolicy(
        "Listing deleted leave requests requires canonical user:manage or payroll:read.",
        "permission",
        "include-deleted",
      );
    }
    return runInTransaction(runtime, async (transaction) => {
      const records =
        targetEmployeeId === null
          ? await transaction.requests.listByTenant(tenantId)
          : await transaction.requests.listByEmployee(
              tenantId,
              targetEmployeeId,
            );
      const views: LeaveRequestView[] = [];
      for (const record of records) {
        if (!privileged && record.isDeleted) {
          continue;
        }
        if (!includeDeleted && record.isDeleted) {
          continue;
        }
        if (statusFilter !== null && record.status !== statusFilter) {
          continue;
        }
        if (from !== null && record.endDate < from) {
          continue;
        }
        if (to !== null && record.startDate > to) {
          continue;
        }
        if (
          targetEmployeeId !== null &&
          record.employeeId !== targetEmployeeId
        ) {
          continue;
        }
        views.push(projectRequest(record, privileged));
      }
      views.sort((left, right) => {
        if (left.startDate !== right.startDate) {
          return left.startDate < right.startDate ? -1 : 1;
        }
        return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
      });
      return Object.freeze(views);
    });
  };

  const history: LeaveRequestService["history"] = async (
    rawActor,
    rawRequestId,
  ) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    assertHistoryRead(actor);
    const requestId = requireId(rawRequestId, "requestId");
    return runInTransaction(runtime, async (transaction) => {
      await loadRequest(transaction, tenantId, requestId);
      const entries = await transaction.history.listByRecord(
        tenantId,
        requestId,
      );
      return Object.freeze([...entries]);
    });
  };

  return Object.freeze({
    create,
    update,
    upsert,
    submit,
    approve,
    reject,
    revoke,
    softDelete,
    get,
    list,
    history,
  });
}

function createLeaveBalanceService(runtime: LeaveRuntime): LeaveBalanceService {
  const calculate: LeaveBalanceService["calculate"] = async (
    rawActor,
    rawInput,
  ) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    logSafely(
      runtime.logger,
      "info",
      `${LEAVE_LOG_MARKERS.calculateBalance} Leave balance requested.`,
    );
    const record: Readonly<Record<string, unknown>> =
      rawInput === undefined ? Object.freeze({}) : requirementRecord(rawInput, "input");
    const employeeId = present(record, "employeeId")
      ? requireId(record["employeeId"], "employeeId")
      : actorEmployeeId(actor);
    const asOf = present(record, "asOf")
      ? requireIsoDate(record["asOf"], "asOf")
      : businessDate(runtime.clock);
    assertBalanceRead(actor, employeeId);
    return runInTransaction(runtime, async (transaction) =>
      computeBalance(runtime, transaction, tenantId, employeeId, asOf),
    );
  };

  const check: LeaveBalanceService["check"] = async (rawActor, rawInput) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const input = requirementRecord(rawInput, "input");
    const employeeId = present(input, "employeeId")
      ? requireId(input["employeeId"], "employeeId")
      : actorEmployeeId(actor);
    const requestedDays = parseDays(input["days"]);
    const asOf = present(input, "asOf")
      ? requireIsoDate(input["asOf"], "asOf")
      : businessDate(runtime.clock);
    assertBalanceRead(actor, employeeId);
    return runInTransaction(runtime, async (transaction) => {
      const balance = await computeBalance(
        runtime,
        transaction,
        tenantId,
        employeeId,
        asOf,
      );
      if (requestedDays <= balance.availableDays) {
        return Object.freeze({
          sufficient: true as const,
          requestedDays,
          balance,
        });
      }
      return Object.freeze({
        sufficient: false as const,
        requestedDays,
        balance,
        insufficiency: Object.freeze({
          code: "LEAVEMANAGEMENT_INSUFFICIENT_BALANCE" as const,
          requestedDays,
          availableDays: balance.availableDays,
          shortfallDays: requestedDays - balance.availableDays,
        }),
      });
    });
  };

  return Object.freeze({ calculate, check });
}

// ---------------------------------------------------------------------------
// Leave sheet service
// ---------------------------------------------------------------------------

async function computeWorkingDays(
  runtime: LeaveRuntime,
  tenantId: string,
  from: string,
  to: string,
): Promise<readonly LeaveCalendarDay[]> {
  return requireCalendarRange(runtime, tenantId, from, to);
}

async function computeMinutes(
  runtime: LeaveRuntime,
  tenantId: string,
  employeeId: string,
  days: readonly LeaveCalendarDay[],
): Promise<{ readonly minutes: number; readonly complete: boolean }> {
  let minutes = 0;
  let complete = true;
  for (const day of days) {
    if (!day.workingDay) {
      continue;
    }
    const value = await runtime.workTime.plannedMinutes({
      tenantId,
      employeeId,
      date: day.date,
    });
    if (value === null) {
      complete = false;
      continue;
    }
    minutes += requireInteger(value, "plannedMinutes", 0, 1440);
  }
  return Object.freeze({ minutes, complete });
}

function createLeaveSheetService(runtime: LeaveRuntime): LeaveSheetService {
  const sheet: LeaveSheetService["sheet"] = async (rawActor, rawRange) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const range = parseRange(rawRange);
    if (range.employeeId === null) {
      if (!isPrivileged(actor)) {
        failPolicy(
          "A tenant-wide leave sheet requires canonical user:manage or payroll:read.",
          "permission",
          "row-scope",
        );
      }
    } else {
      assertBalanceRead(actor, range.employeeId);
    }
    return runInTransaction(runtime, async (transaction) => {
      const records = await transaction.requests.listByTenant(tenantId);
      const selected = records.filter((record) => {
        if (record.isDeleted) {
          return false;
        }
        if (record.status === "rejected" || record.status === "revoked") {
          return false;
        }
        if (range.employeeId !== null && record.employeeId !== range.employeeId) {
          return false;
        }
        return record.startDate <= range.to && record.endDate >= range.from;
      });
      selected.sort((left, right) => {
        if (left.employeeId !== right.employeeId) {
          return left.employeeId < right.employeeId ? -1 : 1;
        }
        if (left.startDate !== right.startDate) {
          return left.startDate < right.startDate ? -1 : 1;
        }
        return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
      });
      const grouped = new Map<string, LeavePeriodView[]>();
      for (const record of selected) {
        const days = await computeWorkingDays(
          runtime,
          tenantId,
          record.startDate,
          record.endDate,
        );
        const view: LeavePeriodView = Object.freeze({
          requestId: record.id,
          requestNumber: isPrivileged(actor) ? record.sourceNumber : null,
          employeeId: record.employeeId,
          leaveKind: record.leaveKind,
          startDate: record.startDate,
          endDate: record.endDate,
          status: record.status,
          dayCount: record.dayCount,
          workingDayCount: countWorkingDays(days),
        });
        const bucket = grouped.get(record.employeeId);
        if (bucket === undefined) {
          grouped.set(record.employeeId, [view]);
        } else {
          bucket.push(view);
        }
      }
      const employees: LeaveEmployeePeriods[] = [];
      for (const employeeId of [...grouped.keys()].sort()) {
        employees.push(
          Object.freeze({
            employeeId,
            periods: Object.freeze(grouped.get(employeeId) ?? []),
          }),
        );
      }
      logSafely(
        runtime.logger,
        "info",
        `${LEAVE_LOG_MARKERS.projectSheet} Leave sheet projected.`,
      );
      return Object.freeze({
        from: range.from,
        to: range.to,
        employees: Object.freeze(employees),
      });
    });
  };

  const payrollProjection: LeaveSheetService["payrollProjection"] = async (
    rawActor,
    rawRange,
  ) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    if (!isPrivileged(actor)) {
      failPolicy(
        "The payroll leave projection requires canonical user:manage or payroll:read.",
        "permission",
        "row-scope",
      );
    }
    const range = parseRange(rawRange);
    const asOf = businessDate(runtime.clock);
    return runInTransaction(runtime, async (transaction) => {
      const records = await transaction.requests.listByTenant(tenantId);
      const lines: LeavePayrollLine[] = [];
      const balances = new Map<string, LeaveBalance>();
      for (const record of records) {
        if (record.isDeleted) {
          continue;
        }
        if (range.employeeId !== null && record.employeeId !== range.employeeId) {
          continue;
        }
        if (record.startDate > range.to || record.endDate < range.from) {
          continue;
        }
        const movements = await transaction.movements.listByRequest(
          tenantId,
          record.id,
        );
        if (movements.length === 0) {
          continue;
        }
        let payableDays = 0;
        for (const movement of movements) {
          payableDays += movement.payableDays;
        }
        const days = await computeWorkingDays(
          runtime,
          tenantId,
          record.startDate,
          record.endDate,
        );
        const minutes = await computeMinutes(
          runtime,
          tenantId,
          record.employeeId,
          days,
        );
        let balance = balances.get(record.employeeId);
        if (balance === undefined) {
          balance = await computeBalance(
            runtime,
            transaction,
            tenantId,
            record.employeeId,
            asOf,
          );
          balances.set(record.employeeId, balance);
        }
        lines.push(
          Object.freeze({
            requestId: record.id,
            requestNumber: record.sourceNumber,
            employeeId: record.employeeId,
            leaveKind: record.leaveKind,
            startDate: record.startDate,
            endDate: record.endDate,
            dayCount: record.dayCount,
            workingDayCount: countWorkingDays(days),
            payableDays,
            minutes: minutes.minutes,
            minutesComplete: minutes.complete,
            calculationYearStart: balance.calculationYearStart,
            calculationYearEnd: balance.calculationYearEnd,
            remainingDays: balance.availableDays,
          }),
        );
      }
      lines.sort((left, right) => {
        if (left.employeeId !== right.employeeId) {
          return left.employeeId < right.employeeId ? -1 : 1;
        }
        if (left.startDate !== right.startDate) {
          return left.startDate < right.startDate ? -1 : 1;
        }
        return left.requestId < right.requestId ? -1 : 1;
      });
      logSafely(
        runtime.logger,
        "info",
        `${LEAVE_LOG_MARKERS.projectSheet} Payroll leave projection produced.`,
      );
      return Object.freeze({
        from: range.from,
        to: range.to,
        asOf,
        lines: Object.freeze(lines),
      });
    });
  };

  return Object.freeze({ sheet, payrollProjection });
}

// ---------------------------------------------------------------------------
// Leave notification service
// ---------------------------------------------------------------------------

function createLeaveNotificationService(
  runtime: LeaveRuntime,
): LeaveNotificationService {
  const list: LeaveNotificationService["list"] = async (rawActor, filter) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    const filterRecord: Readonly<Record<string, unknown>> =
      filter === undefined ? Object.freeze({}) : requirementRecord(filter, "filter");
    const requestId = present(filterRecord, "requestId")
      ? requireId(filterRecord["requestId"], "filter.requestId")
      : null;
    return runInTransaction(runtime, async (transaction) => {
      const records = await transaction.notifications.listByTenant(tenantId);
      const views: LeaveNotificationView[] = [];
      for (const record of records) {
        if (requestId !== null && record.requestId !== requestId) {
          continue;
        }
        const selfRecipient = record.recipients.some(
          (recipient) =>
            recipient.kind === "employee" && isSelf(actor, recipient.ref),
        );
        if (!isPrivileged(actor) && !selfRecipient) {
          continue;
        }
        views.push(projectNotification(record));
      }
      views.sort((left, right) => {
        if (left.occurredAt !== right.occurredAt) {
          return left.occurredAt < right.occurredAt ? -1 : 1;
        }
        return left.id < right.id ? -1 : 1;
      });
      return Object.freeze(views);
    });
  };

  const upcoming: LeaveNotificationService["upcoming"] = async (
    rawActor,
    rawInput,
  ) => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    if (!isPrivileged(actor)) {
      failPolicy(
        "Dispatching upcoming-vacation notifications requires canonical user:manage or payroll:read.",
        "permission",
        "notification-dispatch",
      );
    }
    const input: Readonly<Record<string, unknown>> =
      rawInput === undefined ? Object.freeze({}) : requirementRecord(rawInput, "input");
    const asOf = present(input, "asOf")
      ? requireIsoDate(input["asOf"], "asOf")
      : businessDate(runtime.clock);
    const horizonDays = present(input, "horizonDays")
      ? requireInteger(input["horizonDays"], "horizonDays", 0, 366)
      : runtime.settings.upcomingHorizonDays;
    const to = addDays(asOf, horizonDays);
    return runInTransaction(runtime, async (transaction) => {
      const records = await transaction.requests.listByTenant(tenantId);
      const created: LeaveNotificationView[] = [];
      let skipped = 0;
      for (const record of records) {
        if (record.isDeleted || record.status !== "approved") {
          continue;
        }
        if (record.startDate < asOf || record.startDate > to) {
          continue;
        }
        const emitted = await emitNotification(runtime, transaction, {
          tenantId,
          request: record,
          kind: "leave-upcoming",
          recipients: Object.freeze([
            Object.freeze({ kind: "employee" as const, ref: record.employeeId }),
          ]),
          dedupeKey: `${record.id}:leave-upcoming:${record.startDate}`,
          occurredAt: requireTimestamp(runtime.clock.now(), "clock.now()"),
        });
        if (emitted.created) {
          created.push(projectNotification(emitted.notification));
        } else {
          skipped += 1;
        }
      }
      return Object.freeze({
        asOf,
        horizonDays,
        created: Object.freeze(created),
        skipped,
      });
    });
  };

  return Object.freeze({ list, upcoming });
}

// ---------------------------------------------------------------------------
// In-memory persistence adapter
// ---------------------------------------------------------------------------

interface LeaveState {
  readonly requests: Map<string, LeaveRequest>;
  readonly movements: Map<string, LeaveMovement>;
  readonly history: Map<string, LeaveHistoryEntry[]>;
  readonly notifications: Map<string, LeaveNotification>;
}

function emptyLeaveState(): LeaveState {
  return {
    requests: new Map(),
    movements: new Map(),
    history: new Map(),
    notifications: new Map(),
  };
}

function cloneLeaveState(state: LeaveState): LeaveState {
  const history = new Map<string, LeaveHistoryEntry[]>();
  for (const [key, entries] of state.history) {
    history.set(key, [...entries]);
  }
  return {
    requests: new Map(state.requests),
    movements: new Map(state.movements),
    history,
    notifications: new Map(state.notifications),
  };
}

function compareRequestText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function createStateRepositories(state: LeaveState): LeaveRepositories {
  const requests: LeaveRequestRepository = Object.freeze({
    findById: async (id: string) => state.requests.get(id) ?? null,
    findBySourceKey: async (tenantId: string, sourceKey: string) => {
      for (const record of state.requests.values()) {
        if (record.tenantId === tenantId && record.sourceKey === sourceKey) {
          return record;
        }
      }
      return null;
    },
    listByTenant: async (tenantId: string) =>
      Object.freeze(
        [...state.requests.values()]
          .filter((record) => record.tenantId === tenantId)
          .sort((left, right) => compareRequestText(left.id, right.id)),
      ),
    listByEmployee: async (tenantId: string, employeeId: string) =>
      Object.freeze(
        [...state.requests.values()]
          .filter(
            (record) =>
              record.tenantId === tenantId && record.employeeId === employeeId,
          )
          .sort((left, right) => compareRequestText(left.id, right.id)),
      ),
    insert: async (record: LeaveRequest) => {
      if (state.requests.has(record.id)) {
        failDuplicateSource("id");
      }
      if (record.sourceKey !== null) {
        for (const candidate of state.requests.values()) {
          if (
            candidate.tenantId === record.tenantId &&
            candidate.sourceKey === record.sourceKey
          ) {
            failDuplicateSource();
          }
        }
      }
      state.requests.set(record.id, record);
    },
    save: async (record: LeaveRequest, expectedVersion: bigint) => {
      const current = state.requests.get(record.id);
      if (current === undefined) {
        failNotFound("leave request");
      }
      if (current.tenantId !== record.tenantId) {
        failNotFound("leave request");
      }
      if (current.version !== expectedVersion) {
        failVersionConflict("leave request", expectedVersion, current.version);
      }
      state.requests.set(record.id, record);
    },
  });

  const movements: LeaveMovementRepository = Object.freeze({
    listByRequest: async (tenantId: string, requestId: string) =>
      Object.freeze(
        [...state.movements.values()]
          .filter(
            (movement) =>
              movement.tenantId === tenantId &&
              movement.requestId === requestId,
          )
          .sort((left, right) => compareRequestText(left.id, right.id)),
      ),
    listByEmployeePeriod: async (
      tenantId: string,
      employeeId: string,
      from: string,
      to: string,
    ) =>
      Object.freeze(
        [...state.movements.values()]
          .filter(
            (movement) =>
              movement.tenantId === tenantId &&
              movement.employeeId === employeeId &&
              movement.period >= from &&
              movement.period <= to,
          )
          .sort((left, right) => compareRequestText(left.id, right.id)),
      ),
    insert: async (record: LeaveMovement) => {
      if (state.movements.has(record.id)) {
        failDuplicateSource("id");
      }
      if (record.reversalOfId !== null) {
        for (const candidate of state.movements.values()) {
          if (
            candidate.tenantId === record.tenantId &&
            candidate.reversalOfId === record.reversalOfId
          ) {
            failDuplicateSource("reversalOfId");
          }
        }
      }
      state.movements.set(record.id, record);
    },
  });

  const history: LeaveHistoryRepository = Object.freeze({
    append: async (entry: LeaveHistoryEntry) => {
      const key = `${entry.tenantId}:${entry.recordId}`;
      const entries = state.history.get(key);
      if (entries === undefined) {
        state.history.set(key, [entry]);
        return;
      }
      entries.push(entry);
    },
    listByRecord: async (tenantId: string, recordId: string) =>
      Object.freeze([
        ...(state.history.get(`${tenantId}:${recordId}`) ?? []),
      ]),
  });

  const notifications: LeaveNotificationRepository = Object.freeze({
    findByDedupeKey: async (tenantId: string, dedupeKey: string) => {
      for (const record of state.notifications.values()) {
        if (
          record.tenantId === tenantId &&
          record.dedupeKey === dedupeKey
        ) {
          return record;
        }
      }
      return null;
    },
    listByTenant: async (tenantId: string) =>
      Object.freeze(
        [...state.notifications.values()]
          .filter((record) => record.tenantId === tenantId)
          .sort((left, right) => compareRequestText(left.id, right.id)),
      ),
    insert: async (record: LeaveNotification) => {
      if (state.notifications.has(record.id)) {
        failDuplicateSource("id");
      }
      for (const candidate of state.notifications.values()) {
        if (
          candidate.tenantId === record.tenantId &&
          candidate.dedupeKey === record.dedupeKey
        ) {
          failDuplicateSource("dedupeKey");
        }
      }
      state.notifications.set(record.id, record);
    },
  });

  return Object.freeze({ requests, movements, history, notifications });
}

export interface InMemoryLeaveStoreOptions {
  readonly logger?: DatabaseLogger;
}

export interface InMemoryLeaveSnapshot {
  readonly requests: readonly LeaveRequest[];
  readonly movements: readonly LeaveMovement[];
  readonly history: readonly LeaveHistoryEntry[];
  readonly notifications: readonly LeaveNotification[];
}

// START_CONTRACT: createInMemoryLeaveStore
// INPUTS: Optional safe logger used for the commit/rollback markers only.
// OUTPUTS: Transaction manager with serialized write transactions, snapshot() and isolated drafts.
// ERRORS: LEAVEMANAGEMENT_INVALID_INPUT for a nested run; typed errors raised by operations.
// END_CONTRACT: createInMemoryLeaveStore
export class InMemoryLeaveStore implements LeaveTransactionManager {
  #state: LeaveState = emptyLeaveState();
  #tail: Promise<void> = Promise.resolve();
  #depth = 0;
  #transactionCounter = 0;
  readonly #logger: DatabaseLogger;

  constructor(options: InMemoryLeaveStoreOptions = {}) {
    this.#logger = resolveLogger(
      options.logger ?? Object.freeze({ info: () => undefined }),
    );
  }

  run = async <TResult>(
    operation: (transaction: LeaveTransaction) => Promise<TResult>,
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
    const draft = cloneLeaveState(this.#state);
    this.#transactionCounter += 1;
    this.#depth += 1;
    try {
      const result = await operation(
        Object.freeze({
          ...createStateRepositories(draft),
          id: `tx-${this.#transactionCounter}`,
        }),
      );
      this.#state = draft;
      logSafely(
        this.#logger,
        "info",
        `${LEAVE_LOG_MARKERS.commit} In-memory transaction committed.`,
      );
      return result;
    } catch (error) {
      logSafely(
        this.#logger,
        "info",
        `${LEAVE_LOG_MARKERS.rollback} In-memory transaction rolled back.`,
      );
      throw error;
    } finally {
      this.#depth -= 1;
      release?.();
    }
  };

  snapshot = (): InMemoryLeaveSnapshot =>
    Object.freeze({
      requests: Object.freeze([...this.#state.requests.values()]),
      movements: Object.freeze([...this.#state.movements.values()]),
      history: Object.freeze(
        [...this.#state.history.values()].flatMap((entries) =>
          Object.freeze([...entries]),
        ),
      ),
      notifications: Object.freeze([...this.#state.notifications.values()]),
    });
}

export function createInMemoryLeaveStore(
  options: InMemoryLeaveStoreOptions = {},
): InMemoryLeaveStore {
  return new InMemoryLeaveStore(options);
}

// ---------------------------------------------------------------------------
// In-memory reference ports and helpers
// ---------------------------------------------------------------------------

export function createInMemoryLeaveEmployeePort(
  employees: readonly (
    | LeaveEmployeeReference
    | { readonly employeeId: string }
  )[],
): LeaveEmployeePort {
  if (!Array.isArray(employees)) {
    failInvalid("employees", "must be an array.");
  }
  const byId = new Map<string, LeaveEmployeeReference>();
  for (const raw of employees) {
    const record = requirementRecord(raw, "employees[]");
    const employeeId = requireId(record["employeeId"], "employees[].employeeId");
    const hireDate = present(record, "hireDate")
      ? optionalIsoDate(record["hireDate"], "employees[].hireDate")
      : null;
    const isDeleted = present(record, "isDeleted")
      ? requireBoolean(record["isDeleted"], "employees[].isDeleted")
      : false;
    const leaveApproverId = present(record, "leaveApproverId")
      ? nullableId(record["leaveApproverId"], "employees[].leaveApproverId")
      : null;
    byId.set(
      employeeId,
      Object.freeze({ employeeId, hireDate, isDeleted, leaveApproverId }),
    );
  }
  return Object.freeze({
    get: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
    }): Promise<LeaveEmployeeReference | null> => {
      void input.tenantId;
      return byId.get(requireId(input.employeeId, "employeeId")) ?? null;
    },
  });
}

export interface InMemoryLeaveCalendarRecord extends LeaveCalendarDay {
  readonly tenantId: string;
}

export function createInMemoryLeaveCalendarPort(
  days: readonly InMemoryLeaveCalendarRecord[],
): LeaveCalendarPort {
  if (!Array.isArray(days)) {
    failInvalid("days", "must be an array.");
  }
  const byTenant = new Map<string, LeaveCalendarDay[]>();
  for (const raw of days) {
    const record = requirementRecord(raw, "days[]");
    const tenantId = requireId(record["tenantId"], "days[].tenantId");
    const date = requireIsoDate(record["date"], "days[].date");
    const dayType = requireText(record["dayType"], "days[].dayType", 64);
    const workingDay = requireBoolean(record["workingDay"], "days[].workingDay");
    const bucket = byTenant.get(tenantId);
    const day = Object.freeze({ date, dayType, workingDay });
    if (bucket === undefined) {
      byTenant.set(tenantId, [day]);
    } else {
      bucket.push(day);
    }
  }
  return Object.freeze({
    listRange: async (tenantId: string, from: string, to: string) => {
      const bucket = byTenant.get(requireId(tenantId, "tenantId")) ?? [];
      return Object.freeze(
        bucket
          .filter((day) => day.date >= from && day.date <= to)
          .sort((left, right) => compareRequestText(left.date, right.date)),
      );
    },
  });
}

export interface InMemoryLeaveWorkTimeRecord {
  readonly tenantId: string;
  readonly employeeId: string;
  readonly date: string;
  readonly minutes: number;
}

export function createInMemoryLeaveWorkTimePort(
  records: readonly InMemoryLeaveWorkTimeRecord[],
): LeaveWorkTimePort {
  if (!Array.isArray(records)) {
    failInvalid("records", "must be an array.");
  }
  const byKey = new Map<string, number>();
  for (const raw of records) {
    const record = requirementRecord(raw, "records[]");
    const tenantId = requireId(record["tenantId"], "records[].tenantId");
    const employeeId = requireId(record["employeeId"], "records[].employeeId");
    const date = requireIsoDate(record["date"], "records[].date");
    const minutes = requireInteger(record["minutes"], "records[].minutes", 0, 1440);
    byKey.set(`${tenantId}:${employeeId}:${date}`, minutes);
  }
  return Object.freeze({
    plannedMinutes: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
      readonly date: string;
    }): Promise<number | null> => {
      const key = `${input.tenantId}:${input.employeeId}:${input.date}`;
      return byKey.get(key) ?? null;
    },
  });
}

export interface InMemoryLeaveNotificationDelivery {
  readonly port: LeaveNotificationDeliveryPort;
  readonly deliveries: readonly LeaveNotification[];
}

export function createInMemoryLeaveNotificationDelivery(): InMemoryLeaveNotificationDelivery {
  const delivered: LeaveNotification[] = [];
  const port: LeaveNotificationDeliveryPort = Object.freeze({
    deliver: async (notification: LeaveNotification) => {
      delivered.push(notification);
    },
  });
  return Object.freeze({
    port,
    deliveries: delivered,
  });
}

export function createSequentialLeaveIdGenerator(prefix = "leave"): IdGenerator {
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

function parseRecipients(
  value: unknown,
): readonly LeaveNotificationRecipient[] {
  if (!Array.isArray(value)) {
    failInvalid("settings.revocationRecipients", "must be an array.");
  }
  const recipients: LeaveNotificationRecipient[] = [];
  for (const raw of value) {
    const record = requirementRecord(raw, "settings.revocationRecipients[]");
    const kind = record["kind"];
    if (kind !== "employee" && kind !== "user" && kind !== "configured") {
      failInvalid(
        "settings.revocationRecipients[].kind",
        "must be employee, user or configured.",
      );
    }
    recipients.push(
      Object.freeze({
        kind,
        ref: requireId(record["ref"], "settings.revocationRecipients[].ref"),
      }),
    );
  }
  return Object.freeze(recipients);
}

function resolveSettings(value: unknown): LeaveResolvedSettings {
  const settings = requirementRecord(value, "settings");
  const annualLeaveDays = requireInteger(
    settings["annualLeaveDays"],
    "settings.annualLeaveDays",
    1,
    366,
  );
  const revocationRecipients = present(settings, "revocationRecipients")
    ? parseRecipients(settings["revocationRecipients"])
    : Object.freeze([] as LeaveNotificationRecipient[]);
  const revokeLeadDays = present(settings, "revokeLeadDays")
    ? requireInteger(settings["revokeLeadDays"], "settings.revokeLeadDays", 0, 365)
    : LEAVE_REVOKE_LEAD_DAYS;
  const upcomingHorizonDays = present(settings, "upcomingHorizonDays")
    ? requireInteger(
        settings["upcomingHorizonDays"],
        "settings.upcomingHorizonDays",
        0,
        366,
      )
    : 14;
  return Object.freeze({
    annualLeaveDays,
    revocationRecipients,
    revokeLeadDays,
    upcomingHorizonDays,
  });
}

function validateDependencies(dependencies: LeaveManagementDependencies): LeaveRuntime {
  const record = requirementRecord(dependencies, "dependencies");
  const transactions = record["transactions"];
  if (
    transactions === null ||
    typeof transactions !== "object" ||
    typeof (transactions as LeaveTransactionManager).run !== "function"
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
    typeof (employees as LeaveEmployeePort).get !== "function"
  ) {
    failInvalid("employees", "must provide a get() function.");
  }
  const calendar = record["calendar"];
  if (
    calendar === null ||
    typeof calendar !== "object" ||
    typeof (calendar as LeaveCalendarPort).listRange !== "function"
  ) {
    failInvalid("calendar", "must provide a listRange() function.");
  }
  const workTime = record["workTime"];
  if (
    workTime === null ||
    typeof workTime !== "object" ||
    typeof (workTime as LeaveWorkTimePort).plannedMinutes !== "function"
  ) {
    failInvalid("workTime", "must provide a plannedMinutes() function.");
  }
  const delivery = record["delivery"];
  if (
    delivery === null ||
    typeof delivery !== "object" ||
    typeof (delivery as LeaveNotificationDeliveryPort).deliver !== "function"
  ) {
    failInvalid("delivery", "must provide a deliver() function.");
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
    transactions: transactions as LeaveTransactionManager,
    clock: clock as Clock,
    logger: resolveLogger(record["logger"] as DatabaseLogger),
    ids: record["ids"] as IdGenerator,
    employees: employees as LeaveEmployeePort,
    calendar: calendar as LeaveCalendarPort,
    workTime: workTime as LeaveWorkTimePort,
    delivery: delivery as LeaveNotificationDeliveryPort,
    settings: resolveSettings(record["settings"]),
    enumCatalog:
      enumCatalog === undefined
        ? canonicalEnumCatalog()
        : (enumCatalog as EnumCatalog),
  });
}

// START_CONTRACT: createLeaveManagement
// INPUTS: Injected transaction manager, clock, logger, id generator, employee/calendar/work-time
//         ports, notification delivery port, leave settings and an optional enum catalogue.
// OUTPUTS: LeaveRequestService, LeaveBalanceService, LeaveSheetService and LeaveNotificationService.
// ERRORS: LEAVEMANAGEMENT_INVALID_INPUT for a malformed dependency or settings object.
// END_CONTRACT: createLeaveManagement
export function createLeaveManagement(
  dependencies: LeaveManagementDependencies,
): LeaveManagement {
  const runtime = validateDependencies(dependencies);
  logSafely(
    runtime.logger,
    "info",
    `${LEAVE_LOG_MARKERS.parityNotes} ${LEAVE_PARITY_NOTES.length} parity notes active.`,
  );
  return Object.freeze({
    requests: createLeaveRequestService(runtime),
    balances: createLeaveBalanceService(runtime),
    sheets: createLeaveSheetService(runtime),
    notifications: createLeaveNotificationService(runtime),
  });
}
