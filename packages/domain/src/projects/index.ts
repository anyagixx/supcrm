// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Manage project lifecycle, financial approval, budget, teams, systems and timeline projections.
// SCOPE: Tenant-scoped, versioned project aggregate derived from Document.Проект (the dump has no
//        Проекты catalog): client counterparty owner, name/description, the canonical
//        Enum.СтатусыПроекта status (exactly seven values in declaration order), the document
//        posting flag with posted-as-closed semantics, financial approval flag/derived date and
//        fin-controller, exact decimal budget hours (agreed/prepaid) plus the budget-control flag,
//        dump-defined team links (Ответственный manager, Инициатор client employee, Исполнители)
//        enriched with the five role attributes of the linked Catalog.Системы (Менеджер,
//        Программист, Аналитик, Куратор, Инициатор), linked systems, timeline projection fields,
//        source number/UUID, comment and soft deletion; a pure lifecycle policy (open statuses are
//        freely assignable, "Закрыт" is entered only by posting, unposting returns to "ВРаботе",
//        posted projects are write-locked), a typed task-work eligibility check (financial
//        approval required outside the placement status), an immutable history snapshot per write
//        (before/after status, actor, timestamp, version), async repository ports, transactional
//        multi-entity writes, optimistic versioning, idempotent upsert by source key, canonical
//        M-003 13-permission authorization with counterparty-scoped redacted client projection and
//        in-memory adapters for tests. No direct PostgreSQL or Node-only imports.
// DEPENDS: M-002 Clock/DatabaseLogger/IdGenerator/Decimal/UtcTimestamp conventions (pure helpers
//          only); M-003 canonical roles, project scopes and the 13-permission vocabulary mirrored
//          structurally so no Node-only identity code enters this module; M-010 counterparty and
//          client-employee ids, M-011 employee ids, M-013 contract ids and Catalog.Системы ids as
//          opaque references validated through injected ports; M-014's canonical
//          Enum.СтатусыПроекта values are mirrored exactly and cross-checked in the module test.
//          Persistence, clock, id generation, logging and reference existence are injected.
// LINKS: docs/modules/M-020.xml; docs/verification/V-M-020.xml; UC-003, ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// ProjectService -> project create/upsert/update/read/list/soft-delete plus the lifecycle operations and the typed task-work eligibility check.
// ProjectTransitionPolicy -> pure, logged lifecycle-state policy (status assignment, posting/close, unposting/reopen) with typed decisions.
// ProjectTimelineQuery -> Gantt intervals derived from the immutable status history plus the dump timeline dates.
// ProjectHistoryService -> append-only revision snapshots (one per write) and authorized history reads.
// Project -> tenant-scoped versioned aggregate derived from Document.Проект and Document.Проект.Исполнители/Системы.
// ProjectBudget/ProjectFinancialApproval -> dump-derived exact decimal hour budget and financial-approval state.
// ProjectTeamAssignmentView -> dump-defined manager/programmer/analyst/curator/initiator assignments derived from the project and its linked systems.
// ProjectRepository/ProjectHistoryRepository -> async PostgreSQL-ready persistence ports.
// ProjectsTransactionManager -> all-or-nothing write unit of work with read-only repository access.
// createInMemoryProjectsStore -> deterministic test adapter with commit/rollback snapshots and nested-run detection.
// createInMemoryCounterpartyReferencePort/createInMemoryEmployeeReferencePort/createInMemoryClientEmployeeReferencePort/
//   createInMemoryContractReferencePort/createInMemoryOrganizationReferencePort/createInMemorySystemReferencePort -> injected reference checks.
// createProjectManagement -> composition root over injected transactions, clock, logger, id generator and reference ports.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-020 initial implementation. Dump evidence (read-only sup_conf_xml):
// - There is NO Catalog.Проекты in the dump. Projects are Document.Проект
//   (sup_conf_xml/Documents/Проект.xml): Posting=Deny, RealTimePosting=Allow, NumberType=String,
//   NumberLength=9, NumberPeriodicity=Nonperiodical, no Owners and no catalog hierarchy. The only
//   parent/child link is the self-reference attribute ДокументОснование (DocumentRef.Проект), which
//   is modelled as sourceDocumentId (set at create only, so this module cannot introduce a cycle).
// - Document.Проект attributes: Ответственный -> Catalog.Сотрудники (the dump label is "Менеджер"),
//   Комментарий (string 1000), Статус -> Enum.СтатусыПроекта, ДатаСтатуса (date-only), Клиент ->
//   Catalog.Контрагенты, Договор -> Catalog.Договоры, ТребуемаяДата (date-only), КонтактноеЛицо ->
//   Catalog.КонтактныеЛица, ДатаПодписания (date-only), Наименование (string 150), Описание
//   (unlimited string), Фирма -> Catalog.Организации, Автор -> Catalog.Сотрудники,
//   ДатаСледующегоКонтакта (date-only), ДокументОснование -> DocumentRef.Проект,
//   ОдобреноФинконтролем (boolean), Финконтролер -> Catalog.Сотрудники, КоличествоЧасов
//   (decimal 10,2, AllowedSign=Any), КоличествоПредоплаченныхЧасов (decimal 10,2, AllowedSign=Any),
//   КонтрольБюджета (boolean), Инициатор -> Catalog.СотрудникиКлиента, ПервоначальнаяТребуемаяДата
//   (date-only), Внутренний (boolean), Исполнитель -> Catalog.Сотрудники, Система -> Catalog.Системы.
//   Tabular sections: Исполнители {Исполнитель -> Catalog.Сотрудники} and Системы {Система ->
//   Catalog.Системы}. The singular Исполнитель/Система attributes and the tabular sections are
//   unified into executorEmployeeIds/systemIds (the dump stores both and either may be filled);
//   tabular line order is deferred, so the sets are canonicalised (deduplicated, sorted) and never
//   invented.
// - Enum.СтатусыПроекта (sup_conf_xml/Enums/СтатусыПроекта.xml) has exactly seven values in order:
//   Новый (label "Первый контакт", 36844e90-...), Презентация (e7dd516a-...), ВРаботе (700804ac-...),
//   ЖдемОплату (411ed16d-...), Сдан (726efa29-...), Закрыт (15c2f868-...), Расторгнут (99ffbd00-...).
//   The names, Russian synonyms, source UUIDs and declaration order are mirrored exactly; no other
//   status is accepted.
// - Document.Проект object module (Ext/ObjectModule.bsl): ПриЗаписи calls
//   ОбщиеФункции.УстановитьСтатус and ЗаписьЛога, so EVERY write appends one ПроектИстория snapshot;
//   ЗаписьЛога stores the current date, the whole attribute set and ПараметрыСеанса.ТекущийПользователь
//   as Редактор. ПередЗаписью re-writes При проведении Статус=Закрыт and ДатаСтатуса=ТекущаяДата,
//   forces a closed record back into posting mode on a plain write, and ОбработкаУдаленияПроведения
//   sets Статус=ВРаботе on unposting (V-M-020 scenario-3). This module therefore models
//   posted-as-closed: status Закрыт <=> posted=true, closing is the only way into Закрыт, and every
//   mutation of a posted project is refused until it is reopened.
// - Register.ПроектИстория (InformationRegisters/ПроектИстория.xml): Periodicity not fixed,
//   WriteMode=Independent, dimensions Проект and ДатаДействия (DateTime), resource Редактор ->
//   Catalog.Пользователи, and an attribute for every document attribute. ProjectHistoryEntry models
//   that: one immutable revision per write carrying the dump attribute snapshot, actor and timestamp.
// - Catalog.Системы (sup_conf_xml/Catalogs/Системы.xml): Hierarchical, CodeLength 9,
//   DescriptionLength 50, Owners=Catalog.Контрагенты, attributes Описание, Менеджер, Программист,
//   Аналитик, Инициатор -> Catalog.СотрудникиКлиента, ПутьКБазе, РасположениеХранилища,
//   РелизнаяПолитика, Куратор, МенеджерПоСогласованиюRFC plus tabular Исполнители/Менеджеры. The five
//   team roles (manager/programmer/analyst/curator/initiator) are exactly the Системы role
//   attributes; a project's team is DERIVED from its own Ответственный/Инициатор/Исполнители and the
//   role attributes of its linked systems, never invented.
// - Document.Проект form module evidence: on create Статус defaults to Новый and КонтрольБюджета to
//   true, Ответственный defaults to the current employee and ДатаСледующегоКонтакта to now + 7 days;
//   a posted document is ТолькоПросмотр; Финконтролер/ОдобреноФинконтролем/КонтрольБюджета/
//   Внутренний/Номер are editable only with ПолныеПрава; Договор is editable only when financially
//   approved and with full rights; ПервоначальнаяТребуемаяДата is read-only after the first save.
//   Field authority in this module: financial approval, fin-controller, budget-control disable,
//   Внутренний flag, source number and contract changes require the administrator (full-rights)
//   role; contract changes additionally require financial approval; source number editing follows
//   the same full-rights rule. The actor->employee default for Ответственный/Автор is NOT invented
//   here (no actor->employee port exists yet); composition/M-007 supplies it.
// - Document.Задача object module (line 298) requires financial approval for every task status
//   except Перечисления.СтатусыЗадач.ПостановкаЗадачи (the placement status); project work outside
//   placement is therefore gated by financialApproved and exposed as a typed eligibility result, not
//   as task logic.
// - Derived (never dump-attribute) values, documented as such: financialApprovalAt is derived from
//   the first history snapshot whose ОдобреноФинконтролем is true (migration can pass it explicitly);
//   timeline intervals are derived from the immutable history; team assignments are derived from the
//   project and its systems.
// - Deferred dump material (documented, not implemented here): the standard document attribute
//   Дата (modelled as createdAt/updatedAt UTC timestamps), tabular-section line numbers, automatic
//   1C numbering, the print/template and report artifacts (Templates/СКДПроекты, Reports/
//   ОтчетПоПроектам), attachments (ОбщийЗадачи.ЕстьВложения), comments/journals and the task Gantt
//   query (M-022/M-023), the Catalog.Пользователи crosswalk for the ПроектИстория Редактор (the
//   history stores the opaque actor id), and binary/credential artifacts. No dump field was invented.
// - Contract refinement under the approved implementation policy: the canonical
//   PROJECTMANAGEMENT_INVALID_INPUT/POLICY_VIOLATION codes are kept and NOT_FOUND,
//   UNKNOWN_REFERENCE, VERSION_CONFLICT, DUPLICATE_SOURCE and TRANSACTION_FAILED were added so
//   callers can act on each condition (as M-010/M-013 did). Transition decisions are typed instead
//   of thrown from the policy's evaluate(); assert() throws the typed policy error.
// - Deliberate behaviour: close/reopen are idempotent (a second close of a closed project is a
//   no-op and appends no duplicate history); statusDate is preserved on reopen exactly as the BSL
//   does (ОбработкаУдаленияПроведения changes only Статус); opening statuses are freely assignable
//   because the dump's УстановитьСтатус imposes no transition graph, while Закрыт remains
//   posting-only.
// END_CHANGE_SUMMARY

