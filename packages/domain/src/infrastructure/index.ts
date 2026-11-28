// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Manage client systems, databases, servers, services, cloud accounts and mailbox configuration with secret references.
// SCOPE: Client-system aggregates owned by a counterparty with the dump-derived delivery team and release policy;
//        databases owned by a system and bound to the same client; servers, services, cloud accounts and
//        mailbox configuration as declared by the read-only SUP 2.05 dump; opaque vault secret references
//        with typed rejection of raw credential values; canonical M-003 permission vocabulary; employer-scoped
//        reads; optimistic versioning; soft deletion with dependency refusal; idempotent source-keyed upserts.
//        All persistence, identity lookups, clock, id generation, logging and secret resolution are injected.
// DEPENDS: M-002 (Clock, IdGenerator, UTC timestamps, Decimal text), M-003 (canonical 13-permission vocabulary,
//          mirrored not imported so this module stays free of Node-only crypto), M-010 (counterparty directory
//          port), M-014 (canonical enum catalogue for server owners/rights, log retention and SMTP authentication).
//          No direct PostgreSQL, filesystem or Node-only imports; the module is browser/server neutral.
// LINKS: docs/modules/M-012.xml, docs/verification/V-M-012.xml, UC-002, UC-004, ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// InfrastructureDirectoryError/*ErrorCode — typed, closed failure surface for every service.
// INFRASTRUCTURE_ENTITY_KINDS — clientSystem | database | server | service | cloudAccount | mailbox.
// CANONICAL_IDENTITY_PERMISSIONS — exact mirror of the 13 M-003 permissions; ad-hoc permissions fail closed.
// INFRASTRUCTURE_LOG_MARKERS — fixed secret-free markers, including the two required V-M-012 markers.
// SecretReference/parseSecretReference/resolveSecretReference — opaque vault references only; raw values rejected.
// InfrastructureActor/assertActor/assertRead/assertWrite — M-003-style actor validation and employer scoping.
// ClientSystemRecord/DatabaseRecord/ServerRecord/ServiceRecord/CloudAccountRecord/MailboxRecord — dump-derived records.
// ClientSystemCreateInput..MailboxCreateInput — validated command DTOs with optimistic versions on update.
// InfrastructureRepository/DirectoryLookupPort/SecretReferenceResolver/InfrastructureLogger — injected async ports.
// createInMemoryInfrastructureRepository — versioned, source-key-unique, soft-delete-aware test adapter.
// createInMemoryDirectoryLookups/createInMemorySecretReferenceResolver — deterministic M-010/M-011/vault fakes.
// projectClientSystem..projectMailbox — API projections exposing reference ids only, never values.
// createInfrastructureDirectory — composition root exposing SystemService, DatabaseService, ServerService,
//                                ServiceCatalogService, CloudAccountService and MailboxService.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-012 initial implementation. Modelled only dump-declared fields from sup_conf_xml/Catalogs:
//              Системы (owner Контрагенты; Описание, Менеджер, Программист, Аналитик, Инициатор, ПутьКБазе,
//              РасположениеХранилища, РелизнаяПолитика, Куратор, МенеджерПоСогласованиюRFC, tabular Исполнители
//              and Менеджеры); Базы (owner Системы; Сервер, ПутьКБазе, ДатаПоследнейЗаливкиДанныхВБазу, Боевая,
//              Файловая, ИмяСервера, ИмяБазыНаСервере, АдресПубликацииНаВебСервере, СрокХраненияЖурналаРегистрации,
//              tabular ПользователиБазы with database/storage logins and password references); Сервера (IpАдрес,
//              Тест, Администратор, ВладелецСервера, Стоимость, МаксимальноеКоличествоПользователей,
//              ПотенциальныйДоход, tabular УчеткиНаСерверах); Сервисы (Клиент, Адрес, Логин, Пароль, Администратор);
//              УчетныеЗаписиОблаков (Сервер, СотрудникКлиент, Клиент, Пользователь, Логин, Пароль, Активен,
//              ПравоНаСервере, Даты, ОплатаПоДругойЗаписи, Техническая, tabular ПраваНаСервере); ПочтовыеЯщики
//              (IMAP/POP3/SMTP addresses, ports, users, password references, folders, timeout, SMTP authentication).
//            | Added vault-reference shape validation, raw credential rejection, employer-scoped reads, canonical
//              permission rejection, ownership/assignment invariants, optimistic versioning, dependency-checked
//              soft deletion and source-key idempotent upserts with in-memory adapters and module tests.
//            | Deferred parity notes: Системы.РелизнаяПолитика is an xs:boolean and the dump has no release-policy
//              catalog, so it stays a flag; ПочтовыеЯщики has neither Owners nor a Контрагенты attribute, so the
//              client link is deferred to M-041; Системы.ПутьКБазе is validated as an existing same-client
//              database, which requires a two-pass migration (systems -> databases -> patch primary base);
//              employee-to-mailbox references belong to M-011 and are not dependency-checked here.
//            | Evidence: 28 Bun tests, strict typecheck, canonical mygrace verify, dump catalog attribute inventory
//              from sup_conf_xml/Catalogs (Системы, Базы, Сервера, Сервисы, УчетныеЗаписиОблаков, ПочтовыеЯщики).
// 2026-11-28 | M-012 review remediation: source keys index both code: and uuid: shapes (mixed-shape create/upsert
//              rejects ambiguity); database lists re-check the owning system's client; the permission mirror is
//              asserted by deep equality against the canonical list; raw-vs-malformed secret references are tested
//              on every secret-bearing path; cross-tenant, client-write, versioning, update/upsert and
//              requireResolvedSecrets:false paths are covered; Системы hierarchy is modelled (parentId/isFolder,
//              two levels, self/mutual cycle rejection); Базы.ДатаПоследнейЗаливкиДанныхВБазу is required on create;
//              cloud paid-by cycles are rejected; lookup results are re-checked against the expected tenant;
//              upserts merge omitted boolean flags and unchanged delivery teams skip revalidation; every log
//              marker now names an anchored START_BLOCK region (assertAccess, checkDependency, upsert).
//            | Evidence: 47 Bun tests, strict typecheck of the module, canonical mygrace verify.
// END_CHANGE_SUMMARY

import {
  formatDecimal,
  parseDecimal,
  toUtcTimestamp,
} from "../../../data/src/foundation/index";
import type {
  Clock,
  IdGenerator,
  UtcTimestamp,
} from "../../../data/src/foundation/index";
import { createEnumCatalog } from "../reference-data/index";
import type { EnumCatalog } from "../reference-data/index";

/* ------------------------------------------------------------------------------------------------
 * Failure surface
 * ---------------------------------------------------------------------------------------------- */

export const INFRASTRUCTURE_DIRECTORY_ERROR_CODES = Object.freeze([
  "INFRASTRUCTUREDIRECTORY_INVALID_INPUT",
  "INFRASTRUCTUREDIRECTORY_POLICY_VIOLATION",
  "INFRASTRUCTUREDIRECTORY_NOT_FOUND",
  "INFRASTRUCTUREDIRECTORY_DEPENDENCY_EXISTS",
  "INFRASTRUCTUREDIRECTORY_VERSION_CONFLICT",
  "INFRASTRUCTUREDIRECTORY_OWNERSHIP_MISMATCH",
  "INFRASTRUCTUREDIRECTORY_DUPLICATE_SOURCE_KEY",
  "INFRASTRUCTUREDIRECTORY_SECRET_REFERENCE_INVALID",
  "INFRASTRUCTUREDIRECTORY_SECRET_VALUE_REJECTED",
  "INFRASTRUCTUREDIRECTORY_UNKNOWN_ASSIGNEE",
] as const);
export type InfrastructureDirectoryErrorCode =
  (typeof INFRASTRUCTURE_DIRECTORY_ERROR_CODES)[number];

export interface InfrastructureDirectoryErrorOptions {
  readonly field?: string;
  readonly details?: Readonly<Record<string, string>>;
}

/** Base typed failure; every rejection in this module is an instance of this class with a closed code. */
export class InfrastructureDirectoryError extends Error {
  readonly code: InfrastructureDirectoryErrorCode;
  readonly field: string | undefined;
  readonly details: Readonly<Record<string, string>>;

  constructor(
    code: InfrastructureDirectoryErrorCode,
    message: string,
    options: InfrastructureDirectoryErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field;
    this.details = Object.freeze({ ...(options.details ?? {}) });
  }
}

export class InvalidInfrastructureInputError extends InfrastructureDirectoryError {
  constructor(message: string, options: InfrastructureDirectoryErrorOptions = {}) {
    super("INFRASTRUCTUREDIRECTORY_INVALID_INPUT", message, options);
  }
}

export class InfrastructurePolicyViolationError extends InfrastructureDirectoryError {
  constructor(message: string, options: InfrastructureDirectoryErrorOptions = {}) {
    super("INFRASTRUCTUREDIRECTORY_POLICY_VIOLATION", message, options);
  }
}

export class InfrastructureNotFoundError extends InfrastructureDirectoryError {
  constructor(message: string, options: InfrastructureDirectoryErrorOptions = {}) {
    super("INFRASTRUCTUREDIRECTORY_NOT_FOUND", message, options);
  }
}

export class InfrastructureDependencyError extends InfrastructureDirectoryError {
  constructor(message: string, options: InfrastructureDirectoryErrorOptions = {}) {
    super("INFRASTRUCTUREDIRECTORY_DEPENDENCY_EXISTS", message, options);
  }
}

export class InfrastructureVersionConflictError extends InfrastructureDirectoryError {
  constructor(message: string, options: InfrastructureDirectoryErrorOptions = {}) {
    super("INFRASTRUCTUREDIRECTORY_VERSION_CONFLICT", message, options);
  }
}

export class InfrastructureOwnershipMismatchError extends InfrastructureDirectoryError {
  constructor(message: string, options: InfrastructureDirectoryErrorOptions = {}) {
    super("INFRASTRUCTUREDIRECTORY_OWNERSHIP_MISMATCH", message, options);
  }
}

export class InfrastructureDuplicateSourceKeyError extends InfrastructureDirectoryError {
  constructor(message: string, options: InfrastructureDirectoryErrorOptions = {}) {
    super("INFRASTRUCTUREDIRECTORY_DUPLICATE_SOURCE_KEY", message, options);
  }
}

export class InfrastructureSecretReferenceError extends InfrastructureDirectoryError {
  constructor(message: string, options: InfrastructureDirectoryErrorOptions = {}) {
    super("INFRASTRUCTUREDIRECTORY_SECRET_REFERENCE_INVALID", message, options);
  }
}

export class InfrastructureSecretValueError extends InfrastructureDirectoryError {
  constructor(message: string, options: InfrastructureDirectoryErrorOptions = {}) {
    super("INFRASTRUCTUREDIRECTORY_SECRET_VALUE_REJECTED", message, options);
  }
}

export class UnknownInfrastructureAssigneeError extends InfrastructureDirectoryError {
  constructor(message: string, options: InfrastructureDirectoryErrorOptions = {}) {
    super("INFRASTRUCTUREDIRECTORY_UNKNOWN_ASSIGNEE", message, options);
  }
}

export function isInfrastructureDirectoryError(
  value: unknown,
): value is InfrastructureDirectoryError {
  return value instanceof InfrastructureDirectoryError;
}

function invalid(field: string, message: string): InvalidInfrastructureInputError {
  return new InvalidInfrastructureInputError(message, { field });
}

function policyViolation(
  reason: string,
  details: Readonly<Record<string, string>> = {},
): InfrastructurePolicyViolationError {
  return new InfrastructurePolicyViolationError("The requested infrastructure action is not allowed.", {
    details: { reason, ...details },
  });
}

function notFound(kind: string, id: string, reason = "missing"): InfrastructureNotFoundError {
  return new InfrastructureNotFoundError(`No ${kind} record matches the request.`, {
    details: { kind, id, reason },
  });
}

function ownershipMismatch(message: string): InfrastructureOwnershipMismatchError {
  return new InfrastructureOwnershipMismatchError(message, { field: "ownership" });
}

/** Defense in depth: a lookup port must never return a record from another tenant. */
function tenantMismatch(field: string): InfrastructurePolicyViolationError {
  return new InfrastructurePolicyViolationError(
    "A directory lookup returned a record that belongs to another tenant.",
    { field, details: { reason: "tenant_mismatch" } },
  );
}

function hierarchyInvalid(
  field: string,
  reason: string,
  message: string,
): InvalidInfrastructureInputError {
  return new InvalidInfrastructureInputError(message, { field, details: { reason } });
}

function versionConflict(kind: string, id: string): InfrastructureVersionConflictError {
  return new InfrastructureVersionConflictError(
    "The record was changed by another request; reload and retry with the current version.",
    { details: { kind, id } },
  );
}

function duplicateSourceKey(kind: string, key: string): InfrastructureDuplicateSourceKeyError {
  return new InfrastructureDuplicateSourceKeyError(
    "A record with the same source code or source UUID already exists.",
    { details: { kind, key } },
  );
}

function dependencyExists(dependencies: readonly string[]): InfrastructureDependencyError {
  return new InfrastructureDependencyError(
    "Soft deletion refused: active dependent records still reference this record.",
    { details: { dependencies: dependencies.join(","), count: String(dependencies.length) } },
  );
}

function unknownAssignee(field: string, reason = "missing"): UnknownInfrastructureAssigneeError {
  return new UnknownInfrastructureAssigneeError(
    "The assignment does not reference an existing active directory record.",
    { field, details: { reason } },
  );
}

function secretReferenceInvalid(
  field: string,
  reason: string,
): InfrastructureSecretReferenceError {
  return new InfrastructureSecretReferenceError(
    "The secret reference is malformed or unsupported.",
    { field, details: { reason } },
  );
}

function secretValueRejected(field: string, reason = "raw_value"): InfrastructureSecretValueError {
  return new InfrastructureSecretValueError(
    "Raw credential values are not accepted; store an opaque vault reference instead.",
    { field, details: { reason } },
  );
}

/* ------------------------------------------------------------------------------------------------
 * Fixed markers and canonical vocabulary
 * ---------------------------------------------------------------------------------------------- */

/** Exact M-003 permission vocabulary; an ad-hoc permission fails closed with a policy violation. */
export const CANONICAL_IDENTITY_PERMISSIONS = Object.freeze([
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
export type CanonicalIdentityPermission = (typeof CANONICAL_IDENTITY_PERMISSIONS)[number];

/**
 * M-003 defines no infrastructure-specific permission, so infrastructure reads reuse project:read and
 * infrastructure writes reuse user:manage. Contract refinement reported to the controller; no ad-hoc
 * permission is invented or accepted.
 */
export const INFRASTRUCTURE_PERMISSION_POLICY = Object.freeze({
  read: "project:read",
  write: "user:manage",
} as const);

export const INFRASTRUCTURE_LOG_MARKERS = Object.freeze({
  validateOwner: "[InfrastructureDirectory][SystemService][BLOCK_VALIDATE_OWNER]",
  resolveSecretRef: "[InfrastructureDirectory][MailboxService][BLOCK_RESOLVE_SECRET_REF]",
  validateSecretRef: "[InfrastructureDirectory][SecretReferenceGuard][BLOCK_VALIDATE_SECRET_REF]",
  validateDatabaseOwner: "[InfrastructureDirectory][DatabaseService][BLOCK_VALIDATE_OWNER]",
  assertAccess: "[InfrastructureDirectory][AccessGuard][BLOCK_ASSERT_ACCESS]",
  checkDependency: "[InfrastructureDirectory][DependencyGuard][BLOCK_CHECK_DEPENDENCY]",
  upsert: "[InfrastructureDirectory][UpsertGuard][BLOCK_UPSERT_IDEMPOTENT]",
});

export const INFRASTRUCTURE_ENTITY_KINDS = Object.freeze([
  "clientSystem",
  "database",
  "server",
  "service",
  "cloudAccount",
  "mailbox",
] as const);
export type InfrastructureEntityKind = (typeof INFRASTRUCTURE_ENTITY_KINDS)[number];

const EMPTY_IDS: readonly string[] = Object.freeze([]);
const EMPTY_REDACTIONS: readonly string[] = Object.freeze([]);
const MAX_IDENTIFIER_LENGTH = 128;
const MAX_SECRET_REFERENCE_LENGTH = 512;
const MAX_DESCRIPTION_LENGTH = 4_000;
const CLIENT_SYSTEM_NAME_LIMIT = 50;
const DATABASE_NAME_LIMIT = 150;
const SERVER_NAME_LIMIT = 150;
const SERVICE_NAME_LIMIT = 150;
const CLOUD_ACCOUNT_NAME_LIMIT = 150;
const MAILBOX_NAME_LIMIT = 25;
const DEFAULT_ADDRESS_LIMIT = 255;
const DEFAULT_LOGIN_LIMIT = 128;
const DEFAULT_FOLDER_LIMIT = 255;
const EMAIL_LIMIT = 254;

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const LINE_BREAK_PATTERN = /[\r\n]/;
const WHITESPACE_PATTERN = /\s/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SOURCE_CODE_PATTERN = /^[0-9A-Za-zА-Яа-яЁё_-]{1,9}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/* ------------------------------------------------------------------------------------------------
 * Enum parity with the canonical M-014 catalogue (values are the dump's own Russian names)
 * ---------------------------------------------------------------------------------------------- */

export const INFRASTRUCTURE_ENUM_NAMES = Object.freeze({
  serverOwner: "ВладельцыСервера",
  serverRight: "ПраваНаСервере",
  logRetention: "СрокиХраненияЖурналовРегистрации",
  smtpAuthentication: "ВидНастройкиАутентификацииSMTP",
});

export const INFRASTRUCTURE_ENUM_VALUES = Object.freeze({
  serverOwner: Object.freeze(["Наш", "Клиентский", "Виртуалка"] as const),
  serverRight: Object.freeze(["Администратор", "Пользователь", "Клиент"] as const),
  logRetention: Object.freeze([
    "Месяц",
    "Квартал",
    "Полугодие",
    "Год",
    "НеТребуется",
    "ЖурналОтключен",
  ] as const),
  smtpAuthentication: Object.freeze(["Нет", "ПолучатьССервера", "РучнаяНастройка"] as const),
});

export type ServerOwnerKind = (typeof INFRASTRUCTURE_ENUM_VALUES.serverOwner)[number];
export type ServerRight = (typeof INFRASTRUCTURE_ENUM_VALUES.serverRight)[number];
export type DatabaseLogRetention = (typeof INFRASTRUCTURE_ENUM_VALUES.logRetention)[number];
export type SmtpAuthentication =
  (typeof INFRASTRUCTURE_ENUM_VALUES.smtpAuthentication)[number];

let enumCatalogCache: EnumCatalog | null = null;

function infrastructureEnumCatalog(): EnumCatalog {
  enumCatalogCache ??= createEnumCatalog();
  return enumCatalogCache;
}

function canonicalEnumValues(enumName: string): readonly string[] {
  try {
    return infrastructureEnumCatalog().valuesOf(enumName).map((value) => value.name);
  } catch {
    throw invalid("enum", `The canonical M-014 catalogue has no ${enumName} enum.`);
  }
}

/** Prove that the local dump transcription still matches the canonical M-014 catalogue. */
function verifyInfrastructureEnumParity(): void {
  for (const key of Object.keys(
    INFRASTRUCTURE_ENUM_VALUES,
  ) as (keyof typeof INFRASTRUCTURE_ENUM_VALUES)[]) {
    const enumName = INFRASTRUCTURE_ENUM_NAMES[key];
    const expected: readonly string[] = INFRASTRUCTURE_ENUM_VALUES[key];
    const actual = canonicalEnumValues(enumName);
    const matches =
      actual.length === expected.length &&
      expected.every((name, index) => actual[index] === name);
    if (!matches) {
      throw invalid("enum", `${enumName} no longer matches the SUP 2.05 dump.`);
    }
  }
}

function optionalEnum<T extends string>(
  value: unknown,
  field: string,
  allowed: readonly T[],
): T | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw invalid(field, "must be a string enum value.");
  const match = allowed.find((candidate) => candidate === value);
  if (match === undefined) {
    throw invalid(field, `must be one of: ${allowed.join(", ")}.`);
  }
  return match;
}

/* ------------------------------------------------------------------------------------------------
 * Secret references: opaque vault handles only, never values
 * ---------------------------------------------------------------------------------------------- */

declare const secretReferenceBrand: unique symbol;

/** Opaque vault reference identifier. It is safe to project and to persist; it is never logged. */
export type SecretReference = string & { readonly [secretReferenceBrand]: true };

const VAULT_REFERENCE_PATTERN =
  /^vault:\/\/[a-z][a-z0-9-]{0,31}(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}){1,8}$/;
const URL_CREDENTIAL_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/;
const CREDENTIAL_ASSIGNMENT_PATTERN =
  /(?:^|[;\s])(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|connectionstring)\s*[:=]/i;
const BEARER_PATTERN = /^Bearer\s+\S+/i;
const BASIC_PATTERN = /^Basic\s+[A-Za-z0-9+/=]{8,}$/i;
const PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const OPAQUE_TOKEN_PATTERN = /^[A-Za-z0-9+/=_-]{40,}$/;

