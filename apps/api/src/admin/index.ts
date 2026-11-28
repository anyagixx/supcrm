// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide administration APIs and workflows for users, access, jobs, audit, imports, backup and restore.
// SCOPE: Parity-first SUP 2.05 administration derived from read-only sup_conf_xml:
//        Catalogs/Пользователи (ИдентификаторПользователяИБ, Недействителен, Работодатель and
//        contact information), Catalogs/ГруппыДоступа (Профиль, ТипПользователей, Пользователь,
//        Описание, Администратор and the Пользователи/ВидыДоступа/ЗначенияДоступа tabular
//        sections), Catalogs/ГруппыПользователей (Комментарий and Состав.Пользователь),
//        Roles/* metadata objects (sixteen named roles whose 1C object rights are not a
//        portable permission vocabulary), DataProcessors/РегламентныеИФоновыеЗадания
//        (administration right gate, scheduled-job list with use flag, manual "Выполнить
//        сейчас", background-run cancellation and run-state inspection) and
//        ScheduledJobs/КонтрольЖурналаРегистрации (predefined, Use=true, restart count 3 and
//        interval 10; its handler writes start/finish/error entries to the registration log).
//        User administration covers list/get/create/update/deactivate, role and access-group
//        assignment, typed validation, optimistic versioning and audited before/after changes
//        with actor, reason and correlation id; credentials are opaque vault references only.
//        Access administration covers role and access-group CRUD with the exact canonical
//        M-003 thirteen-permission vocabulary; ad-hoc permissions fail closed; deactivated
//        roles and groups stop granting without losing their assignments.
//        Effective-permission reporting explains, for one user and an optional subject record,
//        which role grants, access-group grants and row-scope claims produce the effective
//        permission set, with a human-readable explanation chain. Client actors, cross-tenant
//        users and cross-tenant subjects are denied before any record is disclosed.
//        Job administration inspects scheduled jobs and runs, reruns a run idempotently through
//        an injected M-055 port and enables/disables jobs; handler ids, method names, source
//        paths, leases and worker identities never cross the boundary.
//        Import, backup and restore orchestration validates preconditions, supports explicit
//        dry-run, audits every command and delegates to injected ports; restore is dry-run by
//        default and apply requires an explicit overwrite acknowledgement.
//        Typed ADMINOPERATIONS_* errors and marker-only logging without payloads, identities,
//        secret references or secret values.
// DEPENDS: M-002 Clock, DatabaseLogger, IdGenerator and canonical UTC timestamps only.
//          M-003 canonical 13-permission and role vocabulary is mirrored structurally (no
//          M-003 import, so no Node-only credential code enters this module).
//          M-012 public opaque vault-reference grammar and the SecretReferenceResolver port are
//          reused so raw credentials are rejected and only reference metadata is resolved.
//          M-055 job administration is consumed through an injected port plus a type-only
//          JobScheduler adapter. M-006 import orchestration is consumed through a structural port.
//          No PostgreSQL, filesystem, network or Node-only import enters this module.
// LINKS: docs/modules/M-054.xml; docs/verification/V-M-054.xml; UC-017, UC-020, ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// AdminOperationsError/ADMIN_OPERATIONS_ERROR_CODES -> typed closed failure surface with bounded reasons.
// ADMIN_PERMISSIONS/ADMIN_INTERNAL_ROLES/ADMIN_CLIENT_ROLES -> exact M-003 vocabulary mirrored structurally.
// AdminActor/normalizeAdminActor -> internal administrator + user:manage gate; client actors are denied.
// AdminUserRecord/AdminRoleRecord/AdminAccessGroupRecord -> versioned tenant-scoped administration aggregates.
// AdminUserView/AdminRoleView/AdminAccessGroupView -> secret-free projections with references only.
// AdminCommandContext/AdminAuditEntry/AdminAuditSink/createInMemoryAdminAuditSink -> append-only audit evidence.
// AdminRepository/createInMemoryAdminRepository -> tenant-scoped user/role/group persistence port and fake.
// EffectivePermissionResolverPort/AdminRowScopeClaim -> row-scope claim boundary for record access.
// AdminAccessReport/AccessReportService -> effective permission derivation with explanation chain.
// JobAdministrationPort/AdminJobInspectionView/AdminJobRunView -> safe job administration boundary.
// createInMemoryJobAdministrationPort/createJobAdministrationAdapter -> deterministic fake and M-055 adapter.
// ImportOrchestrationPort/BackupRestorePort -> M-006-style import and backup/restore boundaries.
// UserAdministrationService/AccessAdministrationService/JobControlService/BackupRestoreService -> service contracts.
// createAdminConsole/AdminConsoleApi -> composition root exposing users, access, reports, jobs and backup/restore.
// ADMIN_LOG_MARKERS/createCapturingAdminLogger -> fixed [AdminOperations][...][BLOCK_...] markers only.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-054 initial implementation. Dump evidence (read-only sup_conf_xml):
//              Catalogs/Пользователи: Недействителен (deactivation), Работодатель (employer),
//              ИдентификаторПользователяИБ (login identity) and КонтактнаяИнформация (personal
//              contact data). The catalog stores no password or token value, so credentials are
//              modelled as opaque vault references and never as values.
//              Catalogs/ГруппыДоступа: Профиль, ТипПользователей, Пользователь, Описание,
//              Администратор and tabular Пользователи/ВидыДоступа/ЗначенияДоступа; hierarchical
//              access groups are modelled as tenant-scoped permission bundles with user
//              assignments kept on the user aggregate. ПрофилиГруппДоступа and the 1C access-value
//              graph are deferred, not invented.
//              Catalogs/ГруппыПользователей: Комментарий and tabular Состав.Пользователь; the
//              separate user-group catalog is documented as a deferral because the parity plan
//              assigns membership administration to access groups.
//              Roles/*: sixteen role metadata objects. Their Ext/Rights.xml object rights are a 1C
//              configuration vocabulary, not the M-003 permission vocabulary, so no role-to-
//              permission mapping is invented; role grants are explicit canonical permissions.
//              DataProcessors/РегламентныеИФоновыеЗадания: form open requires the 1C administration
//              right; the form lists scheduled and background jobs, gates manual execution on
//              administration rights, reports an already-running procedure and allows background
//              cancellation. This maps to audited inspect/rerun/enable/disable only.
//              ScheduledJobs/КонтрольЖурналаРегистрации: predefined, Use=true,
//              RestartCountOnFailure=3, RestartIntervalOnFailure=10; the handler writes start,
//              finish and error entries to the registration log. M-055 already owns its schedule;
//              M-054 exposes only safe inspection and control.
//              Deferred: external/client user catalog (ВнешниеПользователи), profile catalog,
//              1C access-value graph, personal contact data, password ingestion from the dump,
//              PostgreSQL adapters and transactional audit/outbox, row-level security enforcement,
//              real backup storage and M-007 composition wiring.
// 2026-11-28 | Contract refinement reported to the controller: the module adds the
//              ADMINOPERATIONS_NOT_FOUND, VERSION_CONFLICT, DUPLICATE, PERMISSION_NOT_CANONICAL,
//              SECRET_REFERENCE_INVALID, SECRET_VALUE_REJECTED, JOB_NOT_FOUND, JOB_RUN_NOT_FOUND,
//              IMPORT_SOURCE_REJECTED, RESTORE_CONFIRMATION_REQUIRED, IMPORT_CONFIRMATION_REQUIRED
//              and RESTORE_VERIFICATION_FAILED codes on the same typed surface as the two contract
//              errors. The docs DEPENDS list must add M-012, and apps/api/package.json must export
//              "./admin" (controller-owned, outside this write scope).
// END_CHANGE_SUMMARY

import {
  SYSTEM_CLOCK,
  toUtcTimestamp,
} from "@sup/data/foundation";
import type {
  Clock,
  DatabaseLogger,
  IdGenerator,
  UtcTimestamp,
} from "@sup/data/foundation";
import { parseSecretReference } from "@sup/domain/infrastructure";
import type {
  SecretReferenceResolver,
} from "@sup/domain/infrastructure";
import type { JobScheduler } from "../jobs/index";

/* ------------------------------------------------------------------------------------------------
 * Failure surface
 * ---------------------------------------------------------------------------------------------- */

export const ADMIN_OPERATIONS_ERROR_CODES = Object.freeze([
  "ADMINOPERATIONS_INVALID_INPUT",
  "ADMINOPERATIONS_POLICY_VIOLATION",
  "ADMINOPERATIONS_NOT_FOUND",
  "ADMINOPERATIONS_VERSION_CONFLICT",
  "ADMINOPERATIONS_DUPLICATE",
  "ADMINOPERATIONS_PERMISSION_NOT_CANONICAL",
  "ADMINOPERATIONS_SECRET_REFERENCE_INVALID",
  "ADMINOPERATIONS_SECRET_VALUE_REJECTED",
  "ADMINOPERATIONS_JOB_NOT_FOUND",
  "ADMINOPERATIONS_JOB_RUN_NOT_FOUND",
  "ADMINOPERATIONS_IMPORT_SOURCE_REJECTED",
  "ADMINOPERATIONS_IMPORT_CONFIRMATION_REQUIRED",
  "ADMINOPERATIONS_RESTORE_CONFIRMATION_REQUIRED",
  "ADMINOPERATIONS_RESTORE_VERIFICATION_FAILED",
  "ADMINOPERATIONS_ADAPTER_INVALID",
] as const);

export type AdminOperationsErrorCode =
  (typeof ADMIN_OPERATIONS_ERROR_CODES)[number];

export interface AdminOperationsErrorOptions {
  readonly field?: string | undefined;
  readonly details?: Readonly<Record<string, string | number | boolean>> | undefined;
}

export class AdminOperationsError extends Error {
  readonly code: AdminOperationsErrorCode;
  readonly field: string | undefined;
  readonly details:
    | Readonly<Record<string, string | number | boolean>>
    | undefined;

  constructor(
    code: AdminOperationsErrorCode,
    message: string,
    options: AdminOperationsErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field;
    this.details = options.details;
  }
}

export class AdminInvalidInputError extends AdminOperationsError {
  constructor(field: string, requirement: string) {
    super(
      "ADMINOPERATIONS_INVALID_INPUT",
      `${field} ${requirement}`,
      { field },
    );
  }
}

export class AdminPolicyViolationError extends AdminOperationsError {
  constructor(reason: string, field = "authorization") {
    super(
      "ADMINOPERATIONS_POLICY_VIOLATION",
      `The requested administration action is not allowed (${reason}).`,
      { field, details: { reason } },
    );
  }
}

export class AdminNotFoundError extends AdminOperationsError {
  constructor(field: string, message = "does not identify an existing record.") {
    super("ADMINOPERATIONS_NOT_FOUND", `${field} ${message}`, { field });
  }
}

export class AdminVersionConflictError extends AdminOperationsError {
  constructor(field: string) {
    super(
      "ADMINOPERATIONS_VERSION_CONFLICT",
      `${field} no longer matches the committed version.`,
      { field },
    );
  }
}

export class AdminDuplicateError extends AdminOperationsError {
  constructor(field: string, message: string) {
    super("ADMINOPERATIONS_DUPLICATE", `${field} ${message}`, { field });
  }
}

export class AdminPermissionNotCanonicalError extends AdminOperationsError {
  constructor(field: string) {
    super(
      "ADMINOPERATIONS_PERMISSION_NOT_CANONICAL",
      `${field} is not part of the canonical M-003 permission vocabulary.`,
      { field },
    );
  }
}

export class AdminSecretReferenceError extends AdminOperationsError {
  constructor(field: string, reason: "invalid" | "unresolved" | "value-rejected") {
    super(
      reason === "value-rejected"
        ? "ADMINOPERATIONS_SECRET_VALUE_REJECTED"
        : "ADMINOPERATIONS_SECRET_REFERENCE_INVALID",
      `${field} must be an opaque vault reference that resolves to metadata; raw secrets are rejected.`,
      { field, details: { reason } },
    );
  }
}

export class AdminJobNotFoundError extends AdminOperationsError {
  constructor(field = "jobId") {
    super(
      "ADMINOPERATIONS_JOB_NOT_FOUND",
      `${field} does not identify a declared job.`,
      { field },
    );
  }
}

export class AdminJobRunNotFoundError extends AdminOperationsError {
  constructor(field = "runId") {
    super(
      "ADMINOPERATIONS_JOB_RUN_NOT_FOUND",
      `${field} does not identify an existing job run.`,
      { field },
    );
  }
}

export class AdminImportSourceRejectedError extends AdminOperationsError {
  constructor(field: string, issues: readonly string[]) {
    super(
      "ADMINOPERATIONS_IMPORT_SOURCE_REJECTED",
      `${field} was rejected by the migration source gate.`,
      { field, details: { issueCount: issues.length } },
    );
  }
}

export class AdminRestoreConfirmationRequiredError extends AdminOperationsError {
  constructor() {
    super(
      "ADMINOPERATIONS_RESTORE_CONFIRMATION_REQUIRED",
      "apply restore requires acknowledgeOverwrite=true; the default is a dry run.",
      { field: "acknowledgeOverwrite" },
    );
  }
}

export class AdminImportConfirmationRequiredError extends AdminOperationsError {
  constructor() {
    super(
      "ADMINOPERATIONS_IMPORT_CONFIRMATION_REQUIRED",
      "committing an import requires acknowledgeImport=true.",
      { field: "acknowledgeImport" },
    );
  }
}

export class AdminRestoreVerificationError extends AdminOperationsError {
  constructor(issues: readonly string[]) {
    super(
      "ADMINOPERATIONS_RESTORE_VERIFICATION_FAILED",
      "Restore verification did not pass every integrity check.",
      { field: "restore", details: { issueCount: issues.length } },
    );
  }
}

export function isAdminOperationsError(
  value: unknown,
  code?: AdminOperationsErrorCode,
): value is AdminOperationsError {
  return value instanceof AdminOperationsError &&
    (code === undefined || value.code === code);
}

/* ------------------------------------------------------------------------------------------------
 * Canonical M-003 vocabulary (mirrored structurally; no M-003 import in M-054)
 * ---------------------------------------------------------------------------------------------- */

/** Exact canonical M-003 permission vocabulary (thirteen values). */
export const ADMIN_PERMISSIONS = Object.freeze([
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

export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

/** Exact canonical M-003 internal role vocabulary. */
export const ADMIN_INTERNAL_ROLES = Object.freeze([
  "administrator",
  "manager",
  "responsible",
  "executor",
  "initiator",
  "curator",
  "auditor",
  "viewer",
] as const);

/** Exact canonical M-003 client role vocabulary. */
export const ADMIN_CLIENT_ROLES = Object.freeze([
  "client_administrator",
  "client_manager",
  "client_member",
  "client_viewer",
] as const);

export type AdminInternalRole = (typeof ADMIN_INTERNAL_ROLES)[number];
export type AdminClientRole = (typeof ADMIN_CLIENT_ROLES)[number];
export type AdminRoleClaim = AdminInternalRole | AdminClientRole;

const ADMIN_PERMISSION_SET: ReadonlySet<string> = new Set(ADMIN_PERMISSIONS);
const ADMIN_ROLE_SET: ReadonlySet<string> = new Set([
  ...ADMIN_INTERNAL_ROLES,
  ...ADMIN_CLIENT_ROLES,
]);

/** The dump gates administration on the 1C administration right; M-003 grants user:manage to administrator. */
export const ADMIN_REQUIRED_PERMISSION: AdminPermission = "user:manage";
export const ADMIN_REQUIRED_ROLE = "administrator" as const;

/* ------------------------------------------------------------------------------------------------
 * Marker-only logging
 * ---------------------------------------------------------------------------------------------- */

export const ADMIN_LOG_MARKERS = Object.freeze({
  explainAccess: "[AdminOperations][AccessReportService][BLOCK_EXPLAIN_ACCESS]",
  verifyRestore: "[AdminOperations][BackupRestoreService][BLOCK_VERIFY_RESTORE]",
  prepareRestore: "[AdminOperations][BackupRestoreService][BLOCK_PREPARE_RESTORE]",
  createUser: "[AdminOperations][UserAdministrationService][BLOCK_CREATE_USER]",
  updateUser: "[AdminOperations][UserAdministrationService][BLOCK_UPDATE_USER]",
  assignAccess: "[AdminOperations][UserAdministrationService][BLOCK_ASSIGN_ACCESS]",
  mutateRole: "[AdminOperations][AccessAdministrationService][BLOCK_MUTATE_ROLE]",
  mutateGroup: "[AdminOperations][AccessAdministrationService][BLOCK_MUTATE_GROUP]",
  manageJob: "[AdminOperations][JobControlService][BLOCK_MANAGE_JOB]",
  importBatch: "[AdminOperations][BackupRestoreService][BLOCK_IMPORT_BATCH]",
} as const);

export type AdminLogger = DatabaseLogger;

const NOOP_ADMIN_LOGGER: AdminLogger = Object.freeze({
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
});

function logMarker(logger: AdminLogger, marker: string): void {
  try {
    logger.info(marker);
  } catch {
    // Logging must never change administration state or expose an injected error.
  }
}

export interface CapturingAdminLogger {
  readonly logger: AdminLogger;
  readonly entries: readonly string[];
}

/** Deterministic logger for tests and local composition; records fixed markers only. */
export function createCapturingAdminLogger(): CapturingAdminLogger {
  const entries: string[] = [];
  return {
    logger: {
      info: (message: string) => {
        entries.push(message);
      },
      warn: (message: string) => {
        entries.push(message);
      },
      error: (message: string) => {
        entries.push(message);
      },
    },
    entries,
  };
}

/* ------------------------------------------------------------------------------------------------
 * Validation primitives
 * ---------------------------------------------------------------------------------------------- */

const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;
const CORRELATION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const LOGIN_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}._@+-]{0,127}$/u;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/;
const MAX_NAME_LENGTH = 200;
const MAX_REASON_LENGTH = 500;
const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;

function invalid(field: string, requirement: string): never {
  throw new AdminInvalidInputError(field, requirement);
}

function policy(reason: string, field = "authorization"): never {
  throw new AdminPolicyViolationError(reason, field);
}

function requireRecord(
  value: unknown,
  field: string,
): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    invalid(field, "must be an object.");
  }
  return value as Readonly<Record<string, unknown>>;
}

function assertAllowedKeys(
  record: Readonly<Record<string, unknown>>,
  allowed: readonly string[],
  field: string,
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(record)) {
    if (!allowedSet.has(key)) {
      invalid(`${field}.${key}`, "is not an allowed field.");
    }
  }
}

function requireText(
  value: unknown,
  field: string,
  min: number,
  max: number,
): string {
  if (typeof value !== "string") invalid(field, "must be a string.");
  if (value !== value.trim()) invalid(field, "must not have surrounding whitespace.");
  if (value.length < min || value.length > max) {
    invalid(field, `must be between ${min} and ${max} characters.`);
  }
  if (CONTROL_CHARACTER_PATTERN.test(value)) {
    invalid(field, "must not contain control characters.");
  }
  return value;
}

function requireIdentifier(value: unknown, field: string): string {
  if (typeof value !== "string" || !IDENTIFIER_PATTERN.test(value)) {
    invalid(field, "must be a bounded identifier.");
  }
  return value;
}

function requireLogin(value: unknown, field: string): string {
  if (typeof value !== "string" || !LOGIN_PATTERN.test(value)) {
    invalid(field, "must be a bounded login (letters, digits, . _ @ + -).");
  }
  return value;
}

function requireStringArray(
  value: unknown,
  field: string,
  max: number,
): readonly string[] {
  if (!Array.isArray(value)) invalid(field, "must be an array.");
  if (value.length > max) invalid(field, `must contain at most ${max} items.`);
  const result: string[] = [];
  const seen = new Set<string>();
  for (const [index, item] of value.entries()) {
    if (typeof item !== "string") invalid(`${field}[${index}]`, "must be a string.");
    if (item.length === 0 || item.length > 128) {
      invalid(`${field}[${index}]`, "must be between 1 and 128 characters.");
    }
    if (CONTROL_CHARACTER_PATTERN.test(item)) {
      invalid(`${field}[${index}]`, "must not contain control characters.");
    }
    if (seen.has(item)) invalid(field, "must not contain duplicates.");
    seen.add(item);
    result.push(item);
  }
  return Object.freeze(result);
}

function requireVersion(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    invalid(field, "must be a positive integer version.");
  }
  return value;
}

function requireLimit(value: unknown, field: string): number {
  if (value === undefined) return DEFAULT_LIMIT;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    invalid(field, "must be a positive integer.");
  }
  if (value > MAX_LIMIT) invalid(field, `must not exceed ${MAX_LIMIT}.`);
  return value;
}

function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") invalid(field, "must be a boolean.");
  return value;
}

function normalizePermissions(
  value: unknown,
  field: string,
): readonly AdminPermission[] {
  const raw = requireStringArray(value, field, ADMIN_PERMISSIONS.length);
  const result: AdminPermission[] = [];
  for (const [index, permission] of raw.entries()) {
    if (!ADMIN_PERMISSION_SET.has(permission)) {
      throw new AdminPermissionNotCanonicalError(`${field}[${index}]`);
    }
    result.push(permission as AdminPermission);
  }
  return Object.freeze(
    ADMIN_PERMISSIONS.filter((permission) => result.includes(permission)),
  );
}

function readClock(clock: Clock): UtcTimestamp {
  try {
    return toUtcTimestamp(clock.now());
  } catch {
    invalid("clock", "must return a valid UTC instant.");
  }
}

function requireTimestamp(value: unknown, field: string): UtcTimestamp {
  try {
    return toUtcTimestamp(value);
  } catch {
    invalid(field, "must be a canonical UTC timestamp.");
  }
}

/* ------------------------------------------------------------------------------------------------
 * Actor and command context
 * ---------------------------------------------------------------------------------------------- */

export type AdminUserKind = "internal" | "client";

