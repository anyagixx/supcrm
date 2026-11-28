// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Manage RFCs as Document.Задание equivalents with approval, budget, child-task and payment-mode rules.
// SCOPE: Tenant-scoped, versioned RFC aggregate derived from Document.Задание: client, project and
//        basis links, system/type, the canonical Enum.СтатусыИнцидента lifecycle (exactly ten values
//        in declaration order; dump synonym "Новые статусы RFC"), the task-status dictionary
//        Enum.СтатусыЗадания kept strictly distinct, exact decimal agreed/prepaid hours, the
//        ОплатаПоRFC payment flag, budget control and client-agreement flags, responsible/author/
//        initiator/executor links, contract/organization, planned/required/status dates, internal
//        and client comments, release/LUV descriptions, Bitrix/source links, dependency, additional
//        agreement and billing-close fields, work lines, source number/UUID, soft deletion; the
//        Document.Задание object-module transition rules (billing lock, two child-task checks with
//        their distinct closed-status sets, agreed-hours overrun, project-hours allocation, Done ->
//        Closed payment coercion, terminal-status read-only and annulment hour zeroing), a typed
//        exact-decimal hours calculator (agreed vs project vs spent), immutable history snapshot per
//        write, RFCДляОплаты payment registration kept atomic with the write, async repository
//        ports, injected transaction manager/clock/logger/id generator, project/task/counterparty/
//        employee/reference/billing-lock ports, in-memory adapters for tests, optimistic versioning,
//        idempotent upsert by source key, canonical M-003 13-permission authorization with
//        counterparty-scoped redacted client projection. No direct PostgreSQL or Node-only import.
// DEPENDS: M-002 Clock/DatabaseLogger/IdGenerator/Decimal/Minutes/UtcTimestamp conventions and pure
//          exact-decimal helpers only; M-003 canonical roles, project scopes and the 13-permission
//          vocabulary mirrored structurally so no Node-only identity code enters this module; the
//          M-012 system ids, M-013 contract ids, M-010 counterparty ids and M-011 employee ids are
//          opaque references validated through injected ports; the M-020 project aggregate is read
//          through a narrow injected port (client, contract, internal flag, approved state, agreed
//          hours and executor links), never imported. Persistence, clock, id generation, logging,
//          child tasks, billing locks and reference existence are injected.
// LINKS: docs/modules/M-021.xml; docs/verification/V-M-021.xml; UC-004, ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// RfcService -> RFC create/manual, create-from-project, copy, upsert, update, lifecycle, read, list and soft-delete over one transaction.
// RfcTransitionPolicy -> pure Document.Задание status policy with billing lock, two child-task rules, hour limits, payment coercion and typed decisions.
// RfcHoursCalculator -> exact-decimal agreed/project/spent hour arithmetic with typed overrun and missing results.
// RfcHistoryService -> append-only immutable revision snapshots (one per write) plus an authorized reader.
// Rfc -> tenant-scoped versioned aggregate derived from Document.Задание.
// RfcStatus/RFC_STATUSES -> canonical Enum.СтатусыИнцидента values, distinct from Enum.СтатусыЗадания.
// RfcPaymentRegistration -> RFCДляОплаты register row kept atomic with the RFC write.
// RfcRepository/RfcHistoryRepository/RfcPaymentRegistrationRepository -> async PostgreSQL-ready persistence ports.
// RfcTransactionManager -> all-or-nothing write unit of work with read-only repository access.
// createInMemoryRfcStore -> deterministic test adapter with commit/rollback snapshots.
// createInMemoryRfcProjectPort/createInMemoryRfcTaskPort/createInMemoryRfcCounterpartyPort/
//   createInMemoryRfcEmployeePort/createInMemoryRfcReferencePort/createInMemoryRfcBillingLockPort -> injected test ports.
// createRfcManagement -> composition root over transactions, clock, logger, id generator and ports.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-021 initial implementation. Dump evidence (read-only sup_conf_xml):
// - Document.Задание (sup_conf_xml/Documents/Задание.xml): Posting=Deny, RealTimePosting=Allow,
//   NumberType=String, NumberLength=9, NumberPeriodical=Nonperiodical, DataLockControlMode=Managed.
//   Attributes: Ответственный->Сотрудники, Комментарий (unlimited, synonym "Внутренний
//   комментарий"), Статус->Enum.СтатусыИнцидента, ДатаСтатуса (date), ТребуемаяДата (date),
//   Наименование (150, required), Описание (unlimited, required), Фирма->Организации,
//   ДокументОснование->Document.Проект, Автор->Сотрудники|СотрудникиКлиента, КоличествоЧасов
//   (decimal 10,2, required), Проект->Document.Проект, Система->Системы (required),
//   Зависимость (11), Клиент->Контрагенты (required), Пользователь->Пользователи,
//   НомерЗадачиБитрикс (10), СсылкаВБитриксе (200), СсылкаНаИсточник (200),
//   Инициатор->Сотрудники|СотрудникиКлиента (required), Внутренний (boolean), КомментарийКлиента,
//   ОписаниеДляЛУВР, КонтрольБюджета (boolean), Причина->Enum.ПричиныАннулированияЗадачи,
//   СогласованоКлиентом, ТипRFC->Enum.ТипыЗадач, ИспользоватьДляСайта,
//   КоличествоПредоплаченныхЧасов (decimal 10,2), ПлановаяДата (date),
//   ПервоначальнаяТребуемаяДата (date), ОплатаПоRFC (boolean), БиллинговаяДатаЗакрытия (date),
//   НомерДополнительногоСоглашения (25), ДатаДополнительногоСоглашения (date),
//   Договор->Договоры, ОписаниеДляРелиза, СрокИсполнения (decimal 5,0 nonnegative).
//   Tabular sections: Исполнители {Исполнитель->Сотрудники} and ПереченьРабот {КраткоеОписание
//   (250)}. The tabular line numbers and sets are canonicalised (deduplicated, sorted); no field
//   was invented and no dump attribute was dropped from the aggregate.
// - Enum.СтатусыИнцидента (sup_conf_xml/Enums/СтатусыИнцидента.xml, synonym "Новые статусы RFC")
//   has exactly ten values in declaration order with their labels and source UUIDs mirrored:
//   ВПостановке/Черновик e1f309aa-..., НаСогласованииМС/На согласовании у МС 0060c76a-...,
//   НаОценке/На оценке 3b3219d6-..., СогласованиеБюджета/Согласование бюджета 34d467bb-...,
//   ВРаботе/Исполнение 7bedb0fd-..., ОжидаетРелиз/Ожидает релиз be0dcc20-...,
//   Сделан/Ожидается оплата db4494b2-..., Закрыт/Закрыт 7f09b29a-...,
//   Аннулирован/Отклонен 3947af3d-..., Отложен/Отложен c3eb613f-....
// - Enum.СтатусыЗадания (sup_conf_xml/Enums/СтатусыЗадания.xml, "Статусы задания") is a separate
//   six-value dictionary (Новый, ВРаботе, Выполнен, Просрочен, Удален, Возвращен) mirrored exactly
//   and rejected as an RFC lifecycle status; the two dictionaries are never merged or cross-resolved.
//   The child-task anchors used by the Задание BSL (ПостановкаЗадачи, Сделано, Аннулирована) are
//   string constants taken from the BSL evidence, not from this enum.
// - ObjectModule.bsl ПриЗаписи: every write calls ОбщиеФункции.УстановитьСтатус and ЗаписьЛога;
//   ЗаписьЛога stores the current date, every document attribute and ПараметрыСеанса.ТекущийПользователь
//   as Редактор, so this module appends exactly one immutable snapshot per write atomically. It then
//   clears RFCДляОплаты when the document is marked for deletion or ОплатаПоRFC is off, otherwise
//   upserts it (only in Сделан/Закрыт, with ВремяОтветственногоЗаRFC = КоличествоЧасов*60 minus the
//   client minutes and the actual responsible/executor/curator minutes). ДобавитьИсториюСтатусов writes
//   the СтатусыЗаданий register only on a status change; duration intervals are derived from the
//   immutable history here (documented deferral) rather than a second mutable register.
// - ПередЗаписью (lines 79-123): Ответственный defaults to the current employee and Автор to the
//   current user (defaults deferred to the composition root, see parity notes); КонтрольИзмененияСтатусов
//   (lines 249-425) runs before the status checks; a terminal status (Сделан/Закрыт/Аннулирован)
//   runs ПроверитьОткрытыеЗадачи and, when КонтрольБюджета is true and the actor is not full-rights,
//   ПроверитьПревышениеСогласованныхЧасов; then Done is coerced to Closed when ОплатаПоRFC is off;
//   then ПроверкаОстаткаВремениПоПроекту always runs; then Аннулирован zeroes КоличествоЧасов.
// - КонтрольИзмененияСтатусов: the old status and editability come from the RFCДляОплаты register;
//   editability is false when either ЛистУчета or РасчетныйЛистОтвественного is filled. A status
//   change to Сделан/Закрыт is refused when child tasks are open under the strict set
//   (status not in {Сделано, Аннулирована}); a locked RFC in Сделан refuses the change with the
//   billing document references, and a locked RFC in Закрыт/Аннулирован refuses any further status
//   change. The ПолныеПрава/РедактированиеСтатусовВRFC flags are computed but never branched on,
//   so the lock applies to every actor: preserved, documented as a parity contradiction.
// - ПроверитьОткрытыеЗадачи: children linked by Основание or ПодПроект, not marked for deletion,
//   whose status is not in {ПостановкаЗадачи, Сделано, Аннулирована} block a terminal status.
//   This is the second, different closed-status set; both rules are implemented separately.
// - ПроверитьПревышениеСогласованныхЧасов: SUM(Задача.ВремяДляКлиента) > КоличествоЧасов*60 is
//   refused while budget control is on, except for full-rights actors. Minutes are compared
//   exactly; no float is used.
// - ПроверкаОстаткаВремениПоПроекту: SUM(other RFC ВремяПоПроекту hours) + this RFC hours minus
//   the project's КоличествоЧасов greater than zero is refused, with no role bypass and without
//   filtering deleted RFCs (the SQL filters only the current reference).
// - Form module (ФормаДокумента): new documents default Статус=ВПостановке and
//   КонтрольБюджета=true; a project or basis project not approved by the fin-controller blocks the
//   write; a closed RFC is read-only (status only) and non-full-rights cannot write it at all;
//   disabling budget control requires full rights; ОплатаПоRFC follows the counterparty flag and a
//   paid counterparty cannot be switched off by a non-full-rights user; a payment RFC outside
//   ВПостановке/НаСогласованииМС/НаОценке/СогласованиеБюджета/Отложен/ВРаботе/Аннулирован requires
//   ОписаниеДляЛУВР. These form rules are enforced as write validation.
// - ОбработкаЗаполнения create-from-project copies exactly: Проект/ДокументОснование = the project,
//   Клиент = project client, ОплатаПоRFC = client flag, and the project's Исполнители rows; then
//   ИнициализироватьДокумент copies Договор and Внутренний and defaults Фирма. The manual and copy
//   paths are separate API methods and record a distinct history operation.
// - ПриКопировании clears name, description, both comments, LUV description, hours, required date,
//   budget control (true), executors, responsible, status, status date and planned date; author
//   becomes the current employee and ОплатаПоRFC follows the client. The copy method preserves the
//   remaining header links and records operation "create-copy".
// - Deferred dump material (documented, not silently implemented): standard document Дата (modelled
//   as createdAt/updatedAt), automatic 1C numbering (source number is migration input), tabular line
//   numbers, print/templates/commands (additional-agreement print, МакетТД), attachments/comment
//   journals, the Релиз document link (the form references Объект.Релиз although no such document
//   attribute exists), ОбменДанными.Загрузка bypass (migration load belongs to M-006), the
//   СтатусыЗаданий duration register (derived from history), enum membership validation for
//   ТипRFC/Причина (owned by M-014; only non-empty strings are accepted here), and client-side RFC
//   creation (clients are read-only in this module's API; row/field isolation is implemented).
// - Contract refinement under the approved implementation policy: the documented
//   RFCMANAGEMENT_INVALID_INPUT/POLICY_VIOLATION codes are kept and NOT_FOUND, UNKNOWN_REFERENCE,
//   VERSION_CONFLICT, DUPLICATE_SOURCE, TRANSACTION_FAILED, OPEN_CHILD_TASKS, HOURS_OVER_LIMIT,
//   BILLING_LOCKED and INVALID_TRANSITION were added so callers can act on each condition (as
//   M-020/M-012/M-013 did). Transition decisions are typed; assert() throws the typed policy error.
// - Parity contradictions are exported as RFC_PARITY_NOTES and emitted once with the
//   BLOCK_PARITY_NOTES marker; active behaviour is preserved, never silently "fixed".
// END_CHANGE_SUMMARY

import {
  addDecimal,
  compareDecimal,
  decimalFromParts,
  formatDecimal,
  multiplyDecimal,
  parseDecimal,
  subtractDecimal,
  toUtcTimestamp,
  type Clock,
  type DatabaseLogger,
  type Decimal,
  type IdGenerator,
  type UtcTimestamp,
} from "../../../data/src/foundation/index";

// ---------------------------------------------------------------------------
// Typed errors
// ---------------------------------------------------------------------------

export type RfcManagementErrorCode =
  | "RFCMANAGEMENT_INVALID_INPUT"
  | "RFCMANAGEMENT_POLICY_VIOLATION"
  | "RFCMANAGEMENT_NOT_FOUND"
  | "RFCMANAGEMENT_UNKNOWN_REFERENCE"
  | "RFCMANAGEMENT_VERSION_CONFLICT"
  | "RFCMANAGEMENT_DUPLICATE_SOURCE"
  | "RFCMANAGEMENT_TRANSACTION_FAILED"
  | "RFCMANAGEMENT_OPEN_CHILD_TASKS"
  | "RFCMANAGEMENT_HOURS_OVER_LIMIT"
  | "RFCMANAGEMENT_BILLING_LOCKED"
  | "RFCMANAGEMENT_INVALID_TRANSITION";

export interface RfcManagementErrorOptions {
  readonly field?: string;
  readonly cause?: unknown;
  readonly childTaskIds?: readonly string[];
  readonly hours?: RfcHoursBreakdown;
  readonly billingDocuments?: readonly string[];
}

export class RfcManagementError extends Error {
  readonly code: RfcManagementErrorCode;
  readonly field: string | undefined;
  override readonly cause: unknown;
  readonly childTaskIds: readonly string[] | undefined;
  readonly hours: RfcHoursBreakdown | undefined;
  readonly billingDocuments: readonly string[] | undefined;

  constructor(
    code: RfcManagementErrorCode,
    message: string,
    options: RfcManagementErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field;
    this.cause = options.cause;
    this.childTaskIds = options.childTaskIds;
    this.hours = options.hours;
    this.billingDocuments = options.billingDocuments;
  }
}

export function isRfcManagementError(value: unknown): value is RfcManagementError {
  return value instanceof RfcManagementError;
}

function failInvalid(field: string, requirement: string): never {
  throw new RfcManagementError(
    "RFCMANAGEMENT_INVALID_INPUT",
    `${field} ${requirement}`,
    { field },
  );
}

function failPolicy(message: string, field = "permission", reason = "policy"): never {
  throw new RfcManagementError(
    "RFCMANAGEMENT_POLICY_VIOLATION",
    message,
    { field, cause: reason },
  );
}

function failNotFound(entity: string, field = "id"): never {
  throw new RfcManagementError(
    "RFCMANAGEMENT_NOT_FOUND",
    `${entity} was not found.`,
    { field },
  );
}

function failUnknownReference(field: string, entity: string): never {
  throw new RfcManagementError(
    "RFCMANAGEMENT_UNKNOWN_REFERENCE",
    `${field} must reference an existing ${entity}.`,
    { field },
  );
}

function failVersionConflict(entity: string, expected: bigint, actual: bigint): never {
  throw new RfcManagementError(
    "RFCMANAGEMENT_VERSION_CONFLICT",
    `${entity} was modified concurrently; reload and retry with the current version.`,
    { field: "expectedVersion", cause: { expected, actual } },
  );
}

function failDuplicateSource(): never {
  throw new RfcManagementError(
    "RFCMANAGEMENT_DUPLICATE_SOURCE",
    "sourceCode must be unique within the tenant.",
    { field: "sourceCode" },
  );
}

function failOpenChildTasks(childTaskIds: readonly string[]): never {
  throw new RfcManagementError(
    "RFCMANAGEMENT_OPEN_CHILD_TASKS",
    "The RFC has open child tasks; close or cancel them first.",
    { field: "status", cause: "OPEN_CHILD_TASKS", childTaskIds },
  );
}

function failHoursOverLimit(hours: RfcHoursBreakdown): never {
  throw new RfcManagementError(
    "RFCMANAGEMENT_HOURS_OVER_LIMIT",
    "The RFC exceeds its hour limit.",
    { field: "agreedHours", cause: "HOURS_OVER_LIMIT", hours },
  );
}

function failBillingLocked(
  reason: "BILLING_LOCKED" | "TERMINAL_STATUS_LOCKED",
  billingDocuments: readonly string[],
): never {
  throw new RfcManagementError(
    "RFCMANAGEMENT_BILLING_LOCKED",
    "The RFC is fixed in a billing document; its status cannot change.",
    { field: "status", cause: reason, billingDocuments },
  );
}

function failInvalidTransition(reason: string): never {
  throw new RfcManagementError(
    "RFCMANAGEMENT_INVALID_TRANSITION",
    "The requested RFC status transition is not allowed.",
    { field: "status", cause: reason },
  );
}

// ---------------------------------------------------------------------------
// Canonical M-003 authority vocabulary (structurally mirrored)
// ---------------------------------------------------------------------------

/**
 * Exact canonical M-003 identity permission vocabulary. An unknown or ad-hoc
 * value (for example rfc:update) fails closed: this module never invents an RFC
 * permission. Mirrored instead of imported because M-003 pulls Node-only
 * credential code into the module graph.
 */