function looksLikeRawCredential(value: string): boolean {
  return (
    URL_CREDENTIAL_PATTERN.test(value) ||
    CREDENTIAL_ASSIGNMENT_PATTERN.test(value) ||
    BEARER_PATTERN.test(value) ||
    BASIC_PATTERN.test(value) ||
    PRIVATE_KEY_PATTERN.test(value) ||
    OPAQUE_TOKEN_PATTERN.test(value)
  );
}

/** Non-throwing shape check used by projections and adapters. */
export function isSecretReference(value: unknown): value is SecretReference {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_SECRET_REFERENCE_LENGTH &&
    !looksLikeRawCredential(value) &&
    VAULT_REFERENCE_PATTERN.test(value)
  );
}

// START_CONTRACT: parseSecretReference
// INPUTS: Untrusted value; only an opaque vault:// reference with a mount and at least one path segment is accepted.
// OUTPUTS: Branded SecretReference that is safe to persist and project.
// ERRORS: INFRASTRUCTUREDIRECTORY_SECRET_VALUE_REJECTED for raw credential-looking or plain values,
//         INFRASTRUCTUREDIRECTORY_SECRET_REFERENCE_INVALID for malformed or unsupported reference shapes.
// END_CONTRACT: parseSecretReference
export function parseSecretReference(value: unknown, field = "secret"): SecretReference {
  // START_BLOCK_VALIDATE_SECRET_REF
  if (typeof value !== "string" || value.length === 0) {
    throw invalid(field, "must be a vault reference string.");
  }
  if (value !== value.trim()) {
    throw secretReferenceInvalid(field, "surrounding_whitespace");
  }
  if (value.length > MAX_SECRET_REFERENCE_LENGTH) {
    throw secretReferenceInvalid(field, "too_long");
  }
  if (looksLikeRawCredential(value)) {
    throw secretValueRejected(field);
  }
  if (!value.startsWith("vault://")) {
    if (value.includes("://") || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)) {
      throw secretReferenceInvalid(field, "unsupported_scheme");
    }
    throw secretValueRejected(field);
  }
  if (!VAULT_REFERENCE_PATTERN.test(value)) {
    throw secretReferenceInvalid(field, "malformed");
  }
  // END_BLOCK_VALIDATE_SECRET_REF
  return value as SecretReference;
}

/** Provider metadata returned by the resolver. Implementations must never return secret material. */
export interface SecretReferenceMetadata {
  readonly reference: SecretReference;
  readonly provider: string;
  readonly available: boolean;
  readonly expiresAt?: UtcTimestamp;
}

/** Vault-facing port. Only existence/readiness metadata crosses this boundary, never a value. */
export interface SecretReferenceResolver {
  readonly resolve: (reference: SecretReference) => Promise<SecretReferenceMetadata | null>;
}

/* ------------------------------------------------------------------------------------------------
 * Actor, permissions and access decisions
 * ---------------------------------------------------------------------------------------------- */

export type InfrastructureActorKind = "internal" | "client";

export interface InfrastructureActor {
  readonly id: string;
  readonly kind: InfrastructureActorKind;
  readonly tenantId: string;
  /** Client actors carry their counterparty id here and can only read their own infrastructure. */
  readonly employerId: string;
  /** Untrusted claims validated against the canonical M-003 vocabulary on every call. */
  readonly permissions: readonly string[];
}

export type InfrastructureOperation = "read" | "write";

function assertActor(value: unknown): InfrastructureActor {
  const fields = asFields(value, "actor");
  const id = assertIdentifier(fields["id"], "actor.id");
  const kind = fields["kind"];
  if (kind !== "internal" && kind !== "client") {
    throw invalid("actor.kind", "must be 'internal' or 'client'.");
  }
  const tenantId = assertIdentifier(fields["tenantId"], "actor.tenantId");
  const employerId = assertIdentifier(fields["employerId"], "actor.employerId");
  const rawPermissions = fields["permissions"];
  if (!Array.isArray(rawPermissions)) {
    throw invalid("actor.permissions", "must be an array of canonical permissions.");
  }
  const permissions: string[] = [];
  for (const rawPermission of rawPermissions) {
    if (
      typeof rawPermission !== "string" ||
      !CANONICAL_IDENTITY_PERMISSIONS.some((permission) => permission === rawPermission)
    ) {
      // START_BLOCK_VALIDATE_PERMISSION
      throw policyViolation("non_canonical_permission", {
        permission:
          typeof rawPermission === "string" ? rawPermission.slice(0, 64) : typeof rawPermission,
      });
      // END_BLOCK_VALIDATE_PERMISSION
    }
    if (!permissions.includes(rawPermission)) permissions.push(rawPermission);
  }
  return Object.freeze({
    id,
    kind,
    tenantId,
    employerId,
    permissions: Object.freeze(permissions),
  });
}

function logMarker(logger: InfrastructureLogger, marker: string): void {
  logger.info(marker);
}

function assertPermission(actor: InfrastructureActor, operation: InfrastructureOperation): void {
  const required =
    operation === "read"
      ? INFRASTRUCTURE_PERMISSION_POLICY.read
      : INFRASTRUCTURE_PERMISSION_POLICY.write;
  if (!actor.permissions.includes(required)) {
    throw policyViolation("missing_permission", { required });
  }
}

// START_BLOCK_ASSERT_ACCESS
/**
 * Read gate: internal actors need the canonical read permission; client actors additionally need
 * employerId === ownerClientId, and are denied entirely for internal-only entities.
 */
function assertRead(
  logger: InfrastructureLogger,
  actor: InfrastructureActor,
  ownerClientId: string | null,
  internalOnly = false,
): void {
  assertPermission(actor, "read");
  if (actor.kind === "internal") {
    logMarker(logger, INFRASTRUCTURE_LOG_MARKERS.assertAccess);
    return;
  }
  if (internalOnly || ownerClientId === null) {
    throw policyViolation("internal_only");
  }
  if (ownerClientId !== actor.employerId) {
    throw policyViolation("client_employer_scope");
  }
  logMarker(logger, INFRASTRUCTURE_LOG_MARKERS.assertAccess);
}

/** Write gate: infrastructure is internally administered; client actors never write. */
function assertWrite(logger: InfrastructureLogger, actor: InfrastructureActor): void {
  assertPermission(actor, "write");
  if (actor.kind !== "internal") {
    throw policyViolation("client_write_denied");
  }
  logMarker(logger, INFRASTRUCTURE_LOG_MARKERS.assertAccess);
}

/**
 * Resolve the client scope for a list query. Internal actors keep the requested filter; client actors
 * are pinned to their own employer and may not request another counterparty.
 */
function resolveListClientScope(
  logger: InfrastructureLogger,
  actor: InfrastructureActor,
  requestedClientId: string | undefined,
): string | undefined {
  assertPermission(actor, "read");
  if (actor.kind === "internal") {
    logMarker(logger, INFRASTRUCTURE_LOG_MARKERS.assertAccess);
    return requestedClientId;
  }
  if (requestedClientId !== undefined && requestedClientId !== actor.employerId) {
    throw policyViolation("client_employer_scope");
  }
  logMarker(logger, INFRASTRUCTURE_LOG_MARKERS.assertAccess);
  return actor.employerId;
}
// END_BLOCK_ASSERT_ACCESS

/* ------------------------------------------------------------------------------------------------
 * Field validators
 * ---------------------------------------------------------------------------------------------- */

function asFields(value: unknown, field: string): Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw invalid(field, "must be a plain object.");
  }
  return value as Readonly<Record<string, unknown>>;
}

function requiredText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string") throw invalid(field, "must be a string.");
  if (value.length === 0) throw invalid(field, "must not be empty.");
  if (value.length > maxLength) {
    throw invalid(field, `must be at most ${maxLength} characters.`);
  }
  if (value !== value.trim()) throw invalid(field, "must not start or end with whitespace.");
  if (CONTROL_CHARACTER_PATTERN.test(value) || LINE_BREAK_PATTERN.test(value)) {
    throw invalid(field, "must not contain line breaks or control characters.");
  }
  return value;
}

function optionalText(
  value: unknown,
  field: string,
  maxLength: number,
  allowLineBreaks = false,
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw invalid(field, "must be a string.");
  if (value.length > maxLength) {
    throw invalid(field, `must be at most ${maxLength} characters.`);
  }
  if (value !== value.trim()) throw invalid(field, "must not start or end with whitespace.");
  if (CONTROL_CHARACTER_PATTERN.test(value)) {
    throw invalid(field, "must not contain control characters.");
  }
  if (!allowLineBreaks && LINE_BREAK_PATTERN.test(value)) {
    throw invalid(field, "must not contain line breaks.");
  }
  return value;
}

function assertIdentifier(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw invalid(field, "must be a non-empty identifier string.");
  }
  if (value.length > MAX_IDENTIFIER_LENGTH) {
    throw invalid(field, `must be at most ${MAX_IDENTIFIER_LENGTH} characters.`);
  }
  if (WHITESPACE_PATTERN.test(value) || CONTROL_CHARACTER_PATTERN.test(value)) {
    throw invalid(field, "must not contain whitespace or control characters.");
  }
  return value;
}

function optionalIdentifier(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  return assertIdentifier(value, field);
}

function assertIdentifierList(value: unknown, field: string): readonly string[] {
  if (value === undefined || value === null) return EMPTY_IDS;
  if (!Array.isArray(value)) throw invalid(field, "must be an array of identifiers.");
  const result: string[] = [];
  for (const entry of value) {
    const identifier = assertIdentifier(entry, field);
    if (!result.includes(identifier)) result.push(identifier);
  }
  return Object.freeze(result);
}

function optionalBoolean(value: unknown, field: string, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "boolean") throw invalid(field, "must be a boolean.");
  return value;
}

function assertVersion(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw invalid(field, "must be a non-negative integer version.");
  }
  return value;
}

function assertUtcTimestampValue(value: unknown, field: string): UtcTimestamp {
  try {
    return toUtcTimestamp(value);
  } catch {
    throw invalid(field, "must be a valid ISO-8601 UTC timestamp or Date.");
  }
}

function optionalUtcTimestamp(value: unknown, field: string): UtcTimestamp | null {
  if (value === undefined || value === null) return null;
  return assertUtcTimestampValue(value, field);
}

function decimalText(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw invalid(field, "must be a plain decimal string such as \"1500.00\".");
  }
  try {
    return formatDecimal(parseDecimal(value));
  } catch {
    throw invalid(field, "must be a plain decimal string such as \"1500.00\".");
  }
}

function optionalDecimalText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  return decimalText(value, field);
}

function optionalPort(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  const text = decimalText(value, field);
  const numeric = Number(text);
  if (!Number.isInteger(numeric) || numeric < 1 || numeric > 65_535) {
    throw invalid(field, "must be an integer TCP port from 1 through 65535.");
  }
  return text;
}

function requiredEmail(value: unknown, field: string): string {
  const text = requiredText(value, field, EMAIL_LIMIT);
  if (!EMAIL_PATTERN.test(text)) throw invalid(field, "must be a valid e-mail address.");
  return text;
}

function optionalSourceCode(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !SOURCE_CODE_PATTERN.test(value)) {
    throw invalid("sourceCode", "must be 1-9 letters, digits, underscores or dashes.");
  }
  return value;
}

function optionalSourceUuid(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw invalid("sourceUuid", "must be a UUID string.");
  const normalized = value.toLowerCase();
  if (!UUID_PATTERN.test(normalized)) throw invalid("sourceUuid", "must be a UUID string.");
  return normalized;
}

function currentTimestamp(context: InfrastructureContext): UtcTimestamp {
  try {
    return toUtcTimestamp(context.clock.now());
  } catch {
    throw invalid("clock", "must return a valid Date or ISO-8601 timestamp.");
  }
}

function nextId(context: InfrastructureContext): string {
  return assertIdentifier(context.ids(), "id");
}

function pickField(
  fields: Readonly<Record<string, unknown>>,
  key: string,
  fallback: unknown,
): unknown {
  return fields[key] === undefined ? fallback : fields[key];
}

/* ------------------------------------------------------------------------------------------------
 * Records (dump field mapping is documented per interface)
 * ---------------------------------------------------------------------------------------------- */

export interface InfrastructureRecordBase {
  readonly id: string;
  readonly tenantId: string;
  readonly kind: InfrastructureEntityKind;
  readonly name: string;
  readonly description: string | null;
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
  readonly version: number;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
  readonly deletedAt: UtcTimestamp | null;
  readonly deletedBy: string | null;
}

/**
 * Delivery team from Системы: Менеджер, Программист, Аналитик (Сотрудники), Инициатор and
 * МенеджерПоСогласованиюRFC (СотрудникиКлиента of the owning counterparty), Куратор (Сотрудники).
 */
export interface SystemDeliveryTeam {
  readonly managerId: string;
  readonly programmerId: string;
  readonly analystId: string | null;
  readonly initiatorId: string | null;
  readonly curatorId: string | null;
  readonly rfcApprovalManagerId: string | null;
}

/** Системы: owned by Catalog.Контрагенты, hierarchy folders and items, CodeLength 9, DescriptionLength 50. */
export interface ClientSystemRecord extends InfrastructureRecordBase {
  readonly kind: "clientSystem";
  /** Owner from Системы.Owners = Catalog.Контрагенты. */
  readonly clientId: string;
  /** Системы is HierarchyFoldersAndItems with LevelCount 2: a folder groups child systems. */
  readonly isFolder: boolean;
  /** Parent folder/item reference; null for a root node. Nesting is limited to two levels. */
  readonly parentId: string | null;
  /** РелизнаяПолитика (xs:boolean). */
  readonly releasePolicy: boolean;
  /** РасположениеХранилища (xs:string, required in the dump). */
  readonly storageLocation: string;
  readonly deliveryTeam: SystemDeliveryTeam;
  /** Tabular section Исполнители/Исполнитель (Сотрудники). */
  readonly executorIds: readonly string[];
  /** Tabular section Менеджеры/Менеджер (Сотрудники). */
  readonly managerIds: readonly string[];
  /** ПутьКБазе (CatalogRef.Базы); must reference a database of the same client. */
  readonly primaryDatabaseId: string | null;
}

/** Базы.ПользователиБазы row: logins are plain directory data, passwords are vault reference ids only. */
export interface DatabaseUserCredential {
  readonly employeeId: string;
  readonly databaseLogin: string | null;
  readonly storageLogin: string | null;
  readonly databasePasswordRef: SecretReference | null;
  readonly storagePasswordRef: SecretReference | null;
}

/** Базы: owned by Catalog.Системы, CodeLength 9, DescriptionLength 150. */
export interface DatabaseRecord extends InfrastructureRecordBase {
  readonly kind: "database";
  readonly systemId: string;
  /** Derived from the owning system; must always equal ClientSystemRecord.clientId. */
  readonly clientId: string;
  /** Сервер (CatalogRef.Сервера, required). */
  readonly serverId: string;
  /** ПутьКБазе. */
  readonly databasePath: string | null;
  /** ДатаПоследнейЗаливкиДанныхВБазу (FillChecking=ShowError, so required when a database is created). */
  readonly lastDataLoadAt: UtcTimestamp | null;
  /** Боевая. */
  readonly production: boolean;
  /** Файловая. */
  readonly fileBased: boolean;
  /** ИмяСервера. */
  readonly serverName: string | null;
  /** ИмяБазыНаСервере. */
  readonly databaseNameOnServer: string | null;
  /** АдресПубликацииНаВебСервере. */
  readonly webPublicationAddress: string | null;
  /** СрокХраненияЖурналаРегистрации (EnumRef). */
  readonly logRetention: DatabaseLogRetention | null;
  readonly users: readonly DatabaseUserCredential[];
}

/** Сервера.УчеткиНаСерверах row. СотрудникКлиент stays a free-text dump label; the account user is a directory id. */
export interface ServerAccount {
  readonly clientEmployeeLabel: string | null;
  readonly userId: string;
  readonly login: string | null;
  readonly passwordRef: SecretReference | null;
  readonly active: boolean;
  /** ПраваНаСервере. */
  readonly right: ServerRight | null;
  readonly startsAt: UtcTimestamp | null;
  readonly endsAt: UtcTimestamp | null;
}

/** Сервера: no catalog owner in the dump, so tenant-scoped only; owner kind is the dump's own classifier. */
export interface ServerRecord extends InfrastructureRecordBase {
  readonly kind: "server";
  /** IpАдрес (required in the dump). */
  readonly ipAddress: string;
  /** Тест. */
  readonly test: boolean;
  /** Администратор (Сотрудники, required). */
  readonly administratorId: string;
  /** ВладелецСервера: Наш | Клиентский | Виртуалка. */
  readonly ownerKind: ServerOwnerKind | null;
  /** Стоимость (xs:decimal). */
  readonly cost: string | null;
  /** МаксимальноеКоличествоПользователей (xs:decimal). */
  readonly maxUsers: string | null;
  /** ПотенциальныйДоход (xs:decimal). */
  readonly potentialRevenue: string | null;
  readonly accounts: readonly ServerAccount[];
}

/** Сервисы: Клиент is a required CatalogRef.Контрагенты owner-like attribute. */
export interface ServiceRecord extends InfrastructureRecordBase {
  readonly kind: "service";
  readonly clientId: string;
  /** Адрес (required). */
  readonly address: string;
  /** Логин (not a secret; never logged). */
  readonly login: string | null;
  /** Пароль stored as an opaque vault reference only. */
  readonly passwordRef: SecretReference | null;
  /** Администратор (Сотрудники). */
  readonly administratorId: string | null;
}

/** УчетныеЗаписиОблаков. */
export interface CloudAccountRecord extends InfrastructureRecordBase {
  readonly kind: "cloudAccount";
  /** Сервер (required). */
  readonly serverId: string;
  /** Клиент (required). */
  readonly clientId: string;
  /** СотрудникКлиент free-text label from the dump. */
  readonly clientEmployeeLabel: string | null;
  /** Пользователь (Сотрудники or СотрудникиКлиента, required). */
  readonly userId: string;
  /** Логин (required, not a secret; never logged). */
  readonly login: string;
  /** Пароль stored as an opaque vault reference only. */
  readonly passwordRef: SecretReference | null;
  readonly active: boolean;
  /** ПравоНаСервере (singular attribute). */
  readonly right: ServerRight | null;
  /** Tabular section ПраваНаСервере/Право. */
  readonly rights: readonly ServerRight[];
  /** ДатаНачалаПользования (required). */
  readonly startsAt: UtcTimestamp;
  readonly endsAt: UtcTimestamp | null;
  /** ОплатаПоДругойЗаписи (self reference). */
  readonly paidByOtherAccountId: string | null;
  /** Техническая. */
  readonly technical: boolean;
}

export interface MailboxImapConfig {
  readonly enabled: boolean;
  readonly ssl: boolean;
  readonly port: string | null;
  readonly serverAddress: string | null;
  readonly user: string | null;
  readonly passwordRef: SecretReference | null;
  readonly incomingFolder: string | null;
  readonly outgoingFolder: string | null;
}

export interface MailboxProtocolConfig {
  readonly port: string | null;
  readonly serverAddress: string | null;
  readonly user: string | null;
  readonly passwordRef: SecretReference | null;
}

export interface MailboxSmtpConfig extends MailboxProtocolConfig {
  readonly authentication: SmtpAuthentication | null;
}

/**
 * ПочтовыеЯщики: the dump has no owner and no counterparty attribute, so the mailbox is internal-only.
 * An owning client/system link is deliberately NOT modelled; it is deferred to the M-041 mail mapping.
 */
export interface MailboxRecord extends InfrastructureRecordBase {
  readonly kind: "mailbox";
  /** Email. */
  readonly email: string;
  /** ТаймаутИнтернетПочты (xs:decimal; the dump declares no unit). */
  readonly internetMailTimeout: string | null;
  readonly imap: MailboxImapConfig | null;
  readonly pop3: MailboxProtocolConfig | null;
  readonly smtp: MailboxSmtpConfig | null;
}

export type InfrastructureEntity =
  | ClientSystemRecord
  | DatabaseRecord
  | ServerRecord
  | ServiceRecord
  | CloudAccountRecord
  | MailboxRecord;

/* ------------------------------------------------------------------------------------------------
 * Command DTOs
 * ---------------------------------------------------------------------------------------------- */

export interface SystemDeliveryTeamInput {
  readonly managerId: string;
  readonly programmerId: string;
  readonly analystId?: string | null;
  readonly initiatorId?: string | null;
  readonly curatorId?: string | null;
  readonly rfcApprovalManagerId?: string | null;
}

export interface ClientSystemCreateInput {
  readonly clientId: string;
  readonly name: string;
  readonly description?: string | null;
  readonly sourceCode?: string | null;
  readonly sourceUuid?: string | null;
  /** Системы hierarchy: mark a folder node (root-only grouping) or an item. */
  readonly isFolder?: boolean;
  /** Optional parent node; the hierarchy accepts at most two levels. */
  readonly parentId?: string | null;
  readonly releasePolicy?: boolean;
  readonly storageLocation: string;
  readonly deliveryTeam: SystemDeliveryTeamInput;
  readonly executorIds?: readonly string[];
  readonly managerIds?: readonly string[];
  readonly primaryDatabaseId?: string | null;
}

