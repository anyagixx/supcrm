// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Authenticate internal and client users and enforce role, tenant, row and field authorization on every server operation.
// SCOPE: Argon2id credentials, revocable hashed-token sessions, CSRF-protected mutations, RBAC and scoped policy, API DTO redaction, and an injected in-memory repository.
// DEPENDS: M-002 Clock and canonical UTC timestamp conventions; installed argon2 and Bun/Node cryptography.
// LINKS: docs/modules/M-003.xml; docs/verification/V-M-003.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createIdentityAccess -> injected repository/clock composition with no global database or browser authority
// authenticate -> generic Argon2id credential verification and server-side session issuance
// SessionService -> session rotation, revocation, CSRF verification and request authorization
// PolicyEngine -> default-deny RBAC plus employer, project, responsible, executor, initiator and curator scopes
// projectApiData -> recursive allowlisted API DTO projection with payroll/rate/tax/internal/secret redaction
// createInMemoryIdentityRepository -> deterministic mutable fake with atomic session rotation and access-version revocation
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add injected identity access with Argon2id hashing and generic invalid-credential failures.
// - Perform comparable dummy Argon2id verification for unknown, disabled and unsupported-hash users.
// - Reject non-Argon2id stored variants safely before backend verification.
// - Store only SHA-256 session/CSRF token hashes and return raw tokens only at issuance or rotation.
// - Expire, rotate and revoke sessions server-side; require CSRF tokens for every mutation.
// - Reload actor access and authorization resources from the repository on every request.
// - Project the deterministic, deduplicated union of explicit and role-granted permissions into actor DTOs.
// - Enforce default-deny RBAC, employer tenancy, project assignment and record-level role scopes.
// - Require manager project scope or explicit administrator authority for internal task creation.
// - Close client task isolation by checking authoritative employer and project data for known ids.
// - Project API DTOs recursively and redact sensitive fields without trusting browser visibility claims.
// - Detect Russian and English sensitive DTO keys while preserving public fields and safe prototype-key projection.
// - Provide a deterministic in-memory repository and tests for all required security scenarios.
// END_CHANGE_SUMMARY

import { argon2id, hash, verify } from "argon2";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  toUtcTimestamp,
  type Clock,
  type UtcTimestamp,
} from "../../../data/src/foundation/index";

export type IdentityAccessErrorCode =
  | "IDENTITYACCESS_INVALID_INPUT"
  | "IDENTITYACCESS_INVALID_CREDENTIALS"
  | "IDENTITYACCESS_SESSION_INVALID"
  | "IDENTITYACCESS_CSRF_INVALID"
  | "IDENTITYACCESS_POLICY_VIOLATION"
  | "IDENTITYACCESS_UNAVAILABLE";

export class IdentityAccessError extends Error {
  readonly code: IdentityAccessErrorCode;
  readonly field: string | undefined;

  constructor(
    code: IdentityAccessErrorCode,
    message: string,
    field?: string,
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = field;
  }
}

export class InvalidCredentialsError extends IdentityAccessError {
  constructor() {
    super(
      "IDENTITYACCESS_INVALID_CREDENTIALS",
      "Invalid credentials.",
      "credentials",
    );
  }
}

export class InvalidSessionError extends IdentityAccessError {
  constructor() {
    super(
      "IDENTITYACCESS_SESSION_INVALID",
      "The session is invalid, expired or revoked.",
      "session",
    );
  }
}

export class CsrfVerificationError extends IdentityAccessError {
  constructor() {
    super(
      "IDENTITYACCESS_CSRF_INVALID",
      "CSRF verification failed.",
      "csrfToken",
    );
  }
}

export class PolicyViolationError extends IdentityAccessError {
  constructor() {
    super(
      "IDENTITYACCESS_POLICY_VIOLATION",
      "The requested action is not allowed.",
      "authorization",
    );
  }
}

export const INTERNAL_IDENTITY_ROLES = Object.freeze([
  "administrator",
  "manager",
  "responsible",
  "executor",
  "initiator",
  "curator",
  "auditor",
  "viewer",
] as const);

export const CLIENT_IDENTITY_ROLES = Object.freeze([
  "client_administrator",
  "client_manager",
  "client_member",
  "client_viewer",
] as const);

export type InternalIdentityRole = (typeof INTERNAL_IDENTITY_ROLES)[number];
export type ClientIdentityRole = (typeof CLIENT_IDENTITY_ROLES)[number];
export type IdentityRole = InternalIdentityRole | ClientIdentityRole;
export type IdentityUserKind = "internal" | "client";

export const PROJECT_SCOPES = Object.freeze([
  "member",
  "manager",
  "responsible",
  "executor",
  "initiator",
  "curator",
] as const);
export type ProjectScope = (typeof PROJECT_SCOPES)[number];