export const RFC_PERMISSIONS = Object.freeze([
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

export type RfcPermission = (typeof RFC_PERMISSIONS)[number];

const PERMISSION_SET: ReadonlySet<string> = new Set(RFC_PERMISSIONS);

/** Canonical M-003 role grants, mirrored so no role acquires extra authority. */
const ROLE_PERMISSIONS: Readonly<Record<string, readonly RfcPermission[]>> =
  Object.freeze({
    administrator: RFC_PERMISSIONS,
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

export const RFC_PROJECT_SCOPES = Object.freeze([
  "member",
  "manager",
  "responsible",
  "executor",
  "initiator",
  "curator",
] as const);

export type RfcProjectScope = (typeof RFC_PROJECT_SCOPES)[number];

const PROJECT_SCOPE_SET: ReadonlySet<string> = new Set(RFC_PROJECT_SCOPES);

export interface RfcScopeAssignment {
  readonly projectId: string;
  readonly scopes: readonly RfcProjectScope[];
}

export interface RfcActor {
  readonly id: string;
  readonly kind: "internal" | "client";
  /** Internal users carry the tenant id; client users carry their counterparty id. */
  readonly employerId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  readonly projectAssignments?: readonly RfcScopeAssignment[];
}

// ---------------------------------------------------------------------------
// Canonical Enum.СтатусыИнцидента (RFC lifecycle, exactly ten values)
// ---------------------------------------------------------------------------

const RFC_STATUS_SOURCE = [
  ["ВПостановке", "Черновик", "e1f309aa-7342-4f79-9862-583a3af2c1ae"],
  ["НаСогласованииМС", "На согласовании у МС", "0060c76a-c8a6-4c42-8009-4a8f96010314"],
  ["НаОценке", "На оценке", "3b3219d6-71ab-4c84-a596-f83a4bf5337d"],
  ["СогласованиеБюджета", "Согласование бюджета", "34d467bb-ad17-4b0e-810f-19881c709d0e"],
  ["ВРаботе", "Исполнение", "7bedb0fd-09c1-47cc-94c6-082c81a82df0"],
  ["ОжидаетРелиз", "Ожидает релиз", "be0dcc20-fcdc-4aa9-925e-cb9a477161a0"],
  ["Сделан", "Ожидается оплата", "db4494b2-5006-4313-b776-5a9f15b8548c"],
  ["Закрыт", "Закрыт", "7f09b29a-4e0f-4d96-b084-4146de0a737f"],
  ["Аннулирован", "Отклонен", "3947af3d-08f7-44a9-851c-69b24a3dbad9"],
  ["Отложен", "Отложен", "c3eb613f-551f-4018-afa8-e36ce07e62b2"],
] as const;

export type RfcStatus = (typeof RFC_STATUS_SOURCE)[number][0];

export interface RfcStatusDefinition {
  readonly name: RfcStatus;
  readonly label: string;
  readonly sourceUuid: string;
  /** 1-based declaration order in Enum.СтатусыИнцидента. */
  readonly ordinal: number;
}

/** Ordered, frozen canonical RFC statuses (test-cross-checked against M-014). */
export const RFC_STATUSES: readonly RfcStatusDefinition[] = Object.freeze(
  RFC_STATUS_SOURCE.map(([name, label, sourceUuid], index) =>
    Object.freeze({ name, label, sourceUuid, ordinal: index + 1 }),
  ),
);

export const RFC_STATUS_NAMES: readonly RfcStatus[] = Object.freeze(
  RFC_STATUS_SOURCE.map(([name]) => name),
);

const RFC_STATUS_SET: ReadonlySet<string> = new Set(RFC_STATUS_NAMES);

export const RFC_STATUS_DRAFT: RfcStatus = "ВПостановке";
export const RFC_STATUS_IN_WORK: RfcStatus = "ВРаботе";
export const RFC_STATUS_WAITING_RELEASE: RfcStatus = "ОжидаетРелиз";
export const RFC_STATUS_DONE: RfcStatus = "Сделан";
export const RFC_STATUS_CLOSED: RfcStatus = "Закрыт";
export const RFC_STATUS_CANCELLED: RfcStatus = "Аннулирован";
export const RFC_STATUS_POSTPONED: RfcStatus = "Отложен";
export const RFC_STATUS_BUDGET_APPROVAL: RfcStatus = "СогласованиеБюджета";

/** Statuses in which the dump does not require КоличествоЧасов. */
export const RFC_HOURS_OPTIONAL_STATUSES: readonly RfcStatus[] = Object.freeze([
  RFC_STATUS_DRAFT,
  "НаСогласованииМС",
  "НаОценке",
  RFC_STATUS_CANCELLED,
]);

/** Statuses a paid RFC may not enter without ОписаниеДляЛУВР (form rule). */
export const RFC_LUVR_REQUIRED_STATUSES: readonly RfcStatus[] = Object.freeze([
  RFC_STATUS_WAITING_RELEASE,
  RFC_STATUS_DONE,
  RFC_STATUS_CLOSED,
]);

/** Terminal targets guarded by the object module's child-task and hour checks. */
export const RFC_TERMINAL_STATUSES: readonly RfcStatus[] = Object.freeze([
  RFC_STATUS_DONE,
  RFC_STATUS_CLOSED,
  RFC_STATUS_CANCELLED,
]);

export function isRfcStatus(value: unknown): value is RfcStatus {
  return typeof value === "string" && RFC_STATUS_SET.has(value);
}

export function requireRfcStatus(value: unknown, field = "status"): RfcStatus {
  if (!isRfcStatus(value)) {
    failInvalid(
      field,
      `must be one of the ten canonical Enum.СтатусыИнцидента values: ${RFC_STATUS_NAMES.join(", ")}.`,
    );
  }
  return value;
}

// ---------------------------------------------------------------------------
// Separate Enum.СтатусыЗадания task-status dictionary (never merged with RFC)
// ---------------------------------------------------------------------------

const TASK_ASSIGNMENT_STATUS_SOURCE = [
  ["Новый", "Новый", "a97592f8-2dca-4f82-bc6e-a6f008dd6fec"],
  ["ВРаботе", "В работе", "498760fe-b21b-46b0-91d5-b46a1a2b119d"],
  ["Выполнен", "Выполнен", "984547ca-5ab8-44f6-9adb-f47a9130dfe5"],
  ["Просрочен", "Просрочен", "3dc88a25-4f9b-4384-a159-82850393cd43"],
  ["Удален", "Удален", "203fd06c-2b8b-44c3-84fb-8fba2912e952"],
  ["Возвращен", "Возвращен", "7e52ee73-ea48-4efa-acb4-c30a1df05048"],
] as const;

export type TaskAssignmentStatus = (typeof TASK_ASSIGNMENT_STATUS_SOURCE)[number][0];

export interface TaskAssignmentStatusDefinition {
  readonly name: TaskAssignmentStatus;
  readonly label: string;
  readonly sourceUuid: string;
  readonly ordinal: number;
}

export const TASK_ASSIGNMENT_STATUSES: readonly TaskAssignmentStatusDefinition[] =
  Object.freeze(
    TASK_ASSIGNMENT_STATUS_SOURCE.map(([name, label, sourceUuid], index) =>
      Object.freeze({ name, label, sourceUuid, ordinal: index + 1 }),
    ),
  );

export const TASK_ASSIGNMENT_STATUS_NAMES: readonly TaskAssignmentStatus[] =
  Object.freeze(TASK_ASSIGNMENT_STATUS_SOURCE.map(([name]) => name));

export function isTaskAssignmentStatus(value: unknown): value is TaskAssignmentStatus {
  return (
    typeof value === "string" &&
    (TASK_ASSIGNMENT_STATUS_NAMES as readonly string[]).includes(value)
  );
}

/**
 * The three Enum.СтатусыЗадач anchors the Document.Задание object module uses
 * for its child-task checks. They are workflow constants from the BSL evidence,
 * not values of Enum.СтатусыЗадания and not a mirror of the whole task enum
 * (exhaustive task statuses belong to M-022).
 */
export const TASK_WORK_STATUS_PLACEMENT = "ПостановкаЗадачи";
export const TASK_WORK_STATUS_DONE = "Сделано";
export const TASK_WORK_STATUS_CANCELLED = "Аннулирована";

// ---------------------------------------------------------------------------
// Dump-derived aggregate
// ---------------------------------------------------------------------------

export interface RfcWorkLine {
  /** ПереченьРабот.КраткоеОписание (250). */
  readonly shortDescription: string;
}

export interface RfcWorkContent {
  readonly clientId: string;
  readonly projectId: string | null;
  readonly basisDocumentId: string | null;
  readonly systemId: string;
  readonly typeRfc: string | null;
  readonly name: string;
  readonly description: string;
  readonly requiredDate: string | null;
  readonly plannedDate: string | null;
  readonly initialRequiredDate: string | null;
  readonly responsibleEmployeeId: string | null;
  readonly authorId: string | null;
  readonly initiatorId: string | null;
  readonly executorEmployeeIds: readonly string[];
  readonly contractId: string | null;
  readonly organizationId: string | null;
  readonly comment: string | null;
  readonly clientComment: string | null;
  readonly descriptionForLuvr: string | null;
  readonly descriptionForRelease: string | null;
  readonly paymentByRfc: boolean;
  readonly budgetControlEnabled: boolean;
  readonly clientApproved: boolean;
  readonly isInternal: boolean;
  readonly useForSite: boolean;
  readonly cause: string | null;
  readonly dependency: string | null;
  readonly bitrixTaskNumber: string | null;
  readonly bitrixUrl: string | null;
  readonly sourceUrl: string | null;
  readonly userId: string | null;
  readonly agreedHours: Decimal;
  readonly prepaidHours: Decimal;
  readonly executionTermDays: bigint | null;
  readonly additionalAgreementNumber: string | null;
  readonly additionalAgreementDate: string | null;
  readonly billingCloseDate: string | null;
  readonly workLines: readonly RfcWorkLine[];
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
}

export interface Rfc extends RfcWorkContent {
  readonly id: string;
  readonly tenantId: string;
  readonly version: bigint;
  readonly status: RfcStatus;
  readonly statusDate: string;
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly deletedBy: string | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

/** Every mutable dump-derived RFC field; lifecycle fields live on Rfc. */
type RfcContent = RfcWorkContent;

/** Scalar patch fields; every field is independent so a partial write never resets a sibling value. */
interface RfcPatchFields {
  readonly clientId: string;
  readonly projectId: string | null;
  readonly basisDocumentId: string | null;
  readonly systemId: string;
  readonly typeRfc: string | null;
  readonly name: string;
  readonly description: string;
  readonly requiredDate: string | null;
  readonly plannedDate: string | null;
  readonly initialRequiredDate: string | null;
  readonly responsibleEmployeeId: string | null;
  readonly authorId: string | null;
  readonly initiatorId: string | null;
  readonly executorEmployeeIds: readonly string[];
  readonly contractId: string | null;
  readonly organizationId: string | null;
  readonly comment: string | null;
  readonly clientComment: string | null;
  readonly descriptionForLuvr: string | null;
  readonly descriptionForRelease: string | null;
  readonly paymentByRfc: boolean;
  readonly budgetControlEnabled: boolean;
  readonly clientApproved: boolean;
  readonly isInternal: boolean;
  readonly useForSite: boolean;
  readonly cause: string | null;
  readonly dependency: string | null;
  readonly bitrixTaskNumber: string | null;
  readonly bitrixUrl: string | null;
  readonly sourceUrl: string | null;
  readonly userId: string | null;
  readonly agreedHours: Decimal;
  readonly prepaidHours: Decimal;
  readonly executionTermDays: bigint | null;
  readonly additionalAgreementNumber: string | null;
  readonly additionalAgreementDate: string | null;
  readonly billingCloseDate: string | null;
  readonly workLines: readonly RfcWorkLine[];
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
}

type RfcPatch = {
  -readonly [TKey in keyof RfcPatchFields]?: RfcPatchFields[TKey];
};

export interface RfcWorkLineView {
  readonly shortDescription: string;
}

export interface RfcView {
  readonly id: string;
  readonly clientId: string;
  readonly projectId: string | null;
  readonly systemId: string;
  readonly name: string;
  readonly description: string;
  readonly status: RfcStatus;
  readonly statusDate: string;
  readonly requiredDate: string | null;
  readonly plannedDate: string | null;
  readonly typeRfc: string | null;
  readonly clientApproved: boolean;
  readonly agreedHours: string;
  readonly workLines: readonly RfcWorkLineView[];
  readonly version: bigint;
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
  /** Internal-only fields are absent for client actors and named in redactedFields. */
  readonly basisDocumentId?: string | null;
  readonly contractId?: string | null;
  readonly organizationId?: string | null;
  readonly responsibleEmployeeId?: string | null;
  readonly authorId?: string | null;
  readonly initiatorId?: string | null;
  readonly executorEmployeeIds?: readonly string[];
  readonly prepaidHours?: string;
  readonly paymentByRfc?: boolean;
  readonly budgetControlEnabled?: boolean;
  readonly isInternal?: boolean;
  readonly useForSite?: boolean;
  readonly cause?: string | null;
  readonly comment?: string | null;
  readonly clientComment?: string | null;
  readonly descriptionForLuvr?: string | null;
  readonly descriptionForRelease?: string | null;
  readonly dependency?: string | null;
  readonly bitrixTaskNumber?: string | null;
  readonly bitrixUrl?: string | null;
  readonly sourceUrl?: string | null;
  readonly userId?: string | null;
  readonly initialRequiredDate?: string | null;
  readonly executionTermDays?: string | null;
  readonly additionalAgreementNumber?: string | null;
  readonly additionalAgreementDate?: string | null;
  readonly billingCloseDate?: string | null;
  readonly sourceCode?: string | null;
  readonly sourceUuid?: string | null;
  readonly redactedFields: readonly string[];
}

// ---------------------------------------------------------------------------
// RFCДляОплаты registration
// ---------------------------------------------------------------------------

export interface RfcPaymentRegistration {
  readonly tenantId: string;
  readonly rfcId: string;
  readonly responsibleEmployeeId: string | null;
  readonly clientId: string;
  readonly updatedAt: UtcTimestamp;
  /** КоличествоЧасов. */
  readonly agreedHours: string;
  /** ВремяОтветственногоЗаRFC = КоличествоЧасов*60 minus КлиентскоеВремя. */
  readonly responsibleTimeForRfcMinutes: string;
  readonly clientMinutes: string;
  readonly responsibleActualMinutes: string;
  readonly executorActualMinutes: string;
  readonly curatorActualMinutes: string;
}

// ---------------------------------------------------------------------------
// History (ЗаданиеИстория / СтатусыЗаданий status-change evidence)
// ---------------------------------------------------------------------------

export type RfcWriteOperation =
  | "create"
  | "create-from-project"
  | "create-copy"
  | "update"
  | "status"
  | "soft-delete";

export type RfcHistorySnapshot = Omit<
  RfcWorkContent,
  "agreedHours" | "prepaidHours" | "executionTermDays"
> & {
  readonly status: RfcStatus;
  readonly statusDate: string;
  /** Hours are formatted once so the snapshot stays immutable and exact. */
  readonly agreedHours: string;
  readonly prepaidHours: string;
  readonly executionTermDays: string | null;
};

export interface RfcHistoryEntry {
  readonly id: string;
  readonly tenantId: string;
  readonly rfcId: string;
  /** 1-based, monotonically increasing revision per RFC. */
  readonly revision: number;
  /** RFC version after the write. */
  readonly version: bigint;
  readonly operation: RfcWriteOperation;
  readonly beforeStatus: RfcStatus | null;
  readonly afterStatus: RfcStatus;
  readonly actorId: string;
  readonly occurredAt: UtcTimestamp;
  readonly snapshot: RfcHistorySnapshot;
}

// ---------------------------------------------------------------------------
// Exact-decimal hours calculator
// ---------------------------------------------------------------------------

export type RfcHoursResultKind =
  | "WITHIN_LIMIT"
  | "AGREED_HOURS_EXCEEDED"
  | "PROJECT_HOURS_EXCEEDED"
  | "MISSING_AGREED_HOURS"
  | "MISSING_PROJECT_HOURS";

/**
 * Exact hours breakdown. Every string is canonical decimal text produced from
 * bigint arithmetic; no JavaScript number participates in any calculation.
 */
export interface RfcHoursBreakdown {
  readonly agreedHours: string | null;
  readonly projectAgreedHours: string | null;
  readonly otherRfcHours: string;
  /** SUM(КоличествоЧасов) of the RFC and the other project RFCs. */
  readonly projectAllocatedHours: string | null;
  readonly spentMinutes: string;
  /** Spent minutes rounded half-up to two hour decimals for display only. */
  readonly spentHours: string;
  readonly agreedLimitMinutes: string | null;
  readonly agreedOverrunMinutes: string;
  readonly agreedOverrunHours: string;
  readonly remainingAgreedHours: string | null;
  readonly remainingProjectHours: string | null;
  readonly projectOverrunHours: string;
}

export interface RfcHoursResult {
  readonly kind: RfcHoursResultKind;
  readonly breakdown: RfcHoursBreakdown;
}

export interface RfcHoursInput {
  /** Document.Задание.КоличествоЧасов; null/undefined yields a typed missing result. */
  readonly agreedHours?: Decimal | string | null;
  /** Document.Проект.КоличествоЧасов; null/undefined yields a typed missing result. */
  readonly projectAgreedHours?: Decimal | string | null;
  /** SUM of the other RFCs' КоличествоЧасов for the same project. */
  readonly otherRfcHours?: readonly (Decimal | string)[];
  /** SUM(Задача.ВремяДляКлиента) in whole minutes; JS numbers are rejected. */
  readonly spentMinutes?: bigint | string;
}

export interface RfcHoursCalculator {
  readonly calculate: (input: RfcHoursInput) => RfcHoursResult;
  /** calculate() plus a typed RFCMANAGEMENT_HOURS_OVER_LIMIT for overruns. */
  readonly assertWithinLimits: (input: RfcHoursInput) => RfcHoursResult;
}

// ---------------------------------------------------------------------------
// Child tasks and billing lock evidence
// ---------------------------------------------------------------------------

export interface RfcChildTask {
  readonly taskId: string;
  readonly rfcId: string;
  /** Enum.СтатусыЗадач value; kept as an opaque workflow string. */
  readonly status: string;
  readonly isDeleted: boolean;
  /** Документ.Задача.Основание or ПодПроект link used by the object module. */
  readonly linkedBy: "basis" | "subproject";
  readonly clientMinutes: bigint;
  readonly responsibleActualMinutes: bigint;
  readonly executorActualMinutes: bigint;
  readonly curatorActualMinutes: bigint;
}

export interface RfcBillingLock {
  /** Документ.ЛистУчета reference, or null when the RFC is not fixed there. */
  readonly workSheetId: string | null;
  /** Документ.РасчетныйЛистОтвественного reference, or null. */
  readonly settlementSheetId: string | null;
}

// ---------------------------------------------------------------------------
// Transition policy
// ---------------------------------------------------------------------------

export type RfcTransitionCode =
  | "STATUS_UNCHANGED"
  | "STATUS_CHANGE"
  | "PAYMENT_COERCION"
  | "OPEN_CHILD_TASKS"
  | "HOURS_OVER_LIMIT"
  | "BILLING_LOCKED"
  | "TERMINAL_STATUS_LOCKED"
  | "RFC_DELETED";

export interface RfcTransitionState {
  readonly status: RfcStatus;
  readonly isDeleted: boolean;
  readonly paymentByRfc: boolean;
  readonly budgetControlEnabled: boolean;
}

export interface RfcTransitionRequest {
  readonly current: RfcTransitionState;
  readonly requestedStatus: RfcStatus;
  /** Full-rights administrator bypasses only the agreed-hours check, exactly as the BSL does. */
  readonly actorFullRights?: boolean;
  readonly childTasks?: readonly RfcChildTask[];
  readonly billingLock?: RfcBillingLock | null;
  /** Required evidence for the terminal agreed-hours check; ignored for non-terminal writes. */
  readonly hoursInput?: RfcHoursInput | null;
}

export interface RfcTransitionDecision {
  readonly allowed: boolean;
  readonly code: RfcTransitionCode;
  readonly requestedStatus: RfcStatus;
  /** Status that would be persisted: requested, coerced to Закрыт, or the current status. */
  readonly targetStatus: RfcStatus;
  readonly coerced: boolean;
  readonly statusDateChanges: boolean;
  readonly blockingChildTaskIds: readonly string[];
  readonly billingDocuments: readonly string[];
  readonly hours: RfcHoursResult | null;
  readonly reasons: readonly string[];
}

export interface RfcTransitionPolicy {
  readonly evaluate: (request: RfcTransitionRequest) => RfcTransitionDecision;
  /** evaluate() plus the matching typed error for a denied transition. */
  readonly assert: (request: RfcTransitionRequest) => RfcTransitionDecision;
}

// ---------------------------------------------------------------------------
// Parity notes (active contradictions preserved, never silently fixed)
// ---------------------------------------------------------------------------

export interface RfcParityNote {
  readonly id: string;
  readonly summary: string;
  readonly bslEvidence: string;
  readonly activeBehaviour: string;
  readonly contradiction: string;
}

export const RFC_PARITY_NOTES: readonly RfcParityNote[] = Object.freeze([
  Object.freeze({
    id: "status-role-bypass-unused",
    summary: "The status-edit role bypass is computed but never applied.",
    bslEvidence: "Documents/Задание/Ext/ObjectModule.bsl:249-255,270-282",
    activeBehaviour:
      "The billing lock applies to every actor, including ПолныеПрава and РедактированиеСтатусовВRFC.",
    contradiction:
      "ДоступнаРольДляРедактирования is assigned but never branched on; granting a bypass would change active behaviour.",
  }),
  Object.freeze({
    id: "waiting-payment-dead-branch",
    summary: "The 'only ВРаботе or СогласованиеБюджета' branch is unreachable.",
    bslEvidence: "Documents/Задание/Ext/ObjectModule.bsl:365-404",
    activeBehaviour:
      "A locked RFC whose previous status is Сделан has every status change refused with the billing document references.",
    contradiction:
      "The lock is defined by a filled ЛистУчета or РасчетныйЛистОтвественного, so the earlier message always blocks before that branch can allow two statuses.",
  }),
  Object.freeze({
    id: "two-child-task-closed-sets",
    summary: "Two active child-task checks use different closed-status sets.",
    bslEvidence:
      "Documents/Задание/Ext/ObjectModule.bsl:283-330 and 472-492",
    activeBehaviour:
      "To Сделан/Закрыт the strict set {Сделано, Аннулирована} applies; terminal validation uses {ПостановкаЗадачи, Сделано, Аннулирована}.",
    contradiction:
      "A child task in ПостановкаЗадачи blocks Сделан/Закрыт through one rule but not the other; both rules are preserved separately.",
  }),
  Object.freeze({
    id: "hours-check-full-rights-bypass",
    summary: "Only the agreed-hours check is bypassed for full rights.",
    bslEvidence: "Documents/Задание/Ext/ObjectModule.bsl:83-88,428-463",
    activeBehaviour:
      "The agreed-hours overrun is skipped for ПолныеПрава or when КонтрольБюджета is off; the project-hours allocation check always runs.",
    contradiction:
      "Budget-control disabling itself requires full rights, so the bypass and the guard overlap for internal actors.",
  }),
  Object.freeze({
    id: "client-budget-control-exemption",
    summary: "Clients are exempt from the budget-control disable guard.",
    bslEvidence: "Documents/Задание/Ext/ObjectModule.bsl:128-137",
    activeBehaviour:
      "An internal actor without full rights cannot disable КонтрольБюджета; a client actor is exempt from that specific message.",
    contradiction:
      "Client RFC creation is deferred in this module (clients are read-only), so the exemption is documented rather than exposed as a silent role bypass.",
  }),
  Object.freeze({
    id: "author-type-mismatch",
    summary: "Автор metadata and the BSL default disagree.",
    bslEvidence:
      "Documents/Задание.xml attribute Автор (Сотрудники|СотрудникиКлиента); ObjectModule.bsl:85-88",
    activeBehaviour:
      "Автор defaults to ПараметрыСеанса.ТекущийПользователь, and the actor-to-employee default is deferred to the composition root.",
    contradiction:
      "The stored type does not include Catalog.Пользователи; the active assignment is preserved as documented, not invented as a new user link.",
  }),
  Object.freeze({
    id: "posting-handler-unreachable",
    summary: "ОбработкаПроведения exists although Posting=Deny.",
    bslEvidence: "Documents/Задание.xml Posting=Deny; ObjectModule.bsl:6-8",
    activeBehaviour: "RFC status changes happen on every write through ПриЗаписи, not through posting.",
    contradiction: "The posting handler cannot run in normal operation; the module implements the ПриЗаписи path only.",
  }),
  Object.freeze({
    id: "exchange-load-bypass",
    summary: "Exchange loading returns before every rule.",
    bslEvidence: "Documents/Задание/Ext/ObjectModule.bsl:56-59,79-83",
    activeBehaviour: "The module always validates and records history; there is no silent bypass flag.",
    contradiction:
      "A migration load path needs an explicit M-006 import command; exposing ОбменДанными.Загрузка here would bypass history and registration.",
  }),
  Object.freeze({
    id: "form-status-picker-role-checks",
    summary: "The status picker mixes commented-out and contradictory role checks.",
    bslEvidence:
      "Documents/Задание/Forms/ФормаДокумента/Ext/Form/Module.bsl:1096-1123,342-347",
    activeBehaviour:
      "Server-side status validation stays with the object module's billing and terminal rules; the picker hides Закрыт except from ВРаботе/Сделан and exposes the full list to full rights or the assistant director.",
    contradiction:
      "The assistant-director exclusion in the picker is commented out, and the read-only expression ORs two negated role checks, so it is true for almost every actor. It is UI-only and is not reproduced as a security boundary.",
  }),
  Object.freeze({
    id: "release-document-absent",
    summary: "The form references a Релиз field that the document metadata does not define.",
    bslEvidence:
      "Documents/Задание/Forms/ФормаДокумента/Ext/Form/Module.bsl:974-1011; Documents/Задание.xml has no Релиз attribute",
    activeBehaviour:
      "Only the existing ОписаниеДляРелиза field is validated for release statuses; no release link is invented.",
    contradiction:
      "The form's Релиз/ОписаниеДляРелиза rule cannot be fully reproduced without inventing a document attribute; release linkage is deferred to M-025.",
  }),
]);

// ---------------------------------------------------------------------------
// Command inputs
// ---------------------------------------------------------------------------

export interface CreateRfcInput {
  readonly clientId: string;
  readonly projectId?: string | null;
  readonly basisDocumentId?: string | null;
  readonly systemId: string;
  readonly typeRfc?: string | null;
  readonly name: string;
  readonly description: string;
  readonly status?: RfcStatus;
  readonly statusDate?: string;
  readonly requiredDate?: string | null;
  readonly plannedDate?: string | null;
  readonly initialRequiredDate?: string | null;
  readonly responsibleEmployeeId?: string | null;
  readonly authorId?: string | null;
  readonly initiatorId?: string | null;
  readonly executorEmployeeIds?: readonly string[];
  readonly contractId?: string | null;
  readonly organizationId?: string | null;
  readonly comment?: string | null;
  readonly clientComment?: string | null;
  readonly descriptionForLuvr?: string | null;
  readonly descriptionForRelease?: string | null;
  readonly paymentByRfc?: boolean;
  readonly budgetControlEnabled?: boolean;
  readonly clientApproved?: boolean;
  readonly isInternal?: boolean;
  readonly useForSite?: boolean;
  readonly cause?: string | null;
  readonly dependency?: string | null;
  readonly bitrixTaskNumber?: string | null;
  readonly bitrixUrl?: string | null;
  readonly sourceUrl?: string | null;
  readonly userId?: string | null;
  readonly agreedHours?: Decimal | string;
  readonly prepaidHours?: Decimal | string;
  readonly executionTermDays?: bigint | string | null;
  readonly additionalAgreementNumber?: string | null;
  readonly additionalAgreementDate?: string | null;
  readonly billingCloseDate?: string | null;
  readonly workLines?: readonly RfcWorkLineInput[];
  readonly sourceCode?: string | null;
  readonly sourceUuid?: string | null;
}

export interface RfcWorkLineInput {
  readonly shortDescription: string;
}

export interface CreateRfcFromProjectInput {
  readonly projectId: string;
  readonly systemId: string;
  readonly typeRfc?: string | null;
  readonly name: string;
  readonly description: string;
  readonly status?: RfcStatus;
  readonly statusDate?: string;
  readonly requiredDate?: string | null;
  readonly plannedDate?: string | null;
  readonly responsibleEmployeeId?: string | null;
  readonly authorId?: string | null;
  readonly initiatorId?: string | null;
  readonly organizationId?: string | null;
  readonly comment?: string | null;
  readonly clientComment?: string | null;
  readonly descriptionForLuvr?: string | null;
  readonly descriptionForRelease?: string | null;
  readonly clientApproved?: boolean;
  readonly useForSite?: boolean;
  readonly cause?: string | null;
  readonly dependency?: string | null;
  readonly bitrixTaskNumber?: string | null;
  readonly bitrixUrl?: string | null;
  readonly sourceUrl?: string | null;
  readonly userId?: string | null;
  readonly agreedHours?: Decimal | string;
  readonly prepaidHours?: Decimal | string;
  readonly executionTermDays?: bigint | string | null;
  readonly additionalAgreementNumber?: string | null;
  readonly additionalAgreementDate?: string | null;
  readonly billingCloseDate?: string | null;
  readonly workLines?: readonly RfcWorkLineInput[];
  readonly sourceCode?: string | null;
  readonly sourceUuid?: string | null;
}

export interface CopyRfcInput {
  readonly sourceRfcId: string;
  readonly name: string;
  readonly description: string;
  readonly requiredDate?: string | null;
}

export interface UpdateRfcInput {
  readonly rfcId: string;
  readonly expectedVersion: bigint;
  readonly clientId?: string;
  readonly projectId?: string | null;
  readonly systemId?: string;
  readonly typeRfc?: string | null;
  readonly name?: string;
  readonly description?: string;
  readonly requiredDate?: string | null;
  readonly plannedDate?: string | null;
  readonly responsibleEmployeeId?: string | null;
  readonly authorId?: string | null;
  readonly initiatorId?: string | null;
  readonly executorEmployeeIds?: readonly string[];
  readonly contractId?: string | null;
  readonly organizationId?: string | null;
  readonly comment?: string | null;
  readonly clientComment?: string | null;
  readonly descriptionForLuvr?: string | null;
  readonly descriptionForRelease?: string | null;
  readonly paymentByRfc?: boolean;
  readonly budgetControlEnabled?: boolean;
  readonly clientApproved?: boolean;
  readonly isInternal?: boolean;
  readonly useForSite?: boolean;
  readonly cause?: string | null;
  readonly dependency?: string | null;
  readonly bitrixTaskNumber?: string | null;
  readonly bitrixUrl?: string | null;
  readonly sourceUrl?: string | null;
  readonly userId?: string | null;
  readonly agreedHours?: Decimal | string;
  readonly prepaidHours?: Decimal | string;
  readonly executionTermDays?: bigint | string | null;
  readonly additionalAgreementNumber?: string | null;
  readonly additionalAgreementDate?: string | null;
  readonly billingCloseDate?: string | null;
  readonly workLines?: readonly RfcWorkLineInput[];
  readonly sourceCode?: string | null;
  readonly sourceUuid?: string | null;
}

export interface UpsertRfcInput extends CreateRfcInput {
  /** Idempotent upsert key: the source document number (unique per tenant). */
  readonly sourceCode: string;
  /** Migration-only: an existing RFC's status must be repeated unchanged. */
  readonly status?: RfcStatus;
}

export interface ChangeRfcStatusInput {
  readonly rfcId: string;
  readonly expectedVersion: bigint;
  readonly status: RfcStatus;
  readonly statusDate?: string;
  readonly cause?: string | null;
}

export interface SoftDeleteRfcInput {
  readonly rfcId: string;
  readonly expectedVersion: bigint;
}

export interface ListRfcsOptions {
  readonly includeDeleted?: boolean;
}

export interface RfcHistoryAppendRequest {
  readonly transaction: RfcTransaction;
  readonly rfc: Rfc;
  readonly operation: RfcWriteOperation;
  readonly actorId: string;
  readonly occurredAt: UtcTimestamp;
  readonly beforeStatus: RfcStatus | null;
}

export interface RfcWriteResult {
  readonly rfc: RfcView;
  /** The appended snapshot, or null when the write was an idempotent no-op. */
  readonly history: RfcHistoryEntry | null;
  readonly creationMode?: "manual" | "from-project" | "copy";
}

export interface RfcStatusChangeResult extends RfcWriteResult {
  readonly decision: RfcTransitionDecision;
}

export interface RfcUpsertResult {
  readonly rfc: RfcView;
  readonly created: boolean;
  readonly changed: boolean;
  readonly history: RfcHistoryEntry | null;
}

// ---------------------------------------------------------------------------
// Repository and transaction ports
// ---------------------------------------------------------------------------

export interface RfcRepository {
  readonly findById: (id: string) => Promise<Rfc | null>;
  readonly findBySourceCode: (
    tenantId: string,
    sourceCode: string,
  ) => Promise<Rfc | null>;
  readonly listByTenant: (tenantId: string) => Promise<readonly Rfc[]>;
  /**
   * Client-scoped read: the adapter resolves the owning tenant from its
   * repository scope and returns the RFCs of this counterparty. Counterparty
   * ids reused across tenants fail closed.
   */
  readonly listByClient: (clientId: string) => Promise<readonly Rfc[]>;
  readonly insert: (record: Rfc) => Promise<void>;
  readonly save: (record: Rfc, expectedVersion: bigint) => Promise<void>;
}

export interface RfcHistoryRepository {
  readonly listByRfc: (
    tenantId: string,
    rfcId: string,
  ) => Promise<readonly RfcHistoryEntry[]>;
  /** Append-only: implementations must reject updates and duplicate revisions. */
  readonly append: (entry: RfcHistoryEntry) => Promise<void>;
}

export interface RfcPaymentRegistrationRepository {
  readonly get: (
    tenantId: string,
    rfcId: string,
  ) => Promise<RfcPaymentRegistration | null>;
  readonly upsert: (record: RfcPaymentRegistration) => Promise<void>;
  readonly clear: (tenantId: string, rfcId: string) => Promise<void>;
  readonly listByTenant: (
    tenantId: string,
  ) => Promise<readonly RfcPaymentRegistration[]>;
}

export interface RfcRepositories {
  readonly rfcs: RfcRepository;
  readonly history: RfcHistoryRepository;
  readonly paymentRegistrations: RfcPaymentRegistrationRepository;
}

export interface RfcTransaction extends RfcRepositories {
  readonly id: string;
}

/** PostgreSQL-ready unit of work; services never hold a pool. */
export interface RfcTransactionManager {
  readonly run: <TResult>(
    operation: (transaction: RfcTransaction) => Promise<TResult>,
  ) => Promise<TResult>;
}

// ---------------------------------------------------------------------------
// Opaque reference ports
// ---------------------------------------------------------------------------

/** Narrow read-only projection of the M-020 project aggregate. */
export interface RfcProjectReference {
  readonly projectId: string;
  readonly clientId: string;
  readonly contractId: string | null;
  readonly isInternal: boolean;
  readonly financialApproved: boolean;
  /** Document.Проект.КоличествоЧасов. */
  readonly agreedHours: Decimal;
  readonly executorEmployeeIds: readonly string[];
}

export interface RfcProjectPort {
  readonly get: (input: {
    readonly tenantId: string;
    readonly projectId: string;
  }) => Promise<RfcProjectReference | null>;
}

export interface RfcCounterpartyReference {
  readonly counterpartyId: string;
  readonly paymentByRfc: boolean;
}

export interface RfcCounterpartyPort {
  readonly get: (input: {
    readonly tenantId: string;
    readonly counterpartyId: string;
  }) => Promise<RfcCounterpartyReference | null>;
}

export interface RfcEmployeePort {
  readonly exists: (input: {
    readonly tenantId: string;
    readonly employeeId: string;
  }) => Promise<boolean>;
}

export type RfcReferenceKind =
  | "system"
  | "contract"
  | "organization"
  | "user";

export interface RfcReferencePort {
  readonly exists: (input: {
    readonly tenantId: string;
    readonly kind: RfcReferenceKind;
    readonly id: string;
  }) => Promise<boolean>;
}

export interface RfcTaskPort {
  readonly listByRfc: (input: {
    readonly tenantId: string;
    readonly rfcId: string;
  }) => Promise<readonly RfcChildTask[]>;
}

export interface RfcBillingLockPort {
  readonly get: (input: {
    readonly tenantId: string;
    readonly rfcId: string;
  }) => Promise<RfcBillingLock>;
}

// ---------------------------------------------------------------------------
// Log markers (never include payloads, identifiers, hours or personal data)
// ---------------------------------------------------------------------------

export const RFC_LOG_MARKERS = Object.freeze({
  validateStatus: "[RfcManagement][RfcTransitionPolicy][BLOCK_VALIDATE_STATUS]",
  parityNotes: "[RfcManagement][RfcTransitionPolicy][BLOCK_PARITY_NOTES]",
  calculateHours: "[RfcManagement][RfcHoursCalculator][BLOCK_CALCULATE_HOURS]",
  appendSnapshot: "[RfcManagement][RfcHistoryService][BLOCK_APPEND_SNAPSHOT]",
  readHistory: "[RfcManagement][RfcHistoryService][BLOCK_READ_HISTORY]",
  createRfc: "[RfcManagement][RfcService][BLOCK_CREATE_RFC]",
  createFromProject: "[RfcManagement][RfcService][BLOCK_CREATE_FROM_PROJECT]",
  copyRfc: "[RfcManagement][RfcService][BLOCK_COPY_RFC]",
  upsertRfc: "[RfcManagement][RfcService][BLOCK_UPSERT_RFC]",
  updateRfc: "[RfcManagement][RfcService][BLOCK_UPDATE_RFC]",
  changeStatus: "[RfcManagement][RfcService][BLOCK_CHANGE_STATUS]",
  softDeleteRfc: "[RfcManagement][RfcService][BLOCK_SOFT_DELETE_RFC]",
  rfcView: "[RfcManagement][RfcService][BLOCK_RFC_VIEW]",
  registration: "[RfcManagement][RfcPaymentRegistration][BLOCK_SYNC_REGISTRATION]",
  commit: "[RfcManagement][RfcUnitOfWork][BLOCK_COMMIT]",
  rollback: "[RfcManagement][RfcUnitOfWork][BLOCK_ROLLBACK]",
});

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_ID_LENGTH = 128;
const MAX_NAME_LENGTH = 150;
const MAX_DESCRIPTION_LENGTH = 1_000_000;
const MAX_TEXT_LENGTH = 1_000_000;
const MAX_TYPE_LENGTH = 128;
const MAX_DEPENDENCY_LENGTH = 11;
const MAX_BITRIX_TASK_NUMBER_LENGTH = 10;
const MAX_URL_LENGTH = 200;
const MAX_ADDITIONAL_AGREEMENT_NUMBER_LENGTH = 25;
const MAX_WORK_LINE_LENGTH = 250;
const MAX_HOURS_COEFFICIENT = 9_999_999_999n;
const MAX_MINUTES = 999_999_999_999n;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const SINGLE_LINE_PATTERN = /[\n\r]/;
const ZERO_HOURS: Decimal = decimalFromParts(0n, 2);

/**
 * Every command/actor/options value must be a plain object whose data lives
 * exclusively in its own properties. Inherited or accessor-backed fields are
 * rejected instead of silently read through the prototype chain, so an
 * inherited permissions array or payment flag cannot bypass validation.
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

function requireBoundedString(
  value: unknown,
  field: string,
  maxLength: number,
  options: { readonly multiline?: boolean } = {},
): string {
  if (typeof value !== "string") {
    failInvalid(field, "must be a string.");
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    failInvalid(field, "must not be empty.");
  }
  if (trimmed.length > maxLength) {
    failInvalid(field, `must be no longer than ${maxLength} characters.`);
  }
  if (trimmed !== value || CONTROL_CHARACTER_PATTERN.test(value)) {
    failInvalid(
      field,
      "must not contain surrounding whitespace or control characters.",
    );
  }
  if (options.multiline !== true && SINGLE_LINE_PATTERN.test(value)) {
    failInvalid(field, "must be a single line.");
  }
  return value;
}

function requireId(value: unknown, field: string): string {
  return requireBoundedString(value, field, MAX_ID_LENGTH);
}

function nullableId(value: unknown, field: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireId(value, field);
}

function nullableText(
  value: unknown,
  field: string,
  maxLength: number,
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string") {
    failInvalid(field, "must be a string or null.");
  }
  if (value.length > maxLength) {
    failInvalid(field, `must be no longer than ${maxLength} characters.`);
  }
  if (CONTROL_CHARACTER_PATTERN.test(value)) {
    failInvalid(field, "must not contain control characters.");
  }
  return value.length === 0 ? null : value;
}

function requireName(value: unknown): string {
  return requireBoundedString(value, "name", MAX_NAME_LENGTH);
}

function requireDescription(value: unknown): string {
  return requireBoundedString(value, "description", MAX_DESCRIPTION_LENGTH, {
    multiline: true,
  });
}

function requireEnumText(value: unknown, field: string): string {
  return requireBoundedString(value, field, MAX_TYPE_LENGTH);
}

function requireSourceCode(value: unknown): string {
  return requireBoundedString(value, "sourceCode", 9);
}

function requireSourceUuid(value: unknown): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    failInvalid("sourceUuid", "must be a canonical UUID.");
  }
  return value.toLowerCase();
}

function requireDateOnly(value: unknown, field: string): string {
  if (typeof value !== "string" || !ISO_DATE_PATTERN.test(value)) {
    failInvalid(field, "must be a date-only string in YYYY-MM-DD format.");
  }
  const [yearText = "", monthText = "", dayText = ""] = value.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    failInvalid(field, "must be a valid calendar date.");
  }
  return value;
}

function nullableDateOnly(value: unknown, field: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireDateOnly(value, field);
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    failInvalid(field, "must be a boolean.");
  }
  return value;
}

function requireExpectedVersion(value: unknown): bigint {
  if (typeof value !== "bigint" || value < 1n) {
    failInvalid("expectedVersion", "must be a positive bigint.");
  }
  return value;
}

function isDecimalLike(value: unknown): value is Decimal {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as Partial<Decimal>).coefficient === "bigint" &&
    Number.isInteger((value as Partial<Decimal>).scale)
  );
}

function coerceHours(value: unknown, field: string): Decimal {
  let parsed: Decimal;
  if (typeof value === "string") {
    try {
      parsed = parseDecimal(value);
    } catch {
      failInvalid(field, "must be a plain decimal string.");
    }
  } else if (isDecimalLike(value)) {
    parsed = value as Decimal;
  } else {
    failInvalid(field, "must be a plain decimal string or Decimal; JS numbers are not accepted.");
  }
  if (parsed.scale > 2) {
    failInvalid(field, "must have at most 2 fractional digits.");
  }
  const normalised =
    parsed.scale === 2
      ? parsed
      : decimalFromParts(parsed.coefficient * 10n ** BigInt(2 - parsed.scale), 2);
  if (
    normalised.coefficient > MAX_HOURS_COEFFICIENT ||
    normalised.coefficient < -MAX_HOURS_COEFFICIENT
  ) {
    failInvalid(field, "must fit the dump decimal(10,2) column.");
  }
  return normalised;
}

function requireExecutionTermDays(value: unknown): bigint | null {
  if (value === undefined || value === null) {
    return null;
  }
  let parsed: bigint;
  if (typeof value === "bigint") {
    parsed = value;
  } else if (typeof value === "string" && /^\d+$/.test(value)) {
    parsed = BigInt(value);
  } else {
    failInvalid(
      "executionTermDays",
      "must be a non-negative bigint or digit string; JS numbers are not accepted.",
    );
  }
  if (parsed < 0n || parsed > 99_999n) {
    failInvalid("executionTermDays", "must fit the dump decimal(5,0) column.");
  }
  return parsed;
}

function requireMinutes(value: unknown, field: string): bigint {
  let parsed: bigint;
  if (typeof value === "bigint") {
    parsed = value;
  } else if (typeof value === "string" && /^\d+$/.test(value)) {
    parsed = BigInt(value);
  } else {
    failInvalid(field, "must be a non-negative bigint or digit string; JS numbers are not accepted.");
  }
  if (parsed < 0n || parsed > MAX_MINUTES) {
    failInvalid(field, "must be a non-negative whole number of minutes.");
  }
  return parsed;
}

function requireOptionalMinutes(value: unknown, field: string): bigint {
  if (value === undefined || value === null) {
    return 0n;
  }
  return requireMinutes(value, field);
}

function requireIdList(value: unknown, field: string): readonly string[] {
  if (value === undefined || value === null) {
    return Object.freeze([]);
  }
  if (!Array.isArray(value)) {
    failInvalid(field, "must be an array.");
  }
  const ids = new Set<string>();
  for (const item of value) {
    ids.add(requireId(item, field));
  }
  return Object.freeze([...ids].sort());
}

function requireWorkLines(value: unknown): readonly RfcWorkLine[] {
  if (value === undefined || value === null) {
    return Object.freeze([]);
  }
  if (!Array.isArray(value)) {
    failInvalid("workLines", "must be an array.");
  }
  const lines: RfcWorkLine[] = [];
  for (const [index, rawLine] of value.entries()) {
    const record = requirementRecord(rawLine, `workLines[${index}]`);
    lines.push(
      Object.freeze({
        shortDescription: requireBoundedString(
          record["shortDescription"],
          "workLines.shortDescription",
          MAX_WORK_LINE_LENGTH,
        ),
      }),
    );
  }
  return Object.freeze(lines);
}

function requireScopeAssignment(
  value: unknown,
  index: number,
): RfcScopeAssignment {
  const record = requirementRecord(value, `projectAssignments[${index}]`);
  const projectId = requireId(record["projectId"], "projectAssignments.projectId");
  const scopes: RfcProjectScope[] = [];
  const rawScopes = record["scopes"];
  if (!Array.isArray(rawScopes)) {
    failInvalid("projectAssignments.scopes", "must be an array.");
  }
  for (const rawScope of rawScopes) {
    if (typeof rawScope !== "string" || !PROJECT_SCOPE_SET.has(rawScope)) {
      failPolicy(
        "projectAssignments.scopes contains a scope outside the canonical M-003 set.",
        "projectAssignments.scopes",
        "scope",
      );
    }
    scopes.push(rawScope as RfcProjectScope);
  }
  return Object.freeze({ projectId, scopes: Object.freeze(scopes) });
}

function requireActor(value: unknown): RfcActor {
  const record = requirementRecord(value, "actor");
  const id = requireId(record["id"], "actor.id");
  const kind = record["kind"];
  if (kind !== "internal" && kind !== "client") {
    failInvalid("actor.kind", "must be internal or client.");
  }
  const employerId = requireId(record["employerId"], "actor.employerId");
  const rawRoles = record["roles"];
  if (!Array.isArray(rawRoles)) {
    failInvalid("actor.roles", "must be an array.");
  }
  const roles: string[] = [];
  for (const role of rawRoles) {
    roles.push(requireBoundedString(role, "actor.roles", 64));
  }
  const rawPermissions = record["permissions"];
  if (!Array.isArray(rawPermissions)) {
    failInvalid("actor.permissions", "must be an array.");
  }
  const permissions: string[] = [];
  for (const permission of rawPermissions) {
    if (typeof permission !== "string" || !PERMISSION_SET.has(permission)) {
      failPolicy(
        "actor.permissions contains a permission outside the canonical identity set.",
        "actor.permissions",
        "permission",
      );
    }
    permissions.push(permission);
  }
  const assignments: RfcScopeAssignment[] = [];
  const rawAssignments = record["projectAssignments"];
  if (rawAssignments !== undefined) {
    if (!Array.isArray(rawAssignments)) {
      failInvalid("actor.projectAssignments", "must be an array.");
    }
    for (const [index, assignment] of rawAssignments.entries()) {
      assignments.push(requireScopeAssignment(assignment, index));
    }
  }
  return Object.freeze({
    id,
    kind,
    employerId,
    roles: Object.freeze(roles),
    permissions: Object.freeze(permissions),
    projectAssignments: Object.freeze(assignments),
  });
}

function actorHasPermission(actor: RfcActor, permission: RfcPermission): boolean {
  if (actor.permissions.includes(permission)) {
    return true;
  }
  return actor.roles.some(
    (role) => ROLE_PERMISSIONS[role]?.includes(permission) === true,
  );
}

function actorHasProjectScope(actor: RfcActor, projectId: string | null): boolean {
  if (projectId === null) {
    return false;
  }
  return (actor.projectAssignments ?? []).some(
    (assignment) =>
      assignment.projectId === projectId && assignment.scopes.length > 0,
  );
}

function isFullRights(actor: RfcActor): boolean {
  return actor.roles.includes("administrator");
}

function canReadInternalComment(actor: RfcActor): boolean {
  return actorHasPermission(actor, "internalComment:read");
}

// ---------------------------------------------------------------------------
// Authorization
// ---------------------------------------------------------------------------

function assertCanCreateRfc(actor: RfcActor): void {
  if (actor.kind !== "internal") {
    failPolicy(
      "Client actors may not create or modify RFCs in this API; their creation path is deferred.",
      "permission",
      "rfc-create",
    );
  }
  if (!actorHasPermission(actor, "task:create")) {
    failPolicy("The actor may not create RFCs.", "permission", "rfc-create");
  }
}

function assertCanReadRfc(actor: RfcActor, rfc: Rfc): void {
  if (actor.kind === "client") {
    // Row isolation: a client may only ever observe its own, non-internal RFC.
    if (rfc.clientId !== actor.employerId || rfc.isInternal || rfc.isDeleted) {
      failNotFound("rfc");
    }
    if (!actorHasPermission(actor, "task:read")) {
      failPolicy("The actor may not read RFCs.", "permission", "rfc-read");
    }
    return;
  }
  if (actor.employerId !== rfc.tenantId) {
    failNotFound("rfc");
  }
  if (
    actorHasPermission(actor, "task:read") ||
    actorHasPermission(actor, "task:update") ||
    actorHasProjectScope(actor, rfc.projectId)
  ) {
    return;
  }
  failPolicy("The actor may not read RFCs.", "permission", "rfc-read");
}

function assertCanWriteRfc(actor: RfcActor, rfc: Rfc): void {
  if (actor.kind !== "internal") {
    failPolicy("Client actors may not modify RFCs.", "permission", "rfc-write");
  }
  if (actor.employerId !== rfc.tenantId) {
    failNotFound("rfc");
  }
  if (rfc.isDeleted) {
    failPolicy("A soft-deleted RFC cannot be modified.", "rfcId", "rfc-deleted");
  }
  if (!actorHasPermission(actor, "task:update")) {
    failPolicy("The actor may not modify RFCs.", "permission", "rfc-update");
  }
  if (rfc.status === RFC_STATUS_CLOSED) {
    failPolicy(
      "A closed RFC is read-only; its status can only be changed through the lifecycle operation.",
      "status",
      "rfc-closed",
    );
  }
}

/**
 * Lifecycle authorization: internal, same tenant, not soft-deleted and holding
 * task:update. The closed-record lock is intentionally NOT applied here because
 * the object module permits a status change from Закрыт when the RFC is not
 * fixed in a billing document; the transition policy decides.
 */
function assertCanTransitionRfc(actor: RfcActor, rfc: Rfc): void {
  if (actor.kind !== "internal") {
    failPolicy(
      "Client actors may not change the RFC lifecycle.",
      "permission",
      "rfc-write",
    );
  }
  if (actor.employerId !== rfc.tenantId) {
    failNotFound("rfc");
  }
  if (rfc.isDeleted) {
    failPolicy("A soft-deleted RFC cannot change status.", "rfcId", "rfc-deleted");
  }
  if (!actorHasPermission(actor, "task:update")) {
    failPolicy(
      "The actor may not change the RFC lifecycle.",
      "permission",
      "rfc-update",
    );
  }
}

function assertCanSoftDeleteRfc(actor: RfcActor, rfc: Rfc): void {
  assertCanTransitionRfc(actor, rfc);
  if (rfc.isDeleted) {
    failPolicy("The RFC is already soft-deleted.", "rfcId", "rfc-deleted");
  }
}

/**
 * Field authority derived from the Document.Задание form: disabling budget
 * control and changing the internal flag require full rights; a paid
 * counterparty cannot be switched off by a non-full-rights user.
 */
function assertFieldAuthority(
  actor: RfcActor,
  existing: Rfc,
  patch: RfcPatch,
  counterpartyPaymentByRfc: boolean,
): void {
  if (isFullRights(actor)) {
    return;
  }
  if (
    patch.budgetControlEnabled !== undefined &&
    patch.budgetControlEnabled !== existing.budgetControlEnabled
  ) {
    failPolicy(
      "Disabling or enabling budget control requires the full-rights administrator role.",
      "budgetControlEnabled",
      "administrator",
    );
  }
  if (patch.isInternal !== undefined && patch.isInternal !== existing.isInternal) {
    failPolicy(
      "Changing the internal flag requires the full-rights administrator role.",
      "isInternal",
      "administrator",
    );
  }
  if (
    patch.paymentByRfc !== undefined &&
    patch.paymentByRfc !== existing.paymentByRfc
  ) {
    if (counterpartyPaymentByRfc) {
      failPolicy(
        "A counterparty paid by RFC cannot be switched off without full rights.",
        "paymentByRfc",
        "payment-locked-by-counterparty",
      );
    }
  }
}

function assertCreateFieldAuthority(
  actor: RfcActor,
  content: RfcContent,
  counterpartyPaymentByRfc: boolean,
  options: { readonly allowCopiedInternal?: boolean } = {},
): void {
  if (isFullRights(actor)) {
    return;
  }
  if (!content.budgetControlEnabled) {
    failPolicy(
      "Writing an RFC without budget control requires the full-rights administrator role.",
      "budgetControlEnabled",
      "administrator",
    );
  }
  if (content.isInternal && options.allowCopiedInternal !== true) {
    failPolicy(
      "Creating an internal RFC requires the full-rights administrator role.",
      "isInternal",
      "administrator",
    );
  }
  if (!content.paymentByRfc && counterpartyPaymentByRfc) {
    failPolicy(
      "A counterparty paid by RFC cannot be switched off without full rights.",
      "paymentByRfc",
      "payment-locked-by-counterparty",
    );
  }
}

// ---------------------------------------------------------------------------
// Content normalisation and merging
// ---------------------------------------------------------------------------

interface RfcCreateBase {
  readonly clientId: string;
  readonly projectId: string | null;
  readonly basisDocumentId: string | null;
  readonly contractId: string | null;
  readonly isInternal: boolean;
  readonly paymentByRfc: boolean;
  readonly executorEmployeeIds: readonly string[];
}

function utcDate(now: UtcTimestamp): string {
  return now.slice(0, 10);
}

function readContent(
  record: Record<string, unknown>,
  base: RfcCreateBase,
  defaults: {
    readonly actorId: string;
    readonly statusDate: string;
  },
): RfcContent {
  const systemId = requireId(record["systemId"], "systemId");
  const name = requireName(record["name"]);
  const description = requireDescription(record["description"]);
  const typeRfc =
    record["typeRfc"] === undefined || record["typeRfc"] === null
      ? null
      : requireEnumText(record["typeRfc"], "typeRfc");
  const requiredDate = nullableDateOnly(record["requiredDate"], "requiredDate");
  const plannedDate = nullableDateOnly(record["plannedDate"], "plannedDate");
  const initialRequiredDate = nullableDateOnly(
    record["initialRequiredDate"],
    "initialRequiredDate",
  );
  const responsibleEmployeeId = nullableId(
    record["responsibleEmployeeId"],
    "responsibleEmployeeId",
  );
  const authorId =
    record["authorId"] === undefined || record["authorId"] === null
      ? defaults.actorId
      : requireId(record["authorId"], "authorId");
  const initiatorId = nullableId(record["initiatorId"], "initiatorId");
  const organizationId = nullableId(record["organizationId"], "organizationId");
  const comment = nullableText(record["comment"], "comment", MAX_TEXT_LENGTH);
  const clientComment = nullableText(
    record["clientComment"],
    "clientComment",
    MAX_TEXT_LENGTH,
  );
  const descriptionForLuvr = nullableText(
    record["descriptionForLuvr"],
    "descriptionForLuvr",
    MAX_TEXT_LENGTH,
  );
  const descriptionForRelease = nullableText(
    record["descriptionForRelease"],
    "descriptionForRelease",
    MAX_TEXT_LENGTH,
  );
  const clientApproved =
    record["clientApproved"] === undefined
      ? false
      : requireBoolean(record["clientApproved"], "clientApproved");
  const useForSite =
    record["useForSite"] === undefined
      ? false
      : requireBoolean(record["useForSite"], "useForSite");
  const cause =
    record["cause"] === undefined || record["cause"] === null
      ? null
      : requireEnumText(record["cause"], "cause");
  const dependency =
    record["dependency"] === undefined || record["dependency"] === null
      ? null
      : requireBoundedString(
          record["dependency"],
          "dependency",
          MAX_DEPENDENCY_LENGTH,
        );
  const bitrixTaskNumber =
    record["bitrixTaskNumber"] === undefined || record["bitrixTaskNumber"] === null
      ? null
      : requireBoundedString(
          record["bitrixTaskNumber"],
          "bitrixTaskNumber",
          MAX_BITRIX_TASK_NUMBER_LENGTH,
        );
  const bitrixUrl = nullableText(record["bitrixUrl"], "bitrixUrl", MAX_URL_LENGTH);
  const sourceUrl = nullableText(
    record["sourceUrl"],
    "sourceUrl",
    MAX_URL_LENGTH,
  );
  const userId = nullableId(record["userId"], "userId");
  const agreedHours =
    record["agreedHours"] === undefined
      ? ZERO_HOURS
      : coerceHours(record["agreedHours"], "agreedHours");
  const prepaidHours =
    record["prepaidHours"] === undefined
      ? ZERO_HOURS
      : coerceHours(record["prepaidHours"], "prepaidHours");
  const executionTermDays = requireExecutionTermDays(record["executionTermDays"]);
  const additionalAgreementNumber =
    record["additionalAgreementNumber"] === undefined ||
    record["additionalAgreementNumber"] === null
      ? null
      : requireBoundedString(
          record["additionalAgreementNumber"],
          "additionalAgreementNumber",
          MAX_ADDITIONAL_AGREEMENT_NUMBER_LENGTH,
        );
  const additionalAgreementDate = nullableDateOnly(
    record["additionalAgreementDate"],
    "additionalAgreementDate",
  );
  const billingCloseDate = nullableDateOnly(
    record["billingCloseDate"],
    "billingCloseDate",
  );
  const workLines = requireWorkLines(record["workLines"]);
  const sourceCode =
    record["sourceCode"] === undefined || record["sourceCode"] === null
      ? null
      : requireSourceCode(record["sourceCode"]);
  const sourceUuid =
    record["sourceUuid"] === undefined || record["sourceUuid"] === null
      ? null
      : requireSourceUuid(record["sourceUuid"]);
  return Object.freeze({
    clientId: requireId(base.clientId, "clientId"),
    projectId: nullableId(base.projectId, "projectId"),
    basisDocumentId: nullableId(base.basisDocumentId, "basisDocumentId"),
    systemId,
    typeRfc,
    name,
    description,
    requiredDate,
    plannedDate,
    initialRequiredDate,
    responsibleEmployeeId,
    authorId,
    initiatorId,
    executorEmployeeIds: requireIdList(
      base.executorEmployeeIds,
      "executorEmployeeIds",
    ),
    contractId: nullableId(base.contractId, "contractId"),
    organizationId,
    comment,
    clientComment,
    descriptionForLuvr,
    descriptionForRelease,
    paymentByRfc: base.paymentByRfc,
    budgetControlEnabled:
      record["budgetControlEnabled"] === undefined
        ? true
        : requireBoolean(record["budgetControlEnabled"], "budgetControlEnabled"),
    clientApproved,
    isInternal: base.isInternal,
    useForSite,
    cause,
    dependency,
    bitrixTaskNumber,
    bitrixUrl,
    sourceUrl,
    userId,
    agreedHours,
    prepaidHours,
    executionTermDays,
    additionalAgreementNumber,
    additionalAgreementDate,
    billingCloseDate,
    workLines,
    sourceCode,
    sourceUuid,
  });
}

function normalizeManualCreate(
  record: Record<string, unknown>,
  actorId: string,
  counterpartyPaymentByRfc: boolean,
  statusDate: string,
): RfcContent {
  const base: RfcCreateBase = Object.freeze({
    clientId: requireId(record["clientId"], "clientId"),
    projectId: nullableId(record["projectId"], "projectId"),
    basisDocumentId: nullableId(record["basisDocumentId"], "basisDocumentId"),
    contractId: nullableId(record["contractId"], "contractId"),
    isInternal:
      record["isInternal"] === undefined
        ? false
        : requireBoolean(record["isInternal"], "isInternal"),
    paymentByRfc:
      record["paymentByRfc"] === undefined
        ? counterpartyPaymentByRfc
        : requireBoolean(record["paymentByRfc"], "paymentByRfc"),
    executorEmployeeIds: requireIdList(
      record["executorEmployeeIds"],
      "executorEmployeeIds",
    ),
  });
  return readContent(record, base, { actorId, statusDate });
}

function assertNoCopiedOverride(
  record: Record<string, unknown>,
  keys: readonly string[],
): void {
  for (const key of keys) {
    if (has(record, key)) {
      failInvalid(
        key,
        "is copied from the source and must not be supplied on this creation path.",
      );
    }
  }
}

function normalizeCreateFromProject(
  record: Record<string, unknown>,
  project: RfcProjectReference,
  counterpartyPaymentByRfc: boolean,
  actorId: string,
  statusDate: string,
): RfcContent {
  assertNoCopiedOverride(record, [
    "clientId",
    "basisDocumentId",
    "contractId",
    "isInternal",
    "paymentByRfc",
    "executorEmployeeIds",
  ]);
  const base: RfcCreateBase = Object.freeze({
    clientId: project.clientId,
    projectId: project.projectId,
    basisDocumentId: project.projectId,
    contractId: project.contractId,
    isInternal: project.isInternal,
    paymentByRfc: counterpartyPaymentByRfc,
    executorEmployeeIds: project.executorEmployeeIds,
  });
  return readContent(record, base, { actorId, statusDate });
}

function normalizeCopy(
  record: Record<string, unknown>,
  source: Rfc,
  counterpartyPaymentByRfc: boolean,
  actorId: string,
): RfcContent {
  return Object.freeze({
    clientId: source.clientId,
    projectId: source.projectId,
    basisDocumentId: source.basisDocumentId,
    systemId: source.systemId,
    typeRfc: source.typeRfc,
    name: requireName(record["name"]),
    description: requireDescription(record["description"]),
    requiredDate: nullableDateOnly(record["requiredDate"], "requiredDate"),
    plannedDate: null,
    initialRequiredDate: source.initialRequiredDate,
    responsibleEmployeeId: null,
    authorId: actorId,
    initiatorId: source.initiatorId,
    executorEmployeeIds: Object.freeze([]),
    contractId: source.contractId,
    organizationId: source.organizationId,
    comment: null,
    clientComment: null,
    descriptionForLuvr: null,
    descriptionForRelease: source.descriptionForRelease,
    paymentByRfc: counterpartyPaymentByRfc,
    budgetControlEnabled: true,
    clientApproved: source.clientApproved,
    isInternal: source.isInternal,
    useForSite: source.useForSite,
    cause: source.cause,
    dependency: source.dependency,
    bitrixTaskNumber: source.bitrixTaskNumber,
    bitrixUrl: source.bitrixUrl,
    sourceUrl: source.sourceUrl,
    userId: source.userId,
    agreedHours: ZERO_HOURS,
    prepaidHours: source.prepaidHours,
    executionTermDays: source.executionTermDays,
    additionalAgreementNumber: source.additionalAgreementNumber,
    additionalAgreementDate: source.additionalAgreementDate,
    billingCloseDate: source.billingCloseDate,
    workLines: Object.freeze([...source.workLines]),
    sourceCode: null,
    sourceUuid: null,
  });
}

function normalizePatch(record: Record<string, unknown>): RfcPatch {
  const patch: {
    -readonly [TKey in keyof RfcPatchFields]?: RfcPatchFields[TKey];
  } = {};
  if (has(record, "clientId")) {
    patch.clientId = requireId(record["clientId"], "clientId");
  }
  if (has(record, "projectId")) {
    patch.projectId = nullableId(record["projectId"], "projectId");
  }
  if (has(record, "basisDocumentId")) {
    patch.basisDocumentId = nullableId(
      record["basisDocumentId"],
      "basisDocumentId",
    );
  }
  if (has(record, "systemId")) {
    patch.systemId = requireId(record["systemId"], "systemId");
  }
  if (has(record, "typeRfc")) {
    patch.typeRfc =
      record["typeRfc"] === null
        ? null
        : requireEnumText(record["typeRfc"], "typeRfc");
  }
  if (has(record, "name")) {
    patch.name = requireName(record["name"]);
  }
  if (has(record, "description")) {
    patch.description = requireDescription(record["description"]);
  }
  if (has(record, "requiredDate")) {
    patch.requiredDate = nullableDateOnly(record["requiredDate"], "requiredDate");
  }
  if (has(record, "plannedDate")) {
    patch.plannedDate = nullableDateOnly(record["plannedDate"], "plannedDate");
  }
  if (has(record, "initialRequiredDate")) {
    patch.initialRequiredDate = nullableDateOnly(
      record["initialRequiredDate"],
      "initialRequiredDate",
    );
  }
  if (has(record, "responsibleEmployeeId")) {
    patch.responsibleEmployeeId = nullableId(
      record["responsibleEmployeeId"],
      "responsibleEmployeeId",
    );
  }
  if (has(record, "authorId")) {
    patch.authorId = nullableId(record["authorId"], "authorId");
  }
  if (has(record, "initiatorId")) {
    patch.initiatorId = nullableId(record["initiatorId"], "initiatorId");
  }
  if (has(record, "executorEmployeeIds")) {
    patch.executorEmployeeIds = requireIdList(
      record["executorEmployeeIds"],
      "executorEmployeeIds",
    );
  }
  if (has(record, "contractId")) {
    patch.contractId = nullableId(record["contractId"], "contractId");
  }
  if (has(record, "organizationId")) {
    patch.organizationId = nullableId(record["organizationId"], "organizationId");
  }
  if (has(record, "comment")) {
    patch.comment = nullableText(record["comment"], "comment", MAX_TEXT_LENGTH);
  }
  if (has(record, "clientComment")) {
    patch.clientComment = nullableText(
      record["clientComment"],
      "clientComment",
      MAX_TEXT_LENGTH,
    );
  }
  if (has(record, "descriptionForLuvr")) {
    patch.descriptionForLuvr = nullableText(
      record["descriptionForLuvr"],
      "descriptionForLuvr",
      MAX_TEXT_LENGTH,
    );
  }
  if (has(record, "descriptionForRelease")) {
    patch.descriptionForRelease = nullableText(
      record["descriptionForRelease"],
      "descriptionForRelease",
      MAX_TEXT_LENGTH,
    );
  }
  if (has(record, "paymentByRfc")) {
    patch.paymentByRfc = requireBoolean(record["paymentByRfc"], "paymentByRfc");
  }
  if (has(record, "budgetControlEnabled")) {
    patch.budgetControlEnabled = requireBoolean(
      record["budgetControlEnabled"],
      "budgetControlEnabled",
    );
  }
  if (has(record, "clientApproved")) {
    patch.clientApproved = requireBoolean(record["clientApproved"], "clientApproved");
  }
  if (has(record, "isInternal")) {
    patch.isInternal = requireBoolean(record["isInternal"], "isInternal");
  }
  if (has(record, "useForSite")) {
    patch.useForSite = requireBoolean(record["useForSite"], "useForSite");
  }
  if (has(record, "cause")) {
    patch.cause =
      record["cause"] === null
        ? null
        : requireEnumText(record["cause"], "cause");
  }
  if (has(record, "dependency")) {
    patch.dependency =
      record["dependency"] === null
        ? null
        : requireBoundedString(
            record["dependency"],
            "dependency",
            MAX_DEPENDENCY_LENGTH,
          );
  }
  if (has(record, "bitrixTaskNumber")) {
    patch.bitrixTaskNumber =
      record["bitrixTaskNumber"] === null
        ? null
        : requireBoundedString(
            record["bitrixTaskNumber"],
            "bitrixTaskNumber",
            MAX_BITRIX_TASK_NUMBER_LENGTH,
          );
  }
  if (has(record, "bitrixUrl")) {
    patch.bitrixUrl = nullableText(record["bitrixUrl"], "bitrixUrl", MAX_URL_LENGTH);
  }
  if (has(record, "sourceUrl")) {
    patch.sourceUrl = nullableText(record["sourceUrl"], "sourceUrl", MAX_URL_LENGTH);
  }
  if (has(record, "userId")) {
    patch.userId = nullableId(record["userId"], "userId");
  }
  if (has(record, "agreedHours")) {
    patch.agreedHours = coerceHours(record["agreedHours"], "agreedHours");
  }
  if (has(record, "prepaidHours")) {
    patch.prepaidHours = coerceHours(record["prepaidHours"], "prepaidHours");
  }
  if (has(record, "executionTermDays")) {
    patch.executionTermDays = requireExecutionTermDays(record["executionTermDays"]);
  }
  if (has(record, "additionalAgreementNumber")) {
    patch.additionalAgreementNumber =
      record["additionalAgreementNumber"] === null
        ? null
        : requireBoundedString(
            record["additionalAgreementNumber"],
            "additionalAgreementNumber",
            MAX_ADDITIONAL_AGREEMENT_NUMBER_LENGTH,
          );
  }
  if (has(record, "additionalAgreementDate")) {
    patch.additionalAgreementDate = nullableDateOnly(
      record["additionalAgreementDate"],
      "additionalAgreementDate",
    );
  }
  if (has(record, "billingCloseDate")) {
    patch.billingCloseDate = nullableDateOnly(
      record["billingCloseDate"],
      "billingCloseDate",
    );
  }
  if (has(record, "workLines")) {
    patch.workLines = requireWorkLines(record["workLines"]);
  }
  if (has(record, "sourceCode")) {
    patch.sourceCode =
      record["sourceCode"] === null
        ? null
        : requireSourceCode(record["sourceCode"]);
  }
  if (has(record, "sourceUuid")) {
    patch.sourceUuid =
      record["sourceUuid"] === null
        ? null
        : requireSourceUuid(record["sourceUuid"]);
  }
  return Object.freeze(patch);
}

function contentOf(rfc: Rfc): RfcContent {
  return Object.freeze({
    clientId: rfc.clientId,
    projectId: rfc.projectId,
    basisDocumentId: rfc.basisDocumentId,
    systemId: rfc.systemId,
    typeRfc: rfc.typeRfc,
    name: rfc.name,
    description: rfc.description,
    requiredDate: rfc.requiredDate,
    plannedDate: rfc.plannedDate,
    initialRequiredDate: rfc.initialRequiredDate,
    responsibleEmployeeId: rfc.responsibleEmployeeId,
    authorId: rfc.authorId,
    initiatorId: rfc.initiatorId,
    executorEmployeeIds: rfc.executorEmployeeIds,
    contractId: rfc.contractId,
    organizationId: rfc.organizationId,
    comment: rfc.comment,
    clientComment: rfc.clientComment,
    descriptionForLuvr: rfc.descriptionForLuvr,
    descriptionForRelease: rfc.descriptionForRelease,
    paymentByRfc: rfc.paymentByRfc,
    budgetControlEnabled: rfc.budgetControlEnabled,
    clientApproved: rfc.clientApproved,
    isInternal: rfc.isInternal,
    useForSite: rfc.useForSite,
    cause: rfc.cause,
    dependency: rfc.dependency,
    bitrixTaskNumber: rfc.bitrixTaskNumber,
    bitrixUrl: rfc.bitrixUrl,
    sourceUrl: rfc.sourceUrl,
    userId: rfc.userId,
    agreedHours: rfc.agreedHours,
    prepaidHours: rfc.prepaidHours,
    executionTermDays: rfc.executionTermDays,
    additionalAgreementNumber: rfc.additionalAgreementNumber,
    additionalAgreementDate: rfc.additionalAgreementDate,
    billingCloseDate: rfc.billingCloseDate,
    workLines: rfc.workLines,
    sourceCode: rfc.sourceCode,
    sourceUuid: rfc.sourceUuid,
  });
}

function mergeContent(existing: RfcContent, patch: RfcPatch): RfcContent {
  return Object.freeze({
    clientId: patch.clientId !== undefined ? patch.clientId : existing.clientId,
    projectId: patch.projectId !== undefined ? patch.projectId : existing.projectId,
    basisDocumentId:
      patch.basisDocumentId !== undefined
        ? patch.basisDocumentId
        : existing.basisDocumentId,
    systemId: patch.systemId !== undefined ? patch.systemId : existing.systemId,
    typeRfc: patch.typeRfc !== undefined ? patch.typeRfc : existing.typeRfc,
    name: patch.name !== undefined ? patch.name : existing.name,
    description:
      patch.description !== undefined ? patch.description : existing.description,
    requiredDate:
      patch.requiredDate !== undefined ? patch.requiredDate : existing.requiredDate,
    plannedDate:
      patch.plannedDate !== undefined ? patch.plannedDate : existing.plannedDate,
    initialRequiredDate:
      patch.initialRequiredDate !== undefined
        ? patch.initialRequiredDate
        : existing.initialRequiredDate,
    responsibleEmployeeId:
      patch.responsibleEmployeeId !== undefined
        ? patch.responsibleEmployeeId
        : existing.responsibleEmployeeId,
    authorId: patch.authorId !== undefined ? patch.authorId : existing.authorId,
    initiatorId:
      patch.initiatorId !== undefined ? patch.initiatorId : existing.initiatorId,
    executorEmployeeIds:
      patch.executorEmployeeIds !== undefined
        ? patch.executorEmployeeIds
        : existing.executorEmployeeIds,
    contractId:
      patch.contractId !== undefined ? patch.contractId : existing.contractId,
    organizationId:
      patch.organizationId !== undefined
        ? patch.organizationId
        : existing.organizationId,
    comment: patch.comment !== undefined ? patch.comment : existing.comment,
    clientComment:
      patch.clientComment !== undefined
        ? patch.clientComment
        : existing.clientComment,
    descriptionForLuvr:
      patch.descriptionForLuvr !== undefined
        ? patch.descriptionForLuvr
        : existing.descriptionForLuvr,
    descriptionForRelease:
      patch.descriptionForRelease !== undefined
        ? patch.descriptionForRelease
        : existing.descriptionForRelease,
    paymentByRfc:
      patch.paymentByRfc !== undefined
        ? patch.paymentByRfc
        : existing.paymentByRfc,
    budgetControlEnabled:
      patch.budgetControlEnabled !== undefined
        ? patch.budgetControlEnabled
        : existing.budgetControlEnabled,
    clientApproved:
      patch.clientApproved !== undefined
        ? patch.clientApproved
        : existing.clientApproved,
    isInternal:
      patch.isInternal !== undefined ? patch.isInternal : existing.isInternal,
    useForSite:
      patch.useForSite !== undefined ? patch.useForSite : existing.useForSite,
    cause: patch.cause !== undefined ? patch.cause : existing.cause,
    dependency:
      patch.dependency !== undefined ? patch.dependency : existing.dependency,
    bitrixTaskNumber:
      patch.bitrixTaskNumber !== undefined
        ? patch.bitrixTaskNumber
        : existing.bitrixTaskNumber,
    bitrixUrl: patch.bitrixUrl !== undefined ? patch.bitrixUrl : existing.bitrixUrl,
    sourceUrl: patch.sourceUrl !== undefined ? patch.sourceUrl : existing.sourceUrl,
    userId: patch.userId !== undefined ? patch.userId : existing.userId,
    agreedHours:
      patch.agreedHours !== undefined ? patch.agreedHours : existing.agreedHours,
    prepaidHours:
      patch.prepaidHours !== undefined ? patch.prepaidHours : existing.prepaidHours,
    executionTermDays:
      patch.executionTermDays !== undefined
        ? patch.executionTermDays
        : existing.executionTermDays,
    additionalAgreementNumber:
      patch.additionalAgreementNumber !== undefined
        ? patch.additionalAgreementNumber
        : existing.additionalAgreementNumber,
    additionalAgreementDate:
      patch.additionalAgreementDate !== undefined
        ? patch.additionalAgreementDate
        : existing.additionalAgreementDate,
    billingCloseDate:
      patch.billingCloseDate !== undefined
        ? patch.billingCloseDate
        : existing.billingCloseDate,
    workLines: patch.workLines !== undefined ? patch.workLines : existing.workLines,
    sourceCode: patch.sourceCode !== undefined ? patch.sourceCode : existing.sourceCode,
    sourceUuid: patch.sourceUuid !== undefined ? patch.sourceUuid : existing.sourceUuid,
  });
}

function stringSetEquals(
  left: readonly string[],
  right: readonly string[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  return left.every((value, index) => value === right[index]);
}

function workLinesEqual(
  left: readonly RfcWorkLine[],
  right: readonly RfcWorkLine[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  return left.every(
    (line, index) => line.shortDescription === right[index]?.shortDescription,
  );
}

function contentEquals(left: RfcContent, right: RfcContent): boolean {
  return (
    left.clientId === right.clientId &&
    left.projectId === right.projectId &&
    left.basisDocumentId === right.basisDocumentId &&
    left.systemId === right.systemId &&
    left.typeRfc === right.typeRfc &&
    left.name === right.name &&
    left.description === right.description &&
    left.requiredDate === right.requiredDate &&
    left.plannedDate === right.plannedDate &&
    left.initialRequiredDate === right.initialRequiredDate &&
    left.responsibleEmployeeId === right.responsibleEmployeeId &&
    left.authorId === right.authorId &&
    left.initiatorId === right.initiatorId &&
    stringSetEquals(left.executorEmployeeIds, right.executorEmployeeIds) &&
    left.contractId === right.contractId &&
    left.organizationId === right.organizationId &&
    left.comment === right.comment &&
    left.clientComment === right.clientComment &&
    left.descriptionForLuvr === right.descriptionForLuvr &&
    left.descriptionForRelease === right.descriptionForRelease &&
    left.paymentByRfc === right.paymentByRfc &&
    left.budgetControlEnabled === right.budgetControlEnabled &&
    left.clientApproved === right.clientApproved &&
    left.isInternal === right.isInternal &&
    left.useForSite === right.useForSite &&
    left.cause === right.cause &&
    left.dependency === right.dependency &&
    left.bitrixTaskNumber === right.bitrixTaskNumber &&
    left.bitrixUrl === right.bitrixUrl &&
    left.sourceUrl === right.sourceUrl &&
    left.userId === right.userId &&
    compareDecimal(left.agreedHours, right.agreedHours) === 0 &&
    compareDecimal(left.prepaidHours, right.prepaidHours) === 0 &&
    left.executionTermDays === right.executionTermDays &&
    left.additionalAgreementNumber === right.additionalAgreementNumber &&
    left.additionalAgreementDate === right.additionalAgreementDate &&
    left.billingCloseDate === right.billingCloseDate &&
    workLinesEqual(left.workLines, right.workLines) &&
    left.sourceCode === right.sourceCode &&
    left.sourceUuid === right.sourceUuid
  );
}

function buildRfc(
  metadata: {
    readonly id: string;
    readonly tenantId: string;
    readonly version: bigint;
    readonly status: RfcStatus;
    readonly statusDate: string;
    readonly now: UtcTimestamp;
  },
  content: RfcContent,
): Rfc {
  return Object.freeze({
    ...content,
    id: metadata.id,
    tenantId: metadata.tenantId,
    version: metadata.version,
    status: metadata.status,
    statusDate: metadata.statusDate,
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    createdAt: metadata.now,
    updatedAt: metadata.now,
  });
}

type RfcHistoryContentSnapshot = Omit<
  RfcHistorySnapshot,
  "status" | "statusDate"
>;

function snapshotContent(content: RfcContent): RfcHistoryContentSnapshot {
  return Object.freeze({
    ...content,
    agreedHours: formatDecimal(content.agreedHours),
    prepaidHours: formatDecimal(content.prepaidHours),
    executionTermDays:
      content.executionTermDays === null
        ? null
        : content.executionTermDays.toString(),
    executorEmployeeIds: Object.freeze([...content.executorEmployeeIds]),
    workLines: Object.freeze(
      content.workLines.map((line) => Object.freeze({ ...line })),
    ),
  });
}

function snapshotRfc(rfc: Rfc): RfcHistorySnapshot {
  const snapshot = snapshotContent(contentOf(rfc));
  return Object.freeze({
    ...snapshot,
    status: rfc.status,
    statusDate: rfc.statusDate,
  });
}

// ---------------------------------------------------------------------------
// Projections
// ---------------------------------------------------------------------------

// START_CONTRACT: buildRfcView
// INPUTS: A validated actor and a repository-loaded RFC.
// OUTPUTS: Frozen permission-projected view; client actors receive no internal, financial, personal
//          or migration fields and every withheld field is named in redactedFields.
// ERRORS: None; authorization happened before projection.
// END_CONTRACT: buildRfcView
// START_BLOCK_RFC_VIEW
function buildRfcView(actor: RfcActor, rfc: Rfc): RfcView {
  const redacted: string[] = [];
  const internalFields: {
    -readonly [TKey in keyof RfcView]?: RfcView[TKey];
  } = {};
  if (actor.kind === "client") {
    redacted.push(
      "basisDocumentId",
      "contractId",
      "organizationId",
      "responsibleEmployeeId",
      "authorId",
      "initiatorId",
      "executorEmployeeIds",
      "prepaidHours",
      "paymentByRfc",
      "budgetControlEnabled",
      "isInternal",
      "useForSite",
      "cause",
      "comment",
      "descriptionForLuvr",
      "descriptionForRelease",
      "dependency",
      "bitrixTaskNumber",
      "bitrixUrl",
      "sourceUrl",
      "userId",
      "initialRequiredDate",
      "executionTermDays",
      "additionalAgreementNumber",
      "additionalAgreementDate",
      "billingCloseDate",
      "sourceCode",
      "sourceUuid",
    );
  } else {
    internalFields.basisDocumentId = rfc.basisDocumentId;
    internalFields.contractId = rfc.contractId;
    internalFields.organizationId = rfc.organizationId;
    internalFields.responsibleEmployeeId = rfc.responsibleEmployeeId;
    internalFields.authorId = rfc.authorId;
    internalFields.initiatorId = rfc.initiatorId;
    internalFields.executorEmployeeIds = Object.freeze([
      ...rfc.executorEmployeeIds,
    ]);
    internalFields.prepaidHours = formatDecimal(rfc.prepaidHours);
    internalFields.paymentByRfc = rfc.paymentByRfc;
    internalFields.budgetControlEnabled = rfc.budgetControlEnabled;
    internalFields.isInternal = rfc.isInternal;
    internalFields.useForSite = rfc.useForSite;
    internalFields.cause = rfc.cause;
    internalFields.descriptionForLuvr = rfc.descriptionForLuvr;
    internalFields.descriptionForRelease = rfc.descriptionForRelease;
    internalFields.dependency = rfc.dependency;
    internalFields.bitrixTaskNumber = rfc.bitrixTaskNumber;
    internalFields.bitrixUrl = rfc.bitrixUrl;
    internalFields.sourceUrl = rfc.sourceUrl;
    internalFields.userId = rfc.userId;
    internalFields.initialRequiredDate = rfc.initialRequiredDate;
    internalFields.executionTermDays =
      rfc.executionTermDays === null ? null : rfc.executionTermDays.toString();
    internalFields.additionalAgreementNumber = rfc.additionalAgreementNumber;
    internalFields.additionalAgreementDate = rfc.additionalAgreementDate;
    internalFields.billingCloseDate = rfc.billingCloseDate;
    internalFields.sourceCode = rfc.sourceCode;
    internalFields.sourceUuid = rfc.sourceUuid;
    if (canReadInternalComment(actor)) {
      internalFields.comment = rfc.comment;
    } else {
      redacted.push("comment");
    }
  }
  return Object.freeze({
    id: rfc.id,
    clientId: rfc.clientId,
    projectId: rfc.projectId,
    systemId: rfc.systemId,
    name: rfc.name,
    description: rfc.description,
    status: rfc.status,
    statusDate: rfc.statusDate,
    requiredDate: rfc.requiredDate,
    plannedDate: rfc.plannedDate,
    typeRfc: rfc.typeRfc,
    clientApproved: rfc.clientApproved,
    clientComment: rfc.clientComment,
    agreedHours: formatDecimal(rfc.agreedHours),
    workLines: Object.freeze(
      rfc.workLines.map((line) => Object.freeze({ ...line })),
    ),
    version: rfc.version,
    isDeleted: rfc.isDeleted,
    deletedAt: rfc.deletedAt,
    createdAt: rfc.createdAt,
    updatedAt: rfc.updatedAt,
    ...internalFields,
    redactedFields: Object.freeze(redacted),
  });
}
// END_BLOCK_RFC_VIEW

// ---------------------------------------------------------------------------
// Exact-decimal hours calculator
// ---------------------------------------------------------------------------

function roundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) {
    failInvalid("hours", "denominator must be positive.");
  }
  if (numerator <= 0n) {
    return 0n;
  }
  return (numerator * 2n + denominator) / (denominator * 2n);
}

function sumHours(values: readonly (Decimal | string)[]): Decimal {
  let total = ZERO_HOURS;
  for (const value of values) {
    total = addDecimal(total, coerceHours(value, "otherRfcHours"));
  }
  return total;
}

function missingBreakdown(
  agreed: Decimal | null,
  project: Decimal | null,
  other: Decimal,
  spentMinutes: bigint,
): RfcHoursBreakdown {
  const spentHoursCoefficient = roundHalfUp(spentMinutes * 100n, 60n);
  return Object.freeze({
    agreedHours: agreed === null ? null : formatDecimal(agreed),
    projectAgreedHours: project === null ? null : formatDecimal(project),
    otherRfcHours: formatDecimal(other),
    projectAllocatedHours: null,
    spentMinutes: spentMinutes.toString(),
    spentHours: formatDecimal(decimalFromParts(spentHoursCoefficient, 2)),
    agreedLimitMinutes: null,
    agreedOverrunMinutes: "0.00",
    agreedOverrunHours: "0.00",
    remainingAgreedHours: null,
    remainingProjectHours: null,
    projectOverrunHours: "0.00",
  });
}

// START_CONTRACT: createRfcHoursCalculator
// INPUTS: Optional safe logger and exact decimal/whole-minute hour inputs.
// OUTPUTS: A pure calculator returning typed within/overrun/missing results with exact bigint arithmetic.
// ERRORS: RFCMANAGEMENT_INVALID_INPUT for malformed decimals or minutes; assertWithinLimits throws
//         RFCMANAGEMENT_HOURS_OVER_LIMIT for agreed or project overruns.
// END_CONTRACT: createRfcHoursCalculator
// START_BLOCK_CALCULATE_HOURS
export function createRfcHoursCalculator(
  logger?: DatabaseLogger,
): RfcHoursCalculator {
  const safeLogger =
    logger === undefined
      ? Object.freeze({ info: () => undefined })
      : resolveLogger(logger);
  const calculate = (input: RfcHoursInput): RfcHoursResult => {
    const record = requirementRecord(input, "hoursInput");
    const agreed =
      record["agreedHours"] === undefined || record["agreedHours"] === null
        ? null
        : coerceHours(record["agreedHours"], "agreedHours");
    const project =
      record["projectAgreedHours"] === undefined ||
      record["projectAgreedHours"] === null
        ? null
        : coerceHours(record["projectAgreedHours"], "projectAgreedHours");
    const otherValues = record["otherRfcHours"];
    if (otherValues !== undefined && !Array.isArray(otherValues)) {
      failInvalid("otherRfcHours", "must be an array.");
    }
    const other = sumHours(
      (otherValues as readonly (Decimal | string)[] | undefined) ?? [],
    );
    const spentMinutes = requireOptionalMinutes(record["spentMinutes"], "spentMinutes");
    logSafely(
      safeLogger,
      "info",
      `${RFC_LOG_MARKERS.calculateHours} RFC hours calculated.`,
    );
    if (agreed === null) {
      return Object.freeze({
        kind: "MISSING_AGREED_HOURS",
        breakdown: missingBreakdown(null, project, other, spentMinutes),
      });
    }
    const agreedLimitScaledMinutes = agreed.coefficient * 60n;
    const spentScaledMinutes = spentMinutes * 100n;
    const agreedOverrunScaled =
      spentScaledMinutes > agreedLimitScaledMinutes
        ? spentScaledMinutes - agreedLimitScaledMinutes
        : 0n;
    const spentHoursCoefficient = roundHalfUp(spentMinutes * 100n, 60n);
    const spentHours = decimalFromParts(spentHoursCoefficient, 2);
    const agreedOverrunMinutes = decimalFromParts(agreedOverrunScaled, 2);
    const agreedOverrunHours = decimalFromParts(
      roundHalfUp(agreedOverrunScaled, 60n),
      2,
    );
    const remainingAgreedHours = subtractDecimal(agreed, spentHours);
    if (project === null) {
      return Object.freeze({
        kind:
          agreedOverrunScaled > 0n
            ? "AGREED_HOURS_EXCEEDED"
            : "MISSING_PROJECT_HOURS",
        breakdown: Object.freeze({
          agreedHours: formatDecimal(agreed),
          projectAgreedHours: null,
          otherRfcHours: formatDecimal(other),
          projectAllocatedHours: null,
          spentMinutes: spentMinutes.toString(),
          spentHours: formatDecimal(spentHours),
          agreedLimitMinutes: formatDecimal(
            decimalFromParts(agreedLimitScaledMinutes, 2),
          ),
          agreedOverrunMinutes: formatDecimal(agreedOverrunMinutes),
          agreedOverrunHours: formatDecimal(agreedOverrunHours),
          remainingAgreedHours: formatDecimal(remainingAgreedHours),
          remainingProjectHours: null,
          projectOverrunHours: "0.00",
        }),
      });
    }
    const allocated = addDecimal(other, agreed);
    const projectOverrun =
      compareDecimal(allocated, project) > 0
        ? subtractDecimal(allocated, project)
        : ZERO_HOURS;
    const remainingProject = subtractDecimal(project, allocated);
    const kind: RfcHoursResultKind =
      agreedOverrunScaled > 0n
        ? "AGREED_HOURS_EXCEEDED"
        : compareDecimal(projectOverrun, ZERO_HOURS) > 0
          ? "PROJECT_HOURS_EXCEEDED"
          : "WITHIN_LIMIT";
    return Object.freeze({
      kind,
      breakdown: Object.freeze({
        agreedHours: formatDecimal(agreed),
        projectAgreedHours: formatDecimal(project),
        otherRfcHours: formatDecimal(other),
        projectAllocatedHours: formatDecimal(allocated),
        spentMinutes: spentMinutes.toString(),
        spentHours: formatDecimal(spentHours),
        agreedLimitMinutes: formatDecimal(
          decimalFromParts(agreedLimitScaledMinutes, 2),
        ),
        agreedOverrunMinutes: formatDecimal(agreedOverrunMinutes),
        agreedOverrunHours: formatDecimal(agreedOverrunHours),
        remainingAgreedHours: formatDecimal(remainingAgreedHours),
        remainingProjectHours: formatDecimal(remainingProject),
        projectOverrunHours: formatDecimal(projectOverrun),
      }),
    });
  };
  const assertWithinLimits = (input: RfcHoursInput): RfcHoursResult => {
    const result = calculate(input);
    if (
      result.kind === "AGREED_HOURS_EXCEEDED" ||
      result.kind === "PROJECT_HOURS_EXCEEDED"
    ) {
      failHoursOverLimit(result.breakdown);
    }
    return result;
  };
  return Object.freeze({ calculate, assertWithinLimits });
}
// END_BLOCK_CALCULATE_HOURS

// ---------------------------------------------------------------------------
// Transition policy
// ---------------------------------------------------------------------------

function requireChildTasks(value: unknown): readonly RfcChildTask[] {
  if (value === undefined || value === null) {
    return Object.freeze([]);
  }
  if (!Array.isArray(value)) {
    failInvalid("childTasks", "must be an array.");
  }
  const tasks: RfcChildTask[] = [];
  for (const [index, rawTask] of value.entries()) {
    const record = requirementRecord(rawTask, `childTasks[${index}]`);
    const linkedBy = record["linkedBy"];
    if (linkedBy !== "basis" && linkedBy !== "subproject") {
      failInvalid("childTasks.linkedBy", "must be basis or subproject.");
    }
    const status = requireBoundedString(
      record["status"],
      "childTasks.status",
      MAX_ID_LENGTH,
    );
    tasks.push(
      Object.freeze({
        taskId: requireId(record["taskId"], "childTasks.taskId"),
        rfcId: requireId(record["rfcId"], "childTasks.rfcId"),
        status,
        isDeleted: requireBoolean(record["isDeleted"], "childTasks.isDeleted"),
        linkedBy,
        clientMinutes: requireOptionalMinutes(
          record["clientMinutes"],
          "childTasks.clientMinutes",
        ),
        responsibleActualMinutes: requireOptionalMinutes(
          record["responsibleActualMinutes"],
          "childTasks.responsibleActualMinutes",
        ),
        executorActualMinutes: requireOptionalMinutes(
          record["executorActualMinutes"],
          "childTasks.executorActualMinutes",
        ),
        curatorActualMinutes: requireOptionalMinutes(
          record["curatorActualMinutes"],
          "childTasks.curatorActualMinutes",
        ),
      }),
    );
  }
  return Object.freeze(tasks);
}

function requireBillingLock(value: unknown): RfcBillingLock {
  if (value === undefined || value === null) {
    return Object.freeze({ workSheetId: null, settlementSheetId: null });
  }
  const record = requirementRecord(value, "billingLock");
  return Object.freeze({
    workSheetId: nullableId(record["workSheetId"], "billingLock.workSheetId"),
    settlementSheetId: nullableId(
      record["settlementSheetId"],
      "billingLock.settlementSheetId",
    ),
  });
}

function strictOpenChildTaskIds(
  tasks: readonly RfcChildTask[],
): readonly string[] {
  // КонтрольИзмененияСтатусов groups by Документ.Задача.Основание only, so a
  // subproject-linked task is not part of this strict set.
  return Object.freeze(
    tasks
      .filter(
        (task) =>
          task.linkedBy === "basis" &&
          !task.isDeleted &&
          task.status !== TASK_WORK_STATUS_DONE &&
          task.status !== TASK_WORK_STATUS_CANCELLED,
      )
      .map((task) => task.taskId),
  );
}

function terminalOpenChildTaskIds(
  tasks: readonly RfcChildTask[],
): readonly string[] {
  return Object.freeze(
    tasks
      .filter(
        (task) =>
          !task.isDeleted &&
          task.status !== TASK_WORK_STATUS_PLACEMENT &&
          task.status !== TASK_WORK_STATUS_DONE &&
          task.status !== TASK_WORK_STATUS_CANCELLED,
      )
      .map((task) => task.taskId),
  );
}

function billingDocumentIds(lock: RfcBillingLock): readonly string[] {
  const documents: string[] = [];
  if (lock.settlementSheetId !== null) {
    documents.push(lock.settlementSheetId);
  }
  if (lock.workSheetId !== null) {
    documents.push(lock.workSheetId);
  }
  return Object.freeze(documents);
}

// START_CONTRACT: createRfcTransitionPolicy
// INPUTS: Optional safe logger and an hours calculator.
// OUTPUTS: A pure policy exposing evaluate() and assert(); it reproduces the Document.Задание
//          billing lock, the two child-task checks, the agreed-hours terminal check and the
//          Done -> Closed payment coercion, and it never invents a status.
// ERRORS: RFCMANAGEMENT_INVALID_INPUT for malformed requests; assert() throws OPEN_CHILD_TASKS,
//         HOURS_OVER_LIMIT, BILLING_LOCKED or INVALID_TRANSITION as appropriate.
// END_CONTRACT: createRfcTransitionPolicy
// START_BLOCK_VALIDATE_STATUS
export function createRfcTransitionPolicy(
  options: { readonly logger?: DatabaseLogger } = {},
): RfcTransitionPolicy {
  const safeLogger =
    options.logger === undefined
      ? Object.freeze({ info: () => undefined })
      : resolveLogger(options.logger);
  const hoursCalculator = createRfcHoursCalculator(safeLogger);
  logSafely(
    safeLogger,
    "info",
    `${RFC_LOG_MARKERS.parityNotes} RFC parity contradictions documented.`,
  );

  const evaluate = (request: RfcTransitionRequest): RfcTransitionDecision => {
    const record = requirementRecord(request, "request");
    const currentRecord = requirementRecord(record["current"], "current");
    const current: RfcTransitionState = Object.freeze({
      status: requireRfcStatus(currentRecord["status"], "current.status"),
      isDeleted: requireBoolean(currentRecord["isDeleted"], "current.isDeleted"),
      paymentByRfc: requireBoolean(
        currentRecord["paymentByRfc"],
        "current.paymentByRfc",
      ),
      budgetControlEnabled: requireBoolean(
        currentRecord["budgetControlEnabled"],
        "current.budgetControlEnabled",
      ),
    });
    const requestedStatus = requireRfcStatus(
      record["requestedStatus"],
      "requestedStatus",
    );
    const actorFullRights =
      record["actorFullRights"] === undefined
        ? false
        : requireBoolean(record["actorFullRights"], "actorFullRights");
    const childTasks = requireChildTasks(record["childTasks"]);
    const billingLock = requireBillingLock(record["billingLock"]);
    const billingDocuments = billingDocumentIds(billingLock);
    const hoursInput =
      record["hoursInput"] === undefined || record["hoursInput"] === null
        ? null
        : (record["hoursInput"] as RfcHoursInput);
    logSafely(
      safeLogger,
      "info",
      `${RFC_LOG_MARKERS.validateStatus} RFC status transition evaluated.`,
    );
    const deny = (
      code: RfcTransitionCode,
      reasons: readonly string[],
      extra: {
        readonly blockingChildTaskIds?: readonly string[];
        readonly hours?: RfcHoursResult | null;
      } = {},
    ): RfcTransitionDecision =>
      Object.freeze({
        allowed: false,
        code,
        requestedStatus,
        targetStatus: current.status,
        coerced: false,
        statusDateChanges: false,
        blockingChildTaskIds: extra.blockingChildTaskIds ?? Object.freeze([]),
        billingDocuments,
        hours: extra.hours ?? null,
        reasons: Object.freeze([...reasons]),
      });

    if (current.isDeleted) {
      return deny("RFC_DELETED", ["A soft-deleted RFC cannot change status."]);
    }
    const changed = requestedStatus !== current.status;
    if (changed && billingDocuments.length > 0) {
      if (current.status === RFC_STATUS_DONE) {
        return deny("BILLING_LOCKED", [
          "The RFC is fixed in a billing document; the status cannot change.",
        ]);
      }
      if (
        current.status === RFC_STATUS_CLOSED ||
        current.status === RFC_STATUS_CANCELLED
      ) {
        return deny("TERMINAL_STATUS_LOCKED", [
          "A terminal RFC fixed in a billing document cannot change status.",
        ]);
      }
    }
    const terminalTarget =
      requestedStatus === RFC_STATUS_DONE ||
      requestedStatus === RFC_STATUS_CLOSED ||
      requestedStatus === RFC_STATUS_CANCELLED;
    let hours: RfcHoursResult | null = null;
    if (terminalTarget) {
      // Rule 1 (КонтрольИзмененияСтатусов): strict closed set for Сделан/Закрыт.
      if (
        requestedStatus === RFC_STATUS_DONE ||
        requestedStatus === RFC_STATUS_CLOSED
      ) {
        const strictOpen = strictOpenChildTaskIds(childTasks);
        if (strictOpen.length > 0) {
          return deny(
            "OPEN_CHILD_TASKS",
            ["The RFC has open child tasks; close or cancel them first."],
            { blockingChildTaskIds: strictOpen },
          );
        }
      }
      // Rule 2 (ПроверитьОткрытыеЗадачи): terminal set for every terminal target.
      const terminalOpen = terminalOpenChildTaskIds(childTasks);
      if (terminalOpen.length > 0) {
        return deny(
          "OPEN_CHILD_TASKS",
          ["The RFC has open child tasks; close or cancel them first."],
          { blockingChildTaskIds: terminalOpen },
        );
      }
      if (current.budgetControlEnabled && !actorFullRights && hoursInput !== null) {
        hours = hoursCalculator.calculate(hoursInput);
        if (hours.kind === "AGREED_HOURS_EXCEEDED") {
          return deny(
            "HOURS_OVER_LIMIT",
            ["The child tasks exceed the agreed RFC hours."],
            { hours },
          );
        }
      }
    }
    const coerced =
      !current.paymentByRfc && requestedStatus === RFC_STATUS_DONE;
    const targetStatus = coerced ? RFC_STATUS_CLOSED : requestedStatus;
    const statusDateChanges = targetStatus !== current.status;
    if (!coerced && targetStatus === current.status) {
      return Object.freeze({
        allowed: true,
        code: "STATUS_UNCHANGED",
        requestedStatus,
        targetStatus,
        coerced: false,
        statusDateChanges: false,
        blockingChildTaskIds: Object.freeze([]),
        billingDocuments,
        hours,
        reasons: Object.freeze([]),
      });
    }
    return Object.freeze({
      allowed: true,
      code: coerced ? "PAYMENT_COERCION" : "STATUS_CHANGE",
      requestedStatus,
      targetStatus,
      coerced,
      statusDateChanges,
      blockingChildTaskIds: Object.freeze([]),
      billingDocuments,
      hours,
      reasons: Object.freeze([]),
    });
  };

  const assert = (request: RfcTransitionRequest): RfcTransitionDecision => {
    const decision = evaluate(request);
    if (decision.allowed) {
      return decision;
    }
    if (decision.code === "OPEN_CHILD_TASKS") {
      failOpenChildTasks(decision.blockingChildTaskIds);
    }
    if (decision.code === "HOURS_OVER_LIMIT") {
      failHoursOverLimit(
        decision.hours?.breakdown ??
          missingBreakdown(null, null, ZERO_HOURS, 0n),
      );
    }
    if (
      decision.code === "BILLING_LOCKED" ||
      decision.code === "TERMINAL_STATUS_LOCKED"
    ) {
      failBillingLocked(decision.code, decision.billingDocuments);
    }
    if (decision.code === "RFC_DELETED") {
      failPolicy("A soft-deleted RFC cannot change status.", "rfcId", "RFC_DELETED");
    }
    failInvalidTransition(decision.code);
  };

  return Object.freeze({ evaluate, assert });
}
// END_BLOCK_VALIDATE_STATUS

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

// ---------------------------------------------------------------------------
// History service (ЗаданиеИстория)
// ---------------------------------------------------------------------------

export interface RfcHistoryReader {
  readonly list: (
    actor: RfcActor,
    rfcId: string,
  ) => Promise<readonly RfcHistoryEntry[]>;
}

export interface RfcHistoryService extends RfcHistoryReader {
  readonly append: (request: RfcHistoryAppendRequest) => Promise<RfcHistoryEntry>;
}

// START_CONTRACT: createRfcHistoryService
// INPUTS: The injected runtime (clock, logger, id generator) and the transaction manager.
// OUTPUTS: Append-only revision history used inside write transactions plus an authorized reader.
// ERRORS: RFCMANAGEMENT_NOT_FOUND for unknown RFCs and the usual typed authorization errors on read.
// END_CONTRACT: createRfcHistoryService
function createRfcHistoryService(
  options: {
    readonly transactions: RfcTransactionManager;
    readonly clock: Clock;
    readonly logger: DatabaseLogger;
    readonly idGenerator: IdGenerator;
  },
): RfcHistoryService {
  const runtime = Object.freeze({
    transactions: options.transactions,
    clock: options.clock,
    logger: resolveLogger(options.logger),
    idGenerator: options.idGenerator,
  });

  const append = async (
    request: RfcHistoryAppendRequest,
  ): Promise<RfcHistoryEntry> => {
    const existing = await request.transaction.history.listByRfc(
      request.rfc.tenantId,
      request.rfc.id,
    );
    const entry = Object.freeze({
      id: nextId(runtime),
      tenantId: request.rfc.tenantId,
      rfcId: request.rfc.id,
      revision: existing.length + 1,
      version: request.rfc.version,
      operation: request.operation,
      beforeStatus: request.beforeStatus,
      afterStatus: request.rfc.status,
      actorId: request.actorId,
      occurredAt: request.occurredAt,
      snapshot: snapshotRfc(request.rfc),
    });
    // START_BLOCK_APPEND_SNAPSHOT
    logSafely(
      runtime.logger,
      "info",
      `${RFC_LOG_MARKERS.appendSnapshot} RFC history snapshot appended.`,
    );
    await request.transaction.history.append(entry);
    // END_BLOCK_APPEND_SNAPSHOT
    return entry;
  };

  // START_CONTRACT: RfcHistoryService.list
  // INPUTS: An internal actor that may read the RFC (the history register is internal-only).
  // OUTPUTS: Revision-ordered immutable snapshots; append stays inside the write transaction.
  // ERRORS: POLICY_VIOLATION for client actors, NOT_FOUND and the RFC-read authorization errors.
  // END_CONTRACT: RfcHistoryService.list
  const list = async (
    actor: RfcActor,
    rfcId: string,
  ): Promise<readonly RfcHistoryEntry[]> => {
    const exactActor = requireActor(actor);
    if (exactActor.kind === "client") {
      failPolicy(
        "Client actors may not read the RFC history.",
        "permission",
        "history-internal",
      );
    }
    const exactRfcId = requireId(rfcId, "rfcId");
    return runInTransaction(runtime, async (transaction) => {
      const rfc = await requireRfc(transaction, exactRfcId);
      assertCanReadRfc(exactActor, rfc);
      const entries = await transaction.history.listByRfc(rfc.tenantId, rfc.id);
      logSafely(
        runtime.logger,
        "info",
        `${RFC_LOG_MARKERS.readHistory} RFC history read.`,
      );
      return Object.freeze(
        [...entries].sort((left, right) => left.revision - right.revision),
      );
    });
  };

  return Object.freeze({ append, list });
}

// ---------------------------------------------------------------------------
// Runtime, logging and transaction helpers
// ---------------------------------------------------------------------------

interface RfcRuntime {
  readonly transactions: RfcTransactionManager;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly idGenerator: IdGenerator;
  readonly projects: RfcProjectPort;
  readonly counterparties: RfcCounterpartyPort;
  readonly employees: RfcEmployeePort;
  readonly references: RfcReferencePort;
  readonly tasks: RfcTaskPort;
  readonly billingLocks: RfcBillingLockPort;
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

function currentTimestamp(clock: Clock): UtcTimestamp {
  return toUtcTimestamp(clock.now());
}

function nextId(runtime: {
  readonly idGenerator: IdGenerator;
}): string {
  return requireId(runtime.idGenerator(), "id");
}

async function runInTransaction<TResult>(
  runtime: {
    readonly transactions: RfcTransactionManager;
  },
  operation: (transaction: RfcTransaction) => Promise<TResult>,
): Promise<TResult> {
  try {
    return await runtime.transactions.run(operation);
  } catch (error) {
    if (error instanceof RfcManagementError) {
      throw error;
    }
    throw new RfcManagementError(
      "RFCMANAGEMENT_TRANSACTION_FAILED",
      "The RFC transaction failed.",
      { cause: error },
    );
  }
}

async function requireRfc(
  transaction: RfcTransaction,
  rfcId: string,
): Promise<Rfc> {
  const rfc = await transaction.rfcs.findById(rfcId);
  if (rfc === null) {
    failNotFound("rfc");
  }
  return rfc;
}

async function requireProject(
  runtime: RfcRuntime,
  tenantId: string,
  projectId: string,
): Promise<RfcProjectReference> {
  const project = await runtime.projects.get({ tenantId, projectId });
  if (project === null) {
    failUnknownReference("projectId", "project");
  }
  return project;
}

async function requireCounterparty(
  runtime: RfcRuntime,
  tenantId: string,
  counterpartyId: string,
): Promise<RfcCounterpartyReference> {
  const counterparty = await runtime.counterparties.get({
    tenantId,
    counterpartyId,
  });
  if (counterparty === null) {
    failUnknownReference("clientId", "counterparty");
  }
  return counterparty;
}

async function assertReference(
  runtime: RfcRuntime,
  tenantId: string,
  kind: RfcReferenceKind,
  id: string,
  field: string,
): Promise<void> {
  if (!(await runtime.references.exists({ tenantId, kind, id }))) {
    failUnknownReference(field, kind);
  }
}

async function assertContentReferences(
  runtime: RfcRuntime,
  tenantId: string,
  content: RfcContent,
): Promise<void> {
  await assertReference(
    runtime,
    tenantId,
    "system",
    content.systemId,
    "systemId",
  );
  if (content.contractId !== null) {
    await assertReference(
      runtime,
      tenantId,
      "contract",
      content.contractId,
      "contractId",
    );
  }
  if (content.organizationId !== null) {
    await assertReference(
      runtime,
      tenantId,
      "organization",
      content.organizationId,
      "organizationId",
    );
  }
  if (content.userId !== null) {
    await assertReference(runtime, tenantId, "user", content.userId, "userId");
  }
  const employeeIds = new Set<string>();
  if (content.responsibleEmployeeId !== null) {
    employeeIds.add(content.responsibleEmployeeId);
  }
  // Автор is intentionally not resolved here: the dump type is
  // Сотрудники|СотрудникиКлиента while the object module defaults it to
  // ПараметрыСеанса.ТекущийПользователь (see RFC_PARITY_NOTES). The value stays
  // opaque until the composition root supplies an actor-to-employee crosswalk.
  if (content.initiatorId !== null) {
    employeeIds.add(content.initiatorId);
  }
  for (const employeeId of content.executorEmployeeIds) {
    employeeIds.add(employeeId);
  }
  for (const employeeId of employeeIds) {
    if (!(await runtime.employees.exists({ tenantId, employeeId }))) {
      failUnknownReference("employeeId", "employee");
    }
  }
}

/**
 * Document.Задание form: a project or basis project that is not approved by the
 * fin-controller blocks the write. Returns the project selected by Проект so the
 * project-hours allocation check uses the same aggregate.
 */
async function assertApprovedProjects(
  runtime: RfcRuntime,
  tenantId: string,
  content: RfcContent,
): Promise<RfcProjectReference | null> {
  let project: RfcProjectReference | null = null;
  if (content.projectId !== null) {
    project = await requireProject(runtime, tenantId, content.projectId);
    if (!project.financialApproved) {
      failPolicy(
        "The selected project is not approved by the fin-controller.",
        "projectId",
        "project-financial-approval",
      );
    }
  }
  if (
    content.basisDocumentId !== null &&
    content.basisDocumentId !== content.projectId
  ) {
    const basis = await requireProject(
      runtime,
      tenantId,
      content.basisDocumentId,
    );
    if (!basis.financialApproved) {
      failPolicy(
        "The selected basis project is not approved by the fin-controller.",
        "basisDocumentId",
        "project-financial-approval",
      );
    }
  }
  return project;
}

function assertFillRequirements(content: RfcContent, status: RfcStatus): void {
  if (content.initiatorId === null) {
    failInvalid("initiatorId", "is required by Document.Задание fill checking.");
  }
  if (status !== RFC_STATUS_DRAFT) {
    if (content.projectId === null) {
      failInvalid(
        "projectId",
        "is required outside the ВПостановке draft status.",
      );
    }
    if (content.typeRfc === null) {
      failInvalid("typeRfc", "is required outside the ВПостановке draft status.");
    }
  }
  if (status === RFC_STATUS_CANCELLED && content.cause === null) {
    failInvalid(
      "cause",
      "is required when the RFC is Аннулирован (Причина).",
    );
  }
  if (
    content.paymentByRfc &&
    (RFC_LUVR_REQUIRED_STATUSES as readonly string[]).includes(status) &&
    content.descriptionForLuvr === null
  ) {
    failInvalid(
      "descriptionForLuvr",
      "is required for a payment RFC in this status (Описание для ЛУВР).",
    );
  }
}

interface RfcWriteEvidence {
  readonly tasks: readonly RfcChildTask[];
  readonly billingLock: RfcBillingLock;
  readonly project: RfcProjectReference | null;
  readonly hoursInput: RfcHoursInput;
}

async function readWriteEvidence(
  runtime: RfcRuntime,
  transaction: RfcTransaction,
  tenantId: string,
  content: RfcContent,
  rfcId: string | null,
): Promise<RfcWriteEvidence> {
  const project =
    content.projectId === null
      ? null
      : await runtime.projects.get({ tenantId, projectId: content.projectId });
  const tasks =
    rfcId === null
      ? Object.freeze([])
      : await runtime.tasks.listByRfc({ tenantId, rfcId });
  const billingLock =
    rfcId === null
      ? Object.freeze({ workSheetId: null, settlementSheetId: null })
      : await runtime.billingLocks.get({ tenantId, rfcId });
  const otherRfcHours: Decimal[] = [];
  if (project !== null) {
    const all = await transaction.rfcs.listByTenant(tenantId);
    for (const other of all) {
      if (other.projectId === content.projectId && other.id !== rfcId) {
        otherRfcHours.push(other.agreedHours);
      }
    }
  }
  let spentMinutes = 0n;
  for (const task of tasks) {
    if (task.linkedBy === "basis") {
      spentMinutes += task.clientMinutes;
    }
  }
  return Object.freeze({
    tasks,
    billingLock,
    project,
    hoursInput: Object.freeze({
      agreedHours: content.agreedHours,
      projectAgreedHours:
        project === null ? content.agreedHours : project.agreedHours,
      otherRfcHours: Object.freeze(otherRfcHours),
      spentMinutes,
    }),
  });
}

async function assertProjectHoursAllocation(
  hoursCalculator: RfcHoursCalculator,
  evidence: RfcWriteEvidence,
  content: RfcContent,
): Promise<void> {
  if (evidence.project === null) {
    return;
  }
  const result = hoursCalculator.calculate({
    agreedHours: content.agreedHours,
    projectAgreedHours: evidence.project.agreedHours,
    otherRfcHours: evidence.hoursInput.otherRfcHours ?? [],
  });
  if (result.kind === "PROJECT_HOURS_EXCEEDED") {
    failHoursOverLimit(result.breakdown);
  }
  if (result.kind === "MISSING_PROJECT_HOURS") {
    failPolicy(
      "The project has no agreed hours to allocate.",
      "projectId",
      "MISSING_PROJECT_HOURS",
    );
  }
}

async function assertUniqueSourceCode(
  transaction: RfcTransaction,
  tenantId: string,
  content: RfcContent,
  currentRfcId: string | null,
): Promise<void> {
  if (content.sourceCode === null) {
    return;
  }
  const existing = await transaction.rfcs.findBySourceCode(
    tenantId,
    content.sourceCode,
  );
  if (existing !== null && existing.id !== currentRfcId) {
    failDuplicateSource();
  }
}

// ---------------------------------------------------------------------------
// RFCДляОплаты registration (atomic with every RFC write)
// ---------------------------------------------------------------------------

async function syncPaymentRegistration(
  runtime: RfcRuntime,
  transaction: RfcTransaction,
  rfc: Rfc,
  tasks: readonly RfcChildTask[],
  now: UtcTimestamp,
): Promise<void> {
  const shouldRegister =
    !rfc.isDeleted &&
    rfc.paymentByRfc &&
    (rfc.status === RFC_STATUS_DONE || rfc.status === RFC_STATUS_CLOSED);
  if (!shouldRegister) {
    await transaction.paymentRegistrations.clear(rfc.tenantId, rfc.id);
    logSafely(
      runtime.logger,
      "info",
      `${RFC_LOG_MARKERS.registration} RFC payment registration cleared.`,
    );
    return;
  }
  let clientMinutes = 0n;
  let responsibleActualMinutes = 0n;
  let executorActualMinutes = 0n;
  let curatorActualMinutes = 0n;
  for (const task of tasks) {
    if (task.linkedBy !== "basis") {
      continue;
    }
    clientMinutes += task.clientMinutes;
    responsibleActualMinutes += task.responsibleActualMinutes;
    executorActualMinutes += task.executorActualMinutes;
    curatorActualMinutes += task.curatorActualMinutes;
  }
  const limitMinutes = multiplyDecimal(rfc.agreedHours, decimalFromParts(60n, 0));
  const responsibleTime = subtractDecimal(
    limitMinutes,
    decimalFromParts(clientMinutes, 0),
  );
  const record: RfcPaymentRegistration = Object.freeze({
    tenantId: rfc.tenantId,
    rfcId: rfc.id,
    responsibleEmployeeId: rfc.responsibleEmployeeId,
    clientId: rfc.clientId,
    updatedAt: now,
    agreedHours: formatDecimal(rfc.agreedHours),
    responsibleTimeForRfcMinutes: formatDecimal(responsibleTime),
    clientMinutes: clientMinutes.toString(),
    responsibleActualMinutes: responsibleActualMinutes.toString(),
    executorActualMinutes: executorActualMinutes.toString(),
    curatorActualMinutes: curatorActualMinutes.toString(),
  });
  // START_BLOCK_SYNC_REGISTRATION
  await transaction.paymentRegistrations.upsert(record);
  logSafely(
    runtime.logger,
    "info",
    `${RFC_LOG_MARKERS.registration} RFC payment registration written.`,
  );
  // END_BLOCK_SYNC_REGISTRATION
}

// ---------------------------------------------------------------------------
// RFC service
// ---------------------------------------------------------------------------

export interface RfcService {
  readonly createRfc: (
    actor: RfcActor,
    input: CreateRfcInput,
  ) => Promise<RfcWriteResult>;
  readonly createRfcFromProject: (
    actor: RfcActor,
    input: CreateRfcFromProjectInput,
  ) => Promise<RfcWriteResult>;
  readonly copyRfc: (
    actor: RfcActor,
    input: CopyRfcInput,
  ) => Promise<RfcWriteResult>;
  readonly upsertRfc: (
    actor: RfcActor,
    input: UpsertRfcInput,
  ) => Promise<RfcUpsertResult>;
  readonly updateRfc: (
    actor: RfcActor,
    input: UpdateRfcInput,
  ) => Promise<RfcWriteResult>;
  readonly changeStatus: (
    actor: RfcActor,
    input: ChangeRfcStatusInput,
  ) => Promise<RfcStatusChangeResult>;
  readonly getRfc: (actor: RfcActor, rfcId: string) => Promise<RfcView>;
  readonly listRfcs: (
    actor: RfcActor,
    options?: ListRfcsOptions,
  ) => Promise<readonly RfcView[]>;
  readonly softDeleteRfc: (
    actor: RfcActor,
    input: SoftDeleteRfcInput,
  ) => Promise<RfcWriteResult>;
}

function applyPaymentCoercion(
  status: RfcStatus,
  paymentByRfc: boolean,
): RfcStatus {
  return !paymentByRfc && status === RFC_STATUS_DONE
    ? RFC_STATUS_CLOSED
    : status;
}

function zeroedForCancellation(
  content: RfcContent,
  status: RfcStatus,
): RfcContent {
  return status === RFC_STATUS_CANCELLED
    ? Object.freeze({ ...content, agreedHours: ZERO_HOURS })
    : content;
}

function evaluateWritePolicy(
  transitionPolicy: RfcTransitionPolicy,
  actor: RfcActor,
  rfc: Rfc,
  requestedStatus: RfcStatus,
  evidence: RfcWriteEvidence,
): RfcTransitionDecision {
  return transitionPolicy.evaluate({
    current: {
      status: rfc.status,
      isDeleted: rfc.isDeleted,
      paymentByRfc: rfc.paymentByRfc,
      budgetControlEnabled: rfc.budgetControlEnabled,
    },
    requestedStatus,
    actorFullRights: isFullRights(actor),
    childTasks: evidence.tasks,
    billingLock: evidence.billingLock,
    hoursInput: evidence.hoursInput,
  });
}

/**
 * Normalises project changes exactly as the Document.Задание form does: changing
 * Проект fills Клиент, Договор and Внутренний from the project, and an explicit
 * client that disagrees with the project is refused instead of silently kept.
 */
async function prepareProjectPatch(
  runtime: RfcRuntime,
  tenantId: string,
  patch: RfcPatch,
  existing: Rfc,
): Promise<{
  -readonly [TKey in keyof RfcPatch]?: RfcPatch[TKey];
}> {
  const prepared: {
    -readonly [TKey in keyof RfcPatch]?: RfcPatch[TKey];
  } = { ...patch };
  if (
    prepared.projectId !== undefined &&
    prepared.projectId !== null &&
    prepared.projectId !== existing.projectId
  ) {
    const project = await requireProject(runtime, tenantId, prepared.projectId);
    if (!project.financialApproved) {
      failPolicy(
        "The selected project is not approved by the fin-controller.",
        "projectId",
        "project-financial-approval",
      );
    }
    if (
      prepared.clientId !== undefined &&
      prepared.clientId !== project.clientId
    ) {
      failInvalid(
        "clientId",
        "must match the client of the selected project (the form copies it).",
      );
    }
    prepared.clientId = project.clientId;
    prepared.contractId = project.contractId;
    prepared.isInternal = project.isInternal;
  }
  return prepared;
}

function createRfcService(
  options: {
    readonly transactions: RfcTransactionManager;
    readonly clock: Clock;
    readonly logger: DatabaseLogger;
    readonly idGenerator: IdGenerator;
    readonly projects: RfcProjectPort;
    readonly counterparties: RfcCounterpartyPort;
    readonly employees: RfcEmployeePort;
    readonly references: RfcReferencePort;
    readonly tasks: RfcTaskPort;
    readonly billingLocks: RfcBillingLockPort;
  },
  transitionPolicy: RfcTransitionPolicy,
  hoursCalculator: RfcHoursCalculator,
  history: RfcHistoryService,
): RfcService {
  const runtime: RfcRuntime = Object.freeze({ ...options });
  const createRfc = async (
    actor: RfcActor,
    input: CreateRfcInput,
  ): Promise<RfcWriteResult> => {
    const exactActor = requireActor(actor);
    assertCanCreateRfc(exactActor);
    const record = requirementRecord(input, "input");
    const requestedStatus =
      record["status"] === undefined
        ? RFC_STATUS_DRAFT
        : requireRfcStatus(record["status"], "status");
    return runInTransaction(runtime, async (transaction) => {
      const tenantId = exactActor.employerId;
      const now = currentTimestamp(runtime.clock);
      const statusDate =
        record["statusDate"] === undefined
          ? utcDate(now)
          : requireDateOnly(record["statusDate"], "statusDate");
      const counterparty = await requireCounterparty(
        runtime,
        tenantId,
        requireId(record["clientId"], "clientId"),
      );
      const content = normalizeManualCreate(
        record,
        exactActor.id,
        counterparty.paymentByRfc,
        statusDate,
      );
      assertCreateFieldAuthority(exactActor, content, counterparty.paymentByRfc);
      await assertApprovedProjects(runtime, tenantId, content);
      await assertContentReferences(runtime, tenantId, content);
      if (content.sourceCode !== null) {
        const duplicate = await transaction.rfcs.findBySourceCode(
          tenantId,
          content.sourceCode,
        );
        if (duplicate !== null) {
          failDuplicateSource();
        }
      }
      const evidence = await readWriteEvidence(
        runtime,
        transaction,
        tenantId,
        content,
        null,
      );
      await assertProjectHoursAllocation(hoursCalculator, evidence, content);
      const status = applyPaymentCoercion(requestedStatus, content.paymentByRfc);
      assertFillRequirements(content, status);
      const finalContent = zeroedForCancellation(content, status);
      const rfc = buildRfc(
        {
          id: nextId(runtime),
          tenantId,
          version: 1n,
          status,
          statusDate,
          now,
        },
        finalContent,
      );
      await transaction.rfcs.insert(rfc);
      const entry = await history.append({
        transaction,
        rfc,
        operation: "create",
        actorId: exactActor.id,
        occurredAt: now,
        beforeStatus: null,
      });
      await syncPaymentRegistration(runtime, transaction, rfc, [], now);
      logSafely(
        runtime.logger,
        "info",
        `${RFC_LOG_MARKERS.createRfc} RFC created.`,
      );
      return Object.freeze({
        rfc: buildRfcView(exactActor, rfc),
        history: entry,
        creationMode: "manual" as const,
      });
    });
  };

  const createRfcFromProject = async (
    actor: RfcActor,
    input: CreateRfcFromProjectInput,
  ): Promise<RfcWriteResult> => {
    const exactActor = requireActor(actor);
    assertCanCreateRfc(exactActor);
    const record = requirementRecord(input, "input");
    const projectId = requireId(record["projectId"], "projectId");
    const requestedStatus =
      record["status"] === undefined
        ? RFC_STATUS_DRAFT
        : requireRfcStatus(record["status"], "status");
    return runInTransaction(runtime, async (transaction) => {
      const tenantId = exactActor.employerId;
      const project = await requireProject(runtime, tenantId, projectId);
      if (!project.financialApproved) {
        failPolicy(
          "The selected project is not approved by the fin-controller.",
          "projectId",
          "project-financial-approval",
        );
      }
      const now = currentTimestamp(runtime.clock);
      const statusDate =
        record["statusDate"] === undefined
          ? utcDate(now)
          : requireDateOnly(record["statusDate"], "statusDate");
      const counterparty = await requireCounterparty(
        runtime,
        tenantId,
        project.clientId,
      );
      const content = normalizeCreateFromProject(
        record,
        project,
        counterparty.paymentByRfc,
        exactActor.id,
        statusDate,
      );
      assertCreateFieldAuthority(exactActor, content, counterparty.paymentByRfc, {
        allowCopiedInternal: true,
      });
      await assertContentReferences(runtime, tenantId, content);
      if (content.sourceCode !== null) {
        const duplicate = await transaction.rfcs.findBySourceCode(
          tenantId,
          content.sourceCode,
        );
        if (duplicate !== null) {
          failDuplicateSource();
        }
      }
      const evidence = await readWriteEvidence(
        runtime,
        transaction,
        tenantId,
        content,
        null,
      );
      await assertProjectHoursAllocation(hoursCalculator, evidence, content);
      const status = applyPaymentCoercion(requestedStatus, content.paymentByRfc);
      assertFillRequirements(content, status);
      const finalContent = zeroedForCancellation(content, status);
      const rfc = buildRfc(
        {
          id: nextId(runtime),
          tenantId,
          version: 1n,
          status,
          statusDate,
          now,
        },
        finalContent,
      );
      await transaction.rfcs.insert(rfc);
      const entry = await history.append({
        transaction,
        rfc,
        operation: "create-from-project",
        actorId: exactActor.id,
        occurredAt: now,
        beforeStatus: null,
      });
      await syncPaymentRegistration(runtime, transaction, rfc, [], now);
      logSafely(
        runtime.logger,
        "info",
        `${RFC_LOG_MARKERS.createFromProject} RFC created from project.`,
      );
      return Object.freeze({
        rfc: buildRfcView(exactActor, rfc),
        history: entry,
        creationMode: "from-project" as const,
      });
    });
  };

  const copyRfc = async (
    actor: RfcActor,
    input: CopyRfcInput,
  ): Promise<RfcWriteResult> => {
    const exactActor = requireActor(actor);
    assertCanCreateRfc(exactActor);
    const record = requirementRecord(input, "input");
    const sourceRfcId = requireId(record["sourceRfcId"], "sourceRfcId");
    return runInTransaction(runtime, async (transaction) => {
      const tenantId = exactActor.employerId;
      const source = await requireRfc(transaction, sourceRfcId);
      assertCanReadRfc(exactActor, source);
      if (source.isDeleted) {
        failPolicy("A soft-deleted RFC cannot be copied.", "sourceRfcId", "rfc-deleted");
      }
      const now = currentTimestamp(runtime.clock);
      const counterparty = await requireCounterparty(
        runtime,
        tenantId,
        source.clientId,
      );
      const content = normalizeCopy(
        record,
        source,
        counterparty.paymentByRfc,
        exactActor.id,
      );
      assertCreateFieldAuthority(exactActor, content, counterparty.paymentByRfc, {
        allowCopiedInternal: true,
      });
      await assertApprovedProjects(runtime, tenantId, content);
      await assertContentReferences(runtime, tenantId, content);
      const evidence = await readWriteEvidence(
        runtime,
        transaction,
        tenantId,
        content,
        null,
      );
      await assertProjectHoursAllocation(hoursCalculator, evidence, content);
      assertFillRequirements(content, RFC_STATUS_DRAFT);
      const rfc = buildRfc(
        {
          id: nextId(runtime),
          tenantId,
          version: 1n,
          status: RFC_STATUS_DRAFT,
          statusDate: utcDate(now),
          now,
        },
        content,
      );
      await transaction.rfcs.insert(rfc);
      const entry = await history.append({
        transaction,
        rfc,
        operation: "create-copy",
        actorId: exactActor.id,
        occurredAt: now,
        beforeStatus: null,
      });
      await syncPaymentRegistration(runtime, transaction, rfc, [], now);
      logSafely(
        runtime.logger,
        "info",
        `${RFC_LOG_MARKERS.copyRfc} RFC copied.`,
      );
      return Object.freeze({
        rfc: buildRfcView(exactActor, rfc),
        history: entry,
        creationMode: "copy" as const,
      });
    });
  };

  const upsertRfc = async (
    actor: RfcActor,
    input: UpsertRfcInput,
  ): Promise<RfcUpsertResult> => {
    const exactActor = requireActor(actor);
    assertCanCreateRfc(exactActor);
    const record = requirementRecord(input, "input");
    if (!has(record, "sourceCode")) {
      failInvalid("sourceCode", "is required for an idempotent upsert.");
    }
    const sourceCode = requireSourceCode(record["sourceCode"]);
    return runInTransaction(runtime, async (transaction) => {
      const tenantId = exactActor.employerId;
      const now = currentTimestamp(runtime.clock);
      const existing = await transaction.rfcs.findBySourceCode(
        tenantId,
        sourceCode,
      );
      if (existing === null) {
        const statusDate =
          record["statusDate"] === undefined
            ? utcDate(now)
            : requireDateOnly(record["statusDate"], "statusDate");
        const counterparty = await requireCounterparty(
          runtime,
          tenantId,
          requireId(record["clientId"], "clientId"),
        );
        const content = normalizeManualCreate(
          record,
          exactActor.id,
          counterparty.paymentByRfc,
          statusDate,
        );
        assertCreateFieldAuthority(
          exactActor,
          content,
          counterparty.paymentByRfc,
        );
        await assertApprovedProjects(runtime, tenantId, content);
        await assertContentReferences(runtime, tenantId, content);
        const evidence = await readWriteEvidence(
          runtime,
          transaction,
          tenantId,
          content,
          null,
        );
        await assertProjectHoursAllocation(hoursCalculator, evidence, content);
        const requestedStatus =
          record["status"] === undefined
            ? RFC_STATUS_DRAFT
            : requireRfcStatus(record["status"], "status");
        const status = applyPaymentCoercion(
          requestedStatus,
          content.paymentByRfc,
        );
        assertFillRequirements(content, status);
        const finalContent = zeroedForCancellation(content, status);
        const rfc = buildRfc(
          {
            id: nextId(runtime),
            tenantId,
            version: 1n,
            status,
            statusDate,
            now,
          },
          finalContent,
        );
        await transaction.rfcs.insert(rfc);
        const entry = await history.append({
          transaction,
          rfc,
          operation: "create",
          actorId: exactActor.id,
          occurredAt: now,
          beforeStatus: null,
        });
        await syncPaymentRegistration(runtime, transaction, rfc, [], now);
        logSafely(
          runtime.logger,
          "info",
          `${RFC_LOG_MARKERS.upsertRfc} RFC created by upsert.`,
        );
        return Object.freeze({
          rfc: buildRfcView(exactActor, rfc),
          created: true,
          changed: true,
          history: entry,
        });
      }
      if (existing.isDeleted) {
        failPolicy("A soft-deleted RFC cannot be modified.", "rfcId", "rfc-deleted");
      }
      if (has(record, "status")) {
        const status = requireRfcStatus(record["status"], "status");
        if (status !== existing.status) {
          failInvalid(
            "status",
            "must be changed through changeStatus, not an upsert.",
          );
        }
      }
      if (has(record, "statusDate")) {
        const statusDate = requireDateOnly(record["statusDate"], "statusDate");
        if (statusDate !== existing.statusDate) {
          failInvalid(
            "statusDate",
            "must be changed through changeStatus, not an upsert.",
          );
        }
      }
      if (has(record, "initialRequiredDate")) {
        failInvalid(
          "initialRequiredDate",
          "is read-only after creation (Document.Задание form).",
        );
      }
      const prepared = await prepareProjectPatch(
        runtime,
        tenantId,
        normalizePatch(record),
        existing,
      );
      const finalClientId = prepared.clientId ?? existing.clientId;
      const counterparty = await requireCounterparty(
        runtime,
        tenantId,
        finalClientId,
      );
      if (
        finalClientId !== existing.clientId &&
        prepared.paymentByRfc === undefined
      ) {
        prepared.paymentByRfc = counterparty.paymentByRfc;
      }
      assertFieldAuthority(
        exactActor,
        existing,
        prepared,
        counterparty.paymentByRfc,
      );
      const merged = mergeContent(contentOf(existing), prepared);
      await assertUniqueSourceCode(transaction, tenantId, merged, existing.id);
      if (contentEquals(contentOf(existing), merged)) {
        logSafely(
          runtime.logger,
          "info",
          `${RFC_LOG_MARKERS.upsertRfc} RFC unchanged.`,
        );
        return Object.freeze({
          rfc: buildRfcView(exactActor, existing),
          created: false,
          changed: false,
          history: null,
        });
      }
      assertCanWriteRfc(exactActor, existing);
      await assertApprovedProjects(runtime, tenantId, merged);
      await assertContentReferences(runtime, tenantId, merged);
      const evidence = await readWriteEvidence(
        runtime,
        transaction,
        tenantId,
        merged,
        existing.id,
      );
      await assertProjectHoursAllocation(hoursCalculator, evidence, merged);
      const decision = evaluateWritePolicy(
        transitionPolicy,
        exactActor,
        existing,
        existing.status,
        evidence,
      );
      if (!decision.allowed) {
        transitionPolicy.assert({
          current: {
            status: existing.status,
            isDeleted: existing.isDeleted,
            paymentByRfc: existing.paymentByRfc,
            budgetControlEnabled: existing.budgetControlEnabled,
          },
          requestedStatus: existing.status,
          actorFullRights: isFullRights(exactActor),
          childTasks: evidence.tasks,
          billingLock: evidence.billingLock,
          hoursInput: evidence.hoursInput,
        });
      }
      const finalStatus = decision.targetStatus;
      assertFillRequirements(merged, finalStatus);
      const finalContent = zeroedForCancellation(merged, finalStatus);
      const rfc: Rfc = Object.freeze({
        ...existing,
        ...finalContent,
        status: finalStatus,
        statusDate: decision.statusDateChanges
          ? utcDate(now)
          : existing.statusDate,
        version: existing.version + 1n,
        updatedAt: now,
      });
      await transaction.rfcs.save(rfc, existing.version);
      const entry = await history.append({
        transaction,
        rfc,
        operation: "update",
        actorId: exactActor.id,
        occurredAt: now,
        beforeStatus: existing.status,
      });
      await syncPaymentRegistration(runtime, transaction, rfc, evidence.tasks, now);
      logSafely(
        runtime.logger,
        "info",
        `${RFC_LOG_MARKERS.upsertRfc} RFC updated by upsert.`,
      );
      return Object.freeze({
        rfc: buildRfcView(exactActor, rfc),
        created: false,
        changed: true,
        history: entry,
      });
    });
  };

  const updateRfc = async (
    actor: RfcActor,
    input: UpdateRfcInput,
  ): Promise<RfcWriteResult> => {
    const exactActor = requireActor(actor);
    const record = requirementRecord(input, "input");
    const rfcId = requireId(record["rfcId"], "rfcId");
    const expectedVersion = requireExpectedVersion(record["expectedVersion"]);
    if (has(record, "status") || has(record, "statusDate")) {
      failInvalid(
        "status",
        "must be changed through changeStatus, not an update.",
      );
    }
    if (has(record, "initialRequiredDate")) {
      failInvalid(
        "initialRequiredDate",
        "is read-only after creation (Document.Задание form).",
      );
    }
    return runInTransaction(runtime, async (transaction) => {
      const existing = await requireRfc(transaction, rfcId);
      assertCanWriteRfc(exactActor, existing);
      if (existing.version !== expectedVersion) {
        failVersionConflict("rfc", expectedVersion, existing.version);
      }
      const tenantId = existing.tenantId;
      const prepared = await prepareProjectPatch(
        runtime,
        tenantId,
        normalizePatch(record),
        existing,
      );
      const finalClientId = prepared.clientId ?? existing.clientId;
      const counterparty = await requireCounterparty(
        runtime,
        tenantId,
        finalClientId,
      );
      if (
        finalClientId !== existing.clientId &&
        prepared.paymentByRfc === undefined
      ) {
        prepared.paymentByRfc = counterparty.paymentByRfc;
      }
      assertFieldAuthority(
        exactActor,
        existing,
        prepared,
        counterparty.paymentByRfc,
      );
      const merged = mergeContent(contentOf(existing), prepared);
      await assertUniqueSourceCode(transaction, tenantId, merged, existing.id);
      await assertApprovedProjects(runtime, tenantId, merged);
      await assertContentReferences(runtime, tenantId, merged);
      const evidence = await readWriteEvidence(
        runtime,
        transaction,
        tenantId,
        merged,
        existing.id,
      );
      await assertProjectHoursAllocation(hoursCalculator, evidence, merged);
      if (contentEquals(contentOf(existing), merged)) {
        logSafely(
          runtime.logger,
          "info",
          `${RFC_LOG_MARKERS.updateRfc} RFC unchanged.`,
        );
        return Object.freeze({
          rfc: buildRfcView(exactActor, existing),
          history: null,
        });
      }
      const decision = transitionPolicy.assert({
        current: {
          status: existing.status,
          isDeleted: existing.isDeleted,
          paymentByRfc: existing.paymentByRfc,
          budgetControlEnabled: existing.budgetControlEnabled,
        },
        requestedStatus: existing.status,
        actorFullRights: isFullRights(exactActor),
        childTasks: evidence.tasks,
        billingLock: evidence.billingLock,
        hoursInput: evidence.hoursInput,
      });
      const finalStatus = decision.targetStatus;
      assertFillRequirements(merged, finalStatus);
      const finalContent = zeroedForCancellation(merged, finalStatus);
      const now = currentTimestamp(runtime.clock);
      const rfc: Rfc = Object.freeze({
        ...existing,
        ...finalContent,
        status: finalStatus,
        statusDate: decision.statusDateChanges
          ? utcDate(now)
          : existing.statusDate,
        version: existing.version + 1n,
        updatedAt: now,
      });
      await transaction.rfcs.save(rfc, expectedVersion);
      const entry = await history.append({
        transaction,
        rfc,
        operation: "update",
        actorId: exactActor.id,
        occurredAt: now,
        beforeStatus: existing.status,
      });
      await syncPaymentRegistration(runtime, transaction, rfc, evidence.tasks, now);
      logSafely(
        runtime.logger,
        "info",
        `${RFC_LOG_MARKERS.updateRfc} RFC updated.`,
      );
      return Object.freeze({
        rfc: buildRfcView(exactActor, rfc),
        history: entry,
      });
    });
  };

  const changeStatus = async (
    actor: RfcActor,
    input: ChangeRfcStatusInput,
  ): Promise<RfcStatusChangeResult> => {
    const exactActor = requireActor(actor);
    const record = requirementRecord(input, "input");
    const rfcId = requireId(record["rfcId"], "rfcId");
    const expectedVersion = requireExpectedVersion(record["expectedVersion"]);
    const requestedStatus = requireRfcStatus(record["status"], "status");
    return runInTransaction(runtime, async (transaction) => {
      const existing = await requireRfc(transaction, rfcId);
      assertCanTransitionRfc(exactActor, existing);
      if (existing.version !== expectedVersion) {
        failVersionConflict("rfc", expectedVersion, existing.version);
      }
      const tenantId = existing.tenantId;
      let content = contentOf(existing);
      if (has(record, "cause")) {
        content = mergeContent(content, {
          cause:
            record["cause"] === null
              ? null
              : requireEnumText(record["cause"], "cause"),
        });
      }
      await assertApprovedProjects(runtime, tenantId, content);
      const evidence = await readWriteEvidence(
        runtime,
        transaction,
        tenantId,
        content,
        existing.id,
      );
      await assertProjectHoursAllocation(hoursCalculator, evidence, content);
      const decision = transitionPolicy.assert({
        current: {
          status: existing.status,
          isDeleted: existing.isDeleted,
          paymentByRfc: existing.paymentByRfc,
          budgetControlEnabled: existing.budgetControlEnabled,
        },
        requestedStatus,
        actorFullRights: isFullRights(exactActor),
        childTasks: evidence.tasks,
        billingLock: evidence.billingLock,
        hoursInput: evidence.hoursInput,
      });
      const finalStatus = decision.targetStatus;
      assertFillRequirements(content, finalStatus);
      const finalContent = zeroedForCancellation(content, finalStatus);
      const now = currentTimestamp(runtime.clock);
      const statusDate = decision.statusDateChanges
        ? record["statusDate"] === undefined
          ? utcDate(now)
          : requireDateOnly(record["statusDate"], "statusDate")
        : existing.statusDate;
      const rfc: Rfc = Object.freeze({
        ...existing,
        ...finalContent,
        status: finalStatus,
        statusDate,
        version: existing.version + 1n,
        updatedAt: now,
      });
      await transaction.rfcs.save(rfc, expectedVersion);
      const entry = await history.append({
        transaction,
        rfc,
        operation: "status",
        actorId: exactActor.id,
        occurredAt: now,
        beforeStatus: existing.status,
      });
      await syncPaymentRegistration(runtime, transaction, rfc, evidence.tasks, now);
      logSafely(
        runtime.logger,
        "info",
        `${RFC_LOG_MARKERS.changeStatus} RFC status changed.`,
      );
      return Object.freeze({
        rfc: buildRfcView(exactActor, rfc),
        history: entry,
        decision,
      });
    });
  };

  const getRfc = async (actor: RfcActor, rfcId: string): Promise<RfcView> => {
    const exactActor = requireActor(actor);
    const exactRfcId = requireId(rfcId, "rfcId");
    return runInTransaction(runtime, async (transaction) => {
      const rfc = await requireRfc(transaction, exactRfcId);
      assertCanReadRfc(exactActor, rfc);
      return buildRfcView(exactActor, rfc);
    });
  };

  const listRfcs = async (
    actor: RfcActor,
    options: ListRfcsOptions = {},
  ): Promise<readonly RfcView[]> => {
    const exactActor = requireActor(actor);
    const includeDeleted =
      options.includeDeleted === undefined
        ? false
        : requireBoolean(options.includeDeleted, "includeDeleted");
    return runInTransaction(runtime, async (transaction) => {
      if (exactActor.kind === "client") {
        if (!actorHasPermission(exactActor, "task:read")) {
          failPolicy("The actor may not read RFCs.", "permission", "rfc-read");
        }
        const rfcs = await transaction.rfcs.listByClient(exactActor.employerId);
        const visible = rfcs.filter((rfc) => !rfc.isInternal && !rfc.isDeleted);
        logSafely(
          runtime.logger,
          "info",
          `${RFC_LOG_MARKERS.rfcView} RFC list projected.`,
        );
        return Object.freeze(visible.map((rfc) => buildRfcView(exactActor, rfc)));
      }
      if (
        !actorHasPermission(exactActor, "task:read") &&
        !actorHasPermission(exactActor, "task:update")
      ) {
        failPolicy("The actor may not read RFCs.", "permission", "rfc-read");
      }
      const rfcs = await transaction.rfcs.listByTenant(exactActor.employerId);
      const visible = rfcs.filter((rfc) => includeDeleted || !rfc.isDeleted);
      logSafely(
        runtime.logger,
        "info",
        `${RFC_LOG_MARKERS.rfcView} RFC list projected.`,
      );
      return Object.freeze(visible.map((rfc) => buildRfcView(exactActor, rfc)));
    });
  };

  const softDeleteRfc = async (
    actor: RfcActor,
    input: SoftDeleteRfcInput,
  ): Promise<RfcWriteResult> => {
    const exactActor = requireActor(actor);
    const record = requirementRecord(input, "input");
    const rfcId = requireId(record["rfcId"], "rfcId");
    const expectedVersion = requireExpectedVersion(record["expectedVersion"]);
    return runInTransaction(runtime, async (transaction) => {
      const existing = await requireRfc(transaction, rfcId);
      assertCanSoftDeleteRfc(exactActor, existing);
      if (existing.version !== expectedVersion) {
        failVersionConflict("rfc", expectedVersion, existing.version);
      }
      const now = currentTimestamp(runtime.clock);
      const rfc: Rfc = Object.freeze({
        ...existing,
        isDeleted: true,
        deletedAt: now,
        deletedBy: exactActor.id,
        version: existing.version + 1n,
        updatedAt: now,
      });
      await transaction.rfcs.save(rfc, expectedVersion);
      const entry = await history.append({
        transaction,
        rfc,
        operation: "soft-delete",
        actorId: exactActor.id,
        occurredAt: now,
        beforeStatus: existing.status,
      });
      await syncPaymentRegistration(runtime, transaction, rfc, [], now);
      logSafely(
        runtime.logger,
        "info",
        `${RFC_LOG_MARKERS.softDeleteRfc} RFC soft-deleted.`,
      );
      return Object.freeze({
        rfc: buildRfcView(exactActor, rfc),
        history: entry,
      });
    });
  };

  return Object.freeze({
    createRfc,
    createRfcFromProject,
    copyRfc,
    upsertRfc,
    updateRfc,
    changeStatus,
    getRfc,
    listRfcs,
    softDeleteRfc,
  });
}

// ---------------------------------------------------------------------------
// In-memory adapters
// ---------------------------------------------------------------------------

interface RfcState {
  rfcs: Map<string, Rfc>;
  history: Map<string, RfcHistoryEntry[]>;
  registrations: Map<string, RfcPaymentRegistration>;
}

function registrationKey(tenantId: string, rfcId: string): string {
  return `${tenantId}\u0000${rfcId}`;
}

function emptyRfcState(): RfcState {
  return {
    rfcs: new Map<string, Rfc>(),
    history: new Map<string, RfcHistoryEntry[]>(),
    registrations: new Map<string, RfcPaymentRegistration>(),
  };
}

function cloneRfcState(state: RfcState): RfcState {
  return {
    rfcs: new Map(state.rfcs),
    history: new Map(
      [...state.history.entries()].map(([key, entries]) => [
        key,
        [...entries],
      ]),
    ),
    registrations: new Map(state.registrations),
  };
}

function createRepositories(state: RfcState): RfcRepositories {
  const rfcs: RfcRepository = Object.freeze({
    findById: async (id: string): Promise<Rfc | null> =>
      state.rfcs.get(requireId(id, "id")) ?? null,
    findBySourceCode: async (
      tenantId: string,
      sourceCode: string,
    ): Promise<Rfc | null> => {
      const exactTenant = requireId(tenantId, "tenantId");
      const exactCode = requireSourceCode(sourceCode);
      for (const rfc of state.rfcs.values()) {
        if (rfc.tenantId === exactTenant && rfc.sourceCode === exactCode) {
          return rfc;
        }
      }
      return null;
    },
    listByTenant: async (tenantId: string): Promise<readonly Rfc[]> => {
      const exactTenant = requireId(tenantId, "tenantId");
      return Object.freeze(
        [...state.rfcs.values()].filter((rfc) => rfc.tenantId === exactTenant),
      );
    },
    listByClient: async (clientId: string): Promise<readonly Rfc[]> => {
      const exactClient = requireId(clientId, "clientId");
      return Object.freeze(
        [...state.rfcs.values()].filter((rfc) => rfc.clientId === exactClient),
      );
    },
    insert: async (record: Rfc): Promise<void> => {
      if (state.rfcs.has(record.id)) {
        failInvalid("rfc.id", "must be unique.");
      }
      state.rfcs.set(record.id, record);
    },
    save: async (record: Rfc, expectedVersion: bigint): Promise<void> => {
      const current = state.rfcs.get(record.id);
      if (current === undefined || current.tenantId !== record.tenantId) {
        failNotFound("rfc");
      }
      if (current.version !== expectedVersion) {
        failVersionConflict("rfc", expectedVersion, current.version);
      }
      state.rfcs.set(record.id, record);
    },
  });
  const history: RfcHistoryRepository = Object.freeze({
    listByRfc: async (
      tenantId: string,
      rfcId: string,
    ): Promise<readonly RfcHistoryEntry[]> =>
      Object.freeze(
        (state.history.get(rfcId) ?? []).filter(
          (entry) => entry.tenantId === tenantId,
        ),
      ),
    append: async (entry: RfcHistoryEntry): Promise<void> => {
      const entries = state.history.get(entry.rfcId) ?? [];
      if (entry.revision !== entries.length + 1) {
        failInvalid("history.revision", "must be the next RFC revision.");
      }
      state.history.set(entry.rfcId, [...entries, entry]);
    },
  });
  const paymentRegistrations: RfcPaymentRegistrationRepository = Object.freeze({
    get: async (
      tenantId: string,
      rfcId: string,
    ): Promise<RfcPaymentRegistration | null> =>
      state.registrations.get(registrationKey(tenantId, rfcId)) ?? null,
    upsert: async (record: RfcPaymentRegistration): Promise<void> => {
      state.registrations.set(
        registrationKey(record.tenantId, record.rfcId),
        record,
      );
    },
    clear: async (tenantId: string, rfcId: string): Promise<void> => {
      state.registrations.delete(registrationKey(tenantId, rfcId));
    },
    listByTenant: async (
      tenantId: string,
    ): Promise<readonly RfcPaymentRegistration[]> =>
      Object.freeze(
        [...state.registrations.values()].filter(
          (record) => record.tenantId === tenantId,
        ),
      ),
  });
  return Object.freeze({ rfcs, history, paymentRegistrations });
}

export interface RfcStoreSnapshot {
  readonly rfcs: readonly Rfc[];
  readonly history: readonly RfcHistoryEntry[];
  readonly paymentRegistrations: readonly RfcPaymentRegistration[];
}

export interface InMemoryRfcStoreOptions {
  readonly logger?: DatabaseLogger;
}

// START_CONTRACT: createInMemoryRfcStore
// INPUTS: Optional safe logger used for the commit/rollback markers only.
// OUTPUTS: Transaction manager with serialized write transactions, a snapshot() and isolated drafts.
// ERRORS: RFCMANAGEMENT_INVALID_INPUT for a nested run and typed errors raised by operations.
// END_CONTRACT: createInMemoryRfcStore
export class InMemoryRfcStore implements RfcTransactionManager {
  #state: RfcState = emptyRfcState();
  #tail: Promise<void> = Promise.resolve();
  #depth = 0;
  #transactionCounter = 0;
  readonly #logger: DatabaseLogger;

  constructor(options: InMemoryRfcStoreOptions = {}) {
    this.#logger = resolveLogger(
      options.logger ?? Object.freeze({ info: () => undefined }),
    );
  }

  run = async <TResult>(
    operation: (transaction: RfcTransaction) => Promise<TResult>,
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
    const draft = cloneRfcState(this.#state);
    this.#transactionCounter += 1;
    this.#depth += 1;
    try {
      const result = await operation(
        Object.freeze({
          ...createRepositories(draft),
          id: `tx-${this.#transactionCounter}`,
        }),
      );
      this.#state = draft;
      logSafely(
        this.#logger,
        "info",
        `${RFC_LOG_MARKERS.commit} Transaction committed.`,
      );
      return result;
    } catch (error) {
      logSafely(
        this.#logger,
        "info",
        `${RFC_LOG_MARKERS.rollback} Transaction rolled back.`,
      );
      throw error;
    } finally {
      this.#depth -= 1;
      release?.();
    }
  };

  snapshot = (): RfcStoreSnapshot =>
    Object.freeze({
      rfcs: Object.freeze([...this.#state.rfcs.values()]),
      history: Object.freeze(
        [...this.#state.history.values()].flatMap((entries) =>
          Object.freeze([...entries]),
        ),
      ),
      paymentRegistrations: Object.freeze([
        ...this.#state.registrations.values(),
      ]),
    });
}

export function createInMemoryRfcStore(
  options: InMemoryRfcStoreOptions = {},
): InMemoryRfcStore {
  return new InMemoryRfcStore(options);
}

// ---------------------------------------------------------------------------
// In-memory reference and evidence ports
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

export function createInMemoryRfcProjectPort(
  projects: readonly RfcProjectReference[],
): RfcProjectPort {
  const byId = new Map<string, RfcProjectReference>();
  for (const raw of requireReferenceList(projects, "projects")) {
    byId.set(
      requireId(raw.projectId, "projects.projectId"),
      Object.freeze({
        projectId: raw.projectId,
        clientId: requireId(raw.clientId, "projects.clientId"),
        contractId: nullableId(raw.contractId, "projects.contractId"),
        isInternal: requireBoolean(raw.isInternal, "projects.isInternal"),
        financialApproved: requireBoolean(
          raw.financialApproved,
          "projects.financialApproved",
        ),
        agreedHours: coerceHours(raw.agreedHours, "projects.agreedHours"),
        executorEmployeeIds: requireIdList(
          raw.executorEmployeeIds,
          "projects.executorEmployeeIds",
        ),
      }),
    );
  }
  return Object.freeze({
    get: async (input: {
      readonly tenantId: string;
      readonly projectId: string;
    }): Promise<RfcProjectReference | null> =>
      byId.get(requireId(input.projectId, "projectId")) ?? null,
  });
}

export function createInMemoryRfcCounterpartyPort(
  counterparties: readonly RfcCounterpartyReference[],
): RfcCounterpartyPort {
  const byId = new Map<string, RfcCounterpartyReference>();
  for (const raw of requireReferenceList(counterparties, "counterparties")) {
    byId.set(
      requireId(raw.counterpartyId, "counterparties.counterpartyId"),
      Object.freeze({
        counterpartyId: raw.counterpartyId,
        paymentByRfc: requireBoolean(
          raw.paymentByRfc,
          "counterparties.paymentByRfc",
        ),
      }),
    );
  }
  return Object.freeze({
    get: async (input: {
      readonly tenantId: string;
      readonly counterpartyId: string;
    }): Promise<RfcCounterpartyReference | null> =>
      byId.get(requireId(input.counterpartyId, "counterpartyId")) ?? null,
  });
}

export function createInMemoryRfcEmployeePort(
  employeeIds: readonly string[],
): RfcEmployeePort {
  const known = new Set<string>();
  for (const employeeId of requireReferenceList(employeeIds, "employeeIds")) {
    known.add(requireId(employeeId, "employeeIds"));
  }
  return Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
    }): Promise<boolean> =>
      known.has(requireId(input.employeeId, "employeeId")),
  });
}

export interface InMemoryRfcReferenceOptions {
  readonly systems?: readonly string[];
  readonly contracts?: readonly string[];
  readonly organizations?: readonly string[];
  readonly users?: readonly string[];
}

export function createInMemoryRfcReferencePort(
  options: InMemoryRfcReferenceOptions = {},
): RfcReferencePort {
  const sets: Readonly<Record<RfcReferenceKind, ReadonlySet<string>>> =
    Object.freeze({
      system: new Set(requireReferenceList(options.systems ?? [], "systems")),
      contract: new Set(
        requireReferenceList(options.contracts ?? [], "contracts"),
      ),
      organization: new Set(
        requireReferenceList(options.organizations ?? [], "organizations"),
      ),
      user: new Set(requireReferenceList(options.users ?? [], "users")),
    });
  return Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly kind: RfcReferenceKind;
      readonly id: string;
    }): Promise<boolean> => {
      const known = sets[input.kind];
      if (known === undefined) {
        failInvalid("kind", "must be system, contract, organization or user.");
      }
      return known.has(requireId(input.id, "id"));
    },
  });
}