export interface ClientSystemUpdateInput {
  readonly id: string;
  readonly expectedVersion: number;
  readonly clientId?: string;
  readonly name?: string;
  readonly description?: string | null;
  readonly isFolder?: boolean;
  readonly parentId?: string | null;
  readonly releasePolicy?: boolean;
  readonly storageLocation?: string;
  readonly deliveryTeam?: SystemDeliveryTeamInput;
  readonly executorIds?: readonly string[];
  readonly managerIds?: readonly string[];
  readonly primaryDatabaseId?: string | null;
}

export interface DatabaseUserInput {
  readonly employeeId: string;
  readonly databaseLogin?: string | null;
  readonly storageLogin?: string | null;
  readonly databasePasswordRef?: string | null;
  readonly storagePasswordRef?: string | null;
}

export interface DatabaseCreateInput {
  readonly systemId: string;
  readonly clientId?: string | null;
  readonly name: string;
  readonly description?: string | null;
  readonly sourceCode?: string | null;
  readonly sourceUuid?: string | null;
  readonly serverId: string;
  readonly databasePath?: string | null;
  readonly lastDataLoadAt?: string | Date | null;
  readonly production?: boolean;
  readonly fileBased?: boolean;
  readonly serverName?: string | null;
  readonly databaseNameOnServer?: string | null;
  readonly webPublicationAddress?: string | null;
  readonly logRetention?: DatabaseLogRetention | null;
  readonly users?: readonly DatabaseUserInput[];
}

export interface DatabaseUpdateInput {
  readonly id: string;
  readonly expectedVersion: number;
  readonly systemId?: string;
  readonly clientId?: string;
  readonly name?: string;
  readonly description?: string | null;
  readonly serverId?: string;
  readonly databasePath?: string | null;
  readonly lastDataLoadAt?: string | Date | null;
  readonly production?: boolean;
  readonly fileBased?: boolean;
  readonly serverName?: string | null;
  readonly databaseNameOnServer?: string | null;
  readonly webPublicationAddress?: string | null;
  readonly logRetention?: DatabaseLogRetention | null;
  readonly users?: readonly DatabaseUserInput[];
}

export interface ServerAccountInput {
  readonly userId: string;
  readonly clientEmployeeLabel?: string | null;
  readonly login?: string | null;
  readonly passwordRef?: string | null;
  readonly active?: boolean;
  readonly right?: ServerRight | null;
  readonly startsAt?: string | Date | null;
  readonly endsAt?: string | Date | null;
}

export interface ServerCreateInput {
  readonly name: string;
  readonly description?: string | null;
  readonly sourceCode?: string | null;
  readonly sourceUuid?: string | null;
  readonly ipAddress: string;
  readonly test?: boolean;
  readonly administratorId: string;
  readonly ownerKind?: ServerOwnerKind | null;
  readonly cost?: string | null;
  readonly maxUsers?: string | null;
  readonly potentialRevenue?: string | null;
  readonly accounts?: readonly ServerAccountInput[];
}

export interface ServerUpdateInput {
  readonly id: string;
  readonly expectedVersion: number;
  readonly name?: string;
  readonly description?: string | null;
  readonly ipAddress?: string;
  readonly test?: boolean;
  readonly administratorId?: string;
  readonly ownerKind?: ServerOwnerKind | null;
  readonly cost?: string | null;
  readonly maxUsers?: string | null;
  readonly potentialRevenue?: string | null;
  readonly accounts?: readonly ServerAccountInput[];
}

export interface ServiceCreateInput {
  readonly clientId: string;
  readonly name: string;
  readonly description?: string | null;
  readonly sourceCode?: string | null;
  readonly sourceUuid?: string | null;
  readonly address: string;
  readonly login?: string | null;
  readonly passwordRef?: string | null;
  readonly administratorId?: string | null;
}

export interface ServiceUpdateInput {
  readonly id: string;
  readonly expectedVersion: number;
  readonly clientId?: string;
  readonly name?: string;
  readonly description?: string | null;
  readonly address?: string;
  readonly login?: string | null;
  readonly passwordRef?: string | null;
  readonly administratorId?: string | null;
}

export interface CloudAccountCreateInput {
  readonly serverId: string;
  readonly clientId: string;
  readonly name: string;
  readonly description?: string | null;
  readonly sourceCode?: string | null;
  readonly sourceUuid?: string | null;
  readonly clientEmployeeLabel?: string | null;
  readonly userId: string;
  readonly login: string;
  readonly passwordRef?: string | null;
  readonly active?: boolean;
  readonly right?: ServerRight | null;
  readonly rights?: readonly ServerRight[];
  readonly startsAt: string | Date;
  readonly endsAt?: string | Date | null;
  readonly paidByOtherAccountId?: string | null;
  readonly technical?: boolean;
}

export interface CloudAccountUpdateInput {
  readonly id: string;
  readonly expectedVersion: number;
  readonly serverId?: string;
  readonly clientId?: string;
  readonly name?: string;
  readonly description?: string | null;
  readonly clientEmployeeLabel?: string | null;
  readonly userId?: string;
  readonly login?: string;
  readonly passwordRef?: string | null;
  readonly active?: boolean;
  readonly right?: ServerRight | null;
  readonly rights?: readonly ServerRight[];
  readonly startsAt?: string | Date;
  readonly endsAt?: string | Date | null;
  readonly paidByOtherAccountId?: string | null;
  readonly technical?: boolean;
}

export interface MailboxImapInput {
  readonly enabled?: boolean;
  readonly ssl?: boolean;
  readonly port?: string | null;
  readonly serverAddress?: string | null;
  readonly user?: string | null;
  readonly passwordRef?: string | null;
  readonly incomingFolder?: string | null;
  readonly outgoingFolder?: string | null;
}

export interface MailboxProtocolInput {
  readonly port?: string | null;
  readonly serverAddress?: string | null;
  readonly user?: string | null;
  readonly passwordRef?: string | null;
}

export interface MailboxSmtpInput extends MailboxProtocolInput {
  readonly authentication?: SmtpAuthentication | null;
}

export interface MailboxCreateInput {
  readonly name: string;
  readonly description?: string | null;
  readonly sourceCode?: string | null;
  readonly sourceUuid?: string | null;
  readonly email: string;
  readonly internetMailTimeout?: string | null;
  readonly imap?: MailboxImapInput | null;
  readonly pop3?: MailboxProtocolInput | null;
  readonly smtp?: MailboxSmtpInput | null;
}

export interface MailboxUpdateInput {
  readonly id: string;
  readonly expectedVersion: number;
  readonly name?: string;
  readonly description?: string | null;
  readonly email?: string;
  readonly internetMailTimeout?: string | null;
  readonly imap?: MailboxImapInput | null;
  readonly pop3?: MailboxProtocolInput | null;
  readonly smtp?: MailboxSmtpInput | null;
}

export interface SoftDeleteInput {
  readonly id: string;
  readonly expectedVersion: number;
}

export interface SoftDeleteResult {
  readonly id: string;
  readonly deletedAt: UtcTimestamp;
  readonly version: number;
}

export interface UpsertResult<TView> {
  readonly view: TView;
  readonly created: boolean;
  readonly changed: boolean;
}

export interface SystemListFilter {
  readonly clientId?: string;
  /** undefined = every node, null = root nodes only, an id = direct children of that node. */
  readonly parentId?: string | null;
}

export interface DatabaseListFilter {
  readonly systemId?: string;
  readonly serverId?: string;
  readonly clientId?: string;
}

export interface ServerListFilter {
  readonly ownerKind?: ServerOwnerKind;
}

export interface ServiceListFilter {
  readonly clientId?: string;
}

export interface CloudAccountListFilter {
  readonly clientId?: string;
  readonly serverId?: string;
}

/* ------------------------------------------------------------------------------------------------
 * API projections: reference ids only, never secret values
 * ---------------------------------------------------------------------------------------------- */

export interface ClientSystemView {
  readonly kind: "clientSystem";
  readonly id: string;
  readonly clientId: string;
  readonly isFolder: boolean;
  readonly parentId: string | null;
  readonly name: string;
  readonly description: string | null;
  readonly releasePolicy: boolean;
  readonly storageLocation: string | null;
  readonly deliveryTeam: SystemDeliveryTeam | null;
  readonly executorIds: readonly string[];
  readonly managerIds: readonly string[];
  readonly primaryDatabaseId: string | null;
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
  readonly version: number;
  readonly updatedAt: UtcTimestamp;
  readonly redactedFields: readonly string[];
}

export interface DatabaseUserView {
  readonly employeeId: string;
  readonly databaseLogin: string | null;
  readonly storageLogin: string | null;
  readonly databasePasswordRef: SecretReference | null;
  readonly storagePasswordRef: SecretReference | null;
}

export interface DatabaseView {
  readonly kind: "database";
  readonly id: string;
  readonly systemId: string;
  readonly clientId: string;
  readonly name: string;
  readonly description: string | null;
  readonly serverId: string | null;
  readonly databasePath: string | null;
  readonly lastDataLoadAt: UtcTimestamp | null;
  readonly production: boolean;
  readonly fileBased: boolean;
  readonly serverName: string | null;
  readonly databaseNameOnServer: string | null;
  readonly webPublicationAddress: string | null;
  readonly logRetention: DatabaseLogRetention | null;
  readonly users: readonly DatabaseUserView[];
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
  readonly version: number;
  readonly updatedAt: UtcTimestamp;
  readonly redactedFields: readonly string[];
}

export interface ServerAccountView {
  readonly clientEmployeeLabel: string | null;
  readonly userId: string;
  readonly login: string | null;
  readonly passwordRef: SecretReference | null;
  readonly active: boolean;
  readonly right: ServerRight | null;
  readonly startsAt: UtcTimestamp | null;
  readonly endsAt: UtcTimestamp | null;
}

export interface ServerView {
  readonly kind: "server";
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly ipAddress: string;
  readonly test: boolean;
  readonly administratorId: string;
  readonly ownerKind: ServerOwnerKind | null;
  readonly cost: string | null;
  readonly maxUsers: string | null;
  readonly potentialRevenue: string | null;
  readonly accounts: readonly ServerAccountView[];
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
  readonly version: number;
  readonly updatedAt: UtcTimestamp;
  readonly redactedFields: readonly string[];
}

export interface ServiceView {
  readonly kind: "service";
  readonly id: string;
  readonly clientId: string;
  readonly name: string;
  readonly description: string | null;
  readonly address: string | null;
  readonly login: string | null;
  readonly passwordRef: SecretReference | null;
  readonly administratorId: string | null;
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
  readonly version: number;
  readonly updatedAt: UtcTimestamp;
  readonly redactedFields: readonly string[];
}

export interface CloudAccountView {
  readonly kind: "cloudAccount";
  readonly id: string;
  readonly serverId: string;
  readonly clientId: string;
  readonly name: string;
  readonly description: string | null;
  readonly clientEmployeeLabel: string | null;
  readonly userId: string | null;
  readonly login: string | null;
  readonly passwordRef: SecretReference | null;
  readonly active: boolean;
  readonly right: ServerRight | null;
  readonly rights: readonly ServerRight[];
  readonly startsAt: UtcTimestamp;
  readonly endsAt: UtcTimestamp | null;
  readonly paidByOtherAccountId: string | null;
  readonly technical: boolean;
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
  readonly version: number;
  readonly updatedAt: UtcTimestamp;
  readonly redactedFields: readonly string[];
}

export interface MailboxView {
  readonly kind: "mailbox";
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly email: string;
  readonly internetMailTimeout: string | null;
  readonly imap: MailboxImapConfig | null;
  readonly pop3: MailboxProtocolConfig | null;
  readonly smtp: MailboxSmtpConfig | null;
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
  readonly version: number;
  readonly updatedAt: UtcTimestamp;
  readonly redactedFields: readonly string[];
}

function projectClientSystem(
  record: ClientSystemRecord,
  actor: InfrastructureActor,
): ClientSystemView {
  const base = {
    kind: "clientSystem" as const,
    id: record.id,
    clientId: record.clientId,
    isFolder: record.isFolder,
    parentId: record.parentId,
    name: record.name,
    releasePolicy: record.releasePolicy,
    primaryDatabaseId: record.primaryDatabaseId,
    version: record.version,
    updatedAt: record.updatedAt,
  };
  if (actor.kind === "client") {
    return {
      ...base,
      description: null,
      storageLocation: null,
      deliveryTeam: null,
      executorIds: EMPTY_IDS,
      managerIds: EMPTY_IDS,
      sourceCode: null,
      sourceUuid: null,
      redactedFields: Object.freeze([
        "description",
        "storageLocation",
        "deliveryTeam",
        "executorIds",
        "managerIds",
        "sourceCode",
        "sourceUuid",
      ]),
    };
  }
  return {
    ...base,
    description: record.description,
    storageLocation: record.storageLocation,
    deliveryTeam: record.deliveryTeam,
    executorIds: record.executorIds,
    managerIds: record.managerIds,
    sourceCode: record.sourceCode,
    sourceUuid: record.sourceUuid,
    redactedFields: EMPTY_REDACTIONS,
  };
}

function projectDatabase(record: DatabaseRecord, actor: InfrastructureActor): DatabaseView {
  const base = {
    kind: "database" as const,
    id: record.id,
    systemId: record.systemId,
    clientId: record.clientId,
    name: record.name,
    lastDataLoadAt: record.lastDataLoadAt,
    production: record.production,
    fileBased: record.fileBased,
    version: record.version,
    updatedAt: record.updatedAt,
  };
  if (actor.kind === "client") {
    return {
      ...base,
      description: null,
      serverId: null,
      databasePath: null,
      serverName: null,
      databaseNameOnServer: null,
      webPublicationAddress: null,
      logRetention: null,
      users: Object.freeze([]),
      sourceCode: null,
      sourceUuid: null,
      redactedFields: Object.freeze([
        "description",
        "serverId",
        "databasePath",
        "serverName",
        "databaseNameOnServer",
        "webPublicationAddress",
        "logRetention",
        "users",
        "sourceCode",
        "sourceUuid",
      ]),
    };
  }
  return {
    ...base,
    description: record.description,
    serverId: record.serverId,
    databasePath: record.databasePath,
    serverName: record.serverName,
    databaseNameOnServer: record.databaseNameOnServer,
    webPublicationAddress: record.webPublicationAddress,
    logRetention: record.logRetention,
    users: record.users,
    sourceCode: record.sourceCode,
    sourceUuid: record.sourceUuid,
    redactedFields: EMPTY_REDACTIONS,
  };
}

function projectServer(record: ServerRecord): ServerView {
  return {
    kind: "server",
    id: record.id,
    name: record.name,
    description: record.description,
    ipAddress: record.ipAddress,
    test: record.test,
    administratorId: record.administratorId,
    ownerKind: record.ownerKind,
    cost: record.cost,
    maxUsers: record.maxUsers,
    potentialRevenue: record.potentialRevenue,
    accounts: record.accounts,
    sourceCode: record.sourceCode,
    sourceUuid: record.sourceUuid,
    version: record.version,
    updatedAt: record.updatedAt,
    redactedFields: EMPTY_REDACTIONS,
  };
}

function projectService(record: ServiceRecord, actor: InfrastructureActor): ServiceView {
  const base = {
    kind: "service" as const,
    id: record.id,
    clientId: record.clientId,
    name: record.name,
    version: record.version,
    updatedAt: record.updatedAt,
  };
  if (actor.kind === "client") {
    return {
      ...base,
      description: null,
      address: record.address,
      login: null,
      passwordRef: null,
      administratorId: null,
      sourceCode: null,
      sourceUuid: null,
      redactedFields: Object.freeze([
        "description",
        "login",
        "passwordRef",
        "administratorId",
        "sourceCode",
        "sourceUuid",
      ]),
    };
  }
  return {
    ...base,
    description: record.description,
    address: record.address,
    login: record.login,
    passwordRef: record.passwordRef,
    administratorId: record.administratorId,
    sourceCode: record.sourceCode,
    sourceUuid: record.sourceUuid,
    redactedFields: EMPTY_REDACTIONS,
  };
}

function projectCloudAccount(
  record: CloudAccountRecord,
  actor: InfrastructureActor,
): CloudAccountView {
  const base = {
    kind: "cloudAccount" as const,
    id: record.id,
    serverId: record.serverId,
    clientId: record.clientId,
    name: record.name,
    active: record.active,
    rights: record.rights,
    startsAt: record.startsAt,
    endsAt: record.endsAt,
    technical: record.technical,
    version: record.version,
    updatedAt: record.updatedAt,
  };
  if (actor.kind === "client") {
    return {
      ...base,
      description: null,
      clientEmployeeLabel: null,
      userId: null,
      login: null,
      passwordRef: null,
      right: null,
      paidByOtherAccountId: null,
      sourceCode: null,
      sourceUuid: null,
      redactedFields: Object.freeze([
        "description",
        "clientEmployeeLabel",
        "userId",
        "login",
        "passwordRef",
        "right",
        "paidByOtherAccountId",
        "sourceCode",
        "sourceUuid",
      ]),
    };
  }
  return {
    ...base,
    description: record.description,
    clientEmployeeLabel: record.clientEmployeeLabel,
    userId: record.userId,
    login: record.login,
    passwordRef: record.passwordRef,
    right: record.right,
    paidByOtherAccountId: record.paidByOtherAccountId,
    sourceCode: record.sourceCode,
    sourceUuid: record.sourceUuid,
    redactedFields: EMPTY_REDACTIONS,
  };
}

function projectMailbox(record: MailboxRecord): MailboxView {
  return {
    kind: "mailbox",
    id: record.id,
    name: record.name,
    description: record.description,
    email: record.email,
    internetMailTimeout: record.internetMailTimeout,
    imap: record.imap,
    pop3: record.pop3,
    smtp: record.smtp,
    sourceCode: record.sourceCode,
    sourceUuid: record.sourceUuid,
    version: record.version,
    updatedAt: record.updatedAt,
    redactedFields: EMPTY_REDACTIONS,
  };
}

/* ------------------------------------------------------------------------------------------------
 * Injected ports
 * ---------------------------------------------------------------------------------------------- */

export interface InfrastructureLogger {
  readonly info: (message: string) => void;
  readonly warn?: (message: string) => void;
}

export interface ClientReference {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly active: boolean;
}

export interface EmployeeReference {
  readonly id: string;
  readonly tenantId: string;
  readonly active: boolean;
}

export interface ClientEmployeeReference extends EmployeeReference {
  readonly clientId: string;
}

/** M-010 counterparty and M-011/identity directory lookups; all ids are resolved through this port. */
export interface DirectoryLookupPort {
  readonly findClient: (tenantId: string, clientId: string) => Promise<ClientReference | null>;
  readonly findEmployee: (
    tenantId: string,
    employeeId: string,
  ) => Promise<EmployeeReference | null>;
  readonly findClientEmployee: (
    tenantId: string,
    clientEmployeeId: string,
  ) => Promise<ClientEmployeeReference | null>;
}

export interface InfrastructureSourceKey {
  readonly sourceCode?: string | null;
  readonly sourceUuid?: string | null;
}

export interface NormalizedSourceKey {
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
  /** Primary display key; uuid is preferred, matching the pre-remediation behaviour. */
  readonly key: string | null;
  /** Every index shape carried by this key; code: and uuid: are indexed independently by the adapters. */
  readonly keys: readonly string[];
}

export interface InfrastructureListFilter {
  readonly clientId?: string;
  readonly systemId?: string;
  readonly serverId?: string;
  readonly primaryDatabaseId?: string;
  readonly paidByOtherAccountId?: string;
  readonly parentId?: string | null;
  readonly includeDeleted?: boolean;
}

/** Driver-neutral persistence boundary; a PostgreSQL adapter can implement this contract later. */
export interface InfrastructureRepository {
  readonly find: (
    kind: InfrastructureEntityKind,
    tenantId: string,
    id: string,
  ) => Promise<InfrastructureEntity | null>;
  readonly findBySourceKey: (
    kind: InfrastructureEntityKind,
    tenantId: string,
    key: InfrastructureSourceKey,
  ) => Promise<InfrastructureEntity | null>;
  readonly list: (
    kind: InfrastructureEntityKind,
    tenantId: string,
    filter?: InfrastructureListFilter,
  ) => Promise<readonly InfrastructureEntity[]>;
  readonly insert: (entity: InfrastructureEntity) => Promise<void>;
  /** Returns false when the record is missing or its committed version differs from expectedVersion. */
  readonly replace: (
    entity: InfrastructureEntity,
    expectedVersion: number,
  ) => Promise<boolean>;
}

interface InfrastructureContext {
  readonly repository: InfrastructureRepository;
  readonly lookups: DirectoryLookupPort;
  readonly secrets: SecretReferenceResolver;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: InfrastructureLogger;
  readonly requireResolvedSecrets: boolean;
}

