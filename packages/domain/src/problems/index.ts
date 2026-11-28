// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Manage problems, classes, statuses and one-to-one source and solution links.
// SCOPE: Tenant-scoped, versioned problem aggregate derived from Document.Проблема: the canonical
//        Enum.СтатусыПроблемы lifecycle (exactly four values in declaration order:
//        Формализация, ОжиданиеРешения, Устраняется, Решена), Наименование (100, required),
//        Система (required), Ответственный (required), Клиент (required), КлассПроблемы
//        (required), ОписаниеПроблемы, ОписаниеРешенияПроблемы and Комментарий, the problem-class
//        taxonomy derived from Catalog.КлассыПроблем (Code 9, Description 25, CheckUnique,
//        Autonumbering, non-hierarchical in the dump, hierarchy support with cycle rejection as a
//        contract refinement), owner/organization linkage through the responsible employee,
//        source-to-problem (РегистрСведений.ПроблемыОснования) and solution-to-problem
//        (РегистрСведений.ПроблемыРешения) mappings as one-to-one links with atomic replacement
//        and release, immutable revision snapshots with actor/timestamp/version committed
//        atomically with every problem write, an append-only link replacement history, source
//        number/UUID, optimistic version and soft deletion, async repository ports, injected
//        transaction manager/clock/logger/id generator, task/RFC/project/counterparty/employee/
//        system/link-access ports, in-memory adapters for tests, canonical M-003 13-permission
//        authorization with counterparty-scoped redacted client projection. No direct PostgreSQL
//        or Node-only import.
// DEPENDS: M-002 Clock/DatabaseLogger/IdGenerator/UtcTimestamp conventions and pure timestamp
//          helpers only; M-003 canonical roles, project scopes and the 13-permission vocabulary
//          mirrored structurally so no Node-only identity code enters this module; M-014 owns the
//          Enum.СтатусыПроблемы catalogue and is cross-checked by tests; M-020 projects, M-021
//          RFCs and M-022 tasks are read through narrow injected ports (never imported). Persistence,
//          clock, id generation and logging are injected.
// LINKS: docs/modules/M-024.xml; docs/verification/V-M-024.xml; UC-010, ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// ProblemService -> create, idempotent upsert, update, status lifecycle, read, list and soft delete over one transaction.
// ProblemLinkService -> one-to-one source/solution link assignment, atomic replacement/release and typed access denial.
// ProblemClassService -> problem-class taxonomy with code/name, optional parent hierarchy, cycle rejection and soft deletion.
// ProblemHistoryService/ProblemHistoryReader -> append-only problem snapshots and link replacement history; authorized reader.
// Problem -> tenant-scoped versioned aggregate derived from Document.Проблема.
// ProblemStatus/PROBLEM_STATUSES -> canonical Enum.СтатусыПроблемы values (exactly four, distinct dictionary).
// ProblemClass -> Catalog.КлассыПроблем record with optional hierarchy parent.
// ProblemObjectLink -> the single source or solution object of a problem with actor/timestamp evidence.
// ProblemRepository/ProblemClassRepository/ProblemHistoryRepository/ProblemLinkHistoryRepository -> async persistence ports.
// ProblemTransactionManager -> all-or-nothing write unit of work with read-only repository access.
// createInMemoryProblemStore -> deterministic test adapter with commit/rollback snapshots.
// createInMemoryProblemTaskPort/createInMemoryProblemRfcPort/createInMemoryProblemProjectPort/
//   createInMemoryProblemReferencePort/createInMemoryProblemEmployeePort/
//   createInMemoryProblemLinkAccessPort -> injected test ports.
// createProblemManagement -> composition root over transactions, clock, logger, id generator and ports.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-024 initial implementation. Dump evidence (read-only sup_conf_xml):
// - Document.Проблема (sup_conf_xml/Documents/Проблема.xml): NumberType=String, NumberLength=9,
//   NumberAllowedLength=Variable, CheckUnique=true, Autonumbering=true, Posting=Allow,
//   RealTimePosting=Allow, RegisterRecords empty (posting writes no register), DataLockControlMode=
//   Automatic. Attributes mirrored by the aggregate: Наименование (string 100, FillChecking=
//   ShowError), Система (CatalogRef.Системы, ShowError), Ответственный (CatalogRef.Сотрудники,
//   ShowError), Статус (EnumRef.СтатусыПроблемы, ShowError), ОписаниеПроблемы (unbounded string,
//   DontCheck, MultiLine), ОписаниеРешенияПроблемы (unbounded string, DontCheck, MultiLine),
//   Клиент (CatalogRef.Контрагенты, ShowError), КлассПроблемы (CatalogRef.КлассыПроблем,
//   ShowError), Комментарий (unbounded string, DontCheck). There is no priority, severity or
//   organization attribute on the document; no such field is invented.
// - Enum.СтатусыПроблемы (sup_conf_xml/Enums/СтатусыПроблемы.xml) has exactly four values in
//   declaration order with labels/UUIDs mirrored: Формализация (2b0808ca-...), ОжиданиеРешения
//   label "Ожидание решения" (1dca2118-...), Устраняется (cec2d6a2-...), Решена (546d2fbf-...).
//   The object module only calls ПроверитьЗаполнение(); there is no status transition matrix in
//   the dump, so every canonical value stays reachable and no invented guard is added.
// - Catalog.КлассыПроблем (sup_conf_xml/Catalogs/КлассыПроблем.xml): Hierarchical=false,
//   HierarchyType=FoldersAndItems, LevelCount=2, CodeLength=9, DescriptionLength=25,
//   CodeType=String, CheckUnique=true, Autonumbering=true, ChildObjects empty (no attributes,
//   owners or tabular sections). The taxonomy is therefore flat in the dump; this module keeps
//   code+name parity and additionally supports an optional parent with cycle rejection because
//   M-024 requires a hierarchical taxonomy. No dump record is invented: every imported class has
//   parentId=null.
// - РегистрСведений.ПроблемыОснования (sup_conf_xml/InformationRegisters/ПроблемыОснования.xml):
//   Nonperiodical/Independent, dimension Основание of type DocumentRef.Задание|Проект|Задача,
//   resource Проблема (DocumentRef.Проблема), attribute ДатаЗаписи. The register key is the source
//   object, so an object can be bound to exactly one problem.
// - РегистрСведений.ПроблемыРешения (sup_conf_xml/InformationRegisters/ПроблемыРешения.xml):
//   Nonperiodical/Independent, dimension Решение of type DocumentRef.Задание|Проект|Задача,
//   resource Проблема, attribute ДатаЗаписи.
// - CommonModule.ОбщийПроблемыСервер (sup_conf_xml/CommonModules/ОбщийПроблемыСервер/Ext/
//   Module.bsl): СвязатьПроблемуИИсточник/СвязатьПроблемуИРешение read the record set filtered by
//   the object dimension, clear it and write one record (or nothing for an empty problem), so
//   assigning an already linked object moves it to the new problem. ПолучитьСсылкуНаПроблему/
//   ПолучитьСсылкуНаРешаемуюПроблему read the same register by object. The form module calls these
//   helpers when adding a row, and the ПослеЗаписи handler adds a problem-sourced row once.
// - Document.Проблема form module (ФормаДокумента/Ext/Form/Module.bsl): the ДополнительноЗадача
//   branch defaults Клиент/Ответственный from the task and Статус=Формализация; the client-role
//   branch hides every form field except Дата, Номер, Система, Статус, Ответственный,
//   ОписаниеРешенияПроблемы, ОписаниеПроблемы, Комментарий and КлассПроблемы (Наименование is
//   absent from the exception list, a recorded parity contradiction). The choice form filters
//   candidate source/solution objects by Система.
// - Role rights: Клиент has Read (row condition #Работодатель("Клиент")) and View only for
//   Document.Проблема; Менеджер has Read/Insert/Update/Posting/View. Client actors are therefore
//   read-only and counterparty-scoped.
// - Deferred dump material (documented, not silently implemented): the standard document Дата
//   (modelled as createdAt/updatedAt), automatic 1C numbering (sourceNumber is supplied by the
//   caller; the dump NumberLength=9 is enforced), the Posted flag and posting UI, print/templates,
//   attachments and comment journals, meeting/reminder tables, exchange-load bypass (M-006),
//   enum membership beyond the four mirrored statuses (M-014 owns the catalogue), status-duration
//   registers derived from history, notifications (M-040) and the actor-to-employee crosswalk
//   (ProblemActor.employeeId is supplied by the composition root). The dump can display several
//   sources/solutions for one problem (the form tables query by problem); M-024 parity rule 2
//   requires one source and one solution per problem, so this module enforces the single mapping
//   and moves an object off its previous problem, which is exactly the register-key behaviour.
// - Contract refinement under the approved implementation policy: the documented
//   PROBLEMMANAGEMENT_INVALID_INPUT/POLICY_VIOLATION codes are kept and NOT_FOUND,
//   UNKNOWN_REFERENCE, VERSION_CONFLICT, DUPLICATE_SOURCE, INVALID_TRANSITION,
//   CLASS_HIERARCHY_CYCLE, LINK_ACCESS_DENIED and TRANSACTION_FAILED were added so callers can act
//   on each condition (as M-020/M-021/M-022 did).
// - Links are assigned through ProblemLinkService after create/upsert (the 1C form writes the
//   register rows from the form tables); create and upsert never touch the existing links, so an
//   import replay cannot silently drop a manually maintained mapping.
// - Parity contradictions are exported as PROBLEM_PARITY_NOTES and emitted once with the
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

export type ProblemManagementErrorCode =
  | "PROBLEMMANAGEMENT_INVALID_INPUT"
  | "PROBLEMMANAGEMENT_POLICY_VIOLATION"
  | "PROBLEMMANAGEMENT_NOT_FOUND"
  | "PROBLEMMANAGEMENT_UNKNOWN_REFERENCE"
  | "PROBLEMMANAGEMENT_VERSION_CONFLICT"
  | "PROBLEMMANAGEMENT_DUPLICATE_SOURCE"
  | "PROBLEMMANAGEMENT_DUPLICATE_CLASS_CODE"
  | "PROBLEMMANAGEMENT_INVALID_TRANSITION"
  | "PROBLEMMANAGEMENT_CLASS_HIERARCHY_CYCLE"
  | "PROBLEMMANAGEMENT_LINK_ACCESS_DENIED"
  | "PROBLEMMANAGEMENT_TRANSACTION_FAILED";

export interface ProblemManagementErrorOptions {
  readonly field?: string;
  readonly cause?: unknown;
}

export class ProblemManagementError extends Error {
  readonly code: ProblemManagementErrorCode;
  readonly field: string | undefined;
  override readonly cause: unknown;

  constructor(
    code: ProblemManagementErrorCode,
    message: string,
    options: ProblemManagementErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field;
    this.cause = options.cause;
  }
}

export function isProblemManagementError(
  value: unknown,
): value is ProblemManagementError {
  return value instanceof ProblemManagementError;
}

function failInvalid(field: string, requirement: string): never {
  throw new ProblemManagementError(
    "PROBLEMMANAGEMENT_INVALID_INPUT",
    `${field} ${requirement}`,
    { field },
  );
}

function failPolicy(message: string, field = "permission", reason = "policy"): never {
  throw new ProblemManagementError(
    "PROBLEMMANAGEMENT_POLICY_VIOLATION",
    message,
    { field, cause: reason },
  );
}

function failNotFound(entity: string, field = "id"): never {
  throw new ProblemManagementError(
    "PROBLEMMANAGEMENT_NOT_FOUND",
    `${entity} was not found.`,
    { field },
  );
}

function failUnknownReference(field: string, entity: string): never {
  throw new ProblemManagementError(
    "PROBLEMMANAGEMENT_UNKNOWN_REFERENCE",
    `${field} must reference an existing ${entity}.`,
    { field },
  );
}

function failVersionConflict(
  entity: string,
  expected: bigint,
  actual: bigint,
): never {
  throw new ProblemManagementError(
    "PROBLEMMANAGEMENT_VERSION_CONFLICT",
    `${entity} was modified concurrently; reload and retry with the current version.`,
    { field: "expectedVersion", cause: { expected, actual } },
  );
}

function failDuplicateSource(): never {
  throw new ProblemManagementError(
    "PROBLEMMANAGEMENT_DUPLICATE_SOURCE",
    "number must be unique within the tenant.",
    { field: "number" },
  );
}

function failDuplicateClassCode(): never {
  throw new ProblemManagementError(
    "PROBLEMMANAGEMENT_DUPLICATE_CLASS_CODE",
    "code must be unique within the tenant.",
    { field: "code" },
  );
}

function failInvalidTransition(): never {
  throw new ProblemManagementError(
    "PROBLEMMANAGEMENT_INVALID_TRANSITION",
    "The requested problem status is not one of the four canonical Enum.СтатусыПроблемы values.",
    { field: "status" },
  );
}

function failClassCycle(): never {
  throw new ProblemManagementError(
    "PROBLEMMANAGEMENT_CLASS_HIERARCHY_CYCLE",
    "parentId would create a cycle in the problem-class hierarchy.",
    { field: "parentId" },
  );
}

/**
 * One denial for "unknown" and "not accessible" link targets. The message carries no object
 * identifier or existence signal, so a caller cannot probe for objects it may not see.
 */