export interface AdminActor {
  readonly id: string;
  readonly kind: AdminUserKind;
  readonly tenantId: string;
  readonly roles: readonly AdminRoleClaim[];
  readonly permissions: readonly AdminPermission[];
}

/**
 * The dump gates job administration on the 1C administration right. M-054 therefore requires an
 * internal administrator carrying canonical user:manage; client actors are denied before any read.
 */
// START_CONTRACT: normalizeAdminActor
// INPUTS: An untrusted actor claim with id, kind, tenant, roles and permissions.
// OUTPUTS: A frozen internal administrator actor with canonical, deduplicated vocabulary.
// ERRORS: ADMINOPERATIONS_INVALID_INPUT for malformed claims; ADMINOPERATIONS_POLICY_VIOLATION for
//         client actors, unknown vocabulary, missing administrator role or missing user:manage.
// END_CONTRACT: normalizeAdminActor
export function normalizeAdminActor(value: unknown): AdminActor {
  const record = requireRecord(value, "actor");
  const id = requireIdentifier(record["id"], "actor.id");
  const kind = record["kind"];
  if (kind !== "internal" && kind !== "client") {
    invalid("actor.kind", "must be 'internal' or 'client'.");
  }
  const tenantId = requireIdentifier(record["tenantId"], "actor.tenantId");
  const roles = requireStringArray(record["roles"], "actor.roles", 16);
  for (const [index, role] of roles.entries()) {
    if (!ADMIN_ROLE_SET.has(role)) {
      policy("non-canonical-role", `actor.roles[${index}]`);
    }
  }
  const permissions = requireStringArray(
    record["permissions"],
    "actor.permissions",
    ADMIN_PERMISSIONS.length,
  );
  for (const [index, permission] of permissions.entries()) {
    if (!ADMIN_PERMISSION_SET.has(permission)) {
      policy("non-canonical-permission", `actor.permissions[${index}]`);
    }
  }
  if (kind === "client") {
    policy("client-administration-denied", "actor.kind");
  }
  if (!roles.includes(ADMIN_REQUIRED_ROLE)) {
    policy("administrator-required", "actor.roles");
  }
  if (!permissions.includes(ADMIN_REQUIRED_PERMISSION)) {
    policy("user-manage-required", "actor.permissions");
  }
  return Object.freeze({
    id,
    kind,
    tenantId,
    roles: Object.freeze(
      roles.filter((role): role is AdminRoleClaim => ADMIN_ROLE_SET.has(role)),
    ),
    permissions: Object.freeze(
      ADMIN_PERMISSIONS.filter((permission) =>
        permissions.includes(permission)),
    ),
  });
}

export interface AdminCommandContext {
  readonly correlationId: string;
  readonly reason: string;
}

export function normalizeAdminContext(value: unknown): AdminCommandContext {
  const record = requireRecord(value, "context");
  assertAllowedKeys(record, ["correlationId", "reason"], "context");
  const correlationId = record["correlationId"];
  if (
    typeof correlationId !== "string" ||
    !CORRELATION_PATTERN.test(correlationId)
  ) {
    invalid("context.correlationId", "must be a bounded correlation identifier.");
  }
  const reason = requireText(
    record["reason"],
    "context.reason",
    3,
    MAX_REASON_LENGTH,
  );
  return Object.freeze({ correlationId, reason });
}

/* ------------------------------------------------------------------------------------------------
 * Administration records and projections
 * ---------------------------------------------------------------------------------------------- */

export interface AdminUserRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly kind: AdminUserKind;
  readonly login: string;
  readonly displayName: string;
  readonly employerId: string;
  readonly roleIds: readonly string[];
  readonly groupIds: readonly string[];
  readonly disabled: boolean;
  /** Opaque vault:// reference only; a password value never enters a record. */
  readonly passwordSecretRef: string | null;
  /** Opaque vault:// reference only; a token value never enters a record. */
  readonly tokenSecretRef: string | null;
  readonly version: number;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface AdminRoleRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly description: string | null;
  readonly permissions: readonly AdminPermission[];
  readonly disabled: boolean;
  readonly version: number;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface AdminAccessGroupRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly description: string | null;
  readonly permissions: readonly AdminPermission[];
  readonly disabled: boolean;
  readonly version: number;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface AdminCredentialReferences {
  readonly password: string | null;
  readonly token: string | null;
}

export interface AdminUserView {
  readonly id: string;
  readonly tenantId: string;
  readonly kind: AdminUserKind;
  readonly login: string;
  readonly displayName: string;
  readonly employerId: string;
  readonly roleIds: readonly string[];
  readonly groupIds: readonly string[];
  readonly disabled: boolean;
  readonly version: number;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
  readonly credentialReferences: AdminCredentialReferences;
  readonly redactedFields: readonly string[];
}