export const IDENTITY_PERMISSIONS = Object.freeze([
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
export type IdentityPermission = (typeof IDENTITY_PERMISSIONS)[number];

export interface ProjectAssignment {
  readonly projectId: string;
  readonly scopes: readonly ProjectScope[];
}

export interface IdentityUserSeed {
  readonly id: string;
  readonly kind: IdentityUserKind;
  readonly employerId: string;
  readonly login: string;
  readonly passwordHash: string;
  readonly roles: readonly IdentityRole[];
  readonly permissions?: readonly IdentityPermission[];
  readonly projectAssignments?: readonly ProjectAssignment[];
  readonly disabled?: boolean;
  readonly accessVersion?: number;
}

export interface IdentityUserRecord extends IdentityUserSeed {
  readonly permissions: readonly IdentityPermission[];
  readonly projectAssignments: readonly ProjectAssignment[];
  readonly disabled: boolean;
  readonly accessVersion: number;
}

export interface IdentityActor {
  readonly id: string;
  readonly kind: IdentityUserKind;
  readonly employerId: string;
  readonly roles: readonly IdentityRole[];
  readonly permissions: readonly IdentityPermission[];
  readonly projectAssignments: readonly ProjectAssignment[];
}

export type AuthorizationResourceKind =
  | "task"
  | "project"
  | "user"
  | "payroll"
  | "rate";

export interface AuthorizationResourceRef {
  readonly kind: AuthorizationResourceKind;
  readonly id: string;
}

export interface AuthorizationResource extends AuthorizationResourceRef {
  readonly employerId: string;
  readonly projectId?: string;
  readonly responsibleId?: string;
  readonly executorIds?: readonly string[];
  readonly initiatorId?: string;
  readonly curatorIds?: readonly string[];
  readonly employeeId?: string;
}

export interface StoredIdentitySession {
  readonly tokenHash: string;
  readonly userId: string;
  readonly csrfTokenHash: string;
  readonly accessVersion: number;
  readonly createdAt: UtcTimestamp;
  readonly expiresAt: UtcTimestamp;
  readonly revokedAt: UtcTimestamp | null;
  readonly rotatedAt: UtcTimestamp | null;
  readonly rotatedFromTokenHash: string | null;
}

export interface SessionCreation {
  readonly session: StoredIdentitySession;
}

export interface SessionRotation {
  readonly currentTokenHash: string;
  readonly expectedUserId: string;
  readonly expectedAccessVersion: number;
  readonly replacement: SessionCreation;
  readonly rotatedAt: UtcTimestamp;
}

export interface SessionRevocation {
  readonly tokenHash: string;
  readonly expectedUserId: string;
  readonly revokedAt: UtcTimestamp;
}

export interface UserAccessUpdate {
  readonly userId: string;
  readonly roles?: readonly IdentityRole[];
  readonly permissions?: readonly IdentityPermission[];
  readonly projectAssignments?: readonly ProjectAssignment[];
  readonly disabled?: boolean;
  readonly changedAt: UtcTimestamp;
}

/** Driver-neutral persistence boundary; a PostgreSQL adapter can implement this contract later. */
export interface IdentityRepository {
  readonly findUserByLogin: (input: {
    readonly kind: IdentityUserKind;
    readonly employerId: string;
    readonly login: string;
  }) => Promise<IdentityUserRecord | null>;
  readonly findUserById: (userId: string) => Promise<IdentityUserRecord | null>;
  readonly findResource: (
    ref: AuthorizationResourceRef,
  ) => Promise<AuthorizationResource | null>;
  readonly findSessionByTokenHash: (
    tokenHash: string,
  ) => Promise<StoredIdentitySession | null>;
  readonly createSession: (creation: SessionCreation) => Promise<void>;
  readonly rotateSession: (rotation: SessionRotation) => Promise<boolean>;
  readonly revokeSession: (revocation: SessionRevocation) => Promise<boolean>;
  readonly updateUserAccess: (update: UserAccessUpdate) => Promise<void>;
}

export interface IdentityLogger {
  readonly info: (message: string) => void;
  readonly warn?: (message: string) => void;
  readonly error?: (message: string) => void;
}

export interface AuthenticateInput {
  readonly kind: IdentityUserKind;
  readonly employerId: string;
  readonly login: string;
  readonly password: string;
}

export interface AuthenticatedSession {
  /** Raw bearer token returned only at issuance/rotation; the repository stores only its hash. */
  readonly token: string;
  /** Raw CSRF token returned only at issuance/rotation; the repository stores only its hash. */
  readonly csrfToken: string;
  readonly expiresAt: UtcTimestamp;
  readonly actor: IdentityActor;
}

export interface SessionTokenInput {
  readonly token: string;
}

export interface SessionMutationInput extends SessionTokenInput {
  readonly csrfToken: string;
}

export interface AuthorizeInput extends SessionTokenInput {
  readonly permission: IdentityPermission;
  readonly resource: AuthorizationResourceRef;
  readonly csrfToken?: string;
}

export interface AuthorizationResult {
  readonly allowed: true;
  readonly actor: IdentityActor;
  readonly permission: IdentityPermission;
  readonly resource: AuthorizationResource;
}

export interface ApiDtoProjectionInput extends AuthorizeInput {
  readonly data: unknown;
  /** Optional top-level allowlist. It can narrow output, never override sensitive-field policy. */
  readonly fields?: readonly string[];
}

export type ApiDto = Readonly<Record<string, unknown>>;

export interface CreateIdentityAccessOptions {
  readonly repository: IdentityRepository;
  readonly clock: Clock;
  readonly sessionTtl?: number;
  readonly logger?: IdentityLogger;
  /** Trusted test/deployment seam; defaults to strict Argon2id verifyPassword. */
  readonly passwordVerifier?: (
    encodedHash: unknown,
    password: unknown,
  ) => Promise<boolean>;
}

export interface IdentityAccess {
  readonly policyEngine: PolicyEngine;
  readonly authenticate: (input: AuthenticateInput) => Promise<AuthenticatedSession>;
  readonly authorize: (input: AuthorizeInput) => Promise<AuthorizationResult>;
  readonly rotateSession: (input: SessionMutationInput) => Promise<AuthenticatedSession>;
  readonly revokeSession: (input: SessionMutationInput) => Promise<void>;
  readonly verifyCsrf: (input: SessionMutationInput) => Promise<IdentityActor>;
  readonly projectApiDto: (input: ApiDtoProjectionInput) => Promise<ApiDto>;
}

export const IDENTITY_ACCESS_LOG_MARKERS = Object.freeze({
  verifyCredentials:
    "[IdentityAccess][authenticate][BLOCK_VERIFY_CREDENTIALS]",
  authorize: "[IdentityAccess][PolicyEngine][BLOCK_AUTHORIZE]",
});

const ARGON2_OPTIONS = Object.freeze({
  type: argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
});
// Valid PHC-shaped Argon2id value with the production work factors. Its digest is
// intentionally non-matching; it supplies verification work without identifying a user.
const DUMMY_ARGON2ID_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const DEFAULT_SESSION_TTL_SECONDS = 28_800;
const MAX_SESSION_TTL_SECONDS = 2_592_000;
const TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const FIELD_NAME_PATTERN = /^[\p{L}_][\p{L}\p{N}_]{0,127}$/u;
const MAX_PASSWORD_LENGTH = 1_024;
const MAX_PROJECTION_DEPTH = 24;
const MAX_PROJECTION_NODES = 10_000;

function failInvalid(field: string, requirement: string): never {
  throw new IdentityAccessError(
    "IDENTITYACCESS_INVALID_INPUT",
    `${field} ${requirement}`,
    field,
  );
}

function unavailable(): never {
  throw new IdentityAccessError(
    "IDENTITYACCESS_UNAVAILABLE",
    "The identity service is unavailable.",
  );
}

function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    failInvalid(field, "must be an object.");
  }
  return value as Record<string, unknown>;
}

function requireBoundedString(
  value: unknown,
  field: string,
  maxLength = 256,
): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/.test(value) ||
    value.length > maxLength
  ) {
    failInvalid(
      field,
      "must be a non-empty bounded string without surrounding whitespace or control characters.",
    );
  }
  return value;
}

function requireNonNegativeInteger(
  value: unknown,
  field: string,
  maximum = Number.MAX_SAFE_INTEGER,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > maximum
  ) {
    failInvalid(field, `must be a safe non-negative integer no greater than ${maximum}.`);
  }
  return value;
}

function requireKind(value: unknown): IdentityUserKind {
  if (value !== "internal" && value !== "client") {
    failInvalid("kind", "must be internal or client.");
  }
  return value;
}

function requireResourceKind(value: unknown): AuthorizationResourceKind {
  if (
    value !== "task" &&
    value !== "project" &&
    value !== "user" &&
    value !== "payroll" &&
    value !== "rate"
  ) {
    failInvalid("resource.kind", "is not a supported authorization resource kind.");
  }
  return value;
}

function requireRole(value: unknown, kind: IdentityUserKind): IdentityRole {
  const allowed = kind === "internal"
    ? INTERNAL_IDENTITY_ROLES
    : CLIENT_IDENTITY_ROLES;
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    failInvalid("roles", `contains a role that is not valid for a ${kind} user.`);
  }
  return value as IdentityRole;
}

function requirePermission(value: unknown): IdentityPermission {
  if (
    typeof value !== "string" ||
    !(IDENTITY_PERMISSIONS as readonly string[]).includes(value)
  ) {
    failInvalid("permissions", "contains an unknown permission.");
  }
  return value as IdentityPermission;
}

function immutableStringList<TValue extends string>(
  value: unknown,
  field: string,
  validate: (entry: unknown) => TValue,
): readonly TValue[] {
  if (!Array.isArray(value)) {
    failInvalid(field, "must be an array.");
  }
  const seen = new Set<string>();
  const result = value.map((entry) => {
    const validated = validate(entry);
    if (seen.has(validated)) {
      failInvalid(field, "must not contain duplicates.");
    }
    seen.add(validated);
    return validated;
  });
  return Object.freeze(result);
}

function immutableAssignments(
  value: unknown,
  field = "projectAssignments",
): readonly ProjectAssignment[] {
  if (!Array.isArray(value)) {
    failInvalid(field, "must be an array.");
  }
  const seen = new Set<string>();
  const result = value.map((entry, index) => {
    const record = requireRecord(entry, `${field}[${index}]`);
    const projectId = requireBoundedString(
      record.projectId,
      `${field}[${index}].projectId`,
    );
    if (seen.has(projectId)) {
      failInvalid(field, "must not contain duplicate project ids.");
    }
    seen.add(projectId);
    const scopes = immutableStringList(
      record.scopes,
      `${field}[${index}].scopes`,
      (scope): ProjectScope => {
        if (
          typeof scope !== "string" ||
          !(PROJECT_SCOPES as readonly string[]).includes(scope)
        ) {
          failInvalid(`${field}[${index}].scopes`, "contains an unknown project scope.");
        }
        return scope as ProjectScope;
      },
    );
    if (scopes.length === 0) {
      failInvalid(`${field}[${index}].scopes`, "must contain at least one scope.");
    }
    return Object.freeze({ projectId, scopes });
  });
  return Object.freeze(result);
}

function normalizeUser(
  value: unknown,
  field: string,
  forcedKind?: IdentityUserKind,
): IdentityUserRecord {
  const record = requireRecord(value, field);
  const kind = forcedKind ?? requireKind(record.kind);
  const roles = immutableStringList(record.roles, `${field}.roles`, (role) =>
    requireRole(role, kind));
  if (roles.length === 0) {
    failInvalid(`${field}.roles`, "must contain at least one role.");
  }
  const permissions = immutableStringList(
    record.permissions ?? [],
    `${field}.permissions`,
    requirePermission,
  );
  const projectAssignments = immutableAssignments(
    record.projectAssignments ?? [],
    `${field}.projectAssignments`,
  );
  const disabled = record.disabled ?? false;
  if (typeof disabled !== "boolean") {
    failInvalid(`${field}.disabled`, "must be a boolean.");
  }
  const accessVersion = record.accessVersion === undefined
    ? 1
    : requireNonNegativeInteger(record.accessVersion, `${field}.accessVersion`);
  const passwordHash = requireBoundedString(
    record.passwordHash,
    `${field}.passwordHash`,
    4_096,
  );
  return Object.freeze({
    id: requireBoundedString(record.id, `${field}.id`),
    kind,
    employerId: requireBoundedString(record.employerId, `${field}.employerId`),
    login: requireBoundedString(record.login, `${field}.login`),
    passwordHash,
    roles,
    permissions,
    projectAssignments,
    disabled,
    accessVersion,
  });
}