export class InMemoryRfcTaskPort implements RfcTaskPort {
  #tasks: readonly RfcChildTask[];

  constructor(tasks: readonly RfcChildTask[] = []) {
    this.#tasks = this.#validate(tasks);
  }

  #validate(tasks: readonly RfcChildTask[]): readonly RfcChildTask[] {
    const validated: RfcChildTask[] = [];
    for (const task of requireReferenceList(tasks, "tasks")) {
      const linkedBy = task.linkedBy;
      if (linkedBy !== "basis" && linkedBy !== "subproject") {
        failInvalid("tasks.linkedBy", "must be basis or subproject.");
      }
      validated.push(
        Object.freeze({
          taskId: requireId(task.taskId, "tasks.taskId"),
          rfcId: requireId(task.rfcId, "tasks.rfcId"),
          status: requireBoundedString(
            task.status,
            "tasks.status",
            MAX_ID_LENGTH,
          ),
          isDeleted: requireBoolean(task.isDeleted, "tasks.isDeleted"),
          linkedBy,
          clientMinutes: requireOptionalMinutes(
            task.clientMinutes,
            "tasks.clientMinutes",
          ),
          responsibleActualMinutes: requireOptionalMinutes(
            task.responsibleActualMinutes,
            "tasks.responsibleActualMinutes",
          ),
          executorActualMinutes: requireOptionalMinutes(
            task.executorActualMinutes,
            "tasks.executorActualMinutes",
          ),
          curatorActualMinutes: requireOptionalMinutes(
            task.curatorActualMinutes,
            "tasks.curatorActualMinutes",
          ),
        }),
      );
    }
    return Object.freeze(validated);
  }

  addTask(task: RfcChildTask): void {
    this.#tasks = this.#validate([...this.#tasks, task]);
  }

  clear(): void {
    this.#tasks = Object.freeze([]);
  }

  get tasks(): readonly RfcChildTask[] {
    return this.#tasks;
  }

  listByRfc = async (input: {
    readonly tenantId: string;
    readonly rfcId: string;
  }): Promise<readonly RfcChildTask[]> => {
    const exactRfcId = requireId(input.rfcId, "rfcId");
    return Object.freeze(
      this.#tasks.filter((task) => task.rfcId === exactRfcId),
    );
  };
}