export interface InfrastructureDirectoryOptions {
  readonly repository: InfrastructureRepository;
  readonly lookups: DirectoryLookupPort;
  readonly secrets: SecretReferenceResolver;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger?: InfrastructureLogger;
  /** When true (default) every provided reference must resolve to an available vault entry. */
  readonly requireResolvedSecrets?: boolean;
}

function normalizeSourceKey(input: InfrastructureSourceKey, requireKey: boolean): NormalizedSourceKey {
  const sourceCode = optionalSourceCode(input.sourceCode);
  const sourceUuid = optionalSourceUuid(input.sourceUuid);
  const keys: string[] = [];
  if (sourceCode !== null) keys.push(`code:${sourceCode}`);
  if (sourceUuid !== null) keys.push(`uuid:${sourceUuid}`);
  const key =
    sourceUuid !== null ? `uuid:${sourceUuid}` : sourceCode !== null ? `code:${sourceCode}` : null;
  if (requireKey && keys.length === 0) {
    throw invalid("source", "an idempotent upsert requires a sourceCode or sourceUuid.");
  }
  return { sourceCode, sourceUuid, key, keys: Object.freeze(keys) };
}

function sourceKeysOf(entity: InfrastructureRecordBase): readonly string[] {
  const keys: string[] = [];
  if (entity.sourceCode !== null) keys.push(`code:${entity.sourceCode}`);
  if (entity.sourceUuid !== null) keys.push(`uuid:${entity.sourceUuid}`);
  return keys;
}

async function resolveSecretReference(
  context: InfrastructureContext,
  value: unknown,
  field: string,
  marker: string = INFRASTRUCTURE_LOG_MARKERS.validateSecretRef,
): Promise<SecretReference | null> {
  if (value === undefined || value === null) return null;
  const reference = parseSecretReference(value, field);
  logMarker(context.logger, marker);
  // START_BLOCK_RESOLVE_SECRET_REF
  if (context.requireResolvedSecrets) {
    const metadata = await context.secrets.resolve(reference);
    if (metadata === null || metadata.available !== true) {
      throw secretReferenceInvalid(field, "unresolved");
    }
  }
  // END_BLOCK_RESOLVE_SECRET_REF
  return reference;
}

/* ------------------------------------------------------------------------------------------------
 * In-memory adapters
 * ---------------------------------------------------------------------------------------------- */

function entityKey(tenantId: string, id: string): string {
  return `${tenantId}\u0000${id}`;
}

function sourceIndexKey(tenantId: string, kind: string, key: string): string {
  return `${tenantId}\u0000${kind}\u0000${key}`;
}

function matchesListFilter(
  entity: InfrastructureEntity,
  filter: InfrastructureListFilter,
): boolean {
  if (filter.clientId !== undefined) {
    if (!("clientId" in entity) || entity.clientId !== filter.clientId) return false;
  }
  if (filter.systemId !== undefined) {
    if (!("systemId" in entity) || entity.systemId !== filter.systemId) return false;
  }
  if (filter.serverId !== undefined) {
    if (!("serverId" in entity) || entity.serverId !== filter.serverId) return false;
  }
  if (filter.primaryDatabaseId !== undefined) {
    if (
      !("primaryDatabaseId" in entity) ||
      entity.primaryDatabaseId !== filter.primaryDatabaseId
    ) {
      return false;
    }
  }
  if (filter.paidByOtherAccountId !== undefined) {
    if (
      !("paidByOtherAccountId" in entity) ||
      entity.paidByOtherAccountId !== filter.paidByOtherAccountId
    ) {
      return false;
    }
  }
  if (filter.parentId !== undefined) {
    if (!("parentId" in entity) || entity.parentId !== filter.parentId) return false;
  }
  return true;
}

export interface InMemoryInfrastructureRepositoryOptions {
  readonly initial?: readonly InfrastructureEntity[];
}

// START_CONTRACT: createInMemoryInfrastructureRepository
// INPUTS: Optional seed records (used by tests and local composition).
// OUTPUTS: Tenant-scoped store enforcing unique ids, unique source keys, versioned replace and soft-delete filtering.
// ERRORS: INFRASTRUCTUREDIRECTORY_INVALID_INPUT for duplicate ids, INFRASTRUCTUREDIRECTORY_DUPLICATE_SOURCE_KEY for source-key reuse.
// END_CONTRACT: createInMemoryInfrastructureRepository
export function createInMemoryInfrastructureRepository(
  options: InMemoryInfrastructureRepositoryOptions = {},
): InfrastructureRepository {
  const entities = new Map<string, InfrastructureEntity>();
  const sourceIndex = new Map<string, string>();

  const insertEntity = (entity: InfrastructureEntity): void => {
    const key = entityKey(entity.tenantId, entity.id);
    if (entities.has(key)) throw invalid("id", "duplicate infrastructure record id.");
    const nextSourceKeys = sourceKeysOf(entity);
    // Validate every index shape before mutating, so a mixed-shape insert cannot partially index.
    for (const nextSourceKey of nextSourceKeys) {
      const indexKey = sourceIndexKey(entity.tenantId, entity.kind, nextSourceKey);
      if (sourceIndex.has(indexKey)) throw duplicateSourceKey(entity.kind, nextSourceKey);
    }
    for (const nextSourceKey of nextSourceKeys) {
      sourceIndex.set(sourceIndexKey(entity.tenantId, entity.kind, nextSourceKey), entity.id);
    }
    entities.set(key, Object.freeze(entity));
  };
  const insert = async (entity: InfrastructureEntity): Promise<void> => {
    insertEntity(entity);
  };

  const repository: InfrastructureRepository = {
    find: async (kind, tenantId, id) => {
      const entity = entities.get(entityKey(tenantId, id));
      if (entity === undefined || entity.kind !== kind || entity.deletedAt !== null) return null;
      return entity;
    },
    findBySourceKey: async (kind, tenantId, key) => {
      const normalized = normalizeSourceKey(key, false);
      if (normalized.keys.length === 0) return null;
      // A record carrying both shapes is indexed under both keys; a lookup must resolve to exactly one id.
      const owners = new Set<string>();
      for (const sourceKey of normalized.keys) {
        const owner = sourceIndex.get(sourceIndexKey(tenantId, kind, sourceKey));
        if (owner !== undefined) owners.add(owner);
      }
      if (owners.size > 1) {
        throw duplicateSourceKey(kind, normalized.keys.join(","));
      }
      const id = owners.values().next().value;
      if (id === undefined) return null;
      const entity = entities.get(entityKey(tenantId, id));
      if (entity === undefined || entity.kind !== kind || entity.deletedAt !== null) return null;
      return entity;
    },
    list: async (kind, tenantId, filter) => {
      const includeDeleted = filter?.includeDeleted ?? false;
      const result: InfrastructureEntity[] = [];
      for (const entity of entities.values()) {
        if (entity.tenantId !== tenantId || entity.kind !== kind) continue;
        if (!includeDeleted && entity.deletedAt !== null) continue;
        if (filter !== undefined && !matchesListFilter(entity, filter)) continue;
        result.push(entity);
      }
      result.sort((left, right) => left.id.localeCompare(right.id));
      return Object.freeze(result);
    },
    insert,
    replace: async (entity, expectedVersion) => {
      const key = entityKey(entity.tenantId, entity.id);
      const current = entities.get(key);
      if (current === undefined) return false;
      if (current.kind !== entity.kind || current.version !== expectedVersion) return false;
      if (entity.version !== expectedVersion + 1) return false;
      const nextSourceKeys = sourceKeysOf(entity);
      for (const nextSourceKey of nextSourceKeys) {
        const indexKey = sourceIndexKey(entity.tenantId, entity.kind, nextSourceKey);
        const owner = sourceIndex.get(indexKey);
        if (owner !== undefined && owner !== entity.id) {
          throw duplicateSourceKey(entity.kind, nextSourceKey);
        }
      }
      for (const nextSourceKey of nextSourceKeys) {
        sourceIndex.set(sourceIndexKey(entity.tenantId, entity.kind, nextSourceKey), entity.id);
      }
      const previousSourceKeys = sourceKeysOf(current);
      for (const previousSourceKey of previousSourceKeys) {
        if (nextSourceKeys.includes(previousSourceKey)) continue;
        const previousIndexKey = sourceIndexKey(
          current.tenantId,
          current.kind,
          previousSourceKey,
        );
        if (sourceIndex.get(previousIndexKey) === current.id) {
          sourceIndex.delete(previousIndexKey);
        }
      }
      entities.set(key, Object.freeze(entity));
      return true;
    },
  };

  for (const entity of options.initial ?? []) insertEntity(entity);
  return repository;
}

export interface DirectoryLookupSeed {
  readonly clients?: readonly ClientReference[];
  readonly employees?: readonly EmployeeReference[];
  readonly clientEmployees?: readonly ClientEmployeeReference[];
}

export interface MutableDirectoryLookups extends DirectoryLookupPort {
  readonly registerClient: (reference: ClientReference) => void;
  readonly registerEmployee: (reference: EmployeeReference) => void;
  readonly registerClientEmployee: (reference: ClientEmployeeReference) => void;
}

export function createInMemoryDirectoryLookups(
  seed: DirectoryLookupSeed = {},
): MutableDirectoryLookups {
  const clients = new Map<string, ClientReference>();
  const employees = new Map<string, EmployeeReference>();
  const clientEmployees = new Map<string, ClientEmployeeReference>();

  const registerClient = (reference: ClientReference): void => {
    clients.set(entityKey(reference.tenantId, reference.id), reference);
  };
  const registerEmployee = (reference: EmployeeReference): void => {
    employees.set(entityKey(reference.tenantId, reference.id), reference);
  };
  const registerClientEmployee = (reference: ClientEmployeeReference): void => {
    clientEmployees.set(entityKey(reference.tenantId, reference.id), reference);
  };

  for (const reference of seed.clients ?? []) registerClient(reference);
  for (const reference of seed.employees ?? []) registerEmployee(reference);
  for (const reference of seed.clientEmployees ?? []) registerClientEmployee(reference);

  const lookups: MutableDirectoryLookups = {
    findClient: async (tenantId: string, clientId: string) =>
      clients.get(entityKey(tenantId, clientId)) ?? null,
    findEmployee: async (tenantId: string, employeeId: string) =>
      employees.get(entityKey(tenantId, employeeId)) ?? null,
    findClientEmployee: async (tenantId: string, clientEmployeeId: string) =>
      clientEmployees.get(entityKey(tenantId, clientEmployeeId)) ?? null,
    registerClient,
    registerEmployee,
    registerClientEmployee,
  };
  return Object.freeze(lookups);
}

export interface MutableSecretReferenceResolver extends SecretReferenceResolver {
  readonly provision: (metadata: SecretReferenceMetadata) => void;
  readonly revoke: (reference: SecretReference) => void;
}

export function createInMemorySecretReferenceResolver(
  seed: readonly SecretReferenceMetadata[] = [],
): MutableSecretReferenceResolver {
  const entries = new Map<string, SecretReferenceMetadata>();
  const provision = (metadata: SecretReferenceMetadata): void => {
    entries.set(metadata.reference, metadata);
  };
  for (const metadata of seed) provision(metadata);
  const resolver: MutableSecretReferenceResolver = {
    resolve: async (reference: SecretReference) => entries.get(reference) ?? null,
    provision,
    revoke: (reference: SecretReference) => {
      entries.delete(reference);
    },
  };
  return Object.freeze(resolver);
}

/* ------------------------------------------------------------------------------------------------
 * Services
 * ---------------------------------------------------------------------------------------------- */

interface SystemFields {
  readonly clientId: string;
  readonly name: string;
  readonly description: string | null;
  readonly source: NormalizedSourceKey;
  readonly isFolder: boolean;
  readonly parentId: string | null;
  readonly releasePolicy: boolean;
  readonly storageLocation: string;
  readonly deliveryTeam: SystemDeliveryTeam;
  readonly executorIds: readonly string[];
  readonly managerIds: readonly string[];
  readonly primaryDatabaseId: string | null;
}

interface DatabaseFields {
  readonly systemId: string;
  readonly clientId: string | null;
  readonly name: string;
  readonly description: string | null;
  readonly source: NormalizedSourceKey;
  readonly serverId: string;
  readonly databasePath: string | null;
  readonly lastDataLoadAt: UtcTimestamp | null;
  readonly production: boolean;
  readonly fileBased: boolean;
  readonly serverName: string | null;
  readonly databaseNameOnServer: string | null;
  readonly webPublicationAddress: string | null;
  readonly logRetention: DatabaseLogRetention | null;
  readonly users: readonly DatabaseUserCredential[];
}

interface ServerFields {
  readonly name: string;
  readonly description: string | null;
  readonly source: NormalizedSourceKey;
  readonly ipAddress: string;
  readonly test: boolean;
  readonly administratorId: string;
  readonly ownerKind: ServerOwnerKind | null;
  readonly cost: string | null;
  readonly maxUsers: string | null;
  readonly potentialRevenue: string | null;
  readonly accounts: readonly ServerAccount[];
}

interface ServiceFields {
  readonly clientId: string;
  readonly name: string;
  readonly description: string | null;
  readonly source: NormalizedSourceKey;
  readonly address: string;
  readonly login: string | null;
  readonly passwordRef: SecretReference | null;
  readonly administratorId: string | null;
}

interface CloudAccountFields {
  readonly serverId: string;
  readonly clientId: string;
  readonly name: string;
  readonly description: string | null;
  readonly source: NormalizedSourceKey;
  readonly clientEmployeeLabel: string | null;
  readonly userId: string;
  readonly login: string;
  readonly passwordRef: SecretReference | null;
  readonly active: boolean;
  readonly right: ServerRight | null;
  readonly rights: readonly ServerRight[];
  readonly startsAt: UtcTimestamp;
  readonly endsAt: UtcTimestamp | null;
  readonly paidByOtherAccountId: string | null;
  readonly technical: boolean;
}

interface MailboxFields {
  readonly name: string;
  readonly description: string | null;
  readonly source: NormalizedSourceKey;
  readonly email: string;
  readonly internetMailTimeout: string | null;
  readonly imap: MailboxImapConfig | null;
  readonly pop3: MailboxProtocolConfig | null;
  readonly smtp: MailboxSmtpConfig | null;
}

function businessSignature(entity: InfrastructureEntity): string {
  const fields: Record<string, unknown> = { ...entity };
  delete fields["version"];
  delete fields["updatedAt"];
  return JSON.stringify(fields);
}

async function loadEntity<T extends InfrastructureEntity>(
  context: InfrastructureContext,
  tenantId: string,
  kind: T["kind"],
  id: string,
): Promise<T> {
  const entity = await context.repository.find(kind, tenantId, id);
  if (entity === null || entity.kind !== kind) throw notFound(kind, id);
  return entity as T;
}

async function listEntities<T extends InfrastructureEntity>(
  context: InfrastructureContext,
  tenantId: string,
  kind: T["kind"],
  filter?: InfrastructureListFilter,
): Promise<readonly T[]> {
  const entities = await context.repository.list(kind, tenantId, filter);
  return entities.filter((entity): entity is T => entity.kind === kind);
}

function freezeDependencies(dependencies: readonly string[]): readonly string[] {
  const unique: string[] = [];
  for (const dependency of dependencies) {
    if (!unique.includes(dependency)) unique.push(dependency);
  }
  unique.sort((left, right) => left.localeCompare(right));
  return Object.freeze(unique);
}

async function softDeleteRecord<T extends InfrastructureEntity>(
  context: InfrastructureContext,
  actor: InfrastructureActor,
  record: T,
  expectedVersion: number,
  dependencies: readonly string[],
): Promise<SoftDeleteResult> {
  if (record.version !== expectedVersion) throw versionConflict(record.kind, record.id);
  // START_BLOCK_CHECK_DEPENDENCY
  logMarker(context.logger, INFRASTRUCTURE_LOG_MARKERS.checkDependency);
  if (dependencies.length > 0) throw dependencyExists(dependencies);
  // END_BLOCK_CHECK_DEPENDENCY
  const now = currentTimestamp(context);
  const updated = {
    ...record,
    version: record.version + 1,
    updatedAt: now,
    deletedAt: now,
    deletedBy: actor.id,
  } as T;
  const replaced = await context.repository.replace(updated, expectedVersion);
  if (!replaced) throw versionConflict(record.kind, record.id);
  return { id: record.id, deletedAt: now, version: updated.version };
}

async function requireClient(
  context: InfrastructureContext,
  tenantId: string,
  clientId: string,
): Promise<ClientReference> {
  const client = await context.lookups.findClient(tenantId, clientId);
  if (client === null) throw notFound("client", clientId);
  if (client.tenantId !== tenantId) throw tenantMismatch("clientId");
  if (!client.active) throw notFound("client", clientId, "inactive");
  return client;
}

async function requireEmployee(
  context: InfrastructureContext,
  tenantId: string,
  employeeId: string,
  field: string,
): Promise<EmployeeReference> {
  const employee = await context.lookups.findEmployee(tenantId, employeeId);
  if (employee === null) throw unknownAssignee(field);
  if (employee.tenantId !== tenantId) throw tenantMismatch(field);
  if (!employee.active) throw unknownAssignee(field, "inactive");
  return employee;
}

async function requireClientEmployee(
  context: InfrastructureContext,
  tenantId: string,
  clientEmployeeId: string,
  clientId: string,
  field: string,
): Promise<ClientEmployeeReference> {
  const employee = await context.lookups.findClientEmployee(tenantId, clientEmployeeId);
  if (employee === null) throw unknownAssignee(field);
  if (employee.tenantId !== tenantId) throw tenantMismatch(field);
  if (!employee.active) throw unknownAssignee(field, "inactive");
  if (employee.clientId !== clientId) {
    throw ownershipMismatch(`${field} must reference a client employee of the owning client.`);
  }
  return employee;
}

async function requireAssignmentUser(
  context: InfrastructureContext,
  tenantId: string,
  userId: string,
  field: string,
  expectedClientId: string | null,
): Promise<void> {
  const employee = await context.lookups.findEmployee(tenantId, userId);
  if (employee !== null) {
    if (employee.tenantId !== tenantId) throw tenantMismatch(field);
    if (!employee.active) throw unknownAssignee(field, "inactive");
    return;
  }
  const clientEmployee = await context.lookups.findClientEmployee(tenantId, userId);
  if (clientEmployee === null) throw unknownAssignee(field);
  if (clientEmployee.tenantId !== tenantId) throw tenantMismatch(field);
  if (!clientEmployee.active) throw unknownAssignee(field, "inactive");
  if (expectedClientId !== null && clientEmployee.clientId !== expectedClientId) {
    throw ownershipMismatch(`${field} must reference a client employee of the owning client.`);
  }
}

function readDeliveryTeam(value: unknown): SystemDeliveryTeam {
  const fields = asFields(value, "deliveryTeam");
  return {
    managerId: assertIdentifier(fields["managerId"], "deliveryTeam.managerId"),
    programmerId: assertIdentifier(fields["programmerId"], "deliveryTeam.programmerId"),
    analystId: optionalIdentifier(fields["analystId"], "deliveryTeam.analystId"),
    initiatorId: optionalIdentifier(fields["initiatorId"], "deliveryTeam.initiatorId"),
    curatorId: optionalIdentifier(fields["curatorId"], "deliveryTeam.curatorId"),
    rfcApprovalManagerId: optionalIdentifier(
      fields["rfcApprovalManagerId"],
      "deliveryTeam.rfcApprovalManagerId",
    ),
  };
}

function readServerRights(value: unknown, field: string): readonly ServerRight[] {
  if (value === undefined || value === null) return Object.freeze([]);
  if (!Array.isArray(value)) throw invalid(field, "must be an array of server rights.");
  const rights: ServerRight[] = [];
  for (const entry of value) {
    const right = optionalEnum(entry, field, INFRASTRUCTURE_ENUM_VALUES.serverRight);
    if (right !== null && !rights.includes(right)) rights.push(right);
  }
  return Object.freeze(rights);
}

function readSource(value: unknown, field: string): NormalizedSourceKey {
  const fields = asFields(value, field);
  return normalizeSourceKey(
    {
      sourceCode: optionalSourceCode(fields["sourceCode"]),
      sourceUuid: optionalSourceUuid(fields["sourceUuid"]),
    },
    false,
  );
}

/**
 * Read the source key before the rest of an upsert command so the existing record (and therefore
 * its preserved boolean flags) is known when create-shaped fields are normalized.
 */
function probeSource(input: unknown, field: string): NormalizedSourceKey {
  const fields = asFields(input, field);
  return readSource(
    { sourceCode: fields["sourceCode"], sourceUuid: fields["sourceUuid"] },
    field,
  );
}

/** Upserts keep an omitted boolean; creates default it. */
function optionalBooleanWithFallback(
  value: unknown,
  field: string,
  existingValue: boolean | undefined,
): boolean {
  return optionalBoolean(value, field, existingValue ?? false);
}

/** Базы.ДатаПоследнейЗаливкиДанныхВБазу is required on create but updates preserve the stored value. */
function requiredTimestamp(
  value: unknown,
  existingValue: UtcTimestamp | null,
  field: string,
): UtcTimestamp {
  if (value === undefined) {
    if (existingValue !== null) return existingValue;
    throw invalid(field, "is required by the SUP 2.05 dump.");
  }
  if (value === null) throw invalid(field, "is required by the SUP 2.05 dump.");
  return assertUtcTimestampValue(value, field);
}