export interface AdminRoleView {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly description: string | null;
  readonly permissions: readonly AdminPermission[];
  readonly disabled: boolean;
  readonly version: number;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface AdminAccessGroupView {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly description: string | null;
  readonly permissions: readonly AdminPermission[];
  readonly disabled: boolean;
  readonly version: number;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

const REDACTED_USER_FIELDS = Object.freeze([
  "password",
  "passwordHash",
  "token",
  "tokenHash",
]);

export function toAdminUserView(record: AdminUserRecord): AdminUserView {
  return Object.freeze({
    id: record.id,
    tenantId: record.tenantId,
    kind: record.kind,
    login: record.login,
    displayName: record.displayName,
    employerId: record.employerId,
    roleIds: Object.freeze([...record.roleIds]),
    groupIds: Object.freeze([...record.groupIds]),
    disabled: record.disabled,
    version: record.version,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    credentialReferences: Object.freeze({
      password: record.passwordSecretRef,
      token: record.tokenSecretRef,
    }),
    redactedFields: REDACTED_USER_FIELDS,
  });
}

export function toAdminRoleView(record: AdminRoleRecord): AdminRoleView {
  return Object.freeze({
    id: record.id,
    tenantId: record.tenantId,
    name: record.name,
    description: record.description,
    permissions: Object.freeze([...record.permissions]),
    disabled: record.disabled,
    version: record.version,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  });
}

export function toAdminAccessGroupView(
  record: AdminAccessGroupRecord,
): AdminAccessGroupView {
  return Object.freeze({
    id: record.id,
    tenantId: record.tenantId,
    name: record.name,
    description: record.description,
    permissions: Object.freeze([...record.permissions]),
    disabled: record.disabled,
    version: record.version,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  });
}

/* ------------------------------------------------------------------------------------------------
 * Audit evidence (append-only)
 * ---------------------------------------------------------------------------------------------- */

export const ADMIN_AUDIT_ACTIONS = Object.freeze([
  "user-created",
  "user-updated",
  "user-deactivated",
  "user-roles-assigned",
  "user-groups-assigned",
  "role-created",
  "role-updated",
  "role-deactivated",
  "access-group-created",
  "access-group-updated",
  "access-group-deactivated",
  "access-report-generated",
  "job-enabled",
  "job-disabled",
  "job-rerun",
  "import-rehearsed",
  "import-committed",
  "import-rolled-back",
  "backup-created",
  "restore-dry-run",
  "restore-rehearsed",
  "restore-applied",
  "restore-verified",
] as const);

export type AdminAuditAction = (typeof ADMIN_AUDIT_ACTIONS)[number];
export type AdminAuditOutcome =
  | "success"
  | "unchanged"
  | "dry-run"
  | "failure";
export type AdminAuditTargetKind =
  | "user"
  | "role"
  | "access-group"
  | "access-report"
  | "job"
  | "job-run"
  | "import-batch"
  | "backup"
  | "restore";

export interface AdminAuditEntry {
  readonly id: string;
  readonly at: UtcTimestamp;
  readonly action: AdminAuditAction;
  readonly outcome: AdminAuditOutcome;
  readonly actorId: string;
  readonly actorKind: AdminUserKind;
  readonly tenantId: string;
  readonly correlationId: string;
  readonly reason: string;
  readonly targetKind: AdminAuditTargetKind;
  readonly targetId: string;
  readonly before: Readonly<Record<string, unknown>> | null;
  readonly after: Readonly<Record<string, unknown>> | null;
  readonly errorCode: AdminOperationsErrorCode | null;
}

/** Append-only evidence boundary. Adapters must never replace or delete an entry. */
export interface AdminAuditSink {
  readonly append: (entry: AdminAuditEntry) => Promise<void> | void;
}

export interface InMemoryAdminAuditSink extends AdminAuditSink {
  readonly entries: () => readonly AdminAuditEntry[];
}

export function createInMemoryAdminAuditSink(): InMemoryAdminAuditSink {
  const entries: AdminAuditEntry[] = [];
  return Object.freeze({
    append: (entry: AdminAuditEntry) => {
      entries.push(Object.freeze({ ...entry }));
    },
    entries: () => Object.freeze([...entries]),
  });
}

export interface AdminEvidenceWriter {
  readonly write: (input: {
    readonly action: AdminAuditAction;
    readonly outcome: AdminAuditOutcome;
    readonly actor: AdminActor;
    readonly context: AdminCommandContext;
    readonly at: UtcTimestamp;
    readonly targetKind: AdminAuditTargetKind;
    readonly targetId: string;
    readonly before: Readonly<Record<string, unknown>> | null;
    readonly after: Readonly<Record<string, unknown>> | null;
    readonly errorCode?: AdminOperationsErrorCode | null;
  }) => Promise<void>;
}

export function createAdminEvidenceWriter(options: {
  readonly audit: AdminAuditSink;
  readonly idGenerator: IdGenerator;
}): AdminEvidenceWriter {
  return Object.freeze({
    write: async (input: Parameters<AdminEvidenceWriter["write"]>[0]) => {
      await options.audit.append({
        id: options.idGenerator(),
        at: input.at,
        action: input.action,
        outcome: input.outcome,
        actorId: input.actor.id,
        actorKind: input.actor.kind,
        tenantId: input.actor.tenantId,
        correlationId: input.context.correlationId,
        reason: input.context.reason,
        targetKind: input.targetKind,
        targetId: input.targetId,
        before: input.before,
        after: input.after,
        errorCode: input.errorCode ?? null,
      });
    },
  });
}

function freezeSnapshot(
  value: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return Object.freeze({ ...value });
}

function userAuditSnapshot(
  record: AdminUserRecord,
): Readonly<Record<string, unknown>> {
  return freezeSnapshot({
    id: record.id,
    tenantId: record.tenantId,
    kind: record.kind,
    login: record.login,
    displayName: record.displayName,
    employerId: record.employerId,
    roleIds: Object.freeze([...record.roleIds]),
    groupIds: Object.freeze([...record.groupIds]),
    disabled: record.disabled,
    passwordReference: record.passwordSecretRef,
    tokenReference: record.tokenSecretRef,
    version: record.version,
    updatedAt: record.updatedAt,
  });
}

function roleAuditSnapshot(
  record: AdminRoleRecord,
): Readonly<Record<string, unknown>> {
  return freezeSnapshot({
    id: record.id,
    tenantId: record.tenantId,
    name: record.name,
    permissions: Object.freeze([...record.permissions]),
    disabled: record.disabled,
    version: record.version,
    updatedAt: record.updatedAt,
  });
}

function groupAuditSnapshot(
  record: AdminAccessGroupRecord,
): Readonly<Record<string, unknown>> {
  return freezeSnapshot({
    id: record.id,
    tenantId: record.tenantId,
    name: record.name,
    permissions: Object.freeze([...record.permissions]),
    disabled: record.disabled,
    version: record.version,
    updatedAt: record.updatedAt,
  });
}

/* ------------------------------------------------------------------------------------------------
 * Repository port and deterministic in-memory adapter
 * ---------------------------------------------------------------------------------------------- */

export interface AdminUserFilter {
  readonly search?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly roleId?: string | undefined;
  readonly groupId?: string | undefined;
  readonly limit?: number | undefined;
}

export interface AdminAccessFilter {
  readonly search?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly limit?: number | undefined;
}

export interface AdminRepository {
  readonly listUsers: (
    tenantId: string,
    filter?: AdminUserFilter,
  ) => Promise<readonly AdminUserRecord[]>;
  readonly findUser: (userId: string) => Promise<AdminUserRecord | null>;
  readonly findUserByLogin: (
    tenantId: string,
    login: string,
  ) => Promise<AdminUserRecord | null>;
  readonly createUser: (record: AdminUserRecord) => Promise<AdminUserRecord>;
  readonly saveUser: (
    record: AdminUserRecord,
    expectedVersion: number,
  ) => Promise<AdminUserRecord>;

  readonly listRoles: (
    tenantId: string,
    filter?: AdminAccessFilter,
  ) => Promise<readonly AdminRoleRecord[]>;
  readonly findRole: (roleId: string) => Promise<AdminRoleRecord | null>;
  readonly findRoleByName: (
    tenantId: string,
    name: string,
  ) => Promise<AdminRoleRecord | null>;
  readonly createRole: (record: AdminRoleRecord) => Promise<AdminRoleRecord>;
  readonly saveRole: (
    record: AdminRoleRecord,
    expectedVersion: number,
  ) => Promise<AdminRoleRecord>;

  readonly listAccessGroups: (
    tenantId: string,
    filter?: AdminAccessFilter,
  ) => Promise<readonly AdminAccessGroupRecord[]>;
  readonly findAccessGroup: (
    groupId: string,
  ) => Promise<AdminAccessGroupRecord | null>;
  readonly findAccessGroupByName: (
    tenantId: string,
    name: string,
  ) => Promise<AdminAccessGroupRecord | null>;
  readonly createAccessGroup: (
    record: AdminAccessGroupRecord,
  ) => Promise<AdminAccessGroupRecord>;
  readonly saveAccessGroup: (
    record: AdminAccessGroupRecord,
    expectedVersion: number,
  ) => Promise<AdminAccessGroupRecord>;
}

const ADMIN_EPOCH = toUtcTimestamp("1970-01-01T00:00:00.000Z");

function freezeUser(record: AdminUserRecord): AdminUserRecord {
  return Object.freeze({
    ...record,
    roleIds: Object.freeze([...record.roleIds]),
    groupIds: Object.freeze([...record.groupIds]),
  });
}

function freezeRole(record: AdminRoleRecord): AdminRoleRecord {
  return Object.freeze({
    ...record,
    permissions: Object.freeze([...record.permissions]),
  });
}

function freezeGroup(
  record: AdminAccessGroupRecord,
): AdminAccessGroupRecord {
  return Object.freeze({
    ...record,
    permissions: Object.freeze([...record.permissions]),
  });
}

function matchesSearch(
  search: string | undefined,
  ...values: readonly string[]
): boolean {
  if (search === undefined) return true;
  const normalized = search.toLocaleLowerCase();
  return values.some((value) => value.toLocaleLowerCase().includes(normalized));
}

export interface AdminUserSeed {
  readonly id: string;
  readonly tenantId: string;
  readonly kind: AdminUserKind;
  readonly login: string;
  readonly displayName: string;
  readonly employerId: string;
  readonly roleIds?: readonly string[] | undefined;
  readonly groupIds?: readonly string[] | undefined;
  readonly disabled?: boolean | undefined;
  readonly passwordSecretRef?: string | null | undefined;
  readonly tokenSecretRef?: string | null | undefined;
  readonly version?: number | undefined;
  readonly createdAt?: UtcTimestamp | undefined;
  readonly updatedAt?: UtcTimestamp | undefined;
}

export interface AdminRoleSeed {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly permissions: readonly AdminPermission[];
  readonly disabled?: boolean | undefined;
  readonly version?: number | undefined;
  readonly createdAt?: UtcTimestamp | undefined;
  readonly updatedAt?: UtcTimestamp | undefined;
}

export interface AdminAccessGroupSeed {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly permissions: readonly AdminPermission[];
  readonly disabled?: boolean | undefined;
  readonly version?: number | undefined;
  readonly createdAt?: UtcTimestamp | undefined;
  readonly updatedAt?: UtcTimestamp | undefined;
}

export interface InMemoryAdminRepositoryOptions {
  readonly users?: readonly AdminUserSeed[] | undefined;
  readonly roles?: readonly AdminRoleSeed[] | undefined;
  readonly accessGroups?: readonly AdminAccessGroupSeed[] | undefined;
}

function seedSecretReference(
  value: string | null | undefined,
  field: string,
): string | null {
  if (value === undefined || value === null) return null;
  try {
    return parseSecretReference(value, field);
  } catch {
    throw new AdminSecretReferenceError(field, "invalid");
  }
}

function seedPermissions(
  permissions: readonly AdminPermission[],
  field: string,
): readonly AdminPermission[] {
  for (const [index, permission] of permissions.entries()) {
    if (!ADMIN_PERMISSION_SET.has(permission)) {
      throw new AdminPermissionNotCanonicalError(`${field}[${index}]`);
    }
  }
  return Object.freeze([...permissions]);
}

function seedUser(seed: AdminUserSeed): AdminUserRecord {
  return freezeUser({
    id: seed.id,
    tenantId: seed.tenantId,
    kind: seed.kind,
    login: seed.login,
    displayName: seed.displayName,
    employerId: seed.employerId,
    roleIds: Object.freeze([...(seed.roleIds ?? [])]),
    groupIds: Object.freeze([...(seed.groupIds ?? [])]),
    disabled: seed.disabled ?? false,
    passwordSecretRef: seedSecretReference(
      seed.passwordSecretRef,
      "user.passwordSecretRef",
    ),
    tokenSecretRef: seedSecretReference(
      seed.tokenSecretRef,
      "user.tokenSecretRef",
    ),
    version: seed.version ?? 1,
    createdAt: seed.createdAt ?? ADMIN_EPOCH,
    updatedAt: seed.updatedAt ?? ADMIN_EPOCH,
  });
}

function seedRole(seed: AdminRoleSeed): AdminRoleRecord {
  return freezeRole({
    id: seed.id,
    tenantId: seed.tenantId,
    name: seed.name,
    description: seed.description ?? null,
    permissions: seedPermissions(seed.permissions, "role.permissions"),
    disabled: seed.disabled ?? false,
    version: seed.version ?? 1,
    createdAt: seed.createdAt ?? ADMIN_EPOCH,
    updatedAt: seed.updatedAt ?? ADMIN_EPOCH,
  });
}

function seedGroup(seed: AdminAccessGroupSeed): AdminAccessGroupRecord {
  return freezeGroup({
    id: seed.id,
    tenantId: seed.tenantId,
    name: seed.name,
    description: seed.description ?? null,
    permissions: seedPermissions(seed.permissions, "accessGroup.permissions"),
    disabled: seed.disabled ?? false,
    version: seed.version ?? 1,
    createdAt: seed.createdAt ?? ADMIN_EPOCH,
    updatedAt: seed.updatedAt ?? ADMIN_EPOCH,
  });
}

export function createInMemoryAdminRepository(
  options: InMemoryAdminRepositoryOptions = {},
): AdminRepository {
  const users = new Map<string, AdminUserRecord>();
  const roles = new Map<string, AdminRoleRecord>();
  const groups = new Map<string, AdminAccessGroupRecord>();
  const loginKeys = new Set<string>();
  const roleNameKeys = new Set<string>();
  const groupNameKeys = new Set<string>();

  const loginKey = (tenantId: string, login: string): string =>
    `${tenantId}\u0000${login.toLocaleLowerCase()}`;
  const nameKey = (tenantId: string, name: string): string =>
    `${tenantId}\u0000${name.toLocaleLowerCase()}`;

  for (const seed of options.users ?? []) {
    if (users.has(seed.id)) {
      throw new AdminDuplicateError("users", "contains a duplicate user id.");
    }
    const record = seedUser(seed);
    const key = loginKey(record.tenantId, record.login);
    if (loginKeys.has(key)) {
      throw new AdminDuplicateError(
        "users",
        "contains a duplicate login within one tenant.",
      );
    }
    users.set(record.id, record);
    loginKeys.add(key);
  }
  for (const seed of options.roles ?? []) {
    if (roles.has(seed.id)) {
      throw new AdminDuplicateError("roles", "contains a duplicate role id.");
    }
    const record = seedRole(seed);
    const key = nameKey(record.tenantId, record.name);
    if (roleNameKeys.has(key)) {
      throw new AdminDuplicateError(
        "roles",
        "contains a duplicate role name within one tenant.",
      );
    }
    roles.set(record.id, record);
    roleNameKeys.add(key);
  }
  for (const seed of options.accessGroups ?? []) {
    if (groups.has(seed.id)) {
      throw new AdminDuplicateError(
        "accessGroups",
        "contains a duplicate access-group id.",
      );
    }
    const record = seedGroup(seed);
    const key = nameKey(record.tenantId, record.name);
    if (groupNameKeys.has(key)) {
      throw new AdminDuplicateError(
        "accessGroups",
        "contains a duplicate access-group name within one tenant.",
      );
    }
    groups.set(record.id, record);
    groupNameKeys.add(key);
  }

  const repository: AdminRepository = Object.freeze({
    listUsers: async (tenantId: string, filter: AdminUserFilter = {}) => {
      const matched = [...users.values()]
        .filter((user) => user.tenantId === tenantId)
        .filter((user) =>
          filter.disabled === undefined || user.disabled === filter.disabled)
        .filter((user) =>
          filter.roleId === undefined || user.roleIds.includes(filter.roleId))
        .filter((user) =>
          filter.groupId === undefined || user.groupIds.includes(filter.groupId))
        .filter((user) =>
          matchesSearch(filter.search, user.login, user.displayName))
        .sort((left, right) => left.login.localeCompare(right.login));
      const limit = filter.limit ?? DEFAULT_LIMIT;
      return Object.freeze(matched.slice(0, limit).map((user) => freezeUser(user)));
    },

    findUser: async (userId: string) => {
      if (typeof userId !== "string" || userId.length === 0) return null;
      const record = users.get(userId);
      return record === undefined ? null : freezeUser(record);
    },

    findUserByLogin: async (tenantId: string, login: string) => {
      for (const user of users.values()) {
        if (
          user.tenantId === tenantId &&
          user.login.toLocaleLowerCase() === login.toLocaleLowerCase()
        ) {
          return freezeUser(user);
        }
      }
      return null;
    },

    createUser: async (record: AdminUserRecord) => {
      if (users.has(record.id)) {
        throw new AdminDuplicateError("user.id", "already exists.");
      }
      const key = loginKey(record.tenantId, record.login);
      if (loginKeys.has(key)) {
        throw new AdminDuplicateError(
          "user.login",
          "already exists within this tenant.",
        );
      }
      const stored = freezeUser(record);
      users.set(stored.id, stored);
      loginKeys.add(key);
      return stored;
    },

    saveUser: async (record: AdminUserRecord, expectedVersion: number) => {
      const current = users.get(record.id);
      if (current === undefined) {
        throw new AdminNotFoundError("user.id");
      }
      if (current.version !== expectedVersion) {
        throw new AdminVersionConflictError("user.version");
      }
      const nextKey = loginKey(record.tenantId, record.login);
      const previousKey = loginKey(current.tenantId, current.login);
      if (nextKey !== previousKey && loginKeys.has(nextKey)) {
        throw new AdminDuplicateError(
          "user.login",
          "already exists within this tenant.",
        );
      }
      const stored = freezeUser(record);
      users.set(stored.id, stored);
      if (nextKey !== previousKey) {
        loginKeys.delete(previousKey);
        loginKeys.add(nextKey);
      }
      return stored;
    },

    listRoles: async (tenantId: string, filter: AdminAccessFilter = {}) => {
      const matched = [...roles.values()]
        .filter((role) => role.tenantId === tenantId)
        .filter((role) =>
          filter.disabled === undefined || role.disabled === filter.disabled)
        .filter((role) => matchesSearch(filter.search, role.name))
        .sort((left, right) => left.name.localeCompare(right.name));
      const limit = filter.limit ?? DEFAULT_LIMIT;
      return Object.freeze(matched.slice(0, limit).map((role) => freezeRole(role)));
    },

    findRole: async (roleId: string) => {
      if (typeof roleId !== "string" || roleId.length === 0) return null;
      const record = roles.get(roleId);
      return record === undefined ? null : freezeRole(record);
    },

    findRoleByName: async (tenantId: string, name: string) => {
      for (const role of roles.values()) {
        if (
          role.tenantId === tenantId &&
          role.name.toLocaleLowerCase() === name.toLocaleLowerCase()
        ) {
          return freezeRole(role);
        }
      }
      return null;
    },

    createRole: async (record: AdminRoleRecord) => {
      if (roles.has(record.id)) {
        throw new AdminDuplicateError("role.id", "already exists.");
      }
      const key = nameKey(record.tenantId, record.name);
      if (roleNameKeys.has(key)) {
        throw new AdminDuplicateError(
          "role.name",
          "already exists within this tenant.",
        );
      }
      const stored = freezeRole(record);
      roles.set(stored.id, stored);
      roleNameKeys.add(key);
      return stored;
    },

    saveRole: async (record: AdminRoleRecord, expectedVersion: number) => {
      const current = roles.get(record.id);
      if (current === undefined) {
        throw new AdminNotFoundError("role.id");
      }
      if (current.version !== expectedVersion) {
        throw new AdminVersionConflictError("role.version");
      }
      const nextKey = nameKey(record.tenantId, record.name);
      const previousKey = nameKey(current.tenantId, current.name);
      if (nextKey !== previousKey && roleNameKeys.has(nextKey)) {
        throw new AdminDuplicateError(
          "role.name",
          "already exists within this tenant.",
        );
      }
      const stored = freezeRole(record);
      roles.set(stored.id, stored);
      if (nextKey !== previousKey) {
        roleNameKeys.delete(previousKey);
        roleNameKeys.add(nextKey);
      }
      return stored;
    },

    listAccessGroups: async (
      tenantId: string,
      filter: AdminAccessFilter = {},
    ) => {
      const matched = [...groups.values()]
        .filter((group) => group.tenantId === tenantId)
        .filter((group) =>
          filter.disabled === undefined || group.disabled === filter.disabled)
        .filter((group) => matchesSearch(filter.search, group.name))
        .sort((left, right) => left.name.localeCompare(right.name));
      const limit = filter.limit ?? DEFAULT_LIMIT;
      return Object.freeze(
        matched.slice(0, limit).map((group) => freezeGroup(group)),
      );
    },

    findAccessGroup: async (groupId: string) => {
      if (typeof groupId !== "string" || groupId.length === 0) return null;
      const record = groups.get(groupId);
      return record === undefined ? null : freezeGroup(record);
    },

    findAccessGroupByName: async (tenantId: string, name: string) => {
      for (const group of groups.values()) {
        if (
          group.tenantId === tenantId &&
          group.name.toLocaleLowerCase() === name.toLocaleLowerCase()
        ) {
          return freezeGroup(group);
        }
      }
      return null;
    },

    createAccessGroup: async (record: AdminAccessGroupRecord) => {
      if (groups.has(record.id)) {
        throw new AdminDuplicateError("accessGroup.id", "already exists.");
      }
      const key = nameKey(record.tenantId, record.name);
      if (groupNameKeys.has(key)) {
        throw new AdminDuplicateError(
          "accessGroup.name",
          "already exists within this tenant.",
        );
      }
      const stored = freezeGroup(record);
      groups.set(stored.id, stored);
      groupNameKeys.add(key);
      return stored;
    },

    saveAccessGroup: async (
      record: AdminAccessGroupRecord,
      expectedVersion: number,
    ) => {
      const current = groups.get(record.id);
      if (current === undefined) {
        throw new AdminNotFoundError("accessGroup.id");
      }
      if (current.version !== expectedVersion) {
        throw new AdminVersionConflictError("accessGroup.version");
      }
      const nextKey = nameKey(record.tenantId, record.name);
      const previousKey = nameKey(current.tenantId, current.name);
      if (nextKey !== previousKey && groupNameKeys.has(nextKey)) {
        throw new AdminDuplicateError(
          "accessGroup.name",
          "already exists within this tenant.",
        );
      }
      const stored = freezeGroup(record);
      groups.set(stored.id, stored);
      if (nextKey !== previousKey) {
        groupNameKeys.delete(previousKey);
        groupNameKeys.add(nextKey);
      }
      return stored;
    },
  });
  return repository;
}

/* ------------------------------------------------------------------------------------------------
 * Effective permissions and row-scope claims
 * ---------------------------------------------------------------------------------------------- */

export const ADMIN_SUBJECT_KINDS = Object.freeze([
  "task",
  "project",
  "user",
  "payroll",
  "rate",
] as const);

export type AdminSubjectKind = (typeof ADMIN_SUBJECT_KINDS)[number];

export const ADMIN_ROW_SCOPES = Object.freeze([
  "tenant",
  "project",
  "owner",
  "responsible",
  "executor",
  "initiator",
  "curator",
  "none",
] as const);

export type AdminRowScope = (typeof ADMIN_ROW_SCOPES)[number];

export interface AdminRowScopeClaim {
  readonly permission: AdminPermission;
  readonly allowed: boolean;
  readonly scope: AdminRowScope;
}

export interface AdminAccessSubject {
  readonly kind: AdminSubjectKind;
  readonly id: string;
  readonly tenantId: string;
  readonly projectId?: string | null | undefined;
  readonly ownerEmployeeId?: string | null | undefined;
  readonly responsibleId?: string | null | undefined;
  readonly executorIds?: readonly string[] | undefined;
  readonly initiatorId?: string | null | undefined;
  readonly curatorIds?: readonly string[] | undefined;
}

export interface NormalizedAdminAccessSubject {
  readonly kind: AdminSubjectKind;
  readonly id: string;
  readonly tenantId: string;
  readonly projectId: string | null;
  readonly ownerEmployeeId: string | null;
  readonly responsibleId: string | null;
  readonly executorIds: readonly string[];
  readonly initiatorId: string | null;
  readonly curatorIds: readonly string[];
}

export interface RowScopeResolutionInput {
  readonly tenantId: string;
  readonly user: AdminUserRecord;
  readonly subject: NormalizedAdminAccessSubject | null;
}

/** Row-scope boundary. Implementations decide record scope; they never grant a permission the user lacks. */
export interface EffectivePermissionResolverPort {
  readonly resolveRowScopes: (
    input: RowScopeResolutionInput,
  ) => Promise<readonly AdminRowScopeClaim[]>;
}

export type InMemoryRowScopeSource =
  | readonly AdminRowScopeClaim[]
  | ((
    input: RowScopeResolutionInput,
  ) => Promise<readonly AdminRowScopeClaim[]> | readonly AdminRowScopeClaim[]);

export function createInMemoryEffectivePermissionResolver(
  source: InMemoryRowScopeSource = [],
): EffectivePermissionResolverPort {
  return Object.freeze({
    resolveRowScopes: async (input: RowScopeResolutionInput) => {
      if (typeof source === "function") {
        const claims = await source(input);
        return Object.freeze(claims.map((claim) => Object.freeze({ ...claim })));
      }
      if (input.subject === null) return Object.freeze([]);
      return Object.freeze(source.map((claim) => Object.freeze({ ...claim })));
    },
  });
}

export interface AdminPermissionSource {
  readonly kind: "role" | "access-group";
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
}

export interface AdminPermissionExplanation {
  readonly permission: AdminPermission;
  readonly granted: boolean;
  readonly sources: readonly AdminPermissionSource[];
  readonly rowScope: AdminRowScopeClaim | null;
  readonly explanation: readonly string[];
}

export interface AdminAccessReport {
  readonly userId: string;
  readonly tenantId: string;
  readonly userLogin: string;
  readonly userDisabled: boolean;
  readonly subject: {
    readonly kind: AdminSubjectKind;
    readonly id: string;
  } | null;
  readonly effectivePermissions: readonly AdminPermission[];
  readonly deniedPermissions: readonly AdminPermission[];
  readonly explanations: readonly AdminPermissionExplanation[];
  readonly chain: readonly string[];
  readonly generatedAt: UtcTimestamp;
  readonly correlationId: string;
}

/* ------------------------------------------------------------------------------------------------
 * Job administration boundary
 * ---------------------------------------------------------------------------------------------- */

export const ADMIN_JOB_RUN_STATES = Object.freeze([
  "pending",
  "running",
  "succeeded",
  "failed",
  "retrying",
  "dead-letter",
  "cancelled",
] as const);

export type AdminJobRunState = (typeof ADMIN_JOB_RUN_STATES)[number];
export type AdminJobRunTrigger = "scheduled" | "manual";

const ADMIN_JOB_RUN_STATE_SET: ReadonlySet<string> = new Set(
  ADMIN_JOB_RUN_STATES,
);

export interface AdminJobRunView {
  readonly runId: string;
  readonly jobId: string;
  readonly state: AdminJobRunState;
  readonly trigger: AdminJobRunTrigger;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly scheduledInstant: UtcTimestamp | null;
  readonly startedAt: UtcTimestamp | null;
  readonly finishedAt: UtcTimestamp | null;
  readonly errorCode: string | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface AdminJobScheduleView {
  readonly jobId: string;
  readonly displayName: string;
  readonly enabled: boolean;
  readonly dumpEnabled: boolean;
  readonly cadenceLabel: string;
  readonly nextRuns: readonly UtcTimestamp[];
}

export interface AdminJobInspectionJob extends AdminJobScheduleView {
  readonly counts: Readonly<Record<AdminJobRunState, number>>;
  readonly lastRun: AdminJobRunView | null;
}

export interface AdminJobInspectionView {
  readonly at: UtcTimestamp;
  readonly lastTickAt: UtcTimestamp | null;
  readonly totals: Readonly<Record<AdminJobRunState, number>>;
  readonly jobs: readonly AdminJobInspectionJob[];
}

export interface AdminJobFilter {
  readonly jobId?: string | undefined;
  readonly state?: AdminJobRunState | undefined;
  readonly limit?: number | undefined;
}

export interface AdminJobTriggerInput {
  readonly jobId: string;
  readonly idempotencyKey: string;
  readonly scheduledInstant?: UtcTimestamp | null | undefined;
}

export interface AdminJobTriggerResult {
  readonly run: AdminJobRunView;
  readonly created: boolean;
}

export interface AdminJobRerunResult {
  readonly rerunOf: string;
  readonly run: AdminJobRunView;
  readonly created: boolean;
  readonly idempotencyKey: string;
}

/**
 * Safe job-administration boundary. Implementations must return only the declared safe fields:
 * handler ids, method names, source paths, leases, worker identities and history never cross it.
 * Adapters may throw AdminOperationsError for unknown jobs/runs; other failures are wrapped.
 */
export interface JobAdministrationPort {
  readonly inspect: (actor: AdminActor) => Promise<AdminJobInspectionView>;
  readonly listRuns: (
    actor: AdminActor,
    filter?: AdminJobFilter,
  ) => Promise<readonly AdminJobRunView[]>;
  readonly getRun: (
    actor: AdminActor,
    runId: string,
  ) => Promise<AdminJobRunView | null>;
  readonly triggerManual: (
    actor: AdminActor,
    input: AdminJobTriggerInput,
  ) => Promise<AdminJobTriggerResult>;
  readonly setEnabled: (
    actor: AdminActor,
    jobId: string,
    enabled: boolean,
  ) => Promise<AdminJobScheduleView>;
}

function emptyJobRunCounts(): Record<AdminJobRunState, number> {
  return {
    pending: 0,
    running: 0,
    succeeded: 0,
    failed: 0,
    retrying: 0,
    "dead-letter": 0,
    cancelled: 0,
  };
}

function readTimestampOrNull(
  value: unknown,
  field: string,
): UtcTimestamp | null {
  if (value === null || value === undefined) return null;
  try {
    return toUtcTimestamp(value);
  } catch {
    invalid(field, "must be a canonical UTC timestamp.");
  }
}

function sanitizeJobRun(value: unknown): AdminJobRunView {
  const record = requireRecord(value, "jobRun");
  const runId = requireIdentifier(record["runId"], "jobRun.runId");
  const jobId = requireIdentifier(record["jobId"], "jobRun.jobId");
  const state = record["state"];
  if (typeof state !== "string" || !ADMIN_JOB_RUN_STATE_SET.has(state)) {
    invalid("jobRun.state", "must be a declared job-run state.");
  }
  const trigger = record["trigger"];
  if (trigger !== "scheduled" && trigger !== "manual") {
    invalid("jobRun.trigger", "must be 'scheduled' or 'manual'.");
  }
  const attempt = record["attempt"];
  if (typeof attempt !== "number" || !Number.isInteger(attempt) || attempt < 0) {
    invalid("jobRun.attempt", "must be a non-negative integer.");
  }
  const maxAttempts = record["maxAttempts"];
  if (
    typeof maxAttempts !== "number" ||
    !Number.isInteger(maxAttempts) ||
    maxAttempts < 1
  ) {
    invalid("jobRun.maxAttempts", "must be a positive integer.");
  }
  const errorCode = record["errorCode"];
  if (
    errorCode !== null &&
    (typeof errorCode !== "string" || errorCode.length > 64)
  ) {
    invalid("jobRun.errorCode", "must be null or a bounded code.");
  }
  return Object.freeze({
    runId,
    jobId,
    state: state as AdminJobRunState,
    trigger,
    attempt,
    maxAttempts,
    scheduledInstant: readTimestampOrNull(
      record["scheduledInstant"],
      "jobRun.scheduledInstant",
    ),
    startedAt: readTimestampOrNull(record["startedAt"], "jobRun.startedAt"),
    finishedAt: readTimestampOrNull(record["finishedAt"], "jobRun.finishedAt"),
    errorCode: errorCode as string | null,
    createdAt: requireTimestamp(record["createdAt"], "jobRun.createdAt"),
    updatedAt: requireTimestamp(record["updatedAt"], "jobRun.updatedAt"),
  });
}

function sanitizeJobRunCounts(
  value: unknown,
  field: string,
): Readonly<Record<AdminJobRunState, number>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    invalid(field, "must be an object.");
  }
  const record = value as Readonly<Record<string, unknown>>;
  const counts = emptyJobRunCounts();
  for (const state of ADMIN_JOB_RUN_STATES) {
    const count = record[state];
    if (count === undefined) {
      counts[state] = 0;
      continue;
    }
    if (typeof count !== "number" || !Number.isInteger(count) || count < 0) {
      invalid(`${field}.${state}`, "must be a non-negative integer.");
    }
    counts[state] = count;
  }
  return Object.freeze(counts);
}

function sanitizeJobSchedule(value: unknown): AdminJobScheduleView {
  const record = requireRecord(value, "job");
  const jobId = requireIdentifier(record["jobId"], "job.jobId");
  const displayName = requireText(
    record["displayName"],
    "job.displayName",
    1,
    MAX_NAME_LENGTH,
  );
  const enabled = record["enabled"];
  const dumpEnabled = record["dumpEnabled"];
  if (typeof enabled !== "boolean" || typeof dumpEnabled !== "boolean") {
    invalid("job.enabled", "must be boolean values.");
  }
  const cadenceLabel = requireText(
    record["cadenceLabel"],
    "job.cadenceLabel",
    1,
    120,
  );
  if (!Array.isArray(record["nextRuns"])) {
    invalid("job.nextRuns", "must be an array.");
  }
  const nextRuns = record["nextRuns"].map((instant, index) =>
    requireTimestamp(instant, `job.nextRuns[${index}]`));
  return Object.freeze({
    jobId,
    displayName,
    enabled,
    dumpEnabled,
    cadenceLabel,
    nextRuns: Object.freeze(nextRuns),
  });
}

function sanitizeJobInspectionJob(value: unknown): AdminJobInspectionJob {
  const record = requireRecord(value, "inspectionJob");
  const schedule = sanitizeJobSchedule(record);
  const lastRun =
    record["lastRun"] === null || record["lastRun"] === undefined
      ? null
      : sanitizeJobRun(record["lastRun"]);
  return Object.freeze({
    ...schedule,
    counts: sanitizeJobRunCounts(record["counts"], "inspectionJob.counts"),
    lastRun,
  });
}

function sanitizeJobInspection(value: unknown): AdminJobInspectionView {
  const record = requireRecord(value, "inspection");
  const jobs = record["jobs"];
  if (!Array.isArray(jobs)) invalid("inspection.jobs", "must be an array.");
  return Object.freeze({
    at: requireTimestamp(record["at"], "inspection.at"),
    lastTickAt: readTimestampOrNull(record["lastTickAt"], "inspection.lastTickAt"),
    totals: sanitizeJobRunCounts(record["totals"], "inspection.totals"),
    jobs: Object.freeze(jobs.map((job) => sanitizeJobInspectionJob(job))),
  });
}

export interface AdminJobInspectionSeed {
  readonly jobId: string;
  readonly displayName: string;
  readonly enabled?: boolean | undefined;
  readonly dumpEnabled?: boolean | undefined;
  readonly cadenceLabel?: string | undefined;
  readonly nextRuns?: readonly UtcTimestamp[] | undefined;
}

export interface InMemoryJobAdministrationOptions {
  readonly clock?: Clock | undefined;
  readonly idGenerator: IdGenerator;
  readonly jobs?: readonly AdminJobInspectionSeed[] | undefined;
  readonly runs?: readonly AdminJobRunView[] | undefined;
}

export interface InMemoryJobAdministrationPort extends JobAdministrationPort {
  readonly runs: () => readonly AdminJobRunView[];
}

export function createInMemoryJobAdministrationPort(
  options: InMemoryJobAdministrationOptions,
): InMemoryJobAdministrationPort {
  const clock = options.clock ?? SYSTEM_CLOCK;
  const jobs = new Map<string, AdminJobScheduleView>();
  for (const seed of options.jobs ?? []) {
    const view = sanitizeJobSchedule({
      jobId: seed.jobId,
      displayName: seed.displayName,
      enabled: seed.enabled ?? false,
      dumpEnabled: seed.dumpEnabled ?? true,
      cadenceLabel: seed.cadenceLabel ?? "daily 00:00",
      nextRuns: seed.nextRuns ?? [],
    });
    jobs.set(view.jobId, view);
  }
  const runs: AdminJobRunView[] = (options.runs ?? []).map((run) =>
    sanitizeJobRun(run));
  const runsByKey = new Map<string, AdminJobRunView>();
  for (const run of runs) {
    runsByKey.set(`${run.jobId}\u0000${run.runId}`, run);
  }

  const inspectionOf = (): AdminJobInspectionView => {
    const at = readClock(clock);
    const totals = emptyJobRunCounts();
    const countsByJob = new Map<string, Record<AdminJobRunState, number>>();
    const lastRunByJob = new Map<string, AdminJobRunView>();
    for (const run of runs) {
      totals[run.state] += 1;
      const counts = countsByJob.get(run.jobId) ?? emptyJobRunCounts();
      counts[run.state] += 1;
      countsByJob.set(run.jobId, counts);
      if (!lastRunByJob.has(run.jobId)) lastRunByJob.set(run.jobId, run);
    }
    return Object.freeze({
      at,
      lastTickAt: null,
      totals: Object.freeze({ ...totals }),
      jobs: Object.freeze(
        [...jobs.values()].map((job) =>
          Object.freeze({
            ...job,
            counts: Object.freeze({
              ...(countsByJob.get(job.jobId) ?? emptyJobRunCounts()),
            }),
            lastRun: lastRunByJob.get(job.jobId) ?? null,
          })),
      ),
    });
  };

  return Object.freeze({
    inspect: async () => sanitizeJobInspection(inspectionOf()),
    listRuns: async (
      _actor: AdminActor,
      filter: AdminJobFilter = {},
    ) => {
      const limit = filter.limit ?? DEFAULT_LIMIT;
      return Object.freeze(
        runs
          .filter((run) =>
            filter.jobId === undefined || run.jobId === filter.jobId)
          .filter((run) =>
            filter.state === undefined || run.state === filter.state)
          .sort((left, right) =>
            right.createdAt.localeCompare(left.createdAt))
          .slice(0, limit)
          .map((run) => sanitizeJobRun(run)),
      );
    },
    getRun: async (_actor: AdminActor, runId: string) => {
      const match = runs.find((run) => run.runId === runId);
      return match === undefined ? null : sanitizeJobRun(match);
    },
    triggerManual: async (
      _actor: AdminActor,
      input: AdminJobTriggerInput,
    ) => {
      const job = jobs.get(input.jobId);
      if (job === undefined) throw new AdminJobNotFoundError();
      const existing = runsByKey.get(
        `${input.jobId}\u0000${input.idempotencyKey}`,
      );
      if (existing !== undefined) {
        return Object.freeze({
          run: sanitizeJobRun(existing),
          created: false,
        });
      }
      const at = readClock(clock);
      const run = sanitizeJobRun({
        runId: options.idGenerator(),
        jobId: input.jobId,
        state: "pending",
        trigger: "manual",
        attempt: 1,
        maxAttempts: 4,
        scheduledInstant: input.scheduledInstant ?? null,
        startedAt: null,
        finishedAt: null,
        errorCode: null,
        createdAt: at,
        updatedAt: at,
      });
      runs.push(run);
      runsByKey.set(`${input.jobId}\u0000${input.idempotencyKey}`, run);
      return Object.freeze({ run, created: true });
    },
    setEnabled: async (
      _actor: AdminActor,
      jobId: string,
      enabled: boolean,
    ) => {
      const current = jobs.get(jobId);
      if (current === undefined) throw new AdminJobNotFoundError();
      const next = sanitizeJobSchedule({ ...current, enabled });
      jobs.set(jobId, next);
      return next;
    },
    runs: () => Object.freeze([...runs]),
  });
}

/** Maps the public M-055 scheduler surface to the safe administration boundary. */
export function createJobAdministrationAdapter(
  scheduler: JobScheduler,
): JobAdministrationPort {
  if (scheduler === null || typeof scheduler !== "object") {
    invalid("scheduler", "must be a composed M-055 scheduler.");
  }
  const jobActorOf = (actor: AdminActor) => ({
    id: actor.id,
    roles: [...actor.roles],
    permissions: [...actor.permissions],
  });
  const wrap = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof AdminOperationsError) throw error;
      throw new AdminPolicyViolationError(
        "job-administration-rejected",
        "jobPort",
      );
    }
  };
  const scheduleOf = (view: {
    readonly jobId: string;
    readonly displayName: string;
    readonly enabled: boolean;
    readonly dumpEnabled: boolean;
    readonly cadenceLabel: string;
    readonly nextRuns: readonly UtcTimestamp[];
  }): AdminJobScheduleView => sanitizeJobSchedule(view);
  return Object.freeze({
    inspect: async (actor: AdminActor) =>
      wrap(async () => {
        const definitions = scheduler.listDefinitions();
        const displayNames = new Map(
          definitions.map((definition) => [
            definition.jobId,
            definition.displayName,
          ]),
        );
        const inspection = await scheduler.inspect(jobActorOf(actor));
        return sanitizeJobInspection({
          at: inspection.at,
          lastTickAt: inspection.lastTickAt,
          totals: inspection.totals,
          jobs: inspection.jobs.map((job) => ({
            jobId: job.jobId,
            displayName: displayNames.get(job.jobId) ?? job.jobId,
            enabled: job.enabled,
            dumpEnabled: job.dumpEnabled,
            cadenceLabel: job.cadenceLabel,
            nextRuns: job.nextRuns,
            counts: job.counts,
            lastRun:
              job.lastRun === null
                ? null
                : {
                  runId: job.lastRun.id,
                  jobId: job.lastRun.jobId,
                  state: job.lastRun.state,
                  trigger: job.lastRun.trigger,
                  attempt: job.lastRun.attempt,
                  maxAttempts: job.lastRun.maxAttempts,
                  scheduledInstant: job.lastRun.scheduledInstant,
                  startedAt: job.lastRun.startedAt,
                  finishedAt: job.lastRun.finishedAt,
                  errorCode: job.lastRun.errorCode,
                  createdAt: job.lastRun.createdAt,
                  updatedAt: job.lastRun.updatedAt,
                },
          })),
        });
      }),
    listRuns: async (actor: AdminActor, filter: AdminJobFilter = {}) =>
      wrap(async () => {
        const normalized = {
          ...(filter.jobId === undefined ? {} : { jobId: filter.jobId }),
          ...(filter.state === undefined ? {} : { state: filter.state }),
          ...(filter.limit === undefined ? {} : { limit: filter.limit }),
        };
        const runs = await scheduler.listRuns(jobActorOf(actor), normalized);
        return Object.freeze(
          runs.map((run) =>
            sanitizeJobRun({
              runId: run.id,
              jobId: run.jobId,
              state: run.state,
              trigger: run.trigger,
              attempt: run.attempt,
              maxAttempts: run.maxAttempts,
              scheduledInstant: run.scheduledInstant,
              startedAt: run.startedAt,
              finishedAt: run.finishedAt,
              errorCode: run.errorCode,
              createdAt: run.createdAt,
              updatedAt: run.updatedAt,
            })),
        );
      }),
    getRun: async (actor: AdminActor, runId: string) =>
      wrap(async () => {
        const runs = await scheduler.listRuns(jobActorOf(actor), { limit: 500 });
        const match = runs.find((run) => run.id === runId);
        if (match === undefined) return null;
        return sanitizeJobRun({
          runId: match.id,
          jobId: match.jobId,
          state: match.state,
          trigger: match.trigger,
          attempt: match.attempt,
          maxAttempts: match.maxAttempts,
          scheduledInstant: match.scheduledInstant,
          startedAt: match.startedAt,
          finishedAt: match.finishedAt,
          errorCode: match.errorCode,
          createdAt: match.createdAt,
          updatedAt: match.updatedAt,
        });
      }),
    triggerManual: async (
      actor: AdminActor,
      input: AdminJobTriggerInput,
    ) =>
      wrap(async () => {
        const result = await scheduler.triggerManual(jobActorOf(actor), {
          jobId: input.jobId,
          idempotencyKey: input.idempotencyKey,
          scheduledInstant: input.scheduledInstant ?? null,
        });
        return Object.freeze({
          run: sanitizeJobRun({
            runId: result.run.id,
            jobId: result.run.jobId,
            state: result.run.state,
            trigger: result.run.trigger,
            attempt: result.run.attempt,
            maxAttempts: result.run.maxAttempts,
            scheduledInstant: result.run.scheduledInstant,
            startedAt: result.run.startedAt,
            finishedAt: result.run.finishedAt,
            errorCode: result.run.errorCode,
            createdAt: result.run.createdAt,
            updatedAt: result.run.updatedAt,
          }),
          created: result.created,
        });
      }),
    setEnabled: async (actor: AdminActor, jobId: string, enabled: boolean) =>
      wrap(async () => {
        const view = enabled
          ? await scheduler.enable(jobActorOf(actor), jobId)
          : await scheduler.disable(jobActorOf(actor), jobId);
        return scheduleOf(view);
      }),
  });
}

