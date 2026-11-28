// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Manage task creation, copying, status transitions, validation, time rules, history and payment eligibility.
// SCOPE: Tenant-scoped, versioned task aggregate derived from Document.Задача: the canonical
//        Enum.СтатусыЗадач lifecycle (exactly twelve values in declaration order), RFC (Основание /
//        ПодПроект) and project links, client, system/database, short description and description,
//        task type and consultation type, priority, author/responsible/executor/initiator links,
//        planned and actual time and the client-time field in whole minutes, billing flags and the
//        billing date, call/communication links, the dump's lifecycle dates (status change,
//        executor handover, execution, acceptance, test approval, client handover, decision,
//        cancellation), source number/UUID, optimistic version and soft deletion; the separate
//        creation paths (from RFC, from project, by copy, server API) as explicit factories; the
//        Document.Задача object-module validation rules (required fields by status, client-time
//        equality, administration work totals, the unique telephone-call link, Done billing /
//        LUV description / time invariants with the НашаОшибка and full-rights exceptions, basis
//        RFC and project status gates, financial-approval gate), the manager-module status-change
//        date side effects, immutable revision snapshots with actor/timestamp/version committed
//        atomically with the task write, outbox-style domain events in the same transaction,
//        payment eligibility as derived state, async repository ports, injected transaction
//        manager/clock/logger/id generator/number allocator, RFC/project/client/system/employee/
//        reference ports, in-memory adapters for tests, canonical M-003 13-permission authorization
//        with counterparty-scoped redacted client projection. No direct PostgreSQL or Node-only
//        import. The two commented-out budget checks stay deliberately inactive.
// DEPENDS: M-002 Clock/DatabaseLogger/IdGenerator/UtcTimestamp conventions and pure timestamp
//          helpers only; M-003 canonical roles, project scopes and the 13-permission vocabulary
//          mirrored structurally so no Node-only identity code enters this module; the M-020
//          project aggregate, the M-021 RFC aggregate, M-012 systems, M-010 counterparties and
//          M-011 employees are read through narrow injected ports (never imported). Persistence,
//          clock, id/number generation and logging are injected.
// LINKS: docs/modules/M-022.xml; docs/verification/V-M-022.xml; UC-005, UC-006, UC-008, ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// TaskService -> create-from-RFC, create-from-project, copy, API create, upsert, update, lifecycle, read, list and soft delete over one transaction.
// TaskValidationPolicy -> pure Document.Задача fill/validation rules by status with typed violations (marker BLOCK_VALIDATE_STATUS).
// TaskStatusPolicy -> manager-module lifecycle transition, posting lock and date side effects (marker BLOCK_APPLY_TRANSITION).
// TaskHistoryService -> append-only immutable revision snapshots (one per write) with derived payment eligibility.
// buildTaskFromRfc/buildTaskFromProject/buildTaskCopy/buildTaskFromApi -> explicit per-path creation factories with confirmed defaults.
// Task -> tenant-scoped versioned aggregate derived from Document.Задача.
// TaskStatus/TASK_STATUSES -> canonical Enum.СтатусыЗадач values, distinct from Enum.СтатусыЗадания.
// TaskPaymentEligibility -> derived ЗадачиДляОплаты eligibility and minutes (never a second mutable register).
// TaskRepository/TaskHistoryRepository/TaskEventRepository -> async PostgreSQL-ready persistence ports.
// TaskTransactionManager -> all-or-nothing write unit of work with read-only repository access.
// createInMemoryTaskStore -> deterministic test adapter with commit/rollback snapshots.
// createInMemoryTaskRfcPort/createInMemoryTaskProjectPort/createInMemoryTaskClientPort/
//   createInMemoryTaskEmployeePort/createInMemoryTaskClientEmployeePort/
//   createInMemoryTaskSystemPort/createInMemoryTaskReferencePort -> injected test ports.
// createTaskManagement -> composition root over transactions, clock, logger, id/number generators and ports.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-022 initial implementation. Dump evidence (read-only sup_conf_xml):
// - Document.Задача (sup_conf_xml/Documents/Задача.xml): Posting=Allow, RealTimePosting=Allow,
//   NumberType=String, NumberLength=11, DataLockControlMode=Managed. Attributes mirrored by the
//   aggregate: Автор (Сотрудники|СотрудникиКлиента), Клиент->Контрагенты, Основание
//   (Задание|Проект|Задача), ПодПроект->Задание, Проект->Проект, Система->Системы, База->Базы,
//   Статус->Enum.СтатусыЗадач, Приоритет->Enum.ПриоритетыЗадач, ТипЗадачи->Enum.ТипыЗадач,
//   ТипКонсультации->Enum.ТипыКонсультаций, Инициатор->СотрудникиКлиента,
//   Ответственный/Исполнитель->Сотрудники, КраткоеОписание (100, ShowError), Описание,
//   ОписаниеЗадачи, ОписаниеДляЛУВР, ОписаниеДляРелиза, ИтоговыйКомментарий,
//   ИтоговыйКомментарийВнутренний, Причина->Enum.ПричиныАннулированияЗадачи,
//   ВремяПланОтветственного/Исполнителя, ВремяФактАвтора/Исполнителя/Ответственного,
//   ВремяДляКлиента (decimal 3,0), РасчётноеВремяКлиента deferred, БилинговаяДата,
//   НаБоевой, НаТесте, НашаОшибка, Срочная, СогласованоКлиентом, РаботаПослеОбновления,
//   ИспользоватьДляСайта, ТребуемаяДата, ТребуемаяДатаКлиент (ShowError),
//   ПервоначальнаяТребуемаяДата, ДатаОбращения (ShowError), ПредыдущийСтатус, ДатаИсполнения,
//   ДатаПриемки, ДатаРешения, ДатаСоздания, ДатаПередачиКлиенту, ДатаПередачиИсполнителю,
//   ДатаОдобренияНаТесте, ДатаАннулирования, СсылкаНаИсточник (200), КомментарийДляОбновления.
//   Tabular sections: ТелефонныеЗвонки {СотрудникКлиента, ДатаВремяНачала, ДатаВремяОкончания,
//   Продолжительность, ТелефонныйЗвонок} and Работы {Работа->ТипыРаботАдминистрирования,
//   Количество, Время}. Meeting/reminder tables, value-storage rich-text attributes and the
//   printed form are deferred (documented below).
// - Enum.СтатусыЗадач (sup_conf_xml/Enums/СтатусыЗадач.xml) has exactly twelve values in
//   declaration order with labels/UUIDs mirrored: Черновик, ПостановкаЗадачи, ТребуютсяУточнения,
//   ВРаботе, Тестирование, Выполняется, Проверена, УКлиента, ОдобреннаНаТесте, Сделано,
//   Закрыто, Аннулирована. The BSL references this enum exclusively (ПередЗаписью,
//   ОбработкаПроверкиЗаполнения, ПриИзмененииСтатусаНаСервере, the form modules).
//   Enum.СтатусыЗадания (six values) is a separate dictionary (M-021 child-task anchors) and is
//   never merged into the task lifecycle; the task wording in M-022 ("twelve task statuses") is
//   therefore satisfied by Enum.СтатусыЗадач, not by the six-value Enum.СтатусыЗадания.
// - ObjectModule.bsl ОбработкаЗаполнения (lines 2-51): from an RFC (ДокументСсылка.Задание) the
//   fill sets Автор=ТекущийСотрудник, Клиент/Система/Основание/ПодПроект from the RFC,
//   ТребуемаяДата=ДатаСоздания=ТекущаяДата(), Статус=ПостановкаЗадачи, Приоритет=Высокий,
//   Ответственный=Система.Менеджер, Исполнитель=Система.Программист, Инициатор=ТекущийСотрудник,
//   ТипЗадачи="". From a project the standard fill is disabled; the form fills project/client/
//   responsible. From another task ЗаполнитьЗначенияСвойств copies the document, then Основание=
//   source, ТребуемаяДата=ТекущаяДата(), planned/actual times=0, Номер="", every lifecycle date="",
//   ПодПроект=source.ПодПроект and ТипЗадачи="".
// - ObjectModule.bsl ПриКопировании (326-333): ТипЗадачи copied, ОписаниеДляЛУВР/ИтоговыйКомментарий/
//   ИтоговыйКомментарийВнутренний cleared, Ответственный kept from the source, Срочная=false. The
//   form copy branch (ФормаДокументаОтвественный 9-43) additionally clears ТребуемаяДата,
//   Исполнитель, СсылкаНаИсточник, times, Номер, all lifecycle dates, ВремяДляКлиента,
//   ТребуемаяДатаКлиент, Описание, КраткоеОписание, ПредыдущийСтатус, ДатаОбращения,
//   ОписаниеДляРелиза and Срочная; the new-document branch (47-70) then confirms
//   Статус=ПостановкаЗадачи, Приоритет=Низкий, ТребуемаяДата=now+2 days,
//   ТребуемаяДатаКлиент=now+3 days, Автор=ТекущийСотрудник, Ответственный=ТекущийСотрудник,
//   ДатаСоздания/ДатаОбращения=now and ВремяФактАвтора=5. The factories below encode these
//   confirmed defaults per path and document the divergence.
// - ObjectModule.bsl ПередЗаписью (210-322): ВремяФактАвтора defaults to 5 when empty; posting mode
//   is forced for Сделано/Аннулирована, and an already posted document refuses any re-write
//   ("Нельзя перепроводить проведенный документ"). Type Аналитика/Разработка may not use a project
//   as Основание. Consultation+Звонок rows must not reuse a telephone call linked to another task
//   (239-256). A basis RFC in Закрыт/Аннулирован/Сделан refuses a non-Аннулирована write without
//   full rights (263-265); a basis RFC in ВПостановке/Отложен refuses writes outside
//   ПостановкаЗадачи/Аннулирована (303-313). An unapproved project blocks every status except
//   ПостановкаЗадачи (298-300). Client time may not be below the actual executor+responsible time
//   for Сделано/Закрыто without full rights and without НашаОшибка (278-282).
//   ПроверкаПревышениеБюджетаОснования (258-261) and ПроверкаОстаткаВремениПоПроекту (318-320)
//   are commented out in the dump and stay inactive here (parity notes).
// - ObjectModule.bsl ОбработкаПроверкиЗаполнения (336-469): required fields by status are
//   implemented exactly (initiator/executor/responsible/priority/type/requiredDate/planned times
//   outside ПостановкаЗадачи; client time unless НашаОшибка, actual executor time and billing date
//   for Сделано/Закрыто; actual responsible time for Проверена/УКлиента/ОдобреннаНаТесте/Сделано/
//   Закрыто; Причина for Аннулирована with every other check cleared; ОписаниеДляЛУВР and actual
//   author time plus client-time equality for Сделано; ОписаниеЗадачи for ВРаботе when responsible
//   differs from executor; Система outside Черновик/ПостановкаЗадачи/Аннулирована and База for
//   Разработка/Другое; admin work total equality for Администрирование; Клиент for
//   ПостановкаЗадачи; basis project statuses Закрыт/Расторгнут/Сдан and basis RFC statuses
//   Закрыт/Аннулирован/Отложен refused). The client-role Черновик exemption list is honoured:
//   client drafts may omit initiator/executor/responsible/priority/type/requiredDate/planned times.
// - ManagerModule.bsl ПриИзмененииСтатусаНаСервере (2-83) is the oracle for the status-change date
//   side effects: Закрыто sets ДатаРешения and billing date when empty; Сделано sets ДатаПриемки,
//   clears ДатаРешения, fills the billing date when empty; ОдобреннаНаТесте sets
//   ДатаОдобренияНаТесте and clears decision/acceptance/billing; УКлиента sets ДатаПередачиКлиенту
//   and clears decision/acceptance/test approval/billing; Тестирование sets ДатаИсполнения and
//   clears decision/acceptance/test approval/billing/client handover; ВРаботе sets
//   ДатаПередачиИсполнителю and clears execution/decision/acceptance/test approval/billing/client
//   handover; Аннулирована sets ДатаАннулирования; ПостановкаЗадачи clears execution/decision/
//   acceptance/test approval/billing/client handover/executor handover; every other status has no
//   date side effect. Any status other than Аннулирована clears Причина.
// - ObjectModule.bsl ПриЗаписи (53-69) ЗаписьЛога stores the current date, every document attribute
//   and the current user as editor, so this module appends exactly one immutable snapshot per write
//   atomically with the task row. ЗаписьВОплату (111-145) upserts the ЗадачиДляОплаты row for
//   Сделано/Закрыто (executor/responsible/author/update date/actual times/client time, and
//   curator time equal to client time when the responsible employee is a trainee) and clears it
//   otherwise; this module always derives that state instead of maintaining a second register.
//   ДобавитьИсториюСтатусов (71-109) writes the СтатусыЗадач register on a status change; the
//   revision history below is the durable equivalent and interval durations are a documented
//   deferral.
// - ПриЗаписи also recalculates executor workload and runs ВыполнитьКонтрольДанныхПрикрепленныхРабот
//   (683-714), which simply re-points attached Работы rows to the task client; deferred to M-026.
// - Deferred dump material (documented, not silently implemented): standard document Дата (modelled
//   as createdAt/updatedAt), automatic 1C numbering (the injected number allocator is the seam),
//   meeting/reminder/interview tabular sections and value-storage rich text, print/templates and
//   report artifacts, attachments/comments journals, release linkage (M-025), time-register and
//   work-register writes (M-026/Billing), unposting (ОбработкаУдаленияПроведения) as a separate
//   server operation, exchange-load bypass (M-006), enum membership validation beyond the
//   statuses/types/reasons mirrored here (M-014 owns the catalogue), and actor-to-employee
//   crosswalk defaults (the composition root supplies TaskActor.employeeId).
// - Contract refinement under the approved implementation policy: the documented
//   TASKMANAGEMENT_INVALID_INPUT/POLICY_VIOLATION codes are kept and NOT_FOUND, UNKNOWN_REFERENCE,
//   VERSION_CONFLICT, DUPLICATE_SOURCE, TRANSACTION_FAILED, VALIDATION_FAILED and
//   INVALID_TRANSITION were added so callers can act on each condition (as M-020/M-021 did).
// - Parity contradictions are exported as TASK_PARITY_NOTES and emitted once with the
//   BLOCK_PARITY_NOTES marker; active behaviour is preserved, never silently "fixed".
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

export type TaskManagementErrorCode =
  | "TASKMANAGEMENT_INVALID_INPUT"
  | "TASKMANAGEMENT_POLICY_VIOLATION"
  | "TASKMANAGEMENT_NOT_FOUND"
  | "TASKMANAGEMENT_UNKNOWN_REFERENCE"
  | "TASKMANAGEMENT_VERSION_CONFLICT"
  | "TASKMANAGEMENT_DUPLICATE_SOURCE"
  | "TASKMANAGEMENT_TRANSACTION_FAILED"
  | "TASKMANAGEMENT_VALIDATION_FAILED"
  | "TASKMANAGEMENT_INVALID_TRANSITION";

export interface TaskManagementErrorOptions {
  readonly field?: string;
  readonly cause?: unknown;
  readonly violations?: readonly TaskValidationViolation[];
  readonly billingDate?: UtcTimestamp | null;
}

export class TaskManagementError extends Error {
  readonly code: TaskManagementErrorCode;
  readonly field: string | undefined;
  override readonly cause: unknown;
  readonly violations: readonly TaskValidationViolation[] | undefined;

  constructor(
    code: TaskManagementErrorCode,
    message: string,
    options: TaskManagementErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field;
    this.cause = options.cause;
    this.violations = options.violations;
  }
}

export function isTaskManagementError(value: unknown): value is TaskManagementError {
  return value instanceof TaskManagementError;
}

function failInvalid(field: string, requirement: string): never {
  throw new TaskManagementError(
    "TASKMANAGEMENT_INVALID_INPUT",
    `${field} ${requirement}`,
    { field },
  );
}

function failPolicy(message: string, field = "permission", reason = "policy"): never {
  throw new TaskManagementError(
    "TASKMANAGEMENT_POLICY_VIOLATION",
    message,
    { field, cause: reason },
  );
}

function failNotFound(entity: string, field = "id"): never {
  throw new TaskManagementError(
    "TASKMANAGEMENT_NOT_FOUND",
    `${entity} was not found.`,
    { field },
  );
}

function failUnknownReference(field: string, entity: string): never {
  throw new TaskManagementError(
    "TASKMANAGEMENT_UNKNOWN_REFERENCE",
    `${field} must reference an existing ${entity}.`,
    { field },
  );
}

function failVersionConflict(entity: string, expected: bigint, actual: bigint): never {
  throw new TaskManagementError(
    "TASKMANAGEMENT_VERSION_CONFLICT",
    `${entity} was modified concurrently; reload and retry with the current version.`,
    { field: "expectedVersion", cause: { expected, actual } },
  );
}

function failDuplicateSource(): never {
  throw new TaskManagementError(
    "TASKMANAGEMENT_DUPLICATE_SOURCE",
    "sourceNumber must be unique within the tenant.",
    { field: "sourceNumber" },
  );
}

function failValidation(violations: readonly TaskValidationViolation[]): never {
  const first = violations[0];
  throw new TaskManagementError(
    "TASKMANAGEMENT_VALIDATION_FAILED",
    "The task does not satisfy the Document.Задача validation rules.",
    {
      field: first === undefined ? "status" : first.field,
      cause: first === undefined ? "VALIDATION" : first.code,
      violations: Object.freeze([...violations]),
    },
  );
}

function failInvalidTransition(reason: string): never {
  throw new TaskManagementError(
    "TASKMANAGEMENT_INVALID_TRANSITION",
    "The requested task status transition is not allowed.",
    { field: "status", cause: reason },
  );
}

// ---------------------------------------------------------------------------
// Canonical M-003 authority vocabulary (structurally mirrored)
// ---------------------------------------------------------------------------

/**
 * Exact canonical M-003 identity permission vocabulary. An unknown or ad-hoc
 * value (for example task:close) fails closed: this module never invents a task
 * permission. Mirrored instead of imported because M-003 pulls Node-only
 * credential code into the module graph.
 */