function actorFromUser(user: IdentityUserRecord): IdentityActor {
  const permissions = IDENTITY_PERMISSIONS.filter((permission) =>
    user.permissions.includes(permission) ||
    user.roles.some((role) => {
      const grants: readonly IdentityPermission[] | undefined = ROLE_PERMISSIONS[role];
      return grants !== undefined && grants.includes(permission);
    }));
  return Object.freeze({
    id: user.id,
    kind: user.kind,
    employerId: user.employerId,
    roles: Object.freeze([...user.roles]),
    permissions: Object.freeze(permissions),
    projectAssignments: Object.freeze(user.projectAssignments.map((assignment) =>
      Object.freeze({
        projectId: assignment.projectId,
        scopes: Object.freeze([...assignment.scopes]),
      }))),
  });
}

function normalizeResource(value: unknown, field: string): AuthorizationResource {
  const record = requireRecord(value, field);
  const executorIds = record.executorIds === undefined
    ? Object.freeze([])
    : immutableStringList(record.executorIds, `${field}.executorIds`, (entry) =>
      requireBoundedString(entry, `${field}.executorIds[]`));
  const curatorIds = record.curatorIds === undefined
    ? Object.freeze([])
    : immutableStringList(record.curatorIds, `${field}.curatorIds`, (entry) =>
      requireBoundedString(entry, `${field}.curatorIds[]`));
  return Object.freeze({
    kind: requireResourceKind(record.kind),
    id: requireBoundedString(record.id, `${field}.id`),
    employerId: requireBoundedString(record.employerId, `${field}.employerId`),
    ...(record.projectId === undefined
      ? {}
      : { projectId: requireBoundedString(record.projectId, `${field}.projectId`) }),
    ...(record.responsibleId === undefined
      ? {}
      : { responsibleId: requireBoundedString(record.responsibleId, `${field}.responsibleId`) }),
    executorIds,
    ...(record.initiatorId === undefined
      ? {}
      : { initiatorId: requireBoundedString(record.initiatorId, `${field}.initiatorId`) }),
    curatorIds,
    ...(record.employeeId === undefined
      ? {}
      : { employeeId: requireBoundedString(record.employeeId, `${field}.employeeId`) }),
  });
}

function normalizeSession(value: unknown, field: string): StoredIdentitySession {
  const record = requireRecord(value, field);
  const tokenHash = requireBoundedString(record.tokenHash, `${field}.tokenHash`, 64);
  const csrfTokenHash = requireBoundedString(
    record.csrfTokenHash,
    `${field}.csrfTokenHash`,
    64,
  );
  if (!HASH_PATTERN.test(tokenHash) || !HASH_PATTERN.test(csrfTokenHash)) {
    failInvalid(field, "must contain lowercase SHA-256 token hashes only.");
  }
  const nullableHash = (entry: unknown, entryField: string): string | null => {
    if (entry === null) {
      return null;
    }
    const result = requireBoundedString(entry, entryField, 64);
    if (!HASH_PATTERN.test(result)) {
      failInvalid(entryField, "must be a lowercase SHA-256 hash.");
    }
    return result;
  };
  const nullableTimestamp = (entry: unknown): UtcTimestamp | null =>
    entry === null ? null : toUtcTimestamp(entry);
  return Object.freeze({
    tokenHash,
    userId: requireBoundedString(record.userId, `${field}.userId`),
    csrfTokenHash,
    accessVersion: requireNonNegativeInteger(
      record.accessVersion,
      `${field}.accessVersion`,
    ),
    createdAt: toUtcTimestamp(record.createdAt),
    expiresAt: toUtcTimestamp(record.expiresAt),
    revokedAt: nullableTimestamp(record.revokedAt),
    rotatedAt: nullableTimestamp(record.rotatedAt),
    rotatedFromTokenHash: nullableHash(
      record.rotatedFromTokenHash,
      `${field}.rotatedFromTokenHash`,
    ),
  });
}

function cloneUser(user: IdentityUserRecord): IdentityUserRecord {
  return normalizeUser(user, "repository user", user.kind);
}

function cloneResource(resource: AuthorizationResource): AuthorizationResource {
  return normalizeResource(resource, "repository resource");
}

function currentTimestamp(clock: Clock): UtcTimestamp {
  try {
    return toUtcTimestamp(clock.now());
  } catch {
    failInvalid("clock", "must return a valid Date or canonical UTC timestamp.");
  }
}

function addSeconds(timestamp: UtcTimestamp, seconds: number): UtcTimestamp {
  return toUtcTimestamp(new Date(new Date(timestamp).getTime() + seconds * 1_000));
}

function resolveClock(value: unknown): Clock {
  const record = requireRecord(value, "clock");
  if (typeof record.now !== "function") {
    failInvalid("clock", "must provide a now() function.");
  }
  return Object.freeze({ now: (record.now as Clock["now"]).bind(value) });
}

function resolveLogger(value: unknown): IdentityLogger {
  if (value === undefined) {
    return Object.freeze({ info: () => undefined });
  }
  const record = requireRecord(value, "logger");
  if (typeof record.info !== "function") {
    failInvalid("logger", "must provide an info(message) function.");
  }
  if (
    (record.warn !== undefined && typeof record.warn !== "function") ||
    (record.error !== undefined && typeof record.error !== "function")
  ) {
    failInvalid("logger", "warn and error must be functions when supplied.");
  }
  return value as IdentityLogger;
}

function validateRepository(value: unknown): IdentityRepository {
  const record = requireRecord(value, "repository");
  const methods = [
    "findUserByLogin",
    "findUserById",
    "findResource",
    "findSessionByTokenHash",
    "createSession",
    "rotateSession",
    "revokeSession",
    "updateUserAccess",
  ] as const;
  for (const method of methods) {
    if (typeof record[method] !== "function") {
      failInvalid("repository", `must provide ${method}().`);
    }
  }
  return value as IdentityRepository;
}

function logSafely(
  logger: IdentityLogger,
  level: "info" | "warn" | "error",
  message: string,
): void {
  try {
    logger[level]?.(message);
  } catch {
    // Logging cannot change authentication or authorization state.
  }
}

function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function newToken(): string {
  return randomBytes(TOKEN_BYTES).toString("base64url");
}

function isRawToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN_PATTERN.test(value);
}

function hashesEqual(left: string, right: string): boolean {
  if (!HASH_PATTERN.test(left) || !HASH_PATTERN.test(right)) {
    return false;
  }
  return timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

// START_CONTRACT: hashPassword
// INPUTS: A non-empty password of at most 1024 UTF-16 code units; it is never trimmed or logged.
// OUTPUTS: A salted Argon2id encoded hash using explicit memory, time and parallelism parameters.
// ERRORS: IDENTITYACCESS_INVALID_INPUT for malformed passwords; hashing backend failures are generic unavailable errors.
// END_CONTRACT: hashPassword
// START_BLOCK_HASH_PASSWORD
export async function hashPassword(password: unknown): Promise<string> {
  if (
    typeof password !== "string" ||
    password.length === 0 ||
    password.length > MAX_PASSWORD_LENGTH
  ) {
    failInvalid(
      "password",
      `must be a non-empty string no longer than ${MAX_PASSWORD_LENGTH} characters.`,
    );
  }
  try {
    return await hash(password, ARGON2_OPTIONS);
  } catch {
    unavailable();
  }
}
// END_BLOCK_HASH_PASSWORD

// START_CONTRACT: verifyPassword
// INPUTS: An encoded Argon2id hash and candidate password.
// OUTPUTS: True only for a valid Argon2id verification; non-Argon2id variants, malformed hashes and backend failures return false.
// ERRORS: Unsupported variants fail closed before backend verification; no credential details or backend errors are exposed.
// END_CONTRACT: verifyPassword
// START_BLOCK_VERIFY_PASSWORD
export async function verifyPassword(
  encodedHash: unknown,
  password: unknown,
): Promise<boolean> {
  if (
    typeof encodedHash !== "string" ||
    !encodedHash.startsWith("$argon2id$") ||
    encodedHash.length > 4_096 ||
    typeof password !== "string" ||
    password.length > MAX_PASSWORD_LENGTH
  ) {
    return false;
  }
  try {
    return await verify(encodedHash, password);
  } catch {
    return false;
  }
}
// END_BLOCK_VERIFY_PASSWORD

const ROLE_PERMISSIONS = Object.freeze({
    administrator: Object.freeze([...IDENTITY_PERMISSIONS]),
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
    ]),
    responsible: Object.freeze(["task:read", "task:update", "task:comment"]),
    executor: Object.freeze(["task:read", "task:update", "task:comment"]),
    initiator: Object.freeze(["task:read", "task:comment"]),
    curator: Object.freeze([
      "task:read",
      "task:update",
      "task:comment",
      "internalComment:read",
    ]),
    auditor: Object.freeze([
      "task:read",
      "project:read",
      "payroll:read",
      "rate:read",
      "taxId:read",
      "internalComment:read",
    ]),
    viewer: Object.freeze(["task:read", "project:read"]),
    client_administrator: Object.freeze([
      "task:read",
      "task:create",
      "task:comment",
      "project:read",
    ]),
    client_manager: Object.freeze([
      "task:read",
      "task:create",
      "task:comment",
      "project:read",
    ]),
    client_member: Object.freeze([
      "task:read",
      "task:create",
      "task:comment",
      "project:read",
    ]),
    client_viewer: Object.freeze(["task:read", "project:read"]),
  } satisfies Record<IdentityRole, readonly IdentityPermission[]>);