/* ------------------------------------------------------------------------------------------------
 * Import, backup and restore boundaries
 * ---------------------------------------------------------------------------------------------- */

export interface AdminBackupEntityCount {
  readonly entityKind: string;
  readonly recordCount: number;
}

export interface AdminBackupView {
  readonly backupId: string;
  readonly tenantId: string;
  readonly label: string;
  readonly checksum: string;
  readonly entityCounts: readonly AdminBackupEntityCount[];
  readonly createdAt: UtcTimestamp;
  readonly createdBy: string;
}

export interface AdminRestoreOutcome {
  readonly restoreId: string;
  readonly backupId: string;
  readonly mode: "rehearsal" | "apply";
  readonly restoredEntities: readonly AdminBackupEntityCount[];
  readonly checksum: string;
  readonly completedAt: UtcTimestamp;
}

export interface AdminRestoreVerification {
  readonly restoreId: string;
  readonly backupId: string;
  readonly verified: boolean;
  readonly entityCounts: readonly AdminBackupEntityCount[];
  readonly checksum: string;
  readonly issues: readonly string[];
}

export interface BackupRestorePort {
  readonly createBackup: (input: {
    readonly tenantId: string;
    readonly label: string;
    readonly requestedBy: string;
  }) => Promise<AdminBackupView>;
  readonly getBackup: (input: {
    readonly tenantId: string;
    readonly backupId: string;
  }) => Promise<AdminBackupView | null>;
  readonly restoreBackup: (input: {
    readonly tenantId: string;
    readonly backupId: string;
    readonly rehearsal: boolean;
  }) => Promise<AdminRestoreOutcome>;
  readonly verifyRestore: (input: {
    readonly tenantId: string;
    readonly restoreId: string;
    readonly expectedChecksum: string;
    readonly expectedEntityCounts?:
      | readonly AdminBackupEntityCount[]
      | undefined;
  }) => Promise<AdminRestoreVerification | null>;
}

export interface AdminImportSourceValidation {
  readonly valid: boolean;
  readonly sourceKind: "dt-backup" | "full-export";
  readonly checksum: string;
  readonly batchId: string | null;
  readonly issues: readonly string[];
}

export interface AdminImportEntityCount {
  readonly entityKind: string;
  readonly staged: number;
  readonly imported: number;
  readonly skipped: number;
  readonly failed: number;
}

export interface AdminImportReport {
  readonly batchId: string;
  readonly status: "rehearsed" | "committed";
  readonly entityCounts: readonly AdminImportEntityCount[];
  readonly unresolvedReferences: number;
  readonly checksum: string;
  readonly digest: string;
}

export interface AdminImportRollbackOutcome {
  readonly batchId: string;
  readonly status: "rolled_back";
  readonly checkpointId: string;
  readonly restoredEntities: readonly AdminBackupEntityCount[];
}

export interface ImportOrchestrationPort {
  readonly validateSource: (input: {
    readonly tenantId: string;
    readonly sourceDescriptor: unknown;
  }) => Promise<AdminImportSourceValidation>;
  readonly rehearse: (input: {
    readonly tenantId: string;
    readonly sourceDescriptor: unknown;
  }) => Promise<AdminImportReport>;
  readonly importBatch: (input: {
    readonly tenantId: string;
    readonly batchId: string;
  }) => Promise<AdminImportReport>;
  readonly rollbackBatch: (input: {
    readonly tenantId: string;
    readonly batchId: string;
    readonly allowCommittedRollback: boolean;
  }) => Promise<AdminImportRollbackOutcome>;
}