import {
  compareDecimal,
  decimalFromParts,
  formatDecimal,
  parseDecimal,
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

export type ProjectManagementErrorCode =
  | "PROJECTMANAGEMENT_INVALID_INPUT"
  | "PROJECTMANAGEMENT_POLICY_VIOLATION"
  | "PROJECTMANAGEMENT_NOT_FOUND"
  | "PROJECTMANAGEMENT_UNKNOWN_REFERENCE"
  | "PROJECTMANAGEMENT_VERSION_CONFLICT"
  | "PROJECTMANAGEMENT_DUPLICATE_SOURCE"
  | "PROJECTMANAGEMENT_TRANSACTION_FAILED";

export interface ProjectManagementErrorOptions {
  readonly field?: string;
  readonly cause?: unknown;
}

export class ProjectManagementError extends Error {
  readonly code: ProjectManagementErrorCode;
  readonly field: string | undefined;
  override readonly cause: unknown;

  constructor(
    code: ProjectManagementErrorCode,
    message: string,
    options: ProjectManagementErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field;
    this.cause = options.cause;
  }
}

export function isProjectManagementError(
  value: unknown,
): value is ProjectManagementError {
  return value instanceof ProjectManagementError;
}

function failInvalid(field: string, requirement: string): never {
  throw new ProjectManagementError(
    "PROJECTMANAGEMENT_INVALID_INPUT",
    `${field} ${requirement}`,
    { field },
  );
}

function failPolicy(
  message: string,
  field = "permission",
  reason = "policy",
): never {
  throw new ProjectManagementError(
    "PROJECTMANAGEMENT_POLICY_VIOLATION",
    message,
    { field, cause: reason },
  );
}

function failNotFound(entity: string, field = "id"): never {
  throw new ProjectManagementError(
    "PROJECTMANAGEMENT_NOT_FOUND",
    `${entity} was not found.`,
    { field },
  );
}

function failUnknownReference(field: string, entity: string): never {
  throw new ProjectManagementError(
    "PROJECTMANAGEMENT_UNKNOWN_REFERENCE",
    `${field} must reference an existing ${entity}.`,
    { field },
  );
}

function failVersionConflict(
  entity: string,
  expected: bigint,
  actual: bigint,
): never {
  throw new ProjectManagementError(
    "PROJECTMANAGEMENT_VERSION_CONFLICT",
    `${entity} was modified concurrently; reload and retry with the current version.`,
    { field: "expectedVersion", cause: { expected, actual } },
  );
}

function failDuplicateSource(): never {
  throw new ProjectManagementError(
    "PROJECTMANAGEMENT_DUPLICATE_SOURCE",
    "sourceCode must be unique within the tenant.",
    { field: "sourceCode" },
  );
}

// ---------------------------------------------------------------------------
// Canonical M-003 authority vocabulary (structurally mirrored)
// ---------------------------------------------------------------------------

/**
 * Exact canonical M-003 identity permission vocabulary. This module accepts no
 * other permission string: an unknown or ad-hoc value (for example project:close
 * or budget:write) fails closed with PROJECTMANAGEMENT_POLICY_VIOLATION. The
 * vocabulary is mirrored instead of imported because M-003 pulls Node-only
 * credential code into the module graph.
 */
export const PROJECTS_PERMISSIONS = Object.freeze([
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

export type ProjectsPermission = (typeof PROJECTS_PERMISSIONS)[number];

const PERMISSION_SET: ReadonlySet<string> = new Set(PROJECTS_PERMISSIONS);

/** Canonical M-003 role grants, mirrored so no role acquires extra authority. */
const ROLE_PERMISSIONS: Readonly<
  Record<string, readonly ProjectsPermission[]>
> = Object.freeze({
  administrator: PROJECTS_PERMISSIONS,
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

/** Canonical M-003 project scopes, mirrored so record-level grants stay compatible. */
export const PROJECT_SCOPES = Object.freeze([
  "member",
  "manager",
  "responsible",
  "executor",
  "initiator",
  "curator",
] as const);

export type ProjectScope = (typeof PROJECT_SCOPES)[number];

const PROJECT_SCOPE_SET: ReadonlySet<string> = new Set(PROJECT_SCOPES);

export interface ProjectScopeAssignment {
  readonly projectId: string;
  readonly scopes: readonly ProjectScope[];
}

export interface ProjectsActor {
  readonly id: string;
  readonly kind: "internal" | "client";
  /** Internal users carry the tenant id; client users carry their counterparty id. */
  readonly employerId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  readonly projectAssignments?: readonly ProjectScopeAssignment[];
}

// ---------------------------------------------------------------------------
// Canonical Enum.СтатусыПроекта (exactly seven values, declaration order)
// ---------------------------------------------------------------------------

const PROJECT_STATUS_SOURCE = [
  ["Новый", "Первый контакт", "36844e90-3a86-4b2e-8485-70fb9864f48d"],
  ["Презентация", "Презентация", "e7dd516a-9c1a-4d2c-8cba-6ce1ec49d4cc"],
  ["ВРаботе", "В работе", "700804ac-05fa-4e47-9fc9-3463fc28af28"],
  ["ЖдемОплату", "Ждем оплату", "411ed16d-52e2-4a6d-8f97-76adbeacfcea"],
  ["Сдан", "Сдан", "726efa29-d60f-4605-a31e-45d6c2cc4841"],
  ["Закрыт", "Закрыт", "15c2f868-5f8b-42c2-9a73-b10412c71778"],
  ["Расторгнут", "Расторгнут", "99ffbd00-78bc-4c2c-a970-1da462245b25"],
] as const;

export type ProjectStatus = (typeof PROJECT_STATUS_SOURCE)[number][0];

export interface ProjectStatusDefinition {
  readonly name: ProjectStatus;
  readonly label: string;
  readonly sourceUuid: string;
  /** 1-based declaration order in Enum.СтатусыПроекта. */
  readonly ordinal: number;
}

/** Ordered, frozen canonical project statuses (test-cross-checked against M-014). */
export const PROJECT_STATUSES: readonly ProjectStatusDefinition[] = Object.freeze(
  PROJECT_STATUS_SOURCE.map(([name, label, sourceUuid], index) =>
    Object.freeze({ name, label, sourceUuid, ordinal: index + 1 }),
  ),
);

export const PROJECT_STATUS_NAMES: readonly ProjectStatus[] = Object.freeze(
  PROJECT_STATUS_SOURCE.map(([name]) => name),
);

const PROJECT_STATUS_SET: ReadonlySet<string> = new Set(PROJECT_STATUS_NAMES);

export const PROJECT_STATUS_NEW: ProjectStatus = "Новый";
export const PROJECT_STATUS_IN_WORK: ProjectStatus = "ВРаботе";
export const PROJECT_STATUS_CLOSED: ProjectStatus = "Закрыт";

/**
 * Перечисления.СтатусыЗадач.ПостановкаЗадачи, the only task status that is
 * allowed while the project is not financially approved (Document.Задача
 * object module). The task lifecycle itself belongs to M-022; this module only
 * exposes the project-side gate.
 */
export const TASK_PLACEMENT_STATUS = "ПостановкаЗадачи";

// ---------------------------------------------------------------------------
// Dump-defined team roles
// ---------------------------------------------------------------------------

/**
 * The five team roles the dump defines on Catalog.Системы (Менеджер, Программист,
 * Аналитик, Куратор, Инициатор). A project's team is derived from its own links
 * and the systems it references.
 */
export const PROJECT_TEAM_ROLES = Object.freeze([
  "manager",
  "programmer",
  "analyst",
  "curator",
  "initiator",
] as const);

export type ProjectTeamRole = (typeof PROJECT_TEAM_ROLES)[number];

// ---------------------------------------------------------------------------
// Aggregate and projections
// ---------------------------------------------------------------------------

export interface ProjectBudget {
  /** Document.Проект.КоличествоЧасов (decimal 10,2, AllowedSign=Any), normalised to scale 2. */
  readonly agreedHours: Decimal;
  /** Document.Проект.КоличествоПредоплаченныхЧасов (decimal 10,2, AllowedSign=Any). */
  readonly prepaidHours: Decimal;
  /** Document.Проект.КонтрольБюджета; disabling it is a full-rights operation. */
  readonly controlEnabled: boolean;
}

export interface ProjectFinancialApproval {
  /** Document.Проект.ОдобреноФинконтролем. */
  readonly approved: boolean;
  /**
   * Derived approval instant (no dump attribute): the first history snapshot whose
   * ОдобреноФинконтролем became true. Migration may supply the historical instant.
   */
  readonly approvedAt: UtcTimestamp | null;
  /** Document.Проект.Финконтролер -> Catalog.Сотрудники as an opaque reference. */
  readonly finControllerEmployeeId: string | null;
}

export interface Project {
  readonly id: string;
  readonly tenantId: string;
  readonly version: bigint;
  /** Document.Проект.Клиент -> Catalog.Контрагенты (the owning counterparty). */
  readonly clientId: string;
  /** Document.Проект.Наименование (string 150). */
  readonly name: string;
  /** Document.Проект.Описание (unlimited string). */
  readonly description: string | null;
  /** Document.Проект.Статус -> Enum.СтатусыПроекта. */
  readonly status: ProjectStatus;
  /** Document.Проект.ДатаСтатуса (date-only). */
  readonly statusDate: string;
  /** Document.Проект.Проведен: posted-as-closed, true exactly when status is Закрыт. */
  readonly posted: boolean;
  readonly budget: ProjectBudget;
  readonly financialApproval: ProjectFinancialApproval;
  /** Document.Проект.Договор -> Catalog.Договоры; requires financial approval to change. */
  readonly contractId: string | null;
  /** Document.Проект.Фирма -> Catalog.Организации. */
  readonly organizationId: string | null;
  /** Document.Проект.КонтактноеЛицо -> Catalog.КонтактныеЛица. */
  readonly contactPersonId: string | null;
  /** Document.Проект.Автор -> Catalog.Сотрудники. */
  readonly authorEmployeeId: string | null;
  /** Document.Проект.Ответственный -> Catalog.Сотрудники (the dump label is Менеджер). */
  readonly responsibleEmployeeId: string | null;
  /** Document.Проект.Инициатор -> Catalog.СотрудникиКлиента. */
  readonly initiatorClientEmployeeId: string | null;
  /** Document.Проект.Исполнители tabular section plus the Исполнитель attribute. */
  readonly executorEmployeeIds: readonly string[];
  /** Document.Проект.Системы tabular section plus the Система attribute. */
  readonly systemIds: readonly string[];
  /** Document.Проект.Внутренний; full-rights only. */
  readonly isInternal: boolean;
  /** Document.Проект.ТребуемаяДата (date-only). */
  readonly requiredDate: string;
  /** Document.Проект.ПервоначальнаяТребуемаяДата (date-only), set at create only. */
  readonly initialRequiredDate: string | null;
  /** Document.Проект.ДатаПодписания (date-only). */
  readonly signingDate: string | null;
  /** Document.Проект.ДатаСледующегоКонтакта (date-only). */
  readonly nextContactDate: string | null;
  /** Document.Проект.ДокументОснование -> DocumentRef.Проект (subproject chain). */
  readonly sourceDocumentId: string | null;
  /** Document.Проект.Номер (string 9, nonperiodical). */
  readonly sourceCode: string | null;
  /** Migration source UUID, opaque. */
  readonly sourceUuid: string | null;
  /** Document.Проект.Комментарий (string 1000). */
  readonly comment: string | null;
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly deletedBy: string | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

/** Every mutable dump-derived project field; lifecycle fields live on Project. */
interface ProjectContent {
  readonly clientId: string;
  readonly name: string;
  readonly description: string | null;
  readonly budget: ProjectBudget;
  readonly financialApproval: ProjectFinancialApproval;
  readonly contractId: string | null;
  readonly organizationId: string | null;
  readonly contactPersonId: string | null;
  readonly authorEmployeeId: string | null;
  readonly responsibleEmployeeId: string | null;
  readonly initiatorClientEmployeeId: string | null;
  readonly executorEmployeeIds: readonly string[];
  readonly systemIds: readonly string[];
  readonly isInternal: boolean;
  readonly requiredDate: string;
  readonly initialRequiredDate: string | null;
  readonly signingDate: string | null;
  readonly nextContactDate: string | null;
  readonly sourceDocumentId: string | null;
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
  readonly comment: string | null;
}

/** Scalar patch fields; every field is independent so a partial write never resets a sibling value. */
interface ProjectPatchFields {
  readonly clientId: string;
  readonly name: string;
  readonly description: string | null;
  readonly contractId: string | null;
  readonly organizationId: string | null;
  readonly contactPersonId: string | null;
  readonly authorEmployeeId: string | null;
  readonly responsibleEmployeeId: string | null;
  readonly finControllerEmployeeId: string | null;
  readonly initiatorClientEmployeeId: string | null;
  readonly executorEmployeeIds: readonly string[];
  readonly systemIds: readonly string[];
  readonly isInternal: boolean;
  readonly financialApproved: boolean;
  readonly financialApprovalAt: UtcTimestamp | null;
  readonly agreedHours: Decimal;
  readonly prepaidHours: Decimal;
  readonly budgetControlEnabled: boolean;
  readonly requiredDate: string;
  readonly initialRequiredDate: string | null;
  readonly signingDate: string | null;
  readonly nextContactDate: string | null;
  readonly sourceDocumentId: string | null;
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
  readonly comment: string | null;
}

type ProjectPatch = {
  -readonly [TKey in keyof ProjectPatchFields]?: ProjectPatchFields[TKey];
};

export interface ProjectBudgetView {
  readonly agreedHours: string;
  readonly prepaidHours: string;
  readonly controlEnabled: boolean;
}

export interface ProjectFinancialApprovalView {
  readonly approved: boolean;
  readonly approvedAt: UtcTimestamp | null;
  readonly finControllerEmployeeId: string | null;
}

export interface ProjectTeamAssignmentView {
  readonly role: ProjectTeamRole;
  readonly employeeId: string;
  /** "project" for Ответственный/Инициатор, "system" for a linked Catalog.Системы role. */
  readonly source: "project" | "system";
  readonly systemId: string | null;
}

export interface ProjectTeamView {
  readonly projectId: string;
  readonly assignments: readonly ProjectTeamAssignmentView[];
  readonly managerEmployeeId: string | null;
  readonly initiatorClientEmployeeId: string | null;
  readonly executorEmployeeIds: readonly string[];
}

export interface ProjectView {
  readonly id: string;
  readonly clientId: string;
  readonly name: string;
  readonly description: string | null;
  readonly status: ProjectStatus;
  readonly statusDate: string;
  readonly posted: boolean;
  readonly requiredDate: string;
  readonly initialRequiredDate: string | null;
  readonly signingDate: string | null;
  readonly nextContactDate: string | null;
  readonly contractId: string | null;
  readonly contactPersonId: string | null;
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
  readonly version: bigint;
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
  /** Internal-only fields are absent for client actors and named in redactedFields. */
  readonly isInternal?: boolean;
  readonly organizationId?: string | null;
  readonly authorEmployeeId?: string | null;
  readonly responsibleEmployeeId?: string | null;
  readonly comment?: string | null;
  readonly sourceDocumentId?: string | null;
  readonly executorEmployeeIds?: readonly string[];
  readonly systemIds?: readonly string[];
  readonly budget?: ProjectBudgetView;
  readonly financialApproval?: ProjectFinancialApprovalView;
  readonly team?: ProjectTeamView;
  readonly redactedFields: readonly string[];
}

// ---------------------------------------------------------------------------
// History (Register.ПроектИстория)
// ---------------------------------------------------------------------------

export type ProjectWriteOperation =
  | "create"
  | "update"
  | "status"
  | "close"
  | "reopen"
  | "financial-approval"
  | "soft-delete";

/**
 * Immutable snapshot of every dump-derived project attribute, mirroring
 * Register.ПроектИстория which copies the whole Document.Проект attribute set.
 */
export interface ProjectHistorySnapshot {
  readonly status: ProjectStatus;
  readonly statusDate: string;
  readonly posted: boolean;
  readonly name: string;
  readonly description: string | null;
  readonly clientId: string;
  readonly contractId: string | null;
  readonly organizationId: string | null;
  readonly contactPersonId: string | null;
  readonly authorEmployeeId: string | null;
  readonly responsibleEmployeeId: string | null;
  readonly finControllerEmployeeId: string | null;
  readonly initiatorClientEmployeeId: string | null;
  readonly executorEmployeeIds: readonly string[];
  readonly systemIds: readonly string[];
  readonly isInternal: boolean;
  readonly financialApproved: boolean;
  readonly financialApprovalAt: UtcTimestamp | null;
  readonly agreedHours: string;
  readonly prepaidHours: string;
  readonly budgetControlEnabled: boolean;
  readonly requiredDate: string;
  readonly initialRequiredDate: string | null;
  readonly signingDate: string | null;
  readonly nextContactDate: string | null;
  readonly sourceDocumentId: string | null;
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
  readonly comment: string | null;
}

export interface ProjectHistoryEntry {
  readonly id: string;
  readonly tenantId: string;
  readonly projectId: string;
  /** 1-based, monotonically increasing revision per project. */
  readonly revision: number;
  /** Project version after the write. */
  readonly version: bigint;
  readonly operation: ProjectWriteOperation;
  readonly beforeStatus: ProjectStatus | null;
  readonly afterStatus: ProjectStatus;
  readonly actorId: string;
  readonly occurredAt: UtcTimestamp;
  readonly snapshot: ProjectHistorySnapshot;
}

// ---------------------------------------------------------------------------
// Timeline (Gantt projection)
// ---------------------------------------------------------------------------

export interface ProjectTimelineInterval {
  readonly status: ProjectStatus;
  readonly from: UtcTimestamp;
  /** null for the currently open interval. */
  readonly to: UtcTimestamp | null;
  readonly source: "history";
}

export interface ProjectTimeline {
  readonly projectId: string;
  readonly intervals: readonly ProjectTimelineInterval[];
  readonly status: ProjectStatus;
  readonly posted: boolean;
  readonly statusDate: string;
  readonly requiredDate: string;
  readonly initialRequiredDate: string | null;
  readonly signingDate: string | null;
  readonly nextContactDate: string | null;
}

// ---------------------------------------------------------------------------
// Task-work eligibility (Document.Задача financial-approval gate)
// ---------------------------------------------------------------------------

export interface TaskWorkEligibilityInput {
  readonly projectId: string;
  /** Canonical Enum.СтатусыЗадач value the task is moving to. */
  readonly taskStatus: string;
}

export type TaskWorkEligibilityReason =
  | "FINANCIAL_APPROVAL_GRANTED"
  | "PLACEMENT_STATUS_EXEMPT"
  | "FINANCIAL_APPROVAL_REQUIRED";

export interface TaskWorkEligibility {
  readonly projectId: string;
  readonly allowed: boolean;
  readonly reason: TaskWorkEligibilityReason;
  readonly financialApproved: boolean;
  readonly taskStatus: string;
  readonly placementStatus: string;
}

// ---------------------------------------------------------------------------
// Lifecycle policy
// ---------------------------------------------------------------------------

export type ProjectTransitionOperation = "status" | "close" | "reopen";

export type ProjectTransitionCode =
  | "STATUS_CHANGE"
  | "STATUS_UNCHANGED"
  | "POST"
  | "REPOST"
  | "REOPEN"
  | "CLOSED_REQUIRES_POSTING"
  | "POSTED_PROJECT_LOCKED"
  | "REOPEN_REQUIRES_CLOSED"
  | "PROJECT_DELETED";

export interface ProjectTransitionState {
  readonly status: ProjectStatus;
  readonly posted: boolean;
  readonly isDeleted: boolean;
}

export interface ProjectTransitionRequest {
  readonly current: ProjectTransitionState;
  readonly operation: ProjectTransitionOperation;
  /** Required for operation "status"; must be one of the seven canonical values. */
  readonly targetStatus?: ProjectStatus;
}

export interface ProjectTransitionDecision {
  readonly allowed: boolean;
  readonly code: ProjectTransitionCode;
  readonly targetStatus: ProjectStatus;
  readonly posted: boolean;
  /** Posting always re-dates ДатаСтатуса; reopening preserves it, exactly as the BSL does. */
  readonly statusDateChanges: boolean;
  readonly reason: string | null;
}

export interface ProjectTransitionPolicy {
  readonly evaluate: (
    request: ProjectTransitionRequest,
  ) => ProjectTransitionDecision;
  /** evaluate() plus a typed PROJECTMANAGEMENT_POLICY_VIOLATION for denied transitions. */
  readonly assert: (
    request: ProjectTransitionRequest,
  ) => ProjectTransitionDecision;
}

// ---------------------------------------------------------------------------
// Command inputs
// ---------------------------------------------------------------------------

export interface CreateProjectInput {
  readonly clientId: string;
  readonly name: string;
  readonly description?: string | null;
  readonly status?: ProjectStatus;
  readonly statusDate?: string;
  /** Migration-only: create an already posted (closed) project. */
  readonly posted?: boolean;
  readonly contractId?: string | null;
  readonly organizationId?: string | null;
  readonly contactPersonId?: string | null;
  readonly authorEmployeeId?: string | null;
  readonly responsibleEmployeeId?: string | null;
  readonly finControllerEmployeeId?: string | null;
  readonly initiatorClientEmployeeId?: string | null;
  readonly executorEmployeeIds?: readonly string[];
  readonly systemIds?: readonly string[];
  readonly isInternal?: boolean;
  readonly approvedByFinControl?: boolean;
  readonly financialApprovalAt?: UtcTimestamp | string | null;
  readonly agreedHours?: Decimal | string;
  readonly prepaidHours?: Decimal | string;
  readonly budgetControlEnabled?: boolean;
  readonly requiredDate: string;
  readonly initialRequiredDate?: string | null;
  readonly signingDate?: string | null;
  readonly nextContactDate?: string | null;
  readonly sourceDocumentId?: string | null;
  readonly sourceCode?: string | null;
  readonly sourceUuid?: string | null;
  readonly comment?: string | null;
}

export interface UpsertProjectInput extends CreateProjectInput {
  /** Idempotent upsert key: the source document number (unique per tenant). */
  readonly sourceCode: string;
}

export interface UpdateProjectInput {
  readonly projectId: string;
  readonly expectedVersion: bigint;
  readonly clientId?: string;
  readonly name?: string;
  readonly description?: string | null;
  readonly contractId?: string | null;
  readonly organizationId?: string | null;
  readonly contactPersonId?: string | null;
  readonly authorEmployeeId?: string | null;
  readonly responsibleEmployeeId?: string | null;
  readonly finControllerEmployeeId?: string | null;
  readonly initiatorClientEmployeeId?: string | null;
  readonly executorEmployeeIds?: readonly string[];
  readonly systemIds?: readonly string[];
  readonly isInternal?: boolean;
  readonly approvedByFinControl?: boolean;
  readonly financialApprovalAt?: UtcTimestamp | string | null;
  readonly agreedHours?: Decimal | string;
  readonly prepaidHours?: Decimal | string;
  readonly budgetControlEnabled?: boolean;
  readonly requiredDate?: string;
  readonly signingDate?: string | null;
  readonly nextContactDate?: string | null;
  readonly sourceCode?: string | null;
  readonly sourceUuid?: string | null;
  readonly comment?: string | null;
}

export interface ChangeProjectStatusInput {
  readonly projectId: string;
  readonly expectedVersion: bigint;
  readonly status: ProjectStatus;
  readonly statusDate?: string;
}

export interface CloseProjectInput {
  readonly projectId: string;
  readonly expectedVersion: bigint;
}

export interface ReopenProjectInput {
  readonly projectId: string;
  readonly expectedVersion: bigint;
}

export interface ApproveProjectFinancialsInput {
  readonly projectId: string;
  readonly expectedVersion: bigint;
  readonly approved: boolean;
  readonly finControllerEmployeeId?: string | null;
  readonly financialApprovalAt?: UtcTimestamp | string | null;
}

export interface SoftDeleteProjectInput {
  readonly projectId: string;
  readonly expectedVersion: bigint;
}

export interface ListProjectsOptions {
  readonly includeDeleted?: boolean;
}

export interface ProjectHistoryAppendRequest {
  readonly transaction: ProjectsTransaction;
  readonly project: Project;
  readonly operation: ProjectWriteOperation;
  readonly actorId: string;
  readonly occurredAt: UtcTimestamp;
  readonly beforeStatus: ProjectStatus | null;
}

export interface ProjectWriteResult {
  readonly project: ProjectView;
  /** The appended snapshot, or null when the write was an idempotent no-op. */
  readonly history: ProjectHistoryEntry | null;
}

export interface ProjectUpsertResult {
  readonly project: ProjectView;
  readonly created: boolean;
  readonly changed: boolean;
  readonly history: ProjectHistoryEntry | null;
}

// ---------------------------------------------------------------------------
// Repository and transaction ports
// ---------------------------------------------------------------------------

export interface ProjectRepository {
  readonly findById: (id: string) => Promise<Project | null>;
  readonly findBySourceCode: (
    tenantId: string,
    sourceCode: string,
  ) => Promise<Project | null>;
  readonly listByTenant: (tenantId: string) => Promise<readonly Project[]>;
  /**
   * Client-scoped read: the adapter resolves the owning tenant from its repository
   * scope (tenant-bound connection / RLS session) and returns the projects of this
   * counterparty. Counterparty ids reused across tenants fail closed.
   */
  readonly listByClient: (clientId: string) => Promise<readonly Project[]>;
  readonly insert: (record: Project) => Promise<void>;
  readonly save: (record: Project, expectedVersion: bigint) => Promise<void>;
}

export interface ProjectHistoryRepository {
  readonly listByProject: (
    tenantId: string,
    projectId: string,
  ) => Promise<readonly ProjectHistoryEntry[]>;
  /** Append-only: implementations must reject updates and duplicate revisions. */
  readonly append: (entry: ProjectHistoryEntry) => Promise<void>;
}

export interface ProjectsRepositories {
  readonly projects: ProjectRepository;
  readonly history: ProjectHistoryRepository;
}

export interface ProjectsTransaction extends ProjectsRepositories {
  readonly id: string;
}

/** PostgreSQL-ready unit of work; services never hold a pool. */
export interface ProjectsTransactionManager {
  readonly run: <TResult>(
    operation: (transaction: ProjectsTransaction) => Promise<TResult>,
  ) => Promise<TResult>;
}

// ---------------------------------------------------------------------------
// Opaque reference ports (counterparty, employee, client employee, system, contract, organization)
// ---------------------------------------------------------------------------

export interface CounterpartyReferencePort {
  readonly exists: (input: {
    readonly tenantId: string;
    readonly counterpartyId: string;
  }) => Promise<boolean>;
}

export interface EmployeeReferencePort {
  readonly exists: (input: {
    readonly tenantId: string;
    readonly employeeId: string;
  }) => Promise<boolean>;
}

export interface ClientEmployeeReferencePort {
  readonly exists: (input: {
    readonly tenantId: string;
    readonly clientEmployeeId: string;
  }) => Promise<boolean>;
}

export interface ContractReferencePort {
  readonly exists: (input: {
    readonly tenantId: string;
    readonly contractId: string;
  }) => Promise<boolean>;
}

export interface OrganizationReferencePort {
  readonly exists: (input: {
    readonly tenantId: string;
    readonly organizationId: string;
  }) => Promise<boolean>;
}

/** One linked Catalog.Системы record projected to its five dump role attributes. */
export interface SystemTeamReference {
  readonly systemId: string;
  readonly managerEmployeeId: string | null;
  readonly programmerEmployeeId: string | null;
  readonly analystEmployeeId: string | null;
  readonly curatorEmployeeId: string | null;
  readonly initiatorEmployeeId: string | null;
}

export interface SystemReferencePort {
  readonly exists: (input: {
    readonly tenantId: string;
    readonly systemId: string;
  }) => Promise<boolean>;
  readonly describe: (input: {
    readonly tenantId: string;
    readonly systemIds: readonly string[];
  }) => Promise<readonly SystemTeamReference[]>;
}

// ---------------------------------------------------------------------------
// Log markers (never include payloads or personal data)
// ---------------------------------------------------------------------------

export const PROJECTS_LOG_MARKERS = Object.freeze({
  validateTransition:
    "[ProjectManagement][ProjectTransitionPolicy][BLOCK_VALIDATE_TRANSITION]",
  appendSnapshot:
    "[ProjectManagement][ProjectHistoryService][BLOCK_APPEND_SNAPSHOT]",
  readHistory:
    "[ProjectManagement][ProjectHistoryService][BLOCK_READ_HISTORY]",
  validateProject:
    "[ProjectManagement][ProjectService][BLOCK_VALIDATE_PROJECT]",
  createProject:
    "[ProjectManagement][ProjectService][BLOCK_CREATE_PROJECT]",
  upsertProject:
    "[ProjectManagement][ProjectService][BLOCK_UPSERT_PROJECT]",
  updateProject:
    "[ProjectManagement][ProjectService][BLOCK_UPDATE_PROJECT]",
  changeStatus:
    "[ProjectManagement][ProjectService][BLOCK_CHANGE_STATUS]",
  closeProject:
    "[ProjectManagement][ProjectService][BLOCK_CLOSE_PROJECT]",
  reopenProject:
    "[ProjectManagement][ProjectService][BLOCK_REOPEN_PROJECT]",
  approveFinancials:
    "[ProjectManagement][ProjectService][BLOCK_APPROVE_FINANCIALS]",
  softDeleteProject:
    "[ProjectManagement][ProjectService][BLOCK_SOFT_DELETE_PROJECT]",
  projectView:
    "[ProjectManagement][ProjectService][BLOCK_PROJECT_VIEW]",
  taskWorkEligibility:
    "[ProjectManagement][ProjectService][BLOCK_TASK_WORK_ELIGIBILITY]",
  timeline:
    "[ProjectManagement][ProjectTimelineQuery][BLOCK_PROJECT_TIMELINE]",
  commit: "[ProjectManagement][ProjectsUnitOfWork][BLOCK_COMMIT]",
  rollback: "[ProjectManagement][ProjectsUnitOfWork][BLOCK_ROLLBACK]",
});

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_NAME_LENGTH = 150;
const MAX_COMMENT_LENGTH = 1000;
const MAX_SOURCE_CODE_LENGTH = 9;
const MAX_DESCRIPTION_LENGTH = 1_000_000;
const MAX_ID_LENGTH = 128;
const MAX_HOURS_COEFFICIENT = 9_999_999_999n;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const MULTILINE_PATTERN = /[\n\r]/;

/**
 * Every command/actor/options value must be a plain object whose data lives
 * exclusively in its own properties. Inherited or accessor-backed fields are
 * rejected instead of silently read through the prototype chain, so an
 * inherited permissions array or budget flag cannot bypass validation.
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

function requireId(value: unknown, field: string): string {
  return requireBoundedString(value, field, MAX_ID_LENGTH);
}

function requireBoundedString(
  value: unknown,
  field: string,
  maxLength: number,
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
  return value;
}

function nullableId(value: unknown, field: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireId(value, field);
}

function requireNullableText(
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

function requireDescription(value: unknown): string | null {
  return requireNullableText(value, "description", MAX_DESCRIPTION_LENGTH);
}

function requireComment(value: unknown): string | null {
  return requireNullableText(value, "comment", MAX_COMMENT_LENGTH);
}

function requireSourceCode(value: unknown): string {
  const text = requireBoundedString(value, "sourceCode", MAX_SOURCE_CODE_LENGTH);
  if (MULTILINE_PATTERN.test(text)) {
    failInvalid("sourceCode", "must be a single line.");
  }
  return text;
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

function requireTimestamp(value: unknown, field: string): UtcTimestamp {
  try {
    return toUtcTimestamp(value);
  } catch {
    failInvalid(field, "must be a canonical ISO UTC timestamp.");
  }
}

function nullableTimestamp(
  value: unknown,
  field: string,
): UtcTimestamp | null {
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

function requireHours(value: unknown, field: string): Decimal {
  let parsed: Decimal;
  try {
    parsed = parseDecimal(value);
  } catch {
    failInvalid(
      field,
      "must be a plain decimal string with at most 10 digits and 2 fractional digits.",
    );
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

function requireProjectStatus(value: unknown, field: string): ProjectStatus {
  if (typeof value !== "string" || !PROJECT_STATUS_SET.has(value)) {
    failInvalid(
      field,
      `must be one of the seven canonical Enum.СтатусыПроекта values: ${PROJECT_STATUS_NAMES.join(", ")}.`,
    );
  }
  return value as ProjectStatus;
}

function requireIdList(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value)) {
    failInvalid(field, "must be an array.");
  }
  const ids = new Set<string>();
  for (const item of value) {
    ids.add(requireId(item, field));
  }
  return Object.freeze([...ids].sort());
}

function requireSystemIdList(value: unknown): readonly string[] {
  return requireIdList(value, "systemIds");
}

function requireScopeAssignment(
  value: unknown,
  index: number,
): ProjectScopeAssignment {
  const record = requirementRecord(value, `projectAssignments[${index}]`);
  const projectId = requireId(record["projectId"], "projectAssignments.projectId");
  const scopes: ProjectScope[] = [];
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
    scopes.push(rawScope as ProjectScope);
  }
  return Object.freeze({ projectId, scopes: Object.freeze(scopes) });
}

function requireActor(value: unknown): ProjectsActor {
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
  const assignments: ProjectScopeAssignment[] = [];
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

function actorHasPermission(
  actor: ProjectsActor,
  permission: ProjectsPermission,
): boolean {
  if (actor.permissions.includes(permission)) {
    return true;
  }
  return actor.roles.some(
    (role) => ROLE_PERMISSIONS[role]?.includes(permission) === true,
  );
}

function actorHasAnyPermission(
  actor: ProjectsActor,
  permissions: readonly ProjectsPermission[],
): boolean {
  return permissions.some((permission) => actorHasPermission(actor, permission));
}

function actorHasProjectScope(actor: ProjectsActor, projectId: string): boolean {
  return (actor.projectAssignments ?? []).some(
    (assignment) =>
      assignment.projectId === projectId && assignment.scopes.length > 0,
  );
}

function isFullRights(actor: ProjectsActor): boolean {
  return actor.roles.includes("administrator");
}

/** Financial/budget visibility: canonical finance or payroll surfaces only. */
function canReadFinancialFields(actor: ProjectsActor): boolean {
  return (
    actor.kind === "internal" &&
    actorHasAnyPermission(actor, ["rate:read", "payroll:read"])
  );
}

// ---------------------------------------------------------------------------
// Authorization
// ---------------------------------------------------------------------------

function assertCanCreateProject(actor: ProjectsActor): void {
  if (actor.kind !== "internal") {
    failPolicy(
      "Client actors may not create or upsert projects.",
      "permission",
      "project-create",
    );
  }
  if (!actorHasPermission(actor, "project:create")) {
    failPolicy("The actor may not create projects.", "permission", "project-create");
  }
}

function assertCanReadProject(actor: ProjectsActor, project: Project): void {
  if (actor.kind === "client") {
    // Row isolation: a client may only ever observe its own, non-internal project.
    if (
      project.clientId !== actor.employerId ||
      project.isInternal ||
      project.isDeleted
    ) {
      failNotFound("project");
    }
    if (!actorHasPermission(actor, "project:read")) {
      failPolicy("The actor may not read projects.", "permission", "project-read");
    }
    return;
  }
  if (actor.employerId !== project.tenantId) {
    failNotFound("project");
  }
  if (
    actorHasPermission(actor, "project:read") ||
    actorHasPermission(actor, "project:update") ||
    actorHasProjectScope(actor, project.id)
  ) {
    return;
  }
  failPolicy("The actor may not read projects.", "permission", "project-read");
}

function assertCanWriteProject(actor: ProjectsActor, project: Project): void {
  if (actor.kind !== "internal") {
    failPolicy(
      "Client actors may not modify projects.",
      "permission",
      "project-write",
    );
  }
  if (actor.employerId !== project.tenantId) {
    failNotFound("project");
  }
  if (project.isDeleted) {
    failPolicy(
      "A soft-deleted project cannot be modified.",
      "projectId",
      "project-deleted",
    );
  }
  if (!actorHasPermission(actor, "project:update")) {
    failPolicy("The actor may not modify projects.", "permission", "project-update");
  }
  if (project.posted) {
    failPolicy(
      "A posted project is closed and read-only; reopen it before writing.",
      "posted",
      "project-posted",
    );
  }
}

/**
 * Lifecycle authorization: internal, same tenant, not soft-deleted and holds
 * project:update. The posted lock is intentionally NOT applied here because
 * reopening a posted project must be possible; the transition policy decides.
 */
function assertCanTransitionProject(
  actor: ProjectsActor,
  project: Project,
): void {
  if (actor.kind !== "internal") {
    failPolicy(
      "Client actors may not change the project lifecycle.",
      "permission",
      "project-write",
    );
  }
  if (actor.employerId !== project.tenantId) {
    failNotFound("project");
  }
  if (project.isDeleted) {
    failPolicy(
      "A soft-deleted project cannot change status.",
      "projectId",
      "project-deleted",
    );
  }
  if (!actorHasPermission(actor, "project:update")) {
    failPolicy(
      "The actor may not change the project lifecycle.",
      "permission",
      "project-update",
    );
  }
}

/**
 * Field-level authority derived from the Document.Проект form: the financial
 * approval flag, the fin-controller, disabling budget control, the internal flag,
 * the source number and contract changes are full-rights (administrator) fields.
 */
function assertFieldAuthority(
  actor: ProjectsActor,
  existing: Project,
  patch: ProjectPatch,
): void {
  if (isFullRights(actor)) {
    return;
  }
  if (
    patch.financialApproved !== undefined &&
    patch.financialApproved !== existing.financialApproval.approved
  ) {
    failPolicy(
      "Changing financial approval requires the full-rights administrator role.",
      "financialApproval",
      "administrator",
    );
  }
  if (
    patch.finControllerEmployeeId !== undefined &&
    patch.finControllerEmployeeId !==
      existing.financialApproval.finControllerEmployeeId
  ) {
    failPolicy(
      "Changing the fin-controller requires the full-rights administrator role.",
      "finControllerEmployeeId",
      "administrator",
    );
  }
  if (
    patch.budgetControlEnabled !== undefined &&
    patch.budgetControlEnabled !== existing.budget.controlEnabled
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
    patch.sourceCode !== undefined &&
    patch.sourceCode !== existing.sourceCode
  ) {
    failPolicy(
      "Changing the source number requires the full-rights administrator role.",
      "sourceCode",
      "administrator",
    );
  }
  if (patch.contractId !== undefined && patch.contractId !== existing.contractId) {
    failPolicy(
      "Changing the linked contract requires the full-rights administrator role.",
      "contractId",
      "administrator",
    );
  }
}

// ---------------------------------------------------------------------------
// Content normalisation and merging
// ---------------------------------------------------------------------------

interface NormalizedCreate {
  readonly content: ProjectContent;
  readonly status: ProjectStatus;
  readonly statusDate: string;
  readonly posted: boolean;
}

function utcDate(now: UtcTimestamp): string {
  return now.slice(0, 10);
}

function addDays(dateOnly: string, days: number): string {
  const [yearText = "", monthText = "", dayText = ""] = dateOnly.split("-");
  const date = new Date(
    Date.UTC(Number(yearText), Number(monthText) - 1, Number(dayText)),
  );
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function buildContent(fields: {
  clientId: string;
  name: string;
  description: string | null;
  contractId: string | null;
  organizationId: string | null;
  contactPersonId: string | null;
  authorEmployeeId: string | null;
  responsibleEmployeeId: string | null;
  finControllerEmployeeId: string | null;
  initiatorClientEmployeeId: string | null;
  executorEmployeeIds: readonly string[];
  systemIds: readonly string[];
  isInternal: boolean;
  financialApproved: boolean;
  financialApprovalAt: UtcTimestamp | null;
  agreedHours: Decimal;
  prepaidHours: Decimal;
  budgetControlEnabled: boolean;
  requiredDate: string;
  initialRequiredDate: string | null;
  signingDate: string | null;
  nextContactDate: string | null;
  sourceDocumentId: string | null;
  sourceCode: string | null;
  sourceUuid: string | null;
  comment: string | null;
}): ProjectContent {
  return Object.freeze({
    clientId: fields.clientId,
    name: fields.name,
    description: fields.description,
    budget: Object.freeze({
      agreedHours: fields.agreedHours,
      prepaidHours: fields.prepaidHours,
      controlEnabled: fields.budgetControlEnabled,
    }),
    financialApproval: Object.freeze({
      approved: fields.financialApproved,
      approvedAt: fields.financialApprovalAt,
      finControllerEmployeeId: fields.finControllerEmployeeId,
    }),
    contractId: fields.contractId,
    organizationId: fields.organizationId,
    contactPersonId: fields.contactPersonId,
    authorEmployeeId: fields.authorEmployeeId,
    responsibleEmployeeId: fields.responsibleEmployeeId,
    initiatorClientEmployeeId: fields.initiatorClientEmployeeId,
    executorEmployeeIds: fields.executorEmployeeIds,
    systemIds: fields.systemIds,
    isInternal: fields.isInternal,
    requiredDate: fields.requiredDate,
    initialRequiredDate: fields.initialRequiredDate,
    signingDate: fields.signingDate,
    nextContactDate: fields.nextContactDate,
    sourceDocumentId: fields.sourceDocumentId,
    sourceCode: fields.sourceCode,
    sourceUuid: fields.sourceUuid,
    comment: fields.comment,
  });
}

function contentOf(project: Project): ProjectContent {
  return buildContent({
    clientId: project.clientId,
    name: project.name,
    description: project.description,
    contractId: project.contractId,
    organizationId: project.organizationId,
    contactPersonId: project.contactPersonId,
    authorEmployeeId: project.authorEmployeeId,
    responsibleEmployeeId: project.responsibleEmployeeId,
    finControllerEmployeeId: project.financialApproval.finControllerEmployeeId,
    initiatorClientEmployeeId: project.initiatorClientEmployeeId,
    executorEmployeeIds: project.executorEmployeeIds,
    systemIds: project.systemIds,
    isInternal: project.isInternal,
    financialApproved: project.financialApproval.approved,
    financialApprovalAt: project.financialApproval.approvedAt,
    agreedHours: project.budget.agreedHours,
    prepaidHours: project.budget.prepaidHours,
    budgetControlEnabled: project.budget.controlEnabled,
    requiredDate: project.requiredDate,
    initialRequiredDate: project.initialRequiredDate,
    signingDate: project.signingDate,
    nextContactDate: project.nextContactDate,
    sourceDocumentId: project.sourceDocumentId,
    sourceCode: project.sourceCode,
    sourceUuid: project.sourceUuid,
    comment: project.comment,
  });
}

function normalizeCreate(
  record: Record<string, unknown>,
  clock: Clock,
): NormalizedCreate {
  const now = currentTimestamp(clock);
  const today = utcDate(now);
  const status =
    record["status"] === undefined
      ? PROJECT_STATUS_NEW
      : requireProjectStatus(record["status"], "status");
  const posted =
    record["posted"] === undefined
      ? false
      : requireBoolean(record["posted"], "posted");
  if (posted && status !== PROJECT_STATUS_CLOSED) {
    failInvalid("status", 'must be "Закрыт" when posted is true.');
  }
  if (!posted && status === PROJECT_STATUS_CLOSED) {
    failInvalid("posted", 'must be true when status is "Закрыт".');
  }
  const approved =
    record["approvedByFinControl"] === undefined
      ? false
      : requireBoolean(record["approvedByFinControl"], "approvedByFinControl");
  const suppliedApprovalAt = nullableTimestamp(
    record["financialApprovalAt"],
    "financialApprovalAt",
  );
  if (!approved && suppliedApprovalAt !== null) {
    failInvalid(
      "financialApprovalAt",
      "must be null when the project is not financially approved.",
    );
  }
  const description =
    record["description"] === undefined
      ? null
      : requireDescription(record["description"]);
  const content = buildContent({
    clientId: requireId(record["clientId"], "clientId"),
    name: requireName(record["name"]),
    description,
    contractId: nullableId(record["contractId"], "contractId"),
    organizationId: nullableId(record["organizationId"], "organizationId"),
    contactPersonId: nullableId(record["contactPersonId"], "contactPersonId"),
    authorEmployeeId: nullableId(record["authorEmployeeId"], "authorEmployeeId"),
    responsibleEmployeeId: nullableId(
      record["responsibleEmployeeId"],
      "responsibleEmployeeId",
    ),
    finControllerEmployeeId: nullableId(
      record["finControllerEmployeeId"],
      "finControllerEmployeeId",
    ),
    initiatorClientEmployeeId: nullableId(
      record["initiatorClientEmployeeId"],
      "initiatorClientEmployeeId",
    ),
    executorEmployeeIds:
      record["executorEmployeeIds"] === undefined
        ? Object.freeze([])
        : requireIdList(record["executorEmployeeIds"], "executorEmployeeIds"),
    systemIds:
      record["systemIds"] === undefined
        ? Object.freeze([])
        : requireSystemIdList(record["systemIds"]),
    isInternal:
      record["isInternal"] === undefined
        ? false
        : requireBoolean(record["isInternal"], "isInternal"),
    financialApproved: approved,
    financialApprovalAt:
      suppliedApprovalAt !== null ? suppliedApprovalAt : approved ? now : null,
    agreedHours:
      record["agreedHours"] === undefined
        ? requireHours("0", "agreedHours")
        : requireHours(record["agreedHours"], "agreedHours"),
    prepaidHours:
      record["prepaidHours"] === undefined
        ? requireHours("0", "prepaidHours")
        : requireHours(record["prepaidHours"], "prepaidHours"),
    budgetControlEnabled:
      record["budgetControlEnabled"] === undefined
        ? true
        : requireBoolean(record["budgetControlEnabled"], "budgetControlEnabled"),
    requiredDate: requireDateOnly(record["requiredDate"], "requiredDate"),
    initialRequiredDate: nullableDateOnly(
      record["initialRequiredDate"],
      "initialRequiredDate",
    ),
    signingDate: nullableDateOnly(record["signingDate"], "signingDate"),
    nextContactDate:
      record["nextContactDate"] === undefined
        ? addDays(today, 7)
        : nullableDateOnly(record["nextContactDate"], "nextContactDate"),
    sourceDocumentId: nullableId(record["sourceDocumentId"], "sourceDocumentId"),
    sourceCode:
      record["sourceCode"] === undefined || record["sourceCode"] === null
        ? null
        : requireSourceCode(record["sourceCode"]),
    sourceUuid:
      record["sourceUuid"] === undefined || record["sourceUuid"] === null
        ? null
        : requireSourceUuid(record["sourceUuid"]),
    comment:
      record["comment"] === undefined
        ? null
        : requireComment(record["comment"]),
  });
  const statusDate =
    record["statusDate"] === undefined
      ? today
      : requireDateOnly(record["statusDate"], "statusDate");
  return Object.freeze({ content, status, statusDate, posted });
}

/** Upsert may repeat create-only fields but must never move them. */
function assertCreateOnlyFieldsUnchanged(
  record: Record<string, unknown>,
  existing: Project,
): void {
  if (has(record, "initialRequiredDate")) {
    const value = nullableDateOnly(
      record["initialRequiredDate"],
      "initialRequiredDate",
    );
    if (value !== existing.initialRequiredDate) {
      failInvalid(
        "initialRequiredDate",
        "is read-only after creation (Document.Проект form).",
      );
    }
  }
  if (has(record, "sourceDocumentId")) {
    const value = nullableId(record["sourceDocumentId"], "sourceDocumentId");
    if (value !== existing.sourceDocumentId) {
      failInvalid(
        "sourceDocumentId",
        "is set only when the project is created (ДокументОснование).",
      );
    }
  }
}

function normalizePatch(record: Record<string, unknown>): ProjectPatch {
  const patch: ProjectPatch = {};
  if (has(record, "clientId")) {
    patch.clientId = requireId(record["clientId"], "clientId");
  }
  if (has(record, "name")) {
    patch.name = requireName(record["name"]);
  }
  if (has(record, "description")) {
    patch.description = requireDescription(record["description"]);
  }
  if (has(record, "contractId")) {
    patch.contractId = nullableId(record["contractId"], "contractId");
  }
  if (has(record, "organizationId")) {
    patch.organizationId = nullableId(record["organizationId"], "organizationId");
  }
  if (has(record, "contactPersonId")) {
    patch.contactPersonId = nullableId(record["contactPersonId"], "contactPersonId");
  }
  if (has(record, "authorEmployeeId")) {
    patch.authorEmployeeId = nullableId(
      record["authorEmployeeId"],
      "authorEmployeeId",
    );
  }
  if (has(record, "responsibleEmployeeId")) {
    patch.responsibleEmployeeId = nullableId(
      record["responsibleEmployeeId"],
      "responsibleEmployeeId",
    );
  }
  if (has(record, "finControllerEmployeeId")) {
    patch.finControllerEmployeeId = nullableId(
      record["finControllerEmployeeId"],
      "finControllerEmployeeId",
    );
  }
  if (has(record, "approvedByFinControl")) {
    patch.financialApproved = requireBoolean(
      record["approvedByFinControl"],
      "approvedByFinControl",
    );
  }
  if (has(record, "financialApprovalAt")) {
    patch.financialApprovalAt = nullableTimestamp(
      record["financialApprovalAt"],
      "financialApprovalAt",
    );
  }
  if (
    patch.financialApprovalAt !== undefined &&
    patch.financialApproved === undefined
  ) {
    failInvalid(
      "financialApprovalAt",
      "must be supplied together with approvedByFinControl on a project update.",
    );
  }
  if (
    patch.financialApprovalAt !== undefined &&
    patch.financialApprovalAt !== null &&
    patch.financialApproved !== true
  ) {
    failInvalid(
      "financialApprovalAt",
      "must be null when the project is not financially approved.",
    );
  }
  if (has(record, "initiatorClientEmployeeId")) {
    patch.initiatorClientEmployeeId = nullableId(
      record["initiatorClientEmployeeId"],
      "initiatorClientEmployeeId",
    );
  }
  if (has(record, "executorEmployeeIds")) {
    patch.executorEmployeeIds = requireIdList(
      record["executorEmployeeIds"],
      "executorEmployeeIds",
    );
  }
  if (has(record, "systemIds")) {
    patch.systemIds = requireSystemIdList(record["systemIds"]);
  }
  if (has(record, "isInternal")) {
    patch.isInternal = requireBoolean(record["isInternal"], "isInternal");
  }
  if (has(record, "agreedHours")) {
    patch.agreedHours = requireHours(record["agreedHours"], "agreedHours");
  }
  if (has(record, "prepaidHours")) {
    patch.prepaidHours = requireHours(record["prepaidHours"], "prepaidHours");
  }
  if (has(record, "budgetControlEnabled")) {
    patch.budgetControlEnabled = requireBoolean(
      record["budgetControlEnabled"],
      "budgetControlEnabled",
    );
  }
  if (has(record, "requiredDate")) {
    patch.requiredDate = requireDateOnly(record["requiredDate"], "requiredDate");
  }
  if (has(record, "signingDate")) {
    patch.signingDate = nullableDateOnly(record["signingDate"], "signingDate");
  }
  if (has(record, "nextContactDate")) {
    patch.nextContactDate = nullableDateOnly(
      record["nextContactDate"],
      "nextContactDate",
    );
  }
  if (has(record, "sourceCode")) {
    patch.sourceCode =
      record["sourceCode"] === null || record["sourceCode"] === undefined
        ? null
        : requireSourceCode(record["sourceCode"]);
  }
  if (has(record, "sourceUuid")) {
    patch.sourceUuid =
      record["sourceUuid"] === null || record["sourceUuid"] === undefined
        ? null
        : requireSourceUuid(record["sourceUuid"]);
  }
  if (has(record, "comment")) {
    patch.comment = requireComment(record["comment"]);
  }
  return patch;
}

function mergeContent(
  content: ProjectContent,
  patch: ProjectPatch,
  now: UtcTimestamp,
): ProjectContent {
  const financialApproved =
    patch.financialApproved ?? content.financialApproval.approved;
  const financialApprovalAt =
    patch.financialApprovalAt === undefined
      ? content.financialApproval.approvedAt
      : financialApproved
        ? patch.financialApprovalAt
        : null;
  return reconcileApproval(
    buildContent({
      clientId: patch.clientId ?? content.clientId,
      name: patch.name ?? content.name,
      description:
        patch.description === undefined ? content.description : patch.description,
      contractId:
        patch.contractId === undefined ? content.contractId : patch.contractId,
      organizationId:
        patch.organizationId === undefined
          ? content.organizationId
          : patch.organizationId,
      contactPersonId:
        patch.contactPersonId === undefined
          ? content.contactPersonId
          : patch.contactPersonId,
      authorEmployeeId:
        patch.authorEmployeeId === undefined
          ? content.authorEmployeeId
          : patch.authorEmployeeId,
      responsibleEmployeeId:
        patch.responsibleEmployeeId === undefined
          ? content.responsibleEmployeeId
          : patch.responsibleEmployeeId,
      finControllerEmployeeId:
        patch.finControllerEmployeeId === undefined
          ? content.financialApproval.finControllerEmployeeId
          : patch.finControllerEmployeeId,
      initiatorClientEmployeeId:
        patch.initiatorClientEmployeeId === undefined
          ? content.initiatorClientEmployeeId
          : patch.initiatorClientEmployeeId,
      executorEmployeeIds:
        patch.executorEmployeeIds ?? content.executorEmployeeIds,
      systemIds: patch.systemIds ?? content.systemIds,
      isInternal: patch.isInternal ?? content.isInternal,
      financialApproved,
      financialApprovalAt,
      agreedHours: patch.agreedHours ?? content.budget.agreedHours,
      prepaidHours: patch.prepaidHours ?? content.budget.prepaidHours,
      budgetControlEnabled:
        patch.budgetControlEnabled ?? content.budget.controlEnabled,
      requiredDate: patch.requiredDate ?? content.requiredDate,
      initialRequiredDate:
        patch.initialRequiredDate === undefined
          ? content.initialRequiredDate
          : patch.initialRequiredDate,
      signingDate:
        patch.signingDate === undefined ? content.signingDate : patch.signingDate,
      nextContactDate:
        patch.nextContactDate === undefined
          ? content.nextContactDate
          : patch.nextContactDate,
      sourceDocumentId:
        patch.sourceDocumentId === undefined
          ? content.sourceDocumentId
          : patch.sourceDocumentId,
      sourceCode:
        patch.sourceCode === undefined ? content.sourceCode : patch.sourceCode,
      sourceUuid:
        patch.sourceUuid === undefined ? content.sourceUuid : patch.sourceUuid,
      comment: patch.comment === undefined ? content.comment : patch.comment,
    }),
    now,
  );
}

function reconcileApproval(
  content: ProjectContent,
  now: UtcTimestamp,
): ProjectContent {
  if (!content.financialApproval.approved) {
    if (content.financialApproval.approvedAt === null) {
      return content;
    }
    return Object.freeze({
      ...content,
      financialApproval: Object.freeze({
        ...content.financialApproval,
        approvedAt: null,
      }),
    });
  }
  if (content.financialApproval.approvedAt !== null) {
    return content;
  }
  return Object.freeze({
    ...content,
    financialApproval: Object.freeze({
      ...content.financialApproval,
      approvedAt: now,
    }),
  });
}

function sameContent(left: ProjectContent, right: ProjectContent): boolean {
  return (
    left.clientId === right.clientId &&
    left.name === right.name &&
    left.description === right.description &&
    left.contractId === right.contractId &&
    left.organizationId === right.organizationId &&
    left.contactPersonId === right.contactPersonId &&
    left.authorEmployeeId === right.authorEmployeeId &&
    left.responsibleEmployeeId === right.responsibleEmployeeId &&
    left.financialApproval.approved === right.financialApproval.approved &&
    left.financialApproval.approvedAt === right.financialApproval.approvedAt &&
    left.financialApproval.finControllerEmployeeId ===
      right.financialApproval.finControllerEmployeeId &&
    left.initiatorClientEmployeeId === right.initiatorClientEmployeeId &&
    sameStringSet(left.executorEmployeeIds, right.executorEmployeeIds) &&
    sameStringSet(left.systemIds, right.systemIds) &&
    left.isInternal === right.isInternal &&
    left.budget.controlEnabled === right.budget.controlEnabled &&
    compareDecimal(left.budget.agreedHours, right.budget.agreedHours) === 0 &&
    compareDecimal(left.budget.prepaidHours, right.budget.prepaidHours) === 0 &&
    left.requiredDate === right.requiredDate &&
    left.initialRequiredDate === right.initialRequiredDate &&
    left.signingDate === right.signingDate &&
    left.nextContactDate === right.nextContactDate &&
    left.sourceDocumentId === right.sourceDocumentId &&
    left.sourceCode === right.sourceCode &&
    left.sourceUuid === right.sourceUuid &&
    left.comment === right.comment
  );
}

function sameStringSet(
  left: readonly string[],
  right: readonly string[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  for (const [index, value] of left.entries()) {
    if (right[index] !== value) {
      return false;
    }
  }
  return true;
}

function buildProject(
  metadata: {
    readonly id: string;
    readonly tenantId: string;
    readonly version: bigint;
    readonly status: ProjectStatus;
    readonly statusDate: string;
    readonly posted: boolean;
    readonly now: UtcTimestamp;
  },
  content: ProjectContent,
): Project {
  return Object.freeze({
    id: metadata.id,
    tenantId: metadata.tenantId,
    version: metadata.version,
    status: metadata.status,
    statusDate: metadata.statusDate,
    posted: metadata.posted,
    clientId: content.clientId,
    name: content.name,
    description: content.description,
    budget: content.budget,
    financialApproval: content.financialApproval,
    contractId: content.contractId,
    organizationId: content.organizationId,
    contactPersonId: content.contactPersonId,
    authorEmployeeId: content.authorEmployeeId,
    responsibleEmployeeId: content.responsibleEmployeeId,
    initiatorClientEmployeeId: content.initiatorClientEmployeeId,
    executorEmployeeIds: content.executorEmployeeIds,
    systemIds: content.systemIds,
    isInternal: content.isInternal,
    requiredDate: content.requiredDate,
    initialRequiredDate: content.initialRequiredDate,
    signingDate: content.signingDate,
    nextContactDate: content.nextContactDate,
    sourceDocumentId: content.sourceDocumentId,
    sourceCode: content.sourceCode,
    sourceUuid: content.sourceUuid,
    comment: content.comment,
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    createdAt: metadata.now,
    updatedAt: metadata.now,
  });
}

// ---------------------------------------------------------------------------
// Projections
// ---------------------------------------------------------------------------

function budgetView(budget: ProjectBudget): ProjectBudgetView {
  return Object.freeze({
    agreedHours: formatDecimal(budget.agreedHours),
    prepaidHours: formatDecimal(budget.prepaidHours),
    controlEnabled: budget.controlEnabled,
  });
}

function approvalView(
  approval: ProjectFinancialApproval,
): ProjectFinancialApprovalView {
  return Object.freeze({
    approved: approval.approved,
    approvedAt: approval.approvedAt,
    finControllerEmployeeId: approval.finControllerEmployeeId,
  });
}

// START_CONTRACT: buildProjectView
// INPUTS: A validated actor, a repository-loaded project and the derived team (internal finance viewers only).
// OUTPUTS: Frozen permission-projected view; client actors never receive budget, team or financial fields and
//          every withheld field is named in redactedFields.
// ERRORS: None; authorization happened before projection.
// END_CONTRACT: buildProjectView
// START_BLOCK_PROJECT_VIEW
function buildProjectView(
  actor: ProjectsActor,
  project: Project,
  team: ProjectTeamView | null,
): ProjectView {
  const redacted: string[] = [];
  const internalFields: {
    -readonly [TKey in keyof ProjectView]?: ProjectView[TKey];
  } = {};
  if (actor.kind === "client") {
    redacted.push(
      "budget",
      "financialApproval",
      "team",
      "isInternal",
      "organizationId",
      "authorEmployeeId",
      "responsibleEmployeeId",
      "comment",
      "sourceDocumentId",
      "executorEmployeeIds",
      "systemIds",
    );
  } else {
    internalFields.isInternal = project.isInternal;
    internalFields.organizationId = project.organizationId;
    internalFields.authorEmployeeId = project.authorEmployeeId;
    internalFields.responsibleEmployeeId = project.responsibleEmployeeId;
    internalFields.comment = project.comment;
    internalFields.sourceDocumentId = project.sourceDocumentId;
    internalFields.executorEmployeeIds = Object.freeze([
      ...project.executorEmployeeIds,
    ]);
    internalFields.systemIds = Object.freeze([...project.systemIds]);
    if (canReadFinancialFields(actor)) {
      internalFields.budget = budgetView(project.budget);
      internalFields.financialApproval = approvalView(project.financialApproval);
      internalFields.team = team ?? emptyTeamView(project);
    } else {
      redacted.push("budget", "financialApproval", "team");
    }
  }
  return Object.freeze({
    id: project.id,
    clientId: project.clientId,
    name: project.name,
    description: project.description,
    status: project.status,
    statusDate: project.statusDate,
    posted: project.posted,
    requiredDate: project.requiredDate,
    initialRequiredDate: project.initialRequiredDate,
    signingDate: project.signingDate,
    nextContactDate: project.nextContactDate,
    contractId: project.contractId,
    contactPersonId: project.contactPersonId,
    sourceCode: project.sourceCode,
    sourceUuid: project.sourceUuid,
    version: project.version,
    isDeleted: project.isDeleted,
    deletedAt: project.deletedAt,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    ...internalFields,
    redactedFields: Object.freeze(redacted),
  });
}
// END_BLOCK_PROJECT_VIEW

function emptyTeamView(project: Project): ProjectTeamView {
  return Object.freeze({
    projectId: project.id,
    assignments: Object.freeze([]),
    managerEmployeeId: project.responsibleEmployeeId,
    initiatorClientEmployeeId: project.initiatorClientEmployeeId,
    executorEmployeeIds: Object.freeze([...project.executorEmployeeIds]),
  });
}

async function buildTeamView(
  systems: SystemReferencePort,
  project: Project,
): Promise<ProjectTeamView> {
  const assignments: ProjectTeamAssignmentView[] = [];
  if (project.responsibleEmployeeId !== null) {
    assignments.push(
      Object.freeze({
        role: "manager" as const,
        employeeId: project.responsibleEmployeeId,
        source: "project" as const,
        systemId: null,
      }),
    );
  }
  if (project.initiatorClientEmployeeId !== null) {
    assignments.push(
      Object.freeze({
        role: "initiator" as const,
        employeeId: project.initiatorClientEmployeeId,
        source: "project" as const,
        systemId: null,
      }),
    );
  }
  if (project.systemIds.length > 0) {
    const described = await systems.describe({
      tenantId: project.tenantId,
      systemIds: project.systemIds,
    });
    const sorted = [...described].sort((left, right) =>
      left.systemId < right.systemId ? -1 : left.systemId > right.systemId ? 1 : 0,
    );
    for (const system of sorted) {
      const roles: readonly (readonly [ProjectTeamRole, string | null])[] = [
        ["manager", system.managerEmployeeId],
        ["programmer", system.programmerEmployeeId],
        ["analyst", system.analystEmployeeId],
        ["curator", system.curatorEmployeeId],
        ["initiator", system.initiatorEmployeeId],
      ];
      for (const [role, employeeId] of roles) {
        if (employeeId === null) {
          continue;
        }
        assignments.push(
          Object.freeze({
            role,
            employeeId,
            source: "system" as const,
            systemId: system.systemId,
          }),
        );
      }
    }
  }
  const seen = new Set<string>();
  const deduplicated = assignments.filter((assignment) => {
    const key = `${assignment.role}\u0000${assignment.employeeId}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
  const roleOrder = new Map<ProjectTeamRole, number>(
    PROJECT_TEAM_ROLES.map((role, index) => [role, index]),
  );
  deduplicated.sort((left, right) => {
    const roleDelta =
      (roleOrder.get(left.role) ?? 0) - (roleOrder.get(right.role) ?? 0);
    if (roleDelta !== 0) {
      return roleDelta;
    }
    return left.employeeId < right.employeeId
      ? -1
      : left.employeeId > right.employeeId
        ? 1
        : 0;
  });
  return Object.freeze({
    projectId: project.id,
    assignments: Object.freeze(deduplicated),
    managerEmployeeId: project.responsibleEmployeeId,
    initiatorClientEmployeeId: project.initiatorClientEmployeeId,
    executorEmployeeIds: Object.freeze([...project.executorEmployeeIds]),
  });
}

function snapshotProject(project: Project): ProjectHistorySnapshot {
  return Object.freeze({
    status: project.status,
    statusDate: project.statusDate,
    posted: project.posted,
    name: project.name,
    description: project.description,
    clientId: project.clientId,
    contractId: project.contractId,
    organizationId: project.organizationId,
    contactPersonId: project.contactPersonId,
    authorEmployeeId: project.authorEmployeeId,
    responsibleEmployeeId: project.responsibleEmployeeId,
    finControllerEmployeeId: project.financialApproval.finControllerEmployeeId,
    initiatorClientEmployeeId: project.initiatorClientEmployeeId,
    executorEmployeeIds: Object.freeze([...project.executorEmployeeIds]),
    systemIds: Object.freeze([...project.systemIds]),
    isInternal: project.isInternal,
    financialApproved: project.financialApproval.approved,
    financialApprovalAt: project.financialApproval.approvedAt,
    agreedHours: formatDecimal(project.budget.agreedHours),
    prepaidHours: formatDecimal(project.budget.prepaidHours),
    budgetControlEnabled: project.budget.controlEnabled,
    requiredDate: project.requiredDate,
    initialRequiredDate: project.initialRequiredDate,
    signingDate: project.signingDate,
    nextContactDate: project.nextContactDate,
    sourceDocumentId: project.sourceDocumentId,
    sourceCode: project.sourceCode,
    sourceUuid: project.sourceUuid,
    comment: project.comment,
  });
}

// ---------------------------------------------------------------------------
// Small runtime helpers
// ---------------------------------------------------------------------------

interface ProjectRuntime {
  readonly transactions: ProjectsTransactionManager;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly idGenerator: IdGenerator;
  readonly counterparties: CounterpartyReferencePort;
  readonly employees: EmployeeReferencePort;
  readonly clientEmployees: ClientEmployeeReferencePort;
  readonly contracts: ContractReferencePort;
  readonly organizations: OrganizationReferencePort;
  readonly systems: SystemReferencePort;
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

function nextId(runtime: ProjectRuntime): string {
  return requireId(runtime.idGenerator(), "id");
}

async function runInTransaction<TResult>(
  runtime: ProjectRuntime,
  operation: (transaction: ProjectsTransaction) => Promise<TResult>,
): Promise<TResult> {
  try {
    return await runtime.transactions.run(operation);
  } catch (error) {
    if (error instanceof ProjectManagementError) {
      throw error;
    }
    throw new ProjectManagementError(
      "PROJECTMANAGEMENT_TRANSACTION_FAILED",
      "The project transaction failed.",
      { cause: error },
    );
  }
}

async function requireProject(
  transaction: ProjectsTransaction,
  projectId: string,
): Promise<Project> {
  const project = await transaction.projects.findById(projectId);
  if (project === null) {
    failNotFound("project");
  }
  return project;
}

async function assertReferences(
  runtime: ProjectRuntime,
  tenantId: string,
  content: ProjectContent,
): Promise<void> {
  if (
    !(await runtime.counterparties.exists({
      tenantId,
      counterpartyId: content.clientId,
    }))
  ) {
    failUnknownReference("clientId", "counterparty");
  }
  if (content.contractId !== null) {
    if (
      !(await runtime.contracts.exists({
        tenantId,
        contractId: content.contractId,
      }))
    ) {
      failUnknownReference("contractId", "contract");
    }
  }
  if (content.organizationId !== null) {
    if (
      !(await runtime.organizations.exists({
        tenantId,
        organizationId: content.organizationId,
      }))
    ) {
      failUnknownReference("organizationId", "organization");
    }
  }
  if (content.initiatorClientEmployeeId !== null) {
    if (
      !(await runtime.clientEmployees.exists({
        tenantId,
        clientEmployeeId: content.initiatorClientEmployeeId,
      }))
    ) {
      failUnknownReference("initiatorClientEmployeeId", "client employee");
    }
  }
  if (content.financialApproval.finControllerEmployeeId !== null) {
    if (
      !(await runtime.employees.exists({
        tenantId,
        employeeId: content.financialApproval.finControllerEmployeeId,
      }))
    ) {
      failUnknownReference("finControllerEmployeeId", "employee");
    }
  }
  const employees = new Set<string>();
  if (content.responsibleEmployeeId !== null) {
    employees.add(content.responsibleEmployeeId);
  }
  if (content.authorEmployeeId !== null) {
    employees.add(content.authorEmployeeId);
  }
  for (const employeeId of content.executorEmployeeIds) {
    employees.add(employeeId);
  }
  for (const employeeId of employees) {
    if (!(await runtime.employees.exists({ tenantId, employeeId }))) {
      failUnknownReference("employeeId", "employee");
    }
  }
  for (const systemId of content.systemIds) {
    if (!(await runtime.systems.exists({ tenantId, systemId }))) {
      failUnknownReference("systemIds", "system");
    }
  }
}

/**
 * Creation-time field authority derived from the same form: only full rights may
 * create an approved project, an internal project, or set the fin-controller,
 * contract link or an explicit source number.
 */
function assertCreateFieldAuthority(
  actor: ProjectsActor,
  content: ProjectContent,
): void {
  if (isFullRights(actor)) {
    return;
  }
  if (content.financialApproval.approved) {
    failPolicy(
      "Creating a financially approved project requires the full-rights administrator role.",
      "financialApproval",
      "administrator",
    );
  }
  if (content.financialApproval.finControllerEmployeeId !== null) {
    failPolicy(
      "Setting the fin-controller requires the full-rights administrator role.",
      "finControllerEmployeeId",
      "administrator",
    );
  }
  if (content.isInternal) {
    failPolicy(
      "Creating an internal project requires the full-rights administrator role.",
      "isInternal",
      "administrator",
    );
  }
  if (content.contractId !== null) {
    failPolicy(
      "Linking a contract requires the full-rights administrator role.",
      "contractId",
      "administrator",
    );
  }
  if (content.sourceCode !== null) {
    failPolicy(
      "Setting an explicit source number requires the full-rights administrator role.",
      "sourceCode",
      "administrator",
    );
  }
}

/**
 * Document.Проект form: the contract is editable only when the project is
 * financially approved, so linking or changing it on an unapproved project is
 * refused (the stored value itself is never invented or cleared here).
 */
function assertContractPolicy(
  before: ProjectContent | null,
  after: ProjectContent,
): void {
  if (after.contractId === null) {
    return;
  }
  if (before !== null && before.contractId === after.contractId) {
    return;
  }
  if (!after.financialApproval.approved) {
    failPolicy(
      "Linking a contract requires financial approval.",
      "contractId",
      "financial-approval",
    );
  }
}

/**
 * Rejects a source-key upsert that tries to move the lifecycle state directly;
 * posting/status changes must go through changeStatus/closeProject/reopenProject.
 */
function assertLifecycleFieldsUnchanged(
  record: Record<string, unknown>,
  existing: Project,
): void {
  if (has(record, "status")) {
    const status = requireProjectStatus(record["status"], "status");
    if (status !== existing.status) {
      failInvalid(
        "status",
        "must be changed through changeStatus/closeProject/reopenProject, not an upsert.",
      );
    }
  }
  if (has(record, "posted")) {
    const posted = requireBoolean(record["posted"], "posted");
    if (posted !== existing.posted) {
      failInvalid(
        "posted",
        "must be changed through closeProject/reopenProject, not an upsert.",
      );
    }
  }
  if (has(record, "statusDate")) {
    const statusDate = requireDateOnly(record["statusDate"], "statusDate");
    if (statusDate !== existing.statusDate) {
      failInvalid(
        "statusDate",
        "must be changed through changeStatus/closeProject, not an upsert.",
      );
    }
  }
}

// ---------------------------------------------------------------------------
// History service (Register.ПроектИстория)
// ---------------------------------------------------------------------------

export interface ProjectHistoryReader {
  readonly list: (
    actor: ProjectsActor,
    projectId: string,
  ) => Promise<readonly ProjectHistoryEntry[]>;
}

export interface ProjectHistoryService extends ProjectHistoryReader {
  readonly append: (
    request: ProjectHistoryAppendRequest,
  ) => Promise<ProjectHistoryEntry>;
}

// START_CONTRACT: createProjectHistoryService
// INPUTS: The injected runtime (clock, logger, id generator) and the transaction manager.
// OUTPUTS: Append-only revision history used inside write transactions plus an authorized reader.
// ERRORS: PROJECTMANAGEMENT_NOT_FOUND for unknown projects and the usual typed authorization errors on read.
// END_CONTRACT: createProjectHistoryService
function createProjectHistoryService(
  runtime: ProjectRuntime,
): ProjectHistoryService {
  const append = async (
    request: ProjectHistoryAppendRequest,
  ): Promise<ProjectHistoryEntry> => {
    const existing = await request.transaction.history.listByProject(
      request.project.tenantId,
      request.project.id,
    );
    const entry = Object.freeze({
      id: nextId(runtime),
      tenantId: request.project.tenantId,
      projectId: request.project.id,
      revision: existing.length + 1,
      version: request.project.version,
      operation: request.operation,
      beforeStatus: request.beforeStatus,
      afterStatus: request.project.status,
      actorId: request.actorId,
      occurredAt: request.occurredAt,
      snapshot: snapshotProject(request.project),
    });
    // START_BLOCK_APPEND_SNAPSHOT
    logSafely(
      runtime.logger,
      "info",
      `${PROJECTS_LOG_MARKERS.appendSnapshot} Project history snapshot appended.`,
    );
    await request.transaction.history.append(entry);
    // END_BLOCK_APPEND_SNAPSHOT
    return entry;
  };

  // START_CONTRACT: ProjectHistoryService.list
  // INPUTS: An internal actor that may read the project (the history register is internal-only).
  // OUTPUTS: Revision-ordered immutable snapshots; append stays inside the write transaction.
  // ERRORS: POLICY_VIOLATION for client actors, NOT_FOUND and the project-read authorization errors.
  // END_CONTRACT: ProjectHistoryService.list
  const list = async (
    actor: ProjectsActor,
    projectId: string,
  ): Promise<readonly ProjectHistoryEntry[]> => {
    const exactActor = requireActor(actor);
    if (exactActor.kind === "client") {
      failPolicy(
        "Client actors may not read the project history.",
        "permission",
        "history-internal",
      );
    }
    const exactProjectId = requireId(projectId, "projectId");
    return runInTransaction(runtime, async (transaction) => {
      const project = await requireProject(transaction, exactProjectId);
      assertCanReadProject(exactActor, project);
      const entries = await transaction.history.listByProject(
        project.tenantId,
        project.id,
      );
      logSafely(
        runtime.logger,
        "info",
        `${PROJECTS_LOG_MARKERS.readHistory} Project history read.`,
      );
      return Object.freeze(
        [...entries].sort((left, right) => left.revision - right.revision),
      );
    });
  };

  return Object.freeze({ append, list });
}

// ---------------------------------------------------------------------------
// Lifecycle policy
// ---------------------------------------------------------------------------

// START_CONTRACT: createProjectTransitionPolicy
// INPUTS: An optional safe logger.
// OUTPUTS: A pure policy exposing evaluate() and assert(). Закрыт is posting-only, a posted project is
//          write-locked, and unposting always returns the project to "ВРаботе".
// ERRORS: PROJECTMANAGEMENT_INVALID_INPUT for malformed requests; assert() throws
//         PROJECTMANAGEMENT_POLICY_VIOLATION for denied transitions.
// END_CONTRACT: createProjectTransitionPolicy
// START_BLOCK_VALIDATE_TRANSITION
export function createProjectTransitionPolicy(
  logger?: DatabaseLogger,
): ProjectTransitionPolicy {
  const safeLogger =
    logger === undefined
      ? Object.freeze({ info: () => undefined })
      : resolveLogger(logger);
  const evaluate = (
    request: ProjectTransitionRequest,
  ): ProjectTransitionDecision => {
    const record = requirementRecord(request, "request");
    const current = requirementRecord(record["current"], "current");
    const status = requireProjectStatus(current["status"], "current.status");
    const posted = requireBoolean(current["posted"], "current.posted");
    const isDeleted =
      current["isDeleted"] === undefined
        ? false
        : requireBoolean(current["isDeleted"], "current.isDeleted");
    const operation = record["operation"];
    if (
      operation !== "status" &&
      operation !== "close" &&
      operation !== "reopen"
    ) {
      failInvalid("operation", "must be status, close or reopen.");
    }
    const targetStatus =
      record["targetStatus"] === undefined
        ? undefined
        : requireProjectStatus(record["targetStatus"], "targetStatus");
    if (operation === "status" && targetStatus === undefined) {
      failInvalid("targetStatus", "is required for a status transition.");
    }
    if (operation !== "status" && targetStatus !== undefined) {
      failInvalid(
        "targetStatus",
        "must be omitted for close and reopen operations.",
      );
    }
    logSafely(
      safeLogger,
      "info",
      `${PROJECTS_LOG_MARKERS.validateTransition} Project transition evaluated.`,
    );
    if (isDeleted) {
      return Object.freeze({
        allowed: false,
        code: "PROJECT_DELETED",
        targetStatus: status,
        posted,
        statusDateChanges: false,
        reason: "A soft-deleted project cannot change status.",
      });
    }
    if (operation === "status") {
      const target = targetStatus as ProjectStatus;
      if (target === PROJECT_STATUS_CLOSED) {
        return Object.freeze({
          allowed: false,
          code: "CLOSED_REQUIRES_POSTING",
          targetStatus: status,
          posted,
          statusDateChanges: false,
          reason: "Закрыт is entered only by posting the project.",
        });
      }
      if (posted) {
        return Object.freeze({
          allowed: false,
          code: "POSTED_PROJECT_LOCKED",
          targetStatus: status,
          posted,
          statusDateChanges: false,
          reason: "A posted project is closed and read-only; reopen it first.",
        });
      }
      if (target === status) {
        return Object.freeze({
          allowed: true,
          code: "STATUS_UNCHANGED",
          targetStatus: status,
          posted,
          statusDateChanges: false,
          reason: null,
        });
      }
      return Object.freeze({
        allowed: true,
        code: "STATUS_CHANGE",
        targetStatus: target,
        posted,
        statusDateChanges: true,
        reason: null,
      });
    }
    if (operation === "close") {
      if (posted) {
        return Object.freeze({
          allowed: true,
          code: "REPOST",
          targetStatus: PROJECT_STATUS_CLOSED,
          posted: true,
          statusDateChanges: true,
          reason: null,
        });
      }
      return Object.freeze({
        allowed: true,
        code: "POST",
        targetStatus: PROJECT_STATUS_CLOSED,
        posted: true,
        statusDateChanges: true,
        reason: null,
      });
    }
    if (!posted) {
      return Object.freeze({
        allowed: false,
        code: "REOPEN_REQUIRES_CLOSED",
        targetStatus: status,
        posted,
        statusDateChanges: false,
        reason: "Only a posted (closed) project can be reopened.",
      });
    }
    return Object.freeze({
      allowed: true,
      code: "REOPEN",
      targetStatus: PROJECT_STATUS_IN_WORK,
      posted: false,
      statusDateChanges: false,
      reason: null,
    });
  };

  const assert = (
    request: ProjectTransitionRequest,
  ): ProjectTransitionDecision => {
    const decision = evaluate(request);
    if (!decision.allowed) {
      failPolicy(
        decision.reason ?? "The requested project transition is not allowed.",
        "status",
        decision.code,
      );
    }
    return decision;
  };

  return Object.freeze({ evaluate, assert });
}
// END_BLOCK_VALIDATE_TRANSITION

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
// Project service
// ---------------------------------------------------------------------------

export interface ProjectService {
  readonly createProject: (
    actor: ProjectsActor,
    input: CreateProjectInput,
  ) => Promise<ProjectWriteResult>;
  readonly upsertProject: (
    actor: ProjectsActor,
    input: UpsertProjectInput,
  ) => Promise<ProjectUpsertResult>;
  readonly updateProject: (
    actor: ProjectsActor,
    input: UpdateProjectInput,
  ) => Promise<ProjectWriteResult>;
  readonly getProject: (
    actor: ProjectsActor,
    projectId: string,
  ) => Promise<ProjectView>;
  readonly listProjects: (
    actor: ProjectsActor,
    options?: ListProjectsOptions,
  ) => Promise<readonly ProjectView[]>;
  readonly changeStatus: (
    actor: ProjectsActor,
    input: ChangeProjectStatusInput,
  ) => Promise<ProjectWriteResult>;
  readonly closeProject: (
    actor: ProjectsActor,
    input: CloseProjectInput,
  ) => Promise<ProjectWriteResult>;
  readonly reopenProject: (
    actor: ProjectsActor,
    input: ReopenProjectInput,
  ) => Promise<ProjectWriteResult>;
  readonly approveFinancials: (
    actor: ProjectsActor,
    input: ApproveProjectFinancialsInput,
  ) => Promise<ProjectWriteResult>;
  readonly softDeleteProject: (
    actor: ProjectsActor,
    input: SoftDeleteProjectInput,
  ) => Promise<ProjectWriteResult>;
  readonly checkTaskWorkEligibility: (
    actor: ProjectsActor,
    input: TaskWorkEligibilityInput,
  ) => Promise<TaskWorkEligibility>;
}

async function viewFor(
  runtime: ProjectRuntime,
  actor: ProjectsActor,
  project: Project,
): Promise<ProjectView> {
  const team =
    actor.kind === "internal" && canReadFinancialFields(actor)
      ? await buildTeamView(runtime.systems, project)
      : null;
  return buildProjectView(actor, project, team);
}

function createProjectService(runtime: ProjectRuntime): ProjectService {
  const transitionPolicy = createProjectTransitionPolicy(runtime.logger);
  const history = createProjectHistoryService(runtime);

  // START_CONTRACT: ProjectService.createProject
  // INPUTS: An internal actor holding canonical project:create and a validated create command.
  // OUTPUTS: The committed project view plus its first immutable history snapshot.
  // ERRORS: INVALID_INPUT, POLICY_VIOLATION, UNKNOWN_REFERENCE, DUPLICATE_SOURCE, TRANSACTION_FAILED.
  // END_CONTRACT: ProjectService.createProject
  const createProject = async (
    actor: ProjectsActor,
    input: CreateProjectInput,
  ): Promise<ProjectWriteResult> => {
    const exactActor = requireActor(actor);
    assertCanCreateProject(exactActor);
    const record = requirementRecord(input, "input");
    const normalized = normalizeCreate(record, runtime.clock);
    assertCreateFieldAuthority(exactActor, normalized.content);
    logSafely(
      runtime.logger,
      "info",
      `${PROJECTS_LOG_MARKERS.validateProject} Project input validated.`,
    );
    return runInTransaction(runtime, async (transaction) => {
      const tenantId = exactActor.employerId;
      assertContractPolicy(null, normalized.content);
      await assertReferences(runtime, tenantId, normalized.content);
      if (normalized.content.sourceCode !== null) {
        const duplicate = await transaction.projects.findBySourceCode(
          tenantId,
          normalized.content.sourceCode,
        );
        if (duplicate !== null) {
          failDuplicateSource();
        }
      }
      const now = currentTimestamp(runtime.clock);
      const project = buildProject(
        {
          id: nextId(runtime),
          tenantId,
          version: 1n,
          status: normalized.status,
          statusDate: normalized.statusDate,
          posted: normalized.posted,
          now,
        },
        normalized.content,
      );
      await transaction.projects.insert(project);
      const entry = await history.append({
        transaction,
        project,
        operation: "create",
        actorId: exactActor.id,
        occurredAt: now,
        beforeStatus: null,
      });
      logSafely(
        runtime.logger,
        "info",
        `${PROJECTS_LOG_MARKERS.createProject} Project created.`,
      );
      return Object.freeze({
        project: await viewFor(runtime, exactActor, project),
        history: entry,
      });
    });
  };

  // START_CONTRACT: ProjectService.upsertProject
  // INPUTS: An internal actor holding project:create and a create-shaped command with a source key.
  // OUTPUTS: created/changed flags, the committed project and the appended snapshot (null when idempotent).
  // ERRORS: INVALID_INPUT for a missing source key or a lifecycle move, plus the create/update errors below.
  // END_CONTRACT: ProjectService.upsertProject
  const upsertProject = async (
    actor: ProjectsActor,
    input: UpsertProjectInput,
  ): Promise<ProjectUpsertResult> => {
    const exactActor = requireActor(actor);
    assertCanCreateProject(exactActor);
    const record = requirementRecord(input, "input");
    if (!has(record, "sourceCode")) {
      failInvalid("sourceCode", "is required for an idempotent upsert.");
    }
    const sourceCode = requireSourceCode(record["sourceCode"]);
    logSafely(
      runtime.logger,
      "info",
      `${PROJECTS_LOG_MARKERS.validateProject} Project input validated.`,
    );
    return runInTransaction(runtime, async (transaction) => {
      const tenantId = exactActor.employerId;
      const existing = await transaction.projects.findBySourceCode(
        tenantId,
        sourceCode,
      );
      if (existing === null) {
        const normalized = normalizeCreate(record, runtime.clock);
        assertCreateFieldAuthority(exactActor, normalized.content);
        assertContractPolicy(null, normalized.content);
        await assertReferences(runtime, tenantId, normalized.content);
        const now = currentTimestamp(runtime.clock);
        const project = buildProject(
          {
            id: nextId(runtime),
            tenantId,
            version: 1n,
            status: normalized.status,
            statusDate: normalized.statusDate,
            posted: normalized.posted,
            now,
          },
          normalized.content,
        );
        await transaction.projects.insert(project);
        const entry = await history.append({
          transaction,
          project,
          operation: "create",
          actorId: exactActor.id,
          occurredAt: now,
          beforeStatus: null,
        });
        logSafely(
          runtime.logger,
          "info",
          `${PROJECTS_LOG_MARKERS.upsertProject} Project created.`,
        );
        return Object.freeze({
          project: await viewFor(runtime, exactActor, project),
          created: true,
          changed: true,
          history: entry,
        });
      }
      if (existing.isDeleted) {
        failPolicy(
          "A soft-deleted project cannot be modified.",
          "projectId",
          "project-deleted",
        );
      }
      assertLifecycleFieldsUnchanged(record, existing);
      assertCreateOnlyFieldsUnchanged(record, existing);
      const now = currentTimestamp(runtime.clock);
      const patch = normalizePatch(record);
      assertFieldAuthority(exactActor, existing, patch);
      const merged = mergeContent(contentOf(existing), patch, now);
      assertContractPolicy(contentOf(existing), merged);
      await assertReferences(runtime, existing.tenantId, merged);
      if (sameContent(contentOf(existing), merged)) {
        logSafely(
          runtime.logger,
          "info",
          `${PROJECTS_LOG_MARKERS.upsertProject} Project unchanged.`,
        );
        return Object.freeze({
          project: await viewFor(runtime, exactActor, existing),
          created: false,
          changed: false,
          history: null,
        });
      }
      assertCanWriteProject(exactActor, existing);
      const project = Object.freeze({
        ...existing,
        ...merged,
        version: existing.version + 1n,
        updatedAt: now,
      });
      await transaction.projects.save(project, existing.version);
      const entry = await history.append({
        transaction,
        project,
        operation: "update",
        actorId: exactActor.id,
        occurredAt: now,
        beforeStatus: existing.status,
      });
      logSafely(
        runtime.logger,
        "info",
        `${PROJECTS_LOG_MARKERS.upsertProject} Project updated.`,
      );
      return Object.freeze({
        project: await viewFor(runtime, exactActor, project),
        created: false,
        changed: true,
        history: entry,
      });
    });
  };

  // START_CONTRACT: ProjectService.updateProject
  // INPUTS: An authorized internal actor, the project id, expectedVersion and a patch of dump fields.
  // OUTPUTS: The committed project view and its appended snapshot; a no-op patch returns history=null.
  // ERRORS: INVALID_INPUT, POLICY_VIOLATION (posted/deleted/field authority), VERSION_CONFLICT, UNKNOWN_REFERENCE.
  // END_CONTRACT: ProjectService.updateProject
  const updateProject = async (
    actor: ProjectsActor,
    input: UpdateProjectInput,
  ): Promise<ProjectWriteResult> => {
    const exactActor = requireActor(actor);
    const record = requirementRecord(input, "input");
    const projectId = requireId(record["projectId"], "projectId");
    const expectedVersion = requireExpectedVersion(record["expectedVersion"]);
    if (
      has(record, "status") ||
      has(record, "posted") ||
      has(record, "statusDate")
    ) {
      failInvalid(
        "status",
        "must be changed through changeStatus/closeProject/reopenProject.",
      );
    }
    if (has(record, "initialRequiredDate")) {
      failInvalid(
        "initialRequiredDate",
        "is read-only after creation (Document.Проект form).",
      );
    }
    if (has(record, "sourceDocumentId")) {
      failInvalid(
        "sourceDocumentId",
        "is set only when the project is created (ДокументОснование).",
      );
    }
    logSafely(
      runtime.logger,
      "info",
      `${PROJECTS_LOG_MARKERS.validateProject} Project input validated.`,
    );
    return runInTransaction(runtime, async (transaction) => {
      const existing = await requireProject(transaction, projectId);
      assertCanWriteProject(exactActor, existing);
      const now = currentTimestamp(runtime.clock);
      const patch = normalizePatch(record);
      assertFieldAuthority(exactActor, existing, patch);
      const merged = mergeContent(contentOf(existing), patch, now);
      assertContractPolicy(contentOf(existing), merged);
      await assertReferences(runtime, existing.tenantId, merged);
      if (existing.version !== expectedVersion) {
        failVersionConflict("project", expectedVersion, existing.version);
      }
      if (sameContent(contentOf(existing), merged)) {
        return Object.freeze({
          project: await viewFor(runtime, exactActor, existing),
          history: null,
        });
      }
      const project = Object.freeze({
        ...existing,
        ...merged,
        version: existing.version + 1n,
        updatedAt: now,
      });
      await transaction.projects.save(project, expectedVersion);
      const entry = await history.append({
        transaction,
        project,
        operation: "update",
        actorId: exactActor.id,
        occurredAt: now,
        beforeStatus: existing.status,
      });
      logSafely(
        runtime.logger,
        "info",
        `${PROJECTS_LOG_MARKERS.updateProject} Project updated.`,
      );
      return Object.freeze({
        project: await viewFor(runtime, exactActor, project),
        history: entry,
      });
    });
  };

  // START_CONTRACT: ProjectService.getProject
  // INPUTS: An authenticated actor and a project id.
  // OUTPUTS: The permission-projected view; clients receive the redacted counterparty-scoped projection.
  // ERRORS: NOT_FOUND for unknown, cross-tenant, foreign-counterparty and client-hidden projects; POLICY_VIOLATION.
  // END_CONTRACT: ProjectService.getProject
  const getProject = async (
    actor: ProjectsActor,
    projectId: string,
  ): Promise<ProjectView> => {
    const exactActor = requireActor(actor);
    const exactProjectId = requireId(projectId, "projectId");
    return runInTransaction(runtime, async (transaction) => {
      const project = await requireProject(transaction, exactProjectId);
      assertCanReadProject(exactActor, project);
      logSafely(
        runtime.logger,
        "info",
        `${PROJECTS_LOG_MARKERS.projectView} Project projected.`,
      );
      return viewFor(runtime, exactActor, project);
    });
  };

  // START_CONTRACT: ProjectService.listProjects
  // INPUTS: An authenticated actor and an optional includeDeleted flag.
  // OUTPUTS: Deterministically ordered, permission-projected views (clients: only their own visible projects).
  // ERRORS: POLICY_VIOLATION for an actor without any project read authority.
  // END_CONTRACT: ProjectService.listProjects
  const listProjects = async (
    actor: ProjectsActor,
    options: ListProjectsOptions = {},
  ): Promise<readonly ProjectView[]> => {
    const exactActor = requireActor(actor);
    const includeDeleted = options.includeDeleted === true;
    return runInTransaction(runtime, async (transaction) => {
      const records =
        exactActor.kind === "client"
          ? await transaction.projects.listByClient(exactActor.employerId)
          : await transaction.projects.listByTenant(exactActor.employerId);
      const visible = records.filter((project) => {
        if (exactActor.kind === "client") {
          return (
            project.clientId === exactActor.employerId && !project.isInternal
          );
        }
        if (project.tenantId !== exactActor.employerId) {
          return false;
        }
        return (
          actorHasPermission(exactActor, "project:read") ||
          actorHasPermission(exactActor, "project:update") ||
          actorHasProjectScope(exactActor, project.id)
        );
      });
      const filtered = includeDeleted
        ? visible
        : visible.filter((project) => !project.isDeleted);
      filtered.sort((left, right) =>
        left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
      );
      const views: ProjectView[] = [];
      for (const project of filtered) {
        views.push(await viewFor(runtime, exactActor, project));
      }
      logSafely(
        runtime.logger,
        "info",
        `${PROJECTS_LOG_MARKERS.projectView} Projects projected.`,
      );
      return Object.freeze(views);
    });
  };

  const applyLifecycle = async (
    exactActor: ProjectsActor,
    input: {
      readonly projectId: string;
      readonly expectedVersion: bigint;
    },
    operation: ProjectTransitionOperation,
    targetStatus: ProjectStatus | undefined,
    requestedStatusDate: string | undefined,
    marker: string,
    operationCode: ProjectWriteOperation,
  ): Promise<ProjectWriteResult> => {
    return runInTransaction(runtime, async (transaction) => {
      const existing = await requireProject(transaction, input.projectId);
      assertCanTransitionProject(exactActor, existing);
      const decision = transitionPolicy.assert({
        current: {
          status: existing.status,
          posted: existing.posted,
          isDeleted: existing.isDeleted,
        },
        operation,
        ...(targetStatus === undefined ? {} : { targetStatus }),
      });
      if (existing.version !== input.expectedVersion) {
        failVersionConflict("project", input.expectedVersion, existing.version);
      }
      const now = currentTimestamp(runtime.clock);
      const statusChanged = decision.targetStatus !== existing.status;
      const statusDate = decision.statusDateChanges
        ? requestedStatusDate ?? utcDate(now)
        : requestedStatusDate ?? existing.statusDate;
      if (!statusChanged && statusDate === existing.statusDate) {
        logSafely(
          runtime.logger,
          "info",
          `${marker} Project transition was already applied.`,
        );
        return Object.freeze({
          project: await viewFor(runtime, exactActor, existing),
          history: null,
        });
      }
      const project = Object.freeze({
        ...existing,
        status: decision.targetStatus,
        posted: decision.posted,
        statusDate,
        version: existing.version + 1n,
        updatedAt: now,
      });
      await transaction.projects.save(project, input.expectedVersion);
      const entry = await history.append({
        transaction,
        project,
        operation: operationCode,
        actorId: exactActor.id,
        occurredAt: now,
        beforeStatus: existing.status,
      });
      logSafely(
        runtime.logger,
        "info",
        `${marker} Project transition applied.`,
      );
      return Object.freeze({
        project: await viewFor(runtime, exactActor, project),
        history: entry,
      });
    });
  };

  // START_CONTRACT: ProjectService.changeStatus
  // INPUTS: An authorized internal actor, expectedVersion, one of the seven canonical statuses and an optional status date.
  // OUTPUTS: The transitioned project and its snapshot; an unchanged status/date returns history=null.
  // ERRORS: INVALID_INPUT, POLICY_VIOLATION (CLOSED_REQUIRES_POSTING / POSTED_PROJECT_LOCKED), VERSION_CONFLICT.
  // END_CONTRACT: ProjectService.changeStatus
  const changeStatus = async (
    actor: ProjectsActor,
    input: ChangeProjectStatusInput,
  ): Promise<ProjectWriteResult> => {
    const exactActor = requireActor(actor);
    const record = requirementRecord(input, "input");
    const projectId = requireId(record["projectId"], "projectId");
    const expectedVersion = requireExpectedVersion(record["expectedVersion"]);
    const status = requireProjectStatus(record["status"], "status");
    const requestedStatusDate =
      record["statusDate"] === undefined
        ? undefined
        : requireDateOnly(record["statusDate"], "statusDate");
    logSafely(
      runtime.logger,
      "info",
      `${PROJECTS_LOG_MARKERS.validateProject} Project input validated.`,
    );
    return applyLifecycle(
      exactActor,
      { projectId, expectedVersion },
      "status",
      status,
      requestedStatusDate,
      PROJECTS_LOG_MARKERS.changeStatus,
      "status",
    );
  };

  // START_CONTRACT: ProjectService.closeProject
  // INPUTS: An authorized internal actor, the project id and expectedVersion.
  // OUTPUTS: The project posted as Закрыт with a re-dated status and an appended snapshot; an already closed project is a no-op.
  // ERRORS: INVALID_INPUT, POLICY_VIOLATION, VERSION_CONFLICT.
  // END_CONTRACT: ProjectService.closeProject
  const closeProject = async (
    actor: ProjectsActor,
    input: CloseProjectInput,
  ): Promise<ProjectWriteResult> => {
    const exactActor = requireActor(actor);
    const record = requirementRecord(input, "input");
    const projectId = requireId(record["projectId"], "projectId");
    const expectedVersion = requireExpectedVersion(record["expectedVersion"]);
    return applyLifecycle(
      exactActor,
      { projectId, expectedVersion },
      "close",
      undefined,
      undefined,
      PROJECTS_LOG_MARKERS.closeProject,
      "close",
    );
  };

  // START_CONTRACT: ProjectService.reopenProject
  // INPUTS: An authorized internal actor, the project id and expectedVersion.
  // OUTPUTS: The unposted project returned to ВРаботе with its original status date and an appended snapshot.
  // ERRORS: INVALID_INPUT, POLICY_VIOLATION (REOPEN_REQUIRES_CLOSED), VERSION_CONFLICT.
  // END_CONTRACT: ProjectService.reopenProject
  const reopenProject = async (
    actor: ProjectsActor,
    input: ReopenProjectInput,
  ): Promise<ProjectWriteResult> => {
    const exactActor = requireActor(actor);
    const record = requirementRecord(input, "input");
    const projectId = requireId(record["projectId"], "projectId");
    const expectedVersion = requireExpectedVersion(record["expectedVersion"]);
    return applyLifecycle(
      exactActor,
      { projectId, expectedVersion },
      "reopen",
      undefined,
      undefined,
      PROJECTS_LOG_MARKERS.reopenProject,
      "reopen",
    );
  };

  // START_CONTRACT: ProjectService.approveFinancials
  // INPUTS: A full-rights administrator, expectedVersion, the approval flag and optional fin-controller/instant.
  // OUTPUTS: The project with its financial approval state, derived approval instant and appended snapshot.
  // ERRORS: POLICY_VIOLATION (administrator or posted), INVALID_INPUT, VERSION_CONFLICT, UNKNOWN_REFERENCE.
  // END_CONTRACT: ProjectService.approveFinancials
  const approveFinancials = async (
    actor: ProjectsActor,
    input: ApproveProjectFinancialsInput,
  ): Promise<ProjectWriteResult> => {
    const exactActor = requireActor(actor);
    if (!isFullRights(exactActor)) {
      failPolicy(
        "Financial approval requires the full-rights administrator role.",
        "financialApproval",
        "administrator",
      );
    }
    const record = requirementRecord(input, "input");
    const projectId = requireId(record["projectId"], "projectId");
    const expectedVersion = requireExpectedVersion(record["expectedVersion"]);
    const approved = requireBoolean(record["approved"], "approved");
    const finControllerEmployeeId = has(record, "finControllerEmployeeId")
      ? nullableId(record["finControllerEmployeeId"], "finControllerEmployeeId")
      : undefined;
    const suppliedApprovalAt = nullableTimestamp(
      record["financialApprovalAt"],
      "financialApprovalAt",
    );
    if (!approved && suppliedApprovalAt !== null) {
      failInvalid(
        "financialApprovalAt",
        "must be null when the project is not financially approved.",
      );
    }
    logSafely(
      runtime.logger,
      "info",
      `${PROJECTS_LOG_MARKERS.validateProject} Project input validated.`,
    );
    return runInTransaction(runtime, async (transaction) => {
      const existing = await requireProject(transaction, projectId);
      assertCanWriteProject(exactActor, existing);
      if (existing.version !== expectedVersion) {
        failVersionConflict("project", expectedVersion, existing.version);
      }
      const now = currentTimestamp(runtime.clock);
      const merged = mergeContent(
        contentOf(existing),
        {
          financialApproved: approved,
          financialApprovalAt: approved
            ? suppliedApprovalAt ?? existing.financialApproval.approvedAt ?? now
            : null,
          ...(finControllerEmployeeId === undefined
            ? {}
            : { finControllerEmployeeId }),
        },
        now,
      );
      await assertReferences(runtime, existing.tenantId, merged);
      if (sameContent(contentOf(existing), merged)) {
        return Object.freeze({
          project: await viewFor(runtime, exactActor, existing),
          history: null,
        });
      }
      const project = Object.freeze({
        ...existing,
        ...merged,
        version: existing.version + 1n,
        updatedAt: now,
      });
      await transaction.projects.save(project, existing.version);
      const entry = await history.append({
        transaction,
        project,
        operation: "financial-approval",
        actorId: exactActor.id,
        occurredAt: now,
        beforeStatus: existing.status,
      });
      logSafely(
        runtime.logger,
        "info",
        `${PROJECTS_LOG_MARKERS.approveFinancials} Financial approval recorded.`,
      );
      return Object.freeze({
        project: await viewFor(runtime, exactActor, project),
        history: entry,
      });
    });
  };

  // START_CONTRACT: ProjectService.softDeleteProject
  // INPUTS: An authorized internal actor, the project id and expectedVersion.
  // OUTPUTS: The soft-deleted project with attribution; history stays readable and is extended by one snapshot.
  // ERRORS: POLICY_VIOLATION (posted or already deleted), INVALID_INPUT, VERSION_CONFLICT.
  // END_CONTRACT: ProjectService.softDeleteProject
  const softDeleteProject = async (
    actor: ProjectsActor,
    input: SoftDeleteProjectInput,
  ): Promise<ProjectWriteResult> => {
    const exactActor = requireActor(actor);
    const record = requirementRecord(input, "input");
    const projectId = requireId(record["projectId"], "projectId");
    const expectedVersion = requireExpectedVersion(record["expectedVersion"]);
    return runInTransaction(runtime, async (transaction) => {
      const existing = await requireProject(transaction, projectId);
      assertCanWriteProject(exactActor, existing);
      if (existing.version !== expectedVersion) {
        failVersionConflict("project", expectedVersion, existing.version);
      }
      const now = currentTimestamp(runtime.clock);
      const project = Object.freeze({
        ...existing,
        isDeleted: true,
        deletedAt: now,
        deletedBy: exactActor.id,
        version: existing.version + 1n,
        updatedAt: now,
      });
      await transaction.projects.save(project, expectedVersion);
      const entry = await history.append({
        transaction,
        project,
        operation: "soft-delete",
        actorId: exactActor.id,
        occurredAt: now,
        beforeStatus: existing.status,
      });
      logSafely(
        runtime.logger,
        "info",
        `${PROJECTS_LOG_MARKERS.softDeleteProject} Project soft-deleted.`,
      );
      return Object.freeze({
        project: await viewFor(runtime, exactActor, project),
        history: entry,
      });
    });
  };

  // START_CONTRACT: ProjectService.checkTaskWorkEligibility
  // INPUTS: Any actor that may read the project and the canonical task status the work moves to.
  // OUTPUTS: A typed eligibility result: approved, placement-status exemption, or approval required.
  // ERRORS: NOT_FOUND and the same authorization errors as a project read; never task-lifecycle logic.
  // END_CONTRACT: ProjectService.checkTaskWorkEligibility
  const checkTaskWorkEligibility = async (
    actor: ProjectsActor,
    input: TaskWorkEligibilityInput,
  ): Promise<TaskWorkEligibility> => {
    const exactActor = requireActor(actor);
    const record = requirementRecord(input, "input");
    const projectId = requireId(record["projectId"], "projectId");
    const taskStatus = requireBoundedString(
      record["taskStatus"],
      "taskStatus",
      MAX_ID_LENGTH,
    );
    return runInTransaction(runtime, async (transaction) => {
      const project = await requireProject(transaction, projectId);
      assertCanReadProject(exactActor, project);
      // START_BLOCK_TASK_WORK_ELIGIBILITY
      const approved = project.financialApproval.approved;
      const placementExempt = taskStatus === TASK_PLACEMENT_STATUS;
      const eligibility: TaskWorkEligibility = Object.freeze({
        projectId: project.id,
        allowed: approved || placementExempt,
        reason: approved
          ? "FINANCIAL_APPROVAL_GRANTED"
          : placementExempt
            ? "PLACEMENT_STATUS_EXEMPT"
            : "FINANCIAL_APPROVAL_REQUIRED",
        financialApproved: approved,
        taskStatus,
        placementStatus: TASK_PLACEMENT_STATUS,
      });
      logSafely(
        runtime.logger,
        "info",
        `${PROJECTS_LOG_MARKERS.taskWorkEligibility} Task work eligibility evaluated.`,
      );
      // END_BLOCK_TASK_WORK_ELIGIBILITY
      return eligibility;
    });
  };

  return Object.freeze({
    createProject,
    upsertProject,
    updateProject,
    getProject,
    listProjects,
    changeStatus,
    closeProject,
    reopenProject,
    approveFinancials,
    softDeleteProject,
    checkTaskWorkEligibility,
  });
}

// ---------------------------------------------------------------------------
// Timeline query
// ---------------------------------------------------------------------------

function createTimelineQuery(runtime: ProjectRuntime): ProjectTimelineQuery {
  // START_CONTRACT: ProjectTimelineQuery.getTimeline
  // INPUTS: Any actor that may read the project.
  // OUTPUTS: Frozen Gantt intervals derived from the immutable status history plus the dump timeline dates.
  // ERRORS: NOT_FOUND and the project-read authorization errors.
  // END_CONTRACT: ProjectTimelineQuery.getTimeline
  const getTimeline = async (
    actor: ProjectsActor,
    projectId: string,
  ): Promise<ProjectTimeline> => {
    const exactActor = requireActor(actor);
    const exactProjectId = requireId(projectId, "projectId");
    return runInTransaction(runtime, async (transaction) => {
      const project = await requireProject(transaction, exactProjectId);
      assertCanReadProject(exactActor, project);
      const entries = await transaction.history.listByProject(
        project.tenantId,
        project.id,
      );
      // START_BLOCK_PROJECT_TIMELINE
      const ordered = [...entries].sort(
        (left, right) => left.revision - right.revision,
      );
      const intervals: ProjectTimelineInterval[] = [];
      let open: { readonly status: ProjectStatus; readonly from: UtcTimestamp } | null =
        null;
      for (const entry of ordered) {
        if (open === null) {
          open = { status: entry.afterStatus, from: entry.occurredAt };
          continue;
        }
        if (entry.afterStatus !== open.status) {
          intervals.push(
            Object.freeze({
              status: open.status,
              from: open.from,
              to: entry.occurredAt,
              source: "history" as const,
            }),
          );
          open = { status: entry.afterStatus, from: entry.occurredAt };
        }
      }
      if (open === null) {
        open = { status: project.status, from: project.createdAt };
      }
      intervals.push(
        Object.freeze({
          status: open.status,
          from: open.from,
          to: null,
          source: "history" as const,
        }),
      );
      const timeline: ProjectTimeline = Object.freeze({
        projectId: project.id,
        intervals: Object.freeze(intervals),
        status: project.status,
        posted: project.posted,
        statusDate: project.statusDate,
        requiredDate: project.requiredDate,
        initialRequiredDate: project.initialRequiredDate,
        signingDate: project.signingDate,
        nextContactDate: project.nextContactDate,
      });
      logSafely(
        runtime.logger,
        "info",
        `${PROJECTS_LOG_MARKERS.timeline} Project timeline projected.`,
      );
      // END_BLOCK_PROJECT_TIMELINE
      return timeline;
    });
  };
  return Object.freeze({ getTimeline });
}

export interface ProjectTimelineQuery {
  readonly getTimeline: (
    actor: ProjectsActor,
    projectId: string,
  ) => Promise<ProjectTimeline>;
}

// ---------------------------------------------------------------------------
// In-memory adapters
// ---------------------------------------------------------------------------

interface ProjectsState {
  readonly projects: Map<string, Project>;
  readonly history: Map<string, ProjectHistoryEntry[]>;
}

function emptyState(): ProjectsState {
  return { projects: new Map(), history: new Map() };
}

function cloneState(state: ProjectsState): ProjectsState {
  const history = new Map<string, ProjectHistoryEntry[]>();
  for (const [projectId, entries] of state.history) {
    history.set(projectId, [...entries]);
  }
  return { projects: new Map(state.projects), history };
}

function saveVersionedProject(
  projects: Map<string, Project>,
  record: Project,
  expectedVersion: bigint,
): void {
  const current = projects.get(record.id);
  if (current === undefined) {
    failNotFound("project");
  }
  if (current.version !== expectedVersion) {
    failVersionConflict("project", expectedVersion, current.version);
  }
  projects.set(record.id, record);
}

function createRepositories(state: ProjectsState): ProjectsRepositories {
  const projects: ProjectRepository = Object.freeze({
    findById: async (id: string): Promise<Project | null> =>
      state.projects.get(id) ?? null,
    findBySourceCode: async (
      tenantId: string,
      sourceCode: string,
    ): Promise<Project | null> => {
      for (const project of state.projects.values()) {
        if (
          project.tenantId === tenantId &&
          project.sourceCode === sourceCode
        ) {
          return project;
        }
      }
      return null;
    },
    listByTenant: async (tenantId: string): Promise<readonly Project[]> =>
      Object.freeze(
        [...state.projects.values()].filter(
          (project) => project.tenantId === tenantId,
        ),
      ),
    listByClient: async (clientId: string): Promise<readonly Project[]> =>
      Object.freeze(
        [...state.projects.values()].filter(
          (project) => project.clientId === clientId,
        ),
      ),
    insert: async (record: Project): Promise<void> => {
      if (state.projects.has(record.id)) {
        failInvalid("project.id", "already exists.");
      }
      for (const project of state.projects.values()) {
        if (
          project.tenantId === record.tenantId &&
          record.sourceCode !== null &&
          project.sourceCode === record.sourceCode
        ) {
          failDuplicateSource();
        }
      }
      state.projects.set(record.id, record);
    },
    save: async (record: Project, expectedVersion: bigint): Promise<void> => {
      saveVersionedProject(state.projects, record, expectedVersion);
    },
  });
  const history: ProjectHistoryRepository = Object.freeze({
    listByProject: async (
      tenantId: string,
      projectId: string,
    ): Promise<readonly ProjectHistoryEntry[]> =>
      Object.freeze(
        (state.history.get(projectId) ?? []).filter(
          (entry) => entry.tenantId === tenantId,
        ),
      ),
    append: async (entry: ProjectHistoryEntry): Promise<void> => {
      const entries = state.history.get(entry.projectId) ?? [];
      if (entry.revision !== entries.length + 1) {
        failInvalid("history.revision", "must be the next project revision.");
      }
      state.history.set(entry.projectId, [...entries, entry]);
    },
  });
  return Object.freeze({ projects, history });
}

export interface ProjectsSnapshot {
  readonly projects: readonly Project[];
  readonly history: readonly ProjectHistoryEntry[];
}

export interface InMemoryProjectsStoreOptions {
  readonly logger?: DatabaseLogger;
  readonly clock?: Clock;
}

// START_CONTRACT: createInMemoryProjectsStore
// INPUTS: Optional safe logger and clock (used for the commit/rollback markers only).
// OUTPUTS: Transaction manager with serialized write transactions, snapshot() and deterministic ids per transaction.
// ERRORS: PROJECTMANAGEMENT_INVALID_INPUT for a nested run and typed errors raised by operations.
// END_CONTRACT: createInMemoryProjectsStore
export class InMemoryProjectsStore implements ProjectsTransactionManager {
  #state: ProjectsState = emptyState();
  #tail: Promise<void> = Promise.resolve();
  #depth = 0;
  #transactionCounter = 0;
  readonly #logger: DatabaseLogger;

  constructor(options: InMemoryProjectsStoreOptions = {}) {
    this.#logger = resolveLogger(
      options.logger ?? Object.freeze({ info: () => undefined }),
    );
  }

  run = async <TResult>(
    operation: (transaction: ProjectsTransaction) => Promise<TResult>,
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
    const draft = cloneState(this.#state);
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
        `${PROJECTS_LOG_MARKERS.commit} Transaction committed.`,
      );
      return result;
    } catch (error) {
      logSafely(
        this.#logger,
        "info",
        `${PROJECTS_LOG_MARKERS.rollback} Transaction rolled back.`,
      );
      throw error;
    } finally {
      this.#depth -= 1;
      release?.();
    }
  };

  snapshot = (): ProjectsSnapshot =>
    Object.freeze({
      projects: Object.freeze([...this.#state.projects.values()]),
      history: Object.freeze(
        [...this.#state.history.values()].flatMap((entries) =>
          Object.freeze([...entries]),
        ),
      ),
    });
}

export function createInMemoryProjectsStore(
  options: InMemoryProjectsStoreOptions = {},
): InMemoryProjectsStore {
  return new InMemoryProjectsStore(options);
}

// ---------------------------------------------------------------------------
// In-memory reference ports
// ---------------------------------------------------------------------------

function requireKnownReferenceList(
  values: readonly string[],
  field: string,
): ReadonlySet<string> {
  if (!Array.isArray(values)) {
    failInvalid(field, "must be an array.");
  }
  const known = new Set<string>();
  for (const value of values) {
    known.add(requireId(value, field));
  }
  return known;
}

export function createInMemoryCounterpartyReferencePort(
  counterpartyIds: readonly string[],
): CounterpartyReferencePort {
  const known = requireKnownReferenceList(counterpartyIds, "counterpartyIds");
  return Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly counterpartyId: string;
    }): Promise<boolean> => known.has(input.counterpartyId),
  });
}

export function createInMemoryEmployeeReferencePort(
  employeeIds: readonly string[],
): EmployeeReferencePort {
  const known = requireKnownReferenceList(employeeIds, "employeeIds");
  return Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
    }): Promise<boolean> => known.has(input.employeeId),
  });
}

export function createInMemoryClientEmployeeReferencePort(
  clientEmployeeIds: readonly string[],
): ClientEmployeeReferencePort {
  const known = requireKnownReferenceList(
    clientEmployeeIds,
    "clientEmployeeIds",
  );
  return Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly clientEmployeeId: string;
    }): Promise<boolean> => known.has(input.clientEmployeeId),
  });
}

export function createInMemoryContractReferencePort(
  contractIds: readonly string[],
): ContractReferencePort {
  const known = requireKnownReferenceList(contractIds, "contractIds");
  return Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly contractId: string;
    }): Promise<boolean> => known.has(input.contractId),
  });
}

export function createInMemoryOrganizationReferencePort(
  organizationIds: readonly string[],
): OrganizationReferencePort {
  const known = requireKnownReferenceList(organizationIds, "organizationIds");
  return Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly organizationId: string;
    }): Promise<boolean> => known.has(input.organizationId),
  });
}

export function createInMemorySystemReferencePort(
  systems: readonly SystemTeamReference[],
): SystemReferencePort {
  if (!Array.isArray(systems)) {
    failInvalid("systems", "must be an array.");
  }
  const byId = new Map<string, SystemTeamReference>();
  for (const raw of systems) {
    const record = requirementRecord(raw, "system");
    const systemId = requireId(record["systemId"], "system.systemId");
    if (byId.has(systemId)) {
      failInvalid("systems", "must not contain duplicate system ids.");
    }
    byId.set(
      systemId,
      Object.freeze({
        systemId,
        managerEmployeeId: nullableId(
          record["managerEmployeeId"],
          "system.managerEmployeeId",
        ),
        programmerEmployeeId: nullableId(
          record["programmerEmployeeId"],
          "system.programmerEmployeeId",
        ),
        analystEmployeeId: nullableId(
          record["analystEmployeeId"],
          "system.analystEmployeeId",
        ),
        curatorEmployeeId: nullableId(
          record["curatorEmployeeId"],
          "system.curatorEmployeeId",
        ),
        initiatorEmployeeId: nullableId(
          record["initiatorEmployeeId"],
          "system.initiatorEmployeeId",
        ),
      }),
    );
  }
  return Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly systemId: string;
    }): Promise<boolean> => byId.has(requireId(input.systemId, "systemId")),
    describe: async (input: {
      readonly tenantId: string;
      readonly systemIds: readonly string[];
    }): Promise<readonly SystemTeamReference[]> => {
      if (!Array.isArray(input.systemIds)) {
        failInvalid("systemIds", "must be an array.");
      }
      const described: SystemTeamReference[] = [];
      for (const systemId of input.systemIds) {
        const system = byId.get(requireId(systemId, "systemIds"));
        if (system !== undefined) {
          described.push(system);
        }
      }
      return Object.freeze(described);
    },
  });
}

// ---------------------------------------------------------------------------
// Composition root
// ---------------------------------------------------------------------------

const ACCEPT_ALL_COUNTERPARTY_PORT: CounterpartyReferencePort = Object.freeze({
  exists: async (): Promise<boolean> => true,
});
const ACCEPT_ALL_EMPLOYEE_PORT: EmployeeReferencePort = Object.freeze({
  exists: async (): Promise<boolean> => true,
});
const ACCEPT_ALL_CLIENT_EMPLOYEE_PORT: ClientEmployeeReferencePort =
  Object.freeze({ exists: async (): Promise<boolean> => true });
const ACCEPT_ALL_CONTRACT_PORT: ContractReferencePort = Object.freeze({
  exists: async (): Promise<boolean> => true,
});
const ACCEPT_ALL_ORGANIZATION_PORT: OrganizationReferencePort = Object.freeze({
  exists: async (): Promise<boolean> => true,
});
const EMPTY_SYSTEM_PORT: SystemReferencePort = Object.freeze({
  exists: async (): Promise<boolean> => true,
  describe: async (): Promise<readonly SystemTeamReference[]> =>
    Object.freeze([]),
});

export interface CreateProjectManagementOptions {
  readonly transactions: ProjectsTransactionManager;
  readonly clock?: Clock;
  readonly logger?: DatabaseLogger;
  readonly idGenerator?: IdGenerator;
  readonly counterparties?: CounterpartyReferencePort;
  readonly employees?: EmployeeReferencePort;
  readonly clientEmployees?: ClientEmployeeReferencePort;
  readonly contracts?: ContractReferencePort;
  readonly organizations?: OrganizationReferencePort;
  readonly systems?: SystemReferencePort;
}

export interface ProjectManagement {
  readonly projects: ProjectService;
  readonly transitions: ProjectTransitionPolicy;
  readonly timeline: ProjectTimelineQuery;
  /** Read-only history surface; append stays inside the write service. */
  readonly history: ProjectHistoryReader;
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
  throw new ProjectManagementError(
    "PROJECTMANAGEMENT_INVALID_INPUT",
    "idGenerator must be supplied when crypto.randomUUID is unavailable.",
    { field: "idGenerator" },
  );
}

function resolveIdGenerator(
  idGenerator: IdGenerator | undefined,
): IdGenerator {
  if (idGenerator === undefined) {
    return defaultIdGenerator;
  }
  if (typeof idGenerator !== "function") {
    failInvalid("idGenerator", "must be a function.");
  }
  return idGenerator;
}

// START_CONTRACT: createProjectManagement
// INPUTS: Injected transaction manager, optional clock/logger/id generator and the counterparty/employee/
//         client-employee/system/contract/organization reference ports.
// OUTPUTS: Frozen project service, transition policy, timeline query and read-only history.
// ERRORS: PROJECTMANAGEMENT_INVALID_INPUT for a malformed dependency. Operations surface infrastructure
//         failures as PROJECTMANAGEMENT_TRANSACTION_FAILED; typed domain errors pass through unchanged.
// END_CONTRACT: createProjectManagement
export function createProjectManagement(
  options: CreateProjectManagementOptions,
): ProjectManagement {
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
  const runtime: ProjectRuntime = Object.freeze({
    transactions,
    clock: resolveClock(options.clock),
    logger: resolveLogger(
      options.logger ?? Object.freeze({ info: () => undefined }),
    ),
    idGenerator: resolveIdGenerator(options.idGenerator),
    counterparties: options.counterparties ?? ACCEPT_ALL_COUNTERPARTY_PORT,
    employees: options.employees ?? ACCEPT_ALL_EMPLOYEE_PORT,
    clientEmployees: options.clientEmployees ?? ACCEPT_ALL_CLIENT_EMPLOYEE_PORT,
    contracts: options.contracts ?? ACCEPT_ALL_CONTRACT_PORT,
    organizations: options.organizations ?? ACCEPT_ALL_ORGANIZATION_PORT,
    systems: options.systems ?? EMPTY_SYSTEM_PORT,
  });
  const historyService = createProjectHistoryService(runtime);
  return Object.freeze({
    projects: createProjectService(runtime),
    transitions: createProjectTransitionPolicy(runtime.logger),
    timeline: createTimelineQuery(runtime),
    history: historyService,
  });
}