export type AuthorizationDenialReason =
  | "default-deny"
  | "permission"
  | "tenant"
  | "project"
  | "scope"
  | "resource";

export type PolicyDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: AuthorizationDenialReason };

export interface PolicyEvaluationInput {
  readonly actor: IdentityActor;
  readonly permission: IdentityPermission;
  readonly resource?: AuthorizationResource;
}

function actorHasPermission(
  actor: IdentityActor,
  permission: IdentityPermission,
): boolean {
  if (!(IDENTITY_PERMISSIONS as readonly string[]).includes(permission)) {
    return false;
  }
  if (actor.permissions.includes(permission)) {
    return true;
  }
  return actor.roles.some((role) => {
    const grants: readonly IdentityPermission[] | undefined = ROLE_PERMISSIONS[role];
    return grants !== undefined && grants.includes(permission);
  });
}

function assignedProject(
  actor: IdentityActor,
  projectId: string,
): ProjectAssignment | undefined {
  return actor.projectAssignments.find((assignment) =>
    assignment.projectId === projectId);
}

function roleScopeSatisfied(
  actor: IdentityActor,
  assignment: ProjectAssignment,
  resource: AuthorizationResource,
): boolean {
  if (actor.roles.includes("administrator")) {
    return true;
  }
  if (actor.roles.includes("manager") && assignment.scopes.includes("manager")) {
    return true;
  }
  if (actor.roles.includes("viewer") || actor.roles.includes("auditor")) {
    return assignment.scopes.length > 0;
  }
  if (
    actor.roles.includes("responsible") &&
    assignment.scopes.includes("responsible") &&
    resource.responsibleId === actor.id
  ) {
    return true;
  }
  if (
    actor.roles.includes("executor") &&
    assignment.scopes.includes("executor") &&
    resource.executorIds?.includes(actor.id) === true
  ) {
    return true;
  }
  if (
    actor.roles.includes("initiator") &&
    assignment.scopes.includes("initiator") &&
    resource.initiatorId === actor.id
  ) {
    return true;
  }
  if (
    actor.roles.includes("curator") &&
    assignment.scopes.includes("curator") &&
    resource.curatorIds?.includes(actor.id) === true
  ) {
    return true;
  }
  return false;
}

function expectedResourceKind(permission: IdentityPermission): AuthorizationResourceKind {
  if (permission.startsWith("task:")) {
    return "task";
  }
  if (permission.startsWith("project:")) {
    return "project";
  }
  if (permission === "user:manage") {
    return "user";
  }
  if (permission === "payroll:read" || permission === "taxId:read") {
    return "payroll";
  }
  return "rate";
}

// START_CONTRACT: PolicyEngine
// INPUTS: Trusted repository-derived actors, allowlisted permissions and authoritative resources.
// OUTPUTS: Explicit allow/default-deny decisions; no browser role, tenant, assignment or visibility claims are accepted.
// ERRORS: Evaluation returns a denial reason; IdentityAccess converts every denial to one generic policy error.
// END_CONTRACT: PolicyEngine
// START_BLOCK_AUTHORIZE
export class PolicyEngine {
  // START_CONTRACT: PolicyEngine.authorize
  // INPUTS: Actor state loaded for this request, one known permission and a repository-loaded resource.
  // OUTPUTS: Allowed only after RBAC, employer, project and applicable manager/responsible/executor/initiator/curator checks pass.
  // ERRORS: Unknown permissions, missing resources and every unmet scope return allowed=false.
  // END_CONTRACT: PolicyEngine.authorize
  authorize(input: PolicyEvaluationInput, logger?: IdentityLogger): PolicyDecision {
    const record = requireRecord(input, "policy");
    const actor = record.actor as IdentityActor;
    const permission = record.permission as IdentityPermission;
    const resource = record.resource as AuthorizationResource | undefined;
    let decision: PolicyDecision = { allowed: false, reason: "default-deny" };

    if (
      actor === null ||
      typeof actor !== "object" ||
      !Array.isArray(actor.roles) ||
      !Array.isArray(actor.permissions) ||
      !Array.isArray(actor.projectAssignments) ||
      resource === undefined
    ) {
      logSafely(
        logger ?? { info: () => undefined },
        "info",
        `${IDENTITY_ACCESS_LOG_MARKERS.authorize} Authorization evaluation completed.`,
      );
      return Object.freeze(decision);
    }
    if (!(IDENTITY_PERMISSIONS as readonly string[]).includes(permission)) {
      decision = { allowed: false, reason: "default-deny" };
    } else if (!actorHasPermission(actor, permission)) {
      decision = { allowed: false, reason: "permission" };
    } else if (resource.employerId !== actor.employerId) {
      decision = { allowed: false, reason: "tenant" };
    } else if (permission === "task:create" && actor.kind === "internal") {
      // Internal creation requires a project-manager scope, not mere membership.
      // Administrator is an explicit exception after the tenant check above.
      if (resource.kind !== "project") {
        decision = { allowed: false, reason: "resource" };
      } else {
        const assignment = assignedProject(actor, resource.id);
        if (actor.roles.includes("administrator")) {
          decision = { allowed: true };
        } else if (
          actor.roles.includes("manager") &&
          assignment?.scopes.includes("manager") === true
        ) {
          decision = { allowed: true };
        } else {
          decision = assignment === undefined
            ? { allowed: false, reason: "project" }
            : { allowed: false, reason: "scope" };
        }
      }
    } else if (permission === "task:create" && resource.kind === "project") {
      decision = assignedProject(actor, resource.id) === undefined
        ? { allowed: false, reason: "project" }
        : { allowed: true };
    } else if (resource.kind !== expectedResourceKind(permission)) {
      decision = { allowed: false, reason: "resource" };
    } else if (
      (permission.startsWith("task:") || permission.startsWith("project:")) &&
      (typeof resource.projectId !== "string" || resource.projectId.length === 0)
    ) {
      decision = { allowed: false, reason: "project" };
    } else if (actor.kind === "client") {
      // No client role bypasses employer/project assignment, including client_administrator.
      decision = assignedProject(actor, resource.projectId ?? "") === undefined
        ? { allowed: false, reason: "project" }
        : { allowed: true };
    } else if (
      actor.roles.includes("administrator") ||
      permission === "user:manage" ||
      permission === "payroll:read" ||
      permission === "rate:read" ||
      permission === "taxId:read"
    ) {
      decision = { allowed: true };
    } else {
      const assignment = assignedProject(actor, resource.projectId ?? "");
      decision = assignment === undefined
        ? { allowed: false, reason: "project" }
        : roleScopeSatisfied(actor, assignment, resource)
          ? { allowed: true }
          : { allowed: false, reason: "scope" };
    }

    logSafely(
      logger ?? { info: () => undefined },
      "info",
      `${IDENTITY_ACCESS_LOG_MARKERS.authorize} Authorization evaluation completed.`,
    );
    return Object.freeze(decision);
  }
}
// END_BLOCK_AUTHORIZE

type SensitiveFieldCategory =
  | "payroll"
  | "rates"
  | "taxIds"
  | "internalComments"
  | "personalData"
  | "secretReferences";