function canonicalText(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalText(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Readonly<Record<string, unknown>>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalText(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(String(value));
}

function stableChecksum(value: unknown): string {
  const text = canonicalText(value);
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= BigInt(text.charCodeAt(index));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

function sanitizeEntityCounts(
  value: unknown,
  field: string,
): readonly AdminBackupEntityCount[] {
  if (!Array.isArray(value)) invalid(field, "must be an array.");
  return Object.freeze(
    value.map((item, index) => {
      const record = requireRecord(item, `${field}[${index}]`);
      const entityKind = requireText(
        record["entityKind"],
        `${field}[${index}].entityKind`,
        1,
        64,
      );
      const recordCount = record["recordCount"];
      if (
        typeof recordCount !== "number" ||
        !Number.isInteger(recordCount) ||
        recordCount < 0
      ) {
        invalid(`${field}[${index}].recordCount`, "must be a non-negative integer.");
      }
      return Object.freeze({ entityKind, recordCount });
    }),
  );
}

function sanitizeBackup(value: unknown): AdminBackupView {
  const record = requireRecord(value, "backup");
  const backupId = requireIdentifier(record["backupId"], "backup.backupId");
  const tenantId = requireIdentifier(record["tenantId"], "backup.tenantId");
  const label = requireText(record["label"], "backup.label", 1, MAX_NAME_LENGTH);
  const checksum = requireText(record["checksum"], "backup.checksum", 1, 128);
  const createdBy = requireIdentifier(record["createdBy"], "backup.createdBy");
  return Object.freeze({
    backupId,
    tenantId,
    label,
    checksum,
    entityCounts: sanitizeEntityCounts(record["entityCounts"], "backup.entityCounts"),
    createdAt: requireTimestamp(record["createdAt"], "backup.createdAt"),
    createdBy,
  });
}

function sanitizeRestoreOutcome(value: unknown): AdminRestoreOutcome {
  const record = requireRecord(value, "restore");
  const restoreId = requireIdentifier(record["restoreId"], "restore.restoreId");
  const backupId = requireIdentifier(record["backupId"], "restore.backupId");
  const mode = record["mode"];
  if (mode !== "rehearsal" && mode !== "apply") {
    invalid("restore.mode", "must be 'rehearsal' or 'apply'.");
  }
  const checksum = requireText(record["checksum"], "restore.checksum", 1, 128);
  return Object.freeze({
    restoreId,
    backupId,
    mode,
    restoredEntities: sanitizeEntityCounts(
      record["restoredEntities"],
      "restore.restoredEntities",
    ),
    checksum,
    completedAt: requireTimestamp(record["completedAt"], "restore.completedAt"),
  });
}

function sanitizeRestoreVerification(
  value: unknown,
): AdminRestoreVerification {
  const record = requireRecord(value, "verification");
  const restoreId = requireIdentifier(
    record["restoreId"],
    "verification.restoreId",
  );
  const backupId = requireIdentifier(
    record["backupId"],
    "verification.backupId",
  );
  const verified = record["verified"];
  if (typeof verified !== "boolean") invalid("verification.verified", "must be a boolean.");
  const checksum = requireText(
    record["checksum"],
    "verification.checksum",
    1,
    128,
  );
  if (!Array.isArray(record["issues"])) {
    invalid("verification.issues", "must be an array.");
  }
  return Object.freeze({
    restoreId,
    backupId,
    verified,
    entityCounts: sanitizeEntityCounts(
      record["entityCounts"],
      "verification.entityCounts",
    ),
    checksum,
    issues: Object.freeze(
      record["issues"].map((issue, index) =>
        requireText(issue, `verification.issues[${index}]`, 1, 200)),
    ),
  });
}

function sanitizeImportReport(value: unknown): AdminImportReport {
  const record = requireRecord(value, "importReport");
  const batchId = requireIdentifier(record["batchId"], "importReport.batchId");
  const status = record["status"];
  if (status !== "rehearsed" && status !== "committed") {
    invalid("importReport.status", "must be 'rehearsed' or 'committed'.");
  }
  const entityCounts = record["entityCounts"];
  if (!Array.isArray(entityCounts)) {
    invalid("importReport.entityCounts", "must be an array.");
  }
  const unresolvedReferences = record["unresolvedReferences"];
  if (
    typeof unresolvedReferences !== "number" ||
    !Number.isInteger(unresolvedReferences) ||
    unresolvedReferences < 0
  ) {
    invalid(
      "importReport.unresolvedReferences",
      "must be a non-negative integer.",
    );
  }
  return Object.freeze({
    batchId,
    status,
    entityCounts: Object.freeze(
      entityCounts.map((entry, index) => {
        const item = requireRecord(entry, `importReport.entityCounts[${index}]`);
        const entityKind = requireText(
          item["entityKind"],
          `importReport.entityCounts[${index}].entityKind`,
          1,
          64,
        );
        const countOf = (field: string): number => {
          const count = item[field];
          if (typeof count !== "number" || !Number.isInteger(count) || count < 0) {
            invalid(
              `importReport.entityCounts[${index}].${field}`,
              "must be a non-negative integer.",
            );
          }
          return count;
        };
        return Object.freeze({
          entityKind,
          staged: countOf("staged"),
          imported: countOf("imported"),
          skipped: countOf("skipped"),
          failed: countOf("failed"),
        });
      }),
    ),
    unresolvedReferences,
    checksum: requireText(record["checksum"], "importReport.checksum", 1, 128),
    digest: requireText(record["digest"], "importReport.digest", 1, 128),
  });
}

function sanitizeRollbackOutcome(value: unknown): AdminImportRollbackOutcome {
  const record = requireRecord(value, "rollback");
  const batchId = requireIdentifier(record["batchId"], "rollback.batchId");
  if (record["status"] !== "rolled_back") {
    invalid("rollback.status", "must be 'rolled_back'.");
  }
  return Object.freeze({
    batchId,
    status: "rolled_back",
    checkpointId: requireIdentifier(
      record["checkpointId"],
      "rollback.checkpointId",
    ),
    restoredEntities: sanitizeEntityCounts(
      record["restoredEntities"],
      "rollback.restoredEntities",
    ),
  });
}

export interface InMemoryBackupRestoreOptions {
  readonly clock?: Clock | undefined;
  readonly idGenerator: IdGenerator;
  readonly backups?: readonly AdminBackupView[] | undefined;
  readonly entityCounts?: readonly AdminBackupEntityCount[] | undefined;
}

export function createInMemoryBackupRestorePort(
  options: InMemoryBackupRestoreOptions,
): BackupRestorePort {
  const clock = options.clock ?? SYSTEM_CLOCK;
  const backups = new Map<string, AdminBackupView>();
  for (const backup of options.backups ?? []) {
    backups.set(backup.backupId, sanitizeBackup(backup));
  }
  const restores = new Map<
    string,
    { readonly outcome: AdminRestoreOutcome; readonly backup: AdminBackupView }
  >();
  const entityCounts = Object.freeze(
    (options.entityCounts ?? []).map((entry) => Object.freeze({ ...entry })),
  );
  return Object.freeze({
    createBackup: async (input: {
      readonly tenantId: string;
      readonly label: string;
      readonly requestedBy: string;
    }) => {
      const at = readClock(clock);
      const backup = sanitizeBackup({
        backupId: options.idGenerator(),
        tenantId: input.tenantId,
        label: input.label,
        checksum: stableChecksum({
          tenantId: input.tenantId,
          label: input.label,
          entityCounts,
          at,
        }),
        entityCounts,
        createdAt: at,
        createdBy: input.requestedBy,
      });
      backups.set(backup.backupId, backup);
      return backup;
    },
    getBackup: async (input: {
      readonly tenantId: string;
      readonly backupId: string;
    }) => {
      const backup = backups.get(input.backupId);
      if (backup === undefined || backup.tenantId !== input.tenantId) return null;
      return sanitizeBackup(backup);
    },
    restoreBackup: async (input: {
      readonly tenantId: string;
      readonly backupId: string;
      readonly rehearsal: boolean;
    }) => {
      const backup = backups.get(input.backupId);
      if (backup === undefined || backup.tenantId !== input.tenantId) {
        throw new AdminNotFoundError("backupId");
      }
      const restore = sanitizeRestoreOutcome({
        restoreId: options.idGenerator(),
        backupId: backup.backupId,
        mode: input.rehearsal ? "rehearsal" : "apply",
        restoredEntities: backup.entityCounts,
        checksum: backup.checksum,
        completedAt: readClock(clock),
      });
      restores.set(restore.restoreId, { outcome: restore, backup });
      return restore;
    },
    verifyRestore: async (input: {
      readonly tenantId: string;
      readonly restoreId: string;
      readonly expectedChecksum: string;
      readonly expectedEntityCounts?: readonly AdminBackupEntityCount[] | undefined;
    }) => {
      const stored = restores.get(input.restoreId);
      if (stored === undefined) return null;
      const issues: string[] = [];
      if (stored.outcome.checksum !== input.expectedChecksum) {
        issues.push("checksum-mismatch");
      }
      if (input.expectedEntityCounts !== undefined) {
        const expected = canonicalText(input.expectedEntityCounts);
        const actual = canonicalText(stored.outcome.restoredEntities);
        if (expected !== actual) issues.push("entity-count-mismatch");
      }
      const sameTenant = stored.backup.tenantId === input.tenantId;
      if (!sameTenant) issues.push("tenant-mismatch");
      return sanitizeRestoreVerification({
        restoreId: stored.outcome.restoreId,
        backupId: stored.backup.backupId,
        verified: issues.length === 0,
        entityCounts: stored.outcome.restoredEntities,
        checksum: stored.outcome.checksum,
        issues,
      });
    },
  });
}

export interface InMemoryImportOrchestrationOptions {
  readonly idGenerator: IdGenerator;
  readonly validateSource?:
    | ((input: {
      readonly tenantId: string;
      readonly sourceDescriptor: unknown;
    }) => Promise<AdminImportSourceValidation> | AdminImportSourceValidation)
    | undefined;
  readonly rehearsalReport?: AdminImportReport | undefined;
  readonly importReport?: AdminImportReport | undefined;
  readonly rollbackOutcome?: AdminImportRollbackOutcome | undefined;
}

export function createInMemoryImportOrchestrationPort(
  options: InMemoryImportOrchestrationOptions,
): ImportOrchestrationPort {
  const validationOf = async (input: {
    readonly tenantId: string;
    readonly sourceDescriptor: unknown;
  }): Promise<AdminImportSourceValidation> => {
    if (options.validateSource !== undefined) {
      return options.validateSource(input);
    }
    const checksum = stableChecksum(input.sourceDescriptor);
    return Object.freeze({
      valid: true,
      sourceKind: "dt-backup",
      checksum,
      batchId: `batch-${checksum}`,
      issues: Object.freeze([]),
    });
  };
  const defaultReport = (
    status: "rehearsed" | "committed",
    validation: AdminImportSourceValidation,
  ): AdminImportReport =>
    sanitizeImportReport({
      batchId: validation.batchId ?? options.idGenerator(),
      status,
      entityCounts: [],
      unresolvedReferences: 0,
      checksum: validation.checksum,
      digest: stableChecksum(validation),
    });
  return Object.freeze({
    validateSource: async (input: {
      readonly tenantId: string;
      readonly sourceDescriptor: unknown;
    }) => validationOf(input),
    rehearse: async (input: {
      readonly tenantId: string;
      readonly sourceDescriptor: unknown;
    }) => {
      const validation = await validationOf(input);
      if (options.rehearsalReport !== undefined) {
        return sanitizeImportReport(options.rehearsalReport);
      }
      return defaultReport("rehearsed", validation);
    },
    importBatch: async (input: {
      readonly tenantId: string;
      readonly batchId: string;
    }) => {
      if (options.importReport !== undefined) {
        return sanitizeImportReport(options.importReport);
      }
      const checksum = stableChecksum({ tenantId: input.tenantId, batchId: input.batchId });
      return sanitizeImportReport({
        batchId: input.batchId,
        status: "committed",
        entityCounts: [],
        unresolvedReferences: 0,
        checksum,
        digest: stableChecksum({ checksum, batchId: input.batchId }),
      });
    },
    rollbackBatch: async (input: {
      readonly tenantId: string;
      readonly batchId: string;
      readonly allowCommittedRollback: boolean;
    }) => {
      if (options.rollbackOutcome !== undefined) {
        return sanitizeRollbackOutcome(options.rollbackOutcome);
      }
      return sanitizeRollbackOutcome({
        batchId: input.batchId,
        status: "rolled_back",
        checkpointId: options.idGenerator(),
        restoredEntities: [],
      });
    },
  });
}

/* ------------------------------------------------------------------------------------------------
 * Public service contracts
 * ---------------------------------------------------------------------------------------------- */

export interface CreateAdminUserCommand {
  readonly login: string;
  readonly displayName: string;
  readonly kind: AdminUserKind;
  readonly employerId: string;
  readonly roleIds?: readonly string[] | undefined;
  readonly groupIds?: readonly string[] | undefined;
  readonly passwordSecretRef?: string | null | undefined;
  readonly tokenSecretRef?: string | null | undefined;
}

export interface UpdateAdminUserCommand {
  readonly userId: string;
  readonly expectedVersion: number;
  readonly displayName?: string | undefined;
  readonly employerId?: string | undefined;
  readonly roleIds?: readonly string[] | undefined;
  readonly groupIds?: readonly string[] | undefined;
  readonly passwordSecretRef?: string | null | undefined;
  readonly tokenSecretRef?: string | null | undefined;
}

export interface DeactivateAdminUserCommand {
  readonly userId: string;
  readonly expectedVersion: number;
}

export interface AssignUserRolesCommand {
  readonly userId: string;
  readonly expectedVersion: number;
  readonly roleIds: readonly string[];
}

export interface AssignUserGroupsCommand {
  readonly userId: string;
  readonly expectedVersion: number;
  readonly groupIds: readonly string[];
}

export interface UserAdministrationService {
  readonly listUsers: (
    actor: AdminActor,
    filter?: AdminUserFilter,
  ) => Promise<readonly AdminUserView[]>;
  readonly getUser: (
    actor: AdminActor,
    userId: string,
  ) => Promise<AdminUserView>;
  readonly createUser: (
    actor: AdminActor,
    command: CreateAdminUserCommand,
    context: AdminCommandContext,
  ) => Promise<AdminUserView>;
  readonly updateUser: (
    actor: AdminActor,
    command: UpdateAdminUserCommand,
    context: AdminCommandContext,
  ) => Promise<AdminUserView>;
  readonly deactivateUser: (
    actor: AdminActor,
    command: DeactivateAdminUserCommand,
    context: AdminCommandContext,
  ) => Promise<AdminUserView>;
  readonly assignRoles: (
    actor: AdminActor,
    command: AssignUserRolesCommand,
    context: AdminCommandContext,
  ) => Promise<AdminUserView>;
  readonly assignAccessGroups: (
    actor: AdminActor,
    command: AssignUserGroupsCommand,
    context: AdminCommandContext,
  ) => Promise<AdminUserView>;
}

export interface CreateAdminRoleCommand {
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly permissions: readonly AdminPermission[];
}

export interface UpdateAdminRoleCommand {
  readonly roleId: string;
  readonly expectedVersion: number;
  readonly name?: string | undefined;
  readonly description?: string | null | undefined;
  readonly permissions?: readonly AdminPermission[] | undefined;
}

export interface DeactivateAdminRoleCommand {
  readonly roleId: string;
  readonly expectedVersion: number;
}

export interface CreateAdminAccessGroupCommand {
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly permissions: readonly AdminPermission[];
}

export interface UpdateAdminAccessGroupCommand {
  readonly groupId: string;
  readonly expectedVersion: number;
  readonly name?: string | undefined;
  readonly description?: string | null | undefined;
  readonly permissions?: readonly AdminPermission[] | undefined;
}

export interface DeactivateAdminAccessGroupCommand {
  readonly groupId: string;
  readonly expectedVersion: number;
}

export interface AccessAdministrationService {
  readonly listRoles: (
    actor: AdminActor,
    filter?: AdminAccessFilter,
  ) => Promise<readonly AdminRoleView[]>;
  readonly getRole: (actor: AdminActor, roleId: string) => Promise<AdminRoleView>;
  readonly createRole: (
    actor: AdminActor,
    command: CreateAdminRoleCommand,
    context: AdminCommandContext,
  ) => Promise<AdminRoleView>;
  readonly updateRole: (
    actor: AdminActor,
    command: UpdateAdminRoleCommand,
    context: AdminCommandContext,
  ) => Promise<AdminRoleView>;
  readonly deactivateRole: (
    actor: AdminActor,
    command: DeactivateAdminRoleCommand,
    context: AdminCommandContext,
  ) => Promise<AdminRoleView>;

  readonly listAccessGroups: (
    actor: AdminActor,
    filter?: AdminAccessFilter,
  ) => Promise<readonly AdminAccessGroupView[]>;
  readonly getAccessGroup: (
    actor: AdminActor,
    groupId: string,
  ) => Promise<AdminAccessGroupView>;
  readonly createAccessGroup: (
    actor: AdminActor,
    command: CreateAdminAccessGroupCommand,
    context: AdminCommandContext,
  ) => Promise<AdminAccessGroupView>;
  readonly updateAccessGroup: (
    actor: AdminActor,
    command: UpdateAdminAccessGroupCommand,
    context: AdminCommandContext,
  ) => Promise<AdminAccessGroupView>;
  readonly deactivateAccessGroup: (
    actor: AdminActor,
    command: DeactivateAdminAccessGroupCommand,
    context: AdminCommandContext,
  ) => Promise<AdminAccessGroupView>;
}

export interface AdminAccessQuery {
  readonly userId: string;
  readonly subject?: AdminAccessSubject | null | undefined;
}

export interface AccessReportService {
  readonly explainAccess: (
    actor: AdminActor,
    query: AdminAccessQuery,
    context: AdminCommandContext,
  ) => Promise<AdminAccessReport>;
}

export interface AdminJobRerunCommand {
  readonly runId: string;
  readonly scheduledInstant?: UtcTimestamp | null | undefined;
}

export interface JobControlService {
  readonly inspectJobs: (actor: AdminActor) => Promise<AdminJobInspectionView>;
  readonly listJobRuns: (
    actor: AdminActor,
    filter?: AdminJobFilter,
  ) => Promise<readonly AdminJobRunView[]>;
  readonly rerunJob: (
    actor: AdminActor,
    command: AdminJobRerunCommand,
    context: AdminCommandContext,
  ) => Promise<AdminJobRerunResult>;
  readonly enableJob: (
    actor: AdminActor,
    jobId: string,
    context: AdminCommandContext,
  ) => Promise<AdminJobScheduleView>;
  readonly disableJob: (
    actor: AdminActor,
    jobId: string,
    context: AdminCommandContext,
  ) => Promise<AdminJobScheduleView>;
}

export interface AdminImportCommand {
  readonly sourceDescriptor: unknown;
  readonly expectedChecksum?: string | undefined;
  readonly dryRun: boolean;
  readonly acknowledgeImport?: boolean | undefined;
}

export interface AdminRollbackImportCommand {
  readonly batchId: string;
  readonly allowCommittedRollback?: boolean | undefined;
}

export interface AdminCreateBackupCommand {
  readonly label: string;
}

export type AdminRestoreMode = "dry-run" | "rehearsal" | "apply";

export interface AdminRestoreCommand {
  readonly backupId: string;
  readonly mode?: AdminRestoreMode | undefined;
  readonly expectedChecksum?: string | undefined;
  readonly acknowledgeOverwrite?: boolean | undefined;
}

export interface AdminVerifyRestoreCommand {
  readonly restoreId: string;
  readonly expectedChecksum: string;
}

export interface AdminRestoreResult {
  readonly mode: AdminRestoreMode;
  readonly backup: AdminBackupView;
  readonly applied: boolean;
  readonly restore: AdminRestoreOutcome | null;
  readonly verification: AdminRestoreVerification | null;
  readonly plan: readonly string[];
}

export interface BackupRestoreService {
  readonly importBatch: (
    actor: AdminActor,
    command: AdminImportCommand,
    context: AdminCommandContext,
  ) => Promise<AdminImportReport>;
  readonly rollbackImport: (
    actor: AdminActor,
    command: AdminRollbackImportCommand,
    context: AdminCommandContext,
  ) => Promise<AdminImportRollbackOutcome>;
  readonly createBackup: (
    actor: AdminActor,
    command: AdminCreateBackupCommand,
    context: AdminCommandContext,
  ) => Promise<AdminBackupView>;
  readonly restore: (
    actor: AdminActor,
    command: AdminRestoreCommand,
    context: AdminCommandContext,
  ) => Promise<AdminRestoreResult>;
  readonly verifyRestore: (
    actor: AdminActor,
    command: AdminVerifyRestoreCommand,
    context: AdminCommandContext,
  ) => Promise<AdminRestoreVerification>;
}

export interface AdminConsoleApi {
  readonly users: UserAdministrationService;
  readonly access: AccessAdministrationService;
  readonly accessReports: AccessReportService;
  readonly jobs: JobControlService;
  readonly backupRestore: BackupRestoreService;
}

export interface CreateAdminConsoleOptions {
  readonly clock?: Clock | undefined;
  readonly idGenerator: IdGenerator;
  readonly repository: AdminRepository;
  readonly audit: AdminAuditSink;
  readonly effectivePermissions: EffectivePermissionResolverPort;
  readonly jobs: JobAdministrationPort;
  readonly importOrchestrator: ImportOrchestrationPort;
  readonly backups: BackupRestorePort;
  readonly secretResolver: SecretReferenceResolver;
  readonly logger?: AdminLogger | undefined;
}

/* ------------------------------------------------------------------------------------------------
 * Shared service runtime and helpers
 * ---------------------------------------------------------------------------------------------- */

interface AdminRuntime {
  readonly clock: Clock;
  readonly idGenerator: IdGenerator;
  readonly logger: AdminLogger;
  readonly repository: AdminRepository;
  readonly evidence: AdminEvidenceWriter;
  readonly effectivePermissions: EffectivePermissionResolverPort;
  readonly jobs: JobAdministrationPort;
  readonly importOrchestrator: ImportOrchestrationPort;
  readonly backups: BackupRestorePort;
  readonly secretResolver: SecretReferenceResolver;
}

function requireSameTenant(
  recordTenantId: string,
  actorTenantId: string,
  field: string,
): void {
  if (recordTenantId !== actorTenantId) {
    policy("cross-tenant-access", field);
  }
}

async function loadUserForActor(
  runtime: AdminRuntime,
  actor: AdminActor,
  userId: string,
): Promise<AdminUserRecord> {
  const user = await runtime.repository.findUser(userId);
  if (user === null) throw new AdminNotFoundError("userId");
  requireSameTenant(user.tenantId, actor.tenantId, "userId");
  return user;
}

async function loadRoleForActor(
  runtime: AdminRuntime,
  actor: AdminActor,
  roleId: string,
  field = "roleId",
): Promise<AdminRoleRecord> {
  const role = await runtime.repository.findRole(roleId);
  if (role === null) throw new AdminNotFoundError(field);
  requireSameTenant(role.tenantId, actor.tenantId, field);
  return role;
}

async function loadGroupForActor(
  runtime: AdminRuntime,
  actor: AdminActor,
  groupId: string,
  field = "groupId",
): Promise<AdminAccessGroupRecord> {
  const group = await runtime.repository.findAccessGroup(groupId);
  if (group === null) throw new AdminNotFoundError(field);
  requireSameTenant(group.tenantId, actor.tenantId, field);
  return group;
}

async function resolveSecretReferenceField(
  runtime: AdminRuntime,
  value: string | null,
  field: string,
): Promise<string | null> {
  if (value === null) return null;
  let reference: ReturnType<typeof parseSecretReference>;
  try {
    reference = parseSecretReference(value, field);
  } catch (error) {
    const code =
      error !== null && typeof error === "object" && "code" in error
        ? (error as { readonly code?: unknown }).code
        : undefined;
    throw new AdminSecretReferenceError(
      field,
      code === "INFRASTRUCTUREDIRECTORY_SECRET_VALUE_REJECTED"
        ? "value-rejected"
        : "invalid",
    );
  }
  try {
    const metadata = await runtime.secretResolver.resolve(reference);
    if (metadata === null) {
      throw new AdminSecretReferenceError(field, "unresolved");
    }
  } catch (error) {
    if (error instanceof AdminOperationsError) throw error;
    throw new AdminSecretReferenceError(field, "unresolved");
  }
  return reference;
}

async function validateRoleAssignments(
  runtime: AdminRuntime,
  tenantId: string,
  roleIds: readonly string[],
): Promise<readonly string[]> {
  const normalized = requireStringArray(roleIds, "roleIds", 100);
  for (const [index, roleId] of normalized.entries()) {
    const role = await runtime.repository.findRole(roleId);
    if (role === null) {
      throw new AdminNotFoundError(
        `roleIds[${index}]`,
        "does not identify an existing role.",
      );
    }
    if (role.tenantId !== tenantId) {
      policy("cross-tenant-role-reference", `roleIds[${index}]`);
    }
    if (role.disabled) {
      policy("inactive-role-reference", `roleIds[${index}]`);
    }
  }
  return Object.freeze([...normalized].sort());
}

async function validateGroupAssignments(
  runtime: AdminRuntime,
  tenantId: string,
  groupIds: readonly string[],
): Promise<readonly string[]> {
  const normalized = requireStringArray(groupIds, "groupIds", 100);
  for (const [index, groupId] of normalized.entries()) {
    const group = await runtime.repository.findAccessGroup(groupId);
    if (group === null) {
      throw new AdminNotFoundError(
        `groupIds[${index}]`,
        "does not identify an existing access group.",
      );
    }
    if (group.tenantId !== tenantId) {
      policy("cross-tenant-group-reference", `groupIds[${index}]`);
    }
    if (group.disabled) {
      policy("inactive-group-reference", `groupIds[${index}]`);
    }
  }
  return Object.freeze([...normalized].sort());
}

function sameStringArray(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return left.length === right.length &&
    left.every((value, index) => value === right[index]);
}

function samePermissions(
  left: readonly AdminPermission[],
  right: readonly AdminPermission[],
): boolean {
  return left.length === right.length &&
    left.every((value, index) => value === right[index]);
}

function normalizeUserFilter(raw: AdminUserFilter | undefined): AdminUserFilter {
  if (raw === undefined) return Object.freeze({});
  const record = requireRecord(raw, "filter");
  assertAllowedKeys(
    record,
    ["search", "disabled", "roleId", "groupId", "limit"],
    "filter",
  );
  return Object.freeze({
    search:
      record["search"] === undefined
        ? undefined
        : requireText(record["search"], "filter.search", 1, MAX_NAME_LENGTH),
    disabled: optionalBoolean(record["disabled"], "filter.disabled"),
    roleId:
      record["roleId"] === undefined
        ? undefined
        : requireIdentifier(record["roleId"], "filter.roleId"),
    groupId:
      record["groupId"] === undefined
        ? undefined
        : requireIdentifier(record["groupId"], "filter.groupId"),
    limit: requireLimit(record["limit"], "filter.limit"),
  });
}

function normalizeAccessFilter(
  raw: AdminAccessFilter | undefined,
): AdminAccessFilter {
  if (raw === undefined) return Object.freeze({});
  const record = requireRecord(raw, "filter");
  assertAllowedKeys(record, ["search", "disabled", "limit"], "filter");
  return Object.freeze({
    search:
      record["search"] === undefined
        ? undefined
        : requireText(record["search"], "filter.search", 1, MAX_NAME_LENGTH),
    disabled: optionalBoolean(record["disabled"], "filter.disabled"),
    limit: requireLimit(record["limit"], "filter.limit"),
  });
}

function normalizeDescription(
  value: unknown,
  field: string,
): string | null {
  if (value === null || value === undefined) return null;
  return requireText(value, field, 1, 1000);
}

/* ------------------------------------------------------------------------------------------------
 * User administration
 * ---------------------------------------------------------------------------------------------- */

interface NormalizedCreateUser {
  readonly login: string;
  readonly displayName: string;
  readonly kind: AdminUserKind;
  readonly employerId: string;
  readonly roleIds: readonly string[];
  readonly groupIds: readonly string[];
  readonly passwordSecretRef: string | null;
  readonly tokenSecretRef: string | null;
}

function normalizeCreateUserCommand(value: unknown): NormalizedCreateUser {
  const record = requireRecord(value, "command");
  assertAllowedKeys(
    record,
    [
      "login",
      "displayName",
      "kind",
      "employerId",
      "roleIds",
      "groupIds",
      "passwordSecretRef",
      "tokenSecretRef",
    ],
    "command",
  );
  const kind = record["kind"];
  if (kind !== "internal" && kind !== "client") {
    invalid("command.kind", "must be 'internal' or 'client'.");
  }
  const passwordValue = record["passwordSecretRef"];
  if (
    passwordValue !== undefined &&
    passwordValue !== null &&
    typeof passwordValue !== "string"
  ) {
    invalid("command.passwordSecretRef", "must be a vault reference string or null.");
  }
  const tokenValue = record["tokenSecretRef"];
  if (
    tokenValue !== undefined &&
    tokenValue !== null &&
    typeof tokenValue !== "string"
  ) {
    invalid("command.tokenSecretRef", "must be a vault reference string or null.");
  }
  return {
    login: requireLogin(record["login"], "command.login"),
    displayName: requireText(
      record["displayName"],
      "command.displayName",
      1,
      MAX_NAME_LENGTH,
    ),
    kind,
    employerId: requireIdentifier(record["employerId"], "command.employerId"),
    roleIds:
      record["roleIds"] === undefined
        ? Object.freeze([])
        : requireStringArray(record["roleIds"], "command.roleIds", 100),
    groupIds:
      record["groupIds"] === undefined
        ? Object.freeze([])
        : requireStringArray(record["groupIds"], "command.groupIds", 100),
    passwordSecretRef:
      passwordValue === undefined || passwordValue === null
        ? null
        : passwordValue,
    tokenSecretRef:
      tokenValue === undefined || tokenValue === null ? null : tokenValue,
  };
}

interface NormalizedUpdateUser {
  readonly userId: string;
  readonly expectedVersion: number;
  readonly displayName: string | undefined;
  readonly employerId: string | undefined;
  readonly roleIds: readonly string[] | undefined;
  readonly groupIds: readonly string[] | undefined;
  readonly passwordSecretRef: string | null | undefined;
  readonly tokenSecretRef: string | null | undefined;
}

function normalizeUpdateUserCommand(value: unknown): NormalizedUpdateUser {
  const record = requireRecord(value, "command");
  assertAllowedKeys(
    record,
    [
      "userId",
      "expectedVersion",
      "displayName",
      "employerId",
      "roleIds",
      "groupIds",
      "passwordSecretRef",
      "tokenSecretRef",
    ],
    "command",
  );
  const hasChange = [
    "displayName",
    "employerId",
    "roleIds",
    "groupIds",
    "passwordSecretRef",
    "tokenSecretRef",
  ].some((field) => Object.prototype.hasOwnProperty.call(record, field));
  if (!hasChange) {
    invalid("command", "must contain at least one field to update.");
  }
  const passwordValue = record["passwordSecretRef"];
  if (
    passwordValue !== undefined &&
    passwordValue !== null &&
    typeof passwordValue !== "string"
  ) {
    invalid("command.passwordSecretRef", "must be a vault reference string or null.");
  }
  const tokenValue = record["tokenSecretRef"];
  if (
    tokenValue !== undefined &&
    tokenValue !== null &&
    typeof tokenValue !== "string"
  ) {
    invalid("command.tokenSecretRef", "must be a vault reference string or null.");
  }
  return {
    userId: requireIdentifier(record["userId"], "command.userId"),
    expectedVersion: requireVersion(
      record["expectedVersion"],
      "command.expectedVersion",
    ),
    displayName:
      record["displayName"] === undefined
        ? undefined
        : requireText(
          record["displayName"],
          "command.displayName",
          1,
          MAX_NAME_LENGTH,
        ),
    employerId:
      record["employerId"] === undefined
        ? undefined
        : requireIdentifier(record["employerId"], "command.employerId"),
    roleIds:
      record["roleIds"] === undefined
        ? undefined
        : requireStringArray(record["roleIds"], "command.roleIds", 100),
    groupIds:
      record["groupIds"] === undefined
        ? undefined
        : requireStringArray(record["groupIds"], "command.groupIds", 100),
    passwordSecretRef: passwordValue as string | null | undefined,
    tokenSecretRef: tokenValue as string | null | undefined,
  };
}

function normalizeDeactivateUserCommand(value: unknown): {
  readonly userId: string;
  readonly expectedVersion: number;
} {
  const record = requireRecord(value, "command");
  assertAllowedKeys(record, ["userId", "expectedVersion"], "command");
  return {
    userId: requireIdentifier(record["userId"], "command.userId"),
    expectedVersion: requireVersion(
      record["expectedVersion"],
      "command.expectedVersion",
    ),
  };
}

function normalizeAssignRolesCommand(value: unknown): {
  readonly userId: string;
  readonly expectedVersion: number;
  readonly roleIds: readonly string[];
} {
  const record = requireRecord(value, "command");
  assertAllowedKeys(record, ["userId", "expectedVersion", "roleIds"], "command");
  return {
    userId: requireIdentifier(record["userId"], "command.userId"),
    expectedVersion: requireVersion(
      record["expectedVersion"],
      "command.expectedVersion",
    ),
    roleIds: requireStringArray(record["roleIds"], "command.roleIds", 100),
  };
}

function normalizeAssignGroupsCommand(value: unknown): {
  readonly userId: string;
  readonly expectedVersion: number;
  readonly groupIds: readonly string[];
} {
  const record = requireRecord(value, "command");
  assertAllowedKeys(
    record,
    ["userId", "expectedVersion", "groupIds"],
    "command",
  );
  return {
    userId: requireIdentifier(record["userId"], "command.userId"),
    expectedVersion: requireVersion(
      record["expectedVersion"],
      "command.expectedVersion",
    ),
    groupIds: requireStringArray(record["groupIds"], "command.groupIds", 100),
  };
}

function createUserAdministration(
  runtime: AdminRuntime,
): UserAdministrationService {
  return Object.freeze({
    listUsers: async (rawActor: AdminActor, rawFilter?: AdminUserFilter) => {
      const actor = normalizeAdminActor(rawActor);
      const filter = normalizeUserFilter(rawFilter);
      const users = await runtime.repository.listUsers(actor.tenantId, filter);
      return Object.freeze(users.map((user) => toAdminUserView(user)));
    },

    getUser: async (rawActor: AdminActor, userId: string) => {
      const actor = normalizeAdminActor(rawActor);
      const normalizedUserId = requireIdentifier(userId, "userId");
      const user = await loadUserForActor(runtime, actor, normalizedUserId);
      return toAdminUserView(user);
    },

    createUser: async (
      rawActor: AdminActor,
      rawCommand: CreateAdminUserCommand,
      rawContext: AdminCommandContext,
    ) => {
      const actor = normalizeAdminActor(rawActor);
      const context = normalizeAdminContext(rawContext);
      const command = normalizeCreateUserCommand(rawCommand);
      const at = readClock(runtime.clock);
      const roleIds = await validateRoleAssignments(
        runtime,
        actor.tenantId,
        command.roleIds,
      );
      const groupIds = await validateGroupAssignments(
        runtime,
        actor.tenantId,
        command.groupIds,
      );
      const duplicate = await runtime.repository.findUserByLogin(
        actor.tenantId,
        command.login,
      );
      if (duplicate !== null) {
        throw new AdminDuplicateError(
          "command.login",
          "already exists within this tenant.",
        );
      }
      const passwordSecretRef = await resolveSecretReferenceField(
        runtime,
        command.passwordSecretRef,
        "command.passwordSecretRef",
      );
      const tokenSecretRef = await resolveSecretReferenceField(
        runtime,
        command.tokenSecretRef,
        "command.tokenSecretRef",
      );
      const record = freezeUser({
        id: runtime.idGenerator(),
        tenantId: actor.tenantId,
        kind: command.kind,
        login: command.login,
        displayName: command.displayName,
        employerId: command.employerId,
        roleIds,
        groupIds,
        disabled: false,
        passwordSecretRef,
        tokenSecretRef,
        version: 1,
        createdAt: at,
        updatedAt: at,
      });
      // START_BLOCK_CREATE_USER
      const stored = await runtime.repository.createUser(record);
      logMarker(runtime.logger, ADMIN_LOG_MARKERS.createUser);
      await runtime.evidence.write({
        action: "user-created",
        outcome: "success",
        actor,
        context,
        at,
        targetKind: "user",
        targetId: stored.id,
        before: null,
        after: userAuditSnapshot(stored),
      });
      // END_BLOCK_CREATE_USER
      return toAdminUserView(stored);
    },

    updateUser: async (
      rawActor: AdminActor,
      rawCommand: UpdateAdminUserCommand,
      rawContext: AdminCommandContext,
    ) => {
      const actor = normalizeAdminActor(rawActor);
      const context = normalizeAdminContext(rawContext);
      const command = normalizeUpdateUserCommand(rawCommand);
      const current = await loadUserForActor(runtime, actor, command.userId);
      if (current.version !== command.expectedVersion) {
        throw new AdminVersionConflictError("command.expectedVersion");
      }
      const at = readClock(runtime.clock);
      const roleIds =
        command.roleIds === undefined
          ? current.roleIds
          : await validateRoleAssignments(
            runtime,
            actor.tenantId,
            command.roleIds,
          );
      const groupIds =
        command.groupIds === undefined
          ? current.groupIds
          : await validateGroupAssignments(
            runtime,
            actor.tenantId,
            command.groupIds,
          );
      const passwordSecretRef =
        command.passwordSecretRef === undefined
          ? current.passwordSecretRef
          : await resolveSecretReferenceField(
            runtime,
            command.passwordSecretRef,
            "command.passwordSecretRef",
          );
      const tokenSecretRef =
        command.tokenSecretRef === undefined
          ? current.tokenSecretRef
          : await resolveSecretReferenceField(
            runtime,
            command.tokenSecretRef,
            "command.tokenSecretRef",
          );
      const candidate: AdminUserRecord = freezeUser({
        ...current,
        displayName: command.displayName ?? current.displayName,
        employerId: command.employerId ?? current.employerId,
        roleIds,
        groupIds,
        passwordSecretRef,
        tokenSecretRef,
        version: current.version + 1,
        updatedAt: at,
      });
      const changed = candidate.displayName !== current.displayName ||
        candidate.employerId !== current.employerId ||
        candidate.passwordSecretRef !== current.passwordSecretRef ||
        candidate.tokenSecretRef !== current.tokenSecretRef ||
        !sameStringArray(candidate.roleIds, current.roleIds) ||
        !sameStringArray(candidate.groupIds, current.groupIds);
      // START_BLOCK_UPDATE_USER
      if (!changed) {
        await runtime.evidence.write({
          action: "user-updated",
          outcome: "unchanged",
          actor,
          context,
          at,
          targetKind: "user",
          targetId: current.id,
          before: userAuditSnapshot(current),
          after: userAuditSnapshot(current),
        });
        return toAdminUserView(current);
      }
      const stored = await runtime.repository.saveUser(
        candidate,
        command.expectedVersion,
      );
      logMarker(runtime.logger, ADMIN_LOG_MARKERS.updateUser);
      await runtime.evidence.write({
        action: "user-updated",
        outcome: "success",
        actor,
        context,
        at,
        targetKind: "user",
        targetId: stored.id,
        before: userAuditSnapshot(current),
        after: userAuditSnapshot(stored),
      });
      // END_BLOCK_UPDATE_USER
      return toAdminUserView(stored);
    },

    deactivateUser: async (
      rawActor: AdminActor,
      rawCommand: DeactivateAdminUserCommand,
      rawContext: AdminCommandContext,
    ) => {
      const actor = normalizeAdminActor(rawActor);
      const context = normalizeAdminContext(rawContext);
      const command = normalizeDeactivateUserCommand(rawCommand);
      const current = await loadUserForActor(runtime, actor, command.userId);
      if (current.version !== command.expectedVersion) {
        throw new AdminVersionConflictError("command.expectedVersion");
      }
      const at = readClock(runtime.clock);
      // START_BLOCK_DEACTIVATE_USER
      if (current.disabled) {
        await runtime.evidence.write({
          action: "user-deactivated",
          outcome: "unchanged",
          actor,
          context,
          at,
          targetKind: "user",
          targetId: current.id,
          before: userAuditSnapshot(current),
          after: userAuditSnapshot(current),
        });
        return toAdminUserView(current);
      }
      const next = freezeUser({
        ...current,
        disabled: true,
        version: current.version + 1,
        updatedAt: at,
      });
      const stored = await runtime.repository.saveUser(
        next,
        command.expectedVersion,
      );
      logMarker(runtime.logger, ADMIN_LOG_MARKERS.updateUser);
      await runtime.evidence.write({
        action: "user-deactivated",
        outcome: "success",
        actor,
        context,
        at,
        targetKind: "user",
        targetId: stored.id,
        before: userAuditSnapshot(current),
        after: userAuditSnapshot(stored),
      });
      // END_BLOCK_DEACTIVATE_USER
      return toAdminUserView(stored);
    },

    assignRoles: async (
      rawActor: AdminActor,
      rawCommand: AssignUserRolesCommand,
      rawContext: AdminCommandContext,
    ) => {
      const actor = normalizeAdminActor(rawActor);
      const context = normalizeAdminContext(rawContext);
      const command = normalizeAssignRolesCommand(rawCommand);
      const current = await loadUserForActor(runtime, actor, command.userId);
      if (current.version !== command.expectedVersion) {
        throw new AdminVersionConflictError("command.expectedVersion");
      }
      const roleIds = await validateRoleAssignments(
        runtime,
        actor.tenantId,
        command.roleIds,
      );
      const at = readClock(runtime.clock);
      // START_BLOCK_ASSIGN_ROLES
      if (sameStringArray(roleIds, current.roleIds)) {
        await runtime.evidence.write({
          action: "user-roles-assigned",
          outcome: "unchanged",
          actor,
          context,
          at,
          targetKind: "user",
          targetId: current.id,
          before: userAuditSnapshot(current),
          after: userAuditSnapshot(current),
        });
        return toAdminUserView(current);
      }
      const next = freezeUser({
        ...current,
        roleIds,
        version: current.version + 1,
        updatedAt: at,
      });
      const stored = await runtime.repository.saveUser(
        next,
        command.expectedVersion,
      );
      logMarker(runtime.logger, ADMIN_LOG_MARKERS.assignAccess);
      await runtime.evidence.write({
        action: "user-roles-assigned",
        outcome: "success",
        actor,
        context,
        at,
        targetKind: "user",
        targetId: stored.id,
        before: userAuditSnapshot(current),
        after: userAuditSnapshot(stored),
      });
      // END_BLOCK_ASSIGN_ROLES
      return toAdminUserView(stored);
    },

    assignAccessGroups: async (
      rawActor: AdminActor,
      rawCommand: AssignUserGroupsCommand,
      rawContext: AdminCommandContext,
    ) => {
      const actor = normalizeAdminActor(rawActor);
      const context = normalizeAdminContext(rawContext);
      const command = normalizeAssignGroupsCommand(rawCommand);
      const current = await loadUserForActor(runtime, actor, command.userId);
      if (current.version !== command.expectedVersion) {
        throw new AdminVersionConflictError("command.expectedVersion");
      }
      const groupIds = await validateGroupAssignments(
        runtime,
        actor.tenantId,
        command.groupIds,
      );
      const at = readClock(runtime.clock);
      // START_BLOCK_ASSIGN_GROUPS
      if (sameStringArray(groupIds, current.groupIds)) {
        await runtime.evidence.write({
          action: "user-groups-assigned",
          outcome: "unchanged",
          actor,
          context,
          at,
          targetKind: "user",
          targetId: current.id,
          before: userAuditSnapshot(current),
          after: userAuditSnapshot(current),
        });
        return toAdminUserView(current);
      }
      const next = freezeUser({
        ...current,
        groupIds,
        version: current.version + 1,
        updatedAt: at,
      });
      const stored = await runtime.repository.saveUser(
        next,
        command.expectedVersion,
      );
      logMarker(runtime.logger, ADMIN_LOG_MARKERS.assignAccess);
      await runtime.evidence.write({
        action: "user-groups-assigned",
        outcome: "success",
        actor,
        context,
        at,
        targetKind: "user",
        targetId: stored.id,
        before: userAuditSnapshot(current),
        after: userAuditSnapshot(stored),
      });
      // END_BLOCK_ASSIGN_GROUPS
      return toAdminUserView(stored);
    },
  });
}

/* ------------------------------------------------------------------------------------------------
 * Access administration
 * ---------------------------------------------------------------------------------------------- */

interface NormalizedRoleCreate {
  readonly name: string;
  readonly description: string | null;
  readonly permissions: readonly AdminPermission[];
}

function normalizeRoleCreate(value: unknown): NormalizedRoleCreate {
  const record = requireRecord(value, "command");
  assertAllowedKeys(record, ["name", "description", "permissions"], "command");
  return {
    name: requireText(record["name"], "command.name", 1, MAX_NAME_LENGTH),
    description: normalizeDescription(
      record["description"],
      "command.description",
    ),
    permissions: normalizePermissions(
      record["permissions"],
      "command.permissions",
    ),
  };
}

interface NormalizedRoleUpdate {
  readonly roleId: string;
  readonly expectedVersion: number;
  readonly name: string | undefined;
  readonly description: string | null | undefined;
  readonly permissions: readonly AdminPermission[] | undefined;
}

function normalizeRoleUpdate(value: unknown): NormalizedRoleUpdate {
  const record = requireRecord(value, "command");
  assertAllowedKeys(
    record,
    ["roleId", "expectedVersion", "name", "description", "permissions"],
    "command",
  );
  const hasChange = ["name", "description", "permissions"].some((field) =>
    Object.prototype.hasOwnProperty.call(record, field));
  if (!hasChange) {
    invalid("command", "must contain at least one field to update.");
  }
  return {
    roleId: requireIdentifier(record["roleId"], "command.roleId"),
    expectedVersion: requireVersion(
      record["expectedVersion"],
      "command.expectedVersion",
    ),
    name:
      record["name"] === undefined
        ? undefined
        : requireText(record["name"], "command.name", 1, MAX_NAME_LENGTH),
    description:
      record["description"] === undefined
        ? undefined
        : normalizeDescription(record["description"], "command.description"),
    permissions:
      record["permissions"] === undefined
        ? undefined
        : normalizePermissions(record["permissions"], "command.permissions"),
  };
}

function normalizeDeactivateRole(value: unknown): {
  readonly roleId: string;
  readonly expectedVersion: number;
} {
  const record = requireRecord(value, "command");
  assertAllowedKeys(record, ["roleId", "expectedVersion"], "command");
  return {
    roleId: requireIdentifier(record["roleId"], "command.roleId"),
    expectedVersion: requireVersion(
      record["expectedVersion"],
      "command.expectedVersion",
    ),
  };
}

interface NormalizedGroupCreate {
  readonly name: string;
  readonly description: string | null;
  readonly permissions: readonly AdminPermission[];
}

function normalizeGroupCreate(value: unknown): NormalizedGroupCreate {
  const record = requireRecord(value, "command");
  assertAllowedKeys(record, ["name", "description", "permissions"], "command");
  return {
    name: requireText(record["name"], "command.name", 1, MAX_NAME_LENGTH),
    description: normalizeDescription(
      record["description"],
      "command.description",
    ),
    permissions: normalizePermissions(
      record["permissions"],
      "command.permissions",
    ),
  };
}

interface NormalizedGroupUpdate {
  readonly groupId: string;
  readonly expectedVersion: number;
  readonly name: string | undefined;
  readonly description: string | null | undefined;
  readonly permissions: readonly AdminPermission[] | undefined;
}

function normalizeGroupUpdate(value: unknown): NormalizedGroupUpdate {
  const record = requireRecord(value, "command");
  assertAllowedKeys(
    record,
    ["groupId", "expectedVersion", "name", "description", "permissions"],
    "command",
  );
  const hasChange = ["name", "description", "permissions"].some((field) =>
    Object.prototype.hasOwnProperty.call(record, field));
  if (!hasChange) {
    invalid("command", "must contain at least one field to update.");
  }
  return {
    groupId: requireIdentifier(record["groupId"], "command.groupId"),
    expectedVersion: requireVersion(
      record["expectedVersion"],
      "command.expectedVersion",
    ),
    name:
      record["name"] === undefined
        ? undefined
        : requireText(record["name"], "command.name", 1, MAX_NAME_LENGTH),
    description:
      record["description"] === undefined
        ? undefined
        : normalizeDescription(record["description"], "command.description"),
    permissions:
      record["permissions"] === undefined
        ? undefined
        : normalizePermissions(record["permissions"], "command.permissions"),
  };
}

function normalizeDeactivateGroup(value: unknown): {
  readonly groupId: string;
  readonly expectedVersion: number;
} {
  const record = requireRecord(value, "command");
  assertAllowedKeys(record, ["groupId", "expectedVersion"], "command");
  return {
    groupId: requireIdentifier(record["groupId"], "command.groupId"),
    expectedVersion: requireVersion(
      record["expectedVersion"],
      "command.expectedVersion",
    ),
  };
}

function createAccessAdministration(
  runtime: AdminRuntime,
): AccessAdministrationService {
  return Object.freeze({
    listRoles: async (rawActor: AdminActor, rawFilter?: AdminAccessFilter) => {
      const actor = normalizeAdminActor(rawActor);
      const filter = normalizeAccessFilter(rawFilter);
      const roles = await runtime.repository.listRoles(actor.tenantId, filter);
      return Object.freeze(roles.map((role) => toAdminRoleView(role)));
    },

    getRole: async (rawActor: AdminActor, roleId: string) => {
      const actor = normalizeAdminActor(rawActor);
      const role = await loadRoleForActor(
        runtime,
        actor,
        requireIdentifier(roleId, "roleId"),
      );
      return toAdminRoleView(role);
    },

    createRole: async (
      rawActor: AdminActor,
      rawCommand: CreateAdminRoleCommand,
      rawContext: AdminCommandContext,
    ) => {
      const actor = normalizeAdminActor(rawActor);
      const context = normalizeAdminContext(rawContext);
      const command = normalizeRoleCreate(rawCommand);
      const duplicate = await runtime.repository.findRoleByName(
        actor.tenantId,
        command.name,
      );
      if (duplicate !== null) {
        throw new AdminDuplicateError(
          "command.name",
          "already identifies a role in this tenant.",
        );
      }
      const at = readClock(runtime.clock);
      const record = freezeRole({
        id: runtime.idGenerator(),
        tenantId: actor.tenantId,
        name: command.name,
        description: command.description,
        permissions: command.permissions,
        disabled: false,
        version: 1,
        createdAt: at,
        updatedAt: at,
      });
      // START_BLOCK_CREATE_ROLE
      const stored = await runtime.repository.createRole(record);
      logMarker(runtime.logger, ADMIN_LOG_MARKERS.mutateRole);
      await runtime.evidence.write({
        action: "role-created",
        outcome: "success",
        actor,
        context,
        at,
        targetKind: "role",
        targetId: stored.id,
        before: null,
        after: roleAuditSnapshot(stored),
      });
      // END_BLOCK_CREATE_ROLE
      return toAdminRoleView(stored);
    },

    updateRole: async (
      rawActor: AdminActor,
      rawCommand: UpdateAdminRoleCommand,
      rawContext: AdminCommandContext,
    ) => {
      const actor = normalizeAdminActor(rawActor);
      const context = normalizeAdminContext(rawContext);
      const command = normalizeRoleUpdate(rawCommand);
      const current = await loadRoleForActor(runtime, actor, command.roleId);
      if (current.version !== command.expectedVersion) {
        throw new AdminVersionConflictError("command.expectedVersion");
      }
      if (command.name !== undefined && command.name !== current.name) {
        const duplicate = await runtime.repository.findRoleByName(
          actor.tenantId,
          command.name,
        );
        if (duplicate !== null && duplicate.id !== current.id) {
          throw new AdminDuplicateError(
            "command.name",
            "already identifies a role in this tenant.",
          );
        }
      }
      const at = readClock(runtime.clock);
      const next = freezeRole({
        ...current,
        name: command.name ?? current.name,
        description:
          command.description === undefined
            ? current.description
            : command.description,
        permissions: command.permissions ?? current.permissions,
        version: current.version + 1,
        updatedAt: at,
      });
      const changed = next.name !== current.name ||
        next.description !== current.description ||
        !samePermissions(next.permissions, current.permissions);
      // START_BLOCK_UPDATE_ROLE
      if (!changed) {
        await runtime.evidence.write({
          action: "role-updated",
          outcome: "unchanged",
          actor,
          context,
          at,
          targetKind: "role",
          targetId: current.id,
          before: roleAuditSnapshot(current),
          after: roleAuditSnapshot(current),
        });
        return toAdminRoleView(current);
      }
      const stored = await runtime.repository.saveRole(
        next,
        command.expectedVersion,
      );
      logMarker(runtime.logger, ADMIN_LOG_MARKERS.mutateRole);
      await runtime.evidence.write({
        action: "role-updated",
        outcome: "success",
        actor,
        context,
        at,
        targetKind: "role",
        targetId: stored.id,
        before: roleAuditSnapshot(current),
        after: roleAuditSnapshot(stored),
      });
      // END_BLOCK_UPDATE_ROLE
      return toAdminRoleView(stored);
    },

    deactivateRole: async (
      rawActor: AdminActor,
      rawCommand: DeactivateAdminRoleCommand,
      rawContext: AdminCommandContext,
    ) => {
      const actor = normalizeAdminActor(rawActor);
      const context = normalizeAdminContext(rawContext);
      const command = normalizeDeactivateRole(rawCommand);
      const current = await loadRoleForActor(runtime, actor, command.roleId);
      if (current.version !== command.expectedVersion) {
        throw new AdminVersionConflictError("command.expectedVersion");
      }
      const at = readClock(runtime.clock);
      // START_BLOCK_DEACTIVATE_ROLE
      if (current.disabled) {
        await runtime.evidence.write({
          action: "role-deactivated",
          outcome: "unchanged",
          actor,
          context,
          at,
          targetKind: "role",
          targetId: current.id,
          before: roleAuditSnapshot(current),
          after: roleAuditSnapshot(current),
        });
        return toAdminRoleView(current);
      }
      const next = freezeRole({
        ...current,
        disabled: true,
        version: current.version + 1,
        updatedAt: at,
      });
      const stored = await runtime.repository.saveRole(
        next,
        command.expectedVersion,
      );
      logMarker(runtime.logger, ADMIN_LOG_MARKERS.mutateRole);
      await runtime.evidence.write({
        action: "role-deactivated",
        outcome: "success",
        actor,
        context,
        at,
        targetKind: "role",
        targetId: stored.id,
        before: roleAuditSnapshot(current),
        after: roleAuditSnapshot(stored),
      });
      // END_BLOCK_DEACTIVATE_ROLE
      return toAdminRoleView(stored);
    },

    listAccessGroups: async (
      rawActor: AdminActor,
      rawFilter?: AdminAccessFilter,
    ) => {
      const actor = normalizeAdminActor(rawActor);
      const filter = normalizeAccessFilter(rawFilter);
      const groups = await runtime.repository.listAccessGroups(
        actor.tenantId,
        filter,
      );
      return Object.freeze(
        groups.map((group) => toAdminAccessGroupView(group)),
      );
    },

    getAccessGroup: async (rawActor: AdminActor, groupId: string) => {
      const actor = normalizeAdminActor(rawActor);
      const group = await loadGroupForActor(
        runtime,
        actor,
        requireIdentifier(groupId, "groupId"),
      );
      return toAdminAccessGroupView(group);
    },

    createAccessGroup: async (
      rawActor: AdminActor,
      rawCommand: CreateAdminAccessGroupCommand,
      rawContext: AdminCommandContext,
    ) => {
      const actor = normalizeAdminActor(rawActor);
      const context = normalizeAdminContext(rawContext);
      const command = normalizeGroupCreate(rawCommand);
      const duplicate = await runtime.repository.findAccessGroupByName(
        actor.tenantId,
        command.name,
      );
      if (duplicate !== null) {
        throw new AdminDuplicateError(
          "command.name",
          "already identifies an access group in this tenant.",
        );
      }
      const at = readClock(runtime.clock);
      const record = freezeGroup({
        id: runtime.idGenerator(),
        tenantId: actor.tenantId,
        name: command.name,
        description: command.description,
        permissions: command.permissions,
        disabled: false,
        version: 1,
        createdAt: at,
        updatedAt: at,
      });
      // START_BLOCK_CREATE_GROUP
      const stored = await runtime.repository.createAccessGroup(record);
      logMarker(runtime.logger, ADMIN_LOG_MARKERS.mutateGroup);
      await runtime.evidence.write({
        action: "access-group-created",
        outcome: "success",
        actor,
        context,
        at,
        targetKind: "access-group",
        targetId: stored.id,
        before: null,
        after: groupAuditSnapshot(stored),
      });
      // END_BLOCK_CREATE_GROUP
      return toAdminAccessGroupView(stored);
    },

    updateAccessGroup: async (
      rawActor: AdminActor,
      rawCommand: UpdateAdminAccessGroupCommand,
      rawContext: AdminCommandContext,
    ) => {
      const actor = normalizeAdminActor(rawActor);
      const context = normalizeAdminContext(rawContext);
      const command = normalizeGroupUpdate(rawCommand);
      const current = await loadGroupForActor(runtime, actor, command.groupId);
      if (current.version !== command.expectedVersion) {
        throw new AdminVersionConflictError("command.expectedVersion");
      }
      if (command.name !== undefined && command.name !== current.name) {
        const duplicate = await runtime.repository.findAccessGroupByName(
          actor.tenantId,
          command.name,
        );
        if (duplicate !== null && duplicate.id !== current.id) {
          throw new AdminDuplicateError(
            "command.name",
            "already identifies an access group in this tenant.",
          );
        }
      }
      const at = readClock(runtime.clock);
      const next = freezeGroup({
        ...current,
        name: command.name ?? current.name,
        description:
          command.description === undefined
            ? current.description
            : command.description,
        permissions: command.permissions ?? current.permissions,
        version: current.version + 1,
        updatedAt: at,
      });
      const changed = next.name !== current.name ||
        next.description !== current.description ||
        !samePermissions(next.permissions, current.permissions);
      // START_BLOCK_UPDATE_GROUP
      if (!changed) {
        await runtime.evidence.write({
          action: "access-group-updated",
          outcome: "unchanged",
          actor,
          context,
          at,
          targetKind: "access-group",
          targetId: current.id,
          before: groupAuditSnapshot(current),
          after: groupAuditSnapshot(current),
        });
        return toAdminAccessGroupView(current);
      }
      const stored = await runtime.repository.saveAccessGroup(
        next,
        command.expectedVersion,
      );
      logMarker(runtime.logger, ADMIN_LOG_MARKERS.mutateGroup);
      await runtime.evidence.write({
        action: "access-group-updated",
        outcome: "success",
        actor,
        context,
        at,
        targetKind: "access-group",
        targetId: stored.id,
        before: groupAuditSnapshot(current),
        after: groupAuditSnapshot(stored),
      });
      // END_BLOCK_UPDATE_GROUP
      return toAdminAccessGroupView(stored);
    },

    deactivateAccessGroup: async (
      rawActor: AdminActor,
      rawCommand: DeactivateAdminAccessGroupCommand,
      rawContext: AdminCommandContext,
    ) => {
      const actor = normalizeAdminActor(rawActor);
      const context = normalizeAdminContext(rawContext);
      const command = normalizeDeactivateGroup(rawCommand);
      const current = await loadGroupForActor(runtime, actor, command.groupId);
      if (current.version !== command.expectedVersion) {
        throw new AdminVersionConflictError("command.expectedVersion");
      }
      const at = readClock(runtime.clock);
      // START_BLOCK_DEACTIVATE_GROUP
      if (current.disabled) {
        await runtime.evidence.write({
          action: "access-group-deactivated",
          outcome: "unchanged",
          actor,
          context,
          at,
          targetKind: "access-group",
          targetId: current.id,
          before: groupAuditSnapshot(current),
          after: groupAuditSnapshot(current),
        });
        return toAdminAccessGroupView(current);
      }
      const next = freezeGroup({
        ...current,
        disabled: true,
        version: current.version + 1,
        updatedAt: at,
      });
      const stored = await runtime.repository.saveAccessGroup(
        next,
        command.expectedVersion,
      );
      logMarker(runtime.logger, ADMIN_LOG_MARKERS.mutateGroup);
      await runtime.evidence.write({
        action: "access-group-deactivated",
        outcome: "success",
        actor,
        context,
        at,
        targetKind: "access-group",
        targetId: stored.id,
        before: groupAuditSnapshot(current),
        after: groupAuditSnapshot(stored),
      });
      // END_BLOCK_DEACTIVATE_GROUP
      return toAdminAccessGroupView(stored);
    },
  });
}

/* ------------------------------------------------------------------------------------------------
 * Effective-permission reporting
 * ---------------------------------------------------------------------------------------------- */

function normalizeAccessSubject(value: unknown): NormalizedAdminAccessSubject {
  const record = requireRecord(value, "query.subject");
  assertAllowedKeys(
    record,
    [
      "kind",
      "id",
      "tenantId",
      "projectId",
      "ownerEmployeeId",
      "responsibleId",
      "executorIds",
      "initiatorId",
      "curatorIds",
    ],
    "query.subject",
  );
  const kind = record["kind"];
  if (
    typeof kind !== "string" ||
    !(ADMIN_SUBJECT_KINDS as readonly string[]).includes(kind)
  ) {
    invalid(
      "query.subject.kind",
      `must be one of: ${ADMIN_SUBJECT_KINDS.join(", ")}.`,
    );
  }
  const optionalId = (field: string): string | null => {
    const candidate = record[field];
    if (candidate === undefined || candidate === null) return null;
    return requireIdentifier(candidate, `query.subject.${field}`);
  };
  const optionalList = (field: string): readonly string[] => {
    const candidate = record[field];
    if (candidate === undefined || candidate === null) return Object.freeze([]);
    return requireStringArray(candidate, `query.subject.${field}`, 100);
  };
  return Object.freeze({
    kind: kind as AdminSubjectKind,
    id: requireIdentifier(record["id"], "query.subject.id"),
    tenantId: requireIdentifier(record["tenantId"], "query.subject.tenantId"),
    projectId: optionalId("projectId"),
    ownerEmployeeId: optionalId("ownerEmployeeId"),
    responsibleId: optionalId("responsibleId"),
    executorIds: optionalList("executorIds"),
    initiatorId: optionalId("initiatorId"),
    curatorIds: optionalList("curatorIds"),
  });
}

function normalizeAccessQuery(value: unknown): {
  readonly userId: string;
  readonly subject: NormalizedAdminAccessSubject | null;
} {
  const record = requireRecord(value, "query");
  assertAllowedKeys(record, ["userId", "subject"], "query");
  return {
    userId: requireIdentifier(record["userId"], "query.userId"),
    subject:
      record["subject"] === undefined || record["subject"] === null
        ? null
        : normalizeAccessSubject(record["subject"]),
  };
}

function sourceLabel(source: AdminPermissionSource): string {
  return source.kind === "role" ? "Role" : "Access group";
}

// START_CONTRACT: createAccessReport
// INPUTS: Plugin runtime with repository, row-scope resolver, audit and logger.
// OUTPUTS: AccessReportService whose explainAccess derives effective permissions and an explanation chain.
// ERRORS: Authorization, not-found, tenant, version, invalid-input and adapter errors remain typed and secret-free.
// END_CONTRACT: createAccessReport
function createAccessReport(runtime: AdminRuntime): AccessReportService {
  const resolveClaims = async (
    user: AdminUserRecord,
    subject: NormalizedAdminAccessSubject | null,
  ): Promise<Map<AdminPermission, AdminRowScopeClaim>> => {
    if (subject === null) return new Map();
    let rawClaims: readonly AdminRowScopeClaim[];
    try {
      rawClaims = await runtime.effectivePermissions.resolveRowScopes({
        tenantId: user.tenantId,
        user,
        subject,
      });
    } catch (error) {
      if (error instanceof AdminOperationsError) throw error;
      throw new AdminOperationsError(
        "ADMINOPERATIONS_ADAPTER_INVALID",
        "The effective-permission resolver failed.",
        { field: "effectivePermissions" },
      );
    }
    if (!Array.isArray(rawClaims)) {
      throw new AdminOperationsError(
        "ADMINOPERATIONS_ADAPTER_INVALID",
        "The effective-permission resolver returned a non-array result.",
        { field: "effectivePermissions" },
      );
    }
    const claims = new Map<AdminPermission, AdminRowScopeClaim>();
    for (const [index, rawClaim] of rawClaims.entries()) {
      const claim = requireRecord(rawClaim, `rowScopeClaims[${index}]`);
      const permission = claim["permission"];
      if (
        typeof permission !== "string" ||
        !ADMIN_PERMISSION_SET.has(permission)
      ) {
        policy("non-canonical-row-scope-permission", `rowScopeClaims[${index}]`);
      }
      if (typeof claim["allowed"] !== "boolean") {
        invalid(`rowScopeClaims[${index}].allowed`, "must be a boolean.");
      }
      const scope = claim["scope"];
      if (
        typeof scope !== "string" ||
        !(ADMIN_ROW_SCOPES as readonly string[]).includes(scope)
      ) {
        invalid(`rowScopeClaims[${index}].scope`, "must be a declared row scope.");
      }
      if (claims.has(permission as AdminPermission)) {
        invalid("rowScopeClaims", "must not contain duplicate permissions.");
      }
      claims.set(
        permission as AdminPermission,
        Object.freeze({
          permission: permission as AdminPermission,
          allowed: claim["allowed"],
          scope: scope as AdminRowScope,
        }),
      );
    }
    return claims;
  };

  const loadSources = async (user: AdminUserRecord): Promise<{
    readonly roles: readonly AdminRoleRecord[];
    readonly groups: readonly AdminAccessGroupRecord[];
  }> => {
    const roles: AdminRoleRecord[] = [];
    for (const [index, roleId] of user.roleIds.entries()) {
      const role = await runtime.repository.findRole(roleId);
      if (role === null) {
        policy("dangling-role-reference", `user.roleIds[${index}]`);
      }
      if (role.tenantId !== user.tenantId) {
        policy("cross-tenant-role-reference", `user.roleIds[${index}]`);
      }
      roles.push(role);
    }
    const groups: AdminAccessGroupRecord[] = [];
    for (const [index, groupId] of user.groupIds.entries()) {
      const group = await runtime.repository.findAccessGroup(groupId);
      if (group === null) {
        policy("dangling-group-reference", `user.groupIds[${index}]`);
      }
      if (group.tenantId !== user.tenantId) {
        policy("cross-tenant-group-reference", `user.groupIds[${index}]`);
      }
      groups.push(group);
    }
    return { roles, groups };
  };

  return Object.freeze({
    explainAccess: async (
      rawActor: AdminActor,
      rawQuery: AdminAccessQuery,
      rawContext: AdminCommandContext,
    ) => {
      const actor = normalizeAdminActor(rawActor);
      const context = normalizeAdminContext(rawContext);
      const query = normalizeAccessQuery(rawQuery);
      const user = await loadUserForActor(runtime, actor, query.userId);
      if (query.subject !== null && query.subject.tenantId !== user.tenantId) {
        policy("cross-tenant-subject", "query.subject.tenantId");
      }
      const at = readClock(runtime.clock);
      const sources = user.disabled
        ? {
          roles: Object.freeze([]) as readonly AdminRoleRecord[],
          groups: Object.freeze([]) as readonly AdminAccessGroupRecord[],
        }
        : await loadSources(user);
      const claims = user.disabled
        ? new Map<AdminPermission, AdminRowScopeClaim>()
        : await resolveClaims(user, query.subject);

      const explanations: AdminPermissionExplanation[] = [];
      const effectivePermissions: AdminPermission[] = [];
      const deniedPermissions: AdminPermission[] = [];
      for (const permission of ADMIN_PERMISSIONS) {
        const permissionSources: AdminPermissionSource[] = [];
        for (const role of sources.roles) {
          if (role.permissions.includes(permission)) {
            permissionSources.push(Object.freeze({
              kind: "role",
              id: role.id,
              name: role.name,
              active: !role.disabled,
            }));
          }
        }
        for (const group of sources.groups) {
          if (group.permissions.includes(permission)) {
            permissionSources.push(Object.freeze({
              kind: "access-group",
              id: group.id,
              name: group.name,
              active: !group.disabled,
            }));
          }
        }
        const activeSources = permissionSources.filter((source) => source.active);
        const claim = claims.get(permission) ?? null;
        const baseGranted = activeSources.length > 0;
        const granted = !user.disabled &&
          baseGranted &&
          (query.subject === null || claim?.allowed === true);
        const explanation: string[] = [];
        if (user.disabled) {
          explanation.push(
            `${permission} is denied because the user is deactivated.`,
          );
        } else {
          for (const source of activeSources) {
            explanation.push(
              `${sourceLabel(source)} "${source.name}" grants ${permission}.`,
            );
          }
          for (const source of permissionSources) {
            if (!source.active) {
              explanation.push(
                `${sourceLabel(source)} "${source.name}" is deactivated and grants nothing.`,
              );
            }
          }
          if (!baseGranted) {
            explanation.push(
              `${permission} is denied: no active role or access group grants it.`,
            );
          }
          if (query.subject !== null) {
            if (claim === null) {
              if (baseGranted) {
                explanation.push(
                  `No row-scope claim covers ${permission} on ${query.subject.kind} "${query.subject.id}"; access is denied.`,
                );
              }
            } else {
              explanation.push(
                `Row scope "${claim.scope}" ${claim.allowed ? "allows" : "denies"} ${permission} on ${query.subject.kind} "${query.subject.id}".`,
              );
            }
          }
        }
        if (granted) effectivePermissions.push(permission);
        else deniedPermissions.push(permission);
        explanations.push(Object.freeze({
          permission,
          granted,
          sources: Object.freeze(permissionSources),
          rowScope: claim,
          explanation: Object.freeze(explanation),
        }));
      }

      const chain: string[] = [
        `User "${user.login}" (${user.id}) belongs to tenant "${user.tenantId}"${user.disabled ? " and is deactivated" : ""}.`,
      ];
      if (user.disabled) {
        chain.push(
          `User "${user.login}" is deactivated; every permission is denied.`,
        );
      }
      if (query.subject === null) {
        chain.push(
          "No subject record was supplied; role and group grants are reported without row scoping.",
        );
      } else {
        chain.push(
          `Subject ${query.subject.kind} "${query.subject.id}" belongs to tenant "${query.subject.tenantId}".`,
        );
      }
      for (const explanation of explanations) {
        chain.push(...explanation.explanation);
      }
      // START_BLOCK_EXPLAIN_ACCESS
      const report: AdminAccessReport = Object.freeze({
        userId: user.id,
        tenantId: user.tenantId,
        userLogin: user.login,
        userDisabled: user.disabled,
        subject:
          query.subject === null
            ? null
            : Object.freeze({
              kind: query.subject.kind,
              id: query.subject.id,
            }),
        effectivePermissions: Object.freeze([...effectivePermissions]),
        deniedPermissions: Object.freeze([...deniedPermissions]),
        explanations: Object.freeze(explanations),
        chain: Object.freeze(chain),
        generatedAt: at,
        correlationId: context.correlationId,
      });
      logMarker(runtime.logger, ADMIN_LOG_MARKERS.explainAccess);
      await runtime.evidence.write({
        action: "access-report-generated",
        outcome: "success",
        actor,
        context,
        at,
        targetKind: "access-report",
        targetId: user.id,
        before: null,
        after: freezeSnapshot({
          subject:
            report.subject === null
              ? null
              : `${report.subject.kind}:${report.subject.id}`,
          effectivePermissions: report.effectivePermissions,
          deniedPermissions: report.deniedPermissions,
        }),
      });
      // END_BLOCK_EXPLAIN_ACCESS
      return report;
    },
  });
}

/* ------------------------------------------------------------------------------------------------
 * Job administration
 * ---------------------------------------------------------------------------------------------- */

function normalizeJobFilter(raw: AdminJobFilter | undefined): AdminJobFilter {
  if (raw === undefined) return Object.freeze({});
  const record = requireRecord(raw, "filter");
  assertAllowedKeys(record, ["jobId", "state", "limit"], "filter");
  const state = record["state"];
  if (
    state !== undefined &&
    (typeof state !== "string" || !ADMIN_JOB_RUN_STATE_SET.has(state))
  ) {
    invalid("filter.state", "must be a declared job-run state.");
  }
  return Object.freeze({
    jobId:
      record["jobId"] === undefined
        ? undefined
        : requireIdentifier(record["jobId"], "filter.jobId"),
    state: state as AdminJobRunState | undefined,
    limit: requireLimit(record["limit"], "filter.limit"),
  });
}

function normalizeRerunCommand(value: unknown): {
  readonly runId: string;
  readonly scheduledInstant: UtcTimestamp | null;
} {
  const record = requireRecord(value, "command");
  assertAllowedKeys(record, ["runId", "scheduledInstant"], "command");
  const scheduledInstant = record["scheduledInstant"];
  return {
    runId: requireIdentifier(record["runId"], "command.runId"),
    scheduledInstant:
      scheduledInstant === undefined || scheduledInstant === null
        ? null
        : requireTimestamp(scheduledInstant, "command.scheduledInstant"),
  };
}

function jobRunAuditSnapshot(
  run: AdminJobRunView,
): Readonly<Record<string, unknown>> {
  return freezeSnapshot({
    runId: run.runId,
    jobId: run.jobId,
    state: run.state,
    trigger: run.trigger,
    attempt: run.attempt,
    errorCode: run.errorCode,
    updatedAt: run.updatedAt,
  });
}

function jobScheduleAuditSnapshot(
  job: AdminJobScheduleView,
): Readonly<Record<string, unknown>> {
  return freezeSnapshot({
    jobId: job.jobId,
    displayName: job.displayName,
    enabled: job.enabled,
    dumpEnabled: job.dumpEnabled,
    cadenceLabel: job.cadenceLabel,
  });
}

// START_CONTRACT: createJobControl
// INPUTS: Plugin runtime plus the injected M-055 job-administration port.
// OUTPUTS: Safe job inspection, run listing, idempotent rerun, enable and disable operations with audit.
// ERRORS: Authorization, unknown job/run, validation and adapter errors; handler internals and secrets never cross.
// END_CONTRACT: createJobControl
function createJobControl(runtime: AdminRuntime): JobControlService {
  const callJobPort = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof AdminOperationsError) throw error;
      throw new AdminOperationsError(
        "ADMINOPERATIONS_ADAPTER_INVALID",
        "The job administration port failed.",
        { field: "jobs" },
      );
    }
  };

  const setEnabled = async (
    rawActor: AdminActor,
    rawJobId: string,
    rawContext: AdminCommandContext,
    enabled: boolean,
  ): Promise<AdminJobScheduleView> => {
    const actor = normalizeAdminActor(rawActor);
    const context = normalizeAdminContext(rawContext);
    const jobId = requireIdentifier(rawJobId, "jobId");
    const at = readClock(runtime.clock);
    // START_BLOCK_MANAGE_JOB
    const view = await callJobPort(() =>
      runtime.jobs.setEnabled(actor, jobId, enabled));
    const safeView = sanitizeJobSchedule(view);
    logMarker(runtime.logger, ADMIN_LOG_MARKERS.manageJob);
    await runtime.evidence.write({
      action: enabled ? "job-enabled" : "job-disabled",
      outcome: "success",
      actor,
      context,
      at,
      targetKind: "job",
      targetId: safeView.jobId,
      before: null,
      after: jobScheduleAuditSnapshot(safeView),
    });
    // END_BLOCK_MANAGE_JOB
    return safeView;
  };

  return Object.freeze({
    inspectJobs: async (rawActor: AdminActor) => {
      const actor = normalizeAdminActor(rawActor);
      const inspection = await callJobPort(() => runtime.jobs.inspect(actor));
      return sanitizeJobInspection(inspection);
    },

    listJobRuns: async (rawActor: AdminActor, rawFilter?: AdminJobFilter) => {
      const actor = normalizeAdminActor(rawActor);
      const filter = normalizeJobFilter(rawFilter);
      const runs = await callJobPort(() => runtime.jobs.listRuns(actor, filter));
      return Object.freeze(runs.map((run) => sanitizeJobRun(run)));
    },

    rerunJob: async (
      rawActor: AdminActor,
      rawCommand: AdminJobRerunCommand,
      rawContext: AdminCommandContext,
    ) => {
      const actor = normalizeAdminActor(rawActor);
      const context = normalizeAdminContext(rawContext);
      const command = normalizeRerunCommand(rawCommand);
      const at = readClock(runtime.clock);
      const original = await callJobPort(() =>
        runtime.jobs.getRun(actor, command.runId));
      if (original === null) {
        throw new AdminJobRunNotFoundError("command.runId");
      }
      const safeOriginal = sanitizeJobRun(original);
      const idempotencyKey = `rerun:${safeOriginal.runId}`;
      // START_BLOCK_MANAGE_JOB
      const result = await callJobPort(() =>
        runtime.jobs.triggerManual(actor, {
          jobId: safeOriginal.jobId,
          idempotencyKey,
          scheduledInstant:
            command.scheduledInstant ?? safeOriginal.scheduledInstant,
        }));
      const safeRun = sanitizeJobRun(result.run);
      logMarker(runtime.logger, ADMIN_LOG_MARKERS.manageJob);
      await runtime.evidence.write({
        action: "job-rerun",
        outcome: result.created ? "success" : "unchanged",
        actor,
        context,
        at,
        targetKind: "job-run",
        targetId: safeRun.runId,
        before: jobRunAuditSnapshot(safeOriginal),
        after: jobRunAuditSnapshot(safeRun),
      });
      // END_BLOCK_MANAGE_JOB
      return Object.freeze({
        rerunOf: safeOriginal.runId,
        run: safeRun,
        created: result.created,
        idempotencyKey,
      });
    },

    enableJob: async (
      rawActor: AdminActor,
      jobId: string,
      rawContext: AdminCommandContext,
    ) => setEnabled(rawActor, jobId, rawContext, true),

    disableJob: async (
      rawActor: AdminActor,
      jobId: string,
      rawContext: AdminCommandContext,
    ) => setEnabled(rawActor, jobId, rawContext, false),
  });
}