function sameDeliveryTeam(left: SystemDeliveryTeam, right: SystemDeliveryTeam): boolean {
  return (
    left.managerId === right.managerId &&
    left.programmerId === right.programmerId &&
    left.analystId === right.analystId &&
    left.initiatorId === right.initiatorId &&
    left.curatorId === right.curatorId &&
    left.rfcApprovalManagerId === right.rfcApprovalManagerId
  );
}

function sameIdentifierList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/* ------------------------------------------------------------------------------------------------
 * Client systems
 * ---------------------------------------------------------------------------------------------- */

export interface SystemService {
  readonly create: (
    actor: InfrastructureActor,
    input: ClientSystemCreateInput,
  ) => Promise<ClientSystemView>;
  readonly update: (
    actor: InfrastructureActor,
    input: ClientSystemUpdateInput,
  ) => Promise<ClientSystemView>;
  readonly upsert: (
    actor: InfrastructureActor,
    input: ClientSystemCreateInput,
  ) => Promise<UpsertResult<ClientSystemView>>;
  readonly get: (actor: InfrastructureActor, id: string) => Promise<ClientSystemView>;
  readonly list: (
    actor: InfrastructureActor,
    filter?: SystemListFilter,
  ) => Promise<readonly ClientSystemView[]>;
  readonly softDelete: (
    actor: InfrastructureActor,
    input: SoftDeleteInput,
  ) => Promise<SoftDeleteResult>;
}

async function collectSystemDependencies(
  context: InfrastructureContext,
  tenantId: string,
  systemId: string,
): Promise<readonly string[]> {
  const dependencies: string[] = [];
  const databases = await listEntities<DatabaseRecord>(context, tenantId, "database", {
    systemId,
  });
  for (const database of databases) {
    dependencies.push(`database:${database.id}`);
    const referencing = await listEntities<ClientSystemRecord>(
      context,
      tenantId,
      "clientSystem",
      { primaryDatabaseId: database.id },
    );
    for (const system of referencing) {
      if (system.id !== systemId) dependencies.push(`clientSystem:${system.id}`);
    }
  }
  const children = await listEntities<ClientSystemRecord>(context, tenantId, "clientSystem", {
    parentId: systemId,
  });
  for (const child of children) dependencies.push(`clientSystem:${child.id}`);
  return freezeDependencies(dependencies);
}

/**
 * Системы is HierarchyFoldersAndItems with LevelCount 2: a parent chain may contain at most two
 * nodes, and self/mutual/ancestor cycles are rejected before persistence.
 */
async function assertSystemHierarchy(
  context: InfrastructureContext,
  tenantId: string,
  clientId: string,
  currentId: string | null,
  parentId: string | null,
): Promise<void> {
  if (parentId === null) return;
  if (currentId !== null && parentId === currentId) {
    throw hierarchyInvalid("parentId", "self_parent", "A system cannot be its own parent.");
  }
  let cursor: string | null = parentId;
  let depth = 0;
  const visited = new Set<string>();
  while (cursor !== null) {
    if (currentId !== null && cursor === currentId) {
      throw hierarchyInvalid("parentId", "cycle", "The parent chain would form a cycle.");
    }
    if (visited.has(cursor)) {
      throw hierarchyInvalid("parentId", "cycle", "The parent chain would form a cycle.");
    }
    visited.add(cursor);
    const parent = await context.repository.find("clientSystem", tenantId, cursor);
    if (parent === null || parent.kind !== "clientSystem") {
      throw notFound("clientSystem", cursor, "parent");
    }
    if (parent.clientId !== clientId) {
      throw ownershipMismatch("A parent system must belong to the same client.");
    }
    depth += 1;
    cursor = parent.parentId;
  }
  if (depth + 1 > 2) {
    throw hierarchyInvalid(
      "parentId",
      "hierarchy_level_exceeded",
      "Системы supports at most two hierarchy levels.",
    );
  }
}

// START_CONTRACT: createSystemService
// INPUTS: Injected infrastructure context (repository, directory lookups, clock, ids, logger, secret resolver).
// OUTPUTS: SystemService enforcing client ownership, hierarchy, delivery-team assignment existence, versioning and soft deletion.
// ERRORS: Typed ownership, policy, not-found, version-conflict, unknown-assignee and dependency errors.
// END_CONTRACT: createSystemService
function createSystemService(context: InfrastructureContext): SystemService {
  const readCreateFields = (
    input: ClientSystemCreateInput,
    existing: ClientSystemRecord | null,
  ): SystemFields => {
    const fields = asFields(input, "system");
    return {
      clientId: assertIdentifier(fields["clientId"], "clientId"),
      name: requiredText(fields["name"], "name", CLIENT_SYSTEM_NAME_LIMIT),
      description: optionalText(
        fields["description"],
        "description",
        MAX_DESCRIPTION_LENGTH,
        true,
      ),
      source: readSource(
        {
          sourceCode:
            fields["sourceCode"] === undefined ? existing?.sourceCode : fields["sourceCode"],
          sourceUuid:
            fields["sourceUuid"] === undefined ? existing?.sourceUuid : fields["sourceUuid"],
        },
        "systemSource",
      ),
      isFolder: optionalBooleanWithFallback(fields["isFolder"], "isFolder", existing?.isFolder),
      parentId:
        fields["parentId"] === undefined
          ? (existing?.parentId ?? null)
          : optionalIdentifier(fields["parentId"], "parentId"),
      releasePolicy: optionalBooleanWithFallback(
        fields["releasePolicy"],
        "releasePolicy",
        existing?.releasePolicy,
      ),
      storageLocation: requiredText(
        fields["storageLocation"],
        "storageLocation",
        DEFAULT_ADDRESS_LIMIT,
      ),
      deliveryTeam: readDeliveryTeam(fields["deliveryTeam"]),
      executorIds: assertIdentifierList(fields["executorIds"], "executorIds"),
      managerIds: assertIdentifierList(fields["managerIds"], "managerIds"),
      primaryDatabaseId: optionalIdentifier(
        fields["primaryDatabaseId"],
        "primaryDatabaseId",
      ),
    };
  };

  const mergeUpdateFields = (
    existing: ClientSystemRecord,
    input: ClientSystemUpdateInput,
  ): SystemFields => {
    const fields = asFields(input, "systemUpdate");
    const requestedClientId = optionalIdentifier(fields["clientId"], "clientId");
    if (requestedClientId !== null && requestedClientId !== existing.clientId) {
      throw ownershipMismatch(
        "A client system cannot be reassigned to another counterparty outside the migration pipeline.",
      );
    }
    const sourceCode = optionalSourceCode(fields["sourceCode"]);
    const sourceUuid = optionalSourceUuid(fields["sourceUuid"]);
    if (
      (sourceCode !== null && sourceCode !== existing.sourceCode) ||
      (sourceUuid !== null && sourceUuid !== existing.sourceUuid)
    ) {
      throw invalid("source", "the source key is immutable.");
    }
    return {
      clientId: existing.clientId,
      name: requiredText(pickField(fields, "name", existing.name), "name", CLIENT_SYSTEM_NAME_LIMIT),
      description: optionalText(
        pickField(fields, "description", existing.description),
        "description",
        MAX_DESCRIPTION_LENGTH,
        true,
      ),
      source: normalizeSourceKey(
        { sourceCode: existing.sourceCode, sourceUuid: existing.sourceUuid },
        false,
      ),
      isFolder:
        fields["isFolder"] === undefined
          ? existing.isFolder
          : optionalBoolean(fields["isFolder"], "isFolder", existing.isFolder),
      parentId: optionalIdentifier(
        pickField(fields, "parentId", existing.parentId),
        "parentId",
      ),
      releasePolicy: optionalBoolean(
        pickField(fields, "releasePolicy", existing.releasePolicy),
        "releasePolicy",
        existing.releasePolicy,
      ),
      storageLocation: requiredText(
        pickField(fields, "storageLocation", existing.storageLocation),
        "storageLocation",
        DEFAULT_ADDRESS_LIMIT,
      ),
      deliveryTeam:
        fields["deliveryTeam"] === undefined
          ? existing.deliveryTeam
          : readDeliveryTeam(fields["deliveryTeam"]),
      executorIds:
        fields["executorIds"] === undefined
          ? existing.executorIds
          : assertIdentifierList(fields["executorIds"], "executorIds"),
      managerIds:
        fields["managerIds"] === undefined
          ? existing.managerIds
          : assertIdentifierList(fields["managerIds"], "managerIds"),
      primaryDatabaseId: optionalIdentifier(
        pickField(fields, "primaryDatabaseId", existing.primaryDatabaseId),
        "primaryDatabaseId",
      ),
    };
  };

  // START_BLOCK_VALIDATE_OWNER
  const assertOwnership = async (
    actor: InfrastructureActor,
    fields: SystemFields,
    existing: ClientSystemRecord | null,
  ): Promise<void> => {
    logMarker(context.logger, INFRASTRUCTURE_LOG_MARKERS.validateOwner);
    await requireClient(context, actor.tenantId, fields.clientId);
    await assertSystemHierarchy(
      context,
      actor.tenantId,
      fields.clientId,
      existing?.id ?? null,
      fields.parentId,
    );
    // An unchanged delivery team is NOT revalidated on an unrelated update: a later deactivation
    // must not make renaming or re-describing an existing system impossible.
    const assignmentsUnchanged =
      existing !== null &&
      sameDeliveryTeam(fields.deliveryTeam, existing.deliveryTeam) &&
      sameIdentifierList(fields.executorIds, existing.executorIds) &&
      sameIdentifierList(fields.managerIds, existing.managerIds);
    if (!assignmentsUnchanged) {
      await requireEmployee(
        context,
        actor.tenantId,
        fields.deliveryTeam.managerId,
        "deliveryTeam.managerId",
      );
      await requireEmployee(
        context,
        actor.tenantId,
        fields.deliveryTeam.programmerId,
        "deliveryTeam.programmerId",
      );
      if (fields.deliveryTeam.analystId !== null) {
        await requireEmployee(
          context,
          actor.tenantId,
          fields.deliveryTeam.analystId,
          "deliveryTeam.analystId",
        );
      }
      if (fields.deliveryTeam.curatorId !== null) {
        await requireEmployee(
          context,
          actor.tenantId,
          fields.deliveryTeam.curatorId,
          "deliveryTeam.curatorId",
        );
      }
      if (fields.deliveryTeam.initiatorId !== null) {
        await requireClientEmployee(
          context,
          actor.tenantId,
          fields.deliveryTeam.initiatorId,
          fields.clientId,
          "deliveryTeam.initiatorId",
        );
      }
      if (fields.deliveryTeam.rfcApprovalManagerId !== null) {
        await requireClientEmployee(
          context,
          actor.tenantId,
          fields.deliveryTeam.rfcApprovalManagerId,
          fields.clientId,
          "deliveryTeam.rfcApprovalManagerId",
        );
      }
      for (const executorId of fields.executorIds) {
        await requireEmployee(context, actor.tenantId, executorId, "executorIds");
      }
      for (const managerId of fields.managerIds) {
        await requireEmployee(context, actor.tenantId, managerId, "managerIds");
      }
    }
    if (fields.primaryDatabaseId !== null) {
      const database = await context.repository.find(
        "database",
        actor.tenantId,
        fields.primaryDatabaseId,
      );
      if (database === null || database.kind !== "database") {
        throw notFound("database", fields.primaryDatabaseId);
      }
      if (database.clientId !== fields.clientId) {
        throw ownershipMismatch("The primary database must belong to the same client.");
      }
    }
  };
  // END_BLOCK_VALIDATE_OWNER

  const buildRecord = (
    actor: InfrastructureActor,
    existing: ClientSystemRecord | null,
    fields: SystemFields,
    now: UtcTimestamp,
    id: string,
  ): ClientSystemRecord => ({
    kind: "clientSystem",
    id,
    tenantId: actor.tenantId,
    name: fields.name,
    description: fields.description,
    sourceCode: fields.source.sourceCode,
    sourceUuid: fields.source.sourceUuid,
    version: existing?.version ?? 1,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    deletedAt: null,
    deletedBy: null,
    clientId: fields.clientId,
    isFolder: fields.isFolder,
    parentId: fields.parentId,
    releasePolicy: fields.releasePolicy,
    storageLocation: fields.storageLocation,
    deliveryTeam: fields.deliveryTeam,
    executorIds: Object.freeze([...fields.executorIds]),
    managerIds: Object.freeze([...fields.managerIds]),
    primaryDatabaseId: fields.primaryDatabaseId,
  });

  const create = async (
    actorInput: InfrastructureActor,
    input: ClientSystemCreateInput,
  ): Promise<ClientSystemView> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    const fields = readCreateFields(input, null);
    await assertOwnership(actor, fields, null);
    const record = buildRecord(actor, null, fields, currentTimestamp(context), nextId(context));
    await context.repository.insert(record);
    return projectClientSystem(record, actor);
  };

  const update = async (
    actorInput: InfrastructureActor,
    input: ClientSystemUpdateInput,
  ): Promise<ClientSystemView> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    const fields = asFields(input, "systemUpdate");
    const id = assertIdentifier(fields["id"], "id");
    const expectedVersion = assertVersion(fields["expectedVersion"], "expectedVersion");
    const existing = await loadEntity<ClientSystemRecord>(
      context,
      actor.tenantId,
      "clientSystem",
      id,
    );
    const merged = mergeUpdateFields(existing, input);
    await assertOwnership(actor, merged, existing);
    const record = buildRecord(
      actor,
      existing,
      merged,
      currentTimestamp(context),
      existing.id,
    );
    const replaced = await context.repository.replace(
      { ...record, version: existing.version + 1 },
      expectedVersion,
    );
    if (!replaced) throw versionConflict("clientSystem", existing.id);
    return projectClientSystem({ ...record, version: existing.version + 1 }, actor);
  };

  const upsert = async (
    actorInput: InfrastructureActor,
    input: ClientSystemCreateInput,
  ): Promise<UpsertResult<ClientSystemView>> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    // START_BLOCK_UPSERT_IDEMPOTENT
    const source = probeSource(input, "systemSource");
    if (source.keys.length === 0) {
      throw invalid("source", "an idempotent upsert requires a sourceCode or sourceUuid.");
    }
    const found = await context.repository.findBySourceKey(
      "clientSystem",
      actor.tenantId,
      source,
    );
    const existing = found !== null && found.kind === "clientSystem" ? found : null;
    const fields = readCreateFields(input, existing);
    logMarker(context.logger, INFRASTRUCTURE_LOG_MARKERS.upsert);
    // END_BLOCK_UPSERT_IDEMPOTENT
    await assertOwnership(actor, fields, existing);
    if (existing === null) {
      const record = buildRecord(
        actor,
        null,
        fields,
        currentTimestamp(context),
        nextId(context),
      );
      await context.repository.insert(record);
      return { view: projectClientSystem(record, actor), created: true, changed: true };
    }
    if (fields.clientId !== existing.clientId) {
      throw ownershipMismatch(
        "A client system cannot be reassigned to another counterparty outside the migration pipeline.",
      );
    }
    const now = currentTimestamp(context);
    const candidate = buildRecord(actor, existing, fields, now, existing.id);
    if (businessSignature(candidate) === businessSignature(existing)) {
      return { view: projectClientSystem(existing, actor), created: false, changed: false };
    }
    const replaced = await context.repository.replace(
      { ...candidate, version: existing.version + 1 },
      existing.version,
    );
    if (!replaced) throw versionConflict("clientSystem", existing.id);
    return {
      view: projectClientSystem({ ...candidate, version: existing.version + 1 }, actor),
      created: false,
      changed: true,
    };
  };

  const get = async (actorInput: InfrastructureActor, id: string): Promise<ClientSystemView> => {
    const actor = assertActor(actorInput);
    const record = await loadEntity<ClientSystemRecord>(
      context,
      actor.tenantId,
      "clientSystem",
      assertIdentifier(id, "id"),
    );
    assertRead(context.logger, actor, record.clientId);
    return projectClientSystem(record, actor);
  };

  const list = async (
    actorInput: InfrastructureActor,
    filter: SystemListFilter = {},
  ): Promise<readonly ClientSystemView[]> => {
    const actor = assertActor(actorInput);
    const clientId = resolveListClientScope(context.logger, actor, filter.clientId);
    const records = await listEntities<ClientSystemRecord>(
      context,
      actor.tenantId,
      "clientSystem",
      {
        ...(clientId === undefined ? {} : { clientId }),
        ...(filter.parentId === undefined ? {} : { parentId: filter.parentId }),
      },
    );
    return Object.freeze(records.map((record) => projectClientSystem(record, actor)));
  };

  const softDelete = async (
    actorInput: InfrastructureActor,
    input: SoftDeleteInput,
  ): Promise<SoftDeleteResult> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    const fields = asFields(input, "systemDelete");
    const id = assertIdentifier(fields["id"], "id");
    const expectedVersion = assertVersion(fields["expectedVersion"], "expectedVersion");
    const record = await loadEntity<ClientSystemRecord>(
      context,
      actor.tenantId,
      "clientSystem",
      id,
    );
    const dependencies = await collectSystemDependencies(context, actor.tenantId, record.id);
    return softDeleteRecord(context, actor, record, expectedVersion, dependencies);
  };

  return Object.freeze({ create, update, upsert, get, list, softDelete });
}

/* ------------------------------------------------------------------------------------------------
 * Databases
 * ---------------------------------------------------------------------------------------------- */

export interface DatabaseService {
  readonly create: (
    actor: InfrastructureActor,
    input: DatabaseCreateInput,
  ) => Promise<DatabaseView>;
  readonly update: (
    actor: InfrastructureActor,
    input: DatabaseUpdateInput,
  ) => Promise<DatabaseView>;
  readonly upsert: (
    actor: InfrastructureActor,
    input: DatabaseCreateInput,
  ) => Promise<UpsertResult<DatabaseView>>;
  readonly get: (actor: InfrastructureActor, id: string) => Promise<DatabaseView>;
  readonly list: (
    actor: InfrastructureActor,
    filter?: DatabaseListFilter,
  ) => Promise<readonly DatabaseView[]>;
  readonly softDelete: (
    actor: InfrastructureActor,
    input: SoftDeleteInput,
  ) => Promise<SoftDeleteResult>;
}

async function readDatabaseUser(
  context: InfrastructureContext,
  value: unknown,
): Promise<DatabaseUserCredential> {
  const fields = asFields(value, "users[]");
  return {
    employeeId: assertIdentifier(fields["employeeId"], "users[].employeeId"),
    databaseLogin: optionalText(fields["databaseLogin"], "users[].databaseLogin", DEFAULT_LOGIN_LIMIT),
    storageLogin: optionalText(fields["storageLogin"], "users[].storageLogin", DEFAULT_LOGIN_LIMIT),
    databasePasswordRef: await resolveSecretReference(
      context,
      fields["databasePasswordRef"],
      "users[].databasePasswordRef",
    ),
    storagePasswordRef: await resolveSecretReference(
      context,
      fields["storagePasswordRef"],
      "users[].storagePasswordRef",
    ),
  };
}

async function readDatabaseUsers(
  context: InfrastructureContext,
  value: unknown,
): Promise<readonly DatabaseUserCredential[]> {
  if (value === undefined || value === null) return Object.freeze([]);
  if (!Array.isArray(value)) throw invalid("users", "must be an array of database users.");
  const users: DatabaseUserCredential[] = [];
  for (const entry of value) users.push(await readDatabaseUser(context, entry));
  return Object.freeze(users);
}

async function collectDatabaseDependencies(
  context: InfrastructureContext,
  tenantId: string,
  databaseId: string,
): Promise<readonly string[]> {
  const referencing = await listEntities<ClientSystemRecord>(
    context,
    tenantId,
    "clientSystem",
    { primaryDatabaseId: databaseId },
  );
  return freezeDependencies(referencing.map((system) => `clientSystem:${system.id}`));
}

