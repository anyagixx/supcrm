// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Manage internal and client comments, notes, reminders, parent replies and read receipts.
// SCOPE: Tenant-scoped collaboration aggregate derived from the SUP dump collaboration objects:
//        Catalog.КомментарииИсполнителя (internal comment stream: Задача->Document.Задача only,
//        КомментарийРодитель self-link, ДатаКомментария, ФИО, ФлКомментИсполнителя,
//        ДатаПрочтенияИсполнителем, ДатаПрочтенияОтв, rich-text ValueStorage Комментарий,
//        КомментарийТекст, ДатаУдаленияКомментария, КомментарийHTML and the
//        КартинкиКомментария {Имя, Значение} tabular section), Catalog.КомментарииКлиента (client
//        stream: Задача->Document.Задача|Задание|Проект, КомментарийРодитель, ДатаКомментария,
//        ФИО, ФлКомментКлиент, ДатаПрочтенияКлиентом, ДатаПрочтенияОтв, rich-text Комментарий,
//        КомментарийТекст, КомментарийHTML), Catalog.Заметки (owner Автор->Пользователи, hierarchy
//        folders/items, arbitrary Предмет, rich-text Содержание, full-text ТекстСодержания,
//        ОбщаяЗаметка, ДляРабочегоСтола, Пометка->Enum.ЦветаЗаметок, ДатаИзменения,
//        ПредставлениеПредмета), InformationRegister.Комментарии (employee/task-number dimensions
//        plus the Важное attribute) and InformationRegister.НапоминанияПользователя (per-user
//        dimensions Пользователь/ВремяСобытия/Источник plus СрокНапоминания, Описание,
//        СпособУстановкиВремениНапоминания, ИнтервалВремениНапоминания, ИмяРеквизитаИсточника,
//        Расписание, ПредставлениеИсточника, Письмо and СистемноеНапоминание). Structural
//        separation of the two comment streams (internal never reaches a client; a client comment
//        reaches permitted internal participants and its own counterparty participants only),
//        parent replies with cycle/depth rules, rich text and images as opaque references only
//        (never bytes), soft deletion with audit metadata, notification of new comments only (never
//        edits) expressed as idempotent domain events, note isolation per owner/tenant, reminders
//        with canonical-UTC due instants, audience, pending/sent/cancelled status and an idempotent
//        send marker that never double-delivers on replay, actor-specific read receipts recorded
//        exactly once per (entity, actor) with derived unread counts, canonical M-003
//        13-permission authorization, typed errors, optimistic versioning, source-key idempotent
//        upserts, async repository ports, an injected transaction manager/clock/logger/id
//        generator, task/RFC/project/subject-visibility/employee/actor ports and in-memory
//        adapters for tests. No direct PostgreSQL or Node-only import. Comment bodies, personal
//        data and payloads are never logged.
// DEPENDS: M-002 Clock/DatabaseLogger/IdGenerator/UtcTimestamp conventions and toUtcTimestamp only;
//          M-003 canonical roles, project scopes and the 13-permission vocabulary mirrored
//          structurally so no Node-only identity code enters this module; M-011 employees, M-020
//          projects, M-021 RFCs and M-022 tasks are read through narrow injected ports (never
//          imported). Persistence, clock, id generation and logging are injected by the
//          composition root.
// LINKS: docs/modules/M-023.xml; docs/verification/V-M-023.xml; UC-006, UC-007, UC-015, ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// CommentService -> internal/client comment streams, reply rules, opaque rich-text/image references, soft deletion and idempotent source-key upserts.
// NoteService -> owner/tenant-isolated notes over arbitrary permitted subjects with hierarchy groups and the note colour/presentation fields.
// ReminderService -> per-user reminders with canonical-UTC due instants, audience, pending/sent/cancelled status and an idempotent send marker.
// ReadReceiptService -> actor-specific receipts recorded exactly once per (entity, actor), legacy role read slots and derived unread counts.
// evaluateCommentAccess -> pure visibility policy for the two structurally separated comment streams (marker BLOCK_VALIDATE_VISIBILITY).
// resolveCommentAudience -> dump-derived notification audience (executor/initiator, responsible, author) with notify preferences carried, never filtered.
// Comment/InternalComment/ClientComment -> structurally separated comment streams (internal carries executorReadAt and images; client carries clientReadAt).
// Note -> owner-scoped note derived from Catalog.Заметки.
// Reminder -> per-user reminder derived from InformationRegister.НапоминанияПользователя.
// ReadReceipt -> exactly-once read evidence per entity and actor.
// CommentRepository/NoteRepository/ReminderRepository/ReadReceiptRepository/CollaborationEventRepository -> async PostgreSQL-ready ports.
// CollaborationTransactionManager -> all-or-nothing write unit of work with read-only repository access.
// createInMemoryCollaborationStore -> deterministic test adapter with commit/rollback snapshots.
// createInMemoryCollaborationTaskPort/createInMemoryCollaborationRfcPort/createInMemoryCollaborationProjectPort/
//   createInMemoryCollaborationSubjectVisibilityPort/createInMemoryCollaborationEmployeePort/
//   createInMemoryCollaborationActorPort -> injected test adapters.
// createCommentService/createNoteService/createReminderService/createReadReceiptService -> composed services.
// createCollaboration -> composition root returning all four services over one transaction manager and port set.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-023 initial implementation. Dump evidence (read-only sup_conf_xml):
// - Catalog.КомментарииИсполнителя (sup_conf_xml/Catalogs/КомментарииИсполнителя.xml) attributes:
//   Задача->DocumentRef.Задача (NOT Задание/Проект), КомментарийРодитель->CatalogRef.
//   КомментарииИсполнителя (self), ДатаКомментария xs:dateTime, ФИО xs:string,
//   ФлКомментИсполнителя xs:boolean, ДатаПрочтенияИсполнителем xs:dateTime,
//   ДатаПрочтенияОтв xs:dateTime, Комментарий v8:ValueStorage (rich text), КомментарийТекст
//   xs:string, ДатаУдаленияКомментария xs:dateTime, КомментарийHTML xs:string, and the
//   КартинкиКомментария tabular section {Имя xs:string, Значение xs:string}.
//   ObjectModule/form evidence (Forms/ФормаЭлемента/Ext/Form/Module.bsl): on write the form stores
//   Комментарий=Новый ХранилищеЗначения(Формат), ФИО=current employee name,
//   ФлКомментИсполнителя=1 only when the current employee is the task executor,
//   ДатаКомментария=ТекущаяДата(), Наименование=date+" "+ФИО, КомментарийТекст=plain text, and
//   КомментарийHTML + КартинкиКомментария from ПолучитьHTML. Read slots are stamped on write when
//   the author is the task responsible (ДатаПрочтенияОтв) or executor (ДатаПрочтенияИсполнителем).
//   A saved comment is read-only in the form (ТолькоПросмотр = НЕ Ссылка.Пустая()).
// - Catalog.КомментарииКлиента (sup_conf_xml/Catalogs/КомментарииКлиента.xml) attributes:
//   Задача->DocumentRef.Задача|Задание|Проект, КомментарийРодитель self-link, ДатаКомментария,
//   ФИО, ФлКомментКлиент, ДатаПрочтенияКлиентом, ДатаПрочтенияОтв, Комментарий ValueStorage,
//   КомментарийТекст, КомментарийHTML. It has NO ДатаУдаленияКомментария and NO image tabular
//   section: client images live inside the formatted document. Its form stamps
//   ФлКомментКлиент=1 when a client-employee session exists (else 0 and the internal employee name
//   is used), ДатаПрочтенияОтв when the author is the task responsible and ДатаПрочтенияКлиентом
//   when the client employee is the subject initiator for Задача/Задание/Проект.
// - Catalog.Заметки (sup_conf_xml/Catalogs/Заметки.xml): HierarchyFoldersAndItems level 2,
//   DescriptionLength 100, attributes Автор->CatalogRef.Пользователи, Предмет (any
//   Catalog/Document/Task/ExchangePlan/BusinessProcess/ChartOf* ref), Содержание ValueStorage,
//   ТекстСодержания string, ОбщаяЗаметка boolean, ДляРабочегоСтола boolean,
//   Пометка->Enum.ЦветаЗаметок, ДатаИзменения dateTime, ПредставлениеПредмета string.
//   ObjectModule.bsl: a child group must belong to the same Автор; ДатаИзменения is stamped on
//   write, ПредставлениеПредмета is derived from the subject and Наименование is the first line of
//   ТекстСодержания (fallback "<Пустая заметка>"). AllЗаметки filters by Заметки.Автор =
//   current user; opening another author's note is read-only. Enum.ЦветаЗаметок has exactly
//   Красный, Оранжевый, Желтый, Зеленый, Голубой, Синий, Фиолетовый.
// - InformationRegister.Комментарии (sup_conf_xml/InformationRegisters/Комментарии.xml):
//   dimensions Сотрудник->CatalogRef.Сотрудники and НомерЗадачи string, resource Комментарий
//   multi-line string, attribute Важное boolean. This is the employee/task-number comment index;
//   the durable aggregate below is the catalog pair and the "important" flag is exposed on the
//   comment so the register view stays expressible.
// - InformationRegister.НапоминанияПользователя
//   (sup_conf_xml/InformationRegisters/НапоминанияПользователя.xml): dimensions
//   Пользователь->CatalogRef.Пользователи, ВремяСобытия dateTime, Источник (any ref); resource
//   СрокНапоминания dateTime; attributes Описание (multi-line, FillChecking=ShowError),
//   СпособУстановкиВремениНапоминания->Enum.СпособыУстановкиВремениНапоминания,
//   ИнтервалВремениНапоминания decimal, ИмяРеквизитаИсточника string, Расписание ValueStorage,
//   ПредставлениеИсточника string, Письмо->DocumentRef.ИсходящиеПисьма, СистемноеНапоминание
//   boolean. RecordSetModule stamps ПредставлениеИсточника from Источник. Enum values are
//   ВУказанноеВремя, ОтносительноТекущегоВремени, ОтносительноВремениПредмета, Периодически.
//   The ФормаОповещения module cancels with ОтключитьНапоминание/УдалитьЗаписьИзКэшаОповещений
//   (the record disappears) and "МоиНапоминания"/"НапоминанияПользователей" are per-user views.
// - Notification semantics: CommonModules/ОбщийЗадачи/Ext/Module.bsl
//   СоздатьОповещениеПоКомментарию returns immediately when ДополнительныеСвойства.ЭтоНовый is
//   false (edits never notify), adds the task executor for an executor comment (client initiator
//   for a client comment, or the subject author for Задание/Проект), always adds the subject
//   responsible and author, deduplicates by employee, and filters each candidate by the
//   ОповещатьОКомментарияхПоEmail/ПоTelegram preferences plus contact presence. ПередЗаписью
//   stashes ЭтоНовый from Ссылка.Пустая(). This module emits one comment.created event at creation
//   only, carries the preference flag on each audience member (M-011/M-040 own channel filtering)
//   and never emits on edits.
// - Read receipt evidence: CommonModules/ОбщийЗадачи and
//   DataProcessors/ЖурналКомментариев/Forms/Форма/Ext/Form/Module.bsl treat a zero read timestamp
//   as unread, mark "Ответственный"/"Исполнитель" slots on read, sort by ДатаКомментария and scope
//   the journal by Задача.Ответственный/Задача.Исполнитель. This module records per-actor receipts
//   (exactly once per entity and actor), keeps the legacy role slots on the comment and derives
//   unread counts from the visible stream minus the actor's receipts.
// - Deferred dump material (documented, not silently implemented): the Catalog.Заметки
//   "ПоказыватьЗаметкиДругихПользователей"/"ПоказыватьУдаленные" dynamic-list toggles and the
//   read-only cross-author note view (M-023 requires owner/tenant isolation), the ОбщаяЗаметка
//   shared-note behaviour (no BSL consumer exists), ОбщаяЗаметка colour rendering, the
//   InformationRegister.Комментарии "Важное" index register as a separate projection, 1C
//   numbering/UUID crosswalk for all three catalogs (sourceKey is the seam), attachment bytes and
//   image storage (M-044; only opaque references are accepted), full-text search over
//   КомментарийТекст (M-044/M-053), mail/Telegram delivery and per-channel scheduling (M-040/M-041/
//   M-042), reminder periodic schedules beyond the opaque Расписание reference (M-055 evaluates
//   them), the ИсходящиеПисьма letter lifecycle (M-041), and the actor-to-employee crosswalk
//   defaults (the composition root supplies the directory).
// - Contract refinement under the approved implementation policy: the documented
//   COLLABORATION_INVALID_INPUT and COLLABORATION_POLICY_VIOLATION codes are kept and
//   COLLABORATION_ACCESS_DENIED, COLLABORATION_NOT_FOUND, COLLABORATION_UNKNOWN_REFERENCE,
//   COLLABORATION_VERSION_CONFLICT, COLLABORATION_DUPLICATE_SOURCE,
//   COLLABORATION_INVALID_TRANSITION and COLLABORATION_TRANSACTION_FAILED were added so callers can
//   act on each condition (as M-020/M-021/M-022 did). Unauthorized or unknown subjects deliberately
//   produce one identical COLLABORATION_ACCESS_DENIED ("denied rather than not-found") so subject
//   existence never leaks.
// - Parity notes are exported as COLLABORATION_PARITY_NOTES and emitted once with the
//   BLOCK_PARITY_NOTES marker; active behaviour is preserved, never silently "fixed".
// - Implementation evidence: 39 Bun tests over the visibility/denial matrix, reply rules,
//   soft-deletion audit, one-shot notification events, exactly-once receipts and unread
//   counts, note isolation, reminder replay, canonical permissions, versioning, rollback,
//   markers and log hygiene; strict typecheck, canonical verify and the 539-test full suite.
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

export type CollaborationErrorCode =
  | "COLLABORATION_INVALID_INPUT"
  | "COLLABORATION_POLICY_VIOLATION"
  | "COLLABORATION_ACCESS_DENIED"
  | "COLLABORATION_NOT_FOUND"
  | "COLLABORATION_UNKNOWN_REFERENCE"
  | "COLLABORATION_VERSION_CONFLICT"
  | "COLLABORATION_DUPLICATE_SOURCE"
  | "COLLABORATION_INVALID_TRANSITION"
  | "COLLABORATION_TRANSACTION_FAILED";

export interface CollaborationErrorOptions {
  readonly field?: string | undefined;
  readonly reason?: string | undefined;
  readonly cause?: unknown;
  readonly expectedVersion?: bigint | undefined;
  readonly actualVersion?: bigint | undefined;
}

export class CollaborationError extends Error {
  readonly code: CollaborationErrorCode;
  readonly field: string | null;
  readonly reason: string | null;
  readonly expectedVersion: bigint | null;
  readonly actualVersion: bigint | null;
  override readonly cause: unknown;

  constructor(
    code: CollaborationErrorCode,
    message: string,
    options: CollaborationErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field ?? null;
    this.reason = options.reason ?? null;
    this.expectedVersion = options.expectedVersion ?? null;
    this.actualVersion = options.actualVersion ?? null;
    this.cause = options.cause;
  }
}

function failInvalid(field: string, requirement: string): never {
  throw new CollaborationError(
    "COLLABORATION_INVALID_INPUT",
    `${field} ${requirement}`,
    { field },
  );
}

function failPolicy(
  message: string,
  field = "permission",
  reason = "policy",
): never {
  throw new CollaborationError("COLLABORATION_POLICY_VIOLATION", message, {
    field,
    reason,
  });
}

/**
 * One uniform denial for an unknown, foreign-tenant or unauthorized subject.
 * The message, field and reason are identical in every case so an attacker
 * cannot use the error surface as a subject-existence oracle.
 */
function failSubjectUnavailable(): never {
  throw new CollaborationError(
    "COLLABORATION_ACCESS_DENIED",
    "The requested subject is not available to this actor.",
    { field: "subject", reason: "subject-unavailable" },
  );
}

function failAccessDenied(reason: string, field = "entityId"): never {
  throw new CollaborationError(
    "COLLABORATION_ACCESS_DENIED",
    "The actor may not access this collaboration record.",
    { field, reason },
  );
}

function failNotFound(entity: string, field = "id"): never {
  throw new CollaborationError(
    "COLLABORATION_NOT_FOUND",
    `${entity} was not found.`,
    { field },
  );
}

function failUnknownReference(field: string, entity: string): never {
  throw new CollaborationError(
    "COLLABORATION_UNKNOWN_REFERENCE",
    `${field} must reference an existing ${entity}.`,
    { field },
  );
}

function failVersionConflict(
  entity: string,
  expected: bigint,
  actual: bigint,
): never {
  throw new CollaborationError(
    "COLLABORATION_VERSION_CONFLICT",
    `${entity} was modified concurrently; reload and retry with the current version.`,
    {
      field: "expectedVersion",
      reason: "version-conflict",
      expectedVersion: expected,
      actualVersion: actual,
    },
  );
}

function failDuplicateSource(field = "sourceKey"): never {
  throw new CollaborationError(
    "COLLABORATION_DUPLICATE_SOURCE",
    `${field} already identifies a different collaboration record.`,
    { field: field, reason: "duplicate-source" },
  );
}

function failInvalidTransition(reason: string): never {
  throw new CollaborationError(
    "COLLABORATION_INVALID_TRANSITION",
    "The requested collaboration state transition is not allowed.",
    { field: "status", reason },
  );
}

// ---------------------------------------------------------------------------
// Canonical M-003 authority vocabulary (structurally mirrored)
// ---------------------------------------------------------------------------

/**
 * Exact canonical M-003 identity permission vocabulary (thirteen values). An
 * unknown or ad-hoc value fails closed: this module never invents a
 * collaboration permission and clients stay restricted to their counterparty.
 * Mirrored instead of imported because M-003 pulls Node-only credential code
 * into the module graph.
 */