function failLinkDenied(): never {
  throw new ProblemManagementError(
    "PROBLEMMANAGEMENT_LINK_ACCESS_DENIED",
    "The linked object is not accessible.",
    { field: "objectId", cause: "link-access-denied" },
  );
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_ID_LENGTH = 128;
const MAX_NAME_LENGTH = 100;
const MAX_TEXT_LENGTH = 1_000_000;
const MAX_NUMBER_LENGTH = 9;
const MAX_CLASS_CODE_LENGTH = 9;
const MAX_CLASS_NAME_LENGTH = 25;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const SINGLE_LINE_PATTERN = /[\n\r]/;

/**
 * Every command/actor/options value must be a plain object whose data lives exclusively in its
 * own properties. Inherited or accessor-backed fields are rejected instead of silently read
 * through the prototype chain, so an inherited permissions array cannot bypass validation.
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

function optionalText(value: unknown, field: string): string {
  if (value === undefined || value === null) {
    return "";
  }
  if (typeof value !== "string") {
    failInvalid(field, "must be a string or null.");
  }
  if (value.length > MAX_TEXT_LENGTH) {
    failInvalid(
      field,
      `must be no longer than ${MAX_TEXT_LENGTH} characters.`,
    );
  }
  if (CONTROL_CHARACTER_PATTERN.test(value)) {
    failInvalid(field, "must not contain control characters.");
  }
  return value;
}

function requireName(value: unknown): string {
  return requireBoundedString(value, "name", MAX_NAME_LENGTH);
}

function requireNumber(value: unknown): string {
  return requireBoundedString(value, "number", MAX_NUMBER_LENGTH);
}

function requireClassCode(value: unknown): string {
  return requireBoundedString(value, "code", MAX_CLASS_CODE_LENGTH);
}

function requireClassName(value: unknown): string {
  return requireBoundedString(value, "name", MAX_CLASS_NAME_LENGTH);
}

function nullableSourceUuid(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    failInvalid("sourceUuid", "must be a canonical UUID.");
  }
  return value.toLowerCase();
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

function nullishExpectedVersion(value: unknown): bigint | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireExpectedVersion(value);
}

// ---------------------------------------------------------------------------
// Canonical M-003 authority vocabulary (structurally mirrored)
// ---------------------------------------------------------------------------

/**
 * Exact canonical M-003 identity permission vocabulary. An unknown or ad-hoc value (for example
 * problem:manage) fails closed: this module never invents a problem permission. Mirrored instead
 * of imported because M-003 pulls Node-only credential code into the module graph.
 */
export const PROBLEM_PERMISSIONS = Object.freeze([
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

export type ProblemPermission = (typeof PROBLEM_PERMISSIONS)[number];

const PROBLEM_PERMISSION_SET: ReadonlySet<string> = new Set(PROBLEM_PERMISSIONS);

/** Canonical M-003 role grants, mirrored so no role acquires extra authority. */
const ROLE_PERMISSIONS: Readonly<Record<string, readonly ProblemPermission[]>> =
  Object.freeze({
    administrator: PROBLEM_PERMISSIONS,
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

export const PROBLEM_PROJECT_SCOPES = Object.freeze([
  "member",
  "manager",
  "responsible",
  "executor",
  "initiator",
  "curator",
] as const);

export type ProblemProjectScope = (typeof PROBLEM_PROJECT_SCOPES)[number];

const PROBLEM_PROJECT_SCOPE_SET: ReadonlySet<string> = new Set(
  PROBLEM_PROJECT_SCOPES,
);

export interface ProblemScopeAssignment {
  readonly projectId: string;
  readonly scopes: readonly ProblemProjectScope[];
}

export interface ProblemActor {
  readonly id: string;
  readonly kind: "internal" | "client";
  /** Internal users carry the tenant id; client users carry their counterparty id. */
  readonly employerId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  /** Composition-root crosswalk to Catalog.Сотрудники; defaults to the actor id. */
  readonly employeeId?: string | null;
  readonly projectAssignments?: readonly ProblemScopeAssignment[];
}

// ---------------------------------------------------------------------------
// Canonical Enum.СтатусыПроблемы (problem lifecycle, exactly four values)
// ---------------------------------------------------------------------------

const PROBLEM_STATUS_SOURCE = [
  ["Формализация", "Формализация", "2b0808ca-b29d-4c02-9e33-4149ba47ed09"],
  [
    "ОжиданиеРешения",
    "Ожидание решения",
    "1dca2118-df0a-407e-bdfd-50eb9f63fa88",
  ],
  ["Устраняется", "Устраняется", "cec2d6a2-d153-4cc4-b0f3-b0bbcb3e0c5f"],
  ["Решена", "Решена", "546d2fbf-f281-4a05-a987-de6237566f30"],
] as const;

export type ProblemStatus = (typeof PROBLEM_STATUS_SOURCE)[number][0];

export interface ProblemStatusDefinition {
  readonly name: ProblemStatus;
  readonly label: string;
  readonly sourceUuid: string;
  /** 1-based declaration order in Enum.СтатусыПроблемы. */
  readonly ordinal: number;
}

/** Ordered, frozen canonical problem statuses (test-cross-checked against M-014). */
export const PROBLEM_STATUSES: readonly ProblemStatusDefinition[] = Object.freeze(
  PROBLEM_STATUS_SOURCE.map(([name, label, sourceUuid], index) =>
    Object.freeze({ name, label, sourceUuid, ordinal: index + 1 }),
  ),
);

export const PROBLEM_STATUS_NAMES: readonly ProblemStatus[] = Object.freeze(
  PROBLEM_STATUS_SOURCE.map(([name]) => name),
);

export const PROBLEM_STATUS_FORMALIZATION: ProblemStatus = "Формализация";
export const PROBLEM_STATUS_AWAITING_DECISION: ProblemStatus = "ОжиданиеРешения";
export const PROBLEM_STATUS_IN_PROGRESS: ProblemStatus = "Устраняется";
export const PROBLEM_STATUS_RESOLVED: ProblemStatus = "Решена";

const PROBLEM_STATUS_SET: ReadonlySet<string> = new Set(PROBLEM_STATUS_NAMES);

export function isProblemStatus(value: unknown): value is ProblemStatus {
  return typeof value === "string" && PROBLEM_STATUS_SET.has(value);
}

export function requireProblemStatus(
  value: unknown,
  field = "status",
): ProblemStatus {
  if (!isProblemStatus(value)) {
    failInvalid(field, `must be one of: ${PROBLEM_STATUS_NAMES.join(", ")}.`);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Canonical link kinds and objects
// ---------------------------------------------------------------------------

export const PROBLEM_LINK_KINDS = Object.freeze(["source", "solution"] as const);
export type ProblemLinkKind = (typeof PROBLEM_LINK_KINDS)[number];

/** The dump registers accept Задание (RFC), Проект and Задача as both source and solution. */
export const PROBLEM_LINK_OBJECT_KINDS = Object.freeze([
  "task",
  "rfc",
  "project",
] as const);
export type ProblemLinkObjectKind = (typeof PROBLEM_LINK_OBJECT_KINDS)[number];

const PROBLEM_LINK_OBJECT_KIND_SET: ReadonlySet<string> = new Set(
  PROBLEM_LINK_OBJECT_KINDS,
);

export function requireLinkKind(value: unknown, field = "linkKind"): ProblemLinkKind {
  if (value !== "source" && value !== "solution") {
    failInvalid(field, "must be source or solution.");
  }
  return value;
}

export function requireLinkObjectKind(
  value: unknown,
  field = "objectKind",
): ProblemLinkObjectKind {
  if (typeof value !== "string" || !PROBLEM_LINK_OBJECT_KIND_SET.has(value)) {
    failInvalid(
      field,
      `must be one of: ${PROBLEM_LINK_OBJECT_KINDS.join(", ")}.`,
    );
  }
  return value as ProblemLinkObjectKind;
}

/** The active source or solution of a problem; ДатаЗаписи maps to linkedAt. */
export interface ProblemObjectLink {
  readonly objectKind: ProblemLinkObjectKind;
  readonly objectId: string;
  readonly linkedAt: UtcTimestamp;
  readonly linkedBy: string;
}

export interface ProblemObjectLinkView {
  readonly objectKind: ProblemLinkObjectKind;
  readonly objectId: string;
  readonly linkedAt: UtcTimestamp;
  readonly linkedBy: string;
}

// ---------------------------------------------------------------------------
// Problem-class taxonomy
// ---------------------------------------------------------------------------

export interface ProblemClass {
  readonly id: string;
  readonly tenantId: string;
  /** Catalog.КлассыПроблем.Code (9 characters, CheckUnique). */
  readonly code: string;
  /** Catalog.КлассыПроблем.Description (25 characters). */
  readonly name: string;
  /**
   * Optional hierarchy parent. The dump catalog is flat (Hierarchical=false and no attributes),
   * so imported classes always have null here; the module supports the hierarchy M-024 requires
   * and rejects cycles.
   */
  readonly parentId: string | null;
  readonly version: bigint;
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly deletedBy: string | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp | null;
}

export interface ProblemClassView {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly parentId: string | null;
  /** 0 for a root class. */
  readonly depth: number;
  /** Root-to-self class ids, used by callers to render the taxonomy path. */
  readonly path: readonly string[];
  readonly version: string;
  readonly isDeleted: boolean;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt?: UtcTimestamp;
}

// ---------------------------------------------------------------------------
// Problem aggregate
// ---------------------------------------------------------------------------

export interface Problem {
  readonly id: string;
  readonly tenantId: string;
  /** Document.Проблема standard Number (9 characters, CheckUnique per tenant). */
  readonly number: string;
  readonly sourceUuid: string | null;
  readonly name: string;
  readonly description: string;
  readonly solutionDescription: string;
  readonly comment: string;
  readonly systemId: string;
  readonly ownerEmployeeId: string;
  readonly clientId: string;
  readonly classId: string;
  readonly status: ProblemStatus;
  readonly source: ProblemObjectLink | null;
  readonly solution: ProblemObjectLink | null;
  readonly version: bigint;
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly deletedBy: string | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface ProblemView {
  readonly id: string;
  readonly number: string;
  readonly name: string;
  readonly description: string;
  readonly solutionDescription: string;
  readonly comment: string;
  readonly status: ProblemStatus;
  readonly classId: string;
  readonly systemId: string;
  readonly ownerEmployeeId: string;
  /** Read-side projection of the responsible employee's organization (M-011 port). */
  readonly ownerOrganizationId: string | null;
  readonly createdAt: UtcTimestamp;
  readonly redactedFields: readonly string[];
  readonly clientId?: string;
  readonly sourceUuid?: string;
  readonly source?: ProblemObjectLinkView;
  readonly solution?: ProblemObjectLinkView;
  readonly version?: string;
  readonly isDeleted?: boolean;
  readonly deletedAt?: UtcTimestamp;
  readonly updatedAt?: UtcTimestamp;
}

export interface ProblemLinksView {
  readonly problemId: string;
  readonly source: ProblemObjectLinkView | null;
  readonly solution: ProblemObjectLinkView | null;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export interface CreateProblemInput {
  readonly number: string;
  readonly sourceUuid?: string | null;
  readonly name: string;
  readonly description?: string | null;
  readonly solutionDescription?: string | null;
  readonly comment?: string | null;
  readonly systemId: string;
  readonly ownerEmployeeId: string;
  readonly clientId: string;
  readonly classId: string;
  readonly status: ProblemStatus | string;
}

export interface UpsertProblemInput extends CreateProblemInput {
  /**
   * Optional optimistic guard for replays. Omitted means "apply the idempotent upsert"
   * (migration/import path); supplied means the committed version must still match.
   */
  readonly expectedVersion?: bigint | null;
}

export interface UpdateProblemInput {
  readonly problemId: string;
  readonly expectedVersion: bigint;
  readonly name?: string;
  readonly description?: string | null;
  readonly solutionDescription?: string | null;
  readonly comment?: string | null;
  readonly systemId?: string;
  readonly ownerEmployeeId?: string;
  readonly clientId?: string;
  readonly classId?: string;
  readonly sourceUuid?: string | null;
}

export interface ChangeProblemStatusInput {
  readonly problemId: string;
  readonly status: ProblemStatus | string;
  readonly expectedVersion: bigint;
}

export interface SoftDeleteProblemInput {
  readonly problemId: string;
  readonly expectedVersion: bigint;
}

export interface ListProblemsOptions {
  readonly includeDeleted?: boolean;
  readonly status?: ProblemStatus | string;
  readonly classId?: string;
  readonly clientId?: string;
  readonly systemId?: string;
}

export interface LinkProblemObjectInput {
  readonly problemId: string;
  readonly linkKind: ProblemLinkKind | string;
  readonly objectKind: ProblemLinkObjectKind | string;
  readonly objectId: string;
  readonly expectedVersion: bigint;
}

export interface UnlinkProblemObjectInput {
  readonly problemId: string;
  readonly linkKind: ProblemLinkKind | string;
  readonly expectedVersion: bigint;
}

export interface CreateProblemClassInput {
  readonly code: string;
  readonly name: string;
  readonly parentId?: string | null;
}

export interface UpdateProblemClassInput {
  readonly classId: string;
  readonly expectedVersion: bigint;
  readonly code?: string;
  readonly name?: string;
  readonly parentId?: string | null;
}

export interface SoftDeleteProblemClassInput {
  readonly classId: string;
  readonly expectedVersion: bigint;
}

export interface ListProblemClassesOptions {
  readonly includeDeleted?: boolean;
}

// ---------------------------------------------------------------------------
// Results and history
// ---------------------------------------------------------------------------

export interface ProblemWriteResult {
  readonly problem: ProblemView;
  /** Null only when the command was a no-op (same status/link already committed). */
  readonly history: ProblemHistoryEntry | null;
  readonly linkHistory: readonly ProblemLinkHistoryEntry[];
}

export interface ProblemUpsertResult {
  readonly problem: ProblemView;
  readonly created: boolean;
  readonly changed: boolean;
  readonly history: ProblemHistoryEntry | null;
}

export interface ProblemClassWriteResult {
  readonly problemClass: ProblemClassView;
}

export type ProblemWriteOperation =
  | "create"
  | "upsert"
  | "update"
  | "status"
  | "link"
  | "unlink"
  | "soft-delete";

export type ProblemLinkChange = "assigned" | "replaced" | "released";

export interface ProblemSnapshot {
  readonly number: string;
  readonly sourceUuid: string | null;
  readonly name: string;
  readonly description: string;
  readonly solutionDescription: string;
  readonly comment: string;
  readonly systemId: string;
  readonly ownerEmployeeId: string;
  readonly clientId: string;
  readonly classId: string;
  readonly status: ProblemStatus;
  readonly source: ProblemObjectLink | null;
  readonly solution: ProblemObjectLink | null;
  readonly isDeleted: boolean;
}

export interface ProblemHistoryEntry {
  readonly id: string;
  readonly tenantId: string;
  readonly problemId: string;
  /** 1-based revision inside the problem history; one entry per committed write. */
  readonly revision: number;
  readonly version: bigint;
  readonly operation: ProblemWriteOperation;
  readonly actorId: string;
  readonly occurredAt: UtcTimestamp;
  readonly statusBefore: ProblemStatus | null;
  readonly statusAfter: ProblemStatus;
  readonly before: ProblemSnapshot | null;
  readonly after: ProblemSnapshot;
}

export interface ProblemLinkHistoryEntry {
  readonly id: string;
  readonly tenantId: string;
  readonly problemId: string;
  /** 1-based revision inside the per-problem link replacement history. */
  readonly revision: number;
  readonly linkKind: ProblemLinkKind;
  readonly change: ProblemLinkChange;
  readonly previous: ProblemObjectLink | null;
  readonly next: ProblemObjectLink | null;
  readonly actorId: string;
  readonly occurredAt: UtcTimestamp;
  readonly version: bigint;
}

// ---------------------------------------------------------------------------
// Repository and transaction ports
// ---------------------------------------------------------------------------

export interface ProblemLinkOwner {
  readonly problemId: string;
  readonly tenantId: string;
  readonly linkKind: ProblemLinkKind;
  readonly link: ProblemObjectLink;
}

export interface ProblemRepository {
  readonly findById: (id: string) => Promise<Problem | null>;
  readonly findByNumber: (
    tenantId: string,
    number: string,
  ) => Promise<Problem | null>;
  readonly findBySourceUuid: (
    tenantId: string,
    sourceUuid: string,
  ) => Promise<Problem | null>;
  /**
   * Register-key lookup: which problem currently owns this source/solution object.
   * Mirrors the 1C record set filter by the Основание/Решение dimension.
   */
  readonly findLinkOwner: (input: {
    readonly tenantId: string;
    readonly linkKind: ProblemLinkKind;
    readonly objectKind: ProblemLinkObjectKind;
    readonly objectId: string;
  }) => Promise<ProblemLinkOwner | null>;
  readonly listByTenant: (tenantId: string) => Promise<readonly Problem[]>;
  /**
   * Client-scoped read: the adapter resolves the owning tenant from its repository scope and
   * returns the problems of this counterparty. Counterparty ids reused across tenants fail closed.
   */
  readonly listByClient: (clientId: string) => Promise<readonly Problem[]>;
  readonly countByClass: (tenantId: string, classId: string) => Promise<number>;
  readonly insert: (record: Problem) => Promise<void>;
  readonly save: (record: Problem, expectedVersion: bigint) => Promise<void>;
}

export interface ProblemClassRepository {
  readonly findById: (id: string) => Promise<ProblemClass | null>;
  readonly findByCode: (
    tenantId: string,
    code: string,
  ) => Promise<ProblemClass | null>;
  readonly listByTenant: (tenantId: string) => Promise<readonly ProblemClass[]>;
  readonly insert: (record: ProblemClass) => Promise<void>;
  readonly save: (
    record: ProblemClass,
    expectedVersion: bigint,
  ) => Promise<void>;
}

export interface ProblemHistoryRepository {
  readonly listByProblem: (
    tenantId: string,
    problemId: string,
  ) => Promise<readonly ProblemHistoryEntry[]>;
  /** Append-only: implementations must reject updates and duplicate revisions. */
  readonly append: (entry: ProblemHistoryEntry) => Promise<void>;
}

export interface ProblemLinkHistoryRepository {
  readonly listByProblem: (
    tenantId: string,
    problemId: string,
  ) => Promise<readonly ProblemLinkHistoryEntry[]>;
  readonly append: (entry: ProblemLinkHistoryEntry) => Promise<void>;
}

export interface ProblemRepositories {
  readonly problems: ProblemRepository;
  readonly classes: ProblemClassRepository;
  readonly history: ProblemHistoryRepository;
  readonly linkHistory: ProblemLinkHistoryRepository;
}

export interface ProblemTransaction extends ProblemRepositories {
  readonly id: string;
}

/** PostgreSQL-ready unit of work; services never hold a pool. */
export interface ProblemTransactionManager {
  readonly run: <TResult>(
    operation: (transaction: ProblemTransaction) => Promise<TResult>,
  ) => Promise<TResult>;
}

// ---------------------------------------------------------------------------
// Opaque reference ports
// ---------------------------------------------------------------------------

/** Narrow read-only projection of the M-022 task aggregate. */
export interface ProblemTaskReference {
  readonly taskId: string;
  readonly clientId: string;
  readonly systemId: string | null;
  readonly projectId: string | null;
}

export interface ProblemTaskPort {
  readonly get: (input: {
    readonly tenantId: string;
    readonly taskId: string;
  }) => Promise<ProblemTaskReference | null>;
}

/** Narrow read-only projection of the M-021 RFC aggregate. */
export interface ProblemRfcReference {
  readonly rfcId: string;
  readonly clientId: string;
  readonly systemId: string | null;
  readonly projectId: string | null;
}

export interface ProblemRfcPort {
  readonly get: (input: {
    readonly tenantId: string;
    readonly rfcId: string;
  }) => Promise<ProblemRfcReference | null>;
}

/** Narrow read-only projection of the M-020 project aggregate. */
export interface ProblemProjectReference {
  readonly projectId: string;
  readonly clientId: string;
  readonly systemId: string | null;
}

export interface ProblemProjectPort {
  readonly get: (input: {
    readonly tenantId: string;
    readonly projectId: string;
  }) => Promise<ProblemProjectReference | null>;
}

export type ProblemReferenceKind = "counterparty" | "system";

export interface ProblemReferencePort {
  readonly exists: (input: {
    readonly tenantId: string;
    readonly kind: ProblemReferenceKind;
    readonly id: string;
  }) => Promise<boolean>;
}

/** Catalog.Сотрудники projection; the organization is the owner/organization link. */
export interface ProblemEmployeeReference {
  readonly employeeId: string;
  readonly organizationId: string | null;
  readonly isActive: boolean;
}

export interface ProblemEmployeePort {
  readonly get: (input: {
    readonly tenantId: string;
    readonly employeeId: string;
  }) => Promise<ProblemEmployeeReference | null>;
}

/**
 * Actor-relative access decision for a candidate link object. The service collapses an
 * unresolvable object and a denied object into one typed denial, so existence never leaks.
 */
export interface ProblemLinkAccessPort {
  readonly canAccess: (input: {
    readonly actor: ProblemActor;
    readonly objectKind: ProblemLinkObjectKind;
    readonly objectId: string;
  }) => Promise<boolean>;
}

// ---------------------------------------------------------------------------
// Log markers (never include payloads, identifiers or personal data)
// ---------------------------------------------------------------------------

export const PROBLEM_LOG_MARKERS = Object.freeze({
  validateStatus: "[ProblemManagement][ProblemService][BLOCK_VALIDATE_STATUS]",
  replaceLink: "[ProblemManagement][ProblemLinkService][BLOCK_REPLACE_LINK]",
  releaseLink: "[ProblemManagement][ProblemLinkService][BLOCK_RELEASE_LINK]",
  createProblem: "[ProblemManagement][ProblemService][BLOCK_CREATE_PROBLEM]",
  upsertProblem: "[ProblemManagement][ProblemService][BLOCK_UPSERT_PROBLEM]",
  updateProblem: "[ProblemManagement][ProblemService][BLOCK_UPDATE_PROBLEM]",
  changeStatus: "[ProblemManagement][ProblemService][BLOCK_CHANGE_STATUS]",
  softDeleteProblem:
    "[ProblemManagement][ProblemService][BLOCK_SOFT_DELETE_PROBLEM]",
  problemView: "[ProblemManagement][ProblemService][BLOCK_PROBLEM_VIEW]",
  classHierarchy:
    "[ProblemManagement][ProblemClassService][BLOCK_CLASS_HIERARCHY]",
  appendSnapshot:
    "[ProblemManagement][ProblemHistoryService][BLOCK_APPEND_SNAPSHOT]",
  parityNotes: "[ProblemManagement][ProblemService][BLOCK_PARITY_NOTES]",
  commit: "[ProblemManagement][ProblemUnitOfWork][BLOCK_COMMIT]",
  rollback: "[ProblemManagement][ProblemUnitOfWork][BLOCK_ROLLBACK]",
});

// ---------------------------------------------------------------------------
// Parity notes (recorded, never silently "fixed")
// ---------------------------------------------------------------------------

export interface ProblemParityNote {
  readonly id: string;
  readonly note: string;
}

export const PROBLEM_PARITY_NOTES: readonly ProblemParityNote[] = Object.freeze([
  Object.freeze({
    id: "no-status-matrix",
    note: "Document.Проблема has no status transition matrix: the object module only calls ПроверитьЗаполнение(), so every canonical Enum.СтатусыПроблемы value stays reachable and no invented guard is added.",
  }),
  Object.freeze({
    id: "register-key-is-object",
    note: "ПроблемыОснования/ПроблемыРешения are keyed by the source/solution document, so linking an already bound object moves it to the new problem; the form can display several rows for one problem while M-024 rule 2 requires one source and one solution, which this module enforces.",
  }),
  Object.freeze({
    id: "flat-class-catalog",
    note: "Catalog.КлассыПроблем is non-hierarchical in the dump (Hierarchical=false, no attributes); the optional parent hierarchy is the M-024 requirement and starts empty for imported records.",
  }),
  Object.freeze({
    id: "client-form-hidden-name",
    note: "The client-role branch of the document form hides every field except Дата, Номер, Система, Статус, Ответственный, ОписаниеРешенияПроблемы, ОписаниеПроблемы, Комментарий and КлассПроблемы, while the client desktop list displays Наименование and Клиент; the row-scoped read right is authoritative and the module redacts technical/link fields instead of hiding the title.",
  }),
  Object.freeze({
    id: "no-organization-attribute",
    note: "Document.Проблема has no organization attribute; the organization is the responsible employee's organization (M-011) and is projected read-side, never stored on the aggregate.",
  }),
  Object.freeze({
    id: "class-deletion-keeps-references",
    note: "Deleting a problem class only marks it deleted (the dump allows a deletion mark without reference checks); existing problems keep their classId and new assignments require an active class.",
  }),
  Object.freeze({
    id: "no-priority-severity",
    note: "Document.Проблема has no priority or severity attribute; no such field is invented.",
  }),
  Object.freeze({
    id: "posting-writes-no-register",
    note: "Posting=Allow but RegisterRecords is empty, so the Posted flag carries no register side effects; posting is not modelled as a separate workflow.",
  }),
]);

// ---------------------------------------------------------------------------
// Runtime helpers
// ---------------------------------------------------------------------------

export interface ProblemRuntime {
  readonly transactions: ProblemTransactionManager;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly idGenerator: IdGenerator;
  readonly tasks: ProblemTaskPort;
  readonly rfcs: ProblemRfcPort;
  readonly projects: ProblemProjectPort;
  readonly references: ProblemReferencePort;
  readonly employees: ProblemEmployeePort;
  readonly linkAccess: ProblemLinkAccessPort;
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
  throw new ProblemManagementError(
    "PROBLEMMANAGEMENT_INVALID_INPUT",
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

function currentTimestamp(clock: Clock): UtcTimestamp {
  return toUtcTimestamp(clock.now());
}

function nextId(runtime: { readonly idGenerator: IdGenerator }): string {
  return requireId(runtime.idGenerator(), "id");
}

async function runInTransaction<TResult>(
  runtime: { readonly transactions: ProblemTransactionManager },
  operation: (transaction: ProblemTransaction) => Promise<TResult>,
): Promise<TResult> {
  try {
    return await runtime.transactions.run(operation);
  } catch (error) {
    if (error instanceof ProblemManagementError) {
      throw error;
    }
    throw new ProblemManagementError(
      "PROBLEMMANAGEMENT_TRANSACTION_FAILED",
      "The problem transaction failed.",
      { cause: error },
    );
  }
}

// ---------------------------------------------------------------------------
// Actor validation and authorization
// ---------------------------------------------------------------------------

function requireScopeAssignment(
  value: unknown,
  index: number,
): ProblemScopeAssignment {
  const record = requirementRecord(value, `projectAssignments[${index}]`);
  const projectId = requireId(
    record["projectId"],
    "projectAssignments.projectId",
  );
  const scopes: ProblemProjectScope[] = [];
  const rawScopes = record["scopes"];
  if (!Array.isArray(rawScopes)) {
    failInvalid("projectAssignments.scopes", "must be an array.");
  }
  for (const rawScope of rawScopes) {
    if (
      typeof rawScope !== "string" ||
      !PROBLEM_PROJECT_SCOPE_SET.has(rawScope)
    ) {
      failPolicy(
        "projectAssignments.scopes contains a scope outside the canonical M-003 set.",
        "projectAssignments.scopes",
        "scope",
      );
    }
    scopes.push(rawScope as ProblemProjectScope);
  }
  return Object.freeze({ projectId, scopes: Object.freeze(scopes) });
}

function requireActor(value: unknown): ProblemActor {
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
    if (
      typeof permission !== "string" ||
      !PROBLEM_PERMISSION_SET.has(permission)
    ) {
      failPolicy(
        "actor.permissions contains a permission outside the canonical identity set.",
        "actor.permissions",
        "permission",
      );
    }
    permissions.push(permission);
  }
  const assignments: ProblemScopeAssignment[] = [];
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

function actorHasPermission(
  actor: ProblemActor,
  permission: ProblemPermission,
): boolean {
  if (actor.permissions.includes(permission)) {
    return true;
  }
  return actor.roles.some(
    (role) => ROLE_PERMISSIONS[role]?.includes(permission) === true,
  );
}

function actorHasProjectScope(
  actor: ProblemActor,
  projectId: string | null,
): boolean {
  if (projectId === null) {
    return false;
  }
  return (actor.projectAssignments ?? []).some(
    (assignment) =>
      assignment.projectId === projectId && assignment.scopes.length > 0,
  );
}

function canReadProblemForInternal(
  actor: ProblemActor,
  problem: Problem,
): boolean {
  if (actor.kind !== "internal") {
    return false;
  }
  if (actor.employerId !== problem.tenantId) {
    return false;
  }
  return (
    actorHasPermission(actor, "task:read") ||
    actorHasPermission(actor, "task:update")
  );
}

async function problemProjectIds(
  runtime: ProblemRuntime,
  problem: Problem,
): Promise<readonly string[]> {
  const ids = new Set<string>();
  for (const link of [problem.source, problem.solution]) {
    if (link === null) {
      continue;
    }
    const target = await resolveLinkTarget(
      runtime,
      problem.tenantId,
      link.objectKind,
      link.objectId,
    );
    if (target !== null && target.projectId !== null) {
      ids.add(target.projectId);
    }
  }
  return Object.freeze([...ids]);
}

async function canReadProblemViaProject(
  runtime: ProblemRuntime,
  actor: ProblemActor,
  problem: Problem,
): Promise<boolean> {
  if (actor.kind !== "internal" || actor.employerId !== problem.tenantId) {
    return false;
  }
  const projectIds = await problemProjectIds(runtime, problem);
  return projectIds.some((projectId) => actorHasProjectScope(actor, projectId));
}

async function assertCanReadProblem(
  runtime: ProblemRuntime,
  actor: ProblemActor,
  problem: Problem,
): Promise<void> {
  if (actor.kind === "client") {
    // Row isolation: a client may only ever observe its own, non-deleted problem.
    if (problem.clientId !== actor.employerId || problem.isDeleted) {
      failNotFound("problem");
    }
    if (!actorHasPermission(actor, "task:read")) {
      failPolicy("The actor may not read problems.", "permission", "task-read");
    }
    return;
  }
  if (actor.employerId !== problem.tenantId) {
    failNotFound("problem");
  }
  if (canReadProblemForInternal(actor, problem)) {
    return;
  }
  if (await canReadProblemViaProject(runtime, actor, problem)) {
    return;
  }
  failPolicy("The actor may not read problems.", "permission", "task-read");
}

function assertCanCreateProblem(actor: ProblemActor): void {
  if (actor.kind !== "internal") {
    failPolicy(
      "Client actors may not create problems in this API.",
      "permission",
      "client-create",
    );
  }
  if (!actorHasPermission(actor, "task:create")) {
    failPolicy("The actor may not create problems.", "permission", "task-create");
  }
}

function assertCanWriteProblem(actor: ProblemActor, problem: Problem): void {
  if (actor.kind !== "internal") {
    failPolicy(
      "Client actors may not modify problems in this API.",
      "permission",
      "problem-write",
    );
  }
  if (actor.employerId !== problem.tenantId) {
    failNotFound("problem");
  }
  if (problem.isDeleted) {
    failPolicy(
      "A soft-deleted problem cannot be modified.",
      "problemId",
      "problem-deleted",
    );
  }
  if (!actorHasPermission(actor, "task:update")) {
    failPolicy("The actor may not modify problems.", "permission", "task-update");
  }
}

function assertCanChangeOwner(actor: ProblemActor): void {
  if (!actorHasPermission(actor, "task:assign")) {
    failPolicy(
      "Changing the responsible employee requires task:assign.",
      "permission",
      "task-assign",
    );
  }
}

function assertCanReadClasses(actor: ProblemActor): void {
  if (actor.kind !== "internal") {
    failPolicy(
      "The problem-class taxonomy is internal master data.",
      "permission",
      "client-classes",
    );
  }
  if (
    !actorHasPermission(actor, "task:read") &&
    !actorHasPermission(actor, "task:update")
  ) {
    failPolicy(
      "The actor may not read problem classes.",
      "permission",
      "task-read",
    );
  }
}

function assertCanManageClasses(
  actor: ProblemActor,
  permission: "task:create" | "task:update",
): void {
  if (actor.kind !== "internal") {
    failPolicy(
      "The problem-class taxonomy is internal master data.",
      "permission",
      "client-classes",
    );
  }
  if (!actorHasPermission(actor, permission)) {
    failPolicy(
      "The actor may not manage problem classes.",
      "permission",
      permission,
    );
  }
}

function assertHistoryVisible(actor: ProblemActor): void {
  if (actor.kind !== "internal") {
    failPolicy(
      "Problem history is not exposed to client actors.",
      "permission",
      "client-history",
    );
  }
}

// ---------------------------------------------------------------------------
// Link target resolution
// ---------------------------------------------------------------------------

interface ResolvedProblemLinkTarget {
  readonly objectKind: ProblemLinkObjectKind;
  readonly objectId: string;
  readonly clientId: string;
  readonly systemId: string | null;
  readonly projectId: string | null;
}

async function resolveLinkTarget(
  runtime: ProblemRuntime,
  tenantId: string,
  objectKind: ProblemLinkObjectKind,
  objectId: string,
): Promise<ResolvedProblemLinkTarget | null> {
  if (objectKind === "task") {
    const task = await runtime.tasks.get({ tenantId, taskId: objectId });
    return task === null
      ? null
      : Object.freeze({
          objectKind,
          objectId: task.taskId,
          clientId: task.clientId,
          systemId: task.systemId,
          projectId: task.projectId,
        });
  }
  if (objectKind === "rfc") {
    const rfc = await runtime.rfcs.get({ tenantId, rfcId: objectId });
    return rfc === null
      ? null
      : Object.freeze({
          objectKind,
          objectId: rfc.rfcId,
          clientId: rfc.clientId,
          systemId: rfc.systemId,
          projectId: rfc.projectId,
        });
  }
  const project = await runtime.projects.get({ tenantId, projectId: objectId });
  return project === null
    ? null
    : Object.freeze({
        objectKind,
        objectId: project.projectId,
        clientId: project.clientId,
        systemId: project.systemId,
        projectId: project.projectId,
      });
}

async function resolveOwnerOrganization(
  runtime: ProblemRuntime,
  tenantId: string,
  ownerEmployeeId: string,
): Promise<string | null> {
  const employee = await runtime.employees.get({
    tenantId,
    employeeId: ownerEmployeeId,
  });
  return employee?.organizationId ?? null;
}

// ---------------------------------------------------------------------------
// Aggregate projections
// ---------------------------------------------------------------------------

function linkOf(value: ProblemObjectLink | null): ProblemObjectLink | null {
  if (value === null) {
    return null;
  }
  return Object.freeze({
    objectKind: value.objectKind,
    objectId: value.objectId,
    linkedAt: value.linkedAt,
    linkedBy: value.linkedBy,
  });
}

export function problemSnapshotOf(problem: Problem): ProblemSnapshot {
  return Object.freeze({
    number: problem.number,
    sourceUuid: problem.sourceUuid,
    name: problem.name,
    description: problem.description,
    solutionDescription: problem.solutionDescription,
    comment: problem.comment,
    systemId: problem.systemId,
    ownerEmployeeId: problem.ownerEmployeeId,
    clientId: problem.clientId,
    classId: problem.classId,
    status: problem.status,
    source: linkOf(problem.source),
    solution: linkOf(problem.solution),
    isDeleted: problem.isDeleted,
  });
}

export function problemLinkView(
  link: ProblemObjectLink | null,
): ProblemObjectLinkView | null {
  if (link === null) {
    return null;
  }
  return Object.freeze({
    objectKind: link.objectKind,
    objectId: link.objectId,
    linkedAt: link.linkedAt,
    linkedBy: link.linkedBy,
  });
}

// START_CONTRACT: buildProblemView
// INPUTS: A validated actor, a repository-loaded problem and the owner organization resolved from
//         the M-011 employee port (null when unknown).
// OUTPUTS: Frozen permission-projected view; client actors receive no client id, migration UUID,
//          source/solution links, version or deletion fields and every withheld field is named in
//          redactedFields.
// ERRORS: None; authorization happened before projection.
// END_CONTRACT: buildProblemView
// START_BLOCK_PROBLEM_VIEW
export function buildProblemView(
  actor: ProblemActor,
  problem: Problem,
  ownerOrganizationId: string | null,
): ProblemView {
  const redacted: string[] = [];
  const internalFields: {
    -readonly [TKey in keyof ProblemView]?: ProblemView[TKey];
  } = {};
  if (actor.kind === "client") {
    redacted.push(
      "clientId",
      "sourceUuid",
      "source",
      "solution",
      "version",
      "isDeleted",
      "deletedAt",
      "updatedAt",
    );
  } else {
    internalFields.clientId = problem.clientId;
    if (problem.sourceUuid !== null) {
      internalFields.sourceUuid = problem.sourceUuid;
    }
    if (problem.source !== null) {
      internalFields.source = problemLinkView(problem.source) as ProblemObjectLinkView;
    }
    if (problem.solution !== null) {
      internalFields.solution = problemLinkView(problem.solution) as ProblemObjectLinkView;
    }
    internalFields.version = problem.version.toString();
    internalFields.isDeleted = problem.isDeleted;
    if (problem.deletedAt !== null) {
      internalFields.deletedAt = problem.deletedAt;
    }
    internalFields.updatedAt = problem.updatedAt;
  }
  return Object.freeze({
    id: problem.id,
    number: problem.number,
    name: problem.name,
    description: problem.description,
    solutionDescription: problem.solutionDescription,
    comment: problem.comment,
    status: problem.status,
    classId: problem.classId,
    systemId: problem.systemId,
    ownerEmployeeId: problem.ownerEmployeeId,
    ownerOrganizationId,
    createdAt: problem.createdAt,
    ...internalFields,
    redactedFields: Object.freeze(redacted),
  });
}
// END_BLOCK_PROBLEM_VIEW

async function projectProblem(
  runtime: ProblemRuntime,
  actor: ProblemActor,
  problem: Problem,
): Promise<ProblemView> {
  const ownerOrganizationId = await resolveOwnerOrganization(
    runtime,
    problem.tenantId,
    problem.ownerEmployeeId,
  );
  logSafely(
    runtime.logger,
    "info",
    `${PROBLEM_LOG_MARKERS.problemView} Problem projected.`,
  );
  return buildProblemView(actor, problem, ownerOrganizationId);
}

async function loadProblem(
  transaction: ProblemTransaction,
  problemId: string,
): Promise<Problem> {
  const problem = await transaction.problems.findById(problemId);
  if (problem === null) {
    failNotFound("problem");
  }
  return problem;
}

async function loadProblemClass(
  transaction: ProblemTransaction,
  classId: string,
): Promise<ProblemClass> {
  const record = await transaction.classes.findById(classId);
  if (record === null) {
    failNotFound("problem class");
  }
  return record;
}

function requireActiveClass(record: ProblemClass, tenantId: string): ProblemClass {
  if (record.tenantId !== tenantId) {
    failNotFound("problem class");
  }
  if (record.isDeleted) {
    failUnknownReference("classId", "active problem class");
  }
  return record;
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

export interface ProblemHistoryAppendRequest {
  readonly transaction: ProblemTransaction;
  readonly problem: Problem;
  readonly operation: ProblemWriteOperation;
  readonly actorId: string;
  readonly occurredAt: UtcTimestamp;
  readonly before: ProblemSnapshot | null;
  readonly statusBefore: ProblemStatus | null;
}

export interface ProblemLinkHistoryAppendRequest {
  readonly transaction: ProblemTransaction;
  readonly problem: Problem;
  readonly linkKind: ProblemLinkKind;
  readonly change: ProblemLinkChange;
  readonly previous: ProblemObjectLink | null;
  readonly next: ProblemObjectLink | null;
  readonly actorId: string;
  readonly occurredAt: UtcTimestamp;
}

export interface ProblemHistoryWriter {
  readonly appendProblem: (
    request: ProblemHistoryAppendRequest,
  ) => Promise<ProblemHistoryEntry>;
  readonly appendLink: (
    request: ProblemLinkHistoryAppendRequest,
  ) => Promise<ProblemLinkHistoryEntry>;
}

export interface ProblemHistoryReader {
  readonly listHistory: (
    actor: ProblemActor,
    problemId: string,
  ) => Promise<readonly ProblemHistoryEntry[]>;
  readonly listLinkHistory: (
    actor: ProblemActor,
    problemId: string,
  ) => Promise<readonly ProblemLinkHistoryEntry[]>;
}

export interface ProblemHistoryService
  extends ProblemHistoryReader,
    ProblemHistoryWriter {}

// START_CONTRACT: createProblemHistoryWriter
// INPUTS: Injected clock, logger and id generator.
// OUTPUTS: Append-only problem snapshots (one per committed write) and link replacement history,
//          both revision-numbered inside the caller's transaction.
// ERRORS: Repository errors surface through the transaction wrapper; no domain error is invented.
// END_CONTRACT: createProblemHistoryWriter
export function createProblemHistoryWriter(options: {
  readonly logger: DatabaseLogger;
  readonly idGenerator: IdGenerator;
}): ProblemHistoryWriter {
  const logger = resolveLogger(options.logger);
  const runtime = Object.freeze({
    idGenerator: resolveIdGenerator(options.idGenerator),
  });

  const appendProblem = async (
    request: ProblemHistoryAppendRequest,
  ): Promise<ProblemHistoryEntry> => {
    const existing = await request.transaction.history.listByProblem(
      request.problem.tenantId,
      request.problem.id,
    );
    const entry: ProblemHistoryEntry = Object.freeze({
      id: nextId(runtime),
      tenantId: request.problem.tenantId,
      problemId: request.problem.id,
      revision: existing.length + 1,
      version: request.problem.version,
      operation: request.operation,
      actorId: request.actorId,
      occurredAt: request.occurredAt,
      statusBefore: request.statusBefore,
      statusAfter: request.problem.status,
      before: request.before,
      after: problemSnapshotOf(request.problem),
    });
    await request.transaction.history.append(entry);
    logSafely(
      logger,
      "info",
      `${PROBLEM_LOG_MARKERS.appendSnapshot} Problem history snapshot appended.`,
    );
    return entry;
  };

  const appendLink = async (
    request: ProblemLinkHistoryAppendRequest,
  ): Promise<ProblemLinkHistoryEntry> => {
    const existing = await request.transaction.linkHistory.listByProblem(
      request.problem.tenantId,
      request.problem.id,
    );
    const entry: ProblemLinkHistoryEntry = Object.freeze({
      id: nextId(runtime),
      tenantId: request.problem.tenantId,
      problemId: request.problem.id,
      revision: existing.length + 1,
      linkKind: request.linkKind,
      change: request.change,
      previous: linkOf(request.previous),
      next: linkOf(request.next),
      actorId: request.actorId,
      occurredAt: request.occurredAt,
      version: request.problem.version,
    });
    await request.transaction.linkHistory.append(entry);
    logSafely(
      logger,
      "info",
      `${PROBLEM_LOG_MARKERS.appendSnapshot} Problem link history appended.`,
    );
    return entry;
  };

  return Object.freeze({ appendProblem, appendLink });
}

// START_CONTRACT: createProblemHistoryReader
// INPUTS: The runtime (transactions and reference ports) used to authorize reads.
// OUTPUTS: Authorized problem snapshot and link replacement history readers; clients are refused.
// ERRORS: PROBLEMMANAGEMENT_POLICY_VIOLATION for client actors, NOT_FOUND for unknown problems and
//         the usual read authorization errors.
// END_CONTRACT: createProblemHistoryReader
export function createProblemHistoryReader(
  runtime: ProblemRuntime,
): ProblemHistoryReader {
  const listHistory = async (
    actor: ProblemActor,
    problemId: string,
  ): Promise<readonly ProblemHistoryEntry[]> => {
    const exactActor = requireActor(actor);
    assertHistoryVisible(exactActor);
    const exactProblemId = requireId(problemId, "problemId");
    return runInTransaction(runtime, async (transaction) => {
      const problem = await loadProblem(transaction, exactProblemId);
      await assertCanReadProblem(runtime, exactActor, problem);
      return transaction.history.listByProblem(problem.tenantId, problem.id);
    });
  };

  const listLinkHistory = async (
    actor: ProblemActor,
    problemId: string,
  ): Promise<readonly ProblemLinkHistoryEntry[]> => {
    const exactActor = requireActor(actor);
    assertHistoryVisible(exactActor);
    const exactProblemId = requireId(problemId, "problemId");
    return runInTransaction(runtime, async (transaction) => {
      const problem = await loadProblem(transaction, exactProblemId);
      await assertCanReadProblem(runtime, exactActor, problem);
      return transaction.linkHistory.listByProblem(problem.tenantId, problem.id);
    });
  };

  return Object.freeze({ listHistory, listLinkHistory });
}

// ---------------------------------------------------------------------------
// Problem-class taxonomy
// ---------------------------------------------------------------------------

export interface ProblemClassService {
  readonly createClass: (
    actor: ProblemActor,
    input: CreateProblemClassInput,
  ) => Promise<ProblemClassWriteResult>;
  readonly updateClass: (
    actor: ProblemActor,
    input: UpdateProblemClassInput,
  ) => Promise<ProblemClassWriteResult>;
  readonly getClass: (
    actor: ProblemActor,
    classId: string,
  ) => Promise<ProblemClassView>;
  readonly listClasses: (
    actor: ProblemActor,
    options?: ListProblemClassesOptions,
  ) => Promise<readonly ProblemClassView[]>;
  readonly softDeleteClass: (
    actor: ProblemActor,
    input: SoftDeleteProblemClassInput,
  ) => Promise<ProblemClassWriteResult>;
}

function classById(
  classes: readonly ProblemClass[],
): ReadonlyMap<string, ProblemClass> {
  return new Map(classes.map((record) => [record.id, record]));
}

function classChain(
  record: ProblemClass,
  byId: ReadonlyMap<string, ProblemClass>,
): readonly ProblemClass[] {
  const chain: ProblemClass[] = [record];
  const seen = new Set<string>([record.id]);
  let cursor = record.parentId;
  while (cursor !== null) {
    if (seen.has(cursor)) {
      failClassCycle();
    }
    seen.add(cursor);
    const parent = byId.get(cursor);
    if (parent === undefined) {
      failUnknownReference("parentId", "problem class");
    }
    chain.unshift(parent);
    cursor = parent.parentId;
  }
  return Object.freeze(chain);
}

export function buildProblemClassView(
  record: ProblemClass,
  byId: ReadonlyMap<string, ProblemClass>,
): ProblemClassView {
  const chain = classChain(record, byId);
  return Object.freeze({
    id: record.id,
    code: record.code,
    name: record.name,
    parentId: record.parentId,
    depth: chain.length - 1,
    path: Object.freeze(chain.map((entry) => entry.id)),
    version: record.version.toString(),
    isDeleted: record.isDeleted,
    createdAt: record.createdAt,
    ...(record.updatedAt === null ? {} : { updatedAt: record.updatedAt }),
  });
}

// START_CONTRACT: assertNoClassCycle
// INPUTS: The transaction, tenant, the class being edited (null on create) and the requested parent.
// OUTPUTS: Nothing when the parent chain is acyclic; typed failures otherwise.
// ERRORS: PROBLEMMANAGEMENT_CLASS_HIERARCHY_CYCLE for self/descendant/cyclic parents,
//         PROBLEMMANAGEMENT_UNKNOWN_REFERENCE for a missing or foreign parent.
// END_CONTRACT: assertNoClassCycle
// START_BLOCK_CLASS_HIERARCHY
async function assertNoClassCycle(
  transaction: ProblemTransaction,
  tenantId: string,
  classId: string | null,
  parentId: string | null,
): Promise<void> {
  if (parentId === null) {
    return;
  }
  if (classId !== null && parentId === classId) {
    failClassCycle();
  }
  const seen = new Set<string>();
  let cursor: string | null = parentId;
  while (cursor !== null) {
    if (classId !== null && cursor === classId) {
      failClassCycle();
    }
    if (seen.has(cursor)) {
      // A pre-existing cycle in stored data fails closed instead of looping forever.
      failClassCycle();
    }
    seen.add(cursor);
    const parent = await transaction.classes.findById(cursor);
    if (parent === null || parent.tenantId !== tenantId) {
      failUnknownReference("parentId", "problem class");
    }
    cursor = parent.parentId;
  }
}
// END_BLOCK_CLASS_HIERARCHY

// START_CONTRACT: createProblemClassService
// INPUTS: The runtime (transactions, clock, logger, id generator) and the canonical task
//         permissions on the actor.
// OUTPUTS: Class create/update/read/list/soft-delete with unique code, 25-character name and an
//          optional cycle-safe hierarchy.
// ERRORS: PROBLEMMANAGEMENT_* typed errors, including CLASS_HIERARCHY_CYCLE and VERSION_CONFLICT.
// END_CONTRACT: createProblemClassService
export function createProblemClassService(
  runtime: ProblemRuntime,
): ProblemClassService {
  const createClass = async (
    actor: ProblemActor,
    input: CreateProblemClassInput,
  ): Promise<ProblemClassWriteResult> => {
    const exactActor = requireActor(actor);
    assertCanManageClasses(exactActor, "task:create");
    const record = requirementRecord(input, "input");
    const code = requireClassCode(record["code"]);
    const name = requireClassName(record["name"]);
    const parentId = nullableId(record["parentId"], "parentId");
    return runInTransaction(runtime, async (transaction) => {
      const tenantId = exactActor.employerId;
      const duplicate = await transaction.classes.findByCode(tenantId, code);
      if (duplicate !== null) {
        failDuplicateClassCode();
      }
      await assertNoClassCycle(transaction, tenantId, null, parentId);
      const now = currentTimestamp(runtime.clock);
      const created: ProblemClass = Object.freeze({
        id: nextId(runtime),
        tenantId,
        code,
        name,
        parentId,
        version: 1n,
        isDeleted: false,
        deletedAt: null,
        deletedBy: null,
        createdAt: now,
        updatedAt: null,
      });
      await transaction.classes.insert(created);
      logSafely(
        runtime.logger,
        "info",
        `${PROBLEM_LOG_MARKERS.classHierarchy} Problem class created.`,
      );
      const all = await transaction.classes.listByTenant(tenantId);
      return Object.freeze({
        problemClass: buildProblemClassView(created, classById(all)),
      });
    });
  };

  const updateClass = async (
    actor: ProblemActor,
    input: UpdateProblemClassInput,
  ): Promise<ProblemClassWriteResult> => {
    const exactActor = requireActor(actor);
    assertCanManageClasses(exactActor, "task:update");
    const record = requirementRecord(input, "input");
    const classId = requireId(record["classId"], "classId");
    const expectedVersion = requireExpectedVersion(record["expectedVersion"]);
    return runInTransaction(runtime, async (transaction) => {
      const existing = await loadProblemClass(transaction, classId);
      if (existing.tenantId !== exactActor.employerId) {
        failNotFound("problem class");
      }
      if (existing.isDeleted) {
        failPolicy(
          "A soft-deleted problem class cannot be modified.",
          "classId",
          "class-deleted",
        );
      }
      if (existing.version !== expectedVersion) {
        failVersionConflict("problem class", expectedVersion, existing.version);
      }
      const code = has(record, "code")
        ? requireClassCode(record["code"])
        : existing.code;
      const name = has(record, "name")
        ? requireClassName(record["name"])
        : existing.name;
      const parentId = has(record, "parentId")
        ? nullableId(record["parentId"], "parentId")
        : existing.parentId;
      if (code !== existing.code) {
        const duplicate = await transaction.classes.findByCode(
          existing.tenantId,
          code,
        );
        if (duplicate !== null && duplicate.id !== existing.id) {
          failDuplicateClassCode();
        }
      }
      if (parentId !== existing.parentId) {
        await assertNoClassCycle(
          transaction,
          existing.tenantId,
          existing.id,
          parentId,
        );
      }
      const now = currentTimestamp(runtime.clock);
      const updated: ProblemClass = Object.freeze({
        ...existing,
        code,
        name,
        parentId,
        version: existing.version + 1n,
        updatedAt: now,
      });
      await transaction.classes.save(updated, existing.version);
      logSafely(
        runtime.logger,
        "info",
        `${PROBLEM_LOG_MARKERS.classHierarchy} Problem class updated.`,
      );
      const all = await transaction.classes.listByTenant(existing.tenantId);
      return Object.freeze({
        problemClass: buildProblemClassView(updated, classById(all)),
      });
    });
  };

  const getClass = async (
    actor: ProblemActor,
    classId: string,
  ): Promise<ProblemClassView> => {
    const exactActor = requireActor(actor);
    assertCanReadClasses(exactActor);
    const exactClassId = requireId(classId, "classId");
    return runInTransaction(runtime, async (transaction) => {
      const record = await loadProblemClass(transaction, exactClassId);
      if (record.tenantId !== exactActor.employerId) {
        failNotFound("problem class");
      }
      const all = await transaction.classes.listByTenant(record.tenantId);
      return buildProblemClassView(record, classById(all));
    });
  };

  const listClasses = async (
    actor: ProblemActor,
    options: ListProblemClassesOptions = {},
  ): Promise<readonly ProblemClassView[]> => {
    const exactActor = requireActor(actor);
    assertCanReadClasses(exactActor);
    const includeDeleted =
      options.includeDeleted === undefined
        ? false
        : requireBoolean(options.includeDeleted, "includeDeleted");
    return runInTransaction(runtime, async (transaction) => {
      const all = await transaction.classes.listByTenant(exactActor.employerId);
      const byId = classById(all);
      const visible = all.filter(
        (record) => includeDeleted || !record.isDeleted,
      );
      visible.sort((left, right) => {
        const leftRoot = left.parentId === null;
        const rightRoot = right.parentId === null;
        if (leftRoot !== rightRoot) {
          return leftRoot ? -1 : 1;
        }
        return left.code.localeCompare(right.code);
      });
      return Object.freeze(
        visible.map((record) => buildProblemClassView(record, byId)),
      );
    });
  };

  const softDeleteClass = async (
    actor: ProblemActor,
    input: SoftDeleteProblemClassInput,
  ): Promise<ProblemClassWriteResult> => {
    const exactActor = requireActor(actor);
    assertCanManageClasses(exactActor, "task:update");
    const record = requirementRecord(input, "input");
    const classId = requireId(record["classId"], "classId");
    const expectedVersion = requireExpectedVersion(record["expectedVersion"]);
    return runInTransaction(runtime, async (transaction) => {
      const existing = await loadProblemClass(transaction, classId);
      if (existing.tenantId !== exactActor.employerId) {
        failNotFound("problem class");
      }
      if (existing.isDeleted) {
        const all = await transaction.classes.listByTenant(existing.tenantId);
        return Object.freeze({
          problemClass: buildProblemClassView(existing, classById(all)),
        });
      }
      if (existing.version !== expectedVersion) {
        failVersionConflict("problem class", expectedVersion, existing.version);
      }
      const now = currentTimestamp(runtime.clock);
      const deleted: ProblemClass = Object.freeze({
        ...existing,
        isDeleted: true,
        deletedAt: now,
        deletedBy: exactActor.id,
        version: existing.version + 1n,
        updatedAt: now,
      });
      await transaction.classes.save(deleted, existing.version);
      logSafely(
        runtime.logger,
        "info",
        `${PROBLEM_LOG_MARKERS.classHierarchy} Problem class soft-deleted.`,
      );
      const all = await transaction.classes.listByTenant(existing.tenantId);
      return Object.freeze({
        problemClass: buildProblemClassView(deleted, classById(all)),
      });
    });
  };

  return Object.freeze({
    createClass,
    updateClass,
    getClass,
    listClasses,
    softDeleteClass,
  });
}

// ---------------------------------------------------------------------------
// Problem content validation
// ---------------------------------------------------------------------------

interface ProblemContent {
  readonly number: string;
  readonly sourceUuid: string | null;
  readonly name: string;
  readonly description: string;
  readonly solutionDescription: string;
  readonly comment: string;
  readonly systemId: string;
  readonly ownerEmployeeId: string;
  readonly clientId: string;
  readonly classId: string;
  readonly status: ProblemStatus;
}

function readProblemContent(record: Record<string, unknown>): ProblemContent {
  return Object.freeze({
    number: requireNumber(record["number"]),
    sourceUuid: nullableSourceUuid(record["sourceUuid"]),
    name: requireName(record["name"]),
    description: optionalText(record["description"], "description"),
    solutionDescription: optionalText(
      record["solutionDescription"],
      "solutionDescription",
    ),
    comment: optionalText(record["comment"], "comment"),
    systemId: requireId(record["systemId"], "systemId"),
    ownerEmployeeId: requireId(record["ownerEmployeeId"], "ownerEmployeeId"),
    clientId: requireId(record["clientId"], "clientId"),
    classId: requireId(record["classId"], "classId"),
    status: requireProblemStatus(record["status"]),
  });
}

function readUpdatedContent(
  existing: Problem,
  record: Record<string, unknown>,
): ProblemContent {
  return Object.freeze({
    number: existing.number,
    sourceUuid: has(record, "sourceUuid")
      ? nullableSourceUuid(record["sourceUuid"])
      : existing.sourceUuid,
    name: has(record, "name") ? requireName(record["name"]) : existing.name,
    description: has(record, "description")
      ? optionalText(record["description"], "description")
      : existing.description,
    solutionDescription: has(record, "solutionDescription")
      ? optionalText(record["solutionDescription"], "solutionDescription")
      : existing.solutionDescription,
    comment: has(record, "comment")
      ? optionalText(record["comment"], "comment")
      : existing.comment,
    systemId: has(record, "systemId")
      ? requireId(record["systemId"], "systemId")
      : existing.systemId,
    ownerEmployeeId: has(record, "ownerEmployeeId")
      ? requireId(record["ownerEmployeeId"], "ownerEmployeeId")
      : existing.ownerEmployeeId,
    clientId: has(record, "clientId")
      ? requireId(record["clientId"], "clientId")
      : existing.clientId,
    classId: has(record, "classId")
      ? requireId(record["classId"], "classId")
      : existing.classId,
    status: existing.status,
  });
}

function sameProblemContent(
  problem: Problem,
  content: ProblemContent,
): boolean {
  return (
    problem.number === content.number &&
    problem.sourceUuid === content.sourceUuid &&
    problem.name === content.name &&
    problem.description === content.description &&
    problem.solutionDescription === content.solutionDescription &&
    problem.comment === content.comment &&
    problem.systemId === content.systemId &&
    problem.ownerEmployeeId === content.ownerEmployeeId &&
    problem.clientId === content.clientId &&
    problem.classId === content.classId &&
    problem.status === content.status
  );
}

async function assertProblemReferences(
  runtime: ProblemRuntime,
  transaction: ProblemTransaction,
  tenantId: string,
  content: ProblemContent,
): Promise<void> {
  const problemClass = await transaction.classes.findById(content.classId);
  if (problemClass === null) {
    failUnknownReference("classId", "problem class");
  }
  requireActiveClass(problemClass, tenantId);
  if (
    !(await runtime.references.exists({
      tenantId,
      kind: "counterparty",
      id: content.clientId,
    }))
  ) {
    failUnknownReference("clientId", "counterparty");
  }
  if (
    !(await runtime.references.exists({
      tenantId,
      kind: "system",
      id: content.systemId,
    }))
  ) {
    failUnknownReference("systemId", "system");
  }
  const employee = await runtime.employees.get({
    tenantId,
    employeeId: content.ownerEmployeeId,
  });
  if (employee === null || !employee.isActive) {
    failUnknownReference("ownerEmployeeId", "active employee");
  }
}

interface ProblemListFilter {
  readonly includeDeleted: boolean;
  readonly status: ProblemStatus | null;
  readonly classId: string | null;
  readonly clientId: string | null;
  readonly systemId: string | null;
}

function readListFilter(options: ListProblemsOptions): ProblemListFilter {
  const record = requirementRecord(options, "options");
  return Object.freeze({
    includeDeleted:
      record["includeDeleted"] === undefined
        ? false
        : requireBoolean(record["includeDeleted"], "includeDeleted"),
    status:
      record["status"] === undefined || record["status"] === null
        ? null
        : requireProblemStatus(record["status"], "status"),
    classId:
      record["classId"] === undefined || record["classId"] === null
        ? null
        : requireId(record["classId"], "classId"),
    clientId:
      record["clientId"] === undefined || record["clientId"] === null
        ? null
        : requireId(record["clientId"], "clientId"),
    systemId:
      record["systemId"] === undefined || record["systemId"] === null
        ? null
        : requireId(record["systemId"], "systemId"),
  });
}

function matchesFilter(problem: Problem, filter: ProblemListFilter): boolean {
  if (filter.status !== null && problem.status !== filter.status) {
    return false;
  }
  if (filter.classId !== null && problem.classId !== filter.classId) {
    return false;
  }
  if (filter.clientId !== null && problem.clientId !== filter.clientId) {
    return false;
  }
  if (filter.systemId !== null && problem.systemId !== filter.systemId) {
    return false;
  }
  if (!filter.includeDeleted && problem.isDeleted) {
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Status lifecycle validation
// ---------------------------------------------------------------------------

export interface ProblemStatusDecision {
  readonly status: ProblemStatus;
  readonly changed: boolean;
}

// START_CONTRACT: validateProblemStatusTransition
// INPUTS: The current canonical status (null on create) and the requested status value.
// OUTPUTS: The accepted canonical status and whether it differs from the current one.
// ERRORS: PROBLEMMANAGEMENT_INVALID_TRANSITION for any value outside Enum.СтатусыПроблемы.
// INVARIANTS: the dump has no transition matrix, so every canonical value is reachable; only the
//             four canonical names are ever accepted.
// END_CONTRACT: validateProblemStatusTransition
// START_BLOCK_VALIDATE_STATUS
export function validateProblemStatusTransition(
  current: ProblemStatus | null,
  next: unknown,
): ProblemStatusDecision {
  if (!isProblemStatus(next)) {
    failInvalidTransition();
  }
  return Object.freeze({
    status: next,
    changed: current === null || current !== next,
  });
}
// END_BLOCK_VALIDATE_STATUS

// ---------------------------------------------------------------------------
// Problem service
// ---------------------------------------------------------------------------

export interface ProblemService {
  readonly createProblem: (
    actor: ProblemActor,
    input: CreateProblemInput,
  ) => Promise<ProblemWriteResult>;
  readonly upsertProblem: (
    actor: ProblemActor,
    input: UpsertProblemInput,
  ) => Promise<ProblemUpsertResult>;
  readonly updateProblem: (
    actor: ProblemActor,
    input: UpdateProblemInput,
  ) => Promise<ProblemWriteResult>;
  readonly changeStatus: (
    actor: ProblemActor,
    input: ChangeProblemStatusInput,
  ) => Promise<ProblemWriteResult>;
  readonly getProblem: (
    actor: ProblemActor,
    problemId: string,
  ) => Promise<ProblemView>;
  readonly listProblems: (
    actor: ProblemActor,
    options?: ListProblemsOptions,
  ) => Promise<readonly ProblemView[]>;
  readonly softDeleteProblem: (
    actor: ProblemActor,
    input: SoftDeleteProblemInput,
  ) => Promise<ProblemWriteResult>;
}

// START_CONTRACT: createProblemService
// INPUTS: The runtime and the history writer.
// OUTPUTS: Create/upsert/update/status/read/list/soft-delete over one transaction with one history
//          snapshot per committed write.
// ERRORS: PROBLEMMANAGEMENT_* typed errors; clients are read-only and row-scoped.
// END_CONTRACT: createProblemService
function createProblemService(
  runtime: ProblemRuntime,
  history: ProblemHistoryWriter,
): ProblemService {
  const createProblem = async (
    actor: ProblemActor,
    input: CreateProblemInput,
  ): Promise<ProblemWriteResult> => {
    const exactActor = requireActor(actor);
    assertCanCreateProblem(exactActor);
    const record = requirementRecord(input, "input");
    const content = readProblemContent(record);
    return runInTransaction(runtime, async (transaction) => {
      const tenantId = exactActor.employerId;
      await assertProblemReferences(runtime, transaction, tenantId, content);
      const duplicate = await transaction.problems.findByNumber(
        tenantId,
        content.number,
      );
      if (duplicate !== null) {
        failDuplicateSource();
      }
      if (content.sourceUuid !== null) {
        const duplicateUuid = await transaction.problems.findBySourceUuid(
          tenantId,
          content.sourceUuid,
        );
        if (duplicateUuid !== null) {
          failDuplicateSource();
        }
      }
      const now = currentTimestamp(runtime.clock);
      const problem: Problem = Object.freeze({
        id: nextId(runtime),
        tenantId,
        ...content,
        source: null,
        solution: null,
        version: 1n,
        isDeleted: false,
        deletedAt: null,
        deletedBy: null,
        createdAt: now,
        updatedAt: now,
      });
      await transaction.problems.insert(problem);
      const entry = await history.appendProblem({
        transaction,
        problem,
        operation: "create",
        actorId: exactActor.id,
        occurredAt: now,
        before: null,
        statusBefore: null,
      });
      logSafely(
        runtime.logger,
        "info",
        `${PROBLEM_LOG_MARKERS.createProblem} Problem created.`,
      );
      return Object.freeze({
        problem: await projectProblem(runtime, exactActor, problem),
        history: entry,
        linkHistory: Object.freeze([]),
      });
    });
  };

  const upsertProblem = async (
    actor: ProblemActor,
    input: UpsertProblemInput,
  ): Promise<ProblemUpsertResult> => {
    const exactActor = requireActor(actor);
    if (exactActor.kind !== "internal") {
      failPolicy(
        "Client actors may not upsert problems in this API.",
        "permission",
        "client-upsert",
      );
    }
    const record = requirementRecord(input, "input");
    const content = readProblemContent(record);
    const expectedVersion = nullishExpectedVersion(record["expectedVersion"]);
    return runInTransaction(runtime, async (transaction) => {
      const tenantId = exactActor.employerId;
      await assertProblemReferences(runtime, transaction, tenantId, content);
      const byNumber = await transaction.problems.findByNumber(
        tenantId,
        content.number,
      );
      const byUuid =
        content.sourceUuid === null
          ? null
          : await transaction.problems.findBySourceUuid(
              tenantId,
              content.sourceUuid,
            );
      if (
        byNumber !== null &&
        byUuid !== null &&
        byNumber.id !== byUuid.id
      ) {
        failDuplicateSource();
      }
      const existing = byNumber ?? byUuid;
      const now = currentTimestamp(runtime.clock);
      if (existing === null) {
        if (!actorHasPermission(exactActor, "task:create")) {
          failPolicy(
            "The actor may not create problems.",
            "permission",
            "task-create",
          );
        }
        const problem: Problem = Object.freeze({
          id: nextId(runtime),
          tenantId,
          ...content,
          source: null,
          solution: null,
          version: 1n,
          isDeleted: false,
          deletedAt: null,
          deletedBy: null,
          createdAt: now,
          updatedAt: now,
        });
        await transaction.problems.insert(problem);
        const entry = await history.appendProblem({
          transaction,
          problem,
          operation: "upsert",
          actorId: exactActor.id,
          occurredAt: now,
          before: null,
          statusBefore: null,
        });
        logSafely(
          runtime.logger,
          "info",
          `${PROBLEM_LOG_MARKERS.upsertProblem} Problem created by upsert.`,
        );
        return Object.freeze({
          problem: await projectProblem(runtime, exactActor, problem),
          created: true,
          changed: true,
          history: entry,
        });
      }
      if (!actorHasPermission(exactActor, "task:update")) {
        failPolicy(
          "The actor may not modify problems.",
          "permission",
          "task-update",
        );
      }
      if (existing.isDeleted) {
        failPolicy(
          "A soft-deleted problem cannot be upserted.",
          "problemId",
          "problem-deleted",
        );
      }
      if (expectedVersion !== null && existing.version !== expectedVersion) {
        failVersionConflict("problem", expectedVersion, existing.version);
      }
      if (sameProblemContent(existing, content)) {
        logSafely(
          runtime.logger,
          "info",
          `${PROBLEM_LOG_MARKERS.upsertProblem} Problem upsert was a no-op.`,
        );
        return Object.freeze({
          problem: await projectProblem(runtime, exactActor, existing),
          created: false,
          changed: false,
          history: null,
        });
      }
      const updated: Problem = Object.freeze({
        ...existing,
        ...content,
        version: existing.version + 1n,
        updatedAt: now,
      });
      await transaction.problems.save(updated, existing.version);
      const entry = await history.appendProblem({
        transaction,
        problem: updated,
        operation: "upsert",
        actorId: exactActor.id,
        occurredAt: now,
        before: problemSnapshotOf(existing),
        statusBefore: existing.status,
      });
      logSafely(
        runtime.logger,
        "info",
        `${PROBLEM_LOG_MARKERS.upsertProblem} Problem updated by upsert.`,
      );
      return Object.freeze({
        problem: await projectProblem(runtime, exactActor, updated),
        created: false,
        changed: true,
        history: entry,
      });
    });
  };

  const updateProblem = async (
    actor: ProblemActor,
    input: UpdateProblemInput,
  ): Promise<ProblemWriteResult> => {
    const exactActor = requireActor(actor);
    const record = requirementRecord(input, "input");
    const problemId = requireId(record["problemId"], "problemId");
    const expectedVersion = requireExpectedVersion(record["expectedVersion"]);
    return runInTransaction(runtime, async (transaction) => {
      const existing = await loadProblem(transaction, problemId);
      assertCanWriteProblem(exactActor, existing);
      if (existing.version !== expectedVersion) {
        failVersionConflict("problem", expectedVersion, existing.version);
      }
      const content = readUpdatedContent(existing, record);
      if (
        content.ownerEmployeeId !== existing.ownerEmployeeId ||
        content.clientId !== existing.clientId
      ) {
        assertCanChangeOwner(exactActor);
      }
      await assertProblemReferences(
        runtime,
        transaction,
        existing.tenantId,
        content,
      );
      if (content.sourceUuid !== existing.sourceUuid && content.sourceUuid !== null) {
        const duplicateUuid = await transaction.problems.findBySourceUuid(
          existing.tenantId,
          content.sourceUuid,
        );
        if (duplicateUuid !== null && duplicateUuid.id !== existing.id) {
          failDuplicateSource();
        }
      }
      const now = currentTimestamp(runtime.clock);
      const updated: Problem = Object.freeze({
        ...existing,
        ...content,
        version: existing.version + 1n,
        updatedAt: now,
      });
      await transaction.problems.save(updated, existing.version);
      const entry = await history.appendProblem({
        transaction,
        problem: updated,
        operation: "update",
        actorId: exactActor.id,
        occurredAt: now,
        before: problemSnapshotOf(existing),
        statusBefore: existing.status,
      });
      logSafely(
        runtime.logger,
        "info",
        `${PROBLEM_LOG_MARKERS.updateProblem} Problem updated.`,
      );
      return Object.freeze({
        problem: await projectProblem(runtime, exactActor, updated),
        history: entry,
        linkHistory: Object.freeze([]),
      });
    });
  };

  const changeStatus = async (
    actor: ProblemActor,
    input: ChangeProblemStatusInput,
  ): Promise<ProblemWriteResult> => {
    const exactActor = requireActor(actor);
    const record = requirementRecord(input, "input");
    const problemId = requireId(record["problemId"], "problemId");
    const expectedVersion = requireExpectedVersion(record["expectedVersion"]);
    return runInTransaction(runtime, async (transaction) => {
      const existing = await loadProblem(transaction, problemId);
      assertCanWriteProblem(exactActor, existing);
      if (existing.version !== expectedVersion) {
        failVersionConflict("problem", expectedVersion, existing.version);
      }
      const decision = validateProblemStatusTransition(
        existing.status,
        record["status"],
      );
      logSafely(
        runtime.logger,
        "info",
        `${PROBLEM_LOG_MARKERS.validateStatus} Problem status validated.`,
      );
      if (!decision.changed) {
        return Object.freeze({
          problem: await projectProblem(runtime, exactActor, existing),
          history: null,
          linkHistory: Object.freeze([]),
        });
      }
      const now = currentTimestamp(runtime.clock);
      const updated: Problem = Object.freeze({
        ...existing,
        status: decision.status,
        version: existing.version + 1n,
        updatedAt: now,
      });
      await transaction.problems.save(updated, existing.version);
      const entry = await history.appendProblem({
        transaction,
        problem: updated,
        operation: "status",
        actorId: exactActor.id,
        occurredAt: now,
        before: problemSnapshotOf(existing),
        statusBefore: existing.status,
      });
      logSafely(
        runtime.logger,
        "info",
        `${PROBLEM_LOG_MARKERS.changeStatus} Problem status changed.`,
      );
      return Object.freeze({
        problem: await projectProblem(runtime, exactActor, updated),
        history: entry,
        linkHistory: Object.freeze([]),
      });
    });
  };

  const getProblem = async (
    actor: ProblemActor,
    problemId: string,
  ): Promise<ProblemView> => {
    const exactActor = requireActor(actor);
    const exactProblemId = requireId(problemId, "problemId");
    return runInTransaction(runtime, async (transaction) => {
      const problem = await loadProblem(transaction, exactProblemId);
      await assertCanReadProblem(runtime, exactActor, problem);
      return projectProblem(runtime, exactActor, problem);
    });
  };

  const listProblems = async (
    actor: ProblemActor,
    options: ListProblemsOptions = {},
  ): Promise<readonly ProblemView[]> => {
    const exactActor = requireActor(actor);
    const filter = readListFilter(options);
    return runInTransaction(runtime, async (transaction) => {
      if (exactActor.kind === "client") {
        if (!actorHasPermission(exactActor, "task:read")) {
          failPolicy(
            "The actor may not read problems.",
            "permission",
            "task-read",
          );
        }
        if (
          filter.clientId !== null &&
          filter.clientId !== exactActor.employerId
        ) {
          failPolicy(
            "A client actor may only read its own counterparty problems.",
            "clientId",
            "client-scope",
          );
        }
        const own = await transaction.problems.listByClient(
          exactActor.employerId,
        );
        // A client never observes soft-deleted rows, even with includeDeleted.
        const visible = own.filter(
          (problem) => !problem.isDeleted && matchesFilter(problem, filter),
        );
        return Object.freeze(
          await Promise.all(
            visible.map((problem) =>
              projectProblem(runtime, exactActor, problem),
            ),
          ),
        );
      }
      if (exactActor.employerId.length === 0) {
        failPolicy("The actor has no tenant.", "employerId", "tenant");
      }
      const readCapable =
        actorHasPermission(exactActor, "task:read") ||
        actorHasPermission(exactActor, "task:update") ||
        (exactActor.projectAssignments ?? []).length > 0;
      if (!readCapable) {
        failPolicy("The actor may not read problems.", "permission", "task-read");
      }
      const all = await transaction.problems.listByTenant(
        exactActor.employerId,
      );
      const visible: Problem[] = [];
      for (const problem of all) {
        if (!matchesFilter(problem, filter)) {
          continue;
        }
        if (
          canReadProblemForInternal(exactActor, problem) ||
          (await canReadProblemViaProject(runtime, exactActor, problem))
        ) {
          visible.push(problem);
        }
      }
      return Object.freeze(
        await Promise.all(
          visible.map((problem) =>
            projectProblem(runtime, exactActor, problem),
          ),
        ),
      );
    });
  };

  const softDeleteProblem = async (
    actor: ProblemActor,
    input: SoftDeleteProblemInput,
  ): Promise<ProblemWriteResult> => {
    const exactActor = requireActor(actor);
    const record = requirementRecord(input, "input");
    const problemId = requireId(record["problemId"], "problemId");
    const expectedVersion = requireExpectedVersion(record["expectedVersion"]);
    return runInTransaction(runtime, async (transaction) => {
      const existing = await loadProblem(transaction, problemId);
      assertCanWriteProblem(exactActor, existing);
      if (existing.version !== expectedVersion) {
        failVersionConflict("problem", expectedVersion, existing.version);
      }
      const now = currentTimestamp(runtime.clock);
      const deleted: Problem = Object.freeze({
        ...existing,
        isDeleted: true,
        deletedAt: now,
        deletedBy: exactActor.id,
        version: existing.version + 1n,
        updatedAt: now,
      });
      await transaction.problems.save(deleted, existing.version);
      const entry = await history.appendProblem({
        transaction,
        problem: deleted,
        operation: "soft-delete",
        actorId: exactActor.id,
        occurredAt: now,
        before: problemSnapshotOf(existing),
        statusBefore: existing.status,
      });
      logSafely(
        runtime.logger,
        "info",
        `${PROBLEM_LOG_MARKERS.softDeleteProblem} Problem soft-deleted.`,
      );
      return Object.freeze({
        problem: await projectProblem(runtime, exactActor, deleted),
        history: entry,
        linkHistory: Object.freeze([]),
      });
    });
  };

  return Object.freeze({
    createProblem,
    upsertProblem,
    updateProblem,
    changeStatus,
    getProblem,
    listProblems,
    softDeleteProblem,
  });
}

// ---------------------------------------------------------------------------
// Problem link service
// ---------------------------------------------------------------------------

export interface ProblemLinkService {
  readonly linkSource: (
    actor: ProblemActor,
    input: LinkProblemObjectInput,
  ) => Promise<ProblemWriteResult>;
  readonly linkSolution: (
    actor: ProblemActor,
    input: LinkProblemObjectInput,
  ) => Promise<ProblemWriteResult>;
  readonly unlinkSource: (
    actor: ProblemActor,
    input: UnlinkProblemObjectInput,
  ) => Promise<ProblemWriteResult>;
  readonly unlinkSolution: (
    actor: ProblemActor,
    input: UnlinkProblemObjectInput,
  ) => Promise<ProblemWriteResult>;
  readonly getProblemLinks: (
    actor: ProblemActor,
    problemId: string,
  ) => Promise<ProblemLinksView>;
}

// START_CONTRACT: createProblemLinkService
// INPUTS: The runtime and the history writer.
// OUTPUTS: One source-to-problem and one solution-to-problem mapping with atomic replacement,
//          object release from a previous problem and a replacement history entry per change.
// ERRORS: PROBLEMMANAGEMENT_LINK_ACCESS_DENIED for unknown or inaccessible objects (same shape),
//         PROBLEMMANAGEMENT_POLICY_VIOLATION for client actors and VERSION_CONFLICT on stale writes.
// INVARIANTS: a problem holds at most one source and one solution; an object belongs to at most one
//             problem; an already-linked identical object is a no-op.
// END_CONTRACT: createProblemLinkService
function createProblemLinkService(
  runtime: ProblemRuntime,
  history: ProblemHistoryWriter,
): ProblemLinkService {
  const linkObject = async (
    actor: ProblemActor,
    input: LinkProblemObjectInput,
    expectedKind: ProblemLinkKind,
  ): Promise<ProblemWriteResult> => {
    const exactActor = requireActor(actor);
    const record = requirementRecord(input, "input");
    const problemId = requireId(record["problemId"], "problemId");
    const expectedVersion = requireExpectedVersion(record["expectedVersion"]);
    const linkKind = requireLinkKind(record["linkKind"]);
    if (linkKind !== expectedKind) {
      failInvalid("linkKind", `must be ${expectedKind} for this operation.`);
    }
    const objectKind = requireLinkObjectKind(record["objectKind"]);
    const objectId = requireId(record["objectId"], "objectId");
    return runInTransaction(runtime, async (transaction) => {
      const problem = await loadProblem(transaction, problemId);
      assertCanWriteProblem(exactActor, problem);
      if (problem.version !== expectedVersion) {
        failVersionConflict("problem", expectedVersion, problem.version);
      }
      const target = await resolveLinkTarget(
        runtime,
        problem.tenantId,
        objectKind,
        objectId,
      );
      if (target === null) {
        // Unknown objects and inaccessible objects share one denial: existence never leaks.
        failLinkDenied();
      }
      if (
        !(await runtime.linkAccess.canAccess({
          actor: exactActor,
          objectKind,
          objectId,
        }))
      ) {
        failLinkDenied();
      }
      if (target.clientId !== problem.clientId) {
        failInvalid(
          "objectId",
          "must reference an object of the problem client.",
        );
      }
      if (
        target.systemId !== null &&
        problem.systemId.length > 0 &&
        target.systemId !== problem.systemId
      ) {
        failInvalid(
          "objectId",
          "must reference an object of the problem system (the source form filters the choice list by Система).",
        );
      }
      // START_BLOCK_REPLACE_LINK
      const previous =
        linkKind === "source" ? problem.source : problem.solution;
      if (
        previous !== null &&
        previous.objectKind === objectKind &&
        previous.objectId === objectId
      ) {
        return Object.freeze({
          problem: await projectProblem(runtime, exactActor, problem),
          history: null,
          linkHistory: Object.freeze([]),
        });
      }
      const now = currentTimestamp(runtime.clock);
      const linkHistory: ProblemLinkHistoryEntry[] = [];

      // Register-key parity: the object currently belongs to at most one problem. Releasing it
      // from the previous problem is part of the same transaction and leaves its own history.
      const owner = await transaction.problems.findLinkOwner({
        tenantId: problem.tenantId,
        linkKind,
        objectKind,
        objectId,
      });
      if (owner !== null && owner.problemId !== problem.id) {
        const other = await loadProblem(transaction, owner.problemId);
        const otherUpdated: Problem = Object.freeze(
          linkKind === "source"
            ? {
                ...other,
                source: null,
                version: other.version + 1n,
                updatedAt: now,
              }
            : {
                ...other,
                solution: null,
                version: other.version + 1n,
                updatedAt: now,
              },
        );
        await transaction.problems.save(otherUpdated, other.version);
        linkHistory.push(
          await history.appendLink({
            transaction,
            problem: otherUpdated,
            linkKind,
            change: "released",
            previous: owner.link,
            next: null,
            actorId: exactActor.id,
            occurredAt: now,
          }),
        );
        await history.appendProblem({
          transaction,
          problem: otherUpdated,
          operation: "unlink",
          actorId: exactActor.id,
          occurredAt: now,
          before: problemSnapshotOf(other),
          statusBefore: other.status,
        });
        logSafely(
          runtime.logger,
          "info",
          `${PROBLEM_LOG_MARKERS.releaseLink} Problem link released from the previous problem.`,
        );
      }

      const nextLink: ProblemObjectLink = Object.freeze({
        objectKind,
        objectId,
        linkedAt: now,
        linkedBy: exactActor.id,
      });
      const updated: Problem = Object.freeze(
        linkKind === "source"
          ? {
              ...problem,
              source: nextLink,
              version: problem.version + 1n,
              updatedAt: now,
            }
          : {
              ...problem,
              solution: nextLink,
              version: problem.version + 1n,
              updatedAt: now,
            },
      );
      await transaction.problems.save(updated, problem.version);
      linkHistory.push(
        await history.appendLink({
          transaction,
          problem: updated,
          linkKind,
          change: previous === null ? "assigned" : "replaced",
          previous,
          next: nextLink,
          actorId: exactActor.id,
          occurredAt: now,
        }),
      );
      const entry = await history.appendProblem({
        transaction,
        problem: updated,
        operation: "link",
        actorId: exactActor.id,
        occurredAt: now,
        before: problemSnapshotOf(problem),
        statusBefore: problem.status,
      });
      logSafely(
        runtime.logger,
        "info",
        `${PROBLEM_LOG_MARKERS.replaceLink} Problem link replaced.`,
      );
      return Object.freeze({
        problem: await projectProblem(runtime, exactActor, updated),
        history: entry,
        linkHistory: Object.freeze(linkHistory),
      });
      // END_BLOCK_REPLACE_LINK
    });
  };

  const unlinkObject = async (
    actor: ProblemActor,
    input: UnlinkProblemObjectInput,
    expectedKind: ProblemLinkKind,
  ): Promise<ProblemWriteResult> => {
    const exactActor = requireActor(actor);
    const record = requirementRecord(input, "input");
    const problemId = requireId(record["problemId"], "problemId");
    const expectedVersion = requireExpectedVersion(record["expectedVersion"]);
    const linkKind = requireLinkKind(record["linkKind"]);
    if (linkKind !== expectedKind) {
      failInvalid("linkKind", `must be ${expectedKind} for this operation.`);
    }
    return runInTransaction(runtime, async (transaction) => {
      const problem = await loadProblem(transaction, problemId);
      assertCanWriteProblem(exactActor, problem);
      if (problem.version !== expectedVersion) {
        failVersionConflict("problem", expectedVersion, problem.version);
      }
      const previous =
        linkKind === "source" ? problem.source : problem.solution;
      if (previous === null) {
        return Object.freeze({
          problem: await projectProblem(runtime, exactActor, problem),
          history: null,
          linkHistory: Object.freeze([]),
        });
      }
      const now = currentTimestamp(runtime.clock);
      const updated: Problem = Object.freeze(
        linkKind === "source"
          ? {
              ...problem,
              source: null,
              version: problem.version + 1n,
              updatedAt: now,
            }
          : {
              ...problem,
              solution: null,
              version: problem.version + 1n,
              updatedAt: now,
            },
      );
      await transaction.problems.save(updated, problem.version);
      const linkEntry = await history.appendLink({
        transaction,
        problem: updated,
        linkKind,
        change: "released",
        previous,
        next: null,
        actorId: exactActor.id,
        occurredAt: now,
      });
      const entry = await history.appendProblem({
        transaction,
        problem: updated,
        operation: "unlink",
        actorId: exactActor.id,
        occurredAt: now,
        before: problemSnapshotOf(problem),
        statusBefore: problem.status,
      });
      logSafely(
        runtime.logger,
        "info",
        `${PROBLEM_LOG_MARKERS.releaseLink} Problem link released.`,
      );
      return Object.freeze({
        problem: await projectProblem(runtime, exactActor, updated),
        history: entry,
        linkHistory: Object.freeze([linkEntry]),
      });
    });
  };

  const getProblemLinks = async (
    actor: ProblemActor,
    problemId: string,
  ): Promise<ProblemLinksView> => {
    const exactActor = requireActor(actor);
    if (exactActor.kind !== "internal") {
      failPolicy(
        "Problem links are not exposed to client actors.",
        "permission",
        "client-links",
      );
    }
    const exactProblemId = requireId(problemId, "problemId");
    return runInTransaction(runtime, async (transaction) => {
      const problem = await loadProblem(transaction, exactProblemId);
      await assertCanReadProblem(runtime, exactActor, problem);
      return Object.freeze({
        problemId: problem.id,
        source: problemLinkView(problem.source),
        solution: problemLinkView(problem.solution),
      });
    });
  };

  const service: ProblemLinkService = Object.freeze({
    linkSource: (actor: ProblemActor, input: LinkProblemObjectInput) =>
      linkObject(actor, input, "source"),
    linkSolution: (actor: ProblemActor, input: LinkProblemObjectInput) =>
      linkObject(actor, input, "solution"),
    unlinkSource: (actor: ProblemActor, input: UnlinkProblemObjectInput) =>
      unlinkObject(actor, input, "source"),
    unlinkSolution: (actor: ProblemActor, input: UnlinkProblemObjectInput) =>
      unlinkObject(actor, input, "solution"),
    getProblemLinks,
  });
  return service;
}

// ---------------------------------------------------------------------------
// In-memory adapters
// ---------------------------------------------------------------------------

interface ProblemState {
  problems: Map<string, Problem>;
  classes: Map<string, ProblemClass>;
  history: Map<string, ProblemHistoryEntry[]>;
  linkHistory: Map<string, ProblemLinkHistoryEntry[]>;
}

function emptyProblemState(): ProblemState {
  return {
    problems: new Map<string, Problem>(),
    classes: new Map<string, ProblemClass>(),
    history: new Map<string, ProblemHistoryEntry[]>(),
    linkHistory: new Map<string, ProblemLinkHistoryEntry[]>(),
  };
}

function cloneProblemState(state: ProblemState): ProblemState {
  return {
    problems: new Map(state.problems),
    classes: new Map(state.classes),
    history: new Map(
      [...state.history.entries()].map(([key, entries]) => [key, [...entries]]),
    ),
    linkHistory: new Map(
      [...state.linkHistory.entries()].map(([key, entries]) => [
        key,
        [...entries],
      ]),
    ),
  };
}

function createProblemRepositories(state: ProblemState): ProblemRepositories {
  const problems: ProblemRepository = Object.freeze({
    findById: async (id: string): Promise<Problem | null> =>
      state.problems.get(requireId(id, "id")) ?? null,
    findByNumber: async (
      tenantId: string,
      number: string,
    ): Promise<Problem | null> => {
      const exactTenant = requireId(tenantId, "tenantId");
      const exactNumber = requireNumber(number);
      for (const problem of state.problems.values()) {
        if (
          problem.tenantId === exactTenant &&
          problem.number === exactNumber
        ) {
          return problem;
        }
      }
      return null;
    },
    findBySourceUuid: async (
      tenantId: string,
      sourceUuid: string,
    ): Promise<Problem | null> => {
      const exactTenant = requireId(tenantId, "tenantId");
      const exactUuid = nullableSourceUuid(sourceUuid);
      if (exactUuid === null) {
        failInvalid("sourceUuid", "must be a canonical UUID.");
      }
      for (const problem of state.problems.values()) {
        if (
          problem.tenantId === exactTenant &&
          problem.sourceUuid === exactUuid
        ) {
          return problem;
        }
      }
      return null;
    },
    findLinkOwner: async (input: {
      readonly tenantId: string;
      readonly linkKind: ProblemLinkKind;
      readonly objectKind: ProblemLinkObjectKind;
      readonly objectId: string;
    }): Promise<ProblemLinkOwner | null> => {
      const tenantId = requireId(input.tenantId, "tenantId");
      const linkKind = requireLinkKind(input.linkKind);
      const objectKind = requireLinkObjectKind(input.objectKind);
      const objectId = requireId(input.objectId, "objectId");
      for (const problem of state.problems.values()) {
        if (problem.tenantId !== tenantId) {
          continue;
        }
        const link = linkKind === "source" ? problem.source : problem.solution;
        if (
          link !== null &&
          link.objectKind === objectKind &&
          link.objectId === objectId
        ) {
          return Object.freeze({
            problemId: problem.id,
            tenantId,
            linkKind,
            link,
          });
        }
      }
      return null;
    },
    listByTenant: async (tenantId: string): Promise<readonly Problem[]> => {
      const exactTenant = requireId(tenantId, "tenantId");
      return Object.freeze(
        [...state.problems.values()].filter(
          (problem) => problem.tenantId === exactTenant,
        ),
      );
    },
    listByClient: async (clientId: string): Promise<readonly Problem[]> => {
      const exactClient = requireId(clientId, "clientId");
      return Object.freeze(
        [...state.problems.values()].filter(
          (problem) => problem.clientId === exactClient,
        ),
      );
    },
    countByClass: async (
      tenantId: string,
      classId: string,
    ): Promise<number> => {
      const exactTenant = requireId(tenantId, "tenantId");
      const exactClass = requireId(classId, "classId");
      return [...state.problems.values()].filter(
        (problem) =>
          problem.tenantId === exactTenant && problem.classId === exactClass,
      ).length;
    },
    insert: async (record: Problem): Promise<void> => {
      if (state.problems.has(record.id)) {
        failInvalid("problem.id", "must be unique.");
      }
      state.problems.set(record.id, record);
    },
    save: async (record: Problem, expectedVersion: bigint): Promise<void> => {
      const current = state.problems.get(record.id);
      if (current === undefined || current.tenantId !== record.tenantId) {
        failNotFound("problem");
      }
      if (current.version !== expectedVersion) {
        failVersionConflict("problem", expectedVersion, current.version);
      }
      state.problems.set(record.id, record);
    },
  });

  const classes: ProblemClassRepository = Object.freeze({
    findById: async (id: string): Promise<ProblemClass | null> =>
      state.classes.get(requireId(id, "id")) ?? null,
    findByCode: async (
      tenantId: string,
      code: string,
    ): Promise<ProblemClass | null> => {
      const exactTenant = requireId(tenantId, "tenantId");
      const exactCode = requireClassCode(code);
      for (const record of state.classes.values()) {
        if (record.tenantId === exactTenant && record.code === exactCode) {
          return record;
        }
      }
      return null;
    },
    listByTenant: async (
      tenantId: string,
    ): Promise<readonly ProblemClass[]> => {
      const exactTenant = requireId(tenantId, "tenantId");
      return Object.freeze(
        [...state.classes.values()].filter(
          (record) => record.tenantId === exactTenant,
        ),
      );
    },
    insert: async (record: ProblemClass): Promise<void> => {
      if (state.classes.has(record.id)) {
        failInvalid("class.id", "must be unique.");
      }
      state.classes.set(record.id, record);
    },
    save: async (
      record: ProblemClass,
      expectedVersion: bigint,
    ): Promise<void> => {
      const current = state.classes.get(record.id);
      if (current === undefined || current.tenantId !== record.tenantId) {
        failNotFound("problem class");
      }
      if (current.version !== expectedVersion) {
        failVersionConflict(
          "problem class",
          expectedVersion,
          current.version,
        );
      }
      state.classes.set(record.id, record);
    },
  });

  const history: ProblemHistoryRepository = Object.freeze({
    listByProblem: async (
      tenantId: string,
      problemId: string,
    ): Promise<readonly ProblemHistoryEntry[]> =>
      Object.freeze(
        (state.history.get(problemId) ?? []).filter(
          (entry) => entry.tenantId === tenantId,
        ),
      ),
    append: async (entry: ProblemHistoryEntry): Promise<void> => {
      const entries = state.history.get(entry.problemId) ?? [];
      if (entry.revision !== entries.length + 1) {
        failInvalid(
          "history.revision",
          "must be the next problem revision.",
        );
      }
      state.history.set(entry.problemId, [...entries, entry]);
    },
  });

  const linkHistory: ProblemLinkHistoryRepository = Object.freeze({
    listByProblem: async (
      tenantId: string,
      problemId: string,
    ): Promise<readonly ProblemLinkHistoryEntry[]> =>
      Object.freeze(
        (state.linkHistory.get(problemId) ?? []).filter(
          (entry) => entry.tenantId === tenantId,
        ),
      ),
    append: async (entry: ProblemLinkHistoryEntry): Promise<void> => {
      const entries = state.linkHistory.get(entry.problemId) ?? [];
      if (entry.revision !== entries.length + 1) {
        failInvalid(
          "linkHistory.revision",
          "must be the next problem link revision.",
        );
      }
      state.linkHistory.set(entry.problemId, [...entries, entry]);
    },
  });

  return Object.freeze({ problems, classes, history, linkHistory });
}

export interface ProblemStoreSnapshot {
  readonly problems: readonly Problem[];
  readonly classes: readonly ProblemClass[];
  readonly history: readonly ProblemHistoryEntry[];
  readonly linkHistory: readonly ProblemLinkHistoryEntry[];
}

export interface InMemoryProblemStoreOptions {
  readonly logger?: DatabaseLogger;
}

// START_CONTRACT: createInMemoryProblemStore
// INPUTS: Optional safe logger used for the commit/rollback markers only.
// OUTPUTS: Transaction manager with serialized write transactions, a snapshot() and isolated drafts.
// ERRORS: PROBLEMMANAGEMENT_INVALID_INPUT for a nested run and typed errors raised by operations.
// END_CONTRACT: createInMemoryProblemStore
export class InMemoryProblemStore implements ProblemTransactionManager {
  #state: ProblemState = emptyProblemState();
  #tail: Promise<void> = Promise.resolve();
  #depth = 0;
  #transactionCounter = 0;
  readonly #logger: DatabaseLogger;

  constructor(options: InMemoryProblemStoreOptions = {}) {
    this.#logger = resolveLogger(
      options.logger ?? Object.freeze({ info: () => undefined }),
    );
  }

  run = async <TResult>(
    operation: (transaction: ProblemTransaction) => Promise<TResult>,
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
    const draft = cloneProblemState(this.#state);
    this.#transactionCounter += 1;
    this.#depth += 1;
    try {
      const result = await operation(
        Object.freeze({
          ...createProblemRepositories(draft),
          id: `tx-${this.#transactionCounter}`,
        }),
      );
      this.#state = draft;
      logSafely(
        this.#logger,
        "info",
        `${PROBLEM_LOG_MARKERS.commit} Transaction committed.`,
      );
      return result;
    } catch (error) {
      logSafely(
        this.#logger,
        "info",
        `${PROBLEM_LOG_MARKERS.rollback} Transaction rolled back.`,
      );
      throw error;
    } finally {
      this.#depth -= 1;
      release?.();
    }
  };

  snapshot = (): ProblemStoreSnapshot =>
    Object.freeze({
      problems: Object.freeze([...this.#state.problems.values()]),
      classes: Object.freeze([...this.#state.classes.values()]),
      history: Object.freeze(
        [...this.#state.history.values()].flatMap((entries) =>
          Object.freeze([...entries]),
        ),
      ),
      linkHistory: Object.freeze(
        [...this.#state.linkHistory.values()].flatMap((entries) =>
          Object.freeze([...entries]),
        ),
      ),
    });
}

export function createInMemoryProblemStore(
  options: InMemoryProblemStoreOptions = {},
): InMemoryProblemStore {
  return new InMemoryProblemStore(options);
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

function freezeTaskReference(
  record: ProblemTaskReference,
): ProblemTaskReference {
  return Object.freeze({
    taskId: requireId(record.taskId, "taskId"),
    clientId: requireId(record.clientId, "clientId"),
    systemId: nullableId(record.systemId, "systemId"),
    projectId: nullableId(record.projectId, "projectId"),
  });
}

function freezeRfcReference(
  record: ProblemRfcReference,
): ProblemRfcReference {
  return Object.freeze({
    rfcId: requireId(record.rfcId, "rfcId"),
    clientId: requireId(record.clientId, "clientId"),
    systemId: nullableId(record.systemId, "systemId"),
    projectId: nullableId(record.projectId, "projectId"),
  });
}

function freezeProjectReference(
  record: ProblemProjectReference,
): ProblemProjectReference {
  return Object.freeze({
    projectId: requireId(record.projectId, "projectId"),
    clientId: requireId(record.clientId, "clientId"),
    systemId: nullableId(record.systemId, "systemId"),
  });
}

export function createInMemoryProblemTaskPort(
  records: readonly ProblemTaskReference[],
): ProblemTaskPort {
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
    }): Promise<ProblemTaskReference | null> => {
      requireId(input.tenantId, "tenantId");
      return byId.get(requireId(input.taskId, "taskId")) ?? null;
    },
  });
}

export function createInMemoryProblemRfcPort(
  records: readonly ProblemRfcReference[],
): ProblemRfcPort {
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
    }): Promise<ProblemRfcReference | null> => {
      requireId(input.tenantId, "tenantId");
      return byId.get(requireId(input.rfcId, "rfcId")) ?? null;
    },
  });
}

export function createInMemoryProblemProjectPort(
  records: readonly ProblemProjectReference[],
): ProblemProjectPort {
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
    }): Promise<ProblemProjectReference | null> => {
      requireId(input.tenantId, "tenantId");
      return byId.get(requireId(input.projectId, "projectId")) ?? null;
    },
  });
}

export interface InMemoryProblemReferenceOptions {
  readonly counterparties?: readonly string[];
  readonly systems?: readonly string[];
}

export function createInMemoryProblemReferencePort(
  options: InMemoryProblemReferenceOptions = {},
): ProblemReferencePort {
  const counterparties = new Set(
    requireReferenceList(
      options.counterparties ?? [],
      "counterparties",
    ).map((value) => requireId(value, "counterparties")),
  );
  const systems = new Set(
    requireReferenceList(options.systems ?? [], "systems").map((value) =>
      requireId(value, "systems"),
    ),
  );
  return Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly kind: ProblemReferenceKind;
      readonly id: string;
    }): Promise<boolean> => {
      requireId(input.tenantId, "tenantId");
      const id = requireId(input.id, "id");
      if (input.kind === "counterparty") {
        return counterparties.has(id);
      }
      if (input.kind === "system") {
        return systems.has(id);
      }
      failInvalid("kind", "must be counterparty or system.");
    },
  });
}

export function createInMemoryProblemEmployeePort(
  records: readonly ProblemEmployeeReference[],
): ProblemEmployeePort {
  const byId = new Map(
    requireReferenceList(records, "records").map((record) => {
      const frozen: ProblemEmployeeReference = Object.freeze({
        employeeId: requireId(record.employeeId, "employeeId"),
        organizationId: nullableId(record.organizationId, "organizationId"),
        isActive: requireBoolean(record.isActive, "isActive"),
      });
      return [frozen.employeeId, frozen] as const;
    }),
  );
  return Object.freeze({
    get: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
    }): Promise<ProblemEmployeeReference | null> => {
      requireId(input.tenantId, "tenantId");
      return byId.get(requireId(input.employeeId, "employeeId")) ?? null;
    },
  });
}

export interface InMemoryProblemLinkAccessOptions {
  /** When non-empty, only these `${objectKind}:${objectId}` keys are accessible. */
  readonly allow?: readonly string[];
  /** Always denied, even when allow-listed. */
  readonly deny?: readonly string[];
}

export function createInMemoryProblemLinkAccessPort(
  options: InMemoryProblemLinkAccessOptions = {},
): ProblemLinkAccessPort {
  const allow = new Set(
    requireReferenceList(options.allow ?? [], "allow").map((value) =>
      requireBoundedString(value, "allow", 512),
    ),
  );
  const deny = new Set(
    requireReferenceList(options.deny ?? [], "deny").map((value) =>
      requireBoundedString(value, "deny", 512),
    ),
  );
  return Object.freeze({
    canAccess: async (input: {
      readonly actor: ProblemActor;
      readonly objectKind: ProblemLinkObjectKind;
      readonly objectId: string;
    }): Promise<boolean> => {
      const key = `${input.objectKind}:${requireId(input.objectId, "objectId")}`;
      if (deny.has(key)) {
        return false;
      }
      if (allow.size > 0) {
        return allow.has(key);
      }
      return true;
    },
  });
}

export function createSequentialProblemIdGenerator(
  prefix = "problem",
): IdGenerator {
  let counter = 0;
  return (): string => {
    counter += 1;
    return `${requireId(prefix, "prefix")}-${counter}`;
  };
}

// ---------------------------------------------------------------------------
// Composition root
// ---------------------------------------------------------------------------

const NO_TASK_PORT: ProblemTaskPort = Object.freeze({
  get: async (): Promise<ProblemTaskReference | null> => null,
});
const NO_RFC_PORT: ProblemRfcPort = Object.freeze({
  get: async (): Promise<ProblemRfcReference | null> => null,
});
const NO_PROJECT_PORT: ProblemProjectPort = Object.freeze({
  get: async (): Promise<ProblemProjectReference | null> => null,
});
const ACCEPT_ALL_REFERENCE_PORT: ProblemReferencePort = Object.freeze({
  exists: async (): Promise<boolean> => true,
});
const ACCEPT_ALL_EMPLOYEE_PORT: ProblemEmployeePort = Object.freeze({
  get: async (input: {
    readonly tenantId: string;
    readonly employeeId: string;
  }): Promise<ProblemEmployeeReference> =>
    Object.freeze({
      employeeId: input.employeeId,
      organizationId: null,
      isActive: true,
    }),
});
const ACCEPT_ALL_LINK_ACCESS_PORT: ProblemLinkAccessPort = Object.freeze({
  canAccess: async (): Promise<boolean> => true,
});

export interface CreateProblemManagementOptions {
  readonly transactions: ProblemTransactionManager;
  readonly clock?: Clock;
  readonly logger?: DatabaseLogger;
  readonly idGenerator?: IdGenerator;
  readonly tasks?: ProblemTaskPort;
  readonly rfcs?: ProblemRfcPort;
  readonly projects?: ProblemProjectPort;
  readonly references?: ProblemReferencePort;
  readonly employees?: ProblemEmployeePort;
  readonly linkAccess?: ProblemLinkAccessPort;
}

export interface ProblemManagement {
  readonly problems: ProblemService;
  readonly links: ProblemLinkService;
  readonly classes: ProblemClassService;
  /** Read-only history surface; append stays inside the write services. */
  readonly history: ProblemHistoryReader;
}

// START_CONTRACT: createProblemManagement
// INPUTS: Injected transaction manager, optional clock/logger/id generator and the
//         task/RFC/project/counterparty/employee/system/link-access ports.
// OUTPUTS: Frozen problem service, link service, class service and read-only history.
// ERRORS: PROBLEMMANAGEMENT_INVALID_INPUT for a malformed dependency. Operations surface
//         infrastructure failures as PROBLEMMANAGEMENT_TRANSACTION_FAILED; typed domain errors
//         pass through unchanged.
// END_CONTRACT: createProblemManagement
export function createProblemManagement(
  options: CreateProblemManagementOptions,
): ProblemManagement {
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
  const runtime: ProblemRuntime = Object.freeze({
    transactions,
    clock: resolveClock(options.clock),
    logger,
    idGenerator,
    tasks: options.tasks ?? NO_TASK_PORT,
    rfcs: options.rfcs ?? NO_RFC_PORT,
    projects: options.projects ?? NO_PROJECT_PORT,
    references: options.references ?? ACCEPT_ALL_REFERENCE_PORT,
    employees: options.employees ?? ACCEPT_ALL_EMPLOYEE_PORT,
    linkAccess: options.linkAccess ?? ACCEPT_ALL_LINK_ACCESS_PORT,
  });
  for (const note of PROBLEM_PARITY_NOTES) {
    logSafely(
      logger,
      "info",
      `${PROBLEM_LOG_MARKERS.parityNotes} ${note.id}`,
    );
  }
  const historyWriter = createProblemHistoryWriter({
    logger: runtime.logger,
    idGenerator: runtime.idGenerator,
  });
  const historyReader = createProblemHistoryReader(runtime);
  return Object.freeze({
    problems: createProblemService(runtime, historyWriter),
    links: createProblemLinkService(runtime, historyWriter),
    classes: createProblemClassService(runtime),
    history: historyReader,
  });
}