export const TASK_PERMISSIONS = Object.freeze([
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

export type TaskPermission = (typeof TASK_PERMISSIONS)[number];

const PERMISSION_SET: ReadonlySet<string> = new Set(TASK_PERMISSIONS);

/** Canonical M-003 role grants, mirrored so no role acquires extra authority. */
const ROLE_PERMISSIONS: Readonly<Record<string, readonly TaskPermission[]>> =
  Object.freeze({
    administrator: TASK_PERMISSIONS,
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

export const TASK_PROJECT_SCOPES = Object.freeze([
  "member",
  "manager",
  "responsible",
  "executor",
  "initiator",
  "curator",
] as const);

export type TaskProjectScope = (typeof TASK_PROJECT_SCOPES)[number];

const PROJECT_SCOPE_SET: ReadonlySet<string> = new Set(TASK_PROJECT_SCOPES);

export interface TaskScopeAssignment {
  readonly projectId: string;
  readonly scopes: readonly TaskProjectScope[];
}

export interface TaskActor {
  readonly id: string;
  readonly kind: "internal" | "client";
  /** Internal users carry the tenant id; client users carry their counterparty id. */
  readonly employerId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  /** Composition-root crosswalk to Catalog.Сотрудники; defaults to the actor id. */
  readonly employeeId?: string | null;
  readonly projectAssignments?: readonly TaskScopeAssignment[];
}

// ---------------------------------------------------------------------------
// Canonical Enum.СтатусыЗадач (task lifecycle, exactly twelve values)
// ---------------------------------------------------------------------------

const TASK_STATUS_SOURCE = [
  ["Черновик", "Черновик", "d5898e25-ea2f-44e4-aa31-a98ec6347273"],
  ["ПостановкаЗадачи", "Постановка задачи", "c9a75f88-f5bd-4047-976f-28dc7d230609"],
  [
    "ТребуютсяУточнения",
    "Требуются уточнения",
    "dac1fcfd-0f75-43f4-a767-f61e9a29c4be",
  ],
  ["ВРаботе", "В работе", "d169ed83-d2b6-4ef5-a554-0c519aafd752"],
  ["Тестирование", "Тестирование", "2d54ee48-e7f3-40b0-bb01-f46e52476fd2"],
  ["Выполняется", "Выполняется", "c3460f26-5661-4dfd-b21c-cfabde36434d"],
  ["Проверена", "Проверена", "1510c577-0d60-450e-8db8-a06664c3f246"],
  ["УКлиента", "У клиента", "68f5e986-5320-4957-b88b-d4398fa4dbba"],
  ["ОдобреннаНаТесте", "Одобрена на тесте", "d276228d-c8c5-450b-8e19-e54fc7d4ba7b"],
  ["Сделано", "Сделано", "cad5212b-0265-49c8-8c20-55358f6b3f90"],
  ["Закрыто", "Закрыто", "92cd3b26-562a-48fe-b1bf-71d0a7cbae71"],
  ["Аннулирована", "Аннулирована", "cdf317fa-2f5d-4719-a4e5-f9669b9bdbf3"],
] as const;

export type TaskStatus = (typeof TASK_STATUS_SOURCE)[number][0];

export interface TaskStatusDefinition {
  readonly name: TaskStatus;
  readonly label: string;
  readonly sourceUuid: string;
  /** 1-based declaration order in Enum.СтатусыЗадач. */
  readonly ordinal: number;
}

/** Ordered, frozen canonical task statuses (test-cross-checked against M-014). */
export const TASK_STATUSES: readonly TaskStatusDefinition[] = Object.freeze(
  TASK_STATUS_SOURCE.map(([name, label, sourceUuid], index) =>
    Object.freeze({ name, label, sourceUuid, ordinal: index + 1 }),
  ),
);

export const TASK_STATUS_NAMES: readonly TaskStatus[] = Object.freeze(
  TASK_STATUS_SOURCE.map(([name]) => name),
);

const TASK_STATUS_SET: ReadonlySet<string> = new Set(TASK_STATUS_NAMES);

export const TASK_STATUS_DRAFT: TaskStatus = "Черновик";
export const TASK_STATUS_PLACEMENT: TaskStatus = "ПостановкаЗадачи";
export const TASK_STATUS_NEEDS_CLARIFICATION: TaskStatus = "ТребуютсяУточнения";
export const TASK_STATUS_IN_WORK: TaskStatus = "ВРаботе";
export const TASK_STATUS_TESTING: TaskStatus = "Тестирование";
export const TASK_STATUS_IN_PROGRESS: TaskStatus = "Выполняется";
export const TASK_STATUS_VERIFIED: TaskStatus = "Проверена";
export const TASK_STATUS_AT_CLIENT: TaskStatus = "УКлиента";
export const TASK_STATUS_TEST_APPROVED: TaskStatus = "ОдобреннаНаТесте";
export const TASK_STATUS_DONE: TaskStatus = "Сделано";
export const TASK_STATUS_CLOSED: TaskStatus = "Закрыто";
export const TASK_STATUS_CANCELLED: TaskStatus = "Аннулирована";

/**
 * Документ.Задача is posted for Сделано and Аннулирована (ПередЗаписью 210-218);
 * a posted document refuses any further write (ПередЗаписью 232-234 and the form's
 * read-only mode). Unposting is a separate deferred operation.
 */
export const TASK_POSTED_STATUSES: readonly TaskStatus[] = Object.freeze([
  TASK_STATUS_DONE,
  TASK_STATUS_CANCELLED,
]);

/** Statuses without the "placement" exemption of the financial-approval gate. */
export const TASK_PLACEMENT_STATUS: TaskStatus = TASK_STATUS_PLACEMENT;

export const TASK_STATUSES_WITHOUT_DESCRIPTION: readonly TaskStatus[] = Object.freeze([
  TASK_STATUS_DRAFT,
  TASK_STATUS_PLACEMENT,
  TASK_STATUS_CANCELLED,
]);

/** Statuses where the dump requires the actual responsible time. */
export const TASK_STATUSES_REQUIRING_RESPONSIBLE_ACTUAL: readonly TaskStatus[] =
  Object.freeze([
    TASK_STATUS_VERIFIED,
    TASK_STATUS_AT_CLIENT,
    TASK_STATUS_TEST_APPROVED,
    TASK_STATUS_DONE,
    TASK_STATUS_CLOSED,
  ]);

/** Statuses where the dump requires the client time (unless НашаОшибка). */
export const TASK_STATUSES_REQUIRING_CLIENT_TIME: readonly TaskStatus[] =
  Object.freeze([TASK_STATUS_DONE, TASK_STATUS_CLOSED]);

export function isTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === "string" && TASK_STATUS_SET.has(value);
}

export function requireTaskStatus(value: unknown, field = "status"): TaskStatus {
  if (!isTaskStatus(value)) {
    failInvalid(
      field,
      `must be one of the twelve canonical Enum.СтатусыЗадач values: ${TASK_STATUS_NAMES.join(", ")}.`,
    );
  }
  return value;
}

// ---------------------------------------------------------------------------
// Canonical Enum.ПриоритетыЗадач / ТипыЗадач / ТипыКонсультаций / Причины
// ---------------------------------------------------------------------------

const TASK_PRIORITY_SOURCE = [
  ["Высокий", "Высокий", "72631e14-ed36-43f1-9298-34d292c20f2b"],
  ["Нормальный", "Нормальный", "ee173931-2d86-4b10-974f-9bf9812d3f67"],
  ["Низкий", "Низкий", "a860fbd1-b961-4029-9711-ec27d8b0eb2f"],
  ["Отложено", "Отложено", "6b71c84e-b02a-4eaa-b7bc-dfb0d4978ab1"],
] as const;

export type TaskPriority = (typeof TASK_PRIORITY_SOURCE)[number][0];

export interface TaskPriorityDefinition {
  readonly name: TaskPriority;
  readonly label: string;
  readonly sourceUuid: string;
  readonly ordinal: number;
}

export const TASK_PRIORITIES: readonly TaskPriorityDefinition[] = Object.freeze(
  TASK_PRIORITY_SOURCE.map(([name, label, sourceUuid], index) =>
    Object.freeze({ name, label, sourceUuid, ordinal: index + 1 }),
  ),
);

export const TASK_PRIORITY_NAMES: readonly TaskPriority[] = Object.freeze(
  TASK_PRIORITY_SOURCE.map(([name]) => name),
);

const TASK_PRIORITY_SET: ReadonlySet<string> = new Set(TASK_PRIORITY_NAMES);

export const TASK_PRIORITY_HIGH: TaskPriority = "Высокий";
export const TASK_PRIORITY_NORMAL: TaskPriority = "Нормальный";
export const TASK_PRIORITY_LOW: TaskPriority = "Низкий";
export const TASK_PRIORITY_POSTPONED: TaskPriority = "Отложено";

export function isTaskPriority(value: unknown): value is TaskPriority {
  return typeof value === "string" && TASK_PRIORITY_SET.has(value);
}

export function requireTaskPriority(
  value: unknown,
  field = "priority",
): TaskPriority {
  if (!isTaskPriority(value)) {
    failInvalid(
      field,
      `must be one of the canonical Enum.ПриоритетыЗадач values: ${TASK_PRIORITY_NAMES.join(", ")}.`,
    );
  }
  return value;
}

/** Enum.ТипыЗадач (Document.Задача.ТипЗадачи), declaration order. */
export const TASK_TYPES = Object.freeze([
  "Разработка",
  "Баг",
  "Администрирование",
  "Консультация",
  "Аналитика",
  "СистемноеАдминистрирование",
  "Встреча",
  "Интервью",
  "Другое",
] as const);

export type TaskType = (typeof TASK_TYPES)[number];

/** Enum.ТипыКонсультаций (Document.Задача.ТипКонсультации). */
export const TASK_CONSULTATION_TYPES = Object.freeze([
  "Звонок",
  "Письмо",
  "Мессенджер",
] as const);

export type TaskConsultationType = (typeof TASK_CONSULTATION_TYPES)[number];

/** Enum.ПричиныАннулированияЗадачи (Document.Задача.Причина). */
export const TASK_CANCELLATION_REASONS = Object.freeze([
  "ОшибкаПроекта",
  "ОтказКлиента",
  "Дубль",
  "ТехническиНевозможно",
  "МоральноУстарела",
  "НайденаАльтернатива",
] as const);

export type TaskCancellationReason = (typeof TASK_CANCELLATION_REASONS)[number];

const TASK_TYPE_SET: ReadonlySet<string> = new Set(TASK_TYPES);
const TASK_CONSULTATION_TYPE_SET: ReadonlySet<string> = new Set(
  TASK_CONSULTATION_TYPES,
);
const TASK_CANCELLATION_REASON_SET: ReadonlySet<string> = new Set(
  TASK_CANCELLATION_REASONS,
);

export function isTaskType(value: unknown): value is TaskType {
  return typeof value === "string" && TASK_TYPE_SET.has(value);
}

export function isTaskConsultationType(
  value: unknown,
): value is TaskConsultationType {
  return typeof value === "string" && TASK_CONSULTATION_TYPE_SET.has(value);
}

export function isTaskCancellationReason(
  value: unknown,
): value is TaskCancellationReason {
  return typeof value === "string" && TASK_CANCELLATION_REASON_SET.has(value);
}

// ---------------------------------------------------------------------------
// Dump-derived aggregate
// ---------------------------------------------------------------------------

/** Document.Задача.Работы row (administration work total evidence). */
export interface TaskWorkLine {
  /** Работа -> Catalog.ТипыРаботАдминистрирования. */
  readonly workTypeId: string;
  /** Количество (decimal 10,0). */
  readonly quantity: bigint;
  /** Время in whole minutes (decimal 10,0). */
  readonly minutes: bigint;
}

/** Document.Задача.ТелефонныеЗвонки row (unique call-link evidence). */
export interface TaskCallLink {
  /** ТелефонныйЗвонок -> Document.ТелефонныйЗвонок. */
  readonly callId: string;
  readonly clientEmployeeId: string | null;
  readonly startedAt: UtcTimestamp | null;
  readonly endedAt: UtcTimestamp | null;
  /** Продолжительность in whole minutes (decimal 12,0). */
  readonly durationMinutes: bigint;
}

export interface TaskContent {
  readonly clientId: string;
  readonly rfcId: string | null;
  readonly projectId: string | null;
  readonly systemId: string | null;
  readonly databaseId: string | null;
  /** КраткоеОписание (100). */
  readonly name: string;
  /** Описание. */
  readonly description: string;
  /** ОписаниеЗадачи (executor-facing description). */
  readonly descriptionForTask: string | null;
  /** ИтоговыйКомментарий (client-facing final comment). */
  readonly finalComment: string | null;
  /** ИтоговыйКомментарийВнутренний (internal final comment). */
  readonly internalFinalComment: string | null;
  /** ОписаниеДляЛУВР. */
  readonly descriptionForLuvr: string | null;
  /** ОписаниеДляРелиза. */
  readonly descriptionForRelease: string | null;
  readonly type: TaskType | null;
  readonly consultationType: TaskConsultationType | null;
  readonly priority: TaskPriority | null;
  readonly authorId: string | null;
  readonly responsibleEmployeeId: string | null;
  readonly executorEmployeeId: string | null;
  readonly initiatorId: string | null;
  readonly plannedResponsibleMinutes: bigint;
  readonly plannedExecutorMinutes: bigint;
  readonly actualAuthorMinutes: bigint;
  readonly actualExecutorMinutes: bigint;
  readonly actualResponsibleMinutes: bigint;
  readonly clientTimeMinutes: bigint;
  readonly onProduction: boolean;
  readonly onTest: boolean;
  /** НашаОшибка: the authorized exception path of the Done time rules. */
  readonly ourMistake: boolean;
  readonly urgent: boolean;
  readonly clientApproved: boolean;
  readonly workAfterUpdate: boolean;
  readonly useForSite: boolean;
  readonly billingDate: UtcTimestamp | null;
  readonly requiredDate: UtcTimestamp | null;
  readonly requiredClientDate: UtcTimestamp | null;
  readonly initialRequiredDate: UtcTimestamp | null;
  readonly appealDate: UtcTimestamp | null;
  readonly cancellationReason: TaskCancellationReason | null;
  readonly callLinks: readonly TaskCallLink[];
  readonly workLines: readonly TaskWorkLine[];
  /** СсылкаНаИсточник (migration input, 200). */
  readonly sourceUrl: string | null;
  /** Document.Задача number (String, 11) used as the idempotent source key. */
  readonly sourceNumber: string | null;
  readonly sourceUuid: string | null;
}

/** The dump's lifecycle dates; every date is an exact UTC timestamp. */
export interface TaskLifecycleDates {
  /** Status-change timestamp (the СтатусыЗадач register period equivalent). */
  readonly statusDate: UtcTimestamp;
  /** ДатаПередачиИсполнителю (actual start). */
  readonly executorHandoverDate: UtcTimestamp | null;
  /** ДатаИсполнения (actual end of the executor's work). */
  readonly executionDate: UtcTimestamp | null;
  /** ДатаПриемки. */
  readonly acceptanceDate: UtcTimestamp | null;
  /** ДатаОдобренияНаТесте. */
  readonly testApprovalDate: UtcTimestamp | null;
  /** ДатаПередачиКлиенту. */
  readonly clientHandoverDate: UtcTimestamp | null;
  /** ДатаРешения. */
  readonly decisionDate: UtcTimestamp | null;
  /** ДатаАннулирования. */
  readonly cancelDate: UtcTimestamp | null;
}

export interface Task extends TaskContent, TaskLifecycleDates {
  readonly id: string;
  readonly tenantId: string;
  readonly version: bigint;
  readonly status: TaskStatus;
  readonly previousStatus: TaskStatus | null;
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly deletedBy: string | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

/** Every mutable dump-derived field; lifecycle fields live on Task. */
type TaskContentFields = TaskContent;

type TaskPatch = {
  -readonly [TKey in keyof TaskContentFields]?: TaskContentFields[TKey];
};

export interface TaskView {
  readonly id: string;
  readonly clientId: string;
  readonly rfcId: string | null;
  readonly projectId: string | null;
  readonly systemId: string | null;
  readonly name: string;
  readonly description: string;
  readonly status: TaskStatus;
  readonly statusDate: UtcTimestamp;
  readonly priority: TaskPriority | null;
  readonly type: TaskType | null;
  readonly consultationType: TaskConsultationType | null;
  readonly requiredDate: UtcTimestamp | null;
  readonly requiredClientDate: UtcTimestamp | null;
  readonly clientTimeMinutes: string;
  readonly finalComment: string | null;
  readonly acceptanceDate: UtcTimestamp | null;
  readonly executionDate: UtcTimestamp | null;
  readonly clientHandoverDate: UtcTimestamp | null;
  readonly cancelDate: UtcTimestamp | null;
  readonly version: bigint;
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
  /** Internal-only fields are absent for client actors and named in redactedFields. */
  readonly previousStatus?: TaskStatus | null;
  readonly databaseId?: string | null;
  readonly descriptionForTask?: string | null;
  readonly internalFinalComment?: string | null;
  readonly descriptionForLuvr?: string | null;
  readonly descriptionForRelease?: string | null;
  readonly authorId?: string | null;
  readonly responsibleEmployeeId?: string | null;
  readonly executorEmployeeId?: string | null;
  readonly initiatorId?: string | null;
  readonly plannedResponsibleMinutes?: string;
  readonly plannedExecutorMinutes?: string;
  readonly actualAuthorMinutes?: string;
  readonly actualExecutorMinutes?: string;
  readonly actualResponsibleMinutes?: string;
  readonly onProduction?: boolean;
  readonly onTest?: boolean;
  readonly ourMistake?: boolean;
  readonly urgent?: boolean;
  readonly clientApproved?: boolean;
  readonly workAfterUpdate?: boolean;
  readonly useForSite?: boolean;
  readonly billingDate?: UtcTimestamp | null;
  readonly initialRequiredDate?: UtcTimestamp | null;
  readonly appealDate?: UtcTimestamp | null;
  readonly cancellationReason?: TaskCancellationReason | null;
  readonly callLinks?: readonly TaskCallLinkView[];
  readonly workLines?: readonly TaskWorkLineView[];
  readonly sourceUrl?: string | null;
  readonly sourceNumber?: string | null;
  readonly sourceUuid?: string | null;
  readonly executorHandoverDate?: UtcTimestamp | null;
  readonly testApprovalDate?: UtcTimestamp | null;
  readonly decisionDate?: UtcTimestamp | null;
  readonly paymentEligibility?: TaskPaymentEligibility;
  readonly redactedFields: readonly string[];
}

export interface TaskWorkLineView {
  readonly workTypeId: string;
  readonly quantity: string;
  readonly minutes: string;
}

export interface TaskCallLinkView {
  readonly callId: string;
  readonly clientEmployeeId: string | null;
  readonly startedAt: UtcTimestamp | null;
  readonly endedAt: UtcTimestamp | null;
  readonly durationMinutes: string;
}

// ---------------------------------------------------------------------------
// Derived payment eligibility (ЗадачиДляОплаты)
// ---------------------------------------------------------------------------

export type TaskPaymentReason =
  | "ELIGIBLE_DONE"
  | "ELIGIBLE_CLOSED"
  | "NOT_PAYABLE_STATUS"
  | "SOFT_DELETED";

/**
 * ЗадачиДляОплаты row derived from the task: the register is written for
 * Сделано/Закрыто and cleared otherwise (ObjectModule.bsl 111-145). Curator
 * minutes equal the client time when the responsible employee is a trainee.
 */
export interface TaskPaymentEligibility {
  readonly eligible: boolean;
  readonly reason: TaskPaymentReason;
  readonly clientMinutes: string;
  readonly authorActualMinutes: string;
  readonly executorActualMinutes: string;
  readonly responsibleActualMinutes: string;
  readonly curatorActualMinutes: string;
  readonly updatedAt: UtcTimestamp;
}

// ---------------------------------------------------------------------------
// History and domain events
// ---------------------------------------------------------------------------

export type TaskWriteOperation =
  | "create-from-rfc"
  | "create-from-project"
  | "create-copy"
  | "create-api"
  | "update"
  | "status"
  | "soft-delete";

export type TaskHistorySnapshot = Omit<
  TaskContent,
  | "plannedResponsibleMinutes"
  | "plannedExecutorMinutes"
  | "actualAuthorMinutes"
  | "actualExecutorMinutes"
  | "actualResponsibleMinutes"
  | "clientTimeMinutes"
  | "callLinks"
  | "workLines"
> & {
  readonly plannedResponsibleMinutes: string;
  readonly plannedExecutorMinutes: string;
  readonly actualAuthorMinutes: string;
  readonly actualExecutorMinutes: string;
  readonly actualResponsibleMinutes: string;
  readonly clientTimeMinutes: string;
  readonly callLinks: readonly TaskCallLinkView[];
  readonly workLines: readonly TaskWorkLineView[];
  readonly status: TaskStatus;
  readonly previousStatus: TaskStatus | null;
} & TaskLifecycleDates;

export interface TaskHistoryEntry {
  readonly id: string;
  readonly tenantId: string;
  readonly taskId: string;
  /** 1-based, monotonically increasing revision per task. */
  readonly revision: number;
  /** Task version after the write. */
  readonly version: bigint;
  readonly operation: TaskWriteOperation;
  readonly beforeStatus: TaskStatus | null;
  readonly afterStatus: TaskStatus;
  readonly actorId: string;
  readonly occurredAt: UtcTimestamp;
  readonly snapshot: TaskHistorySnapshot;
  readonly paymentEligibility: TaskPaymentEligibility;
}

export type TaskDomainEventType =
  | "task.created"
  | "task.updated"
  | "task.status-changed"
  | "task.soft-deleted";

/** Outbox-style event written in the same transaction as the task row. */
export interface TaskDomainEvent {
  readonly id: string;
  readonly tenantId: string;
  readonly taskId: string;
  readonly type: TaskDomainEventType;
  readonly version: bigint;
  readonly status: TaskStatus;
  readonly actorId: string;
  readonly occurredAt: UtcTimestamp;
}

// ---------------------------------------------------------------------------
// Validation policy
// ---------------------------------------------------------------------------

export type TaskValidationCode =
  | "REQUIRED_FIELD"
  | "CLIENT_TIME_REQUIRED"
  | "CLIENT_TIME_NOT_QUARTER_HOUR"
  | "CLIENT_TIME_BELOW_ACTUAL"
  | "CLIENT_TIME_MISMATCH"
  | "ADMIN_WORK_TOTAL_MISMATCH"
  | "DUPLICATE_CALL_LINK"
  | "BASIS_RFC_STATUS"
  | "BASIS_PROJECT_STATUS"
  | "BASIS_DOCUMENT_TYPE"
  | "PROJECT_FINANCIAL_APPROVAL";

export interface TaskValidationViolation {
  readonly code: TaskValidationCode;
  readonly field: string;
  /** Fixed, payload-free description. */
  readonly message: string;
}

export interface TaskCallLinkConflict {
  readonly callId: string;
  readonly taskId: string;
}

export interface TaskValidationEvidence {
  /** Financial-approval state of the linked project (or basis project). */
  readonly projectFinancialApproved: boolean | null;
  /** Status of the linked basis RFC (Enum.СтатусыИнцидана), if any. */
  readonly rfcStatus: string | null;
  /** Status of the linked project (Enum.СтатусыПроекта), if any. */
  readonly projectStatus: string | null;
  readonly callLinkConflicts: readonly TaskCallLinkConflict[];
}

export interface TaskValidationRequest {
  readonly content: TaskContent;
  readonly status: TaskStatus;
  readonly actorKind: "internal" | "client";
  readonly actorFullRights: boolean;
  readonly evidence: TaskValidationEvidence;
}

export interface TaskValidationResult {
  readonly ok: boolean;
  readonly violations: readonly TaskValidationViolation[];
}

export interface TaskValidationPolicy {
  readonly validate: (request: TaskValidationRequest) => TaskValidationResult;
  /** validate() plus a typed TASKMANAGEMENT_VALIDATION_FAILED error. */
  readonly assert: (request: TaskValidationRequest) => TaskValidationResult;
}

// ---------------------------------------------------------------------------
// Status policy
// ---------------------------------------------------------------------------

export type TaskTransitionCode =
  | "STATUS_UNCHANGED"
  | "STATUS_CHANGE"
  | "POSTED_LOCKED"
  | "TASK_DELETED";

export interface TaskTransitionDecision {
  readonly allowed: boolean;
  readonly code: TaskTransitionCode;
  readonly currentStatus: TaskStatus;
  readonly requestedStatus: TaskStatus;
  /** Status that would be persisted. */
  readonly targetStatus: TaskStatus;
  readonly statusDateChanges: boolean;
  /** Complete lifecycle-date set after the transition (never a partial patch). */
  readonly dates: TaskLifecycleDates;
  /** БилинговаяДата after the transition (the manager module clears/sets it). */
  readonly billingDate: UtcTimestamp | null;
  readonly clearCancellationReason: boolean;
  readonly reasons: readonly string[];
}

export interface TaskStatusPolicy {
  readonly evaluate: (
    current: Task,
    requestedStatus: TaskStatus,
    now: UtcTimestamp,
  ) => TaskTransitionDecision;
  /** evaluate() plus the matching typed error for a denied transition. */
  readonly assert: (
    current: Task,
    requestedStatus: TaskStatus,
    now: UtcTimestamp,
  ) => TaskTransitionDecision;
  /** assert() plus the BLOCK_APPLY_TRANSITION marker used by the service. */
  readonly apply: (
    current: Task,
    requestedStatus: TaskStatus,
    now: UtcTimestamp,
  ) => TaskTransitionDecision;
}

// ---------------------------------------------------------------------------
// Parity notes (active contradictions preserved, never silently fixed)
// ---------------------------------------------------------------------------

export interface TaskParityNote {
  readonly id: string;
  readonly summary: string;
  readonly bslEvidence: string;
  readonly activeBehaviour: string;
  readonly contradiction: string;
}

export const TASK_PARITY_NOTES: readonly TaskParityNote[] = Object.freeze([
  Object.freeze({
    id: "commented-out-budget-check",
    summary: "The basis budget-overrun check is commented out.",
    bslEvidence: "Documents/Задача/Ext/ObjectModule.bsl:258-261,471-514",
    activeBehaviour:
      "No budget-overrun refusal runs on any task write; only the active fill, time and basis rules apply.",
    contradiction:
      "Enabling ПроверкаПревышениеБюджетаОснования would change confirmed behaviour; it needs a separate approved change.",
  }),
  Object.freeze({
    id: "commented-out-project-remainder-check",
    summary: "The project remaining-time check is commented out.",
    bslEvidence: "Documents/Задача/Ext/ObjectModule.bsl:318-320,558-681",
    activeBehaviour:
      "The current task's client time is not compared with the project/RFC remaining budget.",
    contradiction:
      "The procedure exists and is complete but is never called; the module keeps it inactive.",
  }),
  Object.freeze({
    id: "status-dictionary-name",
    summary: "The dump has two similarly named task dictionaries.",
    bslEvidence:
      "Documents/Задача.xml attribute Статус; Enums/СтатусыЗадач.xml; Enums/СтатусыЗадания.xml",
    activeBehaviour:
      "The task lifecycle uses the twelve Enum.СтатусыЗадач values; Enum.СтатусыЗадания stays a separate six-value dictionary.",
    contradiction:
      "M-022 wording says 'twelve task statuses from СтатусыЗадания', but that enum has six values and the document references СтатусыЗадач; the twelve-value oracle is followed.",
  }),
  Object.freeze({
    id: "form-versus-object-defaults",
    summary: "The object module and the new-document form set different defaults.",
    bslEvidence:
      "Documents/Задача/Ext/ObjectModule.bsl:2-51; Forms/ФормаДокументаОтвественный/Ext/Form/Module.bsl:47-70",
    activeBehaviour:
      "From-RFC keeps the object-module defaults (current date, high priority, system team); every other creation path uses the form's new-document defaults (placement status, low priority, required dates at now+2/now+3 days, current author/responsible).",
    contradiction:
      "The form branch also runs for basis-created documents, so the effective 1C result depends on session parameters; the split is documented instead of silently unifying the paths.",
  }),
  Object.freeze({
    id: "initiator-type-mismatch",
    summary: "Инициатор metadata and the from-RFC BSL default disagree.",
    bslEvidence:
      "Documents/Задача.xml attribute Инициатор (СотрудникиКлиента); ObjectModule.bsl:21",
    activeBehaviour:
      "From-RFC defaults Инициатор to the current employee (or the system initiator when the system team supplies one); the actor-to-employee crosswalk is supplied by the composition root.",
    contradiction:
      "The stored type is a client employee, while the active assignment is an internal session employee; the value stays opaque, as M-020/M-021 did for their author links.",
  }),
  Object.freeze({
    id: "posted-document-lock",
    summary: "Posted tasks are read-only without an unpost API.",
    bslEvidence:
      "Documents/Задача/Ext/ObjectModule.bsl:210-234,169-207; Forms/ФормаДокументаОтвественный/Ext/Form/Module.bsl:1578-1593",
    activeBehaviour:
      "Сделано and Аннулирована post the document and lock every later write; unposting exists only as ОбработкаУдаленияПроведения (which resets the status to ОдобреннаНаТесте and refuses when billing documents are attached).",
    contradiction:
      "No server unpost command exists in the dump; the module exposes the lock but defers unposting and its billing-document guard.",
  }),
  Object.freeze({
    id: "no-status-transition-matrix",
    summary: "The dump has no task status-transition matrix.",
    bslEvidence:
      "Documents/Задача/Ext/ObjectModule.bsl:210-322; Documents/Задача/Ext/ManagerModule.bsl:2-83",
    activeBehaviour:
      "Any non-posted status may move to any canonical status when the fill, time and basis rules pass; the manager module only applies date side effects.",
    contradiction:
      "The form pickers restrict some transitions in the UI but the server has no matrix; inventing one would change active behaviour.",
  }),
  Object.freeze({
    id: "client-draft-fill-exemptions",
    summary: "Client drafts are exempt from several fill checks.",
    bslEvidence: "Documents/Задача/Ext/ObjectModule.bsl:412-445",
    activeBehaviour:
      "A client actor in Черновик may omit initiator, executor, responsible, priority, type, required date and planned times, and must still provide the client and system.",
    contradiction:
      "The exemption is role-based rather than status-only; it is modelled from the actor kind and the draft status and is not a silent security bypass.",
  }),
  Object.freeze({
    id: "responsible-programmer-hierarchy-deferred",
    summary: "The 'programmer cannot be responsible' form rule is deferred.",
    bslEvidence:
      "Forms/ФормаДокументаОтвественный/Ext/Form/Module.bsl:1622-1624",
    activeBehaviour:
      "The responsible employee is resolved and checked for existence, and the trainee flag drives the derived curator minutes.",
    contradiction:
      "The rule needs the Catalog.Сотрудники hierarchy (the Программисты folder), which is not part of this module's injected ports; enforcing it without the hierarchy would invent data.",
  }),
  Object.freeze({
    id: "client-replacement-refused",
    summary: "The form silently replaces a mismatching client from the basis.",
    bslEvidence:
      "Forms/ФормаДокументаОтвественный/Ext/Form/Module.bsl:1635-1646",
    activeBehaviour:
      "A task client that disagrees with the linked RFC/project client is refused with TASKMANAGEMENT_INVALID_INPUT instead of being silently reassigned.",
    contradiction:
      "Silent reassignment hides a row-authorization change; the API surfaces the mismatch while every confirmed validation rule still applies.",
  }),
  Object.freeze({
    id: "cost-storage-and-printing-deferred",
    summary: "Document printing, meetings and rich-text storage are out of scope.",
    bslEvidence:
      "Documents/Задача.xml (meeting/reminder/value-storage attributes, Templates)",
    activeBehaviour:
      "Only the task lifecycle, time, billing, validation, history and payment-eligibility fields are modelled; meeting/reminder tables and rich-text value storage are not aggregated.",
    contradiction:
      "The dump stores additional presentation data that no business rule in this module reads; deferring it keeps the aggregate faithful to the implemented rules.",
  }),
]);

// ---------------------------------------------------------------------------
// Command inputs
// ---------------------------------------------------------------------------

interface TaskContentInput {
  readonly name: string;
  readonly description?: string;
  readonly type?: TaskType | null;
  readonly consultationType?: TaskConsultationType | null;
  readonly priority?: TaskPriority | null;
  readonly databaseId?: string | null;
  readonly systemId?: string | null;
  readonly descriptionForTask?: string | null;
  readonly finalComment?: string | null;
  readonly internalFinalComment?: string | null;
  readonly descriptionForLuvr?: string | null;
  readonly descriptionForRelease?: string | null;
  readonly authorId?: string | null;
  readonly responsibleEmployeeId?: string | null;
  readonly executorEmployeeId?: string | null;
  readonly initiatorId?: string | null;
  readonly plannedResponsibleMinutes?: bigint | string;
  readonly plannedExecutorMinutes?: bigint | string;
  readonly actualAuthorMinutes?: bigint | string;
  readonly actualExecutorMinutes?: bigint | string;
  readonly actualResponsibleMinutes?: bigint | string;
  readonly clientTimeMinutes?: bigint | string;
  readonly onProduction?: boolean;
  readonly onTest?: boolean;
  readonly ourMistake?: boolean;
  readonly urgent?: boolean;
  readonly clientApproved?: boolean;
  readonly workAfterUpdate?: boolean;
  readonly useForSite?: boolean;
  readonly billingDate?: UtcTimestamp | null;
  readonly requiredDate?: UtcTimestamp | null;
  readonly requiredClientDate?: UtcTimestamp | null;
  readonly initialRequiredDate?: UtcTimestamp | null;
  readonly appealDate?: UtcTimestamp | null;
  readonly cancellationReason?: TaskCancellationReason | null;
  readonly callLinks?: readonly TaskCallLinkInput[];
  readonly workLines?: readonly TaskWorkLineInput[];
  readonly sourceUrl?: string | null;
  readonly sourceNumber?: string | null;
  readonly sourceUuid?: string | null;
}

export interface TaskWorkLineInput {
  readonly workTypeId: string;
  readonly quantity: bigint | string;
  readonly minutes: bigint | string;
}

export interface TaskCallLinkInput {
  readonly callId: string;
  readonly clientEmployeeId?: string | null;
  readonly startedAt?: UtcTimestamp | null;
  readonly endedAt?: UtcTimestamp | null;
  readonly durationMinutes?: bigint | string;
}

export interface CreateTaskFromRfcInput extends TaskContentInput {
  readonly rfcId: string;
  readonly status?: TaskStatus;
}

export interface CreateTaskFromProjectInput extends TaskContentInput {
  readonly projectId: string;
  readonly status?: TaskStatus;
}

export interface CopyTaskInput {
  readonly sourceTaskId: string;
  readonly name: string;
  readonly description?: string;
  readonly requiredDate?: UtcTimestamp | null;
  readonly priority?: TaskPriority | null;
  readonly systemId?: string | null;
}

export interface CreateTaskInput extends TaskContentInput {
  readonly clientId: string;
  readonly rfcId?: string | null;
  readonly projectId?: string | null;
  readonly status?: TaskStatus;
}

export interface UpdateTaskInput {
  readonly taskId: string;
  readonly expectedVersion: bigint;
  readonly clientId?: string;
  readonly rfcId?: string | null;
  readonly projectId?: string | null;
  readonly systemId?: string | null;
  readonly databaseId?: string | null;
  readonly name?: string;
  readonly description?: string;
  readonly descriptionForTask?: string | null;
  readonly finalComment?: string | null;
  readonly internalFinalComment?: string | null;
  readonly descriptionForLuvr?: string | null;
  readonly descriptionForRelease?: string | null;
  readonly type?: TaskType | null;
  readonly consultationType?: TaskConsultationType | null;
  readonly priority?: TaskPriority | null;
  readonly authorId?: string | null;
  readonly responsibleEmployeeId?: string | null;
  readonly executorEmployeeId?: string | null;
  readonly initiatorId?: string | null;
  readonly plannedResponsibleMinutes?: bigint | string;
  readonly plannedExecutorMinutes?: bigint | string;
  readonly actualAuthorMinutes?: bigint | string;
  readonly actualExecutorMinutes?: bigint | string;
  readonly actualResponsibleMinutes?: bigint | string;
  readonly clientTimeMinutes?: bigint | string;
  readonly onProduction?: boolean;
  readonly onTest?: boolean;
  readonly ourMistake?: boolean;
  readonly urgent?: boolean;
  readonly clientApproved?: boolean;
  readonly workAfterUpdate?: boolean;
  readonly useForSite?: boolean;
  readonly billingDate?: UtcTimestamp | null;
  readonly requiredDate?: UtcTimestamp | null;
  readonly requiredClientDate?: UtcTimestamp | null;
  readonly initialRequiredDate?: UtcTimestamp | null;
  readonly appealDate?: UtcTimestamp | null;
  readonly cancellationReason?: TaskCancellationReason | null;
  readonly callLinks?: readonly TaskCallLinkInput[];
  readonly workLines?: readonly TaskWorkLineInput[];
  readonly sourceUrl?: string | null;
  readonly sourceNumber?: string | null;
  readonly sourceUuid?: string | null;
}

export interface UpsertTaskInput extends CreateTaskInput {
  /** Idempotent upsert key: the source document number (unique per tenant). */
  readonly sourceNumber: string;
  /** Migration-only: an existing task's status must be repeated unchanged. */
  readonly status?: TaskStatus;
}

export interface ChangeTaskStatusInput {
  readonly taskId: string;
  readonly expectedVersion: bigint;
  readonly status: TaskStatus;
  readonly cancellationReason?: TaskCancellationReason | null;
}

export interface SoftDeleteTaskInput {
  readonly taskId: string;
  readonly expectedVersion: bigint;
}

export interface ListTasksOptions {
  readonly includeDeleted?: boolean;
}

export interface TaskHistoryAppendRequest {
  readonly transaction: TaskTransaction;
  readonly task: Task;
  readonly operation: TaskWriteOperation;
  readonly actorId: string;
  readonly occurredAt: UtcTimestamp;
  readonly beforeStatus: TaskStatus | null;
  readonly paymentEligibility: TaskPaymentEligibility;
}

export interface TaskWriteResult {
  readonly task: TaskView;
  readonly history: TaskHistoryEntry | null;
  readonly event: TaskDomainEvent | null;
  readonly creationMode?: "from-rfc" | "from-project" | "copy" | "api";
}

export interface TaskStatusChangeResult extends TaskWriteResult {
  readonly decision: TaskTransitionDecision;
}

export interface TaskUpsertResult {
  readonly task: TaskView;
  readonly created: boolean;
  readonly changed: boolean;
  readonly history: TaskHistoryEntry | null;
  readonly event: TaskDomainEvent | null;
}

// ---------------------------------------------------------------------------
// Repository and transaction ports
// ---------------------------------------------------------------------------

export interface TaskCallLinkOwner {
  readonly taskId: string;
  readonly callId: string;
}

export interface TaskRepository {
  readonly findById: (id: string) => Promise<Task | null>;
  readonly findBySourceNumber: (
    tenantId: string,
    sourceNumber: string,
  ) => Promise<Task | null>;
  readonly listByTenant: (tenantId: string) => Promise<readonly Task[]>;
  /**
   * Client-scoped read: the adapter resolves the owning tenant from its
   * repository scope and returns the tasks of this counterparty. Counterparty
   * ids reused across tenants fail closed.
   */
  readonly listByClient: (clientId: string) => Promise<readonly Task[]>;
  /**
   * Cross-aggregate unique-call evidence: every other task in the tenant that
   * already links one of the supplied calls.
   */
  readonly findCallLinkOwners: (input: {
    readonly tenantId: string;
    readonly excludeTaskId: string | null;
    readonly callIds: readonly string[];
  }) => Promise<readonly TaskCallLinkOwner[]>;
  readonly insert: (record: Task) => Promise<void>;
  readonly save: (record: Task, expectedVersion: bigint) => Promise<void>;
}

export interface TaskHistoryRepository {
  readonly listByTask: (
    tenantId: string,
    taskId: string,
  ) => Promise<readonly TaskHistoryEntry[]>;
  /** Append-only: implementations must reject updates and duplicate revisions. */
  readonly append: (entry: TaskHistoryEntry) => Promise<void>;
}

export interface TaskEventRepository {
  readonly listByTask: (
    tenantId: string,
    taskId: string,
  ) => Promise<readonly TaskDomainEvent[]>;
  readonly append: (event: TaskDomainEvent) => Promise<void>;
}

export interface TaskRepositories {
  readonly tasks: TaskRepository;
  readonly history: TaskHistoryRepository;
  readonly events: TaskEventRepository;
}

export interface TaskTransaction extends TaskRepositories {
  readonly id: string;
}

/** PostgreSQL-ready unit of work; services never hold a pool. */
export interface TaskTransactionManager {
  readonly run: <TResult>(
    operation: (transaction: TaskTransaction) => Promise<TResult>,
  ) => Promise<TResult>;
}

// ---------------------------------------------------------------------------
// Opaque reference ports
// ---------------------------------------------------------------------------

/** Narrow read-only projection of the M-021 RFC aggregate. */
export interface TaskRfcReference {
  readonly rfcId: string;
  readonly clientId: string;
  readonly projectId: string | null;
  readonly systemId: string;
  /** Enum.СтатусыИнцидента value; kept as an opaque workflow string. */
  readonly status: string;
}

export interface TaskRfcPort {
  readonly get: (input: {
    readonly tenantId: string;
    readonly rfcId: string;
  }) => Promise<TaskRfcReference | null>;
}

/** Narrow read-only projection of the M-020 project aggregate. */
export interface TaskProjectReference {
  readonly projectId: string;
  readonly clientId: string;
  readonly responsibleEmployeeId: string | null;
  /** Enum.СтатусыПроекта value. */
  readonly status: string;
  readonly financialApproved: boolean;
}

export interface TaskProjectPort {
  readonly get: (input: {
    readonly tenantId: string;
    readonly projectId: string;
  }) => Promise<TaskProjectReference | null>;
}

/** Narrow projection of the M-012 Catalog.Системы team attributes. */
export interface TaskSystemTeamReference {
  readonly systemId: string;
  readonly managerEmployeeId: string | null;
  readonly programmerEmployeeId: string | null;
  readonly analystEmployeeId: string | null;
  readonly curatorEmployeeId: string | null;
  readonly initiatorEmployeeId: string | null;
}

export interface TaskSystemPort {
  readonly get: (input: {
    readonly tenantId: string;
    readonly systemId: string;
  }) => Promise<TaskSystemTeamReference | null>;
}

export interface TaskClientPort {
  readonly exists: (input: {
    readonly tenantId: string;
    readonly clientId: string;
  }) => Promise<boolean>;
}

export interface TaskEmployeeReference {
  readonly employeeId: string;
  /** Ответственный.Стажер drives the ЗадачиДляОплаты curator minutes. */
  readonly isTrainee: boolean;
}

export interface TaskEmployeePort {
  readonly get: (input: {
    readonly tenantId: string;
    readonly employeeId: string;
  }) => Promise<TaskEmployeeReference | null>;
}

export interface TaskClientEmployeePort {
  readonly exists: (input: {
    readonly tenantId: string;
    readonly clientEmployeeId: string;
  }) => Promise<boolean>;
}

export type TaskReferenceKind =
  | "database"
  | "call"
  | "workType"
  | "user";

export interface TaskReferencePort {
  readonly exists: (input: {
    readonly tenantId: string;
    readonly kind: TaskReferenceKind;
    readonly id: string;
  }) => Promise<boolean>;
}

/** Document.Задача number allocation seam (1C automatic numbering is deferred). */
export interface TaskNumberAllocator {
  readonly allocate: (input: {
    readonly tenantId: string;
  }) => Promise<string>;
}

// ---------------------------------------------------------------------------
// Log markers (never include payloads, identifiers, hours or personal data)
// ---------------------------------------------------------------------------

export const TASK_LOG_MARKERS = Object.freeze({
  validateStatus: "[TaskManagement][TaskValidationPolicy][BLOCK_VALIDATE_STATUS]",
  applyTransition: "[TaskManagement][TaskStatusPolicy][BLOCK_APPLY_TRANSITION]",
  parityNotes: "[TaskManagement][TaskStatusPolicy][BLOCK_PARITY_NOTES]",
  appendSnapshot: "[TaskManagement][TaskHistoryService][BLOCK_APPEND_SNAPSHOT]",
  readHistory: "[TaskManagement][TaskHistoryService][BLOCK_READ_HISTORY]",
  createFromRfc: "[TaskManagement][TaskService][BLOCK_CREATE_FROM_RFC]",
  createFromProject: "[TaskManagement][TaskService][BLOCK_CREATE_FROM_PROJECT]",
  copyTask: "[TaskManagement][TaskService][BLOCK_COPY_TASK]",
  createTask: "[TaskManagement][TaskService][BLOCK_CREATE_TASK]",
  upsertTask: "[TaskManagement][TaskService][BLOCK_UPSERT_TASK]",
  updateTask: "[TaskManagement][TaskService][BLOCK_UPDATE_TASK]",
  changeStatus: "[TaskManagement][TaskService][BLOCK_CHANGE_STATUS]",
  softDeleteTask: "[TaskManagement][TaskService][BLOCK_SOFT_DELETE_TASK]",
  taskView: "[TaskManagement][TaskService][BLOCK_TASK_VIEW]",
  paymentEligibility:
    "[TaskManagement][TaskPaymentEligibility][BLOCK_DERIVE_ELIGIBILITY]",
  commit: "[TaskManagement][TaskUnitOfWork][BLOCK_COMMIT]",
  rollback: "[TaskManagement][TaskUnitOfWork][BLOCK_ROLLBACK]",
});

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_ID_LENGTH = 128;
const MAX_NAME_LENGTH = 100;
const MAX_DESCRIPTION_LENGTH = 1_000_000;
const MAX_TEXT_LENGTH = 1_000_000;
const MAX_SOURCE_NUMBER_LENGTH = 11;
const MAX_SOURCE_URL_LENGTH = 200;
const MAX_MINUTES = 999_999_999_999n;
const MAX_QUANTITY = 9_999_999_999n;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const SINGLE_LINE_PATTERN = /[\n\r]/;
const DAY_MS = 86_400_000;

/**
 * Every command/actor/options value must be a plain object whose data lives
 * exclusively in its own properties. Inherited or accessor-backed fields are
 * rejected instead of silently read through the prototype chain, so an
 * inherited permissions array or billing flag cannot bypass validation.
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
  if (value === undefined || value === null) {
    return "";
  }
  if (typeof value !== "string") {
    failInvalid("description", "must be a string.");
  }
  if (value.length > MAX_DESCRIPTION_LENGTH) {
    failInvalid(
      "description",
      `must be no longer than ${MAX_DESCRIPTION_LENGTH} characters.`,
    );
  }
  if (CONTROL_CHARACTER_PATTERN.test(value)) {
    failInvalid("description", "must not contain control characters.");
  }
  return value;
}

function requireSourceNumber(value: unknown): string {
  return requireBoundedString(
    value,
    "sourceNumber",
    MAX_SOURCE_NUMBER_LENGTH,
  );
}

function requireSourceUuid(value: unknown): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    failInvalid("sourceUuid", "must be a canonical UUID.");
  }
  return value.toLowerCase();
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

function nullableTimestamp(value: unknown, field: string): UtcTimestamp | null {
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

function requireExpectedVersion(value: unknown): bigint {
  if (typeof value !== "bigint" || value < 1n) {
    failInvalid("expectedVersion", "must be a positive bigint.");
  }
  return value;
}

function requireMinutes(value: unknown, field: string): bigint {
  let parsed: bigint;
  if (typeof value === "bigint") {
    parsed = value;
  } else if (typeof value === "string" && /^\d+$/.test(value)) {
    parsed = BigInt(value);
  } else {
    failInvalid(
      field,
      "must be a non-negative bigint or digit string; JS numbers are not accepted.",
    );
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

function requireQuantity(value: unknown, field: string): bigint {
  const parsed = requireMinutes(value, field);
  if (parsed > MAX_QUANTITY) {
    failInvalid(field, "must fit the dump decimal(10,0) column.");
  }
  return parsed;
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

function requireWorkLines(value: unknown): readonly TaskWorkLine[] {
  if (value === undefined || value === null) {
    return Object.freeze([]);
  }
  if (!Array.isArray(value)) {
    failInvalid("workLines", "must be an array.");
  }
  const lines: TaskWorkLine[] = [];
  for (const [index, rawLine] of value.entries()) {
    const record = requirementRecord(rawLine, `workLines[${index}]`);
    lines.push(
      Object.freeze({
        workTypeId: requireId(record["workTypeId"], "workLines.workTypeId"),
        quantity: requireQuantity(record["quantity"], "workLines.quantity"),
        minutes: requireMinutes(record["minutes"], "workLines.minutes"),
      }),
    );
  }
  return Object.freeze(lines);
}

function requireCallLinks(value: unknown): readonly TaskCallLink[] {
  if (value === undefined || value === null) {
    return Object.freeze([]);
  }
  if (!Array.isArray(value)) {
    failInvalid("callLinks", "must be an array.");
  }
  const links: TaskCallLink[] = [];
  const seen = new Set<string>();
  for (const [index, rawLink] of value.entries()) {
    const record = requirementRecord(rawLink, `callLinks[${index}]`);
    const callId = requireId(record["callId"], "callLinks.callId");
    if (seen.has(callId)) {
      failInvalid("callLinks.callId", "must be unique within the task.");
    }
    seen.add(callId);
    const startedAt = nullableTimestamp(record["startedAt"], "callLinks.startedAt");
    const endedAt = nullableTimestamp(record["endedAt"], "callLinks.endedAt");
    if (
      startedAt !== null &&
      endedAt !== null &&
      new Date(endedAt).getTime() < new Date(startedAt).getTime()
    ) {
      failInvalid("callLinks.endedAt", "must not precede callLinks.startedAt.");
    }
    links.push(
      Object.freeze({
        callId,
        clientEmployeeId: nullableId(
          record["clientEmployeeId"],
          "callLinks.clientEmployeeId",
        ),
        startedAt,
        endedAt,
        durationMinutes: requireOptionalMinutes(
          record["durationMinutes"],
          "callLinks.durationMinutes",
        ),
      }),
    );
  }
  return Object.freeze(
    links.sort((left, right) => left.callId.localeCompare(right.callId)),
  );
}

function requireEnumText<T extends string>(
  value: unknown,
  field: string,
  guard: (candidate: unknown) => candidate is T,
  allowed: readonly string[],
): T {
  if (!guard(value)) {
    failInvalid(field, `must be one of: ${allowed.join(", ")}.`);
  }
  return value;
}

function nullableEnumText<T extends string>(
  value: unknown,
  field: string,
  guard: (candidate: unknown) => candidate is T,
  allowed: readonly string[],
): T | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireEnumText(value, field, guard, allowed);
}

function requireScopeAssignment(
  value: unknown,
  index: number,
): TaskScopeAssignment {
  const record = requirementRecord(value, `projectAssignments[${index}]`);
  const projectId = requireId(record["projectId"], "projectAssignments.projectId");
  const scopes: TaskProjectScope[] = [];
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
    scopes.push(rawScope as TaskProjectScope);
  }
  return Object.freeze({ projectId, scopes: Object.freeze(scopes) });
}

function requireActor(value: unknown): TaskActor {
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
  const assignments: TaskScopeAssignment[] = [];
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
    employeeId,
    roles: Object.freeze(roles),
    permissions: Object.freeze(permissions),
    projectAssignments: Object.freeze(assignments),
  });
}

function actorHasPermission(actor: TaskActor, permission: TaskPermission): boolean {
  if (actor.permissions.includes(permission)) {
    return true;
  }
  return actor.roles.some(
    (role) => ROLE_PERMISSIONS[role]?.includes(permission) === true,
  );
}

function actorEmployeeId(actor: TaskActor): string {
  return actor.employeeId ?? actor.id;
}

function actorHasProjectScope(actor: TaskActor, projectId: string | null): boolean {
  if (projectId === null) {
    return false;
  }
  return (actor.projectAssignments ?? []).some(
    (assignment) =>
      assignment.projectId === projectId && assignment.scopes.length > 0,
  );
}

function isFullRights(actor: TaskActor): boolean {
  return actor.roles.includes("administrator");
}

function canReadInternalComment(actor: TaskActor): boolean {
  return actorHasPermission(actor, "internalComment:read");
}

// ---------------------------------------------------------------------------
// Authorization
// ---------------------------------------------------------------------------

function assertCanCreateTask(actor: TaskActor): void {
  if (!actorHasPermission(actor, "task:create")) {
    failPolicy("The actor may not create tasks.", "permission", "task-create");
  }
}

function assertCanReadTask(actor: TaskActor, task: Task): void {
  if (actor.kind === "client") {
    // Row isolation: a client may only ever observe its own, non-deleted task.
    if (task.clientId !== actor.employerId || task.isDeleted) {
      failNotFound("task");
    }
    if (!actorHasPermission(actor, "task:read")) {
      failPolicy("The actor may not read tasks.", "permission", "task-read");
    }
    return;
  }
  if (actor.employerId !== task.tenantId) {
    failNotFound("task");
  }
  if (
    actorHasPermission(actor, "task:read") ||
    actorHasPermission(actor, "task:update") ||
    actorHasProjectScope(actor, task.projectId)
  ) {
    return;
  }
  failPolicy("The actor may not read tasks.", "permission", "task-read");
}

function assertCanWriteTask(actor: TaskActor, task: Task): void {
  if (actor.kind !== "internal") {
    failPolicy("Client actors may not modify tasks in this API.", "permission", "task-write");
  }
  if (actor.employerId !== task.tenantId) {
    failNotFound("task");
  }
  if (task.isDeleted) {
    failPolicy("A soft-deleted task cannot be modified.", "taskId", "task-deleted");
  }
  if (!actorHasPermission(actor, "task:update")) {
    failPolicy("The actor may not modify tasks.", "permission", "task-update");
  }
  if ((TASK_POSTED_STATUSES as readonly string[]).includes(task.status)) {
    failPolicy(
      "A posted task is read-only; its status can only be changed through the lifecycle operation.",
      "status",
      "task-posted",
    );
  }
}

function assertCanTransitionTask(actor: TaskActor, task: Task): void {
  if (actor.kind !== "internal") {
    failPolicy(
      "Client actors may not change the task lifecycle.",
      "permission",
      "task-write",
    );
  }
  if (actor.employerId !== task.tenantId) {
    failNotFound("task");
  }
  if (task.isDeleted) {
    failPolicy("A soft-deleted task cannot change status.", "taskId", "task-deleted");
  }
  if (!actorHasPermission(actor, "task:update")) {
    failPolicy(
      "The actor may not change the task lifecycle.",
      "permission",
      "task-update",
    );
  }
}

function assertCanSoftDeleteTask(actor: TaskActor, task: Task): void {
  assertCanTransitionTask(actor, task);
  if (task.isDeleted) {
    failPolicy("The task is already soft-deleted.", "taskId", "task-deleted");
  }
  if ((TASK_POSTED_STATUSES as readonly string[]).includes(task.status)) {
    failPolicy(
      "A posted task cannot be soft-deleted.",
      "status",
      "task-posted",
    );
  }
}

/**
 * Assignment authority: responsible/executor/initiator changes need task:assign
 * for internal actors, and clients may never set them.
 */
function assertAssignmentAuthority(
  actor: TaskActor,
  existing: Task,
  patch: TaskPatch,
): void {
  const assignmentChanged =
    (patch.responsibleEmployeeId !== undefined &&
      patch.responsibleEmployeeId !== existing.responsibleEmployeeId) ||
    (patch.executorEmployeeId !== undefined &&
      patch.executorEmployeeId !== existing.executorEmployeeId) ||
    (patch.initiatorId !== undefined &&
      patch.initiatorId !== existing.initiatorId);
  if (!assignmentChanged) {
    return;
  }
  if (actor.kind !== "internal") {
    failPolicy(
      "Client actors may not assign task participants.",
      "assignment",
      "task-assign",
    );
  }
  if (!actorHasPermission(actor, "task:assign")) {
    failPolicy(
      "Changing the responsible, executor or initiator requires task:assign.",
      "assignment",
      "task-assign",
    );
  }
}

function assertCreateFieldAuthority(
  actor: TaskActor,
  content: TaskContent,
): void {
  if (actor.kind !== "client") {
    return;
  }
  if (content.responsibleEmployeeId !== null) {
    failPolicy(
      "Client actors may not set the responsible employee.",
      "responsibleEmployeeId",
      "client-assignment",
    );
  }
  if (content.executorEmployeeId !== null) {
    failPolicy(
      "Client actors may not set the executor.",
      "executorEmployeeId",
      "client-assignment",
    );
  }
  if (content.initiatorId !== null) {
    failPolicy(
      "Client actors may not set the initiator.",
      "initiatorId",
      "client-assignment",
    );
  }
  if (content.actualAuthorMinutes !== 5n) {
    failPolicy(
      "Client actors may not set internal time values.",
      "actualAuthorMinutes",
      "client-time",
    );
  }
}

// ---------------------------------------------------------------------------
// Content normalisation and explicit creation factories
// ---------------------------------------------------------------------------

interface TaskContentBase {
  readonly clientId: string;
  readonly rfcId: string | null;
  readonly projectId: string | null;
  readonly systemId: string | null;
}

interface TaskContentDefaults {
  readonly authorId: string | null;
  readonly responsibleEmployeeId: string | null;
  readonly executorEmployeeId: string | null;
  readonly initiatorId: string | null;
  readonly priority: TaskPriority;
  readonly requiredDate: UtcTimestamp;
  readonly requiredClientDate: UtcTimestamp | null;
  readonly type: TaskType | null;
}

function utcDate(now: UtcTimestamp): UtcTimestamp {
  return now;
}

function addDays(now: UtcTimestamp, days: number): UtcTimestamp {
  return toUtcTimestamp(new Date(new Date(now).getTime() + days * DAY_MS));
}

function readTaskContent(
  record: Record<string, unknown>,
  base: TaskContentBase,
  defaults: TaskContentDefaults,
  number: string,
): TaskContent {
  const systemId = has(record, "systemId")
    ? nullableId(record["systemId"], "systemId")
    : base.systemId;
  const name = requireName(record["name"]);
  const description = requireDescription(record["description"]);
  const type = has(record, "type")
    ? nullableEnumText(record["type"], "type", isTaskType, TASK_TYPES)
    : defaults.type;
  const consultationType = has(record, "consultationType")
    ? nullableEnumText(
        record["consultationType"],
        "consultationType",
        isTaskConsultationType,
        TASK_CONSULTATION_TYPES,
      )
    : null;
  const priority = has(record, "priority")
    ? nullableEnumText(
        record["priority"],
        "priority",
        isTaskPriority,
        TASK_PRIORITY_NAMES,
      )
    : defaults.priority;
  const descriptionForTask = nullableText(
    record["descriptionForTask"],
    "descriptionForTask",
    MAX_TEXT_LENGTH,
  );
  const finalComment = nullableText(
    record["finalComment"],
    "finalComment",
    MAX_TEXT_LENGTH,
  );
  const internalFinalComment = nullableText(
    record["internalFinalComment"],
    "internalFinalComment",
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
  const authorId = has(record, "authorId")
    ? nullableId(record["authorId"], "authorId")
    : defaults.authorId;
  const responsibleEmployeeId = has(record, "responsibleEmployeeId")
    ? nullableId(record["responsibleEmployeeId"], "responsibleEmployeeId")
    : defaults.responsibleEmployeeId;
  const executorEmployeeId = has(record, "executorEmployeeId")
    ? nullableId(record["executorEmployeeId"], "executorEmployeeId")
    : defaults.executorEmployeeId;
  const initiatorId = has(record, "initiatorId")
    ? nullableId(record["initiatorId"], "initiatorId")
    : defaults.initiatorId;
  const plannedResponsibleMinutes = requireOptionalMinutes(
    record["plannedResponsibleMinutes"],
    "plannedResponsibleMinutes",
  );
  const plannedExecutorMinutes = requireOptionalMinutes(
    record["plannedExecutorMinutes"],
    "plannedExecutorMinutes",
  );
  const requestedAuthorMinutes =
    record["actualAuthorMinutes"] === undefined
      ? 5n
      : requireMinutes(record["actualAuthorMinutes"], "actualAuthorMinutes");
  // ПередЗаписью 219-221: an empty/zero author time defaults to five minutes.
  const actualAuthorMinutes =
    requestedAuthorMinutes === 0n ? 5n : requestedAuthorMinutes;
  const actualExecutorMinutes = requireOptionalMinutes(
    record["actualExecutorMinutes"],
    "actualExecutorMinutes",
  );
  const actualResponsibleMinutes = requireOptionalMinutes(
    record["actualResponsibleMinutes"],
    "actualResponsibleMinutes",
  );
  const clientTimeMinutes = requireOptionalMinutes(
    record["clientTimeMinutes"],
    "clientTimeMinutes",
  );
  const onProduction =
    record["onProduction"] === undefined
      ? false
      : requireBoolean(record["onProduction"], "onProduction");
  const onTest =
    record["onTest"] === undefined
      ? false
      : requireBoolean(record["onTest"], "onTest");
  const ourMistake =
    record["ourMistake"] === undefined
      ? false
      : requireBoolean(record["ourMistake"], "ourMistake");
  const urgent =
    record["urgent"] === undefined
      ? false
      : requireBoolean(record["urgent"], "urgent");
  const clientApproved =
    record["clientApproved"] === undefined
      ? false
      : requireBoolean(record["clientApproved"], "clientApproved");
  const workAfterUpdate =
    record["workAfterUpdate"] === undefined
      ? false
      : requireBoolean(record["workAfterUpdate"], "workAfterUpdate");
  const useForSite =
    record["useForSite"] === undefined
      ? false
      : requireBoolean(record["useForSite"], "useForSite");
  const billingDate = nullableTimestamp(record["billingDate"], "billingDate");
  const requiredDate = has(record, "requiredDate")
    ? nullableTimestamp(record["requiredDate"], "requiredDate")
    : defaults.requiredDate;
  const requiredClientDate = has(record, "requiredClientDate")
    ? nullableTimestamp(record["requiredClientDate"], "requiredClientDate")
    : defaults.requiredClientDate;
  const initialRequiredDate = has(record, "initialRequiredDate")
    ? nullableTimestamp(record["initialRequiredDate"], "initialRequiredDate")
    : requiredDate;
  const appealDate = nullableTimestamp(record["appealDate"], "appealDate");
  const cancellationReason = has(record, "cancellationReason")
    ? nullableEnumText(
        record["cancellationReason"],
        "cancellationReason",
        isTaskCancellationReason,
        TASK_CANCELLATION_REASONS,
      )
    : null;
  const callLinks = requireCallLinks(record["callLinks"]);
  const workLines = requireWorkLines(record["workLines"]);
  const sourceUrl = nullableText(
    record["sourceUrl"],
    "sourceUrl",
    MAX_SOURCE_URL_LENGTH,
  );
  const sourceNumber = has(record, "sourceNumber")
    ? record["sourceNumber"] === null
      ? null
      : requireSourceNumber(record["sourceNumber"])
    : number;
  const sourceUuid = has(record, "sourceUuid")
    ? record["sourceUuid"] === null
      ? null
      : requireSourceUuid(record["sourceUuid"])
    : null;
  return Object.freeze({
    clientId: requireId(base.clientId, "clientId"),
    rfcId: nullableId(base.rfcId, "rfcId"),
    projectId: nullableId(base.projectId, "projectId"),
    systemId,
    databaseId: has(record, "databaseId")
      ? nullableId(record["databaseId"], "databaseId")
      : null,
    name,
    description,
    descriptionForTask,
    finalComment,
    internalFinalComment,
    descriptionForLuvr,
    descriptionForRelease,
    type,
    consultationType,
    priority,
    authorId,
    responsibleEmployeeId,
    executorEmployeeId,
    initiatorId,
    plannedResponsibleMinutes,
    plannedExecutorMinutes,
    actualAuthorMinutes,
    actualExecutorMinutes,
    actualResponsibleMinutes,
    clientTimeMinutes,
    onProduction,
    onTest,
    ourMistake,
    urgent,
    clientApproved,
    workAfterUpdate,
    useForSite,
    billingDate,
    requiredDate,
    requiredClientDate,
    initialRequiredDate,
    appealDate,
    cancellationReason,
    callLinks,
    workLines,
    sourceUrl,
    sourceNumber,
    sourceUuid,
  });
}

function readRequestedStatus(record: Record<string, unknown>): TaskStatus {
  return record["status"] === undefined
    ? TASK_STATUS_PLACEMENT
    : requireTaskStatus(record["status"], "status");
}

/**
 * Initial lifecycle dates when a document is created directly in a target
 * status: the same side effects the manager module applies on a status change
 * (ManagerModule.bsl 2-83) with every previous date empty.
 */
function initialLifecycleDates(
  now: UtcTimestamp,
  status: TaskStatus,
): TaskLifecycleDates {
  const dates: {
    -readonly [TKey in keyof TaskLifecycleDates]: TaskLifecycleDates[TKey];
  } = {
    statusDate: now,
    executorHandoverDate: null,
    executionDate: null,
    acceptanceDate: null,
    testApprovalDate: null,
    clientHandoverDate: null,
    decisionDate: null,
    cancelDate: null,
  };
  switch (status) {
    case TASK_STATUS_CLOSED:
      dates.decisionDate = now;
      break;
    case TASK_STATUS_DONE:
      dates.acceptanceDate = now;
      break;
    case TASK_STATUS_TEST_APPROVED:
      dates.testApprovalDate = now;
      break;
    case TASK_STATUS_AT_CLIENT:
      dates.clientHandoverDate = now;
      break;
    case TASK_STATUS_TESTING:
      dates.executionDate = now;
      break;
    case TASK_STATUS_IN_WORK:
      dates.executorHandoverDate = now;
      break;
    case TASK_STATUS_CANCELLED:
      dates.cancelDate = now;
      break;
    case TASK_STATUS_PLACEMENT:
      break;
    default:
      break;
  }
  return Object.freeze(dates);
}

export interface TaskCreationMetadata {
  readonly id: string;
  readonly tenantId: string;
  readonly now: UtcTimestamp;
  /** Allocated Document.Задача number (String, 11). */
  readonly number: string;
}

function buildTaskRecord(
  metadata: TaskCreationMetadata,
  content: TaskContent,
  status: TaskStatus,
  previousStatus: TaskStatus | null,
): Task {
  const dates = initialLifecycleDates(metadata.now, status);
  return Object.freeze({
    ...content,
    ...dates,
    id: metadata.id,
    tenantId: metadata.tenantId,
    version: 1n,
    status,
    previousStatus,
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    createdAt: metadata.now,
    updatedAt: metadata.now,
  });
}

// START_CONTRACT: buildTaskFromRfc
// INPUTS: Creation metadata, the current employee, the resolved M-021 RFC projection, the resolved
//         M-012 system team and the validated from-RFC command.
// OUTPUTS: A frozen new task applying the object-module defaults: placement status, high priority,
//          current required dates, author/initiator from the current employee, responsible/executor
//          from the system team, client/project/system/RFC links from the RFC, 5 author minutes.
// ERRORS: TASKMANAGEMENT_INVALID_INPUT for malformed fields or an invalid status.
// END_CONTRACT: buildTaskFromRfc
export function buildTaskFromRfc(params: {
  readonly metadata: TaskCreationMetadata;
  readonly actorEmployeeId: string;
  readonly rfc: TaskRfcReference;
  readonly systemTeam: TaskSystemTeamReference | null;
  readonly input: CreateTaskFromRfcInput;
}): Task {
  const record = requirementRecord(params.input, "input");
  const status = readRequestedStatus(record);
  const base: TaskContentBase = Object.freeze({
    clientId: params.rfc.clientId,
    rfcId: params.rfc.rfcId,
    projectId: params.rfc.projectId,
    systemId: params.rfc.systemId,
  });
  const content = readTaskContent(
    record,
    base,
    {
      authorId: params.actorEmployeeId,
      responsibleEmployeeId: params.systemTeam?.managerEmployeeId ?? null,
      executorEmployeeId: params.systemTeam?.programmerEmployeeId ?? null,
      initiatorId:
        params.systemTeam?.initiatorEmployeeId ?? params.actorEmployeeId,
      priority: TASK_PRIORITY_HIGH,
      requiredDate: utcDate(params.metadata.now),
      requiredClientDate: utcDate(params.metadata.now),
      type: null,
    },
    params.metadata.number,
  );
  return buildTaskRecord(params.metadata, content, status, null);
}

// START_CONTRACT: buildTaskFromProject
// INPUTS: Creation metadata, the current employee, the resolved M-020 project projection and the
//         validated from-project command.
// OUTPUTS: A frozen new task with the form's new-document defaults (placement status, low priority,
//          required dates at now+2/now+3 days), project/client links and the project responsible.
// ERRORS: TASKMANAGEMENT_INVALID_INPUT for malformed fields or an invalid status.
// END_CONTRACT: buildTaskFromProject
export function buildTaskFromProject(params: {
  readonly metadata: TaskCreationMetadata;
  readonly actorEmployeeId: string;
  readonly project: TaskProjectReference;
  readonly input: CreateTaskFromProjectInput;
}): Task {
  const record = requirementRecord(params.input, "input");
  const status = readRequestedStatus(record);
  const base: TaskContentBase = Object.freeze({
    clientId: params.project.clientId,
    rfcId: null,
    projectId: params.project.projectId,
    systemId: null,
  });
  const content = readTaskContent(
    record,
    base,
    {
      authorId: params.actorEmployeeId,
      responsibleEmployeeId: params.project.responsibleEmployeeId,
      executorEmployeeId: null,
      initiatorId: null,
      priority: TASK_PRIORITY_LOW,
      requiredDate: addDays(params.metadata.now, 2),
      requiredClientDate: addDays(params.metadata.now, 3),
      type: null,
    },
    params.metadata.number,
  );
  return buildTaskRecord(params.metadata, content, status, null);
}

// START_CONTRACT: buildTaskCopy
// INPUTS: Creation metadata, the current employee, the resolved source task and the copy command.
// OUTPUTS: A frozen new task with the source copy semantics: volatile fields cleared (number,
//          lifecycle dates, times, client time, comments, calls, works, LUV/release descriptions,
//          billing date, source links), responsible kept from the source, urgent=false, placement
//          status, low priority and the new-document required dates.
// ERRORS: TASKMANAGEMENT_INVALID_INPUT for a malformed name/description or target status.
// END_CONTRACT: buildTaskCopy
export function buildTaskCopy(params: {
  readonly metadata: TaskCreationMetadata;
  readonly actorEmployeeId: string;
  readonly source: Task;
  readonly input: CopyTaskInput;
}): Task {
  const record = requirementRecord(params.input, "input");
  const name = requireName(record["name"]);
  const description = requireDescription(record["description"]);
  const priority = has(record, "priority")
    ? nullableEnumText(
        record["priority"],
        "priority",
        isTaskPriority,
        TASK_PRIORITY_NAMES,
      ) ??
      TASK_PRIORITY_LOW
    : TASK_PRIORITY_LOW;
  const requiredDate = has(record, "requiredDate")
    ? nullableTimestamp(record["requiredDate"], "requiredDate")
    : addDays(params.metadata.now, 2);
  const systemId = has(record, "systemId")
    ? nullableId(record["systemId"], "systemId")
    : params.source.systemId;
  const content: TaskContent = Object.freeze({
    clientId: params.source.clientId,
    rfcId: params.source.rfcId,
    projectId: params.source.projectId,
    systemId,
    databaseId: params.source.databaseId,
    name,
    description,
    descriptionForTask: null,
    finalComment: null,
    internalFinalComment: null,
    descriptionForLuvr: null,
    descriptionForRelease: null,
    type: params.source.type,
    consultationType: null,
    priority,
    authorId: params.actorEmployeeId,
    responsibleEmployeeId: params.source.responsibleEmployeeId,
    executorEmployeeId: null,
    initiatorId: params.source.initiatorId,
    plannedResponsibleMinutes: 0n,
    plannedExecutorMinutes: 0n,
    actualAuthorMinutes: 5n,
    actualExecutorMinutes: 0n,
    actualResponsibleMinutes: 0n,
    clientTimeMinutes: 0n,
    onProduction: false,
    onTest: false,
    ourMistake: false,
    urgent: false,
    clientApproved: params.source.clientApproved,
    workAfterUpdate: false,
    useForSite: params.source.useForSite,
    billingDate: null,
    requiredDate,
    requiredClientDate: addDays(params.metadata.now, 3),
    initialRequiredDate: requiredDate,
    appealDate: null,
    cancellationReason: null,
    callLinks: Object.freeze([]),
    workLines: Object.freeze([]),
    sourceUrl: null,
    sourceNumber: params.metadata.number,
    sourceUuid: null,
  });
  return buildTaskRecord(
    params.metadata,
    content,
    TASK_STATUS_PLACEMENT,
    null,
  );
}

// START_CONTRACT: buildTaskFromApi
// INPUTS: Creation metadata, the current employee and the validated API create command.
// OUTPUTS: A frozen new task with the form's new-document defaults; the caller-supplied client and
//          optional project/RFC/system links are preserved.
// ERRORS: TASKMANAGEMENT_INVALID_INPUT for malformed fields or an invalid status.
// END_CONTRACT: buildTaskFromApi
export function buildTaskFromApi(params: {
  readonly metadata: TaskCreationMetadata;
  readonly actorEmployeeId: string;
  readonly input: CreateTaskInput;
}): Task {
  const record = requirementRecord(params.input, "input");
  const status = readRequestedStatus(record);
  const base: TaskContentBase = Object.freeze({
    clientId: requireId(record["clientId"], "clientId"),
    rfcId: nullableId(record["rfcId"], "rfcId"),
    projectId: nullableId(record["projectId"], "projectId"),
    systemId: null,
  });
  const content = readTaskContent(
    record,
    base,
    {
      authorId: params.actorEmployeeId,
      responsibleEmployeeId: null,
      executorEmployeeId: null,
      initiatorId: null,
      priority: TASK_PRIORITY_LOW,
      requiredDate: addDays(params.metadata.now, 2),
      requiredClientDate: addDays(params.metadata.now, 3),
      type: null,
    },
    params.metadata.number,
  );
  return buildTaskRecord(params.metadata, content, status, null);
}

// ---------------------------------------------------------------------------
// Content patching
// ---------------------------------------------------------------------------

function contentOf(task: Task): TaskContent {
  return Object.freeze({
    clientId: task.clientId,
    rfcId: task.rfcId,
    projectId: task.projectId,
    systemId: task.systemId,
    databaseId: task.databaseId,
    name: task.name,
    description: task.description,
    descriptionForTask: task.descriptionForTask,
    finalComment: task.finalComment,
    internalFinalComment: task.internalFinalComment,
    descriptionForLuvr: task.descriptionForLuvr,
    descriptionForRelease: task.descriptionForRelease,
    type: task.type,
    consultationType: task.consultationType,
    priority: task.priority,
    authorId: task.authorId,
    responsibleEmployeeId: task.responsibleEmployeeId,
    executorEmployeeId: task.executorEmployeeId,
    initiatorId: task.initiatorId,
    plannedResponsibleMinutes: task.plannedResponsibleMinutes,
    plannedExecutorMinutes: task.plannedExecutorMinutes,
    actualAuthorMinutes: task.actualAuthorMinutes,
    actualExecutorMinutes: task.actualExecutorMinutes,
    actualResponsibleMinutes: task.actualResponsibleMinutes,
    clientTimeMinutes: task.clientTimeMinutes,
    onProduction: task.onProduction,
    onTest: task.onTest,
    ourMistake: task.ourMistake,
    urgent: task.urgent,
    clientApproved: task.clientApproved,
    workAfterUpdate: task.workAfterUpdate,
    useForSite: task.useForSite,
    billingDate: task.billingDate,
    requiredDate: task.requiredDate,
    requiredClientDate: task.requiredClientDate,
    initialRequiredDate: task.initialRequiredDate,
    appealDate: task.appealDate,
    cancellationReason: task.cancellationReason,
    callLinks: task.callLinks,
    workLines: task.workLines,
    sourceUrl: task.sourceUrl,
    sourceNumber: task.sourceNumber,
    sourceUuid: task.sourceUuid,
  });
}

function normalizePatch(record: Record<string, unknown>): TaskPatch {
  const patch: {
    -readonly [TKey in keyof TaskContentFields]?: TaskContentFields[TKey];
  } = {};
  if (has(record, "clientId")) {
    patch.clientId = requireId(record["clientId"], "clientId");
  }
  if (has(record, "rfcId")) {
    patch.rfcId = nullableId(record["rfcId"], "rfcId");
  }
  if (has(record, "projectId")) {
    patch.projectId = nullableId(record["projectId"], "projectId");
  }
  if (has(record, "systemId")) {
    patch.systemId = nullableId(record["systemId"], "systemId");
  }
  if (has(record, "databaseId")) {
    patch.databaseId = nullableId(record["databaseId"], "databaseId");
  }
  if (has(record, "name")) {
    patch.name = requireName(record["name"]);
  }
  if (has(record, "description")) {
    patch.description = requireDescription(record["description"]);
  }
  if (has(record, "descriptionForTask")) {
    patch.descriptionForTask = nullableText(
      record["descriptionForTask"],
      "descriptionForTask",
      MAX_TEXT_LENGTH,
    );
  }
  if (has(record, "finalComment")) {
    patch.finalComment = nullableText(
      record["finalComment"],
      "finalComment",
      MAX_TEXT_LENGTH,
    );
  }
  if (has(record, "internalFinalComment")) {
    patch.internalFinalComment = nullableText(
      record["internalFinalComment"],
      "internalFinalComment",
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
  if (has(record, "type")) {
    patch.type = nullableEnumText(record["type"], "type", isTaskType, TASK_TYPES);
  }
  if (has(record, "consultationType")) {
    patch.consultationType = nullableEnumText(
      record["consultationType"],
      "consultationType",
      isTaskConsultationType,
      TASK_CONSULTATION_TYPES,
    );
  }
  if (has(record, "priority")) {
    patch.priority = nullableEnumText(
      record["priority"],
      "priority",
      isTaskPriority,
      TASK_PRIORITY_NAMES,
    );
  }
  if (has(record, "authorId")) {
    patch.authorId = nullableId(record["authorId"], "authorId");
  }
  if (has(record, "responsibleEmployeeId")) {
    patch.responsibleEmployeeId = nullableId(
      record["responsibleEmployeeId"],
      "responsibleEmployeeId",
    );
  }
  if (has(record, "executorEmployeeId")) {
    patch.executorEmployeeId = nullableId(
      record["executorEmployeeId"],
      "executorEmployeeId",
    );
  }
  if (has(record, "initiatorId")) {
    patch.initiatorId = nullableId(record["initiatorId"], "initiatorId");
  }
  if (has(record, "plannedResponsibleMinutes")) {
    patch.plannedResponsibleMinutes = requireMinutes(
      record["plannedResponsibleMinutes"],
      "plannedResponsibleMinutes",
    );
  }
  if (has(record, "plannedExecutorMinutes")) {
    patch.plannedExecutorMinutes = requireMinutes(
      record["plannedExecutorMinutes"],
      "plannedExecutorMinutes",
    );
  }
  if (has(record, "actualAuthorMinutes")) {
    patch.actualAuthorMinutes = requireMinutes(
      record["actualAuthorMinutes"],
      "actualAuthorMinutes",
    );
  }
  if (has(record, "actualExecutorMinutes")) {
    patch.actualExecutorMinutes = requireMinutes(
      record["actualExecutorMinutes"],
      "actualExecutorMinutes",
    );
  }
  if (has(record, "actualResponsibleMinutes")) {
    patch.actualResponsibleMinutes = requireMinutes(
      record["actualResponsibleMinutes"],
      "actualResponsibleMinutes",
    );
  }
  if (has(record, "clientTimeMinutes")) {
    patch.clientTimeMinutes = requireMinutes(
      record["clientTimeMinutes"],
      "clientTimeMinutes",
    );
  }
  if (has(record, "onProduction")) {
    patch.onProduction = requireBoolean(record["onProduction"], "onProduction");
  }
  if (has(record, "onTest")) {
    patch.onTest = requireBoolean(record["onTest"], "onTest");
  }
  if (has(record, "ourMistake")) {
    patch.ourMistake = requireBoolean(record["ourMistake"], "ourMistake");
  }
  if (has(record, "urgent")) {
    patch.urgent = requireBoolean(record["urgent"], "urgent");
  }
  if (has(record, "clientApproved")) {
    patch.clientApproved = requireBoolean(record["clientApproved"], "clientApproved");
  }
  if (has(record, "workAfterUpdate")) {
    patch.workAfterUpdate = requireBoolean(
      record["workAfterUpdate"],
      "workAfterUpdate",
    );
  }
  if (has(record, "useForSite")) {
    patch.useForSite = requireBoolean(record["useForSite"], "useForSite");
  }
  if (has(record, "billingDate")) {
    patch.billingDate = nullableTimestamp(record["billingDate"], "billingDate");
  }
  if (has(record, "requiredDate")) {
    patch.requiredDate = nullableTimestamp(record["requiredDate"], "requiredDate");
  }
  if (has(record, "requiredClientDate")) {
    patch.requiredClientDate = nullableTimestamp(
      record["requiredClientDate"],
      "requiredClientDate",
    );
  }
  if (has(record, "initialRequiredDate")) {
    patch.initialRequiredDate = nullableTimestamp(
      record["initialRequiredDate"],
      "initialRequiredDate",
    );
  }
  if (has(record, "appealDate")) {
    patch.appealDate = nullableTimestamp(record["appealDate"], "appealDate");
  }
  if (has(record, "cancellationReason")) {
    patch.cancellationReason = nullableEnumText(
      record["cancellationReason"],
      "cancellationReason",
      isTaskCancellationReason,
      TASK_CANCELLATION_REASONS,
    );
  }
  if (has(record, "callLinks")) {
    patch.callLinks = requireCallLinks(record["callLinks"]);
  }
  if (has(record, "workLines")) {
    patch.workLines = requireWorkLines(record["workLines"]);
  }
  if (has(record, "sourceUrl")) {
    patch.sourceUrl = nullableText(
      record["sourceUrl"],
      "sourceUrl",
      MAX_SOURCE_URL_LENGTH,
    );
  }
  if (has(record, "sourceNumber")) {
    patch.sourceNumber =
      record["sourceNumber"] === null
        ? null
        : requireSourceNumber(record["sourceNumber"]);
  }
  if (has(record, "sourceUuid")) {
    patch.sourceUuid =
      record["sourceUuid"] === null
        ? null
        : requireSourceUuid(record["sourceUuid"]);
  }
  return Object.freeze(patch);
}

function mergeContent(existing: TaskContent, patch: TaskPatch): TaskContent {
  const merged: {
    -readonly [TKey in keyof TaskContentFields]: TaskContentFields[TKey];
  } = { ...existing };
  for (const key of Object.keys(patch) as (keyof TaskContentFields)[]) {
    const value = patch[key];
    if (value !== undefined) {
      merged[key] = value as never;
    }
  }
  return Object.freeze(merged);
}

function stringListEquals(
  left: readonly TaskCallLink[],
  right: readonly TaskCallLink[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  return left.every((value, index) => {
    const other = right[index];
    return (
      other !== undefined &&
      value.callId === other.callId &&
      value.clientEmployeeId === other.clientEmployeeId &&
      value.startedAt === other.startedAt &&
      value.endedAt === other.endedAt &&
      value.durationMinutes === other.durationMinutes
    );
  });
}

function workLinesEqual(
  left: readonly TaskWorkLine[],
  right: readonly TaskWorkLine[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  return left.every((value, index) => {
    const other = right[index];
    return (
      other !== undefined &&
      value.workTypeId === other.workTypeId &&
      value.quantity === other.quantity &&
      value.minutes === other.minutes
    );
  });
}

function contentEquals(left: TaskContent, right: TaskContent): boolean {
  return (
    left.clientId === right.clientId &&
    left.rfcId === right.rfcId &&
    left.projectId === right.projectId &&
    left.systemId === right.systemId &&
    left.databaseId === right.databaseId &&
    left.name === right.name &&
    left.description === right.description &&
    left.descriptionForTask === right.descriptionForTask &&
    left.finalComment === right.finalComment &&
    left.internalFinalComment === right.internalFinalComment &&
    left.descriptionForLuvr === right.descriptionForLuvr &&
    left.descriptionForRelease === right.descriptionForRelease &&
    left.type === right.type &&
    left.consultationType === right.consultationType &&
    left.priority === right.priority &&
    left.authorId === right.authorId &&
    left.responsibleEmployeeId === right.responsibleEmployeeId &&
    left.executorEmployeeId === right.executorEmployeeId &&
    left.initiatorId === right.initiatorId &&
    left.plannedResponsibleMinutes === right.plannedResponsibleMinutes &&
    left.plannedExecutorMinutes === right.plannedExecutorMinutes &&
    left.actualAuthorMinutes === right.actualAuthorMinutes &&
    left.actualExecutorMinutes === right.actualExecutorMinutes &&
    left.actualResponsibleMinutes === right.actualResponsibleMinutes &&
    left.clientTimeMinutes === right.clientTimeMinutes &&
    left.onProduction === right.onProduction &&
    left.onTest === right.onTest &&
    left.ourMistake === right.ourMistake &&
    left.urgent === right.urgent &&
    left.clientApproved === right.clientApproved &&
    left.workAfterUpdate === right.workAfterUpdate &&
    left.useForSite === right.useForSite &&
    left.billingDate === right.billingDate &&
    left.requiredDate === right.requiredDate &&
    left.requiredClientDate === right.requiredClientDate &&
    left.initialRequiredDate === right.initialRequiredDate &&
    left.appealDate === right.appealDate &&
    left.cancellationReason === right.cancellationReason &&
    stringListEquals(left.callLinks, right.callLinks) &&
    workLinesEqual(left.workLines, right.workLines) &&
    left.sourceUrl === right.sourceUrl &&
    left.sourceNumber === right.sourceNumber &&
    left.sourceUuid === right.sourceUuid
  );
}

// ---------------------------------------------------------------------------
// Payment eligibility (derived, never a second mutable register)
// ---------------------------------------------------------------------------

// START_CONTRACT: deriveTaskPaymentEligibility
// INPUTS: A task and the responsible employee's trainee flag.
// OUTPUTS: The derived ЗадачиДляОплаты state: eligible for Сделано/Закрыто (with the exact minute
//          fields and curator minutes equal to client minutes for a trainee responsible), cleared
//          otherwise and for deleted tasks.
// ERRORS: None.
// END_CONTRACT: deriveTaskPaymentEligibility
export function deriveTaskPaymentEligibility(
  task: Task,
  responsibleIsTrainee: boolean,
): TaskPaymentEligibility {
  const eligible =
    !task.isDeleted &&
    (task.status === TASK_STATUS_DONE || task.status === TASK_STATUS_CLOSED);
  const reason: TaskPaymentReason = task.isDeleted
    ? "SOFT_DELETED"
    : task.status === TASK_STATUS_DONE
      ? "ELIGIBLE_DONE"
      : task.status === TASK_STATUS_CLOSED
        ? "ELIGIBLE_CLOSED"
        : "NOT_PAYABLE_STATUS";
  return Object.freeze({
    eligible,
    reason,
    clientMinutes: task.clientTimeMinutes.toString(),
    authorActualMinutes: task.actualAuthorMinutes.toString(),
    executorActualMinutes: task.actualExecutorMinutes.toString(),
    responsibleActualMinutes: task.actualResponsibleMinutes.toString(),
    curatorActualMinutes: eligible && responsibleIsTrainee
      ? task.clientTimeMinutes.toString()
      : "0",
    updatedAt: task.updatedAt,
  });
}

// ---------------------------------------------------------------------------
// History snapshot
// ---------------------------------------------------------------------------

const HISTORY_CONTENT_KEYS: readonly (keyof TaskContent)[] = Object.freeze([
  "clientId",
  "rfcId",
  "projectId",
  "systemId",
  "databaseId",
  "name",
  "description",
  "descriptionForTask",
  "finalComment",
  "internalFinalComment",
  "descriptionForLuvr",
  "descriptionForRelease",
  "type",
  "consultationType",
  "priority",
  "authorId",
  "responsibleEmployeeId",
  "executorEmployeeId",
  "initiatorId",
  "plannedResponsibleMinutes",
  "plannedExecutorMinutes",
  "actualAuthorMinutes",
  "actualExecutorMinutes",
  "actualResponsibleMinutes",
  "clientTimeMinutes",
  "onProduction",
  "onTest",
  "ourMistake",
  "urgent",
  "clientApproved",
  "workAfterUpdate",
  "useForSite",
  "billingDate",
  "requiredDate",
  "requiredClientDate",
  "initialRequiredDate",
  "appealDate",
  "cancellationReason",
  "callLinks",
  "workLines",
  "sourceUrl",
  "sourceNumber",
  "sourceUuid",
]);

function snapshotTask(task: Task): TaskHistorySnapshot {
  const content = contentOf(task);
  const snapshot: Record<string, unknown> = {};
  for (const key of HISTORY_CONTENT_KEYS) {
    if (
      key === "plannedResponsibleMinutes" ||
      key === "plannedExecutorMinutes" ||
      key === "actualAuthorMinutes" ||
      key === "actualExecutorMinutes" ||
      key === "actualResponsibleMinutes" ||
      key === "clientTimeMinutes"
    ) {
      snapshot[key] = (content[key] as bigint).toString();
    } else if (key === "callLinks") {
      snapshot[key] = Object.freeze(
        content.callLinks.map((link) =>
          Object.freeze({
            ...link,
            durationMinutes: link.durationMinutes.toString(),
          }),
        ),
      );
    } else if (key === "workLines") {
      snapshot[key] = Object.freeze(
        content.workLines.map((line) =>
          Object.freeze({
            ...line,
            quantity: line.quantity.toString(),
            minutes: line.minutes.toString(),
          }),
        ),
      );
    } else {
      snapshot[key] = content[key];
    }
  }
  snapshot["status"] = task.status;
  snapshot["previousStatus"] = task.previousStatus;
  snapshot["statusDate"] = task.statusDate;
  snapshot["executorHandoverDate"] = task.executorHandoverDate;
  snapshot["executionDate"] = task.executionDate;
  snapshot["acceptanceDate"] = task.acceptanceDate;
  snapshot["testApprovalDate"] = task.testApprovalDate;
  snapshot["clientHandoverDate"] = task.clientHandoverDate;
  snapshot["decisionDate"] = task.decisionDate;
  snapshot["cancelDate"] = task.cancelDate;
  return Object.freeze(snapshot) as unknown as TaskHistorySnapshot;
}

// ---------------------------------------------------------------------------
// Projections
// ---------------------------------------------------------------------------

// START_CONTRACT: buildTaskView
// INPUTS: A validated actor, a repository-loaded task and the derived payment eligibility.
// OUTPUTS: Frozen permission-projected view; client actors receive no internal comments, payroll-
//          adjacent minutes, billing, assignment or migration fields and every withheld field is
//          named in redactedFields.
// ERRORS: None; authorization happened before projection.
// END_CONTRACT: buildTaskView
// START_BLOCK_TASK_VIEW
export function buildTaskView(
  actor: TaskActor,
  task: Task,
  paymentEligibility?: TaskPaymentEligibility,
): TaskView {
  const redacted: string[] = [];
  const internalFields: {
    -readonly [TKey in keyof TaskView]?: TaskView[TKey];
  } = {};
  if (actor.kind === "client") {
    redacted.push(
      "previousStatus",
      "databaseId",
      "descriptionForTask",
      "internalFinalComment",
      "descriptionForLuvr",
      "descriptionForRelease",
      "authorId",
      "responsibleEmployeeId",
      "executorEmployeeId",
      "initiatorId",
      "plannedResponsibleMinutes",
      "plannedExecutorMinutes",
      "actualAuthorMinutes",
      "actualExecutorMinutes",
      "actualResponsibleMinutes",
      "onProduction",
      "onTest",
      "ourMistake",
      "urgent",
      "clientApproved",
      "workAfterUpdate",
      "useForSite",
      "billingDate",
      "initialRequiredDate",
      "appealDate",
      "cancellationReason",
      "callLinks",
      "workLines",
      "sourceUrl",
      "sourceNumber",
      "sourceUuid",
      "executorHandoverDate",
      "testApprovalDate",
      "decisionDate",
      "paymentEligibility",
    );
  } else {
    internalFields.previousStatus = task.previousStatus;
    internalFields.databaseId = task.databaseId;
    internalFields.descriptionForTask = task.descriptionForTask;
    if (canReadInternalComment(actor)) {
      internalFields.internalFinalComment = task.internalFinalComment;
    } else {
      redacted.push("internalFinalComment");
    }
    internalFields.descriptionForLuvr = task.descriptionForLuvr;
    internalFields.descriptionForRelease = task.descriptionForRelease;
    internalFields.authorId = task.authorId;
    internalFields.responsibleEmployeeId = task.responsibleEmployeeId;
    internalFields.executorEmployeeId = task.executorEmployeeId;
    internalFields.initiatorId = task.initiatorId;
    internalFields.plannedResponsibleMinutes =
      task.plannedResponsibleMinutes.toString();
    internalFields.plannedExecutorMinutes = task.plannedExecutorMinutes.toString();
    internalFields.actualAuthorMinutes = task.actualAuthorMinutes.toString();
    internalFields.actualExecutorMinutes = task.actualExecutorMinutes.toString();
    internalFields.actualResponsibleMinutes =
      task.actualResponsibleMinutes.toString();
    internalFields.onProduction = task.onProduction;
    internalFields.onTest = task.onTest;
    internalFields.ourMistake = task.ourMistake;
    internalFields.urgent = task.urgent;
    internalFields.clientApproved = task.clientApproved;
    internalFields.workAfterUpdate = task.workAfterUpdate;
    internalFields.useForSite = task.useForSite;
    internalFields.billingDate = task.billingDate;
    internalFields.initialRequiredDate = task.initialRequiredDate;
    internalFields.appealDate = task.appealDate;
    internalFields.cancellationReason = task.cancellationReason;
    internalFields.callLinks = Object.freeze(
      task.callLinks.map((link) =>
        Object.freeze({
          ...link,
          durationMinutes: link.durationMinutes.toString(),
        }),
      ),
    );
    internalFields.workLines = Object.freeze(
      task.workLines.map((line) =>
        Object.freeze({
          ...line,
          quantity: line.quantity.toString(),
          minutes: line.minutes.toString(),
        }),
      ),
    );
    internalFields.sourceUrl = task.sourceUrl;
    internalFields.sourceNumber = task.sourceNumber;
    internalFields.sourceUuid = task.sourceUuid;
    internalFields.executorHandoverDate = task.executorHandoverDate;
    internalFields.testApprovalDate = task.testApprovalDate;
    internalFields.decisionDate = task.decisionDate;
    if (paymentEligibility !== undefined) {
      internalFields.paymentEligibility = paymentEligibility;
    }
  }
  return Object.freeze({
    id: task.id,
    clientId: task.clientId,
    rfcId: task.rfcId,
    projectId: task.projectId,
    systemId: task.systemId,
    name: task.name,
    description: task.description,
    status: task.status,
    statusDate: task.statusDate,
    priority: task.priority,
    type: task.type,
    consultationType: task.consultationType,
    requiredDate: task.requiredDate,
    requiredClientDate: task.requiredClientDate,
    clientTimeMinutes: task.clientTimeMinutes.toString(),
    finalComment: task.finalComment,
    acceptanceDate: task.acceptanceDate,
    executionDate: task.executionDate,
    clientHandoverDate: task.clientHandoverDate,
    cancelDate: task.cancelDate,
    version: task.version,
    isDeleted: task.isDeleted,
    deletedAt: task.deletedAt,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    ...internalFields,
    redactedFields: Object.freeze(redacted),
  });
}
// END_BLOCK_TASK_VIEW

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

function validationViolation(
  code: TaskValidationCode,
  field: string,
  message: string,
): TaskValidationViolation {
  return Object.freeze({ code, field, message });
}

function requireCallLinkConflicts(
  value: unknown,
): readonly TaskCallLinkConflict[] {
  if (value === undefined || value === null) {
    return Object.freeze([]);
  }
  if (!Array.isArray(value)) {
    failInvalid("evidence.callLinkConflicts", "must be an array.");
  }
  const conflicts: TaskCallLinkConflict[] = [];
  for (const [index, raw] of value.entries()) {
    const record = requirementRecord(raw, `evidence.callLinkConflicts[${index}]`);
    conflicts.push(
      Object.freeze({
        callId: requireId(record["callId"], "callLinkConflicts.callId"),
        taskId: requireId(record["taskId"], "callLinkConflicts.taskId"),
      }),
    );
  }
  return Object.freeze(conflicts);
}

function requireNullableBoolean(value: unknown, field: string): boolean | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireBoolean(value, field);
}

function requireNullableEnumText(
  value: unknown,
  field: string,
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireBoundedString(value, field, MAX_ID_LENGTH);
}

/**
 * Document.Задача validation policy. Every rule below is copied from the active
 * object-module or form code; commented-out rules are intentionally absent and
 * documented in TASK_PARITY_NOTES.
 */
// START_CONTRACT: createTaskValidationPolicy
// INPUTS: Optional safe logger.
// OUTPUTS: A pure policy reproducing the active Document.Задача fill, client-time, administration-
//          total, unique-call, basis-status and financial-approval rules as typed violations.
// ERRORS: TASKMANAGEMENT_INVALID_INPUT for malformed requests; assert() throws
//         TASKMANAGEMENT_VALIDATION_FAILED with every violation.
// END_CONTRACT: createTaskValidationPolicy
// START_BLOCK_VALIDATE_STATUS
export function createTaskValidationPolicy(
  options: { readonly logger?: DatabaseLogger } = {},
): TaskValidationPolicy {
  const safeLogger =
    options.logger === undefined
      ? Object.freeze({ info: () => undefined })
      : resolveLogger(options.logger);

  const validate = (request: TaskValidationRequest): TaskValidationResult => {
    const record = requirementRecord(request, "request");
    const content = record["content"] as unknown as TaskContent;
    const status = requireTaskStatus(record["status"], "status");
    const actorKind = record["actorKind"];
    if (actorKind !== "internal" && actorKind !== "client") {
      failInvalid("actorKind", "must be internal or client.");
    }
    const actorFullRights = requireBoolean(
      record["actorFullRights"],
      "actorFullRights",
    );
    const evidenceRecord = requirementRecord(record["evidence"], "evidence");
    const projectFinancialApproved = requireNullableBoolean(
      evidenceRecord["projectFinancialApproved"],
      "evidence.projectFinancialApproved",
    );
    const rfcStatus = requireNullableEnumText(
      evidenceRecord["rfcStatus"],
      "evidence.rfcStatus",
    );
    const projectStatus = requireNullableEnumText(
      evidenceRecord["projectStatus"],
      "evidence.projectStatus",
    );
    const callLinkConflicts = requireCallLinkConflicts(
      evidenceRecord["callLinkConflicts"],
    );
    logSafely(
      safeLogger,
      "info",
      `${TASK_LOG_MARKERS.validateStatus} Task status validation evaluated.`,
    );

    const violations: TaskValidationViolation[] = [];
    const requireField = (
      field: keyof TaskContent,
      value: unknown,
      label: string,
    ): void => {
      if (value === null || value === undefined || value === "") {
        violations.push(
          validationViolation(
            "REQUIRED_FIELD",
            field,
            `${label} is required by Document.Задача fill checking.`,
          ),
        );
      }
    };

    // Аннулирована clears every other check and requires the cancellation cause.
    if (status === TASK_STATUS_CANCELLED) {
      requireField(
        "cancellationReason",
        content.cancellationReason,
        "cancellationReason (Причина)",
      );
      return freezeValidation(violations);
    }

    // Клиент is required for every non-cancelled status (form 403-409).
    requireField("clientId", content.clientId, "clientId (Клиент)");

    const clientDraftExempt = actorKind === "client" && status === TASK_STATUS_DRAFT;
    if (status !== TASK_STATUS_PLACEMENT) {
      if (!clientDraftExempt) {
        requireField("initiatorId", content.initiatorId, "initiatorId (Инициатор)");
        requireField(
          "executorEmployeeId",
          content.executorEmployeeId,
          "executorEmployeeId (Исполнитель)",
        );
        requireField(
          "responsibleEmployeeId",
          content.responsibleEmployeeId,
          "responsibleEmployeeId (Ответственный)",
        );
        requireField("priority", content.priority, "priority (Приоритет)");
        requireField("type", content.type, "type (ТипЗадачи)");
        requireField("requiredDate", content.requiredDate, "requiredDate (ТребуемаяДата)");
        if (content.plannedResponsibleMinutes <= 0n) {
          violations.push(
            validationViolation(
              "REQUIRED_FIELD",
              "plannedResponsibleMinutes",
              "plannedResponsibleMinutes (ВремяПланОтветственного) must be positive.",
            ),
          );
        }
        if (content.plannedExecutorMinutes <= 0n) {
          violations.push(
            validationViolation(
              "REQUIRED_FIELD",
              "plannedExecutorMinutes",
              "plannedExecutorMinutes (ВремяПланИсполнителя) must be positive.",
            ),
          );
        }
      }
      const descriptionEmpty = content.description.trim().length === 0;
      if (descriptionEmpty) {
        violations.push(
          validationViolation(
            "REQUIRED_FIELD",
            "description",
            "description (Описание) is required outside the placement status.",
          ),
        );
      }
      if (!clientDraftExempt) {
        requireField("systemId", content.systemId, "systemId (Система)");
        if (content.type === "Разработка" || content.type === "Другое") {
          requireField("databaseId", content.databaseId, "databaseId (База)");
        }
      }
    }

    // Client-role form rule: a client always fills the system (443-445). The
    // non-draft branches above already required it once.
    if (
      actorKind === "client" &&
      (status === TASK_STATUS_PLACEMENT || status === TASK_STATUS_DRAFT)
    ) {
      requireField("systemId", content.systemId, "systemId (Система)");
    }

    if (status === TASK_STATUS_IN_WORK) {
      if (
        content.responsibleEmployeeId !== null &&
        content.responsibleEmployeeId !== content.executorEmployeeId &&
        (content.descriptionForTask === null ||
          content.descriptionForTask.trim().length === 0)
      ) {
        violations.push(
          validationViolation(
            "REQUIRED_FIELD",
            "descriptionForTask",
            "descriptionForTask (ОписаниеЗадачи) is required when the responsible differs from the executor.",
          ),
        );
      }
    }

    const requiresClientTime = (TASK_STATUSES_REQUIRING_CLIENT_TIME as readonly string[])
      .includes(status);
    const requiresResponsibleActual = (
      TASK_STATUSES_REQUIRING_RESPONSIBLE_ACTUAL as readonly string[]
    ).includes(status);

    if (requiresClientTime) {
      if (!content.ourMistake && content.clientTimeMinutes <= 0n) {
        violations.push(
          validationViolation(
            "CLIENT_TIME_REQUIRED",
            "clientTimeMinutes",
            "clientTimeMinutes (ВремяДляКлиента) is required unless НашаОшибка is set.",
          ),
        );
      }
      if (content.actualExecutorMinutes <= 0n) {
        violations.push(
          validationViolation(
            "REQUIRED_FIELD",
            "actualExecutorMinutes",
            "actualExecutorMinutes (ВремяФактИсполнителя) is required.",
          ),
        );
      }
      if (content.billingDate === null) {
        violations.push(
          validationViolation(
            "REQUIRED_FIELD",
            "billingDate",
            "billingDate (БилинговаяДата) is required.",
          ),
        );
      }
      if (
        !actorFullRights &&
        !content.ourMistake &&
        content.clientTimeMinutes <
          content.actualExecutorMinutes + content.actualResponsibleMinutes
      ) {
        violations.push(
          validationViolation(
            "CLIENT_TIME_BELOW_ACTUAL",
            "clientTimeMinutes",
            "clientTimeMinutes must not be below the actual executor and responsible time.",
          ),
        );
      }
    }
    if (requiresResponsibleActual && content.actualResponsibleMinutes <= 0n) {
      violations.push(
        validationViolation(
          "REQUIRED_FIELD",
          "actualResponsibleMinutes",
          "actualResponsibleMinutes (ВремяФактОтвественного) is required.",
        ),
      );
    }
    if (status === TASK_STATUS_DONE) {
      if (
        content.descriptionForLuvr === null ||
        content.descriptionForLuvr.trim().length === 0
      ) {
        violations.push(
          validationViolation(
            "REQUIRED_FIELD",
            "descriptionForLuvr",
            "descriptionForLuvr (ОписаниеДляЛУВР) is required for Сделано.",
          ),
        );
      }
      if (content.actualAuthorMinutes <= 0n) {
        violations.push(
          validationViolation(
            "REQUIRED_FIELD",
            "actualAuthorMinutes",
            "actualAuthorMinutes (ВремяФактАвтора) is required for Сделано.",
          ),
        );
      }
      if (
        !actorFullRights &&
        content.clientTimeMinutes !==
          content.actualAuthorMinutes +
            content.actualExecutorMinutes +
            content.actualResponsibleMinutes
      ) {
        violations.push(
          validationViolation(
            "CLIENT_TIME_MISMATCH",
            "clientTimeMinutes",
            "clientTimeMinutes must equal the author, responsible and executor actual time.",
          ),
        );
      }
    } else if (
      status === TASK_STATUS_VERIFIED &&
      content.clientTimeMinutes > 0n &&
      !actorFullRights &&
      content.clientTimeMinutes !==
        content.actualAuthorMinutes +
          content.actualExecutorMinutes +
          content.actualResponsibleMinutes
    ) {
      violations.push(
        validationViolation(
          "CLIENT_TIME_MISMATCH",
          "clientTimeMinutes",
          "clientTimeMinutes must equal the author, responsible and executor actual time.",
        ),
      );
    }
    if (
      content.clientTimeMinutes > 0n &&
      !content.ourMistake &&
      content.clientTimeMinutes % 15n !== 0n
    ) {
      violations.push(
        validationViolation(
          "CLIENT_TIME_NOT_QUARTER_HOUR",
          "clientTimeMinutes",
          "clientTimeMinutes must be a multiple of 15 minutes.",
        ),
      );
    }

    // Администрирование: client time must equal the Работы total (398-400).
    if (content.type === "Администрирование") {
      let total = 0n;
      for (const line of content.workLines) {
        total += line.minutes;
      }
      if (content.clientTimeMinutes !== total) {
        violations.push(
          validationViolation(
            "ADMIN_WORK_TOTAL_MISMATCH",
            "clientTimeMinutes",
            "clientTimeMinutes must equal the total time of the Работы tabular section.",
          ),
        );
      }
    }

    // Unique telephone-call link for Консультация/Звонок (239-256).
    if (
      content.type === "Консультация" &&
      content.consultationType === "Звонок" &&
      callLinkConflicts.length > 0
    ) {
      violations.push(
        validationViolation(
          "DUPLICATE_CALL_LINK",
          "callLinks",
          "A telephone call is already linked to another task.",
        ),
      );
    }

    // Basis RFC status gates (263-265, 303-313).
    if (rfcStatus !== null) {
      const closedRfc =
        rfcStatus === "Закрыт" ||
        rfcStatus === "Аннулирован" ||
        rfcStatus === "Сделан";
      if (
        !actorFullRights &&
        status !== TASK_STATUS_CANCELLED &&
        closedRfc
      ) {
        violations.push(
          validationViolation(
            "BASIS_RFC_STATUS",
            "rfcId",
            "The basis RFC is closed, cancelled or done; only Аннулирована may be written.",
          ),
        );
      }
      if (status !== TASK_STATUS_PLACEMENT && status !== TASK_STATUS_CANCELLED) {
        if (rfcStatus === "ВПостановке" || rfcStatus === "Отложен") {
          violations.push(
            validationViolation(
              "BASIS_RFC_STATUS",
              "rfcId",
              "The basis RFC is still in placement or postponed.",
            ),
          );
        }
      }
    }

    // ПередЗаписью 235-237: Аналитика/Разработка may not use a project as basis.
    if (
      (content.type === "Аналитика" || content.type === "Разработка") &&
      content.projectId !== null &&
      content.rfcId === null
    ) {
      violations.push(
        validationViolation(
          "BASIS_DOCUMENT_TYPE",
          "projectId",
          "ТипЗадачи Аналитика/Разработка may not use a project as its basis.",
        ),
      );
    }

    // Basis project status gate (448-455).
    if (projectStatus !== null && status !== TASK_STATUS_PLACEMENT) {
      if (
        projectStatus === "Закрыт" ||
        projectStatus === "Расторгнут" ||
        projectStatus === "Сдан"
      ) {
        violations.push(
          validationViolation(
            "BASIS_PROJECT_STATUS",
            "projectId",
            "The basis project must not be closed, cancelled or delivered.",
          ),
        );
      }
    }

    // Financial-approval gate (298-300).
    if (
      projectFinancialApproved === false &&
      status !== TASK_STATUS_PLACEMENT
    ) {
      violations.push(
        validationViolation(
          "PROJECT_FINANCIAL_APPROVAL",
          "projectId",
          "The selected project is not approved by the fin-controller.",
        ),
      );
    }

    return freezeValidation(violations);
  };

  const assert = (request: TaskValidationRequest): TaskValidationResult => {
    const result = validate(request);
    if (!result.ok) {
      failValidation(result.violations);
    }
    return result;
  };

  return Object.freeze({ validate, assert });
}
// END_BLOCK_VALIDATE_STATUS

function freezeValidation(
  violations: readonly TaskValidationViolation[],
): TaskValidationResult {
  const frozen = Object.freeze([...violations]);
  return Object.freeze({ ok: frozen.length === 0, violations: frozen });
}

// ---------------------------------------------------------------------------
// Status policy
// ---------------------------------------------------------------------------

function lifecycleCopy(current: Task): {
  -readonly [TKey in keyof TaskLifecycleDates]: TaskLifecycleDates[TKey];
} {
  return {
    statusDate: current.statusDate,
    executorHandoverDate: current.executorHandoverDate,
    executionDate: current.executionDate,
    acceptanceDate: current.acceptanceDate,
    testApprovalDate: current.testApprovalDate,
    clientHandoverDate: current.clientHandoverDate,
    decisionDate: current.decisionDate,
    cancelDate: current.cancelDate,
  };
}

/**
 * Task status policy. The dump defines no transition matrix: any non-posted
 * status may move to any canonical status when validation passes. Сделано and
 * Аннулирована are posted and locked, and every transition applies the manager
 * module's date side effects (ManagerModule.bsl 2-83).
 */
// START_CONTRACT: createTaskStatusPolicy
// INPUTS: Optional safe logger.
// OUTPUTS: A pure policy exposing evaluate(), assert() and apply(); it reproduces the posting lock
//          and the status-change date side effects without inventing statuses or transitions.
// ERRORS: TASKMANAGEMENT_INVALID_TRANSITION for a post-locked change; TASKMANAGEMENT_POLICY_VIOLATION
//         for a soft-deleted task; TASKMANAGEMENT_INVALID_INPUT for malformed requests.
// END_CONTRACT: createTaskStatusPolicy
export function createTaskStatusPolicy(
  options: { readonly logger?: DatabaseLogger } = {},
): TaskStatusPolicy {
  const safeLogger =
    options.logger === undefined
      ? Object.freeze({ info: () => undefined })
      : resolveLogger(options.logger);

  const evaluate = (
    current: Task,
    requestedStatus: TaskStatus,
    now: UtcTimestamp,
  ): TaskTransitionDecision => {
    const exactNow = requireTimestamp(now, "now");
    const exactRequested = requireTaskStatus(requestedStatus, "requestedStatus");
    const dates = lifecycleCopy(current);
    const deny = (
      code: "POSTED_LOCKED" | "TASK_DELETED",
      reasons: readonly string[],
    ): TaskTransitionDecision =>
      Object.freeze({
        allowed: false,
        code,
        currentStatus: current.status,
        requestedStatus: exactRequested,
        targetStatus: current.status,
        statusDateChanges: false,
        dates: Object.freeze(lifecycleCopy(current)),
        billingDate: current.billingDate,
        clearCancellationReason: false,
        reasons: Object.freeze([...reasons]),
      });

    if (current.isDeleted) {
      return deny("TASK_DELETED", ["A soft-deleted task cannot change status."]);
    }
    const changed = exactRequested !== current.status;
    if (
      changed &&
      (TASK_POSTED_STATUSES as readonly string[]).includes(current.status)
    ) {
      return deny("POSTED_LOCKED", [
        "A posted task cannot be re-posted or changed without unposting it first.",
      ]);
    }
    if (!changed) {
      return Object.freeze({
        allowed: true,
        code: "STATUS_UNCHANGED",
        currentStatus: current.status,
        requestedStatus: exactRequested,
        targetStatus: current.status,
        statusDateChanges: false,
        dates: Object.freeze(lifecycleCopy(current)),
        billingDate: current.billingDate,
        clearCancellationReason: false,
        reasons: Object.freeze([]),
      });
    }

    // ManagerModule.bsl 2-83: status-change date side effects.
    dates.statusDate = exactNow;
    let billingDate = current.billingDate;
    switch (exactRequested) {
      case TASK_STATUS_CLOSED:
        dates.decisionDate = exactNow;
        billingDate = current.billingDate ?? exactNow;
        break;
      case TASK_STATUS_DONE:
        dates.acceptanceDate = exactNow;
        dates.decisionDate = null;
        billingDate = current.billingDate ?? exactNow;
        break;
      case TASK_STATUS_TEST_APPROVED:
        dates.testApprovalDate = exactNow;
        dates.decisionDate = null;
        dates.acceptanceDate = null;
        billingDate = null;
        break;
      case TASK_STATUS_AT_CLIENT:
        dates.clientHandoverDate = exactNow;
        dates.decisionDate = null;
        dates.acceptanceDate = null;
        dates.testApprovalDate = null;
        billingDate = null;
        break;
      case TASK_STATUS_TESTING:
        dates.executionDate = exactNow;
        dates.decisionDate = null;
        dates.acceptanceDate = null;
        dates.testApprovalDate = null;
        dates.clientHandoverDate = null;
        billingDate = null;
        break;
      case TASK_STATUS_IN_WORK:
        dates.executorHandoverDate = exactNow;
        dates.executionDate = null;
        dates.decisionDate = null;
        dates.acceptanceDate = null;
        dates.testApprovalDate = null;
        dates.clientHandoverDate = null;
        billingDate = null;
        break;
      case TASK_STATUS_CANCELLED:
        dates.cancelDate = exactNow;
        break;
      case TASK_STATUS_PLACEMENT:
        dates.executionDate = null;
        dates.decisionDate = null;
        dates.acceptanceDate = null;
        dates.testApprovalDate = null;
        dates.clientHandoverDate = null;
        dates.executorHandoverDate = null;
        billingDate = null;
        break;
      default:
        break;
    }
    return Object.freeze({
      allowed: true,
      code: "STATUS_CHANGE",
      currentStatus: current.status,
      requestedStatus: exactRequested,
      targetStatus: exactRequested,
      statusDateChanges: true,
      dates: Object.freeze(dates),
      billingDate,
      clearCancellationReason: exactRequested !== TASK_STATUS_CANCELLED,
      reasons: Object.freeze([]),
    });
  };

  const assert = (
    current: Task,
    requestedStatus: TaskStatus,
    now: UtcTimestamp,
  ): TaskTransitionDecision => {
    const decision = evaluate(current, requestedStatus, now);
    if (decision.allowed) {
      return decision;
    }
    if (decision.code === "POSTED_LOCKED") {
      failInvalidTransition("POSTED_LOCKED");
    }
    if (decision.code === "TASK_DELETED") {
      failPolicy(
        "A soft-deleted task cannot change status.",
        "taskId",
        "TASK_DELETED",
      );
    }
    failInvalidTransition(decision.code);
  };

  const apply = (
    current: Task,
    requestedStatus: TaskStatus,
    now: UtcTimestamp,
  ): TaskTransitionDecision => {
    // START_BLOCK_APPLY_TRANSITION
    const decision = assert(current, requestedStatus, now);
    logSafely(
      safeLogger,
      "info",
      `${TASK_LOG_MARKERS.applyTransition} Task status transition applied.`,
    );
    logSafely(
      safeLogger,
      "info",
      `${TASK_LOG_MARKERS.parityNotes} Task parity contradictions documented.`,
    );
    return decision;
    // END_BLOCK_APPLY_TRANSITION
  };

  return Object.freeze({ evaluate, assert, apply });
}

// ---------------------------------------------------------------------------
// History service
// ---------------------------------------------------------------------------

export interface TaskHistoryReader {
  readonly list: (
    actor: TaskActor,
    taskId: string,
  ) => Promise<readonly TaskHistoryEntry[]>;
}

export interface TaskHistoryService extends TaskHistoryReader {
  readonly append: (
    request: TaskHistoryAppendRequest,
  ) => Promise<TaskHistoryEntry>;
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

// START_CONTRACT: createTaskHistoryService
// INPUTS: The injected runtime (clock, logger, id generator) and the transaction manager.
// OUTPUTS: Append-only revision history used inside write transactions plus an authorized reader.
// ERRORS: TASKMANAGEMENT_NOT_FOUND for unknown tasks and the usual typed authorization errors on read.
// END_CONTRACT: createTaskHistoryService
export function createTaskHistoryService(options: {
  readonly transactions: TaskTransactionManager;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly idGenerator: IdGenerator;
}): TaskHistoryService {
  const runtime = Object.freeze({
    transactions: options.transactions,
    clock: options.clock,
    logger: resolveLogger(options.logger),
    idGenerator: options.idGenerator,
  });

  const append = async (
    request: TaskHistoryAppendRequest,
  ): Promise<TaskHistoryEntry> => {
    const existing = await request.transaction.history.listByTask(
      request.task.tenantId,
      request.task.id,
    );
    const entry: TaskHistoryEntry = Object.freeze({
      id: nextId(runtime),
      tenantId: request.task.tenantId,
      taskId: request.task.id,
      revision: existing.length + 1,
      version: request.task.version,
      operation: request.operation,
      beforeStatus: request.beforeStatus,
      afterStatus: request.task.status,
      actorId: request.actorId,
      occurredAt: request.occurredAt,
      snapshot: snapshotTask(request.task),
      paymentEligibility: request.paymentEligibility,
    });
    // START_BLOCK_APPEND_SNAPSHOT
    logSafely(
      runtime.logger,
      "info",
      `${TASK_LOG_MARKERS.appendSnapshot} Task history snapshot appended.`,
    );
    await request.transaction.history.append(entry);
    // END_BLOCK_APPEND_SNAPSHOT
    return entry;
  };

  // START_CONTRACT: TaskHistoryService.list
  // INPUTS: An internal actor that may read the task (the history register is internal-only).
  // OUTPUTS: Revision-ordered immutable snapshots; append stays inside the write transaction.
  // ERRORS: POLICY_VIOLATION for client actors, NOT_FOUND and the task-read authorization errors.
  // END_CONTRACT: TaskHistoryService.list
  const list = async (
    actor: TaskActor,
    taskId: string,
  ): Promise<readonly TaskHistoryEntry[]> => {
    const exactActor = requireActor(actor);
    if (exactActor.kind === "client") {
      failPolicy(
        "Client actors may not read the task history.",
        "permission",
        "history-internal",
      );
    }
    const exactTaskId = requireId(taskId, "taskId");
    return runInTransaction(runtime, async (transaction) => {
      const task = await requireTask(transaction, exactTaskId);
      assertCanReadTask(exactActor, task);
      const entries = await transaction.history.listByTask(task.tenantId, task.id);
      logSafely(
        runtime.logger,
        "info",
        `${TASK_LOG_MARKERS.readHistory} Task history read.`,
      );
      return Object.freeze(
        [...entries].sort((left, right) => left.revision - right.revision),
      );
    });
  };

  return Object.freeze({ append, list });
}

// ---------------------------------------------------------------------------
// Runtime helpers
// ---------------------------------------------------------------------------

interface TaskRuntime {
  readonly transactions: TaskTransactionManager;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly idGenerator: IdGenerator;
  readonly numbers: TaskNumberAllocator;
  readonly rfcs: TaskRfcPort;
  readonly projects: TaskProjectPort;
  readonly clients: TaskClientPort;
  readonly employees: TaskEmployeePort;
  readonly clientEmployees: TaskClientEmployeePort;
  readonly systems: TaskSystemPort;
  readonly references: TaskReferencePort;
}

function currentTimestamp(clock: Clock): UtcTimestamp {
  return toUtcTimestamp(clock.now());
}

function nextId(runtime: { readonly idGenerator: IdGenerator }): string {
  return requireId(runtime.idGenerator(), "id");
}

async function runInTransaction<TResult>(
  runtime: { readonly transactions: TaskTransactionManager },
  operation: (transaction: TaskTransaction) => Promise<TResult>,
): Promise<TResult> {
  try {
    return await runtime.transactions.run(operation);
  } catch (error) {
    if (error instanceof TaskManagementError) {
      throw error;
    }
    throw new TaskManagementError(
      "TASKMANAGEMENT_TRANSACTION_FAILED",
      "The task transaction failed.",
      { cause: error },
    );
  }
}

async function requireTask(
  transaction: TaskTransaction,
  taskId: string,
): Promise<Task> {
  const task = await transaction.tasks.findById(taskId);
  if (task === null) {
    failNotFound("task");
  }
  return task;
}

async function requireRfc(
  runtime: TaskRuntime,
  tenantId: string,
  rfcId: string,
): Promise<TaskRfcReference> {
  const rfc = await runtime.rfcs.get({ tenantId, rfcId });
  if (rfc === null) {
    failUnknownReference("rfcId", "RFC");
  }
  return rfc;
}

async function requireProject(
  runtime: TaskRuntime,
  tenantId: string,
  projectId: string,
): Promise<TaskProjectReference> {
  const project = await runtime.projects.get({ tenantId, projectId });
  if (project === null) {
    failUnknownReference("projectId", "project");
  }
  return project;
}

async function requireSystemTeam(
  runtime: TaskRuntime,
  tenantId: string,
  systemId: string,
): Promise<TaskSystemTeamReference> {
  const system = await runtime.systems.get({ tenantId, systemId });
  if (system === null) {
    failUnknownReference("systemId", "system");
  }
  return system;
}

async function allocateNumber(
  runtime: TaskRuntime,
  tenantId: string,
): Promise<string> {
  const allocated = await runtime.numbers.allocate({ tenantId });
  return requireSourceNumber(allocated);
}

async function isResponsibleTrainee(
  runtime: TaskRuntime,
  tenantId: string,
  responsibleEmployeeId: string | null,
): Promise<boolean> {
  if (responsibleEmployeeId === null) {
    return false;
  }
  const employee = await runtime.employees.get({
    tenantId,
    employeeId: responsibleEmployeeId,
  });
  return employee?.isTrainee === true;
}

async function assertContentReferences(
  runtime: TaskRuntime,
  tenantId: string,
  content: TaskContent,
): Promise<void> {
  if (
    !(await runtime.clients.exists({ tenantId, clientId: content.clientId }))
  ) {
    failUnknownReference("clientId", "counterparty");
  }
  if (content.systemId !== null) {
    await requireSystemTeam(runtime, tenantId, content.systemId);
  }
  if (content.databaseId !== null) {
    if (
      !(await runtime.references.exists({
        tenantId,
        kind: "database",
        id: content.databaseId,
      }))
    ) {
      failUnknownReference("databaseId", "database");
    }
  }
  const employeeIds = new Set<string>();
  if (content.responsibleEmployeeId !== null) {
    employeeIds.add(content.responsibleEmployeeId);
  }
  if (content.executorEmployeeId !== null) {
    employeeIds.add(content.executorEmployeeId);
  }
  for (const employeeId of employeeIds) {
    const employee = await runtime.employees.get({ tenantId, employeeId });
    if (employee === null) {
      failUnknownReference("employeeId", "employee");
    }
  }
  for (const link of content.callLinks) {
    if (!(await runtime.references.exists({ tenantId, kind: "call", id: link.callId }))) {
      failUnknownReference("callLinks.callId", "telephone call");
    }
    if (link.clientEmployeeId !== null) {
      if (
        !(await runtime.clientEmployees.exists({
          tenantId,
          clientEmployeeId: link.clientEmployeeId,
        }))
      ) {
        failUnknownReference("callLinks.clientEmployeeId", "client employee");
      }
    }
  }
  for (const line of content.workLines) {
    if (
      !(await runtime.references.exists({
        tenantId,
        kind: "workType",
        id: line.workTypeId,
      }))
    ) {
      failUnknownReference("workLines.workTypeId", "administration work type");
    }
  }
}

interface TaskWriteEvidence {
  readonly content: TaskContent;
  readonly project: TaskProjectReference | null;
  readonly rfc: TaskRfcReference | null;
  readonly projectFinancialApproved: boolean | null;
  readonly callLinkConflicts: readonly TaskCallLinkConflict[];
}

async function readWriteEvidence(
  runtime: TaskRuntime,
  transaction: TaskTransaction,
  tenantId: string,
  content: TaskContent,
  taskId: string | null,
): Promise<TaskWriteEvidence> {
  const rfc =
    content.rfcId === null
      ? null
      : await runtime.rfcs.get({ tenantId, rfcId: content.rfcId });
  if (content.rfcId !== null && rfc === null) {
    failUnknownReference("rfcId", "RFC");
  }
  const projectId = content.projectId ?? rfc?.projectId ?? null;
  const project =
    projectId === null
      ? null
      : await runtime.projects.get({ tenantId, projectId });
  if (projectId !== null && project === null) {
    failUnknownReference("projectId", "project");
  }
  if (rfc !== null && rfc.clientId !== content.clientId) {
    failInvalid(
      "clientId",
      "must match the client of the linked RFC (the form replaces it automatically).",
    );
  }
  if (project !== null && project.clientId !== content.clientId) {
    failInvalid(
      "clientId",
      "must match the client of the linked project (the form replaces it automatically).",
    );
  }
  const callIds = content.callLinks.map((link) => link.callId);
  const conflicts =
    callIds.length === 0
      ? Object.freeze([])
      : await transaction.tasks.findCallLinkOwners({
          tenantId,
          excludeTaskId: taskId,
          callIds,
        });
  return Object.freeze({
    content,
    project,
    rfc,
    projectFinancialApproved: project === null ? null : project.financialApproved,
    callLinkConflicts: Object.freeze([...conflicts]),
  });
}

function validationRequestFor(
  actor: TaskActor,
  status: TaskStatus,
  evidence: TaskWriteEvidence,
): TaskValidationRequest {
  return Object.freeze({
    content: evidence.content,
    status,
    actorKind: actor.kind,
    actorFullRights: isFullRights(actor),
    evidence: Object.freeze({
      projectFinancialApproved: evidence.projectFinancialApproved,
      rfcStatus: evidence.rfc?.status ?? null,
      projectStatus: evidence.project?.status ?? null,
      callLinkConflicts: Object.freeze([...evidence.callLinkConflicts]),
    }),
  });
}

async function appendEvent(
  runtime: TaskRuntime,
  transaction: TaskTransaction,
  task: Task,
  type: TaskDomainEventType,
  actorId: string,
  occurredAt: UtcTimestamp,
): Promise<TaskDomainEvent> {
  const event: TaskDomainEvent = Object.freeze({
    id: nextId(runtime),
    tenantId: task.tenantId,
    taskId: task.id,
    type,
    version: task.version,
    status: task.status,
    actorId,
    occurredAt,
  });
  await transaction.events.append(event);
  return event;
}

// ---------------------------------------------------------------------------
// Task service
// ---------------------------------------------------------------------------

export interface TaskService {
  readonly createFromRfc: (
    actor: TaskActor,
    input: CreateTaskFromRfcInput,
  ) => Promise<TaskWriteResult>;
  readonly createFromProject: (
    actor: TaskActor,
    input: CreateTaskFromProjectInput,
  ) => Promise<TaskWriteResult>;
  readonly copyTask: (
    actor: TaskActor,
    input: CopyTaskInput,
  ) => Promise<TaskWriteResult>;
  readonly createTask: (
    actor: TaskActor,
    input: CreateTaskInput,
  ) => Promise<TaskWriteResult>;
  readonly upsertTask: (
    actor: TaskActor,
    input: UpsertTaskInput,
  ) => Promise<TaskUpsertResult>;
  readonly updateTask: (
    actor: TaskActor,
    input: UpdateTaskInput,
  ) => Promise<TaskWriteResult>;
  readonly changeStatus: (
    actor: TaskActor,
    input: ChangeTaskStatusInput,
  ) => Promise<TaskStatusChangeResult>;
  readonly getTask: (actor: TaskActor, taskId: string) => Promise<TaskView>;
  readonly listTasks: (
    actor: TaskActor,
    options?: ListTasksOptions,
  ) => Promise<readonly TaskView[]>;
  readonly softDeleteTask: (
    actor: TaskActor,
    input: SoftDeleteTaskInput,
  ) => Promise<TaskWriteResult>;
}

/** Public accessor for the mutable content projection (adapters and tests). */
export function taskContentOf(task: Task): TaskContent {
  return contentOf(task);
}

function createTaskService(
  options: {
    readonly transactions: TaskTransactionManager;
    readonly clock: Clock;
    readonly logger: DatabaseLogger;
    readonly idGenerator: IdGenerator;
    readonly numbers: TaskNumberAllocator;
    readonly rfcs: TaskRfcPort;
    readonly projects: TaskProjectPort;
    readonly clients: TaskClientPort;
    readonly employees: TaskEmployeePort;
    readonly clientEmployees: TaskClientEmployeePort;
    readonly systems: TaskSystemPort;
    readonly references: TaskReferencePort;
  },
  validation: TaskValidationPolicy,
  statuses: TaskStatusPolicy,
  history: TaskHistoryService,
): TaskService {
  const runtime: TaskRuntime = Object.freeze({ ...options });

  const finishCreate = async (
    transaction: TaskTransaction,
    actor: TaskActor,
    task: Task,
    operation: TaskWriteOperation,
    creationMode: "from-rfc" | "from-project" | "copy" | "api",
    now: UtcTimestamp,
    responsibleIsTrainee: boolean,
  ): Promise<TaskWriteResult> => {
    if (task.sourceNumber !== null) {
      const duplicate = await transaction.tasks.findBySourceNumber(
        task.tenantId,
        task.sourceNumber,
      );
      if (duplicate !== null && duplicate.id !== task.id) {
        failDuplicateSource();
      }
    }
    await transaction.tasks.insert(task);
    const eligibility = deriveTaskPaymentEligibility(task, responsibleIsTrainee);
    logSafely(
      runtime.logger,
      "info",
      `${TASK_LOG_MARKERS.paymentEligibility} Task payment eligibility derived.`,
    );
    const entry = await history.append({
      transaction,
      task,
      operation,
      actorId: actor.id,
      occurredAt: now,
      beforeStatus: null,
      paymentEligibility: eligibility,
    });
    const event = await appendEvent(
      runtime,
      transaction,
      task,
      "task.created",
      actor.id,
      now,
    );
    return Object.freeze({
      task: buildTaskView(actor, task, eligibility),
      history: entry,
      event,
      creationMode,
    });
  };

  const createFromRfc = async (
    actor: TaskActor,
    input: CreateTaskFromRfcInput,
  ): Promise<TaskWriteResult> => {
    const exactActor = requireActor(actor);
    assertCanCreateTask(exactActor);
    if (exactActor.kind !== "internal") {
      failPolicy(
        "Client task creation uses the server API path in this module.",
        "permission",
        "client-create-from-rfc",
      );
    }
    const record = requirementRecord(input, "input");
    const rfcId = requireId(record["rfcId"], "rfcId");
    return runInTransaction(runtime, async (transaction) => {
      const tenantId = exactActor.employerId;
      const rfc = await requireRfc(runtime, tenantId, rfcId);
      const systemTeam = await requireSystemTeam(runtime, tenantId, rfc.systemId);
      const now = currentTimestamp(runtime.clock);
      const number = await allocateNumber(runtime, tenantId);
      const task = buildTaskFromRfc({
        metadata: { id: nextId(runtime), tenantId, now, number },
        actorEmployeeId: actorEmployeeId(exactActor),
        rfc,
        systemTeam,
        input,
      });
      await assertContentReferences(runtime, tenantId, contentOf(task));
      const evidence = await readWriteEvidence(
        runtime,
        transaction,
        tenantId,
        contentOf(task),
        null,
      );
      validation.assert(
        validationRequestFor(exactActor, task.status, evidence),
      );
      const trained = await isResponsibleTrainee(
        runtime,
        tenantId,
        task.responsibleEmployeeId,
      );
      logSafely(
        runtime.logger,
        "info",
        `${TASK_LOG_MARKERS.createFromRfc} Task created from RFC.`,
      );
      return finishCreate(
        transaction,
        exactActor,
        task,
        "create-from-rfc",
        "from-rfc",
        now,
        trained,
      );
    });
  };

  const createFromProject = async (
    actor: TaskActor,
    input: CreateTaskFromProjectInput,
  ): Promise<TaskWriteResult> => {
    const exactActor = requireActor(actor);
    assertCanCreateTask(exactActor);
    if (exactActor.kind !== "internal") {
      failPolicy(
        "Client task creation uses the server API path in this module.",
        "permission",
        "client-create-from-project",
      );
    }
    const record = requirementRecord(input, "input");
    const projectId = requireId(record["projectId"], "projectId");
    return runInTransaction(runtime, async (transaction) => {
      const tenantId = exactActor.employerId;
      const project = await requireProject(runtime, tenantId, projectId);
      const now = currentTimestamp(runtime.clock);
      const number = await allocateNumber(runtime, tenantId);
      const task = buildTaskFromProject({
        metadata: { id: nextId(runtime), tenantId, now, number },
        actorEmployeeId: actorEmployeeId(exactActor),
        project,
        input,
      });
      await assertContentReferences(runtime, tenantId, contentOf(task));
      const evidence = await readWriteEvidence(
        runtime,
        transaction,
        tenantId,
        contentOf(task),
        null,
      );
      validation.assert(
        validationRequestFor(exactActor, task.status, evidence),
      );
      const trained = await isResponsibleTrainee(
        runtime,
        tenantId,
        task.responsibleEmployeeId,
      );
      logSafely(
        runtime.logger,
        "info",
        `${TASK_LOG_MARKERS.createFromProject} Task created from project.`,
      );
      return finishCreate(
        transaction,
        exactActor,
        task,
        "create-from-project",
        "from-project",
        now,
        trained,
      );
    });
  };

  const copyTask = async (
    actor: TaskActor,
    input: CopyTaskInput,
  ): Promise<TaskWriteResult> => {
    const exactActor = requireActor(actor);
    assertCanCreateTask(exactActor);
    if (exactActor.kind !== "internal") {
      failPolicy(
        "Client task creation uses the server API path in this module.",
        "permission",
        "client-copy",
      );
    }
    const record = requirementRecord(input, "input");
    const sourceTaskId = requireId(record["sourceTaskId"], "sourceTaskId");
    return runInTransaction(runtime, async (transaction) => {
      const tenantId = exactActor.employerId;
      const source = await requireTask(transaction, sourceTaskId);
      assertCanReadTask(exactActor, source);
      if (source.isDeleted) {
        failPolicy(
          "A soft-deleted task cannot be copied.",
          "sourceTaskId",
          "task-deleted",
        );
      }
      const now = currentTimestamp(runtime.clock);
      const number = await allocateNumber(runtime, tenantId);
      const task = buildTaskCopy({
        metadata: { id: nextId(runtime), tenantId, now, number },
        actorEmployeeId: actorEmployeeId(exactActor),
        source,
        input,
      });
      await assertContentReferences(runtime, tenantId, contentOf(task));
      const evidence = await readWriteEvidence(
        runtime,
        transaction,
        tenantId,
        contentOf(task),
        null,
      );
      validation.assert(
        validationRequestFor(exactActor, task.status, evidence),
      );
      const trained = await isResponsibleTrainee(
        runtime,
        tenantId,
        task.responsibleEmployeeId,
      );
      logSafely(
        runtime.logger,
        "info",
        `${TASK_LOG_MARKERS.copyTask} Task copied.`,
      );
      return finishCreate(
        transaction,
        exactActor,
        task,
        "create-copy",
        "copy",
        now,
        trained,
      );
    });
  };

  const createTask = async (
    actor: TaskActor,
    input: CreateTaskInput,
  ): Promise<TaskWriteResult> => {
    const exactActor = requireActor(actor);
    assertCanCreateTask(exactActor);
    const record = requirementRecord(input, "input");
    return runInTransaction(runtime, async (transaction) => {
      const tenantId = exactActor.employerId;
      const requestedClientId = requireId(record["clientId"], "clientId");
      if (exactActor.kind === "client" && requestedClientId !== exactActor.employerId) {
        failPolicy(
          "A client may only create a task for its own counterparty.",
          "clientId",
          "client-isolation",
        );
      }
      const now = currentTimestamp(runtime.clock);
      const number = await allocateNumber(runtime, tenantId);
      const task = buildTaskFromApi({
        metadata: { id: nextId(runtime), tenantId, now, number },
        actorEmployeeId: actorEmployeeId(exactActor),
        input,
      });
      assertCreateFieldAuthority(exactActor, contentOf(task));
      await assertContentReferences(runtime, tenantId, contentOf(task));
      const evidence = await readWriteEvidence(
        runtime,
        transaction,
        tenantId,
        contentOf(task),
        null,
      );
      validation.assert(
        validationRequestFor(exactActor, task.status, evidence),
      );
      const trained = await isResponsibleTrainee(
        runtime,
        tenantId,
        task.responsibleEmployeeId,
      );
      logSafely(
        runtime.logger,
        "info",
        `${TASK_LOG_MARKERS.createTask} Task created through the API.`,
      );
      return finishCreate(
        transaction,
        exactActor,
        task,
        "create-api",
        "api",
        now,
        trained,
      );
    });
  };

  const upsertTask = async (
    actor: TaskActor,
    input: UpsertTaskInput,
  ): Promise<TaskUpsertResult> => {
    const exactActor = requireActor(actor);
    assertCanCreateTask(exactActor);
    const record = requirementRecord(input, "input");
    if (!has(record, "sourceNumber")) {
      failInvalid("sourceNumber", "is required for an idempotent upsert.");
    }
    const sourceNumber = requireSourceNumber(record["sourceNumber"]);
    return runInTransaction(runtime, async (transaction) => {
      const tenantId = exactActor.employerId;
      const existing = await transaction.tasks.findBySourceNumber(
        tenantId,
        sourceNumber,
      );
      if (existing === null) {
        const requestedClientId = requireId(record["clientId"], "clientId");
        if (
          exactActor.kind === "client" &&
          requestedClientId !== exactActor.employerId
        ) {
          failPolicy(
            "A client may only upsert a task for its own counterparty.",
            "clientId",
            "client-isolation",
          );
        }
        const now = currentTimestamp(runtime.clock);
        const number = await allocateNumber(runtime, tenantId);
        const task = buildTaskFromApi({
          metadata: { id: nextId(runtime), tenantId, now, number },
          actorEmployeeId: actorEmployeeId(exactActor),
          input,
        });
        assertCreateFieldAuthority(exactActor, contentOf(task));
        await assertContentReferences(runtime, tenantId, contentOf(task));
        const evidence = await readWriteEvidence(
          runtime,
          transaction,
          tenantId,
          contentOf(task),
          null,
        );
        validation.assert(
          validationRequestFor(exactActor, task.status, evidence),
        );
        const trained = await isResponsibleTrainee(
          runtime,
          tenantId,
          task.responsibleEmployeeId,
        );
        await transaction.tasks.insert(task);
        const eligibility = deriveTaskPaymentEligibility(task, trained);
        const entry = await history.append({
          transaction,
          task,
          operation: "create-api",
          actorId: exactActor.id,
          occurredAt: now,
          beforeStatus: null,
          paymentEligibility: eligibility,
        });
        const event = await appendEvent(
          runtime,
          transaction,
          task,
          "task.created",
          exactActor.id,
          now,
        );
        logSafely(
          runtime.logger,
          "info",
          `${TASK_LOG_MARKERS.upsertTask} Task created by upsert.`,
        );
        return Object.freeze({
          task: buildTaskView(exactActor, task, eligibility),
          created: true,
          changed: true,
          history: entry,
          event,
        });
      }
      if (existing.isDeleted) {
        failPolicy(
          "A soft-deleted task cannot be modified.",
          "taskId",
          "task-deleted",
        );
      }
      if (has(record, "status")) {
        const status = requireTaskStatus(record["status"], "status");
        if (status !== existing.status) {
          failInvalid(
            "status",
            "must be changed through changeStatus, not an upsert.",
          );
        }
      }
      const patch = normalizePatch(record);
      const merged = mergeContent(contentOf(existing), patch);
      assertCanWriteTask(exactActor, existing);
      assertAssignmentAuthority(exactActor, existing, patch);
      await assertContentReferences(runtime, tenantId, merged);
      const evidence = await readWriteEvidence(
        runtime,
        transaction,
        tenantId,
        merged,
        existing.id,
      );
      validation.assert(
        validationRequestFor(exactActor, existing.status, evidence),
      );
      if (contentEquals(contentOf(existing), merged)) {
        const trained = await isResponsibleTrainee(
          runtime,
          tenantId,
          existing.responsibleEmployeeId,
        );
        logSafely(
          runtime.logger,
          "info",
          `${TASK_LOG_MARKERS.upsertTask} Task unchanged.`,
        );
        return Object.freeze({
          task: buildTaskView(
            exactActor,
            existing,
            deriveTaskPaymentEligibility(existing, trained),
          ),
          created: false,
          changed: false,
          history: null,
          event: null,
        });
      }
      const now = currentTimestamp(runtime.clock);
      const task: Task = Object.freeze({
        ...existing,
        ...merged,
        version: existing.version + 1n,
        updatedAt: now,
      });
      await transaction.tasks.save(task, existing.version);
      const trained = await isResponsibleTrainee(
        runtime,
        tenantId,
        task.responsibleEmployeeId,
      );
      const eligibility = deriveTaskPaymentEligibility(task, trained);
      const entry = await history.append({
        transaction,
        task,
        operation: "update",
        actorId: exactActor.id,
        occurredAt: now,
        beforeStatus: existing.status,
        paymentEligibility: eligibility,
      });
      const event = await appendEvent(
        runtime,
        transaction,
        task,
        "task.updated",
        exactActor.id,
        now,
      );
      logSafely(
        runtime.logger,
        "info",
        `${TASK_LOG_MARKERS.upsertTask} Task updated by upsert.`,
      );
      return Object.freeze({
        task: buildTaskView(exactActor, task, eligibility),
        created: false,
        changed: true,
        history: entry,
        event,
      });
    });
  };

  const updateTask = async (
    actor: TaskActor,
    input: UpdateTaskInput,
  ): Promise<TaskWriteResult> => {
    const exactActor = requireActor(actor);
    const record = requirementRecord(input, "input");
    const taskId = requireId(record["taskId"], "taskId");
    const expectedVersion = requireExpectedVersion(record["expectedVersion"]);
    return runInTransaction(runtime, async (transaction) => {
      const existing = await requireTask(transaction, taskId);
      assertCanWriteTask(exactActor, existing);
      if (existing.version !== expectedVersion) {
        failVersionConflict("task", expectedVersion, existing.version);
      }
      const patch = normalizePatch(record);
      assertAssignmentAuthority(exactActor, existing, patch);
      const merged = mergeContent(contentOf(existing), patch);
      await assertContentReferences(runtime, existing.tenantId, merged);
      const evidence = await readWriteEvidence(
        runtime,
        transaction,
        existing.tenantId,
        merged,
        existing.id,
      );
      validation.assert(
        validationRequestFor(exactActor, existing.status, evidence),
      );
      if (contentEquals(contentOf(existing), merged)) {
        const trained = await isResponsibleTrainee(
          runtime,
          existing.tenantId,
          existing.responsibleEmployeeId,
        );
        logSafely(
          runtime.logger,
          "info",
          `${TASK_LOG_MARKERS.updateTask} Task unchanged.`,
        );
        return Object.freeze({
          task: buildTaskView(
            exactActor,
            existing,
            deriveTaskPaymentEligibility(existing, trained),
          ),
          history: null,
          event: null,
        });
      }
      const now = currentTimestamp(runtime.clock);
      const task: Task = Object.freeze({
        ...existing,
        ...merged,
        version: existing.version + 1n,
        updatedAt: now,
      });
      await transaction.tasks.save(task, existing.version);
      const trained = await isResponsibleTrainee(
        runtime,
        existing.tenantId,
        task.responsibleEmployeeId,
      );
      const eligibility = deriveTaskPaymentEligibility(task, trained);
      const entry = await history.append({
        transaction,
        task,
        operation: "update",
        actorId: exactActor.id,
        occurredAt: now,
        beforeStatus: existing.status,
        paymentEligibility: eligibility,
      });
      const event = await appendEvent(
        runtime,
        transaction,
        task,
        "task.updated",
        exactActor.id,
        now,
      );
      logSafely(
        runtime.logger,
        "info",
        `${TASK_LOG_MARKERS.updateTask} Task updated.`,
      );
      return Object.freeze({
        task: buildTaskView(exactActor, task, eligibility),
        history: entry,
        event,
      });
    });
  };

  const changeStatus = async (
    actor: TaskActor,
    input: ChangeTaskStatusInput,
  ): Promise<TaskStatusChangeResult> => {
    const exactActor = requireActor(actor);
    const record = requirementRecord(input, "input");
    const taskId = requireId(record["taskId"], "taskId");
    const expectedVersion = requireExpectedVersion(record["expectedVersion"]);
    const requestedStatus = requireTaskStatus(record["status"], "status");
    return runInTransaction(runtime, async (transaction) => {
      const existing = await requireTask(transaction, taskId);
      assertCanTransitionTask(exactActor, existing);
      if (existing.version !== expectedVersion) {
        failVersionConflict("task", expectedVersion, existing.version);
      }
      const now = currentTimestamp(runtime.clock);
      const patch: TaskPatch = has(record, "cancellationReason")
        ? Object.freeze({
            cancellationReason: nullableEnumText(
              record["cancellationReason"],
              "cancellationReason",
              isTaskCancellationReason,
              TASK_CANCELLATION_REASONS,
            ),
          })
        : Object.freeze({});
      const merged = mergeContent(contentOf(existing), patch);
      await assertContentReferences(runtime, existing.tenantId, merged);
      const evidence = await readWriteEvidence(
        runtime,
        transaction,
        existing.tenantId,
        merged,
        existing.id,
      );
      const decision = statuses.apply(existing, requestedStatus, now);
      if (decision.code === "STATUS_UNCHANGED") {
        const trained = await isResponsibleTrainee(
          runtime,
          existing.tenantId,
          existing.responsibleEmployeeId,
        );
        logSafely(
          runtime.logger,
          "info",
          `${TASK_LOG_MARKERS.changeStatus} Task status unchanged.`,
        );
        return Object.freeze({
          task: buildTaskView(
            exactActor,
            existing,
            deriveTaskPaymentEligibility(existing, trained),
          ),
          history: null,
          event: null,
          decision,
        });
      }
      // The decision carries every date side effect, including БилинговаяДата.
      const finalContent: TaskContent =
        decision.billingDate === merged.billingDate
          ? merged
          : Object.freeze({ ...merged, billingDate: decision.billingDate });
      validation.assert(
        validationRequestFor(exactActor, decision.targetStatus, {
          ...evidence,
          content: finalContent,
        }),
      );
      const task: Task = Object.freeze({
        ...existing,
        ...finalContent,
        status: decision.targetStatus,
        previousStatus: existing.status,
        statusDate: decision.dates.statusDate,
        executorHandoverDate: decision.dates.executorHandoverDate,
        executionDate: decision.dates.executionDate,
        acceptanceDate: decision.dates.acceptanceDate,
        testApprovalDate: decision.dates.testApprovalDate,
        clientHandoverDate: decision.dates.clientHandoverDate,
        decisionDate: decision.dates.decisionDate,
        cancelDate: decision.dates.cancelDate,
        cancellationReason: decision.clearCancellationReason
          ? null
          : merged.cancellationReason,
        version: existing.version + 1n,
        updatedAt: now,
      });
      await transaction.tasks.save(task, existing.version);
      const trained = await isResponsibleTrainee(
        runtime,
        existing.tenantId,
        task.responsibleEmployeeId,
      );
      const eligibility = deriveTaskPaymentEligibility(task, trained);
      const entry = await history.append({
        transaction,
        task,
        operation: "status",
        actorId: exactActor.id,
        occurredAt: now,
        beforeStatus: existing.status,
        paymentEligibility: eligibility,
      });
      const event = await appendEvent(
        runtime,
        transaction,
        task,
        "task.status-changed",
        exactActor.id,
        now,
      );
      logSafely(
        runtime.logger,
        "info",
        `${TASK_LOG_MARKERS.changeStatus} Task status changed.`,
      );
      return Object.freeze({
        task: buildTaskView(exactActor, task, eligibility),
        history: entry,
        event,
        decision,
      });
    });
  };

  const getTask = async (actor: TaskActor, taskId: string): Promise<TaskView> => {
    const exactActor = requireActor(actor);
    const exactTaskId = requireId(taskId, "taskId");
    return runInTransaction(runtime, async (transaction) => {
      const task = await requireTask(transaction, exactTaskId);
      assertCanReadTask(exactActor, task);
      const trained = await isResponsibleTrainee(
        runtime,
        task.tenantId,
        task.responsibleEmployeeId,
      );
      logSafely(
        runtime.logger,
        "info",
        `${TASK_LOG_MARKERS.taskView} Task projected.`,
      );
      return buildTaskView(
        exactActor,
        task,
        deriveTaskPaymentEligibility(task, trained),
      );
    });
  };

  const listTasks = async (
    actor: TaskActor,
    options: ListTasksOptions = {},
  ): Promise<readonly TaskView[]> => {
    const exactActor = requireActor(actor);
    const includeDeleted =
      options.includeDeleted === undefined
        ? false
        : requireBoolean(options.includeDeleted, "includeDeleted");
    return runInTransaction(runtime, async (transaction) => {
      if (exactActor.kind === "client") {
        if (!actorHasPermission(exactActor, "task:read")) {
          failPolicy("The actor may not read tasks.", "permission", "task-read");
        }
        const tasks = await transaction.tasks.listByClient(
          exactActor.employerId,
        );
        const visible = tasks.filter((task) => !task.isDeleted);
        logSafely(
          runtime.logger,
          "info",
          `${TASK_LOG_MARKERS.taskView} Task list projected.`,
        );
        return Object.freeze(
          visible.map((task) => buildTaskView(exactActor, task)),
        );
      }
      if (
        !actorHasPermission(exactActor, "task:read") &&
        !actorHasPermission(exactActor, "task:update")
      ) {
        failPolicy("The actor may not read tasks.", "permission", "task-read");
      }
      const tasks = await transaction.tasks.listByTenant(exactActor.employerId);
      const visible = tasks.filter((task) => includeDeleted || !task.isDeleted);
      logSafely(
        runtime.logger,
        "info",
        `${TASK_LOG_MARKERS.taskView} Task list projected.`,
      );
      return Object.freeze(
        visible.map((task) => buildTaskView(exactActor, task)),
      );
    });
  };

  const softDeleteTask = async (
    actor: TaskActor,
    input: SoftDeleteTaskInput,
  ): Promise<TaskWriteResult> => {
    const exactActor = requireActor(actor);
    const record = requirementRecord(input, "input");
    const taskId = requireId(record["taskId"], "taskId");
    const expectedVersion = requireExpectedVersion(record["expectedVersion"]);
    return runInTransaction(runtime, async (transaction) => {
      const existing = await requireTask(transaction, taskId);
      assertCanSoftDeleteTask(exactActor, existing);
      if (existing.version !== expectedVersion) {
        failVersionConflict("task", expectedVersion, existing.version);
      }
      const now = currentTimestamp(runtime.clock);
      const task: Task = Object.freeze({
        ...existing,
        isDeleted: true,
        deletedAt: now,
        deletedBy: exactActor.id,
        version: existing.version + 1n,
        updatedAt: now,
      });
      await transaction.tasks.save(task, existing.version);
      const eligibility = deriveTaskPaymentEligibility(task, false);
      const entry = await history.append({
        transaction,
        task,
        operation: "soft-delete",
        actorId: exactActor.id,
        occurredAt: now,
        beforeStatus: existing.status,
        paymentEligibility: eligibility,
      });
      const event = await appendEvent(
        runtime,
        transaction,
        task,
        "task.soft-deleted",
        exactActor.id,
        now,
      );
      logSafely(
        runtime.logger,
        "info",
        `${TASK_LOG_MARKERS.softDeleteTask} Task soft-deleted.`,
      );
      return Object.freeze({
        task: buildTaskView(exactActor, task, eligibility),
        history: entry,
        event,
      });
    });
  };

  return Object.freeze({
    createFromRfc,
    createFromProject,
    copyTask,
    createTask,
    upsertTask,
    updateTask,
    changeStatus,
    getTask,
    listTasks,
    softDeleteTask,
  });
}

// ---------------------------------------------------------------------------
// In-memory adapters
// ---------------------------------------------------------------------------

interface TaskState {
  tasks: Map<string, Task>;
  history: Map<string, TaskHistoryEntry[]>;
  events: Map<string, TaskDomainEvent[]>;
}

function emptyTaskState(): TaskState {
  return {
    tasks: new Map<string, Task>(),
    history: new Map<string, TaskHistoryEntry[]>(),
    events: new Map<string, TaskDomainEvent[]>(),
  };
}

function cloneTaskState(state: TaskState): TaskState {
  return {
    tasks: new Map(state.tasks),
    history: new Map(
      [...state.history.entries()].map(([key, entries]) => [key, [...entries]]),
    ),
    events: new Map(
      [...state.events.entries()].map(([key, events]) => [key, [...events]]),
    ),
  };
}

function createTaskRepositories(state: TaskState): TaskRepositories {
  const tasks: TaskRepository = Object.freeze({
    findById: async (id: string): Promise<Task | null> =>
      state.tasks.get(requireId(id, "id")) ?? null,
    findBySourceNumber: async (
      tenantId: string,
      sourceNumber: string,
    ): Promise<Task | null> => {
      const exactTenant = requireId(tenantId, "tenantId");
      const exactNumber = requireSourceNumber(sourceNumber);
      for (const task of state.tasks.values()) {
        if (
          task.tenantId === exactTenant &&
          task.sourceNumber === exactNumber
        ) {
          return task;
        }
      }
      return null;
    },
    listByTenant: async (tenantId: string): Promise<readonly Task[]> => {
      const exactTenant = requireId(tenantId, "tenantId");
      return Object.freeze(
        [...state.tasks.values()].filter(
          (task) => task.tenantId === exactTenant,
        ),
      );
    },
    listByClient: async (clientId: string): Promise<readonly Task[]> => {
      const exactClient = requireId(clientId, "clientId");
      return Object.freeze(
        [...state.tasks.values()].filter(
          (task) => task.clientId === exactClient,
        ),
      );
    },
    findCallLinkOwners: async (input: {
      readonly tenantId: string;
      readonly excludeTaskId: string | null;
      readonly callIds: readonly string[];
    }): Promise<readonly TaskCallLinkOwner[]> => {
      const exactTenant = requireId(input.tenantId, "tenantId");
      const excluded =
        input.excludeTaskId === null
          ? null
          : requireId(input.excludeTaskId, "excludeTaskId");
      const wanted = new Set(requireIdList(input.callIds, "callIds"));
      const owners: TaskCallLinkOwner[] = [];
      for (const task of state.tasks.values()) {
        if (task.tenantId !== exactTenant || task.id === excluded) {
          continue;
        }
        for (const link of task.callLinks) {
          if (wanted.has(link.callId)) {
            owners.push(
              Object.freeze({ taskId: task.id, callId: link.callId }),
            );
          }
        }
      }
      return Object.freeze(owners);
    },
    insert: async (record: Task): Promise<void> => {
      if (state.tasks.has(record.id)) {
        failInvalid("task.id", "must be unique.");
      }
      state.tasks.set(record.id, record);
    },
    save: async (record: Task, expectedVersion: bigint): Promise<void> => {
      const current = state.tasks.get(record.id);
      if (current === undefined || current.tenantId !== record.tenantId) {
        failNotFound("task");
      }
      if (current.version !== expectedVersion) {
        failVersionConflict("task", expectedVersion, current.version);
      }
      state.tasks.set(record.id, record);
    },
  });
  const history: TaskHistoryRepository = Object.freeze({
    listByTask: async (
      tenantId: string,
      taskId: string,
    ): Promise<readonly TaskHistoryEntry[]> =>
      Object.freeze(
        (state.history.get(taskId) ?? []).filter(
          (entry) => entry.tenantId === tenantId,
        ),
      ),
    append: async (entry: TaskHistoryEntry): Promise<void> => {
      const entries = state.history.get(entry.taskId) ?? [];
      if (entry.revision !== entries.length + 1) {
        failInvalid("history.revision", "must be the next task revision.");
      }
      state.history.set(entry.taskId, [...entries, entry]);
    },
  });
  const events: TaskEventRepository = Object.freeze({
    listByTask: async (
      tenantId: string,
      taskId: string,
    ): Promise<readonly TaskDomainEvent[]> =>
      Object.freeze(
        (state.events.get(taskId) ?? []).filter(
          (event) => event.tenantId === tenantId,
        ),
      ),
    append: async (event: TaskDomainEvent): Promise<void> => {
      const eventsForTask = state.events.get(event.taskId) ?? [];
      state.events.set(event.taskId, [...eventsForTask, event]);
    },
  });
  return Object.freeze({ tasks, history, events });
}

export interface TaskStoreSnapshot {
  readonly tasks: readonly Task[];
  readonly history: readonly TaskHistoryEntry[];
  readonly events: readonly TaskDomainEvent[];
}

export interface InMemoryTaskStoreOptions {
  readonly logger?: DatabaseLogger;
}

// START_CONTRACT: createInMemoryTaskStore
// INPUTS: Optional safe logger used for the commit/rollback markers only.
// OUTPUTS: Transaction manager with serialized write transactions, a snapshot() and isolated drafts.
// ERRORS: TASKMANAGEMENT_INVALID_INPUT for a nested run and typed errors raised by operations.
// END_CONTRACT: createInMemoryTaskStore
export class InMemoryTaskStore implements TaskTransactionManager {
  #state: TaskState = emptyTaskState();
  #tail: Promise<void> = Promise.resolve();
  #depth = 0;
  #transactionCounter = 0;
  readonly #logger: DatabaseLogger;

  constructor(options: InMemoryTaskStoreOptions = {}) {
    this.#logger = resolveLogger(
      options.logger ?? Object.freeze({ info: () => undefined }),
    );
  }

  run = async <TResult>(
    operation: (transaction: TaskTransaction) => Promise<TResult>,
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
    const draft = cloneTaskState(this.#state);
    this.#transactionCounter += 1;
    this.#depth += 1;
    try {
      const result = await operation(
        Object.freeze({
          ...createTaskRepositories(draft),
          id: `tx-${this.#transactionCounter}`,
        }),
      );
      this.#state = draft;
      logSafely(
        this.#logger,
        "info",
        `${TASK_LOG_MARKERS.commit} Transaction committed.`,
      );
      return result;
    } catch (error) {
      logSafely(
        this.#logger,
        "info",
        `${TASK_LOG_MARKERS.rollback} Transaction rolled back.`,
      );
      throw error;
    } finally {
      this.#depth -= 1;
      release?.();
    }
  };

  snapshot = (): TaskStoreSnapshot =>
    Object.freeze({
      tasks: Object.freeze([...this.#state.tasks.values()]),
      history: Object.freeze(
        [...this.#state.history.values()].flatMap((entries) =>
          Object.freeze([...entries]),
        ),
      ),
      events: Object.freeze(
        [...this.#state.events.values()].flatMap((events) =>
          Object.freeze([...events]),
        ),
      ),
    });
}

export function createInMemoryTaskStore(
  options: InMemoryTaskStoreOptions = {},
): InMemoryTaskStore {
  return new InMemoryTaskStore(options);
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

export function createInMemoryTaskRfcPort(
  rfcs: readonly TaskRfcReference[],
): TaskRfcPort {
  const byId = new Map<string, TaskRfcReference>();
  for (const raw of requireReferenceList(rfcs, "rfcs")) {
    byId.set(
      requireId(raw.rfcId, "rfcs.rfcId"),
      Object.freeze({
        rfcId: raw.rfcId,
        clientId: requireId(raw.clientId, "rfcs.clientId"),
        projectId: nullableId(raw.projectId, "rfcs.projectId"),
        systemId: requireId(raw.systemId, "rfcs.systemId"),
        status: requireBoundedString(raw.status, "rfcs.status", MAX_ID_LENGTH),
      }),
    );
  }
  return Object.freeze({
    get: async (input: {
      readonly tenantId: string;
      readonly rfcId: string;
    }): Promise<TaskRfcReference | null> =>
      byId.get(requireId(input.rfcId, "rfcId")) ?? null,
  });
}

export function createInMemoryTaskProjectPort(
  projects: readonly TaskProjectReference[],
): TaskProjectPort {
  const byId = new Map<string, TaskProjectReference>();
  for (const raw of requireReferenceList(projects, "projects")) {
    byId.set(
      requireId(raw.projectId, "projects.projectId"),
      Object.freeze({
        projectId: raw.projectId,
        clientId: requireId(raw.clientId, "projects.clientId"),
        responsibleEmployeeId: nullableId(
          raw.responsibleEmployeeId,
          "projects.responsibleEmployeeId",
        ),
        status: requireBoundedString(raw.status, "projects.status", MAX_ID_LENGTH),
        financialApproved: requireBoolean(
          raw.financialApproved,
          "projects.financialApproved",
        ),
      }),
    );
  }
  return Object.freeze({
    get: async (input: {
      readonly tenantId: string;
      readonly projectId: string;
    }): Promise<TaskProjectReference | null> =>
      byId.get(requireId(input.projectId, "projectId")) ?? null,
  });
}

export function createInMemoryTaskClientPort(
  clientIds: readonly string[],
): TaskClientPort {
  const known = new Set<string>();
  for (const clientId of requireReferenceList(clientIds, "clientIds")) {
    known.add(requireId(clientId, "clientIds"));
  }
  return Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly clientId: string;
    }): Promise<boolean> => known.has(requireId(input.clientId, "clientId")),
  });
}

export function createInMemoryTaskEmployeePort(
  employees: readonly TaskEmployeeReference[],
): TaskEmployeePort {
  const byId = new Map<string, TaskEmployeeReference>();
  for (const raw of requireReferenceList(employees, "employees")) {
    byId.set(
      requireId(raw.employeeId, "employees.employeeId"),
      Object.freeze({
        employeeId: raw.employeeId,
        isTrainee: requireBoolean(raw.isTrainee, "employees.isTrainee"),
      }),
    );
  }
  return Object.freeze({
    get: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
    }): Promise<TaskEmployeeReference | null> =>
      byId.get(requireId(input.employeeId, "employeeId")) ?? null,
  });
}

export function createInMemoryTaskClientEmployeePort(
  clientEmployeeIds: readonly string[],
): TaskClientEmployeePort {
  const known = new Set<string>();
  for (const clientEmployeeId of requireReferenceList(
    clientEmployeeIds,
    "clientEmployeeIds",
  )) {
    known.add(requireId(clientEmployeeId, "clientEmployees"));
  }
  return Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly clientEmployeeId: string;
    }): Promise<boolean> =>
      known.has(requireId(input.clientEmployeeId, "clientEmployeeId")),
  });
}

export function createInMemoryTaskSystemPort(
  systems: readonly TaskSystemTeamReference[],
): TaskSystemPort {
  const byId = new Map<string, TaskSystemTeamReference>();
  for (const raw of requireReferenceList(systems, "systems")) {
    byId.set(
      requireId(raw.systemId, "systems.systemId"),
      Object.freeze({
        systemId: raw.systemId,
        managerEmployeeId: nullableId(
          raw.managerEmployeeId,
          "systems.managerEmployeeId",
        ),
        programmerEmployeeId: nullableId(
          raw.programmerEmployeeId,
          "systems.programmerEmployeeId",
        ),
        analystEmployeeId: nullableId(
          raw.analystEmployeeId,
          "systems.analystEmployeeId",
        ),
        curatorEmployeeId: nullableId(
          raw.curatorEmployeeId,
          "systems.curatorEmployeeId",
        ),
        initiatorEmployeeId: nullableId(
          raw.initiatorEmployeeId,
          "systems.initiatorEmployeeId",
        ),
      }),
    );
  }
  return Object.freeze({
    get: async (input: {
      readonly tenantId: string;
      readonly systemId: string;
    }): Promise<TaskSystemTeamReference | null> =>
      byId.get(requireId(input.systemId, "systemId")) ?? null,
  });
}

export interface InMemoryTaskReferenceOptions {
  readonly databases?: readonly string[];
  readonly calls?: readonly string[];
  readonly workTypes?: readonly string[];
  readonly users?: readonly string[];
}

export function createInMemoryTaskReferencePort(
  options: InMemoryTaskReferenceOptions = {},
): TaskReferencePort {
  const sets: Readonly<Record<TaskReferenceKind, ReadonlySet<string>>> =
    Object.freeze({
      database: new Set(
        requireReferenceList(options.databases ?? [], "databases"),
      ),
      call: new Set(requireReferenceList(options.calls ?? [], "calls")),
      workType: new Set(
        requireReferenceList(options.workTypes ?? [], "workTypes"),
      ),
      user: new Set(requireReferenceList(options.users ?? [], "users")),
    });
  return Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly kind: TaskReferenceKind;
      readonly id: string;
    }): Promise<boolean> => {
      const known = sets[input.kind];
      if (known === undefined) {
        failInvalid("kind", "must be database, call, workType or user.");
      }
      return known.has(requireId(input.id, "id"));
    },
  });
}