// START_CONTRACT: createDatabaseService
// INPUTS: Injected infrastructure context.
// OUTPUTS: DatabaseService binding every database to a same-client system and to an existing server.
// ERRORS: Typed ownership, policy, not-found, version-conflict and secret errors.
// END_CONTRACT: createDatabaseService
function createDatabaseService(context: InfrastructureContext): DatabaseService {
  const readCreateFields = async (
    input: DatabaseCreateInput,
    existing: DatabaseRecord | null,
  ): Promise<DatabaseFields> => {
    const fields = asFields(input, "database");
    return {
      systemId: assertIdentifier(fields["systemId"], "systemId"),
      clientId: optionalIdentifier(fields["clientId"], "clientId"),
      name: requiredText(fields["name"], "name", DATABASE_NAME_LIMIT),
      description: optionalText(
        fields["description"],
        "description",
        MAX_DESCRIPTION_LENGTH,
        true,
      ),
      source: readSource(
        {
          sourceCode:
            fields["sourceCode"] === undefined ? existing?.sourceCode : fields["sourceCode"],
          sourceUuid:
            fields["sourceUuid"] === undefined ? existing?.sourceUuid : fields["sourceUuid"],
        },
        "databaseSource",
      ),
      serverId: assertIdentifier(fields["serverId"], "serverId"),
      databasePath: optionalText(
        fields["databasePath"],
        "databasePath",
        DEFAULT_ADDRESS_LIMIT,
      ),
      lastDataLoadAt: requiredTimestamp(
        fields["lastDataLoadAt"],
        existing?.lastDataLoadAt ?? null,
        "lastDataLoadAt",
      ),
      production: optionalBooleanWithFallback(
        fields["production"],
        "production",
        existing?.production,
      ),
      fileBased: optionalBooleanWithFallback(
        fields["fileBased"],
        "fileBased",
        existing?.fileBased,
      ),
      serverName: optionalText(fields["serverName"], "serverName", DEFAULT_ADDRESS_LIMIT),
      databaseNameOnServer: optionalText(
        fields["databaseNameOnServer"],
        "databaseNameOnServer",
        DEFAULT_ADDRESS_LIMIT,
      ),
      webPublicationAddress: optionalText(
        fields["webPublicationAddress"],
        "webPublicationAddress",
        DEFAULT_ADDRESS_LIMIT,
      ),
      logRetention: optionalEnum(
        fields["logRetention"],
        "logRetention",
        INFRASTRUCTURE_ENUM_VALUES.logRetention,
      ),
      users: await readDatabaseUsers(context, fields["users"]),
    };
  };

  const mergeUpdateFields = async (
    tenantId: string,
    existing: DatabaseRecord,
    input: DatabaseUpdateInput,
  ): Promise<{ fields: DatabaseFields; system: ClientSystemRecord }> => {
    const fields = asFields(input, "databaseUpdate");
    const systemId =
      fields["systemId"] === undefined
        ? existing.systemId
        : assertIdentifier(fields["systemId"], "systemId");
    const system = await loadEntity<ClientSystemRecord>(
      context,
      tenantId,
      "clientSystem",
      systemId,
    );
    if (system.clientId !== existing.clientId) {
      throw ownershipMismatch("A database cannot be moved to a system of another client.");
    }
    const requestedClientId = optionalIdentifier(fields["clientId"], "clientId");
    if (requestedClientId !== null && requestedClientId !== system.clientId) {
      throw ownershipMismatch("A database must belong to the same client as its owning system.");
    }
    const sourceCode = optionalSourceCode(fields["sourceCode"]);
    const sourceUuid = optionalSourceUuid(fields["sourceUuid"]);
    if (
      (sourceCode !== null && sourceCode !== existing.sourceCode) ||
      (sourceUuid !== null && sourceUuid !== existing.sourceUuid)
    ) {
      throw invalid("source", "the source key is immutable.");
    }
    return {
      system,
      fields: {
        systemId: system.id,
        clientId: system.clientId,
        name: requiredText(pickField(fields, "name", existing.name), "name", DATABASE_NAME_LIMIT),
        description: optionalText(
          pickField(fields, "description", existing.description),
          "description",
          MAX_DESCRIPTION_LENGTH,
          true,
        ),
        source: normalizeSourceKey(
          { sourceCode: existing.sourceCode, sourceUuid: existing.sourceUuid },
          false,
        ),
        serverId:
          fields["serverId"] === undefined
            ? existing.serverId
            : assertIdentifier(fields["serverId"], "serverId"),
        databasePath: optionalText(
          pickField(fields, "databasePath", existing.databasePath),
          "databasePath",
          DEFAULT_ADDRESS_LIMIT,
        ),
        lastDataLoadAt:
          fields["lastDataLoadAt"] === undefined
            ? existing.lastDataLoadAt
            : requiredTimestamp(fields["lastDataLoadAt"], null, "lastDataLoadAt"),
        production: optionalBoolean(
          pickField(fields, "production", existing.production),
          "production",
          existing.production,
        ),
        fileBased: optionalBoolean(
          pickField(fields, "fileBased", existing.fileBased),
          "fileBased",
          existing.fileBased,
        ),
        serverName: optionalText(
          pickField(fields, "serverName", existing.serverName),
          "serverName",
          DEFAULT_ADDRESS_LIMIT,
        ),
        databaseNameOnServer: optionalText(
          pickField(fields, "databaseNameOnServer", existing.databaseNameOnServer),
          "databaseNameOnServer",
          DEFAULT_ADDRESS_LIMIT,
        ),
        webPublicationAddress: optionalText(
          pickField(fields, "webPublicationAddress", existing.webPublicationAddress),
          "webPublicationAddress",
          DEFAULT_ADDRESS_LIMIT,
        ),
        logRetention: optionalEnum(
          pickField(fields, "logRetention", existing.logRetention),
          "logRetention",
          INFRASTRUCTURE_ENUM_VALUES.logRetention,
        ),
        users:
          fields["users"] === undefined
            ? existing.users
            : await readDatabaseUsers(context, fields["users"]),
      },
    };
  };

  const assertIntegrity = async (
    tenantId: string,
    system: ClientSystemRecord,
    fields: DatabaseFields,
  ): Promise<void> => {
    // START_BLOCK_VALIDATE_OWNER
    logMarker(context.logger, INFRASTRUCTURE_LOG_MARKERS.validateDatabaseOwner);
    if (fields.clientId !== null && fields.clientId !== system.clientId) {
      throw ownershipMismatch("A database must belong to the same client as its owning system.");
    }
    const server = await context.repository.find("server", tenantId, fields.serverId);
    if (server === null || server.kind !== "server") {
      throw notFound("server", fields.serverId);
    }
    for (const user of fields.users) {
      await requireEmployee(context, tenantId, user.employeeId, "users[].employeeId");
    }
    // END_BLOCK_VALIDATE_OWNER
  };

  const buildRecord = (
    tenantId: string,
    existing: DatabaseRecord | null,
    fields: DatabaseFields,
    clientId: string,
    now: UtcTimestamp,
    id: string,
  ): DatabaseRecord => ({
    kind: "database",
    id,
    tenantId,
    name: fields.name,
    description: fields.description,
    sourceCode: fields.source.sourceCode,
    sourceUuid: fields.source.sourceUuid,
    version: existing?.version ?? 1,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    deletedAt: null,
    deletedBy: null,
    systemId: fields.systemId,
    clientId,
    serverId: fields.serverId,
    databasePath: fields.databasePath,
    lastDataLoadAt: fields.lastDataLoadAt,
    production: fields.production,
    fileBased: fields.fileBased,
    serverName: fields.serverName,
    databaseNameOnServer: fields.databaseNameOnServer,
    webPublicationAddress: fields.webPublicationAddress,
    logRetention: fields.logRetention,
    users: fields.users,
  });

  const create = async (
    actorInput: InfrastructureActor,
    input: DatabaseCreateInput,
  ): Promise<DatabaseView> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    const fields = await readCreateFields(input, null);
    const system = await loadEntity<ClientSystemRecord>(
      context,
      actor.tenantId,
      "clientSystem",
      fields.systemId,
    );
    await assertIntegrity(actor.tenantId, system, fields);
    const record = buildRecord(
      actor.tenantId,
      null,
      fields,
      system.clientId,
      currentTimestamp(context),
      nextId(context),
    );
    await context.repository.insert(record);
    return projectDatabase(record, actor);
  };

  const update = async (
    actorInput: InfrastructureActor,
    input: DatabaseUpdateInput,
  ): Promise<DatabaseView> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    const fields = asFields(input, "databaseUpdate");
    const id = assertIdentifier(fields["id"], "id");
    const expectedVersion = assertVersion(fields["expectedVersion"], "expectedVersion");
    const existing = await loadEntity<DatabaseRecord>(context, actor.tenantId, "database", id);
    const merged = await mergeUpdateFields(actor.tenantId, existing, input);
    await assertIntegrity(actor.tenantId, merged.system, merged.fields);
    const record = buildRecord(
      actor.tenantId,
      existing,
      merged.fields,
      merged.system.clientId,
      currentTimestamp(context),
      existing.id,
    );
    const replaced = await context.repository.replace(
      { ...record, version: existing.version + 1 },
      expectedVersion,
    );
    if (!replaced) throw versionConflict("database", existing.id);
    return projectDatabase({ ...record, version: existing.version + 1 }, actor);
  };

  const upsert = async (
    actorInput: InfrastructureActor,
    input: DatabaseCreateInput,
  ): Promise<UpsertResult<DatabaseView>> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    // START_BLOCK_UPSERT_IDEMPOTENT
    const source = probeSource(input, "databaseSource");
    if (source.keys.length === 0) {
      throw invalid("source", "an idempotent upsert requires a sourceCode or sourceUuid.");
    }
    const found = await context.repository.findBySourceKey(
      "database",
      actor.tenantId,
      source,
    );
    const existing = found !== null && found.kind === "database" ? found : null;
    const fields = await readCreateFields(input, existing);
    logMarker(context.logger, INFRASTRUCTURE_LOG_MARKERS.upsert);
    // END_BLOCK_UPSERT_IDEMPOTENT
    const system = await loadEntity<ClientSystemRecord>(
      context,
      actor.tenantId,
      "clientSystem",
      fields.systemId,
    );
    await assertIntegrity(actor.tenantId, system, fields);
    if (existing === null) {
      const record = buildRecord(
        actor.tenantId,
        null,
        fields,
        system.clientId,
        currentTimestamp(context),
        nextId(context),
      );
      await context.repository.insert(record);
      return { view: projectDatabase(record, actor), created: true, changed: true };
    }
    if (existing.clientId !== system.clientId) {
      throw ownershipMismatch("A database must belong to the same client as its owning system.");
    }
    const now = currentTimestamp(context);
    const candidate = buildRecord(
      actor.tenantId,
      existing,
      fields,
      system.clientId,
      now,
      existing.id,
    );
    if (businessSignature(candidate) === businessSignature(existing)) {
      return { view: projectDatabase(existing, actor), created: false, changed: false };
    }
    const replaced = await context.repository.replace(
      { ...candidate, version: existing.version + 1 },
      existing.version,
    );
    if (!replaced) throw versionConflict("database", existing.id);
    return {
      view: projectDatabase({ ...candidate, version: existing.version + 1 }, actor),
      created: false,
      changed: true,
    };
  };

  const assertSameClient = async (
    tenantId: string,
    record: DatabaseRecord,
  ): Promise<void> => {
    const system = await context.repository.find("clientSystem", tenantId, record.systemId);
    if (
      system === null ||
      system.kind !== "clientSystem" ||
      system.clientId !== record.clientId
    ) {
      throw ownershipMismatch(
        "The database is not owned by a system of its recorded client.",
      );
    }
  };

  const get = async (actorInput: InfrastructureActor, id: string): Promise<DatabaseView> => {
    const actor = assertActor(actorInput);
    const record = await loadEntity<DatabaseRecord>(
      context,
      actor.tenantId,
      "database",
      assertIdentifier(id, "id"),
    );
    assertRead(context.logger, actor, record.clientId);
    await assertSameClient(actor.tenantId, record);
    return projectDatabase(record, actor);
  };

  const list = async (
    actorInput: InfrastructureActor,
    filter: DatabaseListFilter = {},
  ): Promise<readonly DatabaseView[]> => {
    const actor = assertActor(actorInput);
    const clientId = resolveListClientScope(context.logger, actor, filter.clientId);
    const records = await listEntities<DatabaseRecord>(context, actor.tenantId, "database", {
      ...(clientId === undefined ? {} : { clientId }),
      ...(filter.systemId === undefined ? {} : { systemId: filter.systemId }),
      ...(filter.serverId === undefined ? {} : { serverId: filter.serverId }),
    });
    // Every listed database is re-checked against its owning system, exactly like get().
    const views: DatabaseView[] = [];
    for (const record of records) {
      await assertSameClient(actor.tenantId, record);
      views.push(projectDatabase(record, actor));
    }
    return Object.freeze(views);
  };

  const softDelete = async (
    actorInput: InfrastructureActor,
    input: SoftDeleteInput,
  ): Promise<SoftDeleteResult> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    const fields = asFields(input, "databaseDelete");
    const id = assertIdentifier(fields["id"], "id");
    const expectedVersion = assertVersion(fields["expectedVersion"], "expectedVersion");
    const record = await loadEntity<DatabaseRecord>(context, actor.tenantId, "database", id);
    const dependencies = await collectDatabaseDependencies(context, actor.tenantId, record.id);
    return softDeleteRecord(context, actor, record, expectedVersion, dependencies);
  };

  return Object.freeze({ create, update, upsert, get, list, softDelete });
}

/* ------------------------------------------------------------------------------------------------
 * Servers
 * ---------------------------------------------------------------------------------------------- */

export interface ServerService {
  readonly create: (
    actor: InfrastructureActor,
    input: ServerCreateInput,
  ) => Promise<ServerView>;
  readonly update: (
    actor: InfrastructureActor,
    input: ServerUpdateInput,
  ) => Promise<ServerView>;
  readonly upsert: (
    actor: InfrastructureActor,
    input: ServerCreateInput,
  ) => Promise<UpsertResult<ServerView>>;
  readonly get: (actor: InfrastructureActor, id: string) => Promise<ServerView>;
  readonly list: (
    actor: InfrastructureActor,
    filter?: ServerListFilter,
  ) => Promise<readonly ServerView[]>;
  readonly softDelete: (
    actor: InfrastructureActor,
    input: SoftDeleteInput,
  ) => Promise<SoftDeleteResult>;
}

async function readServerAccounts(
  context: InfrastructureContext,
  tenantId: string,
  value: unknown,
): Promise<readonly ServerAccount[]> {
  if (value === undefined || value === null) return Object.freeze([]);
  if (!Array.isArray(value)) throw invalid("accounts", "must be an array of server accounts.");
  const accounts: ServerAccount[] = [];
  for (const entry of value) {
    const fields = asFields(entry, "accounts[]");
    const userId = assertIdentifier(fields["userId"], "accounts[].userId");
    await requireAssignmentUser(context, tenantId, userId, "accounts[].userId", null);
    accounts.push({
      clientEmployeeLabel: optionalText(
        fields["clientEmployeeLabel"],
        "accounts[].clientEmployeeLabel",
        DEFAULT_ADDRESS_LIMIT,
      ),
      userId,
      login: optionalText(fields["login"], "accounts[].login", DEFAULT_LOGIN_LIMIT),
      passwordRef: await resolveSecretReference(
        context,
        fields["passwordRef"],
        "accounts[].passwordRef",
      ),
      active: optionalBoolean(fields["active"], "accounts[].active", false),
      right: optionalEnum(
        fields["right"],
        "accounts[].right",
        INFRASTRUCTURE_ENUM_VALUES.serverRight,
      ),
      startsAt: optionalUtcTimestamp(fields["startsAt"], "accounts[].startsAt"),
      endsAt: optionalUtcTimestamp(fields["endsAt"], "accounts[].endsAt"),
    });
  }
  return Object.freeze(accounts);
}

async function collectServerDependencies(
  context: InfrastructureContext,
  tenantId: string,
  serverId: string,
): Promise<readonly string[]> {
  const dependencies: string[] = [];
  const databases = await listEntities<DatabaseRecord>(context, tenantId, "database", {
    serverId,
  });
  for (const database of databases) dependencies.push(`database:${database.id}`);
  const accounts = await listEntities<CloudAccountRecord>(
    context,
    tenantId,
    "cloudAccount",
    { serverId },
  );
  for (const account of accounts) dependencies.push(`cloudAccount:${account.id}`);
  return freezeDependencies(dependencies);
}

// START_CONTRACT: createServerService
// INPUTS: Injected infrastructure context.
// OUTPUTS: ServerService for tenant-scoped, internal-only server inventory with account rows and vault references.
// ERRORS: Typed policy, not-found, unknown-assignee, version-conflict and dependency errors.
// END_CONTRACT: createServerService
function createServerService(context: InfrastructureContext): ServerService {
  const readCreateFields = async (
    tenantId: string,
    input: ServerCreateInput,
    existing: ServerRecord | null,
  ): Promise<ServerFields> => {
    const fields = asFields(input, "server");
    return {
      name: requiredText(fields["name"], "name", SERVER_NAME_LIMIT),
      description: optionalText(
        fields["description"],
        "description",
        MAX_DESCRIPTION_LENGTH,
        true,
      ),
      source: readSource(
        {
          sourceCode:
            fields["sourceCode"] === undefined ? existing?.sourceCode : fields["sourceCode"],
          sourceUuid:
            fields["sourceUuid"] === undefined ? existing?.sourceUuid : fields["sourceUuid"],
        },
        "serverSource",
      ),
      ipAddress: requiredText(fields["ipAddress"], "ipAddress", 64),
      test: optionalBooleanWithFallback(fields["test"], "test", existing?.test),
      administratorId: assertIdentifier(fields["administratorId"], "administratorId"),
      ownerKind: optionalEnum(
        fields["ownerKind"],
        "ownerKind",
        INFRASTRUCTURE_ENUM_VALUES.serverOwner,
      ),
      cost: optionalDecimalText(fields["cost"], "cost"),
      maxUsers: optionalDecimalText(fields["maxUsers"], "maxUsers"),
      potentialRevenue: optionalDecimalText(fields["potentialRevenue"], "potentialRevenue"),
      accounts: await readServerAccounts(context, tenantId, fields["accounts"]),
    };
  };

  const mergeUpdateFields = async (
    tenantId: string,
    existing: ServerRecord,
    input: ServerUpdateInput,
  ): Promise<ServerFields> => {
    const fields = asFields(input, "serverUpdate");
    const sourceCode = optionalSourceCode(fields["sourceCode"]);
    const sourceUuid = optionalSourceUuid(fields["sourceUuid"]);
    if (
      (sourceCode !== null && sourceCode !== existing.sourceCode) ||
      (sourceUuid !== null && sourceUuid !== existing.sourceUuid)
    ) {
      throw invalid("source", "the source key is immutable.");
    }
    return {
      name: requiredText(pickField(fields, "name", existing.name), "name", SERVER_NAME_LIMIT),
      description: optionalText(
        pickField(fields, "description", existing.description),
        "description",
        MAX_DESCRIPTION_LENGTH,
        true,
      ),
      source: normalizeSourceKey(
        { sourceCode: existing.sourceCode, sourceUuid: existing.sourceUuid },
        false,
      ),
      ipAddress: requiredText(pickField(fields, "ipAddress", existing.ipAddress), "ipAddress", 64),
      test: optionalBoolean(pickField(fields, "test", existing.test), "test", existing.test),
      administratorId: assertIdentifier(
        pickField(fields, "administratorId", existing.administratorId),
        "administratorId",
      ),
      ownerKind: optionalEnum(
        pickField(fields, "ownerKind", existing.ownerKind),
        "ownerKind",
        INFRASTRUCTURE_ENUM_VALUES.serverOwner,
      ),
      cost: optionalDecimalText(pickField(fields, "cost", existing.cost), "cost"),
      maxUsers: optionalDecimalText(pickField(fields, "maxUsers", existing.maxUsers), "maxUsers"),
      potentialRevenue: optionalDecimalText(
        pickField(fields, "potentialRevenue", existing.potentialRevenue),
        "potentialRevenue",
      ),
      accounts:
        fields["accounts"] === undefined
          ? existing.accounts
          : await readServerAccounts(context, tenantId, fields["accounts"]),
    };
  };

  const assertIntegrity = async (
    tenantId: string,
    fields: ServerFields,
  ): Promise<void> => {
    await requireEmployee(context, tenantId, fields.administratorId, "administratorId");
  };

  const buildRecord = (
    tenantId: string,
    existing: ServerRecord | null,
    fields: ServerFields,
    now: UtcTimestamp,
    id: string,
  ): ServerRecord => ({
    kind: "server",
    id,
    tenantId,
    name: fields.name,
    description: fields.description,
    sourceCode: fields.source.sourceCode,
    sourceUuid: fields.source.sourceUuid,
    version: existing?.version ?? 1,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    deletedAt: null,
    deletedBy: null,
    ipAddress: fields.ipAddress,
    test: fields.test,
    administratorId: fields.administratorId,
    ownerKind: fields.ownerKind,
    cost: fields.cost,
    maxUsers: fields.maxUsers,
    potentialRevenue: fields.potentialRevenue,
    accounts: fields.accounts,
  });

  const create = async (
    actorInput: InfrastructureActor,
    input: ServerCreateInput,
  ): Promise<ServerView> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    const fields = await readCreateFields(actor.tenantId, input, null);
    await assertIntegrity(actor.tenantId, fields);
    const record = buildRecord(
      actor.tenantId,
      null,
      fields,
      currentTimestamp(context),
      nextId(context),
    );
    await context.repository.insert(record);
    return projectServer(record);
  };

  const update = async (
    actorInput: InfrastructureActor,
    input: ServerUpdateInput,
  ): Promise<ServerView> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    const fields = asFields(input, "serverUpdate");
    const id = assertIdentifier(fields["id"], "id");
    const expectedVersion = assertVersion(fields["expectedVersion"], "expectedVersion");
    const existing = await loadEntity<ServerRecord>(context, actor.tenantId, "server", id);
    const merged = await mergeUpdateFields(actor.tenantId, existing, input);
    await assertIntegrity(actor.tenantId, merged);
    const record = buildRecord(
      actor.tenantId,
      existing,
      merged,
      currentTimestamp(context),
      existing.id,
    );
    const replaced = await context.repository.replace(
      { ...record, version: existing.version + 1 },
      expectedVersion,
    );
    if (!replaced) throw versionConflict("server", existing.id);
    return projectServer({ ...record, version: existing.version + 1 });
  };

  const upsert = async (
    actorInput: InfrastructureActor,
    input: ServerCreateInput,
  ): Promise<UpsertResult<ServerView>> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    // START_BLOCK_UPSERT_IDEMPOTENT
    const source = probeSource(input, "serverSource");
    if (source.keys.length === 0) {
      throw invalid("source", "an idempotent upsert requires a sourceCode or sourceUuid.");
    }
    const found = await context.repository.findBySourceKey(
      "server",
      actor.tenantId,
      source,
    );
    const existing = found !== null && found.kind === "server" ? found : null;
    const fields = await readCreateFields(actor.tenantId, input, existing);
    logMarker(context.logger, INFRASTRUCTURE_LOG_MARKERS.upsert);
    // END_BLOCK_UPSERT_IDEMPOTENT
    await assertIntegrity(actor.tenantId, fields);
    if (existing === null) {
      const record = buildRecord(
        actor.tenantId,
        null,
        fields,
        currentTimestamp(context),
        nextId(context),
      );
      await context.repository.insert(record);
      return { view: projectServer(record), created: true, changed: true };
    }
    const now = currentTimestamp(context);
    const candidate = buildRecord(actor.tenantId, existing, fields, now, existing.id);
    if (businessSignature(candidate) === businessSignature(existing)) {
      return { view: projectServer(existing), created: false, changed: false };
    }
    const replaced = await context.repository.replace(
      { ...candidate, version: existing.version + 1 },
      existing.version,
    );
    if (!replaced) throw versionConflict("server", existing.id);
    return {
      view: projectServer({ ...candidate, version: existing.version + 1 }),
      created: false,
      changed: true,
    };
  };

  const get = async (actorInput: InfrastructureActor, id: string): Promise<ServerView> => {
    const actor = assertActor(actorInput);
    assertRead(context.logger, actor, null, true);
    const record = await loadEntity<ServerRecord>(
      context,
      actor.tenantId,
      "server",
      assertIdentifier(id, "id"),
    );
    return projectServer(record);
  };

  const list = async (
    actorInput: InfrastructureActor,
    filter: ServerListFilter = {},
  ): Promise<readonly ServerView[]> => {
    const actor = assertActor(actorInput);
    assertRead(context.logger, actor, null, true);
    const records = await listEntities<ServerRecord>(context, actor.tenantId, "server");
    const filtered =
      filter.ownerKind === undefined
        ? records
        : records.filter((record) => record.ownerKind === filter.ownerKind);
    return Object.freeze(filtered.map(projectServer));
  };

  const softDelete = async (
    actorInput: InfrastructureActor,
    input: SoftDeleteInput,
  ): Promise<SoftDeleteResult> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    const fields = asFields(input, "serverDelete");
    const id = assertIdentifier(fields["id"], "id");
    const expectedVersion = assertVersion(fields["expectedVersion"], "expectedVersion");
    const record = await loadEntity<ServerRecord>(context, actor.tenantId, "server", id);
    const dependencies = await collectServerDependencies(context, actor.tenantId, record.id);
    return softDeleteRecord(context, actor, record, expectedVersion, dependencies);
  };

  return Object.freeze({ create, update, upsert, get, list, softDelete });
}