const SECRET_FIELD_WORDS: ReadonlySet<string> = new Set([
  "password",
  "passwd",
  "pwd",
  "secret",
  "credential",
  "credentials",
  "token",
  "tokens",
  "пароль",
  "пароля",
  "пароли",
  "паролей",
  "секрет",
  "секрета",
  "секреты",
  "токен",
  "токена",
  "токены",
]);
const PAYROLL_FIELD_WORDS: ReadonlySet<string> = new Set([
  "payroll",
  "salary",
  "wage",
  "wages",
  "earnings",
  "deductions",
  "compensation",
  "bonus",
  "bonuses",
  "premium",
  "premiums",
  "оклад",
  "оклада",
  "зарплата",
  "зарплаты",
  "зарплату",
  "бонус",
  "бонуса",
  "бонусы",
  "премия",
  "премии",
  "премию",
  "премией",
  "премиальный",
]);
const RATE_FIELD_WORDS: ReadonlySet<string> = new Set([
  "rate",
  "rates",
  "ставка",
  "ставки",
  "ставок",
  "ставке",
  "ставку",
]);
const TAX_ID_FIELD_WORDS: ReadonlySet<string> = new Set([
  "tin",
  "inn",
  "kpp",
  "ssn",
  "ein",
  "itin",
  "ogrn",
  "ogrnip",
  "snils",
  "инн",
  "кпп",
  "огрн",
  "огрнип",
  "снилс",
]);
const INTERNAL_FIELD_WORDS: ReadonlySet<string> = new Set([
  "internal",
  "private",
  "внутренний",
  "внутренняя",
  "внутреннее",
  "внутренние",
  "внутреннего",
  "внутренней",
]);
const COMMENT_FIELD_WORDS: ReadonlySet<string> = new Set([
  "comment",
  "comments",
  "note",
  "notes",
  "комментарий",
  "комментарии",
  "комментария",
  "комментариев",
  "заметка",
  "заметки",
  "заметок",
]);
const PERSONAL_FIELD_WORDS: ReadonlySet<string> = new Set([
  "passport",
  "address",
  "phone",
  "telephone",
  "email",
  "mail",
  "паспорт",
  "паспорта",
  "адрес",
  "адреса",
  "телефон",
  "телефона",
  "почта",
  "почты",
]);

function hasAnyFieldWord(
  words: readonly string[],
  candidates: ReadonlySet<string>,
): boolean {
  return words.some((word) => candidates.has(word));
}

function normalizedFieldName(field: string): string {
  return field.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
}

function fieldWords(field: string): readonly string[] {
  return field
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);
}

function sensitiveFieldCategory(field: string): SensitiveFieldCategory | undefined {
  const normalized = normalizedFieldName(field);
  const words = fieldWords(field);
  if (
    normalized.includes("password") ||
    normalized.includes("secret") ||
    normalized.includes("credential") ||
    normalized.includes("apikey") ||
    normalized.includes("privatekey") ||
    normalized.includes("encryptionkey") ||
    normalized.includes("token") ||
    normalized.includes("парол") ||
    normalized.includes("секрет") ||
    normalized.includes("токен") ||
    hasAnyFieldWord(words, SECRET_FIELD_WORDS) ||
    (words.includes("api") && words.includes("key")) ||
    (words.includes("private") && words.includes("key")) ||
    (words.includes("encryption") && words.includes("key")) ||
    normalized === "authorization" ||
    normalized === "cookie" ||
    normalized === "setcookie"
  ) {
    return "secretReferences";
  }
  if (
    normalized.startsWith("passport") ||
    normalized.endsWith("passport") ||
    normalized.startsWith("address") ||
    normalized.endsWith("address") ||
    normalized.startsWith("phone") ||
    normalized.endsWith("phone") ||
    normalized.startsWith("email") ||
    normalized.endsWith("email") ||
    normalized === "mail" ||
    normalized === "webmail" ||
    normalized.startsWith("паспорт") ||
    normalized.startsWith("адрес") ||
    normalized.startsWith("телефон") ||
    normalized.startsWith("почта") ||
    normalized.endsWith("почта") ||
    hasAnyFieldWord(words, PERSONAL_FIELD_WORDS)
  ) {
    return "personalData";
  }
  if (
    normalized.startsWith("payroll") ||
    normalized.endsWith("payroll") ||
    normalized === "salary" ||
    normalized === "wage" ||
    normalized === "wages" ||
    normalized === "grosspay" ||
    normalized === "netpay" ||
    normalized === "earnings" ||
    normalized === "deductions" ||
    normalized === "compensation" ||
    normalized.includes("оклад") ||
    normalized.includes("зарплат") ||
    normalized.includes("бонус") ||
    normalized.includes("преми") ||
    hasAnyFieldWord(words, PAYROLL_FIELD_WORDS) ||
    (words.includes("pay") && (words.includes("gross") || words.includes("net")))
  ) {
    return "payroll";
  }
  if (
    normalized.startsWith("rate") ||
    normalized.endsWith("rate") ||
    normalized === "rates" ||
    normalized.startsWith("ставк") ||
    hasAnyFieldWord(words, RATE_FIELD_WORDS)
  ) {
    return "rates";
  }
  if (
    normalized === "tin" ||
    normalized === "inn" ||
    normalized === "kpp" ||
    normalized === "ssn" ||
    normalized === "ein" ||
    normalized === "itin" ||
    normalized === "ogrn" ||
    normalized === "ogrnip" ||
    normalized === "snils" ||
    normalized.endsWith("taxid") ||
    normalized.endsWith("taxids") ||
    normalized.endsWith("taxnumber") ||
    normalized.endsWith("taxpayerid") ||
    normalized === "socialsecuritynumber" ||
    hasAnyFieldWord(words, TAX_ID_FIELD_WORDS) ||
    (words.includes("tax") && words.some((word) =>
      word === "id" ||
      word === "ids" ||
      word === "number" ||
      word === "identifier" ||
      word === "taxpayer")) ||
    ((words.includes("налог") ||
      words.includes("налоговый") ||
      words.includes("налоговая")) && words.some((word) =>
        word === "номер" ||
        word === "идентификатор"))
  ) {
    return "taxIds";
  }
  if (
    ((normalized.includes("internal") ||
      normalized.includes("private") ||
      normalized.includes("внутрен")) &&
      (normalized.includes("comment") ||
        normalized.includes("note") ||
        normalized.includes("комментар") ||
        normalized.includes("замет"))) ||
    (hasAnyFieldWord(words, INTERNAL_FIELD_WORDS) &&
      hasAnyFieldWord(words, COMMENT_FIELD_WORDS))
  ) {
    return "internalComments";
  }
  return undefined;
}

function mayReadSensitiveField(
  category: SensitiveFieldCategory,
  actor: IdentityActor,
): boolean {
  if (
    actor.kind === "client" ||
    category === "secretReferences" ||
    category === "personalData"
  ) {
    return false;
  }
  const requiredPermission: IdentityPermission | undefined =
    category === "payroll"
      ? "payroll:read"
      : category === "rates"
        ? "rate:read"
        : category === "taxIds"
          ? "taxId:read"
          : category === "internalComments"
            ? "internalComment:read"
            : undefined;
  return requiredPermission !== undefined && actorHasPermission(actor, requiredPermission);
}

function projectionFields(value: unknown): ReadonlySet<string> | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    failInvalid("fields", "must be an array of top-level field names.");
  }
  const fields = new Set<string>();
  for (const field of value) {
    if (typeof field !== "string" || !FIELD_NAME_PATTERN.test(field)) {
      failInvalid("fields", "contains an invalid top-level field name.");
    }
    fields.add(field);
  }
  return fields;
}

function defineDtoField(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: false,
  });
}

function projectDtoValue(
  value: unknown,
  actor: IdentityActor,
  ancestors: Set<object>,
  depth: number,
  budget: { nodes: number },
): unknown {
  budget.nodes += 1;
  if (budget.nodes > MAX_PROJECTION_NODES) {
    failInvalid("data", "contains too many values to project safely.");
  }
  if (depth > MAX_PROJECTION_DEPTH) {
    failInvalid("data", "is nested too deeply to project safely.");
  }
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      failInvalid("data", "must not contain NaN or Infinity.");
    }
    return value;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (value instanceof Date) {
    return toUtcTimestamp(value);
  }
  if (typeof value !== "object") {
    return undefined;
  }
  if (ancestors.has(value)) {
    failInvalid("data", "must not contain circular references.");
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((entry) =>
        projectDtoValue(entry, actor, ancestors, depth + 1, budget));
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      failInvalid("data", "must contain only plain objects, arrays and JSON scalar values.");
    }
    const source = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(source)) {
      const category = sensitiveFieldCategory(key);
      if (category !== undefined && !mayReadSensitiveField(category, actor)) {
        continue;
      }
      const projected = projectDtoValue(
        source[key],
        actor,
        ancestors,
        depth + 1,
        budget,
      );
      if (projected !== undefined) {
        defineDtoField(result, key, projected);
      }
    }
    if (Object.keys(source).length > 0 && Object.keys(result).length === 0) {
      return undefined;
    }
    return result;
  } finally {
    ancestors.delete(value);
  }
}