export function createInMemoryRfcTaskPort(
  tasks: readonly RfcChildTask[] = [],
): InMemoryRfcTaskPort {
  return new InMemoryRfcTaskPort(tasks);
}

export class InMemoryRfcBillingLockPort implements RfcBillingLockPort {
  readonly #locks: Map<string, RfcBillingLock>;

  constructor(locks: Readonly<Record<string, RfcBillingLock>> = {}) {
    this.#locks = new Map<string, RfcBillingLock>();
    for (const [rfcId, lock] of Object.entries(locks)) {
      this.setLock(rfcId, lock);
    }
  }

  setLock(rfcId: string, lock: RfcBillingLock): void {
    this.#locks.set(
      requireId(rfcId, "rfcId"),
      Object.freeze({
        workSheetId: nullableId(lock.workSheetId, "billingLock.workSheetId"),
        settlementSheetId: nullableId(
          lock.settlementSheetId,
          "billingLock.settlementSheetId",
        ),
      }),
    );
  }

  clearLock(rfcId: string): void {
    this.#locks.delete(requireId(rfcId, "rfcId"));
  }

  get = async (input: {
    readonly tenantId: string;
    readonly rfcId: string;
  }): Promise<RfcBillingLock> =>
    this.#locks.get(requireId(input.rfcId, "rfcId")) ??
    Object.freeze({ workSheetId: null, settlementSheetId: null });
}