/** Deterministic in-memory number allocator for tests and local composition. */
export function createSequentialTaskNumberAllocator(
  prefix = "T",
): TaskNumberAllocator {
  let counter = 0;
  return Object.freeze({
    allocate: async (): Promise<string> => {
      counter += 1;
      const digits = String(counter).padStart(
        Math.max(0, MAX_SOURCE_NUMBER_LENGTH - prefix.length),
        "0",
      );
      return `${prefix}${digits}`.slice(0, MAX_SOURCE_NUMBER_LENGTH);
    },
  });
}

// ---------------------------------------------------------------------------
// Composition root
// ---------------------------------------------------------------------------

const NO_RFC_PORT: TaskRfcPort = Object.freeze({
  get: async (): Promise<TaskRfcReference | null> => null,
});
const NO_PROJECT_PORT: TaskProjectPort = Object.freeze({
  get: async (): Promise<TaskProjectReference | null> => null,
});
const ACCEPT_ALL_CLIENT_PORT: TaskClientPort = Object.freeze({
  exists: async (): Promise<boolean> => true,
});
const ACCEPT_ALL_EMPLOYEE_PORT: TaskEmployeePort = Object.freeze({
  get: async (input: {
    readonly tenantId: string;
    readonly employeeId: string;
  }): Promise<TaskEmployeeReference> =>
    Object.freeze({ employeeId: input.employeeId, isTrainee: false }),
});
const ACCEPT_ALL_CLIENT_EMPLOYEE_PORT: TaskClientEmployeePort = Object.freeze({
  exists: async (): Promise<boolean> => true,
});
const NO_SYSTEM_PORT: TaskSystemPort = Object.freeze({
  get: async (): Promise<TaskSystemTeamReference | null> => null,
});
const ACCEPT_ALL_REFERENCE_PORT: TaskReferencePort = Object.freeze({
  exists: async (): Promise<boolean> => true,
});