// START_CONTRACT: projectApiData
// INPUTS: A trusted repository-derived actor, plain domain DTO data and an optional top-level field allowlist.
// OUTPUTS: A new recursive API-safe DTO; secret references are always removed and sensitive fields require explicit server permission.
// ERRORS: IDENTITYACCESS_INVALID_INPUT for malformed allowlists, non-plain objects, cycles, excessive depth or non-finite numbers.
// END_CONTRACT: projectApiData
// START_BLOCK_REDACT_FIELDS
export function projectApiData(
  actor: IdentityActor,
  data: unknown,
  fields?: unknown,
): ApiDto {
  const source = requireRecord(data, "data");
  const allowedFields = projectionFields(fields);
  const projectedValue = projectDtoValue(
    source,
    actor,
    new Set<object>(),
    0,
    { nodes: 0 },
  );
  const projected = projectedValue === undefined
    ? {}
    : projectedValue as Record<string, unknown>;
  if (allowedFields === undefined) {
    return Object.freeze(projected);
  }
  const result: Record<string, unknown> = {};
  for (const field of allowedFields) {
    if (Object.hasOwn(projected, field)) {
      defineDtoField(result, field, projected[field]);
    }
  }
  return Object.freeze(result);
}
// END_BLOCK_REDACT_FIELDS

interface ResolvedSession {
  readonly session: StoredIdentitySession;
  readonly user: IdentityUserRecord;
  readonly actor: IdentityActor;
}

class DefaultIdentityAccess implements IdentityAccess {
  readonly policyEngine: PolicyEngine;

  constructor(
    private readonly repository: IdentityRepository,
    private readonly clock: Clock,
    private readonly sessionTtlSeconds: number,
    private readonly logger: IdentityLogger,
    private readonly passwordVerifier: (
      encodedHash: unknown,
      password: unknown,
    ) => Promise<boolean>,
  ) {
    this.policyEngine = new PolicyEngine();
  }

  private async resolveSession(
    rawToken: unknown,
    now: UtcTimestamp,
  ): Promise<ResolvedSession> {
    if (!isRawToken(rawToken)) {
      throw new InvalidSessionError();
    }
    let session: StoredIdentitySession | null;
    let user: IdentityUserRecord | null;
    try {
      session = await this.repository.findSessionByTokenHash(hashToken(rawToken));
      if (session === null) {
        throw new InvalidSessionError();
      }
      user = await this.repository.findUserById(session.userId);
    } catch (error) {
      if (error instanceof IdentityAccessError) {
        throw error;
      }
      unavailable();
    }
    if (
      session === null ||
      user === null ||
      user.disabled ||
      user.accessVersion !== session.accessVersion ||
      session.revokedAt !== null ||
      session.rotatedAt !== null ||
      new Date(session.expiresAt).getTime() <= new Date(now).getTime() ||
      new Date(session.createdAt).getTime() > new Date(now).getTime()
    ) {
      throw new InvalidSessionError();
    }
    return Object.freeze({ session, user, actor: actorFromUser(user) });
  }

  private assertCsrf(session: StoredIdentitySession, rawCsrfToken: unknown): void {
    if (!isRawToken(rawCsrfToken)) {
      throw new CsrfVerificationError();
    }
    if (!hashesEqual(session.csrfTokenHash, hashToken(rawCsrfToken))) {
      throw new CsrfVerificationError();
    }
  }

  private sessionDto(
    token: string,
    csrfToken: string,
    expiresAt: UtcTimestamp,
    actor: IdentityActor,
  ): AuthenticatedSession {
    return Object.freeze({ token, csrfToken, expiresAt, actor });
  }

  // START_CONTRACT: IdentityAccess.authenticate
  // INPUTS: Kind, employer, login and password; no caller-provided roles, tenant claims or session state.
  // OUTPUTS: A new revocable session with raw bearer/CSRF tokens and a secret-free actor DTO after comparable Argon2id verification work.
  // ERRORS: Unknown, wrong-tenant, wrong-password and disabled users all receive the same invalid-credential error.
  // END_CONTRACT: IdentityAccess.authenticate
  authenticate = async (input: AuthenticateInput): Promise<AuthenticatedSession> => {
    const record = requireRecord(input, "authenticate");
    const kind = requireKind(record.kind);
    const employerId = requireBoundedString(record.employerId, "employerId");
    const login = requireBoundedString(record.login, "login");
    if (
      typeof record.password !== "string" ||
      record.password.length === 0 ||
      record.password.length > MAX_PASSWORD_LENGTH
    ) {
      failInvalid(
        "password",
        `must be a non-empty string no longer than ${MAX_PASSWORD_LENGTH} characters.`,
      );
    }
    const password = record.password;
    let user: IdentityUserRecord | null;
    try {
      user = await this.repository.findUserByLogin({ kind, employerId, login });
    } catch {
      unavailable();
    }

    let verified = false;
    // START_BLOCK_VERIFY_CREDENTIALS
    try {
      const encodedHash = user !== null &&
        !user.disabled &&
        user.passwordHash.startsWith("$argon2id$")
        ? user.passwordHash
        : DUMMY_ARGON2ID_HASH;
      verified = await this.passwordVerifier(encodedHash, password);
    } catch {
      unavailable();
    } finally {
      logSafely(
        this.logger,
        "info",
        `${IDENTITY_ACCESS_LOG_MARKERS.verifyCredentials} Credential verification completed.`,
      );
    }
    // END_BLOCK_VERIFY_CREDENTIALS
    if (
      !verified ||
      user === null ||
      user.disabled ||
      !user.passwordHash.startsWith("$argon2id$")
    ) {
      throw new InvalidCredentialsError();
    }

    const now = currentTimestamp(this.clock);
    const token = newToken();
    const csrfToken = newToken();
    const expiresAt = addSeconds(now, this.sessionTtlSeconds);
    const session: StoredIdentitySession = Object.freeze({
      tokenHash: hashToken(token),
      userId: user.id,
      csrfTokenHash: hashToken(csrfToken),
      accessVersion: user.accessVersion,
      createdAt: now,
      expiresAt,
      revokedAt: null,
      rotatedAt: null,
      rotatedFromTokenHash: null,
    });
    try {
      await this.repository.createSession({ session });
    } catch {
      unavailable();
    }
    return this.sessionDto(token, csrfToken, expiresAt, actorFromUser(user));
  };

  // START_CONTRACT: IdentityAccess.authorize
  // INPUTS: Raw session token, allowlisted permission, resource id/kind and CSRF token for mutations.
  // OUTPUTS: Authoritative actor/resource result only after fresh session, user and resource checks.
  // ERRORS: Invalid/expired/revoked/disabled sessions, CSRF failures and every policy denial have distinct generic typed errors.
  // END_CONTRACT: IdentityAccess.authorize
  authorize = async (input: AuthorizeInput): Promise<AuthorizationResult> => {
    const record = requireRecord(input, "authorize");
    const permission = requirePermission(record.permission);
    const resourceRef = requireRecord(record.resource, "resource");
    const ref: AuthorizationResourceRef = Object.freeze({
      kind: requireResourceKind(resourceRef.kind),
      id: requireBoundedString(resourceRef.id, "resource.id"),
    });
    const now = currentTimestamp(this.clock);
    const resolved = await this.resolveSession(record.token, now);
    if (!permission.endsWith(":read")) {
      this.assertCsrf(resolved.session, record.csrfToken);
    }

    let resource: AuthorizationResource | null;
    try {
      resource = await this.repository.findResource(ref);
    } catch {
      unavailable();
    }
    if (resource === null || resource.kind !== ref.kind || resource.id !== ref.id) {
      throw new PolicyViolationError();
    }
    const decision = this.policyEngine.authorize(
      { actor: resolved.actor, permission, resource },
      this.logger,
    );
    if (!decision.allowed) {
      throw new PolicyViolationError();
    }
    return Object.freeze({
      allowed: true as const,
      actor: resolved.actor,
      permission,
      resource,
    });
  };