/* ------------------------------------------------------------------------------------------------
 * Import, backup and restore orchestration
 * ---------------------------------------------------------------------------------------------- */

function normalizeImportCommand(value: unknown): {
  readonly sourceDescriptor: Readonly<Record<string, unknown>>;
  readonly expectedChecksum: string | undefined;
  readonly dryRun: boolean;
  readonly acknowledgeImport: boolean;
} {
  const record = requireRecord(value, "command");
  assertAllowedKeys(
    record,
    ["sourceDescriptor", "expectedChecksum", "dryRun", "acknowledgeImport"],
    "command",
  );
  const dryRun = record["dryRun"];
  if (typeof dryRun !== "boolean") {
    invalid("command.dryRun", "must be an explicit boolean.");
  }
  const expectedChecksum = record["expectedChecksum"];
  if (
    expectedChecksum !== undefined &&
    (typeof expectedChecksum !== "string" ||
      expectedChecksum.length < 1 ||
      expectedChecksum.length > 128)
  ) {
    invalid("command.expectedChecksum", "must be a bounded checksum string.");
  }
  return {
    sourceDescriptor: requireRecord(
      record["sourceDescriptor"],
      "command.sourceDescriptor",
    ),
    expectedChecksum: expectedChecksum as string | undefined,
    dryRun,
    acknowledgeImport: optionalBoolean(
      record["acknowledgeImport"],
      "command.acknowledgeImport",
    ) ?? false,
  };
}