export interface CreateTaskManagementOptions {
  readonly transactions: TaskTransactionManager;
  readonly clock?: Clock;
  readonly logger?: DatabaseLogger;
  readonly idGenerator?: IdGenerator;
  readonly numbers?: TaskNumberAllocator;
  readonly rfcs?: TaskRfcPort;
  readonly projects?: TaskProjectPort;
  readonly clients?: TaskClientPort;
  readonly employees?: TaskEmployeePort;
  readonly clientEmployees?: TaskClientEmployeePort;
  readonly systems?: TaskSystemPort;
  readonly references?: TaskReferencePort;
}

export interface TaskManagement {
  readonly tasks: TaskService;
  readonly validation: TaskValidationPolicy;
  readonly statuses: TaskStatusPolicy;
  /** Read-only history surface; append stays inside the write service. */
  readonly history: TaskHistoryReader;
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
  throw new TaskManagementError(
    "TASKMANAGEMENT_INVALID_INPUT",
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

function defaultNumberAllocator(
  idGenerator: IdGenerator,
): TaskNumberAllocator {
  let counter = 0;
  return Object.freeze({
    allocate: async (): Promise<string> => {
      counter += 1;
      const raw = idGenerator().replace(/[^0-9A-Za-z]/g, "").toUpperCase();
      const suffix = String(counter).padStart(4, "0");
      return `${raw}${suffix}`.slice(0, MAX_SOURCE_NUMBER_LENGTH).padEnd(
        MAX_SOURCE_NUMBER_LENGTH,
        "0",
      );
    },
  });
}

// START_CONTRACT: createTaskManagement
// INPUTS: Injected transaction manager, optional clock/logger/id generator/number allocator and the
//         RFC/project/client/employee/client-employee/system/reference ports.
// OUTPUTS: Frozen task service, validation policy, status policy and read-only history.
// ERRORS: TASKMANAGEMENT_INVALID_INPUT for a malformed dependency. Operations surface infrastructure
//         failures as TASKMANAGEMENT_TRANSACTION_FAILED; typed domain errors pass through unchanged.
// END_CONTRACT: createTaskManagement
export function createTaskManagement(
  options: CreateTaskManagementOptions,
): TaskManagement {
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
  const idGenerator = resolveIdGenerator(options.idGenerator);
  const runtime: TaskRuntime = Object.freeze({
    transactions,
    clock: resolveClock(options.clock),
    logger,
    idGenerator,
    numbers: options.numbers ?? defaultNumberAllocator(idGenerator),
    rfcs: options.rfcs ?? NO_RFC_PORT,
    projects: options.projects ?? NO_PROJECT_PORT,
    clients: options.clients ?? ACCEPT_ALL_CLIENT_PORT,
    employees: options.employees ?? ACCEPT_ALL_EMPLOYEE_PORT,
    clientEmployees: options.clientEmployees ?? ACCEPT_ALL_CLIENT_EMPLOYEE_PORT,
    systems: options.systems ?? NO_SYSTEM_PORT,
    references: options.references ?? ACCEPT_ALL_REFERENCE_PORT,
  });
  const validation = createTaskValidationPolicy({ logger });
  const statuses = createTaskStatusPolicy({ logger });
  const history = createTaskHistoryService({
    transactions: runtime.transactions,
    clock: runtime.clock,
    logger: runtime.logger,
    idGenerator: runtime.idGenerator,
  });
  return Object.freeze({
    tasks: createTaskService(runtime, validation, statuses, history),
    validation,
    statuses,
    history,
  });
}