  // START_CONTRACT: IdentityAccess.rotateSession
  // INPUTS: Active raw bearer token plus its CSRF token.
  // OUTPUTS: Fresh bearer/CSRF tokens after atomic repository rotation and CSRF-hash persistence; the old token is invalid immediately.
  // ERRORS: Invalid sessions, failed CSRF or a lost rotation race produce typed generic errors.
  // END_CONTRACT: IdentityAccess.rotateSession
  rotateSession = async (
    input: SessionMutationInput,
  ): Promise<AuthenticatedSession> => {
    const record = requireRecord(input, "rotateSession");
    const now = currentTimestamp(this.clock);
    const resolved = await this.resolveSession(record.token, now);
    this.assertCsrf(resolved.session, record.csrfToken);
    const token = newToken();
    const csrfToken = newToken();
    const expiresAt = addSeconds(now, this.sessionTtlSeconds);
    const replacement: StoredIdentitySession = Object.freeze({
      tokenHash: hashToken(token),
      userId: resolved.user.id,
      csrfTokenHash: hashToken(csrfToken),
      accessVersion: resolved.user.accessVersion,
      createdAt: now,
      expiresAt,
      revokedAt: null,
      rotatedAt: null,
      rotatedFromTokenHash: resolved.session.tokenHash,
    });
    let rotated = false;
    try {
      rotated = await this.repository.rotateSession({
        currentTokenHash: resolved.session.tokenHash,
        expectedUserId: resolved.user.id,
        expectedAccessVersion: resolved.user.accessVersion,
        replacement: { session: replacement },
        rotatedAt: now,
      });
    } catch {
      unavailable();
    }
    if (!rotated) {
      throw new InvalidSessionError();
    }
    return this.sessionDto(token, csrfToken, expiresAt, resolved.actor);
  };

  // START_CONTRACT: IdentityAccess.revokeSession
  // INPUTS: Raw bearer token plus its CSRF token.
  // OUTPUTS: No value; the repository marks the session revoked before success returns.
  // ERRORS: Invalid sessions, failed CSRF or an already revoked session produce typed generic errors.
  // END_CONTRACT: IdentityAccess.revokeSession
  revokeSession = async (input: SessionMutationInput): Promise<void> => {
    const record = requireRecord(input, "revokeSession");
    const now = currentTimestamp(this.clock);
    const resolved = await this.resolveSession(record.token, now);
    this.assertCsrf(resolved.session, record.csrfToken);
    let revoked = false;
    try {
      revoked = await this.repository.revokeSession({
        tokenHash: resolved.session.tokenHash,
        expectedUserId: resolved.user.id,
        revokedAt: now,
      });
    } catch {
      unavailable();
    }
    if (!revoked) {
      throw new InvalidSessionError();
    }
  };

  // START_CONTRACT: IdentityAccess.verifyCsrf
  // INPUTS: Active raw bearer token and candidate CSRF token.
  // OUTPUTS: The current secret-free actor after constant-time hash comparison.
  // ERRORS: Invalid sessions and mismatched/malformed CSRF tokens produce generic typed errors.
  // END_CONTRACT: IdentityAccess.verifyCsrf
  verifyCsrf = async (input: SessionMutationInput): Promise<IdentityActor> => {
    const record = requireRecord(input, "verifyCsrf");
    const resolved = await this.resolveSession(
      record.token,
      currentTimestamp(this.clock),
    );
    this.assertCsrf(resolved.session, record.csrfToken);
    return resolved.actor;
  };

  // START_CONTRACT: IdentityAccess.projectApiDto
  // INPUTS: An authorization request plus server-held DTO data and an optional output allowlist.
  // OUTPUTS: Authorized, recursively redacted API-safe data; hidden UI controls and caller field claims cannot override policy.
  // ERRORS: Authorization errors are preserved; malformed DTO data or allowlists produce IDENTITYACCESS_INVALID_INPUT.
  // END_CONTRACT: IdentityAccess.projectApiDto
  projectApiDto = async (input: ApiDtoProjectionInput): Promise<ApiDto> => {
    const record = requireRecord(input, "projectApiDto");
    const authorized = await this.authorize(record as unknown as AuthorizeInput);
    return projectApiData(authorized.actor, record.data, record.fields);
  };
}

// START_CONTRACT: createIdentityAccess
// INPUTS: Injected driver-neutral repository, required clock, optional bounded session TTL and safe logger.
// OUTPUTS: IdentityAccess with request-fresh policy and server-side session state; no globals or live database enter AppContext.
// ERRORS: IDENTITYACCESS_INVALID_INPUT for malformed dependencies or TTL; operational failures remain generic and secret-free.
// END_CONTRACT: createIdentityAccess
// START_BLOCK_CREATE_IDENTITY_ACCESS
export function createIdentityAccess(
  options: CreateIdentityAccessOptions,
): IdentityAccess {
  const record = requireRecord(options, "options");
  const repository = validateRepository(record.repository);
  const clock = resolveClock(record.clock);
  const sessionTtl = record.sessionTtl === undefined
    ? DEFAULT_SESSION_TTL_SECONDS
    : requireNonNegativeInteger(
      record.sessionTtl,
      "sessionTtl",
      MAX_SESSION_TTL_SECONDS,
    );
  if (sessionTtl === 0) {
    failInvalid("sessionTtl", "must be greater than zero.");
  }
  const logger = resolveLogger(record.logger);
  const configuredPasswordVerifier = record.passwordVerifier;
  if (
    configuredPasswordVerifier !== undefined &&
    typeof configuredPasswordVerifier !== "function"
  ) {
    failInvalid("passwordVerifier", "must be a function when supplied.");
  }
  const passwordVerifier = (
    configuredPasswordVerifier === undefined
      ? verifyPassword
      : configuredPasswordVerifier
  ) as (encodedHash: unknown, password: unknown) => Promise<boolean>;
  return Object.freeze(
    new DefaultIdentityAccess(repository, clock, sessionTtl, logger, passwordVerifier),
  );
}
// END_BLOCK_CREATE_IDENTITY_ACCESS

// START_CONTRACT: SessionService
// INPUTS: One composed IdentityAccess instance.
// OUTPUTS: A narrow application-service facade for login, request authorization, CSRF, rotation, revocation and DTO projection.
// ERRORS: IdentityAccess typed errors are preserved without adding credential or token details.
// END_CONTRACT: SessionService
export class SessionService {
  constructor(private readonly identityAccess: IdentityAccess) {
    if (identityAccess === null || typeof identityAccess !== "object") {
      failInvalid("identityAccess", "must be a composed IdentityAccess instance.");
    }
  }

  // START_CONTRACT: SessionService.create
  // INPUTS: Kind, employer, login and password.
  // OUTPUTS: A newly issued revocable session.
  // ERRORS: Generic invalid-credential or typed input/operational errors.
  // END_CONTRACT: SessionService.create
  create(input: AuthenticateInput): Promise<AuthenticatedSession> {
    return this.identityAccess.authenticate(input);
  }

  // START_CONTRACT: SessionService.authorize
  // INPUTS: Session token, permission, authoritative resource id/kind and CSRF token for mutations.
  // OUTPUTS: An allowed actor/resource result.
  // ERRORS: Session, CSRF or generic policy errors.
  // END_CONTRACT: SessionService.authorize
  authorize(input: AuthorizeInput): Promise<AuthorizationResult> {
    return this.identityAccess.authorize(input);
  }

  // START_CONTRACT: SessionService.rotate
  // INPUTS: Current bearer and CSRF tokens.
  // OUTPUTS: Replacement session after atomic old-token revocation.
  // ERRORS: Session, CSRF or operational errors.
  // END_CONTRACT: SessionService.rotate
  rotate(input: SessionMutationInput): Promise<AuthenticatedSession> {
    return this.identityAccess.rotateSession(input);
  }

  // START_CONTRACT: SessionService.revoke
  // INPUTS: Current bearer and CSRF tokens.
  // OUTPUTS: Successful server-side revocation.
  // ERRORS: Session, CSRF or operational errors.
  // END_CONTRACT: SessionService.revoke
  revoke(input: SessionMutationInput): Promise<void> {
    return this.identityAccess.revokeSession(input);
  }

  // START_CONTRACT: SessionService.verifyCsrf
  // INPUTS: Current bearer and candidate CSRF tokens.
  // OUTPUTS: Current actor after constant-time CSRF hash comparison.
  // ERRORS: Generic session or CSRF errors.
  // END_CONTRACT: SessionService.verifyCsrf
  verifyCsrf(input: SessionMutationInput): Promise<IdentityActor> {
    return this.identityAccess.verifyCsrf(input);
  }