/* ------------------------------------------------------------------------------------------------
 * Services
 * ---------------------------------------------------------------------------------------------- */

export interface ServiceCatalogService {
  readonly create: (
    actor: InfrastructureActor,
    input: ServiceCreateInput,
  ) => Promise<ServiceView>;
  readonly update: (
    actor: InfrastructureActor,
    input: ServiceUpdateInput,
  ) => Promise<ServiceView>;
  readonly upsert: (
    actor: InfrastructureActor,
    input: ServiceCreateInput,
  ) => Promise<UpsertResult<ServiceView>>;
  readonly get: (actor: InfrastructureActor, id: string) => Promise<ServiceView>;
  readonly list: (
    actor: InfrastructureActor,
    filter?: ServiceListFilter,
  ) => Promise<readonly ServiceView[]>;
  readonly softDelete: (
    actor: InfrastructureActor,
    input: SoftDeleteInput,
  ) => Promise<SoftDeleteResult>;
}

// START_CONTRACT: createServiceCatalogService
// INPUTS: Injected infrastructure context.
// OUTPUTS: ServiceCatalogService for Клиент-owned external services with vault-reference passwords.
// ERRORS: Typed ownership, policy, not-found, version-conflict and secret errors.
// END_CONTRACT: createServiceCatalogService
function createServiceCatalogService(context: InfrastructureContext): ServiceCatalogService {
  const readCreateFields = async (
    input: ServiceCreateInput,
    existing: ServiceRecord | null,
  ): Promise<ServiceFields> => {
    const fields = asFields(input, "service");
    return {
      clientId: assertIdentifier(fields["clientId"], "clientId"),
      name: requiredText(fields["name"], "name", SERVICE_NAME_LIMIT),
      description: optionalText(
        fields["description"],
        "description",
        MAX_DESCRIPTION_LENGTH,
        true,
      ),
      source: readSource(
        {
          sourceCode:
            fields["sourceCode"] === undefined ? existing?.sourceCode : fields["sourceCode"],
          sourceUuid:
            fields["sourceUuid"] === undefined ? existing?.sourceUuid : fields["sourceUuid"],
        },
        "serviceSource",
      ),
      address: requiredText(fields["address"], "address", DEFAULT_ADDRESS_LIMIT),
      login: optionalText(fields["login"], "login", DEFAULT_LOGIN_LIMIT),
      passwordRef: await resolveSecretReference(
        context,
        fields["passwordRef"],
        "passwordRef",
      ),
      administratorId: optionalIdentifier(fields["administratorId"], "administratorId"),
    };
  };

  const mergeUpdateFields = async (
    existing: ServiceRecord,
    input: ServiceUpdateInput,
  ): Promise<ServiceFields> => {
    const fields = asFields(input, "serviceUpdate");
    const requestedClientId = optionalIdentifier(fields["clientId"], "clientId");
    if (requestedClientId !== null && requestedClientId !== existing.clientId) {
      throw ownershipMismatch("A service cannot be reassigned to another client.");
    }
    const sourceCode = optionalSourceCode(fields["sourceCode"]);
    const sourceUuid = optionalSourceUuid(fields["sourceUuid"]);
    if (
      (sourceCode !== null && sourceCode !== existing.sourceCode) ||
      (sourceUuid !== null && sourceUuid !== existing.sourceUuid)
    ) {
      throw invalid("source", "the source key is immutable.");
    }
    return {
      clientId: existing.clientId,
      name: requiredText(pickField(fields, "name", existing.name), "name", SERVICE_NAME_LIMIT),
      description: optionalText(
        pickField(fields, "description", existing.description),
        "description",
        MAX_DESCRIPTION_LENGTH,
        true,
      ),
      source: normalizeSourceKey(
        { sourceCode: existing.sourceCode, sourceUuid: existing.sourceUuid },
        false,
      ),
      address: requiredText(pickField(fields, "address", existing.address), "address", DEFAULT_ADDRESS_LIMIT),
      login: optionalText(pickField(fields, "login", existing.login), "login", DEFAULT_LOGIN_LIMIT),
      passwordRef:
        fields["passwordRef"] === undefined
          ? existing.passwordRef
          : await resolveSecretReference(context, fields["passwordRef"], "passwordRef"),
      administratorId: optionalIdentifier(
        pickField(fields, "administratorId", existing.administratorId),
        "administratorId",
      ),
    };
  };

  const buildRecord = (
    tenantId: string,
    existing: ServiceRecord | null,
    fields: ServiceFields,
    now: UtcTimestamp,
    id: string,
  ): ServiceRecord => ({
    kind: "service",
    id,
    tenantId,
    name: fields.name,
    description: fields.description,
    sourceCode: fields.source.sourceCode,
    sourceUuid: fields.source.sourceUuid,
    version: existing?.version ?? 1,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    deletedAt: null,
    deletedBy: null,
    clientId: fields.clientId,
    address: fields.address,
    login: fields.login,
    passwordRef: fields.passwordRef,
    administratorId: fields.administratorId,
  });

  const assertIntegrity = async (
    tenantId: string,
    fields: ServiceFields,
  ): Promise<void> => {
    await requireClient(context, tenantId, fields.clientId);
    if (fields.administratorId !== null) {
      await requireEmployee(context, tenantId, fields.administratorId, "administratorId");
    }
  };

  const create = async (
    actorInput: InfrastructureActor,
    input: ServiceCreateInput,
  ): Promise<ServiceView> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    const fields = await readCreateFields(input, null);
    await assertIntegrity(actor.tenantId, fields);
    const record = buildRecord(
      actor.tenantId,
      null,
      fields,
      currentTimestamp(context),
      nextId(context),
    );
    await context.repository.insert(record);
    return projectService(record, actor);
  };

  const update = async (
    actorInput: InfrastructureActor,
    input: ServiceUpdateInput,
  ): Promise<ServiceView> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    const fields = asFields(input, "serviceUpdate");
    const id = assertIdentifier(fields["id"], "id");
    const expectedVersion = assertVersion(fields["expectedVersion"], "expectedVersion");
    const existing = await loadEntity<ServiceRecord>(context, actor.tenantId, "service", id);
    const merged = await mergeUpdateFields(existing, input);
    await assertIntegrity(actor.tenantId, merged);
    const record = buildRecord(
      actor.tenantId,
      existing,
      merged,
      currentTimestamp(context),
      existing.id,
    );
    const replaced = await context.repository.replace(
      { ...record, version: existing.version + 1 },
      expectedVersion,
    );
    if (!replaced) throw versionConflict("service", existing.id);
    return projectService({ ...record, version: existing.version + 1 }, actor);
  };

  const upsert = async (
    actorInput: InfrastructureActor,
    input: ServiceCreateInput,
  ): Promise<UpsertResult<ServiceView>> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    // START_BLOCK_UPSERT_IDEMPOTENT
    const source = probeSource(input, "serviceSource");
    if (source.keys.length === 0) {
      throw invalid("source", "an idempotent upsert requires a sourceCode or sourceUuid.");
    }
    const found = await context.repository.findBySourceKey(
      "service",
      actor.tenantId,
      source,
    );
    const existing = found !== null && found.kind === "service" ? found : null;
    const fields = await readCreateFields(input, existing);
    await assertIntegrity(actor.tenantId, fields);
    logMarker(context.logger, INFRASTRUCTURE_LOG_MARKERS.upsert);
    // END_BLOCK_UPSERT_IDEMPOTENT
    if (existing === null) {
      const record = buildRecord(
        actor.tenantId,
        null,
        fields,
        currentTimestamp(context),
        nextId(context),
      );
      await context.repository.insert(record);
      return { view: projectService(record, actor), created: true, changed: true };
    }
    if (fields.clientId !== existing.clientId) {
      throw ownershipMismatch("A service cannot be reassigned to another client.");
    }
    const now = currentTimestamp(context);
    const candidate = buildRecord(actor.tenantId, existing, fields, now, existing.id);
    if (businessSignature(candidate) === businessSignature(existing)) {
      return { view: projectService(existing, actor), created: false, changed: false };
    }
    const replaced = await context.repository.replace(
      { ...candidate, version: existing.version + 1 },
      existing.version,
    );
    if (!replaced) throw versionConflict("service", existing.id);
    return {
      view: projectService({ ...candidate, version: existing.version + 1 }, actor),
      created: false,
      changed: true,
    };
  };

  const get = async (actorInput: InfrastructureActor, id: string): Promise<ServiceView> => {
    const actor = assertActor(actorInput);
    const record = await loadEntity<ServiceRecord>(
      context,
      actor.tenantId,
      "service",
      assertIdentifier(id, "id"),
    );
    assertRead(context.logger, actor, record.clientId);
    return projectService(record, actor);
  };

  const list = async (
    actorInput: InfrastructureActor,
    filter: ServiceListFilter = {},
  ): Promise<readonly ServiceView[]> => {
    const actor = assertActor(actorInput);
    const clientId = resolveListClientScope(context.logger, actor, filter.clientId);
    const records = await listEntities<ServiceRecord>(
      context,
      actor.tenantId,
      "service",
      clientId === undefined ? undefined : { clientId },
    );
    return Object.freeze(records.map((record) => projectService(record, actor)));
  };

  const softDelete = async (
    actorInput: InfrastructureActor,
    input: SoftDeleteInput,
  ): Promise<SoftDeleteResult> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    const fields = asFields(input, "serviceDelete");
    const id = assertIdentifier(fields["id"], "id");
    const expectedVersion = assertVersion(fields["expectedVersion"], "expectedVersion");
    const record = await loadEntity<ServiceRecord>(context, actor.tenantId, "service", id);
    return softDeleteRecord(context, actor, record, expectedVersion, Object.freeze([]));
  };

  return Object.freeze({ create, update, upsert, get, list, softDelete });
}

/* ------------------------------------------------------------------------------------------------
 * Cloud accounts
 * ---------------------------------------------------------------------------------------------- */

export interface CloudAccountService {
  readonly create: (
    actor: InfrastructureActor,
    input: CloudAccountCreateInput,
  ) => Promise<CloudAccountView>;
  readonly update: (
    actor: InfrastructureActor,
    input: CloudAccountUpdateInput,
  ) => Promise<CloudAccountView>;
  readonly upsert: (
    actor: InfrastructureActor,
    input: CloudAccountCreateInput,
  ) => Promise<UpsertResult<CloudAccountView>>;
  readonly get: (actor: InfrastructureActor, id: string) => Promise<CloudAccountView>;
  readonly list: (
    actor: InfrastructureActor,
    filter?: CloudAccountListFilter,
  ) => Promise<readonly CloudAccountView[]>;
  readonly softDelete: (
    actor: InfrastructureActor,
    input: SoftDeleteInput,
  ) => Promise<SoftDeleteResult>;
}

async function collectCloudAccountDependencies(
  context: InfrastructureContext,
  tenantId: string,
  accountId: string,
): Promise<readonly string[]> {
  const referencing = await listEntities<CloudAccountRecord>(
    context,
    tenantId,
    "cloudAccount",
    { paidByOtherAccountId: accountId },
  );
  return freezeDependencies(referencing.map((account) => `cloudAccount:${account.id}`));
}