function normalizeRollbackImportCommand(value: unknown): {
  readonly batchId: string;
  readonly allowCommittedRollback: boolean;
} {
  const record = requireRecord(value, "command");
  assertAllowedKeys(
    record,
    ["batchId", "allowCommittedRollback"],
    "command",
  );
  return {
    batchId: requireIdentifier(record["batchId"], "command.batchId"),
    allowCommittedRollback: optionalBoolean(
      record["allowCommittedRollback"],
      "command.allowCommittedRollback",
    ) ?? false,
  };
}

function normalizeBackupCommand(value: unknown): { readonly label: string } {
  const record = requireRecord(value, "command");
  assertAllowedKeys(record, ["label"], "command");
  return {
    label: requireText(record["label"], "command.label", 1, MAX_NAME_LENGTH),
  };
}

function normalizeRestoreCommand(value: unknown): {
  readonly backupId: string;
  readonly mode: AdminRestoreMode;
  readonly expectedChecksum: string | undefined;
  readonly acknowledgeOverwrite: boolean;
} {
  const record = requireRecord(value, "command");
  assertAllowedKeys(
    record,
    ["backupId", "mode", "expectedChecksum", "acknowledgeOverwrite"],
    "command",
  );
  const mode = record["mode"] ?? "dry-run";
  if (mode !== "dry-run" && mode !== "rehearsal" && mode !== "apply") {
    invalid("command.mode", "must be 'dry-run', 'rehearsal' or 'apply'.");
  }
  const expectedChecksum = record["expectedChecksum"];
  if (
    expectedChecksum !== undefined &&
    (typeof expectedChecksum !== "string" ||
      expectedChecksum.length < 1 ||
      expectedChecksum.length > 128)
  ) {
    invalid("command.expectedChecksum", "must be a bounded checksum string.");
  }
  return {
    backupId: requireIdentifier(record["backupId"], "command.backupId"),
    mode,
    expectedChecksum: expectedChecksum as string | undefined,
    acknowledgeOverwrite: optionalBoolean(
      record["acknowledgeOverwrite"],
      "command.acknowledgeOverwrite",
    ) ?? false,
  };
}