  // START_CONTRACT: SessionService.projectApiDto
  // INPUTS: Authorization request, server-held DTO data and optional top-level allowlist.
  // OUTPUTS: Authorized and redacted API-safe DTO.
  // ERRORS: Authorization, input or operational errors.
  // END_CONTRACT: SessionService.projectApiDto
  projectApiDto(input: ApiDtoProjectionInput): Promise<ApiDto> {
    return this.identityAccess.projectApiDto(input);
  }
}

export interface InMemoryIdentityRepositoryOptions {
  readonly users?: readonly IdentityUserSeed[];
  readonly resources?: readonly AuthorizationResource[];
  readonly sessions?: readonly StoredIdentitySession[];
}

// START_CONTRACT: createInMemoryIdentityRepository
// INPUTS: Optional deterministic user, authoritative resource and hashed-session seeds.
// OUTPUTS: A mutable in-memory IdentityRepository with defensive copies and atomic rotation/access-version revocation.
// ERRORS: Malformed/duplicate seeds and invalid access updates produce IDENTITYACCESS_INVALID_INPUT.
// END_CONTRACT: createInMemoryIdentityRepository
// START_BLOCK_IN_MEMORY_REPOSITORY
export function createInMemoryIdentityRepository(
  options: InMemoryIdentityRepositoryOptions = {},
): IdentityRepository {
  const record = requireRecord(options, "repositoryOptions");
  const users = new Map<string, IdentityUserRecord>();
  const resources = new Map<string, AuthorizationResource>();
  const sessions = new Map<string, StoredIdentitySession>();
  const loginKeys = new Set<string>();

  if (record.users !== undefined && !Array.isArray(record.users)) {
    failInvalid("users", "must be an array.");
  }
  for (const [index, seed] of (record.users ?? []).entries()) {
    const user = normalizeUser(seed, `users[${index}]`);
    if (users.has(user.id)) {
      failInvalid("users", "contains a duplicate user id.");
    }
    const loginKey = `${user.kind}\u0000${user.employerId}\u0000${user.login}`;
    if (loginKeys.has(loginKey)) {
      failInvalid("users", "contains a duplicate login within a user kind and employer.");
    }
    users.set(user.id, user);
    loginKeys.add(loginKey);
  }

  if (record.resources !== undefined && !Array.isArray(record.resources)) {
    failInvalid("resources", "must be an array.");
  }
  for (const [index, seed] of (record.resources ?? []).entries()) {
    const resource = normalizeResource(seed, `resources[${index}]`);
    const key = `${resource.kind}\u0000${resource.id}`;
    if (resources.has(key)) {
      failInvalid("resources", "contains a duplicate resource kind and id.");
    }
    resources.set(key, resource);
  }

  if (record.sessions !== undefined && !Array.isArray(record.sessions)) {
    failInvalid("sessions", "must be an array of hashed session seeds.");
  }
  for (const [index, seed] of (record.sessions ?? []).entries()) {
    const session = normalizeSession(seed, `sessions[${index}]`);
    if (sessions.has(session.tokenHash) || !users.has(session.userId)) {
      failInvalid("sessions", "contains a duplicate token hash or unknown user id.");
    }
    sessions.set(session.tokenHash, session);
  }

  const repository: IdentityRepository = Object.freeze({
    findUserByLogin: async (input: {
      readonly kind: IdentityUserKind;
      readonly employerId: string;
      readonly login: string;
    }) => {
      const query = requireRecord(input, "loginQuery");
      const kind = requireKind(query.kind);
      const employerId = requireBoundedString(query.employerId, "employerId");
      const login = requireBoundedString(query.login, "login");
      const key = `${kind}\u0000${employerId}\u0000${login}`;
      for (const user of users.values()) {
        if (`${user.kind}\u0000${user.employerId}\u0000${user.login}` === key) {
          return cloneUser(user);
        }
      }
      return null;
    },

    findUserById: async (userId: string) => {
      const id = requireBoundedString(userId, "userId");
      const user = users.get(id);
      return user === undefined ? null : cloneUser(user);
    },

    findResource: async (ref: AuthorizationResourceRef) => {
      const query = requireRecord(ref, "resourceRef");
      const kind = requireResourceKind(query.kind);
      const id = requireBoundedString(query.id, "resource.id");
      const resource = resources.get(`${kind}\u0000${id}`);
      return resource === undefined ? null : cloneResource(resource);
    },

    findSessionByTokenHash: async (tokenHash: string) => {
      if (typeof tokenHash !== "string" || !HASH_PATTERN.test(tokenHash)) {
        return null;
      }
      const session = sessions.get(tokenHash);
      return session === undefined ? null : Object.freeze({ ...session });
    },

    createSession: async (creation: SessionCreation) => {
      const input = requireRecord(creation, "sessionCreation");
      const session = normalizeSession(input.session, "sessionCreation.session");
      if (sessions.has(session.tokenHash) || !users.has(session.userId)) {
        failInvalid("sessionCreation", "has a duplicate token hash or unknown user id.");
      }
      sessions.set(session.tokenHash, session);
    },

    rotateSession: async (rotation: SessionRotation) => {
      const input = requireRecord(rotation, "sessionRotation");
      const currentTokenHash = requireBoundedString(
        input.currentTokenHash,
        "currentTokenHash",
        64,
      );
      const expectedUserId = requireBoundedString(
        input.expectedUserId,
        "expectedUserId",
      );
      const expectedAccessVersion = requireNonNegativeInteger(
        input.expectedAccessVersion,
        "expectedAccessVersion",
      );
      const rotatedAt = toUtcTimestamp(input.rotatedAt);
      const replacementInput = requireRecord(input.replacement, "replacement");
      const replacement = normalizeSession(
        replacementInput.session,
        "replacement.session",
      );
      const current = sessions.get(currentTokenHash);
      if (
        current === undefined ||
        current.userId !== expectedUserId ||
        current.accessVersion !== expectedAccessVersion ||
        current.revokedAt !== null ||
        current.rotatedAt !== null ||
        replacement.tokenHash === currentTokenHash ||
        sessions.has(replacement.tokenHash) ||
        replacement.userId !== expectedUserId ||
        replacement.accessVersion !== expectedAccessVersion
      ) {
        return false;
      }
      sessions.set(currentTokenHash, Object.freeze({
        ...current,
        revokedAt: rotatedAt,
        rotatedAt: rotatedAt,
      }));
      sessions.set(replacement.tokenHash, replacement);
      return true;
    },

    revokeSession: async (revocation: SessionRevocation) => {
      const input = requireRecord(revocation, "sessionRevocation");
      const tokenHash = requireBoundedString(input.tokenHash, "tokenHash", 64);
      const expectedUserId = requireBoundedString(
        input.expectedUserId,
        "expectedUserId",
      );
      const revokedAt = toUtcTimestamp(input.revokedAt);
      const session = sessions.get(tokenHash);
      if (
        session === undefined ||
        session.userId !== expectedUserId ||
        session.revokedAt !== null ||
        session.rotatedAt !== null
      ) {
        return false;
      }
      sessions.set(tokenHash, Object.freeze({ ...session, revokedAt }));
      return true;
    },

    updateUserAccess: async (update: UserAccessUpdate) => {
      const input = requireRecord(update, "userAccessUpdate");
      const userId = requireBoundedString(input.userId, "userId");
      const changedAt = toUtcTimestamp(input.changedAt);
      const current = users.get(userId);
      if (current === undefined) {
        failInvalid("userId", "does not identify a repository user.");
      }
      const roles = input.roles === undefined
        ? current.roles
        : immutableStringList(input.roles, "roles", (role) =>
          requireRole(role, current.kind));
      if (roles.length === 0) {
        failInvalid("roles", "must contain at least one role.");
      }
      const permissions = input.permissions === undefined
        ? current.permissions
        : immutableStringList(input.permissions, "permissions", requirePermission);
      const projectAssignments = input.projectAssignments === undefined
        ? current.projectAssignments
        : immutableAssignments(input.projectAssignments);
      const disabled = input.disabled ?? current.disabled;
      if (typeof disabled !== "boolean") {
        failInvalid("disabled", "must be a boolean.");
      }
      const changed = normalizeUser({
        ...current,
        roles,
        permissions,
        projectAssignments,
        disabled,
        accessVersion: current.accessVersion + 1,
      }, "updatedUser", current.kind);
      users.set(userId, changed);
      // Role, permission, assignment and disabled-state changes revoke every existing session.
      for (const [tokenHash, session] of sessions) {
        if (session.userId === userId && session.revokedAt === null) {
          sessions.set(tokenHash, Object.freeze({ ...session, revokedAt: changedAt }));
        }
      }
    },
  });
  return repository;
}
// END_BLOCK_IN_MEMORY_REPOSITORY