export function createInMemoryRfcBillingLockPort(
  locks: Readonly<Record<string, RfcBillingLock>> = {},
): InMemoryRfcBillingLockPort {
  return new InMemoryRfcBillingLockPort(locks);
}

// ---------------------------------------------------------------------------
// Composition root
// ---------------------------------------------------------------------------

const NO_PROJECT_PORT: RfcProjectPort = Object.freeze({
  get: async (): Promise<RfcProjectReference | null> => null,
});
const FREE_COUNTERPARTY_PORT: RfcCounterpartyPort = Object.freeze({
  get: async (input: {
    readonly tenantId: string;
    readonly counterpartyId: string;
  }): Promise<RfcCounterpartyReference> =>
    Object.freeze({
      counterpartyId: input.counterpartyId,
      paymentByRfc: false,
    }),
});
const ACCEPT_ALL_EMPLOYEE_PORT: RfcEmployeePort = Object.freeze({
  exists: async (): Promise<boolean> => true,
});
const ACCEPT_ALL_REFERENCE_PORT: RfcReferencePort = Object.freeze({
  exists: async (): Promise<boolean> => true,
});
const EMPTY_TASK_PORT: RfcTaskPort = Object.freeze({
  listByRfc: async (): Promise<readonly RfcChildTask[]> => Object.freeze([]),
});
const EMPTY_BILLING_LOCK_PORT: RfcBillingLockPort = Object.freeze({
  get: async (): Promise<RfcBillingLock> =>
    Object.freeze({ workSheetId: null, settlementSheetId: null }),
});