// START_CONTRACT: createCloudAccountService
// INPUTS: Injected infrastructure context.
// OUTPUTS: CloudAccountService linking each account to a client and a server with vault-reference passwords.
// ERRORS: Typed ownership, policy, not-found, unknown-assignee, version-conflict and secret errors.
// END_CONTRACT: createCloudAccountService
function createCloudAccountService(context: InfrastructureContext): CloudAccountService {
  const readCreateFields = async (
    input: CloudAccountCreateInput,
    existing: CloudAccountRecord | null,
  ): Promise<CloudAccountFields> => {
    const fields = asFields(input, "cloudAccount");
    return {
      serverId: assertIdentifier(fields["serverId"], "serverId"),
      clientId: assertIdentifier(fields["clientId"], "clientId"),
      name: requiredText(fields["name"], "name", CLOUD_ACCOUNT_NAME_LIMIT),
      description: optionalText(
        fields["description"],
        "description",
        MAX_DESCRIPTION_LENGTH,
        true,
      ),
      source: readSource(
        {
          sourceCode:
            fields["sourceCode"] === undefined ? existing?.sourceCode : fields["sourceCode"],
          sourceUuid:
            fields["sourceUuid"] === undefined ? existing?.sourceUuid : fields["sourceUuid"],
        },
        "cloudAccountSource",
      ),
      clientEmployeeLabel: optionalText(
        fields["clientEmployeeLabel"],
        "clientEmployeeLabel",
        DEFAULT_ADDRESS_LIMIT,
      ),
      userId: assertIdentifier(fields["userId"], "userId"),
      login: requiredText(fields["login"], "login", DEFAULT_LOGIN_LIMIT),
      passwordRef: await resolveSecretReference(
        context,
        fields["passwordRef"],
        "passwordRef",
      ),
      active: optionalBooleanWithFallback(fields["active"], "active", existing?.active),
      right: optionalEnum(
        fields["right"],
        "right",
        INFRASTRUCTURE_ENUM_VALUES.serverRight,
      ),
      rights: readServerRights(fields["rights"], "rights"),
      startsAt: assertUtcTimestampValue(fields["startsAt"], "startsAt"),
      endsAt: optionalUtcTimestamp(fields["endsAt"], "endsAt"),
      paidByOtherAccountId: optionalIdentifier(
        fields["paidByOtherAccountId"],
        "paidByOtherAccountId",
      ),
      technical: optionalBooleanWithFallback(
        fields["technical"],
        "technical",
        existing?.technical,
      ),
    };
  };

  const mergeUpdateFields = async (
    existing: CloudAccountRecord,
    input: CloudAccountUpdateInput,
  ): Promise<CloudAccountFields> => {
    const fields = asFields(input, "cloudAccountUpdate");
    const requestedClientId = optionalIdentifier(fields["clientId"], "clientId");
    if (requestedClientId !== null && requestedClientId !== existing.clientId) {
      throw ownershipMismatch("A cloud account cannot be reassigned to another client.");
    }
    const sourceCode = optionalSourceCode(fields["sourceCode"]);
    const sourceUuid = optionalSourceUuid(fields["sourceUuid"]);
    if (
      (sourceCode !== null && sourceCode !== existing.sourceCode) ||
      (sourceUuid !== null && sourceUuid !== existing.sourceUuid)
    ) {
      throw invalid("source", "the source key is immutable.");
    }
    return {
      serverId:
        fields["serverId"] === undefined
          ? existing.serverId
          : assertIdentifier(fields["serverId"], "serverId"),
      clientId: existing.clientId,
      name: requiredText(
        pickField(fields, "name", existing.name),
        "name",
        CLOUD_ACCOUNT_NAME_LIMIT,
      ),
      description: optionalText(
        pickField(fields, "description", existing.description),
        "description",
        MAX_DESCRIPTION_LENGTH,
        true,
      ),
      source: normalizeSourceKey(
        { sourceCode: existing.sourceCode, sourceUuid: existing.sourceUuid },
        false,
      ),
      clientEmployeeLabel: optionalText(
        pickField(fields, "clientEmployeeLabel", existing.clientEmployeeLabel),
        "clientEmployeeLabel",
        DEFAULT_ADDRESS_LIMIT,
      ),
      userId: assertIdentifier(pickField(fields, "userId", existing.userId), "userId"),
      login: requiredText(
        pickField(fields, "login", existing.login),
        "login",
        DEFAULT_LOGIN_LIMIT,
      ),
      passwordRef:
        fields["passwordRef"] === undefined
          ? existing.passwordRef
          : await resolveSecretReference(context, fields["passwordRef"], "passwordRef"),
      active: optionalBoolean(
        pickField(fields, "active", existing.active),
        "active",
        existing.active,
      ),
      right: optionalEnum(
        pickField(fields, "right", existing.right),
        "right",
        INFRASTRUCTURE_ENUM_VALUES.serverRight,
      ),
      rights:
        fields["rights"] === undefined
          ? existing.rights
          : readServerRights(fields["rights"], "rights"),
      startsAt: assertUtcTimestampValue(
        pickField(fields, "startsAt", existing.startsAt),
        "startsAt",
      ),
      endsAt: optionalUtcTimestamp(pickField(fields, "endsAt", existing.endsAt), "endsAt"),
      paidByOtherAccountId: optionalIdentifier(
        pickField(fields, "paidByOtherAccountId", existing.paidByOtherAccountId),
        "paidByOtherAccountId",
      ),
      technical: optionalBoolean(
        pickField(fields, "technical", existing.technical),
        "technical",
        existing.technical,
      ),
    };
  };

  const assertIntegrity = async (
    tenantId: string,
    fields: CloudAccountFields,
    currentId: string | null,
  ): Promise<void> => {
    await requireClient(context, tenantId, fields.clientId);
    const server = await context.repository.find("server", tenantId, fields.serverId);
    if (server === null || server.kind !== "server") {
      throw notFound("server", fields.serverId);
    }
    await requireAssignmentUser(
      context,
      tenantId,
      fields.userId,
      "userId",
      fields.clientId,
    );
    if (fields.paidByOtherAccountId !== null) {
      // ОплатаПоДругойЗаписи is a self reference: self and mutual/ancestor cycles are refused.
      let cursor: string | null = fields.paidByOtherAccountId;
      const visited = new Set<string>();
      while (cursor !== null) {
        if (currentId !== null && cursor === currentId) {
          throw hierarchyInvalid(
            "paidByOtherAccountId",
            "payment_cycle",
            "A paid-by chain must not reference the account itself.",
          );
        }
        if (visited.has(cursor)) {
          throw hierarchyInvalid(
            "paidByOtherAccountId",
            "payment_cycle",
            "A paid-by chain must not form a cycle.",
          );
        }
        visited.add(cursor);
        const other = await context.repository.find("cloudAccount", tenantId, cursor);
        if (other === null || other.kind !== "cloudAccount") {
          throw notFound("cloudAccount", cursor);
        }
        if (other.clientId !== fields.clientId) {
          throw ownershipMismatch("A paid-by reference must belong to the same client.");
        }
        cursor = other.paidByOtherAccountId;
      }
    }
  };

  const buildRecord = (
    tenantId: string,
    existing: CloudAccountRecord | null,
    fields: CloudAccountFields,
    now: UtcTimestamp,
    id: string,
  ): CloudAccountRecord => ({
    kind: "cloudAccount",
    id,
    tenantId,
    name: fields.name,
    description: fields.description,
    sourceCode: fields.source.sourceCode,
    sourceUuid: fields.source.sourceUuid,
    version: existing?.version ?? 1,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    deletedAt: null,
    deletedBy: null,
    serverId: fields.serverId,
    clientId: fields.clientId,
    clientEmployeeLabel: fields.clientEmployeeLabel,
    userId: fields.userId,
    login: fields.login,
    passwordRef: fields.passwordRef,
    active: fields.active,
    right: fields.right,
    rights: fields.rights,
    startsAt: fields.startsAt,
    endsAt: fields.endsAt,
    paidByOtherAccountId: fields.paidByOtherAccountId,
    technical: fields.technical,
  });

  const create = async (
    actorInput: InfrastructureActor,
    input: CloudAccountCreateInput,
  ): Promise<CloudAccountView> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    const fields = await readCreateFields(input, null);
    await assertIntegrity(actor.tenantId, fields, null);
    const record = buildRecord(
      actor.tenantId,
      null,
      fields,
      currentTimestamp(context),
      nextId(context),
    );
    await context.repository.insert(record);
    return projectCloudAccount(record, actor);
  };

  const update = async (
    actorInput: InfrastructureActor,
    input: CloudAccountUpdateInput,
  ): Promise<CloudAccountView> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    const fields = asFields(input, "cloudAccountUpdate");
    const id = assertIdentifier(fields["id"], "id");
    const expectedVersion = assertVersion(fields["expectedVersion"], "expectedVersion");
    const existing = await loadEntity<CloudAccountRecord>(
      context,
      actor.tenantId,
      "cloudAccount",
      id,
    );
    const merged = await mergeUpdateFields(existing, input);
    await assertIntegrity(actor.tenantId, merged, existing.id);
    const record = buildRecord(
      actor.tenantId,
      existing,
      merged,
      currentTimestamp(context),
      existing.id,
    );
    const replaced = await context.repository.replace(
      { ...record, version: existing.version + 1 },
      expectedVersion,
    );
    if (!replaced) throw versionConflict("cloudAccount", existing.id);
    return projectCloudAccount({ ...record, version: existing.version + 1 }, actor);
  };

  const upsert = async (
    actorInput: InfrastructureActor,
    input: CloudAccountCreateInput,
  ): Promise<UpsertResult<CloudAccountView>> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    // START_BLOCK_UPSERT_IDEMPOTENT
    const source = probeSource(input, "cloudAccountSource");
    if (source.keys.length === 0) {
      throw invalid("source", "an idempotent upsert requires a sourceCode or sourceUuid.");
    }
    const found = await context.repository.findBySourceKey(
      "cloudAccount",
      actor.tenantId,
      source,
    );
    const existing = found !== null && found.kind === "cloudAccount" ? found : null;
    const fields = await readCreateFields(input, existing);
    await assertIntegrity(actor.tenantId, fields, existing?.id ?? null);
    logMarker(context.logger, INFRASTRUCTURE_LOG_MARKERS.upsert);
    // END_BLOCK_UPSERT_IDEMPOTENT
    if (existing === null) {
      const record = buildRecord(
        actor.tenantId,
        null,
        fields,
        currentTimestamp(context),
        nextId(context),
      );
      await context.repository.insert(record);
      return {
        view: projectCloudAccount(record, actor),
        created: true,
        changed: true,
      };
    }
    if (fields.clientId !== existing.clientId) {
      throw ownershipMismatch("A cloud account cannot be reassigned to another client.");
    }
    const now = currentTimestamp(context);
    const candidate = buildRecord(actor.tenantId, existing, fields, now, existing.id);
    if (businessSignature(candidate) === businessSignature(existing)) {
      return { view: projectCloudAccount(existing, actor), created: false, changed: false };
    }
    const replaced = await context.repository.replace(
      { ...candidate, version: existing.version + 1 },
      existing.version,
    );
    if (!replaced) throw versionConflict("cloudAccount", existing.id);
    return {
      view: projectCloudAccount({ ...candidate, version: existing.version + 1 }, actor),
      created: false,
      changed: true,
    };
  };

  const get = async (
    actorInput: InfrastructureActor,
    id: string,
  ): Promise<CloudAccountView> => {
    const actor = assertActor(actorInput);
    const record = await loadEntity<CloudAccountRecord>(
      context,
      actor.tenantId,
      "cloudAccount",
      assertIdentifier(id, "id"),
    );
    assertRead(context.logger, actor, record.clientId);
    return projectCloudAccount(record, actor);
  };

  const list = async (
    actorInput: InfrastructureActor,
    filter: CloudAccountListFilter = {},
  ): Promise<readonly CloudAccountView[]> => {
    const actor = assertActor(actorInput);
    const clientId = resolveListClientScope(context.logger, actor, filter.clientId);
    const records = await listEntities<CloudAccountRecord>(
      context,
      actor.tenantId,
      "cloudAccount",
      {
        ...(clientId === undefined ? {} : { clientId }),
        ...(filter.serverId === undefined ? {} : { serverId: filter.serverId }),
      },
    );
    return Object.freeze(records.map((record) => projectCloudAccount(record, actor)));
  };

  const softDelete = async (
    actorInput: InfrastructureActor,
    input: SoftDeleteInput,
  ): Promise<SoftDeleteResult> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    const fields = asFields(input, "cloudAccountDelete");
    const id = assertIdentifier(fields["id"], "id");
    const expectedVersion = assertVersion(fields["expectedVersion"], "expectedVersion");
    const record = await loadEntity<CloudAccountRecord>(
      context,
      actor.tenantId,
      "cloudAccount",
      id,
    );
    const dependencies = await collectCloudAccountDependencies(
      context,
      actor.tenantId,
      record.id,
    );
    return softDeleteRecord(context, actor, record, expectedVersion, dependencies);
  };

  return Object.freeze({ create, update, upsert, get, list, softDelete });
}

/* ------------------------------------------------------------------------------------------------
 * Mailboxes
 * ---------------------------------------------------------------------------------------------- */

export interface MailboxService {
  readonly create: (
    actor: InfrastructureActor,
    input: MailboxCreateInput,
  ) => Promise<MailboxView>;
  readonly update: (
    actor: InfrastructureActor,
    input: MailboxUpdateInput,
  ) => Promise<MailboxView>;
  readonly upsert: (
    actor: InfrastructureActor,
    input: MailboxCreateInput,
  ) => Promise<UpsertResult<MailboxView>>;
  readonly get: (actor: InfrastructureActor, id: string) => Promise<MailboxView>;
  readonly list: (actor: InfrastructureActor) => Promise<readonly MailboxView[]>;
  readonly softDelete: (
    actor: InfrastructureActor,
    input: SoftDeleteInput,
  ) => Promise<SoftDeleteResult>;
}

// START_CONTRACT: resolveMailboxSecret
// INPUTS: Untrusted secret field value for an IMAP/POP3/SMTP credential.
// OUTPUTS: Opaque vault reference id, or null when the field is absent.
// ERRORS: Typed secret errors; the marker is emitted before any resolver call and never carries a value.
// END_CONTRACT: resolveMailboxSecret
async function resolveMailboxSecret(
  context: InfrastructureContext,
  value: unknown,
  field: string,
): Promise<SecretReference | null> {
  // START_BLOCK_RESOLVE_SECRET_REF
  return resolveSecretReference(
    context,
    value,
    field,
    INFRASTRUCTURE_LOG_MARKERS.resolveSecretRef,
  );
  // END_BLOCK_RESOLVE_SECRET_REF
}

async function readImapConfig(
  context: InfrastructureContext,
  value: unknown,
  fallback: MailboxImapConfig | null = null,
): Promise<MailboxImapConfig | null> {
  if (value === undefined) return fallback;
  if (value === null) return null;
  const fields = asFields(value, "imap");
  return {
    enabled: optionalBooleanWithFallback(fields["enabled"], "imap.enabled", fallback?.enabled),
    ssl: optionalBooleanWithFallback(fields["ssl"], "imap.ssl", fallback?.ssl),
    port: optionalPort(fields["port"], "imap.port"),
    serverAddress: optionalText(fields["serverAddress"], "imap.serverAddress", DEFAULT_ADDRESS_LIMIT),
    user: optionalText(fields["user"], "imap.user", DEFAULT_LOGIN_LIMIT),
    passwordRef: await resolveMailboxSecret(context, fields["passwordRef"], "imap.passwordRef"),
    incomingFolder: optionalText(
      fields["incomingFolder"],
      "imap.incomingFolder",
      DEFAULT_FOLDER_LIMIT,
    ),
    outgoingFolder: optionalText(
      fields["outgoingFolder"],
      "imap.outgoingFolder",
      DEFAULT_FOLDER_LIMIT,
    ),
  };
}

async function readPop3Config(
  context: InfrastructureContext,
  value: unknown,
  fallback: MailboxProtocolConfig | null = null,
): Promise<MailboxProtocolConfig | null> {
  if (value === undefined) return fallback;
  if (value === null) return null;
  const fields = asFields(value, "pop3");
  return {
    port: optionalPort(fields["port"], "pop3.port"),
    serverAddress: optionalText(fields["serverAddress"], "pop3.serverAddress", DEFAULT_ADDRESS_LIMIT),
    user: optionalText(fields["user"], "pop3.user", DEFAULT_LOGIN_LIMIT),
    passwordRef: await resolveMailboxSecret(context, fields["passwordRef"], "pop3.passwordRef"),
  };
}

async function readSmtpConfig(
  context: InfrastructureContext,
  value: unknown,
  fallback: MailboxSmtpConfig | null = null,
): Promise<MailboxSmtpConfig | null> {
  if (value === undefined) return fallback;
  if (value === null) return null;
  const fields = asFields(value, "smtp");
  return {
    port: optionalPort(fields["port"], "smtp.port"),
    serverAddress: optionalText(fields["serverAddress"], "smtp.serverAddress", DEFAULT_ADDRESS_LIMIT),
    user: optionalText(fields["user"], "smtp.user", DEFAULT_LOGIN_LIMIT),
    passwordRef: await resolveMailboxSecret(context, fields["passwordRef"], "smtp.passwordRef"),
    authentication: optionalEnum(
      fields["authentication"],
      "smtp.authentication",
      INFRASTRUCTURE_ENUM_VALUES.smtpAuthentication,
    ),
  };
}

// START_CONTRACT: createMailboxService
// INPUTS: Injected infrastructure context.
// OUTPUTS: MailboxService with internal-only access, IMAP/POP3/SMTP configuration and vault-reference passwords.
// ERRORS: Typed policy, not-found, version-conflict, secret-reference and secret-value errors.
// END_CONTRACT: createMailboxService
function createMailboxService(context: InfrastructureContext): MailboxService {
  const readCreateFields = async (
    input: MailboxCreateInput,
    existing: MailboxRecord | null,
  ): Promise<MailboxFields> => {
    const fields = asFields(input, "mailbox");
    return {
      name: requiredText(fields["name"], "name", MAILBOX_NAME_LIMIT),
      description: optionalText(
        fields["description"],
        "description",
        MAX_DESCRIPTION_LENGTH,
        true,
      ),
      source: readSource(
        {
          sourceCode:
            fields["sourceCode"] === undefined ? existing?.sourceCode : fields["sourceCode"],
          sourceUuid:
            fields["sourceUuid"] === undefined ? existing?.sourceUuid : fields["sourceUuid"],
        },
        "mailboxSource",
      ),
      email: requiredEmail(fields["email"], "email"),
      internetMailTimeout: optionalDecimalText(
        fields["internetMailTimeout"],
        "internetMailTimeout",
      ),
      imap: await readImapConfig(context, fields["imap"], existing?.imap ?? null),
      pop3: await readPop3Config(context, fields["pop3"], existing?.pop3 ?? null),
      smtp: await readSmtpConfig(context, fields["smtp"], existing?.smtp ?? null),
    };
  };

  const mergeUpdateFields = async (
    existing: MailboxRecord,
    input: MailboxUpdateInput,
  ): Promise<MailboxFields> => {
    const fields = asFields(input, "mailboxUpdate");
    const sourceCode = optionalSourceCode(fields["sourceCode"]);
    const sourceUuid = optionalSourceUuid(fields["sourceUuid"]);
    if (
      (sourceCode !== null && sourceCode !== existing.sourceCode) ||
      (sourceUuid !== null && sourceUuid !== existing.sourceUuid)
    ) {
      throw invalid("source", "the source key is immutable.");
    }
    return {
      name: requiredText(pickField(fields, "name", existing.name), "name", MAILBOX_NAME_LIMIT),
      description: optionalText(
        pickField(fields, "description", existing.description),
        "description",
        MAX_DESCRIPTION_LENGTH,
        true,
      ),
      source: normalizeSourceKey(
        { sourceCode: existing.sourceCode, sourceUuid: existing.sourceUuid },
        false,
      ),
      email: requiredEmail(pickField(fields, "email", existing.email), "email"),
      internetMailTimeout: optionalDecimalText(
        pickField(fields, "internetMailTimeout", existing.internetMailTimeout),
        "internetMailTimeout",
      ),
      imap:
        fields["imap"] === undefined
          ? existing.imap
          : await readImapConfig(context, fields["imap"], existing.imap),
      pop3:
        fields["pop3"] === undefined
          ? existing.pop3
          : await readPop3Config(context, fields["pop3"], existing.pop3),
      smtp:
        fields["smtp"] === undefined
          ? existing.smtp
          : await readSmtpConfig(context, fields["smtp"], existing.smtp),
    };
  };

  const buildRecord = (
    tenantId: string,
    existing: MailboxRecord | null,
    fields: MailboxFields,
    now: UtcTimestamp,
    id: string,
  ): MailboxRecord => ({
    kind: "mailbox",
    id,
    tenantId,
    name: fields.name,
    description: fields.description,
    sourceCode: fields.source.sourceCode,
    sourceUuid: fields.source.sourceUuid,
    version: existing?.version ?? 1,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    deletedAt: null,
    deletedBy: null,
    email: fields.email,
    internetMailTimeout: fields.internetMailTimeout,
    imap: fields.imap,
    pop3: fields.pop3,
    smtp: fields.smtp,
  });

  const create = async (
    actorInput: InfrastructureActor,
    input: MailboxCreateInput,
  ): Promise<MailboxView> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    const fields = await readCreateFields(input, null);
    const record = buildRecord(
      actor.tenantId,
      null,
      fields,
      currentTimestamp(context),
      nextId(context),
    );
    await context.repository.insert(record);
    return projectMailbox(record);
  };

  const update = async (
    actorInput: InfrastructureActor,
    input: MailboxUpdateInput,
  ): Promise<MailboxView> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    const fields = asFields(input, "mailboxUpdate");
    const id = assertIdentifier(fields["id"], "id");
    const expectedVersion = assertVersion(fields["expectedVersion"], "expectedVersion");
    const existing = await loadEntity<MailboxRecord>(context, actor.tenantId, "mailbox", id);
    const merged = await mergeUpdateFields(existing, input);
    const record = buildRecord(
      actor.tenantId,
      existing,
      merged,
      currentTimestamp(context),
      existing.id,
    );
    const replaced = await context.repository.replace(
      { ...record, version: existing.version + 1 },
      expectedVersion,
    );
    if (!replaced) throw versionConflict("mailbox", existing.id);
    return projectMailbox({ ...record, version: existing.version + 1 });
  };

  const upsert = async (
    actorInput: InfrastructureActor,
    input: MailboxCreateInput,
  ): Promise<UpsertResult<MailboxView>> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    // START_BLOCK_UPSERT_IDEMPOTENT
    const source = probeSource(input, "mailboxSource");
    if (source.keys.length === 0) {
      throw invalid("source", "an idempotent upsert requires a sourceCode or sourceUuid.");
    }
    const found = await context.repository.findBySourceKey(
      "mailbox",
      actor.tenantId,
      source,
    );
    const existing = found !== null && found.kind === "mailbox" ? found : null;
    const fields = await readCreateFields(input, existing);
    logMarker(context.logger, INFRASTRUCTURE_LOG_MARKERS.upsert);
    // END_BLOCK_UPSERT_IDEMPOTENT
    if (existing === null) {
      const record = buildRecord(
        actor.tenantId,
        null,
        fields,
        currentTimestamp(context),
        nextId(context),
      );
      await context.repository.insert(record);
      return { view: projectMailbox(record), created: true, changed: true };
    }
    const now = currentTimestamp(context);
    const candidate = buildRecord(actor.tenantId, existing, fields, now, existing.id);
    if (businessSignature(candidate) === businessSignature(existing)) {
      return { view: projectMailbox(existing), created: false, changed: false };
    }
    const replaced = await context.repository.replace(
      { ...candidate, version: existing.version + 1 },
      existing.version,
    );
    if (!replaced) throw versionConflict("mailbox", existing.id);
    return {
      view: projectMailbox({ ...candidate, version: existing.version + 1 }),
      created: false,
      changed: true,
    };
  };

  const get = async (actorInput: InfrastructureActor, id: string): Promise<MailboxView> => {
    const actor = assertActor(actorInput);
    assertRead(context.logger, actor, null, true);
    const record = await loadEntity<MailboxRecord>(
      context,
      actor.tenantId,
      "mailbox",
      assertIdentifier(id, "id"),
    );
    return projectMailbox(record);
  };

  const list = async (actorInput: InfrastructureActor): Promise<readonly MailboxView[]> => {
    const actor = assertActor(actorInput);
    assertRead(context.logger, actor, null, true);
    const records = await listEntities<MailboxRecord>(context, actor.tenantId, "mailbox");
    return Object.freeze(records.map(projectMailbox));
  };

  const softDelete = async (
    actorInput: InfrastructureActor,
    input: SoftDeleteInput,
  ): Promise<SoftDeleteResult> => {
    const actor = assertActor(actorInput);
    assertWrite(context.logger, actor);
    const fields = asFields(input, "mailboxDelete");
    const id = assertIdentifier(fields["id"], "id");
    const expectedVersion = assertVersion(fields["expectedVersion"], "expectedVersion");
    const record = await loadEntity<MailboxRecord>(context, actor.tenantId, "mailbox", id);
    // Deferred: the dump's Сотрудники/СотрудникиКлиента.ПочтовыйЯщик references are owned by M-011,
    // so this module cannot list them as dependencies without crossing the module boundary.
    return softDeleteRecord(context, actor, record, expectedVersion, Object.freeze([]));
  };

  return Object.freeze({ create, update, upsert, get, list, softDelete });
}

/* ------------------------------------------------------------------------------------------------
 * Composition
 * ---------------------------------------------------------------------------------------------- */

export interface InfrastructureDirectory {
  readonly systems: SystemService;
  readonly databases: DatabaseService;
  readonly servers: ServerService;
  readonly services: ServiceCatalogService;
  readonly cloudAccounts: CloudAccountService;
  readonly mailboxes: MailboxService;
}

// START_CONTRACT: createInfrastructureDirectory
// INPUTS: Injected repository, directory lookups, secret resolver, clock, id generator and optional logger.
// OUTPUTS: Frozen InfrastructureDirectory with all six services and verified M-014 enum parity.
// ERRORS: INFRASTRUCTUREDIRECTORY_INVALID_INPUT when the canonical enum catalogue drifted from the dump.
// END_CONTRACT: createInfrastructureDirectory
export function createInfrastructureDirectory(
  options: InfrastructureDirectoryOptions,
): InfrastructureDirectory {
  verifyInfrastructureEnumParity();
  const context: InfrastructureContext = Object.freeze({
    repository: options.repository,
    lookups: options.lookups,
    secrets: options.secrets,
    clock: options.clock,
    ids: options.ids,
    logger: options.logger ?? NOOP_INFRASTRUCTURE_LOGGER,
    requireResolvedSecrets: options.requireResolvedSecrets ?? true,
  });
  return Object.freeze({
    systems: createSystemService(context),
    databases: createDatabaseService(context),
    servers: createServerService(context),
    services: createServiceCatalogService(context),
    cloudAccounts: createCloudAccountService(context),
    mailboxes: createMailboxService(context),
  });
}

const NOOP_INFRASTRUCTURE_LOGGER: InfrastructureLogger = Object.freeze({
  info: () => undefined,
  warn: () => undefined,
});