function normalizeVerifyRestoreCommand(value: unknown): {
  readonly restoreId: string;
  readonly expectedChecksum: string;
} {
  const record = requireRecord(value, "command");
  assertAllowedKeys(record, ["restoreId", "expectedChecksum"], "command");
  return {
    restoreId: requireIdentifier(record["restoreId"], "command.restoreId"),
    expectedChecksum: requireText(
      record["expectedChecksum"],
      "command.expectedChecksum",
      1,
      128,
    ),
  };
}

function importAuditSnapshot(
  report: AdminImportReport,
): Readonly<Record<string, unknown>> {
  return freezeSnapshot({
    batchId: report.batchId,
    status: report.status,
    unresolvedReferences: report.unresolvedReferences,
    checksum: report.checksum,
    digest: report.digest,
    entityCounts: report.entityCounts,
  });
}

function backupAuditSnapshot(
  backup: AdminBackupView,
): Readonly<Record<string, unknown>> {
  return freezeSnapshot({
    backupId: backup.backupId,
    tenantId: backup.tenantId,
    label: backup.label,
    checksum: backup.checksum,
    entityCounts: backup.entityCounts,
    createdAt: backup.createdAt,
  });
}

// START_CONTRACT: createBackupRestore
// INPUTS: Plugin runtime with structural M-006 import and backup/restore ports.
// OUTPUTS: Import rehearsal/commit, rollback, backup creation, default-dry-run restore and verification.
// ERRORS: Validation, source-rejection, confirmation, verification and adapter errors; audit is recorded for every command.
// END_CONTRACT: createBackupRestore
function createBackupRestore(runtime: AdminRuntime): BackupRestoreService {
  const callImportPort = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof AdminOperationsError) throw error;
      throw new AdminOperationsError(
        "ADMINOPERATIONS_ADAPTER_INVALID",
        "The import orchestration port failed.",
        { field: "importOrchestrator" },
      );
    }
  };
  const callBackupPort = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof AdminOperationsError) throw error;
      throw new AdminOperationsError(
        "ADMINOPERATIONS_ADAPTER_INVALID",
        "The backup/restore port failed.",
        { field: "backups" },
      );
    }
  };

  const verifyInternal = async (
    actor: AdminActor,
    backup: AdminBackupView,
    restore: AdminRestoreOutcome,
    expectedChecksum: string,
  ): Promise<AdminRestoreVerification> => {
    const verification = await callBackupPort(() =>
      runtime.backups.verifyRestore({
        tenantId: actor.tenantId,
        restoreId: restore.restoreId,
        expectedChecksum,
        expectedEntityCounts: backup.entityCounts,
      }));
    if (verification === null) {
      throw new AdminNotFoundError("restoreId");
    }
    const safe = sanitizeRestoreVerification(verification);
    // START_BLOCK_VERIFY_RESTORE
    logMarker(runtime.logger, ADMIN_LOG_MARKERS.verifyRestore);
    if (!safe.verified || safe.issues.length > 0) {
      throw new AdminRestoreVerificationError(safe.issues);
    }
    // END_BLOCK_VERIFY_RESTORE
    return safe;
  };

  const restore = async (
    rawActor: AdminActor,
    rawCommand: AdminRestoreCommand,
    rawContext: AdminCommandContext,
  ): Promise<AdminRestoreResult> => {
    const actor = normalizeAdminActor(rawActor);
    const context = normalizeAdminContext(rawContext);
    const command = normalizeRestoreCommand(rawCommand);
    const at = readClock(runtime.clock);
    const backupValue = await callBackupPort(() =>
      runtime.backups.getBackup({
        tenantId: actor.tenantId,
        backupId: command.backupId,
      }));
    if (backupValue === null) {
      throw new AdminNotFoundError("command.backupId");
    }
    const backup = sanitizeBackup(backupValue);
    requireSameTenant(backup.tenantId, actor.tenantId, "command.backupId");
    if (
      command.expectedChecksum !== undefined &&
      command.expectedChecksum !== backup.checksum
    ) {
      throw new AdminImportSourceRejectedError("command.expectedChecksum", [
        "checksum-mismatch",
      ]);
    }
    // START_BLOCK_PREPARE_RESTORE
    logMarker(runtime.logger, ADMIN_LOG_MARKERS.prepareRestore);
    const plan = Object.freeze([
      `backup "${backup.label}" (${backup.backupId}) checksum ${backup.checksum}`,
      `entities: ${backup.entityCounts.map((entry) => `${entry.entityKind}=${entry.recordCount}`).join(", ") || "none"}`,
      command.mode === "dry-run"
        ? "dry run: no data was changed."
        : "restore rehearsal/apply delegates to the injected backup port.",
    ]);
    if (command.mode === "dry-run") {
      await runtime.evidence.write({
        action: "restore-dry-run",
        outcome: "dry-run",
        actor,
        context,
        at,
        targetKind: "backup",
        targetId: backup.backupId,
        before: null,
        after: backupAuditSnapshot(backup),
      });
      return Object.freeze({
        mode: "dry-run",
        backup,
        applied: false,
        restore: null,
        verification: null,
        plan,
      });
    }
    if (command.mode === "apply" && !command.acknowledgeOverwrite) {
      throw new AdminRestoreConfirmationRequiredError();
    }
    // END_BLOCK_PREPARE_RESTORE
    const restoreValue = await callBackupPort(() =>
      runtime.backups.restoreBackup({
        tenantId: actor.tenantId,
        backupId: backup.backupId,
        rehearsal: command.mode === "rehearsal",
      }));
    const outcome = sanitizeRestoreOutcome(restoreValue);
    const verification = await verifyInternal(
      actor,
      backup,
      outcome,
      backup.checksum,
    );
    await runtime.evidence.write({
      action:
        command.mode === "rehearsal"
          ? "restore-rehearsed"
          : "restore-applied",
      outcome: "success",
      actor,
      context,
      at,
      targetKind: "restore",
      targetId: outcome.restoreId,
      before: null,
      after: freezeSnapshot({
        backupId: backup.backupId,
        mode: outcome.mode,
        checksum: outcome.checksum,
        verified: verification.verified,
        restoredEntities: outcome.restoredEntities,
      }),
    });
    return Object.freeze({
      mode: command.mode,
      backup,
      applied: command.mode === "apply",
      restore: outcome,
      verification,
      plan,
    });
  };

  return Object.freeze({
    importBatch: async (
      rawActor: AdminActor,
      rawCommand: AdminImportCommand,
      rawContext: AdminCommandContext,
    ) => {
      const actor = normalizeAdminActor(rawActor);
      const context = normalizeAdminContext(rawContext);
      const command = normalizeImportCommand(rawCommand);
      const at = readClock(runtime.clock);
      const validation = await callImportPort(() =>
        runtime.importOrchestrator.validateSource({
          tenantId: actor.tenantId,
          sourceDescriptor: command.sourceDescriptor,
        }));
      if (!validation.valid) {
        throw new AdminImportSourceRejectedError(
          "command.sourceDescriptor",
          validation.issues,
        );
      }
      if (
        command.expectedChecksum !== undefined &&
        command.expectedChecksum !== validation.checksum
      ) {
        throw new AdminImportSourceRejectedError("command.expectedChecksum", [
          "checksum-mismatch",
        ]);
      }
      if (!command.dryRun && !command.acknowledgeImport) {
        throw new AdminImportConfirmationRequiredError();
      }
      // START_BLOCK_IMPORT_BATCH
      if (command.dryRun) {
        const report = sanitizeImportReport(
          await callImportPort(() =>
            runtime.importOrchestrator.rehearse({
              tenantId: actor.tenantId,
              sourceDescriptor: command.sourceDescriptor,
            })),
        );
        logMarker(runtime.logger, ADMIN_LOG_MARKERS.importBatch);
        await runtime.evidence.write({
          action: "import-rehearsed",
          outcome: "dry-run",
          actor,
          context,
          at,
          targetKind: "import-batch",
          targetId: report.batchId,
          before: null,
          after: importAuditSnapshot(report),
        });
        return report;
      }
      if (validation.batchId === null) {
        throw new AdminImportSourceRejectedError(
          "command.sourceDescriptor",
          ["missing-batch-id"],
        );
      }
      const report = sanitizeImportReport(
        await callImportPort(() =>
          runtime.importOrchestrator.importBatch({
            tenantId: actor.tenantId,
            batchId: validation.batchId as string,
          })),
      );
      if (report.unresolvedReferences > 0) {
        policy("unresolved-references", "command.sourceDescriptor");
      }
      logMarker(runtime.logger, ADMIN_LOG_MARKERS.importBatch);
      await runtime.evidence.write({
        action: "import-committed",
        outcome: "success",
        actor,
        context,
        at,
        targetKind: "import-batch",
        targetId: report.batchId,
        before: null,
        after: importAuditSnapshot(report),
      });
      // END_BLOCK_IMPORT_BATCH
      return report;
    },

    rollbackImport: async (
      rawActor: AdminActor,
      rawCommand: AdminRollbackImportCommand,
      rawContext: AdminCommandContext,
    ) => {
      const actor = normalizeAdminActor(rawActor);
      const context = normalizeAdminContext(rawContext);
      const command = normalizeRollbackImportCommand(rawCommand);
      const at = readClock(runtime.clock);
      // START_BLOCK_IMPORT_BATCH
      const outcome = sanitizeRollbackOutcome(
        await callImportPort(() =>
          runtime.importOrchestrator.rollbackBatch({
            tenantId: actor.tenantId,
            batchId: command.batchId,
            allowCommittedRollback: command.allowCommittedRollback,
          })),
      );
      logMarker(runtime.logger, ADMIN_LOG_MARKERS.importBatch);
      await runtime.evidence.write({
        action: "import-rolled-back",
        outcome: "success",
        actor,
        context,
        at,
        targetKind: "import-batch",
        targetId: outcome.batchId,
        before: null,
        after: freezeSnapshot({
          batchId: outcome.batchId,
          checkpointId: outcome.checkpointId,
          restoredEntities: outcome.restoredEntities,
        }),
      });
      // END_BLOCK_IMPORT_BATCH
      return outcome;
    },

    createBackup: async (
      rawActor: AdminActor,
      rawCommand: AdminCreateBackupCommand,
      rawContext: AdminCommandContext,
    ) => {
      const actor = normalizeAdminActor(rawActor);
      const context = normalizeAdminContext(rawContext);
      const command = normalizeBackupCommand(rawCommand);
      const at = readClock(runtime.clock);
      // START_BLOCK_PREPARE_RESTORE
      const backup = sanitizeBackup(
        await callBackupPort(() =>
          runtime.backups.createBackup({
            tenantId: actor.tenantId,
            label: command.label,
            requestedBy: actor.id,
          })),
      );
      logMarker(runtime.logger, ADMIN_LOG_MARKERS.prepareRestore);
      await runtime.evidence.write({
        action: "backup-created",
        outcome: "success",
        actor,
        context,
        at,
        targetKind: "backup",
        targetId: backup.backupId,
        before: null,
        after: backupAuditSnapshot(backup),
      });
      // END_BLOCK_PREPARE_RESTORE
      return backup;
    },

    restore,

    verifyRestore: async (
      rawActor: AdminActor,
      rawCommand: AdminVerifyRestoreCommand,
      rawContext: AdminCommandContext,
    ) => {
      const actor = normalizeAdminActor(rawActor);
      const context = normalizeAdminContext(rawContext);
      const command = normalizeVerifyRestoreCommand(rawCommand);
      const at = readClock(runtime.clock);
      const verification = await callBackupPort(() =>
        runtime.backups.verifyRestore({
          tenantId: actor.tenantId,
          restoreId: command.restoreId,
          expectedChecksum: command.expectedChecksum,
        }));
      if (verification === null) {
        throw new AdminNotFoundError("command.restoreId");
      }
      const safe = sanitizeRestoreVerification(verification);
      // START_BLOCK_VERIFY_RESTORE
      logMarker(runtime.logger, ADMIN_LOG_MARKERS.verifyRestore);
      if (!safe.verified || safe.issues.length > 0) {
        throw new AdminRestoreVerificationError(safe.issues);
      }
      // END_BLOCK_VERIFY_RESTORE
      await runtime.evidence.write({
        action: "restore-verified",
        outcome: "success",
        actor,
        context,
        at,
        targetKind: "restore",
        targetId: safe.restoreId,
        before: null,
        after: freezeSnapshot({
          backupId: safe.backupId,
          verified: safe.verified,
          checksum: safe.checksum,
          entityCounts: safe.entityCounts,
        }),
      });
      return safe;
    },
  });
}

/* ------------------------------------------------------------------------------------------------
 * Composition root
 * ---------------------------------------------------------------------------------------------- */

function requireDependency(value: unknown, field: string): void {
  if (value === null || typeof value !== "object") {
    invalid(`options.${field}`, "must be an injected object.");
  }
}

function requireMethod(
  value: unknown,
  field: string,
): void {
  if (typeof value !== "function") {
    invalid(`options.${field}`, "must be an injected function.");
  }
}

// START_CONTRACT: createAdminConsole
// INPUTS: Injected clock, id generator, repository, audit sink, permission resolver, job/import/backup ports,
//         vault reference resolver and optional marker-only logger.
// OUTPUTS: AdminConsoleApi exposing users, access, accessReports, jobs and backupRestore services.
// ERRORS: ADMINOPERATIONS_INVALID_INPUT for missing or malformed dependencies; no global state is created.
// END_CONTRACT: createAdminConsole
export function createAdminConsole(
  options: CreateAdminConsoleOptions,
): AdminConsoleApi {
  const record = requireRecord(options, "options");
  if (typeof record["idGenerator"] !== "function") {
    invalid("options.idGenerator", "must be an injected function.");
  }
  requireDependency(record["repository"], "repository");
  requireDependency(record["audit"], "audit");
  requireDependency(record["effectivePermissions"], "effectivePermissions");
  requireDependency(record["jobs"], "jobs");
  requireDependency(record["importOrchestrator"], "importOrchestrator");
  requireDependency(record["backups"], "backups");
  requireDependency(record["secretResolver"], "secretResolver");

  const repository = record["repository"] as AdminRepository;
  const audit = record["audit"] as AdminAuditSink;
  const effectivePermissions =
    record["effectivePermissions"] as EffectivePermissionResolverPort;
  const jobs = record["jobs"] as JobAdministrationPort;
  const importOrchestrator =
    record["importOrchestrator"] as ImportOrchestrationPort;
  const backups = record["backups"] as BackupRestorePort;
  const secretResolver =
    record["secretResolver"] as SecretReferenceResolver;

  for (const method of [
    "listUsers",
    "findUser",
    "findUserByLogin",
    "createUser",
    "saveUser",
    "listRoles",
    "findRole",
    "findRoleByName",
    "createRole",
    "saveRole",
    "listAccessGroups",
    "findAccessGroup",
    "findAccessGroupByName",
    "createAccessGroup",
    "saveAccessGroup",
  ] as const) {
    requireMethod(
      (repository as unknown as Record<string, unknown>)[method],
      `repository.${method}`,
    );
  }
  requireMethod(audit.append, "audit.append");
  requireMethod(
    effectivePermissions.resolveRowScopes,
    "effectivePermissions.resolveRowScopes",
  );
  for (const method of [
    "inspect",
    "listRuns",
    "getRun",
    "triggerManual",
    "setEnabled",
  ] as const) {
    requireMethod(
      (jobs as unknown as Record<string, unknown>)[method],
      `jobs.${method}`,
    );
  }
  for (const method of [
    "validateSource",
    "rehearse",
    "importBatch",
    "rollbackBatch",
  ] as const) {
    requireMethod(
      (importOrchestrator as unknown as Record<string, unknown>)[method],
      `importOrchestrator.${method}`,
    );
  }
  for (const method of [
    "createBackup",
    "getBackup",
    "restoreBackup",
    "verifyRestore",
  ] as const) {
    requireMethod(
      (backups as unknown as Record<string, unknown>)[method],
      `backups.${method}`,
    );
  }
  requireMethod(secretResolver.resolve, "secretResolver.resolve");

  const clock = options.clock ?? SYSTEM_CLOCK;
  const idGenerator = options.idGenerator;
  const runtime: AdminRuntime = Object.freeze({
    clock,
    idGenerator,
    logger: options.logger ?? NOOP_ADMIN_LOGGER,
    repository,
    evidence: createAdminEvidenceWriter({ audit, idGenerator }),
    effectivePermissions,
    jobs,
    importOrchestrator,
    backups,
    secretResolver,
  });

  return Object.freeze({
    users: createUserAdministration(runtime),
    access: createAccessAdministration(runtime),
    accessReports: createAccessReport(runtime),
    jobs: createJobControl(runtime),
    backupRestore: createBackupRestore(runtime),
  });
}