export interface CreateRfcManagementOptions {
  readonly transactions: RfcTransactionManager;
  readonly clock?: Clock;
  readonly logger?: DatabaseLogger;
  readonly idGenerator?: IdGenerator;
  readonly projects?: RfcProjectPort;
  readonly counterparties?: RfcCounterpartyPort;
  readonly employees?: RfcEmployeePort;
  readonly references?: RfcReferencePort;
  readonly tasks?: RfcTaskPort;
  readonly billingLocks?: RfcBillingLockPort;
}

export interface RfcManagement {
  readonly rfcs: RfcService;
  readonly transitions: RfcTransitionPolicy;
  readonly hours: RfcHoursCalculator;
  /** Read-only history surface; append stays inside the write service. */
  readonly history: RfcHistoryReader;
}

function resolveClock(clock: Clock | undefined): Clock {
  if (clock === undefined) {
    return Object.freeze({ now: () => new Date() });
  }
  if (clock === null || typeof clock !== "object" || typeof clock.now !== "function") {
    failInvalid("clock", "must provide a now() function.");
  }
  return clock;
}

function defaultIdGenerator(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  throw new RfcManagementError(
    "RFCMANAGEMENT_INVALID_INPUT",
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

// START_CONTRACT: createRfcManagement
// INPUTS: Injected transaction manager, optional clock/logger/id generator and the project/task/
//         counterparty/employee/reference/billing-lock ports.
// OUTPUTS: Frozen RFC service, transition policy, hours calculator and read-only history.
// ERRORS: RFCMANAGEMENT_INVALID_INPUT for a malformed dependency. Operations surface infrastructure
//         failures as RFCMANAGEMENT_TRANSACTION_FAILED; typed domain errors pass through unchanged.
// END_CONTRACT: createRfcManagement
export function createRfcManagement(
  options: CreateRfcManagementOptions,
): RfcManagement {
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
  const logger = resolveLogger(
    options.logger ?? Object.freeze({ info: () => undefined }),
  );
  const runtime: RfcRuntime = Object.freeze({
    transactions,
    clock: resolveClock(options.clock),
    logger,
    idGenerator: resolveIdGenerator(options.idGenerator),
    projects: options.projects ?? NO_PROJECT_PORT,
    counterparties: options.counterparties ?? FREE_COUNTERPARTY_PORT,
    employees: options.employees ?? ACCEPT_ALL_EMPLOYEE_PORT,
    references: options.references ?? ACCEPT_ALL_REFERENCE_PORT,
    tasks: options.tasks ?? EMPTY_TASK_PORT,
    billingLocks: options.billingLocks ?? EMPTY_BILLING_LOCK_PORT,
  });
  const hours = createRfcHoursCalculator(logger);
  const transitions = createRfcTransitionPolicy({ logger });
  const history = createRfcHistoryService({
    transactions: runtime.transactions,
    clock: runtime.clock,
    logger: runtime.logger,
    idGenerator: runtime.idGenerator,
  });
  return Object.freeze({
    rfcs: createRfcService(runtime, transitions, hours, history),
    transitions,
    hours,
    history,
  });
}