export const COLLABORATION_PERMISSIONS = Object.freeze([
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

export type CollaborationPermission =
  (typeof COLLABORATION_PERMISSIONS)[number];

const PERMISSION_SET: ReadonlySet<string> = new Set(COLLABORATION_PERMISSIONS);

/** Canonical M-003 role grants, mirrored so no role acquires extra authority. */
export const COLLABORATION_ROLE_PERMISSIONS: Readonly<
  Record<string, readonly CollaborationPermission[]>
> = Object.freeze({
  administrator: COLLABORATION_PERMISSIONS,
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

export const COLLABORATION_PROJECT_SCOPES = Object.freeze([
  "member",
  "manager",
  "responsible",
  "executor",
  "initiator",
  "curator",
] as const);

export type CollaborationProjectScope =
  (typeof COLLABORATION_PROJECT_SCOPES)[number];

const PROJECT_SCOPE_SET: ReadonlySet<string> = new Set(
  COLLABORATION_PROJECT_SCOPES,
);

export interface CollaborationScopeAssignment {
  readonly projectId: string;
  readonly scopes: readonly CollaborationProjectScope[];
}

export type CollaborationActorKind = "internal" | "client";

export interface CollaborationActor {
  readonly id: string;
  readonly kind: CollaborationActorKind;
  /** Internal users carry the tenant id; client users carry their counterparty id. */
  readonly employerId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  /** Composition-root crosswalk to Catalog.Сотрудники/СотрудникиКлиента. */
  readonly employeeId?: string | null;
  readonly projectAssignments?: readonly CollaborationScopeAssignment[];
}

// ---------------------------------------------------------------------------
// Subjects and participant projections
// ---------------------------------------------------------------------------

/** Catalog.КомментарииКлиента.Задача and the task side of the internal stream. */
export const COMMENT_SUBJECT_KINDS = Object.freeze([
  "task",
  "rfc",
  "project",
] as const);

export type CommentSubjectKind = (typeof COMMENT_SUBJECT_KINDS)[number];

const COMMENT_SUBJECT_KIND_SET: ReadonlySet<string> = new Set(
  COMMENT_SUBJECT_KINDS,
);

export interface CommentSubject {
  readonly kind: CommentSubjectKind;
  readonly id: string;
}

/**
 * Catalog.Заметки.Предмет and InformationRegister.НапоминанияПользователя.
 * Источник accept any 1C reference, so the kind stays an opaque validated slug
 * that the injected subject-visibility port authorizes.
 */
export interface CollaborationSubjectRef {
  readonly kind: string;
  readonly id: string;
}

export type SubjectEmployeeKind = CollaborationActorKind;

/** Mixed-kind reference: Задача.Автор/Инициатор may be internal or client. */
export interface SubjectEmployeeRef {
  readonly employeeId: string;
  readonly kind: SubjectEmployeeKind;
}

/** Narrow read-only projection supplied by the M-020/M-021/M-022 ports. */
export interface SubjectParticipants {
  readonly tenantId: string;
  /** Контрагенты link; null when the subject has no client. */
  readonly counterpartyId: string | null;
  readonly responsible: SubjectEmployeeRef | null;
  readonly executor: SubjectEmployeeRef | null;
  readonly author: SubjectEmployeeRef | null;
  readonly initiator: SubjectEmployeeRef | null;
  /** Opaque lifecycle string owned by M-020/M-021/M-022. */
  readonly status: string | null;
}

// ---------------------------------------------------------------------------
// Comment streams (structurally separated)
// ---------------------------------------------------------------------------

export const COMMENT_VISIBILITIES = Object.freeze(["internal", "client"] as const);

export type CommentVisibility = (typeof COMMENT_VISIBILITIES)[number];

export type CommentAuthorKind = CollaborationActorKind;

/** КартинкиКомментария row: opaque storage reference, never image bytes. */
export interface CommentImageReference {
  readonly name: string;
  readonly imageRef: string;
}

interface CommentBase {
  readonly id: string;
  readonly tenantId: string;
  readonly subject: CommentSubject;
  readonly parentId: string | null;
  /** 1 for a root comment; bounded by COMMENT_MAX_DEPTH. */
  readonly depth: number;
  readonly commentedAt: UtcTimestamp;
  readonly authorActorId: string;
  readonly authorKind: CommentAuthorKind;
  readonly authorEmployeeId: string;
  /** Catalog.ФИО; personal data that must never be logged. */
  readonly authorName: string;
  /** КомментарийТекст (plain text extracted from the rich document). */
  readonly bodyText: string;
  /** Opaque reference to the stored rich-text document (never inline data). */
  readonly richTextRef: string | null;
  /** ДатаПрочтенияОтв; null until the responsible reads it. */
  readonly responsibleReadAt: UtcTimestamp | null;
  /** Важное from InformationRegister.Комментарии. */
  readonly important: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly deletedByActorId: string | null;
  readonly sourceKey: string | null;
  readonly version: bigint;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

/** Catalog.КомментарииИсполнителя: the internal stream. */
export interface InternalComment extends CommentBase {
  readonly visibility: "internal";
  /** ФлКомментИсполнителя: the author is the subject executor. */
  readonly authorIsExecutor: boolean;
  /** ДатаПрочтенияИсполнителем. */
  readonly executorReadAt: UtcTimestamp | null;
  /** КартинкиКомментария: opaque references only. */
  readonly images: readonly CommentImageReference[];
}

/** Catalog.КомментарииКлиента: the client-visible stream. */
export interface ClientComment extends CommentBase {
  readonly visibility: "client";
  /** ФлКомментКлиент: the author is a client employee. */
  readonly authorIsClient: boolean;
  /** ДатаПрочтенияКлиентом. */
  readonly clientReadAt: UtcTimestamp | null;
}

export type Comment = InternalComment | ClientComment;

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

/** Exact Enum.ЦветаЗаметок membership. */
export const NOTE_COLORS = Object.freeze([
  "Красный",
  "Оранжевый",
  "Желтый",
  "Зеленый",
  "Голубой",
  "Синий",
  "Фиолетовый",
] as const);

export type NoteColor = (typeof NOTE_COLORS)[number];

const NOTE_COLOR_SET: ReadonlySet<string> = new Set(NOTE_COLORS);

export interface Note {
  readonly id: string;
  readonly tenantId: string;
  /** Catalog.Заметки.Автор -> CatalogRef.Пользователи. */
  readonly ownerUserId: string;
  readonly ownerEmployeeId: string | null;
  /** Hierarchy parent; always a folder of the same owner and tenant. */
  readonly parentId: string | null;
  readonly isFolder: boolean;
  readonly subject: CollaborationSubjectRef | null;
  /** ПредставлениеПредмета, supplied by the composition root. */
  readonly subjectPresentation: string | null;
  /** ТекстСодержания. */
  readonly text: string;
  /** Opaque reference to Содержание (rich text), never inline data. */
  readonly richTextRef: string | null;
  /** ОбщаяЗаметка; stored as metadata, no cross-owner read in M-023. */
  readonly shared: boolean;
  /** ДляРабочегоСтола. */
  readonly onDesktop: boolean;
  readonly color: NoteColor | null;
  /** Наименование: first line of ТекстСодержания, bounded to 100 characters. */
  readonly presentation: string;
  readonly changedAt: UtcTimestamp;
  readonly deletedAt: UtcTimestamp | null;
  readonly sourceKey: string | null;
  readonly version: bigint;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

// ---------------------------------------------------------------------------
// Reminders
// ---------------------------------------------------------------------------

export const REMINDER_STATUSES = Object.freeze([
  "pending",
  "sent",
  "cancelled",
] as const);

export type ReminderStatus = (typeof REMINDER_STATUSES)[number];

const REMINDER_STATUS_SET: ReadonlySet<string> = new Set(REMINDER_STATUSES);

/** Exact Enum.СпособыУстановкиВремениНапоминания membership. */
export const REMINDER_MODES = Object.freeze([
  "ВУказанноеВремя",
  "ОтносительноТекущегоВремени",
  "ОтносительноВремениПредмета",
  "Периодически",
] as const);

export type ReminderMode = (typeof REMINDER_MODES)[number];

const REMINDER_MODE_SET: ReadonlySet<string> = new Set(REMINDER_MODES);

/**
 * The dump register is keyed by Пользователь, so the audience is exactly one
 * user; СистемноеНапоминание is carried as the audience kind.
 */
export interface ReminderAudience {
  readonly userId: string;
  readonly kind: "owner" | "system";
}

export interface Reminder {
  readonly id: string;
  readonly tenantId: string;
  /** Dimension Пользователь; reminders are owner-isolated. */
  readonly ownerUserId: string;
  readonly audience: ReminderAudience;
  /** Dimension Источник (any permitted reference) or null. */
  readonly subject: CollaborationSubjectRef | null;
  readonly subjectPresentation: string | null;
  /** Описание (required). */
  readonly description: string;
  /** Resource СрокНапоминания; null means "срок не определён". */
  readonly dueAt: UtcTimestamp | null;
  /** Dimension ВремяСобытия. */
  readonly eventAt: UtcTimestamp;
  readonly mode: ReminderMode;
  /** ИнтервалВремениНапоминания as a plain decimal string. */
  readonly intervalMinutes: string | null;
  /** ИмяРеквизитаИсточника for the relative-to-subject mode. */
  readonly sourceAttributeName: string | null;
  /** Opaque reference to Расписание. */
  readonly scheduleRef: string | null;
  /** Opaque reference to Письмо (ИсходящиеПисьма). */
  readonly letterRef: string | null;
  readonly isSystem: boolean;
  readonly status: ReminderStatus;
  readonly sentAt: UtcTimestamp | null;
  readonly cancelledAt: UtcTimestamp | null;
  readonly cancelledByActorId: string | null;
  readonly sourceKey: string | null;
  readonly version: bigint;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

// ---------------------------------------------------------------------------
// Read receipts
// ---------------------------------------------------------------------------

export const READ_RECEIPT_ENTITY_KINDS = Object.freeze([
  "comment",
  "note",
  "reminder",
] as const);

export type ReadReceiptEntityKind =
  (typeof READ_RECEIPT_ENTITY_KINDS)[number];

const READ_RECEIPT_ENTITY_KIND_SET: ReadonlySet<string> = new Set(
  READ_RECEIPT_ENTITY_KINDS,
);

export const READER_ROLES = Object.freeze([
  "responsible",
  "executor",
  "initiator",
  "client",
  "author",
  "reader",
] as const);

export type CollaborationReaderRole = (typeof READER_ROLES)[number];

export interface ReadReceipt {
  readonly id: string;
  readonly tenantId: string;
  readonly entityKind: ReadReceiptEntityKind;
  readonly entityId: string;
  readonly readerActorId: string;
  readonly readerKind: CollaborationActorKind;
  readonly readerRole: CollaborationReaderRole;
  readonly readAt: UtcTimestamp;
  /** Stable idempotency key: (entityKind, entityId, readerActorId). */
  readonly sourceKey: string;
}

// ---------------------------------------------------------------------------
// Domain events
// ---------------------------------------------------------------------------

export const COLLABORATION_AUDIENCE_ROLES = Object.freeze([
  "executor",
  "responsible",
  "author",
  "initiator",
] as const);

export type CollaborationAudienceRole =
  (typeof COLLABORATION_AUDIENCE_ROLES)[number];

export interface CollaborationAudienceMember {
  readonly employeeId: string;
  readonly kind: SubjectEmployeeKind;
  readonly userId: string | null;
  /** Merged roles when one employee holds several subject roles. */
  readonly roles: readonly CollaborationAudienceRole[];
  /** M-011 comment-notification preference; M-040 applies per-channel rules. */
  readonly notifyOnComments: boolean;
}

export type CollaborationEventKind = "comment.created" | "reminder.sent";

interface CollaborationEventBase {
  readonly id: string;
  readonly tenantId: string;
  readonly kind: CollaborationEventKind;
  readonly aggregateId: string;
  readonly occurredAt: UtcTimestamp;
  /** Unique key that makes replay idempotent. */
  readonly idempotencyKey: string;
}

/**
 * New-comment-only notification. It is appended once, in the same transaction
 * as the comment, and never on an edit.
 */
export interface CommentCreatedEvent extends CollaborationEventBase {
  readonly kind: "comment.created";
  readonly commentId: string;
  readonly visibility: CommentVisibility;
  readonly subject: CommentSubject;
  readonly audience: readonly CollaborationAudienceMember[];
}

export interface ReminderSentEvent extends CollaborationEventBase {
  readonly kind: "reminder.sent";
  readonly reminderId: string;
  readonly audience: ReminderAudience;
  readonly dueAt: UtcTimestamp | null;
}

export type CollaborationEvent = CommentCreatedEvent | ReminderSentEvent;

// ---------------------------------------------------------------------------
// Persistence ports
// ---------------------------------------------------------------------------

export interface CommentRepository {
  readonly findById: (id: string) => Promise<Comment | null>;
  readonly findBySourceKey: (input: {
    readonly tenantId: string;
    readonly visibility: CommentVisibility;
    readonly sourceKey: string;
  }) => Promise<Comment | null>;
  readonly listBySubject: (input: {
    readonly tenantId: string;
    readonly subject: CommentSubject;
    readonly includeDeleted: boolean;
  }) => Promise<readonly Comment[]>;
  readonly insert: (comment: Comment) => Promise<void>;
  readonly save: (comment: Comment, expectedVersion: bigint) => Promise<void>;
}

export interface NoteRepository {
  readonly findById: (id: string) => Promise<Note | null>;
  readonly findBySourceKey: (
    tenantId: string,
    sourceKey: string,
  ) => Promise<Note | null>;
  readonly listByOwner: (
    tenantId: string,
    ownerUserId: string,
  ) => Promise<readonly Note[]>;
  readonly insert: (note: Note) => Promise<void>;
  readonly save: (note: Note, expectedVersion: bigint) => Promise<void>;
}

export interface ReminderRepository {
  readonly findById: (id: string) => Promise<Reminder | null>;
  readonly findBySourceKey: (
    tenantId: string,
    sourceKey: string,
  ) => Promise<Reminder | null>;
  readonly listByOwner: (
    tenantId: string,
    ownerUserId: string,
  ) => Promise<readonly Reminder[]>;
  readonly listDue: (input: {
    readonly tenantId: string;
    readonly ownerUserId: string;
    readonly dueBefore: UtcTimestamp;
  }) => Promise<readonly Reminder[]>;
  readonly insert: (reminder: Reminder) => Promise<void>;
  readonly save: (
    reminder: Reminder,
    expectedVersion: bigint,
  ) => Promise<void>;
}

export interface ReadReceiptRepository {
  readonly find: (input: {
    readonly tenantId: string;
    readonly entityKind: ReadReceiptEntityKind;
    readonly entityId: string;
    readonly readerActorId: string;
  }) => Promise<ReadReceipt | null>;
  readonly listByEntity: (input: {
    readonly tenantId: string;
    readonly entityKind: ReadReceiptEntityKind;
    readonly entityId: string;
  }) => Promise<readonly ReadReceipt[]>;
  readonly listByActor: (input: {
    readonly tenantId: string;
    readonly readerActorId: string;
    readonly entityKind: ReadReceiptEntityKind;
  }) => Promise<readonly ReadReceipt[]>;
  readonly insert: (receipt: ReadReceipt) => Promise<void>;
}

export interface CollaborationEventRepository {
  readonly findByIdempotencyKey: (
    idempotencyKey: string,
  ) => Promise<CollaborationEvent | null>;
  readonly listByAggregate: (input: {
    readonly tenantId: string;
    readonly aggregateId: string;
  }) => Promise<readonly CollaborationEvent[]>;
  /** Returns false (never throws) when the idempotency key already exists. */
  readonly append: (event: CollaborationEvent) => Promise<boolean>;
}

export interface CollaborationRepositories {
  readonly comments: CommentRepository;
  readonly notes: NoteRepository;
  readonly reminders: ReminderRepository;
  readonly receipts: ReadReceiptRepository;
  readonly events: CollaborationEventRepository;
}

export interface CollaborationTransaction extends CollaborationRepositories {
  readonly id: string;
}

/** PostgreSQL-ready unit of work; services never hold a pool. */
export interface CollaborationTransactionManager {
  readonly run: <TResult>(
    operation: (transaction: CollaborationTransaction) => Promise<TResult>,
  ) => Promise<TResult>;
}

// ---------------------------------------------------------------------------
// Subject, directory and visibility ports
// ---------------------------------------------------------------------------

/**
 * `tenantId: null` means "resolve the subject by id and let M-023 apply
 * counterparty isolation"; a client actor's employerId is a counterparty, so a
 * tenant-scoped lookup is impossible before the subject is known.
 */
export interface CollaborationTaskPort {
  readonly get: (input: {
    readonly tenantId: string | null;
    readonly taskId: string;
  }) => Promise<SubjectParticipants | null>;
}

export interface CollaborationRfcPort {
  readonly get: (input: {
    readonly tenantId: string | null;
    readonly rfcId: string;
  }) => Promise<SubjectParticipants | null>;
}

export interface CollaborationProjectPort {
  readonly get: (input: {
    readonly tenantId: string | null;
    readonly projectId: string;
  }) => Promise<SubjectParticipants | null>;
}

/**
 * Authorizes an arbitrary Catalog.Заметки.Предмет / reminder Источник. The
 * composition root binds it to the owning module's row authorization; M-023
 * never guesses subject permissions and treats a false/unknown result as one
 * uniform denial.
 */
export interface CollaborationSubjectVisibilityPort {
  readonly mayAccess: (input: {
    readonly tenantId: string;
    readonly actor: CollaborationActor;
    readonly subject: CollaborationSubjectRef;
  }) => Promise<boolean>;
}

/** Narrow M-011 employee projection; displayName is personal data. */
export interface CollaborationEmployeeReference {
  readonly employeeId: string;
  readonly kind: SubjectEmployeeKind;
  readonly tenantId: string;
  readonly userId: string | null;
  readonly counterpartyId: string | null;
  readonly displayName: string;
  /** M-011 ОповещатьОКомментарияхПоEmail/ПоTelegram preference (channel-agnostic here). */
  readonly notifyOnComments: boolean;
}

export interface CollaborationEmployeePort {
  readonly get: (input: {
    readonly tenantId: string;
    readonly kind: SubjectEmployeeKind;
    readonly employeeId: string;
  }) => Promise<CollaborationEmployeeReference | null>;
}

/** Actor-to-employee crosswalk owned by the composition root. */
export interface CollaborationActorPort {
  readonly resolveEmployee: (input: {
    readonly tenantId: string;
    readonly actorId: string;
  }) => Promise<CollaborationEmployeeReference | null>;
}

// ---------------------------------------------------------------------------
// Log markers (never include bodies, names, identifiers or payloads)
// ---------------------------------------------------------------------------

export const COLLABORATION_LOG_MARKERS = Object.freeze({
  validateVisibility: "[Collaboration][CommentService][BLOCK_VALIDATE_VISIBILITY]",
  parentRules: "[Collaboration][CommentService][BLOCK_PARENT_RULES]",
  resolveAudience: "[Collaboration][CommentService][BLOCK_RESOLVE_AUDIENCE]",
  createInternalComment:
    "[Collaboration][CommentService][BLOCK_CREATE_INTERNAL_COMMENT]",
  createClientComment:
    "[Collaboration][CommentService][BLOCK_CREATE_CLIENT_COMMENT]",
  updateComment: "[Collaboration][CommentService][BLOCK_UPDATE_COMMENT]",
  deleteComment: "[Collaboration][CommentService][BLOCK_DELETE_COMMENT]",
  commentView: "[Collaboration][CommentService][BLOCK_COMMENT_VIEW]",
  noteIsolation: "[Collaboration][NoteService][BLOCK_NOTE_ISOLATION]",
  createNote: "[Collaboration][NoteService][BLOCK_CREATE_NOTE]",
  updateNote: "[Collaboration][NoteService][BLOCK_UPDATE_NOTE]",
  deleteNote: "[Collaboration][NoteService][BLOCK_DELETE_NOTE]",
  scheduleReminder:
    "[Collaboration][ReminderService][BLOCK_SCHEDULE_REMINDER]",
  sendReminder: "[Collaboration][ReminderService][BLOCK_SEND_REMINDER]",
  cancelReminder: "[Collaboration][ReminderService][BLOCK_CANCEL_REMINDER]",
  markRead: "[Collaboration][ReadReceiptService][BLOCK_MARK_READ]",
  unreadCount: "[Collaboration][ReadReceiptService][BLOCK_UNREAD_COUNT]",
  commit: "[Collaboration][CollaborationUnitOfWork][BLOCK_COMMIT]",
  rollback: "[Collaboration][CollaborationUnitOfWork][BLOCK_ROLLBACK]",
  parityNotes: "[Collaboration][CollaborationPolicy][BLOCK_PARITY_NOTES]",
});

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

const MAX_ID_LENGTH = 128;
const MAX_NAME_LENGTH = 200;
const MAX_BODY_LENGTH = 1_000_000;
const MAX_REF_LENGTH = 512;
const MAX_IMAGE_NAME_LENGTH = 255;
const MAX_DESCRIPTION_LENGTH = 10_000;
const MAX_TEXT_LENGTH = 1_000_000;
const MAX_PRESENTATION_LENGTH = 100;
const MAX_SUBJECT_KIND_LENGTH = 64;
const MAX_DEADLINE_LOOKAHEAD_LIMIT = 1_000;

/**
 * Defensive reply bound. The dump has no depth column, so this is an
 * implementation guard against unbounded chains, not a dump-derived rule.
 */
export const COMMENT_MAX_DEPTH = 16;

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const SUBJECT_KIND_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
const INTERVAL_PATTERN = /^\d{1,12}(?:\.\d{1,6})?$/;
const BASE64_MARKER_PATTERN = /;base64,/i;
const INLINE_DATA_PATTERN = /^data:/i;

/**
 * Every command/actor/options value must be a plain object whose data lives
 * exclusively in its own properties. Inherited or accessor-backed fields are
 * rejected instead of silently read through the prototype chain, so an
 * inherited permissions array or visibility flag cannot bypass validation.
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
): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value !== value.trim() ||
    CONTROL_CHARACTER_PATTERN.test(value) ||
    value.length > maxLength
  ) {
    failInvalid(
      field,
      "must be a non-empty bounded string without surrounding whitespace or control characters.",
    );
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

function requireText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string" || value.length > maxLength) {
    failInvalid(field, "must be a bounded text value.");
  }
  if (CONTROL_CHARACTER_PATTERN.test(value)) {
    failInvalid(field, "must not contain control characters.");
  }
  return value;
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    failInvalid(field, "must be a boolean.");
  }
  return value;
}

function requireVersion(value: unknown, field = "expectedVersion"): bigint {
  if (typeof value !== "bigint" || value < 1n) {
    failInvalid(field, "must be a positive bigint.");
  }
  return value;
}

function requireUtc(value: unknown, field: string): UtcTimestamp {
  try {
    return toUtcTimestamp(value);
  } catch {
    failInvalid(field, "must be a canonical ISO UTC timestamp.");
  }
}

function nullableUtc(value: unknown, field: string): UtcTimestamp | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireUtc(value, field);
}

/**
 * Rich text and images are opaque storage references. Inline data, data URIs
 * and base64 payloads are refused so bytes can never enter the domain.
 */
function requireOpaqueRef(value: unknown, field: string): string {
  const ref = requireBoundedString(value, field, MAX_REF_LENGTH);
  if (INLINE_DATA_PATTERN.test(ref) || BASE64_MARKER_PATTERN.test(ref)) {
    failInvalid(field, "must be an opaque storage reference, not inline data.");
  }
  return ref;
}

function nullableOpaqueRef(value: unknown, field: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireOpaqueRef(value, field);
}

function nullableText(
  value: unknown,
  field: string,
  maxLength: number,
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireText(value, field, maxLength);
}

function requireSubjectRef(value: unknown, field: string): CollaborationSubjectRef {
  const record = requirementRecord(value, field);
  const kind = requireBoundedString(
    record["kind"],
    `${field}.kind`,
    MAX_SUBJECT_KIND_LENGTH,
  );
  if (!SUBJECT_KIND_PATTERN.test(kind)) {
    failInvalid(`${field}.kind`, "must be a lower-case reference-kind slug.");
  }
  return Object.freeze({ kind, id: requireId(record["id"], `${field}.id`) });
}

function nullableSubjectRef(
  value: unknown,
  field: string,
): CollaborationSubjectRef | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireSubjectRef(value, field);
}

function requireCommentSubject(value: unknown, field: string): CommentSubject {
  const record = requirementRecord(value, field);
  const kind = record["kind"];
  if (typeof kind !== "string" || !COMMENT_SUBJECT_KIND_SET.has(kind)) {
    failInvalid(
      `${field}.kind`,
      "must be one of the canonical comment subject kinds (task, rfc, project).",
    );
  }
  return Object.freeze({
    kind: kind as CommentSubjectKind,
    id: requireId(record["id"], `${field}.id`),
  });
}

function requireImages(
  value: unknown,
  field: string,
): readonly CommentImageReference[] {
  if (value === undefined || value === null) {
    return Object.freeze([]);
  }
  if (!Array.isArray(value)) {
    failInvalid(field, "must be an array of image references.");
  }
  if (value.length > 100) {
    failInvalid(field, "must contain at most 100 image references.");
  }
  const images: CommentImageReference[] = [];
  for (const [index, raw] of value.entries()) {
    const record = requirementRecord(raw, `${field}[${index}]`);
    images.push(
      Object.freeze({
        name: requireBoundedString(
          record["name"],
          `${field}[${index}].name`,
          MAX_IMAGE_NAME_LENGTH,
        ),
        imageRef: requireOpaqueRef(
          record["imageRef"],
          `${field}[${index}].imageRef`,
        ),
      }),
    );
  }
  return Object.freeze(images);
}

function requireEnum<T extends string>(
  value: unknown,
  field: string,
  allowed: ReadonlySet<string>,
  label: string,
): T {
  if (typeof value !== "string" || !allowed.has(value)) {
    failInvalid(field, `must be one of the canonical ${label} values.`);
  }
  return value as T;
}

function nullableEnum<T extends string>(
  value: unknown,
  field: string,
  allowed: ReadonlySet<string>,
  label: string,
): T | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireEnum<T>(value, field, allowed, label);
}

/** ИнтервалВремениНапоминания is a decimal resource: preserve it as a decimal string. */
function requireIntervalMinutes(value: unknown, field: string): string {
  if (typeof value !== "string" || !INTERVAL_PATTERN.test(value)) {
    failInvalid(field, "must be a plain non-negative decimal string.");
  }
  if (/^0+(?:\.0+)?$/.test(value)) {
    failInvalid(field, "must be greater than zero.");
  }
  return value;
}

function nullableIntervalMinutes(value: unknown, field: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireIntervalMinutes(value, field);
}

function requireScopeAssignment(
  value: unknown,
  index: number,
): CollaborationScopeAssignment {
  const record = requirementRecord(value, `projectAssignments[${index}]`);
  const projectId = requireId(
    record["projectId"],
    "projectAssignments.projectId",
  );
  const rawScopes = record["scopes"];
  if (!Array.isArray(rawScopes)) {
    failInvalid("projectAssignments.scopes", "must be an array.");
  }
  const scopes: CollaborationProjectScope[] = [];
  for (const rawScope of rawScopes) {
    if (typeof rawScope !== "string" || !PROJECT_SCOPE_SET.has(rawScope)) {
      failPolicy(
        "projectAssignments.scopes contains a scope outside the canonical M-003 set.",
        "projectAssignments.scopes",
        "scope",
      );
    }
    scopes.push(rawScope as CollaborationProjectScope);
  }
  return Object.freeze({ projectId, scopes: Object.freeze(scopes) });
}

function requireActor(value: unknown): CollaborationActor {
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
  const assignments: CollaborationScopeAssignment[] = [];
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

// ---------------------------------------------------------------------------
// Authorization helpers
// ---------------------------------------------------------------------------

function actorHasPermission(
  actor: CollaborationActor,
  permission: CollaborationPermission,
): boolean {
  if (actor.permissions.includes(permission)) {
    return true;
  }
  return actor.roles.some(
    (role) =>
      COLLABORATION_ROLE_PERMISSIONS[role]?.includes(permission) === true,
  );
}

function isFullRights(actor: CollaborationActor): boolean {
  return actor.roles.includes("administrator");
}

function isInternalParticipant(
  employeeId: string | null,
  participants: SubjectParticipants,
): boolean {
  if (employeeId === null) {
    return false;
  }
  return [participants.responsible, participants.executor, participants.author]
    .filter((ref): ref is SubjectEmployeeRef => ref !== null)
    .some((ref) => ref.employeeId === employeeId);
}

function clientCounterpartyParticipantIds(
  participants: SubjectParticipants,
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const ref of [participants.initiator, participants.author]) {
    if (ref !== null && ref.kind === "client") {
      ids.add(ref.employeeId);
    }
  }
  return ids;
}

// ---------------------------------------------------------------------------
// Comment visibility policy (pure)
// ---------------------------------------------------------------------------

export type CommentAccessDenialReason =
  | "tenant"
  | "stream"
  | "counterparty"
  | "participant"
  | "permission";

export type CommentAccessDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: CommentAccessDenialReason };

export interface CommentAccessInput {
  readonly actor: CollaborationActor;
  readonly comment: Comment;
  readonly participants: SubjectParticipants;
  /** The actor's resolved directory employee id, or null when unresolved. */
  readonly readerEmployeeId: string | null;
  readonly readerEmployeeKind: SubjectEmployeeKind | null;
}

const ALLOW: CommentAccessDecision = Object.freeze({ allowed: true });

function deny(reason: CommentAccessDenialReason): CommentAccessDecision {
  return Object.freeze({ allowed: false, reason });
}

/**
 * The single visibility oracle for both comment streams.
 *
 * Internal actors: the internal stream needs internalComment:read plus subject
 * participation (or user:manage); the client stream needs task:read plus
 * participation, internalComment:read or user:manage.
 *
 * Client actors: the internal stream is never reachable; the client stream
 * additionally requires the subject's own counterparty and a counterparty
 * participant identity, so another counterparty can never see it.
 */
export function evaluateCommentAccess(
  input: CommentAccessInput,
): CommentAccessDecision {
  const { actor, comment, participants, readerEmployeeId, readerEmployeeKind } =
    input;
  if (comment.tenantId !== participants.tenantId) {
    return deny("tenant");
  }
  if (actor.kind === "internal") {
    if (actor.employerId !== comment.tenantId) {
      return deny("tenant");
    }
    const participant = isInternalParticipant(readerEmployeeId, participants);
    const fullRights = isFullRights(actor);
    if (comment.visibility === "internal") {
      // The dump journal scopes the internal stream to the subject's
      // responsible/executor; internalComment:read opens it to non-participants.
      if (
        !participant &&
        !actorHasPermission(actor, "internalComment:read") &&
        !actorHasPermission(actor, "user:manage") &&
        !fullRights
      ) {
        return deny("participant");
      }
      return ALLOW;
    }
    if (!actorHasPermission(actor, "task:read")) {
      return deny("permission");
    }
    if (
      !participant &&
      !actorHasPermission(actor, "internalComment:read") &&
      !actorHasPermission(actor, "user:manage") &&
      !fullRights
    ) {
      return deny("participant");
    }
    return ALLOW;
  }

  // Client actors never see the internal stream, whatever they are granted.
  if (comment.visibility === "internal") {
    return deny("stream");
  }
  if (
    participants.counterpartyId === null ||
    actor.employerId !== participants.counterpartyId
  ) {
    return deny("counterparty");
  }
  if (!actorHasPermission(actor, "task:read")) {
    return deny("permission");
  }
  if (readerEmployeeKind !== "client" || readerEmployeeId === null) {
    return deny("participant");
  }
  const counterpartyParticipants = clientCounterpartyParticipantIds(participants);
  const authoredByActor =
    comment.authorKind === "client" &&
    comment.authorEmployeeId === readerEmployeeId;
  if (!counterpartyParticipants.has(readerEmployeeId) && !authoredByActor) {
    return deny("participant");
  }
  return ALLOW;
}

// ---------------------------------------------------------------------------
// Parent reply rules
// ---------------------------------------------------------------------------

export interface CommentParentResolution {
  readonly parentId: string | null;
  readonly depth: number;
}

/**
 * Reply rules: a parent must exist in the same tenant, belong to the same
 * stream and subject, be alive, and form an acyclic chain of bounded depth.
 */
async function resolveCommentParent(
  transaction: CollaborationTransaction,
  input: {
    readonly tenantId: string;
    readonly subject: CommentSubject;
    readonly visibility: CommentVisibility;
    readonly parentId: string | null;
    readonly selfId: string;
    readonly logger: DatabaseLogger;
  },
): Promise<CommentParentResolution> {
  if (input.parentId === null) {
    return Object.freeze({ parentId: null, depth: 1 });
  }
  const parent = await transaction.comments.findById(input.parentId);
  if (parent === null || parent.tenantId !== input.tenantId) {
    failInvalid("parentId", "must reference an existing comment in the same tenant.");
  }
  if (parent.visibility !== input.visibility) {
    failInvalid("parentId", "must belong to the same comment stream.");
  }
  if (
    parent.subject.kind !== input.subject.kind ||
    parent.subject.id !== input.subject.id
  ) {
    failInvalid("parentId", "must belong to the same subject.");
  }
  if (parent.deletedAt !== null) {
    failPolicy(
      "A soft-deleted comment cannot receive replies.",
      "parentId",
      "parent-deleted",
    );
  }
  if (parent.id === input.selfId) {
    failInvalid("parentId", "must not be the comment itself.");
  }

  // START_BLOCK_PARENT_RULES
  // The reply becomes parent.depth+1; the walk below proves the chain is
  // complete, acyclic and within the guard without trusting the stored depth.
  const depth = parent.depth + 1;
  if (depth > COMMENT_MAX_DEPTH) {
    failPolicy(
      `Reply depth must not exceed ${COMMENT_MAX_DEPTH}.`,
      "parentId",
      "reply-depth",
    );
  }
  let current: Comment = parent;
  let chainLength = 1;
  const seen = new Set<string>([parent.id]);
  while (current.parentId !== null) {
    chainLength += 1;
    if (chainLength > COMMENT_MAX_DEPTH) {
      failPolicy(
        `Reply depth must not exceed ${COMMENT_MAX_DEPTH}.`,
        "parentId",
        "reply-depth",
      );
    }
    const ancestor: Comment | null = await transaction.comments.findById(
      current.parentId,
    );
    if (ancestor === null || ancestor.tenantId !== input.tenantId) {
      failInvalid("parentId", "must form a complete parent chain in the tenant.");
    }
    if (ancestor.id === input.selfId) {
      failInvalid("parentId", "must not create a reply cycle.");
    }
    if (seen.has(ancestor.id)) {
      failPolicy(
        "The comment parent chain contains a cycle.",
        "parentId",
        "reply-cycle",
      );
    }
    seen.add(ancestor.id);
    current = ancestor;
  }
  logSafely(
    input.logger,
    "info",
    `${COLLABORATION_LOG_MARKERS.parentRules} Parent reply chain verified.`,
  );
  return Object.freeze({ parentId: parent.id, depth });
  // END_BLOCK_PARENT_RULES
}

// ---------------------------------------------------------------------------
// Notification audience (dump-derived)
// ---------------------------------------------------------------------------

/**
 * Faithful port of CommonModules.ОбщийЗадачи.СоздатьОповещениеПоКомментарию:
 * an internal comment targets the executor, a client comment targets the
 * subject initiator (the author for Задание/Проект), and the subject
 * responsible and author are always added; one employee is listed once with
 * merged roles. The per-channel preference is carried, never silently dropped,
 * because M-040 owns channel filtering.
 */
async function resolveCommentAudience(
  employees: CollaborationEmployeePort,
  tenantId: string,
  comment: Comment,
  participants: SubjectParticipants,
): Promise<readonly CollaborationAudienceMember[]> {
  const candidates: { ref: SubjectEmployeeRef; role: CollaborationAudienceRole }[] =
    [];
  if (comment.visibility === "internal") {
    if (participants.executor !== null) {
      candidates.push({ ref: participants.executor, role: "executor" });
    }
  } else if (comment.subject.kind === "task") {
    if (participants.initiator !== null) {
      candidates.push({ ref: participants.initiator, role: "initiator" });
    }
  } else if (participants.author !== null) {
    candidates.push({ ref: participants.author, role: "initiator" });
  }
  if (participants.responsible !== null) {
    candidates.push({ ref: participants.responsible, role: "responsible" });
  }
  if (participants.author !== null) {
    candidates.push({ ref: participants.author, role: "author" });
  }

  const merged = new Map<string, { ref: SubjectEmployeeRef; roles: CollaborationAudienceRole[] }>();
  for (const candidate of candidates) {
    const key = `${candidate.ref.kind}:${candidate.ref.employeeId}`;
    const existing = merged.get(key);
    if (existing === undefined) {
      merged.set(key, {
        ref: candidate.ref,
        roles: [candidate.role],
      });
      continue;
    }
    if (!existing.roles.includes(candidate.role)) {
      existing.roles.push(candidate.role);
    }
  }

  const audience: CollaborationAudienceMember[] = [];
  for (const entry of merged.values()) {
    const employee = await employees.get({
      tenantId,
      kind: entry.ref.kind,
      employeeId: entry.ref.employeeId,
    });
    if (employee === null) {
      // An unresolvable participant is skipped instead of inventing a contact.
      continue;
    }
    audience.push(
      Object.freeze({
        employeeId: employee.employeeId,
        kind: employee.kind,
        userId: employee.userId,
        roles: Object.freeze([...entry.roles]),
        notifyOnComments: employee.notifyOnComments,
      }),
    );
  }
  return Object.freeze(audience);
}

// ---------------------------------------------------------------------------
// Logging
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
// Runtime composition
// ---------------------------------------------------------------------------

export interface CollaborationServiceOptions {
  readonly transactions: CollaborationTransactionManager;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly idGenerator: IdGenerator;
  readonly tasks: CollaborationTaskPort;
  readonly rfcs: CollaborationRfcPort;
  readonly projects: CollaborationProjectPort;
  readonly subjectVisibility: CollaborationSubjectVisibilityPort;
  readonly employees: CollaborationEmployeePort;
  readonly actors: CollaborationActorPort;
}

interface CollaborationRuntime {
  readonly transactions: CollaborationTransactionManager;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly idGenerator: IdGenerator;
  readonly tasks: CollaborationTaskPort;
  readonly rfcs: CollaborationRfcPort;
  readonly projects: CollaborationProjectPort;
  readonly subjectVisibility: CollaborationSubjectVisibilityPort;
  readonly employees: CollaborationEmployeePort;
  readonly actors: CollaborationActorPort;
}

function createRuntime(
  options: CollaborationServiceOptions,
): CollaborationRuntime {
  const record = requirementRecord(options, "options");
  if (typeof record["transactions"] !== "object" || record["transactions"] === null) {
    failInvalid("options.transactions", "must provide a transaction manager.");
  }
  if (typeof record["clock"] !== "object" || record["clock"] === null) {
    failInvalid("options.clock", "must provide a clock.");
  }
  if (typeof record["idGenerator"] !== "function") {
    failInvalid("options.idGenerator", "must provide an id generator function.");
  }
  return Object.freeze({
    transactions: options.transactions,
    clock: options.clock,
    logger: resolveLogger(options.logger),
    idGenerator: options.idGenerator,
    tasks: options.tasks,
    rfcs: options.rfcs,
    projects: options.projects,
    subjectVisibility: options.subjectVisibility,
    employees: options.employees,
    actors: options.actors,
  });
}

function nowUtc(runtime: CollaborationRuntime): UtcTimestamp {
  return requireUtc(runtime.clock.now(), "clock.now");
}

function nextId(runtime: CollaborationRuntime): string {
  const generated = runtime.idGenerator();
  if (typeof generated !== "string" || generated.length === 0) {
    failInvalid("idGenerator", "must return a non-empty identifier.");
  }
  return requireId(generated, "idGenerator");
}

async function resolveSubjectParticipants(
  runtime: CollaborationRuntime,
  tenantId: string | null,
  subject: CommentSubject,
): Promise<SubjectParticipants | null> {
  try {
    switch (subject.kind) {
      case "task":
        return await runtime.tasks.get({ tenantId, taskId: subject.id });
      case "rfc":
        return await runtime.rfcs.get({ tenantId, rfcId: subject.id });
      case "project":
        return await runtime.projects.get({ tenantId, projectId: subject.id });
    }
  } catch {
    // A port failure is indistinguishable from an unavailable subject.
    return null;
  }
}

/**
 * Resolves the subject and applies tenant/counterparty row isolation. An
 * unknown, foreign-tenant or foreign-counterparty subject yields the same
 * denial so subject existence never leaks.
 */
async function requireSubjectForActor(
  runtime: CollaborationRuntime,
  actor: CollaborationActor,
  subject: CommentSubject,
): Promise<SubjectParticipants> {
  const participants = await resolveSubjectParticipants(
    runtime,
    actor.kind === "internal" ? actor.employerId : null,
    subject,
  );
  if (participants === null) {
    failSubjectUnavailable();
  }
  if (actor.kind === "internal") {
    if (participants.tenantId !== actor.employerId) {
      failSubjectUnavailable();
    }
    return participants;
  }
  if (
    participants.counterpartyId === null ||
    participants.counterpartyId !== actor.employerId
  ) {
    failSubjectUnavailable();
  }
  return participants;
}

async function resolveActorEmployee(
  runtime: CollaborationRuntime,
  actor: CollaborationActor,
  tenantId: string,
): Promise<CollaborationEmployeeReference | null> {
  try {
    const employee = await runtime.actors.resolveEmployee({
      tenantId,
      actorId: actor.id,
    });
    if (employee === null) {
      return null;
    }
    if (employee.tenantId !== tenantId || employee.kind !== actor.kind) {
      return null;
    }
    if (
      actor.kind === "client" &&
      employee.counterpartyId !== null &&
      employee.counterpartyId !== actor.employerId
    ) {
      return null;
    }
    return employee;
  } catch {
    return null;
  }
}

async function requireActorEmployee(
  runtime: CollaborationRuntime,
  actor: CollaborationActor,
  tenantId: string,
): Promise<CollaborationEmployeeReference> {
  const employee = await resolveActorEmployee(runtime, actor, tenantId);
  if (employee === null) {
    failUnknownReference("actor.employeeId", "employee");
  }
  return employee;
}

// ---------------------------------------------------------------------------
// Comment visibility enforcement (marker BLOCK_VALIDATE_VISIBILITY)
// ---------------------------------------------------------------------------

function assertCommentVisibility(
  runtime: CollaborationRuntime,
  actor: CollaborationActor,
  comment: Comment,
  participants: SubjectParticipants,
  employee: CollaborationEmployeeReference | null,
): void {
  // START_BLOCK_VALIDATE_VISIBILITY
  const decision = evaluateCommentAccess({
    actor,
    comment,
    participants,
    readerEmployeeId: employee === null ? null : employee.employeeId,
    readerEmployeeKind: employee === null ? null : employee.kind,
  });
  logSafely(
    runtime.logger,
    "info",
    `${COLLABORATION_LOG_MARKERS.validateVisibility} Visibility evaluated. ${
      decision.allowed ? "Allowed." : "Denied."
    }`,
  );
  if (!decision.allowed) {
    if (actor.kind === "client") {
      // Uniform not-found keeps a comment id from becoming an existence oracle.
      failNotFound("comment");
    }
    failAccessDenied(decision.reason, "commentId");
  }
  // END_BLOCK_VALIDATE_VISIBILITY
}

function assertCanWriteComment(
  actor: CollaborationActor,
  employee: CollaborationEmployeeReference | null,
  participants: SubjectParticipants,
  visibility: CommentVisibility,
): void {
  if (!actorHasPermission(actor, "task:comment")) {
    failPolicy("The actor may not comment.", "permission", "task-comment");
  }
  if (visibility === "internal") {
    if (actor.kind !== "internal") {
      failPolicy(
        "Client actors may not write internal comments.",
        "visibility",
        "internal-stream",
      );
    }
    if (employee === null || employee.kind !== "internal") {
      failPolicy(
        "An internal comment requires an internal employee identity.",
        "actor.employeeId",
        "internal-author",
      );
    }
    const participant = isInternalParticipant(employee.employeeId, participants);
    if (
      !participant &&
      !actorHasPermission(actor, "internalComment:read") &&
      !actorHasPermission(actor, "user:manage") &&
      !isFullRights(actor)
    ) {
      failPolicy(
        "Only subject participants may write internal comments.",
        "actor.employeeId",
        "participant",
      );
    }
    return;
  }
  if (actor.kind === "client") {
    if (
      employee === null ||
      employee.kind !== "client" ||
      !clientCounterpartyParticipantIds(participants).has(employee.employeeId)
    ) {
      failPolicy(
        "Only a counterparty participant may write in the client stream.",
        "actor.employeeId",
        "counterparty-participant",
      );
    }
    return;
  }
  const participant =
    employee === null
      ? false
      : isInternalParticipant(employee.employeeId, participants);
  if (
    !participant &&
    !actorHasPermission(actor, "internalComment:read") &&
    !actorHasPermission(actor, "user:manage") &&
    !isFullRights(actor)
  ) {
    failPolicy(
      "Only subject participants may write in the client stream.",
      "actor.employeeId",
      "participant",
    );
  }
}

// ---------------------------------------------------------------------------
// Comment service
// ---------------------------------------------------------------------------

export interface CreateInternalCommentInput {
  readonly subject: CommentSubject;
  readonly bodyText: string;
  readonly richTextRef?: string | null;
  readonly images?: readonly CommentImageReference[];
  readonly parentId?: string | null;
  readonly sourceKey?: string | null;
  readonly important?: boolean;
}

export interface CreateClientCommentInput {
  readonly subject: CommentSubject;
  readonly bodyText: string;
  readonly richTextRef?: string | null;
  readonly parentId?: string | null;
  readonly sourceKey?: string | null;
  readonly important?: boolean;
}

export interface UpdateCommentInput {
  readonly commentId: string;
  readonly bodyText?: string;
  readonly richTextRef?: string | null;
  readonly important?: boolean;
  readonly expectedVersion: bigint;
}

export interface DeleteCommentInput {
  readonly commentId: string;
  readonly expectedVersion: bigint;
}

export interface ListCommentsQuery {
  readonly subject: CommentSubject;
  readonly visibility?: CommentVisibility | null;
  readonly includeDeleted?: boolean;
}

export interface GetCommentOptions {
  readonly includeDeleted?: boolean;
}

export interface CommentWriteResult {
  readonly comment: Comment;
  readonly event: CommentCreatedEvent | null;
  readonly created: boolean;
}

export interface CommentService {
  readonly createInternal: (
    actor: CollaborationActor,
    input: CreateInternalCommentInput,
  ) => Promise<CommentWriteResult>;
  readonly createClient: (
    actor: CollaborationActor,
    input: CreateClientCommentInput,
  ) => Promise<CommentWriteResult>;
  readonly update: (
    actor: CollaborationActor,
    input: UpdateCommentInput,
  ) => Promise<CommentWriteResult>;
  readonly softDelete: (
    actor: CollaborationActor,
    input: DeleteCommentInput,
  ) => Promise<CommentWriteResult>;
  readonly get: (
    actor: CollaborationActor,
    commentId: string,
    options?: GetCommentOptions,
  ) => Promise<Comment>;
  readonly list: (
    actor: CollaborationActor,
    query: ListCommentsQuery,
  ) => Promise<readonly Comment[]>;
}

interface ParsedCreateComment {
  readonly subject: CommentSubject;
  readonly bodyText: string;
  readonly richTextRef: string | null;
  readonly images: readonly CommentImageReference[];
  readonly parentId: string | null;
  readonly sourceKey: string | null;
  readonly important: boolean;
}

function requireCreateCommentInput(
  value: unknown,
  allowImages: boolean,
): ParsedCreateComment {
  const record = requirementRecord(value, "input");
  const bodyText = requireText(record["bodyText"], "bodyText", MAX_BODY_LENGTH);
  if (bodyText.trim().length === 0) {
    failInvalid("bodyText", "must not be empty.");
  }
  if (!allowImages && has(record, "images")) {
    failInvalid(
      "images",
      "must not be provided for the client comment stream, which stores images inside the rich-text reference.",
    );
  }
  const images = allowImages
    ? requireImages(record["images"], "images")
    : Object.freeze([]);
  return Object.freeze({
    subject: requireCommentSubject(record["subject"], "subject"),
    bodyText,
    richTextRef: nullableOpaqueRef(record["richTextRef"], "richTextRef"),
    images,
    parentId: nullableId(record["parentId"], "parentId"),
    sourceKey: nullableId(record["sourceKey"], "sourceKey"),
    important: has(record, "important")
      ? requireBoolean(record["important"], "important")
      : false,
  });
}

async function loadComment(
  transaction: CollaborationTransaction,
  actor: CollaborationActor,
  commentId: string,
): Promise<Comment> {
  const comment = await transaction.comments.findById(commentId);
  if (comment === null) {
    failNotFound("comment");
  }
  if (actor.kind === "internal" && comment.tenantId !== actor.employerId) {
    failNotFound("comment");
  }
  return comment;
}

function assertAuditAuthority(
  actor: CollaborationActor,
  employee: CollaborationEmployeeReference | null,
  participants: SubjectParticipants,
): void {
  if (actor.kind !== "internal") {
    failPolicy(
      "Only internal auditors may read deleted comments.",
      "includeDeleted",
      "audit",
    );
  }
  if (
    !actorHasPermission(actor, "internalComment:read") &&
    !isFullRights(actor)
  ) {
    failPolicy(
      "Reading deleted comments requires internalComment:read.",
      "includeDeleted",
      "audit",
    );
  }
  const participant =
    employee === null
      ? false
      : isInternalParticipant(employee.employeeId, participants);
  if (
    !participant &&
    !actorHasPermission(actor, "user:manage") &&
    !isFullRights(actor)
  ) {
    failPolicy(
      "Deleted comments are visible to subject participants only.",
      "includeDeleted",
      "audit",
    );
  }
}

function resolveCreationReaderRole(
  employee: CollaborationEmployeeReference,
  participants: SubjectParticipants,
  visibility: CommentVisibility,
): CollaborationReaderRole {
  if (participants.responsible?.employeeId === employee.employeeId) {
    return "responsible";
  }
  if (
    visibility === "internal" &&
    participants.executor?.employeeId === employee.employeeId
  ) {
    return "executor";
  }
  if (
    visibility === "client" &&
    employee.kind === "client" &&
    clientCounterpartyParticipantIds(participants).has(employee.employeeId)
  ) {
    return "initiator";
  }
  return "author";
}

async function insertReceiptOnce(
  transaction: CollaborationTransaction,
  receipt: ReadReceipt,
): Promise<boolean> {
  const existing = await transaction.receipts.find({
    tenantId: receipt.tenantId,
    entityKind: receipt.entityKind,
    entityId: receipt.entityId,
    readerActorId: receipt.readerActorId,
  });
  if (existing !== null) {
    return false;
  }
  await transaction.receipts.insert(receipt);
  return true;
}

// START_CONTRACT: createCommentService
// INPUTS: Injected transaction manager, clock, logger, id generator, task/RFC/project,
//         subject-visibility, employee and actor ports.
// OUTPUTS: CommentService with structurally separated internal/client streams.
// ERRORS: Typed COLLABORATION_* errors; client denials are uniformly NOT_FOUND and
//         unavailable subjects uniformly ACCESS_DENIED so existence never leaks.
// END_CONTRACT: createCommentService
export function createCommentService(
  options: CollaborationServiceOptions,
): CommentService {
  const runtime = createRuntime(options);

  const create = async (
    actorInput: unknown,
    input: unknown,
    visibility: CommentVisibility,
  ): Promise<CommentWriteResult> => {
    const actor = requireActor(actorInput);
    const parsed = requireCreateCommentInput(input, visibility === "internal");
    if (visibility === "internal" && parsed.subject.kind !== "task") {
      failInvalid(
        "subject.kind",
        "must be a task for the internal comment stream (Catalog.КомментарииИсполнителя links Document.Задача only).",
      );
    }
    return runtime.transactions.run(async (transaction) => {
      const participants = await requireSubjectForActor(
        runtime,
        actor,
        parsed.subject,
      );
      const authorEmployee = await requireActorEmployee(
        runtime,
        actor,
        participants.tenantId,
      );
      assertCanWriteComment(actor, authorEmployee, participants, visibility);
      if (parsed.sourceKey !== null) {
        const existing = await transaction.comments.findBySourceKey({
          tenantId: participants.tenantId,
          visibility,
          sourceKey: parsed.sourceKey,
        });
        if (existing !== null) {
          return Object.freeze({
            comment: existing,
            event: null,
            created: false,
          });
        }
      }
      const id = nextId(runtime);
      const parent = await resolveCommentParent(transaction, {
        tenantId: participants.tenantId,
        subject: parsed.subject,
        visibility,
        parentId: parsed.parentId,
        selfId: id,
        logger: runtime.logger,
      });
      const now = nowUtc(runtime);
      const authorIsExecutor =
        participants.executor?.employeeId === authorEmployee.employeeId;
      const authorIsClient = authorEmployee.kind === "client";
      const responsibleReadAt =
        participants.responsible?.employeeId === authorEmployee.employeeId
          ? now
          : null;

      const base = {
        id,
        tenantId: participants.tenantId,
        subject: parsed.subject,
        parentId: parent.parentId,
        depth: parent.depth,
        commentedAt: now,
        authorActorId: actor.id,
        authorKind: authorEmployee.kind,
        authorEmployeeId: authorEmployee.employeeId,
        authorName: requireText(
          authorEmployee.displayName,
          "employee.displayName",
          MAX_NAME_LENGTH,
        ),
        bodyText: parsed.bodyText,
        richTextRef: parsed.richTextRef,
        responsibleReadAt,
        important: parsed.important,
        deletedAt: null,
        deletedByActorId: null,
        sourceKey: parsed.sourceKey,
        version: 1n,
        createdAt: now,
        updatedAt: now,
      } as const;

      const comment: Comment =
        visibility === "internal"
          ? Object.freeze({
              ...base,
              visibility: "internal",
              authorIsExecutor,
              executorReadAt: authorIsExecutor ? now : null,
              images: parsed.images,
            })
          : Object.freeze({
              ...base,
              visibility: "client",
              authorIsClient,
              clientReadAt:
                authorIsClient &&
                clientCounterpartyParticipantIds(participants).has(
                  authorEmployee.employeeId,
                )
                  ? now
                  : null,
            });

      await transaction.comments.insert(comment);

      // The dump stamped a read slot on write; the receipt is the durable form.
      await insertReceiptOnce(
        transaction,
        Object.freeze({
          id: nextId(runtime),
          tenantId: participants.tenantId,
          entityKind: "comment" as const,
          entityId: comment.id,
          readerActorId: actor.id,
          readerKind: actor.kind,
          readerRole: resolveCreationReaderRole(
            authorEmployee,
            participants,
            visibility,
          ),
          readAt: now,
          sourceKey: `comment:${comment.id}:${actor.id}`,
        }),
      );

      const audience = await resolveCommentAudience(
        runtime.employees,
        participants.tenantId,
        comment,
        participants,
      );
      logSafely(
        runtime.logger,
        "info",
        `${COLLABORATION_LOG_MARKERS.resolveAudience} Audience resolved.`,
      );
      const event: CommentCreatedEvent = Object.freeze({
        id: nextId(runtime),
        tenantId: participants.tenantId,
        kind: "comment.created" as const,
        aggregateId: comment.id,
        occurredAt: now,
        idempotencyKey: `comment.created:${comment.id}`,
        commentId: comment.id,
        visibility,
        subject: comment.subject,
        audience,
      });
      const appended = await transaction.events.append(event);
      logSafely(
        runtime.logger,
        "info",
        `${
          visibility === "internal"
            ? COLLABORATION_LOG_MARKERS.createInternalComment
            : COLLABORATION_LOG_MARKERS.createClientComment
        } Comment created.`,
      );
      return Object.freeze({
        comment,
        event: appended ? event : null,
        created: true,
      });
    });
  };

  const createInternal = (
    actor: CollaborationActor,
    input: CreateInternalCommentInput,
  ): Promise<CommentWriteResult> => create(actor, input, "internal");

  const createClient = (
    actor: CollaborationActor,
    input: CreateClientCommentInput,
  ): Promise<CommentWriteResult> => create(actor, input, "client");

  const update = async (
    actorInput: unknown,
    input: unknown,
  ): Promise<CommentWriteResult> => {
    const actor = requireActor(actorInput);
    const record = requirementRecord(input, "input");
    const commentId = requireId(record["commentId"], "commentId");
    const expectedVersion = requireVersion(record["expectedVersion"]);
    const bodyText = has(record, "bodyText")
      ? requireText(record["bodyText"], "bodyText", MAX_BODY_LENGTH)
      : null;
    if (bodyText !== null && bodyText.trim().length === 0) {
      failInvalid("bodyText", "must not be empty.");
    }
    const richTextRef = has(record, "richTextRef")
      ? nullableOpaqueRef(record["richTextRef"], "richTextRef")
      : null;
    const important = has(record, "important")
      ? requireBoolean(record["important"], "important")
      : null;
    if (bodyText === null && richTextRef === null && important === null) {
      failInvalid("input", "must change at least one comment field.");
    }
    return runtime.transactions.run(async (transaction) => {
      const comment = await loadComment(transaction, actor, commentId);
      const participants = await requireSubjectForActor(
        runtime,
        actor,
        comment.subject,
      );
      const employee = await resolveActorEmployee(
        runtime,
        actor,
        participants.tenantId,
      );
      assertCommentVisibility(runtime, actor, comment, participants, employee);
      if (comment.deletedAt !== null) {
        failPolicy(
          "A soft-deleted comment cannot be edited.",
          "commentId",
          "comment-deleted",
        );
      }
      const isAuthor =
        employee !== null && employee.employeeId === comment.authorEmployeeId;
      if (
        !isAuthor &&
        !actorHasPermission(actor, "user:manage") &&
        !isFullRights(actor)
      ) {
        failPolicy(
          "Only the author may edit a comment.",
          "commentId",
          "comment-author",
        );
      }
      const now = nowUtc(runtime);
      const updated: Comment =
        comment.visibility === "internal"
          ? Object.freeze({
              ...comment,
              bodyText: bodyText ?? comment.bodyText,
              richTextRef:
                has(record, "richTextRef") ? richTextRef : comment.richTextRef,
              important: important ?? comment.important,
              version: comment.version + 1n,
              updatedAt: now,
            })
          : Object.freeze({
              ...comment,
              bodyText: bodyText ?? comment.bodyText,
              richTextRef:
                has(record, "richTextRef") ? richTextRef : comment.richTextRef,
              important: important ?? comment.important,
              version: comment.version + 1n,
              updatedAt: now,
            });
      await transaction.comments.save(updated, expectedVersion);
      logSafely(
        runtime.logger,
        "info",
        `${COLLABORATION_LOG_MARKERS.updateComment} Comment edited without notification.`,
      );
      return Object.freeze({
        comment: updated,
        event: null,
        created: false,
      });
    });
  };

  const softDelete = async (
    actorInput: unknown,
    input: unknown,
  ): Promise<CommentWriteResult> => {
    const actor = requireActor(actorInput);
    const record = requirementRecord(input, "input");
    const commentId = requireId(record["commentId"], "commentId");
    const expectedVersion = requireVersion(record["expectedVersion"]);
    return runtime.transactions.run(async (transaction) => {
      const comment = await loadComment(transaction, actor, commentId);
      const participants = await requireSubjectForActor(
        runtime,
        actor,
        comment.subject,
      );
      const employee = await resolveActorEmployee(
        runtime,
        actor,
        participants.tenantId,
      );
      assertCommentVisibility(runtime, actor, comment, participants, employee);
      if (comment.deletedAt !== null) {
        failPolicy(
          "The comment is already soft-deleted.",
          "commentId",
          "comment-deleted",
        );
      }
      const isAuthor =
        employee !== null && employee.employeeId === comment.authorEmployeeId;
      if (
        !isAuthor &&
        !actorHasPermission(actor, "user:manage") &&
        !isFullRights(actor)
      ) {
        failPolicy(
          "Only the author may delete a comment.",
          "commentId",
          "comment-author",
        );
      }
      const now = nowUtc(runtime);
      const updated: Comment = Object.freeze({
        ...comment,
        deletedAt: now,
        deletedByActorId: actor.id,
        version: comment.version + 1n,
        updatedAt: now,
      });
      await transaction.comments.save(updated, expectedVersion);
      logSafely(
        runtime.logger,
        "info",
        `${COLLABORATION_LOG_MARKERS.deleteComment} Comment soft-deleted with audit metadata.`,
      );
      return Object.freeze({
        comment: updated,
        event: null,
        created: false,
      });
    });
  };

  const get = async (
    actorInput: unknown,
    commentIdInput: unknown,
    getOptions: GetCommentOptions = {},
  ): Promise<Comment> => {
    const actor = requireActor(actorInput);
    const commentId = requireId(commentIdInput, "commentId");
    const includeDeleted =
      getOptions.includeDeleted === undefined
        ? false
        : requireBoolean(getOptions.includeDeleted, "options.includeDeleted");
    return runtime.transactions.run(async (transaction) => {
      const comment = await loadComment(transaction, actor, commentId);
      const participants = await requireSubjectForActor(
        runtime,
        actor,
        comment.subject,
      );
      const employee = await resolveActorEmployee(
        runtime,
        actor,
        participants.tenantId,
      );
      assertCommentVisibility(runtime, actor, comment, participants, employee);
      if (comment.deletedAt !== null) {
        if (!includeDeleted) {
          if (actor.kind === "client") {
            failNotFound("comment");
          }
          failAccessDenied("comment-deleted", "commentId");
        }
        assertAuditAuthority(actor, employee, participants);
      }
      logSafely(
        runtime.logger,
        "info",
        `${COLLABORATION_LOG_MARKERS.commentView} Comment projected.`,
      );
      return comment;
    });
  };

  const list = async (
    actorInput: unknown,
    query: unknown,
  ): Promise<readonly Comment[]> => {
    const actor = requireActor(actorInput);
    const record = requirementRecord(query, "query");
    const subject = requireCommentSubject(record["subject"], "subject");
    const visibility = nullableEnum<CommentVisibility>(
      record["visibility"],
      "visibility",
      new Set(COMMENT_VISIBILITIES),
      "comment visibility",
    );
    const includeDeleted = has(record, "includeDeleted")
      ? requireBoolean(record["includeDeleted"], "includeDeleted")
      : false;
    return runtime.transactions.run(async (transaction) => {
      const participants = await requireSubjectForActor(runtime, actor, subject);
      const employee = await resolveActorEmployee(
        runtime,
        actor,
        participants.tenantId,
      );
      if (includeDeleted) {
        assertAuditAuthority(actor, employee, participants);
      }
      const comments = await transaction.comments.listBySubject({
        tenantId: participants.tenantId,
        subject,
        includeDeleted,
      });
      const visible: Comment[] = [];
      for (const comment of comments) {
        if (
          !isCommentVisible(
            runtime,
            actor,
            comment,
            participants,
            employee,
          )
        ) {
          continue;
        }
        if (visibility === null || comment.visibility === visibility) {
          visible.push(comment);
        }
      }
      visible.sort((left, right) => {
        if (left.commentedAt === right.commentedAt) {
          return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
        }
        return left.commentedAt < right.commentedAt ? -1 : 1;
      });
      logSafely(
        runtime.logger,
        "info",
        `${COLLABORATION_LOG_MARKERS.commentView} Comment list projected.`,
      );
      return Object.freeze(visible);
    });
  };

  return Object.freeze({
    createInternal,
    createClient,
    update,
    softDelete,
    get,
    list,
  });
}

/**
 * List filtering uses the same oracle without throwing: the caller has already
 * proven subject access, and invisible comments are simply omitted.
 */
function isCommentVisible(
  runtime: CollaborationRuntime,
  actor: CollaborationActor,
  comment: Comment,
  participants: SubjectParticipants,
  employee: CollaborationEmployeeReference | null,
): boolean {
  const decision = evaluateCommentAccess({
    actor,
    comment,
    participants,
    readerEmployeeId: employee === null ? null : employee.employeeId,
    readerEmployeeKind: employee === null ? null : employee.kind,
  });
  logSafely(
    runtime.logger,
    "info",
    `${COLLABORATION_LOG_MARKERS.validateVisibility} Visibility evaluated. ${
      decision.allowed ? "Allowed." : "Denied."
    }`,
  );
  return decision.allowed;
}

// ---------------------------------------------------------------------------
// Note service
// ---------------------------------------------------------------------------

export interface CreateNoteInput {
  readonly subject?: CollaborationSubjectRef | null;
  readonly subjectPresentation?: string | null;
  readonly text?: string;
  readonly richTextRef?: string | null;
  readonly shared?: boolean;
  readonly onDesktop?: boolean;
  readonly color?: NoteColor | null;
  readonly parentId?: string | null;
  readonly isFolder?: boolean;
  readonly sourceKey?: string | null;
}

export interface UpdateNoteInput {
  readonly noteId: string;
  readonly text?: string;
  readonly richTextRef?: string | null;
  readonly subject?: CollaborationSubjectRef | null;
  readonly subjectPresentation?: string | null;
  readonly shared?: boolean;
  readonly onDesktop?: boolean;
  readonly color?: NoteColor | null;
  readonly expectedVersion: bigint;
}

export interface DeleteNoteInput {
  readonly noteId: string;
  readonly expectedVersion: bigint;
}

export interface ListNotesQuery {
  readonly subject?: CollaborationSubjectRef | null;
  readonly includeDeleted?: boolean;
}

export interface NoteWriteResult {
  readonly note: Note;
  readonly created: boolean;
}

export interface NoteService {
  readonly create: (
    actor: CollaborationActor,
    input: CreateNoteInput,
  ) => Promise<NoteWriteResult>;
  readonly update: (
    actor: CollaborationActor,
    input: UpdateNoteInput,
  ) => Promise<NoteWriteResult>;
  readonly softDelete: (
    actor: CollaborationActor,
    input: DeleteNoteInput,
  ) => Promise<NoteWriteResult>;
  readonly get: (
    actor: CollaborationActor,
    noteId: string,
    options?: { readonly includeDeleted?: boolean },
  ) => Promise<Note>;
  readonly list: (
    actor: CollaborationActor,
    query?: ListNotesQuery,
  ) => Promise<readonly Note[]>;
}

/** Наименование is the first line of ТекстСодержания, bounded to 100 chars. */
function deriveNotePresentation(text: string): string {
  const firstLine = text.split("\n")[0] ?? "";
  const trimmed = firstLine.trim();
  const base = trimmed.length === 0 ? "<Пустая заметка>" : trimmed;
  return base.length > MAX_PRESENTATION_LENGTH
    ? base.slice(0, MAX_PRESENTATION_LENGTH)
    : base;
}

async function assertSubjectAttachAccess(
  runtime: CollaborationRuntime,
  actor: CollaborationActor,
  subject: CollaborationSubjectRef | null,
): Promise<void> {
  if (subject === null) {
    return;
  }
  let allowed = false;
  try {
    allowed = await runtime.subjectVisibility.mayAccess({
      tenantId: actor.employerId,
      actor,
      subject,
    });
  } catch {
    allowed = false;
  }
  if (!allowed) {
    failSubjectUnavailable();
  }
}

function requireNoteIsolation(
  runtime: CollaborationRuntime,
  actor: CollaborationActor,
  note: Note,
): void {
  const owned =
    actor.kind === "internal" &&
    note.tenantId === actor.employerId &&
    note.ownerUserId === actor.id;
  logSafely(
    runtime.logger,
    "info",
    `${COLLABORATION_LOG_MARKERS.noteIsolation} Note isolation evaluated. ${
      owned ? "Allowed." : "Denied."
    }`,
  );
  if (!owned) {
    // A foreign or foreign-tenant note id must not become an existence oracle.
    failNotFound("note");
  }
}

// START_CONTRACT: createNoteService
// INPUTS: The injected runtime ports; notes are owned by internal users.
// OUTPUTS: Owner/tenant-isolated notes over arbitrary permitted subjects.
// ERRORS: NOT_FOUND uniformly for foreign notes, ACCESS_DENIED uniformly for
//         unavailable subjects, plus typed validation/version errors.
// END_CONTRACT: createNoteService
export function createNoteService(
  options: CollaborationServiceOptions,
): NoteService {
  const runtime = createRuntime(options);

  const create = async (
    actorInput: unknown,
    input: unknown,
  ): Promise<NoteWriteResult> => {
    const actor = requireActor(actorInput);
    if (actor.kind !== "internal") {
      failPolicy(
        "Client actors may not own notes.",
        "actor.kind",
        "note-owner",
      );
    }
    const record = requirementRecord(input, "input");
    const subject = nullableSubjectRef(record["subject"], "subject");
    const subjectPresentation = nullableText(
      record["subjectPresentation"],
      "subjectPresentation",
      MAX_NAME_LENGTH,
    );
    const text = has(record, "text")
      ? requireText(record["text"], "text", MAX_TEXT_LENGTH)
      : "";
    const richTextRef = nullableOpaqueRef(record["richTextRef"], "richTextRef");
    const shared = has(record, "shared")
      ? requireBoolean(record["shared"], "shared")
      : false;
    const onDesktop = has(record, "onDesktop")
      ? requireBoolean(record["onDesktop"], "onDesktop")
      : false;
    const color = nullableEnum<NoteColor>(
      record["color"],
      "color",
      NOTE_COLOR_SET,
      "note colour",
    );
    const parentId = nullableId(record["parentId"], "parentId");
    const isFolder = has(record, "isFolder")
      ? requireBoolean(record["isFolder"], "isFolder")
      : false;
    const sourceKey = nullableId(record["sourceKey"], "sourceKey");

    return runtime.transactions.run(async (transaction) => {
      await assertSubjectAttachAccess(runtime, actor, subject);
      if (parentId !== null) {
        const parent = await transaction.notes.findById(parentId);
        if (
          parent === null ||
          parent.tenantId !== actor.employerId ||
          parent.ownerUserId !== actor.id ||
          !parent.isFolder ||
          parent.deletedAt !== null
        ) {
          failNotFound("folder");
        }
      }
      if (sourceKey !== null) {
        const existing = await transaction.notes.findBySourceKey(
          actor.employerId,
          sourceKey,
        );
        if (existing !== null) {
          if (existing.ownerUserId !== actor.id) {
            failDuplicateSource();
          }
          return Object.freeze({ note: existing, created: false });
        }
      }
      const employee = await resolveActorEmployee(
        runtime,
        actor,
        actor.employerId,
      );
      const now = nowUtc(runtime);
      const note: Note = Object.freeze({
        id: nextId(runtime),
        tenantId: actor.employerId,
        ownerUserId: actor.id,
        ownerEmployeeId: employee === null ? null : employee.employeeId,
        parentId,
        isFolder,
        subject,
        subjectPresentation,
        text: isFolder ? "" : text,
        richTextRef: isFolder ? null : richTextRef,
        shared,
        onDesktop,
        color,
        presentation: isFolder ? "" : deriveNotePresentation(text),
        changedAt: now,
        deletedAt: null,
        sourceKey,
        version: 1n,
        createdAt: now,
        updatedAt: now,
      });
      await transaction.notes.insert(note);
      logSafely(
        runtime.logger,
        "info",
        `${COLLABORATION_LOG_MARKERS.createNote} Note created.`,
      );
      return Object.freeze({ note, created: true });
    });
  };

  const update = async (
    actorInput: unknown,
    input: unknown,
  ): Promise<NoteWriteResult> => {
    const actor = requireActor(actorInput);
    const record = requirementRecord(input, "input");
    const noteId = requireId(record["noteId"], "noteId");
    const expectedVersion = requireVersion(record["expectedVersion"]);
    const hasText = has(record, "text");
    const text = hasText
      ? requireText(record["text"], "text", MAX_TEXT_LENGTH)
      : null;
    const hasRichText = has(record, "richTextRef");
    const richTextRef = hasRichText
      ? nullableOpaqueRef(record["richTextRef"], "richTextRef")
      : null;
    const hasSubject = has(record, "subject");
    const subject = hasSubject
      ? nullableSubjectRef(record["subject"], "subject")
      : null;
    const hasSubjectPresentation = has(record, "subjectPresentation");
    const subjectPresentation = hasSubjectPresentation
      ? nullableText(
          record["subjectPresentation"],
          "subjectPresentation",
          MAX_NAME_LENGTH,
        )
      : null;
    const hasShared = has(record, "shared");
    const shared = hasShared ? requireBoolean(record["shared"], "shared") : null;
    const hasOnDesktop = has(record, "onDesktop");
    const onDesktop = hasOnDesktop
      ? requireBoolean(record["onDesktop"], "onDesktop")
      : null;
    const hasColor = has(record, "color");
    const color = hasColor
      ? nullableEnum<NoteColor>(
          record["color"],
          "color",
          NOTE_COLOR_SET,
          "note colour",
        )
      : null;
    if (
      !hasText &&
      !hasRichText &&
      !hasSubject &&
      !hasSubjectPresentation &&
      !hasShared &&
      !hasOnDesktop &&
      !hasColor
    ) {
      failInvalid("input", "must change at least one note field.");
    }
    return runtime.transactions.run(async (transaction) => {
      const note = await transaction.notes.findById(noteId);
      if (note === null) {
        failNotFound("note");
      }
      requireNoteIsolation(runtime, actor, note);
      if (note.deletedAt !== null) {
        failPolicy("A soft-deleted note cannot be edited.", "noteId", "note-deleted");
      }
      if (hasSubject) {
        await assertSubjectAttachAccess(runtime, actor, subject);
      }
      if (note.isFolder && hasText) {
        failPolicy("A note folder carries no text.", "text", "note-folder");
      }
      const nextText = text ?? note.text;
      const now = nowUtc(runtime);
      const updated: Note = Object.freeze({
        ...note,
        text: note.isFolder ? "" : nextText,
        richTextRef: hasRichText ? richTextRef : note.richTextRef,
        subject: hasSubject ? subject : note.subject,
        subjectPresentation: hasSubjectPresentation
          ? subjectPresentation
          : note.subjectPresentation,
        shared: hasShared && shared !== null ? shared : note.shared,
        onDesktop:
          hasOnDesktop && onDesktop !== null ? onDesktop : note.onDesktop,
        color: hasColor ? color : note.color,
        presentation: note.isFolder ? "" : deriveNotePresentation(nextText),
        changedAt: now,
        version: note.version + 1n,
        updatedAt: now,
      });
      await transaction.notes.save(updated, expectedVersion);
      logSafely(
        runtime.logger,
        "info",
        `${COLLABORATION_LOG_MARKERS.updateNote} Note updated.`,
      );
      return Object.freeze({ note: updated, created: false });
    });
  };

  const softDelete = async (
    actorInput: unknown,
    input: unknown,
  ): Promise<NoteWriteResult> => {
    const actor = requireActor(actorInput);
    const record = requirementRecord(input, "input");
    const noteId = requireId(record["noteId"], "noteId");
    const expectedVersion = requireVersion(record["expectedVersion"]);
    return runtime.transactions.run(async (transaction) => {
      const note = await transaction.notes.findById(noteId);
      if (note === null) {
        failNotFound("note");
      }
      requireNoteIsolation(runtime, actor, note);
      if (note.deletedAt !== null) {
        failPolicy("The note is already soft-deleted.", "noteId", "note-deleted");
      }
      if (note.isFolder) {
        const owned = await transaction.notes.listByOwner(
          note.tenantId,
          note.ownerUserId,
        );
        const liveChildren = owned.some(
          (candidate) =>
            candidate.parentId === note.id && candidate.deletedAt === null,
        );
        if (liveChildren) {
          failPolicy(
            "A note folder with live children cannot be deleted.",
            "noteId",
            "note-folder-children",
          );
        }
      }
      const now = nowUtc(runtime);
      const updated: Note = Object.freeze({
        ...note,
        deletedAt: now,
        changedAt: now,
        version: note.version + 1n,
        updatedAt: now,
      });
      await transaction.notes.save(updated, expectedVersion);
      logSafely(
        runtime.logger,
        "info",
        `${COLLABORATION_LOG_MARKERS.deleteNote} Note soft-deleted.`,
      );
      return Object.freeze({ note: updated, created: false });
    });
  };

  const get = async (
    actorInput: unknown,
    noteIdInput: unknown,
    getOptions: { readonly includeDeleted?: boolean } = {},
  ): Promise<Note> => {
    const actor = requireActor(actorInput);
    const noteId = requireId(noteIdInput, "noteId");
    const includeDeleted =
      getOptions.includeDeleted === undefined
        ? false
        : requireBoolean(getOptions.includeDeleted, "includeDeleted");
    return runtime.transactions.run(async (transaction) => {
      const note = await transaction.notes.findById(noteId);
      if (note === null) {
        failNotFound("note");
      }
      requireNoteIsolation(runtime, actor, note);
      if (note.deletedAt !== null && !includeDeleted) {
        failNotFound("note");
      }
      return note;
    });
  };

  const list = async (
    actorInput: unknown,
    query: ListNotesQuery = {},
  ): Promise<readonly Note[]> => {
    const actor = requireActor(actorInput);
    const record = requirementRecord(query, "query");
    const subject = has(record, "subject")
      ? nullableSubjectRef(record["subject"], "subject")
      : null;
    const includeDeleted = has(record, "includeDeleted")
      ? requireBoolean(record["includeDeleted"], "includeDeleted")
      : false;
    return runtime.transactions.run(async (transaction) => {
      const notes = await transaction.notes.listByOwner(
        actor.employerId,
        actor.id,
      );
      return Object.freeze(
        notes
          .filter((note) => (includeDeleted ? true : note.deletedAt === null))
          .filter((note) =>
            subject === null
              ? true
              : note.subject !== null &&
                note.subject.kind === subject.kind &&
                note.subject.id === subject.id,
          )
          .sort((left, right) =>
            left.createdAt === right.createdAt
              ? 0
              : left.createdAt < right.createdAt
                ? -1
                : 1,
          ),
      );
    });
  };

  return Object.freeze({ create, update, softDelete, get, list });
}

// ---------------------------------------------------------------------------
// Reminder service
// ---------------------------------------------------------------------------

export interface ScheduleReminderInput {
  readonly eventAt: UtcTimestamp | string | Date;
  readonly dueAt?: UtcTimestamp | string | Date | null;
  readonly description: string;
  readonly mode: ReminderMode;
  readonly intervalMinutes?: string | null;
  readonly sourceAttributeName?: string | null;
  readonly subject?: CollaborationSubjectRef | null;
  readonly subjectPresentation?: string | null;
  readonly scheduleRef?: string | null;
  readonly letterRef?: string | null;
  readonly isSystem?: boolean;
  readonly sourceKey?: string | null;
}

export interface ReminderIdInput {
  readonly reminderId: string;
  readonly expectedVersion: bigint;
}

export interface DueRemindersQuery {
  readonly dueBefore: UtcTimestamp | string | Date;
  readonly limit?: number;
}

export interface ReminderWriteResult {
  readonly reminder: Reminder;
  readonly event: ReminderSentEvent | null;
  readonly created: boolean;
}

export interface ReminderService {
  readonly schedule: (
    actor: CollaborationActor,
    input: ScheduleReminderInput,
  ) => Promise<ReminderWriteResult>;
  readonly markSent: (
    actor: CollaborationActor,
    input: ReminderIdInput,
  ) => Promise<ReminderWriteResult>;
  readonly cancel: (
    actor: CollaborationActor,
    input: ReminderIdInput,
  ) => Promise<ReminderWriteResult>;
  readonly get: (
    actor: CollaborationActor,
    reminderId: string,
  ) => Promise<Reminder>;
  readonly list: (
    actor: CollaborationActor,
    query?: { readonly status?: ReminderStatus | null },
  ) => Promise<readonly Reminder[]>;
  readonly due: (
    actor: CollaborationActor,
    query: DueRemindersQuery,
  ) => Promise<readonly Reminder[]>;
}

function requireReminderMode(value: unknown, field: string): ReminderMode {
  return requireEnum<ReminderMode>(
    value,
    field,
    REMINDER_MODE_SET,
    "reminder mode",
  );
}

function assertReminderScheduleRules(input: {
  readonly mode: ReminderMode;
  readonly dueAt: UtcTimestamp | null;
  readonly intervalMinutes: string | null;
  readonly scheduleRef: string | null;
  readonly sourceAttributeName: string | null;
  readonly subject: CollaborationSubjectRef | null;
}): void {
  switch (input.mode) {
    case "ВУказанноеВремя":
      if (input.dueAt === null) {
        failInvalid("dueAt", "is required when the reminder time is specified.");
      }
      return;
    case "ОтносительноТекущегоВремени":
      if (input.intervalMinutes === null) {
        failInvalid(
          "intervalMinutes",
          "is required for a reminder relative to the current time.",
        );
      }
      return;
    case "ОтносительноВремениПредмета":
      if (input.subject === null) {
        failInvalid(
          "subject",
          "is required for a reminder relative to the subject time.",
        );
      }
      if (input.sourceAttributeName === null) {
        failInvalid(
          "sourceAttributeName",
          "is required for a reminder relative to the subject time.",
        );
      }
      if (input.intervalMinutes === null) {
        failInvalid(
          "intervalMinutes",
          "is required for a reminder relative to the subject time.",
        );
      }
      return;
    case "Периодически":
      if (input.scheduleRef === null) {
        failInvalid(
          "scheduleRef",
          "is required for a periodic reminder.",
        );
      }
      return;
  }
}

async function loadReminderForActor(
  transaction: CollaborationTransaction,
  actor: CollaborationActor,
  reminderId: string,
): Promise<Reminder> {
  const reminder = await transaction.reminders.findById(reminderId);
  if (reminder === null) {
    failNotFound("reminder");
  }
  const owner =
    actor.kind === "internal" &&
    reminder.tenantId === actor.employerId &&
    reminder.ownerUserId === actor.id;
  const operator =
    actor.kind === "internal" &&
    reminder.tenantId === actor.employerId &&
    actorHasPermission(actor, "user:manage");
  if (!owner && !operator) {
    failNotFound("reminder");
  }
  return reminder;
}

// START_CONTRACT: createReminderService
// INPUTS: The injected runtime ports; reminders are owner-isolated per user.
// OUTPUTS: Pending/sent/cancelled reminders with a canonical-UTC due instant,
//          an explicit audience and an idempotent send marker.
// ERRORS: Typed validation/transition/version errors and uniform NOT_FOUND for
//         foreign reminders.
// END_CONTRACT: createReminderService
export function createReminderService(
  options: CollaborationServiceOptions,
): ReminderService {
  const runtime = createRuntime(options);

  const schedule = async (
    actorInput: unknown,
    input: unknown,
  ): Promise<ReminderWriteResult> => {
    const actor = requireActor(actorInput);
    if (actor.kind !== "internal") {
      failPolicy(
        "Client actors may not own reminders.",
        "actor.kind",
        "reminder-owner",
      );
    }
    const record = requirementRecord(input, "input");
    const eventAt = requireUtc(record["eventAt"], "eventAt");
    const dueAt = nullableUtc(record["dueAt"], "dueAt");
    const description = requireBoundedString(
      record["description"],
      "description",
      MAX_DESCRIPTION_LENGTH,
    );
    const mode = requireReminderMode(record["mode"], "mode");
    const intervalMinutes = nullableIntervalMinutes(
      record["intervalMinutes"],
      "intervalMinutes",
    );
    const sourceAttributeName = nullableText(
      record["sourceAttributeName"],
      "sourceAttributeName",
      MAX_NAME_LENGTH,
    );
    const subject = nullableSubjectRef(record["subject"], "subject");
    const subjectPresentation = nullableText(
      record["subjectPresentation"],
      "subjectPresentation",
      MAX_NAME_LENGTH,
    );
    const scheduleRef = nullableOpaqueRef(record["scheduleRef"], "scheduleRef");
    const letterRef = nullableOpaqueRef(record["letterRef"], "letterRef");
    const isSystem = has(record, "isSystem")
      ? requireBoolean(record["isSystem"], "isSystem")
      : false;
    const sourceKey = nullableId(record["sourceKey"], "sourceKey");
    assertReminderScheduleRules({
      mode,
      dueAt,
      intervalMinutes,
      scheduleRef,
      sourceAttributeName,
      subject,
    });
    return runtime.transactions.run(async (transaction) => {
      await assertSubjectAttachAccess(runtime, actor, subject);
      if (sourceKey !== null) {
        const existing = await transaction.reminders.findBySourceKey(
          actor.employerId,
          sourceKey,
        );
        if (existing !== null) {
          if (existing.ownerUserId !== actor.id) {
            failDuplicateSource();
          }
          return Object.freeze({ reminder: existing, event: null, created: false });
        }
      }
      const now = nowUtc(runtime);
      const reminder: Reminder = Object.freeze({
        id: nextId(runtime),
        tenantId: actor.employerId,
        ownerUserId: actor.id,
        audience: Object.freeze({
          userId: actor.id,
          kind: isSystem ? "system" : "owner",
        }),
        subject,
        subjectPresentation,
        description,
        dueAt,
        eventAt,
        mode,
        intervalMinutes,
        sourceAttributeName,
        scheduleRef,
        letterRef,
        isSystem,
        status: "pending",
        sentAt: null,
        cancelledAt: null,
        cancelledByActorId: null,
        sourceKey,
        version: 1n,
        createdAt: now,
        updatedAt: now,
      });
      await transaction.reminders.insert(reminder);
      logSafely(
        runtime.logger,
        "info",
        `${COLLABORATION_LOG_MARKERS.scheduleReminder} Reminder scheduled.`,
      );
      return Object.freeze({ reminder, event: null, created: true });
    });
  };

  const markSent = async (
    actorInput: unknown,
    input: unknown,
  ): Promise<ReminderWriteResult> => {
    const actor = requireActor(actorInput);
    const record = requirementRecord(input, "input");
    const reminderId = requireId(record["reminderId"], "reminderId");
    const expectedVersion = requireVersion(record["expectedVersion"]);
    return runtime.transactions.run(async (transaction) => {
      const reminder = await loadReminderForActor(
        transaction,
        actor,
        reminderId,
      );
      // Idempotent replay: a sent reminder is never delivered twice and never
      // emits a second event, even with a stale expected version.
      if (reminder.status === "sent") {
        logSafely(
          runtime.logger,
          "info",
          `${COLLABORATION_LOG_MARKERS.sendReminder} Reminder already sent; replay ignored.`,
        );
        return Object.freeze({ reminder, event: null, created: false });
      }
      if (reminder.status === "cancelled") {
        failInvalidTransition("cancelled-reminder");
      }
      const now = nowUtc(runtime);
      const updated: Reminder = Object.freeze({
        ...reminder,
        status: "sent",
        sentAt: now,
        version: reminder.version + 1n,
        updatedAt: now,
      });
      await transaction.reminders.save(updated, expectedVersion);
      const event: ReminderSentEvent = Object.freeze({
        id: nextId(runtime),
        tenantId: updated.tenantId,
        kind: "reminder.sent" as const,
        aggregateId: updated.id,
        occurredAt: now,
        idempotencyKey: `reminder.sent:${updated.id}`,
        reminderId: updated.id,
        audience: updated.audience,
        dueAt: updated.dueAt,
      });
      const appended = await transaction.events.append(event);
      logSafely(
        runtime.logger,
        "info",
        `${COLLABORATION_LOG_MARKERS.sendReminder} Reminder sent once.`,
      );
      return Object.freeze({
        reminder: updated,
        event: appended ? event : null,
        created: true,
      });
    });
  };

  const cancel = async (
    actorInput: unknown,
    input: unknown,
  ): Promise<ReminderWriteResult> => {
    const actor = requireActor(actorInput);
    const record = requirementRecord(input, "input");
    const reminderId = requireId(record["reminderId"], "reminderId");
    const expectedVersion = requireVersion(record["expectedVersion"]);
    return runtime.transactions.run(async (transaction) => {
      const reminder = await loadReminderForActor(
        transaction,
        actor,
        reminderId,
      );
      if (reminder.status === "cancelled") {
        logSafely(
          runtime.logger,
          "info",
          `${COLLABORATION_LOG_MARKERS.cancelReminder} Reminder already cancelled; replay ignored.`,
        );
        return Object.freeze({ reminder, event: null, created: false });
      }
      if (reminder.status === "sent") {
        failInvalidTransition("sent-reminder");
      }
      const now = nowUtc(runtime);
      const updated: Reminder = Object.freeze({
        ...reminder,
        status: "cancelled",
        cancelledAt: now,
        cancelledByActorId: actor.id,
        version: reminder.version + 1n,
        updatedAt: now,
      });
      await transaction.reminders.save(updated, expectedVersion);
      logSafely(
        runtime.logger,
        "info",
        `${COLLABORATION_LOG_MARKERS.cancelReminder} Reminder cancelled.`,
      );
      return Object.freeze({ reminder: updated, event: null, created: false });
    });
  };

  const get = async (
    actorInput: unknown,
    reminderIdInput: unknown,
  ): Promise<Reminder> => {
    const actor = requireActor(actorInput);
    const reminderId = requireId(reminderIdInput, "reminderId");
    return runtime.transactions.run(async (transaction) =>
      loadReminderForActor(transaction, actor, reminderId),
    );
  };

  const list = async (
    actorInput: unknown,
    query: { readonly status?: ReminderStatus | null } = {},
  ): Promise<readonly Reminder[]> => {
    const actor = requireActor(actorInput);
    const record = requirementRecord(query, "query");
    const status = nullableEnum<ReminderStatus>(
      record["status"],
      "status",
      REMINDER_STATUS_SET,
      "reminder status",
    );
    return runtime.transactions.run(async (transaction) => {
      const reminders = await transaction.reminders.listByOwner(
        actor.employerId,
        actor.id,
      );
      return Object.freeze(
        reminders
          .filter((reminder) => (status === null ? true : reminder.status === status))
          .sort((left, right) =>
            left.eventAt === right.eventAt
              ? 0
              : left.eventAt < right.eventAt
                ? -1
                : 1,
          ),
      );
    });
  };

  const due = async (
    actorInput: unknown,
    query: unknown,
  ): Promise<readonly Reminder[]> => {
    const actor = requireActor(actorInput);
    const record = requirementRecord(query, "query");
    const dueBefore = requireUtc(record["dueBefore"], "dueBefore");
    const limit = has(record, "limit")
      ? requireLimitedCount(record["limit"], "limit")
      : MAX_DEADLINE_LOOKAHEAD_LIMIT;
    return runtime.transactions.run(async (transaction) => {
      const reminders = await transaction.reminders.listDue({
        tenantId: actor.employerId,
        ownerUserId: actor.id,
        dueBefore,
      });
      return Object.freeze(reminders.slice(0, limit));
    });
  };

  return Object.freeze({ schedule, markSent, cancel, get, list, due });
}

function requireLimitedCount(value: unknown, field: string): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > MAX_DEADLINE_LOOKAHEAD_LIMIT
  ) {
    failInvalid(field, "must be a positive bounded integer.");
  }
  return value;
}

// ---------------------------------------------------------------------------
// Read receipt service
// ---------------------------------------------------------------------------

export interface MarkReadInput {
  readonly entityKind: ReadReceiptEntityKind;
  readonly entityId: string;
}

export interface ReadReceiptEntityRef {
  readonly entityKind: ReadReceiptEntityKind;
  readonly entityId: string;
}

export interface MarkReadResult {
  readonly receipt: ReadReceipt;
  readonly created: boolean;
}

export interface UnreadQuery {
  readonly subject: CommentSubject;
}

export interface ReadReceiptService {
  readonly markRead: (
    actor: CollaborationActor,
    input: MarkReadInput,
  ) => Promise<MarkReadResult>;
  readonly listForEntity: (
    actor: CollaborationActor,
    input: ReadReceiptEntityRef,
  ) => Promise<readonly ReadReceipt[]>;
  readonly unreadCount: (
    actor: CollaborationActor,
    query: UnreadQuery,
  ) => Promise<number>;
}

function requireReadReceiptEntityKind(
  value: unknown,
  field: string,
): ReadReceiptEntityKind {
  return requireEnum<ReadReceiptEntityKind>(
    value,
    field,
    READ_RECEIPT_ENTITY_KIND_SET,
    "read-receipt entity kind",
  );
}

/**
 * Descriptive receipt role. Only the responsible/executor/initiator slots have
 * a legacy read timestamp; the role itself is recorded for every stream.
 */
function resolveReaderRole(
  actor: CollaborationActor,
  employee: CollaborationEmployeeReference | null,
  comment: Comment,
  participants: SubjectParticipants,
): CollaborationReaderRole {
  const employeeId = employee === null ? null : employee.employeeId;
  if (
    employeeId !== null &&
    participants.responsible?.employeeId === employeeId
  ) {
    return "responsible";
  }
  if (
    employeeId !== null &&
    participants.executor?.employeeId === employeeId
  ) {
    return "executor";
  }
  if (
    comment.visibility === "client" &&
    employee !== null &&
    employee.kind === "client" &&
    employeeId !== null &&
    clientCounterpartyParticipantIds(participants).has(employeeId)
  ) {
    return "initiator";
  }
  if (employeeId !== null && comment.authorEmployeeId === employeeId) {
    return "author";
  }
  return actor.kind === "client" ? "client" : "reader";
}

/**
 * Mirrors the legacy write-time read slots exactly once: ДатаПрочтенияОтв for
 * the responsible, ДатаПрочтенияИсполнителем for the internal executor and
 * ДатаПрочтенияКлиентом for the counterparty participant.
 */
function applyCommentReadSlot(
  comment: Comment,
  role: CollaborationReaderRole,
  readAt: UtcTimestamp,
): Comment | null {
  let changed = false;
  let responsibleReadAt = comment.responsibleReadAt;
  if (role === "responsible" && responsibleReadAt === null) {
    responsibleReadAt = readAt;
    changed = true;
  }
  if (comment.visibility === "internal") {
    let executorReadAt = comment.executorReadAt;
    if (role === "executor" && executorReadAt === null) {
      executorReadAt = readAt;
      changed = true;
    }
    if (!changed) {
      return null;
    }
    return Object.freeze({
      ...comment,
      responsibleReadAt,
      executorReadAt,
      version: comment.version + 1n,
      updatedAt: readAt,
    });
  }
  let clientReadAt = comment.clientReadAt;
  if ((role === "initiator" || role === "client") && clientReadAt === null) {
    clientReadAt = readAt;
    changed = true;
  }
  if (!changed) {
    return null;
  }
  return Object.freeze({
    ...comment,
    responsibleReadAt,
    clientReadAt,
    version: comment.version + 1n,
    updatedAt: readAt,
  });
}

// START_CONTRACT: createReadReceiptService
// INPUTS: The injected runtime ports; receipts are keyed by entity and actor.
// OUTPUTS: Exactly-once receipts, the legacy role read slots and derived unread
//          counts over the actor's visible comment stream.
// ERRORS: Uniform NOT_FOUND for foreign entities and typed policy denials.
// END_CONTRACT: createReadReceiptService
export function createReadReceiptService(
  options: CollaborationServiceOptions,
): ReadReceiptService {
  const runtime = createRuntime(options);

  const markRead = async (
    actorInput: unknown,
    input: unknown,
  ): Promise<MarkReadResult> => {
    const actor = requireActor(actorInput);
    const record = requirementRecord(input, "input");
    const entityKind = requireReadReceiptEntityKind(
      record["entityKind"],
      "entityKind",
    );
    const entityId = requireId(record["entityId"], "entityId");
    return runtime.transactions.run(async (transaction) => {
      let tenantId = actor.employerId;
      let readerRole: CollaborationReaderRole = "reader";
      let comment: Comment | null = null;

      if (entityKind === "comment") {
        comment = await loadComment(transaction, actor, entityId);
        const participants = await requireSubjectForActor(
          runtime,
          actor,
          comment.subject,
        );
        const employee = await resolveActorEmployee(
          runtime,
          actor,
          participants.tenantId,
        );
        assertCommentVisibility(
          runtime,
          actor,
          comment,
          participants,
          employee,
        );
        if (comment.deletedAt !== null) {
          if (actor.kind === "client") {
            failNotFound("comment");
          }
          failAccessDenied("comment-deleted", "commentId");
        }
        tenantId = participants.tenantId;
        readerRole = resolveReaderRole(actor, employee, comment, participants);
      } else if (entityKind === "note") {
        const note = await transaction.notes.findById(entityId);
        if (note === null) {
          failNotFound("note");
        }
        requireNoteIsolation(runtime, actor, note);
        if (note.deletedAt !== null) {
          failNotFound("note");
        }
        tenantId = note.tenantId;
      } else {
        const reminder = await loadReminderForActor(
          transaction,
          actor,
          entityId,
        );
        tenantId = reminder.tenantId;
      }

      const existing = await transaction.receipts.find({
        tenantId,
        entityKind,
        entityId,
        readerActorId: actor.id,
      });
      if (existing !== null) {
        logSafely(
          runtime.logger,
          "info",
          `${COLLABORATION_LOG_MARKERS.markRead} Receipt already recorded; replay ignored.`,
        );
        return Object.freeze({ receipt: existing, created: false });
      }

      const now = nowUtc(runtime);
      // START_BLOCK_MARK_READ
      const receipt: ReadReceipt = Object.freeze({
        id: nextId(runtime),
        tenantId,
        entityKind,
        entityId,
        readerActorId: actor.id,
        readerKind: actor.kind,
        readerRole,
        readAt: now,
        sourceKey: `${entityKind}:${entityId}:${actor.id}`,
      });
      await transaction.receipts.insert(receipt);

      if (comment !== null) {
        const updated = applyCommentReadSlot(comment, readerRole, now);
        if (updated !== null) {
          await transaction.comments.save(updated, comment.version);
        }
      }
      logSafely(
        runtime.logger,
        "info",
        `${COLLABORATION_LOG_MARKERS.markRead} Receipt recorded once.`,
      );
      return Object.freeze({ receipt, created: true });
      // END_BLOCK_MARK_READ
    });
  };

  const listForEntity = async (
    actorInput: unknown,
    input: unknown,
  ): Promise<readonly ReadReceipt[]> => {
    const actor = requireActor(actorInput);
    const record = requirementRecord(input, "input");
    const entityKind = requireReadReceiptEntityKind(
      record["entityKind"],
      "entityKind",
    );
    const entityId = requireId(record["entityId"], "entityId");
    return runtime.transactions.run(async (transaction) => {
      let tenantId = actor.employerId;
      if (entityKind === "comment") {
        const comment = await loadComment(transaction, actor, entityId);
        const participants = await requireSubjectForActor(
          runtime,
          actor,
          comment.subject,
        );
        const employee = await resolveActorEmployee(
          runtime,
          actor,
          participants.tenantId,
        );
        assertCommentVisibility(
          runtime,
          actor,
          comment,
          participants,
          employee,
        );
        tenantId = participants.tenantId;
      } else if (entityKind === "note") {
        const note = await transaction.notes.findById(entityId);
        if (note === null) {
          failNotFound("note");
        }
        requireNoteIsolation(runtime, actor, note);
        tenantId = note.tenantId;
      } else {
        const reminder = await loadReminderForActor(
          transaction,
          actor,
          entityId,
        );
        tenantId = reminder.tenantId;
      }
      const receipts = await transaction.receipts.listByEntity({
        tenantId,
        entityKind,
        entityId,
      });
      return Object.freeze(
        receipts
          // Internal readers see the full internal/client split; a client only
          // ever sees its own receipt.
          .filter((receipt) =>
            actor.kind === "internal"
              ? true
              : receipt.readerActorId === actor.id,
          )
          .sort((left, right) =>
            left.readAt === right.readAt
              ? 0
              : left.readAt < right.readAt
                ? -1
                : 1,
          ),
      );
    });
  };

  const unreadCount = async (
    actorInput: unknown,
    query: unknown,
  ): Promise<number> => {
    const actor = requireActor(actorInput);
    const record = requirementRecord(query, "query");
    const subject = requireCommentSubject(record["subject"], "subject");
    return runtime.transactions.run(async (transaction) => {
      const participants = await requireSubjectForActor(runtime, actor, subject);
      const employee = await resolveActorEmployee(
        runtime,
        actor,
        participants.tenantId,
      );
      const comments = await transaction.comments.listBySubject({
        tenantId: participants.tenantId,
        subject,
        includeDeleted: false,
      });
      const receipts = await transaction.receipts.listByActor({
        tenantId: participants.tenantId,
        readerActorId: actor.id,
        entityKind: "comment",
      });
      const read = new Set(receipts.map((receipt) => receipt.entityId));
      let unread = 0;
      for (const comment of comments) {
        if (comment.deletedAt !== null) {
          continue;
        }
        if (!isCommentVisible(runtime, actor, comment, participants, employee)) {
          continue;
        }
        if (!read.has(comment.id)) {
          unread += 1;
        }
      }
      logSafely(
        runtime.logger,
        "info",
        `${COLLABORATION_LOG_MARKERS.unreadCount} Unread count derived.`,
      );
      return unread;
    });
  };

  return Object.freeze({ markRead, listForEntity, unreadCount });
}

// ---------------------------------------------------------------------------
// Composition root
// ---------------------------------------------------------------------------

export interface CollaborationFacade {
  readonly comments: CommentService;
  readonly notes: NoteService;
  readonly reminders: ReminderService;
  readonly receipts: ReadReceiptService;
}

// START_CONTRACT: createCollaboration
// INPUTS: The injected transaction manager, runtime services and directory/subject ports.
// OUTPUTS: All four collaboration services plus the parity-note marker emission.
// ERRORS: Typed collaboration and validation errors only; composition never throws on a
//         current trust record.
// END_CONTRACT: createCollaboration
export function createCollaboration(
  options: CollaborationServiceOptions,
): CollaborationFacade {
  const runtime = createRuntime(options);
  logSafely(
    runtime.logger,
    "info",
    `${COLLABORATION_LOG_MARKERS.parityNotes} Collaboration parity notes documented.`,
  );
  return Object.freeze({
    comments: createCommentService(options),
    notes: createNoteService(options),
    reminders: createReminderService(options),
    receipts: createReadReceiptService(options),
  });
}

// ---------------------------------------------------------------------------
// Parity notes (documented, never silently "fixed")
// ---------------------------------------------------------------------------

export const COLLABORATION_PARITY_NOTES: readonly string[] = Object.freeze([
  "Catalog.КомментарииИсполнителя links Document.Задача only while Catalog.КомментарииКлиента links Задача/Задание/Проект, so the internal stream is task-only here.",
  "ДатаУдаленияКомментария exists only on the internal comment catalog; client-stream deletion metadata mirrors the standard deletion mark.",
  "Client comments have no image tabular section: their images live inside the formatted document, so images are only modelled on the internal stream.",
  "The legacy comment form made a saved comment read-only; the domain permits authorized edits because edits must not re-notify.",
  "ОбщаяЗаметка has no BSL consumer and keeps no confirmed shared-note behaviour, so it is stored as metadata with no cross-owner read.",
  "The note list's ПоказыватьЗаметкиДругихПользователей/ПоказыватьУдаленные dynamic-list toggles are deferred; M-023 isolates notes per owner and tenant.",
  "The legacy reminder cancel deletes the register record; the aggregate keeps a cancelled status plus audit metadata instead.",
  "The legacy read evidence is role-based (ДатаПрочтенияОтв/Исполнителем/Клиентом) while receipts are actor-specific; both are maintained.",
  "InformationRegister.Комментарии is an employee/task-number comment index with a Важное flag; it is exposed as a comment flag instead of a second mutable register.",
  "The dump does not bound reply depth; a 16-level guard with cycle detection protects the parent chain.",
  "Notification preferences are evaluated per channel by the dump; the domain event carries notifyOnComments and leaves channel filtering to M-040.",
  "Reminder periodicity, mail letters and background delivery stay with M-040/M-041/M-055; only opaque schedule/letter references are stored here.",
]);

// ---------------------------------------------------------------------------
// In-memory adapters (tests and local composition only)
// ---------------------------------------------------------------------------

interface CollaborationState {
  readonly comments: Map<string, Comment>;
  readonly notes: Map<string, Note>;
  readonly reminders: Map<string, Reminder>;
  readonly receipts: Map<string, ReadReceipt>;
  readonly events: Map<string, CollaborationEvent>;
}

function emptyCollaborationState(): CollaborationState {
  return {
    comments: new Map<string, Comment>(),
    notes: new Map<string, Note>(),
    reminders: new Map<string, Reminder>(),
    receipts: new Map<string, ReadReceipt>(),
    events: new Map<string, CollaborationEvent>(),
  };
}

function cloneComment(comment: Comment): Comment {
  const subject = Object.freeze({ ...comment.subject });
  if (comment.visibility === "internal") {
    return Object.freeze({
      ...comment,
      subject,
      images: Object.freeze(
        comment.images.map((image) => Object.freeze({ ...image })),
      ),
    });
  }
  return Object.freeze({ ...comment, subject });
}

function cloneNote(note: Note): Note {
  return Object.freeze({
    ...note,
    subject: note.subject === null ? null : Object.freeze({ ...note.subject }),
  });
}

function cloneReminder(reminder: Reminder): Reminder {
  return Object.freeze({
    ...reminder,
    audience: Object.freeze({ ...reminder.audience }),
    subject:
      reminder.subject === null
        ? null
        : Object.freeze({ ...reminder.subject }),
  });
}

function cloneReceipt(receipt: ReadReceipt): ReadReceipt {
  return Object.freeze({ ...receipt });
}

function cloneEvent(event: CollaborationEvent): CollaborationEvent {
  if (event.kind === "comment.created") {
    return Object.freeze({
      ...event,
      subject: Object.freeze({ ...event.subject }),
      audience: Object.freeze(
        event.audience.map((member) =>
          Object.freeze({ ...member, roles: Object.freeze([...member.roles]) }),
        ),
      ),
    });
  }
  return Object.freeze({
    ...event,
    audience: Object.freeze({ ...event.audience }),
  });
}

function cloneCollaborationState(
  state: CollaborationState,
): CollaborationState {
  const comments = new Map<string, Comment>();
  for (const [key, comment] of state.comments) {
    comments.set(key, cloneComment(comment));
  }
  const notes = new Map<string, Note>();
  for (const [key, note] of state.notes) {
    notes.set(key, cloneNote(note));
  }
  const reminders = new Map<string, Reminder>();
  for (const [key, reminder] of state.reminders) {
    reminders.set(key, cloneReminder(reminder));
  }
  const receipts = new Map<string, ReadReceipt>();
  for (const [key, receipt] of state.receipts) {
    receipts.set(key, cloneReceipt(receipt));
  }
  const events = new Map<string, CollaborationEvent>();
  for (const [key, event] of state.events) {
    events.set(key, cloneEvent(event));
  }
  return { comments, notes, reminders, receipts, events };
}

function receiptKey(
  entityKind: ReadReceiptEntityKind,
  entityId: string,
  readerActorId: string,
): string {
  return `${entityKind}|${entityId}|${readerActorId}`;
}

function createCollaborationRepositories(
  state: CollaborationState,
): CollaborationRepositories {
  const comments: CommentRepository = Object.freeze({
    findById: async (id: string): Promise<Comment | null> =>
      state.comments.get(id) ?? null,
    findBySourceKey: async (input: {
      readonly tenantId: string;
      readonly visibility: CommentVisibility;
      readonly sourceKey: string;
    }): Promise<Comment | null> => {
      for (const comment of state.comments.values()) {
        if (
          comment.tenantId === input.tenantId &&
          comment.visibility === input.visibility &&
          comment.sourceKey === input.sourceKey
        ) {
          return comment;
        }
      }
      return null;
    },
    listBySubject: async (input: {
      readonly tenantId: string;
      readonly subject: CommentSubject;
      readonly includeDeleted: boolean;
    }): Promise<readonly Comment[]> =>
      Object.freeze(
        [...state.comments.values()].filter(
          (comment) =>
            comment.tenantId === input.tenantId &&
            comment.subject.kind === input.subject.kind &&
            comment.subject.id === input.subject.id &&
            (input.includeDeleted || comment.deletedAt === null),
        ),
      ),
    insert: async (comment: Comment): Promise<void> => {
      if (state.comments.has(comment.id)) {
        failInvalid("comment.id", "must be unique.");
      }
      state.comments.set(comment.id, comment);
    },
    save: async (comment: Comment, expectedVersion: bigint): Promise<void> => {
      const current = state.comments.get(comment.id);
      if (current === undefined || current.tenantId !== comment.tenantId) {
        failNotFound("comment");
      }
      if (current.version !== expectedVersion) {
        failVersionConflict("comment", expectedVersion, current.version);
      }
      state.comments.set(comment.id, comment);
    },
  });

  const notes: NoteRepository = Object.freeze({
    findById: async (id: string): Promise<Note | null> =>
      state.notes.get(id) ?? null,
    findBySourceKey: async (
      tenantId: string,
      sourceKey: string,
    ): Promise<Note | null> => {
      for (const note of state.notes.values()) {
        if (note.tenantId === tenantId && note.sourceKey === sourceKey) {
          return note;
        }
      }
      return null;
    },
    listByOwner: async (
      tenantId: string,
      ownerUserId: string,
    ): Promise<readonly Note[]> =>
      Object.freeze(
        [...state.notes.values()].filter(
          (note) =>
            note.tenantId === tenantId && note.ownerUserId === ownerUserId,
        ),
      ),
    insert: async (note: Note): Promise<void> => {
      if (state.notes.has(note.id)) {
        failInvalid("note.id", "must be unique.");
      }
      state.notes.set(note.id, note);
    },
    save: async (note: Note, expectedVersion: bigint): Promise<void> => {
      const current = state.notes.get(note.id);
      if (current === undefined || current.tenantId !== note.tenantId) {
        failNotFound("note");
      }
      if (current.version !== expectedVersion) {
        failVersionConflict("note", expectedVersion, current.version);
      }
      state.notes.set(note.id, note);
    },
  });

  const reminders: ReminderRepository = Object.freeze({
    findById: async (id: string): Promise<Reminder | null> =>
      state.reminders.get(id) ?? null,
    findBySourceKey: async (
      tenantId: string,
      sourceKey: string,
    ): Promise<Reminder | null> => {
      for (const reminder of state.reminders.values()) {
        if (
          reminder.tenantId === tenantId &&
          reminder.sourceKey === sourceKey
        ) {
          return reminder;
        }
      }
      return null;
    },
    listByOwner: async (
      tenantId: string,
      ownerUserId: string,
    ): Promise<readonly Reminder[]> =>
      Object.freeze(
        [...state.reminders.values()].filter(
          (reminder) =>
            reminder.tenantId === tenantId &&
            reminder.ownerUserId === ownerUserId,
        ),
      ),
    listDue: async (input: {
      readonly tenantId: string;
      readonly ownerUserId: string;
      readonly dueBefore: UtcTimestamp;
    }): Promise<readonly Reminder[]> =>
      Object.freeze(
        [...state.reminders.values()]
          .filter(
            (reminder) =>
              reminder.tenantId === input.tenantId &&
              reminder.ownerUserId === input.ownerUserId &&
              reminder.status === "pending" &&
              reminder.dueAt !== null &&
              reminder.dueAt <= input.dueBefore,
          )
          .sort((left, right) =>
            left.dueAt === right.dueAt
              ? 0
              : (left.dueAt ?? "") < (right.dueAt ?? "")
                ? -1
                : 1,
          ),
      ),
    insert: async (reminder: Reminder): Promise<void> => {
      if (state.reminders.has(reminder.id)) {
        failInvalid("reminder.id", "must be unique.");
      }
      state.reminders.set(reminder.id, reminder);
    },
    save: async (
      reminder: Reminder,
      expectedVersion: bigint,
    ): Promise<void> => {
      const current = state.reminders.get(reminder.id);
      if (current === undefined || current.tenantId !== reminder.tenantId) {
        failNotFound("reminder");
      }
      if (current.version !== expectedVersion) {
        failVersionConflict("reminder", expectedVersion, current.version);
      }
      state.reminders.set(reminder.id, reminder);
    },
  });

  const receipts: ReadReceiptRepository = Object.freeze({
    find: async (input: {
      readonly tenantId: string;
      readonly entityKind: ReadReceiptEntityKind;
      readonly entityId: string;
      readonly readerActorId: string;
    }): Promise<ReadReceipt | null> =>
      state.receipts.get(
        receiptKey(input.entityKind, input.entityId, input.readerActorId),
      ) ?? null,
    listByEntity: async (input: {
      readonly tenantId: string;
      readonly entityKind: ReadReceiptEntityKind;
      readonly entityId: string;
    }): Promise<readonly ReadReceipt[]> =>
      Object.freeze(
        [...state.receipts.values()].filter(
          (receipt) =>
            receipt.tenantId === input.tenantId &&
            receipt.entityKind === input.entityKind &&
            receipt.entityId === input.entityId,
        ),
      ),
    listByActor: async (input: {
      readonly tenantId: string;
      readonly readerActorId: string;
      readonly entityKind: ReadReceiptEntityKind;
    }): Promise<readonly ReadReceipt[]> =>
      Object.freeze(
        [...state.receipts.values()].filter(
          (receipt) =>
            receipt.tenantId === input.tenantId &&
            receipt.readerActorId === input.readerActorId &&
            receipt.entityKind === input.entityKind,
        ),
      ),
    insert: async (receipt: ReadReceipt): Promise<void> => {
      const key = receiptKey(
        receipt.entityKind,
        receipt.entityId,
        receipt.readerActorId,
      );
      if (state.receipts.has(key)) {
        failInvalid("receipt", "must be unique per entity and actor.");
      }
      state.receipts.set(key, receipt);
    },
  });

  const events: CollaborationEventRepository = Object.freeze({
    findByIdempotencyKey: async (
      idempotencyKey: string,
    ): Promise<CollaborationEvent | null> =>
      state.events.get(idempotencyKey) ?? null,
    listByAggregate: async (input: {
      readonly tenantId: string;
      readonly aggregateId: string;
    }): Promise<readonly CollaborationEvent[]> =>
      Object.freeze(
        [...state.events.values()].filter(
          (event) =>
            event.tenantId === input.tenantId &&
            event.aggregateId === input.aggregateId,
        ),
      ),
    append: async (event: CollaborationEvent): Promise<boolean> => {
      if (state.events.has(event.idempotencyKey)) {
        return false;
      }
      state.events.set(event.idempotencyKey, event);
      return true;
    },
  });

  return Object.freeze({ comments, notes, reminders, receipts, events });
}

export interface CollaborationStoreSnapshot {
  readonly comments: readonly Comment[];
  readonly notes: readonly Note[];
  readonly reminders: readonly Reminder[];
  readonly receipts: readonly ReadReceipt[];
  readonly events: readonly CollaborationEvent[];
}

export interface InMemoryCollaborationStoreOptions {
  readonly logger?: DatabaseLogger;
}

// START_CONTRACT: createInMemoryCollaborationStore
// INPUTS: Optional safe logger used for the commit/rollback markers only.
// OUTPUTS: Transaction manager with serialized write transactions, a snapshot() and isolated drafts.
// ERRORS: COLLABORATION_INVALID_INPUT for a nested run and typed errors raised by operations.
// END_CONTRACT: createInMemoryCollaborationStore
export class InMemoryCollaborationStore
  implements CollaborationTransactionManager
{
  #state: CollaborationState = emptyCollaborationState();
  #tail: Promise<void> = Promise.resolve();
  #depth = 0;
  #transactionCounter = 0;
  readonly #logger: DatabaseLogger;

  constructor(options: InMemoryCollaborationStoreOptions = {}) {
    this.#logger = resolveLogger(
      options.logger ?? Object.freeze({ info: () => undefined }),
    );
  }

  run = async <TResult>(
    operation: (transaction: CollaborationTransaction) => Promise<TResult>,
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
    const draft = cloneCollaborationState(this.#state);
    this.#transactionCounter += 1;
    this.#depth += 1;
    try {
      const result = await operation(
        Object.freeze({
          ...createCollaborationRepositories(draft),
          id: `tx-${this.#transactionCounter}`,
        }),
      );
      this.#state = draft;
      logSafely(
        this.#logger,
        "info",
        `${COLLABORATION_LOG_MARKERS.commit} Transaction committed.`,
      );
      return result;
    } catch (error) {
      logSafely(
        this.#logger,
        "info",
        `${COLLABORATION_LOG_MARKERS.rollback} Transaction rolled back.`,
      );
      throw error;
    } finally {
      this.#depth -= 1;
      release?.();
    }
  };

  snapshot = (): CollaborationStoreSnapshot =>
    Object.freeze({
      comments: Object.freeze([...this.#state.comments.values()]),
      notes: Object.freeze([...this.#state.notes.values()]),
      reminders: Object.freeze([...this.#state.reminders.values()]),
      receipts: Object.freeze([...this.#state.receipts.values()]),
      events: Object.freeze([...this.#state.events.values()]),
    });
}

export function createInMemoryCollaborationStore(
  options: InMemoryCollaborationStoreOptions = {},
): InMemoryCollaborationStore {
  return new InMemoryCollaborationStore(options);
}

// ---------------------------------------------------------------------------
// In-memory subject, directory and visibility ports
// ---------------------------------------------------------------------------

function requireSubjectEmployee(
  value: unknown,
  field: string,
): SubjectEmployeeRef | null {
  if (value === undefined || value === null) {
    return null;
  }
  const record = requirementRecord(value, field);
  const kind = record["kind"];
  if (kind !== "internal" && kind !== "client") {
    failInvalid(`${field}.kind`, "must be internal or client.");
  }
  return Object.freeze({
    employeeId: requireId(record["employeeId"], `${field}.employeeId`),
    kind,
  });
}

export function requireSubjectParticipants(
  value: unknown,
  field = "participants",
): SubjectParticipants {
  const record = requirementRecord(value, field);
  return Object.freeze({
    tenantId: requireId(record["tenantId"], `${field}.tenantId`),
    counterpartyId: nullableId(
      record["counterpartyId"],
      `${field}.counterpartyId`,
    ),
    responsible: requireSubjectEmployee(
      record["responsible"],
      `${field}.responsible`,
    ),
    executor: requireSubjectEmployee(record["executor"], `${field}.executor`),
    author: requireSubjectEmployee(record["author"], `${field}.author`),
    initiator: requireSubjectEmployee(record["initiator"], `${field}.initiator`),
    status: nullableText(record["status"], `${field}.status`, MAX_ID_LENGTH),
  });
}

export interface CollaborationSubjectSeed extends SubjectParticipants {
  readonly id: string;
}

function createSubjectPort(
  seeds: readonly CollaborationSubjectSeed[],
  field: string,
): {
  readonly get: (input: {
    readonly tenantId: string | null;
    readonly id: string;
  }) => Promise<SubjectParticipants | null>;
} {
  if (!Array.isArray(seeds)) {
    failInvalid(field, "must be an array.");
  }
  const byId = new Map<string, SubjectParticipants>();
  for (const raw of seeds) {
    const record = requirementRecord(raw, `${field}[0]`);
    const id = requireId(record["id"], `${field}.id`);
    const participants = requireSubjectParticipants(record, field);
    byId.set(id, participants);
  }
  return Object.freeze({
    get: async (input: {
      readonly tenantId: string | null;
      readonly id: string;
    }): Promise<SubjectParticipants | null> => {
      const found = byId.get(requireId(input.id, "id")) ?? null;
      if (found === null) {
        return null;
      }
      if (input.tenantId !== null && found.tenantId !== input.tenantId) {
        return null;
      }
      return found;
    },
  });
}

export function createInMemoryCollaborationTaskPort(
  seeds: readonly CollaborationSubjectSeed[],
): CollaborationTaskPort {
  const port = createSubjectPort(seeds, "tasks");
  return Object.freeze({
    get: async (input: {
      readonly tenantId: string | null;
      readonly taskId: string;
    }): Promise<SubjectParticipants | null> =>
      port.get({ tenantId: input.tenantId, id: input.taskId }),
  });
}

export function createInMemoryCollaborationRfcPort(
  seeds: readonly CollaborationSubjectSeed[],
): CollaborationRfcPort {
  const port = createSubjectPort(seeds, "rfcs");
  return Object.freeze({
    get: async (input: {
      readonly tenantId: string | null;
      readonly rfcId: string;
    }): Promise<SubjectParticipants | null> =>
      port.get({ tenantId: input.tenantId, id: input.rfcId }),
  });
}

export function createInMemoryCollaborationProjectPort(
  seeds: readonly CollaborationSubjectSeed[],
): CollaborationProjectPort {
  const port = createSubjectPort(seeds, "projects");
  return Object.freeze({
    get: async (input: {
      readonly tenantId: string | null;
      readonly projectId: string;
    }): Promise<SubjectParticipants | null> =>
      port.get({ tenantId: input.tenantId, id: input.projectId }),
  });
}

export interface InMemorySubjectAccessGrant {
  readonly tenantId: string;
  readonly actorId: string;
  readonly subject: CollaborationSubjectRef;
}

export function createInMemoryCollaborationSubjectVisibilityPort(
  grants: readonly InMemorySubjectAccessGrant[],
): CollaborationSubjectVisibilityPort {
  if (!Array.isArray(grants)) {
    failInvalid("grants", "must be an array.");
  }
  const allowed = new Set<string>();
  for (const grant of grants) {
    const record = requirementRecord(grant, "grants[0]");
    const subject = requireSubjectRef(record["subject"], "grants.subject");
    allowed.add(
      [
        requireId(record["tenantId"], "grants.tenantId"),
        requireId(record["actorId"], "grants.actorId"),
        subject.kind,
        subject.id,
      ].join("|"),
    );
  }
  return Object.freeze({
    mayAccess: async (input: {
      readonly tenantId: string;
      readonly actor: CollaborationActor;
      readonly subject: CollaborationSubjectRef;
    }): Promise<boolean> => {
      const actor = requireActor(input.actor);
      const subject = requireSubjectRef(input.subject, "subject");
      return allowed.has(
        [
          requireId(input.tenantId, "tenantId"),
          actor.id,
          subject.kind,
          subject.id,
        ].join("|"),
      );
    },
  });
}

export interface CollaborationEmployeeSeed {
  readonly employeeId: string;
  readonly kind: SubjectEmployeeKind;
  readonly tenantId: string;
  readonly userId?: string | null;
  readonly counterpartyId?: string | null;
  readonly displayName: string;
  readonly notifyOnComments?: boolean;
}

function parseEmployeeSeed(
  value: unknown,
  field: string,
): CollaborationEmployeeReference {
  const record = requirementRecord(value, field);
  const kind = record["kind"];
  if (kind !== "internal" && kind !== "client") {
    failInvalid(`${field}.kind`, "must be internal or client.");
  }
  return Object.freeze({
    employeeId: requireId(record["employeeId"], `${field}.employeeId`),
    kind,
    tenantId: requireId(record["tenantId"], `${field}.tenantId`),
    userId: nullableId(record["userId"], `${field}.userId`),
    counterpartyId: nullableId(
      record["counterpartyId"],
      `${field}.counterpartyId`,
    ),
    displayName: requireBoundedString(
      record["displayName"],
      `${field}.displayName`,
      MAX_NAME_LENGTH,
    ),
    notifyOnComments: has(record, "notifyOnComments")
      ? requireBoolean(record["notifyOnComments"], `${field}.notifyOnComments`)
      : true,
  });
}

export function createInMemoryCollaborationEmployeePort(
  seeds: readonly CollaborationEmployeeSeed[],
): CollaborationEmployeePort {
  if (!Array.isArray(seeds)) {
    failInvalid("employees", "must be an array.");
  }
  const byKey = new Map<string, CollaborationEmployeeReference>();
  for (const raw of seeds) {
    const employee = parseEmployeeSeed(raw, "employees[0]");
    byKey.set(`${employee.tenantId}|${employee.kind}|${employee.employeeId}`, employee);
  }
  return Object.freeze({
    get: async (input: {
      readonly tenantId: string;
      readonly kind: SubjectEmployeeKind;
      readonly employeeId: string;
    }): Promise<CollaborationEmployeeReference | null> =>
      byKey.get(
        [
          requireId(input.tenantId, "tenantId"),
          input.kind,
          requireId(input.employeeId, "employeeId"),
        ].join("|"),
      ) ?? null,
  });
}

export function createInMemoryCollaborationActorPort(
  seeds: readonly CollaborationEmployeeSeed[],
): CollaborationActorPort {
  if (!Array.isArray(seeds)) {
    failInvalid("employees", "must be an array.");
  }
  const byActor = new Map<string, CollaborationEmployeeReference>();
  for (const raw of seeds) {
    const employee = parseEmployeeSeed(raw, "employees[0]");
    if (employee.userId === null) {
      continue;
    }
    byActor.set(`${employee.tenantId}|${employee.userId}`, employee);
  }
  return Object.freeze({
    resolveEmployee: async (input: {
      readonly tenantId: string;
      readonly actorId: string;
    }): Promise<CollaborationEmployeeReference | null> =>
      byActor.get(
        [
          requireId(input.tenantId, "tenantId"),
          requireId(input.actorId, "actorId"),
        ].join("|"),
      ) ?? null,
  });
}
